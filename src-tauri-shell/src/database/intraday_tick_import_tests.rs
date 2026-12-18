// Tests of the tick CSV import (IEOD-01, phase I3).
//
// The fixture `fixtures/intraday_ticks_btcusd_cut.csv` is a cut of the owner's
// BTCUSD sample: 85 rows over five UTC days, with the midnight between two
// days, the 143449.0 bad tick, a row with no fraction of a second and prices
// with up to eight decimals. The expected files were worked out apart from
// this code, from the design's byte tables, with Python's Decimal, datetime
// and zlib.

use super::*;
use crate::database::intraday_format::{crc32, TICK_SIDE_BUY, TICK_SIDE_SELL, TICK_SIDE_UNKNOWN};
use crate::database::intraday_store::PARTITION_STORE_TICKS;
use crate::database::price_store_operation_lock::{
    test_price_store_scope, PRICE_STORE_OPERATION_BUSY_REASON,
};
use std::collections::BTreeMap;

const FIXTURE: &str = include_str!("fixtures/intraday_ticks_btcusd_cut.csv");
const FIXTURE_HEADER: &str = "product_symbol,price,size,timestamp,buyer_role";
// 1 October 2026 00:00:00 UTC in microseconds.
const OCT_1: i64 = 1_790_812_800_000_000;
const SECOND: i64 = 1_000_000;

/// Partition, records, first time, last time, CRC-32 of the records, file
/// length and CRC-32 of the whole file, for exchange `CRYPTO`.
const FIXTURE_DAYS: [(&str, u64, i64, i64, u32, usize, u32); 5] = [
    (
        "20261001",
        54,
        1_790_812_800_225_703,
        1_790_899_194_975_315,
        0xd6bd_5e22,
        1856,
        0x4b37_9d8d,
    ),
    (
        "20261002",
        11,
        1_790_899_201_870_849,
        1_790_899_209_470_606,
        0xc9e3_f4f7,
        480,
        0x5976_41ef,
    ),
    (
        "20261005",
        12,
        1_791_214_386_328_748,
        1_791_214_388_603_338,
        0x093e_e102,
        512,
        0xd2ef_5fcc,
    ),
    (
        "20261007",
        3,
        1_791_339_561_317_423,
        1_791_339_562_226_407,
        0x0c16_acba,
        224,
        0xa335_c718,
    ),
    (
        "20261017",
        5,
        1_792_271_418_656_827,
        1_792_271_422_462_813,
        0x88b3_5c8e,
        288,
        0xcd33_07e3,
    ),
];

/// One row of `intraday_partition_state`: exchange, symbol, partition, record
/// count, first time, last time, CRC-32, price scale, size scale, updated at.
type StateRow = (String, String, String, u64, i64, i64, u32, u32, u32, String);

struct TestDatabase {
    // The connection closes before the folder is removed.
    connection: Connection,
    folder: tempfile::TempDir,
    sources: tempfile::TempDir,
}

fn database() -> TestDatabase {
    let folder = tempfile::tempdir().unwrap();
    let connection = Connection::open(folder.path().join("market-data.sqlite3")).unwrap();
    connection
        .execute_batch(
            "CREATE TABLE settings (
               key TEXT PRIMARY KEY,
               value TEXT NOT NULL,
               updated_at TEXT NOT NULL DEFAULT (datetime('now'))
             );",
        )
        .unwrap();
    TestDatabase {
        connection,
        folder,
        sources: tempfile::tempdir().unwrap(),
    }
}

impl TestDatabase {
    fn root(&self) -> &Path {
        self.folder.path()
    }

    fn source(&self, name: &str, text: &str) -> PathBuf {
        let path = self.sources.path().join(name);
        fs::write(&path, text).unwrap();
        path
    }

    fn day_file(&self, exchange: &str, symbol: &str, partition: &str) -> PathBuf {
        self.root()
            .join("intraday")
            .join("ticks")
            .join(exchange)
            .join(symbol)
            .join(&partition[..4])
            .join(format!("{partition}.tkt"))
    }

    fn records(&self, exchange: &str, symbol: &str, partition: &str) -> Vec<TickRecord> {
        read_tick_partition(&self.day_file(exchange, symbol, partition))
            .unwrap()
            .unwrap()
            .1
    }

    fn setting(&self, key: &str) -> Option<String> {
        read_setting_value(&self.connection, key).unwrap()
    }

    /// Every state row: exchange, symbol, partition, records, first, last,
    /// CRC-32, price scale, size scale and update time.
    fn state_rows(&self) -> Vec<StateRow> {
        let table: i64 = self
            .connection
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE name = 'intraday_partition_state'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        if table == 0 {
            return Vec::new();
        }
        let mut statement = self
            .connection
            .prepare(
                "SELECT exchange, symbol, partition_name, record_count, first_time_us,
                        last_time_us, crc32, price_scale, size_scale, updated_at
                 FROM intraday_partition_state
                 WHERE store = 'ticks'
                 ORDER BY exchange, symbol, partition_name",
            )
            .unwrap();
        let rows = statement
            .query_map([], |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                    row.get(6)?,
                    row.get(7)?,
                    row.get(8)?,
                    row.get(9)?,
                ))
            })
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        rows
    }
}

/// Every folder and file under `<db>/intraday`, with each file's bytes.
/// Folders end with `/`.
fn tree(root: &Path) -> BTreeMap<String, Vec<u8>> {
    fn walk(directory: &Path, prefix: &str, entries: &mut BTreeMap<String, Vec<u8>>) {
        for entry in fs::read_dir(directory).unwrap() {
            let entry = entry.unwrap();
            let name = format!("{prefix}{}", entry.file_name().to_string_lossy());
            if entry.file_type().unwrap().is_dir() {
                entries.insert(format!("{name}/"), Vec::new());
                walk(&entry.path(), &format!("{name}/"), entries);
            } else {
                entries.insert(name, fs::read(entry.path()).unwrap());
            }
        }
    }
    let mut entries = BTreeMap::new();
    let intraday = root.join("intraday");
    if intraday.exists() {
        entries.insert("intraday/".to_string(), Vec::new());
        walk(&intraday, "intraday/", &mut entries);
    }
    entries
}

fn request(
    path: &Path,
    exchange: &str,
    symbol: Option<&str>,
    offset: i16,
    size_decimals: u32,
) -> TickImportRequest {
    TickImportRequest {
        csv_path: path.to_path_buf(),
        exchange: exchange.to_string(),
        options: TickCsvOptions {
            symbol: symbol.map(str::to_string),
            file_utc_offset_minutes: offset,
            size_decimals,
        },
    }
}

/// The limits of an import that stores ticks and leaves the 1-minute bars
/// out, so that these tests see the tick store alone. The bars an import
/// builds are tested in `intraday_bar_import_tests.rs`.
fn ticks_only() -> TickImportLimits {
    TickImportLimits {
        skip_bar_build: true,
        ..TickImportLimits::default()
    }
}

fn import(
    database: &TestDatabase,
    request: &TickImportRequest,
) -> Result<TickImportReport, String> {
    import_with_limits(database, request, &ticks_only())
}

