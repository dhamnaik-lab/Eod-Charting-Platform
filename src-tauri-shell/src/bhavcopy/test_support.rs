//! What the tests of this folder share: the plugin's functions with the price store of the
//! app, and ways to write a file of bars without a download.
use super::host;
use super::security_admission;
pub(crate) use crate::database::bar_batch_ingestion::{
    binary_worker_count as bhavcopy_binary_worker_count,
    build_append_newest_fast_hints as build_bhavcopy_append_newest_fast_hints,
    capture_recovery_binary_baselines, classify_recovery_state_shadow, fill_missing_prev_close,
    open_database_connection, parsed_files_from_recovery_session,
    sort_binary_records as sort_bhavcopy_binary_records, BarBatchRecord as BhavcopyBinaryRecord,
    PhysicalRecoveryPreState, StateShadowComparison as BhavcopyStateShadowComparison,
    MAX_BINARY_WRITE_WORKERS as MAX_BHAVCOPY_BINARY_WORKERS,
};
use crate::database::bar_batch_ingestion::{
    insert_bar_files, prepare_recovery_session, BarBatchTiming as BhavcopyInsertTiming,
    BaselineFastPathStats as BhavcopyBaselineFastPathStats, RecoveryRequest,
    StateShadowStats as BhavcopyStateShadowStats,
};
pub(crate) use crate::database::binary_eod::*;
use crate::database::database_use::CanonicalAccess;
pub(crate) use crate::database::eod_binary_state::*;
use crate::database::eod_write_journal::{
    publish_recovery_binary_state, remove_checkpointed_session, update_session_state,
    RecoverySessionHandle,
};
pub(crate) use crate::database::eod_write_journal::{
    RecoveryBinaryBaseline, RecoveryBinaryBaselineKind, RecoverySessionState,
    MAX_BUFFERED_CHECKPOINT_WORKERS,
};
pub(crate) use crate::database::import_recovery::can_resume_buffered_checkpoint;
use crate::database::price_store::CorePriceStore;
pub(crate) use crate::database::{get_price_storage_mode, PriceStorageMode};
use crate::feed_host::AppFeedHost;
pub(crate) use chrono::{Datelike, NaiveDate};
pub(crate) use eod_feed_kit::bars::{
    find_duplicate_symbol_date_rows, BarBatchFile as ParsedBhavcopyFile,
    BarBatchRow as ParsedBhavcopyRow,
};
use eod_feed_kit::batch::{self as batch_runtime, BatchStop};
use eod_plugin_india_bhavcopy::batch_plan;
pub(crate) use eod_plugin_india_bhavcopy::batch_plan::*;
pub(crate) use eod_plugin_india_bhavcopy::batch_results::*;
pub(crate) use eod_plugin_india_bhavcopy::config::*;
pub(crate) use eod_plugin_india_bhavcopy::csv_helpers::*;
pub(crate) use eod_plugin_india_bhavcopy::daily_csv::*;
pub(crate) use eod_plugin_india_bhavcopy::daily_download::*;
pub(crate) use eod_plugin_india_bhavcopy::daily_import::{lock_bhavcopy_write, ParseInsertResult};
pub(crate) use eod_plugin_india_bhavcopy::download_log::*;
pub(crate) use eod_plugin_india_bhavcopy::json_archive::*;
pub(crate) use eod_plugin_india_bhavcopy::stored_dates::*;
pub(crate) use eod_plugin_india_bhavcopy::transport::{self, *};
pub(crate) use eod_plugin_india_bhavcopy::url_templates::*;
pub(crate) use reqwest::blocking::Client;
pub(crate) use rusqlite::{params, Connection, OptionalExtension};
use std::collections::HashMap;
pub(crate) use std::collections::HashSet;
pub(crate) use std::fs;
use std::io::Read;
pub(crate) use std::path::Path;
pub(crate) use std::sync::{Arc, Mutex};
use std::thread;
use tauri::AppHandle;

use crate::bhavcopy::types::*;

pub(crate) fn build_batch_plan(
    connection: &Connection,
    config: &BatchDownloadConfig,
) -> AppResult<BatchPlan> {
    batch_plan::build_batch_plan(&CorePriceStore, connection, config)
}

pub(crate) fn stage_single_download(
    client: &Client,
    task: &DownloadTask,
    stop: &BatchStop,
) -> AppResult<StagedDownloadOutcome> {
    stage_single_download_with_evidence(client, task, stop, None)
}

