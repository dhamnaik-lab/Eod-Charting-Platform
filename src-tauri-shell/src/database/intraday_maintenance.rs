// What the owner does to stored intraday data outside an import (IEOD-01,
// the gaps found by the design review of 19 December 2026).
//
// Design: docs/plans/2026-12-18_IST_INTRADAY_TICK_TO_EOD_DESIGN.md, decisions
// D3 and D4, sections 4.7 and 7.
//
// - The spike filter is one setting of the database. Storing another setting
//   builds the 1-minute bars again from ticks; no tick file changes.
// - A rebuild brings every 1-minute bar file and every built daily file in
//   line with the ticks and the settings, for a chart that reported a stale
//   month.
// - Deleting removes the intraday data of one symbol: its tick files, its
//   1-minute bar files, the 1-second and daily bars of a broker, its built daily
//   file, their rows in
//   `intraday_partition_state` and its price step. The daily files in
//   `eod_data/` and `eod_adjusted/` are never touched.
// - Nothing here names a market: an exchange name is only a label.

use std::fs;
use std::io::ErrorKind;
use std::path::Path;
use std::sync::atomic::AtomicBool;

use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

use super::broker_daily::{broker_daily_path, delete_broker_history, BROKER_DAILY_DIR};
use super::broker_seconds::delete_second_files;
use super::intraday_bar_build::{
    SpikeFilter, SPIKE_FILTER_DEFAULT_BASIS_POINTS, SPIKE_FILTER_MAX_BASIS_POINTS,
};
use super::intraday_bar_refresh::{
    read_spike_filter, refresh_intraday_bars_with_stored_settings, write_spike_filter,
    BarRefreshReport, INTRADAY_SPIKE_FILTER_KEY,
};
use super::intraday_bar_store::{
    bar_file_months, bar_partition_name, bar_partition_path, bar_symbol_directory,
    INTRADAY_BARS_DIR,
};
use super::intraday_daily_build::{
    daily_built_directory, daily_built_path, INTRADAY_DAILY_BUILT_DIR,
};
use super::intraday_history::tick_file_days;
use super::intraday_partial_minutes::delete_partial_minutes;
use super::intraday_range::{read_price_step, write_price_step};
use super::intraday_store::{
    ensure_partition_state_table, tick_partition_directory, tick_partition_names,
    tick_partition_path, INTRADAY_ROOT_DIR, INTRADAY_TICKS_DIR,
};
use super::intraday_tick_csv::{normalize_name, validate_exchange, validate_symbol};
use super::live_feed_command;
use super::live_tick_join::{delete_gaps, symbol_waits_in_log};
use super::price_store_operation_lock::{
    try_acquire_price_store_operation, PriceStoreOperationKind,
};
use super::settings::read_setting_value;
use super::storage_paths;

/// The version of the requests in this file.
pub const INTRADAY_MAINTENANCE_VERSION: u32 = 1;

fn check_version(version: u32) -> Result<(), String> {
    if version == INTRADAY_MAINTENANCE_VERSION {
        Ok(())
    } else {
        Err("Unsupported intraday maintenance version.".to_string())
    }
}

/// A request that names nothing but its version.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct IntradayMaintenanceInput {
    pub version: u32,
}

/// The spike filter of the database as the settings dialog shows it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IntradaySpikeFilterResult {
    pub version: u32,
    /// `off`, or the threshold in basis points like `100bp` (1%).
    pub setting: String,
    /// False while the database has no setting stored and uses the default.
    pub stored: bool,
    pub default_setting: String,
    pub max_basis_points: u32,
}

/// Reads the spike filter. Nothing is written.
pub fn get_intraday_spike_filter(
    connection: &Connection,
    input: &IntradayMaintenanceInput,
) -> Result<IntradaySpikeFilterResult, String> {
    check_version(input.version)?;
    let stored = read_setting_value(connection, INTRADAY_SPIKE_FILTER_KEY)?.is_some();
    Ok(IntradaySpikeFilterResult {
        version: INTRADAY_MAINTENANCE_VERSION,
        setting: read_spike_filter(connection)?.to_text(),
        stored,
        default_setting: SpikeFilter::BasisPoints(SPIKE_FILTER_DEFAULT_BASIS_POINTS).to_text(),
        max_basis_points: SPIKE_FILTER_MAX_BASIS_POINTS,
    })
}

/// What a rebuild of the 1-minute bars did.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IntradayBarRebuildResult {
    pub version: u32,
    /// The spike filter the bars are built with now.
    pub setting: String,
    pub symbols: u64,
    pub bar_files_checked: u64,
    pub bar_files_rebuilt: u64,
    pub bars_built: u64,
    pub trades_left_out: u64,
    pub daily_files_built: u64,
    pub daily_files_removed: u64,
    /// Why the bars could not be brought in line now. A stored setting stays
    /// stored all the same; the next import or rebuild brings them in line.
    pub pending: Option<String>,
}

