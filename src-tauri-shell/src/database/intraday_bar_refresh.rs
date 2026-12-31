// Keeping 1-minute bar files and built daily files in line with what they are
// built from (IEOD-01, phase I4).
//
// Design: docs/plans/2026-12-18_IST_INTRADAY_TICK_TO_EOD_DESIGN.md, sections 4.1, 4.7 and 7.
//
// - A bar file of one symbol and one UTC month holds the bars built from that
//   month's tick files and the imported bars of the minutes that have no bar
//   built from ticks. Where both exist, the bar built from ticks is used,
//   except for a minute that the live feed saw only a part of
//   (`intraday_partial_minutes`): there the imported bar is used.
// - The bars built from ticks are built again when the month's tick files or
//   the spike filter setting are no longer the ones the file was built with.
//   Imported bars are kept as they are.
// - One bar file is prepared whole in the staging folder and then moved into
//   place, so a stored bar file is always whole. Its row in
//   `intraday_partition_state` is written after the move; a row that does not
//   match its file only means that the file is checked and built again.
// - The functions that end in `_locked` and the `BarStore` type expect the
//   caller to hold the price-store operation lock.
// - No market is named here.

use std::cell::Cell;
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

use rusqlite::Connection;

use super::intraday_bar_build::{build_minute_bars, SpikeFilter};
use super::intraday_bar_store::{
    bar_partition_name, bar_partition_path, bar_partition_state, bar_symbol_directory,
    delete_partition_state, intraday_symbols, read_bar_partition, read_partition_header,
    read_sourced_partition_state, symbol_months, tick_fingerprint, tick_headers_of_month,
    upsert_sourced_partition_state, SourcedPartitionState, INTRADAY_BARS_DIR, PARTITION_STORE_BARS,
};
use super::intraday_daily_build::{refresh_daily_file, DailyBarClock, DailyFileOutcome};
use super::intraday_format::{
    bar_partition_bounds_us, decode_bar_partition, encode_bar_partition, BarRecord, IntradayHeader,
    IntradayPartitionSpec, BAR_FLAG_BUILT_FROM_TICKS, BAR_FLAG_IMPORTED, BAR_FLAG_MANUAL,
};
use super::intraday_partial_minutes::partial_minutes;
use super::intraday_settings_store::stored_daily_bar_clock;
use super::intraday_store::{
    clear_import_staging, ensure_partition_state_table, import_staging_directory,
    read_tick_partition, replace_file, tick_partition_path, write_synced_file, INTRADAY_ROOT_DIR,
};
use super::price_store_operation_lock::{
    try_acquire_price_store_operation, PriceStoreOperationKind,
};
use super::settings::{read_setting_value, write_setting_value};

/// The settings key of the database's spike filter, stored as `off` or as a
/// threshold like `100bp`.
pub const INTRADAY_SPIKE_FILTER_KEY: &str = "intraday.spikeFilter.v1";

/// The spike filter of a database. A database that has none stored uses 1%.
pub fn read_spike_filter(connection: &Connection) -> Result<SpikeFilter, String> {
    match read_setting_value(connection, INTRADAY_SPIKE_FILTER_KEY)? {
        Some(text) => SpikeFilter::parse(&text),
        None => Ok(SpikeFilter::default()),
    }
}

/// Stores the spike filter. Bar files built with another setting are built
/// again the next time they are refreshed.
pub fn write_spike_filter(connection: &Connection, filter: SpikeFilter) -> Result<(), String> {
    write_setting_value(connection, INTRADAY_SPIKE_FILTER_KEY, &filter.to_text())
}

/// What happens when an imported bar differs from the imported bar that is
/// already stored for the same minute.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SameTimePolicy {
    /// The new bar replaces the stored one.
    Replace,
    /// The stored bar is kept.
    Skip,
}

/// Imported bars of one symbol and one month that are to be stored.
pub(crate) struct IncomingBars<'a> {
    /// In time order, one bar per minute, each flagged as imported.
    pub bars: &'a [BarRecord],
    pub size_scale: u32,
    pub price_scale: u32,
    pub policy: SameTimePolicy,
}

