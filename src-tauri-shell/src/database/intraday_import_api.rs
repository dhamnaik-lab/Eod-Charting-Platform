// The desktop contract of the intraday CSV import (IEOD-01, import dialog).
//
// The import itself lives in `intraday_tick_import.rs` (ticks, phase I3) and
// `intraday_bar_import.rs` (1-minute bars, phase I4). This file is what the
// import dialog talks to: it turns a request of the dialog into a request of
// one of the two imports, and their previews and reports into one shape the
// dialog can show. It stores nothing itself and decides nothing about what an
// import keeps.
//
// - A preview reads the first rows of a file and writes nothing.
// - Prices, sizes and volumes travel as text, exactly as they will be stored,
//   because a scaled size can be larger than a number of the renderer holds
//   exactly. Times travel as whole UTC microseconds.
// - One import runs at a time. `IntradayImportSlot` holds its cancel flag.

use std::fs::File;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use rusqlite::Connection;
use serde::{Deserialize, Serialize};

use super::intraday_bar_csv::{detect_bar_columns, preview_bar_csv, BAR_CSV_PREVIEW_ROWS};
use super::intraday_bar_import::{
    import_bar_csv, is_other_bar_size_refusal, BarImportPhase, BarImportProgress, BarImportReport,
    BarImportRequest, BAR_IMPORT_LISTED_REJECTIONS,
};
use super::intraday_bar_refresh::{BarRefreshReport, SameTimePolicy};
use super::intraday_format::{TICK_SIDE_BUY, TICK_SIDE_SELL};
use super::intraday_store::INTRADAY_MARKET_TIME_ZONE_KEY;
use super::intraday_tick_csv::{
    detect_columns, preview_tick_csv, validate_options, TickCsvOptions, TICK_CSV_PREVIEW_ROWS,
    TICK_CSV_PRICE_DECIMALS,
};
use super::intraday_tick_import::{
    import_tick_csv, RejectedRow, TickImportPhase, TickImportProgress, TickImportReport,
    TickImportRequest, TICK_IMPORT_LISTED_REJECTIONS,
};
use super::intraday_time::format_utc_offset;
use super::settings::read_setting_value;

/// The version of the preview and import requests.
pub const INTRADAY_IMPORT_API_VERSION: u16 = 1;

/// The event the desktop shell sends while an import runs.
pub const INTRADAY_IMPORT_PROGRESS_EVENT: &str = "intraday-import:progress";

/// Progress is sent to the dialog at most this often, and at every new phase.
const PROGRESS_INTERVAL: Duration = Duration::from_millis(100);

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

/// What a file holds.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum IntradayCsvKind {
    /// One row per trade.
    Ticks,
    /// One row per 1-minute bar.
    Bars,
}

/// What a preview is asked to read the file as.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum IntradayCsvKindChoice {
    /// Told from the file's header row.
    Auto,
    Ticks,
    Bars,
}

