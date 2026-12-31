// The 1-minute bar store on disk (IEOD-01, phase I4).
//
// Design: docs/plans/2026-12-18_IST_INTRADAY_TICK_TO_EOD_DESIGN.md, sections 4.1 and 4.7.
//
// - Folder layout: <db>/intraday/bars_1m/<EXCHANGE>/<SYMBOL>/<YYYYMM>.ibr,
//   one file per UTC calendar month.
// - A bar file holds bars built from ticks and bars imported as 1-minute bars.
//   Each bar says which of the two it is.
// - A bar file is never edited in place: a whole new file is written in the
//   staging folder and moved over the old one, as the tick store does.
// - The row of a bar file in `intraday_partition_state` also holds the
//   fingerprint of the tick files its bars were built from and the spike
//   filter setting they were built with. Bars are rebuilt when either differs.
// - No market is named here: an exchange name is only a folder label.

use std::collections::BTreeSet;
use std::fs::{self, File};
use std::io::{ErrorKind, Read};
use std::path::{Path, PathBuf};

use rusqlite::{params, Connection, OptionalExtension};

use super::intraday_format::{
    bar_partition_bounds_us, civil_from_days, days_from_civil, decode_bar_partition,
    decode_intraday_header, BarRecord, IntradayHeader, IntradayStore, BAR_FLAG_MANUAL,
    INTRADAY_HEADER_SIZE, MICROS_PER_DAY,
};
use super::intraday_store::{
    tick_partition_names, tick_partition_path, PartitionState, INTRADAY_ROOT_DIR,
    INTRADAY_TICKS_DIR, TICK_FILE_EXTENSION,
};
use super::intraday_tick_csv::{normalize_name, validate_exchange, validate_symbol};
use super::storage_paths;

pub const INTRADAY_BARS_DIR: &str = "bars_1m";
pub const BAR_FILE_EXTENSION: &str = "ibr";
/// The `store` value of a 1-minute bar partition in `intraday_partition_state`.
pub const PARTITION_STORE_BARS: &str = "bars_1m";

/// The start of the UTC calendar month that holds `time_us`.
pub fn bar_month_start_us(time_us: i64) -> Result<i64, String> {
    bar_partition_bounds_us(time_us).map(|(start_us, _)| start_us)
}

/// The partition name of one UTC month: `202610`. `month_start_us` must be the
/// first microsecond of a month.
pub fn bar_partition_name(month_start_us: i64) -> Result<String, String> {
    let (year, month, day) = civil_from_days(month_start_us.div_euclid(MICROS_PER_DAY));
    if month_start_us.rem_euclid(MICROS_PER_DAY) != 0 || day != 1 {
        return Err(format!(
            "{month_start_us} is not the start of a calendar month."
        ));
    }
    if !(1..=9999).contains(&year) {
        return Err(format!(
            "The month at {month_start_us} is outside the years 0001 to 9999."
        ));
    }
    Ok(format!("{year:04}{month:02}"))
}

/// The folder that holds one symbol's bar files. Every part of the path is
/// checked; nothing is created.
pub fn bar_symbol_directory(
    database_folder: &Path,
    exchange: &str,
    symbol: &str,
) -> Result<PathBuf, String> {
    storage_paths::directory(
        database_folder,
        &[INTRADAY_ROOT_DIR, INTRADAY_BARS_DIR, exchange, symbol],
    )
}

/// The path of one bar partition file. Nothing is created.
pub fn bar_partition_path(
    database_folder: &Path,
    exchange: &str,
    symbol: &str,
    month_start_us: i64,
) -> Result<PathBuf, String> {
    let directory = bar_symbol_directory(database_folder, exchange, symbol)?;
    let partition = bar_partition_name(month_start_us)?;
    storage_paths::file(&directory, &format!("{partition}.{BAR_FILE_EXTENSION}"))
}

/// Reads one bar partition file whole and checks its header, its length, its
/// checksums and every record. `None` means that the file does not exist.
pub fn read_bar_partition(path: &Path) -> Result<Option<(IntradayHeader, Vec<BarRecord>)>, String> {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(format!("Cannot read {}: {error}", path.display())),
    };
    decode_bar_partition(&bytes)
        .map(Some)
        .map_err(|error| format!("The bar file {} is damaged. {error}", path.display()))
}

