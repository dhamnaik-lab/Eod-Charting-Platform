// The tick store on disk (IEOD-01, phase I3).
//
// Design: docs/plans/2026-12-18_IST_INTRADAY_TICK_TO_EOD_DESIGN.md, sections 4.2 and 4.7.
//
// - Folder layout: <db>/intraday/ticks/<EXCHANGE>/<SYMBOL>/<YYYY>/<YYYYMMDD>.tkt,
//   one file per UTC day.
// - A partition file is never edited in place. A whole new file is written and
//   synced in the staging folder, and then moved over the old one.
// - The SQLite table `intraday_partition_state` holds one row per partition
//   file. The file is the truth; the row is an index of it.
// - No market is named here: an exchange name is only a folder label.

use std::fs::{self, File};
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};

use rusqlite::{params, Connection, OptionalExtension};

use super::intraday_format::{
    civil_from_days, decode_tick_partition, IntradayHeader, TickRecord, MICROS_PER_DAY,
};
use super::storage_paths;

pub const INTRADAY_ROOT_DIR: &str = "intraday";
pub const INTRADAY_TICKS_DIR: &str = "ticks";
/// Files of an import that is still running. Emptied when an import starts and ends.
pub const INTRADAY_IMPORT_STAGING_DIR: &str = "import_staging";
pub const TICK_FILE_EXTENSION: &str = "tkt";
/// The `store` value of a tick partition in `intraday_partition_state`.
pub const PARTITION_STORE_TICKS: &str = "ticks";
/// The settings key of the database's market time zone, stored as text like `+05:30`.
pub const INTRADAY_MARKET_TIME_ZONE_KEY: &str = "intraday.marketTimeZone.v1";

/// The folder name and the partition name of one UTC day: `2026` and `20261001`.
pub fn tick_partition_names(day_number: i64) -> Result<(String, String), String> {
    let (year, month, day) = civil_from_days(day_number);
    if !(1..=9999).contains(&year) {
        return Err(format!(
            "Day number {day_number} is outside the years 0001 to 9999."
        ));
    }
    Ok((format!("{year:04}"), format!("{year:04}{month:02}{day:02}")))
}

/// The UTC day number of a time in microseconds.
pub fn tick_day_number(time_us: i64) -> i64 {
    time_us.div_euclid(MICROS_PER_DAY)
}

/// The folder that holds one symbol's tick files of one year. Every part of
/// the path is checked; nothing is created.
pub fn tick_partition_directory(
    database_folder: &Path,
    exchange: &str,
    symbol: &str,
    day_number: i64,
) -> Result<PathBuf, String> {
    let (year, _) = tick_partition_names(day_number)?;
    storage_paths::directory(
        database_folder,
        &[
            INTRADAY_ROOT_DIR,
            INTRADAY_TICKS_DIR,
            exchange,
            symbol,
            &year,
        ],
    )
}

/// The path of one tick partition file. Nothing is created.
pub fn tick_partition_path(
    database_folder: &Path,
    exchange: &str,
    symbol: &str,
    day_number: i64,
) -> Result<PathBuf, String> {
    let directory = tick_partition_directory(database_folder, exchange, symbol, day_number)?;
    let (_, partition) = tick_partition_names(day_number)?;
    storage_paths::file(&directory, &format!("{partition}.{TICK_FILE_EXTENSION}"))
}

/// The staging folder of the database. Nothing is created.
pub fn import_staging_directory(database_folder: &Path) -> Result<PathBuf, String> {
    storage_paths::directory(
        database_folder,
        &[INTRADAY_ROOT_DIR, INTRADAY_IMPORT_STAGING_DIR],
    )
}

/// Removes the staging folder with everything in it. A missing folder is fine.
pub fn clear_import_staging(database_folder: &Path) -> Result<(), String> {
    let staging = import_staging_directory(database_folder)?;
    match fs::remove_dir_all(&staging) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(()),
        Err(error) => Err(format!(
            "Cannot clear the import staging folder {}: {error}",
            staging.display()
        )),
    }
}

/// Reads one tick partition file whole and checks its header, its length, its
/// checksums and every record. `None` means that the file does not exist.
pub fn read_tick_partition(
    path: &Path,
) -> Result<Option<(IntradayHeader, Vec<TickRecord>)>, String> {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(format!("Cannot read {}: {error}", path.display())),
    };
    decode_tick_partition(&bytes)
        .map(Some)
        .map_err(|error| format!("The tick file {} is damaged. {error}", path.display()))
}

/// Writes a whole file and syncs it to the disk before returning.
pub fn write_synced_file(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let describe = |error: std::io::Error| format!("Cannot write {}: {error}", path.display());
    let mut file = File::create(path).map_err(describe)?;
    file.write_all(bytes).map_err(describe)?;
    file.sync_data().map_err(describe)
}

