// Tick CSV import into the tick store (IEOD-01, phase I3).
//
// Design: docs/plans/2026-12-18_IST_INTRADAY_TICK_TO_EOD_DESIGN.md, sections 4.7, 8.1 and 8.3.
//
// One import runs in three steps:
//
// 1. Read. The CSV file is read as a stream. Every accepted trade goes to the
//    buffer of its symbol and UTC day. When the buffers grow past a limit they
//    are moved to files in the staging folder, so a large file is never held
//    in memory.
// 2. Prepare. Day by day, the new trades are sorted, merged with the day file
//    that is already stored, and written whole to a synced file in the staging
//    folder. A day that gains nothing is not written. Up to here the tick
//    store itself has not been touched, so a cancel or a failure leaves it
//    exactly as it was.
// 3. Publish. The finished files are moved into place one by one, and the
//    partition table is brought in line.
//
// The import holds the price-store operation lock from start to end. A caller
// must not take that lock itself before calling `import_tick_csv`.
//
// No market is named here: no trading hours, no calendar and no symbol list.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs::{self, OpenOptions};
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

use rusqlite::Connection;

use super::intraday_bar_refresh::{
    read_spike_filter, refresh_symbol_locked, BarRefreshReport, BarStore,
};
use super::intraday_bar_store::{bar_month_start_us, find_other_size_scale};
use super::intraday_format::{
    decode_tick_partition, decode_tick_record, encode_tick_partition, encode_tick_record,
    tick_partition_bounds_us, IntradayPartitionSpec, TickRecord, MICROS_PER_DAY, TICK_RECORD_SIZE,
    TICK_SIDE_MASK,
};
use super::intraday_settings_store::stored_daily_bar_clock;
use super::intraday_store::{
    clear_import_staging, ensure_partition_state_table, import_staging_directory,
    read_partition_state, read_tick_partition, replace_file, tick_day_number,
    tick_partition_directory, tick_partition_path, upsert_partition_state, write_synced_file,
    PartitionState, INTRADAY_MARKET_TIME_ZONE_KEY, INTRADAY_ROOT_DIR,
};
use super::intraday_tick_csv::{
    decimal_scale, normalize_name, open_tick_csv, record_line, validate_exchange, validate_options,
    ParsedTick, TickCsvOptions, TICK_CSV_PRICE_SCALE,
};
use super::intraday_time::format_utc_offset;
use super::price_store_operation_lock::{
    try_acquire_price_store_operation, PriceStoreOperationKind,
};
use super::settings::{read_setting_value, write_setting_value};

/// The report lists this many rejected rows. The rest are counted.
pub const TICK_IMPORT_LISTED_REJECTIONS: usize = 200;

const CANCEL_CHECK_ROWS: u64 = 4_096;
const PROGRESS_ROWS: u64 = 65_536;

/// What to import and where to store it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TickImportRequest {
    pub csv_path: PathBuf,
    /// The exchange name the symbols are stored under. It is only a label.
    pub exchange: String,
    pub options: TickCsvOptions,
}

/// The limits one import works within.
#[derive(Debug, Clone)]
pub(crate) struct TickImportLimits {
    /// Trades held in memory before they are moved to staging files.
    pub max_buffered_rows: usize,
    /// Day files one import may touch, counted over all symbols.
    pub max_partitions: usize,
    #[cfg(test)]
    pub fail_publish_after: Option<usize>,
    /// A test of the tick store alone leaves the 1-minute bars out.
    #[cfg(test)]
    pub skip_bar_build: bool,
}

