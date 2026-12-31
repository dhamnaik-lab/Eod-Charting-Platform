// Universal Quotations Editor — Phase 3A streaming disk export backend.
//
// Streams daily EOD (raw/adjusted), broker daily, 1-minute, 1-second, and raw
// tick data directly from read-only storage to disk via 64 KiB `BufWriter`,
// with zero full-dataset IPC transfer, market-agnostic offset timezone
// formatting (no `chrono-tz`), O(1) chronological resampling, atomic temp-file
// replacement, throttled progress events, and per-job cancellation.

use std::collections::{BTreeMap, HashMap};
use std::fs::{self, File};
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

use super::adjusted_eod::try_read_fresh_adjusted_price_rows;
use super::binary_eod::{date_to_u32, u32_to_date, BinaryEodFile, EodRecord, DEFAULT_SCALE};
use super::broker_daily::read_broker_days_for_editor;
use super::broker_seconds::{read_second_partition, second_file_days, second_partition_path};
use super::eod_data::{
    apply_corporate_adjustments, load_unified_price_rows, resolve_instrument_context,
};
use super::intraday_bar_store::{bar_file_months, bar_partition_path, read_bar_partition};
use super::intraday_format::{bar_partition_bounds_us, MICROS_PER_DAY, MICROS_PER_MINUTE};
use super::intraday_history::tick_file_days;
use super::intraday_quote_editor::{
    checked_symbol_key, day_start_us_from_yyyymmdd, format_tick_side, format_timestamp_us,
    format_yyyymmdd_iso, parse_iso_date_to_day_number, parse_iso_date_to_yyyymmdd,
    resolve_timezone_offset, unscale_i64, unscale_u64, QuoteTimezone,
};
use super::intraday_store::{read_tick_partition, replace_file, tick_partition_path};
use super::intraday_symbols::{list_quote_editor_symbols_internal, QuoteEditorSymbolFilter};
use super::storage_paths::{adjusted_eod_path, check_sibling, eod_path, validate_component};
use super::{
    get_price_storage_mode, normalize_exchange, normalize_symbol,
    open_read_only_connection_for_folder, resolve_active_database_folder, AppResult, PriceRow,
    PriceStorageMode,
};

const WRITER_BUFFER_BYTES: usize = 64 * 1024;
const PROGRESS_ROW_INTERVAL: u64 = 50_000;
const PROGRESS_SYMBOL_INTERVAL: usize = 25;
const PROGRESS_MIN_INTERVAL: Duration = Duration::from_millis(100);
const CANCEL_CHECK_INTERVAL: usize = 4_096;
const FIRST_EOD_DATE: &str = "1900-01-01";
const LAST_EOD_DATE: &str = "2100-12-31";
const EXPORT_PROGRESS_EVENT: &str = "quote-export:progress";

static TEMP_FILE_COUNTER: AtomicU64 = AtomicU64::new(1);

#[derive(Default)]
pub struct QuoteExportCancelState {
    jobs: Mutex<HashMap<String, Arc<AtomicBool>>>,
}

impl QuoteExportCancelState {
    pub fn register(&self, job_id: &str) -> AppResult<Arc<AtomicBool>> {
        let trimmed = job_id.trim();
        if trimmed.is_empty() {
            return Err("Quote export jobId is required.".to_string());
        }
        let token = Arc::new(AtomicBool::new(false));
        let mut guard = self
            .jobs
            .lock()
            .map_err(|_| "Quote export cancellation registry is unavailable.".to_string())?;
        if let Some(previous) = guard.insert(trimmed.to_string(), Arc::clone(&token)) {
            previous.store(true, Ordering::Release);
        }
        Ok(token)
    }

    pub fn cancel(&self, job_id: &str) -> AppResult<bool> {
        let trimmed = job_id.trim();
        if trimmed.is_empty() {
            return Err("Quote export jobId is required.".to_string());
        }
        let guard = self
            .jobs
            .lock()
            .map_err(|_| "Quote export cancellation registry is unavailable.".to_string())?;
        let cancelled = guard
            .get(trimmed)
            .map(|token| {
                token.store(true, Ordering::Release);
                true
            })
            .unwrap_or(false);
        Ok(cancelled)
    }

