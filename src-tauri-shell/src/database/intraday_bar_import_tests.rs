// Tests of the 1-minute bar store (IEOD-01, phase I4): the bar CSV import,
// the bars a tick import builds, the rebuild after a change of the spike
// filter, and the built daily file.
//
// The fixture `fixtures/intraday_bars_banknifty_cut.csv` is a cut of the
// owner's BANKNIFTY sample: 19 rows over six months, with the last minutes of
// one month and the first of the next, rows of an evening session, rows with
// a volume and a gap of 49 minutes. The expected files were worked out apart
// from this code, from the design's byte tables, with Python's Decimal,
// datetime, struct and zlib.

use super::*;
use crate::database::intraday_bar_build::SpikeFilter;
use crate::database::intraday_bar_refresh::{
    refresh_intraday_bars, refresh_intraday_symbol, write_spike_filter, INTRADAY_SPIKE_FILTER_KEY,
};
use crate::database::intraday_bar_store::read_bar_partition;
use crate::database::intraday_daily_build::DailyBarClock;
use crate::database::intraday_format::{crc32, BAR_FLAG_BUILT_FROM_TICKS, BAR_FLAG_SPIKE_FILTERED};
use crate::database::intraday_tick_csv::TickCsvOptions;
use crate::database::intraday_tick_import::{import_tick_csv, TickImportReport, TickImportRequest};
use crate::database::price_store_operation_lock::{
    test_price_store_scope, PRICE_STORE_OPERATION_BUSY_REASON,
};

const FIXTURE: &str = include_str!("fixtures/intraday_bars_banknifty_cut.csv");
// 1 October 2026 and 2 October 2026, 00:00:00 UTC, in microseconds.
const OCT_1: i64 = 1_790_812_800_000_000;
const OCT_2: i64 = 1_790_899_200_000_000;
const MINUTE: i64 = 60_000_000;
const PRICE: i64 = 100_000_000;
const BUILT: u32 = BAR_FLAG_BUILT_FROM_TICKS;
const IMPORTED: u32 = BAR_FLAG_IMPORTED;

/// Partition, bars, first and last bar start, CRC-32 of the records, file
/// length and CRC-32 of the whole file, for `BANKNIFTY` on `INDEX`.
const FIXTURE_MONTHS: [(&str, u64, i64, i64, u32, usize, u32); 6] = [
    (
        "202409",
        5,
        1_727_690_100_000_000,
        1_727_690_340_000_000,
        0xc027_0845,
        448,
        0x85c5_2ac9,
    ),
    (
        "202410",
        5,
        1_727_754_300_000_000,
        1_727_754_540_000_000,
        0x8ecc_e45c,
        448,
        0xcb2e_c6d0,
    ),
    (
        "202411",
        3,
        1_730_464_200_000_000,
        1_730_464_320_000_000,
        0xa9f9_8796,
        320,
        0x7340_69ad,
    ),
    (
        "202506",
        1,
        1_751_277_540_000_000,
        1_751_277_540_000_000,
        0x4874_e523,
        192,
        0xff4c_a0f2,
    ),
    (
        "202507",
        3,
        1_751_341_500_000_000,
        1_751_341_620_000_000,
        0xf941_0585,
        320,
        0x23f8_ebbe,
    ),
    (
        "202611",
        2,
        1_795_168_740_000_000,
        1_795_171_680_000_000,
        0x162d_99e3,
        256,
        0x5053_95d2,
    ),
];
const FIXTURE_DAILY_FINGERPRINT: &str = "exchange+05:30|202409:5:c0270845;202410:5:8ecce45c;202411:3:a9f98796;202506:1:4874e523;202507:3:f9410585;202611:2:162d99e3;";

/// The ticks of the hand-made case, for `ABC` on `XCH` with three size
/// decimals. With the 1% filter:
/// - 00:00: 100, 101, then 150 (left out: 100.5 comes back), then 100.5.
/// - 00:02: 100.6.
/// - 00:03: 200 alone (left out: 100.7 comes back), so the minute has no bar.
/// - 00:04: 100.7.
/// - 23:59: 110. No trade follows in its UTC day, so it is kept.
/// - 2 October 00:00: 110.5, the first trade of its day.
const ABC_TICKS: &str = "symbol,price,size,timestamp\n\
ABC,100,1,2026-10-01 00:00:05\n\
ABC,101,0.5,2026-10-01 00:00:30\n\
ABC,150,2,2026-10-01 00:00:40\n\
ABC,100.5,1,2026-10-01 00:00:50\n\
ABC,100.6,1,2026-10-01 00:02:10\n\
ABC,200,3,2026-10-01 00:03:00\n\
ABC,100.7,1,2026-10-01 00:04:00.5\n\
ABC,110,1,2026-10-01 23:59:59.999999\n\
ABC,110.5,2,2026-10-02 00:00:00\n";

/// Bars for minutes 0, 1 and 3 of 1 October 2026, for `ABC`.
const ABC_BARS: &str = "ticker,timestamp,open,high,low,close,volume,oi\n\
ABC,2026-10-01 00:00:00,90,91,89,90.5,1,0\n\
ABC,2026-10-01 00:01:00,99,99.5,98,98.5,7,12.345\n\
ABC,2026-10-01 00:03:00,97,97,97,97,0.5,12\n";

/// One row of `intraday_partition_state`: exchange, symbol, partition, record
/// count, first time, last time, CRC-32, price scale, size scale, what it was
/// built from, the spike filter, updated at.
type StateRow = (
    String,
    String,
    String,
    u64,
    i64,
    i64,
    u32,
    u32,
    u32,
    Option<String>,
    Option<String>,
    String,
);

struct TestDatabase {
    // The connection closes before the folder is removed.
    connection: Connection,
    folder: tempfile::TempDir,
    sources: tempfile::TempDir,
}

fn test_database() -> TestDatabase {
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

    fn month_file(&self, exchange: &str, symbol: &str, partition: &str) -> PathBuf {
        self.root()
            .join("intraday")
            .join("bars_1m")
            .join(exchange)
            .join(symbol)
            .join(format!("{partition}.ibr"))
    }

    fn daily_file(&self, exchange: &str, symbol: &str) -> PathBuf {
        self.root()
            .join("intraday")
            .join("daily_built")
            .join(exchange)
            .join(format!("{symbol}.eod"))
    }

    fn bars(&self, exchange: &str, symbol: &str, partition: &str) -> Vec<BarRecord> {
        read_bar_partition(&self.month_file(exchange, symbol, partition))
            .unwrap()
            .unwrap()
            .1
    }

    fn setting(&self, key: &str) -> Option<String> {
        read_setting_value(&self.connection, key).unwrap()
    }

    /// Every state row of one store, in the order of its key.
    fn state_rows(&self, store: &str) -> Vec<StateRow> {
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
                        last_time_us, crc32, price_scale, size_scale, source_fingerprint,
                        spike_filter, updated_at
                 FROM intraday_partition_state
                 WHERE store = ?
                 ORDER BY exchange, symbol, partition_name",
            )
            .unwrap();
        let rows = statement
            .query_map([store], |row| {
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
                    row.get(10)?,
                    row.get(11)?,
                ))
            })
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        rows
    }

    /// Every state row of every store.
    fn all_state_rows(&self) -> Vec<Vec<StateRow>> {
        ["ticks", "bars_1m", "daily_built"]
            .iter()
            .map(|store| self.state_rows(store))
            .collect()
    }
}