/// Reads and checks only the header of a tick or bar file. `None` means that
/// the file does not exist.
pub fn read_partition_header(path: &Path) -> Result<Option<IntradayHeader>, String> {
    let mut file = match File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(format!("Cannot read {}: {error}", path.display())),
    };
    let mut bytes = Vec::with_capacity(INTRADAY_HEADER_SIZE);
    file.by_ref()
        .take(INTRADAY_HEADER_SIZE as u64)
        .read_to_end(&mut bytes)
        .map_err(|error| format!("Cannot read {}: {error}", path.display()))?;
    decode_intraday_header(&bytes)
        .map(Some)
        .map_err(|error| format!("The file {} is damaged. {error}", path.display()))
}

/// The state row of a bar partition that was just read or built.
pub fn bar_partition_state(
    header: &IntradayHeader,
    records: &[BarRecord],
) -> Result<PartitionState, String> {
    let (Some(first), Some(last)) = (records.first(), records.last()) else {
        return Err("A 1-minute bar partition needs at least one record.".to_string());
    };
    Ok(PartitionState {
        exchange: header.spec.exchange.clone(),
        symbol: header.spec.symbol.clone(),
        store: PARTITION_STORE_BARS.to_string(),
        partition: bar_partition_name(header.spec.partition_start_us)?,
        record_count: header.record_count,
        first_time_us: first.start_us,
        last_time_us: last.start_us,
        crc32: header.records_crc32,
        price_scale: header.spec.price_scale,
        size_scale: header.spec.size_scale,
    })
}

/// A state row together with what its file was built from.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SourcedPartitionState {
    pub state: PartitionState,
    /// What the file was built from, as text. Empty when it was built from nothing.
    pub source_fingerprint: Option<String>,
    /// The spike filter setting the file was built with, when it holds bars
    /// built from ticks.
    pub spike_filter: Option<String>,
}

pub fn read_sourced_partition_state(
    connection: &Connection,
    exchange: &str,
    symbol: &str,
    store: &str,
    partition: &str,
) -> Result<Option<SourcedPartitionState>, String> {
    connection
        .query_row(
            "
            SELECT record_count, first_time_us, last_time_us, crc32, price_scale, size_scale,
                   source_fingerprint, spike_filter
            FROM intraday_partition_state
            WHERE exchange = ? AND symbol = ? AND store = ? AND partition_name = ?
            ",
            params![exchange, symbol, store, partition],
            |row| {
                Ok(SourcedPartitionState {
                    state: PartitionState {
                        exchange: exchange.to_string(),
                        symbol: symbol.to_string(),
                        store: store.to_string(),
                        partition: partition.to_string(),
                        record_count: row.get(0)?,
                        first_time_us: row.get(1)?,
                        last_time_us: row.get(2)?,
                        crc32: row.get(3)?,
                        price_scale: row.get(4)?,
                        size_scale: row.get(5)?,
                    },
                    source_fingerprint: row.get(6)?,
                    spike_filter: row.get(7)?,
                })
            },
        )
        .optional()
        .map_err(|error| format!("Cannot read the intraday partition table: {error}"))
}