fn import_with_limits(
    database: &TestDatabase,
    request: &TickImportRequest,
    limits: &TickImportLimits,
) -> Result<TickImportReport, String> {
    import_tick_csv_with_limits(
        database.root(),
        &database.connection,
        request,
        &AtomicBool::new(false),
        &mut |_| {},
        limits,
    )
}

fn fixture_rows() -> Vec<&'static str> {
    let mut lines = FIXTURE.lines();
    assert_eq!(lines.next(), Some(FIXTURE_HEADER));
    lines.collect()
}

fn csv_of(rows: &[&str]) -> String {
    let mut text = format!("{FIXTURE_HEADER}\n");
    for row in rows {
        text.push_str(row);
        text.push('\n');
    }
    text
}

fn import_fixture(database: &TestDatabase) -> TickImportReport {
    let path = database.source("fixture.csv", FIXTURE);
    import(database, &request(&path, "crypto", None, 0, 0)).unwrap()
}

fn tick(time_us: i64, price: i64, size: u64, flags: u32, sequence: u32) -> TickRecord {
    TickRecord {
        time_us,
        price,
        size,
        flags,
        sequence,
    }
}

fn assert_refused<T: std::fmt::Debug>(result: Result<T, String>, expected: &str) {
    let error = result.expect_err("the import must be refused");
    assert!(
        error.contains(expected),
        "expected an error containing {expected:?}, got {error:?}"
    );
}

#[test]
fn the_sample_cut_is_stored_as_the_design_says() {
    let _scope = test_price_store_scope();
    let database = database();
    assert_eq!(fixture_rows().len(), 85);
    let report = import_fixture(&database);
    assert_eq!(
        report,
        TickImportReport {
            cancelled: false,
            exchange: "CRYPTO".to_string(),
            rows_read: 85,
            rows_stored: 85,
            rows_duplicate: 0,
            rows_rejected: 0,
            rows_out_of_order: 0,
            rejected: Vec::new(),
            first_time_us: Some(1_790_812_800_225_703),
            last_time_us: Some(1_792_271_422_462_813),
            symbols: vec![TickImportSymbolSummary {
                symbol: "BTCUSD".to_string(),
                rows_stored: 85,
                rows_duplicate: 0,
                first_time_us: 1_790_812_800_225_703,
                last_time_us: 1_792_271_422_462_813,
            }],
            partitions_written: 5,
            partitions_unchanged: 0,
            market_time_zone_set: Some("+00:00".to_string()),
            bars: BarRefreshReport::default(),
        }
    );

    // The folder layout of design section 4.2, and nothing else.
    let mut expected_entries = vec![
        "intraday/".to_string(),
        "intraday/ticks/".to_string(),
        "intraday/ticks/CRYPTO/".to_string(),
        "intraday/ticks/CRYPTO/BTCUSD/".to_string(),
        "intraday/ticks/CRYPTO/BTCUSD/2026/".to_string(),
    ];
    for (partition, ..) in FIXTURE_DAYS {
        expected_entries.push(format!("intraday/ticks/CRYPTO/BTCUSD/2026/{partition}.tkt"));
    }
    let stored = tree(database.root());
    assert_eq!(stored.keys().cloned().collect::<Vec<_>>(), expected_entries);

    // Every day file is byte for byte the file worked out apart from this code.
    let state_rows = database.state_rows();
    assert_eq!(state_rows.len(), 5);
    for (index, (partition, count, first, last, records_crc32, length, file_crc32)) in
        FIXTURE_DAYS.into_iter().enumerate()
    {
        let bytes = &stored[&format!("intraday/ticks/CRYPTO/BTCUSD/2026/{partition}.tkt")];
        assert_eq!(bytes.len(), length, "{partition}");
        assert_eq!(crc32(bytes), file_crc32, "{partition}");
        let (header, records) = decode_tick_partition(bytes).unwrap();
        assert_eq!(header.record_count, count);
        assert_eq!(header.records_crc32, records_crc32);
        assert_eq!(header.spec.symbol, "BTCUSD");
        assert_eq!(header.spec.exchange, "CRYPTO");
        assert_eq!(
            (header.spec.price_scale, header.spec.size_scale),
            (100_000_000, 1)
        );
        assert_eq!(records.first().unwrap().time_us, first);
        assert_eq!(records.last().unwrap().time_us, last);
        let row = &state_rows[index];
        assert_eq!(
            (
                row.0.as_str(),
                row.1.as_str(),
                row.2.as_str(),
                row.3,
                row.4,
                row.5,
                row.6,
                row.7,
                row.8
            ),
            (
                "CRYPTO",
                "BTCUSD",
                partition,
                count,
                first,
                last,
                records_crc32,
                100_000_000,
                1
            )
        );
    }

    // Single rows, read by hand from the sample.
    let first_day = database.records("CRYPTO", "BTCUSD", "20261001");
    // BTCUSD,83576.5,10.0,2026-10-01 00:00:00.225703,maker
    assert_eq!(
        first_day[0],
        tick(OCT_1 + 225_703, 8_357_650_000_000, 10, TICK_SIDE_SELL, 0)
    );
    // BTCUSD,83577.0,2.0,2026-10-01 00:00:02.078787,taker
    assert_eq!(
        first_day[3],
        tick(
            OCT_1 + 2 * SECOND + 78_787,
            8_357_700_000_000,
            2,
            TICK_SIDE_BUY,
            0
        )
    );
    // The bad tick is stored as the file gives it. Leaving it out of bars is
    // the spike filter's work in a later phase.
    // BTCUSD,143449.0,1.0,2026-10-05 15:33:06.362799,maker
    let spike_time = OCT_1 + 4 * MICROS_PER_DAY + (15 * 3_600 + 33 * 60 + 6) * SECOND + 362_799;
    assert!(database
        .records("CRYPTO", "BTCUSD", "20261005")
        .contains(&tick(spike_time, 14_344_900_000_000, 1, TICK_SIDE_SELL, 0)));
    // BTCUSD,84033.0,5.0,2026-10-07 02:19:22,maker
    let whole_second = OCT_1 + 6 * MICROS_PER_DAY + (2 * 3_600 + 19 * 60 + 22) * SECOND;
    assert_eq!(
        database.records("CRYPTO", "BTCUSD", "20261007")[1],
        tick(whole_second, 8_403_300_000_000, 5, TICK_SIDE_SELL, 0)
    );
    // BTCUSD,81591.29083934,35.0,2026-10-17 21:10:20.892153,maker
    let eight_decimals =
        OCT_1 + 16 * MICROS_PER_DAY + (21 * 3_600 + 10 * 60 + 20) * SECOND + 892_153;
    assert_eq!(
        database.records("CRYPTO", "BTCUSD", "20261017")[1],
        tick(eight_decimals, 8_159_129_083_934, 35, TICK_SIDE_SELL, 0)
    );

    assert_eq!(
        database.setting(INTRADAY_MARKET_TIME_ZONE_KEY).as_deref(),
        Some("+00:00")
    );
}