fn is_transient_windows_io_error(error: &std::io::Error) -> bool {
    matches!(error.raw_os_error(), Some(32) | Some(5))
        || error.kind() == ErrorKind::PermissionDenied
}

/// Moves a finished file over its target. A virus scanner or an indexer can
/// hold a file for a moment on Windows, so a refused move is tried again a few
/// times, as the daily store does.
pub fn replace_file(from: &Path, to: &Path) -> Result<(), String> {
    let mut delay_ms = 2_u64;
    let mut attempt = 0;
    loop {
        match fs::rename(from, to) {
            Ok(()) => return Ok(()),
            Err(error) if attempt < 7 && is_transient_windows_io_error(&error) => {
                std::thread::sleep(std::time::Duration::from_millis(delay_ms));
                delay_ms = (delay_ms * 2).min(40);
                attempt += 1;
            }
            Err(error) => {
                return Err(format!(
                    "Cannot move {} to {}: {error}",
                    from.display(),
                    to.display()
                ))
            }
        }
    }
}

/// One row of `intraday_partition_state`: what one partition file holds.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PartitionState {
    pub exchange: String,
    pub symbol: String,
    pub store: String,
    /// `YYYYMMDD` for a tick partition.
    pub partition: String,
    pub record_count: u64,
    pub first_time_us: i64,
    pub last_time_us: i64,
    pub crc32: u32,
    pub price_scale: u32,
    pub size_scale: u32,
}

impl PartitionState {
    /// The state row of a tick partition that was just read or written.
    pub fn of_ticks(header: &IntradayHeader, records: &[TickRecord]) -> Result<Self, String> {
        let (Some(first), Some(last)) = (records.first(), records.last()) else {
            return Err("A tick partition needs at least one record.".to_string());
        };
        let (_, partition) = tick_partition_names(tick_day_number(header.spec.partition_start_us))?;
        Ok(Self {
            exchange: header.spec.exchange.clone(),
            symbol: header.spec.symbol.clone(),
            store: PARTITION_STORE_TICKS.to_string(),
            partition,
            record_count: header.record_count,
            first_time_us: first.time_us,
            last_time_us: last.time_us,
            crc32: header.records_crc32,
            price_scale: header.spec.price_scale,
            size_scale: header.spec.size_scale,
        })
    }
}

/// Creates the partition table when the database does not have it yet. The
/// table is additive: no existing table is changed.
pub fn ensure_partition_state_table(connection: &Connection) -> Result<(), String> {
    connection
        .execute_batch(
            "
            CREATE TABLE IF NOT EXISTS intraday_partition_state (
              exchange TEXT NOT NULL,
              symbol TEXT NOT NULL,
              store TEXT NOT NULL,
              partition_name TEXT NOT NULL,
              record_count INTEGER NOT NULL,
              first_time_us INTEGER NOT NULL,
              last_time_us INTEGER NOT NULL,
              crc32 INTEGER NOT NULL,
              price_scale INTEGER NOT NULL,
              size_scale INTEGER NOT NULL,
              source_fingerprint TEXT,
              spike_filter TEXT,
              updated_at TEXT NOT NULL DEFAULT (datetime('now')),
              PRIMARY KEY (exchange, symbol, store, partition_name)
            ) WITHOUT ROWID;
            ",
        )
        .map_err(|error| format!("Cannot create the intraday partition table: {error}"))
}

pub fn read_partition_state(
    connection: &Connection,
    exchange: &str,
    symbol: &str,
    store: &str,
    partition: &str,
) -> Result<Option<PartitionState>, String> {
    connection
        .query_row(
            "
            SELECT record_count, first_time_us, last_time_us, crc32, price_scale, size_scale
            FROM intraday_partition_state
            WHERE exchange = ? AND symbol = ? AND store = ? AND partition_name = ?
            ",
            params![exchange, symbol, store, partition],
            |row| {
                Ok(PartitionState {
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
                })
            },
        )
        .optional()
        .map_err(|error| format!("Cannot read the intraday partition table: {error}"))
}

pub fn upsert_partition_state(
    connection: &Connection,
    state: &PartitionState,
) -> Result<(), String> {
    connection
        .execute(
            "
            INSERT INTO intraday_partition_state (
              exchange, symbol, store, partition_name, record_count, first_time_us,
              last_time_us, crc32, price_scale, size_scale, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
            ON CONFLICT(exchange, symbol, store, partition_name) DO UPDATE SET
              record_count = excluded.record_count,
              first_time_us = excluded.first_time_us,
              last_time_us = excluded.last_time_us,
              crc32 = excluded.crc32,
              price_scale = excluded.price_scale,
              size_scale = excluded.size_scale,
              source_fingerprint = NULL,
              spike_filter = NULL,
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
            ],
        )
        .map(|_| ())
        .map_err(|error| format!("Cannot update the intraday partition table: {error}"))
}

