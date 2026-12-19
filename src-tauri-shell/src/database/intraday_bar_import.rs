// Importing 1-minute bar CSV files into the bar store (IEOD-01, phase I4).
//
// Design: docs/plans/2026-12-18_IST_INTRADAY_TICK_TO_EOD_DESIGN.md, sections 4.7, 8.2 and 8.3.
//
// An import runs in three steps.
//
// 1. Read. The file is read row by row. Accepted bars are held in memory,
//    grouped by symbol. A file with more bars than the limit is refused. A
//    file whose bars are not on whole minutes, or whose bars look like another
//    bar size (no two bars of a symbol are one minute apart, anywhere in the
//    file), is refused whole. Nothing is stored in this step.
// 2. Prepare. For every symbol and UTC month, the stored bar file is read and
//    merged with the new bars, and the whole new month file is written to the
//    staging folder `<db>/intraday/import_staging/`. Nothing in the bar store
//    is written in this step, so a cancelled or refused import leaves it as it
//    was.
// 3. Publish. Each finished month file replaces the stored file in one rename,
//    and the rows of `intraday_partition_state` are updated. A month file is
//    always whole: as it was before, or fully written. The built daily file of
//    each symbol is then brought up to date.
//
// Rules of design section 8.3 that are kept here:
// - A bar is the same bar when symbol and start time are equal. A file that
//   holds the same minute twice keeps its later row.
// - A bar that differs from the stored imported bar of its minute replaces it
//   or is skipped, as the request says. An equal bar is a duplicate.
// - A minute that has a bar built from ticks keeps that bar.
// - Importing the same file twice changes nothing.
// - No row is left out for its time of day, and no market is named.

use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

use rusqlite::Connection;

use super::intraday_bar_csv::{open_bar_csv, BarCsvOptions, ParsedBar};
use super::intraday_bar_refresh::{
    read_spike_filter, BarFileChange, BarRefreshReport, BarStore, IncomingBars,
    PreparedBarPartition, SameTimePolicy,
};
use super::intraday_bar_store::{bar_month_start_us, find_other_size_scale};
use super::intraday_format::{BarRecord, BAR_FLAG_IMPORTED, MICROS_PER_MINUTE};
use super::intraday_settings_store::stored_daily_bar_clock;
use super::intraday_store::{
    clear_import_staging, ensure_partition_state_table, INTRADAY_MARKET_TIME_ZONE_KEY,
    INTRADAY_ROOT_DIR,
};
use super::intraday_tick_csv::{
    decimal_scale, normalize_name, record_line, validate_exchange, validate_options,
    TICK_CSV_PRICE_SCALE,
};
use super::intraday_tick_import::RejectedRow;
use super::intraday_time::format_utc_offset;
use super::price_store_operation_lock::{
    try_acquire_price_store_operation, PriceStoreOperationKind,
};
use super::settings::{read_setting_value, write_setting_value};

/// The report lists this many rejected rows. The rest are counted.
pub const BAR_IMPORT_LISTED_REJECTIONS: usize = 200;

const CANCEL_CHECK_ROWS: u64 = 4_096;
const PROGRESS_ROWS: u64 = 65_536;

/// What to import and where to store it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BarImportRequest {
    pub csv_path: PathBuf,
    /// The exchange name the symbols are stored under. It is only a label.
    pub exchange: String,
    pub options: BarCsvOptions,
    /// What happens to a bar that differs from the stored imported bar of the
    /// same minute.
    pub same_time: SameTimePolicy,
    /// Set after the owner confirmed that the file holds 1-minute bars
    /// although no two bars of a symbol in it are one minute apart. Without
    /// it such a file is refused as another bar size.
    pub sparse_minutes_confirmed: bool,
}

/// The limits one import works within.
#[derive(Debug, Clone)]
pub(crate) struct BarImportLimits {
    /// Accepted bars one import may hold in memory.
    pub max_rows: usize,
    #[cfg(test)]
    pub fail_publish_after: Option<usize>,
}

