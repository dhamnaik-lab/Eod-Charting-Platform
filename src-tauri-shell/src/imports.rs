use crate::daily_csv_text::{
    build_header_map, default_header_map, detect_delimiter, detect_header, normalize_header,
    parse_row, read_first_non_empty_lines, split_delimited_line, DateFormat,
};
use crate::database::binary_eod::{
    date_to_u32, u32_to_date, BinaryAppendMergeStats, BinaryEodFile, BinaryWriteDiagnostics,
    BinaryWritePath, EodRecord, DEFAULT_SCALE,
};
use crate::database::database_use::{CanonicalAccess, CanonicalWriterIntent};
use crate::database::eod_binary_state::BinaryStateIndex;
use crate::database::{
    configure_database_connection, emit_database_changed, get_active_database_file_path,
    get_app_snapshot_internal, get_price_storage_mode, invalidate_cached_db_stats,
    lock_recovering_poison, try_acquire_price_store_operation, PriceStorageMode,
    PriceStoreOperationKind, SnapshotOptions,
};
use crate::manual_import_recovery::{
    latest_session_summary, list_session_summaries, prepare_binary_import_session,
    summary_from_handle, undo_session, update_session_state, ManualImportRecoveryState,
    ManualImportRecoverySummary, ManualImportUndoInput, ManualImportUndoResult,
};
use crate::plugin_host::BackendPluginRegistry;
use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use eod_plugin_sdk::v1::{PreImportContext, PreImportDecision};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet, VecDeque};
use std::fs::{self, File};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::sync::{mpsc, Arc, Mutex};
use std::thread;
use tauri::{AppHandle, Emitter};