pub(crate) fn storage_mode_load_imported_trade_dates(
    connection: &Connection,
    exchange: &str,
    start_date: &str,
    end_date: &str,
) -> AppResult<ImportedTradeDates> {
    eod_plugin_india_bhavcopy::stored_dates::storage_mode_load_imported_trade_dates(
        &CorePriceStore,
        connection,
        exchange,
        start_date,
        end_date,
    )
}

pub(crate) fn recover_pending_bhavcopy_sessions(app: &AppHandle, database: &Path) -> AppResult<()> {
    host::recover_pending(&AppFeedHost(app.clone()), database)
}

pub(crate) fn import_staged_csv_downloads(
    app: &AppHandle,
    database: &Path,
    staged: Vec<StagedDownload>,
    config: &BatchDownloadConfig,
    write_lock: &Mutex<()>,
    stop: &BatchStop,
) -> AppResult<(Vec<DownloadResult>, bool)> {
    eod_plugin_india_bhavcopy::daily_import::import_staged_csv_downloads(
        &AppFeedHost(app.clone()),
        &CorePriceStore,
        database,
        staged,
        config,
        write_lock,
        stop,
    )
}

/// The import of the single download, which fills gaps only.
pub(crate) fn parse_and_insert_normal_download(
    database: &Path,
    csv: &str,
    exchange: &str,
    date: &str,
    excluded_series: &[String],
) -> AppResult<(ParseInsertResult, String, bool)> {
    eod_plugin_india_bhavcopy::daily_import::parse_and_insert_normal_download(
        &CorePriceStore,
        database,
        csv,
        exchange,
        date,
        excluded_series,
    )
}

// Coverage proofs are checked in bounded windows, never accepted because a cap is exceeded.
pub(crate) const MAX_BHAVCOPY_PREFILTER_WORKERS: usize = 4;

pub(crate) fn import_staged_download(
    database_file_path: &Path,
    staged: StagedDownload,
    excluded_series: &[String],
    write_lock: &Mutex<()>,
) -> AppResult<DownloadResult> {
    match staged.content {
        StagedDownloadContent::Csv(csv_content) => {
            let parsed = {
                let _write_guard = lock_bhavcopy_write(write_lock)?;
                parse_and_insert(
                    database_file_path,
                    &csv_content,
                    &staged.task.exchange,
                    &staged.task.trade_date,
                    excluded_series,
                )?
            };
            if parsed.rows_inserted == 0 {
                if let Some(debug) = parsed.debug {
                    return Ok(DownloadResult {
                        outcome: DownloadOutcome::ImportError,
                        diagnostic: false,
                        follow_up_warning: None,
                        success: false,
                        trade_date: staged.task.trade_date,
                        exchange: staged.task.exchange,
                        rows_inserted: 0,
                        max_volume: 0,
                        message: debug,
                    });
                }
            }
            // Repair re-imports replace existing rows instead of inserting new
            // ones: report that work truthfully instead of "Imported 0 records".
            let written = parsed.rows_inserted + parsed.rows_replaced;
            let summary = if written == 0 {
                format!(
                    "Imported staged 0 records ({} parsed rows)",
                    parsed.rows_inserted
                )
            } else if parsed.rows_inserted == 0 {
                format!(
                    "Replaced {} existing records (repair re-import)",
                    parsed.rows_replaced
                )
            } else if parsed.rows_replaced == 0 {
                format!("Imported staged {} records", parsed.rows_inserted)
            } else {
                format!(
                    "Imported {} new / {} replaced records",
                    parsed.rows_inserted, parsed.rows_replaced
                )
            };
            let result = DownloadResult {
                outcome: if parsed.admission.conflicted == 0 {
                    DownloadOutcome::Imported
                } else {
                    DownloadOutcome::PartialCoverage
                },
                diagnostic: false,
                follow_up_warning: None,
                success: parsed.admission.conflicted == 0,
                trade_date: staged.task.trade_date,
                exchange: staged.task.exchange,
                rows_inserted: written,
                max_volume: parsed.max_volume,
                message: parsed.admission.describe_result(summary),
            };
            if should_write_download_log(&result) {
                let _write_guard = lock_bhavcopy_write(write_lock)?;
                let connection = batch_runtime::open_staging_connection(database_file_path)?;
                upsert_batch_download_log_entry(&connection, &result)?;
            }
            Ok(result)
        }
    }
}