fn rebuild_result(
    connection: &Connection,
    refreshed: Result<BarRefreshReport, String>,
) -> Result<IntradayBarRebuildResult, String> {
    let (report, pending) = match refreshed {
        Ok(report) => (report, None),
        Err(reason) => (BarRefreshReport::default(), Some(reason)),
    };
    Ok(IntradayBarRebuildResult {
        version: INTRADAY_MAINTENANCE_VERSION,
        setting: read_spike_filter(connection)?.to_text(),
        symbols: report.symbols,
        bar_files_checked: report.bar_files_checked,
        bar_files_rebuilt: report.bar_files_rebuilt,
        bars_built: report.bars_built,
        trades_left_out: report.trades_left_out,
        daily_files_built: report.daily_files_built,
        daily_files_removed: report.daily_files_removed,
        pending,
    })
}

/// Brings every 1-minute bar file and every built daily file of the database
/// in line with its ticks, the spike filter and the Intraday settings. A file
/// that is already in line is left as it is. No tick file changes.
///
/// The caller must not hold the price-store operation lock.
pub fn rebuild_intraday_bars(
    database_folder: &Path,
    connection: &Connection,
    input: &IntradayMaintenanceInput,
    pc_utc_offset_minutes: i16,
) -> Result<IntradayBarRebuildResult, String> {
    check_version(input.version)?;
    let refreshed = refresh_intraday_bars_with_stored_settings(
        database_folder,
        connection,
        pc_utc_offset_minutes,
        &AtomicBool::new(false),
    );
    rebuild_result(connection, refreshed)
}

/// The spike filter the settings dialog stores.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SaveIntradaySpikeFilterInput {
    pub version: u32,
    /// `off`, or the threshold in basis points like `100bp`.
    pub setting: String,
}

/// Stores the spike filter and builds the 1-minute bars again where they
/// were built with another setting. The tick store keeps every trade.
///
/// The caller must not hold the price-store operation lock.
pub fn save_intraday_spike_filter(
    database_folder: &Path,
    connection: &Connection,
    input: &SaveIntradaySpikeFilterInput,
    pc_utc_offset_minutes: i16,
) -> Result<IntradayBarRebuildResult, String> {
    check_version(input.version)?;
    let filter = SpikeFilter::parse(input.setting.trim())?;
    write_spike_filter(connection, filter)?;
    let refreshed = refresh_intraday_bars_with_stored_settings(
        database_folder,
        connection,
        pc_utc_offset_minutes,
        &AtomicBool::new(false),
    );
    rebuild_result(connection, refreshed)
}

/// Whose intraday data is asked about.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct IntradayStoredDataInput {
    pub version: u32,
    pub exchange: String,
    pub symbol: String,
}

/// What intraday data one symbol has stored.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IntradayStoredData {
    pub version: u32,
    /// The names as stored, in capitals.
    pub exchange: String,
    pub symbol: String,
    /// Tick files: one per UTC day.
    pub tick_days: u64,
    /// The first and the last UTC day with ticks, as `YYYYMMDD`.
    pub first_tick_day: Option<String>,
    pub last_tick_day: Option<String>,
    /// 1-minute bar files: one per UTC month.
    pub bar_months: u64,
    /// The first and the last UTC month with bars, as `YYYYMM`.
    pub first_bar_month: Option<String>,
    pub last_bar_month: Option<String>,
    /// Whether a daily file was built from the symbol's intraday data.
    pub has_built_daily_file: bool,
    pub has_price_step: bool,
}

fn checked_names(version: u32, exchange: &str, symbol: &str) -> Result<(String, String), String> {
    check_version(version)?;
    let (exchange, symbol) = (normalize_name(exchange), normalize_name(symbol));
    validate_exchange(&exchange)?;
    validate_symbol(&symbol)?;
    Ok((exchange, symbol))
}