    pub fn unregister(&self, job_id: &str, token: &Arc<AtomicBool>) {
        if let Ok(mut guard) = self.jobs.lock() {
            let should_remove = guard
                .get(job_id.trim())
                .map(|current| Arc::ptr_eq(current, token))
                .unwrap_or(false);
            if should_remove {
                guard.remove(job_id.trim());
            }
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum QuoteExportStore {
    DailyRaw,
    DailyAdj,
    BrokerDaily,
    // `snake_case` alone makes these `bars1m` and `bars1s`, which the app never sends.
    #[serde(rename = "bars_1m")]
    Bars1m,
    #[serde(rename = "bars_1s")]
    Bars1s,
    Ticks,
}

impl QuoteExportStore {
    fn is_daily(self) -> bool {
        matches!(self, Self::DailyRaw | Self::DailyAdj | Self::BrokerDaily)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum QuoteExportFormat {
    Csv,
    Txt,
    Json,
    Jsonl,
}

impl QuoteExportFormat {
    fn extension(self) -> &'static str {
        match self {
            Self::Csv => "csv",
            Self::Txt => "txt",
            Self::Json => "json",
            Self::Jsonl => "jsonl",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum QuoteExportPreset {
    Generic,
    Amibroker,
    Ninjatrader,
    RawTick,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum QuoteExportScope {
    CurrentSymbol,
    SelectedRows,
    SymbolList,
    EntireExchange,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum QuoteExportPriceBasis {
    Raw,
    Adjusted,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum QuoteExportResample {
    Native,
    #[serde(rename = "1m")]
    M1,
    #[serde(rename = "5m")]
    M5,
    #[serde(rename = "15m")]
    M15,
    #[serde(rename = "1h")]
    H1,
    #[serde(rename = "1d")]
    D1,
}

impl QuoteExportResample {
    fn bucket_duration_us(self) -> Option<i64> {
        match self {
            Self::Native => None,
            Self::M1 => Some(MICROS_PER_MINUTE),
            Self::M5 => Some(5 * MICROS_PER_MINUTE),
            Self::M15 => Some(15 * MICROS_PER_MINUTE),
            Self::H1 => Some(60 * MICROS_PER_MINUTE),
            Self::D1 => Some(MICROS_PER_DAY),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum QuoteExportFileLayout {
    SingleFile,
    PerSymbolFolder,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuoteExportSymbolTarget {
    pub exchange: String,
    pub symbol: String,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuoteExportSelectedRow {
    pub exchange: Option<String>,
    pub symbol: Option<String>,
    pub date: Option<String>,
    pub time_us: Option<i64>,
    pub display_date: Option<String>,
    pub display_time: Option<String>,
    pub open: Option<f64>,
    pub high: Option<f64>,
    pub low: Option<f64>,
    pub close: Option<f64>,
    pub prev_close: Option<f64>,
    pub price: Option<f64>,
    pub volume: Option<f64>,
    pub size: Option<f64>,
    pub open_interest: Option<f64>,
    pub trade_count: Option<u32>,
    pub sequence: Option<u32>,
    pub side: Option<String>,
    pub flags: Option<u32>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuoteExportRequest {
    pub job_id: String,
    pub format: QuoteExportFormat,
    pub preset: QuoteExportPreset,
    pub delimiter: Option<String>,
    pub include_header: bool,
    pub timezone: QuoteTimezone,
    pub price_basis: QuoteExportPriceBasis,
    pub resample_timeframe: QuoteExportResample,
    pub store: QuoteExportStore,
    pub scope: QuoteExportScope,
    pub exchange: Option<String>,
    pub symbol: Option<String>,
    pub symbols: Option<Vec<QuoteExportSymbolTarget>>,
    pub from_date: Option<String>,
    pub to_date: Option<String>,
    pub selected_rows: Option<Vec<QuoteExportSelectedRow>>,
    pub file_layout: QuoteExportFileLayout,
    pub target_path: String,
    pub include_inactive: Option<bool>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuoteExportProgressEvent {
    pub job_id: String,
    pub processed_symbols: usize,
    pub total_symbols: usize,
    pub written_rows: u64,
    pub written_files: usize,
    pub current_exchange: Option<String>,
    pub current_symbol: Option<String>,
    pub percent: u8,
    pub status: String,
    pub message: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuoteExportSummary {
    pub job_id: String,
    pub status: String,
    pub target_path: String,
    pub written_files: usize,
    pub written_rows: u64,
    pub processed_symbols: usize,
    pub total_symbols: usize,
    pub skipped_symbols: usize,
    pub elapsed_ms: u64,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PickQuoteExportTargetInput {
    pub file_layout: QuoteExportFileLayout,
    pub format: QuoteExportFormat,
    pub suggested_file_name: Option<String>,
    pub title: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PickQuoteExportTargetResult {
    pub selected_path: Option<String>,
}

#[derive(Clone, Debug)]
struct ValidatedExportConfig {
    job_id: String,
    format: QuoteExportFormat,
    preset: QuoteExportPreset,
    delimiter: char,
    include_header: bool,
    timezone: QuoteTimezone,
    effective_basis: QuoteExportPriceBasis,
    resample: QuoteExportResample,
    store: QuoteExportStore,
    scope: QuoteExportScope,
    from_date: Option<String>,
    to_date: Option<String>,
    from_day_number: Option<i64>,
    to_day_number: Option<i64>,
    file_layout: QuoteExportFileLayout,
    target_path: PathBuf,
    include_inactive: bool,
}

#[derive(Clone, Copy, Debug)]
enum ExportRowShape {
    Daily,
    IntradayBar,
    Tick,
}

impl ValidatedExportConfig {
    fn row_shape(&self) -> ExportRowShape {
        if self.store == QuoteExportStore::Ticks && self.resample == QuoteExportResample::Native {
            ExportRowShape::Tick
        } else if self.store.is_daily() || self.resample == QuoteExportResample::D1 {
            ExportRowShape::Daily
        } else {
            ExportRowShape::IntradayBar
        }
    }
}

#[derive(Clone, Debug)]
struct ExportBarRecord {
    exchange: String,
    symbol: String,
    date_iso: String,
    time_hms: String,
    #[allow(dead_code)]
    time_us: i64,
    open: f64,
    high: f64,
    low: f64,
    close: f64,
    prev_close: Option<f64>,
    volume: f64,
    open_interest: f64,
    trade_count: Option<u32>,
    flags: u32,
    price_decimals: u8,
    size_decimals: u8,
}

#[derive(Clone, Debug)]
struct ExportTickRecord {
    exchange: String,
    symbol: String,
    time_us: i64,
    date_iso: String,
    time_hms_micros: String,
    price: f64,
    size: f64,
    side: String,
    sequence: u32,
    flags: u32,
    price_decimals: u8,
    size_decimals: u8,
}

#[derive(Clone, Debug)]
enum ExportRecord {
    Bar(ExportBarRecord),
    Tick(ExportTickRecord),
}

struct TempFileGuard {
    path: PathBuf,
    committed: bool,
}

impl TempFileGuard {
    fn new(path: PathBuf) -> Self {
        Self {
            path,
            committed: false,
        }
    }

    fn mark_committed(&mut self) {
        self.committed = true;
    }
}

impl Drop for TempFileGuard {
    fn drop(&mut self) {
        if !self.committed {
            let _ = fs::remove_file(&self.path);
        }
    }
}

struct StreamingWriter {
    writer: Option<BufWriter<File>>,
    temp_guard: TempFileGuard,
    dest_path: PathBuf,
    format: QuoteExportFormat,
    preset: QuoteExportPreset,
    delimiter: char,
    include_header: bool,
    shape: ExportRowShape,
    header_written: bool,
    rows_written: u64,
}

impl StreamingWriter {
    fn open(config: &ValidatedExportConfig, dest_path: PathBuf) -> AppResult<Self> {
        if let Some(parent) = dest_path.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent).map_err(|error| {
                    format!(
                        "Cannot create export directory {}: {error}",
                        parent.display()
                    )
                })?;
            }
        }
        let temp_path = make_sibling_temp_path(&dest_path, &config.job_id)?;
        check_sibling(&temp_path)?;
        let file = File::create(&temp_path).map_err(|error| {
            format!(
                "Cannot create temporary export file {}: {error}",
                temp_path.display()
            )
        })?;
        let mut writer = BufWriter::with_capacity(WRITER_BUFFER_BYTES, file);
        if config.format == QuoteExportFormat::Json {
            writer
                .write_all(b"[\n")
                .map_err(|error| format!("Cannot write JSON header: {error}"))?;
        }
        Ok(Self {
            writer: Some(writer),
            temp_guard: TempFileGuard::new(temp_path),
            dest_path,
            format: config.format,
            preset: config.preset,
            delimiter: config.delimiter,
            include_header: config.include_header,
            shape: config.row_shape(),
            header_written: false,
            rows_written: 0,
        })
    }

    fn write_record(&mut self, record: &ExportRecord) -> AppResult<()> {
        let writer = self
            .writer
            .as_mut()
            .ok_or_else(|| "Export writer is already closed.".to_string())?;
        match self.format {
            QuoteExportFormat::Csv | QuoteExportFormat::Txt => {
                if self.include_header && !self.header_written {
                    write_delimited_header(writer, self.preset, self.shape, self.delimiter)?;
                    self.header_written = true;
                }
                write_delimited_row(writer, self.preset, self.shape, self.delimiter, record)?;
            }
            QuoteExportFormat::Json => {
                if self.rows_written > 0 {
                    writer
                        .write_all(b",\n")
                        .map_err(|error| format!("Cannot write JSON separator: {error}"))?;
                }
                write_json_object(writer, self.preset, self.shape, record)?;
            }
            QuoteExportFormat::Jsonl => {
                write_json_object(writer, self.preset, self.shape, record)?;
                writer
                    .write_all(b"\n")
                    .map_err(|error| format!("Cannot write JSONL newline: {error}"))?;
            }
        }
        self.rows_written += 1;
        Ok(())
    }

    fn finish(mut self) -> AppResult<u64> {
        let mut writer = self
            .writer
            .take()
            .ok_or_else(|| "Export writer is already closed.".to_string())?;
        if self.format == QuoteExportFormat::Json {
            let trailer = if self.rows_written > 0 {
                b"\n]\n".as_slice()
            } else {
                b"]\n".as_slice()
            };
            writer
                .write_all(trailer)
                .map_err(|error| format!("Cannot write JSON footer: {error}"))?;
        } else if self.include_header
            && !self.header_written
            && matches!(self.format, QuoteExportFormat::Csv | QuoteExportFormat::Txt)
        {
            write_delimited_header(&mut writer, self.preset, self.shape, self.delimiter)?;
        }
        writer
            .flush()
            .map_err(|error| format!("Cannot flush export file: {error}"))?;
        let file = writer
            .into_inner()
            .map_err(|error| format!("Cannot finalize buffered export file: {}", error.error()))?;
        file.sync_data()
            .map_err(|error| format!("Cannot sync export file: {error}"))?;
        drop(file);
        replace_file(&self.temp_guard.path, &self.dest_path)?;
        self.temp_guard.mark_committed();
        Ok(self.rows_written)
    }

    fn abort(mut self) {
        // Drop BufWriter/File before removing temp path (required on Windows).
        let _ = self.writer.take();
        drop(self.temp_guard);
    }
}

struct StreamingResampler {
    exchange: String,
    symbol: String,
    bucket_us: i64,
    offset_minutes: i16,
    shift_us: i64,
    price_decimals: u8,
    size_decimals: u8,
    current_bucket: Option<i64>,
    open: f64,
    high: f64,
    low: f64,
    close: f64,
    volume: f64,
    open_interest: f64,
    trade_count: u32,
    flags: u32,
    prev_close: Option<f64>,
}

impl StreamingResampler {
    fn new(
        exchange: &str,
        symbol: &str,
        bucket_us: i64,
        offset_minutes: i16,
        price_decimals: u8,
        size_decimals: u8,
    ) -> AppResult<Self> {
        let shift_us = i64::from(offset_minutes)
            .checked_mul(MICROS_PER_MINUTE)
            .ok_or_else(|| "Timezone offset overflows timestamp arithmetic.".to_string())?;
        Ok(Self {
            exchange: exchange.to_string(),
            symbol: symbol.to_string(),
            bucket_us,
            offset_minutes,
            shift_us,
            price_decimals,
            size_decimals,
            current_bucket: None,
            open: 0.0,
            high: 0.0,
            low: 0.0,
            close: 0.0,
            volume: 0.0,
            open_interest: 0.0,
            trade_count: 0,
            flags: 0,
            prev_close: None,
        })
    }

    fn bucket_start_us(&self, time_us: i64) -> AppResult<i64> {
        let local_us = time_us
            .checked_add(self.shift_us)
            .ok_or_else(|| "Timestamp overflows timezone offset.".to_string())?;
        let local_bucket = local_us.div_euclid(self.bucket_us) * self.bucket_us;
        local_bucket
            .checked_sub(self.shift_us)
            .ok_or_else(|| "Resampled bucket underflows timestamp range.".to_string())
    }

    fn push_tick(
        &mut self,
        time_us: i64,
        price: f64,
        size: f64,
        price_decimals: u8,
        size_decimals: u8,
        emit: &mut impl FnMut(ExportRecord) -> AppResult<()>,
    ) -> AppResult<()> {
        let bucket = self.bucket_start_us(time_us)?;
        if self.current_bucket != Some(bucket) {
            self.flush(emit)?;
            self.current_bucket = Some(bucket);
            self.open = price;
            self.high = price;
            self.low = price;
            self.close = price;
            self.volume = size;
            self.open_interest = 0.0;
            self.trade_count = 1;
            self.flags = 0;
            self.price_decimals = price_decimals;
            self.size_decimals = size_decimals;
        } else {
            if price > self.high {
                self.high = price;
            }
            if price < self.low {
                self.low = price;
            }
            self.close = price;
            self.volume += size;
            self.trade_count = self.trade_count.saturating_add(1);
            self.price_decimals = self.price_decimals.max(price_decimals);
            self.size_decimals = self.size_decimals.max(size_decimals);
        }
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    fn push_bar(
        &mut self,
        time_us: i64,
        open: f64,
        high: f64,
        low: f64,
        close: f64,
        volume: f64,
        open_interest: f64,
        trade_count: u32,
        flags: u32,
        price_decimals: u8,
        size_decimals: u8,
        emit: &mut impl FnMut(ExportRecord) -> AppResult<()>,
    ) -> AppResult<()> {
        let bucket = self.bucket_start_us(time_us)?;
        if self.current_bucket != Some(bucket) {
            self.flush(emit)?;
            self.current_bucket = Some(bucket);
            self.open = open;
            self.high = high;
            self.low = low;
            self.close = close;
            self.volume = volume;
            self.open_interest = open_interest;
            self.trade_count = trade_count;
            self.flags = flags;
            self.price_decimals = price_decimals;
            self.size_decimals = size_decimals;
        } else {
            if high > self.high {
                self.high = high;
            }
            if low < self.low {
                self.low = low;
            }
            self.close = close;
            self.volume += volume;
            self.open_interest = open_interest;
            self.trade_count = self.trade_count.saturating_add(trade_count);
            self.flags |= flags;
            self.price_decimals = self.price_decimals.max(price_decimals);
            self.size_decimals = self.size_decimals.max(size_decimals);
        }
        Ok(())
    }

    fn flush(&mut self, emit: &mut impl FnMut(ExportRecord) -> AppResult<()>) -> AppResult<()> {
        let Some(bucket) = self.current_bucket.take() else {
            return Ok(());
        };
        let (date_iso, time_hms) = format_timestamp_us(bucket, self.offset_minutes, false)?;
        let time_out = if self.bucket_us == MICROS_PER_DAY {
            String::new()
        } else {
            time_hms
        };
        let record = ExportRecord::Bar(ExportBarRecord {
            exchange: self.exchange.clone(),
            symbol: self.symbol.clone(),
            date_iso,
            time_hms: time_out,
            time_us: bucket,
            open: self.open,
            high: self.high,
            low: self.low,
            close: self.close,
            prev_close: self.prev_close,
            volume: self.volume,
            open_interest: self.open_interest,
            trade_count: Some(self.trade_count),
            flags: self.flags,
            price_decimals: self.price_decimals,
            size_decimals: self.size_decimals,
        });
        self.prev_close = Some(self.close);
        emit(record)
    }
}

struct ProgressTracker<F> {
    job_id: String,
    total_symbols: usize,
    last_emit: Instant,
    last_row_emit: u64,
    callback: F,
}

impl<F> ProgressTracker<F>
where
    F: FnMut(QuoteExportProgressEvent),
{
    fn new(job_id: String, total_symbols: usize, callback: F) -> Self {
        Self {
            job_id,
            total_symbols,
            last_emit: Instant::now() - PROGRESS_MIN_INTERVAL,
            last_row_emit: 0,
            callback,
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn maybe_emit(
        &mut self,
        processed_symbols: usize,
        written_rows: u64,
        written_files: usize,
        exchange: Option<&str>,
        symbol: Option<&str>,
        status: &str,
        force: bool,
    ) {
        let elapsed_ok = self.last_emit.elapsed() >= PROGRESS_MIN_INTERVAL;
        let row_jump = written_rows.saturating_sub(self.last_row_emit) >= PROGRESS_ROW_INTERVAL;
        if !force
            && !elapsed_ok
            && !row_jump
            && (processed_symbols == 0 || processed_symbols % PROGRESS_SYMBOL_INTERVAL != 0)
        {
            return;
        }
        self.last_emit = Instant::now();
        self.last_row_emit = written_rows;
        let percent = if self.total_symbols == 0 {
            if status == "complete" {
                100
            } else {
                0
            }
        } else {
            ((processed_symbols as f64 / self.total_symbols as f64) * 100.0)
                .round()
                .clamp(0.0, 100.0) as u8
        };
        let message = match (status, exchange, symbol) {
            ("cancelled", _, _) => format!(
                "Export cancelled after {processed_symbols}/{} symbols ({written_rows} rows).",
                self.total_symbols
            ),
            ("complete", _, _) => {
                format!("Exported {written_rows} rows across {written_files} file(s).")
            }
            (_, Some(ex), Some(sym)) => format!(
                "Exporting {ex}:{sym} ({processed_symbols}/{} · {written_rows} rows)",
                self.total_symbols
            ),
            _ => format!(
                "Preparing export ({processed_symbols}/{})...",
                self.total_symbols
            ),
        };
        (self.callback)(QuoteExportProgressEvent {
            job_id: self.job_id.clone(),
            processed_symbols,
            total_symbols: self.total_symbols,
            written_rows,
            written_files,
            current_exchange: exchange.map(str::to_string),
            current_symbol: symbol.map(str::to_string),
            percent,
            status: status.to_string(),
            message,
        });
    }
}

fn sanitize_filename_component(value: &str) -> AppResult<String> {
    let mut sanitized = String::with_capacity(value.len());
    for ch in value.trim().chars() {
        if ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.') {
            sanitized.push(ch);
        } else {
            sanitized.push('_');
        }
    }
    while sanitized.ends_with(['.', ' ']) {
        sanitized.pop();
    }
    if sanitized.is_empty() {
        return Err(format!("Cannot build safe export filename from {value:?}."));
    }
    validate_component(&sanitized)?;
    Ok(sanitized)
}

fn make_sibling_temp_path(dest_path: &Path, job_id: &str) -> AppResult<PathBuf> {
    let seq = TEMP_FILE_COUNTER.fetch_add(1, Ordering::Relaxed);
    let safe_job = sanitize_filename_component(job_id)
        .unwrap_or_else(|_| "job".to_string())
        .chars()
        .take(24)
        .collect::<String>();
    let parent = dest_path.parent().unwrap_or_else(|| Path::new("."));
    let name = format!(".quote-export.{safe_job}.{seq}.tmp");
    validate_component(&name)?;
    Ok(parent.join(name))
}

fn decimals_from_scale(scale: u32) -> u8 {
    if scale <= 1 {
        return 0;
    }
    let mut rem = scale;
    let mut count = 0_u8;
    while rem > 1 && count < 9 {
        rem /= 10;
        count += 1;
    }
    if 10_u32.pow(u32::from(count)) == scale {
        count
    } else {
        count.saturating_add(1).min(9)
    }
}

fn format_decimal(value: f64, decimals: u8) -> String {
    if !value.is_finite() {
        return String::new();
    }
    let precision = usize::from(decimals.min(9));
    let mut text = format!("{value:.precision$}");
    if text.contains('.') {
        while text.ends_with('0') {
            text.pop();
        }
        if text.ends_with('.') {
            text.pop();
        }
    }
    if text == "-0" {
        "0".to_string()
    } else {
        text
    }
}

fn format_date_compact(date_iso: &str) -> String {
    if date_iso.len() == 10 {
        format!("{}{}{}", &date_iso[0..4], &date_iso[5..7], &date_iso[8..10])
    } else {
        date_iso.to_string()
    }
}

fn format_time_compact(time_hms: &str) -> String {
    time_hms
        .chars()
        .take(8)
        .filter(|ch| ch.is_ascii_digit())
        .collect()
}

fn format_ninjatrader_datetime(date_iso: &str, time_hms: &str, is_tick: bool) -> String {
    let date = format_date_compact(date_iso);
    if time_hms.is_empty() {
        return date;
    }
    let time = format_time_compact(time_hms);
    if is_tick {
        let micros = time_hms
            .split_once('.')
            .map(|(_, frac)| {
                let mut padded = frac
                    .chars()
                    .filter(|c| c.is_ascii_digit())
                    .take(7)
                    .collect::<String>();
                while padded.len() < 7 {
                    padded.push('0');
                }
                padded
            })
            .unwrap_or_else(|| "0000000".to_string());
        format!("{date} {time} {micros}")
    } else {
        format!("{date} {time}")
    }
}

fn write_csv_field(writer: &mut BufWriter<File>, value: &str, delimiter: char) -> AppResult<()> {
    let needs_quote = value.contains(delimiter)
        || value.contains('"')
        || value.contains('\n')
        || value.contains('\r');
    if !needs_quote {
        return writer
            .write_all(value.as_bytes())
            .map_err(|error| format!("Cannot write export field: {error}"));
    }
    writer
        .write_all(b"\"")
        .map_err(|error| format!("Cannot write export quote: {error}"))?;
    for ch in value.chars() {
        if ch == '"' {
            writer
                .write_all(b"\"\"")
                .map_err(|error| format!("Cannot write escaped quote: {error}"))?;
        } else {
            let mut buf = [0_u8; 4];
            writer
                .write_all(ch.encode_utf8(&mut buf).as_bytes())
                .map_err(|error| format!("Cannot write export char: {error}"))?;
        }
    }
    writer
        .write_all(b"\"")
        .map_err(|error| format!("Cannot write closing quote: {error}"))
}

fn write_delimited_line(
    writer: &mut BufWriter<File>,
    fields: &[String],
    delimiter: char,
) -> AppResult<()> {
    let mut delim_buf = [0_u8; 4];
    let delim_bytes = delimiter.encode_utf8(&mut delim_buf).as_bytes();
    for (idx, field) in fields.iter().enumerate() {
        if idx > 0 {
            writer
                .write_all(delim_bytes)
                .map_err(|error| format!("Cannot write delimiter: {error}"))?;
        }
        write_csv_field(writer, field, delimiter)?;
    }
    writer
        .write_all(b"\n")
        .map_err(|error| format!("Cannot write newline: {error}"))
}

fn write_delimited_header(
    writer: &mut BufWriter<File>,
    preset: QuoteExportPreset,
    shape: ExportRowShape,
    delimiter: char,
) -> AppResult<()> {
    let cols: &[&str] = match (preset, shape) {
        (QuoteExportPreset::RawTick, _) => &[
            "Exchange",
            "Symbol",
            "TimestampUs",
            "Date",
            "Time",
            "Price",
            "Size",
            "Side",
            "Sequence",
            "Flags",
        ],
        (QuoteExportPreset::Amibroker, ExportRowShape::Daily) => &[
            "Ticker", "Date_YMD", "Open", "High", "Low", "Close", "Volume", "OpenInt",
        ],
        (QuoteExportPreset::Amibroker, ExportRowShape::IntradayBar) => &[
            "Ticker", "Date_YMD", "Time", "Open", "High", "Low", "Close", "Volume", "OpenInt",
        ],
        (QuoteExportPreset::Amibroker, ExportRowShape::Tick) => {
            &["Ticker", "Date_YMD", "Time", "Close", "Volume"]
        }
        (QuoteExportPreset::Ninjatrader, ExportRowShape::Tick) => &["DateTime", "Price", "Volume"],
        (QuoteExportPreset::Ninjatrader, _) => {
            &["DateTime", "Open", "High", "Low", "Close", "Volume"]
        }
        (QuoteExportPreset::Generic, ExportRowShape::Daily) => &[
            "Exchange",
            "Symbol",
            "Date",
            "Open",
            "High",
            "Low",
            "Close",
            "PrevClose",
            "Volume",
            "OpenInterest",
        ],
        (QuoteExportPreset::Generic, ExportRowShape::IntradayBar) => &[
            "Exchange",
            "Symbol",
            "Date",
            "Time",
            "Open",
            "High",
            "Low",
            "Close",
            "Volume",
            "OpenInterest",
            "TradeCount",
            "Flags",
        ],
        (QuoteExportPreset::Generic, ExportRowShape::Tick) => &[
            "Exchange", "Symbol", "Date", "Time", "Price", "Size", "Side", "Sequence", "Flags",
        ],
    };
    let owned: Vec<String> = cols.iter().map(|c| (*c).to_string()).collect();
    write_delimited_line(writer, &owned, delimiter)
}

fn write_delimited_row(
    writer: &mut BufWriter<File>,
    preset: QuoteExportPreset,
    shape: ExportRowShape,
    delimiter: char,
    record: &ExportRecord,
) -> AppResult<()> {
    match (preset, record) {
        (QuoteExportPreset::RawTick, ExportRecord::Tick(t)) => {
            let fields = [
                t.exchange.clone(),
                t.symbol.clone(),
                t.time_us.to_string(),
                t.date_iso.clone(),
                t.time_hms_micros.clone(),
                format_decimal(t.price, t.price_decimals),
                format_decimal(t.size, t.size_decimals),
                t.side.clone(),
                t.sequence.to_string(),
                t.flags.to_string(),
            ];
            write_delimited_line(writer, &fields, delimiter)
        }
        (QuoteExportPreset::Amibroker, ExportRecord::Bar(b)) => {
            let date_ymd = format_date_compact(&b.date_iso);
            if matches!(shape, ExportRowShape::Daily) {
                let fields = [
                    b.symbol.clone(),
                    date_ymd,
                    format_decimal(b.open, b.price_decimals),
                    format_decimal(b.high, b.price_decimals),
                    format_decimal(b.low, b.price_decimals),
                    format_decimal(b.close, b.price_decimals),
                    format_decimal(b.volume, b.size_decimals),
                    format_decimal(b.open_interest, b.size_decimals),
                ];
                write_delimited_line(writer, &fields, delimiter)
            } else {
                let fields = [
                    b.symbol.clone(),
                    date_ymd,
                    b.time_hms.clone(),
                    format_decimal(b.open, b.price_decimals),
                    format_decimal(b.high, b.price_decimals),
                    format_decimal(b.low, b.price_decimals),
                    format_decimal(b.close, b.price_decimals),
                    format_decimal(b.volume, b.size_decimals),
                    format_decimal(b.open_interest, b.size_decimals),
                ];
                write_delimited_line(writer, &fields, delimiter)
            }
        }
        (QuoteExportPreset::Amibroker, ExportRecord::Tick(t)) => {
            let fields = [
                t.symbol.clone(),
                format_date_compact(&t.date_iso),
                t.time_hms_micros.clone(),
                format_decimal(t.price, t.price_decimals),
                format_decimal(t.size, t.size_decimals),
            ];
            write_delimited_line(writer, &fields, delimiter)
        }
        (QuoteExportPreset::Ninjatrader, ExportRecord::Bar(b)) => {
            let dt = if matches!(shape, ExportRowShape::Daily) {
                format_date_compact(&b.date_iso)
            } else {
                format_ninjatrader_datetime(&b.date_iso, &b.time_hms, false)
            };
            let fields = [
                dt,
                format_decimal(b.open, b.price_decimals),
                format_decimal(b.high, b.price_decimals),
                format_decimal(b.low, b.price_decimals),
                format_decimal(b.close, b.price_decimals),
                format_decimal(b.volume, b.size_decimals),
            ];
            write_delimited_line(writer, &fields, delimiter)
        }
        (QuoteExportPreset::Ninjatrader, ExportRecord::Tick(t)) => {
            let dt = format_ninjatrader_datetime(&t.date_iso, &t.time_hms_micros, true);
            let fields = [
                dt,
                format_decimal(t.price, t.price_decimals),
                format_decimal(t.size, t.size_decimals),
            ];
            write_delimited_line(writer, &fields, delimiter)
        }
        (QuoteExportPreset::Generic, ExportRecord::Bar(b)) => {
            if matches!(shape, ExportRowShape::Daily) {
                let fields = [
                    b.exchange.clone(),
                    b.symbol.clone(),
                    b.date_iso.clone(),
                    format_decimal(b.open, b.price_decimals),
                    format_decimal(b.high, b.price_decimals),
                    format_decimal(b.low, b.price_decimals),
                    format_decimal(b.close, b.price_decimals),
                    b.prev_close
                        .map(|v| format_decimal(v, b.price_decimals))
                        .unwrap_or_default(),
                    format_decimal(b.volume, b.size_decimals),
                    format_decimal(b.open_interest, b.size_decimals),
                ];
                write_delimited_line(writer, &fields, delimiter)
            } else {
                let fields = [
                    b.exchange.clone(),
                    b.symbol.clone(),
                    b.date_iso.clone(),
                    b.time_hms.clone(),
                    format_decimal(b.open, b.price_decimals),
                    format_decimal(b.high, b.price_decimals),
                    format_decimal(b.low, b.price_decimals),
                    format_decimal(b.close, b.price_decimals),
                    format_decimal(b.volume, b.size_decimals),
                    format_decimal(b.open_interest, b.size_decimals),
                    b.trade_count.map(|v| v.to_string()).unwrap_or_default(),
                    b.flags.to_string(),
                ];
                write_delimited_line(writer, &fields, delimiter)
            }
        }
        (QuoteExportPreset::Generic, ExportRecord::Tick(t)) => {
            let fields = [
                t.exchange.clone(),
                t.symbol.clone(),
                t.date_iso.clone(),
                t.time_hms_micros.clone(),
                format_decimal(t.price, t.price_decimals),
                format_decimal(t.size, t.size_decimals),
                t.side.clone(),
                t.sequence.to_string(),
                t.flags.to_string(),
            ];
            write_delimited_line(writer, &fields, delimiter)
        }
        (QuoteExportPreset::RawTick, ExportRecord::Bar(_)) => {
            Err("Raw tick preset can only export un-resampled tick records.".to_string())
        }
    }
}

fn write_json_number_or_null(
    writer: &mut BufWriter<File>,
    value: Option<f64>,
    decimals: u8,
) -> AppResult<()> {
    match value {
        Some(v) if v.is_finite() => writer
            .write_all(format_decimal(v, decimals).as_bytes())
            .map_err(|error| format!("Cannot write JSON number: {error}")),
        _ => writer
            .write_all(b"null")
            .map_err(|error| format!("Cannot write JSON null: {error}")),
    }
}

fn write_json_string(writer: &mut BufWriter<File>, value: &str) -> AppResult<()> {
    serde_json::to_writer(&mut *writer, value)
        .map_err(|error| format!("Cannot write JSON string: {error}"))
}

fn write_json_object(
    writer: &mut BufWriter<File>,
    preset: QuoteExportPreset,
    shape: ExportRowShape,
    record: &ExportRecord,
) -> AppResult<()> {
    match (preset, record) {
        (QuoteExportPreset::RawTick, ExportRecord::Tick(t)) => {
            writer
                .write_all(b"{\"exchange\":")
                .map_err(|e| e.to_string())?;
            write_json_string(writer, &t.exchange)?;
            writer
                .write_all(b",\"symbol\":")
                .map_err(|e| e.to_string())?;
            write_json_string(writer, &t.symbol)?;
            write!(writer, ",\"timestampUs\":{},\"date\":", t.time_us)
                .map_err(|e| e.to_string())?;
            write_json_string(writer, &t.date_iso)?;
            writer.write_all(b",\"time\":").map_err(|e| e.to_string())?;
            write_json_string(writer, &t.time_hms_micros)?;
            writer
                .write_all(b",\"price\":")
                .map_err(|e| e.to_string())?;
            write_json_number_or_null(writer, Some(t.price), t.price_decimals)?;
            writer.write_all(b",\"size\":").map_err(|e| e.to_string())?;
            write_json_number_or_null(writer, Some(t.size), t.size_decimals)?;
            writer.write_all(b",\"side\":").map_err(|e| e.to_string())?;
            write_json_string(writer, &t.side)?;
            write!(
                writer,
                ",\"sequence\":{},\"flags\":{}}}",
                t.sequence, t.flags
            )
            .map_err(|e| e.to_string())
        }
        (_, ExportRecord::Tick(t)) => {
            writer
                .write_all(b"{\"exchange\":")
                .map_err(|e| e.to_string())?;
            write_json_string(writer, &t.exchange)?;
            writer
                .write_all(b",\"symbol\":")
                .map_err(|e| e.to_string())?;
            write_json_string(writer, &t.symbol)?;
            writer.write_all(b",\"date\":").map_err(|e| e.to_string())?;
            write_json_string(writer, &t.date_iso)?;
            writer.write_all(b",\"time\":").map_err(|e| e.to_string())?;
            write_json_string(writer, &t.time_hms_micros)?;
            writer
                .write_all(b",\"price\":")
                .map_err(|e| e.to_string())?;
            write_json_number_or_null(writer, Some(t.price), t.price_decimals)?;
            writer.write_all(b",\"size\":").map_err(|e| e.to_string())?;
            write_json_number_or_null(writer, Some(t.size), t.size_decimals)?;
            writer.write_all(b",\"side\":").map_err(|e| e.to_string())?;
            write_json_string(writer, &t.side)?;
            write!(
                writer,
                ",\"sequence\":{},\"flags\":{}}}",
                t.sequence, t.flags
            )
            .map_err(|e| e.to_string())
        }
        (_, ExportRecord::Bar(b)) => {
            writer
                .write_all(b"{\"exchange\":")
                .map_err(|e| e.to_string())?;
            write_json_string(writer, &b.exchange)?;
            writer
                .write_all(b",\"symbol\":")
                .map_err(|e| e.to_string())?;
            write_json_string(writer, &b.symbol)?;
            writer.write_all(b",\"date\":").map_err(|e| e.to_string())?;
            write_json_string(writer, &b.date_iso)?;
            if !matches!(shape, ExportRowShape::Daily) {
                writer.write_all(b",\"time\":").map_err(|e| e.to_string())?;
                write_json_string(writer, &b.time_hms)?;
            }
            writer.write_all(b",\"open\":").map_err(|e| e.to_string())?;
            write_json_number_or_null(writer, Some(b.open), b.price_decimals)?;
            writer.write_all(b",\"high\":").map_err(|e| e.to_string())?;
            write_json_number_or_null(writer, Some(b.high), b.price_decimals)?;
            writer.write_all(b",\"low\":").map_err(|e| e.to_string())?;
            write_json_number_or_null(writer, Some(b.low), b.price_decimals)?;
            writer
                .write_all(b",\"close\":")
                .map_err(|e| e.to_string())?;
            write_json_number_or_null(writer, Some(b.close), b.price_decimals)?;
            if matches!(shape, ExportRowShape::Daily) {
                writer
                    .write_all(b",\"prevClose\":")
                    .map_err(|e| e.to_string())?;
                write_json_number_or_null(writer, b.prev_close, b.price_decimals)?;
            }
            writer
                .write_all(b",\"volume\":")
                .map_err(|e| e.to_string())?;
            write_json_number_or_null(writer, Some(b.volume), b.size_decimals)?;
            writer
                .write_all(b",\"openInterest\":")
                .map_err(|e| e.to_string())?;
            write_json_number_or_null(writer, Some(b.open_interest), b.size_decimals)?;
            if !matches!(shape, ExportRowShape::Daily) {
                write!(
                    writer,
                    ",\"tradeCount\":{},\"flags\":{}",
                    b.trade_count.unwrap_or(0),
                    b.flags
                )
                .map_err(|e| e.to_string())?;
            }
            writer.write_all(b"}").map_err(|e| e.to_string())
        }
    }
}

fn validate_export_config(request: &QuoteExportRequest) -> AppResult<ValidatedExportConfig> {
    let job_id = request.job_id.trim();
    if job_id.is_empty() {
        return Err("Quote export jobId is required.".to_string());
    }
    let raw_target = request.target_path.trim();
    if raw_target.is_empty() {
        return Err("Export target path is required.".to_string());
    }

    let delimiter = match request.delimiter.as_deref() {
        None | Some("") => {
            if request.preset == QuoteExportPreset::Ninjatrader {
                ';'
            } else {
                ','
            }
        }
        Some(",") => ',',
        Some("\t") => '\t',
        Some(";") => ';',
        Some("|") => '|',
        Some(other) => {
            return Err(format!(
                "Unsupported export delimiter {other:?}; expected ',', '\\t', ';', or '|'."
            ));
        }
    };

    let effective_basis = if request.store == QuoteExportStore::DailyAdj {
        QuoteExportPriceBasis::Adjusted
    } else {
        request.price_basis
    };
    if effective_basis == QuoteExportPriceBasis::Adjusted
        && !matches!(
            request.store,
            QuoteExportStore::DailyRaw | QuoteExportStore::DailyAdj
        )
    {
        return Err(
            "Adjusted price basis is only available for daily EOD stores (daily_raw / daily_adj)."
                .to_string(),
        );
    }

    let resample = request.resample_timeframe;
    match (request.store, resample) {
        (
            QuoteExportStore::DailyRaw | QuoteExportStore::DailyAdj | QuoteExportStore::BrokerDaily,
            QuoteExportResample::Native | QuoteExportResample::D1,
        ) => {}
        (
            QuoteExportStore::DailyRaw | QuoteExportStore::DailyAdj | QuoteExportStore::BrokerDaily,
            other,
        ) => {
            return Err(format!(
                "Cannot upsample daily store to {:?}; choose 'native' or '1d'.",
                other
            ));
        }
        (QuoteExportStore::Bars1m, _) => {}
        (QuoteExportStore::Bars1s | QuoteExportStore::Ticks, _) => {}
    }

    if request.preset == QuoteExportPreset::RawTick
        && (request.store != QuoteExportStore::Ticks || resample != QuoteExportResample::Native)
    {
        return Err(
            "The raw_tick preset requires store 'ticks' with resampleTimeframe 'native'."
                .to_string(),
        );
    }

    let from_date = request
        .from_date
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| {
            let day = parse_iso_date_to_day_number(s)?;
            Ok::<(String, i64), String>((s.to_string(), day))
        })
        .transpose()?;
    let to_date = request
        .to_date
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| {
            let day = parse_iso_date_to_day_number(s)?;
            Ok::<(String, i64), String>((s.to_string(), day))
        })
        .transpose()?;
    if let (Some((_, from_day)), Some((_, to_day))) = (&from_date, &to_date) {
        if from_day > to_day {
            return Err("Export start date must not be after end date.".to_string());
        }
    }

    Ok(ValidatedExportConfig {
        job_id: job_id.to_string(),
        format: request.format,
        preset: request.preset,
        delimiter,
        include_header: request.include_header,
        timezone: request.timezone,
        effective_basis,
        resample,
        store: request.store,
        scope: request.scope,
        from_date: from_date.as_ref().map(|(s, _)| s.clone()),
        to_date: to_date.as_ref().map(|(s, _)| s.clone()),
        from_day_number: from_date.map(|(_, d)| d),
        to_day_number: to_date.map(|(_, d)| d),
        file_layout: request.file_layout,
        target_path: PathBuf::from(raw_target),
        include_inactive: request.include_inactive.unwrap_or(false),
    })
}

fn resolve_target_symbols(
    database_folder: &Path,
    connection: &Connection,
    request: &QuoteExportRequest,
    config: &ValidatedExportConfig,
) -> AppResult<Vec<(String, String)>> {
    match config.scope {
        QuoteExportScope::CurrentSymbol => {
            let exchange = request.exchange.as_deref().ok_or_else(|| {
                "Export exchange is required for current_symbol scope.".to_string()
            })?;
            let symbol = request
                .symbol
                .as_deref()
                .ok_or_else(|| "Export symbol is required for current_symbol scope.".to_string())?;
            let key = if config.store.is_daily() {
                (normalize_exchange(exchange)?, normalize_symbol(symbol)?)
            } else {
                checked_symbol_key(exchange, symbol)?
            };
            Ok(vec![key])
        }
        QuoteExportScope::SymbolList => {
            let raw = request
                .symbols
                .as_ref()
                .filter(|list| !list.is_empty())
                .ok_or_else(|| "Provide at least one symbol for symbol_list scope.".to_string())?;
            let mut seen = BTreeMap::new();
            for target in raw {
                let key = if config.store.is_daily() {
                    (
                        normalize_exchange(&target.exchange)?,
                        normalize_symbol(&target.symbol)?,
                    )
                } else {
                    checked_symbol_key(&target.exchange, &target.symbol)?
                };
                seen.insert(key, ());
            }
            Ok(seen.into_keys().collect())
        }
        QuoteExportScope::EntireExchange => {
            let exchange = request
                .exchange
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    "Export exchange (or 'ALL') is required for entire_exchange scope.".to_string()
                })?;
            let store_filter = match config.store {
                QuoteExportStore::DailyRaw => "daily_raw",
                QuoteExportStore::DailyAdj => "daily_adj",
                QuoteExportStore::BrokerDaily => "broker_daily",
                QuoteExportStore::Bars1m => "bars_1m",
                QuoteExportStore::Bars1s => "bars_1s",
                QuoteExportStore::Ticks => "ticks",
            };
            let entries = list_quote_editor_symbols_internal(
                connection,
                Some(database_folder),
                &QuoteEditorSymbolFilter {
                    exchange: Some(exchange.to_string()),
                    store_filter: Some(store_filter.to_string()),
                    include_inactive: Some(config.include_inactive),
                    limit: Some(20_000),
                    ..Default::default()
                },
            )?;
            let mut targets: Vec<(String, String)> = entries
                .into_iter()
                .map(|entry| (entry.exchange, entry.symbol))
                .collect();
            targets.sort();
            targets.dedup();
            Ok(targets)
        }
        QuoteExportScope::SelectedRows => Ok(Vec::new()),
    }
}

fn time_bounds_for_offset(
    config: &ValidatedExportConfig,
    offset_minutes: i16,
) -> AppResult<(Option<i64>, Option<i64>)> {
    let shift_us = i64::from(offset_minutes)
        .checked_mul(MICROS_PER_MINUTE)
        .ok_or_else(|| "Timezone offset overflows timestamp arithmetic.".to_string())?;
    let from_us = match config.from_day_number {
        Some(day) => {
            let local_start = day
                .checked_mul(MICROS_PER_DAY)
                .ok_or_else(|| "fromDate overflows timestamp range.".to_string())?;
            Some(
                local_start
                    .checked_sub(shift_us)
                    .ok_or_else(|| "fromDate overflows timezone shift.".to_string())?,
            )
        }
        None => None,
    };
    let to_us = match config.to_day_number {
        Some(day) => {
            let local_end = day
                .checked_add(1)
                .and_then(|next_day| next_day.checked_mul(MICROS_PER_DAY))
                .and_then(|next_start| next_start.checked_sub(1))
                .ok_or_else(|| "toDate overflows timestamp range.".to_string())?;
            Some(
                local_end
                    .checked_sub(shift_us)
                    .ok_or_else(|| "toDate overflows timezone shift.".to_string())?,
            )
        }
        None => None,
    };
    Ok((from_us, to_us))
}

fn load_raw_daily_records(
    database_folder: &Path,
    connection: &Connection,
    exchange: &str,
    symbol: &str,
    from_date: Option<&str>,
    to_date: Option<&str>,
) -> AppResult<(u32, Vec<EodRecord>)> {
    let storage_mode = get_price_storage_mode(connection)?;
    let mut price_scale = DEFAULT_SCALE;
    let mut merged: BTreeMap<u32, EodRecord> = BTreeMap::new();

    let bin_path = eod_path(database_folder, exchange, symbol)?;
    if bin_path.exists() {
        let bin_file = BinaryEodFile::open(&bin_path)?;
        if bin_file.header.price_scale > 0 {
            price_scale = bin_file.header.price_scale;
        }
        let start_u32 = from_date.map(date_to_u32).unwrap_or(0);
        let end_u32 = to_date.map(date_to_u32).unwrap_or(99_999_999);
        for record in bin_file.read_range(start_u32, end_u32)? {
            merged.insert(record.date, record);
        }
    }

    if storage_mode == PriceStorageMode::Hybrid {
        let mut statement = connection
            .prepare(
                "SELECT date, open, high, low, close, prev_close, volume, open_interest
                 FROM eod_prices
                 WHERE symbol = ?1 AND exchange = ?2
                   AND (?3 IS NULL OR date >= ?3)
                   AND (?4 IS NULL OR date <= ?4)
                 ORDER BY date ASC",
            )
            .map_err(|error| error.to_string())?;
        let scale = f64::from(price_scale);
        let rows = statement
            .query_map(params![symbol, exchange, from_date, to_date], |row| {
                let date_str: String = row.get(0)?;
                let open: f64 = row.get(1)?;
                let high: f64 = row.get(2)?;
                let low: f64 = row.get(3)?;
                let close: f64 = row.get(4)?;
                let prev_close: Option<f64> = row.get(5)?;
                let volume: i64 = row.get(6)?;
                let open_interest: i64 = row.get(7).unwrap_or(0);
                Ok(EodRecord {
                    date: date_to_u32(&date_str),
                    flags: 0,
                    open: (open * scale).round() as i64,
                    high: (high * scale).round() as i64,
                    low: (low * scale).round() as i64,
                    close: (close * scale).round() as i64,
                    prev_close: prev_close.map(|v| (v * scale).round() as i64).unwrap_or(0),
                    volume: volume.max(0) as u64,
                    oi: open_interest.max(0) as u64,
                })
            })
            .map_err(|error| error.to_string())?;
        for row_res in rows {
            let record = row_res.map_err(|error| error.to_string())?;
            merged.entry(record.date).or_insert(record);
        }
    }

    Ok((price_scale, merged.into_values().collect()))
}

fn load_adjusted_daily_rows(
    database_folder: &Path,
    connection: &Connection,
    exchange: &str,
    symbol: &str,
    from_date: Option<&str>,
    to_date: Option<&str>,
) -> AppResult<Vec<PriceRow>> {
    let from = from_date.unwrap_or(FIRST_EOD_DATE);
    let to = to_date.unwrap_or(LAST_EOD_DATE);
    if let Some(context) = resolve_instrument_context(connection, symbol, exchange)? {
        if let Some(rows) = try_read_fresh_adjusted_price_rows(
            database_folder,
            connection,
            &context,
            from,
            to,
            None,
        )? {
            return Ok(rows);
        }
        let raw_rows = load_unified_price_rows(database_folder, connection, &context, from, to)?;
        return apply_corporate_adjustments(raw_rows, &context.corporate_actions, false, false);
    }

    let adj_path = adjusted_eod_path(database_folder, exchange, symbol)?;
    if !adj_path.exists() {
        return Ok(Vec::new());
    }
    let adj_file = BinaryEodFile::open(&adj_path)?;
    let scale = f64::from(if adj_file.header.price_scale > 0 {
        adj_file.header.price_scale
    } else {
        DEFAULT_SCALE
    });
    let start_u32 = date_to_u32(from);
    let end_u32 = date_to_u32(to);
    let rows = adj_file
        .read_range(start_u32, end_u32)?
        .into_iter()
        .map(|record| PriceRow {
            symbol: symbol.to_string(),
            date: u32_to_date(record.date),
            open: record.open as f64 / scale,
            high: record.high as f64 / scale,
            low: record.low as f64 / scale,
            close: record.close as f64 / scale,
            prev_close: (record.prev_close > 0).then(|| record.prev_close as f64 / scale),
            volume: record.volume as i64,
            open_interest: record.oi as i64,
        })
        .collect();
    Ok(rows)
}

fn stream_symbol_records(
    database_folder: &Path,
    connection: &Connection,
    config: &ValidatedExportConfig,
    exchange: &str,
    symbol: &str,
    pc_utc_offset_minutes: i16,
    cancel_flag: &AtomicBool,
    emit: &mut impl FnMut(ExportRecord) -> AppResult<()>,
) -> AppResult<bool> {
    if cancel_flag.load(Ordering::Acquire) {
        return Ok(true);
    }
    match config.store {
        QuoteExportStore::DailyRaw | QuoteExportStore::DailyAdj => {
            if config.effective_basis == QuoteExportPriceBasis::Adjusted {
                let rows = load_adjusted_daily_rows(
                    database_folder,
                    connection,
                    exchange,
                    symbol,
                    config.from_date.as_deref(),
                    config.to_date.as_deref(),
                )?;
                for (idx, row) in rows.into_iter().enumerate() {
                    if idx % CANCEL_CHECK_INTERVAL == 0 && cancel_flag.load(Ordering::Acquire) {
                        return Ok(true);
                    }
                    let time_us = parse_iso_date_to_day_number(&row.date)
                        .map(|d| d * MICROS_PER_DAY)
                        .unwrap_or(0);
                    emit(ExportRecord::Bar(ExportBarRecord {
                        exchange: exchange.to_string(),
                        symbol: symbol.to_string(),
                        date_iso: row.date,
                        time_hms: String::new(),
                        time_us,
                        open: row.open,
                        high: row.high,
                        low: row.low,
                        close: row.close,
                        prev_close: row.prev_close,
                        volume: row.volume as f64,
                        open_interest: row.open_interest as f64,
                        trade_count: None,
                        flags: 0,
                        price_decimals: 6,
                        size_decimals: 0,
                    }))?;
                }
            } else {
                let (price_scale, records) = load_raw_daily_records(
                    database_folder,
                    connection,
                    exchange,
                    symbol,
                    config.from_date.as_deref(),
                    config.to_date.as_deref(),
                )?;
                let decimals = decimals_from_scale(price_scale);
                for (idx, record) in records.into_iter().enumerate() {
                    if idx % CANCEL_CHECK_INTERVAL == 0 && cancel_flag.load(Ordering::Acquire) {
                        return Ok(true);
                    }
                    let date_iso = u32_to_date(record.date);
                    let time_us = parse_iso_date_to_day_number(&date_iso)
                        .map(|d| d * MICROS_PER_DAY)
                        .unwrap_or(0);
                    emit(ExportRecord::Bar(ExportBarRecord {
                        exchange: exchange.to_string(),
                        symbol: symbol.to_string(),
                        date_iso,
                        time_hms: String::new(),
                        time_us,
                        open: unscale_i64(record.open, price_scale),
                        high: unscale_i64(record.high, price_scale),
                        low: unscale_i64(record.low, price_scale),
                        close: unscale_i64(record.close, price_scale),
                        prev_close: (record.prev_close > 0)
                            .then(|| unscale_i64(record.prev_close, price_scale)),
                        volume: record.volume as f64,
                        open_interest: record.oi as f64,
                        trade_count: None,
                        flags: record.flags,
                        price_decimals: decimals,
                        size_decimals: 0,
                    }))?;
                }
            }
            Ok(false)
        }
        QuoteExportStore::BrokerDaily => {
            let from_ymd = config
                .from_date
                .as_deref()
                .map(parse_iso_date_to_yyyymmdd)
                .transpose()?;
            let to_ymd = config
                .to_date
                .as_deref()
                .map(parse_iso_date_to_yyyymmdd)
                .transpose()?;
            let Some((_, price_scale, mut records)) =
                read_broker_days_for_editor(database_folder, connection, exchange, symbol)?
            else {
                return Ok(false);
            };
            records.sort_by_key(|r| r.date);
            let decimals = decimals_from_scale(price_scale);
            for (idx, record) in records.into_iter().enumerate() {
                if idx % CANCEL_CHECK_INTERVAL == 0 && cancel_flag.load(Ordering::Acquire) {
                    return Ok(true);
                }
                if from_ymd.is_some_and(|f| record.date < f)
                    || to_ymd.is_some_and(|t| record.date > t)
                {
                    continue;
                }
                emit(ExportRecord::Bar(ExportBarRecord {
                    exchange: exchange.to_string(),
                    symbol: symbol.to_string(),
                    date_iso: format_yyyymmdd_iso(record.date),
                    time_hms: String::new(),
                    time_us: day_start_us_from_yyyymmdd(record.date)?,
                    open: unscale_i64(record.open, price_scale),
                    high: unscale_i64(record.high, price_scale),
                    low: unscale_i64(record.low, price_scale),
                    close: unscale_i64(record.close, price_scale),
                    prev_close: (record.prev_close > 0)
                        .then(|| unscale_i64(record.prev_close, price_scale)),
                    volume: record.volume as f64,
                    open_interest: record.open_interest as f64,
                    trade_count: None,
                    flags: 0,
                    price_decimals: decimals,
                    size_decimals: 0,
                }))?;
            }
            Ok(false)
        }
        QuoteExportStore::Bars1m => {
            let offset_minutes = resolve_timezone_offset(
                connection,
                exchange,
                config.timezone,
                pc_utc_offset_minutes,
            )?;
            let (from_us, to_us) = time_bounds_for_offset(config, offset_minutes)?;
            let months = bar_file_months(database_folder, exchange, symbol)?;
            let mut resampler = config
                .resample
                .bucket_duration_us()
                .map(|bucket_us| {
                    StreamingResampler::new(exchange, symbol, bucket_us, offset_minutes, 8, 0)
                })
                .transpose()?;
            let mut prev_close = None;
            for month_start_us in months {
                if cancel_flag.load(Ordering::Acquire) {
                    return Ok(true);
                }
                let (part_start, part_end) = bar_partition_bounds_us(month_start_us)?;
                if from_us.is_some_and(|f| part_end <= f) || to_us.is_some_and(|t| part_start > t) {
                    continue;
                }
                let path = bar_partition_path(database_folder, exchange, symbol, month_start_us)?;
                let Some((header, records)) = read_bar_partition(&path)? else {
                    continue;
                };
                let p_dec = decimals_from_scale(header.spec.price_scale);
                let s_dec = decimals_from_scale(header.spec.size_scale);
                for (idx, record) in records.into_iter().enumerate() {
                    if idx % CANCEL_CHECK_INTERVAL == 0 && cancel_flag.load(Ordering::Acquire) {
                        return Ok(true);
                    }
                    if from_us.is_some_and(|f| record.start_us < f)
                        || to_us.is_some_and(|t| record.start_us > t)
                    {
                        continue;
                    }
                    let open = unscale_i64(record.open, header.spec.price_scale);
                    let high = unscale_i64(record.high, header.spec.price_scale);
                    let low = unscale_i64(record.low, header.spec.price_scale);
                    let close = unscale_i64(record.close, header.spec.price_scale);
                    let volume = unscale_u64(record.volume, header.spec.size_scale);
                    let oi = unscale_u64(record.open_interest, header.spec.size_scale);
                    if let Some(resampler) = resampler.as_mut() {
                        resampler.push_bar(
                            record.start_us,
                            open,
                            high,
                            low,
                            close,
                            volume,
                            oi,
                            record.trade_count,
                            record.flags,
                            p_dec,
                            s_dec,
                            emit,
                        )?;
                    } else {
                        let (date_iso, time_hms) =
                            format_timestamp_us(record.start_us, offset_minutes, false)?;
                        emit(ExportRecord::Bar(ExportBarRecord {
                            exchange: exchange.to_string(),
                            symbol: symbol.to_string(),
                            date_iso,
                            time_hms,
                            time_us: record.start_us,
                            open,
                            high,
                            low,
                            close,
                            prev_close,
                            volume,
                            open_interest: oi,
                            trade_count: Some(record.trade_count),
                            flags: record.flags,
                            price_decimals: p_dec,
                            size_decimals: s_dec,
                        }))?;
                        prev_close = Some(close);
                    }
                }
            }
            if let Some(mut resampler) = resampler {
                resampler.flush(emit)?;
            }
            Ok(false)
        }
        QuoteExportStore::Bars1s => {
            let offset_minutes = resolve_timezone_offset(
                connection,
                exchange,
                config.timezone,
                pc_utc_offset_minutes,
            )?;
            let (from_us, to_us) = time_bounds_for_offset(config, offset_minutes)?;
            let days = second_file_days(database_folder, exchange, symbol)?;
            let mut resampler = config
                .resample
                .bucket_duration_us()
                .map(|bucket_us| {
                    StreamingResampler::new(exchange, symbol, bucket_us, offset_minutes, 8, 0)
                })
                .transpose()?;
            let mut prev_close = None;
            for day_number in days {
                if cancel_flag.load(Ordering::Acquire) {
                    return Ok(true);
                }
                let part_start = day_number * MICROS_PER_DAY;
                let part_end = (day_number + 1) * MICROS_PER_DAY;
                if from_us.is_some_and(|f| part_end <= f) || to_us.is_some_and(|t| part_start > t) {
                    continue;
                }
                let path = second_partition_path(database_folder, exchange, symbol, day_number)?;
                let Some((header, records)) = read_second_partition(&path)? else {
                    continue;
                };
                let p_dec = decimals_from_scale(header.spec.price_scale);
                let s_dec = decimals_from_scale(header.spec.size_scale);
                for (idx, record) in records.into_iter().enumerate() {
                    if idx % CANCEL_CHECK_INTERVAL == 0 && cancel_flag.load(Ordering::Acquire) {
                        return Ok(true);
                    }
                    if from_us.is_some_and(|f| record.start_us < f)
                        || to_us.is_some_and(|t| record.start_us > t)
                    {
                        continue;
                    }
                    let open = unscale_i64(record.open, header.spec.price_scale);
                    let high = unscale_i64(record.high, header.spec.price_scale);
                    let low = unscale_i64(record.low, header.spec.price_scale);
                    let close = unscale_i64(record.close, header.spec.price_scale);
                    let volume = unscale_u64(record.volume, header.spec.size_scale);
                    let oi = unscale_u64(record.open_interest, header.spec.size_scale);
                    if let Some(resampler) = resampler.as_mut() {
                        resampler.push_bar(
                            record.start_us,
                            open,
                            high,
                            low,
                            close,
                            volume,
                            oi,
                            record.trade_count,
                            record.flags,
                            p_dec,
                            s_dec,
                            emit,
                        )?;
                    } else {
                        let (date_iso, time_hms) =
                            format_timestamp_us(record.start_us, offset_minutes, false)?;
                        emit(ExportRecord::Bar(ExportBarRecord {
                            exchange: exchange.to_string(),
                            symbol: symbol.to_string(),
                            date_iso,
                            time_hms,
                            time_us: record.start_us,
                            open,
                            high,
                            low,
                            close,
                            prev_close,
                            volume,
                            open_interest: oi,
                            trade_count: Some(record.trade_count),
                            flags: record.flags,
                            price_decimals: p_dec,
                            size_decimals: s_dec,
                        }))?;
                        prev_close = Some(close);
                    }
                }
            }
            if let Some(mut resampler) = resampler {
                resampler.flush(emit)?;
            }
            Ok(false)
        }
        QuoteExportStore::Ticks => {
            let offset_minutes = resolve_timezone_offset(
                connection,
                exchange,
                config.timezone,
                pc_utc_offset_minutes,
            )?;
            let (from_us, to_us) = time_bounds_for_offset(config, offset_minutes)?;
            let days = tick_file_days(database_folder, exchange, symbol)?;
            let mut resampler = config
                .resample
                .bucket_duration_us()
                .map(|bucket_us| {
                    StreamingResampler::new(exchange, symbol, bucket_us, offset_minutes, 8, 0)
                })
                .transpose()?;
            for day_number in days {
                if cancel_flag.load(Ordering::Acquire) {
                    return Ok(true);
                }
                let part_start = day_number * MICROS_PER_DAY;
                let part_end = (day_number + 1) * MICROS_PER_DAY;
                if from_us.is_some_and(|f| part_end <= f) || to_us.is_some_and(|t| part_start > t) {
                    continue;
                }
                let path = tick_partition_path(database_folder, exchange, symbol, day_number)?;
                let Some((header, records)) = read_tick_partition(&path)? else {
                    continue;
                };
                let p_dec = decimals_from_scale(header.spec.price_scale);
                let s_dec = decimals_from_scale(header.spec.size_scale);
                for (idx, record) in records.into_iter().enumerate() {
                    if idx % CANCEL_CHECK_INTERVAL == 0 && cancel_flag.load(Ordering::Acquire) {
                        return Ok(true);
                    }
                    if from_us.is_some_and(|f| record.time_us < f)
                        || to_us.is_some_and(|t| record.time_us > t)
                    {
                        continue;
                    }
                    let price = unscale_i64(record.price, header.spec.price_scale);
                    let size = unscale_u64(record.size, header.spec.size_scale);
                    if let Some(resampler) = resampler.as_mut() {
                        resampler.push_tick(record.time_us, price, size, p_dec, s_dec, emit)?;
                    } else {
                        let (date_iso, time_hms_micros) =
                            format_timestamp_us(record.time_us, offset_minutes, true)?;
                        emit(ExportRecord::Tick(ExportTickRecord {
                            exchange: exchange.to_string(),
                            symbol: symbol.to_string(),
                            time_us: record.time_us,
                            date_iso,
                            time_hms_micros,
                            price,
                            size,
                            side: format_tick_side(record.flags).to_string(),
                            sequence: record.sequence,
                            flags: record.flags,
                            price_decimals: p_dec,
                            size_decimals: s_dec,
                        }))?;
                    }
                }
            }
            if let Some(mut resampler) = resampler {
                resampler.flush(emit)?;
            }
            Ok(false)
        }
    }
}

fn export_selected_rows(
    connection: &Connection,
    request: &QuoteExportRequest,
    config: &ValidatedExportConfig,
    pc_utc_offset_minutes: i16,
    cancel_flag: &AtomicBool,
    started_at: Instant,
    progress: &mut ProgressTracker<impl FnMut(QuoteExportProgressEvent)>,
) -> AppResult<QuoteExportSummary> {
    let raw_rows = request
        .selected_rows
        .as_ref()
        .filter(|rows| !rows.is_empty())
        .ok_or_else(|| "Select at least one row for selected_rows scope.".to_string())?;
    let default_exchange = request
        .exchange
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("UNKNOWN");
    let default_symbol = request
        .symbol
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("UNKNOWN");

    let mut grouped: BTreeMap<(String, String), Vec<&QuoteExportSelectedRow>> = BTreeMap::new();
    for row in raw_rows {
        let ex = row
            .exchange
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(default_exchange);
        let sym = row
            .symbol
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(default_symbol);
        grouped
            .entry((ex.to_uppercase(), sym.to_uppercase()))
            .or_default()
            .push(row);
    }

    let total_symbols = grouped.len();
    progress.total_symbols = total_symbols;
    progress.maybe_emit(0, 0, 0, None, None, "running", true);

    let mut single_writer = if config.file_layout == QuoteExportFileLayout::SingleFile {
        Some(StreamingWriter::open(config, config.target_path.clone())?)
    } else {
        fs::create_dir_all(&config.target_path).map_err(|error| {
            format!(
                "Cannot create export folder {}: {error}",
                config.target_path.display()
            )
        })?;
        None
    };

    let mut written_rows = 0_u64;
    let mut written_files = 0_usize;
    let mut processed_symbols = 0_usize;

    for ((exchange, symbol), mut rows) in grouped {
        if cancel_flag.load(Ordering::Acquire) {
            if let Some(writer) = single_writer.take() {
                writer.abort();
                written_rows = 0;
                written_files = 0;
            }
            progress.maybe_emit(
                processed_symbols,
                written_rows,
                written_files,
                Some(&exchange),
                Some(&symbol),
                "cancelled",
                true,
            );
            return Ok(QuoteExportSummary {
                job_id: config.job_id.clone(),
                status: "cancelled".to_string(),
                target_path: config.target_path.to_string_lossy().to_string(),
                written_files,
                written_rows,
                processed_symbols,
                total_symbols,
                skipped_symbols: total_symbols.saturating_sub(processed_symbols),
                elapsed_ms: started_at.elapsed().as_millis() as u64,
            });
        }

        let offset_minutes = if config.store.is_daily() {
            0
        } else {
            resolve_timezone_offset(
                connection,
                &exchange,
                config.timezone,
                pc_utc_offset_minutes,
            )?
        };
        rows.sort_by(|a, b| match (a.time_us, b.time_us) {
            (Some(ta), Some(tb)) => ta
                .cmp(&tb)
                .then_with(|| a.sequence.unwrap_or(0).cmp(&b.sequence.unwrap_or(0))),
            _ => a
                .date
                .as_deref()
                .or(a.display_date.as_deref())
                .unwrap_or("")
                .cmp(
                    b.date
                        .as_deref()
                        .or(b.display_date.as_deref())
                        .unwrap_or(""),
                ),
        });

        let mut per_file_writer = if config.file_layout == QuoteExportFileLayout::PerSymbolFolder {
            let dest =
                per_symbol_dest_path(&config.target_path, &exchange, &symbol, config.format)?;
            Some(StreamingWriter::open(config, dest)?)
        } else {
            None
        };

        let mut resampler = if config.store != QuoteExportStore::DailyRaw
            && config.store != QuoteExportStore::DailyAdj
            && config.store != QuoteExportStore::BrokerDaily
        {
            config
                .resample
                .bucket_duration_us()
                .map(|bucket_us| {
                    StreamingResampler::new(&exchange, &symbol, bucket_us, offset_minutes, 8, 4)
                })
                .transpose()?
        } else {
            None
        };

        let mut write_res = Ok(());
        let mut emit_fn = |rec: ExportRecord| -> AppResult<()> {
            if let Some(writer) = per_file_writer.as_mut() {
                writer.write_record(&rec)?;
            } else if let Some(writer) = single_writer.as_mut() {
                writer.write_record(&rec)?;
            }
            written_rows += 1;
            Ok(())
        };

        for row in rows {
            if config.store == QuoteExportStore::Ticks {
                let time_us = row.time_us.unwrap_or(0);
                let price = row.price.unwrap_or(0.0);
                let size = row.size.unwrap_or(0.0);
                if let Some(resampler) = resampler.as_mut() {
                    write_res = resampler.push_tick(time_us, price, size, 8, 4, &mut emit_fn);
                } else {
                    let (date_iso, time_hms_micros) = if row.time_us.is_some() {
                        format_timestamp_us(time_us, offset_minutes, true)?
                    } else {
                        (
                            row.display_date
                                .clone()
                                .or_else(|| row.date.clone())
                                .unwrap_or_default(),
                            row.display_time.clone().unwrap_or_default(),
                        )
                    };
                    write_res = emit_fn(ExportRecord::Tick(ExportTickRecord {
                        exchange: exchange.clone(),
                        symbol: symbol.clone(),
                        time_us,
                        date_iso,
                        time_hms_micros,
                        price,
                        size,
                        side: row.side.clone().unwrap_or_else(|| "UNKNOWN".to_string()),
                        sequence: row.sequence.unwrap_or(0),
                        flags: row.flags.unwrap_or(0),
                        price_decimals: 8,
                        size_decimals: 4,
                    }));
                }
            } else {
                let open = row.open.unwrap_or(0.0);
                let high = row.high.unwrap_or(open);
                let low = row.low.unwrap_or(open);
                let close = row.close.unwrap_or(open);
                let volume = row.volume.unwrap_or(0.0);
                let oi = row.open_interest.unwrap_or(0.0);
                let time_us = row.time_us.unwrap_or_else(|| {
                    row.date
                        .as_deref()
                        .or(row.display_date.as_deref())
                        .and_then(|d| parse_iso_date_to_day_number(d).ok())
                        .map(|d| d * MICROS_PER_DAY)
                        .unwrap_or(0)
                });
                if let Some(resampler) = resampler.as_mut() {
                    write_res = resampler.push_bar(
                        time_us,
                        open,
                        high,
                        low,
                        close,
                        volume,
                        oi,
                        row.trade_count.unwrap_or(0),
                        row.flags.unwrap_or(0),
                        8,
                        4,
                        &mut emit_fn,
                    );
                } else {
                    let (date_iso, time_hms) = if !config.store.is_daily() && row.time_us.is_some()
                    {
                        format_timestamp_us(time_us, offset_minutes, false)?
                    } else {
                        (
                            row.date
                                .clone()
                                .or_else(|| row.display_date.clone())
                                .unwrap_or_default(),
                            row.display_time.clone().unwrap_or_default(),
                        )
                    };
                    write_res = emit_fn(ExportRecord::Bar(ExportBarRecord {
                        exchange: exchange.clone(),
                        symbol: symbol.clone(),
                        date_iso,
                        time_hms,
                        time_us,
                        open,
                        high,
                        low,
                        close,
                        prev_close: row.prev_close,
                        volume,
                        open_interest: oi,
                        trade_count: row.trade_count,
                        flags: row.flags.unwrap_or(0),
                        price_decimals: 8,
                        size_decimals: 4,
                    }));
                }
            }
            if write_res.is_err() {
                break;
            }
        }
        if write_res.is_ok() {
            if let Some(mut resampler) = resampler {
                write_res = resampler.flush(&mut emit_fn);
            }
        }
        if let Err(error) = write_res {
            if let Some(writer) = per_file_writer.take() {
                writer.abort();
            }
            if let Some(writer) = single_writer.take() {
                writer.abort();
            }
            return Err(error);
        }

        if let Some(writer) = per_file_writer.take() {
            writer.finish()?;
            written_files += 1;
        }
        processed_symbols += 1;
        progress.maybe_emit(
            processed_symbols,
            written_rows,
            written_files,
            Some(&exchange),
            Some(&symbol),
            "running",
            false,
        );
    }

    if let Some(writer) = single_writer.take() {
        written_rows = writer.finish()?;
        written_files = 1;
    }

    progress.maybe_emit(
        processed_symbols,
        written_rows,
        written_files,
        None,
        None,
        "complete",
        true,
    );
    Ok(QuoteExportSummary {
        job_id: config.job_id.clone(),
        status: "complete".to_string(),
        target_path: config.target_path.to_string_lossy().to_string(),
        written_files,
        written_rows,
        processed_symbols,
        total_symbols,
        skipped_symbols: 0,
        elapsed_ms: started_at.elapsed().as_millis() as u64,
    })
}

fn per_symbol_dest_path(
    folder: &Path,
    exchange: &str,
    symbol: &str,
    format: QuoteExportFormat,
) -> AppResult<PathBuf> {
    let safe_ex = sanitize_filename_component(exchange)?;
    let safe_sym = sanitize_filename_component(symbol)?;
    let file_name = format!("{safe_ex}_{safe_sym}.{}", format.extension());
    validate_component(&file_name)?;
    Ok(folder.join(file_name))
}

pub(crate) fn export_quotes_from_folder<F>(
    database_folder: &Path,
    request: &QuoteExportRequest,
    pc_utc_offset_minutes: i16,
    cancel_flag: &AtomicBool,
    emit_progress: F,
) -> AppResult<QuoteExportSummary>
where
    F: FnMut(QuoteExportProgressEvent),
{
    let started_at = Instant::now();
    let config = validate_export_config(request)?;
    let connection = open_read_only_connection_for_folder(database_folder)?;
    let mut progress = ProgressTracker::new(config.job_id.clone(), 0, emit_progress);

    if config.scope == QuoteExportScope::SelectedRows {
        return export_selected_rows(
            &connection,
            request,
            &config,
            pc_utc_offset_minutes,
            cancel_flag,
            started_at,
            &mut progress,
        );
    }

    let targets = resolve_target_symbols(database_folder, &connection, request, &config)?;
    if targets.is_empty() {
        return Err("No symbols match the selected export scope.".to_string());
    }
    let total_symbols = targets.len();
    progress.total_symbols = total_symbols;
    progress.maybe_emit(0, 0, 0, None, None, "running", true);

    let mut single_writer = if config.file_layout == QuoteExportFileLayout::SingleFile {
        Some(StreamingWriter::open(&config, config.target_path.clone())?)
    } else {
        fs::create_dir_all(&config.target_path).map_err(|error| {
            format!(
                "Cannot create export folder {}: {error}",
                config.target_path.display()
            )
        })?;
        None
    };

    let mut processed_symbols = 0_usize;
    let mut written_files = 0_usize;
    let mut written_rows = 0_u64;
    let mut skipped_symbols = 0_usize;

    for (exchange, symbol) in targets {
        if cancel_flag.load(Ordering::Acquire) {
            if let Some(writer) = single_writer.take() {
                writer.abort();
                written_rows = 0;
                written_files = 0;
            }
            progress.maybe_emit(
                processed_symbols,
                written_rows,
                written_files,
                Some(&exchange),
                Some(&symbol),
                "cancelled",
                true,
            );
            return Ok(QuoteExportSummary {
                job_id: config.job_id.clone(),
                status: "cancelled".to_string(),
                target_path: config.target_path.to_string_lossy().to_string(),
                written_files,
                written_rows,
                processed_symbols,
                total_symbols,
                skipped_symbols,
                elapsed_ms: started_at.elapsed().as_millis() as u64,
            });
        }

        let mut per_file_writer = if config.file_layout == QuoteExportFileLayout::PerSymbolFolder {
            let dest =
                per_symbol_dest_path(&config.target_path, &exchange, &symbol, config.format)?;
            Some(StreamingWriter::open(&config, dest)?)
        } else {
            None
        };
        let mut symbol_rows = 0_u64;

        let stream_result = stream_symbol_records(
            database_folder,
            &connection,
            &config,
            &exchange,
            &symbol,
            pc_utc_offset_minutes,
            cancel_flag,
            &mut |record| {
                if let Some(writer) = per_file_writer.as_mut() {
                    writer.write_record(&record)?;
                } else if let Some(writer) = single_writer.as_mut() {
                    writer.write_record(&record)?;
                }
                symbol_rows += 1;
                if (written_rows + symbol_rows) % PROGRESS_ROW_INTERVAL == 0 {
                    progress.maybe_emit(
                        processed_symbols,
                        written_rows + symbol_rows,
                        written_files,
                        Some(&exchange),
                        Some(&symbol),
                        "running",
                        false,
                    );
                }
                Ok(())
            },
        );

        match stream_result {
            Ok(true) => {
                // Cancelled mid-symbol: drop and remove in-flight temp file(s).
                if let Some(writer) = per_file_writer.take() {
                    writer.abort();
                }
                if let Some(writer) = single_writer.take() {
                    writer.abort();
                    written_rows = 0;
                    written_files = 0;
                }
                progress.maybe_emit(
                    processed_symbols,
                    written_rows,
                    written_files,
                    Some(&exchange),
                    Some(&symbol),
                    "cancelled",
                    true,
                );
                return Ok(QuoteExportSummary {
                    job_id: config.job_id.clone(),
                    status: "cancelled".to_string(),
                    target_path: config.target_path.to_string_lossy().to_string(),
                    written_files,
                    written_rows,
                    processed_symbols,
                    total_symbols,
                    skipped_symbols,
                    elapsed_ms: started_at.elapsed().as_millis() as u64,
                });
            }
            Ok(false) => {
                if let Some(writer) = per_file_writer.take() {
                    if symbol_rows == 0 && total_symbols > 1 {
                        writer.abort();
                        skipped_symbols += 1;
                    } else {
                        writer.finish()?;
                        written_files += 1;
                        written_rows += symbol_rows;
                    }
                } else {
                    if symbol_rows == 0 {
                        skipped_symbols += 1;
                    }
                    written_rows += symbol_rows;
                }
                processed_symbols += 1;
                progress.maybe_emit(
                    processed_symbols,
                    written_rows,
                    written_files,
                    Some(&exchange),
                    Some(&symbol),
                    "running",
                    false,
                );
            }
            Err(error) => {
                if let Some(writer) = per_file_writer.take() {
                    writer.abort();
                }
                if let Some(writer) = single_writer.take() {
                    writer.abort();
                }
                return Err(error);
            }
        }
    }

    if let Some(writer) = single_writer.take() {
        written_rows = writer.finish()?;
        written_files = 1;
    }

    progress.maybe_emit(
        processed_symbols,
        written_rows,
        written_files,
        None,
        None,
        "complete",
        true,
    );

    Ok(QuoteExportSummary {
        job_id: config.job_id,
        status: "complete".to_string(),
        target_path: config.target_path.to_string_lossy().to_string(),
        written_files,
        written_rows,
        processed_symbols,
        total_symbols,
        skipped_symbols,
        elapsed_ms: started_at.elapsed().as_millis() as u64,
    })
}

#[tauri::command]
pub async fn export_quotes(
    app: AppHandle,
    cancel_state: tauri::State<'_, QuoteExportCancelState>,
    input: QuoteExportRequest,
) -> AppResult<QuoteExportSummary> {
    let job_id = input.job_id.trim().to_string();
    let cancel_flag = cancel_state.register(&job_id)?;
    let app_handle = app.clone();
    let flag_for_task = Arc::clone(&cancel_flag);
    let task_result = crate::ui_thread::run_off_main_thread(move || {
        let folder_path = resolve_active_database_folder(&app_handle)?
            .ok_or_else(|| "Open a database before exporting quotes.".to_string())?;
        export_quotes_from_folder(
            &folder_path,
            &input,
            crate::runtime::pc_utc_offset_minutes(),
            &flag_for_task,
            |progress| {
                let _ = app_handle.emit(EXPORT_PROGRESS_EVENT, progress);
            },
        )
    })
    .await;
    cancel_state.unregister(&job_id, &cancel_flag);
    task_result
}

#[tauri::command]
pub fn cancel_quote_export(
    cancel_state: tauri::State<'_, QuoteExportCancelState>,
    job_id: String,
) -> AppResult<bool> {
    cancel_state.cancel(&job_id)
}

#[tauri::command]
pub fn pick_quote_export_target(
    input: PickQuoteExportTargetInput,
) -> AppResult<PickQuoteExportTargetResult> {
    let default_title = match input.file_layout {
        QuoteExportFileLayout::SingleFile => "Export Quotes to File",
        QuoteExportFileLayout::PerSymbolFolder => "Select Folder for Per-Symbol Export",
    };
    let title = input
        .title
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or(default_title);

    let selected = match input.file_layout {
        QuoteExportFileLayout::PerSymbolFolder => rfd::FileDialog::new()
            .set_title(title)
            .pick_folder()
            .map(|path| path.to_string_lossy().to_string()),
        QuoteExportFileLayout::SingleFile => {
            let ext = input.format.extension();
            let suggested = input
                .suggested_file_name
                .as_deref()
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .map(|value| value.to_string())
                .unwrap_or_else(|| format!("quotes.{ext}"));
            let filter_label = match input.format {
                QuoteExportFormat::Csv => "CSV Files",
                QuoteExportFormat::Txt => "Text Files",
                QuoteExportFormat::Json => "JSON Files",
                QuoteExportFormat::Jsonl => "JSON Lines Files",
            };
            rfd::FileDialog::new()
                .set_title(title)
                .set_file_name(&suggested)
                .add_filter(filter_label, &[ext])
                .save_file()
                .map(|mut path| {
                    if path.extension().is_none() {
                        path.set_extension(ext);
                    }
                    path.to_string_lossy().to_string()
                })
        }
    };

    Ok(PickQuoteExportTargetResult {
        selected_path: selected,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::intraday_bar_store::bar_partition_path;
    use crate::database::intraday_format::{
        encode_bar_partition, encode_tick_partition, BarRecord, IntradayPartitionSpec, TickRecord,
        BAR_FLAG_BUILT_FROM_TICKS, INTRADAY_DEFAULT_PRICE_SCALE, TICK_SIDE_BUY, TICK_SIDE_SELL,
    };
    use crate::database::intraday_store::{tick_partition_path, write_synced_file};
    use crate::database::open_connection_for_folder;
    use crate::database::storage_mode::{set_price_storage_mode, PriceStorageMode};
    use serde_json::Value;
    use tempfile::tempdir;

    fn seed_eod_db(folder: &Path) {
        let conn = open_connection_for_folder(folder, true).unwrap();
        set_price_storage_mode(&conn, PriceStorageMode::Hybrid).unwrap();
        conn.execute(
            "INSERT INTO instruments (symbol, exchange, name, series, is_active) VALUES ('TCS', 'NSE', 'TCS Ltd', 'EQ', 1)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO instruments (symbol, exchange, name, series, is_active) VALUES ('INFY', 'NSE', 'Infosys Ltd', 'EQ', 1)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO eod_prices (symbol, exchange, date, open, high, low, close, prev_close, volume, open_interest)
             VALUES ('TCS', 'NSE', '2026-08-01', 100.0, 110.0, 95.0, 105.0, 100.0, 1000, 50)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO eod_prices (symbol, exchange, date, open, high, low, close, prev_close, volume, open_interest)
             VALUES ('TCS', 'NSE', '2026-08-03', 50.0, 55.0, 49.0, 54.0, 52.5, 2000, 60)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO eod_prices (symbol, exchange, date, open, high, low, close, prev_close, volume, open_interest)
             VALUES ('INFY', 'NSE', '2026-08-03', 1500.0, 1520.0, 1490.0, 1510.0, 1500.0, 5000, 100)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO corporate_actions (symbol, exchange, effective_date, action_type, factor, adjust_volume, note)
             VALUES ('TCS', 'NSE', '2026-08-03', 'SPLIT', 2.0, 1, '2:1 split')",
            [],
        )
        .unwrap();
    }

    fn seed_tick_day(folder: &Path, exchange: &str, symbol: &str, day_number: i64) {
        let day_start = day_number * MICROS_PER_DAY;
        let spec = IntradayPartitionSpec {
            symbol: symbol.to_string(),
            exchange: exchange.to_string(),
            price_scale: INTRADAY_DEFAULT_PRICE_SCALE,
            size_scale: 1,
            partition_start_us: day_start,
            partition_end_us: day_start + MICROS_PER_DAY,
        };
        let records = vec![
            TickRecord {
                time_us: day_start + 10_000_000, // 00:00:10 UTC
                price: 100 * i64::from(INTRADAY_DEFAULT_PRICE_SCALE),
                size: 5,
                flags: TICK_SIDE_BUY,
                sequence: 0,
            },
            TickRecord {
                time_us: day_start + 25_000_000, // 00:00:25 UTC
                price: 104 * i64::from(INTRADAY_DEFAULT_PRICE_SCALE),
                size: 3,
                flags: TICK_SIDE_SELL,
                sequence: 0,
            },
            TickRecord {
                time_us: day_start + 70_000_000, // 00:01:10 UTC
                price: 102 * i64::from(INTRADAY_DEFAULT_PRICE_SCALE),
                size: 7,
                flags: TICK_SIDE_BUY,
                sequence: 0,
            },
        ];
        let bytes = encode_tick_partition(&spec, &records).unwrap();
        let path = tick_partition_path(folder, exchange, symbol, day_number).unwrap();
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        write_synced_file(&path, &bytes).unwrap();
    }

    fn seed_bar_1m_month(folder: &Path, exchange: &str, symbol: &str, month_start_us: i64) {
        let (part_start, part_end) = bar_partition_bounds_us(month_start_us).unwrap();
        let spec = IntradayPartitionSpec {
            symbol: symbol.to_string(),
            exchange: exchange.to_string(),
            price_scale: 10_000,
            size_scale: 1,
            partition_start_us: part_start,
            partition_end_us: part_end,
        };
        let records = vec![
            BarRecord {
                start_us: part_start,
                open: 1_000_000,
                high: 1_050_000,
                low: 990_000,
                close: 1_020_000,
                volume: 100,
                open_interest: 10,
                trade_count: 5,
                flags: BAR_FLAG_BUILT_FROM_TICKS,
            },
            BarRecord {
                start_us: part_start + 5 * MICROS_PER_MINUTE,
                open: 1_020_000,
                high: 1_080_000,
                low: 1_010_000,
                close: 1_070_000,
                volume: 200,
                open_interest: 12,
                trade_count: 8,
                flags: BAR_FLAG_BUILT_FROM_TICKS,
            },
        ];
        let bytes = encode_bar_partition(&spec, &records).unwrap();
        let path = bar_partition_path(folder, exchange, symbol, part_start).unwrap();
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        write_synced_file(&path, &bytes).unwrap();
    }

    fn base_request(target_path: &Path) -> QuoteExportRequest {
        QuoteExportRequest {
            job_id: "job-test-1".to_string(),
            format: QuoteExportFormat::Csv,
            preset: QuoteExportPreset::Generic,
            delimiter: None,
            include_header: true,
            timezone: QuoteTimezone::Utc,
            price_basis: QuoteExportPriceBasis::Raw,
            resample_timeframe: QuoteExportResample::Native,
            store: QuoteExportStore::DailyRaw,
            scope: QuoteExportScope::CurrentSymbol,
            exchange: Some("NSE".to_string()),
            symbol: Some("TCS".to_string()),
            symbols: None,
            from_date: None,
            to_date: None,
            selected_rows: None,
            file_layout: QuoteExportFileLayout::SingleFile,
            target_path: target_path.to_string_lossy().to_string(),
            include_inactive: Some(false),
        }
    }

    #[test]
    fn exports_eod_raw_and_adjusted_with_split_ca() {
        let db = tempdir().unwrap();
        let out = tempdir().unwrap();
        seed_eod_db(db.path());
        let flag = AtomicBool::new(false);

        let raw_path = out.path().join("tcs_raw.csv");
        let raw_summary =
            export_quotes_from_folder(db.path(), &base_request(&raw_path), 0, &flag, |_| {})
                .unwrap();
        assert_eq!(raw_summary.status, "complete");
        assert_eq!(raw_summary.written_rows, 2);
        let raw_text = fs::read_to_string(&raw_path).unwrap();
        assert!(raw_text.contains("NSE,TCS,2026-08-01,100,110,95,105,100,1000,50"));

        let adj_path = out.path().join("tcs_adj.csv");
        let mut adj_req = base_request(&adj_path);
        adj_req.price_basis = QuoteExportPriceBasis::Adjusted;
        let adj_summary = export_quotes_from_folder(db.path(), &adj_req, 0, &flag, |_| {}).unwrap();
        assert_eq!(adj_summary.written_rows, 2);
        let adj_text = fs::read_to_string(&adj_path).unwrap();
        assert!(adj_text.contains("NSE,TCS,2026-08-01,50,55,47.5,52.5"));
    }

    #[test]
    fn exports_amibroker_ninjatrader_json_jsonl_and_raw_tick_with_offset_tz() {
        let db = tempdir().unwrap();
        let out = tempdir().unwrap();
        let _conn = open_connection_for_folder(db.path(), true).unwrap();
        let day_number = parse_iso_date_to_day_number("2026-10-01").unwrap();
        seed_tick_day(db.path(), "CRYPTO", "BTCUSD", day_number);
        let flag = AtomicBool::new(false);

        // Raw tick preset in UTC+05:30
        let raw_tick_path = out.path().join("btc.txt");
        let mut req = base_request(&raw_tick_path);
        req.store = QuoteExportStore::Ticks;
        req.format = QuoteExportFormat::Txt;
        req.preset = QuoteExportPreset::RawTick;
        req.exchange = Some("CRYPTO".to_string());
        req.symbol = Some("BTCUSD".to_string());
        req.timezone = QuoteTimezone::Offset {
            offset_minutes: 330,
        };
        let summary = export_quotes_from_folder(db.path(), &req, 0, &flag, |_| {}).unwrap();
        assert_eq!(summary.written_rows, 3);
        let raw_tick_text = fs::read_to_string(&raw_tick_path).unwrap();
        assert!(raw_tick_text.contains("05:30:10"));
        assert!(raw_tick_text.contains(",BUY,0,"));

        // NinjaTrader tick format (default ';' delimiter)
        let nt_path = out.path().join("btc_nt.txt");
        req.target_path = nt_path.to_string_lossy().to_string();
        req.preset = QuoteExportPreset::Ninjatrader;
        req.include_header = false;
        req.timezone = QuoteTimezone::Utc;
        export_quotes_from_folder(db.path(), &req, 0, &flag, |_| {}).unwrap();
        let nt_text = fs::read_to_string(&nt_path).unwrap();
        assert!(nt_text.starts_with("20261001 000010 0000000;100;5"));

        // AmiBroker resampled 1m bars
        let ami_path = out.path().join("btc_ami.csv");
        req.target_path = ami_path.to_string_lossy().to_string();
        req.format = QuoteExportFormat::Csv;
        req.preset = QuoteExportPreset::Amibroker;
        req.resample_timeframe = QuoteExportResample::M1;
        req.include_header = true;
        let ami_summary = export_quotes_from_folder(db.path(), &req, 0, &flag, |_| {}).unwrap();
        assert_eq!(ami_summary.written_rows, 2);
        let ami_text = fs::read_to_string(&ami_path).unwrap();
        assert!(ami_text.starts_with("Ticker,Date_YMD,Time,Open,High,Low,Close,Volume,OpenInt\n"));
        assert!(ami_text.contains("BTCUSD,20261001,00:00:00,100,104,100,104,8,0"));

        // JSON streaming array
        let json_path = out.path().join("btc_1m.json");
        req.target_path = json_path.to_string_lossy().to_string();
        req.format = QuoteExportFormat::Json;
        req.preset = QuoteExportPreset::Generic;
        export_quotes_from_folder(db.path(), &req, 0, &flag, |_| {}).unwrap();
        let parsed: Value = serde_json::from_str(&fs::read_to_string(&json_path).unwrap()).unwrap();
        assert_eq!(parsed.as_array().unwrap().len(), 2);

        // JSONL streaming lines
        let jsonl_path = out.path().join("btc_1m.jsonl");
        req.target_path = jsonl_path.to_string_lossy().to_string();
        req.format = QuoteExportFormat::Jsonl;
        export_quotes_from_folder(db.path(), &req, 0, &flag, |_| {}).unwrap();
        let jsonl_text = fs::read_to_string(&jsonl_path).unwrap();
        let lines: Vec<&str> = jsonl_text.lines().collect();
        assert_eq!(lines.len(), 2);
        assert!(serde_json::from_str::<Value>(lines[0]).is_ok());
    }

    #[test]
    fn resamples_bars_1m_to_15m_and_rejects_invalid_combinations() {
        let db = tempdir().unwrap();
        let out = tempdir().unwrap();
        let _conn = open_connection_for_folder(db.path(), true).unwrap();
        let month_start_us = parse_iso_date_to_day_number("2026-10-01").unwrap() * MICROS_PER_DAY;
        seed_bar_1m_month(db.path(), "NSE", "TCS", month_start_us);
        let flag = AtomicBool::new(false);

        let bar_path = out.path().join("tcs_15m.csv");
        let mut req = base_request(&bar_path);
        req.store = QuoteExportStore::Bars1m;
        req.resample_timeframe = QuoteExportResample::M15;
        let summary = export_quotes_from_folder(db.path(), &req, 0, &flag, |_| {}).unwrap();
        assert_eq!(summary.written_rows, 1);
        let text = fs::read_to_string(&bar_path).unwrap();
        assert!(text.contains("NSE,TCS,2026-10-01,00:00:00,100,108,99,107,300,12,13"));

        // Reject adjusted on intraday store
        req.price_basis = QuoteExportPriceBasis::Adjusted;
        assert!(export_quotes_from_folder(db.path(), &req, 0, &flag, |_| {})
            .unwrap_err()
            .contains("Adjusted price basis"));

        // Reject upsampling daily to 1m
        req.price_basis = QuoteExportPriceBasis::Raw;
        req.store = QuoteExportStore::DailyRaw;
        req.resample_timeframe = QuoteExportResample::M1;
        assert!(export_quotes_from_folder(db.path(), &req, 0, &flag, |_| {})
            .unwrap_err()
            .contains("upsample"));

        // Reject raw_tick preset with resampled timeframe
        req.store = QuoteExportStore::Ticks;
        req.preset = QuoteExportPreset::RawTick;
        req.resample_timeframe = QuoteExportResample::M1;
        assert!(export_quotes_from_folder(db.path(), &req, 0, &flag, |_| {})
            .unwrap_err()
            .contains("raw_tick"));
    }

    #[test]
    fn exports_per_symbol_folder_and_handles_cancellation_cleanly() {
        let db = tempdir().unwrap();
        let out = tempdir().unwrap();
        seed_eod_db(db.path());
        let flag = AtomicBool::new(false);

        let folder_out = out.path().join("exchange_dump");
        let mut req = base_request(&folder_out);
        req.scope = QuoteExportScope::EntireExchange;
        req.exchange = Some("NSE".to_string());
        req.symbol = None;
        req.file_layout = QuoteExportFileLayout::PerSymbolFolder;
        let summary = export_quotes_from_folder(db.path(), &req, 0, &flag, |_| {}).unwrap();
        assert_eq!(summary.status, "complete");
        assert_eq!(summary.written_files, 2);
        assert!(folder_out.join("NSE_TCS.csv").exists());
        assert!(folder_out.join("NSE_INFY.csv").exists());

        // Pre-cancelled single-file export writes zero output and zero .tmp leftovers.
        let cancelled_path = out.path().join("cancelled.json");
        let mut cancel_req = base_request(&cancelled_path);
        cancel_req.format = QuoteExportFormat::Json;
        let cancelled_flag = AtomicBool::new(true);
        let cancel_summary =
            export_quotes_from_folder(db.path(), &cancel_req, 0, &cancelled_flag, |_| {}).unwrap();
        assert_eq!(cancel_summary.status, "cancelled");
        assert_eq!(cancel_summary.written_files, 0);
        assert_eq!(cancel_summary.written_rows, 0);
        assert!(!cancelled_path.exists());
        let leftover_tmps = fs::read_dir(out.path())
            .unwrap()
            .filter_map(Result::ok)
            .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp"))
            .count();
        assert_eq!(leftover_tmps, 0);
    }

    #[test]
    fn store_names_are_the_ones_the_app_sends() {
        // `QuoteStoreKind` in src/types/desktop.ts.
        for (name, store) in [
            ("daily_raw", QuoteExportStore::DailyRaw),
            ("daily_adj", QuoteExportStore::DailyAdj),
            ("broker_daily", QuoteExportStore::BrokerDaily),
            ("bars_1m", QuoteExportStore::Bars1m),
            ("bars_1s", QuoteExportStore::Bars1s),
            ("ticks", QuoteExportStore::Ticks),
        ] {
            let sent = serde_json::Value::String(name.to_string());
            assert_eq!(
                serde_json::from_value::<QuoteExportStore>(sent).unwrap(),
                store
            );
        }
    }
}