#[test]
fn a_second_import_of_the_same_file_changes_nothing() {
    let _scope = test_price_store_scope();
    let database = database();
    import_fixture(&database);
    let before = tree(database.root());
    database
        .connection
        .execute(
            "UPDATE intraday_partition_state SET updated_at = 'first import'",
            [],
        )
        .unwrap();
    let rows_before = database.state_rows();

    let report = import_fixture(&database);
    assert_eq!(
        (
            report.rows_read,
            report.rows_stored,
            report.rows_duplicate,
            report.rows_rejected
        ),
        (85, 0, 85, 0)
    );
    assert_eq!(
        (report.partitions_written, report.partitions_unchanged),
        (0, 5)
    );
    assert_eq!(report.market_time_zone_set, None);
    assert_eq!(report.symbols[0].rows_duplicate, 85);
    assert_eq!(tree(database.root()), before);
    // No row of the table was written again.
    assert_eq!(database.state_rows(), rows_before);
    assert!(rows_before.iter().all(|row| row.9 == "first import"));
}

#[test]
fn a_cancel_leaves_no_partial_file() {
    let _scope = test_price_store_scope();

    // Cancelled before the first row: nothing is created at all.
    let database = database();
    let path = database.source("fixture.csv", FIXTURE);
    let cancel = AtomicBool::new(true);
    let report = import_tick_csv(
        database.root(),
        &database.connection,
        &request(&path, "CRYPTO", None, 0, 0),
        &cancel,
        &mut |_| {},
    )
    .unwrap();
    assert!(report.cancelled);
    assert_eq!((report.rows_read, report.rows_stored), (0, 0));
    assert!(tree(database.root()).is_empty());
    assert_eq!(database.setting(INTRADAY_MARKET_TIME_ZONE_KEY), None);

    // Cancelled while reading, after trades were moved to staging files.
    let mut text = String::from("symbol,price,size,timestamp\n");
    for second in 0..70_000 {
        text.push_str(&format!(
            "ABC,100,1,2026-10-01 {:02}:{:02}:{:02}\n",
            second / 3_600,
            second / 60 % 60,
            second % 60
        ));
    }
    let long_path = database.source("long.csv", &text);
    let cancel = AtomicBool::new(false);
    let mut staged_seen = false;
    let staging_file = database
        .root()
        .join("intraday")
        .join("import_staging")
        .join("0.stg");
    let report = import_tick_csv_with_limits(
        database.root(),
        &database.connection,
        &request(&long_path, "XCH", None, 0, 0),
        &cancel,
        &mut |progress| {
            if progress.phase == TickImportPhase::Reading && progress.rows_read == 65_536 {
                staged_seen = staging_file.is_file();
                cancel.store(true, Ordering::Relaxed);
            }
        },
        &TickImportLimits {
            max_buffered_rows: 10_000,
            ..ticks_only()
        },
    )
    .unwrap();
    assert!(
        staged_seen,
        "trades must have been in a staging file at the cancel"
    );
    assert!(report.cancelled);
    assert_eq!(
        (
            report.rows_read,
            report.rows_stored,
            report.partitions_written
        ),
        (65_536, 0, 0)
    );
    assert!(tree(database.root()).is_empty());
    assert!(database.state_rows().is_empty());

    // Cancelled while preparing, with finished day files waiting in staging:
    // a store that already holds data stays byte for byte as it was.
    let rows = fixture_rows();
    let first_part = database.source("part.csv", &csv_of(&rows[..20]));
    let first = import(&database, &request(&first_part, "CRYPTO", None, 0, 0)).unwrap();
    assert_eq!((first.rows_stored, first.partitions_written), (20, 1));
    let before = tree(database.root());
    let rows_before = database.state_rows();
    let cancel = AtomicBool::new(false);
    let mut prepared_seen = 0;
    let mut most_prepared = 0;
    let staging = database.root().join("intraday").join("import_staging");
    let report = import_tick_csv(
        database.root(),
        &database.connection,
        &request(&path, "CRYPTO", None, 0, 0),
        &cancel,
        &mut |progress| {
            if progress.phase == TickImportPhase::Preparing {
                most_prepared = most_prepared.max(progress.partitions_done);
                if progress.partitions_done == 2 {
                    prepared_seen = fs::read_dir(&staging).unwrap().count();
                    cancel.store(true, Ordering::Relaxed);
                }
            }
        },
    )
    .unwrap();
    assert_eq!(
        prepared_seen, 2,
        "two finished day files must have been waiting"
    );
    assert!(report.cancelled);
    assert_eq!(
        most_prepared, 2,
        "the import must stop at the next day, not prepare the rest first"
    );
    assert_eq!(
        (
            report.rows_read,
            report.rows_stored,
            report.partitions_written
        ),
        (85, 0, 0)
    );
    assert_eq!(tree(database.root()), before);
    assert_eq!(database.state_rows(), rows_before);

    // The same import, not cancelled, then finishes the store.
    let report = import(&database, &request(&path, "CRYPTO", None, 0, 0)).unwrap();
    assert_eq!((report.rows_stored, report.rows_duplicate), (65, 20));
    assert_eq!(
        (report.partitions_written, report.partitions_unchanged),
        (5, 0)
    );
    let whole = self::database();
    import_fixture(&whole);
    assert_eq!(tree(database.root()), tree(whole.root()));
}

#[test]
fn rows_are_sorted_and_rows_at_the_same_time_keep_their_file_order() {
    let _scope = test_price_store_scope();
    let database = database();
    let path = database.source(
        "unsorted.csv",
        "symbol,price,size,timestamp,side\n\
         ABC,105,1,2026-10-01 00:00:05,buy\n\
         ABC,103,1,2026-10-01 00:00:03,sell\n\
         ABC,201,1,2026-10-02 00:00:01,buy\n\
         ABC,103.5,2,2026-10-01 00:00:03,buy\n\
         ABC,101,1,2026-10-01 00:00:01,\n\
         ABC,103.25,3,2026-10-01 00:00:03,sell\n\
         ABC,105,1,2026-10-01 00:00:05,sell\n",
    );
    let report = import(&database, &request(&path, "XCH", None, 0, 0)).unwrap();
    assert_eq!(
        (
            report.rows_read,
            report.rows_stored,
            report.rows_out_of_order
        ),
        (7, 7, 5)
    );
    assert_eq!(report.first_time_us, Some(OCT_1 + SECOND));
    assert_eq!(report.last_time_us, Some(OCT_1 + MICROS_PER_DAY + SECOND));
    assert_eq!(
        database.records("XCH", "ABC", "20261001"),
        vec![
            tick(OCT_1 + SECOND, 10_100_000_000, 1, TICK_SIDE_UNKNOWN, 0),
            tick(OCT_1 + 3 * SECOND, 10_300_000_000, 1, TICK_SIDE_SELL, 0),
            tick(OCT_1 + 3 * SECOND, 10_350_000_000, 2, TICK_SIDE_BUY, 1),
            tick(OCT_1 + 3 * SECOND, 10_325_000_000, 3, TICK_SIDE_SELL, 2),
            tick(OCT_1 + 5 * SECOND, 10_500_000_000, 1, TICK_SIDE_BUY, 0),
            tick(OCT_1 + 5 * SECOND, 10_500_000_000, 1, TICK_SIDE_SELL, 1),
        ]
    );
    assert_eq!(
        database.records("XCH", "ABC", "20261002"),
        vec![tick(
            OCT_1 + MICROS_PER_DAY + SECOND,
            20_100_000_000,
            1,
            TICK_SIDE_BUY,
            0
        )]
    );
}