/// A state row without the time it was written at.
fn without_time(row: &StateRow) -> StateRow {
    let mut row = row.clone();
    row.11.clear();
    row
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

fn names(tree: &BTreeMap<String, Vec<u8>>) -> Vec<&str> {
    tree.keys().map(String::as_str).collect()
}

fn request(
    path: &Path,
    exchange: &str,
    symbol: Option<&str>,
    offset: i16,
    size_decimals: u32,
) -> BarImportRequest {
    BarImportRequest {
        csv_path: path.to_path_buf(),
        exchange: exchange.to_string(),
        options: BarCsvOptions {
            symbol: symbol.map(str::to_string),
            file_utc_offset_minutes: offset,
            size_decimals,
        },
        same_time: SameTimePolicy::Replace,
        sparse_minutes_confirmed: false,
    }
}

fn import(database: &TestDatabase, request: &BarImportRequest) -> Result<BarImportReport, String> {
    import_bar_csv(
        database.root(),
        &database.connection,
        request,
        &AtomicBool::new(false),
        &mut |_| {},
    )
}

fn import_text(
    database: &TestDatabase,
    name: &str,
    text: &str,
    size_decimals: u32,
) -> Result<BarImportReport, String> {
    let path = database.source(name, text);
    import(database, &request(&path, "XCH", None, 0, size_decimals))
}

fn import_fixture(database: &TestDatabase) -> BarImportReport {
    let path = database.source("fixture.csv", FIXTURE);
    import(database, &request(&path, "index", None, 330, 0)).unwrap()
}

/// Imports a tick CSV the way the app does, bars included.
fn import_ticks(
    database: &TestDatabase,
    name: &str,
    text: &str,
    size_decimals: u32,
) -> Result<TickImportReport, String> {
    let path = database.source(name, text);
    import_tick_csv(
        database.root(),
        &database.connection,
        &TickImportRequest {
            csv_path: path,
            exchange: "XCH".to_string(),
            options: TickCsvOptions {
                symbol: None,
                file_utc_offset_minutes: 0,
                size_decimals,
            },
        },
        &AtomicBool::new(false),
        &mut |_| {},
    )
}

fn refresh_all(database: &TestDatabase) -> BarRefreshReport {
    refresh_intraday_bars(
        database.root(),
        &database.connection,
        &DailyBarClock::neutral(0),
        &AtomicBool::new(false),
    )
    .unwrap()
}

/// A price with two decimals, as stored.
fn price(hundredths: i64) -> i64 {
    hundredths * PRICE / 100
}

fn bar(
    start_us: i64,
    ohlc: (i64, i64, i64, i64),
    volume: u64,
    open_interest: u64,
    trade_count: u32,
    flags: u32,
) -> BarRecord {
    BarRecord {
        start_us,
        open: price(ohlc.0),
        high: price(ohlc.1),
        low: price(ohlc.2),
        close: price(ohlc.3),
        volume,
        open_interest,
        trade_count,
        flags,
    }
}

/// The bars the ABC ticks give with the 1% filter.
fn abc_built_bars() -> Vec<BarRecord> {
    vec![
        bar(
            OCT_1,
            (10_000, 10_100, 10_000, 10_050),
            4_500,
            0,
            4,
            BUILT | BAR_FLAG_SPIKE_FILTERED,
        ),
        bar(
            OCT_1 + 2 * MINUTE,
            (10_060, 10_060, 10_060, 10_060),
            1_000,
            0,
            1,
            BUILT,
        ),
        bar(
            OCT_1 + 4 * MINUTE,
            (10_070, 10_070, 10_070, 10_070),
            1_000,
            0,
            1,
            BUILT,
        ),
        bar(
            OCT_1 + 1_439 * MINUTE,
            (11_000, 11_000, 11_000, 11_000),
            1_000,
            0,
            1,
            BUILT,
        ),
        bar(OCT_2, (11_050, 11_050, 11_050, 11_050), 2_000, 0, 1, BUILT),
    ]
}

fn abc_imported_bars() -> [BarRecord; 3] {
    [
        bar(OCT_1, (9_000, 9_100, 8_900, 9_050), 1_000, 0, 0, IMPORTED),
        bar(
            OCT_1 + MINUTE,
            (9_900, 9_950, 9_800, 9_850),
            7_000,
            12_345,
            0,
            IMPORTED,
        ),
        bar(
            OCT_1 + 3 * MINUTE,
            (9_700, 9_700, 9_700, 9_700),
            500,
            12_000,
            0,
            IMPORTED,
        ),
    ]
}

fn assert_refused<T: std::fmt::Debug>(result: Result<T, String>, expected: &str) {
    let error = result.expect_err("must be refused");
    assert!(
        error.contains(expected),
        "expected an error containing {expected:?}, got {error:?}"
    );
}

#[test]
fn the_sample_cut_is_stored_as_the_design_says() {
    let _scope = test_price_store_scope();
    let database = test_database();
    assert_eq!(FIXTURE.lines().count(), 20);
    let report = import_fixture(&database);
    assert_eq!(
        report,
        BarImportReport {
            cancelled: false,
            exchange: "INDEX".to_string(),
            rows_read: 19,
            rows_stored: 19,
            rows_duplicate: 0,
            rows_replaced: 0,
            rows_skipped: 0,
            rows_covered_by_ticks: 0,
            rows_repeated_in_file: 0,
            rows_rejected: 0,
            rows_out_of_order: 0,
            rejected: Vec::new(),
            first_time_us: Some(1_727_690_100_000_000),
            last_time_us: Some(1_795_171_680_000_000),
            symbols: vec![BarImportSymbolSummary {
                symbol: "BANKNIFTY".to_string(),
                rows_stored: 19,
                rows_duplicate: 0,
                rows_replaced: 0,
                rows_skipped: 0,
                rows_covered_by_ticks: 0,
                first_time_us: 1_727_690_100_000_000,
                last_time_us: 1_795_171_680_000_000,
            }],
            partitions_written: 6,
            partitions_unchanged: 0,
            market_time_zone_set: Some("+05:30".to_string()),
            bars: BarRefreshReport {
                symbols: 1,
                bar_files_checked: 6,
                bar_files_written: 6,
                daily_files_built: 1,
                ..BarRefreshReport::default()
            },
        }
    );

    // One file per UTC month, and the built daily file. Nothing else.
    let stored = tree(database.root());
    assert_eq!(
        names(&stored),
        [
            "intraday/",
            "intraday/bars_1m/",
            "intraday/bars_1m/INDEX/",
            "intraday/bars_1m/INDEX/BANKNIFTY/",
            "intraday/bars_1m/INDEX/BANKNIFTY/202409.ibr",
            "intraday/bars_1m/INDEX/BANKNIFTY/202410.ibr",
            "intraday/bars_1m/INDEX/BANKNIFTY/202411.ibr",
            "intraday/bars_1m/INDEX/BANKNIFTY/202506.ibr",
            "intraday/bars_1m/INDEX/BANKNIFTY/202507.ibr",
            "intraday/bars_1m/INDEX/BANKNIFTY/202611.ibr",
            "intraday/daily_built/",
            "intraday/daily_built/INDEX/",
            "intraday/daily_built/INDEX/BANKNIFTY.eod",
        ]
    );
    let rows = database.state_rows("bars_1m");
    assert_eq!(rows.len(), FIXTURE_MONTHS.len());
    for (row, month) in rows.iter().zip(FIXTURE_MONTHS) {
        let (partition, count, first, last, records_crc, length, file_crc) = month;
        let bytes = &stored[&format!("intraday/bars_1m/INDEX/BANKNIFTY/{partition}.ibr")];
        assert_eq!(bytes.len(), length, "{partition}");
        assert_eq!(crc32(bytes), file_crc, "{partition}");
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
                row.8,
                row.9.as_deref(),
                row.10.as_deref(),
            ),
            (
                "INDEX",
                "BANKNIFTY",
                partition,
                count,
                first,
                last,
                records_crc,
                100_000_000,
                1,
                // No tick file stands behind these bars, and no filter.
                Some(""),
                None,
            )
        );
    }
    // 15:29 on 30 September at +05:30 is 09:59 UTC; a volume is kept.
    assert_eq!(
        database.bars("INDEX", "BANKNIFTY", "202409")[4],
        bar(
            1_727_690_340_000_000,
            (5_300_270, 5_300_875, 5_297_140, 5_298_970),
            0,
            0,
            0,
            IMPORTED
        )
    );
    assert_eq!(
        database.bars("INDEX", "BANKNIFTY", "202507")[0],
        bar(
            1_751_341_500_000_000,
            (5_737_580, 5_742_220, 5_731_070, 5_732_145),
            7_714_481,
            0,
            0,
            IMPORTED
        )
    );
    // The evening rows of 1 November and the 16:18 row are stored like any other.
    assert_eq!(database.bars("INDEX", "BANKNIFTY", "202411").len(), 3);
    assert_eq!(
        database.bars("INDEX", "BANKNIFTY", "202611")[1].start_us,
        1_795_171_680_000_000
    );

    // The daily file: six days on the market's clock, in the daily format.
    let daily = &stored["intraday/daily_built/INDEX/BANKNIFTY.eod"];
    assert_eq!(daily.len(), 512);
    assert_eq!(crc32(daily), 0xd9b6_174c);
    // The row also says when the last bar was stored.
    let mut daily_rows = database.state_rows("daily_built");
    let source = daily_rows[0].9.take().unwrap();
    let (fingerprint, stamp) = source.split_once("last=").unwrap();
    assert!(stamp.starts_with("1795171680000000@"), "{stamp}");
    daily_rows[0].9 = Some(fingerprint.to_string());
    assert_eq!(
        daily_rows,
        [(
            "INDEX".to_string(),
            "BANKNIFTY".to_string(),
            "daily".to_string(),
            6,
            1_727_634_600_000_000,
            1_795_113_000_000_000,
            0xd9b6_174c,
            100_000_000,
            1,
            Some(FIXTURE_DAILY_FINGERPRINT.to_string()),
            None,
            database.state_rows("daily_built")[0].11.clone(),
        )]
    );
    assert_eq!(
        database.setting(INTRADAY_MARKET_TIME_ZONE_KEY).as_deref(),
        Some("+05:30")
    );
    // The daily store of the app is not written.
    assert!(!database.root().join("eod_data").exists());
    assert!(!database.root().join("eod_adjusted").exists());
}