pub(crate) fn prepare_bhavcopy_recovery_session(
    database_file_path: &Path,
    config: &BatchDownloadConfig,
    parsed_files: &[ParsedBhavcopyFile],
) -> AppResult<(
    RecoverySessionHandle,
    BhavcopyStateShadowStats,
    BhavcopyBaselineFastPathStats,
)> {
    let selected_exchanges = [
        (config.exchanges.nse, "NSE"),
        (config.exchanges.bse, "BSE"),
        (config.exchanges.nse_index, "NSE_INDEX"),
        (config.exchanges.bse_index, "BSE_INDEX"),
    ]
    .into_iter()
    .filter(|(selected, _)| *selected)
    .map(|(_, exchange)| exchange.to_string())
    .collect();
    prepare_recovery_session(
        database_file_path,
        parsed_files,
        RecoveryRequest {
            mode: format!("{:?}", config.mode),
            requested_start_date: config.start_date.clone(),
            requested_end_date: config.end_date.clone(),
            selected_exchanges,
            excluded_series: config.excluded_series.clone(),
            download_workers: config.workers,
        },
    )
}

/// The journal of an import without batch settings.
fn prepare_unconfigured_session(
    database_file_path: &Path,
    parsed_files: &[ParsedBhavcopyFile],
    mode: &str,
) -> AppResult<(
    RecoverySessionHandle,
    BhavcopyStateShadowStats,
    BhavcopyBaselineFastPathStats,
)> {
    prepare_recovery_session(
        database_file_path,
        parsed_files,
        RecoveryRequest::from_files(mode, parsed_files)?,
    )
}

pub(crate) fn parse_and_insert(
    database_file_path: &Path,
    csv_content: &str,
    exchange: &str,
    trade_date: &str,
    excluded_series: &[String],
) -> AppResult<ParseInsertResult> {
    let parsed = parse_bhavcopy_csv(csv_content, exchange, trade_date, excluded_series)?;
    if let Some(debug) = parsed.debug.clone() {
        return Ok(ParseInsertResult {
            admission: Default::default(),
            rows_inserted: 0,
            binary_errors: 0,
            rows_replaced: 0,
            max_volume: 0,
            debug: Some(debug),
        });
    }

    let database_folder = database_file_path
        .parent()
        .ok_or_else(|| "Active database file has no parent folder.".to_string())?;
    let _canonical = CanonicalAccess::lock_journal_apply(database_file_path)?;
    let parsed_files = [parsed];
    let admission = security_admission::admit(database_file_path, &parsed_files)?;
    let journal_files = security_admission::filter_files(&parsed_files, &admission);
    let recovery = if journal_files[0].rows.is_empty() {
        None
    } else {
        let (mut recovery, _, _) =
            prepare_unconfigured_session(database_file_path, &journal_files, "Single")?;
        update_session_state(&mut recovery, RecoverySessionState::Applying, None)?;
        Some(recovery)
    };
    let (mut results, timing) = insert_admitted_bhavcopy_files(
        database_file_path,
        &parsed_files,
        BinaryWriteDurability::Immediate,
        None,
        admission,
    )?;
    let mut result = results.remove(0);
    result.binary_errors = timing.binary_errors;
    if timing.binary_errors > 0 {
        // The metadata/price rows may be partially committed; never report this
        // as a success. Recovery evidence stays in the journal and the log.
        return Err(format!(
            "Binary store write failed for {} symbol file(s); the import is incomplete and must be retried after checking the binary journal",
            timing.binary_errors
        ));
    }
    if let Some(mut recovery) = recovery {
        update_session_state(&mut recovery, RecoverySessionState::Applied, None)?;
        update_session_state(&mut recovery, RecoverySessionState::Checkpointing, None)?;
        publish_recovery_binary_state(database_folder, &recovery.manifest.binary_baselines)?;
        update_session_state(&mut recovery, RecoverySessionState::Checkpointed, None)?;
        remove_checkpointed_session(&recovery)?;
    }
    Ok(result)
}

pub(crate) fn insert_parsed_bhavcopy_files(
    database_file_path: &Path,
    parsed_files: &[ParsedBhavcopyFile],
) -> AppResult<(Vec<ParseInsertResult>, BhavcopyInsertTiming)> {
    insert_parsed_bhavcopy_files_with_durability(
        database_file_path,
        parsed_files,
        BinaryWriteDurability::Immediate,
    )
}