#[test]
fn repeated_trades_in_a_file_are_kept_and_a_second_import_adds_none() {
    let _scope = test_price_store_scope();
    let database = database();
    let three = "symbol,price,size,timestamp,side\n\
                 ABC,100,1,2026-10-01 00:00:01,buy\n\
                 ABC,100,1,2026-10-01 00:00:01,buy\n\
                 ABC,100,2,2026-10-01 00:00:01,buy\n\
                 ABC,100,1,2026-10-01 00:00:01,buy\n";
    let path = database.source("three.csv", three);
    let report = import(&database, &request(&path, "XCH", None, 0, 0)).unwrap();
    assert_eq!((report.rows_stored, report.rows_duplicate), (4, 0));
    let stored = vec![
        tick(OCT_1 + SECOND, 10_000_000_000, 1, TICK_SIDE_BUY, 0),
        tick(OCT_1 + SECOND, 10_000_000_000, 1, TICK_SIDE_BUY, 1),
        tick(OCT_1 + SECOND, 10_000_000_000, 2, TICK_SIDE_BUY, 2),
        tick(OCT_1 + SECOND, 10_000_000_000, 1, TICK_SIDE_BUY, 3),
    ];
    assert_eq!(database.records("XCH", "ABC", "20261001"), stored);

    let before = tree(database.root());
    let report = import(&database, &request(&path, "XCH", None, 0, 0)).unwrap();
    assert_eq!(
        (
            report.rows_stored,
            report.rows_duplicate,
            report.partitions_written
        ),
        (0, 4, 0)
    );
    assert_eq!(tree(database.root()), before);

    // A file with four copies adds the one copy the store does not have, and a
    // trade that differs only in its side is another trade.
    let four = database.source(
        "four.csv",
        "symbol,price,size,timestamp,side\n\
         ABC,100,1,2026-10-01 00:00:01,buy\n\
         ABC,100,1,2026-10-01 00:00:01,buy\n\
         ABC,100,1,2026-10-01 00:00:01,sell\n\
         ABC,100,1,2026-10-01 00:00:01,buy\n\
         ABC,100,1,2026-10-01 00:00:01,buy\n",
    );
    let report = import(&database, &request(&four, "XCH", None, 0, 0)).unwrap();
    assert_eq!(
        (
            report.rows_stored,
            report.rows_duplicate,
            report.partitions_written
        ),
        (2, 3, 1)
    );
    let mut expected = stored;
    expected.push(tick(OCT_1 + SECOND, 10_000_000_000, 1, TICK_SIDE_SELL, 4));
    expected.push(tick(OCT_1 + SECOND, 10_000_000_000, 1, TICK_SIDE_BUY, 5));
    assert_eq!(database.records("XCH", "ABC", "20261001"), expected);
}

#[test]
fn two_overlapping_files_give_the_store_of_one_whole_import() {
    let _scope = test_price_store_scope();
    let rows = fixture_rows();
    let parts = database();
    let first = parts.source("first.csv", &csv_of(&rows[..60]));
    let second = parts.source("second.csv", &csv_of(&rows[40..]));
    let report = import(&parts, &request(&first, "CRYPTO", None, 0, 0)).unwrap();
    assert_eq!((report.rows_stored, report.rows_duplicate), (60, 0));
    let report = import(&parts, &request(&second, "CRYPTO", None, 0, 0)).unwrap();
    assert_eq!(
        (report.rows_read, report.rows_stored, report.rows_duplicate),
        (45, 25, 20)
    );
    // Rows 40 to 59 lie in the first two days; only those days were read again.
    assert_eq!(
        (report.partitions_written, report.partitions_unchanged),
        (4, 1)
    );

    let whole = database();
    import_fixture(&whole);
    assert_eq!(tree(parts.root()), tree(whole.root()));
    let strip = |rows: Vec<StateRow>| {
        rows.into_iter()
            .map(|row| {
                (
                    row.0, row.1, row.2, row.3, row.4, row.5, row.6, row.7, row.8,
                )
            })
            .collect::<Vec<_>>()
    };
    assert_eq!(strip(parts.state_rows()), strip(whole.state_rows()));

    // The later part first, then the earlier part: the same store again.
    let reversed = database();
    let first = reversed.source("first.csv", &csv_of(&rows[..60]));
    let second = reversed.source("second.csv", &csv_of(&rows[40..]));
    import(&reversed, &request(&second, "CRYPTO", None, 0, 0)).unwrap();
    let report = import(&reversed, &request(&first, "CRYPTO", None, 0, 0)).unwrap();
    assert_eq!((report.rows_stored, report.rows_duplicate), (40, 20));
    assert_eq!(tree(reversed.root()), tree(whole.root()));
}

#[test]
fn the_files_time_zone_decides_the_utc_day_and_the_first_import_sets_the_market_clock() {
    let _scope = test_price_store_scope();
    let database = database();
    let path = database.source(
        "local.csv",
        "date,time,price,volume\n\
         2026-10-01,00:10:00,100,5\n\
         2026-10-01,05:29:59.999999,101,5\n\
         2026-10-01,05:30:00,102,5\n",
    );
    // The file's clock is 5 hours 30 minutes ahead of UTC.
    let report = import(&database, &request(&path, "xch", Some("abc"), 330, 0)).unwrap();
    assert_eq!(report.market_time_zone_set.as_deref(), Some("+05:30"));
    assert_eq!(report.rows_stored, 3);
    assert_eq!(
        database.records("XCH", "ABC", "20260930"),
        vec![
            tick(
                OCT_1 - 320 * 60 * SECOND,
                10_000_000_000,
                5,
                TICK_SIDE_UNKNOWN,
                0
            ),
            tick(OCT_1 - 1, 10_100_000_000, 5, TICK_SIDE_UNKNOWN, 0),
        ]
    );
    assert_eq!(
        database.records("XCH", "ABC", "20261001"),
        vec![tick(OCT_1, 10_200_000_000, 5, TICK_SIDE_UNKNOWN, 0)]
    );
    assert_eq!(
        database.setting(INTRADAY_MARKET_TIME_ZONE_KEY).as_deref(),
        Some("+05:30")
    );

    // A later file on another clock is stored by its own clock and leaves the
    // market time zone as it is.
    let utc = database.source(
        "utc.csv",
        "date,time,price,volume\n2026-10-01,00:10:00,103,5\n",
    );
    let report = import(&database, &request(&utc, "XCH", Some("ABC"), 0, 0)).unwrap();
    assert_eq!(report.market_time_zone_set, None);
    assert_eq!(
        database.setting(INTRADAY_MARKET_TIME_ZONE_KEY).as_deref(),
        Some("+05:30")
    );
    assert_eq!(
        database.records("XCH", "ABC", "20261001"),
        vec![
            tick(OCT_1, 10_200_000_000, 5, TICK_SIDE_UNKNOWN, 0),
            tick(
                OCT_1 + 600 * SECOND,
                10_300_000_000,
                5,
                TICK_SIDE_UNKNOWN,
                0
            ),
        ]
    );
}