#[test]
fn a_second_import_of_the_same_file_changes_nothing() {
    let _scope = test_price_store_scope();
    let database = test_database();
    import_fixture(&database);
    let before = tree(database.root());
    let rows = database.all_state_rows();
    database
        .connection
        .execute(
            "UPDATE intraday_partition_state SET updated_at = 'first import'",
            [],
        )
        .unwrap();

    let report = import_fixture(&database);
    assert_eq!(
        (
            report.rows_read,
            report.rows_stored,
            report.rows_duplicate,
            report.partitions_written,
            report.partitions_unchanged,
            report.market_time_zone_set.clone(),
        ),
        (19, 0, 19, 0, 6, None)
    );
    assert_eq!(
        report.bars,
        BarRefreshReport {
            symbols: 1,
            bar_files_checked: 6,
            ..BarRefreshReport::default()
        }
    );
    assert_eq!(tree(database.root()), before);
    // No row was written again.
    let after = database.all_state_rows();
    assert_eq!(after.iter().map(Vec::len).collect::<Vec<_>>(), [0, 6, 1]);
    for (after, before) in after.iter().flatten().zip(rows.iter().flatten()) {
        assert_eq!(after.11, "first import");
        assert_eq!(after.6, before.6);
    }

    // A part of the file, in another row order, also changes nothing.
    let mut lines: Vec<&str> = FIXTURE.lines().collect();
    let header = lines.remove(0);
    lines.truncate(12);
    lines.reverse();
    let text = format!("{header}\n{}\n", lines.join("\n"));
    let path = database.source("part.csv", &text);
    let report = import(&database, &request(&path, "INDEX", None, 330, 0)).unwrap();
    assert_eq!(
        (
            report.rows_stored,
            report.rows_duplicate,
            report.rows_out_of_order
        ),
        (0, 12, 11)
    );
    assert_eq!(tree(database.root()), before);
}

#[test]
fn a_different_bar_at_a_stored_minute_replaces_it_or_is_skipped() {
    let _scope = test_price_store_scope();
    let database = test_database();
    import_text(&database, "bars.csv", ABC_BARS, 3).unwrap();
    assert_eq!(database.bars("XCH", "ABC", "202610"), abc_imported_bars());
    let stored = tree(database.root());
    assert_eq!(
        crc32(&stored["intraday/bars_1m/XCH/ABC/202610.ibr"]),
        0xa5d3_6ae7
    );

    // Minute 1 comes again with another close, minute 3 unchanged, minute 5 new.
    let changed = "ticker,timestamp,open,high,low,close,volume,oi\n\
                   ABC,2026-10-01 00:01:00,99,99.5,98,99.25,7,12.345\n\
                   ABC,2026-10-01 00:03:00,97,97,97,97,0.5,12\n\
                   ABC,2026-10-01 00:05:00,96,96,96,96,0,0\n";
    let path = database.source("changed.csv", changed);
    // No two of these bars are one minute apart, so the import is confirmed.
    let mut skip = request(&path, "XCH", None, 0, 3);
    skip.same_time = SameTimePolicy::Skip;
    skip.sparse_minutes_confirmed = true;
    let mut replace = skip.clone();
    replace.same_time = SameTimePolicy::Replace;
    let report = import(&database, &skip).unwrap();
    assert_eq!(
        (
            report.rows_stored,
            report.rows_duplicate,
            report.rows_replaced,
            report.rows_skipped
        ),
        (1, 1, 0, 1)
    );
    let minute_5 = bar(
        OCT_1 + 5 * MINUTE,
        (9_600, 9_600, 9_600, 9_600),
        0,
        0,
        0,
        IMPORTED,
    );
    let [minute_0, minute_1, minute_3] = abc_imported_bars();
    assert_eq!(
        database.bars("XCH", "ABC", "202610"),
        [minute_0, minute_1, minute_3, minute_5]
    );

    let report = import(&database, &replace).unwrap();
    assert_eq!(
        (
            report.rows_stored,
            report.rows_duplicate,
            report.rows_replaced,
            report.rows_skipped,
            report.partitions_written,
        ),
        (0, 2, 1, 0, 1)
    );
    assert_eq!(
        report.symbols,
        [BarImportSymbolSummary {
            symbol: "ABC".to_string(),
            rows_stored: 0,
            rows_duplicate: 2,
            rows_replaced: 1,
            rows_skipped: 0,
            rows_covered_by_ticks: 0,
            first_time_us: OCT_1 + MINUTE,
            last_time_us: OCT_1 + 5 * MINUTE,
        }]
    );
    let replaced = BarRecord {
        close: price(9_925),
        ..minute_1
    };
    assert_eq!(
        database.bars("XCH", "ABC", "202610"),
        [minute_0, replaced, minute_3, minute_5]
    );
    // The row follows the file.
    let row = &database.state_rows("bars_1m")[0];
    let file = fs::read(database.month_file("XCH", "ABC", "202610")).unwrap();
    assert_eq!((row.3, row.6), (4, crc32(&file[128..])));
}