impl Default for TickImportLimits {
    fn default() -> Self {
        Self {
            max_buffered_rows: 2_000_000,
            max_partitions: 20_000,
            #[cfg(test)]
            fail_publish_after: None,
            #[cfg(test)]
            skip_bar_build: false,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TickImportPhase {
    Reading,
    Preparing,
    Publishing,
    /// The 1-minute bars of the months the import read trades for are brought
    /// up to date. `partitions_done` and `partitions_total` count bar files.
    BuildingBars,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TickImportProgress {
    pub phase: TickImportPhase,
    pub rows_read: u64,
    pub bytes_read: u64,
    pub bytes_total: u64,
    pub partitions_done: u64,
    pub partitions_total: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RejectedRow {
    /// The line of the file the row starts on. The header is line 1.
    pub line: u64,
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TickImportSymbolSummary {
    pub symbol: String,
    pub rows_stored: u64,
    pub rows_duplicate: u64,
    pub first_time_us: i64,
    pub last_time_us: i64,
}

/// What one import did (design section 8.3).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TickImportReport {
    /// True when the import was cancelled. The tick store is then unchanged.
    pub cancelled: bool,
    pub exchange: String,
    pub rows_read: u64,
    pub rows_stored: u64,
    pub rows_duplicate: u64,
    pub rows_rejected: u64,
    /// Rows that came earlier in time than a row before them for the same
    /// symbol. They were sorted into place.
    pub rows_out_of_order: u64,
    /// The first rejected rows, at most `TICK_IMPORT_LISTED_REJECTIONS`.
    pub rejected: Vec<RejectedRow>,
    /// The first and last time of the accepted rows, in UTC microseconds.
    pub first_time_us: Option<i64>,
    pub last_time_us: Option<i64>,
    pub symbols: Vec<TickImportSymbolSummary>,
    pub partitions_written: u64,
    pub partitions_unchanged: u64,
    /// Set when this import gave the database its market time zone, as text
    /// like `+05:30`.
    pub market_time_zone_set: Option<String>,
    /// What the import did to the 1-minute bar files and the built daily
    /// files of its symbols, with the trades the spike filter left out of the
    /// bars that were built.
    pub bars: BarRefreshReport,
}

struct SymbolTotals {
    name: String,
    first_time_us: i64,
    last_time_us: i64,
    rows_stored: u64,
    rows_duplicate: u64,
}

struct PartitionBuffer {
    symbol_index: usize,
    day_number: i64,
    /// Accepted trades in file order. The sequence number is set at the merge.
    rows: Vec<TickRecord>,
    staged_rows: u64,
}

struct Buffers {
    staging: PathBuf,
    staging_created: bool,
    symbols: Vec<SymbolTotals>,
    symbol_lookup: HashMap<String, usize>,
    partitions: Vec<PartitionBuffer>,
    partition_lookup: HashMap<(usize, i64), usize>,
    buffered_rows: usize,
    rows_out_of_order: u64,
}

impl Buffers {
    fn new(database_folder: &Path) -> Result<Self, String> {
        Ok(Self {
            staging: import_staging_directory(database_folder)?,
            staging_created: false,
            symbols: Vec::new(),
            symbol_lookup: HashMap::new(),
            partitions: Vec::new(),
            partition_lookup: HashMap::new(),
            buffered_rows: 0,
            rows_out_of_order: 0,
        })
    }

    fn ensure_staging(&mut self) -> Result<(), String> {
        if !self.staging_created {
            fs::create_dir_all(&self.staging).map_err(|error| {
                format!(
                    "Cannot create the import staging folder {}: {error}",
                    self.staging.display()
                )
            })?;
            self.staging_created = true;
        }
        Ok(())
    }

    fn staging_file(&self, partition_index: usize) -> PathBuf {
        self.staging.join(format!("{partition_index}.stg"))
    }

    fn prepared_file(&self, partition_index: usize) -> PathBuf {
        self.staging.join(format!("{partition_index}.tkt"))
    }

    fn push(&mut self, tick: ParsedTick, limits: &TickImportLimits) -> Result<(), String> {
        let symbol_index = match self.symbol_lookup.get(tick.symbol.as_str()) {
            Some(&index) => index,
            None => {
                let index = self.symbols.len();
                self.symbols.push(SymbolTotals {
                    name: tick.symbol.clone(),
                    first_time_us: tick.time_us,
                    last_time_us: tick.time_us,
                    rows_stored: 0,
                    rows_duplicate: 0,
                });
                self.symbol_lookup.insert(tick.symbol, index);
                index
            }
        };
        let symbol = &mut self.symbols[symbol_index];
        // `last_time_us` is the latest time read so far for this symbol.
        if tick.time_us < symbol.last_time_us {
            self.rows_out_of_order += 1;
        }
        symbol.first_time_us = symbol.first_time_us.min(tick.time_us);
        symbol.last_time_us = symbol.last_time_us.max(tick.time_us);

        let day_number = tick_day_number(tick.time_us);
        let partition_index = match self.partition_lookup.get(&(symbol_index, day_number)) {
            Some(&index) => index,
            None => {
                if self.partitions.len() >= limits.max_partitions {
                    return Err(format!(
                        "The file holds trades for more than {} symbol days. Import fewer symbols or a shorter period at a time.",
                        limits.max_partitions
                    ));
                }
                let index = self.partitions.len();
                self.partitions.push(PartitionBuffer {
                    symbol_index,
                    day_number,
                    rows: Vec::new(),
                    staged_rows: 0,
                });
                self.partition_lookup
                    .insert((symbol_index, day_number), index);
                index
            }
        };
        self.partitions[partition_index].rows.push(TickRecord {
            time_us: tick.time_us,
            price: tick.price,
            size: tick.size,
            flags: tick.side,
            sequence: 0,
        });
        self.buffered_rows += 1;
        if self.buffered_rows >= limits.max_buffered_rows {
            self.spill()?;
        }
        Ok(())
    }

    /// Moves every buffered trade to the staging file of its day, in file order.
    fn spill(&mut self) -> Result<(), String> {
        self.ensure_staging()?;
        for index in 0..self.partitions.len() {
            if self.partitions[index].rows.is_empty() {
                continue;
            }
            let path = self.staging_file(index);
            let describe =
                |error: std::io::Error| format!("Cannot write {}: {error}", path.display());
            let file = OpenOptions::new()
                .create(true)
                .append(true)
                .open(&path)
                .map_err(describe)?;
            let mut writer = BufWriter::new(file);
            let partition = &mut self.partitions[index];
            for record in &partition.rows {
                writer
                    .write_all(&encode_tick_record(record))
                    .map_err(describe)?;
            }
            writer.flush().map_err(describe)?;
            partition.staged_rows += partition.rows.len() as u64;
            partition.rows = Vec::new();
        }
        self.buffered_rows = 0;
        Ok(())
    }

    /// Takes every trade of one day, in file order, and frees its staging file.
    fn take_rows(&mut self, partition_index: usize) -> Result<Vec<TickRecord>, String> {
        let staged_rows = self.partitions[partition_index].staged_rows;
        let buffered = std::mem::take(&mut self.partitions[partition_index].rows);
        if staged_rows == 0 {
            return Ok(buffered);
        }
        let path = self.staging_file(partition_index);
        let bytes =
            fs::read(&path).map_err(|error| format!("Cannot read {}: {error}", path.display()))?;
        if bytes.len() as u64 != staged_rows * TICK_RECORD_SIZE as u64 {
            return Err(format!(
                "The staging file {} does not hold the {staged_rows} trades that were written to it.",
                path.display()
            ));
        }
        let mut rows = Vec::with_capacity(bytes.len() / TICK_RECORD_SIZE + buffered.len());
        for chunk in bytes.chunks_exact(TICK_RECORD_SIZE) {
            let mut raw = [0u8; TICK_RECORD_SIZE];
            raw.copy_from_slice(chunk);
            rows.push(decode_tick_record(&raw));
        }
        rows.extend(buffered);
        fs::remove_file(&path)
            .map_err(|error| format!("Cannot remove {}: {error}", path.display()))?;
        self.partitions[partition_index].staged_rows = 0;
        Ok(rows)
    }
}

/// Merges the trades of one day that are already stored with new trades of the
/// same day, and returns the merged day with the number of new trades in it.
///
/// - `incoming` must be sorted by time, with file order kept among equal times.
/// - A trade is the same trade when time, price, size and side are equal. A new
///   trade is added only when the stored day holds fewer copies of it than the
///   file does, so a second import of the same file adds nothing.
/// - Stored trades keep their place. New trades of the same microsecond follow
///   them in file order.
pub fn merge_tick_day(
    existing: &[TickRecord],
    incoming: &[TickRecord],
) -> Result<(Vec<TickRecord>, u64), String> {
    let mut merged: Vec<TickRecord> = Vec::with_capacity(existing.len() + incoming.len());
    let mut stored = 0u64;
    let mut unmatched: HashMap<(i64, u64, u32), u32> = HashMap::new();
    let (mut old_at, mut new_at) = (0, 0);
    while old_at < existing.len() || new_at < incoming.len() {
        let time_us = match (existing.get(old_at), incoming.get(new_at)) {
            (Some(old), Some(new)) => old.time_us.min(new.time_us),
            (Some(old), None) => old.time_us,
            (None, Some(new)) => new.time_us,
            (None, None) => break,
        };
        let group_start = merged.len();
        unmatched.clear();
        while let Some(old) = existing.get(old_at).filter(|old| old.time_us == time_us) {
            *unmatched
                .entry((old.price, old.size, old.flags & TICK_SIDE_MASK))
                .or_insert(0) += 1;
            merged.push(*old);
            old_at += 1;
        }
        while let Some(new) = incoming.get(new_at).filter(|new| new.time_us == time_us) {
            match unmatched.get_mut(&(new.price, new.size, new.flags & TICK_SIDE_MASK)) {
                Some(copies) if *copies > 0 => *copies -= 1,
                _ => {
                    merged.push(*new);
                    stored += 1;
                }
            }
            new_at += 1;
        }
        for (position, record) in merged[group_start..].iter_mut().enumerate() {
            record.sequence = u32::try_from(position)
                .map_err(|_| format!("More than {} trades share the time {time_us}.", u32::MAX))?;
        }
    }
    Ok((merged, stored))
}

struct PreparedPartition {
    symbol_index: usize,
    day_number: i64,
    /// The finished file in the staging folder, when the day changed.
    staged_file: Option<PathBuf>,
    state: PartitionState,
    rows_stored: u64,
    rows_duplicate: u64,
}

struct ImportRun<'a> {
    database_folder: &'a Path,
    connection: &'a Connection,
    exchange: String,
    options: TickCsvOptions,
    size_scale: u32,
    cancel: &'a AtomicBool,
    limits: &'a TickImportLimits,
    /// What an error tells the user to do: `Import the file again`.
    again: &'static str,
}

fn empty_report(exchange: &str) -> TickImportReport {
    TickImportReport {
        cancelled: false,
        exchange: exchange.to_string(),
        rows_read: 0,
        rows_stored: 0,
        rows_duplicate: 0,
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

impl ImportRun<'_> {
    fn cancelled(&self) -> bool {
        self.cancel.load(Ordering::Relaxed)
    }

    fn run(
        &self,
        csv_path: &Path,
        progress: &mut dyn FnMut(&TickImportProgress),
    ) -> Result<TickImportReport, String> {
        let mut report = empty_report(&self.exchange);
        let mut buffers = Buffers::new(self.database_folder)?;

        // Step 1: read.
        let bytes_total = fs::metadata(csv_path)
            .map(|metadata| metadata.len())
            .map_err(|error| format!("Cannot open the file {}: {error}", csv_path.display()))?;
        let (mut reader, mut parser) = open_tick_csv(csv_path, &self.options)?;
        let mut state = TickImportProgress {
            phase: TickImportPhase::Reading,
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
                Ok(tick) => buffers.push(tick, self.limits)?,
                Err(reason) => {
                    report.rows_rejected += 1;
                    if report.rejected.len() < TICK_IMPORT_LISTED_REJECTIONS {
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
        self.store(buffers, report, state, progress)
    }

    /// Steps 2 to 4, for the trades that were read into `buffers`.
    fn store(
        &self,
        mut buffers: Buffers,
        mut report: TickImportReport,
        mut state: TickImportProgress,
        progress: &mut dyn FnMut(&TickImportProgress),
    ) -> Result<TickImportReport, String> {
        report.rows_out_of_order = buffers.rows_out_of_order;
        report.first_time_us = buffers
            .symbols
            .iter()
            .map(|symbol| symbol.first_time_us)
            .min();
        report.last_time_us = buffers
            .symbols
            .iter()
            .map(|symbol| symbol.last_time_us)
            .max();

        // Step 2: prepare. The tick store is only read here.
        ensure_partition_state_table(self.connection)?;
        let market_time_zone = read_setting_value(self.connection, INTRADAY_MARKET_TIME_ZONE_KEY)?;
        for symbol in &buffers.symbols {
            if let Some(other) = find_other_size_scale(
                self.connection,
                &self.exchange,
                &symbol.name,
                self.size_scale,
            )? {
                return Err(self.size_scale_conflict(&symbol.name, other));
            }
        }
        let mut order: Vec<usize> = (0..buffers.partitions.len()).collect();
        order.sort_by(|&a, &b| {
            let (a, b) = (&buffers.partitions[a], &buffers.partitions[b]);
            (&buffers.symbols[a.symbol_index].name, a.day_number)
                .cmp(&(&buffers.symbols[b.symbol_index].name, b.day_number))
        });
        state.phase = TickImportPhase::Preparing;
        state.rows_read = report.rows_read;
        state.bytes_read = state.bytes_total;
        state.partitions_total = order.len() as u64;
        let mut prepared: Vec<PreparedPartition> = Vec::with_capacity(order.len());
        for &partition_index in &order {
            progress(&state);
            if self.cancelled() {
                report.cancelled = true;
                return Ok(report);
            }
            prepared.push(self.prepare_partition(&mut buffers, partition_index)?);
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
            .filter(|partition| partition.staged_file.is_some())
            .count();
        state.phase = TickImportPhase::Publishing;
        state.partitions_done = 0;
        state.partitions_total = changed as u64;
        progress(&state);
        let mut published = 0usize;
        let mut failure: Option<String> = None;
        for partition in &prepared {
            let Some(staged_file) = &partition.staged_file else {
                continue;
            };
            #[cfg(test)]
            {
                if self.limits.fail_publish_after == Some(published) {
                    failure = Some("A failure made by a test.".to_string());
                    break;
                }
            }
            let symbol = &buffers.symbols[partition.symbol_index].name;
            if let Err(error) = self.publish_partition(symbol, partition.day_number, staged_file) {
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
            .record_partition_states(&prepared, published, set_time_zone)
            .map_err(|error| {
                format!(
                    "{published} of {changed} day files were saved whole, but the database's list of them could not be updated. {} to bring the list in line. {error}",
                    self.again
                )
            })?;
        if let Some(error) = failure {
            return Err(format!(
                "The import stopped while saving. {published} of {changed} day files were saved whole; the other days are as they were before. {} to finish. {error}",
                self.again
            ));
        }

        for partition in &prepared {
            let symbol = &mut buffers.symbols[partition.symbol_index];
            symbol.rows_stored += partition.rows_stored;
            symbol.rows_duplicate += partition.rows_duplicate;
            report.rows_stored += partition.rows_stored;
            report.rows_duplicate += partition.rows_duplicate;
            if partition.staged_file.is_some() {
                report.partitions_written += 1;
            } else {
                report.partitions_unchanged += 1;
            }
        }
        report.symbols = buffers
            .symbols
            .iter()
            .map(|symbol| TickImportSymbolSummary {
                symbol: symbol.name.clone(),
                rows_stored: symbol.rows_stored,
                rows_duplicate: symbol.rows_duplicate,
                first_time_us: symbol.first_time_us,
                last_time_us: symbol.last_time_us,
            })
            .collect();
        report.symbols.sort_by(|a, b| a.symbol.cmp(&b.symbol));

        // Step 4: the 1-minute bars and the built daily file of every symbol
        // the import read trades for.
        #[cfg(test)]
        {
            if self.limits.skip_bar_build {
                return Ok(report);
            }
        }
        report.bars = self
            .refresh_bars(&buffers, &prepared, &mut state, progress)
            .map_err(|error| {
                format!(
                    "The trades were saved, but their 1-minute bars could not be brought up to date. {} to finish. {error}",
                    self.again
                )
            })?;
        Ok(report)
    }

    /// Brings the bar file of every month the import read trades for in line
    /// with its tick files, and then the built daily file of each symbol.
    fn refresh_bars(
        &self,
        buffers: &Buffers,
        prepared: &[PreparedPartition],
        state: &mut TickImportProgress,
        progress: &mut dyn FnMut(&TickImportProgress),
    ) -> Result<BarRefreshReport, String> {
        let mut months: BTreeMap<&str, BTreeSet<i64>> = BTreeMap::new();
        for partition in prepared {
            months
                .entry(buffers.symbols[partition.symbol_index].name.as_str())
                .or_default()
                .insert(bar_month_start_us(partition.day_number * MICROS_PER_DAY)?);
        }
        let store = BarStore::new(
            self.database_folder,
            self.connection,
            read_spike_filter(self.connection)?,
        )?;
        let clock = stored_daily_bar_clock(
            self.connection,
            &self.exchange,
            crate::runtime::pc_utc_offset_minutes(),
        )?;
        state.phase = TickImportPhase::BuildingBars;
        state.partitions_done = 0;
        state.partitions_total = months.values().map(|months| months.len() as u64).sum();
        progress(state);
        let mut report = BarRefreshReport::default();
        for (symbol, symbol_months) in &months {
            refresh_symbol_locked(
                &store,
                &self.exchange,
                symbol,
                Some(symbol_months),
                &clock,
                None,
                &mut report,
            )?;
            state.partitions_done += symbol_months.len() as u64;
            progress(state);
        }
        Ok(report)
    }

    fn size_scale_conflict(&self, symbol: &str, stored_scale: u32) -> String {
        let stored_decimals = stored_scale.checked_ilog10().unwrap_or(0);
        format!(
            "{symbol} on {} already has ticks or bars stored with {stored_decimals} size decimals, and this import asks for {}. Use the same size decimals; nothing was imported.",
            self.exchange, self.options.size_decimals
        )
    }

    /// Brings the partition table in line with the day files: the rows of the
    /// days that were just saved, and any row that no longer matches a day this
    /// import read and left as it was. Returns the market time zone when it was
    /// set here.
    fn record_partition_states(
        &self,
        prepared: &[PreparedPartition],
        published: usize,
        set_time_zone: bool,
    ) -> Result<Option<String>, String> {
        let transaction = self
            .connection
            .unchecked_transaction()
            .map_err(|error| error.to_string())?;
        let mut changed_seen = 0usize;
        for partition in prepared {
            let state = &partition.state;
            if partition.staged_file.is_some() {
                changed_seen += 1;
                if changed_seen <= published {
                    upsert_partition_state(&transaction, state)?;
                }
                continue;
            }
            let stored = read_partition_state(
                &transaction,
                &state.exchange,
                &state.symbol,
                &state.store,
                &state.partition,
            )?;
            if stored.as_ref() != Some(state) {
                upsert_partition_state(&transaction, state)?;
            }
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

    /// Merges one day and, when it changed, writes its whole new file to the
    /// staging folder. Nothing in the tick store is written here.
    fn prepare_partition(
        &self,
        buffers: &mut Buffers,
        partition_index: usize,
    ) -> Result<PreparedPartition, String> {
        let symbol_index = buffers.partitions[partition_index].symbol_index;
        let day_number = buffers.partitions[partition_index].day_number;
        let symbol = buffers.symbols[symbol_index].name.clone();
        let mut incoming = buffers.take_rows(partition_index)?;
        // A stable sort: rows at the same time keep their file order.
        incoming.sort_by_key(|record| record.time_us);

        let path = tick_partition_path(self.database_folder, &self.exchange, &symbol, day_number)?;
        let (start_us, end_us) = tick_partition_bounds_us(day_number * MICROS_PER_DAY)?;
        let spec = IntradayPartitionSpec {
            symbol: symbol.clone(),
            exchange: self.exchange.clone(),
            price_scale: TICK_CSV_PRICE_SCALE,
            size_scale: self.size_scale,
            partition_start_us: start_us,
            partition_end_us: end_us,
        };
        let existing = read_tick_partition(&path)?;
        if let Some((header, _)) = &existing {
            if header.spec.size_scale != self.size_scale {
                return Err(self.size_scale_conflict(&symbol, header.spec.size_scale));
            }
            if header.spec != spec {
                return Err(format!(
                    "The tick file {} does not belong where it is stored: it is for {} on {} with price scale {}. Nothing was imported.",
                    path.display(),
                    header.spec.symbol,
                    header.spec.exchange,
                    header.spec.price_scale
                ));
            }
        }
        let existing_records: &[TickRecord] = existing
            .as_ref()
            .map_or(&[], |(_, records)| records.as_slice());
        let (merged, rows_stored) = merge_tick_day(existing_records, &incoming)?;
        let rows_duplicate = incoming.len() as u64 - rows_stored;
        if let (0, Some((header, records))) = (rows_stored, &existing) {
            return Ok(PreparedPartition {
                symbol_index,
                day_number,
                staged_file: None,
                state: PartitionState::of_ticks(header, records)?,
                rows_stored,
                rows_duplicate,
            });
        }
        let bytes = encode_tick_partition(&spec, &merged)?;
        // What is about to be stored is read back through the same checks a
        // later read uses.
        let (header, records) = decode_tick_partition(&bytes)?;
        let state = PartitionState::of_ticks(&header, &records)?;
        buffers.ensure_staging()?;
        let staged_file = buffers.prepared_file(partition_index);
        write_synced_file(&staged_file, &bytes)?;
        Ok(PreparedPartition {
            symbol_index,
            day_number,
            staged_file: Some(staged_file),
            state,
            rows_stored,
            rows_duplicate,
        })
    }

    /// Moves one finished day file from the staging folder into the tick store.
    fn publish_partition(
        &self,
        symbol: &str,
        day_number: i64,
        staged_file: &Path,
    ) -> Result<(), String> {
        let directory =
            tick_partition_directory(self.database_folder, &self.exchange, symbol, day_number)?;
        fs::create_dir_all(&directory)
            .map_err(|error| format!("Cannot create {}: {error}", directory.display()))?;
        let path = tick_partition_path(self.database_folder, &self.exchange, symbol, day_number)?;
        replace_file(staged_file, &path)
    }
}

/// Imports one tick CSV file into the tick store of a database.
///
/// - `connection` is the database's SQLite connection; `database_folder` is
///   the folder that holds its price files.
/// - Setting `cancel` stops the import while it reads or prepares. The tick
///   store is then unchanged and the report says `cancelled`.
/// - An error means that nothing was imported, except where the message says
///   how many day files were saved. Every stored day file is always whole.
pub fn import_tick_csv(
    database_folder: &Path,
    connection: &Connection,
    request: &TickImportRequest,
    cancel: &AtomicBool,
    progress: &mut dyn FnMut(&TickImportProgress),
) -> Result<TickImportReport, String> {
    import_tick_csv_with_limits(
        database_folder,
        connection,
        request,
        cancel,
        progress,
        &TickImportLimits::default(),
    )
}

pub(crate) fn import_tick_csv_with_limits(
    database_folder: &Path,
    connection: &Connection,
    request: &TickImportRequest,
    cancel: &AtomicBool,
    progress: &mut dyn FnMut(&TickImportProgress),
    limits: &TickImportLimits,
) -> Result<TickImportReport, String> {
    let exchange = normalize_name(&request.exchange);
    validate_exchange(&exchange)?;
    let options = validate_options(&request.options)?;
    let size_scale = decimal_scale(options.size_decimals)?;
    let run = ImportRun {
        database_folder,
        connection,
        exchange,
        options,
        size_scale,
        cancel,
        limits,
        again: "Import the file again",
    };
    with_import_lock(
        database_folder,
        PriceStoreOperationKind::IntradayImport,
        || run.run(&request.csv_path, progress),
    )
}

/// Runs one import with the price-store operation lock held and an empty
/// staging folder, and leaves neither behind.
fn with_import_lock<T>(
    database_folder: &Path,
    kind: PriceStoreOperationKind,
    work: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    let _permit = try_acquire_price_store_operation(kind).map_err(|reason| {
        format!(
            "{reason}: prices are being saved by another download or import. Try again when it finishes."
        )
    })?;
    // Files a stopped import left behind are removed before anything is read.
    clear_import_staging(database_folder)?;
    let result = work();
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

/// Takes the next trade of a join.
pub(crate) type PushTick<'a> = dyn FnMut(ParsedTick) -> Result<(), String> + 'a;

/// The live trades of one exchange name that are to join the tick store.
pub(crate) struct LiveTickJoin<'a> {
    pub exchange: &'a str,
    /// The feed's time zone. It sets the market time zone of a database that
    /// has none, as an import does.
    pub utc_offset_minutes: i16,
    pub size_decimals: u32,
}

/// Joins trades of the live tick log with the tick store, by the same three
/// steps, the same rule for equal trades and the same bars as an import.
/// `read` gives every trade of one delivery in the order it arrived, so the
/// day files are the ones an import of those rows would have written.
///
/// The caller must not hold the price-store operation lock.
pub(crate) fn join_live_ticks(
    database_folder: &Path,
    connection: &Connection,
    join: &LiveTickJoin<'_>,
    limits: &TickImportLimits,
    read: &mut dyn FnMut(&mut PushTick<'_>) -> Result<(), String>,
) -> Result<TickImportReport, String> {
    let options = validate_options(&TickCsvOptions {
        symbol: None,
        file_utc_offset_minutes: join.utc_offset_minutes,
        size_decimals: join.size_decimals,
    })?;
    let run = ImportRun {
        database_folder,
        connection,
        exchange: join.exchange.to_string(),
        size_scale: decimal_scale(options.size_decimals)?,
        options,
        // Every trade is safe in the live log, so a join runs to its end.
        cancel: &AtomicBool::new(false),
        limits,
        again: "The live log keeps every trade: save it again",
    };
    with_import_lock(
        database_folder,
        PriceStoreOperationKind::IntradayLiveJoin,
        || {
            let mut report = empty_report(&run.exchange);
            let mut buffers = Buffers::new(database_folder)?;
            read(&mut |tick| {
                report.rows_read += 1;
                buffers.push(tick, limits)
            })?;
            let state = TickImportProgress {
                phase: TickImportPhase::Reading,
                rows_read: report.rows_read,
                bytes_read: 0,
                bytes_total: 0,
                partitions_done: 0,
                partitions_total: 0,
            };
            run.store(buffers, report, state, &mut |_| {})
        },
    )
}

#[cfg(test)]
#[path = "intraday_tick_import_tests.rs"]
mod tests;