#[test]
fn rejected_rows_are_counted_and_listed_with_their_lines() {
    let _scope = test_price_store_scope();
    let database = database();
    let path = database.source(
        "mixed.csv",
        "symbol,price,size,timestamp\n\
         ABC,100,1,2026-10-01 00:00:01\n\
         ABC,0,1,2026-10-01 00:00:02\n\
         ABC,-5,1,2026-10-01 00:00:03\n\
         ABC,100,-1,2026-10-01 00:00:04\n\
         ABC,abc,1,2026-10-01 00:00:05\n\
         ABC,100,1,2026-02-30 00:00:06\n\
         ABC,100,0.5,2026-10-01 00:00:07\n\
         A/B,100,1,2026-10-01 00:00:08\n\
         ABC,100\n\
         ABC,101,2,2026-10-01 00:00:10\n",
    );
    let report = import(&database, &request(&path, "XCH", None, 0, 0)).unwrap();
    assert_eq!(
        (
            report.rows_read,
            report.rows_stored,
            report.rows_duplicate,
            report.rows_rejected
        ),
        (10, 2, 0, 8)
    );
    let listed: Vec<(u64, &str)> = report
        .rejected
        .iter()
        .map(|row| (row.line, row.reason.as_str()))
        .collect();
    let expected = [
        (3, "zero or negative"),
        (4, "zero or negative"),
        (5, "is negative"),
        (6, "is not a number"),
        (7, "cannot be read"),
        (8, "more than 0 decimals"),
        (9, "folder name"),
        (10, "no size field"),
    ];
    assert_eq!(listed.len(), expected.len());
    for ((line, reason), (expected_line, expected_reason)) in listed.iter().zip(expected) {
        assert_eq!(*line, expected_line);
        assert!(reason.contains(expected_reason), "{reason}");
    }
    assert_eq!(
        database.records("XCH", "ABC", "20261001"),
        vec![
            tick(OCT_1 + SECOND, 10_000_000_000, 1, TICK_SIDE_UNKNOWN, 0),
            tick(OCT_1 + 10 * SECOND, 10_100_000_000, 2, TICK_SIDE_UNKNOWN, 0),
        ]
    );

    // The list stops at its limit; the count does not.
    let mut text = String::from("symbol,price,size,timestamp\n");
    for _ in 0..250 {
        text.push_str("ABC,0,1,2026-10-01 00:00:02\n");
    }
    let bad = database.source("bad.csv", &text);
    let before = tree(database.root());
    let report = import(&database, &request(&bad, "XCH", None, 0, 0)).unwrap();
    assert_eq!(
        (report.rows_read, report.rows_rejected, report.rows_stored),
        (250, 250, 0)
    );
    assert_eq!(report.rejected.len(), TICK_IMPORT_LISTED_REJECTIONS);
    assert_eq!(report.rejected.last().unwrap().line, 201);
    assert_eq!((report.first_time_us, report.last_time_us), (None, None));
    assert_eq!(tree(database.root()), before);

    // A file with no row that can be stored creates nothing and sets no clock.
    let empty = self::database();
    let report = import(&empty, &request(&bad, "XCH", None, 0, 0)).unwrap();
    assert_eq!(report.market_time_zone_set, None);
    assert!(report.symbols.is_empty());
    assert!(tree(empty.root()).is_empty());
    assert_eq!(empty.setting(INTRADAY_MARKET_TIME_ZONE_KEY), None);
}

#[test]
fn symbols_come_from_the_file_or_from_the_one_name_given() {
    let _scope = test_price_store_scope();
    let database = database();
    let path = database.source(
        "two.csv",
        "ticker,price,quantity,timestamp\n\
         xyz,50,1,2026-10-01 00:00:02\n\
         Abc,100,1,2026-10-01 00:00:01\n\
         XYZ,51,1,2026-10-02 00:00:02\n",
    );
    let report = import(&database, &request(&path, "XCH", None, 0, 0)).unwrap();
    assert_eq!(
        report.symbols,
        vec![
            TickImportSymbolSummary {
                symbol: "ABC".to_string(),
                rows_stored: 1,
                rows_duplicate: 0,
                first_time_us: OCT_1 + SECOND,
                last_time_us: OCT_1 + SECOND,
            },
            TickImportSymbolSummary {
                symbol: "XYZ".to_string(),
                rows_stored: 2,
                rows_duplicate: 0,
                first_time_us: OCT_1 + 2 * SECOND,
                last_time_us: OCT_1 + MICROS_PER_DAY + 2 * SECOND,
            },
        ]
    );
    // Each symbol has its own clock for "out of order".
    assert_eq!(report.rows_out_of_order, 0);
    assert_eq!(report.partitions_written, 3);
    assert_eq!(database.records("XCH", "ABC", "20261001").len(), 1);
    assert_eq!(database.records("XCH", "XYZ", "20261001").len(), 1);
    assert_eq!(database.records("XCH", "XYZ", "20261002").len(), 1);

    // Under one given name, a file may hold one symbol only.
    let report = import(&database, &request(&path, "XCH", Some("one"), 0, 0)).unwrap();
    assert_eq!((report.rows_stored, report.rows_rejected), (2, 1));
    assert_eq!(report.rejected[0].line, 3);
    assert_eq!(report.symbols.len(), 1);
    assert_eq!(report.symbols[0].symbol, "ONE");
    assert_eq!(database.records("XCH", "ONE", "20261001").len(), 1);
    assert_eq!(database.records("XCH", "ONE", "20261002").len(), 1);

    // A file with no symbol column needs the name.
    let plain = database.source(
        "plain.csv",
        "price,size,timestamp\n7,1,2026-10-01 00:00:01\n",
    );
    assert_refused(
        import(&database, &request(&plain, "XCH", None, 0, 0)),
        "a symbol column",
    );
    let report = import(&database, &request(&plain, "XCH", Some("nifty 50"), 0, 0)).unwrap();
    assert_eq!(report.symbols[0].symbol, "NIFTY 50");
    assert_eq!(
        database.records("XCH", "NIFTY 50", "20261001"),
        vec![tick(OCT_1 + SECOND, 700_000_000, 1, TICK_SIDE_UNKNOWN, 0)]
    );
}