#[test]
fn a_file_that_is_not_one_minute_bars_is_refused_whole() {
    let _scope = test_price_store_scope();
    let database = test_database();
    // A row between two minutes.
    assert_refused(
        import_text(
            &database,
            "seconds.csv",
            "ticker,timestamp,open,high,low,close\n\
             ABC,2026-10-01 00:00:00,1,1,1,1\n\
             ABC,2026-10-01 00:01:30,1,1,1,1\n",
            0,
        ),
        "Line 3: the row's time is not on a whole minute.",
    );
    // A file zone that puts the rows between two minutes is refused the same way.
    let path = database.source(
        "zone.csv",
        "ticker,timestamp,open,high,low,close\nABC,2026-10-01 00:00:00.000001,1,1,1,1\n",
    );
    assert_refused(
        import(&database, &request(&path, "XCH", None, 0, 0)),
        "Line 2: the row's time is not on a whole minute.",
    );
    // Five-minute bars: every gap is a multiple of five minutes.
    let five = "ticker,timestamp,open,high,low,close\n\
                ABC,2026-10-01 00:00:00,1,1,1,1\n\
                ABC,2026-10-01 00:05:00,1,1,1,1\n\
                ABC,2026-10-01 00:20:00,1,1,1,1\n\
                DEF,2026-10-01 00:10:00,1,1,1,1\n\
                DEF,2026-10-01 00:25:00,1,1,1,1\n\
                GHI,2026-10-01 00:03:00,1,1,1,1\n";
    assert_refused(
        import_text(&database, "five.csv", five, 0),
        "No two bars of a symbol in the file are one minute apart: every gap between them is a multiple of 5 minutes, so the file looks like 5-minute bars.",
    );
    // Two bars two minutes apart are not known to be 1-minute bars either.
    assert_refused(
        import_text(
            &database,
            "two.csv",
            "ticker,timestamp,open,high,low,close\n\
             ABC,2026-10-01 00:01:00,1,1,1,1\n\
             ABC,2026-10-01 00:03:00,1,1,1,1\n",
            0,
        ),
        "is a multiple of 2 minutes",
    );
    assert!(tree(database.root()).is_empty());
    assert!(database.all_state_rows().iter().all(Vec::is_empty));
    assert_eq!(database.setting(INTRADAY_MARKET_TIME_ZONE_KEY), None);

    // The owner can confirm that such a file does hold 1-minute bars.
    let path = database.source("five.csv", five);
    let mut confirmed = request(&path, "XCH", None, 0, 0);
    confirmed.sparse_minutes_confirmed = true;
    let report = import(&database, &confirmed).unwrap();
    assert_eq!((report.rows_stored, report.symbols.len()), (6, 3));

    // Gaps of 10 and 3 minutes have no common step, so these are 1-minute
    // bars; and one symbol with bars one minute apart shows it for the whole
    // file, also for a symbol whose own bars are 30 minutes apart. One bar
    // alone is taken as a 1-minute bar.
    let gaps = "ticker,timestamp,open,high,low,close\n\
                GAP,2026-10-01 00:00:00,1,1,1,1\n\
                GAP,2026-10-01 00:10:00,1,1,1,1\n\
                GAP,2026-10-01 00:13:00,1,1,1,1\n\
                ONE,2026-10-01 00:07:00,1,1,1,1\n";
    let mixed = "ticker,timestamp,open,high,low,close\n\
                 FEW,2026-10-01 00:00:00,1,1,1,1\n\
                 FEW,2026-10-01 00:30:00,1,1,1,1\n\
                 MANY,2026-10-01 00:00:00,1,1,1,1\n\
                 MANY,2026-10-01 00:01:00,1,1,1,1\n";
    assert_eq!(
        import_text(&database, "mixed.csv", mixed, 0)
            .unwrap()
            .rows_stored,
        4
    );
    assert_eq!(
        import_text(
            &database,
            "one.csv",
            "ticker,timestamp,open,high,low,close\nSOLO,2026-10-01 00:07:00,1,1,1,1\n",
            0
        )
        .unwrap()
        .rows_stored,
        1
    );
    assert_eq!(
        import_text(&database, "gaps.csv", gaps, 0)
            .unwrap()
            .rows_stored,
        4
    );
}

#[test]
fn rows_are_sorted_and_a_repeated_minute_keeps_its_later_row() {
    let _scope = test_price_store_scope();
    let database = test_database();
    let report = import_text(
        &database,
        "mixed.csv",
        "ticker,timestamp,open,high,low,close,volume\n\
         ABC,2026-10-01 00:02:00,3,3,3,3,30\n\
         ABC,2026-10-01 00:01:00,2,2,2,2,20\n\
         DEF,2026-11-01 00:00:00,9,9,9,9,90\n\
         ABC,2026-10-01 00:02:00,4,4,4,4,40\n\
         ABC,2026-09-30 23:59:00,1,1,1,1,10\n\
         ABC,2026-10-01 00:01:00,2,2,2,2,20\n",
        0,
    )
    .unwrap();
    assert_eq!(
        (
            report.rows_read,
            report.rows_stored,
            report.rows_repeated_in_file,
            report.rows_out_of_order,
            report.partitions_written,
        ),
        (6, 4, 2, 3, 3)
    );
    assert_eq!(
        (report.first_time_us, report.last_time_us),
        (Some(OCT_1 - MINUTE), Some(OCT_1 + 31 * 1_440 * MINUTE))
    );
    assert_eq!(
        database.bars("XCH", "ABC", "202609"),
        [bar(
            OCT_1 - MINUTE,
            (100, 100, 100, 100),
            10,
            0,
            0,
            IMPORTED
        )]
    );
    assert_eq!(
        database.bars("XCH", "ABC", "202610"),
        [
            bar(OCT_1 + MINUTE, (200, 200, 200, 200), 20, 0, 0, IMPORTED),
            bar(OCT_1 + 2 * MINUTE, (400, 400, 400, 400), 40, 0, 0, IMPORTED),
        ]
    );
    assert_eq!(database.bars("XCH", "DEF", "202611").len(), 1);
    // Each symbol has its own daily file.
    assert!(database.daily_file("XCH", "ABC").is_file());
    assert!(database.daily_file("XCH", "DEF").is_file());
    assert_eq!(report.bars.daily_files_built, 2);
}

#[test]
fn rejected_rows_are_listed_and_the_rest_is_stored() {
    let _scope = test_price_store_scope();
    let database = test_database();
    let mut text = String::from("ticker,timestamp,open,high,low,close,volume\n");
    text.push_str("ABC,2026-10-01 00:00:00,1,1,1,1,1\n");
    text.push_str("ABC,2026-10-01 00:01:00,1,0.5,1,1,1\n");
    text.push_str("ABC,2026-10-01 00:02:00,-1,1,1,1,1\n");
    text.push_str("ABC,2026-10-01 00:03:00,1,1,1,1,-1\n");
    text.push_str("ABC,not a time,1,1,1,1,1\n");
    for minute in 0..250 {
        text.push_str(&format!(
            "ABC,2026-10-02 {:02}:{:02}:00,1,2,3,1,1\n",
            minute / 60,
            minute % 60
        ));
    }
    text.push_str("ABC,2026-10-01 00:01:00,1,1,1,1,1\n");
    let report = import_text(&database, "rejects.csv", &text, 0).unwrap();
    assert_eq!(
        (report.rows_read, report.rows_stored, report.rows_rejected),
        (256, 2, 254)
    );
    assert_eq!(report.rejected.len(), BAR_IMPORT_LISTED_REJECTIONS);
    assert_eq!(
        report.rejected[..5],
        [
            RejectedRow {
                line: 3,
                reason: "The high is below the low.".to_string()
            },
            RejectedRow {
                line: 4,
                reason: "The open \"-1\" is zero or negative.".to_string()
            },
            RejectedRow {
                line: 5,
                reason: "The volume \"-1\" is negative.".to_string()
            },
            RejectedRow {
                line: 6,
                reason: "The time \"not a time\" cannot be read. Expected YYYY-MM-DD HH:MM:SS with up to six decimals.".to_string()
            },
            RejectedRow {
                line: 7,
                reason: "The high is below the low.".to_string()
            },
        ]
    );
    assert_eq!(
        database
            .bars("XCH", "ABC", "202610")
            .iter()
            .map(|bar| bar.start_us)
            .collect::<Vec<_>>(),
        [OCT_1, OCT_1 + MINUTE]
    );

    // A file with no row that can be stored stores nothing.
    let other = test_database();
    let report = import_text(
        &other,
        "none.csv",
        "ticker,timestamp,open,high,low,close\nABC,2026-10-01 00:00:00,0,1,1,1\n",
        0,
    )
    .unwrap();
    assert_eq!((report.rows_rejected, report.first_time_us), (1, None));
    assert!(tree(other.root()).is_empty());
    assert_eq!(other.setting(INTRADAY_MARKET_TIME_ZONE_KEY), None);
}