/// What preparing one bar file found and did.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct BarPartitionCounts {
    /// The bars built from ticks were built again.
    pub rebuilt_from_ticks: bool,
    /// Bars built from ticks, when they were built again.
    pub bars_built: u64,
    /// Trades the spike filter left out, when the bars were built again.
    pub trades_left_out: u64,
    /// Minutes whose every trade was left out, when the bars were built again.
    pub minutes_without_bar: u64,
    /// Stored imported bars that gave way to a bar built from ticks.
    pub imported_bars_replaced_by_ticks: u64,
    /// Imported rows stored as new bars.
    pub rows_stored: u64,
    /// Imported rows equal to the stored imported bar of their minute.
    pub rows_duplicate: u64,
    /// Imported rows that replaced a different stored imported bar.
    pub rows_replaced: u64,
    /// Imported rows left out because a different imported bar is stored.
    pub rows_skipped: u64,
    /// Imported rows left out because their minute has a bar built from ticks.
    pub rows_covered_by_ticks: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum BarFileChange {
    /// The stored file is already right, or there is none and none is needed.
    Keep,
    /// The finished file waits in the staging folder.
    Write(PathBuf),
    /// The month has no bar left; its file goes.
    Remove,
}

pub(crate) struct PreparedBarPartition {
    pub exchange: String,
    pub symbol: String,
    pub month_start_us: i64,
    pub change: BarFileChange,
    /// The row the partition has once its file is published. `None`: no row.
    pub state: Option<SourcedPartitionState>,
    /// The stored row is not `state` yet.
    pub state_differs: bool,
    pub counts: BarPartitionCounts,
}

/// The bar store of one database, with the spike filter in force.
pub(crate) struct BarStore<'a> {
    pub database_folder: &'a Path,
    pub connection: &'a Connection,
    pub filter: SpikeFilter,
    staging: PathBuf,
    staged_files: Cell<u64>,
}

fn same_header_as_row(header: &IntradayHeader, stored: &SourcedPartitionState) -> bool {
    stored.state.record_count == header.record_count
        && stored.state.crc32 == header.records_crc32
        && stored.state.price_scale == header.spec.price_scale
        && stored.state.size_scale == header.spec.size_scale
}

