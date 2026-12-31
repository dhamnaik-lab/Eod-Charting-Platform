// The 1-second bars that a broker gives of the past, in a store of their own.
//
// Record: docs/changes/2026-12-29_IST_PAST_SECONDS.md.
//
// - Folder layout: <db>/intraday/bars_1s/<EXCHANGE>/<SYMBOL>/<YYYYMMDD>.ibr,
//   one file per UTC day, in the form of the 1-minute bar files.
// - They never go into the tick store, and no 1-minute bar is made from them:
//   the broker has 1-minute bars of its own. Only charts in seconds read them,
//   and only for minutes that the live feed did not see as a whole
//   (`intraday_history_seconds.rs`).
// - A minute is always that of one answer. When it comes again, the newer
//   answer replaces it, and nothing is counted twice.
// - They are kept for ever, on the owner's word of 29 December 2026: a broker has
//   them for some days only, so they could not be loaded again. Only the user
//   deletes them, with the intraday data of a symbol or with the symbol.
// - No market is named here.

use std::collections::BTreeSet;
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use eod_broker_host::AskedPeriod;
use rusqlite::Connection;

use super::broker_daily::{note_asked, BrokerBars, DaysOwner};
use super::broker_minutes::SIZE_SCALE;
use super::intraday_bar_refresh::{with_refresh_lock, BarStore};
use super::intraday_bar_store::{
    child_names, delete_partition_state, find_other_size_scale, BAR_FILE_EXTENSION,
};
use super::intraday_format::{
    days_from_civil, decode_intraday_header, decode_second_partition, encode_second_partition,
    BarRecord, IntradayHeader, IntradayPartitionSpec, MICROS_PER_DAY, MICROS_PER_MINUTE,
};
use super::intraday_store::{
    replace_file, tick_day_number, tick_partition_names, upsert_partition_state, write_synced_file,
    PartitionState, INTRADAY_ROOT_DIR,
};
use super::intraday_tick_csv::TICK_CSV_PRICE_SCALE;
use super::storage_paths;

pub const INTRADAY_SECONDS_DIR: &str = "bars_1s";
/// The `store` value of these files in `intraday_partition_state`.
pub const PARTITION_STORE_SECONDS: &str = "bars_1s";
/// How far back a broker is asked for 1-second bars. What is stored stays, however
/// old it is.
pub const SECONDS_ASKED_DAYS: u32 = 30;

/// The folder of a symbol. Nothing is created.
pub fn second_symbol_directory(
    database_folder: &Path,
    exchange: &str,
    symbol: &str,
) -> Result<PathBuf, String> {
    storage_paths::directory(
        database_folder,
        &[INTRADAY_ROOT_DIR, INTRADAY_SECONDS_DIR, exchange, symbol],
    )
}

/// The path of the file of one UTC day. Nothing is created.
pub fn second_partition_path(
    database_folder: &Path,
    exchange: &str,
    symbol: &str,
    day_number: i64,
) -> Result<PathBuf, String> {
    let directory = second_symbol_directory(database_folder, exchange, symbol)?;
    let (_, partition) = tick_partition_names(day_number)?;
    storage_paths::file(&directory, &format!("{partition}.{BAR_FILE_EXTENSION}"))
}

/// The day number of a file name such as `20261229`.
fn day_of_name(partition: &str) -> Option<i64> {
    if partition.len() != 8 || !partition.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    let number = |from: usize, to: usize| partition[from..to].parse::<i64>().ok();
    let day_number = days_from_civil(number(0, 4)?, number(4, 6)?, number(6, 8)?);
    // A day that does not exist, such as 20260231, comes back as another.
    let (_, name) = tick_partition_names(day_number).ok()?;
    (name == partition).then_some(day_number)
}

/// The UTC day number of every file of a symbol.
pub fn second_file_days(
    database_folder: &Path,
    exchange: &str,
    symbol: &str,
) -> Result<BTreeSet<i64>, String> {
    let directory = second_symbol_directory(database_folder, exchange, symbol)?;
    let suffix = format!(".{BAR_FILE_EXTENSION}");
    Ok(child_names(&directory)?
        .iter()
        .filter(|(_, is_directory)| !is_directory)
        .filter_map(|(name, _)| day_of_name(name.strip_suffix(&suffix)?))
        .collect())
}