pub fn upsert_sourced_partition_state(
    connection: &Connection,
    sourced: &SourcedPartitionState,
) -> Result<(), String> {
    let state = &sourced.state;
    connection
        .execute(
            "
            INSERT INTO intraday_partition_state (
              exchange, symbol, store, partition_name, record_count, first_time_us,
              last_time_us, crc32, price_scale, size_scale, source_fingerprint,
              spike_filter, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
            ON CONFLICT(exchange, symbol, store, partition_name) DO UPDATE SET
              record_count = excluded.record_count,
              first_time_us = excluded.first_time_us,
              last_time_us = excluded.last_time_us,
              crc32 = excluded.crc32,
              price_scale = excluded.price_scale,
              size_scale = excluded.size_scale,
              source_fingerprint = excluded.source_fingerprint,
              spike_filter = excluded.spike_filter,
              updated_at = excluded.updated_at
            ",
            params![
                state.exchange,
                state.symbol,
                state.store,
                state.partition,
                state.record_count,
                state.first_time_us,
                state.last_time_us,
                state.crc32,
                state.price_scale,
                state.size_scale,
                sourced.source_fingerprint,
                sourced.spike_filter,
            ],
        )
        .map(|_| ())
        .map_err(|error| format!("Cannot update the intraday partition table: {error}"))
}

/// Removes the row of a partition whose file is gone. A missing row is fine.
pub fn delete_partition_state(
    connection: &Connection,
    exchange: &str,
    symbol: &str,
    store: &str,
    partition: &str,
) -> Result<(), String> {
    connection
        .execute(
            "
            DELETE FROM intraday_partition_state
            WHERE exchange = ? AND symbol = ? AND store = ? AND partition_name = ?
            ",
            params![exchange, symbol, store, partition],
        )
        .map(|_| ())
        .map_err(|error| format!("Cannot update the intraday partition table: {error}"))
}

/// The size scale a symbol's stored ticks or bars use, when the table knows
/// one that differs from `size_scale`. One symbol keeps one size scale, so
/// that the volume of a bar built from ticks and of an imported bar mean the
/// same.
pub fn find_other_size_scale(
    connection: &Connection,
    exchange: &str,
    symbol: &str,
    size_scale: u32,
) -> Result<Option<u32>, String> {
    connection
        .query_row(
            "
            SELECT size_scale
            FROM intraday_partition_state
            WHERE exchange = ? AND symbol = ? AND store IN ('ticks', 'bars_1m', 'bars_1s')
              AND size_scale <> ?
            ORDER BY store, partition_name
            LIMIT 1
            ",
            params![exchange, symbol, size_scale],
            |row| row.get::<_, u32>(0),
        )
        .optional()
        .map_err(|error| format!("Cannot read the intraday partition table: {error}"))
}

/// The headers of the tick day files of one UTC month, in day order, each with
/// its day number. A header that does not belong where its file is stored is
/// an error.
pub fn tick_headers_of_month(
    database_folder: &Path,
    exchange: &str,
    symbol: &str,
    month_start_us: i64,
) -> Result<Vec<(i64, IntradayHeader)>, String> {
    let (start_us, end_us) = bar_partition_bounds_us(month_start_us)?;
    if start_us != month_start_us {
        return Err(format!(
            "{month_start_us} is not the start of a calendar month."
        ));
    }
    let mut headers = Vec::new();
    for day_number in start_us / MICROS_PER_DAY..end_us / MICROS_PER_DAY {
        let path = tick_partition_path(database_folder, exchange, symbol, day_number)?;
        let Some(header) = read_partition_header(&path)? else {
            continue;
        };
        let day_start_us = day_number * MICROS_PER_DAY;
        if header.store != IntradayStore::Ticks
            || header.spec.symbol != symbol
            || header.spec.exchange != exchange
            || header.spec.partition_start_us != day_start_us
            || header.spec.partition_end_us != day_start_us + MICROS_PER_DAY
        {
            return Err(format!(
                "The tick file {} does not belong where it is stored: it is for {} on {}.",
                path.display(),
                header.spec.symbol,
                header.spec.exchange
            ));
        }
        headers.push((day_number, header));
    }
    Ok(headers)
}

/// What a month's bars are built from, as text: one entry per tick day file
/// with its name, its record count and the checksum of its records. Empty when
/// the month has no ticks. The text is compared whole, so two different sets
/// of tick files never look the same.
pub fn tick_fingerprint(headers: &[(i64, IntradayHeader)]) -> Result<String, String> {
    let mut text = String::new();
    for (day_number, header) in headers {
        let (_, partition) = tick_partition_names(*day_number)?;
        text.push_str(&format!(
            "{partition}:{}:{:08x};",
            header.record_count, header.records_crc32
        ));
    }
    Ok(text)
}

/// The names in a folder, each with whether it is a folder. A missing folder
/// has no names.
pub(super) fn child_names(directory: &Path) -> Result<Vec<(String, bool)>, String> {
    let entries = match fs::read_dir(directory) {
        Ok(entries) => entries,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(format!("Cannot list {}: {error}", directory.display())),
    };
    let mut names = Vec::new();
    for entry in entries {
        let entry =
            entry.map_err(|error| format!("Cannot list {}: {error}", directory.display()))?;
        let is_directory = entry
            .file_type()
            .map_err(|error| format!("Cannot list {}: {error}", directory.display()))?
            .is_dir();
        if let Ok(name) = entry.file_name().into_string() {
            names.push((name, is_directory));
        }
    }
    Ok(names)
}

fn digits(text: &str, length: usize) -> Option<i64> {
    if text.len() != length || !text.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    text.parse().ok()
}

/// The month start of a file named `YYYYMM<rest>` whose date exists.
fn month_start_of_name(year_month: &str) -> Option<i64> {
    let year = digits(year_month.get(..4)?, 4)?;
    let month = digits(year_month.get(4..6)?, 2)?;
    if !(1..=9999).contains(&year) || !(1..=12).contains(&month) {
        return None;
    }
    Some(days_from_civil(year, month, 1) * MICROS_PER_DAY)
}

/// Every symbol that has a folder in the tick store or in the bar store, as
/// `(exchange, symbol)`. Folders that this app could not have made are left out.
pub fn intraday_symbols(database_folder: &Path) -> Result<BTreeSet<(String, String)>, String> {
    let mut symbols = BTreeSet::new();
    for store in [INTRADAY_TICKS_DIR, INTRADAY_BARS_DIR] {
        let store_directory =
            storage_paths::directory(database_folder, &[INTRADAY_ROOT_DIR, store])?;
        for (exchange, is_directory) in child_names(&store_directory)? {
            if !is_directory
                || normalize_name(&exchange) != exchange
                || validate_exchange(&exchange).is_err()
            {
                continue;
            }
            for (symbol, is_directory) in child_names(&store_directory.join(&exchange))? {
                if is_directory
                    && normalize_name(&symbol) == symbol
                    && validate_symbol(&symbol).is_ok()
                {
                    symbols.insert((exchange.clone(), symbol));
                }
            }
        }
    }
    Ok(symbols)
}

/// The start of every UTC month for which a symbol has a bar file.
pub fn bar_file_months(
    database_folder: &Path,
    exchange: &str,
    symbol: &str,
) -> Result<BTreeSet<i64>, String> {
    let mut months = BTreeSet::new();
    let bars = bar_symbol_directory(database_folder, exchange, symbol)?;
    for (name, is_directory) in child_names(&bars)? {
        let Some(partition) = name.strip_suffix(&format!(".{BAR_FILE_EXTENSION}")) else {
            continue;
        };
        if is_directory || partition.len() != 6 {
            continue;
        }
        if let Some(month_start_us) = month_start_of_name(partition) {
            months.insert(month_start_us);
        }
    }
    Ok(months)
}

/// The start of every UTC month for which a symbol has a tick day file or a
/// bar file.
pub fn symbol_months(
    database_folder: &Path,
    exchange: &str,
    symbol: &str,
) -> Result<BTreeSet<i64>, String> {
    let mut months = bar_file_months(database_folder, exchange, symbol)?;
    let ticks = storage_paths::directory(
        database_folder,
        &[INTRADAY_ROOT_DIR, INTRADAY_TICKS_DIR, exchange, symbol],
    )?;
    for (year, is_directory) in child_names(&ticks)? {
        if !is_directory || digits(&year, 4).is_none() {
            continue;
        }
        for (name, is_directory) in child_names(&ticks.join(&year))? {
            let Some(partition) = name.strip_suffix(&format!(".{TICK_FILE_EXTENSION}")) else {
                continue;
            };
            if is_directory || partition.len() != 8 || !partition.starts_with(&year) {
                continue;
            }
            let day_is_named = partition
                .get(6..)
                .and_then(|day| digits(day, 2))
                .is_some_and(|day| (1..=31).contains(&day));
            if let Some(month_start_us) = month_start_of_name(partition).filter(|_| day_is_named) {
                months.insert(month_start_us);
            }
        }
    }
    Ok(months)
}

/// Returns whether the bar partition file at `path` exists and contains at
/// least one record flagged with `BAR_FLAG_MANUAL`.
pub fn partition_has_manual_bars(path: &Path) -> Result<bool, String> {
    let Some((_, records)) = read_bar_partition(path)? else {
        return Ok(false);
    };
    Ok(records
        .iter()
        .any(|record| record.flags & BAR_FLAG_MANUAL != 0))
}

/// Returns the first stored `(price_scale, size_scale)` for a symbol across
/// `ticks`, `bars_1m`, and `bars_1s` in `intraday_partition_state`, if any.
pub fn symbol_intraday_scales(
    connection: &Connection,
    exchange: &str,
    symbol: &str,
) -> Result<Option<(u32, u32)>, String> {
    connection
        .query_row(
            "
            SELECT price_scale, size_scale
            FROM intraday_partition_state
            WHERE exchange = ? AND symbol = ? AND store IN ('ticks', 'bars_1m', 'bars_1s')
            ORDER BY store, partition_name
            LIMIT 1
            ",
            params![exchange, symbol],
            |row| Ok((row.get::<_, u32>(0)?, row.get::<_, u32>(1)?)),
        )
        .optional()
        .map_err(|error| format!("Cannot read the intraday partition table: {error}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::intraday_format::{
        encode_bar_partition, encode_tick_partition, tick_partition_bounds_us,
        IntradayPartitionSpec, TickRecord, BAR_FLAG_BUILT_FROM_TICKS, BAR_FLAG_IMPORTED,
        INTRADAY_DEFAULT_PRICE_SCALE, MICROS_PER_MINUTE,
    };
    use crate::database::intraday_store::{
        ensure_partition_state_table, read_partition_state, upsert_partition_state,
        PARTITION_STORE_TICKS,
    };

    // 1 October 2026 00:00:00 UTC: day 20,727 since 1 January 1970.
    const OCT_1_DAY: i64 = 20_727;
    const OCT_1_US: i64 = 1_790_812_800_000_000;
    // 1 November 2026 is 31 days later, 1 September 30 days earlier.
    const NOV_1_US: i64 = OCT_1_US + 31 * MICROS_PER_DAY;
    const SEP_1_US: i64 = OCT_1_US - 30 * MICROS_PER_DAY;

    fn bar_spec(month_start_us: i64) -> IntradayPartitionSpec {
        let (start, end) = bar_partition_bounds_us(month_start_us).unwrap();
        IntradayPartitionSpec {
            symbol: "ABC".to_string(),
            exchange: "XCH".to_string(),
            price_scale: INTRADAY_DEFAULT_PRICE_SCALE,
            size_scale: 1_000,
            partition_start_us: start,
            partition_end_us: end,
        }
    }

    fn sample_bars() -> Vec<BarRecord> {
        vec![
            BarRecord {
                start_us: OCT_1_US,
                open: 100,
                high: 110,
                low: 90,
                close: 105,
                volume: 7,
                open_interest: 0,
                trade_count: 3,
                flags: BAR_FLAG_BUILT_FROM_TICKS,
            },
            BarRecord {
                start_us: OCT_1_US + 5 * MICROS_PER_MINUTE,
                open: 105,
                high: 106,
                low: 104,
                close: 104,
                volume: 9,
                open_interest: 12,
                trade_count: 0,
                flags: BAR_FLAG_IMPORTED,
            },
        ]
    }

    fn write_tick_day(root: &Path, symbol: &str, day_number: i64, prices: &[i64]) {
        let (start, end) = tick_partition_bounds_us(day_number * MICROS_PER_DAY).unwrap();
        let spec = IntradayPartitionSpec {
            symbol: symbol.to_string(),
            exchange: "XCH".to_string(),
            price_scale: INTRADAY_DEFAULT_PRICE_SCALE,
            size_scale: 1_000,
            partition_start_us: start,
            partition_end_us: end,
        };
        let records: Vec<TickRecord> = prices
            .iter()
            .enumerate()
            .map(|(index, &price)| TickRecord {
                time_us: start + index as i64,
                price,
                size: 1,
                flags: 0,
                sequence: 0,
            })
            .collect();
        let path = tick_partition_path(root, "XCH", "ABC", day_number).unwrap();
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, encode_tick_partition(&spec, &records).unwrap()).unwrap();
    }

    #[test]
    fn partition_names_follow_the_utc_calendar_month() {
        assert_eq!(OCT_1_DAY * MICROS_PER_DAY, OCT_1_US);
        assert_eq!(bar_partition_name(OCT_1_US), Ok("202610".to_string()));
        assert_eq!(bar_partition_name(NOV_1_US), Ok("202611".to_string()));
        assert_eq!(bar_partition_name(SEP_1_US), Ok("202609".to_string()));
        assert_eq!(bar_partition_name(0), Ok("197001".to_string()));
        // Not the first microsecond of a month.
        assert!(bar_partition_name(OCT_1_US + 1).is_err());
        assert!(bar_partition_name(OCT_1_US + MICROS_PER_DAY).is_err());
        assert_eq!(bar_month_start_us(OCT_1_US), Ok(OCT_1_US));
        assert_eq!(bar_month_start_us(NOV_1_US - 1), Ok(OCT_1_US));
        assert_eq!(bar_month_start_us(NOV_1_US), Ok(NOV_1_US));
        assert_eq!(bar_month_start_us(OCT_1_US - 1), Ok(SEP_1_US));
    }

    #[test]
    fn paths_follow_the_layout_and_refuse_unsafe_names() {
        let root = tempfile::tempdir().unwrap();
        let path = bar_partition_path(root.path(), "XCH", "M&M", OCT_1_US).unwrap();
        assert_eq!(
            path,
            root.path()
                .join("intraday")
                .join("bars_1m")
                .join("XCH")
                .join("M&M")
                .join("202610.ibr")
        );
        // Asking for a path creates nothing.
        assert_eq!(fs::read_dir(root.path()).unwrap().count(), 0);
        for (exchange, symbol) in [("..", "ABC"), ("XCH", "A/B"), ("XCH", "CON"), ("", "ABC")] {
            assert!(bar_partition_path(root.path(), exchange, symbol, OCT_1_US).is_err());
        }
        assert!(bar_partition_path(root.path(), "XCH", "ABC", OCT_1_US + 1).is_err());
        // A folder where the file belongs is refused.
        fs::create_dir_all(&path).unwrap();
        assert!(bar_partition_path(root.path(), "XCH", "M&M", OCT_1_US).is_err());
    }

    #[test]
    fn bar_files_and_their_headers_are_read_back_and_damage_is_reported() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("202610.ibr");
        assert_eq!(read_bar_partition(&path), Ok(None));
        assert_eq!(read_partition_header(&path), Ok(None));

        let spec = bar_spec(OCT_1_US);
        let bars = sample_bars();
        fs::write(&path, encode_bar_partition(&spec, &bars).unwrap()).unwrap();
        let (header, read) = read_bar_partition(&path).unwrap().unwrap();
        assert_eq!(header.spec, spec);
        assert_eq!(read, bars);
        assert_eq!(read_partition_header(&path), Ok(Some(header.clone())));
        assert_eq!(
            bar_partition_state(&header, &read),
            Ok(PartitionState {
                exchange: "XCH".to_string(),
                symbol: "ABC".to_string(),
                store: "bars_1m".to_string(),
                partition: "202610".to_string(),
                record_count: 2,
                first_time_us: OCT_1_US,
                last_time_us: OCT_1_US + 5 * MICROS_PER_MINUTE,
                crc32: header.records_crc32,
                price_scale: 100_000_000,
                size_scale: 1_000,
            })
        );
        assert!(bar_partition_state(&header, &[]).is_err());

        // A changed record is caught by the whole read; the header alone still reads.
        let mut damaged = fs::read(&path).unwrap();
        let last = damaged.len() - 1;
        damaged[last] ^= 1;
        fs::write(&path, &damaged).unwrap();
        let error = read_bar_partition(&path).unwrap_err();
        assert!(
            error.contains("is damaged") && error.contains("202610.ibr"),
            "{error}"
        );
        assert_eq!(read_partition_header(&path), Ok(Some(header)));
        // A changed or cut header is caught by both.
        damaged[9] ^= 1;
        fs::write(&path, &damaged).unwrap();
        assert!(read_partition_header(&path)
            .unwrap_err()
            .contains("is damaged"));
        fs::write(&path, &damaged[..100]).unwrap();
        assert!(read_partition_header(&path)
            .unwrap_err()
            .contains("is damaged"));
        assert!(read_bar_partition(&path)
            .unwrap_err()
            .contains("is damaged"));
    }

    #[test]
    fn state_rows_keep_what_a_file_was_built_from() {
        let connection = Connection::open_in_memory().unwrap();
        ensure_partition_state_table(&connection).unwrap();
        let spec = bar_spec(OCT_1_US);
        let bars = sample_bars();
        let (header, read) =
            decode_bar_partition(&encode_bar_partition(&spec, &bars).unwrap()).unwrap();
        let sourced = SourcedPartitionState {
            state: bar_partition_state(&header, &read).unwrap(),
            source_fingerprint: Some("20261001:54:d6bd5e22;".to_string()),
            spike_filter: Some("100bp".to_string()),
        };
        assert_eq!(
            read_sourced_partition_state(&connection, "XCH", "ABC", "bars_1m", "202610"),
            Ok(None)
        );
        upsert_sourced_partition_state(&connection, &sourced).unwrap();
        assert_eq!(
            read_sourced_partition_state(&connection, "XCH", "ABC", "bars_1m", "202610"),
            Ok(Some(sourced.clone()))
        );
        // The plain reader of the tick store sees the same row.
        assert_eq!(
            read_partition_state(&connection, "XCH", "ABC", "bars_1m", "202610"),
            Ok(Some(sourced.state.clone()))
        );
        let changed = SourcedPartitionState {
            state: PartitionState {
                record_count: 9,
                crc32: u32::MAX,
                ..sourced.state.clone()
            },
            source_fingerprint: Some(String::new()),
            spike_filter: None,
        };
        upsert_sourced_partition_state(&connection, &changed).unwrap();
        assert_eq!(
            read_sourced_partition_state(&connection, "XCH", "ABC", "bars_1m", "202610"),
            Ok(Some(changed))
        );
        delete_partition_state(&connection, "XCH", "ABC", "bars_1m", "202610").unwrap();
        delete_partition_state(&connection, "XCH", "ABC", "bars_1m", "202610").unwrap();
        assert_eq!(
            read_sourced_partition_state(&connection, "XCH", "ABC", "bars_1m", "202610"),
            Ok(None)
        );
    }

    #[test]
    fn one_symbol_keeps_one_size_scale_over_ticks_and_bars() {
        let connection = Connection::open_in_memory().unwrap();
        ensure_partition_state_table(&connection).unwrap();
        assert_eq!(
            find_other_size_scale(&connection, "XCH", "ABC", 1_000),
            Ok(None)
        );
        let tick_row = PartitionState {
            exchange: "XCH".to_string(),
            symbol: "ABC".to_string(),
            store: PARTITION_STORE_TICKS.to_string(),
            partition: "20261001".to_string(),
            record_count: 1,
            first_time_us: OCT_1_US,
            last_time_us: OCT_1_US,
            crc32: 1,
            price_scale: 100_000_000,
            size_scale: 1_000,
        };
        upsert_partition_state(&connection, &tick_row).unwrap();
        let bar_row = PartitionState {
            symbol: "DEF".to_string(),
            store: PARTITION_STORE_BARS.to_string(),
            partition: "202610".to_string(),
            size_scale: 10,
            ..tick_row.clone()
        };
        upsert_partition_state(&connection, &bar_row).unwrap();
        // A row of another store, such as a built daily file, does not count.
        let other_row = PartitionState {
            symbol: "GHI".to_string(),
            store: "daily_built".to_string(),
            partition: "daily".to_string(),
            size_scale: 1,
            ..tick_row.clone()
        };
        upsert_partition_state(&connection, &other_row).unwrap();
        assert_eq!(
            find_other_size_scale(&connection, "XCH", "ABC", 1_000),
            Ok(None)
        );
        assert_eq!(
            find_other_size_scale(&connection, "XCH", "ABC", 1),
            Ok(Some(1_000))
        );
        assert_eq!(
            find_other_size_scale(&connection, "XCH", "DEF", 10),
            Ok(None)
        );
        assert_eq!(
            find_other_size_scale(&connection, "XCH", "DEF", 1_000),
            Ok(Some(10))
        );
        assert_eq!(
            find_other_size_scale(&connection, "XCH", "GHI", 1_000),
            Ok(None)
        );
        assert_eq!(
            find_other_size_scale(&connection, "OTHER", "ABC", 1),
            Ok(None)
        );
    }

    #[test]
    fn the_fingerprint_of_a_month_lists_its_tick_files() {
        let root = tempfile::tempdir().unwrap();
        assert_eq!(
            tick_headers_of_month(root.path(), "XCH", "ABC", OCT_1_US),
            Ok(Vec::new())
        );
        assert_eq!(tick_fingerprint(&[]), Ok(String::new()));
        // 1, 2 and 31 October, the last day of September and the first of November.
        write_tick_day(root.path(), "ABC", OCT_1_DAY, &[100, 101]);
        write_tick_day(root.path(), "ABC", OCT_1_DAY + 1, &[102]);
        write_tick_day(root.path(), "ABC", OCT_1_DAY + 30, &[103, 104, 105]);
        write_tick_day(root.path(), "ABC", OCT_1_DAY - 1, &[99]);
        write_tick_day(root.path(), "ABC", OCT_1_DAY + 31, &[106]);

        let october = tick_headers_of_month(root.path(), "XCH", "ABC", OCT_1_US).unwrap();
        let days: Vec<i64> = october.iter().map(|(day, _)| *day).collect();
        assert_eq!(days, [OCT_1_DAY, OCT_1_DAY + 1, OCT_1_DAY + 30]);
        let text = tick_fingerprint(&october).unwrap();
        assert_eq!(
            text,
            format!(
                "20261001:2:{:08x};20261002:1:{:08x};20261031:3:{:08x};",
                october[0].1.records_crc32, october[1].1.records_crc32, october[2].1.records_crc32
            )
        );
        let september = tick_headers_of_month(root.path(), "XCH", "ABC", SEP_1_US).unwrap();
        assert_eq!(september.len(), 1);
        assert!(tick_fingerprint(&september)
            .unwrap()
            .starts_with("20260930:1:"));
        assert!(tick_headers_of_month(root.path(), "XCH", "ABC", OCT_1_US + 1).is_err());

        // One more trade in a day changes the text.
        write_tick_day(root.path(), "ABC", OCT_1_DAY + 1, &[102, 103]);
        let changed = tick_headers_of_month(root.path(), "XCH", "ABC", OCT_1_US).unwrap();
        assert_ne!(tick_fingerprint(&changed).unwrap(), text);

        // A file of another symbol in this symbol's folder is refused.
        let wrong = tick_partition_path(root.path(), "XCH", "ABC", OCT_1_DAY + 2).unwrap();
        write_tick_day(root.path(), "ABC", OCT_1_DAY + 2, &[1]);
        let other = tempfile::tempdir().unwrap();
        write_tick_day(other.path(), "ABC", OCT_1_DAY + 3, &[1]);
        fs::copy(
            tick_partition_path(other.path(), "XCH", "ABC", OCT_1_DAY + 3).unwrap(),
            &wrong,
        )
        .unwrap();
        let error = tick_headers_of_month(root.path(), "XCH", "ABC", OCT_1_US).unwrap_err();
        assert!(error.contains("does not belong"), "{error}");
    }

    #[test]
    fn symbols_and_months_are_found_from_the_folders() {
        let root = tempfile::tempdir().unwrap();
        assert_eq!(intraday_symbols(root.path()), Ok(BTreeSet::new()));
        assert_eq!(
            symbol_months(root.path(), "XCH", "ABC"),
            Ok(BTreeSet::new())
        );

        write_tick_day(root.path(), "ABC", OCT_1_DAY, &[100]);
        write_tick_day(root.path(), "ABC", OCT_1_DAY + 31, &[100]);
        let bars = bar_partition_path(root.path(), "XCH", "ABC", SEP_1_US).unwrap();
        fs::create_dir_all(bars.parent().unwrap()).unwrap();
        fs::write(&bars, b"x").unwrap();
        let only_bars = bar_partition_path(root.path(), "OTHER", "DEF", OCT_1_US).unwrap();
        fs::create_dir_all(only_bars.parent().unwrap()).unwrap();
        fs::write(&only_bars, b"x").unwrap();

        // Names this app would not have made are passed over. The names in
        // small letters differ from every other name here by more than their
        // case, so the test means the same on a file system that ignores case.
        let intraday = root.path().join("intraday");
        fs::create_dir_all(intraday.join("ticks").join("low").join("ABC")).unwrap();
        fs::create_dir_all(intraday.join("ticks").join("XCH").join("lower")).unwrap();
        fs::create_dir_all(intraday.join("ticks").join("XCH").join("CON")).unwrap();
        fs::write(intraday.join("ticks").join("XCH").join("FILE"), b"x").unwrap();
        fs::create_dir_all(intraday.join("import_staging").join("XCH").join("STAGED")).unwrap();
        let abc_ticks = intraday.join("ticks").join("XCH").join("ABC");
        fs::write(abc_ticks.join("2026").join("20261301.tkt"), b"x").unwrap();
        fs::write(abc_ticks.join("2026").join("20251201.tkt"), b"x").unwrap();
        fs::write(abc_ticks.join("2026").join("20261015.tmp"), b"x").unwrap();
        fs::create_dir_all(abc_ticks.join("year")).unwrap();
        fs::write(bars.parent().unwrap().join("2026.ibr"), b"x").unwrap();
        fs::write(bars.parent().unwrap().join("202613.ibr"), b"x").unwrap();

        assert_eq!(
            intraday_symbols(root.path()),
            Ok(BTreeSet::from([
                ("OTHER".to_string(), "DEF".to_string()),
                ("XCH".to_string(), "ABC".to_string()),
            ]))
        );
        assert_eq!(
            symbol_months(root.path(), "XCH", "ABC"),
            Ok(BTreeSet::from([SEP_1_US, OCT_1_US, NOV_1_US]))
        );
        assert_eq!(
            symbol_months(root.path(), "OTHER", "DEF"),
            Ok(BTreeSet::from([OCT_1_US]))
        );
        assert_eq!(
            bar_file_months(root.path(), "XCH", "ABC"),
            Ok(BTreeSet::from([SEP_1_US]))
        );
        assert_eq!(
            bar_file_months(root.path(), "XCH", "NONE"),
            Ok(BTreeSet::new())
        );
    }
}