fn stored_data(
    database_folder: &Path,
    connection: &Connection,
    exchange: &str,
    symbol: &str,
) -> Result<IntradayStoredData, String> {
    let tick_days = tick_file_days(database_folder, exchange, symbol)?;
    let bar_months = bar_file_months(database_folder, exchange, symbol)?;
    let day_name = |day_number: Option<&i64>| -> Result<Option<String>, String> {
        day_number
            .map(|&day_number| tick_partition_names(day_number).map(|(_, name)| name))
            .transpose()
    };
    let month_name = |month_start_us: Option<&i64>| -> Result<Option<String>, String> {
        month_start_us
            .map(|&month_start_us| bar_partition_name(month_start_us))
            .transpose()
    };
    Ok(IntradayStoredData {
        version: INTRADAY_MAINTENANCE_VERSION,
        exchange: exchange.to_string(),
        symbol: symbol.to_string(),
        tick_days: tick_days.len() as u64,
        first_tick_day: day_name(tick_days.first())?,
        last_tick_day: day_name(tick_days.last())?,
        bar_months: bar_months.len() as u64,
        first_bar_month: month_name(bar_months.first())?,
        last_bar_month: month_name(bar_months.last())?,
        has_built_daily_file: daily_built_path(database_folder, exchange, symbol)?.is_file(),
        has_price_step: read_setting_price_step(connection, exchange, symbol),
    })
}

/// Whether a price step is stored. A step that cannot be read still counts:
/// a delete removes it too.
fn read_setting_price_step(connection: &Connection, exchange: &str, symbol: &str) -> bool {
    !matches!(read_price_step(connection, exchange, symbol), Ok(None))
}

/// Reads what intraday data one symbol has stored. Nothing is written.
pub fn read_intraday_stored_data(
    database_folder: &Path,
    connection: &Connection,
    input: &IntradayStoredDataInput,
) -> Result<IntradayStoredData, String> {
    let (exchange, symbol) = checked_names(input.version, &input.exchange, &input.symbol)?;
    stored_data(database_folder, connection, &exchange, &symbol)
}

/// Whose intraday data is deleted. `confirm_symbol` is the symbol typed again
/// by the user: a delete cannot be undone.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DeleteIntradayDataInput {
    pub version: u32,
    pub exchange: String,
    pub symbol: String,
    pub confirm_symbol: String,
}

/// What a delete removed.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteIntradayDataResult {
    pub version: u32,
    pub exchange: String,
    pub symbol: String,
    pub tick_files_removed: u64,
    pub bar_files_removed: u64,
    pub built_daily_file_removed: bool,
    pub price_step_removed: bool,
}

/// Removes a file. `false` when it was not there.
fn remove_file(path: &Path) -> Result<bool, String> {
    match fs::remove_file(path) {
        Ok(()) => Ok(true),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(false),
        Err(error) => Err(format!("Cannot delete {}: {error}", path.display())),
    }
}

/// Removes a folder when it is empty. A folder that still holds something,
/// such as a file this app did not write, stays.
fn remove_empty_directory(path: &Path) {
    let _ = fs::remove_dir(path);
}

/// Combined live-feed guard for intraday quote mutations.
/// Fails closed with `LIVE_FEED_ACTIVE: ...` if either an in-memory live feed
/// session is active OR unjoined live tick log files exist for `(exchange, symbol)`.
pub(crate) fn ensure_no_active_live_feed(
    database_folder: &Path,
    exchange: &str,
    symbol: &str,
) -> Result<(), String> {
    if live_feed_command::is_running() {
        return Err(
            "LIVE_FEED_ACTIVE: A live feed session is running. Stop the feed before editing intraday data."
                .to_string(),
        );
    }
    if symbol_waits_in_log(database_folder, exchange, symbol)? {
        return Err(format!(
            "LIVE_FEED_ACTIVE: Unsaved live ticks are waiting in the log for {exchange}:{symbol}. Save waiting ticks before editing intraday data."
        ));
    }
    Ok(())
}

/// Non-failing variant of `ensure_no_active_live_feed` for read responses.
pub(crate) fn live_feed_block_reason(
    database_folder: &Path,
    exchange: &str,
    symbol: &str,
) -> Result<Option<String>, String> {
    match ensure_no_active_live_feed(database_folder, exchange, symbol) {
        Ok(()) => Ok(None),
        Err(message) if message.starts_with("LIVE_FEED_ACTIVE:") => Ok(Some(message)),
        Err(error) => Err(error),
    }
}