#[test]
fn a_tick_import_builds_the_bars_and_the_daily_file() {
    let _scope = test_price_store_scope();
    let database = test_database();
    let report = import_ticks(&database, "ticks.csv", ABC_TICKS, 3).unwrap();
    assert_eq!((report.rows_stored, report.partitions_written), (9, 2));
    assert_eq!(
        report.bars,
        BarRefreshReport {
            cancelled: false,
            symbols: 1,
            bar_files_checked: 1,
            bar_files_rebuilt: 1,
            bar_files_written: 1,
            bar_files_removed: 0,
            bars_built: 5,
            trades_left_out: 2,
            minutes_without_bar: 1,
            imported_bars_replaced_by_ticks: 0,
            daily_files_built: 1,
            daily_files_removed: 0,
        }
    );
    // Both UTC days go into the one file of their month, bar by bar as worked
    // out by hand above `ABC_TICKS`.
    assert_eq!(database.bars("XCH", "ABC", "202610"), abc_built_bars());
    let stored = tree(database.root());
    let month = &stored["intraday/bars_1m/XCH/ABC/202610.ibr"];
    assert_eq!((month.len(), crc32(month)), (448, 0x47ce_4023));
    let daily = &stored["intraday/daily_built/XCH/ABC.eod"];
    // 1 October: open 100, high 110, low 100, close 110, volume 7.5 rounded
    // to 8. 2 October: 110.5, volume 2.
    assert_eq!((daily.len(), crc32(daily)), (256, 0xfb1c_253f));
    assert!(!database
        .root()
        .join("intraday")
        .join("import_staging")
        .exists());

    // The row says what the file was built from and with which filter.
    let ticks = database.state_rows("ticks");
    let fingerprint = format!(
        "20261001:8:{:08x};20261002:1:{:08x};",
        ticks[0].6, ticks[1].6
    );
    assert_eq!(
        database.state_rows("bars_1m"),
        [(
            "XCH".to_string(),
            "ABC".to_string(),
            "202610".to_string(),
            5,
            OCT_1,
            OCT_2,
            0x022c_62af,
            100_000_000,
            1_000,
            Some(fingerprint),
            Some("100bp".to_string()),
            database.state_rows("bars_1m")[0].11.clone(),
        )]
    );

    // The same file again: nothing is built again and nothing changes.
    database
        .connection
        .execute(
            "UPDATE intraday_partition_state SET updated_at = 'first import'",
            [],
        )
        .unwrap();
    let report = import_ticks(&database, "ticks.csv", ABC_TICKS, 3).unwrap();
    assert_eq!(
        report.bars,
        BarRefreshReport {
            symbols: 1,
            bar_files_checked: 1,
            ..BarRefreshReport::default()
        }
    );
    assert_eq!(tree(database.root()), stored);
    assert!(database
        .all_state_rows()
        .iter()
        .flatten()
        .all(|row| row.11 == "first import"));

    // One more trade in a day that is stored: that month is built again, and
    // the daily file with it (the day's volume goes from 7.5 to 8.5).
    let report = import_ticks(
        &database,
        "more.csv",
        "symbol,price,size,timestamp\nABC,100.9,1,2026-10-01 00:02:30\n",
        3,
    )
    .unwrap();
    assert_eq!(
        (
            report.bars.bar_files_rebuilt,
            report.bars.bars_built,
            report.bars.trades_left_out,
            report.bars.daily_files_built,
        ),
        (1, 5, 2, 1)
    );
    let mut expected = abc_built_bars();
    expected[1] = bar(
        OCT_1 + 2 * MINUTE,
        (10_060, 10_090, 10_060, 10_090),
        2_000,
        0,
        2,
        BUILT,
    );
    assert_eq!(database.bars("XCH", "ABC", "202610"), expected);
}

#[test]
fn a_change_of_the_spike_filter_builds_the_bars_again() {
    let _scope = test_price_store_scope();
    let database = test_database();
    import_ticks(&database, "ticks.csv", ABC_TICKS, 3).unwrap();
    let with_filter = tree(database.root());
    let rows_with_filter = database.all_state_rows();

    // Nothing changed: a refresh reads headers only and writes nothing.
    database
        .connection
        .execute(
            "UPDATE intraday_partition_state SET updated_at = 'import'",
            [],
        )
        .unwrap();
    assert_eq!(
        refresh_all(&database),
        BarRefreshReport {
            symbols: 1,
            bar_files_checked: 1,
            ..BarRefreshReport::default()
        }
    );
    assert_eq!(tree(database.root()), with_filter);
    assert!(database
        .all_state_rows()
        .iter()
        .flatten()
        .all(|row| row.11 == "import"));

    // Filter off: every trade is in the bars.
    write_spike_filter(&database.connection, SpikeFilter::Off).unwrap();
    assert_eq!(
        database.setting(INTRADAY_SPIKE_FILTER_KEY).as_deref(),
        Some("off")
    );
    let report = refresh_all(&database);
    assert_eq!(
        report,
        BarRefreshReport {
            symbols: 1,
            bar_files_checked: 1,
            bar_files_rebuilt: 1,
            bar_files_written: 1,
            bars_built: 6,
            daily_files_built: 1,
            ..BarRefreshReport::default()
        }
    );
    let mut expected = abc_built_bars();
    expected[0] = bar(OCT_1, (10_000, 15_000, 10_000, 10_050), 4_500, 0, 4, BUILT);
    expected.insert(
        2,
        bar(
            OCT_1 + 3 * MINUTE,
            (20_000, 20_000, 20_000, 20_000),
            3_000,
            0,
            1,
            BUILT,
        ),
    );
    assert_eq!(database.bars("XCH", "ABC", "202610"), expected);
    let without_filter = tree(database.root());
    let month = &without_filter["intraday/bars_1m/XCH/ABC/202610.ibr"];
    assert_eq!((month.len(), crc32(month)), (512, 0xc60f_b49c));
    // The daily bar of 1 October now has the high of 200 and a volume of 11.
    let daily = &without_filter["intraday/daily_built/XCH/ABC.eod"];
    assert_eq!((daily.len(), crc32(daily)), (256, 0x9317_5035));
    let row = &database.state_rows("bars_1m")[0];
    assert_eq!(
        (row.3, row.6, row.10.as_deref()),
        (6, 0x1dde_0a52, Some("off"))
    );
    // The tick files are as they were.
    for (name, bytes) in &with_filter {
        if name.starts_with("intraday/ticks/") {
            assert_eq!(&without_filter[name], bytes, "{name}");
        }
    }

    // A wider threshold: 150 is within 50% of 101 and is kept; 200 is not.
    write_spike_filter(
        &database.connection,
        SpikeFilter::basis_points(5_000).unwrap(),
    )
    .unwrap();
    let report = refresh_intraday_symbol(
        database.root(),
        &database.connection,
        "XCH",
        "ABC",
        &DailyBarClock::neutral(0),
    )
    .unwrap();
    assert_eq!(
        (
            report.bar_files_rebuilt,
            report.trades_left_out,
            report.minutes_without_bar
        ),
        (1, 1, 1)
    );
    let bars = database.bars("XCH", "ABC", "202610");
    assert_eq!(bars.len(), 5);
    assert_eq!(
        bars[0],
        bar(OCT_1, (10_000, 15_000, 10_000, 10_050), 4_500, 0, 4, BUILT)
    );

    // Back to 1%: the same bytes as after the import.
    write_spike_filter(&database.connection, SpikeFilter::default()).unwrap();
    refresh_all(&database);
    assert_eq!(tree(database.root()), with_filter);
    let rows = database.all_state_rows();
    for (after, before) in rows.iter().flatten().zip(rows_with_filter.iter().flatten()) {
        assert_eq!(without_time(after), without_time(before));
    }

    // A setting that cannot be read stops the refresh; nothing is written.
    write_setting_value(&database.connection, INTRADAY_SPIKE_FILTER_KEY, "1%").unwrap();
    assert!(refresh_intraday_bars(
        database.root(),
        &database.connection,
        &DailyBarClock::neutral(0),
        &AtomicBool::new(false),
    )
    .is_err());
    assert_eq!(tree(database.root()), with_filter);
}

#[test]
fn a_bar_built_from_ticks_is_used_where_both_exist() {
    let _scope = test_price_store_scope();
    let database = test_database();
    import_text(&database, "bars.csv", ABC_BARS, 3).unwrap();
    let report = import_ticks(&database, "ticks.csv", ABC_TICKS, 3).unwrap();
    assert_eq!(
        (
            report.bars.bars_built,
            report.bars.imported_bars_replaced_by_ticks,
            report.bars.daily_files_built,
        ),
        (5, 1, 1)
    );
    // Minute 0 has trades, so its imported bar gives way. Minutes 1 and 3
    // have no bar built from ticks and keep their imported bars.
    let built = abc_built_bars();
    let [_, minute_1, minute_3] = abc_imported_bars();
    let expected = [
        built[0], minute_1, built[1], minute_3, built[2], built[3], built[4],
    ];
    assert_eq!(database.bars("XCH", "ABC", "202610"), expected);
    let stored = tree(database.root());
    let month = &stored["intraday/bars_1m/XCH/ABC/202610.ibr"];
    assert_eq!((month.len(), crc32(month)), (576, 0xcc6a_b0bc));

    // The bar file again: its row for minute 0 is covered by ticks.
    let report = import_text(&database, "bars.csv", ABC_BARS, 3).unwrap();
    assert_eq!(
        (
            report.rows_stored,
            report.rows_duplicate,
            report.rows_covered_by_ticks,
            report.partitions_written,
        ),
        (0, 2, 1, 0)
    );
    assert_eq!(report.symbols[0].rows_covered_by_ticks, 1);
    assert_eq!(tree(database.root()), stored);

    // With the filter off, minute 3 gets a bar built from ticks too.
    write_spike_filter(&database.connection, SpikeFilter::Off).unwrap();
    let report = refresh_all(&database);
    assert_eq!(
        (report.bars_built, report.imported_bars_replaced_by_ticks),
        (6, 1)
    );
    let bars = database.bars("XCH", "ABC", "202610");
    assert_eq!(bars.len(), 7);
    assert_eq!(
        bars.iter().map(|bar| bar.flags).collect::<Vec<_>>(),
        [BUILT, IMPORTED, BUILT, BUILT, BUILT, BUILT, BUILT]
    );

    // When the tick files are gone, the bars built from them go too; the
    // imported bar stays.
    fs::remove_dir_all(database.root().join("intraday").join("ticks")).unwrap();
    let report = refresh_all(&database);
    assert_eq!((report.bar_files_written, report.daily_files_built), (1, 1));
    assert_eq!(database.bars("XCH", "ABC", "202610"), [minute_1]);
    let row = &database.state_rows("bars_1m")[0];
    assert_eq!((row.9.as_deref(), row.10.as_deref()), (Some(""), None));
}