/// Reads one file whole, with every check. `None` means that it does not exist.
pub fn read_second_partition(
    path: &Path,
) -> Result<Option<(IntradayHeader, Vec<BarRecord>)>, String> {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(format!("Cannot read {}: {error}", path.display())),
    };
    decode_second_partition(&bytes)
        .map(Some)
        .map_err(|error| format!("The bar file {} is damaged. {error}", path.display()))
}

/// Stores the 1-second bars of an answer, which are in the order of time, and
/// notes `asked`, all that the broker was asked for until now. No stored day is
/// removed. True when bars were added or changed.
///
/// The caller must not hold the price-store operation lock.
pub fn store_broker_seconds(
    database_folder: &Path,
    connection: &Connection,
    owner: &DaysOwner,
    (exchange, symbol): (&str, &str),
    bars: &[BarRecord],
    asked: AskedPeriod,
) -> Result<bool, String> {
    with_refresh_lock(database_folder, connection, |store| {
        if find_other_size_scale(connection, exchange, symbol, SIZE_SCALE)?.is_some() {
            return Err(format!(
                "{exchange}:{symbol} is stored with decimals in its volume, and a broker has none. Its past seconds were not loaded."
            ));
        }
        let mut changed = false;
        for day in bars
            .chunk_by(|one, next| tick_day_number(one.start_us) == tick_day_number(next.start_us))
        {
            let day_number = tick_day_number(day[0].start_us);
            let path = second_partition_path(database_folder, exchange, symbol, day_number)?;
            changed |= store_day(store, connection, (exchange, symbol), &path, day)?;
        }
        let seconds = BrokerBars::Seconds;
        note_asked(connection, owner, exchange, symbol, seconds, asked)?;
        Ok(changed)
    })
}

/// Puts the bars of one UTC day into its file. False when it has them already.
fn store_day(
    store: &BarStore<'_>,
    connection: &Connection,
    (exchange, symbol): (&str, &str),
    path: &Path,
    came: &[BarRecord],
) -> Result<bool, String> {
    let there = read_second_partition(path).unwrap_or_else(|error| {
        // It can only be loaded again, so it must not be in the way.
        crate::runtime::log_data_path_event(
            "WARN",
            &format!("past-seconds-file-not-used: {error}"),
        );
        None
    });
    let there = there.map(|(_, records)| records).unwrap_or_default();
    let minute = |bar: &BarRecord| bar.start_us.div_euclid(MICROS_PER_MINUTE);
    let minutes: BTreeSet<i64> = came.iter().map(minute).collect();
    let kept = there.iter().filter(|bar| !minutes.contains(&minute(bar)));
    let mut records: Vec<BarRecord> = kept.chain(came).copied().collect();
    records.sort_by_key(|bar| bar.start_us);
    if records == there {
        return Ok(false);
    }
    let (Some(first), Some(last)) = (records.first(), records.last()) else {
        return Ok(false);
    };
    let day_number = tick_day_number(first.start_us);
    let spec = IntradayPartitionSpec {
        symbol: symbol.to_string(),
        exchange: exchange.to_string(),
        price_scale: TICK_CSV_PRICE_SCALE,
        size_scale: SIZE_SCALE,
        partition_start_us: day_number * MICROS_PER_DAY,
        partition_end_us: (day_number + 1) * MICROS_PER_DAY,
    };
    let bytes = encode_second_partition(&spec, &records)?;
    let header = decode_intraday_header(&bytes)?;
    let staged_file = store.staged_file(BAR_FILE_EXTENSION)?;
    write_synced_file(&staged_file, &bytes)?;
    if let Some(directory) = path.parent() {
        fs::create_dir_all(directory)
            .map_err(|error| format!("Cannot create {}: {error}", directory.display()))?;
    }
    replace_file(&staged_file, path)?;
    let (_, partition) = tick_partition_names(day_number)?;
    upsert_partition_state(
        connection,
        &PartitionState {
            exchange: spec.exchange,
            symbol: spec.symbol,
            store: PARTITION_STORE_SECONDS.to_string(),
            partition,
            record_count: header.record_count,
            first_time_us: first.start_us,
            last_time_us: last.start_us,
            crc32: header.records_crc32,
            price_scale: spec.price_scale,
            size_scale: spec.size_scale,
        },
    )?;
    Ok(true)
}