pub(crate) fn insert_parsed_bhavcopy_files_with_durability(
    database_file_path: &Path,
    parsed_files: &[ParsedBhavcopyFile],
    append_durability: BinaryWriteDurability,
) -> AppResult<(Vec<ParseInsertResult>, BhavcopyInsertTiming)> {
    insert_parsed_bhavcopy_files_with_durability_and_recovery_baselines(
        database_file_path,
        parsed_files,
        append_durability,
        None,
    )
}

pub(crate) fn insert_parsed_bhavcopy_files_with_durability_and_recovery_baselines(
    database_file_path: &Path,
    parsed_files: &[ParsedBhavcopyFile],
    append_durability: BinaryWriteDurability,
    recovery_baselines: Option<&[RecoveryBinaryBaseline]>,
) -> AppResult<(Vec<ParseInsertResult>, BhavcopyInsertTiming)> {
    let admission = security_admission::admit(database_file_path, parsed_files)?;
    insert_admitted_bhavcopy_files(
        database_file_path,
        parsed_files,
        append_durability,
        recovery_baselines,
        admission,
    )
}

fn insert_admitted_bhavcopy_files(
    database_file_path: &Path,
    parsed_files: &[ParsedBhavcopyFile],
    append_durability: BinaryWriteDurability,
    recovery_baselines: Option<&[RecoveryBinaryBaseline]>,
    admission: security_admission::Admission,
) -> AppResult<(Vec<ParseInsertResult>, BhavcopyInsertTiming)> {
    let (files, timing) = insert_bar_files(
        database_file_path,
        parsed_files,
        &admission.masks,
        append_durability,
        recovery_baselines,
    )?;
    let results = files
        .into_iter()
        .zip(admission.reports)
        .map(|(file, admission)| ParseInsertResult {
            admission,
            rows_inserted: file.rows_inserted,
            binary_errors: 0,
            rows_replaced: file.rows_replaced,
            max_volume: file.max_volume,
            debug: None,
        })
        .collect();
    Ok((results, timing))
}

pub(crate) fn open_prepared_fixture_connection(database_file_path: &Path) -> AppResult<Connection> {
    let connection = Connection::open(database_file_path).map_err(|error| error.to_string())?;
    crate::database::prepare_database_connection(&connection)?;
    Ok(connection)
}

pub(crate) fn storage_mode_has_stale_zero_volume_rows_for_date(
    connection: &Connection,
    trade_date: &str,
    exchange: &str,
) -> AppResult<bool> {
    match get_price_storage_mode(connection)? {
        PriceStorageMode::Binary => {
            metadata_has_stale_zero_volume_rows_for_date(connection, trade_date, exchange)
        }
        PriceStorageMode::Hybrid => {
            has_stale_zero_volume_rows_for_date(connection, trade_date, exchange)
        }
    }
}