#[test]
fn bars_built_from_ticks_alone_go_when_their_ticks_go() {
    let _scope = test_price_store_scope();
    let database = test_database();
    import_ticks(&database, "ticks.csv", ABC_TICKS, 3).unwrap();
    fs::remove_dir_all(database.root().join("intraday").join("ticks")).unwrap();
    let report = refresh_all(&database);
    assert_eq!(
        (
            report.bar_files_removed,
            report.daily_files_removed,
            report.bar_files_written
        ),
        (1, 1, 0)
    );
    assert!(tree(database.root()).is_empty());
    assert!(database.state_rows("bars_1m").is_empty());
    assert!(database.state_rows("daily_built").is_empty());
}

#[test]
fn a_cancelled_import_leaves_the_bar_store_as_it_was() {
    let _scope = test_price_store_scope();
    let database = test_database();
    import_fixture(&database);
    let before = tree(database.root());
    let rows = database.all_state_rows();

    let changed = FIXTURE.replace(",0,0\n", ",5,0\n");
    let path = database.source("changed.csv", &changed);
    // Cancelled before the first row.
    let report = import_bar_csv(
        database.root(),
        &database.connection,
        &request(&path, "INDEX", None, 330, 0),
        &AtomicBool::new(true),
        &mut |_| {},
    )
    .unwrap();
    assert!(report.cancelled);
    assert_eq!(report.rows_read, 0);
    assert_eq!(tree(database.root()), before);

    // Cancelled while month files are being prepared: some wait in the
    // staging folder, none is in the bar store.
    let cancel = AtomicBool::new(false);
    let staging = database.root().join("intraday").join("import_staging");
    let mut staged_seen = 0;
    let mut prepared_when_told = Vec::new();
    let report = import_bar_csv(
        database.root(),
        &database.connection,
        &request(&path, "INDEX", None, 330, 0),
        &cancel,
        &mut |progress| {
            if progress.phase == BarImportPhase::Preparing {
                prepared_when_told.push(progress.partitions_done);
            }
            if progress.phase == BarImportPhase::Preparing && progress.partitions_done == 3 {
                staged_seen = fs::read_dir(&staging).map_or(0, Iterator::count);
                cancel.store(true, Ordering::Relaxed);
            }
            assert_ne!(progress.phase, BarImportPhase::Publishing);
        },
    )
    .unwrap();
    assert!(report.cancelled);
    assert_eq!(staged_seen, 3);
    // No further month was prepared after the cancel.
    assert_eq!(prepared_when_told, [0, 1, 2, 3]);
    assert_eq!((report.rows_stored, report.partitions_written), (0, 0));
    assert_eq!(tree(database.root()), before);
    assert_eq!(database.all_state_rows(), rows);
}

#[test]
fn a_failure_while_saving_leaves_whole_files_and_rows_that_match_them() {
    let _scope = test_price_store_scope();
    let database = test_database();
    import_fixture(&database);
    let before = tree(database.root());
    let rows = database.state_rows("bars_1m");

    // Every row gets another volume, so all six months change. The save
    // stops after two of them.
    let changed = FIXTURE
        .lines()
        .map(|line| match line.strip_suffix(",0") {
            Some(row) if !line.starts_with("Ticker") => format!("{row},7\n"),
            _ => format!("{line}\n"),
        })
        .collect::<String>();
    let path = database.source("changed.csv", &changed);
    let error = import_bar_csv_with_limits(
        database.root(),
        &database.connection,
        &request(&path, "INDEX", None, 330, 0),
        &AtomicBool::new(false),
        &mut |_| {},
        &BarImportLimits {
            fail_publish_after: Some(2),
            ..BarImportLimits::default()
        },
    )
    .unwrap_err();
    assert!(
        error.starts_with("The import stopped while saving. 2 of 6 month files were saved whole; the other months are as they were before."),
        "{error}"
    );
    let after = tree(database.root());
    assert_eq!(names(&after), names(&before));
    let after_rows = database.state_rows("bars_1m");
    for (index, (name, bytes)) in after
        .iter()
        .filter(|(name, _)| name.ends_with(".ibr"))
        .enumerate()
    {
        // Each file is whole and readable, and its row describes it.
        let (header, records) = read_bar_partition(&database.root().join(name))
            .unwrap()
            .unwrap();
        assert_eq!(
            (after_rows[index].3, after_rows[index].6),
            (header.record_count, header.records_crc32),
            "{name}"
        );
        if index < 2 {
            assert_ne!(bytes, &before[name], "{name}");
            assert!(records.iter().all(|bar| bar.open_interest == 7));
        } else {
            assert_eq!(bytes, &before[name], "{name}");
            assert_eq!(after_rows[index], rows[index]);
        }
    }
    assert!(!database
        .root()
        .join("intraday")
        .join("import_staging")
        .exists());

    // The import again finishes the job, and the daily file follows.
    let report = import(&database, &request(&path, "INDEX", None, 330, 0)).unwrap();
    assert_eq!(
        (
            report.rows_duplicate,
            report.rows_replaced,
            report.partitions_written,
            report.partitions_unchanged,
        ),
        (10, 9, 4, 2)
    );
    assert!(database
        .bars("INDEX", "BANKNIFTY", "202611")
        .iter()
        .all(|bar| bar.open_interest == 7));
}

#[test]
fn one_symbol_keeps_one_number_of_size_decimals() {
    let _scope = test_price_store_scope();
    let database = test_database();
    import_ticks(&database, "ticks.csv", ABC_TICKS, 3).unwrap();
    let before = tree(database.root());
    // Bars for a month that has no file yet are refused by the table.
    let november = "ticker,timestamp,open,high,low,close\nABC,2026-11-01 00:00:00,1,1,1,1\n";
    assert_refused(
        import_text(&database, "bars.csv", november, 0),
        "ABC on XCH already has ticks or bars stored with 3 size decimals, and this import asks for 0",
    );
    // With the table's rows gone, the files themselves still refuse it.
    database
        .connection
        .execute("DELETE FROM intraday_partition_state", [])
        .unwrap();
    assert_refused(
        import_text(&database, "bars.csv", ABC_BARS, 0),
        "ABC on XCH already has ticks or bars stored with other size decimals",
    );
    assert_eq!(tree(database.root()), before);
    // Ticks with other size decimals than the stored bars are refused too.
    let other = test_database();
    import_text(&other, "bars.csv", ABC_BARS, 3).unwrap();
    let before = tree(other.root());
    assert_refused(
        import_ticks(&other, "ticks.csv", ABC_TICKS, 4),
        "ABC on XCH already has ticks or bars stored with 3 size decimals, and this import asks for 4",
    );
    assert_eq!(tree(other.root()), before);
    // Another symbol is free to differ.
    import_text(
        &other,
        "def.csv",
        "ticker,timestamp,open,high,low,close\nDEF,2026-11-01 00:00:00,1,1,1,1\n",
        0,
    )
    .unwrap();
}