impl<'a> BarStore<'a> {
    pub fn new(
        database_folder: &'a Path,
        connection: &'a Connection,
        filter: SpikeFilter,
    ) -> Result<BarStore<'a>, String> {
        Ok(BarStore {
            database_folder,
            connection,
            filter,
            staging: import_staging_directory(database_folder)?,
            staged_files: Cell::new(0),
        })
    }

    /// A new file name in the staging folder. The folder is created.
    pub(super) fn staged_file(&self, extension: &str) -> Result<PathBuf, String> {
        fs::create_dir_all(&self.staging).map_err(|error| {
            format!(
                "Cannot create the import staging folder {}: {error}",
                self.staging.display()
            )
        })?;
        let number = self.staged_files.get();
        self.staged_files.set(number + 1);
        Ok(self.staging.join(format!("bars_{number}.{extension}")))
    }

    fn scale_conflict(&self, exchange: &str, symbol: &str) -> String {
        format!(
            "{symbol} on {exchange} already has ticks or bars stored with other size decimals. Use the same size decimals; nothing was imported."
        )
    }

    /// Works out what one bar file must hold and, when that differs from the
    /// stored file, writes the whole new file to the staging folder. Nothing in
    /// the bar store is written here.
    pub fn prepare(
        &self,
        exchange: &str,
        symbol: &str,
        month_start_us: i64,
        incoming: Option<&IncomingBars<'_>>,
    ) -> Result<PreparedBarPartition, String> {
        self.prepare_with_options(exchange, symbol, month_start_us, incoming, false)
    }

    /// Works out what one bar file must hold and, when that differs from the
    /// stored file, writes the whole new file to the staging folder. Nothing in
    /// the bar store is written here.
    ///
    /// When `overwrite_manual_bars` is `false`, existing records flagged with
    /// `BAR_FLAG_MANUAL` are preserved across tick-to-1m rebuilds and imports.
    pub fn prepare_with_options(
        &self,
        exchange: &str,
        symbol: &str,
        month_start_us: i64,
        incoming: Option<&IncomingBars<'_>>,
        overwrite_manual_bars: bool,
    ) -> Result<PreparedBarPartition, String> {
        let (start_us, end_us) = bar_partition_bounds_us(month_start_us)?;
        let partition = bar_partition_name(month_start_us)?;
        let path = bar_partition_path(self.database_folder, exchange, symbol, month_start_us)?;
        let tick_headers =
            tick_headers_of_month(self.database_folder, exchange, symbol, month_start_us)?;
        let fingerprint = tick_fingerprint(&tick_headers)?;
        let filter_text = (!tick_headers.is_empty()).then(|| self.filter.to_text());
        let stored = read_sourced_partition_state(
            self.connection,
            exchange,
            symbol,
            PARTITION_STORE_BARS,
            &partition,
        )?;
        let mut prepared = PreparedBarPartition {
            exchange: exchange.to_string(),
            symbol: symbol.to_string(),
            month_start_us,
            change: BarFileChange::Keep,
            state: None,
            state_differs: false,
            counts: BarPartitionCounts::default(),
        };
        let belongs = |header: &IntradayHeader| {
            header.spec.symbol == symbol
                && header.spec.exchange == exchange
                && header.spec.partition_start_us == start_us
                && header.spec.partition_end_us == end_us
        };
        let built_is_current = |header: &IntradayHeader| {
            stored.as_ref().is_some_and(|stored| {
                same_header_as_row(header, stored)
                    && stored.source_fingerprint.as_deref() == Some(fingerprint.as_str())
                    && stored.spike_filter == filter_text
            })
        };

        // The quick way out: nothing comes in and the header says that the
        // file is the one the row describes, built from today's ticks.
        if incoming.is_none() && !overwrite_manual_bars {
            match read_partition_header(&path)? {
                Some(header) if belongs(&header) && built_is_current(&header) => {
                    prepared.state = stored;
                    return Ok(prepared);
                }
                None if tick_headers.is_empty() => {
                    prepared.state_differs = stored.is_some();
                    return Ok(prepared);
                }
                _ => {}
            }
        }

        let existing = read_bar_partition(&path)?;
        if let Some((header, _)) = &existing {
            if !belongs(header) {
                return Err(format!(
                    "The bar file {} does not belong where it is stored: it is for {} on {}. Nothing was changed.",
                    path.display(),
                    header.spec.symbol,
                    header.spec.exchange
                ));
            }
        }

        // One symbol keeps one price scale and one size scale.
        let mut scales: Option<(u32, u32)> = None;
        let candidates = tick_headers
            .iter()
            .map(|(_, header)| (header.spec.price_scale, header.spec.size_scale))
            .chain(
                existing
                    .iter()
                    .map(|(header, _)| (header.spec.price_scale, header.spec.size_scale)),
            )
            .chain(
                incoming
                    .iter()
                    .map(|incoming| (incoming.price_scale, incoming.size_scale)),
            );
        for candidate in candidates {
            if *scales.get_or_insert(candidate) != candidate {
                return Err(self.scale_conflict(exchange, symbol));
            }
        }

        // The bars built from ticks: those of the stored file when it was
        // built from today's ticks with today's filter, or built again.
        let mut bars: BTreeMap<i64, BarRecord> = BTreeMap::new();
        let existing_bars: &[BarRecord] = existing
            .as_ref()
            .map_or(&[], |(_, records)| records.as_slice());
        let mut built: Vec<BarRecord> = Vec::new();
        let existing_has_manual = existing_bars
            .iter()
            .any(|bar| bar.flags & BAR_FLAG_MANUAL != 0);
        let can_reuse_built = !(overwrite_manual_bars && existing_has_manual)
            && existing
                .as_ref()
                .is_some_and(|(header, _)| built_is_current(header));
        if can_reuse_built {
            built.extend(existing_bars.iter().filter(|bar| {
                bar.flags & BAR_FLAG_BUILT_FROM_TICKS != 0 && bar.flags & BAR_FLAG_MANUAL == 0
            }));
        } else if !tick_headers.is_empty() {
            prepared.counts.rebuilt_from_ticks = true;
            for (day_number, header) in &tick_headers {
                let tick_path =
                    tick_partition_path(self.database_folder, exchange, symbol, *day_number)?;
                let (read_header, ticks) = read_tick_partition(&tick_path)?
                    .ok_or_else(|| format!("The tick file {} is gone.", tick_path.display()))?;
                if read_header != *header {
                    return Err(format!(
                        "The tick file {} changed while its bars were being built.",
                        tick_path.display()
                    ));
                }
                let day = build_minute_bars(&ticks, self.filter)?;
                prepared.counts.trades_left_out += day.trades_left_out;
                prepared.counts.minutes_without_bar += day.minutes_without_bar;
                built.extend(day.bars);
            }
            prepared.counts.bars_built = built.len() as u64;
        }

        // A bar from a part of the ticks gives way to an imported one.
        let partial = if built.is_empty() {
            BTreeSet::new()
        } else {
            partial_minutes(self.connection, exchange, symbol, start_us, end_us)?
        };
        if !partial.is_empty() {
            let imported: BTreeSet<i64> = existing_bars
                .iter()
                .filter(|bar| bar.flags & BAR_FLAG_IMPORTED != 0)
                .chain(incoming.iter().flat_map(|incoming| incoming.bars))
                .map(|bar| bar.start_us)
                .filter(|minute| partial.contains(minute))
                .collect();
            built.retain(|bar| !imported.contains(&bar.start_us));
        }

        // The imported bars: the stored ones, then the incoming ones.
        for bar in existing_bars
            .iter()
            .filter(|bar| bar.flags & BAR_FLAG_IMPORTED != 0 && bar.flags & BAR_FLAG_MANUAL == 0)
        {
            bars.insert(bar.start_us, *bar);
        }
        if let Some(incoming) = incoming {
            let built_minutes: BTreeSet<i64> = built.iter().map(|bar| bar.start_us).collect();
            for bar in incoming.bars {
                if built_minutes.contains(&bar.start_us) {
                    prepared.counts.rows_covered_by_ticks += 1;
                    continue;
                }
                match bars.get(&bar.start_us) {
                    None => {
                        prepared.counts.rows_stored += 1;
                        bars.insert(bar.start_us, *bar);
                    }
                    Some(stored_bar) if stored_bar == bar => prepared.counts.rows_duplicate += 1,
                    Some(_) => match incoming.policy {
                        SameTimePolicy::Replace => {
                            prepared.counts.rows_replaced += 1;
                            bars.insert(bar.start_us, *bar);
                        }
                        SameTimePolicy::Skip => prepared.counts.rows_skipped += 1,
                    },
                }
            }
        }
        // Where a minute has both, the bar built from ticks is used.
        for bar in built {
            if bars.insert(bar.start_us, bar).is_some() {
                prepared.counts.imported_bars_replaced_by_ticks += 1;
            }
        }
        // Manual edits survive imports and tick-to-1m rebuilds unless
        // explicitly overwritten.
        if !overwrite_manual_bars {
            for bar in existing_bars
                .iter()
                .filter(|bar| bar.flags & BAR_FLAG_MANUAL != 0)
            {
                bars.insert(bar.start_us, *bar);
            }
        }

        let bars: Vec<BarRecord> = bars.into_values().collect();
        let Some((price_scale, size_scale)) = scales.filter(|_| !bars.is_empty()) else {
            if existing.is_some() {
                prepared.change = BarFileChange::Remove;
            }
            prepared.state_differs = stored.is_some();
            return Ok(prepared);
        };
        let spec = IntradayPartitionSpec {
            symbol: symbol.to_string(),
            exchange: exchange.to_string(),
            price_scale,
            size_scale,
            partition_start_us: start_us,
            partition_end_us: end_us,
        };
        let header = match &existing {
            Some((header, records)) if header.spec == spec && *records == bars => header.clone(),
            _ => {
                let bytes = encode_bar_partition(&spec, &bars)?;
                // What is about to be stored is read back through the same
                // checks a later read uses.
                let (header, _) = decode_bar_partition(&bytes)?;
                let staged_file = self.staged_file("ibr")?;
                write_synced_file(&staged_file, &bytes)?;
                prepared.change = BarFileChange::Write(staged_file);
                header
            }
        };
        let state = SourcedPartitionState {
            state: bar_partition_state(&header, &bars)?,
            source_fingerprint: Some(fingerprint),
            spike_filter: filter_text,
        };
        prepared.state_differs = stored.as_ref() != Some(&state);
        prepared.state = Some(state);
        Ok(prepared)
    }

    /// Moves a prepared bar file into the bar store, or removes the file of a
    /// month that has no bar left. The row is not written here.
    pub fn publish(&self, prepared: &PreparedBarPartition) -> Result<(), String> {
        let (exchange, symbol) = (prepared.exchange.as_str(), prepared.symbol.as_str());
        let path = bar_partition_path(
            self.database_folder,
            exchange,
            symbol,
            prepared.month_start_us,
        )?;
        match &prepared.change {
            BarFileChange::Keep => Ok(()),
            BarFileChange::Write(staged_file) => {
                let directory = bar_symbol_directory(self.database_folder, exchange, symbol)?;
                fs::create_dir_all(&directory)
                    .map_err(|error| format!("Cannot create {}: {error}", directory.display()))?;
                replace_file(staged_file, &path)
            }
            BarFileChange::Remove => {
                match fs::remove_file(&path) {
                    Ok(()) => {}
                    Err(error) if error.kind() == ErrorKind::NotFound => {}
                    Err(error) => return Err(format!("Cannot remove {}: {error}", path.display())),
                }
                // Folders that are now empty go too; a folder that still holds
                // something is left alone.
                let bars_root = self
                    .database_folder
                    .join(INTRADAY_ROOT_DIR)
                    .join(INTRADAY_BARS_DIR);
                let _ = fs::remove_dir(bars_root.join(exchange).join(symbol));
                let _ = fs::remove_dir(bars_root.join(exchange));
                let _ = fs::remove_dir(bars_root);
                Ok(())
            }
        }
    }

    /// Brings the row of a published partition in line with its file.
    pub fn record(
        &self,
        connection: &Connection,
        prepared: &PreparedBarPartition,
    ) -> Result<(), String> {
        if !prepared.state_differs {
            return Ok(());
        }
        match &prepared.state {
            Some(state) => upsert_sourced_partition_state(connection, state),
            None => delete_partition_state(
                connection,
                &prepared.exchange,
                &prepared.symbol,
                PARTITION_STORE_BARS,
                &bar_partition_name(prepared.month_start_us)?,
            ),
        }
    }

    /// Checks one bar file against its ticks and the spike filter, and builds
    /// it again when it is not current.
    pub fn refresh_month(
        &self,
        exchange: &str,
        symbol: &str,
        month_start_us: i64,
        report: &mut BarRefreshReport,
    ) -> Result<(), String> {
        self.refresh_month_with_options(exchange, symbol, month_start_us, false, report)
    }

    /// Checks one bar file against its ticks and the spike filter, optionally
    /// discarding existing `BAR_FLAG_MANUAL` overrides.
    pub fn refresh_month_with_options(
        &self,
        exchange: &str,
        symbol: &str,
        month_start_us: i64,
        overwrite_manual_bars: bool,
        report: &mut BarRefreshReport,
    ) -> Result<(), String> {
        let prepared = self.prepare_with_options(
            exchange,
            symbol,
            month_start_us,
            None,
            overwrite_manual_bars,
        )?;
        self.publish(&prepared)?;
        self.record(self.connection, &prepared)?;
        report.add_partition(&prepared);
        Ok(())
    }

    /// Brings one symbol's built daily file in line with its bar files.
    pub fn refresh_daily(
        &self,
        exchange: &str,
        symbol: &str,
        clock: &DailyBarClock,
        report: &mut BarRefreshReport,
    ) -> Result<(), String> {
        let staged_file = self.staged_file("eod")?;
        match refresh_daily_file(
            self.database_folder,
            self.connection,
            &staged_file,
            exchange,
            symbol,
            clock,
        )? {
            DailyFileOutcome::Built { .. } => report.daily_files_built += 1,
            DailyFileOutcome::Removed => report.daily_files_removed += 1,
            DailyFileOutcome::Current | DailyFileOutcome::NotNeeded => {}
        }
        Ok(())
    }
}