/// Removes the files of a symbol whose intraday data is deleted. How many there
/// were. Its folder goes when nothing else is in it.
pub(super) fn delete_second_files(
    database_folder: &Path,
    exchange: &str,
    symbol: &str,
) -> Result<u64, String> {
    let mut removed = 0;
    for day_number in second_file_days(database_folder, exchange, symbol)? {
        let path = second_partition_path(database_folder, exchange, symbol, day_number)?;
        fs::remove_file(&path)
            .map_err(|error| format!("Cannot delete {}: {error}", path.display()))?;
        removed += 1;
    }
    let directory = second_symbol_directory(database_folder, exchange, symbol)?;
    // The folder of the symbol, that of the exchange, and `bars_1s`.
    for folder in directory.ancestors().take(3) {
        let _ = fs::remove_dir(folder);
    }
    Ok(removed)
}

/// Atomically writes or removes one `bars_1s` UTC day partition and updates
/// `intraday_partition_state`. Returns `true` when the file was removed (empty)
/// and `false` when it was written.
///
/// The caller must hold the refresh lock (`with_refresh_lock`).
#[allow(clippy::too_many_arguments)]
pub(crate) fn write_second_partition_locked(
    store: &BarStore<'_>,
    connection: &Connection,
    database_folder: &Path,
    exchange: &str,
    symbol: &str,
    day_number: i64,
    price_scale: u32,
    size_scale: u32,
    records: &[BarRecord],
) -> Result<bool, String> {
    let path = second_partition_path(database_folder, exchange, symbol, day_number)?;
    let (_, partition) = tick_partition_names(day_number)?;
    if records.is_empty() {
        match fs::remove_file(&path) {
            Ok(()) => {}
            Err(error) if error.kind() == ErrorKind::NotFound => {}
            Err(error) => return Err(format!("Cannot delete {}: {error}", path.display())),
        }
        delete_partition_state(
            connection,
            exchange,
            symbol,
            PARTITION_STORE_SECONDS,
            &partition,
        )?;
        let directory = second_symbol_directory(database_folder, exchange, symbol)?;
        for folder in directory.ancestors().take(3) {
            let _ = fs::remove_dir(folder);
        }
        return Ok(true);
    }
    let spec = IntradayPartitionSpec {
        symbol: symbol.to_string(),
        exchange: exchange.to_string(),
        price_scale,
        size_scale,
        partition_start_us: day_number * MICROS_PER_DAY,
        partition_end_us: (day_number + 1) * MICROS_PER_DAY,
    };
    let bytes = encode_second_partition(&spec, records)?;
    let (_, _) = decode_second_partition(&bytes)?;
    let header = decode_intraday_header(&bytes)?;
    let staged_file = store.staged_file(BAR_FILE_EXTENSION)?;
    write_synced_file(&staged_file, &bytes)?;
    if let Some(directory) = path.parent() {
        fs::create_dir_all(directory)
            .map_err(|error| format!("Cannot create {}: {error}", directory.display()))?;
    }
    replace_file(&staged_file, &path)?;
    upsert_partition_state(
        connection,
        &PartitionState {
            exchange: spec.exchange,
            symbol: spec.symbol,
            store: PARTITION_STORE_SECONDS.to_string(),
            partition,
            record_count: header.record_count,
            first_time_us: records[0].start_us,
            last_time_us: records[records.len() - 1].start_us,
            crc32: header.records_crc32,
            price_scale: spec.price_scale,
            size_scale: spec.size_scale,
        },
    )?;
    Ok(false)
}

#[cfg(test)]
#[path = "broker_seconds_tests.rs"]
mod tests;