#[test]
fn a_damaged_bar_file_is_reported_and_never_replaced() {
    let _scope = test_price_store_scope();
    let database = test_database();
    import_text(&database, "bars.csv", ABC_BARS, 3).unwrap();
    let path = database.month_file("XCH", "ABC", "202610");
    let mut bytes = fs::read(&path).unwrap();
    bytes[200] ^= 0x01;
    fs::write(&path, &bytes).unwrap();
    let before = tree(database.root());

    assert_refused(import_text(&database, "bars.csv", ABC_BARS, 3), "CRC");
    let error = import_ticks(&database, "ticks.csv", ABC_TICKS, 3).unwrap_err();
    assert!(
        error.starts_with("The trades were saved, but their 1-minute bars could not be brought up to date. Import the file again to finish."),
        "{error}"
    );
    assert!(refresh_intraday_bars(
        database.root(),
        &database.connection,
        &DailyBarClock::neutral(0),
        &AtomicBool::new(false),
    )
    .is_err());
    // The damaged file is as it was; only the tick files were added.
    let after = tree(database.root());
    assert_eq!(
        after[&"intraday/bars_1m/XCH/ABC/202610.ibr".to_string()],
        bytes
    );
    for (name, bytes) in &before {
        assert_eq!(&after[name], bytes, "{name}");
    }

    // A bar file of another symbol in this symbol's place is refused as well.
    let other = test_database();
    import_text(&other, "bars.csv", ABC_BARS, 3).unwrap();
    let wrong = other.month_file("XCH", "DEF", "202610");
    fs::create_dir_all(wrong.parent().unwrap()).unwrap();
    fs::copy(other.month_file("XCH", "ABC", "202610"), &wrong).unwrap();
    assert_refused(
        import_text(
            &other,
            "def.csv",
            "ticker,timestamp,open,high,low,close\nDEF,2026-10-01 00:00:00,1,1,1,1\n",
            3,
        ),
        "does not belong where it is stored: it is for ABC on XCH",
    );
}

#[test]
fn a_symbol_with_its_own_daily_file_gets_no_built_one() {
    let _scope = test_price_store_scope();
    let database = test_database();
    let own = database.root().join("eod_data").join("XCH");
    fs::create_dir_all(&own).unwrap();
    fs::write(own.join("ABC.eod"), b"the symbol's own daily file").unwrap();
    let report = import_text(&database, "bars.csv", ABC_BARS, 3).unwrap();
    assert_eq!(report.bars.daily_files_built, 0);
    assert!(!database
        .root()
        .join("intraday")
        .join("daily_built")
        .exists());
    assert!(database.state_rows("daily_built").is_empty());
    // The symbol's own daily file is never written.
    assert_eq!(
        fs::read(own.join("ABC.eod")).unwrap(),
        b"the symbol's own daily file"
    );

    // Without its own daily file the symbol gets a built one; when a daily
    // file of its own appears, the built one goes.
    fs::remove_file(own.join("ABC.eod")).unwrap();
    assert_eq!(refresh_all(&database).daily_files_built, 1);
    assert!(database.daily_file("XCH", "ABC").is_file());
    assert_eq!(database.state_rows("daily_built").len(), 1);
    fs::write(own.join("ABC.eod"), b"the symbol's own daily file").unwrap();
    assert_eq!(refresh_all(&database).daily_files_removed, 1);
    assert!(!database
        .root()
        .join("intraday")
        .join("daily_built")
        .exists());
    assert!(database.state_rows("daily_built").is_empty());
    assert_eq!(
        fs::read(own.join("ABC.eod")).unwrap(),
        b"the symbol's own daily file"
    );
}

#[test]
fn the_daily_file_follows_the_stored_market_time_zone() {
    let _scope = test_price_store_scope();
    let database = test_database();
    // 20:00 and 22:00 UTC on 1 October. On a +03:00 clock the second bar is
    // at 01:00 on 2 October.
    let text = "ticker,timestamp,open,high,low,close\n\
                ABC,2026-10-01 23:00:00,1,1,1,1\n\
                ABC,2026-10-02 01:00:00,2,2,2,2\n";
    let path = database.source("bars.csv", text);
    let mut first = request(&path, "XCH", None, 180, 0);
    first.sparse_minutes_confirmed = true;
    let report = import(&database, &first).unwrap();
    assert_eq!(report.market_time_zone_set.as_deref(), Some("+03:00"));
    let row = database.state_rows("daily_built").remove(0);
    assert_eq!(row.3, 2);
    assert_eq!(
        row.9.as_deref().map(|text| &text[..15]),
        Some("exchange+03:00|")
    );

    // A later file in another zone does not move the market's clock. Its bar
    // at 18:00 UTC is 21:00 on 1 October there: still two days.
    let path = database.source(
        "utc.csv",
        "ticker,timestamp,open,high,low,close\nABC,2026-10-01 18:00:00,3,3,3,3\n",
    );
    let report = import(&database, &request(&path, "XCH", None, 0, 0)).unwrap();
    assert_eq!(report.market_time_zone_set, None);
    assert_eq!(
        database.setting(INTRADAY_MARKET_TIME_ZONE_KEY).as_deref(),
        Some("+03:00")
    );
    let row = database.state_rows("daily_built").remove(0);
    assert_eq!((row.3, report.bars.daily_files_built), (2, 1));
    // The day on a UTC clock would be one day: the refresh with that clock
    // builds the file again.
    let report = refresh_all(&database);
    assert_eq!(report.daily_files_built, 1);
    assert_eq!(database.state_rows("daily_built")[0].3, 1);
}

#[test]
fn an_import_holds_the_price_store_lock_and_keeps_within_its_limits() {
    let _scope = test_price_store_scope();
    let database = test_database();
    let path = database.source("fixture.csv", FIXTURE);
    let other_write =
        try_acquire_price_store_operation(PriceStoreOperationKind::QuoteMutation).unwrap();
    let error = import(&database, &request(&path, "INDEX", None, 330, 0)).unwrap_err();
    assert!(
        error.starts_with(PRICE_STORE_OPERATION_BUSY_REASON),
        "{error}"
    );
    let error = refresh_intraday_bars(
        database.root(),
        &database.connection,
        &DailyBarClock::neutral(0),
        &AtomicBool::new(false),
    )
    .unwrap_err();
    assert!(
        error.starts_with(PRICE_STORE_OPERATION_BUSY_REASON),
        "{error}"
    );
    assert!(tree(database.root()).is_empty());
    drop(other_write);

    // While the import runs, no other write to the price store can start.
    let mut busy_during_import = Vec::new();
    import_bar_csv(
        database.root(),
        &database.connection,
        &request(&path, "INDEX", None, 330, 0),
        &AtomicBool::new(false),
        &mut |progress| {
            let other = try_acquire_price_store_operation(PriceStoreOperationKind::QuoteMutation);
            busy_during_import.push((progress.phase, other.is_err()));
        },
    )
    .unwrap();
    assert!(busy_during_import.iter().all(|(_, busy)| *busy));
    let phases: Vec<BarImportPhase> = busy_during_import.iter().map(|(phase, _)| *phase).collect();
    assert_eq!(phases.first(), Some(&BarImportPhase::Reading));
    assert!(phases.contains(&BarImportPhase::Preparing));
    assert_eq!(phases.last(), Some(&BarImportPhase::Publishing));
    drop(try_acquire_price_store_operation(PriceStoreOperationKind::QuoteMutation).unwrap());

    // A file with more bars than the limit is refused before anything is stored.
    let other = test_database();
    let path = other.source("fixture.csv", FIXTURE);
    let error = import_bar_csv_with_limits(
        other.root(),
        &other.connection,
        &request(&path, "INDEX", None, 330, 0),
        &AtomicBool::new(false),
        &mut |_| {},
        &BarImportLimits {
            max_rows: 18,
            ..BarImportLimits::default()
        },
    )
    .unwrap_err();
    assert!(
        error.starts_with("The file holds more than 18 bars."),
        "{error}"
    );
    assert!(tree(other.root()).is_empty());
    drop(try_acquire_price_store_operation(PriceStoreOperationKind::QuoteMutation).unwrap());

    // Names and options are checked before the lock is taken.
    assert_refused(
        import(&other, &request(&path, "../x", None, 330, 0)),
        "cannot be used as a folder name",
    );
    assert_refused(
        import(&other, &request(&path, "INDEX", None, 7, 0)),
        "The file's time zone is not valid",
    );
}