#[test]
fn size_decimals_are_stored_and_stay_the_same_for_a_symbol() {
    let _scope = test_price_store_scope();
    let database = database();
    let path = database.source(
        "fraction.csv",
        "symbol,price,size,timestamp\n\
         ABC,100,0.125,2026-10-01 00:00:01\n\
         ABC,100,2,2026-10-01 00:00:02\n",
    );
    let report = import(&database, &request(&path, "XCH", None, 0, 3)).unwrap();
    assert_eq!(report.rows_stored, 2);
    let (header, records) = read_tick_partition(&database.day_file("XCH", "ABC", "20261001"))
        .unwrap()
        .unwrap();
    assert_eq!(header.spec.size_scale, 1_000);
    assert_eq!((records[0].size, records[1].size), (125, 2_000));
    assert_eq!(database.state_rows()[0].8, 1_000);

    // Another day of the same symbol with other size decimals is refused by
    // the table, before any file is read.
    let before = tree(database.root());
    let next_day = database.source(
        "next.csv",
        "symbol,price,size,timestamp\nABC,100,2,2026-10-02 00:00:02\n",
    );
    assert_refused(
        import(&database, &request(&next_day, "XCH", None, 0, 0)),
        "ABC on XCH already has ticks or bars stored with 3 size decimals, and this import asks for 0",
    );
    assert_eq!(tree(database.root()), before);

    // With the table's row gone, the day file itself still refuses it.
    database
        .connection
        .execute("DELETE FROM intraday_partition_state", [])
        .unwrap();
    let same_day = database.source(
        "same.csv",
        "symbol,price,size,timestamp\nABC,100,2,2026-10-01 00:00:03\n",
    );
    assert_refused(
        import(&database, &request(&same_day, "XCH", None, 0, 0)),
        "already has ticks or bars stored with 3 size decimals",
    );
    assert_eq!(tree(database.root()), before);

    // Another symbol, or the same name on another exchange, is free to differ.
    let other = database.source(
        "other.csv",
        "symbol,price,size,timestamp\nXYZ,100,2,2026-10-01 00:00:03\n",
    );
    import(&database, &request(&other, "XCH", None, 0, 0)).unwrap();
    import(&database, &request(&same_day, "OTHER", None, 0, 0)).unwrap();
    // And the same size decimals go on working.
    let report = import(&database, &request(&same_day, "XCH", None, 0, 3)).unwrap();
    assert_eq!(report.rows_stored, 1);
    assert_eq!(database.records("XCH", "ABC", "20261001").len(), 3);
}

#[test]
fn a_damaged_or_misplaced_day_file_stops_the_import_and_nothing_changes() {
    let _scope = test_price_store_scope();
    let database = database();
    import_fixture(&database);
    let more = database.source(
        "more.csv",
        &csv_of(&[
            "BTCUSD,84000.5,1.0,2026-10-02 12:00:00.000001,taker",
            "BTCUSD,85000.5,1.0,2026-10-05 12:00:00.000001,taker",
        ]),
    );

    // One changed byte in the records of 5 October.
    let damaged_file = database.day_file("CRYPTO", "BTCUSD", "20261005");
    let good = fs::read(&damaged_file).unwrap();
    let mut damaged = good.clone();
    damaged[200] ^= 0x40;
    fs::write(&damaged_file, &damaged).unwrap();
    let before = tree(database.root());
    let rows_before = database.state_rows();
    assert_refused(
        import(&database, &request(&more, "CRYPTO", None, 0, 0)),
        "20261005.tkt is damaged",
    );
    // 2 October was merged before the damage was met, and still it is unchanged.
    assert_eq!(tree(database.root()), before);
    assert_eq!(database.state_rows(), rows_before);

    // One changed byte in the header.
    let mut damaged = good.clone();
    damaged[20] ^= 0x01;
    fs::write(&damaged_file, &damaged).unwrap();
    assert_refused(
        import(&database, &request(&more, "CRYPTO", None, 0, 0)),
        "20261005.tkt is damaged",
    );

    // A file cut short.
    fs::write(&damaged_file, &good[..good.len() - 7]).unwrap();
    assert_refused(
        import(&database, &request(&more, "CRYPTO", None, 0, 0)),
        "20261005.tkt is damaged",
    );

    // A whole and valid file of another day in this day's place.
    fs::copy(
        database.day_file("CRYPTO", "BTCUSD", "20261007"),
        &damaged_file,
    )
    .unwrap();
    assert_refused(
        import(&database, &request(&more, "CRYPTO", None, 0, 0)),
        "does not belong where it is stored",
    );

    // With the good file back, the import goes through.
    fs::write(&damaged_file, &good).unwrap();
    let report = import(&database, &request(&more, "CRYPTO", None, 0, 0)).unwrap();
    assert_eq!((report.rows_stored, report.partitions_written), (2, 2));
    assert_eq!(database.records("CRYPTO", "BTCUSD", "20261005").len(), 13);

    // A folder where a day file belongs is refused, too.
    let fresh = self::database();
    fs::create_dir_all(fresh.day_file("CRYPTO", "BTCUSD", "20261002")).unwrap();
    let before = tree(fresh.root());
    let path = fresh.source("fixture.csv", FIXTURE);
    assert_refused(
        import(&fresh, &request(&path, "CRYPTO", None, 0, 0)),
        "Unexpected storage path type",
    );
    assert_eq!(tree(fresh.root()), before);
}

#[test]
fn a_failure_while_saving_leaves_whole_files_and_a_true_table() {
    let _scope = test_price_store_scope();
    let database = database();
    let rows = fixture_rows();
    let part = database.source("part.csv", &csv_of(&rows[..20]));
    import(&database, &request(&part, "CRYPTO", None, 0, 0)).unwrap();
    let path = database.source("fixture.csv", FIXTURE);
    let result = import_with_limits(
        &database,
        &request(&path, "CRYPTO", None, 0, 0),
        &TickImportLimits {
            fail_publish_after: Some(2),
            ..ticks_only()
        },
    );
    assert_refused(result, "2 of 5 day files were saved whole");

    // The first two days are saved whole; the other three do not exist.
    let whole = self::database();
    import_fixture(&whole);
    let whole_tree = tree(whole.root());
    let stored = tree(database.root());
    let files: Vec<&String> = stored
        .keys()
        .filter(|name| name.ends_with(".tkt"))
        .collect();
    assert_eq!(
        files,
        [
            "intraday/ticks/CRYPTO/BTCUSD/2026/20261001.tkt",
            "intraday/ticks/CRYPTO/BTCUSD/2026/20261002.tkt"
        ]
    );
    for name in files {
        assert_eq!(stored[name], whole_tree[name]);
    }
    assert!(!stored.keys().any(|name| name.contains("import_staging")));
    // The table lists exactly the files on the disk.
    let listed: Vec<(String, u64, u32)> = database
        .state_rows()
        .into_iter()
        .map(|row| (row.2, row.3, row.6))
        .collect();
    assert_eq!(
        listed,
        [
            ("20261001".to_string(), 54, 0xd6bd_5e22),
            ("20261002".to_string(), 11, 0xc9e3_f4f7)
        ]
    );

    // The same import again finishes the work.
    let report = import(&database, &request(&path, "CRYPTO", None, 0, 0)).unwrap();
    assert_eq!((report.rows_stored, report.rows_duplicate), (20, 65));
    assert_eq!(
        (report.partitions_written, report.partitions_unchanged),
        (3, 2)
    );
    assert_eq!(tree(database.root()), whole_tree);
}