/// The size scale a symbol's stored tick partitions use, when the table knows
/// one that differs from `size_scale`. Ticks of one symbol keep one size scale.
pub fn find_other_tick_size_scale(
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
            WHERE exchange = ? AND symbol = ? AND store = ? AND size_scale <> ?
            ORDER BY partition_name
            LIMIT 1
            ",
            params![exchange, symbol, PARTITION_STORE_TICKS, size_scale],
            |row| row.get::<_, u32>(0),
        )
        .optional()
        .map_err(|error| format!("Cannot read the intraday partition table: {error}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::intraday_format::{
        encode_tick_partition, tick_partition_bounds_us, IntradayPartitionSpec,
        INTRADAY_DEFAULT_PRICE_SCALE, TICK_SIDE_BUY,
    };

    // 1 October 2026 00:00:00 UTC: day 20,727 since 1 January 1970.
    const OCT_1_DAY: i64 = 20_727;
    const OCT_1_US: i64 = 1_790_812_800_000_000;

    fn sample_partition() -> (IntradayPartitionSpec, Vec<TickRecord>) {
        let (start, end) = tick_partition_bounds_us(OCT_1_US).unwrap();
        let spec = IntradayPartitionSpec {
            symbol: "ABC".to_string(),
            exchange: "XCH".to_string(),
            price_scale: INTRADAY_DEFAULT_PRICE_SCALE,
            size_scale: 1_000,
            partition_start_us: start,
            partition_end_us: end,
        };
        let records = vec![
            TickRecord {
                time_us: OCT_1_US + 5,
                price: 100,
                size: 1,
                flags: TICK_SIDE_BUY,
                sequence: 0,
            },
            TickRecord {
                time_us: OCT_1_US + 9,
                price: 101,
                size: 2,
                flags: 0,
                sequence: 0,
            },
        ];
        (spec, records)
    }

    #[test]
    fn partition_names_follow_the_utc_calendar() {
        assert_eq!(OCT_1_DAY * MICROS_PER_DAY, OCT_1_US);
        assert_eq!(
            tick_partition_names(OCT_1_DAY),
            Ok(("2026".to_string(), "20261001".to_string()))
        );
        assert_eq!(
            tick_partition_names(0),
            Ok(("1970".to_string(), "19700101".to_string()))
        );
        assert_eq!(
            tick_partition_names(-1),
            Ok(("1969".to_string(), "19691231".to_string()))
        );
        // 29 February 2028 is day 21,243.
        assert_eq!(
            tick_partition_names(21_243),
            Ok(("2028".to_string(), "20280229".to_string()))
        );
        assert_eq!(
            tick_partition_names(-719_162),
            Ok(("0001".to_string(), "00010101".to_string()))
        );
        assert!(tick_partition_names(-719_163).is_err());
        assert_eq!(
            tick_partition_names(2_932_896),
            Ok(("9999".to_string(), "99991231".to_string()))
        );
        assert!(tick_partition_names(2_932_897).is_err());
        assert_eq!(tick_day_number(OCT_1_US), OCT_1_DAY);
        assert_eq!(tick_day_number(OCT_1_US - 1), OCT_1_DAY - 1);
        assert_eq!(tick_day_number(-1), -1);
    }

    #[test]
    fn paths_follow_the_layout_and_refuse_unsafe_names() {
        let root = tempfile::tempdir().unwrap();
        let path = tick_partition_path(root.path(), "XCH", "M&M", OCT_1_DAY).unwrap();
        assert_eq!(
            path,
            root.path()
                .join("intraday")
                .join("ticks")
                .join("XCH")
                .join("M&M")
                .join("2026")
                .join("20261001.tkt")
        );
        // Asking for a path creates nothing.
        assert_eq!(fs::read_dir(root.path()).unwrap().count(), 0);
        assert_eq!(
            import_staging_directory(root.path()).unwrap(),
            root.path().join("intraday").join("import_staging")
        );
        for (exchange, symbol) in [("..", "ABC"), ("XCH", "A/B"), ("XCH", "CON"), ("", "ABC")] {
            assert!(tick_partition_path(root.path(), exchange, symbol, OCT_1_DAY).is_err());
        }
        // A folder where the file belongs is refused.
        fs::create_dir_all(&path).unwrap();
        assert!(tick_partition_path(root.path(), "XCH", "M&M", OCT_1_DAY).is_err());
    }

    #[test]
    fn files_are_written_whole_moved_into_place_and_read_back() {
        let root = tempfile::tempdir().unwrap();
        let (spec, records) = sample_partition();
        let bytes = encode_tick_partition(&spec, &records).unwrap();
        let staged = root.path().join("staged.tkt");
        let target = root.path().join("20261001.tkt");
        assert_eq!(read_tick_partition(&target), Ok(None));

        write_synced_file(&staged, &bytes).unwrap();
        replace_file(&staged, &target).unwrap();
        assert!(!staged.exists());
        let (header, read) = read_tick_partition(&target).unwrap().unwrap();
        assert_eq!(header.spec, spec);
        assert_eq!(read, records);

        // A move replaces an older file whole.
        let mut more = records.clone();
        more.push(TickRecord {
            time_us: OCT_1_US + 9,
            price: 102,
            size: 3,
            flags: 0,
            sequence: 1,
        });
        write_synced_file(&staged, &encode_tick_partition(&spec, &more).unwrap()).unwrap();
        replace_file(&staged, &target).unwrap();
        assert_eq!(read_tick_partition(&target).unwrap().unwrap().1, more);

        // A damaged file is reported with its path and is never returned.
        let mut damaged = fs::read(&target).unwrap();
        let last = damaged.len() - 1;
        damaged[last] ^= 1;
        fs::write(&target, &damaged).unwrap();
        let error = read_tick_partition(&target).unwrap_err();
        assert!(
            error.contains("is damaged") && error.contains("20261001.tkt"),
            "{error}"
        );
        fs::write(&target, &damaged[..100]).unwrap();
        assert!(read_tick_partition(&target)
            .unwrap_err()
            .contains("is damaged"));

        assert!(replace_file(&staged, &target)
            .unwrap_err()
            .contains("Cannot move"));
    }

    #[test]
    fn the_staging_folder_is_cleared_whole() {
        let root = tempfile::tempdir().unwrap();
        clear_import_staging(root.path()).unwrap();
        let staging = import_staging_directory(root.path()).unwrap();
        fs::create_dir_all(staging.join("inner")).unwrap();
        fs::write(staging.join("0.stg"), b"x").unwrap();
        fs::write(staging.join("inner").join("1.tkt"), b"y").unwrap();
        let ticks = root.path().join("intraday").join("ticks");
        fs::create_dir_all(&ticks).unwrap();
        clear_import_staging(root.path()).unwrap();
        assert!(!staging.exists());
        assert!(ticks.exists());
    }

    #[test]
    fn partition_state_rows_are_added_replaced_and_read() {
        let connection = Connection::open_in_memory().unwrap();
        ensure_partition_state_table(&connection).unwrap();
        ensure_partition_state_table(&connection).unwrap();
        let (spec, records) = sample_partition();
        let bytes = encode_tick_partition(&spec, &records).unwrap();
        let (header, read) = decode_tick_partition(&bytes).unwrap();
        let state = PartitionState::of_ticks(&header, &read).unwrap();
        assert_eq!(
            state,
            PartitionState {
                exchange: "XCH".to_string(),
                symbol: "ABC".to_string(),
                store: "ticks".to_string(),
                partition: "20261001".to_string(),
                record_count: 2,
                first_time_us: OCT_1_US + 5,
                last_time_us: OCT_1_US + 9,
                crc32: header.records_crc32,
                price_scale: 100_000_000,
                size_scale: 1_000,
            }
        );
        assert_eq!(
            read_partition_state(&connection, "XCH", "ABC", "ticks", "20261001"),
            Ok(None)
        );
        upsert_partition_state(&connection, &state).unwrap();
        assert_eq!(
            read_partition_state(&connection, "XCH", "ABC", "ticks", "20261001"),
            Ok(Some(state.clone()))
        );
        // A checksum above the signed 32-bit range is kept exactly.
        let changed = PartitionState {
            record_count: 3,
            crc32: u32::MAX,
            last_time_us: OCT_1_US + 11,
            ..state.clone()
        };
        upsert_partition_state(&connection, &changed).unwrap();
        assert_eq!(
            read_partition_state(&connection, "XCH", "ABC", "ticks", "20261001"),
            Ok(Some(changed))
        );
        let rows: i64 = connection
            .query_row("SELECT COUNT(*) FROM intraday_partition_state", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(rows, 1);

        assert_eq!(
            find_other_tick_size_scale(&connection, "XCH", "ABC", 1_000),
            Ok(None)
        );
        assert_eq!(
            find_other_tick_size_scale(&connection, "XCH", "ABC", 1),
            Ok(Some(1_000))
        );
        assert_eq!(
            find_other_tick_size_scale(&connection, "XCH", "OTHER", 1),
            Ok(None)
        );
        assert_eq!(
            find_other_tick_size_scale(&connection, "OTHER", "ABC", 1),
            Ok(None)
        );
    }
}