#[test]
fn ieod_i6_the_stored_intraday_settings_decide_the_built_daily_file() {
    use crate::database::intraday_bar_refresh::refresh_intraday_bars_with_stored_settings;
    use crate::database::intraday_settings_store::write_intraday_settings;
    use crate::database::intraday_time::{DailyChartsRead, IntradaySettings};

    let _scope = test_price_store_scope();
    let database = test_database();
    let refresh = || {
        refresh_intraday_bars_with_stored_settings(
            database.root(),
            &database.connection,
            0,
            &AtomicBool::new(false),
        )
        .unwrap()
    };
    // 20:00 and 22:00 UTC on 1 October: two days on a +03:00 clock, one day
    // on a UTC clock.
    let text = "ticker,timestamp,open,high,low,close\n\
                ABC,2026-10-01 23:00:00,1,1,1,1\n\
                ABC,2026-10-02 01:00:00,2,2,2,2\n";
    let path = database.source("bars.csv", text);
    let mut first = request(&path, "XCH", None, 180, 0);
    first.sparse_minutes_confirmed = true;
    import(&database, &first).unwrap();
    assert_eq!(database.state_rows("daily_built")[0].3, 2);
    // Nothing is stored yet, so nothing is built again.
    assert_eq!(refresh().daily_files_built, 0);

    // The database's settings move the market's clock to UTC.
    write_intraday_settings(&database.connection, None, &IntradaySettings::neutral(0)).unwrap();
    assert_eq!(refresh().daily_files_built, 1);
    assert_eq!(database.state_rows("daily_built")[0].3, 1);
    assert_eq!(refresh().daily_files_built, 0);

    // The exchange name's own copy replaces the database's for its symbols.
    write_intraday_settings(
        &database.connection,
        Some("xch"),
        &IntradaySettings::neutral(180),
    )
    .unwrap();
    assert_eq!(refresh().daily_files_built, 1);
    assert_eq!(database.state_rows("daily_built")[0].3, 2);

    // A symbol with a daily file of its own keeps no built one, unless daily
    // charts always read bars built from intraday data.
    let own = database.root().join("eod_data").join("XCH");
    fs::create_dir_all(&own).unwrap();
    fs::write(own.join("ABC.eod"), b"the symbol's own daily file").unwrap();
    assert_eq!(refresh().daily_files_removed, 1);
    assert!(!database.daily_file("XCH", "ABC").exists());
    let mut always = IntradaySettings::neutral(180);
    always.daily_charts_read = DailyChartsRead::AlwaysIntraday;
    write_intraday_settings(&database.connection, Some("XCH"), &always).unwrap();
    assert_eq!(refresh().daily_files_built, 1);
    assert!(database.daily_file("XCH", "ABC").is_file());
    assert_eq!(database.state_rows("daily_built")[0].3, 2);
    assert_eq!(
        fs::read(own.join("ABC.eod")).unwrap(),
        b"the symbol's own daily file"
    );
}

/// Windows check 15: a daily file of the symbol's own can come after its built one. "Daily
/// charts read" then chooses other bars although the save builds and removes nothing, so a
/// chart cannot go by those counts.
#[test]
fn a_built_daily_file_that_is_current_is_chosen_without_being_built_again() {
    use crate::database::intraday_bar_refresh::refresh_intraday_bars_with_stored_settings;
    use crate::database::intraday_settings_store::write_intraday_settings;
    use crate::database::intraday_time::{DailyChartsRead, IntradaySettings};

    let _scope = test_price_store_scope();
    let database = test_database();
    let text = "ticker,timestamp,open,high,low,close\nABC,2026-10-01 10:00:00,1,1,1,1\n";
    let path = database.source("bars.csv", text);
    import(&database, &request(&path, "XCH", None, 0, 0)).unwrap();
    assert!(database.daily_file("XCH", "ABC").is_file());
    let own = database.root().join("eod_data").join("XCH");
    fs::create_dir_all(&own).unwrap();
    fs::write(own.join("ABC.eod"), b"the symbol's own daily file").unwrap();

    let mut always = IntradaySettings::neutral(0);
    always.daily_charts_read = DailyChartsRead::AlwaysIntraday;
    write_intraday_settings(&database.connection, Some("XCH"), &always).unwrap();
    let report = refresh_intraday_bars_with_stored_settings(
        database.root(),
        &database.connection,
        0,
        &AtomicBool::new(false),
    )
    .unwrap();
    assert_eq!(
        (report.daily_files_built, report.daily_files_removed),
        (0, 0)
    );
    assert!(database.daily_file("XCH", "ABC").is_file());
}

/// SCN-4: a day that was imported before its trading was over is unfinished until later
/// trades come, whatever is built again in between.
#[test]
fn scn4_a_day_imported_before_it_was_over_stays_unfinished() {
    use crate::database::intraday_daily_build::last_built_day_is_unfinished;
    use crate::database::intraday_time::{IntradaySettings, SessionHours};

    let _scope = test_price_store_scope();
    let database = test_database();
    let stored_at = |time_us: i64| {
        let file = fs::File::options()
            .write(true)
            .open(database.month_file("XCH", "ABC", "202610"))
            .unwrap();
        let since_epoch = std::time::Duration::from_micros(time_us as u64);
        file.set_modified(std::time::UNIX_EPOCH + since_epoch)
            .unwrap();
    };
    let forget_the_built_file = || {
        fs::remove_file(database.daily_file("XCH", "ABC")).unwrap();
        database
            .connection
            .execute(
                "DELETE FROM intraday_partition_state WHERE store = 'daily_built'",
                [],
            )
            .unwrap();
    };
    let refresh = |utc_offset: i16| {
        refresh_intraday_bars(
            database.root(),
            &database.connection,
            &DailyBarClock::neutral(utc_offset),
            &AtomicBool::new(false),
        )
        .unwrap()
    };
    let unfinished = |settings: &IntradaySettings| {
        last_built_day_is_unfinished(&database.connection, "XCH", "ABC", settings)
    };
    let all_day = IntradaySettings::neutral(0);
    let day_session = |start_minute: u16, end_minute: u16| IntradaySettings {
        day_session: SessionHours {
            start_minute,
            end_minute,
        },
        ..all_day
    };

    // Trades up to 11:00 on 1 October, stored at 11:05.
    let head = "ticker,timestamp,open,high,low,close,volume\n\
                ABC,2026-09-30 10:59:00,1,1,1,1,5\n\
                ABC,2026-10-01 10:58:00,2,2,2,2,5\n\
                ABC,2026-10-01 10:59:00,2,3,2,3,5\n";
    import_text(&database, "morning.csv", head, 0).unwrap();
    assert!(!unfinished(&all_day), "stored long after 1 October");
    forget_the_built_file();
    stored_at(OCT_1 + 665 * MINUTE);
    assert_eq!(refresh(0).daily_files_built, 1);
    assert!(unfinished(&all_day));

    // The sessions decide when a day is over, at once and with nothing built again.
    assert!(unfinished(&day_session(9 * 60, 15 * 60 + 30)));
    assert!(!unfinished(&day_session(9 * 60, 11 * 60)));
    let with_evening = IntradaySettings {
        night_session: SessionHours {
            start_minute: 17 * 60,
            end_minute: 23 * 60,
        },
        ..day_session(9 * 60, 11 * 60)
    };
    assert!(unfinished(&with_evening));

    // Built again later without a newer trade, the day is still unfinished.
    stored_at(OCT_2 + 600 * MINUTE);
    assert_eq!(refresh(60).daily_files_built, 1);
    assert!(unfinished(&all_day));
    assert_eq!(refresh(60).daily_files_built, 0);

    // The rest of the day arrives.
    let rest = "ticker,timestamp,open,high,low,close,volume\n\
                ABC,2026-10-01 15:28:00,3,4,3,4,5\n\
                ABC,2026-10-01 15:29:00,4,4,4,4,5\n";
    import_text(&database, "rest.csv", rest, 0).unwrap();
    assert!(!unfinished(&all_day));

    // A row from before this rule says nothing, so its day counts as finished.
    database
        .connection
        .execute(
            "UPDATE intraday_partition_state SET source_fingerprint = 'exchange+00:00|202610:1:0;'
             WHERE store = 'daily_built'",
            [],
        )
        .unwrap();
    assert!(!unfinished(&all_day));
}