#[test]
fn the_import_holds_the_price_store_lock_and_gives_it_back() {
    let _scope = test_price_store_scope();
    let database = database();
    let path = database.source("fixture.csv", FIXTURE);
    let other_write =
        try_acquire_price_store_operation(PriceStoreOperationKind::ManualImport).unwrap();
    let error = import(&database, &request(&path, "CRYPTO", None, 0, 0)).unwrap_err();
    assert!(
        error.starts_with(PRICE_STORE_OPERATION_BUSY_REASON),
        "{error}"
    );
    assert!(tree(database.root()).is_empty());
    drop(other_write);

    // While the import runs, no other write to the price store can start.
    let mut busy_during_import = Vec::new();
    import_tick_csv(
        database.root(),
        &database.connection,
        &request(&path, "CRYPTO", None, 0, 0),
        &AtomicBool::new(false),
        &mut |progress| {
            let other = try_acquire_price_store_operation(PriceStoreOperationKind::QuoteMutation);
            busy_during_import.push((progress.phase, other.is_err()));
        },
    )
    .unwrap();
    assert!(busy_during_import.iter().all(|(_, busy)| *busy));
    let phases: Vec<TickImportPhase> = busy_during_import.iter().map(|(phase, _)| *phase).collect();
    assert_eq!(phases.first(), Some(&TickImportPhase::Reading));
    assert!(phases.contains(&TickImportPhase::Preparing));
    assert!(phases.contains(&TickImportPhase::Publishing));
    assert_eq!(phases.last(), Some(&TickImportPhase::BuildingBars));
    assert!(phases.windows(2).all(|pair| pair[0] as u8 <= pair[1] as u8));

    // Afterwards the lock is free again, also after a refused import.
    drop(try_acquire_price_store_operation(PriceStoreOperationKind::QuoteMutation).unwrap());
    assert_refused(
        import(
            &database,
            &request(&path.with_extension("missing"), "CRYPTO", None, 0, 0),
        ),
        "Cannot open the file",
    );
    drop(try_acquire_price_store_operation(PriceStoreOperationKind::QuoteMutation).unwrap());
}

#[test]
fn progress_counts_rows_and_day_files() {
    let _scope = test_price_store_scope();
    let database = database();
    let path = database.source("fixture.csv", FIXTURE);
    let mut seen: Vec<TickImportProgress> = Vec::new();
    import_tick_csv(
        database.root(),
        &database.connection,
        &request(&path, "CRYPTO", None, 0, 0),
        &AtomicBool::new(false),
        &mut |progress| seen.push(progress.clone()),
    )
    .unwrap();
    let bytes_total = FIXTURE.len() as u64;
    assert_eq!(
        seen.first(),
        Some(&TickImportProgress {
            phase: TickImportPhase::Reading,
            rows_read: 0,
            bytes_read: 0,
            bytes_total,
            partitions_done: 0,
            partitions_total: 0,
        })
    );
    let preparing: Vec<u64> = seen
        .iter()
        .filter(|progress| progress.phase == TickImportPhase::Preparing)
        .map(|progress| progress.partitions_done)
        .collect();
    assert_eq!(preparing, [0, 1, 2, 3, 4, 5]);
    let publishing: Vec<u64> = seen
        .iter()
        .filter(|progress| progress.phase == TickImportPhase::Publishing)
        .map(|progress| progress.partitions_done)
        .collect();
    assert_eq!(publishing, [0, 1, 2, 3, 4, 5]);
    // The five days lie in one month, so one bar file is brought up to date.
    let building: Vec<(u64, u64)> = seen
        .iter()
        .filter(|progress| progress.phase == TickImportPhase::BuildingBars)
        .map(|progress| (progress.partitions_done, progress.partitions_total))
        .collect();
    assert_eq!(building, [(0, 1), (1, 1)]);
    assert_eq!(
        seen.last(),
        Some(&TickImportProgress {
            phase: TickImportPhase::BuildingBars,
            rows_read: 85,
            bytes_read: bytes_total,
            bytes_total,
            partitions_done: 1,
            partitions_total: 1,
        })
    );
}

#[test]
fn leftovers_of_a_stopped_import_and_a_stale_table_are_put_right() {
    let _scope = test_price_store_scope();
    let database = database();
    let staging = database.root().join("intraday").join("import_staging");
    fs::create_dir_all(&staging).unwrap();
    fs::write(staging.join("0.stg"), b"left behind by a stopped import").unwrap();
    fs::write(staging.join("3.tkt"), b"left behind").unwrap();
    import_fixture(&database);
    assert!(!staging.exists());
    let rows = database.state_rows();
    let before = tree(database.root());

    // The table loses one row and gets one wrong; the day files are the truth.
    database
        .connection
        .execute(
            "DELETE FROM intraday_partition_state WHERE partition_name = '20261002'",
            [],
        )
        .unwrap();
    database
        .connection
        .execute(
            "UPDATE intraday_partition_state SET record_count = 999, updated_at = 'stale'
             WHERE partition_name = '20261005'",
            [],
        )
        .unwrap();
    database
        .connection
        .execute(
            "UPDATE intraday_partition_state SET updated_at = 'kept' WHERE partition_name = '20261001'",
            [],
        )
        .unwrap();
    let report = import_fixture(&database);
    assert_eq!((report.rows_stored, report.partitions_written), (0, 0));
    assert_eq!(tree(database.root()), before);
    let healed = database.state_rows();
    assert_eq!(healed.len(), 5);
    for (row, original) in healed.iter().zip(&rows) {
        assert_eq!(
            (&row.2, row.3, row.4, row.5, row.6),
            (&original.2, original.3, original.4, original.5, original.6)
        );
    }
    // A row that was right was left alone.
    assert_eq!(healed[0].9, "kept");
    assert_ne!(healed[2].9, "stale");
    assert_eq!(
        read_partition_state(
            &database.connection,
            "CRYPTO",
            "BTCUSD",
            PARTITION_STORE_TICKS,
            "20261002"
        )
        .unwrap()
        .unwrap()
        .record_count,
        11
    );

    // A leftover that looks like a real trade must not get into the store, also
    // when this import moves its own trades through staging files of that name.
    let other = self::database();
    let staging = other.root().join("intraday").join("import_staging");
    fs::create_dir_all(&staging).unwrap();
    let stray = tick(OCT_1 + 5 * SECOND, 77, 1, TICK_SIDE_BUY, 0);
    for name in ["0.stg", "1.stg", "4.stg"] {
        fs::write(staging.join(name), encode_tick_record(&stray)).unwrap();
    }
    let path = other.source("fixture.csv", FIXTURE);
    let report = import_with_limits(
        &other,
        &request(&path, "CRYPTO", None, 0, 0),
        &TickImportLimits {
            max_buffered_rows: 7,
            ..ticks_only()
        },
    )
    .unwrap();
    assert_eq!(report.rows_stored, 85);
    assert_eq!(tree(other.root()), before);
}