type AppResult<T> = Result<T, String>;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CsvPreview {
    pub headers: Vec<String>,
    pub rows: Vec<Vec<String>>,
    pub detected_delimiter: String,
    pub total_estimated_rows: usize,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportSampleSymbol {
    pub symbol: String,
    pub exchange: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportDateRange {
    pub from: String,
    pub to: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportResult {
    pub success: bool,
    pub rows_read: usize,
    pub rows_inserted: usize,
    pub rows_skipped: usize,
    pub rows_error: usize,
    pub symbol_count: usize,
    pub date_range: Option<ImportDateRange>,
    pub sample_symbols: Vec<ImportSampleSymbol>,
    pub errors: Vec<String>,
    pub duration_ms: u128,
    pub binary_diagnostics: Option<ImportBinaryDiagnostics>,
    pub recovery_session: Option<ManualImportRecoverySummary>,
    /// Exchange and symbol of every instrument whose prices were written. Not sent to the window.
    #[serde(skip)]
    pub changed_instruments: Vec<(String, String)>,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportBinaryDiagnostics {
    pub workers: usize,
    pub parse_prepare_ms: u128,
    pub binary_filter_ms: u128,
    pub binary_write_ms: u128,
    pub inserted_dates: usize,
    pub changed_dates: usize,
    pub unchanged_dates: usize,
    pub binary_errors: usize,
    pub new_files: usize,
    pub append_newest: usize,
    pub rewrite_tail: usize,
    pub update_existing: usize,
    pub insert_historical: usize,
    pub no_op: usize,
    pub exists_us: u128,
    pub open_us: u128,
    pub header_read_us: u128,
    pub last_date_read_us: u128,
    pub sort_us: u128,
    pub lookup_us: u128,
    pub tail_read_us: u128,
    pub new_file_write_us: u128,
    pub seek_us: u128,
    pub data_write_us: u128,
    pub byte_shift_us: u128,
    pub set_len_us: u128,
    pub header_write_us: u128,
    pub flush_us: u128,
    pub flush_calls: usize,
    pub sync_data_us: u128,
    pub sync_data_calls: usize,
    pub parallel_summed_symbol_us: u128,
    pub p50_symbol_us: u128,
    pub p95_symbol_us: u128,
    pub max_symbol_us: u128,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProgressPayload {
    progress: u32,
    message: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ManualImportUndoProgressPayload {
    progress: u32,
    message: String,
}

const PARSE_PROGRESS_MAX: u32 = 70;
const BINARY_FILTER_PROGRESS_MAX: u32 = 84;
const BINARY_PROGRESS_MAX: u32 = 99;
const ROW_PROGRESS_INTERVAL: usize = 500;
const MAX_BINARY_IMPORT_WORKERS: usize = 4;
const DEFAULT_PRE_IMPORT_SAMPLE_ROWS: usize = 64;
pub(crate) static MANUAL_IMPORT_MUTATION_LOCK: Mutex<()> = Mutex::new(());

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportOptionsInput {
    pub file_paths: Vec<String>,
    pub exchange: Option<String>,
    pub has_header: Option<bool>,
    pub date_format: Option<String>,
    pub delimiter: Option<String>,
    pub on_duplicate: Option<String>,
    pub trim_whitespace: Option<bool>,
    pub allow_exchange_mismatch: Option<bool>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveTextExportInput {
    pub title: Option<String>,
    pub suggested_file_name: String,
    pub content: String,
    pub default_extension: Option<String>,
    pub filter_name: Option<String>,
    pub filter_extensions: Option<Vec<String>>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveTextExportResult {
    pub success: bool,
    pub file_path: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveChartImageInput {
    pub title: Option<String>,
    pub suggested_file_name: String,
    pub png_base64: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveChartImageResult {
    pub success: bool,
    pub file_path: Option<String>,
}

#[derive(Clone, Debug)]
struct SingleFileResult {
    rows_read: usize,
    rows_inserted: usize,
    rows_skipped: usize,
    rows_error: usize,
    symbols: HashSet<String>,
    min_date: Option<String>,
    max_date: Option<String>,
    errors: Vec<String>,
    binary_records: HashMap<String, Vec<EodRecord>>,
}

struct BinaryFilterResult {
    symbol: String,
    records: Vec<EodRecord>,
    skipped_rows: usize,
    error: Option<String>,
}

struct BinaryWriteResult {
    symbol: String,
    error: Option<String>,
    stats: BinaryAppendMergeStats,
    diagnostics: BinaryWriteDiagnostics,
}

#[derive(Default)]
struct ImportBinaryWriteStats {
    inserted_dates: usize,
    changed_dates: usize,
    unchanged_dates: usize,
    errors: usize,
    new_files: usize,
    append_newest: usize,
    rewrite_tail: usize,
    update_existing: usize,
    insert_historical: usize,
    no_op: usize,
    exists_us: u128,
    open_us: u128,
    header_read_us: u128,
    last_date_read_us: u128,
    sort_us: u128,
    lookup_us: u128,
    tail_read_us: u128,
    new_file_write_us: u128,
    seek_us: u128,
    data_write_us: u128,
    byte_shift_us: u128,
    set_len_us: u128,
    header_write_us: u128,
    flush_us: u128,
    flush_calls: usize,
    sync_data_us: u128,
    sync_data_calls: usize,
    measured_total_us: u128,
    symbol_total_us: Vec<u128>,
}

impl ImportBinaryWriteStats {
    fn record(&mut self, result: &BinaryWriteResult) {
        let diagnostics = &result.diagnostics;
        self.measured_total_us += diagnostics.total_us;
        self.symbol_total_us.push(diagnostics.total_us);
        self.exists_us += diagnostics.exists_us;
        self.open_us += diagnostics.open_us;
        self.header_read_us += diagnostics.header_read_us;
        self.last_date_read_us += diagnostics.last_date_read_us;
        self.sort_us += diagnostics.sort_us;
        self.lookup_us += diagnostics.lookup_us;
        self.tail_read_us += diagnostics.tail_read_us;
        self.new_file_write_us += diagnostics.new_file_write_us;
        self.seek_us += diagnostics.seek_us;
        self.data_write_us += diagnostics.data_write_us;
        self.byte_shift_us += diagnostics.byte_shift_us;
        self.set_len_us += diagnostics.set_len_us;
        self.header_write_us += diagnostics.header_write_us;
        self.flush_us += diagnostics.flush_us;
        self.flush_calls += diagnostics.flush_calls;
        self.sync_data_us += diagnostics.sync_data_us;
        self.sync_data_calls += diagnostics.sync_data_calls;

        if result.error.is_some() {
            self.errors += 1;
            return;
        }

        match diagnostics.path {
            BinaryWritePath::NoOp => self.no_op += 1,
            BinaryWritePath::NewFile => self.new_files += 1,
            BinaryWritePath::AppendNewest => self.append_newest += 1,
            BinaryWritePath::RewriteTail => self.rewrite_tail += 1,
            BinaryWritePath::UpdateExisting => self.update_existing += 1,
            BinaryWritePath::InsertHistorical => self.insert_historical += 1,
        }

        self.inserted_dates += result.stats.inserted_dates.len();
        self.changed_dates += result.stats.changed_existing_dates.len();
        self.unchanged_dates += result.stats.unchanged_existing_dates.len();
    }

    fn finish(
        &self,
        workers: usize,
        parse_prepare_ms: u128,
        binary_filter_ms: u128,
        binary_write_ms: u128,
    ) -> ImportBinaryDiagnostics {
        let mut totals = self.symbol_total_us.clone();
        totals.sort_unstable();
        ImportBinaryDiagnostics {
            workers,
            parse_prepare_ms,
            binary_filter_ms,
            binary_write_ms,
            inserted_dates: self.inserted_dates,
            changed_dates: self.changed_dates,
            unchanged_dates: self.unchanged_dates,
            binary_errors: self.errors,
            new_files: self.new_files,
            append_newest: self.append_newest,
            rewrite_tail: self.rewrite_tail,
            update_existing: self.update_existing,
            insert_historical: self.insert_historical,
            no_op: self.no_op,
            exists_us: self.exists_us,
            open_us: self.open_us,
            header_read_us: self.header_read_us,
            last_date_read_us: self.last_date_read_us,
            sort_us: self.sort_us,
            lookup_us: self.lookup_us,
            tail_read_us: self.tail_read_us,
            new_file_write_us: self.new_file_write_us,
            seek_us: self.seek_us,
            data_write_us: self.data_write_us,
            byte_shift_us: self.byte_shift_us,
            set_len_us: self.set_len_us,
            header_write_us: self.header_write_us,
            flush_us: self.flush_us,
            flush_calls: self.flush_calls,
            sync_data_us: self.sync_data_us,
            sync_data_calls: self.sync_data_calls,
            parallel_summed_symbol_us: self.measured_total_us,
            p50_symbol_us: import_percentile_us(&totals, 50),
            p95_symbol_us: import_percentile_us(&totals, 95),
            max_symbol_us: totals.last().copied().unwrap_or(0),
        }
    }
}

fn import_percentile_us(sorted_values: &[u128], percentile: usize) -> u128 {
    if sorted_values.is_empty() {
        return 0;
    }
    let index = ((sorted_values.len() - 1) * percentile) / 100;
    sorted_values[index]
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum DuplicateMode {
    Skip,
    Overwrite,
    Error,
}

impl DuplicateMode {
    fn as_str(self) -> &'static str {
        match self {
            Self::Skip => "skip",
            Self::Overwrite => "overwrite",
            Self::Error => "error",
        }
    }
}

#[tauri::command]
pub fn pick_csv_files() -> Vec<String> {
    rfd::FileDialog::new()
        .set_title("Select CSV / TXT Files")
        .add_filter("Data Files", &["csv", "txt", "tsv"])
        .pick_files()
        .unwrap_or_default()
        .into_iter()
        .map(|path| path.to_string_lossy().to_string())
        .collect()
}

#[tauri::command]
pub fn save_text_export(input: SaveTextExportInput) -> AppResult<SaveTextExportResult> {
    let default_extension = input
        .default_extension
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or("tsv")
        .to_ascii_lowercase();
    let filter_name = input
        .filter_name
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or("Text Export");
    let filter_extensions = input
        .filter_extensions
        .clone()
        .unwrap_or_else(|| vec![default_extension.clone()])
        .into_iter()
        .map(|value| value.trim().trim_start_matches('.').to_ascii_lowercase())
        .filter(|value| !value.is_empty())
        .collect::<Vec<_>>();
    let filter_extension_refs = filter_extensions
        .iter()
        .map(String::as_str)
        .collect::<Vec<_>>();

    let mut dialog = rfd::FileDialog::new().set_file_name(&input.suggested_file_name);
    if let Some(title) = input.title.as_deref() {
        let trimmed = title.trim();
        if !trimmed.is_empty() {
            dialog = dialog.set_title(trimmed);
        }
    }
    dialog = dialog.add_filter(filter_name, &filter_extension_refs);

    let Some(mut file_path) = dialog.save_file() else {
        return Ok(SaveTextExportResult {
            success: false,
            file_path: None,
        });
    };

    if file_path.extension().is_none() {
        file_path.set_extension(&default_extension);
    }

    fs::write(&file_path, input.content.as_bytes()).map_err(|error| error.to_string())?;

    Ok(SaveTextExportResult {
        success: true,
        file_path: Some(file_path.to_string_lossy().to_string()),
    })
}

#[tauri::command]
pub fn save_chart_image(input: SaveChartImageInput) -> AppResult<SaveChartImageResult> {
    let image_bytes = BASE64
        .decode(input.png_base64.trim())
        .map_err(|error| format!("Could not decode the chart screenshot: {error}"))?;
    if image_bytes.is_empty() {
        return Err("The chart screenshot is empty.".to_string());
    }

    let mut dialog = rfd::FileDialog::new()
        .set_file_name(&input.suggested_file_name)
        .add_filter("PNG Image", &["png"]);
    if let Some(title) = input.title.as_deref() {
        let trimmed = title.trim();
        if !trimmed.is_empty() {
            dialog = dialog.set_title(trimmed);
        }
    }

    let Some(mut file_path) = dialog.save_file() else {
        return Ok(SaveChartImageResult {
            success: false,
            file_path: None,
        });
    };
    if file_path.extension().is_none() {
        file_path.set_extension("png");
    }

    fs::write(&file_path, image_bytes).map_err(|error| error.to_string())?;
    Ok(SaveChartImageResult {
        success: true,
        file_path: Some(file_path.to_string_lossy().to_string()),
    })
}

#[tauri::command]
pub async fn preview_csv(file_path: String) -> AppResult<CsvPreview> {
    crate::ui_thread::run_off_main_thread(move || preview_csv_blocking(file_path)).await
}

pub(crate) fn preview_csv_blocking(file_path: String) -> AppResult<CsvPreview> {
    let normalized_path = PathBuf::from(file_path);
    let first_lines = read_first_non_empty_lines(&normalized_path, 100)?;
    let first_line = first_lines.first().cloned().unwrap_or_default();
    let delimiter = detect_delimiter(&first_line);
    let split_rows = first_lines
        .iter()
        .map(|line| split_delimited_line(line, delimiter))
        .collect::<Vec<_>>();
    let has_header = split_rows
        .first()
        .map(|row| detect_header(row))
        .unwrap_or(false);
    let headers = if has_header {
        split_rows.first().cloned().unwrap_or_default()
    } else {
        split_rows
            .first()
            .map(|row| {
                row.iter()
                    .enumerate()
                    .map(|(index, _)| format!("Column {}", index + 1))
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default()
    };
    let rows = if has_header {
        split_rows.into_iter().skip(1).take(5).collect::<Vec<_>>()
    } else {
        split_rows.into_iter().take(5).collect::<Vec<_>>()
    };

    let average_line_length = if first_lines.is_empty() {
        1_f64
    } else {
        first_lines
            .iter()
            .map(|line| (line.len() + 1) as f64)
            .sum::<f64>()
            / first_lines.len() as f64
    };
    let file_size = fs::metadata(&normalized_path)
        .map_err(|error| error.to_string())?
        .len() as f64;

    Ok(CsvPreview {
        headers,
        rows,
        detected_delimiter: delimiter.to_string(),
        total_estimated_rows: (file_size / average_line_length).round().max(0.0) as usize,
    })
}

#[tauri::command]
pub async fn import_csv(app: AppHandle, input: ImportOptionsInput) -> AppResult<ImportResult> {
    let database_file_path = get_active_database_file_path(&app)?
        .ok_or_else(|| "Open a database before importing CSV data.".to_string())?;
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _price_store_operation_permit =
            try_acquire_price_store_operation(PriceStoreOperationKind::ManualImport)?;
        let _manual_import_guard =
            lock_recovering_poison(&MANUAL_IMPORT_MUTATION_LOCK, "manual-import-mutation-lock");
        let result = import_csv_internal(&database_file_path, &input, |progress, message| {
            let _ = app_handle.emit("import:progress", ProgressPayload { progress, message });
        })?;

        notify_import_result(&app_handle, &database_file_path, &result)?;

        Ok(result)
    })
    .await
    .map_err(|error| error.to_string())?
}

pub(crate) fn notify_import_result(
    app_handle: &AppHandle,
    database_file_path: &Path,
    result: &ImportResult,
) -> AppResult<()> {
    let changed_state = result.rows_inserted > 0
        || result
            .recovery_session
            .as_ref()
            .map(|session| session.created_instruments > 0)
            .unwrap_or(false);
    if changed_state {
        if let Some(folder_path) = database_file_path.parent() {
            crate::database::adjusted_eod::try_refresh_adjusted_eod_after_price_change(
                folder_path,
                &result.changed_instruments,
            );
            invalidate_cached_db_stats(app_handle, folder_path)?;
        }
        let snapshot = get_app_snapshot_internal(
            app_handle,
            Some(&SnapshotOptions {
                include_stats: Some(false),
                include_watchlists: Some(false),
            }),
        )?;
        emit_database_changed(app_handle, &snapshot)?;
    }

    Ok(())
}

#[tauri::command]
pub async fn list_manual_import_recovery_history(
    app: AppHandle,
) -> AppResult<Vec<ManualImportRecoverySummary>> {
    crate::ui_thread::run_off_main_thread(move || list_manual_import_recovery_history_blocking(app))
        .await
}

pub(crate) fn list_manual_import_recovery_history_blocking(
    app: AppHandle,
) -> AppResult<Vec<ManualImportRecoverySummary>> {
    let database_file_path = get_active_database_file_path(&app)?.ok_or_else(|| {
        "Open a database before reviewing Manual Import recovery history.".to_string()
    })?;
    let folder_path = database_file_path
        .parent()
        .ok_or_else(|| "Database folder is unavailable for Manual Import recovery.".to_string())?;
    list_session_summaries(folder_path)
}

#[tauri::command]
pub async fn get_latest_manual_import_recovery(
    app: AppHandle,
) -> AppResult<Option<ManualImportRecoverySummary>> {
    crate::ui_thread::run_off_main_thread(move || get_latest_manual_import_recovery_blocking(app))
        .await
}

pub(crate) fn get_latest_manual_import_recovery_blocking(
    app: AppHandle,
) -> AppResult<Option<ManualImportRecoverySummary>> {
    let database_file_path = get_active_database_file_path(&app)?.ok_or_else(|| {
        "Open a database before reviewing Manual Import recovery history.".to_string()
    })?;
    let folder_path = database_file_path
        .parent()
        .ok_or_else(|| "Database folder is unavailable for Manual Import recovery.".to_string())?;
    latest_session_summary(folder_path)
}

#[tauri::command]
pub async fn undo_manual_import_recovery(
    app: AppHandle,
    input: ManualImportUndoInput,
) -> AppResult<ManualImportUndoResult> {
    let database_file_path = get_active_database_file_path(&app)?
        .ok_or_else(|| "Open a database before undoing a Manual Import.".to_string())?;
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _price_store_operation_permit =
            try_acquire_price_store_operation(PriceStoreOperationKind::ManualImport)?;
        let _manual_import_guard =
            lock_recovering_poison(&MANUAL_IMPORT_MUTATION_LOCK, "manual-import-mutation-lock");
        let connection =
            Connection::open(&database_file_path).map_err(|error| error.to_string())?;
        configure_database_connection(&connection)?;
        let result = undo_session(
            &database_file_path,
            &connection,
            &input.session_id,
            |completed, total, symbol| {
                let progress = if total == 0 {
                    100
                } else {
                    ((completed as f64 / total as f64) * 100.0)
                        .round()
                        .clamp(0.0, 100.0) as u32
                };
                let _ = app_handle.emit(
                    "manual-import-undo:progress",
                    ManualImportUndoProgressPayload {
                        progress,
                        message: if total == 0 {
                            "Undoing Manual Import".to_string()
                        } else {
                            format!(
                                "Undoing Manual Import {}/{} symbols ({})",
                                completed, total, symbol
                            )
                        },
                    },
                );
            },
        )?;

        if let Some(folder_path) = database_file_path.parent() {
            crate::database::adjusted_eod::try_refresh_adjusted_eod_after_price_change_with_connection(
                folder_path,
                &connection,
                &result.changed_instruments,
            );
            invalidate_cached_db_stats(&app_handle, folder_path)?;
        }
        let snapshot = get_app_snapshot_internal(
            &app_handle,
            Some(&SnapshotOptions {
                include_stats: Some(false),
                include_watchlists: Some(false),
            }),
        )?;
        emit_database_changed(&app_handle, &snapshot)?;
        Ok(result)
    })
    .await
    .map_err(|error| error.to_string())?
}

fn import_csv_internal<F>(
    database_file_path: &Path,
    options: &ImportOptionsInput,
    on_progress: F,
) -> AppResult<ImportResult>
where
    F: Fn(u32, String),
{
    crate::india_plugins::register_builtin_plugins();
    import_csv_internal_with_registry(
        database_file_path,
        options,
        crate::plugin_host::global_registry(),
        true,
        on_progress,
    )
}

fn build_pre_import_context(
    path: &Path,
    options: &ImportOptionsInput,
    import_exchange: &str,
    batch_source_files: &[String],
) -> AppResult<PreImportContext> {
    let first_line = read_first_non_empty_lines(path, 1)?
        .into_iter()
        .next()
        .unwrap_or_default();
    let delimiter = options
        .delimiter
        .as_deref()
        .and_then(|value| value.chars().next())
        .filter(|value| [',', '\t', ';'].contains(value))
        .unwrap_or_else(|| detect_delimiter(&first_line));
    let headers = split_delimited_line(&first_line, delimiter);
    let index_name = headers
        .iter()
        .position(|header| normalize_header(header) == "indexname");
    let has_header = options
        .has_header
        .unwrap_or_else(|| detect_header(&headers));
    let mut map = if has_header {
        build_header_map(&headers)
    } else {
        default_header_map()
    };
    if let Some(index) = index_name {
        map.symbol = index;
    }

    let scan_all_symbols =
        index_name.is_some() || import_exchange.to_ascii_uppercase().ends_with("_INDEX");
    let reader = BufReader::new(File::open(path).map_err(|error| error.to_string())?);
    let mut sample_symbols = Vec::new();
    let mut seen_symbols = HashSet::new();
    let mut skipped_header = false;
    let mut sampled_rows = 0_usize;

    for line_result in reader.lines() {
        let raw_line = line_result.map_err(|error| error.to_string())?;
        if raw_line.trim().is_empty() {
            continue;
        }
        if has_header && !skipped_header {
            skipped_header = true;
            continue;
        }
        let fields = split_delimited_line(&raw_line, delimiter);
        if let Some(symbol) = fields
            .get(map.symbol)
            .map(|value| value.trim())
            .filter(|value| !value.is_empty())
        {
            if seen_symbols.insert(symbol.to_ascii_uppercase()) {
                sample_symbols.push(symbol.to_string());
            }
        }
        sampled_rows += 1;
        if !scan_all_symbols && sampled_rows >= DEFAULT_PRE_IMPORT_SAMPLE_ROWS {
            break;
        }
    }

    Ok(PreImportContext {
        exchange: import_exchange.to_string(),
        source_file: Some(path.to_string_lossy().to_string()),
        headers,
        sample_symbols,
        allow_exchange_mismatch: options.allow_exchange_mismatch.unwrap_or(false),
        batch_source_files: batch_source_files.to_vec(),
    })
}

fn evaluate_pre_import_guards(
    path: &Path,
    options: &ImportOptionsInput,
    import_exchange: &str,
    batch_source_files: &[String],
    registry: &BackendPluginRegistry,
    enforce_review_hooks: bool,
) -> AppResult<()> {
    let ctx = build_pre_import_context(path, options, import_exchange, batch_source_files)?;

    match registry
        .evaluate_pre_import(&ctx)
        .map_err(|error| error.to_string())?
    {
        PreImportDecision::Allow => {}
        PreImportDecision::Reject { reason } => return Err(reason),
        PreImportDecision::RequireReview { reason } => {
            if enforce_review_hooks {
                return Err(reason);
            }
        }
    }

    Ok(())
}

// Crate-internal entry point: only nifty_history may bypass its own generic-import
// guard after official verification and an approved, database-bound preview.
pub(crate) fn import_csv_internal_reviewed_nifty<F>(
    database_file_path: &Path,
    options: &ImportOptionsInput,
    on_progress: F,
) -> AppResult<ImportResult>
where
    F: Fn(u32, String),
{
    crate::india_plugins::register_builtin_plugins();
    import_csv_internal_with_registry(
        database_file_path,
        options,
        crate::plugin_host::global_registry(),
        false,
        on_progress,
    )
}

fn import_csv_internal_with_registry<F>(
    database_file_path: &Path,
    options: &ImportOptionsInput,
    registry: &BackendPluginRegistry,
    enforce_review_hooks: bool,
    on_progress: F,
) -> AppResult<ImportResult>
where
    F: Fn(u32, String),
{
    let started_at = std::time::Instant::now();
    let mut normalized_file_paths = options
        .file_paths
        .iter()
        .map(PathBuf::from)
        .collect::<Vec<_>>();
    normalized_file_paths.sort();
    if normalized_file_paths.is_empty() {
        return Err("Select one or more CSV / TXT files to import.".to_string());
    }
    if !database_file_path.exists() {
        return Err(format!(
            "Database file does not exist: {}",
            database_file_path.to_string_lossy()
        ));
    }
    let import_exchange = manual_import_exchange(options.exchange.as_deref())?;
    let batch_source_files: Vec<String> = normalized_file_paths
        .iter()
        .map(|path| path.to_string_lossy().to_string())
        .collect();

    // Preflight every file through registered plugin PreImportHooks before
    // acquiring storage locks or writing any SQLite/binary state.
    for path in &normalized_file_paths {
        evaluate_pre_import_guards(
            path,
            options,
            &import_exchange,
            &batch_source_files,
            registry,
            enforce_review_hooks,
        )?;
    }

    let total_bytes = normalized_file_paths
        .iter()
        .filter_map(|path| fs::metadata(path).ok().map(|meta| meta.len()))
        .sum::<u64>()
        .max(1);
    let mut completed_bytes = 0_u64;

    let folder = database_file_path
        .parent()
        .ok_or("Manual Import database folder is unavailable.")?;
    let writer = CanonicalAccess::lock_writer_for_database(folder)?;
    let mut connection = Connection::open_with_flags(
        database_file_path,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|error| error.to_string())?;
    configure_database_connection(&connection)?;
    let storage_mode = get_price_storage_mode(&connection)?;
    let binary_only = storage_mode == PriceStorageMode::Binary;
    let duplicate_mode = parse_duplicate_mode(options.on_duplicate.as_deref());

    let mut aggregate_rows_read = 0_usize;
    let mut aggregate_rows_inserted = 0_usize;
    let mut aggregate_rows_skipped = 0_usize;
    let mut aggregate_rows_error = 0_usize;
    let mut aggregate_symbols = HashSet::<String>::new();
    let mut sample_symbols = Vec::<ImportSampleSymbol>::new();
    let mut aggregate_errors = Vec::<String>::new();
    let mut min_date: Option<String> = None;
    let mut max_date: Option<String> = None;
    let mut aggregate_binary_records = HashMap::<String, Vec<EodRecord>>::new();
    let parse_prepare_started = std::time::Instant::now();
    let apply = writer.begin_apply(CanonicalWriterIntent::ManualCsv)?;

    for (index, file_path) in normalized_file_paths.iter().enumerate() {
        let file_size = fs::metadata(file_path)
            .map_err(|error| error.to_string())?
            .len()
            .max(1);
        let file_name = file_path
            .file_name()
            .and_then(|value| value.to_str())
            .unwrap_or("file")
            .to_string();
        let result = import_single_file(
            &mut connection,
            options,
            file_path,
            |bytes_read, message| {
                let progress =
                    map_parse_progress(completed_bytes + bytes_read.min(file_size), total_bytes);
                let progress_message = if normalized_file_paths.len() > 1 {
                    format!(
                        "File {} of {} ({file_name}): {message}",
                        index + 1,
                        normalized_file_paths.len()
                    )
                } else {
                    message
                };
                on_progress(progress, progress_message);
            },
        )?;

        completed_bytes += file_size;
        aggregate_rows_read += result.rows_read;
        aggregate_rows_inserted += result.rows_inserted;
        aggregate_rows_skipped += result.rows_skipped;
        aggregate_rows_error += result.rows_error;
        for (symbol, mut records) in result.binary_records {
            aggregate_binary_records
                .entry(symbol)
                .or_default()
                .append(&mut records);
        }
        for symbol_key in result.symbols {
            let was_known = aggregate_symbols.contains(&symbol_key);
            aggregate_symbols.insert(symbol_key.clone());
            if !was_known && sample_symbols.len() < 8 {
                if let Some((exchange, symbol)) = symbol_key.split_once(':') {
                    sample_symbols.push(ImportSampleSymbol {
                        symbol: symbol.to_string(),
                        exchange: exchange.to_string(),
                    });
                }
            }
        }
        for error in result.errors {
            if aggregate_errors.len() < 20 {
                aggregate_errors.push(error);
            }
        }
        if let Some(file_min_date) = result.min_date {
            if min_date
                .as_ref()
                .map(|value| file_min_date < *value)
                .unwrap_or(true)
            {
                min_date = Some(file_min_date);
            }
        }
        if let Some(file_max_date) = result.max_date {
            if max_date
                .as_ref()
                .map(|value| file_max_date > *value)
                .unwrap_or(true)
            {
                max_date = Some(file_max_date);
            }
        }

        on_progress(
            map_parse_progress(completed_bytes, total_bytes),
            if normalized_file_paths.len() > 1 {
                format!(
                    "Prepared {} of {} files",
                    index + 1,
                    normalized_file_paths.len()
                )
            } else {
                "Preparing binary write".to_string()
            },
        );
    }

    let parse_prepare_ms = parse_prepare_started.elapsed().as_millis();
    let mut binary_filter_ms = 0_u128;

    if binary_only {
        let folder_path = database_file_path
            .parent()
            .ok_or_else(|| "Database folder is unavailable for binary import.".to_string())?;
        let binary_filter_started = std::time::Instant::now();
        let (prepared_records, skipped_rows) = filter_binary_records_for_mode(
            folder_path,
            &import_exchange,
            duplicate_mode,
            aggregate_binary_records,
            |completed, total, symbol| {
                on_progress(
                    map_stage_progress(
                        completed,
                        total,
                        PARSE_PROGRESS_MAX,
                        BINARY_FILTER_PROGRESS_MAX,
                    ),
                    format!(
                        "Checking existing binary EOD {}/{} symbols ({})",
                        completed, total, symbol
                    ),
                );
            },
        )?;
        binary_filter_ms = binary_filter_started.elapsed().as_millis();
        aggregate_binary_records = prepared_records;
        aggregate_rows_skipped += skipped_rows;

        let (rows_inserted, _, _, filtered_min_date, filtered_max_date) =
            summarize_binary_records(&import_exchange, &aggregate_binary_records);
        aggregate_rows_inserted = rows_inserted;
        if rows_inserted > 0 {
            min_date = filtered_min_date;
            max_date = filtered_max_date;
        }
    }

    let binary_instrument_symbols = if binary_only {
        aggregate_symbols
            .iter()
            .filter_map(|key| {
                key.split_once(':').and_then(|(exchange, symbol)| {
                    if exchange.eq_ignore_ascii_case(&import_exchange) {
                        Some(symbol.to_string())
                    } else {
                        None
                    }
                })
            })
            .collect::<HashSet<_>>()
    } else {
        HashSet::new()
    };

    let mut recovery_handle = if binary_only {
        prepare_binary_import_session(
            database_file_path,
            &connection,
            &import_exchange,
            duplicate_mode.as_str(),
            &normalized_file_paths,
            aggregate_rows_read,
            aggregate_rows_skipped,
            &binary_instrument_symbols,
            &aggregate_binary_records,
        )?
    } else {
        None
    };

    if binary_only && !binary_instrument_symbols.is_empty() {
        if let Some(handle) = recovery_handle.as_mut() {
            update_session_state(
                handle,
                ManualImportRecoveryState::Applying,
                None,
                None,
                None,
            )?;
        }
        if let Err(error) = insert_binary_import_instruments(
            &mut connection,
            &import_exchange,
            binary_instrument_symbols.iter(),
        ) {
            if let Some(handle) = recovery_handle.as_mut() {
                let _ = update_session_state(
                    handle,
                    ManualImportRecoveryState::Failed,
                    Some(0),
                    Some(1),
                    Some(error.clone()),
                );
            }
            return Err(error);
        }
    }

    let mut binary_diagnostics = None;
    let mut changed_instruments = Vec::new();
    if let Some(folder_path) = database_file_path.parent() {
        let binary_total = aggregate_binary_records.len();
        if binary_total > 0 {
            let written_symbols = aggregate_binary_records.keys().cloned().collect::<Vec<_>>();
            changed_instruments = written_symbols
                .iter()
                .map(|symbol| (import_exchange.clone(), symbol.clone()))
                .collect();
            let binary_workers = binary_worker_count(binary_total);
            let binary_write_started = std::time::Instant::now();
            let mut binary_stats = ImportBinaryWriteStats::default();
            on_progress(
                if duplicate_mode == DuplicateMode::Overwrite {
                    PARSE_PROGRESS_MAX
                } else {
                    BINARY_FILTER_PROGRESS_MAX
                },
                format!("Writing binary EOD 0/{} symbols", binary_total),
            );

            let write_results = match write_binary_records_parallel(
                folder_path,
                &import_exchange,
                aggregate_binary_records,
                |completed, total, symbol| {
                    on_progress(
                        map_stage_progress(
                            completed,
                            total,
                            if duplicate_mode == DuplicateMode::Overwrite {
                                PARSE_PROGRESS_MAX
                            } else {
                                BINARY_FILTER_PROGRESS_MAX
                            },
                            BINARY_PROGRESS_MAX,
                        ),
                        format!(
                            "Writing binary EOD {}/{} symbols ({})",
                            completed, total, symbol
                        ),
                    );
                },
            ) {
                Ok(results) => results,
                Err(error) => {
                    if let Some(handle) = recovery_handle.as_mut() {
                        let _ = update_session_state(
                            handle,
                            ManualImportRecoveryState::Failed,
                            Some(0),
                            Some(1),
                            Some(error.clone()),
                        );
                    }
                    return Err(error);
                }
            };

            for result in write_results {
                binary_stats.record(&result);
                if let Some(err_msg) = result.error {
                    aggregate_rows_error += 1;
                    if aggregate_errors.len() < 50 {
                        crate::runtime::log_data_path_event("WARN", &err_msg);
                        aggregate_errors.push(err_msg);
                    }
                }
            }
            // UX-22: the watchlist asks the index for the newest day of the exchange. The prices are
            // saved already, so a failure here is only written down.
            if let Err(error) = BinaryStateIndex::refresh_written_symbols(
                folder_path,
                &import_exchange,
                &written_symbols,
            ) {
                crate::runtime::log_data_path_event(
                    "WARN",
                    &format!("Binary state index was not refreshed after Manual Import: {error}"),
                );
            }
            let binary_write_ms = binary_write_started.elapsed().as_millis();
            binary_diagnostics = Some(binary_stats.finish(
                binary_workers,
                parse_prepare_ms,
                binary_filter_ms,
                binary_write_ms,
            ));
        }
    }

    if let Some(handle) = recovery_handle.as_mut() {
        let final_state = if aggregate_rows_error == 0 {
            ManualImportRecoveryState::Applied
        } else {
            ManualImportRecoveryState::Failed
        };
        update_session_state(
            handle,
            final_state,
            Some(aggregate_rows_inserted),
            Some(aggregate_rows_error),
            if aggregate_rows_error == 0 {
                None
            } else {
                Some(format!(
                    "Manual Import completed with {} binary error(s).",
                    aggregate_rows_error
                ))
            },
        )?;
    }
    let recovery_session = recovery_handle.as_ref().map(summary_from_handle);
    if aggregate_rows_error == 0 {
        if let Err(error) = apply.finish_known_consistent() {
            crate::runtime::log_data_path_event(
                "WARN",
                &format!("Manual Import coordination remains pending: {error}"),
            );
        }
    }

    on_progress(100, "Import complete".to_string());

    Ok(ImportResult {
        success: aggregate_rows_error == 0,
        rows_read: aggregate_rows_read,
        rows_inserted: aggregate_rows_inserted,
        rows_skipped: aggregate_rows_skipped,
        rows_error: aggregate_rows_error,
        symbol_count: aggregate_symbols.len(),
        date_range: match (min_date, max_date) {
            (Some(from), Some(to)) => Some(ImportDateRange { from, to }),
            _ => None,
        },
        sample_symbols,
        errors: aggregate_errors,
        duration_ms: started_at.elapsed().as_millis(),
        binary_diagnostics,
        recovery_session,
        changed_instruments,
    })
}

fn manual_import_exchange(value: Option<&str>) -> AppResult<String> {
    value
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_uppercase)
        .ok_or_else(|| "Select an exchange before importing prices.".to_string())
}

fn default_series_for_exchange(exchange: &str) -> Option<&'static str> {
    if exchange.eq_ignore_ascii_case("NSE") {
        Some("EQ")
    } else {
        None
    }
}

fn import_single_file<F>(
    connection: &mut Connection,
    options: &ImportOptionsInput,
    file_path: &Path,
    on_progress: F,
) -> AppResult<SingleFileResult>
where
    F: Fn(u64, String),
{
    let first_line = read_first_non_empty_lines(file_path, 1)?
        .first()
        .cloned()
        .unwrap_or_default();
    let delimiter = options
        .delimiter
        .as_deref()
        .and_then(|value| value.chars().next())
        .filter(|value| [',', '\t', ';'].contains(value))
        .unwrap_or_else(|| detect_delimiter(&first_line));
    let exchange = manual_import_exchange(options.exchange.as_deref())?;
    let default_series = default_series_for_exchange(&exchange);
    let duplicate_mode = parse_duplicate_mode(options.on_duplicate.as_deref());
    let trim_whitespace = options.trim_whitespace.unwrap_or(true);
    let file_handle = File::open(file_path).map_err(|error| error.to_string())?;
    let reader = BufReader::new(file_handle);
    let total_bytes = fs::metadata(file_path)
        .map_err(|error| error.to_string())?
        .len()
        .max(1);

    let storage_mode = get_price_storage_mode(connection)?;
    let binary_only = storage_mode == PriceStorageMode::Binary;

    let transaction = connection
        .transaction()
        .map_err(|error| error.to_string())?;
    let mut insert_instrument = transaction
        .prepare(
            "
              INSERT OR IGNORE INTO instruments (symbol, exchange, name, series)
              VALUES (?, ?, ?, ?)
            ",
        )
        .map_err(|error| error.to_string())?;
    let mut insert_ignore = transaction
        .prepare(
            "
              INSERT OR IGNORE INTO eod_prices (symbol, exchange, date, open, high, low, close, volume, open_interest)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            ",
        )
        .map_err(|error| error.to_string())?;
    let mut upsert = transaction
        .prepare(
            "
              INSERT INTO eod_prices (symbol, exchange, date, open, high, low, close, volume, open_interest)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(symbol, exchange, date) DO UPDATE SET
                open = excluded.open,
                high = excluded.high,
                low = excluded.low,
                close = excluded.close,
                volume = excluded.volume,
                open_interest = excluded.open_interest
            ",
        )
        .map_err(|error| error.to_string())?;
    let mut insert_strict = transaction
        .prepare(
            "
              INSERT INTO eod_prices (symbol, exchange, date, open, high, low, close, volume, open_interest)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            ",
        )
        .map_err(|error| error.to_string())?;

    let mut field_map = default_header_map();
    let mut header_handled = false;
    let mut rows_read = 0_usize;
    let mut rows_inserted = 0_usize;
    let mut rows_skipped = 0_usize;
    let mut rows_error = 0_usize;
    let mut min_date = None;
    let mut max_date = None;
    let mut symbols = HashSet::<String>::new();
    let mut errors = Vec::<String>::new();
    let mut bytes_read = 0_u64;

    let mut binary_records = HashMap::<String, Vec<EodRecord>>::new();

    for line_result in reader.lines() {
        let raw_line = line_result.map_err(|error| error.to_string())?;
        bytes_read += raw_line.len() as u64 + 1;
        if raw_line.trim().is_empty() {
            continue;
        }

        let mut fields = split_delimited_line(&raw_line, delimiter);
        if trim_whitespace {
            fields = fields
                .into_iter()
                .map(|value| value.trim().to_string())
                .collect();
        }

        if !header_handled {
            header_handled = true;
            let has_header = options.has_header.unwrap_or_else(|| detect_header(&fields));
            if has_header {
                field_map = build_header_map(&fields);
                continue;
            }
        }

        rows_read += 1;
        match parse_row(
            &fields,
            field_map,
            &exchange,
            parse_date_format(options.date_format.as_deref()),
        ) {
            Ok(parsed) => {
                let symbol_key = format!("{}:{}", parsed.exchange, parsed.symbol);
                symbols.insert(symbol_key);
                if min_date
                    .as_ref()
                    .map(|value| parsed.date < *value)
                    .unwrap_or(true)
                {
                    min_date = Some(parsed.date.clone());
                }
                if max_date
                    .as_ref()
                    .map(|value| parsed.date > *value)
                    .unwrap_or(true)
                {
                    max_date = Some(parsed.date.clone());
                }

                if !binary_only {
                    insert_instrument
                        .execute(params![
                            &parsed.symbol,
                            &parsed.exchange,
                            &parsed.symbol,
                            default_series
                        ])
                        .map_err(|error| error.to_string())?;
                }

                let execute_result = if binary_only {
                    Ok(1)
                } else {
                    match duplicate_mode {
                        DuplicateMode::Skip => insert_ignore.execute(params![
                            &parsed.symbol,
                            &parsed.exchange,
                            &parsed.date,
                            parsed.open,
                            parsed.high,
                            parsed.low,
                            parsed.close,
                            parsed.volume,
                            parsed.open_interest,
                        ]),
                        DuplicateMode::Overwrite => upsert.execute(params![
                            &parsed.symbol,
                            &parsed.exchange,
                            &parsed.date,
                            parsed.open,
                            parsed.high,
                            parsed.low,
                            parsed.close,
                            parsed.volume,
                            parsed.open_interest,
                        ]),
                        DuplicateMode::Error => insert_strict.execute(params![
                            &parsed.symbol,
                            &parsed.exchange,
                            &parsed.date,
                            parsed.open,
                            parsed.high,
                            parsed.low,
                            parsed.close,
                            parsed.volume,
                            parsed.open_interest,
                        ]),
                    }
                };

                match execute_result {
                    Ok(changes) => {
                        if !binary_only && duplicate_mode == DuplicateMode::Skip && changes == 0 {
                            rows_skipped += 1;
                        } else {
                            rows_inserted += 1;

                            // Collect for binary dual-write
                            binary_records
                                .entry(parsed.symbol.clone())
                                .or_default()
                                .push(EodRecord {
                                    date: date_to_u32(&parsed.date),
                                    flags: 0,
                                    open: (parsed.open * DEFAULT_SCALE as f64).round() as i64,
                                    high: (parsed.high * DEFAULT_SCALE as f64).round() as i64,
                                    low: (parsed.low * DEFAULT_SCALE as f64).round() as i64,
                                    close: (parsed.close * DEFAULT_SCALE as f64).round() as i64,
                                    prev_close: 0,
                                    volume: parsed.volume as u64,
                                    oi: parsed.open_interest as u64,
                                });
                        }
                    }
                    Err(error) => {
                        rows_error += 1;
                        if errors.len() < 20 {
                            errors.push(error.to_string());
                        }
                        if duplicate_mode == DuplicateMode::Error {
                            return Err(error.to_string());
                        }
                    }
                }
            }
            Err(error) => {
                rows_error += 1;
                if errors.len() < 20 {
                    errors.push(error);
                }
                if duplicate_mode == DuplicateMode::Error {
                    return Err(errors
                        .last()
                        .cloned()
                        .unwrap_or_else(|| "Import failed.".to_string()));
                }
            }
        }

        if rows_read.is_multiple_of(ROW_PROGRESS_INTERVAL) {
            on_progress(
                bytes_read,
                format!(
                    "Parsed {} rows, queued {} symbols",
                    rows_read,
                    binary_records.len()
                ),
            );
        }
    }

    drop(insert_instrument);
    drop(insert_ignore);
    drop(upsert);
    drop(insert_strict);
    transaction.commit().map_err(|error| error.to_string())?;
    on_progress(
        total_bytes,
        format!(
            "Committed {} rows, queued {} symbols",
            rows_inserted,
            binary_records.len()
        ),
    );

    Ok(SingleFileResult {
        rows_read,
        rows_inserted,
        rows_skipped,
        rows_error,
        symbols,
        min_date,
        max_date,
        errors,
        binary_records,
    })
}

fn insert_binary_import_instruments<'a, I>(
    connection: &mut Connection,
    exchange: &str,
    symbols: I,
) -> AppResult<()>
where
    I: IntoIterator<Item = &'a String>,
{
    let default_series = default_series_for_exchange(exchange);
    let transaction = connection
        .transaction()
        .map_err(|error| error.to_string())?;
    {
        let mut statement = transaction
            .prepare(
                "
                INSERT OR IGNORE INTO instruments (symbol, exchange, name, series)
                VALUES (?, ?, ?, ?)
                ",
            )
            .map_err(|error| error.to_string())?;
        let mut ordered = symbols.into_iter().cloned().collect::<Vec<_>>();
        ordered.sort();
        ordered.dedup();
        for symbol in ordered {
            statement
                .execute(params![symbol, exchange, symbol, default_series])
                .map_err(|error| error.to_string())?;
        }
    }
    transaction.commit().map_err(|error| error.to_string())
}

fn map_parse_progress(completed_bytes: u64, total_bytes: u64) -> u32 {
    (((completed_bytes as f64 / total_bytes.max(1) as f64) * PARSE_PROGRESS_MAX as f64)
        .round()
        .clamp(0.0, PARSE_PROGRESS_MAX as f64)) as u32
}

fn map_stage_progress(
    completed_items: usize,
    total_items: usize,
    start_progress: u32,
    end_progress: u32,
) -> u32 {
    if total_items == 0 {
        return start_progress;
    }

    let progress_span = end_progress.saturating_sub(start_progress);
    let progress = start_progress as f64
        + ((completed_items as f64 / total_items as f64) * progress_span as f64);
    progress
        .round()
        .clamp(start_progress as f64, end_progress as f64) as u32
}

fn binary_worker_count(total_symbols: usize) -> usize {
    let available = thread::available_parallelism()
        .map(|count| count.get())
        .unwrap_or(1);
    total_symbols
        .min(available.min(MAX_BINARY_IMPORT_WORKERS))
        .max(1)
}

fn filter_binary_records_for_mode<F>(
    folder_path: &Path,
    exchange: &str,
    duplicate_mode: DuplicateMode,
    binary_records: HashMap<String, Vec<EodRecord>>,
    on_progress: F,
) -> AppResult<(HashMap<String, Vec<EodRecord>>, usize)>
where
    F: Fn(usize, usize, &str),
{
    let mut filtered_records = HashMap::<String, Vec<EodRecord>>::new();
    let mut skipped_rows = 0_usize;
    let mut ordered_records = binary_records.into_iter().collect::<Vec<_>>();
    ordered_records.sort_by(|left, right| left.0.cmp(&right.0));
    let total_symbols = ordered_records.len();

    if total_symbols == 0 {
        return Ok((filtered_records, skipped_rows));
    }

    if duplicate_mode == DuplicateMode::Overwrite {
        for (index, (symbol, mut records)) in ordered_records.into_iter().enumerate() {
            records.sort_by_key(|record| record.date);
            if !records.is_empty() {
                filtered_records.insert(symbol.clone(), records);
            }
            on_progress(index + 1, total_symbols, &symbol);
        }
        return Ok((filtered_records, skipped_rows));
    }

    let worker_count = binary_worker_count(total_symbols);
    let queue = Arc::new(Mutex::new(VecDeque::from(ordered_records)));
    let folder_path = folder_path.to_path_buf();
    let exchange = exchange.to_string();
    let (result_tx, result_rx) = mpsc::channel::<BinaryFilterResult>();
    let mut handles = Vec::with_capacity(worker_count);

    for _ in 0..worker_count {
        let queue = Arc::clone(&queue);
        let result_tx = result_tx.clone();
        let folder_path = folder_path.clone();
        let exchange = exchange.clone();
        handles.push(thread::spawn(move || loop {
            let next_item = {
                let mut queue = queue.lock().expect("binary filter queue poisoned");
                queue.pop_front()
            };

            let Some((symbol, mut records)) = next_item else {
                break;
            };

            records.sort_by_key(|record| record.date);
            let result = filter_binary_records_for_symbol(
                &folder_path,
                &exchange,
                duplicate_mode,
                symbol,
                records,
            );
            if result_tx.send(result).is_err() {
                break;
            }
        }));
    }
    drop(result_tx);

    let mut completed_symbols = 0_usize;
    let mut first_error: Option<String> = None;
    for _ in 0..total_symbols {
        let result = result_rx
            .recv()
            .map_err(|error| format!("Binary filter worker failure: {}", error))?;
        completed_symbols += 1;
        on_progress(completed_symbols, total_symbols, &result.symbol);

        if let Some(error) = result.error {
            if first_error.is_none() {
                first_error = Some(error);
            }
            continue;
        }

        skipped_rows += result.skipped_rows;
        if !result.records.is_empty() {
            filtered_records.insert(result.symbol, result.records);
        }
    }

    for handle in handles {
        handle
            .join()
            .map_err(|_| "Binary filter worker panicked".to_string())?;
    }

    if let Some(error) = first_error {
        return Err(error);
    }

    Ok((filtered_records, skipped_rows))
}

fn filter_binary_records_for_symbol(
    folder_path: &Path,
    exchange: &str,
    duplicate_mode: DuplicateMode,
    symbol: String,
    records: Vec<EodRecord>,
) -> BinaryFilterResult {
    let bin_path = match crate::database::storage_paths::eod_path(folder_path, exchange, &symbol) {
        Ok(path) => path,
        Err(error) => {
            return BinaryFilterResult {
                symbol,
                records: Vec::new(),
                skipped_rows: 0,
                error: Some(error),
            }
        }
    };

    if !bin_path.exists() {
        return BinaryFilterResult {
            symbol,
            records,
            skipped_rows: 0,
            error: None,
        };
    }

    let existing = match BinaryEodFile::open(&bin_path) {
        Ok(existing) => existing,
        Err(error) => {
            return BinaryFilterResult {
                symbol: symbol.clone(),
                records: Vec::new(),
                skipped_rows: 0,
                error: Some(format!(
                    "Failed to inspect binary EOD for {}:{}: {}: {}",
                    exchange,
                    symbol,
                    bin_path.display(),
                    error
                )),
            }
        }
    };

    match duplicate_mode {
        DuplicateMode::Error => match existing.filter_records_against_existing(records.clone()) {
            Ok((_, skipped_count)) if skipped_count > 0 => BinaryFilterResult {
                symbol: symbol.clone(),
                records: Vec::new(),
                skipped_rows: 0,
                error: Some(format!(
                    "Duplicate row exists in binary EOD for {}:{}",
                    exchange, symbol
                )),
            },
            Ok(_) => BinaryFilterResult {
                symbol,
                records,
                skipped_rows: 0,
                error: None,
            },
            Err(error) => BinaryFilterResult {
                symbol: symbol.clone(),
                records: Vec::new(),
                skipped_rows: 0,
                error: Some(format!(
                    "Failed to inspect binary EOD for {}:{}: {}: {}",
                    exchange,
                    symbol,
                    bin_path.display(),
                    error
                )),
            },
        },
        DuplicateMode::Skip => match existing.filter_records_against_existing(records) {
            Ok((filtered, skipped_count)) => BinaryFilterResult {
                symbol,
                records: filtered,
                skipped_rows: skipped_count,
                error: None,
            },
            Err(error) => BinaryFilterResult {
                symbol: symbol.clone(),
                records: Vec::new(),
                skipped_rows: 0,
                error: Some(format!(
                    "Failed to inspect binary EOD for {}:{}: {}: {}",
                    exchange,
                    symbol,
                    bin_path.display(),
                    error
                )),
            },
        },
        DuplicateMode::Overwrite => BinaryFilterResult {
            symbol,
            records,
            skipped_rows: 0,
            error: None,
        },
    }
}

fn write_binary_records_parallel<F>(
    folder_path: &Path,
    exchange: &str,
    binary_records: HashMap<String, Vec<EodRecord>>,
    on_progress: F,
) -> AppResult<Vec<BinaryWriteResult>>
where
    F: Fn(usize, usize, &str),
{
    let mut ordered_records = binary_records.into_iter().collect::<Vec<_>>();
    ordered_records.sort_by(|left, right| left.0.cmp(&right.0));
    let total_symbols = ordered_records.len();
    if total_symbols == 0 {
        return Ok(Vec::new());
    }

    if total_symbols == 1 {
        let (symbol, records) = ordered_records.pop().unwrap();
        let result =
            write_binary_records_for_symbol(folder_path, exchange, symbol.clone(), records);
        on_progress(1, 1, &symbol);
        return Ok(vec![result]);
    }

    let worker_count = binary_worker_count(total_symbols);
    let queue = Arc::new(Mutex::new(VecDeque::from(ordered_records)));
    let folder_path = folder_path.to_path_buf();
    let exchange = exchange.to_string();
    let (result_tx, result_rx) = mpsc::channel::<BinaryWriteResult>();
    let mut handles = Vec::with_capacity(worker_count);

    for _ in 0..worker_count {
        let queue = Arc::clone(&queue);
        let result_tx = result_tx.clone();
        let folder_path = folder_path.clone();
        let exchange = exchange.clone();
        handles.push(thread::spawn(move || loop {
            let next_item = {
                let mut queue = queue.lock().expect("binary write queue poisoned");
                queue.pop_front()
            };

            let Some((symbol, records)) = next_item else {
                break;
            };

            let result = write_binary_records_for_symbol(&folder_path, &exchange, symbol, records);
            if result_tx.send(result).is_err() {
                break;
            }
        }));
    }
    drop(result_tx);

    let mut results = Vec::with_capacity(total_symbols);
    for completed in 1..=total_symbols {
        let result = result_rx
            .recv()
            .map_err(|error| format!("Binary write worker failure: {}", error))?;
        on_progress(completed, total_symbols, &result.symbol);
        results.push(result);
    }

    for handle in handles {
        handle
            .join()
            .map_err(|_| "Binary write worker panicked".to_string())?;
    }

    Ok(results)
}

fn write_binary_records_for_symbol(
    folder_path: &Path,
    exchange: &str,
    symbol: String,
    records: Vec<EodRecord>,
) -> BinaryWriteResult {
    let bin_path = folder_path
        .join("eod_data")
        .join(exchange)
        .join(format!("{symbol}.eod"));
    let write_started = std::time::Instant::now();
    match crate::database::data_feed_host::ingest_prepared_binary_bars(
        folder_path,
        "core-manual-import",
        exchange,
        &symbol,
        records,
        crate::database::binary_eod::BinaryWriteDurability::Immediate,
        None,
    ) {
        Ok(result) => BinaryWriteResult {
            symbol,
            error: None,
            stats: result.stats,
            diagnostics: result.diagnostics,
        },
        Err(error) => {
            let mut diagnostics = BinaryWriteDiagnostics::default();
            diagnostics.total_us = write_started.elapsed().as_micros();
            BinaryWriteResult {
                symbol: symbol.clone(),
                error: Some(format!(
                    "Binary write failure for {}:{}: {}: {}",
                    exchange,
                    symbol,
                    bin_path.display(),
                    error
                )),
                stats: BinaryAppendMergeStats::default(),
                diagnostics,
            }
        }
    }
}

fn summarize_binary_records(
    exchange: &str,
    binary_records: &HashMap<String, Vec<EodRecord>>,
) -> (
    usize,
    HashSet<String>,
    Vec<ImportSampleSymbol>,
    Option<String>,
    Option<String>,
) {
    let mut rows_inserted = 0_usize;
    let mut symbols = HashSet::<String>::new();
    let mut sample_symbols = Vec::<ImportSampleSymbol>::new();
    let mut min_date: Option<String> = None;
    let mut max_date: Option<String> = None;

    let mut ordered_symbols = binary_records.keys().cloned().collect::<Vec<_>>();
    ordered_symbols.sort();

    for symbol in ordered_symbols {
        let Some(records) = binary_records.get(&symbol) else {
            continue;
        };
        if records.is_empty() {
            continue;
        }

        rows_inserted += records.len();
        symbols.insert(format!("{}:{}", exchange, symbol));
        if sample_symbols.len() < 8 {
            sample_symbols.push(ImportSampleSymbol {
                symbol: symbol.clone(),
                exchange: exchange.to_string(),
            });
        }

        if let Some(first) = records.first() {
            let date = u32_to_date(first.date);
            if min_date.as_ref().map(|value| date < *value).unwrap_or(true) {
                min_date = Some(date);
            }
        }

        if let Some(last) = records.last() {
            let date = u32_to_date(last.date);
            if max_date.as_ref().map(|value| date > *value).unwrap_or(true) {
                max_date = Some(date);
            }
        }
    }

    (rows_inserted, symbols, sample_symbols, min_date, max_date)
}

fn parse_duplicate_mode(value: Option<&str>) -> DuplicateMode {
    match value.unwrap_or("skip").trim().to_lowercase().as_str() {
        "overwrite" => DuplicateMode::Overwrite,
        "error" => DuplicateMode::Error,
        _ => DuplicateMode::Skip,
    }
}

fn parse_date_format(value: Option<&str>) -> DateFormat {
    match value.unwrap_or("auto").trim() {
        "YYYYMMDD" => DateFormat::YyyyMmDdCompact,
        "YYYY-MM-DD" => DateFormat::YyyyDashMmDashDd,
        "YYYY/MM/DD" => DateFormat::YyyySlashMmSlashDd,
        "DD-MM-YYYY" => DateFormat::DdDashMmDashYyyy,
        "DD/MM/YYYY" => DateFormat::DdSlashMmSlashYyyy,
        "DD-MMM-YYYY" => DateFormat::DdMmmYyyy,
        _ => DateFormat::Auto,
    }
}

#[cfg(all(test, feature = "plugin-india-bhavcopy"))]
fn reject_unreviewed_nifty(path: &Path, options: &ImportOptionsInput) -> AppResult<()> {
    crate::india_plugins::register_builtin_plugins();
    let import_exchange = manual_import_exchange(options.exchange.as_deref())?;
    evaluate_pre_import_guards(
        path,
        options,
        &import_exchange,
        &[path.to_string_lossy().to_string()],
        crate::plugin_host::global_registry(),
        true,
    )
}

#[cfg(all(test, feature = "plugin-india-bhavcopy"))]
fn require_manual_security_headers_safe(first: &str, delimiter: char) -> AppResult<()> {
    crate::india_plugins::register_builtin_plugins();
    let ctx = PreImportContext {
        exchange: "NSE".to_string(),
        source_file: None,
        headers: split_delimited_line(first, delimiter),
        sample_symbols: Vec::new(),
        ..Default::default()
    };
    match crate::plugin_host::global_registry()
        .evaluate_pre_import(&ctx)
        .map_err(|error| error.to_string())?
    {
        PreImportDecision::Allow => Ok(()),
        PreImportDecision::Reject { reason } | PreImportDecision::RequireReview { reason } => {
            Err(reason)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::set_price_storage_mode;
    use eod_plugin_sdk::v1::{
        EodBackendPlugin, HostContext, PluginError, PluginManifestV1, PluginResult, PreImportHook,
        HOST_API_VERSION_V1,
    };
    use rusqlite::OptionalExtension;
    use serde_json::Value;
    use std::io::Write;
    use tempfile::tempdir;

    struct CustomPreImportHook {
        decision: PreImportDecision,
    }

    impl PreImportHook for CustomPreImportHook {
        fn evaluate_import(&self, _ctx: &PreImportContext) -> PluginResult<PreImportDecision> {
            Ok(self.decision.clone())
        }
    }

    struct CustomPreImportPlugin {
        manifest: PluginManifestV1,
        hook: CustomPreImportHook,
    }

    impl EodBackendPlugin for CustomPreImportPlugin {
        fn manifest(&self) -> &PluginManifestV1 {
            &self.manifest
        }

        fn handle_command(
            &self,
            _ctx: &HostContext<'_>,
            action: &str,
            _payload: Value,
        ) -> PluginResult<Value> {
            Err(PluginError::unsupported_action(self.manifest.id, action))
        }

        fn pre_import_hook(&self) -> Option<&dyn PreImportHook> {
            Some(&self.hook)
        }
    }

    fn make_hook_registry(id: &'static str, decision: PreImportDecision) -> BackendPluginRegistry {
        let registry = BackendPluginRegistry::new();
        registry
            .register_plugin(Arc::new(CustomPreImportPlugin {
                manifest: PluginManifestV1 {
                    id,
                    name: "PreImport Test Plugin",
                    version: "0.1.0",
                    host_api: HOST_API_VERSION_V1,
                    menus: Vec::new(),
                    managed_db_dirs: Vec::new(),
                    protected_settings: Vec::new(),
                    mutating_actions: Vec::new(),
                },
                hook: CustomPreImportHook { decision },
            }))
            .unwrap();
        registry
    }

    #[test]
    fn p1b_registered_pre_import_hook_reject_blocks_before_database_writes() {
        let dir = tempdir().unwrap();
        let db = dir.path().join("test.db");
        let conn = setup_test_db(&db);
        set_price_storage_mode(&conn, PriceStorageMode::Binary).unwrap();
        let file = dir.path().join("nasdaq.csv");
        fs::write(
            &file,
            "Symbol,Date,Open,High,Low,Close,Volume\nAAPL,2024-01-02,185,188,184,187,50000\n",
        )
        .unwrap();
        let options = ImportOptionsInput {
            file_paths: vec![file.to_string_lossy().into()],
            exchange: Some("NASDAQ".into()),
            has_header: Some(true),
            date_format: Some("YYYY-MM-DD".into()),
            delimiter: Some(",".into()),
            on_duplicate: Some("skip".into()),
            trim_whitespace: Some(true),
            allow_exchange_mismatch: None,
        };
        let registry = make_hook_registry(
            "reject-hook-plugin",
            PreImportDecision::Reject {
                reason: "Blocked by plugin policy".to_string(),
            },
        );
        let err = import_csv_internal_with_registry(&db, &options, &registry, true, |_, _| {})
            .unwrap_err();
        assert!(err.contains("Blocked by plugin policy"));
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM instruments", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
        assert!(!dir.path().join("eod_data").exists());
    }

    #[test]
    fn p1b_registered_pre_import_hook_require_review_blocks_before_database_writes() {
        let dir = tempdir().unwrap();
        let db = dir.path().join("test.db");
        let conn = setup_test_db(&db);
        set_price_storage_mode(&conn, PriceStorageMode::Binary).unwrap();
        let file = dir.path().join("crypto.csv");
        fs::write(
            &file,
            "Symbol,Date,Open,High,Low,Close,Volume\nBTCUSD,2024-01-02,44000,45000,43500,44800,1200\n",
        )
        .unwrap();
        let options = ImportOptionsInput {
            file_paths: vec![file.to_string_lossy().into()],
            exchange: Some("CRYPTO".into()),
            has_header: Some(true),
            date_format: Some("YYYY-MM-DD".into()),
            delimiter: Some(",".into()),
            on_duplicate: Some("skip".into()),
            trim_whitespace: Some(true),
            allow_exchange_mismatch: None,
        };
        let registry = make_hook_registry(
            "review-hook-plugin",
            PreImportDecision::RequireReview {
                reason: "Manual review required for venue".to_string(),
            },
        );
        let err = import_csv_internal_with_registry(&db, &options, &registry, true, |_, _| {})
            .unwrap_err();
        assert!(err.contains("Manual review required for venue"));
        assert!(!dir.path().join("eod_data").exists());
    }

    #[test]
    fn p1b_non_indian_exchange_import_passes_pre_import_hooks_and_writes_binary() {
        let dir = tempdir().unwrap();
        let db = dir.path().join("test.db");
        let conn = setup_test_db(&db);
        set_price_storage_mode(&conn, PriceStorageMode::Binary).unwrap();
        drop(conn);

        let file = dir.path().join("nasdaq.csv");
        fs::write(
            &file,
            "Symbol,Date,Open,High,Low,Close,Volume\nAAPL,2024-01-02,185,188,184,187,50000\n",
        )
        .unwrap();
        let options = ImportOptionsInput {
            file_paths: vec![file.to_string_lossy().into()],
            exchange: Some("NASDAQ".into()),
            has_header: Some(true),
            date_format: Some("YYYY-MM-DD".into()),
            delimiter: Some(",".into()),
            on_duplicate: Some("skip".into()),
            trim_whitespace: Some(true),
            allow_exchange_mismatch: None,
        };
        let registry = make_hook_registry("allow-hook-plugin", PreImportDecision::Allow);
        let result =
            import_csv_internal_with_registry(&db, &options, &registry, true, |_, _| {}).unwrap();
        assert!(result.success);
        assert_eq!(result.rows_inserted, 1);

        let conn = Connection::open(&db).unwrap();
        let series: Option<String> = conn
            .query_row(
                "SELECT series FROM instruments WHERE exchange = 'NASDAQ' AND symbol = 'AAPL'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(
            series, None,
            "Non-NSE manual imports must not be stamped with Indian 'EQ' series"
        );
    }

    #[cfg(feature = "plugin-india-bhavcopy")]
    #[test]
    fn p2a2_imports_delegates_india_guards_to_plugin_and_allows_reviewed_nifty() {
        let dir = tempdir().unwrap();
        let db = dir.path().join("test.db");
        let conn = setup_test_db(&db);
        set_price_storage_mode(&conn, PriceStorageMode::Binary).unwrap();
        drop(conn);

        let registry = BackendPluginRegistry::new();
        crate::india_plugins::register_builtin_plugins_into(&registry).unwrap();

        let series_csv = dir.path().join("nse_series.csv");
        fs::write(
            &series_csv,
            "SYMBOL,SERIES,DATE,OPEN,HIGH,LOW,CLOSE,VOLUME\nSBIN,EQ,2024-01-02,600,610,595,605,1000\n",
        )
        .unwrap();
        let series_options = ImportOptionsInput {
            file_paths: vec![series_csv.to_string_lossy().into()],
            exchange: Some("NSE".into()),
            has_header: Some(true),
            date_format: Some("YYYY-MM-DD".into()),
            delimiter: Some(",".into()),
            on_duplicate: Some("skip".into()),
            trim_whitespace: Some(true),
            allow_exchange_mismatch: None,
        };
        let series_err =
            import_csv_internal_with_registry(&db, &series_options, &registry, true, |_, _| {})
                .unwrap_err();
        assert!(series_err.contains("Bhavcopy security admission"));

        let nifty_csv = dir.path().join("nifty_reviewed.csv");
        fs::write(
            &nifty_csv,
            "symbol,date,open,high,low,close,volume\nNIFTY,2024-01-02,21700,21800,21600,21750,0\n",
        )
        .unwrap();
        let nifty_options = ImportOptionsInput {
            file_paths: vec![nifty_csv.to_string_lossy().into()],
            exchange: Some("NSE_INDEX".into()),
            has_header: Some(true),
            date_format: Some("YYYY-MM-DD".into()),
            delimiter: Some(",".into()),
            on_duplicate: Some("skip".into()),
            trim_whitespace: Some(true),
            allow_exchange_mismatch: None,
        };
        let nifty_err =
            import_csv_internal_with_registry(&db, &nifty_options, &registry, true, |_, _| {})
                .unwrap_err();
        assert!(nifty_err.contains("Historical Review"));

        let reviewed_result =
            import_csv_internal_reviewed_nifty(&db, &nifty_options, |_, _| {}).unwrap();
        assert!(reviewed_result.success);
        assert_eq!(reviewed_result.rows_inserted, 1);
    }

    #[cfg(not(feature = "plugin-india-bhavcopy"))]
    #[test]
    fn p2a2_without_india_feature_imports_core_stays_market_agnostic() {
        let dir = tempdir().unwrap();
        let db = dir.path().join("test.db");
        let conn = setup_test_db(&db);
        set_price_storage_mode(&conn, PriceStorageMode::Binary).unwrap();
        drop(conn);

        let series_csv = dir.path().join("nse_series.csv");
        fs::write(
            &series_csv,
            "SYMBOL,SERIES,DATE,OPEN,HIGH,LOW,CLOSE,VOLUME\nSBIN,EQ,2024-01-02,600,610,595,605,1000\n",
        )
        .unwrap();
        let series_options = ImportOptionsInput {
            file_paths: vec![series_csv.to_string_lossy().into()],
            exchange: Some("NSE".into()),
            has_header: Some(true),
            date_format: Some("YYYY-MM-DD".into()),
            delimiter: Some(",".into()),
            on_duplicate: Some("skip".into()),
            trim_whitespace: Some(true),
            allow_exchange_mismatch: None,
        };
        let series_result = import_csv_internal(&db, &series_options, |_, _| {}).unwrap();
        assert!(series_result.success);
        assert_eq!(series_result.rows_inserted, 1);

        let nifty_csv = dir.path().join("nifty_index.csv");
        fs::write(
            &nifty_csv,
            "symbol,date,open,high,low,close,volume\nCNX Nifty,2024-01-02,100,110,90,105,0\n",
        )
        .unwrap();
        let nifty_options = ImportOptionsInput {
            file_paths: vec![nifty_csv.to_string_lossy().into()],
            exchange: Some("NSE_INDEX".into()),
            has_header: Some(true),
            date_format: Some("YYYY-MM-DD".into()),
            delimiter: Some(",".into()),
            on_duplicate: Some("skip".into()),
            trim_whitespace: Some(true),
            allow_exchange_mismatch: None,
        };
        let nifty_result = import_csv_internal(&db, &nifty_options, |_, _| {}).unwrap();
        assert!(nifty_result.success);
        assert_eq!(nifty_result.rows_inserted, 1);
    }

    #[cfg(feature = "plugin-india-bhavcopy")]
    #[test]
    fn unreviewed_nifty_manual_csv_is_rejected_before_metadata_changes() {
        let dir = tempdir().unwrap();
        let db = dir.path().join("test.db");
        let c = setup_test_db(&db);
        set_price_storage_mode(&c, PriceStorageMode::Binary).unwrap();
        let file = dir.path().join("history.csv");
        fs::write(
            &file,
            "symbol,date,open,high,low,close,volume\nCNX Nifty,2024-01-02,100,110,90,105,0\n",
        )
        .unwrap();
        let options = ImportOptionsInput {
            file_paths: vec![file.to_string_lossy().into()],
            exchange: Some("NSE_INDEX".into()),
            has_header: Some(true),
            date_format: None,
            delimiter: None,
            on_duplicate: Some("overwrite".into()),
            trim_whitespace: Some(true),
            allow_exchange_mismatch: None,
        };
        assert!(import_csv_internal(&db, &options, |_, _| {})
            .unwrap_err()
            .contains("Historical Review"));
        assert_eq!(
            c.query_row("SELECT COUNT(*) FROM instruments", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
        assert!(!dir.path().join("eod_data").exists());
    }

    #[cfg(feature = "plugin-india-bhavcopy")]
    #[test]
    fn unreviewed_nifty_padded_exchange_is_rejected_before_database_changes() {
        let dir = tempdir().unwrap();
        let db = dir.path().join("test.db");
        let connection = setup_test_db(&db);
        set_price_storage_mode(&connection, PriceStorageMode::Binary).unwrap();
        let file = dir.path().join("history.csv");
        fs::write(
            &file,
            "Symbol,Date,Open,High,Low,Close\nCNX Nifty,2024-01-02,100,110,90,105\n",
        )
        .unwrap();
        let before = fs::read(&db).unwrap();
        let mut options = ImportOptionsInput {
            file_paths: vec![file.to_string_lossy().into()],
            exchange: Some(" NSE_INDEX ".into()),
            has_header: Some(true),
            date_format: None,
            delimiter: None,
            on_duplicate: Some("overwrite".into()),
            trim_whitespace: Some(true),
            allow_exchange_mismatch: None,
        };
        for exchange in [" NSE_INDEX ", "\tnSe_InDeX\n"] {
            options.exchange = Some(exchange.into());
            let error = import_csv_internal(&db, &options, |_, _| {}).unwrap_err();
            assert!(error.contains("Historical Review"), "{exchange:?}: {error}");
        }
        for table in ["instruments", "eod_prices"] {
            let count: i64 = connection
                .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
                    row.get(0)
                })
                .unwrap();
            assert_eq!(count, 0, "Preflight must not change {table}");
        }
        assert_eq!(fs::read(&db).unwrap(), before);
        assert!(!dir.path().join("eod_data").exists());
        // The guard remains limited to NIFTY index imports.
        options.exchange = Some("NSE".into());
        assert!(reject_unreviewed_nifty(&file, &options).is_ok());
        options.exchange = Some(" NSE_INDEX ".into());
        fs::write(
            &file,
            "Symbol,Date,Open,High,Low,Close\nNIFTY BANK,2024-01-02,100,110,90,105\n",
        )
        .unwrap();
        assert!(reject_unreviewed_nifty(&file, &options).is_ok());
    }

    #[cfg(feature = "plugin-india-bhavcopy")]
    #[test]
    fn security_admission_manual_import_rejects_series_headers() {
        assert!(
            require_manual_security_headers_safe("TradDt;TckrSymb;SctySrs;ClsPric", ';').is_err()
        );
        assert!(require_manual_security_headers_safe(
            "Symbol,Date,Open,High,Low,Close,Volume",
            ','
        )
        .is_ok());
        let folder = Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .join("tmp/fixtures/ca-series-admission-tests")
            .join(format!(
                "manual-{}-{}",
                std::process::id(),
                chrono::Utc::now().timestamp_nanos_opt().unwrap()
            ));
        fs::create_dir_all(&folder).unwrap();
        let database = folder.join("market-data.sqlite3");
        let connection = setup_test_db(&database);
        let good = folder.join("a-quotes.csv");
        let unsafe_file = folder.join("z-series.csv");
        fs::write(
            &good,
            "Symbol,Date,Open,High,Low,Close,Volume\nSAFE,2014-11-20,100,110,90,105,200\n",
        )
        .unwrap();
        fs::write(&unsafe_file, "SYMBOL,SERIES,OPEN,HIGH,LOW,CLOSE,TIMESTAMP\nSBIN,N5,11300,11319.99,11295,11300.78,20-NOV-2014\n").unwrap();
        let options = ImportOptionsInput {
            file_paths: vec![
                good.to_string_lossy().into_owned(),
                unsafe_file.to_string_lossy().into_owned(),
            ],
            exchange: Some("NSE".into()),
            has_header: Some(false),
            date_format: None,
            delimiter: Some(",".into()),
            on_duplicate: Some("overwrite".into()),
            trim_whitespace: None,
            allow_exchange_mismatch: Some(true),
        };
        let error = import_csv_internal(&database, &options, |_, _| {}).unwrap_err();
        assert!(error.contains("Bhavcopy security admission"));
        let instruments: i64 = connection
            .query_row("SELECT count(*) FROM instruments", [], |r| r.get(0))
            .unwrap();
        let prices: i64 = connection
            .query_row("SELECT count(*) FROM eod_prices", [], |r| r.get(0))
            .unwrap();
        assert_eq!((instruments, prices), (0, 0));
        assert!(!folder.join("eod_data").exists());
    }

    #[test]
    fn ux22_a_manual_import_and_its_undo_keep_the_last_dates_of_the_index_true() {
        let dir = tempdir().unwrap();
        let db = dir.path().join("test.db");
        let conn = setup_test_db(&db);
        set_price_storage_mode(&conn, PriceStorageMode::Binary).unwrap();
        let file = dir.path().join("prices.csv");
        let import = |rows: &str| {
            fs::write(
                &file,
                format!("Symbol,Date,Open,High,Low,Close,Volume\n{rows}"),
            )
            .unwrap();
            let options = ImportOptionsInput {
                file_paths: vec![file.to_string_lossy().into()],
                exchange: Some("NASDAQ".into()),
                has_header: Some(true),
                date_format: Some("YYYY-MM-DD".into()),
                delimiter: Some(",".into()),
                on_duplicate: Some("skip".into()),
                trim_whitespace: Some(true),
                allow_exchange_mismatch: None,
            };
            import_csv_internal(&db, &options, |_, _| {}).unwrap()
        };
        let last_date = |symbol: &str| {
            BinaryStateIndex::open_existing_read_only(dir.path())
                .unwrap()
                .load_verified()
                .unwrap()
                .into_values()
                .find(|state| state.key.exchange == "NASDAQ" && state.key.symbol == symbol)
                .and_then(|state| state.last_date)
        };

        import("AAPL,2024-01-02,10,12,9,11,100\nMSFT,2024-01-02,20,22,19,21,100\n");
        BinaryStateIndex::open(dir.path())
            .unwrap()
            .rebuild()
            .unwrap();
        assert_eq!(last_date("AAPL"), Some(20240102));

        // One newer day for one symbol: the index knows it, and the other symbol stays as it is.
        let newer = import("AAPL,2024-01-03,11,13,10,12,100\n");
        assert_eq!(newer.rows_inserted, 1);
        assert_eq!(last_date("AAPL"), Some(20240103));
        assert_eq!(last_date("MSFT"), Some(20240102));

        let session = newer.recovery_session.unwrap();
        let undone = undo_session(&db, &conn, &session.session_id, |_, _, _| {}).unwrap();
        assert!(undone.success);
        assert_eq!(last_date("AAPL"), Some(20240102));
    }

    #[test]
    fn a_manual_import_and_its_undo_refresh_only_the_changed_adjusted_files() {
        use crate::database::adjusted_eod::{
            is_symbol_adjusted_eod_fresh, sync_adjusted_eod_for_folder,
            try_refresh_adjusted_eod_after_price_change_with_connection as refresh,
        };
        let dir = tempdir().unwrap();
        let folder = dir.path();
        let db = folder.join("market-data.sqlite3");
        let conn = setup_test_db(&db);
        set_price_storage_mode(&conn, PriceStorageMode::Binary).unwrap();
        let file = folder.join("prices.csv");
        let import = |rows: &str| {
            fs::write(
                &file,
                format!("Symbol,Date,Open,High,Low,Close,Volume\n{rows}"),
            )
            .unwrap();
            let options = ImportOptionsInput {
                file_paths: vec![file.to_string_lossy().into()],
                exchange: Some("NASDAQ".into()),
                has_header: Some(true),
                date_format: Some("YYYY-MM-DD".into()),
                delimiter: Some(",".into()),
                on_duplicate: Some("skip".into()),
                trim_whitespace: Some(true),
                allow_exchange_mismatch: None,
            };
            import_csv_internal(&db, &options, |_, _| {}).unwrap()
        };
        let fresh =
            |symbol: &str| is_symbol_adjusted_eod_fresh(folder, &conn, "NASDAQ", symbol).unwrap();
        let only = |symbol: &str| vec![("NASDAQ".to_string(), symbol.to_string())];

        let first = import("AAPL,2024-01-02,10,12,9,11,100\nMSFT,2024-01-02,20,22,19,21,100\n");
        assert_eq!(first.changed_instruments.len(), 2);
        sync_adjusted_eod_for_folder(folder, &conn, false).unwrap();
        assert!(fresh("AAPL") && fresh("MSFT"));

        // MSFT is out of date from before: the import of AAPL does not pay for it.
        import("MSFT,2024-01-03,21,23,20,22,100\n");
        let newer = import("AAPL,2024-01-03,11,13,10,12,100\n");
        assert_eq!(newer.changed_instruments, only("AAPL"));
        assert!(!fresh("AAPL") && !fresh("MSFT"));
        refresh(folder, &conn, &newer.changed_instruments);
        assert!(fresh("AAPL") && !fresh("MSFT"));

        let session = newer.recovery_session.unwrap();
        let undone = undo_session(&db, &conn, &session.session_id, |_, _, _| {}).unwrap();
        assert_eq!(undone.changed_instruments, only("AAPL"));
        assert!(!fresh("AAPL"));
        refresh(folder, &conn, &undone.changed_instruments);
        assert!(fresh("AAPL") && !fresh("MSFT"));

        // Without the names of the changed instruments the whole store is checked, as before.
        refresh(folder, &conn, &[]);
        assert!(fresh("AAPL") && fresh("MSFT"));
    }

    /// The app makes an adjusted price file, and a row about it, for a new symbol by itself.
    /// That is no reason to keep the symbol. A watchlist is one.
    #[test]
    fn an_undo_removes_a_new_symbol_from_a_database_with_adjusted_price_files() {
        use crate::database::adjusted_eod::{
            sync_adjusted_eod_for_folder,
            try_refresh_adjusted_eod_after_price_change_with_connection as refresh,
        };
        use crate::database::storage_paths::adjusted_eod_path;
        let dir = tempdir().unwrap();
        let folder = dir.path();
        let db = folder.join("market-data.sqlite3");
        let conn = setup_test_db(&db);
        set_price_storage_mode(&conn, PriceStorageMode::Binary).unwrap();
        let file = folder.join("prices.csv");
        let import = |symbol: &str| {
            fs::write(
                &file,
                format!(
                    "Symbol,Date,Open,High,Low,Close,Volume\n{symbol},2024-01-02,10,12,9,11,100\n"
                ),
            )
            .unwrap();
            let options = ImportOptionsInput {
                file_paths: vec![file.to_string_lossy().into()],
                exchange: Some("NSE".into()),
                has_header: Some(true),
                date_format: Some("YYYY-MM-DD".into()),
                delimiter: Some(",".into()),
                on_duplicate: Some("skip".into()),
                trim_whitespace: Some(true),
                allow_exchange_mismatch: None,
            };
            import_csv_internal(&db, &options, |_, _| {}).unwrap()
        };
        let rows = |table: &str, symbol: &str| {
            conn.query_row(
                &format!("SELECT COUNT(*) FROM {table} WHERE exchange = 'NSE' AND symbol = ?"),
                [symbol],
                |row| row.get::<_, usize>(0),
            )
            .unwrap()
        };
        let adjusted = |symbol: &str| {
            let file = adjusted_eod_path(folder, "NSE", symbol).unwrap().exists();
            (file, rows("adjusted_eod_sync_state", symbol))
        };

        conn.execute("INSERT INTO watchlists (name) VALUES ('Mine')", [])
            .unwrap();
        import("STAYS");
        sync_adjusted_eod_for_folder(folder, &conn, false).unwrap();
        for (symbol, watched) in [("NEWONE", false), ("WATCHED", true)] {
            let imported = import(symbol);
            refresh(folder, &conn, &imported.changed_instruments);
            assert_eq!(adjusted(symbol), (true, 1));
            if watched {
                let added = conn.execute(
                    "INSERT INTO watchlist_items (watchlist_id, symbol, exchange)
                     SELECT MIN(id), ?, 'NSE' FROM watchlists",
                    [symbol],
                );
                assert_eq!(added.unwrap(), 1);
            }

            let session = imported.recovery_session.unwrap();
            let undone = undo_session(&db, &conn, &session.session_id, |_, _, _| {}).unwrap();
            refresh(folder, &conn, &undone.changed_instruments);

            let kept = usize::from(watched);
            assert_eq!(
                (undone.removed_instruments, undone.preserved_instruments),
                (1 - kept, kept),
                "{symbol}"
            );
            assert_eq!(rows("instruments", symbol), kept);
            assert_eq!(adjusted(symbol), (false, 0));
        }
        assert_eq!(rows("instruments", "STAYS"), 1);
        assert_eq!(adjusted("STAYS"), (true, 1));
    }

    #[test]
    fn p4b_manual_import_requires_an_explicit_venue_without_a_market_default() {
        for missing in [None, Some("  ")] {
            assert!(manual_import_exchange(missing).is_err());
        }
        assert_eq!(manual_import_exchange(Some(" nasdaq ")).unwrap(), "NASDAQ");
    }

    fn setup_test_db(db_path: &Path) -> Connection {
        let conn = Connection::open(db_path).unwrap();
        crate::database::prepare_database_connection(&conn).unwrap();
        conn
    }

    #[test]
    fn db_safe_03_manual_import_preserves_unsupplied_fields_across_duplicate_modes() {
        for mode in [Some("overwrite"), None, Some("skip"), Some("error")] {
            let temp_dir = tempdir().unwrap();
            let mut conn = setup_test_db(&temp_dir.path().join("test.db"));
            set_price_storage_mode(&conn, PriceStorageMode::Hybrid).unwrap();
            conn.execute(
                "INSERT INTO eod_prices
                 (symbol, exchange, date, open, high, low, close, volume, open_interest,
                  prev_close, trades, delivery_qty, delivery_pct)
                 VALUES ('RELIANCE', 'NSE', '2024-05-15', 99, 102, 98, 100, 1000, 20,
                         97, 42, 500, 50)",
                [],
            )
            .unwrap();
            let csv_path = temp_dir.path().join("import.csv");
            fs::write(
                &csv_path,
                "Symbol,Date,Open,High,Low,Close,Volume,OpenInterest\n\
                 RELIANCE,2024-05-14,94,98,93,96,900,16\n\
                 RELIANCE,2024-05-15,103,108,101,106,2000,30\n",
            )
            .unwrap();
            let options = ImportOptionsInput {
                file_paths: vec![csv_path.to_string_lossy().into_owned()],
                exchange: Some("NSE".into()),
                has_header: Some(true),
                date_format: Some("YYYY-MM-DD".into()),
                delimiter: Some(",".into()),
                on_duplicate: mode.map(str::to_owned),
                trim_whitespace: Some(true),
                allow_exchange_mismatch: Some(false),
            };

            let result = import_single_file(&mut conn, &options, &csv_path, |_, _| {});
            let overwrite = mode == Some("overwrite");
            if mode == Some("error") {
                assert!(result.err().unwrap().contains("UNIQUE constraint failed"));
            } else {
                let result = result.unwrap();
                assert_eq!(result.rows_inserted, if overwrite { 2 } else { 1 });
                assert_eq!(result.rows_skipped, if overwrite { 0 } else { 1 });
            }

            let (ohlc, volume, oi, prev_close, trades, qty, pct) = conn
                .query_row(
                    "SELECT open, high, low, close, volume, open_interest,
                            prev_close, trades, delivery_qty, delivery_pct
                     FROM eod_prices
                     WHERE symbol = 'RELIANCE' AND exchange = 'NSE' AND date = '2024-05-15'",
                    [],
                    |row| {
                        Ok((
                            [row.get::<_, f64>(0)?, row.get(1)?, row.get(2)?, row.get(3)?],
                            row.get::<_, i64>(4)?,
                            row.get::<_, i64>(5)?,
                            row.get::<_, Option<f64>>(6)?,
                            row.get::<_, Option<i64>>(7)?,
                            row.get::<_, Option<i64>>(8)?,
                            row.get::<_, Option<f64>>(9)?,
                        ))
                    },
                )
                .unwrap();
            let expected = if overwrite {
                ([103.0, 108.0, 101.0, 106.0], 2000, 30)
            } else {
                ([99.0, 102.0, 98.0, 100.0], 1000, 20)
            };
            assert_eq!((ohlc, volume, oi), expected, "mode: {mode:?}");
            assert_eq!(
                (prev_close, trades, qty, pct),
                (Some(97.0), Some(42), Some(500), Some(50.0))
            );

            let added_delivery: Option<(Option<i64>, Option<f64>)> = conn
                .query_row(
                    "SELECT delivery_qty, delivery_pct FROM eod_prices WHERE date = '2024-05-14'",
                    [],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .optional()
                .unwrap();
            assert_eq!(
                added_delivery,
                if mode == Some("error") {
                    None
                } else {
                    Some((None, None))
                },
                "mode: {mode:?}"
            );
        }
    }

    #[test]
    fn test_import_single_file_binary_queues_records_and_skips_sqlite() {
        let temp_dir = tempdir().unwrap();
        let db_path = temp_dir.path().join("test.db");
        let mut conn = setup_test_db(&db_path);

        set_price_storage_mode(&conn, PriceStorageMode::Binary).unwrap();

        let csv_path = temp_dir.path().join("test.csv");
        let mut csv_file = File::create(&csv_path).unwrap();
        writeln!(csv_file, "Symbol,Date,Open,High,Low,Close,Volume").unwrap();
        writeln!(csv_file, "RELIANCE,2024-05-15,2500,2550,2490,2520,100000").unwrap();
        drop(csv_file);

        let options = ImportOptionsInput {
            file_paths: vec![csv_path.to_string_lossy().to_string()],
            exchange: Some("NSE".to_string()),
            has_header: Some(true),
            date_format: Some("YYYY-MM-DD".to_string()),
            delimiter: Some(",".to_string()),
            on_duplicate: Some("skip".to_string()),
            trim_whitespace: Some(true),
            allow_exchange_mismatch: Some(false),
        };

        let result = import_single_file(&mut conn, &options, &csv_path, |_, _| {}).unwrap();

        assert_eq!(result.rows_inserted, 1);

        let eod_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM eod_prices", [], |r| r.get(0))
            .unwrap();
        assert_eq!(
            eod_count, 0,
            "SQLite eod_prices should be empty in Binary mode"
        );

        let inst_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM instruments", [], |r| r.get(0))
            .unwrap();
        assert_eq!(
            inst_count, 0,
            "Binary-mode parsing must not create instrument metadata before the durable recovery journal is prepared"
        );

        let queued = result.binary_records.get("RELIANCE").unwrap();
        assert_eq!(queued.len(), 1, "Binary mode should queue one record");
    }

    #[test]
    fn test_import_csv_internal_binary_skip_skips_existing_dates() {
        let temp_dir = tempdir().unwrap();
        let db_path = temp_dir.path().join("test.db");
        let conn = setup_test_db(&db_path);
        set_price_storage_mode(&conn, PriceStorageMode::Binary).unwrap();
        drop(conn);

        let bin_path = temp_dir
            .path()
            .join("eod_data")
            .join("NSE")
            .join("RELIANCE.eod");
        let mut existing = vec![EodRecord {
            date: 20240515,
            flags: 0,
            open: 2500 * DEFAULT_SCALE as i64,
            high: 2550 * DEFAULT_SCALE as i64,
            low: 2490 * DEFAULT_SCALE as i64,
            close: 2520 * DEFAULT_SCALE as i64,
            prev_close: 0,
            volume: 100000,
            oi: 0,
        }];
        BinaryEodFile::write_all(&bin_path, "RELIANCE", "NSE", DEFAULT_SCALE, &mut existing)
            .unwrap();

        let csv_path = temp_dir.path().join("test.csv");
        let mut csv_file = File::create(&csv_path).unwrap();
        writeln!(csv_file, "Symbol,Date,Open,High,Low,Close,Volume").unwrap();
        writeln!(csv_file, "RELIANCE,2024-05-15,2500,2550,2490,2520,100000").unwrap();
        writeln!(csv_file, "RELIANCE,2024-05-16,2510,2560,2500,2530,120000").unwrap();
        drop(csv_file);

        let options = ImportOptionsInput {
            file_paths: vec![csv_path.to_string_lossy().to_string()],
            exchange: Some("NSE".to_string()),
            has_header: Some(true),
            date_format: Some("YYYY-MM-DD".to_string()),
            delimiter: Some(",".to_string()),
            on_duplicate: Some("skip".to_string()),
            trim_whitespace: Some(true),
            allow_exchange_mismatch: Some(false),
        };

        let result = import_csv_internal(&db_path, &options, |_, _| {}).unwrap();

        assert_eq!(result.rows_read, 2);
        assert_eq!(result.rows_inserted, 1);
        assert_eq!(result.rows_skipped, 1);
        assert_eq!(result.rows_error, 0);
        let diagnostics = result
            .binary_diagnostics
            .as_ref()
            .expect("manual import should expose binary diagnostics");
        assert_eq!(diagnostics.workers, 1);
        assert_eq!(diagnostics.append_newest, 1);
        assert_eq!(diagnostics.sync_data_calls, 1);
        assert_eq!(diagnostics.inserted_dates, 1);
        let recovery = result
            .recovery_session
            .as_ref()
            .expect("binary manual import should create an undoable recovery session");
        assert!(recovery.undoable);
        assert_eq!(recovery.exchange, "NSE");
        assert_eq!(recovery.planned_changes, 1);
        assert_eq!(recovery.created_instruments, 1);
        assert_eq!(
            result
                .date_range
                .as_ref()
                .map(|range| (range.from.clone(), range.to.clone())),
            Some(("2024-05-16".to_string(), "2024-05-16".to_string()))
        );

        let all = BinaryEodFile::open(&bin_path).unwrap().read_all().unwrap();
        assert_eq!(all.len(), 2, "Only the new binary row should be added");
        assert_eq!(all[0].date, 20240515);
        assert_eq!(all[1].date, 20240516);
    }

    #[test]
    fn test_import_csv_internal_binary_skip_full_overlap_keeps_source_summary() {
        let temp_dir = tempdir().unwrap();
        let db_path = temp_dir.path().join("test.db");
        let conn = setup_test_db(&db_path);
        set_price_storage_mode(&conn, PriceStorageMode::Binary).unwrap();
        conn.execute(
            "INSERT INTO instruments (symbol, exchange, name, series) VALUES ('RELIANCE','NSE','RELIANCE','EQ')",
            [],
        )
        .unwrap();
        drop(conn);

        let bin_path = temp_dir
            .path()
            .join("eod_data")
            .join("NSE")
            .join("RELIANCE.eod");
        let mut existing = vec![
            EodRecord {
                date: 20240515,
                flags: 0,
                open: 2500 * DEFAULT_SCALE as i64,
                high: 2550 * DEFAULT_SCALE as i64,
                low: 2490 * DEFAULT_SCALE as i64,
                close: 2520 * DEFAULT_SCALE as i64,
                prev_close: 0,
                volume: 100000,
                oi: 0,
            },
            EodRecord {
                date: 20240516,
                flags: 0,
                open: 2510 * DEFAULT_SCALE as i64,
                high: 2560 * DEFAULT_SCALE as i64,
                low: 2500 * DEFAULT_SCALE as i64,
                close: 2530 * DEFAULT_SCALE as i64,
                prev_close: 0,
                volume: 120000,
                oi: 0,
            },
        ];
        BinaryEodFile::write_all(&bin_path, "RELIANCE", "NSE", DEFAULT_SCALE, &mut existing)
            .unwrap();

        let csv_path = temp_dir.path().join("test.csv");
        let mut csv_file = File::create(&csv_path).unwrap();
        writeln!(csv_file, "Symbol,Date,Open,High,Low,Close,Volume").unwrap();
        writeln!(csv_file, "RELIANCE,2024-05-15,2500,2550,2490,2520,100000").unwrap();
        writeln!(csv_file, "RELIANCE,2024-05-16,2510,2560,2500,2530,120000").unwrap();
        drop(csv_file);

        let options = ImportOptionsInput {
            file_paths: vec![csv_path.to_string_lossy().to_string()],
            exchange: Some("NSE".to_string()),
            has_header: Some(true),
            date_format: Some("YYYY-MM-DD".to_string()),
            delimiter: Some(",".to_string()),
            on_duplicate: Some("skip".to_string()),
            trim_whitespace: Some(true),
            allow_exchange_mismatch: Some(false),
        };

        let result = import_csv_internal(&db_path, &options, |_, _| {}).unwrap();

        assert_eq!(result.rows_read, 2);
        assert_eq!(result.rows_inserted, 0);
        assert_eq!(result.rows_skipped, 2);
        assert_eq!(result.rows_error, 0);
        assert_eq!(result.symbol_count, 1);
        assert_eq!(
            result
                .date_range
                .as_ref()
                .map(|range| (range.from.clone(), range.to.clone())),
            Some(("2024-05-15".to_string(), "2024-05-16".to_string()))
        );
        assert_eq!(result.sample_symbols.len(), 1);
        assert_eq!(result.sample_symbols[0].symbol, "RELIANCE");
        assert_eq!(result.sample_symbols[0].exchange, "NSE");
        assert!(
            result.recovery_session.is_none(),
            "A full-overlap Skip import must not create an undo session because it changed no quote or instrument state"
        );
    }

    #[test]
    fn f10_build_pre_import_context_scans_all_symbols_for_generic_index_exchanges() {
        let temp = tempdir().unwrap();
        let csv_path = temp.path().join("us_indices.csv");
        let mut content = String::from("Symbol,Date,Open,High,Low,Close,Volume\n");
        for i in 0..80 {
            content.push_str(&format!("IDX{i:03},2026-12-01,100,105,99,102,1000\n"));
        }
        fs::write(&csv_path, content).unwrap();

        let options = ImportOptionsInput {
            file_paths: vec![csv_path.to_string_lossy().into_owned()],
            exchange: Some("US_INDEX".to_string()),
            has_header: Some(true),
            date_format: None,
            delimiter: Some(",".to_string()),
            on_duplicate: Some("overwrite".to_string()),
            trim_whitespace: None,
            allow_exchange_mismatch: Some(false),
        };
        let batch = vec![csv_path.to_string_lossy().into_owned()];
        let index_ctx = build_pre_import_context(&csv_path, &options, "US_INDEX", &batch).unwrap();
        assert_eq!(index_ctx.sample_symbols.len(), 80);

        let equity_ctx = build_pre_import_context(&csv_path, &options, "NASDAQ", &batch).unwrap();
        assert_eq!(
            equity_ctx.sample_symbols.len(),
            DEFAULT_PRE_IMPORT_SAMPLE_ROWS
        );
    }

    #[cfg(feature = "plugin-india-bhavcopy")]
    #[test]
    fn f10_pre_import_guard_enforces_india_path_mismatch_through_plugin_hook() {
        crate::india_plugins::register_builtin_plugins();
        let temp = tempdir().unwrap();
        let bse_dir = temp.path().join("BSE").join("EQ");
        let nse_dir = temp.path().join("NSE").join("EQ");
        fs::create_dir_all(&bse_dir).unwrap();
        fs::create_dir_all(&nse_dir).unwrap();
        let bse_file = bse_dir.join("20231115.csv");
        let nse_file = nse_dir.join("20231116.csv");
        let csv = "Symbol,Date,Open,High,Low,Close,Volume\nTEST,2023-11-15,10,11,9,10.5,100\n";
        fs::write(&bse_file, csv).unwrap();
        fs::write(&nse_file, csv).unwrap();

        let bse_path = bse_file.to_string_lossy().into_owned();
        let nse_path = nse_file.to_string_lossy().into_owned();
        let mismatch_options = ImportOptionsInput {
            file_paths: vec![bse_path.clone()],
            exchange: Some("NSE".to_string()),
            has_header: Some(true),
            date_format: None,
            delimiter: Some(",".to_string()),
            on_duplicate: Some("overwrite".to_string()),
            trim_whitespace: None,
            allow_exchange_mismatch: Some(false),
        };
        let err = evaluate_pre_import_guards(
            &bse_file,
            &mismatch_options,
            "NSE",
            &[bse_path.clone()],
            crate::plugin_host::global_registry(),
            true,
        )
        .unwrap_err();
        assert!(err.contains("appear to come from BSE"));

        let mixed_err = evaluate_pre_import_guards(
            &bse_file,
            &mismatch_options,
            "NSE",
            &[bse_path.clone(), nse_path],
            crate::plugin_host::global_registry(),
            true,
        )
        .unwrap_err();
        assert!(mixed_err.contains("appear to come from MIXED"));

        let confirmed_options = ImportOptionsInput {
            allow_exchange_mismatch: Some(true),
            ..mismatch_options
        };
        assert!(evaluate_pre_import_guards(
            &bse_file,
            &confirmed_options,
            "NSE",
            &[bse_path],
            crate::plugin_host::global_registry(),
            true,
        )
        .is_ok());
    }
}