/// What a refresh of bar files and built daily files did.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct BarRefreshReport {
    /// True when the refresh was stopped early. Every file it reached is
    /// whole and current; the others are as they were.
    pub cancelled: bool,
    pub symbols: u64,
    pub bar_files_checked: u64,
    /// Bar files whose bars were built again from ticks.
    pub bar_files_rebuilt: u64,
    /// Bar files written, for any reason.
    pub bar_files_written: u64,
    pub bar_files_removed: u64,
    /// Bars built from ticks in the files that were built again.
    pub bars_built: u64,
    /// Trades the spike filter left out of the bars that were built again.
    pub trades_left_out: u64,
    /// Minutes whose every trade was left out. Such a minute has no bar.
    pub minutes_without_bar: u64,
    /// Stored imported bars that gave way to a bar built from ticks.
    pub imported_bars_replaced_by_ticks: u64,
    pub daily_files_built: u64,
    pub daily_files_removed: u64,
}

impl BarRefreshReport {
    pub(crate) fn add_partition(&mut self, prepared: &PreparedBarPartition) {
        let counts = &prepared.counts;
        self.bar_files_checked += 1;
        if counts.rebuilt_from_ticks {
            self.bar_files_rebuilt += 1;
        }
        match prepared.change {
            BarFileChange::Keep => {}
            BarFileChange::Write(_) => self.bar_files_written += 1,
            BarFileChange::Remove => self.bar_files_removed += 1,
        }
        self.bars_built += counts.bars_built;
        self.trades_left_out += counts.trades_left_out;
        self.minutes_without_bar += counts.minutes_without_bar;
        self.imported_bars_replaced_by_ticks += counts.imported_bars_replaced_by_ticks;
    }
}