#[test]
fn moving_trades_through_staging_files_gives_the_same_store() {
    let _scope = test_price_store_scope();
    let whole = database();
    import_fixture(&whole);

    for max_buffered_rows in [1, 7, 84, 85] {
        let staged = database();
        let path = staged.source("fixture.csv", FIXTURE);
        let report = import_with_limits(
            &staged,
            &request(&path, "CRYPTO", None, 0, 0),
            &TickImportLimits {
                max_buffered_rows,
                ..ticks_only()
            },
        )
        .unwrap();
        assert_eq!(report.rows_stored, 85, "{max_buffered_rows}");
        assert_eq!(
            tree(staged.root()),
            tree(whole.root()),
            "{max_buffered_rows}"
        );
    }

    // Unsorted rows and rows at the same time keep their order through staging.
    let text = "symbol,price,size,timestamp\n\
                ABC,3,1,2026-10-01 00:00:03\n\
                ABC,1,1,2026-10-01 00:00:01\n\
                ABC,31,1,2026-10-01 00:00:03\n\
                ABC,32,1,2026-10-01 00:00:03\n\
                ABC,2,1,2026-10-01 00:00:02\n\
                ABC,33,1,2026-10-01 00:00:03\n";
    let direct = database();
    let path = direct.source("order.csv", text);
    import(&direct, &request(&path, "XCH", None, 0, 0)).unwrap();
    let prices: Vec<i64> = direct
        .records("XCH", "ABC", "20261001")
        .iter()
        .map(|record| record.price / 100_000_000)
        .collect();
    assert_eq!(prices, [1, 2, 3, 31, 32, 33]);
    let staged = database();
    let path = staged.source("order.csv", text);
    import_with_limits(
        &staged,
        &request(&path, "XCH", None, 0, 0),
        &TickImportLimits {
            max_buffered_rows: 2,
            ..ticks_only()
        },
    )
    .unwrap();
    assert_eq!(tree(staged.root()), tree(direct.root()));

    // More symbol days than the limit: refused, and nothing is stored.
    let limited = database();
    let path = limited.source("fixture.csv", FIXTURE);
    assert_refused(
        import_with_limits(
            &limited,
            &request(&path, "CRYPTO", None, 0, 0),
            &TickImportLimits {
                max_partitions: 4,
                max_buffered_rows: 10,
                ..ticks_only()
            },
        ),
        "more than 4 symbol days",
    );
    assert!(tree(limited.root()).is_empty());
    assert!(limited.state_rows().is_empty());
}

#[test]
fn a_request_that_cannot_be_stored_is_refused_before_anything_is_read() {
    let _scope = test_price_store_scope();
    let database = database();
    let path = database.source("fixture.csv", FIXTURE);
    for (exchange, expected) in [
        ("", "exchange name is empty"),
        ("  ", "exchange name is empty"),
        ("A/B", "folder name"),
        ("..", "folder name"),
        ("NUL", "folder name"),
        ("ABCDEFGHIJKLMNOPQ", "longer than 16 bytes"),
    ] {
        assert_refused(
            import(&database, &request(&path, exchange, None, 0, 0)),
            expected,
        );
    }
    assert_refused(
        import(&database, &request(&path, "XCH", Some("A:B"), 0, 0)),
        "folder name",
    );
    assert_refused(
        import(&database, &request(&path, "XCH", None, 20, 0)),
        "time zone is not valid",
    );
    assert_refused(
        import(&database, &request(&path, "XCH", None, 0, 10)),
        "at most 9 decimals",
    );
    let not_ticks = database.source(
        "bars.csv",
        "date,open,high,low,close\n2026-10-01,1,2,0.5,1.5\n",
    );
    assert_refused(
        import(&database, &request(&not_ticks, "XCH", None, 0, 0)),
        "cannot be read as ticks",
    );
    assert!(tree(database.root()).is_empty());
    assert!(database.state_rows().is_empty());
    assert_eq!(database.setting(INTRADAY_MARKET_TIME_ZONE_KEY), None);
    // No refusal keeps the lock.
    drop(try_acquire_price_store_operation(PriceStoreOperationKind::QuoteMutation).unwrap());
}

#[test]
fn a_day_is_merged_by_time_then_by_stored_order_then_by_file_order() {
    let stored = [
        tick(10, 5, 1, TICK_SIDE_BUY, 0),
        tick(20, 5, 1, TICK_SIDE_BUY, 0),
        tick(20, 6, 1, TICK_SIDE_BUY, 1),
        tick(40, 5, 1, TICK_SIDE_SELL, 0),
    ];
    // Nothing new: the day comes back as it was.
    assert_eq!(merge_tick_day(&stored, &[]), Ok((stored.to_vec(), 0)));
    assert_eq!(merge_tick_day(&stored, &stored), Ok((stored.to_vec(), 0)));
    assert_eq!(merge_tick_day(&[], &[]), Ok((Vec::new(), 0)));
    // An empty store takes every row and numbers rows at the same time.
    let incoming = [
        tick(10, 5, 1, TICK_SIDE_BUY, 0),
        tick(20, 5, 1, TICK_SIDE_BUY, 0),
        tick(20, 6, 1, TICK_SIDE_BUY, 0),
        tick(40, 5, 1, TICK_SIDE_SELL, 0),
    ];
    assert_eq!(merge_tick_day(&[], &incoming), Ok((stored.to_vec(), 4)));

    let incoming = [
        tick(5, 1, 1, 0, 0),
        tick(20, 6, 1, TICK_SIDE_BUY, 0),
        tick(20, 7, 1, TICK_SIDE_BUY, 0),
        tick(20, 6, 1, TICK_SIDE_BUY, 0),
        tick(20, 6, 2, TICK_SIDE_BUY, 0),
        tick(20, 6, 1, TICK_SIDE_SELL, 0),
        tick(30, 1, 1, 0, 0),
        tick(30, 1, 1, 0, 0),
        tick(40, 5, 1, TICK_SIDE_SELL, 0),
        tick(50, 1, 1, 0, 0),
    ];
    let (merged, added) = merge_tick_day(&stored, &incoming).unwrap();
    assert_eq!(added, 8);
    assert_eq!(
        merged,
        vec![
            tick(5, 1, 1, 0, 0),
            tick(10, 5, 1, TICK_SIDE_BUY, 0),
            tick(20, 5, 1, TICK_SIDE_BUY, 0),
            tick(20, 6, 1, TICK_SIDE_BUY, 1),
            tick(20, 7, 1, TICK_SIDE_BUY, 2),
            tick(20, 6, 1, TICK_SIDE_BUY, 3),
            tick(20, 6, 2, TICK_SIDE_BUY, 4),
            tick(20, 6, 1, TICK_SIDE_SELL, 5),
            tick(30, 1, 1, 0, 0),
            tick(30, 1, 1, 0, 1),
            tick(40, 5, 1, TICK_SIDE_SELL, 0),
            tick(50, 1, 1, 0, 0),
        ]
    );
    // Merging the same rows once more adds nothing.
    assert_eq!(merge_tick_day(&merged, &incoming), Ok((merged.clone(), 0)));
}