pub(crate) fn count_binary_files_containing_dates(
    binary_folder: &Path,
    mut target_dates: Vec<u32>,
) -> AppResult<(HashMap<u32, usize>, usize)> {
    target_dates.sort_unstable();
    target_dates.dedup();
    let mut counts = target_dates
        .iter()
        .copied()
        .map(|date| (date, 0_usize))
        .collect::<HashMap<_, _>>();
    if target_dates.is_empty() {
        return Ok((counts, 0));
    }

    let binary_paths = fs::read_dir(binary_folder)
        .map_err(|error| error.to_string())?
        .map(|entry| entry.map_err(|error| error.to_string()))
        .collect::<AppResult<Vec<_>>>()?
        .into_iter()
        .map(|entry| entry.path())
        .filter(|path| {
            path.extension()
                .and_then(|value| value.to_str())
                .is_some_and(|extension| extension.eq_ignore_ascii_case("eod"))
        })
        .collect::<Vec<_>>();

    let binary_files_scanned = binary_paths.len();
    if binary_paths.is_empty() {
        return Ok((counts, 0));
    }

    let worker_count = bhavcopy_prefilter_worker_count(binary_paths.len());
    let chunk_size = (binary_paths.len() + worker_count - 1) / worker_count;
    let target_dates = Arc::new(target_dates);
    let mut worker_handles = Vec::with_capacity(worker_count);

    for chunk in binary_paths.chunks(chunk_size) {
        let worker_paths = chunk.to_vec();
        let worker_target_dates = Arc::clone(&target_dates);
        worker_handles.push(thread::spawn(move || -> AppResult<HashMap<u32, usize>> {
            let mut worker_counts = worker_target_dates
                .iter()
                .copied()
                .map(|date| (date, 0_usize))
                .collect::<HashMap<_, _>>();

            for path in worker_paths {
                for date in binary_file_contained_dates(&path, worker_target_dates.as_slice())? {
                    if let Some(count) = worker_counts.get_mut(&date) {
                        *count += 1;
                    }
                }
            }

            Ok(worker_counts)
        }));
    }

    let mut first_error = None::<String>;
    for handle in worker_handles {
        match handle.join() {
            Ok(Ok(worker_counts)) => {
                for (date, worker_count) in worker_counts {
                    if let Some(count) = counts.get_mut(&date) {
                        *count += worker_count;
                    }
                }
            }
            Ok(Err(error)) => {
                if first_error.is_none() {
                    first_error = Some(error);
                }
            }
            Err(_) => {
                if first_error.is_none() {
                    first_error =
                        Some("Bhavcopy binary prefilter worker thread panicked.".to_string());
                }
            }
        }
    }

    if let Some(error) = first_error {
        return Err(error);
    }

    Ok((counts, binary_files_scanned))
}

pub(crate) fn bhavcopy_prefilter_worker_count(file_count: usize) -> usize {
    if file_count == 0 {
        0
    } else {
        file_count.min(MAX_BHAVCOPY_PREFILTER_WORKERS)
    }
}

pub(crate) fn binary_file_contained_dates(
    path: &Path,
    target_dates: &[u32],
) -> AppResult<Vec<u32>> {
    let mut file = fs::File::open(path).map_err(|error| error.to_string())?;
    let mut header = [0_u8; HEADER_SIZE];
    file.read_exact(&mut header)
        .map_err(|error| error.to_string())?;
    let record_count = u32::from_le_bytes(header[8..12].try_into().unwrap()) as usize;
    binary_file_contained_dates_from(&mut file, record_count, target_dates)
}

pub(crate) fn has_stale_zero_volume_rows_for_date(
    connection: &Connection,
    trade_date: &str,
    exchange: &str,
) -> AppResult<bool> {
    let normalized_exchange = normalize_exchange_key(exchange);
    if normalized_exchange != "NSE" && normalized_exchange != "NSEINDEX" {
        return Ok(false);
    }

    let (row_count, max_volume) = connection
        .query_row(
            "
              SELECT COUNT(*), COALESCE(MAX(volume), 0)
              FROM eod_prices
              WHERE date = ?
                AND exchange = ?
            ",
            params![trade_date, exchange],
            |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?)),
        )
        .map_err(|error| error.to_string())?;

    Ok(row_count > 0 && max_volume == 0)
}

pub(crate) fn metadata_has_imported_rows_for_date(
    connection: &Connection,
    trade_date: &str,
    exchange: &str,
) -> AppResult<bool> {
    Ok(connection
        .query_row(
            "
              SELECT 1
              FROM download_log
              WHERE trade_date = ?
                AND exchange = ?
                AND status = 'ok'
                AND rows_inserted > 0
              LIMIT 1
            ",
            params![trade_date, exchange],
            |row| row.get::<_, i64>(0),
        )
        .optional()
        .map_err(|error| error.to_string())?
        .is_some())
}

pub(crate) fn metadata_has_stale_zero_volume_rows_for_date(
    connection: &Connection,
    trade_date: &str,
    exchange: &str,
) -> AppResult<bool> {
    let normalized_exchange = normalize_exchange_key(exchange);
    if normalized_exchange != "NSE" && normalized_exchange != "NSEINDEX" {
        return Ok(false);
    }

    Ok(connection
        .query_row(
            "
              SELECT 1
              FROM download_log
              WHERE trade_date = ?
                AND exchange = ?
                AND status = 'ok'
                AND rows_inserted > 0
                AND max_volume = 0
              LIMIT 1
            ",
            params![trade_date, exchange],
            |row| row.get::<_, i64>(0),
        )
        .optional()
        .map_err(|error| error.to_string())?
        .is_some())
}