impl Default for BarImportLimits {
    fn default() -> Self {
        Self {
            max_rows: 4_000_000,
            #[cfg(test)]
            fail_publish_after: None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BarImportPhase {
    Reading,
    Preparing,
    Publishing,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BarImportProgress {
    pub phase: BarImportPhase,
    pub rows_read: u64,
    pub bytes_read: u64,
    pub bytes_total: u64,
    pub partitions_done: u64,
    pub partitions_total: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BarImportSymbolSummary {
    pub symbol: String,
    pub rows_stored: u64,
    pub rows_duplicate: u64,
    pub rows_replaced: u64,
    pub rows_skipped: u64,
    pub rows_covered_by_ticks: u64,
    pub first_time_us: i64,
    pub last_time_us: i64,
}

/// What one import did (design section 8.3).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BarImportReport {
    /// True when the import was cancelled. The bar store is then unchanged.
    pub cancelled: bool,
    pub exchange: String,
    pub rows_read: u64,
    /// Rows stored as new bars.
    pub rows_stored: u64,
    /// Rows equal to the bar already stored for their minute.
    pub rows_duplicate: u64,
    /// Rows that replaced a different stored bar of their minute.
    pub rows_replaced: u64,
    /// Rows left out because a different bar is stored for their minute.
    pub rows_skipped: u64,
    /// Rows left out because their minute has a bar built from ticks.
    pub rows_covered_by_ticks: u64,
    /// Rows left out because a later row of the file is for the same minute.
    pub rows_repeated_in_file: u64,
    pub rows_rejected: u64,
    /// Rows that came earlier in time than a row before them for the same
    /// symbol. They were sorted into place.
    pub rows_out_of_order: u64,
    /// The first rejected rows, at most `BAR_IMPORT_LISTED_REJECTIONS`.
    pub rejected: Vec<RejectedRow>,
    /// The first and last bar start of the accepted rows, in UTC microseconds.
    pub first_time_us: Option<i64>,
    pub last_time_us: Option<i64>,
    pub symbols: Vec<BarImportSymbolSummary>,
    pub partitions_written: u64,
    pub partitions_unchanged: u64,
    /// Set when this import gave the database its market time zone, as text
    /// like `+05:30`.
    pub market_time_zone_set: Option<String>,
    /// What the import did to bars built from ticks in the months it read,
    /// and to the built daily files of its symbols.
    pub bars: BarRefreshReport,
}

struct SymbolRows {
    name: String,
    /// Accepted bars in file order.
    bars: Vec<BarRecord>,
    first_time_us: i64,
    last_time_us: i64,
    rows_out_of_order: u64,
}

struct ImportRun<'a> {
    database_folder: &'a Path,
    connection: &'a Connection,
    exchange: String,
    options: BarCsvOptions,
    size_scale: u32,
    same_time: SameTimePolicy,
    sparse_minutes_confirmed: bool,
    cancel: &'a AtomicBool,
    limits: &'a BarImportLimits,
}

fn empty_report(exchange: &str) -> BarImportReport {
    BarImportReport {
        cancelled: false,
        exchange: exchange.to_string(),
        rows_read: 0,
        rows_stored: 0,
        rows_duplicate: 0,
        rows_replaced: 0,
        rows_skipped: 0,
        rows_covered_by_ticks: 0,
        rows_repeated_in_file: 0,
        rows_rejected: 0,
        rows_out_of_order: 0,
        rejected: Vec::new(),
        first_time_us: None,
        last_time_us: None,
        symbols: Vec::new(),
        partitions_written: 0,
        partitions_unchanged: 0,
        market_time_zone_set: None,
        bars: BarRefreshReport::default(),
    }
}

fn greatest_common_divisor(mut a: i64, mut b: i64) -> i64 {
    while b != 0 {
        (a, b) = (b, a % b);
    }
    a
}

/// Sorts the bars of one symbol by time and keeps one bar per minute: the
/// last one in file order. Returns the number of rows that gave way.
fn one_bar_per_minute(bars: &mut Vec<BarRecord>) -> u64 {
    // A stable sort: rows of the same minute keep their file order.
    bars.sort_by_key(|bar| bar.start_us);
    let before = bars.len();
    let mut kept: Vec<BarRecord> = Vec::with_capacity(before);
    for bar in bars.drain(..) {
        match kept.last_mut() {
            Some(last) if last.start_us == bar.start_us => *last = bar,
            _ => kept.push(bar),
        }
    }
    *bars = kept;
    (before - bars.len()) as u64
}

/// The step, in minutes, that every gap between a symbol's bars is a multiple
/// of. 1 for 1-minute bars, also when minutes are missing; 0 for fewer than
/// two bars.
fn common_step_minutes(bars: &[BarRecord]) -> i64 {
    bars.windows(2).fold(0, |step, pair| {
        greatest_common_divisor(
            step,
            (pair[1].start_us - pair[0].start_us) / MICROS_PER_MINUTE,
        )
    })
}

/// Adds one accepted bar to the rows of its symbol, in file order.
fn push_bar(
    symbols: &mut Vec<SymbolRows>,
    symbol_lookup: &mut HashMap<String, usize>,
    bar: ParsedBar,
) {
    let symbol_index = match symbol_lookup.get(bar.symbol.as_str()) {
        Some(&index) => index,
        None => {
            let index = symbols.len();
            symbols.push(SymbolRows {
                name: bar.symbol.clone(),
                bars: Vec::new(),
                first_time_us: bar.start_us,
                last_time_us: bar.start_us,
                rows_out_of_order: 0,
            });
            symbol_lookup.insert(bar.symbol, index);
            index
        }
    };
    let symbol = &mut symbols[symbol_index];
    // `last_time_us` is the latest bar start read so far for this symbol.
    if bar.start_us < symbol.last_time_us {
        symbol.rows_out_of_order += 1;
    }
    symbol.first_time_us = symbol.first_time_us.min(bar.start_us);
    symbol.last_time_us = symbol.last_time_us.max(bar.start_us);
    symbol.bars.push(BarRecord {
        start_us: bar.start_us,
        open: bar.open,
        high: bar.high,
        low: bar.low,
        close: bar.close,
        volume: bar.volume,
        open_interest: bar.open_interest,
        trade_count: 0,
        flags: BAR_FLAG_IMPORTED,
    });
}

impl ImportRun<'_> {
    fn cancelled(&self) -> bool {
        self.cancel.load(Ordering::Relaxed)
    }

    fn run(
        &self,
        csv_path: &Path,
        progress: &mut dyn FnMut(&BarImportProgress),
    ) -> Result<BarImportReport, String> {
        let mut report = empty_report(&self.exchange);
        let mut symbols: Vec<SymbolRows> = Vec::new();
        let mut symbol_lookup: HashMap<String, usize> = HashMap::new();
        let mut rows_held = 0usize;

        // Step 1: read.
        let bytes_total = fs::metadata(csv_path)
            .map(|metadata| metadata.len())
            .map_err(|error| format!("Cannot open the file {}: {error}", csv_path.display()))?;
        let (mut reader, mut parser) = open_bar_csv(csv_path, &self.options)?;
        let mut state = BarImportProgress {
            phase: BarImportPhase::Reading,
            rows_read: 0,
            bytes_read: 0,
            bytes_total,
            partitions_done: 0,
            partitions_total: 0,
        };
        progress(&state);
        let mut record = csv::ByteRecord::new();
        loop {
            if report.rows_read.is_multiple_of(CANCEL_CHECK_ROWS) && self.cancelled() {
                report.cancelled = true;
                return Ok(report);
            }
            let more = reader
                .read_byte_record(&mut record)
                .map_err(|error| format!("Cannot read the file: {error}"))?;
            if !more {
                break;
            }
            report.rows_read += 1;
            match parser.parse(&record) {
                Ok(bar) => {
                    if bar.start_us.rem_euclid(MICROS_PER_MINUTE) != 0 {
                        return Err(format!(
                            "Line {}: the row's time is not on a whole minute. This import takes 1-minute bars, with the time of a row as the start of its bar. Nothing was imported.",
                            record_line(&record)
                        ));
                    }
                    if rows_held >= self.limits.max_rows {
                        return Err(format!(
                            "The file holds more than {} bars. Import fewer symbols or a shorter period at a time. Nothing was imported.",
                            self.limits.max_rows
                        ));
                    }
                    rows_held += 1;
                    push_bar(&mut symbols, &mut symbol_lookup, bar);
                }
                Err(reason) => {
                    report.rows_rejected += 1;
                    if report.rejected.len() < BAR_IMPORT_LISTED_REJECTIONS {
                        report.rejected.push(RejectedRow {
                            line: record_line(&record),
                            reason,
                        });
                    }
                }
            }
            if report.rows_read.is_multiple_of(PROGRESS_ROWS) {
                state.rows_read = report.rows_read;
                state.bytes_read = record.position().map_or(0, csv::Position::byte);
                progress(&state);
            }
        }
        drop(reader);
        symbols.sort_by(|a, b| a.name.cmp(&b.name));
        // The step is taken over the whole file, so that a symbol that trades
        // in few minutes does not make a 1-minute file look like another bar
        // size while another symbol of the file has bars one minute apart.
        let mut file_step = 0;
        for symbol in &mut symbols {
            report.rows_out_of_order += symbol.rows_out_of_order;
            report.rows_repeated_in_file += one_bar_per_minute(&mut symbol.bars);
            file_step = greatest_common_divisor(file_step, common_step_minutes(&symbol.bars));
        }
        if file_step > 1 && !self.sparse_minutes_confirmed {
            return Err(other_bar_size_refusal(file_step));
        }
        report.first_time_us = symbols.iter().map(|symbol| symbol.first_time_us).min();
        report.last_time_us = symbols.iter().map(|symbol| symbol.last_time_us).max();

        // Step 2: prepare. The bar store is only read here.
        ensure_partition_state_table(self.connection)?;
        let market_time_zone = read_setting_value(self.connection, INTRADAY_MARKET_TIME_ZONE_KEY)?;
        for symbol in &symbols {
            if let Some(other) = find_other_size_scale(
                self.connection,
                &self.exchange,
                &symbol.name,
                self.size_scale,
            )? {
                let stored_decimals = other.checked_ilog10().unwrap_or(0);
                return Err(format!(
                    "{} on {} already has ticks or bars stored with {stored_decimals} size decimals, and this import asks for {}. Use the same size decimals; nothing was imported.",
                    symbol.name, self.exchange, self.options.size_decimals
                ));
            }
        }
        let store = BarStore::new(
            self.database_folder,
            self.connection,
            read_spike_filter(self.connection)?,
        )?;
        // The bars of each symbol, cut by UTC month.
        let mut months: Vec<(usize, i64, &[BarRecord])> = Vec::new();
        for (symbol_index, symbol) in symbols.iter().enumerate() {
            let mut rest = symbol.bars.as_slice();
            while let Some(first) = rest.first() {
                let month_start_us = bar_month_start_us(first.start_us)?;
                let length = rest
                    .iter()
                    .position(|bar| bar_month_start_us(bar.start_us).ok() != Some(month_start_us))
                    .unwrap_or(rest.len());
                months.push((symbol_index, month_start_us, &rest[..length]));
                rest = &rest[length..];
            }
        }
        state.phase = BarImportPhase::Preparing;
        state.rows_read = report.rows_read;
        state.bytes_read = bytes_total;
        state.partitions_total = months.len() as u64;
        let mut prepared: Vec<(usize, PreparedBarPartition)> = Vec::with_capacity(months.len());
        for &(symbol_index, month_start_us, bars) in &months {
            progress(&state);
            if self.cancelled() {
                report.cancelled = true;
                return Ok(report);
            }
            let incoming = IncomingBars {
                bars,
                size_scale: self.size_scale,
                price_scale: TICK_CSV_PRICE_SCALE,
                policy: self.same_time,
            };
            prepared.push((
                symbol_index,
                store.prepare(
                    &self.exchange,
                    &symbols[symbol_index].name,
                    month_start_us,
                    Some(&incoming),
                )?,
            ));
            state.partitions_done += 1;
        }
        progress(&state);
        if self.cancelled() {
            report.cancelled = true;
            return Ok(report);
        }

        // Step 3: publish. From here the import runs to its end.
        let changed = prepared
            .iter()
            .filter(|(_, partition)| partition.change != BarFileChange::Keep)
            .count();
        state.phase = BarImportPhase::Publishing;
        state.partitions_done = 0;
        state.partitions_total = changed as u64;
        progress(&state);
        let mut published = 0usize;
        let mut failure: Option<String> = None;
        for (_, partition) in &prepared {
            if partition.change == BarFileChange::Keep {
                continue;
            }
            #[cfg(test)]
            {
                if self.limits.fail_publish_after == Some(published) {
                    failure = Some("A failure made by a test.".to_string());
                    break;
                }
            }
            if let Err(error) = store.publish(partition) {
                failure = Some(error);
                break;
            }
            published += 1;
            state.partitions_done = published as u64;
            progress(&state);
        }

        // The partition table follows the files, also after a failure, so that
        // every row describes the file that is on the disk.
        let set_time_zone = failure.is_none() && market_time_zone.is_none() && !prepared.is_empty();
        report.market_time_zone_set = self
            .record_partition_states(&store, &prepared, published, set_time_zone)
            .map_err(|error| {
                format!(
                    "{published} of {changed} month files were saved whole, but the database's list of them could not be updated. Import the file again to bring the list in line. {error}"
                )
            })?;
        if let Some(error) = failure {
            return Err(format!(
                "The import stopped while saving. {published} of {changed} month files were saved whole; the other months are as they were before. Import the file again to finish. {error}"
            ));
        }

        let mut summaries: BTreeMap<usize, BarImportSymbolSummary> = BTreeMap::new();
        for (symbol_index, partition) in &prepared {
            let symbol = &symbols[*symbol_index];
            let summary =
                summaries
                    .entry(*symbol_index)
                    .or_insert_with(|| BarImportSymbolSummary {
                        symbol: symbol.name.clone(),
                        rows_stored: 0,
                        rows_duplicate: 0,
                        rows_replaced: 0,
                        rows_skipped: 0,
                        rows_covered_by_ticks: 0,
                        first_time_us: symbol.first_time_us,
                        last_time_us: symbol.last_time_us,
                    });
            let counts = &partition.counts;
            summary.rows_stored += counts.rows_stored;
            summary.rows_duplicate += counts.rows_duplicate;
            summary.rows_replaced += counts.rows_replaced;
            summary.rows_skipped += counts.rows_skipped;
            summary.rows_covered_by_ticks += counts.rows_covered_by_ticks;
            report.rows_stored += counts.rows_stored;
            report.rows_duplicate += counts.rows_duplicate;
            report.rows_replaced += counts.rows_replaced;
            report.rows_skipped += counts.rows_skipped;
            report.rows_covered_by_ticks += counts.rows_covered_by_ticks;
            if partition.change == BarFileChange::Keep {
                report.partitions_unchanged += 1;
            } else {
                report.partitions_written += 1;
            }
            report.bars.add_partition(partition);
        }
        report.symbols = summaries.into_values().collect();

        // The built daily file of every symbol the import read bars for.
        let clock = stored_daily_bar_clock(
            self.connection,
            &self.exchange,
            crate::runtime::pc_utc_offset_minutes(),
        )?;
        for symbol in &symbols {
            report.bars.symbols += 1;
            store
                .refresh_daily(&self.exchange, &symbol.name, &clock, &mut report.bars)
                .map_err(|error| {
                    format!(
                        "The bars were saved, but the daily file built from them could not be brought up to date. Import the file again to finish. {error}"
                    )
                })?;
        }
        Ok(report)
    }

    /// Brings the partition table in line with the month files: the rows of
    /// the months that were just saved, and any row that no longer matches a
    /// month this import read and left as it was. Returns the market time zone
    /// when it was set here.
    fn record_partition_states(
        &self,
        store: &BarStore<'_>,
        prepared: &[(usize, PreparedBarPartition)],
        published: usize,
        set_time_zone: bool,
    ) -> Result<Option<String>, String> {
        let transaction = self
            .connection
            .unchecked_transaction()
            .map_err(|error| error.to_string())?;
        let mut changed_seen = 0usize;
        for (_, partition) in prepared {
            if partition.change != BarFileChange::Keep {
                changed_seen += 1;
                if changed_seen > published {
                    continue;
                }
            }
            store.record(&transaction, partition)?;
        }
        let mut time_zone_set = None;
        if set_time_zone {
            let text = format_utc_offset(self.options.file_utc_offset_minutes);
            write_setting_value(&transaction, INTRADAY_MARKET_TIME_ZONE_KEY, &text)?;
            time_zone_set = Some(text);
        }
        transaction.commit().map_err(|error| error.to_string())?;
        Ok(time_zone_set)
    }
}

/// How the refusal of a file that looks like another bar size begins. The
/// import dialog knows the refusal by it, see `is_other_bar_size_refusal`.
const OTHER_BAR_SIZE_REFUSAL_START: &str =
    "No two bars of a symbol in the file are one minute apart:";

fn other_bar_size_refusal(file_step: i64) -> String {
    format!(
        "{OTHER_BAR_SIZE_REFUSAL_START} every gap between them is a multiple of {file_step} minutes, so the file looks like {file_step}-minute bars. This import takes 1-minute bars only. Nothing was imported."
    )
}

/// True when `message` is the refusal of a file that looks like another bar
/// size. The same file is imported when the request says
/// `sparse_minutes_confirmed`: it is then taken as 1-minute data with gaps.
pub fn is_other_bar_size_refusal(message: &str) -> bool {
    message.starts_with(OTHER_BAR_SIZE_REFUSAL_START)
}

/// Imports one 1-minute bar CSV file into the bar store of a database.
///
/// - `connection` is the database's SQLite connection; `database_folder` is
///   the folder that holds its price files.
/// - Setting `cancel` stops the import while it reads or prepares. The bar
///   store is then unchanged and the report says `cancelled`.
/// - An error means that nothing was imported, except where the message says
///   how many month files were saved. Every stored month file is always whole.
pub fn import_bar_csv(
    database_folder: &Path,
    connection: &Connection,
    request: &BarImportRequest,
    cancel: &AtomicBool,
    progress: &mut dyn FnMut(&BarImportProgress),
) -> Result<BarImportReport, String> {
    import_bar_csv_with_limits(
        database_folder,
        connection,
        request,
        cancel,
        progress,
        &BarImportLimits::default(),
    )
}

pub(crate) fn import_bar_csv_with_limits(
    database_folder: &Path,
    connection: &Connection,
    request: &BarImportRequest,
    cancel: &AtomicBool,
    progress: &mut dyn FnMut(&BarImportProgress),
    limits: &BarImportLimits,
) -> Result<BarImportReport, String> {
    let exchange = normalize_name(&request.exchange);
    validate_exchange(&exchange)?;
    let options = validate_options(&request.options)?;
    let size_scale = decimal_scale(options.size_decimals)?;
    let _permit = try_acquire_price_store_operation(PriceStoreOperationKind::IntradayImport)
        .map_err(|reason| {
            format!(
                "{reason}: prices are being saved by another download or import. Try again when it finishes."
            )
        })?;
    // Files a stopped import left behind are removed before anything is read.
    clear_import_staging(database_folder)?;
    let run = ImportRun {
        database_folder,
        connection,
        exchange,
        options,
        size_scale,
        same_time: request.same_time,
        sparse_minutes_confirmed: request.sparse_minutes_confirmed,
        cancel,
        limits,
    };
    let result = run.run(&request.csv_path, progress);
    if let Err(error) = clear_import_staging(database_folder) {
        crate::runtime::log_data_path_event(
            "WARN",
            &format!("intraday-import-staging-not-cleared: {error}"),
        );
    }
    // An import that stored nothing leaves no empty folder behind.
    let _ = fs::remove_dir(database_folder.join(INTRADAY_ROOT_DIR));
    result
}

#[cfg(test)]
#[path = "intraday_bar_import_tests.rs"]
mod tests;