/// What happens to a stored imported bar when the file has a different bar
/// for the same minute.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum IntradayCsvSameTime {
    Replace,
    Skip,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct IntradayCsvPreviewInput {
    pub version: u16,
    pub kind: IntradayCsvKindChoice,
    pub file_path: String,
    /// The name every row is stored under. Needed when the file has no symbol
    /// column.
    #[serde(default)]
    pub symbol: Option<String>,
    /// The file's time zone as minutes east of UTC. It is chosen in the
    /// dialog and never guessed.
    pub file_utc_offset_minutes: i16,
    pub size_decimals: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct IntradayCsvImportInput {
    pub version: u16,
    pub kind: IntradayCsvKind,
    pub file_path: String,
    /// The exchange or venue name typed in the dialog.
    pub exchange: String,
    #[serde(default)]
    pub symbol: Option<String>,
    pub file_utc_offset_minutes: i16,
    pub size_decimals: u32,
    /// Bars only, and needed for bars.
    #[serde(default)]
    pub same_time: Option<IntradayCsvSameTime>,
    /// Bars only: the file was refused as another bar size and the dialog was
    /// told that it is 1-minute data with gaps.
    #[serde(default)]
    pub sparse_minutes_confirmed: Option<bool>,
}

fn check_version(version: u16) -> Result<(), String> {
    if version != INTRADAY_IMPORT_API_VERSION {
        return Err(format!(
            "Unsupported intraday import version {version}; this build reads version {INTRADAY_IMPORT_API_VERSION}."
        ));
    }
    Ok(())
}

fn file_path(text: &str) -> Result<PathBuf, String> {
    if text.trim().is_empty() {
        return Err("Choose a CSV file first.".to_string());
    }
    Ok(PathBuf::from(text))
}

fn csv_options(
    symbol: &Option<String>,
    file_utc_offset_minutes: i16,
    size_decimals: u32,
) -> TickCsvOptions {
    TickCsvOptions {
        symbol: symbol.clone(),
        file_utc_offset_minutes,
        size_decimals,
    }
}

// ---------------------------------------------------------------------------
// Preview
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IntradayCsvColumn {
    /// What the column is read as: `symbol`, `price`, `time`, and so on.
    pub field: String,
    /// The column's name in the file.
    pub header: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IntradayCsvPreviewRow {
    /// The line of the file. The header row is line 1.
    pub line: u64,
    /// Why the row would be rejected. The other fields are then empty.
    pub error: Option<String>,
    pub symbol: Option<String>,
    /// The time as it will be stored: UTC microseconds.
    pub time_us: Option<i64>,
    /// One text per entry of `valueFields`, as it will be stored.
    pub values: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IntradayCsvPreviewResult {
    pub version: u16,
    pub kind: IntradayCsvKind,
    pub file_size_bytes: u64,
    pub columns: Vec<IntradayCsvColumn>,
    /// `price`, `size`, `side` for ticks; `open`, `high`, `low`, `close`,
    /// `volume`, `openInterest` for bars.
    pub value_fields: Vec<String>,
    /// The first rows of the file, at most `rowLimit`.
    pub rows: Vec<IntradayCsvPreviewRow>,
    pub row_limit: u32,
    pub rows_readable: u32,
    pub rows_rejected: u32,
    /// Ticks only: the most decimals a size has in the rows read.
    pub size_decimals_seen: Option<u32>,
    pub size_decimals: u32,
    /// The file's time zone as the dialog gave it: `+05:30`.
    pub file_time_zone: String,
    /// The market time zone of the database. Null before the first import,
    /// which sets it to the file's time zone.
    pub market_time_zone: Option<String>,
}

/// The header row of a CSV file.
fn read_header_names(path: &Path) -> Result<Vec<String>, String> {
    let file = File::open(path)
        .map_err(|error| format!("Cannot open the file {}: {error}", path.display()))?;
    let mut reader = csv::ReaderBuilder::new()
        .has_headers(true)
        .flexible(true)
        .from_reader(file);
    Ok(reader
        .byte_headers()
        .map_err(|error| format!("Cannot read the file's header row: {error}"))?
        .iter()
        .map(|field| String::from_utf8_lossy(field).into_owned())
        .collect())
}

/// Tells ticks from 1-minute bars by the header row, with the column rules of
/// the two imports. The symbol column is left out of it: a file may have none.
pub fn detect_intraday_csv_kind(headers: &[String]) -> Result<IntradayCsvKind, String> {
    match (detect_columns(headers, true), detect_bar_columns(headers, true)) {
        (Ok(_), Err(_)) => Ok(IntradayCsvKind::Ticks),
        (Err(_), Ok(_)) => Ok(IntradayCsvKind::Bars),
        (Ok(_), Ok(_)) => Err(
            "The file can be read as ticks and as 1-minute bars. Choose the data type."
                .to_string(),
        ),
        (Err(as_ticks), Err(as_bars)) => Err(format!(
            "The file is neither ticks nor 1-minute bars. As ticks: {as_ticks} As 1-minute bars: {as_bars}"
        )),
    }
}

/// A scaled whole number as plain decimal text, without trailing zeros.
pub fn format_scaled(negative: bool, magnitude: u64, decimals: u32) -> String {
    let scale = 10u128.pow(decimals);
    let magnitude = u128::from(magnitude);
    let (whole, fraction) = (magnitude / scale, magnitude % scale);
    let mut text = if fraction == 0 {
        whole.to_string()
    } else {
        let digits = format!("{fraction:0width$}", width = decimals as usize);
        format!("{whole}.{}", digits.trim_end_matches('0'))
    };
    if negative && magnitude != 0 {
        text.insert(0, '-');
    }
    text
}

pub(super) fn price_text(price: i64) -> String {
    format_scaled(price < 0, price.unsigned_abs(), TICK_CSV_PRICE_DECIMALS)
}

fn side_text(side: u32) -> String {
    match side {
        TICK_SIDE_BUY => "buy",
        TICK_SIDE_SELL => "sell",
        _ => "",
    }
    .to_string()
}

fn rejected_row(line: u64, error: String) -> IntradayCsvPreviewRow {
    IntradayCsvPreviewRow {
        line,
        error: Some(error),
        symbol: None,
        time_us: None,
        values: Vec::new(),
    }
}

fn columns_of(used: Vec<(String, String)>) -> Vec<IntradayCsvColumn> {
    used.into_iter()
        .map(|(field, header)| IntradayCsvColumn { field, header })
        .collect()
}

/// Reads the first rows of a file as they would be stored. Nothing is
/// written: the connection is only asked for the market time zone.
pub fn preview_intraday_csv(
    connection: &Connection,
    input: &IntradayCsvPreviewInput,
) -> Result<IntradayCsvPreviewResult, String> {
    check_version(input.version)?;
    let path = file_path(&input.file_path)?;
    let options = validate_options(&csv_options(
        &input.symbol,
        input.file_utc_offset_minutes,
        input.size_decimals,
    ))?;
    let kind = match input.kind {
        IntradayCsvKindChoice::Ticks => IntradayCsvKind::Ticks,
        IntradayCsvKindChoice::Bars => IntradayCsvKind::Bars,
        IntradayCsvKindChoice::Auto => detect_intraday_csv_kind(&read_header_names(&path)?)?,
    };
    let file_size_bytes = std::fs::metadata(&path)
        .map_err(|error| format!("Cannot open the file {}: {error}", path.display()))?
        .len();
    let size_decimals = options.size_decimals;
    let (columns, value_fields, rows, size_decimals_seen, row_limit) = match kind {
        IntradayCsvKind::Ticks => {
            let preview = preview_tick_csv(&path, &options)?;
            let rows = preview
                .rows
                .into_iter()
                .map(|row| match row.result {
                    Ok(tick) => IntradayCsvPreviewRow {
                        line: row.line,
                        error: None,
                        symbol: Some(tick.symbol),
                        time_us: Some(tick.time_us),
                        values: vec![
                            price_text(tick.price),
                            format_scaled(false, tick.size, size_decimals),
                            side_text(tick.side),
                        ],
                    },
                    Err(error) => rejected_row(row.line, error),
                })
                .collect::<Vec<_>>();
            (
                columns_of(preview.columns),
                vec!["price", "size", "side"],
                rows,
                Some(preview.size_decimals_seen),
                TICK_CSV_PREVIEW_ROWS,
            )
        }
        IntradayCsvKind::Bars => {
            let preview = preview_bar_csv(&path, &options)?;
            let rows = preview
                .rows
                .into_iter()
                .map(|row| match row.result {
                    Ok(bar) => IntradayCsvPreviewRow {
                        line: row.line,
                        error: None,
                        symbol: Some(bar.symbol),
                        time_us: Some(bar.start_us),
                        values: vec![
                            price_text(bar.open),
                            price_text(bar.high),
                            price_text(bar.low),
                            price_text(bar.close),
                            format_scaled(false, bar.volume, size_decimals),
                            format_scaled(false, bar.open_interest, size_decimals),
                        ],
                    },
                    Err(error) => rejected_row(row.line, error),
                })
                .collect::<Vec<_>>();
            (
                columns_of(preview.columns),
                vec!["open", "high", "low", "close", "volume", "openInterest"],
                rows,
                None,
                BAR_CSV_PREVIEW_ROWS,
            )
        }
    };
    let rows_rejected = rows.iter().filter(|row| row.error.is_some()).count();
    Ok(IntradayCsvPreviewResult {
        version: INTRADAY_IMPORT_API_VERSION,
        kind,
        file_size_bytes,
        columns,
        value_fields: value_fields.into_iter().map(str::to_string).collect(),
        rows_readable: (rows.len() - rows_rejected) as u32,
        rows_rejected: rows_rejected as u32,
        rows,
        row_limit: row_limit as u32,
        size_decimals_seen,
        size_decimals,
        file_time_zone: format_utc_offset(options.file_utc_offset_minutes),
        market_time_zone: read_market_time_zone(connection)?,
    })
}

/// The market time zone of the database, or `None` when no import has set it.
/// A database that has no settings table yet has no market time zone either.
fn read_market_time_zone(connection: &Connection) -> Result<Option<String>, String> {
    let has_settings: i64 = connection
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'settings'",
            [],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())?;
    if has_settings == 0 {
        return Ok(None);
    }
    read_setting_value(connection, INTRADAY_MARKET_TIME_ZONE_KEY)
}

// ---------------------------------------------------------------------------
// Progress
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum IntradayCsvImportPhase {
    /// The file is being read. Nothing is stored yet.
    Reading,
    /// The new files are being worked out. Nothing is stored yet.
    Preparing,
    /// The new files are being saved. From here the import runs to its end.
    Publishing,
    /// Ticks only: 1-minute bars and daily bars are being built from the ticks.
    BuildingBars,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IntradayCsvImportProgress {
    pub kind: IntradayCsvKind,
    pub phase: IntradayCsvImportPhase,
    pub rows_read: u64,
    pub bytes_read: u64,
    pub bytes_total: u64,
    /// Day files of ticks, or month files of bars.
    pub partitions_done: u64,
    pub partitions_total: u64,
}

impl From<&TickImportProgress> for IntradayCsvImportProgress {
    fn from(progress: &TickImportProgress) -> Self {
        Self {
            kind: IntradayCsvKind::Ticks,
            phase: match progress.phase {
                TickImportPhase::Reading => IntradayCsvImportPhase::Reading,
                TickImportPhase::Preparing => IntradayCsvImportPhase::Preparing,
                TickImportPhase::Publishing => IntradayCsvImportPhase::Publishing,
                TickImportPhase::BuildingBars => IntradayCsvImportPhase::BuildingBars,
            },
            rows_read: progress.rows_read,
            bytes_read: progress.bytes_read,
            bytes_total: progress.bytes_total,
            partitions_done: progress.partitions_done,
            partitions_total: progress.partitions_total,
        }
    }
}

impl From<&BarImportProgress> for IntradayCsvImportProgress {
    fn from(progress: &BarImportProgress) -> Self {
        Self {
            kind: IntradayCsvKind::Bars,
            phase: match progress.phase {
                BarImportPhase::Reading => IntradayCsvImportPhase::Reading,
                BarImportPhase::Preparing => IntradayCsvImportPhase::Preparing,
                BarImportPhase::Publishing => IntradayCsvImportPhase::Publishing,
            },
            rows_read: progress.rows_read,
            bytes_read: progress.bytes_read,
            bytes_total: progress.bytes_total,
            partitions_done: progress.partitions_done,
            partitions_total: progress.partitions_total,
        }
    }
}

/// Keeps the progress events few: one at every new phase, and otherwise one
/// every `PROGRESS_INTERVAL`. An import can report thousands of saved files.
#[derive(Debug, Default)]
pub struct ProgressGate {
    last: Option<(IntradayCsvImportPhase, Instant)>,
}

impl ProgressGate {
    pub fn new() -> Self {
        Self::default()
    }

    /// True when a progress of `phase` at `now` is to be sent.
    pub fn admits(&mut self, phase: IntradayCsvImportPhase, now: Instant) -> bool {
        let send = match self.last {
            None => true,
            Some((last_phase, last_at)) => {
                last_phase != phase || now.saturating_duration_since(last_at) >= PROGRESS_INTERVAL
            }
        };
        if send {
            self.last = Some((phase, now));
        }
        send
    }
}

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum IntradayCsvImportStatus {
    /// The import ran to its end. The report says what was stored.
    Imported,
    /// The import was stopped before anything was stored.
    Cancelled,
    /// A bar file looks like another bar size and nothing was stored. The
    /// same request with `sparseMinutesConfirmed` imports it as 1-minute data
    /// with gaps.
    NeedsSparseMinutesConfirmation,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IntradayCsvRejectedRow {
    pub line: u64,
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IntradayCsvSymbolSummary {
    pub symbol: String,
    pub rows_stored: u64,
    pub rows_duplicate: u64,
    /// Bars only.
    pub rows_replaced: Option<u64>,
    /// Bars only.
    pub rows_skipped: Option<u64>,
    /// Bars only.
    pub rows_covered_by_ticks: Option<u64>,
    pub first_time_us: i64,
    pub last_time_us: i64,
}

/// What the build of 1-minute and daily bars did after the import.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IntradayCsvBarRefresh {
    pub cancelled: bool,
    pub symbols: u64,
    pub bar_files_checked: u64,
    pub bar_files_rebuilt: u64,
    pub bar_files_written: u64,
    pub bar_files_removed: u64,
    pub bars_built: u64,
    /// Trades the spike filter left out of the bars.
    pub trades_left_out: u64,
    pub minutes_without_bar: u64,
    pub imported_bars_replaced_by_ticks: u64,
    pub daily_files_built: u64,
    pub daily_files_removed: u64,
}

impl From<&BarRefreshReport> for IntradayCsvBarRefresh {
    fn from(report: &BarRefreshReport) -> Self {
        Self {
            cancelled: report.cancelled,
            symbols: report.symbols,
            bar_files_checked: report.bar_files_checked,
            bar_files_rebuilt: report.bar_files_rebuilt,
            bar_files_written: report.bar_files_written,
            bar_files_removed: report.bar_files_removed,
            bars_built: report.bars_built,
            trades_left_out: report.trades_left_out,
            minutes_without_bar: report.minutes_without_bar,
            imported_bars_replaced_by_ticks: report.imported_bars_replaced_by_ticks,
            daily_files_built: report.daily_files_built,
            daily_files_removed: report.daily_files_removed,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IntradayCsvImportReport {
    pub kind: IntradayCsvKind,
    pub exchange: String,
    pub rows_read: u64,
    pub rows_stored: u64,
    /// Rows the store already held, left as they were.
    pub rows_duplicate: u64,
    pub rows_rejected: u64,
    pub rows_out_of_order: u64,
    /// Bars only: stored imported bars the file's bars took the place of.
    pub rows_replaced: Option<u64>,
    /// Bars only: bars left out because a different bar was stored already.
    pub rows_skipped: Option<u64>,
    /// Bars only: bars left out because ticks cover their minute.
    pub rows_covered_by_ticks: Option<u64>,
    /// Bars only: bars the file gives more than once for one minute.
    pub rows_repeated_in_file: Option<u64>,
    /// The first rejected rows, at most `rejectedListLimit`.
    pub rejected: Vec<IntradayCsvRejectedRow>,
    pub rejected_list_limit: u32,
    pub first_time_us: Option<i64>,
    pub last_time_us: Option<i64>,
    pub symbols: Vec<IntradayCsvSymbolSummary>,
    /// Day files of ticks, or month files of bars.
    pub partitions_written: u64,
    pub partitions_unchanged: u64,
    /// The market time zone, when this import set it.
    pub market_time_zone_set: Option<String>,
    pub bars: IntradayCsvBarRefresh,
}

fn rejected_rows(rows: Vec<RejectedRow>) -> Vec<IntradayCsvRejectedRow> {
    rows.into_iter()
        .map(|row| IntradayCsvRejectedRow {
            line: row.line,
            reason: row.reason,
        })
        .collect()
}

impl From<TickImportReport> for IntradayCsvImportReport {
    fn from(report: TickImportReport) -> Self {
        Self {
            kind: IntradayCsvKind::Ticks,
            exchange: report.exchange,
            rows_read: report.rows_read,
            rows_stored: report.rows_stored,
            rows_duplicate: report.rows_duplicate,
            rows_rejected: report.rows_rejected,
            rows_out_of_order: report.rows_out_of_order,
            rows_replaced: None,
            rows_skipped: None,
            rows_covered_by_ticks: None,
            rows_repeated_in_file: None,
            rejected: rejected_rows(report.rejected),
            rejected_list_limit: TICK_IMPORT_LISTED_REJECTIONS as u32,
            first_time_us: report.first_time_us,
            last_time_us: report.last_time_us,
            symbols: report
                .symbols
                .into_iter()
                .map(|symbol| IntradayCsvSymbolSummary {
                    symbol: symbol.symbol,
                    rows_stored: symbol.rows_stored,
                    rows_duplicate: symbol.rows_duplicate,
                    rows_replaced: None,
                    rows_skipped: None,
                    rows_covered_by_ticks: None,
                    first_time_us: symbol.first_time_us,
                    last_time_us: symbol.last_time_us,
                })
                .collect(),
            partitions_written: report.partitions_written,
            partitions_unchanged: report.partitions_unchanged,
            market_time_zone_set: report.market_time_zone_set,
            bars: IntradayCsvBarRefresh::from(&report.bars),
        }
    }
}

impl From<BarImportReport> for IntradayCsvImportReport {
    fn from(report: BarImportReport) -> Self {
        Self {
            kind: IntradayCsvKind::Bars,
            exchange: report.exchange,
            rows_read: report.rows_read,
            rows_stored: report.rows_stored,
            rows_duplicate: report.rows_duplicate,
            rows_rejected: report.rows_rejected,
            rows_out_of_order: report.rows_out_of_order,
            rows_replaced: Some(report.rows_replaced),
            rows_skipped: Some(report.rows_skipped),
            rows_covered_by_ticks: Some(report.rows_covered_by_ticks),
            rows_repeated_in_file: Some(report.rows_repeated_in_file),
            rejected: rejected_rows(report.rejected),
            rejected_list_limit: BAR_IMPORT_LISTED_REJECTIONS as u32,
            first_time_us: report.first_time_us,
            last_time_us: report.last_time_us,
            symbols: report
                .symbols
                .into_iter()
                .map(|symbol| IntradayCsvSymbolSummary {
                    symbol: symbol.symbol,
                    rows_stored: symbol.rows_stored,
                    rows_duplicate: symbol.rows_duplicate,
                    rows_replaced: Some(symbol.rows_replaced),
                    rows_skipped: Some(symbol.rows_skipped),
                    rows_covered_by_ticks: Some(symbol.rows_covered_by_ticks),
                    first_time_us: symbol.first_time_us,
                    last_time_us: symbol.last_time_us,
                })
                .collect(),
            partitions_written: report.partitions_written,
            partitions_unchanged: report.partitions_unchanged,
            market_time_zone_set: report.market_time_zone_set,
            bars: IntradayCsvBarRefresh::from(&report.bars),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IntradayCsvImportResult {
    pub version: u16,
    pub status: IntradayCsvImportStatus,
    /// Why a confirmation is needed. Null otherwise.
    pub message: Option<String>,
    /// Null when a confirmation is needed: nothing was read into the store.
    pub report: Option<IntradayCsvImportReport>,
}

fn finished(cancelled: bool, report: IntradayCsvImportReport) -> IntradayCsvImportResult {
    IntradayCsvImportResult {
        version: INTRADAY_IMPORT_API_VERSION,
        status: if cancelled {
            IntradayCsvImportStatus::Cancelled
        } else {
            IntradayCsvImportStatus::Imported
        },
        message: None,
        report: Some(report),
    }
}

/// Imports one file as the dialog asked. Every rule of what is stored is the
/// rule of `import_tick_csv` or `import_bar_csv`.
///
/// An error means that nothing was imported, except where the message says
/// how many files were saved.
pub fn run_intraday_csv_import(
    database_folder: &Path,
    connection: &Connection,
    input: &IntradayCsvImportInput,
    cancel: &AtomicBool,
    progress: &mut dyn FnMut(&IntradayCsvImportProgress),
) -> Result<IntradayCsvImportResult, String> {
    check_version(input.version)?;
    let csv_path = file_path(&input.file_path)?;
    let options = csv_options(
        &input.symbol,
        input.file_utc_offset_minutes,
        input.size_decimals,
    );
    let mut gate = ProgressGate::new();
    let mut send = |update: IntradayCsvImportProgress| {
        if gate.admits(update.phase, Instant::now()) {
            progress(&update);
        }
    };
    match input.kind {
        IntradayCsvKind::Ticks => {
            if input.same_time.is_some() || input.sparse_minutes_confirmed.is_some() {
                return Err(
                    "sameTime and sparseMinutesConfirmed are for 1-minute bars only.".to_string(),
                );
            }
            let request = TickImportRequest {
                csv_path,
                exchange: input.exchange.clone(),
                options,
            };
            let report = import_tick_csv(
                database_folder,
                connection,
                &request,
                cancel,
                &mut |update| send(IntradayCsvImportProgress::from(update)),
            )?;
            Ok(finished(report.cancelled, report.into()))
        }
        IntradayCsvKind::Bars => {
            let same_time = match input.same_time {
                Some(IntradayCsvSameTime::Replace) => SameTimePolicy::Replace,
                Some(IntradayCsvSameTime::Skip) => SameTimePolicy::Skip,
                None => return Err(
                    "Choose whether a different bar for the same minute replaces the stored bar or is skipped."
                        .to_string(),
                ),
            };
            let request = BarImportRequest {
                csv_path,
                exchange: input.exchange.clone(),
                options,
                same_time,
                sparse_minutes_confirmed: input.sparse_minutes_confirmed.unwrap_or(false),
            };
            match import_bar_csv(
                database_folder,
                connection,
                &request,
                cancel,
                &mut |update| send(IntradayCsvImportProgress::from(update)),
            ) {
                Ok(report) => Ok(finished(report.cancelled, report.into())),
                Err(message) if is_other_bar_size_refusal(&message) => {
                    Ok(IntradayCsvImportResult {
                        version: INTRADAY_IMPORT_API_VERSION,
                        status: IntradayCsvImportStatus::NeedsSparseMinutesConfirmation,
                        message: Some(message),
                        report: None,
                    })
                }
                Err(message) => Err(message),
            }
        }
    }
}

// ---------------------------------------------------------------------------
// One import at a time, and its cancel flag
// ---------------------------------------------------------------------------

/// Holds the cancel flag of the import that is running, if one is.
#[derive(Debug, Default)]
pub struct IntradayImportSlot {
    active: Mutex<Option<Arc<AtomicBool>>>,
}

/// The running import's place in the slot. Dropping it frees the slot.
#[derive(Debug)]
pub struct IntradayImportTicket<'a> {
    slot: &'a IntradayImportSlot,
    cancel: Arc<AtomicBool>,
}

impl IntradayImportSlot {
    pub const fn new() -> Self {
        Self {
            active: Mutex::new(None),
        }
    }

    /// Takes the slot for one import. Refused while another import holds it.
    pub fn begin(&self) -> Result<IntradayImportTicket<'_>, String> {
        let mut active = self.active.lock().unwrap_or_else(PoisonError::into_inner);
        if active.is_some() {
            return Err(
                "Another intraday import is running. Wait for it to finish, or cancel it."
                    .to_string(),
            );
        }
        let cancel = Arc::new(AtomicBool::new(false));
        *active = Some(Arc::clone(&cancel));
        Ok(IntradayImportTicket { slot: self, cancel })
    }

    /// Asks the running import to stop. False when no import is running.
    pub fn cancel(&self) -> bool {
        let active = self.active.lock().unwrap_or_else(PoisonError::into_inner);
        match active.as_ref() {
            Some(cancel) => {
                cancel.store(true, Ordering::Release);
                true
            }
            None => false,
        }
    }
}

impl IntradayImportTicket<'_> {
    pub fn cancel_flag(&self) -> &AtomicBool {
        &self.cancel
    }
}

impl Drop for IntradayImportTicket<'_> {
    fn drop(&mut self) {
        let mut active = self
            .slot
            .active
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        if active
            .as_ref()
            .is_some_and(|current| Arc::ptr_eq(current, &self.cancel))
        {
            *active = None;
        }
    }
}

/// The slot of the app: one intraday import at a time.
pub static INTRADAY_IMPORT_SLOT: IntradayImportSlot = IntradayImportSlot::new();

#[cfg(test)]
#[path = "intraday_import_api_tests.rs"]
mod tests;