/// Deletes the intraday data of one symbol: its tick files, its 1-minute bar
/// files, its built daily file, their rows in `intraday_partition_state` and
/// its price step. Only files this app wrote are removed, one by one, and the
/// rows last: a delete that was interrupted is finished by running it again.
/// The daily files in `eod_data/` and `eod_adjusted/` are not touched.
///
/// The caller must not hold the price-store operation lock.
pub fn delete_intraday_data(
    database_folder: &Path,
    connection: &Connection,
    input: &DeleteIntradayDataInput,
) -> Result<DeleteIntradayDataResult, String> {
    let (exchange, symbol) = checked_names(input.version, &input.exchange, &input.symbol)?;
    if normalize_name(&input.confirm_symbol) != symbol {
        return Err(format!(
            "Type {symbol} to delete its intraday data. Nothing was deleted."
        ));
    }
    let _permit = try_acquire_price_store_operation(PriceStoreOperationKind::IntradayDataDeletion)
        .map_err(|reason| {
            format!(
                "{reason}: prices are being saved by another download or import. Try again when it finishes."
            )
        })?;

    // Its waiting trades would bring the symbol back.
    if symbol_waits_in_log(database_folder, &exchange, &symbol)? {
        return Err(format!(
            "The live log still holds ticks of {symbol} on {exchange}, or a feed with it is running. Stop the feed and save the waiting ticks first. Nothing was deleted."
        ));
    }

    let mut tick_files_removed = 0;
    for day_number in tick_file_days(database_folder, &exchange, &symbol)? {
        let path = tick_partition_path(database_folder, &exchange, &symbol, day_number)?;
        if remove_file(&path)? {
            tick_files_removed += 1;
        }
        remove_empty_directory(&tick_partition_directory(
            database_folder,
            &exchange,
            &symbol,
            day_number,
        )?);
    }
    let mut bar_files_removed = 0;
    for month_start_us in bar_file_months(database_folder, &exchange, &symbol)? {
        let path = bar_partition_path(database_folder, &exchange, &symbol, month_start_us)?;
        if remove_file(&path)? {
            bar_files_removed += 1;
        }
    }
    let second_files_removed = delete_second_files(database_folder, &exchange, &symbol)?;
    let built_daily_file_removed =
        remove_file(&daily_built_path(database_folder, &exchange, &symbol)?)?;
    remove_file(&broker_daily_path(database_folder, &exchange, &symbol)?)?;

    // The folders of the symbol, then of the exchange name, then the intraday
    // root, each only when nothing is left in it.
    let root = [INTRADAY_ROOT_DIR];
    let ticks = [INTRADAY_ROOT_DIR, INTRADAY_TICKS_DIR, exchange.as_str()];
    let bars = [INTRADAY_ROOT_DIR, INTRADAY_BARS_DIR, exchange.as_str()];
    remove_empty_directory(&storage_paths::directory(
        database_folder,
        &[
            INTRADAY_ROOT_DIR,
            INTRADAY_TICKS_DIR,
            exchange.as_str(),
            symbol.as_str(),
        ],
    )?);
    remove_empty_directory(&bar_symbol_directory(database_folder, &exchange, &symbol)?);
    remove_empty_directory(&storage_paths::directory(database_folder, &ticks)?);
    remove_empty_directory(&storage_paths::directory(database_folder, &bars)?);
    remove_empty_directory(&daily_built_directory(database_folder, &exchange)?);
    let broker_days = [INTRADAY_ROOT_DIR, BROKER_DAILY_DIR, exchange.as_str()];
    remove_empty_directory(&storage_paths::directory(database_folder, &broker_days)?);
    for store in [
        INTRADAY_TICKS_DIR,
        INTRADAY_BARS_DIR,
        INTRADAY_DAILY_BUILT_DIR,
        BROKER_DAILY_DIR,
    ] {
        remove_empty_directory(&storage_paths::directory(
            database_folder,
            &[INTRADAY_ROOT_DIR, store],
        )?);
    }
    remove_empty_directory(&storage_paths::directory(database_folder, &root)?);

    ensure_partition_state_table(connection)?;
    connection
        .execute(
            "DELETE FROM intraday_partition_state WHERE exchange = ? AND symbol = ?",
            params![exchange, symbol],
        )
        .map_err(|error| format!("Cannot update the intraday partition table: {error}"))?;
    delete_gaps(connection, &exchange, &symbol)?;
    delete_partial_minutes(connection, &exchange, &symbol)?;
    // A broker that is connected later gives its past prices again.
    delete_broker_history(connection, &exchange, &symbol)?;
    let price_step_removed = read_setting_price_step(connection, &exchange, &symbol);
    write_price_step(connection, &exchange, &symbol, None)?;

    crate::runtime::log_data_path_event(
        "INFO",
        &format!(
            "intraday-data-deleted exchange={exchange} symbol={symbol} tick_files={tick_files_removed} bar_files={bar_files_removed} second_files={second_files_removed}"
        ),
    );
    Ok(DeleteIntradayDataResult {
        version: INTRADAY_MAINTENANCE_VERSION,
        exchange,
        symbol,
        tick_files_removed,
        bar_files_removed,
        built_daily_file_removed,
        price_step_removed,
    })
}

#[cfg(test)]
#[path = "intraday_maintenance_tests.rs"]
mod tests;