/// Refreshes the bar files of one symbol for the given months, or for every
/// month it has ticks or bars for, and then its built daily file. The caller
/// holds the price-store operation lock.
pub(crate) fn refresh_symbol_locked(
    store: &BarStore<'_>,
    exchange: &str,
    symbol: &str,
    months: Option<&BTreeSet<i64>>,
    clock: &DailyBarClock,
    cancel: Option<&AtomicBool>,
    report: &mut BarRefreshReport,
) -> Result<(), String> {
    refresh_symbol_months_locked(
        store, exchange, symbol, months, false, clock, cancel, report,
    )
}

/// Refreshes the bar files of one symbol for the given months (or all months)
/// and then its built daily file, with control over whether `BAR_FLAG_MANUAL`
/// bars are preserved or overwritten. The caller holds the price-store
/// operation lock.
pub(crate) fn refresh_symbol_months_locked(
    store: &BarStore<'_>,
    exchange: &str,
    symbol: &str,
    months: Option<&BTreeSet<i64>>,
    overwrite_manual_bars: bool,
    clock: &DailyBarClock,
    cancel: Option<&AtomicBool>,
    report: &mut BarRefreshReport,
) -> Result<(), String> {
    let all_months;
    let months = match months {
        Some(months) => months,
        None => {
            all_months = symbol_months(store.database_folder, exchange, symbol)?;
            &all_months
        }
    };
    report.symbols += 1;
    for &month_start_us in months {
        if cancel.is_some_and(|cancel| cancel.load(Ordering::Relaxed)) {
            report.cancelled = true;
            return Ok(());
        }
        store.refresh_month_with_options(
            exchange,
            symbol,
            month_start_us,
            overwrite_manual_bars,
            report,
        )?;
    }
    store.refresh_daily(exchange, symbol, clock, report)
}

pub(super) fn with_refresh_lock<T>(
    database_folder: &Path,
    connection: &Connection,
    work: impl FnOnce(&BarStore<'_>) -> Result<T, String>,
) -> Result<T, String> {
    let _permit = try_acquire_price_store_operation(PriceStoreOperationKind::IntradayBarRefresh)
        .map_err(|reason| {
            format!(
                "{reason}: prices are being saved by another download or import. Try again when it finishes."
            )
        })?;
    clear_import_staging(database_folder)?;
    let result = (|| {
        ensure_partition_state_table(connection)?;
        let store = BarStore::new(database_folder, connection, read_spike_filter(connection)?)?;
        work(&store)
    })();
    if let Err(error) = clear_import_staging(database_folder) {
        crate::runtime::log_data_path_event(
            "WARN",
            &format!("intraday-import-staging-not-cleared: {error}"),
        );
    }
    let _ = fs::remove_dir(database_folder.join(INTRADAY_ROOT_DIR));
    result
}

/// Brings the 1-minute bars and the built daily file of one symbol in line
/// with its ticks, the spike filter and the day-start settings. A chart calls
/// this before it reads the symbol's bars.
///
/// The caller must not hold the price-store operation lock.
pub fn refresh_intraday_symbol(
    database_folder: &Path,
    connection: &Connection,
    exchange: &str,
    symbol: &str,
    clock: &DailyBarClock,
) -> Result<BarRefreshReport, String> {
    with_refresh_lock(database_folder, connection, |store| {
        let mut report = BarRefreshReport::default();
        refresh_symbol_locked(store, exchange, symbol, None, clock, None, &mut report)?;
        Ok(report)
    })
}

/// Brings every 1-minute bar file and every built daily file of a database in
/// line, for instance after the spike filter or "Daily bars use" changed.
///
/// Setting `cancel` stops the work between two bar files. The caller must not
/// hold the price-store operation lock.
pub fn refresh_intraday_bars(
    database_folder: &Path,
    connection: &Connection,
    clock: &DailyBarClock,
    cancel: &AtomicBool,
) -> Result<BarRefreshReport, String> {
    with_refresh_lock(database_folder, connection, |store| {
        let mut report = BarRefreshReport::default();
        for (exchange, symbol) in intraday_symbols(database_folder)? {
            refresh_symbol_locked(
                store,
                &exchange,
                &symbol,
                None,
                clock,
                Some(cancel),
                &mut report,
            )?;
            if report.cancelled {
                break;
            }
        }
        Ok(report)
    })
}

/// Brings every built daily file of a database in line with the stored
/// Intraday settings, each exchange name with its own clock. Called after the
/// settings change: "Daily bars use", the market time zone and "Daily charts
/// read" decide what a built daily file holds and whether one is kept.
///
/// A file whose settings did not change is left as it is. Setting `cancel`
/// stops the work between two bar files. The caller must not hold the
/// price-store operation lock.
pub fn refresh_intraday_bars_with_stored_settings(
    database_folder: &Path,
    connection: &Connection,
    pc_utc_offset_minutes: i16,
    cancel: &AtomicBool,
) -> Result<BarRefreshReport, String> {
    with_refresh_lock(database_folder, connection, |store| {
        let mut report = BarRefreshReport::default();
        for (exchange, symbol) in intraday_symbols(database_folder)? {
            let clock = stored_daily_bar_clock(connection, &exchange, pc_utc_offset_minutes)?;
            refresh_symbol_locked(
                store,
                &exchange,
                &symbol,
                None,
                &clock,
                Some(cancel),
                &mut report,
            )?;
            if report.cancelled {
                break;
            }
        }
        Ok(report)
    })
}
