// Tests of the bounded intraday history read (IEOD-01, phase I5).
//
// The expected bars in `fixtures/intraday_history_expected.txt` were worked
// out apart from this code, from the design's rules, with Python's Decimal
// and datetime: 50 cases over three data sets, four clocks, the spike filter
// on and off, and tick, second, minute and hour time frames. The data sets
// are stored through the real imports of phases I3 and I4.

use super::*;
use crate::database::intraday_bar_import::{import_bar_csv, BarImportRequest};
use crate::database::intraday_bar_refresh::{write_spike_filter, SameTimePolicy};
use crate::database::intraday_format::{
    encode_bar_partition, encode_tick_partition, IntradayPartitionSpec, BAR_FLAG_IMPORTED,
};
use crate::database::intraday_range::{
    get_intraday_price_step, parse_price_step, save_intraday_price_step, write_price_step,
    IntradayPriceStepInput, IntradayPriceStepResult, SaveIntradayPriceStepInput,
};
use crate::database::intraday_tick_csv::TickCsvOptions;
use crate::database::intraday_tick_import::{import_tick_csv, TickImportRequest};
use crate::database::intraday_time::SessionHours;
use crate::database::price_store_operation_lock::test_price_store_scope;
use rusqlite::OpenFlags;
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::time::Instant;

const BTC: &str = include_str!("fixtures/intraday_ticks_btcusd_cut.csv");
const BANK: &str = include_str!("fixtures/intraday_bars_banknifty_cut.csv");
const EXPECTED: &str = include_str!("fixtures/intraday_history_expected.txt");

/// The hand-made spike case of the phase I4 tests, for `ABC` on `XCH` with
/// three size decimals. With the 1% filter the trade at 150 and the lone
/// trade at 200 are left out.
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

// 1 October 2026, 00:00:00 UTC, in microseconds.
const OCT_1: i64 = 1_790_812_800_000_000;
const SECOND: i64 = 1_000_000;
const MINUTE: i64 = 60 * SECOND;
const DAY: i64 = 86_400 * SECOND;
const PRICE: i64 = 100_000_000;
/// A range that holds every bar of every data set.
const FROM: i64 = 0;
const TO: i64 = 4_000_000_000_000_000;
const WRONG_CONTINUATION: &str = "does not belong to this request";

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

    /// Imports a tick CSV the way the app does, 1-minute bars included.
    fn import_ticks(&self, name: &str, text: &str, exchange: &str, size_decimals: u32) {
        let request = TickImportRequest {
            csv_path: self.source(name, text),
            exchange: exchange.to_string(),
            options: TickCsvOptions {
                symbol: None,
                file_utc_offset_minutes: 0,
                size_decimals,
            },
        };
        import_tick_csv(
            self.root(),
            &self.connection,
            &request,
            &AtomicBool::new(false),
            &mut |_| {},
        )
        .unwrap();
    }

    /// Imports a 1-minute bar CSV the way the app does.
    fn import_bars(&self, name: &str, text: &str, exchange: &str, offset: i16) {
        let request = BarImportRequest {
            csv_path: self.source(name, text),
            exchange: exchange.to_string(),
            options: TickCsvOptions {
                symbol: None,
                file_utc_offset_minutes: offset,
                size_decimals: 0,
            },
            same_time: SameTimePolicy::Replace,
            sparse_minutes_confirmed: false,
        };
        import_bar_csv(
            self.root(),
            &self.connection,
            &request,
            &AtomicBool::new(false),
            &mut |_| {},
        )
        .unwrap();
    }

    fn reader<'a>(&'a self, exchange: &'a str, symbol: &'a str) -> Reader<'a> {
        Reader {
            root: self.root(),
            connection: &self.connection,
            exchange,
            symbol,
            clock: DailyBarClock::neutral(0),
            filter: SpikeFilter::default(),
            limits: IntradayHistoryLimits::CONTRACT,
        }
    }
}

/// A database that holds one of the fixture's data sets.
fn database_of(data: &str, filter: SpikeFilter) -> TestDatabase {
    let database = test_database();
    write_spike_filter(&database.connection, filter).unwrap();
    match data {
        "btc" => database.import_ticks("btc.csv", BTC, "crypto", 0),
        "abc" => database.import_ticks("abc.csv", ABC_TICKS, "xch", 3),
        "bank" => database.import_bars("bank.csv", BANK, "index", 330),
        other => panic!("unknown data set {other}"),
    }
    database
}

/// The exchange, the symbol and the size scale of a data set. The names are
/// given the way a chart may send them; they are stored in capitals.
fn names_of(data: &str) -> (&'static str, &'static str, u32) {
    match data {
        "btc" => ("crypto", "btcusd", 1),
        "abc" => ("XCH", "ABC", 1_000),
        "bank" => ("Index", "BankNifty", 1),
        other => panic!("unknown data set {other}"),
    }
}

fn clock_of(name: &str) -> DailyBarClock {
    let mut clock = DailyBarClock::neutral(0);
    match name {
        "utc" => {}
        "+0530" => clock = DailyBarClock::neutral(330),
        "weekdays" => clock.settings.filter_weekends = true,
        "session" => {
            clock = DailyBarClock::neutral(330);
            clock.settings.filtering = SessionFilter::DaySessionOnly;
            clock.settings.day_session = SessionHours {
                start_minute: 9 * 60 + 15,
                end_minute: 15 * 60 + 30,
            };
        }
        other => panic!("unknown clock {other}"),
    }
    clock
}

/// One symbol read with a given clock, spike filter and limits.
#[derive(Clone, Copy)]
struct Reader<'a> {
    root: &'a Path,
    connection: &'a Connection,
    exchange: &'a str,
    symbol: &'a str,
    clock: DailyBarClock,
    filter: SpikeFilter,
    limits: IntradayHistoryLimits,
}

impl Reader<'_> {
    fn input(
        &self,
        frame: &str,
        from_us: i64,
        to_us: i64,
        limit: usize,
        before: Option<&str>,
    ) -> IntradayHistoryInput {
        IntradayHistoryInput {
            version: 1,
            symbol: self.symbol.to_string(),
            exchange: self.exchange.to_string(),
            time_frame: frame.to_string(),
            from_us,
            to_us,
            limit,
            before: before.map(str::to_string),
            renko: None,
        }
    }

    fn page(
        &self,
        frame: &str,
        from_us: i64,
        to_us: i64,
        limit: usize,
        before: Option<&str>,
    ) -> Result<IntradayHistoryPage, String> {
        read_intraday_history_with(
            self.root,
            self.connection,
            &self.input(frame, from_us, to_us, limit, before),
            &self.clock,
            self.filter,
            self.limits,
        )
    }

    /// The whole range in one page of the largest size.
    fn whole(&self, frame: &str) -> IntradayHistoryPage {
        self.page(frame, FROM, TO, self.limits.max_page_bars, None)
            .unwrap()
    }

    /// Every page of a range, newest first, following each continuation.
    fn pages(
        &self,
        frame: &str,
        from_us: i64,
        to_us: i64,
        limit: usize,
    ) -> Vec<IntradayHistoryPage> {
        let mut pages: Vec<IntradayHistoryPage> = Vec::new();
        let mut before: Option<String> = None;
        loop {
            let page = self
                .page(frame, from_us, to_us, limit, before.as_deref())
                .unwrap();
            before = page.metadata.history_page.next_before.clone();
            pages.push(page);
            if before.is_none() {
                return pages;
            }
            assert!(pages.len() < 100_000, "the pages never end");
        }
    }
}

/// The bars of pages read newest first, in time order.
fn joined(pages: &[IntradayHistoryPage]) -> Vec<IntradayHistoryBar> {
    pages
        .iter()
        .rev()
        .flat_map(|page| page.bars.iter().copied())
        .collect()
}

/// Bars affected, trades left out and bars dropped, summed over pages.
fn filter_sums(pages: &[IntradayHistoryPage]) -> (u32, Option<u64>, Option<u32>) {
    let filter = |page: &IntradayHistoryPage| page.metadata.spike_filter.clone();
    (
        pages.iter().map(|page| filter(page).bars_affected).sum(),
        pages.iter().map(|page| filter(page).trades_left_out).sum(),
        pages.iter().map(|page| filter(page).bars_dropped).sum(),
    )
}

/// One case of the fixture.
struct ExpectedCase {
    data: String,
    clock: String,
    filter: String,
    frame: String,
    /// Bars affected, trades left out, bars dropped.
    sums: (u32, Option<u64>, Option<u32>),
    bars: Vec<IntradayHistoryBar>,
}

impl ExpectedCase {
    fn label(&self) -> String {
        format!(
            "{} {} {} {}",
            self.data, self.clock, self.filter, self.frame
        )
    }

    fn reader<'a>(&self, databases: &'a Databases) -> Reader<'a> {
        let database = &databases[&(self.data.clone(), self.filter.clone())];
        let (exchange, symbol, _) = names_of(&self.data);
        Reader {
            clock: clock_of(&self.clock),
            filter: SpikeFilter::parse(&self.filter).unwrap(),
            ..database.reader(exchange, symbol)
        }
    }
}

type Databases = BTreeMap<(String, String), TestDatabase>;

/// The cases of the fixture and its response bytes as `(case label, hex)`.
fn expected_cases() -> (Vec<ExpectedCase>, Vec<(String, String)>) {
    fn number<T: std::str::FromStr>(text: &str) -> T {
        text.parse()
            .unwrap_or_else(|_| panic!("the fixture holds an unreadable number {text:?}"))
    }
    fn count<T: std::str::FromStr>(text: &str) -> Option<T> {
        (text != "-").then(|| number(text))
    }
    let mut cases: Vec<ExpectedCase> = Vec::new();
    let mut envelopes = Vec::new();
    for line in EXPECTED.lines() {
        let fields: Vec<&str> = line.split_whitespace().collect();
        match fields.as_slice() {
            [] => {}
            [first, ..] if first.starts_with('#') => {}
            ["case", data, clock, filter, frame] => cases.push(ExpectedCase {
                data: data.to_string(),
                clock: clock.to_string(),
                filter: filter.to_string(),
                frame: frame.to_string(),
                sums: (0, None, None),
                bars: Vec::new(),
            }),
            ["sum", affected, left_out, dropped] => {
                cases.last_mut().unwrap().sums =
                    (number(affected), count(left_out), count(dropped));
            }
            ["bar", start, end, open, high, low, close, volume, open_interest, trades, flags] => {
                cases.last_mut().unwrap().bars.push(IntradayHistoryBar {
                    start_us: number(start),
                    end_us: number(end),
                    open: number(open),
                    high: number(high),
                    low: number(low),
                    close: number(close),
                    volume: number(volume),
                    open_interest: number(open_interest),
                    trade_count: number(trades),
                    flags: number(flags),
                });
            }
            ["envelope", data, clock, filter, frame, hex] => {
                envelopes.push((format!("{data} {clock} {filter} {frame}"), hex.to_string()));
            }
            other => panic!("the fixture holds an unreadable line: {other:?}"),
        }
    }
    (cases, envelopes)
}

/// One database for each data set and spike filter the cases use.
fn databases_of(cases: &[ExpectedCase]) -> Databases {
    let mut databases = Databases::new();
    for case in cases {
        databases
            .entry((case.data.clone(), case.filter.clone()))
            .or_insert_with(|| database_of(&case.data, SpikeFilter::parse(&case.filter).unwrap()));
    }
    databases
}

fn bars_of(cases: &[ExpectedCase], label: &str) -> Vec<IntradayHistoryBar> {
    cases
        .iter()
        .find(|case| case.label() == label)
        .unwrap_or_else(|| panic!("the fixture has no case {label}"))
        .bars
        .clone()
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn assert_refused<T: std::fmt::Debug>(result: Result<T, String>, expected: &str) {
    let error = result.expect_err("the read must be refused");
    assert!(
        error.contains(expected),
        "expected an error containing {expected:?}, got {error:?}"
    );
}

/// Every folder and file under a database folder but the SQLite files, with
/// each file's bytes. Folders end with `/`.
fn tree(root: &Path) -> BTreeMap<String, Vec<u8>> {
    fn walk(directory: &Path, prefix: &str, entries: &mut BTreeMap<String, Vec<u8>>) {
        for entry in fs::read_dir(directory).unwrap() {
            let entry = entry.unwrap();
            let name = format!("{prefix}{}", entry.file_name().to_string_lossy());
            if entry.file_type().unwrap().is_dir() {
                entries.insert(format!("{name}/"), Vec::new());
                walk(&entry.path(), &format!("{name}/"), entries);
            } else if !name.starts_with("market-data.sqlite3") {
                entries.insert(name, fs::read(entry.path()).unwrap());
            }
        }
    }
    let mut entries = BTreeMap::new();
    walk(root, "", &mut entries);
    entries
}

/// Every table of a database with all of its rows as text.
fn tables(connection: &Connection) -> Vec<(String, Vec<String>)> {
    let names: Vec<String> = connection
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    names
        .into_iter()
        .map(|name| {
            let mut statement = connection
                .prepare(&format!("SELECT * FROM \"{name}\" ORDER BY 1, 2, 3"))
                .unwrap();
            let columns = statement.column_count();
            let rows = statement
                .query_map([], |row| {
                    let mut text = String::new();
                    for column in 0..columns {
                        text.push_str(&format!("{:?}|", row.get_ref(column)?));
                    }
                    Ok(text)
                })
                .unwrap()
                .collect::<Result<Vec<String>, _>>()
                .unwrap();
            (name, rows)
        })
        .collect()
}

#[test]
fn every_time_frame_gives_the_bars_worked_out_apart_from_this_code() {
    let _scope = test_price_store_scope();
    let (cases, envelopes) = expected_cases();
    // The fixture is whole: a cut file must not pass as "nothing to compare".
    assert_eq!(cases.len(), 50);
    assert_eq!(cases.iter().map(|case| case.bars.len()).sum::<usize>(), 534);
    assert_eq!(envelopes.len(), 1);
    for unit in ['t', 's', 'm', 'h'] {
        assert!(cases.iter().any(|case| case.frame.ends_with(unit)));
    }
    let databases = databases_of(&cases);
    for case in &cases {
        let label = case.label();
        let page = case.reader(&databases).whole(&case.frame);
        assert_eq!(page.bars, case.bars, "{label}");
        let (exchange, symbol, size_scale) = names_of(&case.data);
        let from_ticks = case.frame.ends_with('t') || case.frame.ends_with('s');
        let metadata = &page.metadata;
        assert_eq!(metadata.version, 1, "{label}");
        assert_eq!(metadata.requested_symbol, symbol.to_uppercase(), "{label}");
        assert_eq!(
            metadata.requested_exchange,
            exchange.to_uppercase(),
            "{label}"
        );
        assert_eq!(metadata.time_frame, case.frame, "{label}");
        assert_eq!(
            metadata.source,
            if from_ticks {
                IntradayHistorySource::Ticks
            } else {
                IntradayHistorySource::MinuteBars
            },
            "{label}"
        );
        assert_eq!(metadata.bar_count, case.bars.len(), "{label}");
        assert_eq!(metadata.price_scale, Some(100_000_000), "{label}");
        assert_eq!(metadata.size_scale, Some(size_scale), "{label}");
        assert_eq!(
            metadata.finest_time_frame.as_deref(),
            Some(if case.data == "bank" { "1m" } else { "1t" }),
            "{label}"
        );
        assert_eq!(metadata.spike_filter.setting, case.filter, "{label}");
        assert_eq!(
            filter_sums(std::slice::from_ref(&page)),
            case.sums,
            "{label}"
        );
        assert_eq!(metadata.bar_months_not_current, 0, "{label}");
        assert_eq!(
            metadata.history_page,
            IntradayHistoryPageInfo {
                version: 1,
                next_before: None,
                stopped_by: IntradayHistoryStop::End,
            },
            "{label}"
        );
    }
    // What one request read: every trade, or every 1-minute bar.
    let records = |label: &str, frame: &str| {
        let case = cases
            .iter()
            .find(|case| case.label() == format!("{label} {frame}"))
            .unwrap();
        case.reader(&databases).whole(frame).metadata.records_read
    };
    assert_eq!(records("btc utc 100bp", "7t"), 85);
    assert_eq!(records("btc +0530 100bp", "90s"), 85);
    assert_eq!(records("btc utc 100bp", "1h"), 6);
    assert_eq!(records("abc utc 100bp", "1s"), 9);
    assert_eq!(records("abc utc 100bp", "3m"), 5);
    assert_eq!(records("bank +0530 100bp", "5m"), 19);
}

#[test]
fn the_database_s_own_clock_and_filter_are_used() {
    let _scope = test_price_store_scope();
    let (cases, _) = expected_cases();
    let read = |database: &TestDatabase, exchange: &str, symbol: &str, frame: &str| {
        let input = database
            .reader(exchange, symbol)
            .input(frame, FROM, TO, 4_096, None);
        read_intraday_history(database.root(), &database.connection, &input).unwrap()
    };
    // The bar import stored +05:30 as the market's time zone: hours are cut
    // on that clock.
    let bank = database_of("bank", SpikeFilter::default());
    assert_eq!(
        read(&bank, "index", "banknifty", "1h").bars,
        bars_of(&cases, "bank +0530 100bp 1h")
    );
    // 180 minutes is three hours: one form, the same bars.
    let as_minutes = read(&bank, "index", "banknifty", "180m");
    assert_eq!(as_minutes.metadata.time_frame, "3h");
    assert_eq!(as_minutes.bars, bars_of(&cases, "bank +0530 100bp 3h"));
    // The tick import stored UTC, and the stored filter is read: first 1%,
    // then off.
    let abc = database_of("abc", SpikeFilter::default());
    let filtered = read(&abc, "xch", "abc", "2t");
    assert_eq!(filtered.bars, bars_of(&cases, "abc utc 100bp 2t"));
    assert_eq!(filtered.metadata.spike_filter.setting, "100bp");
    write_spike_filter(&abc.connection, SpikeFilter::Off).unwrap();
    let unfiltered = read(&abc, "xch", "abc", "2t");
    assert_eq!(unfiltered.bars, bars_of(&cases, "abc utc off 2t"));
    assert_eq!(unfiltered.metadata.spike_filter.setting, "off");
    assert_eq!(unfiltered.metadata.spike_filter.trades_left_out, Some(0));
}

#[test]
fn pages_of_any_size_join_into_the_same_bars() {
    let _scope = test_price_store_scope();
    let (cases, _) = expected_cases();
    let databases = databases_of(&cases);
    for case in &cases {
        for limit in [1, 2, 3, 7, 4_096] {
            let label = format!("{} in pages of {limit}", case.label());
            let pages = case.reader(&databases).pages(&case.frame, FROM, TO, limit);
            assert_eq!(joined(&pages), case.bars, "{label}");
            assert_eq!(
                pages.len(),
                case.bars.len().div_ceil(limit).max(1),
                "{label}: no page is short and none is empty"
            );
            let (last, full) = pages.split_last().unwrap();
            for page in full {
                assert_eq!(page.bars.len(), limit, "{label}");
                assert_eq!(page.metadata.bar_count, limit, "{label}");
                assert_eq!(
                    page.metadata.history_page.stopped_by,
                    IntradayHistoryStop::Bars,
                    "{label}"
                );
            }
            assert_eq!(
                last.metadata.history_page.stopped_by,
                IntradayHistoryStop::End,
                "{label}"
            );
            // What the filter did is counted once, on the page that holds it.
            assert_eq!(filter_sums(&pages), case.sums, "{label}");
        }
    }
}

#[test]
fn a_continuation_can_be_used_again_and_gives_the_same_page() {
    let _scope = test_price_store_scope();
    let database = database_of("btc", SpikeFilter::default());
    let reader = database.reader("crypto", "btcusd");
    for frame in ["7t", "15s", "1m"] {
        let first = reader.page(frame, FROM, TO, 2, None).unwrap();
        let before = first.metadata.history_page.next_before.clone().unwrap();
        let second = reader.page(frame, FROM, TO, 2, Some(&before)).unwrap();
        let again = reader.page(frame, FROM, TO, 2, Some(&before)).unwrap();
        assert_eq!(second, again, "{frame}");
        // The page size may change between requests.
        let wider = reader.page(frame, FROM, TO, 3, Some(&before)).unwrap();
        assert_eq!(wider.bars[1..], second.bars[..], "{frame}");
        assert!(
            second.bars.last().unwrap().start_us <= first.bars[0].start_us,
            "{frame}"
        );
    }
}

#[test]
fn a_request_stops_at_the_record_limit_on_a_whole_day() {
    let _scope = test_price_store_scope();
    let (cases, _) = expected_cases();
    let databases = databases_of(&cases);
    let case_of = |label: &str| cases.iter().find(|case| case.label() == label).unwrap();

    // BTCUSD has 54 trades on 1 October, 11 on 2 October and 20 on later
    // days. With room for 54, the first request reads the 31 trades from
    // 2 October on and stops before the day that no longer fits.
    for frame in ["1t", "7t", "40t", "1s", "15s", "60s"] {
        let case = case_of(&format!("btc utc 100bp {frame}"));
        let mut reader = case.reader(&databases);
        reader.limits.max_records = 54;
        let pages = reader.pages(frame, FROM, TO, 4_096);
        assert_eq!(pages.len(), 2, "{frame}");
        let (newer, older) = (&pages[0], &pages[1]);
        assert_eq!(
            newer.metadata.history_page.stopped_by,
            IntradayHistoryStop::Records
        );
        assert_eq!(newer.metadata.records_read, 31, "{frame}");
        assert_eq!(
            older.metadata.history_page.stopped_by,
            IntradayHistoryStop::End
        );
        assert_eq!(older.metadata.records_read, 54, "{frame}");
        // The cut falls between two days: no bar is split or repeated.
        assert!(
            newer.bars.iter().all(|bar| bar.start_us >= OCT_1 + DAY),
            "{frame}"
        );
        assert!(
            older.bars.iter().all(|bar| bar.start_us < OCT_1 + DAY),
            "{frame}"
        );
        assert_eq!(joined(&pages), case.bars, "{frame}");
        assert_eq!(filter_sums(&pages), case.sums, "{frame}");
        // Any room from the largest day up, with any page size, joins the same.
        for max_records in [54, 55, 65, 66, 84, 85] {
            for limit in [1, 5, 4_096] {
                reader.limits.max_records = max_records;
                let pages = reader.pages(frame, FROM, TO, limit);
                let label = format!("{frame}, {max_records} records, pages of {limit}");
                assert_eq!(joined(&pages), case.bars, "{label}");
                assert_eq!(filter_sums(&pages), case.sums, "{label}");
                assert!(
                    pages
                        .iter()
                        .all(|page| page.metadata.records_read <= max_records),
                    "{label}"
                );
            }
        }
    }

    // On a +05:30 clock one day holds the end of one UTC day file and the
    // start of the next: 65 trades for the day of 2 October.
    let case = case_of("btc +0530 100bp 7t");
    let mut reader = case.reader(&databases);
    for max_records in [65, 70, 85] {
        reader.limits.max_records = max_records;
        let pages = reader.pages("7t", FROM, TO, 3);
        assert_eq!(joined(&pages), case.bars, "{max_records}");
        assert_eq!(filter_sums(&pages), case.sums, "{max_records}");
    }

    // 1-minute bars: BANKNIFTY has 2, 3, 1, 3, 5 and 5 bars in six month
    // files, newest first. On +05:30 a day that starts a month begins in the
    // month file before, so the day of 1 November 2024 needs two files (3 and
    // 5 bars), and so does the day of 1 October 2024 (5 and 5). With room
    // for 10, the first request reads four files, 9 bars, before it finds
    // that the fifth does not fit; it returns the six bars of whole days.
    for frame in ["1m", "2m", "5m", "1h", "3h"] {
        let case = case_of(&format!("bank +0530 100bp {frame}"));
        let mut reader = case.reader(&databases);
        reader.limits.max_records = 10;
        let pages = reader.pages(frame, FROM, TO, 4_096);
        let read: Vec<(u64, IntradayHistoryStop)> = pages
            .iter()
            .map(|page| {
                (
                    page.metadata.records_read,
                    page.metadata.history_page.stopped_by,
                )
            })
            .collect();
        assert_eq!(
            read,
            [
                (9, IntradayHistoryStop::Records),
                (8, IntradayHistoryStop::Records),
                (10, IntradayHistoryStop::End)
            ],
            "{frame}"
        );
        assert!(
            pages[0]
                .bars
                .iter()
                .all(|bar| bar.start_us > OCT_1 - 500 * DAY),
            "{frame}: only bars of 2025 and 2026"
        );
        assert_eq!(joined(&pages), case.bars, "{frame}");
        for max_records in [10, 11, 14, 19] {
            for limit in [1, 4, 4_096] {
                reader.limits.max_records = max_records;
                assert_eq!(
                    joined(&reader.pages(frame, FROM, TO, limit)),
                    case.bars,
                    "{frame}, {max_records} records, pages of {limit}"
                );
            }
        }
    }
}

#[test]
fn a_day_of_trades_larger_than_the_record_limit_gets_a_request_of_its_own() {
    let _scope = test_price_store_scope();
    let database = database_of("btc", SpikeFilter::default());
    let whole = database.reader("crypto", "btcusd");
    let mut reader = whole;
    reader.limits.max_records = 53;
    for frame in ["1t", "7t", "1s", "15s"] {
        // The newer days are read whole. The continuation stands before the
        // day of 54 trades, which the next request reads in parts.
        let newer = reader.page(frame, FROM, TO, 4_096, None).unwrap();
        assert_eq!(
            newer.metadata.history_page.stopped_by,
            IntradayHistoryStop::Records
        );
        assert_eq!(newer.metadata.records_read, 31, "{frame}");
        assert!(
            newer.bars.iter().all(|bar| bar.start_us >= OCT_1 + DAY),
            "{frame}"
        );
        let before = newer.metadata.history_page.next_before.clone().unwrap();
        let busy = reader.page(frame, FROM, TO, 4_096, Some(&before)).unwrap();
        assert_eq!(busy.metadata.records_read, 54, "{frame}");
        assert_eq!(
            busy.metadata.history_page.stopped_by,
            IntradayHistoryStop::End
        );
        // The same bars and the same counts as a read with room for the day.
        let expected = whole.page(frame, FROM, OCT_1 + DAY, 4_096, None).unwrap();
        assert!(!expected.bars.is_empty());
        assert_eq!(busy.bars, expected.bars, "{frame}");
        assert_eq!(
            busy.metadata.spike_filter, expected.metadata.spike_filter,
            "{frame}"
        );
        // Asked for alone, the day reads the same way, and a small page
        // inside it carries a continuation like any other.
        let alone = reader.page(frame, FROM, OCT_1 + DAY, 4_096, None).unwrap();
        assert_eq!(alone.bars, expected.bars, "{frame}");
        let small = reader.page(frame, FROM, OCT_1 + DAY, 1, None).unwrap();
        assert_eq!(
            small.bars,
            expected.bars[expected.bars.len() - 1..],
            "{frame}"
        );
        assert_eq!(
            small.metadata.history_page,
            whole
                .page(frame, FROM, OCT_1 + DAY, 1, None)
                .unwrap()
                .metadata
                .history_page,
            "{frame}"
        );
    }
    // A longer time frame reads the same day from its six 1-minute bars.
    assert_eq!(
        reader.page("1h", FROM, TO, 4_096, None).unwrap().bars.len(),
        6
    );

    // Two day files of one day on a +05:30 clock: 54 + 11 trades.
    let mut whole = whole;
    whole.clock = DailyBarClock::neutral(330);
    reader.clock = DailyBarClock::neutral(330);
    reader.limits.max_records = 64;
    let to_us = OCT_1 + DAY + 18 * 60 * MINUTE;
    // The newest day of that clock needs both files and is read in parts. The
    // day before it needs the first file again and gets the next request.
    let busy = reader.page("7t", FROM, to_us, 4_096, None).unwrap();
    assert_eq!(busy.metadata.records_read, 65);
    assert_eq!(
        busy.metadata.history_page.stopped_by,
        IntradayHistoryStop::Records
    );
    assert_eq!(
        joined(&reader.pages("7t", FROM, to_us, 4_096)),
        whole.page("7t", FROM, to_us, 4_096, None).unwrap().bars
    );

    // 1-minute bars are stored a month to a file, at most 44,640 to a month,
    // so a day of them never comes near the real limit. A limit below one day
    // is still refused for them.
    let bank = database_of("bank", SpikeFilter::default());
    let mut reader = bank.reader("index", "banknifty");
    reader.clock = DailyBarClock::neutral(330);
    reader.limits.max_records = 9;
    // The six bars of 2025 and 2026, then the day of 1 November 2024, and
    // then the day of 1 October 2024, which needs two month files of 5 bars.
    let newest = reader.page("1m", FROM, TO, 4_096, None).unwrap();
    assert_eq!(newest.bars.len(), 6);
    let before = newest.metadata.history_page.next_before.clone().unwrap();
    let newer = reader.page("1m", FROM, TO, 4_096, Some(&before)).unwrap();
    assert_eq!((newer.bars.len(), newer.metadata.records_read), (3, 8));
    let before = newer.metadata.history_page.next_before.clone().unwrap();
    assert_refused(
        reader.page("1m", FROM, TO, 4_096, Some(&before)),
        "BANKNIFTY on INDEX has 10 1-minute bars in the files of one day. One read loads at most 9",
    );
}

/// Whether a time frame is built from the tick store.
fn is_from_ticks(frame: &str) -> bool {
    TimeFrame::parse(frame).unwrap().normalized().source() == BarSource::Ticks
}

/// Reads a range whole and in parts, with pages of several sizes, and holds
/// the two against each other: the bars and what the spike filter did.
fn assert_parts_read_like_the_whole(
    whole: Reader<'_>,
    frame: &str,
    from_us: i64,
    to_us: i64,
    what: &str,
) {
    for max_records in [1, 5, 53] {
        let mut parts = whole;
        parts.limits.max_records = max_records;
        for limit in [1, 2, 7, 4_096] {
            let expected = whole.pages(frame, from_us, to_us, limit);
            let read = parts.pages(frame, from_us, to_us, limit);
            let label = format!("{what} {frame}, at most {max_records} records, pages of {limit}");
            assert_eq!(joined(&read), joined(&expected), "{label}");
            assert_eq!(filter_sums(&read), filter_sums(&expected), "{label}");
            // No page is larger than asked for, and none repeats a bar.
            assert!(read.iter().all(|page| page.bars.len() <= limit), "{label}");
        }
    }
}

#[test]
fn every_fixture_case_from_ticks_reads_the_same_in_parts() {
    let _scope = test_price_store_scope();
    let (cases, _) = expected_cases();
    let databases = databases_of(&cases);
    let mut compared = 0;
    for case in cases.iter().filter(|case| is_from_ticks(&case.frame)) {
        let whole = case.reader(&databases);
        // The fixture's bars were worked out apart from this code.
        let mut parts = whole;
        parts.limits.max_records = 1;
        assert_eq!(
            joined(&parts.pages(&case.frame, FROM, TO, 4_096)),
            case.bars,
            "{}",
            case.label()
        );
        assert_eq!(
            filter_sums(&parts.pages(&case.frame, FROM, TO, 3)),
            case.sums,
            "{}",
            case.label()
        );
        assert_parts_read_like_the_whole(whole, &case.frame, FROM, TO, &case.label());
        compared += 1;
    }
    assert!(compared >= 20, "{compared} cases from ticks");
}

#[test]
fn clocks_sessions_and_ranges_read_the_same_in_parts() {
    let _scope = test_price_store_scope();
    let frames = ["1t", "3t", "7t", "40t", "1s", "15s", "90s", "3599s"];
    for (data, filter) in [
        ("btc", SpikeFilter::default()),
        ("abc", SpikeFilter::default()),
        ("abc", SpikeFilter::Off),
        ("abc", SpikeFilter::basis_points(5_000).unwrap()),
    ] {
        let database = database_of(data, filter);
        let (exchange, symbol, _) = names_of(data);
        for clock in ["utc", "+0530", "weekdays", "session"] {
            let mut whole = database.reader(exchange, symbol);
            whole.clock = clock_of(clock);
            whole.filter = filter;
            if clock == "session" {
                // A session the fixtures trade in: 05:30 to 05:45 on the +05:30 clock
                // is the first quarter of an hour of a UTC day.
                whole.clock.settings.day_session = SessionHours {
                    start_minute: 5 * 60 + 30,
                    end_minute: 5 * 60 + 45,
                };
            }
            let what = format!("{data} {clock} {filter:?}");
            // The times of every trade the chart shows, to cut ranges at.
            let trades = joined(&whole.pages("1t", FROM, TO, 4_096));
            assert!(!trades.is_empty(), "{what}");
            let at = |part: usize| trades[(trades.len() - 1) * part / 8].start_us;
            let ranges = [
                (FROM, TO),
                (at(1), at(7)),
                (at(2) + 1, at(6) + 1),
                (at(3), at(3) + 1),
                (at(4) - 1, at(5)),
                (FROM, at(2)),
                (at(6), TO),
                (at(4), at(4)),
            ];
            for frame in frames {
                for (from_us, to_us) in ranges {
                    assert_parts_read_like_the_whole(whole, frame, from_us, to_us, &what);
                }
            }
        }
    }
}

#[test]
fn range_bars_read_the_same_in_parts() {
    let _scope = test_price_store_scope();
    let database = range_database("0.5");
    for filter in [SpikeFilter::Off, SpikeFilter::default()] {
        for clock in ["utc", "+0530"] {
            let mut whole = range_reader(&database);
            whole.filter = filter;
            whole.clock = clock_of(clock);
            let what = format!("range {clock} {filter:?}");
            let trades = joined(&whole.pages("1t", FROM, TO, 4_096));
            let at = |part: usize| trades[(trades.len() - 1) * part / 4].start_us;
            for frame in ["1r", "4r", "10r", "1000r"] {
                for (from_us, to_us) in [(FROM, TO), (at(1), at(3)), (at(1) + 1, TO), (FROM, at(2))]
                {
                    assert_parts_read_like_the_whole(whole, frame, from_us, to_us, &what);
                }
            }
        }
    }
    // The hand-checked bars, read in parts.
    let mut parts = range_reader(&database);
    parts.limits.max_records = 1;
    assert_eq!(joined(&parts.pages("10r", FROM, TO, 2)), hand_checked_10r());
}

#[test]
fn a_page_inside_a_day_read_in_parts_is_the_page_of_a_whole_read() {
    let _scope = test_price_store_scope();
    let database = database_of("btc", SpikeFilter::default());
    let whole = database.reader("crypto", "btcusd");
    let mut parts = whole;
    parts.limits.max_records = 1;
    // One day in the range, so both reads stop for the same reason every time.
    let (from_us, to_us) = (OCT_1, OCT_1 + DAY);
    for frame in ["1t", "7t", "1s", "15s"] {
        for limit in [1, 2, 7, 4_096] {
            let (mut before_whole, mut before_parts): (Option<String>, Option<String>) =
                (None, None);
            loop {
                let expected = whole
                    .page(frame, from_us, to_us, limit, before_whole.as_deref())
                    .unwrap();
                let read = parts
                    .page(frame, from_us, to_us, limit, before_parts.as_deref())
                    .unwrap();
                // Bars, counts, records read, why it stopped and where it goes on.
                assert_eq!(read, expected, "{frame}, pages of {limit}");
                before_whole = expected.metadata.history_page.next_before.clone();
                before_parts = read.metadata.history_page.next_before.clone();
                if before_whole.is_none() {
                    break;
                }
            }
        }
    }
}

#[test]
fn a_day_read_in_parts_refuses_what_a_whole_read_refuses() {
    let _scope = test_price_store_scope();
    let database = database_of("btc", SpikeFilter::default());
    let mut reader = database.reader("crypto", "btcusd");
    reader.limits.max_records = 1;
    let path =
        tick_partition_path(database.root(), "CRYPTO", "BTCUSD", OCT_1.div_euclid(DAY)).unwrap();
    let good = fs::read(&path).unwrap();
    let read = |reader: &Reader<'_>| reader.page("1t", OCT_1, OCT_1 + DAY, 4_096, None);
    assert_eq!(read(&reader).unwrap().bars.len(), 54);

    // A changed record: the page is not given, though the page was full
    // before the changed record was reached.
    let mut changed = good.clone();
    let last = changed.len() - 20;
    changed[last] ^= 0x01;
    fs::write(&path, &changed).unwrap();
    assert_refused(read(&reader), "is damaged. Intraday record CRC-32 mismatch");
    assert_refused(
        reader.page("1t", OCT_1, OCT_1 + 2 * SECOND, 1, None),
        "CRC-32 mismatch",
    );

    // A file cut short.
    fs::write(&path, &good[..good.len() - 32]).unwrap();
    assert_refused(read(&reader), "does not match its record count");

    // Another symbol's file in this symbol's place.
    let other = database_of("abc", SpikeFilter::default());
    let other_path =
        tick_partition_path(other.root(), "XCH", "ABC", OCT_1.div_euclid(DAY)).unwrap();
    fs::copy(&other_path, &path).unwrap();
    assert_refused(
        read(&reader),
        "does not belong where it is stored: it is for ABC on XCH",
    );

    // The good file again reads again.
    fs::write(&path, &good).unwrap();
    assert_eq!(read(&reader).unwrap().bars.len(), 54);
}

/// 12,000 trades, one a second, 6,000 from midnight on each of two days.
fn steady_trade(index: usize) -> (i64, i64) {
    let (day, second) = (index / 6_000, index % 6_000);
    let time_us = OCT_1 + day as i64 * DAY + second as i64 * SECOND;
    // 100.00 to 100.49: never 1% away from the trade before.
    let price = 100 * PRICE + (index * 7 % 50) as i64 * (PRICE / 100);
    (time_us, price)
}

fn steady_database() -> TestDatabase {
    let mut csv = String::from("symbol,price,size,timestamp\n");
    for index in 0..12_000 {
        let (time_us, price) = steady_trade(index);
        let second = (time_us - OCT_1) / SECOND % 86_400;
        csv.push_str(&format!(
            "SYN,{}.{:02},1,2026-10-{:02} {:02}:{:02}:{:02}\n",
            price / PRICE,
            price % PRICE / (PRICE / 100),
            1 + (time_us - OCT_1) / DAY,
            second / 3_600,
            second / 60 % 60,
            second % 60
        ));
    }
    let database = test_database();
    database.import_ticks("steady.csv", &csv, "syn", 0);
    database
}

#[test]
fn a_page_holds_4096_bars_and_no_more() {
    let _scope = test_price_store_scope();
    let database = steady_database();
    let reader = database.reader("syn", "syn");
    let read = |frame: &str, limit: usize, before: Option<&str>| {
        read_intraday_history(
            database.root(),
            &database.connection,
            &reader.input(frame, FROM, TO, limit, before),
        )
    };
    let unsupported = "Unsupported intraday history page version or size.";
    assert_refused(read("1s", 4_097, None), unsupported);
    assert_refused(read("1s", 0, None), unsupported);

    for frame in ["1t", "1s"] {
        let mut pages = Vec::new();
        let mut before: Option<String> = None;
        loop {
            let page = read(frame, 4_096, before.as_deref()).unwrap();
            before = page.metadata.history_page.next_before.clone();
            pages.push(page);
            if before.is_none() {
                break;
            }
        }
        let sizes: Vec<usize> = pages.iter().map(|page| page.bars.len()).collect();
        assert_eq!(sizes, [4_096, 4_096, 3_808], "{frame}");
        let stops: Vec<IntradayHistoryStop> = pages
            .iter()
            .map(|page| page.metadata.history_page.stopped_by)
            .collect();
        assert_eq!(
            stops,
            [
                IntradayHistoryStop::Bars,
                IntradayHistoryStop::Bars,
                IntradayHistoryStop::End
            ],
            "{frame}"
        );
        // The first page is inside the second day, the second crosses into
        // the first day, and each trade is its own bar.
        let bars = joined(&pages);
        assert_eq!(bars.len(), 12_000, "{frame}");
        for (index, bar) in bars.iter().enumerate() {
            let (time_us, price) = steady_trade(index);
            let end_us = if frame == "1t" {
                time_us
            } else {
                time_us + SECOND
            };
            assert_eq!(
                *bar,
                IntradayHistoryBar {
                    start_us: time_us,
                    end_us,
                    open: price,
                    high: price,
                    low: price,
                    close: price,
                    volume: 1,
                    open_interest: 0,
                    trade_count: 1,
                    flags: BAR_FLAG_BUILT_FROM_TICKS,
                },
                "{frame} bar {index}"
            );
        }
    }

    // Five trades to a bar, counted from the first trade of each day, and
    // 1-minute bars of 60 trades.
    for (frame, size) in [("5t", 5), ("1m", 60)] {
        let page = read(frame, 4_096, None).unwrap();
        assert_eq!(page.bars.len(), 12_000 / size, "{frame}");
        for (index, bar) in page.bars.iter().enumerate() {
            let trades: Vec<(i64, i64)> = (index * size..(index + 1) * size)
                .map(steady_trade)
                .collect();
            let prices = trades.iter().map(|trade| trade.1);
            let end_us = if frame == "5t" {
                trades[size - 1].0
            } else {
                trades[0].0 + MINUTE
            };
            assert_eq!(
                (bar.start_us, bar.end_us),
                (trades[0].0, end_us),
                "{frame} bar {index}"
            );
            assert_eq!(
                (bar.open, bar.high, bar.low, bar.close),
                (
                    trades[0].1,
                    prices.clone().max().unwrap(),
                    prices.min().unwrap(),
                    trades[size - 1].1
                ),
                "{frame} bar {index}"
            );
            assert_eq!((bar.volume, bar.trade_count), (size as u64, size as u32));
        }
    }
}

#[test]
fn a_bar_belongs_to_the_range_by_its_start_and_is_always_whole() {
    let _scope = test_price_store_scope();
    let (cases, _) = expected_cases();
    let databases = databases_of(&cases);
    for case in &cases {
        let reader = case.reader(&databases);
        let count = case.bars.len();
        let picks = [0, count / 3, count * 2 / 3, count - 1];
        for &first in &picks {
            for &last in &picks {
                for (from_shift, to_shift) in [(0, 0), (1, 0), (0, 1), (-1, -1), (1, 1)] {
                    let from_us = case.bars[first].start_us + from_shift;
                    let to_us = case.bars[last].start_us + to_shift;
                    let label = format!("{} from {from_us} to {to_us}", case.label());
                    let expected: Vec<IntradayHistoryBar> = case
                        .bars
                        .iter()
                        .filter(|bar| bar.start_us >= from_us && bar.start_us < to_us)
                        .copied()
                        .collect();
                    // A bar the range cuts through comes whole or not at all:
                    // each is equal to the bar of the unbounded read.
                    let page = reader
                        .page(&case.frame, from_us, to_us, 4_096, None)
                        .unwrap();
                    assert_eq!(page.bars, expected, "{label}");
                    assert_eq!(
                        page.metadata.history_page.stopped_by,
                        IntradayHistoryStop::End,
                        "{label}"
                    );
                    assert_eq!(
                        joined(&reader.pages(&case.frame, from_us, to_us, 2)),
                        expected,
                        "{label}, in pages of 2"
                    );
                }
            }
        }
        // An empty and a backward range hold nothing.
        let start_us = case.bars[0].start_us;
        for (from_us, to_us) in [(start_us, start_us), (start_us + DAY, start_us)] {
            let page = reader
                .page(&case.frame, from_us, to_us, 4_096, None)
                .unwrap();
            assert!(page.bars.is_empty(), "{}", case.label());
            assert_eq!(page.metadata.history_page.next_before, None);
        }
    }
}

#[test]
fn a_range_counts_what_the_filter_did_inside_it() {
    let _scope = test_price_store_scope();
    let database = database_of("abc", SpikeFilter::default());
    let reader = database.reader("xch", "abc");
    let sums = |frame: &str, from_us: i64, to_us: i64| {
        let page = reader.page(frame, from_us, to_us, 4_096, None).unwrap();
        (page.bars.len(), filter_sums(&[page]))
    };
    let (s40, s41, m3, m4) = (
        OCT_1 + 40 * SECOND,
        OCT_1 + 41 * SECOND,
        OCT_1 + 3 * MINUTE,
        OCT_1 + 4 * MINUTE,
    );
    // The trade at 150 (00:00:40) and the trade at 200 (00:03:00) are left
    // out. As bars of one trade each they are dropped.
    assert_eq!(sums("1t", FROM, TO), (7, (0, Some(2), Some(2))));
    assert_eq!(sums("1t", s40, s41), (0, (0, Some(1), Some(1))));
    assert_eq!(sums("1t", s41, m3), (2, (0, Some(0), Some(0))));
    assert_eq!(sums("1t", m3, TO), (3, (0, Some(1), Some(1))));
    // Thirty seconds: 150 shares its bar with 100.5, 200 is alone in its bar.
    assert_eq!(sums("30s", FROM, TO), (6, (1, Some(2), Some(1))));
    assert_eq!(
        sums("30s", OCT_1 + 30 * SECOND, OCT_1 + MINUTE),
        (1, (1, Some(1), Some(0)))
    );
    assert_eq!(sums("30s", m3, m4), (0, (0, Some(1), Some(1))));
    // A bar cut by the end of the range is whole: the left-out trade at
    // 00:00:40 counts although the range ends at 00:00:35.
    assert_eq!(
        sums("30s", OCT_1 + 30 * SECOND, OCT_1 + 35 * SECOND),
        (1, (1, Some(1), Some(0)))
    );
    // A page that fills on the oldest bar it can show ends the range, so it
    // counts the bar dropped before that one too: no later page would.
    let page = reader.page("1t", s40, TO, 5, None).unwrap();
    assert_eq!(page.bars.len(), 5);
    assert_eq!(
        page.metadata.history_page.stopped_by,
        IntradayHistoryStop::End
    );
    assert_eq!(page.metadata.history_page.next_before, None);
    assert_eq!(filter_sums(&[page]), (0, Some(2), Some(2)));
    // Minute and hour bars say which bars are affected, and no counts.
    assert_eq!(sums("1m", FROM, TO), (5, (1, None, None)));
    assert_eq!(sums("1m", OCT_1 + MINUTE, TO), (4, (0, None, None)));
    assert_eq!(sums("1h", FROM, TO), (3, (1, None, None)));
    // Pages of one bar: a dropped bar is counted by exactly one page.
    for frame in ["1t", "30s", "2t"] {
        let whole = reader.whole(frame);
        let pages = reader.pages(frame, FROM, TO, 1);
        assert_eq!(filter_sums(&pages), filter_sums(&[whole]), "{frame}");
    }
}

#[test]
fn missing_data_gives_an_empty_page_that_says_what_exists() {
    let _scope = test_price_store_scope();
    let empty_page = |page: &IntradayHistoryPage| {
        assert!(page.bars.is_empty());
        assert_eq!(page.metadata.bar_count, 0);
        assert_eq!(
            page.metadata.history_page,
            IntradayHistoryPageInfo {
                version: 1,
                next_before: None,
                stopped_by: IntradayHistoryStop::End,
            }
        );
    };
    // A database that never saw an intraday import: no folder, no table.
    let fresh = test_database();
    for frame in ["1t", "30s", "5m", "1h"] {
        let page = fresh.reader("xch", "abc").whole(frame);
        empty_page(&page);
        assert_eq!(page.metadata.finest_time_frame, None, "{frame}");
        assert_eq!(
            (page.metadata.price_scale, page.metadata.size_scale),
            (None, None)
        );
        assert_eq!(page.metadata.records_read, 0, "{frame}");
        assert_eq!(page.metadata.bar_months_not_current, 0, "{frame}");
    }
    assert!(!fresh.root().join("intraday").exists());

    let btc = database_of("btc", SpikeFilter::default());
    // A symbol or an exchange that is not stored.
    for (exchange, symbol) in [("crypto", "ethusd"), ("other", "btcusd")] {
        let page = btc.reader(exchange, symbol).whole("1m");
        empty_page(&page);
        assert_eq!(page.metadata.finest_time_frame, None);
    }
    // A range between two stored days, before the first and after the last.
    let reader = btc.reader("crypto", "btcusd");
    for (from_us, to_us) in [
        (OCT_1 + 8 * DAY, OCT_1 + 15 * DAY),
        (FROM, OCT_1),
        (OCT_1 + 20 * DAY, TO),
    ] {
        for frame in ["1t", "15s", "1m", "1h"] {
            let page = reader.page(frame, from_us, to_us, 4_096, None).unwrap();
            empty_page(&page);
            assert_eq!(page.metadata.finest_time_frame.as_deref(), Some("1t"));
            assert_eq!(page.metadata.price_scale, Some(100_000_000));
        }
    }

    // A symbol with 1-minute bars and no trades: a tick or second time frame
    // has nothing to build from, and the page says that 1 minute is the finest.
    let bank = database_of("bank", SpikeFilter::default());
    for frame in ["1t", "100t", "1s", "30s"] {
        let page = bank.reader("index", "banknifty").whole(frame);
        empty_page(&page);
        assert_eq!(
            page.metadata.source,
            IntradayHistorySource::Ticks,
            "{frame}"
        );
        assert_eq!(
            page.metadata.finest_time_frame.as_deref(),
            Some("1m"),
            "{frame}"
        );
        assert_eq!(
            (page.metadata.price_scale, page.metadata.size_scale),
            (Some(100_000_000), Some(1))
        );
        assert_eq!(
            page.metadata.spike_filter.trades_left_out,
            Some(0),
            "{frame}"
        );
    }

    // Trades whose 1-minute bars are not built: the read builds nothing and
    // says that one month waits.
    fs::remove_dir_all(btc.root().join("intraday").join("bars_1m")).unwrap();
    let page = reader.whole("5m");
    empty_page(&page);
    assert_eq!(page.metadata.finest_time_frame.as_deref(), Some("1t"));
    assert_eq!(page.metadata.bar_months_not_current, 1);
    assert_eq!(page.metadata.price_scale, Some(100_000_000));
    // Not when the range ends before that month or starts after it.
    let page = reader.page("5m", FROM, OCT_1 - DAY, 4_096, None).unwrap();
    assert_eq!(page.metadata.bar_months_not_current, 0);
    let page = reader.page("5m", FROM, OCT_1, 4_096, None).unwrap();
    assert_eq!(page.metadata.bar_months_not_current, 0);
    let november = OCT_1 + 31 * DAY;
    let page = reader.page("5m", november, TO, 4_096, None).unwrap();
    assert_eq!(page.metadata.bar_months_not_current, 0);
    let page = reader.page("5m", november - 1, TO, 4_096, None).unwrap();
    assert_eq!(page.metadata.bar_months_not_current, 1);
    let page = reader.page("5m", FROM, OCT_1 + 1, 4_096, None).unwrap();
    assert_eq!(page.metadata.bar_months_not_current, 1);
    // Tick time frames do not need the bar files.
    assert_eq!(reader.whole("7t").bars.len(), 14);
    assert!(!btc.root().join("intraday").join("bars_1m").exists());
}

#[test]
fn stored_bars_built_with_another_filter_are_read_as_stored_and_reported() {
    let _scope = test_price_store_scope();
    let (cases, _) = expected_cases();
    let database = database_of("abc", SpikeFilter::default());
    let mut reader = database.reader("xch", "abc");
    assert_eq!(reader.whole("1m").metadata.bar_months_not_current, 0);
    let before = (tree(database.root()), tables(&database.connection));

    // The filter is switched off after the bars were built with 1%.
    reader.filter = SpikeFilter::Off;
    // Tick and second bars follow the new setting at once.
    assert_eq!(reader.whole("1t").bars, bars_of(&cases, "abc utc off 1t"));
    assert_eq!(reader.whole("30s").bars, bars_of(&cases, "abc utc off 30s"));
    // Minute and hour bars are the stored ones, and the page says that the
    // month is not current. Nothing is rebuilt by a read.
    for frame in ["1m", "3m", "1h"] {
        let page = reader.whole(frame);
        assert_eq!(
            page.bars,
            bars_of(&cases, &format!("abc utc 100bp {frame}")),
            "{frame}"
        );
        assert_eq!(page.metadata.spike_filter.setting, "off", "{frame}");
        assert_eq!(page.metadata.spike_filter.bars_affected, 1, "{frame}");
        assert_eq!(page.metadata.bar_months_not_current, 1, "{frame}");
    }
    // A range that reads no bar file reports none.
    let page = reader.page("1m", FROM, OCT_1, 4_096, None).unwrap();
    assert_eq!(page.metadata.bar_months_not_current, 0);
    assert_eq!(
        before,
        (tree(database.root()), tables(&database.connection))
    );

    // A bar file whose row is gone is not current either.
    reader.filter = SpikeFilter::default();
    database
        .connection
        .execute(
            "DELETE FROM intraday_partition_state WHERE store = 'bars_1m'",
            [],
        )
        .unwrap();
    assert_eq!(reader.whole("1m").metadata.bar_months_not_current, 1);
    database
        .connection
        .execute_batch("DROP TABLE intraday_partition_state")
        .unwrap();
    let page = reader.whole("1m");
    assert_eq!(page.metadata.bar_months_not_current, 1);
    assert_eq!(page.bars, bars_of(&cases, "abc utc 100bp 1m"));
    assert!(
        tables(&database.connection)
            .iter()
            .all(|(name, _)| name != "intraday_partition_state"),
        "the read creates no table"
    );
}

#[test]
fn a_continuation_belongs_to_one_request() {
    let _scope = test_price_store_scope();
    let database = database_of("abc", SpikeFilter::default());
    let reader = database.reader("xch", "abc");
    let continuation = |frame: &str, limit: usize| {
        reader
            .page(frame, FROM, TO, limit, None)
            .unwrap()
            .metadata
            .history_page
            .next_before
            .unwrap()
    };
    let ticks = continuation("1t", 2);
    let seconds = continuation("1s", 2);
    let minutes = continuation("1m", 2);
    // Of another time frame.
    assert_refused(
        reader.page("2t", FROM, TO, 2, Some(&ticks)),
        WRONG_CONTINUATION,
    );
    assert_refused(
        reader.page("1t", FROM, TO, 2, Some(&seconds)),
        WRONG_CONTINUATION,
    );
    assert_refused(
        reader.page("1h", FROM, TO, 2, Some(&minutes)),
        WRONG_CONTINUATION,
    );
    // Of another symbol, exchange or clock.
    assert_refused(
        database
            .reader("xch", "abd")
            .page("1t", FROM, TO, 2, Some(&ticks)),
        WRONG_CONTINUATION,
    );
    assert_refused(
        database
            .reader("xcg", "abc")
            .page("1t", FROM, TO, 2, Some(&ticks)),
        WRONG_CONTINUATION,
    );
    let mut other_clock = reader;
    other_clock.clock = DailyBarClock::neutral(330);
    assert_refused(
        other_clock.page("1t", FROM, TO, 2, Some(&ticks)),
        WRONG_CONTINUATION,
    );
    other_clock.clock = DailyBarClock::neutral(0);
    other_clock.clock.settings.filter_weekends = true;
    assert_refused(
        other_clock.page("1s", FROM, TO, 2, Some(&seconds)),
        WRONG_CONTINUATION,
    );

    // Changed text. The parts are: version, time frame, a stamp of the
    // settings and names, a time, and a bar number. The page of the two
    // newest trades stopped inside 1 October, before that day's bar 7.
    let parts: Vec<&str> = ticks.split(':').collect();
    assert_eq!(parts.len(), 5, "{ticks}");
    assert_eq!((parts[0], parts[1]), ("1", "1t"));
    assert_eq!(
        (parts[3], parts[4]),
        (OCT_1.to_string().as_str(), "7"),
        "{ticks}"
    );
    let with = |index: usize, value: &str| {
        let mut changed = parts.clone();
        changed[index] = value;
        changed.join(":")
    };
    let half_day = (OCT_1 + DAY / 2).to_string();
    for changed in [
        String::new(),
        "abc".to_string(),
        with(0, "2"),
        with(2, "00000000"),
        with(3, "+1790812800000000"),
        with(3, "soon"),
        // A continuation of tick bars stands on the start of a day.
        with(3, &half_day),
        with(3, "9223372036854775807"),
        with(4, "07"),
        with(4, "-1"),
        with(4, ""),
        format!("{ticks}:0"),
        format!(" {ticks}"),
    ] {
        assert_refused(
            reader.page("1t", FROM, TO, 2, Some(&changed)),
            WRONG_CONTINUATION,
        );
    }
    // Second, minute and hour bars have no bar number, and their
    // continuation stands on the start of a bar.
    let numbered = format!("{}3", seconds.strip_suffix('0').unwrap());
    assert_refused(
        reader.page("1s", FROM, TO, 2, Some(&numbered)),
        WRONG_CONTINUATION,
    );
    let second_parts: Vec<&str> = seconds.split(':').collect();
    let bar_start: i64 = second_parts[3].parse().unwrap();
    assert_eq!(bar_start % SECOND, 0, "{seconds}");
    for off_start in [bar_start + 1, bar_start - 1, bar_start + SECOND / 2] {
        let moved = seconds.replace(second_parts[3], &off_start.to_string());
        assert_refused(
            reader.page("1s", FROM, TO, 2, Some(&moved)),
            WRONG_CONTINUATION,
        );
    }
    // The untouched ones are taken.
    for (frame, before) in [("1t", &ticks), ("1s", &seconds), ("1m", &minutes)] {
        let page = reader.page(frame, FROM, TO, 2, Some(before)).unwrap();
        assert_eq!(page.bars.len(), 2, "{frame}");
    }
}

#[test]
fn requests_outside_the_contract_are_refused() {
    let _scope = test_price_store_scope();
    let database = database_of("abc", SpikeFilter::default());
    let reader = database.reader("xch", "abc");
    let read = |change: &dyn Fn(&mut IntradayHistoryInput)| {
        let mut input = reader.input("1m", FROM, TO, 100, None);
        change(&mut input);
        read_intraday_history(database.root(), &database.connection, &input)
    };
    assert_eq!(read(&|_| {}).unwrap().bars.len(), 5);
    // The limits of the contract, as the design and the chart side have them.
    assert_eq!(
        IntradayHistoryLimits::CONTRACT,
        IntradayHistoryLimits {
            max_page_bars: 4_096,
            max_records: 2_000_000,
        }
    );
    let unsupported = "Unsupported intraday history page version or size.";
    assert_refused(read(&|input| input.version = 0), unsupported);
    assert_refused(read(&|input| input.version = 2), unsupported);
    assert_refused(read(&|input| input.limit = 0), unsupported);
    assert_refused(read(&|input| input.limit = 4_097), unsupported);
    assert_eq!(read(&|input| input.limit = 4_096).unwrap().bars.len(), 5);
    for frame in [
        "", "m", "0m", "1x", "1.5m", "1440m", "24h", "3600s", "10001t",
    ] {
        assert_refused(
            read(&|input| input.time_frame = frame.to_string()),
            "Invalid time frame",
        );
    }
    for frame in ["D", "1D", "3D", "W", "2W", "M", "6M", "Q", "Y"] {
        assert_refused(
            read(&|input| input.time_frame = frame.to_string()),
            "is not an intraday time frame. Day and longer time frames are read with the daily history.",
        );
    }
    // Range bars need the symbol's price step; none is stored here.
    assert_refused(
        read(&|input| input.time_frame = "10r".to_string()),
        "ABC on XCH has no price step yet. Range bars need one.",
    );
    // Names are checked like an import checks them, before any folder is read.
    for symbol in ["", "../ABC", "A/B", "A\\B"] {
        assert!(
            read(&|input| input.symbol = symbol.to_string()).is_err(),
            "{symbol:?}"
        );
    }
    for exchange in ["", "..", "X/Y"] {
        assert!(
            read(&|input| input.exchange = exchange.to_string()).is_err(),
            "{exchange:?}"
        );
    }
    assert_refused(
        read(&|input| input.from_us = i64::MIN),
        "The range cannot be read.",
    );
    assert_refused(
        read(&|input| input.to_us = i64::MAX),
        "The range cannot be read.",
    );

    // The request as the desktop bridge sends it: camelCase, and nothing
    // that is not in the contract.
    let parsed: IntradayHistoryInput = serde_json::from_str(
        r#"{"version":1,"symbol":"abc","exchange":"xch","timeFrame":"60m","fromUs":0,"toUs":4000000000000000,"limit":2}"#,
    )
    .unwrap();
    assert_eq!(parsed, reader.input("60m", FROM, TO, 2, None));
    let page = read_intraday_history(database.root(), &database.connection, &parsed).unwrap();
    assert_eq!(page.metadata.time_frame, "1h");
    assert_eq!(page.bars.len(), 2);
    for outside in [
        r#"{"version":1,"symbol":"abc","exchange":"xch","timeFrame":"1m","fromUs":0,"toUs":1,"limit":2,"adjusted":true}"#,
        r#"{"version":1,"symbol":"abc","exchange":"xch","timeFrame":"1m","fromUs":0.5,"toUs":1,"limit":2}"#,
        r#"{"version":1,"symbol":"abc","exchange":"xch","timeFrame":"1m","fromUs":0,"limit":2}"#,
    ] {
        assert!(
            serde_json::from_str::<IntradayHistoryInput>(outside).is_err(),
            "{outside}"
        );
    }
}

#[test]
fn the_response_bytes_follow_the_layout() {
    let _scope = test_price_store_scope();
    let (_, envelopes) = expected_cases();
    let (label, expected_hex) = &envelopes[0];
    assert_eq!(label, "abc utc 100bp 3m");
    let database = database_of("abc", SpikeFilter::default());
    let reader = database.reader("xch", "abc");
    // The bytes worked out apart from this code, for a whole page.
    let page = reader.whole("3m");
    assert_eq!(
        &hex(&encode_intraday_history_page(&page).unwrap()),
        expected_hex
    );

    // A page with a continuation, read back from its bytes: the three newest
    // bars of two trades each, one of them with the trade at 200 left out.
    let page = reader.page("2t", FROM, TO, 3, None).unwrap();
    let bytes = encode_intraday_history_page(&page).unwrap();
    let u32_at = |offset: usize| u32::from_le_bytes(bytes[offset..offset + 4].try_into().unwrap());
    let i64_at = |offset: usize| i64::from_le_bytes(bytes[offset..offset + 8].try_into().unwrap());
    let u64_at = |offset: usize| u64::from_le_bytes(bytes[offset..offset + 8].try_into().unwrap());
    assert_eq!(&bytes[..4], b"IBPI");
    assert_eq!(u16::from_le_bytes([bytes[4], bytes[5]]), 1);
    assert_eq!(u16::from_le_bytes([bytes[6], bytes[7]]), 72);
    assert_eq!(u32_at(8), 3);
    assert_eq!(u32_at(12), 24);
    let (metadata_len, rows_at) = (u32_at(16) as usize, u32_at(20) as usize);
    assert_eq!(rows_at, 24 + metadata_len);
    assert_eq!(bytes.len(), rows_at + 3 * 72);
    let metadata: serde_json::Value = serde_json::from_slice(&bytes[24..rows_at]).unwrap();
    assert_eq!(metadata["source"], "ticks");
    assert_eq!(metadata["timeFrame"], "2t");
    assert_eq!(metadata["barCount"], 3);
    assert_eq!(metadata["finestTimeFrame"], "1t");
    assert_eq!(metadata["spikeFilter"]["setting"], "100bp");
    assert_eq!(metadata["spikeFilter"]["barsAffected"], 1);
    assert_eq!(metadata["spikeFilter"]["tradesLeftOut"], 1);
    assert_eq!(metadata["spikeFilter"]["barsDropped"], 0);
    assert_eq!(metadata["recordsRead"], 9);
    assert_eq!(metadata["historyPage"]["stoppedBy"], "bars");
    assert_eq!(
        metadata["historyPage"]["nextBefore"].as_str(),
        page.metadata.history_page.next_before.as_deref()
    );
    assert!(page.metadata.history_page.next_before.is_some());
    for (index, bar) in page.bars.iter().enumerate() {
        let row = rows_at + index * 72;
        assert_eq!(i64_at(row), bar.start_us);
        assert_eq!(i64_at(row + 8), bar.end_us);
        assert_eq!(i64_at(row + 16), bar.open);
        assert_eq!(i64_at(row + 24), bar.high);
        assert_eq!(i64_at(row + 32), bar.low);
        assert_eq!(i64_at(row + 40), bar.close);
        assert_eq!(u64_at(row + 48), bar.volume);
        assert_eq!(u64_at(row + 56), bar.open_interest);
        assert_eq!(u32_at(row + 64), bar.trade_count);
        assert_eq!(u32_at(row + 68), bar.flags);
    }

    // An empty page is a header and its metadata.
    let page = database.reader("xch", "none").whole("1m");
    let bytes = encode_intraday_history_page(&page).unwrap();
    let u32_at = |offset: usize| u32::from_le_bytes(bytes[offset..offset + 4].try_into().unwrap());
    assert_eq!(u32_at(8), 0);
    assert_eq!(bytes.len(), 24 + u32_at(16) as usize);
    let metadata: serde_json::Value = serde_json::from_slice(&bytes[24..]).unwrap();
    assert!(metadata["priceScale"].is_null());
    assert!(metadata["finestTimeFrame"].is_null());
    assert!(metadata["historyPage"]["nextBefore"].is_null());
    assert_eq!(metadata["historyPage"]["stoppedBy"], "end");
}

#[test]
fn a_read_changes_nothing_and_needs_no_write_access() {
    let _scope = test_price_store_scope();
    let (cases, _) = expected_cases();
    let database = database_of("btc", SpikeFilter::default());
    database.import_ticks("abc.csv", ABC_TICKS, "xch", 3);
    let files_before = tree(database.root());
    let tables_before = tables(&database.connection);
    assert!(files_before.keys().any(|name| name.ends_with(".tkt")));
    assert!(files_before.keys().any(|name| name.ends_with(".ibr")));

    // A second connection that cannot write, as proof that no read needs to.
    let read_only = Connection::open_with_flags(
        database.root().join("market-data.sqlite3"),
        OpenFlags::SQLITE_OPEN_READ_ONLY,
    )
    .unwrap();
    assert!(read_only
        .execute(
            "INSERT INTO settings (key, value) VALUES ('probe', 'x')",
            []
        )
        .is_err());
    let mut compared = 0;
    for case in cases
        .iter()
        .filter(|case| case.filter == "100bp" && case.data != "bank")
    {
        let (exchange, symbol, _) = names_of(&case.data);
        let reader = Reader {
            root: database.root(),
            connection: &read_only,
            exchange,
            symbol,
            clock: clock_of(&case.clock),
            filter: SpikeFilter::default(),
            limits: IntradayHistoryLimits::CONTRACT,
        };
        assert_eq!(
            joined(&reader.pages(&case.frame, FROM, TO, 3)),
            case.bars,
            "{}",
            case.label()
        );
        compared += 1;
    }
    assert_eq!(compared, 27);
    // The stored settings are read through it too, and refusals change nothing.
    let reader = database.reader("xch", "abc");
    let input = reader.input("1m", FROM, TO, 10, None);
    assert_eq!(
        read_intraday_history(database.root(), &read_only, &input)
            .unwrap()
            .bars
            .len(),
        5
    );
    let input = reader.input("1m", FROM, TO, 10, Some("1:1m:0:0:0"));
    assert!(read_intraday_history(database.root(), &read_only, &input).is_err());
    drop(read_only);

    assert_eq!(tree(database.root()), files_before);
    assert_eq!(tables(&database.connection), tables_before);
}

#[test]
fn a_file_that_does_not_belong_where_it_is_stored_is_refused() {
    let _scope = test_price_store_scope();
    let database = database_of("abc", SpikeFilter::default());
    let intraday = database.root().join("intraday");
    // The day file of ABC under the name of another symbol.
    let ticks = intraday.join("ticks").join("XCH");
    fs::create_dir_all(ticks.join("XYZ").join("2026")).unwrap();
    fs::copy(
        ticks.join("ABC").join("2026").join("20261001.tkt"),
        ticks.join("XYZ").join("2026").join("20261001.tkt"),
    )
    .unwrap();
    // The month file of ABC under the name of another symbol.
    let bars = intraday.join("bars_1m").join("XCH");
    fs::create_dir_all(bars.join("XYZ")).unwrap();
    fs::copy(
        bars.join("ABC").join("202610.ibr"),
        bars.join("XYZ").join("202610.ibr"),
    )
    .unwrap();
    let reader = database.reader("xch", "xyz");
    let misplaced = "does not belong where it is stored: it is for ABC on XCH.";
    assert_refused(reader.page("1t", FROM, TO, 10, None), misplaced);
    assert_refused(reader.page("30s", FROM, TO, 10, None), misplaced);
    assert_refused(reader.page("1m", FROM, TO, 10, None), misplaced);
    // The same two files under the name of another exchange.
    let other = intraday.join("ticks").join("YCH").join("ABC").join("2026");
    fs::create_dir_all(&other).unwrap();
    fs::copy(
        ticks.join("ABC").join("2026").join("20261001.tkt"),
        other.join("20261001.tkt"),
    )
    .unwrap();
    let other = intraday.join("bars_1m").join("YCH").join("ABC");
    fs::create_dir_all(&other).unwrap();
    fs::copy(
        bars.join("ABC").join("202610.ibr"),
        other.join("202610.ibr"),
    )
    .unwrap();
    let reader = database.reader("ych", "abc");
    assert_refused(reader.page("1t", FROM, TO, 10, None), misplaced);
    assert_refused(reader.page("1m", FROM, TO, 10, None), misplaced);
    // A day file and a month file of a symbol under the name of another day
    // and month of that symbol.
    let (header, trades) =
        read_tick_partition(&ticks.join("ABC").join("2026").join("20261001.tkt"))
            .unwrap()
            .unwrap();
    let spec = IntradayPartitionSpec {
        symbol: "DATED".to_string(),
        ..header.spec
    };
    let dated = ticks.join("DATED").join("2026");
    fs::create_dir_all(&dated).unwrap();
    fs::write(
        dated.join("20261003.tkt"),
        encode_tick_partition(&spec, &trades).unwrap(),
    )
    .unwrap();
    let (header, minutes) = read_bar_partition(&bars.join("ABC").join("202610.ibr"))
        .unwrap()
        .unwrap();
    let spec = IntradayPartitionSpec {
        symbol: "DATED".to_string(),
        ..header.spec
    };
    let dated = bars.join("DATED");
    fs::create_dir_all(&dated).unwrap();
    fs::write(
        dated.join("202611.ibr"),
        encode_bar_partition(&spec, &minutes).unwrap(),
    )
    .unwrap();
    let reader = database.reader("xch", "dated");
    let other_date =
        "does not belong where it is stored: it holds another day or month of DATED on XCH.";
    assert_refused(reader.page("1t", FROM, TO, 10, None), other_date);
    assert_refused(reader.page("30s", FROM, TO, 10, None), other_date);
    assert_refused(reader.page("1m", FROM, TO, 10, None), other_date);
    // A day file where a month file belongs, and a month file where a day
    // file belongs: the file format's own checks refuse both.
    let swapped = bars.join("SWAP");
    fs::create_dir_all(&swapped).unwrap();
    fs::copy(
        ticks.join("ABC").join("2026").join("20261001.tkt"),
        swapped.join("202610.ibr"),
    )
    .unwrap();
    let swapped = ticks.join("SWAP").join("2026");
    fs::create_dir_all(&swapped).unwrap();
    fs::copy(
        bars.join("ABC").join("202610.ibr"),
        swapped.join("20261001.tkt"),
    )
    .unwrap();
    let reader = database.reader("xch", "swap");
    assert!(reader.page("1t", FROM, TO, 10, None).is_err());
    assert!(reader.page("1m", FROM, TO, 10, None).is_err());

    // Names that are no day are not read as one.
    let reader = database.reader("xch", "abc");
    let year = ticks.join("ABC").join("2026");
    fs::write(year.join("20260231.tkt"), b"x").unwrap();
    fs::write(year.join("notes.txt"), b"x").unwrap();
    assert_eq!(reader.whole("1t").bars.len(), 7);
    // A damaged file is refused by the file format's own checks, and only
    // by a request that reads it.
    let path = year.join("20261001.tkt");
    let mut bytes = fs::read(&path).unwrap();
    let last = bytes.len() - 1;
    bytes[last] ^= 1;
    fs::write(&path, bytes).unwrap();
    assert!(reader.page("1t", FROM, TO, 10, None).is_err());
    assert_eq!(
        reader
            .page("1t", OCT_1 + DAY, TO, 10, None)
            .unwrap()
            .bars
            .len(),
        1
    );
}

/// Hand-made 1-minute bars with open interest, for `FUT1` on `FUT`.
const FUT_BARS: &str = "Ticker,Date,Time,Open,High,Low,Close,Volume,OpenInterest\n\
FUT1,2026-10-01,00:00:00,100,101,99,100.5,10,500\n\
FUT1,2026-10-01,00:01:00,100.5,102,100,101,20,600\n\
FUT1,2026-10-01,00:02:00,101,101,98,99,30,550\n\
FUT1,2026-10-01,00:05:00,99,99.5,98.5,99,5,700\n";

#[test]
fn a_longer_bar_takes_the_last_open_interest_of_its_minutes() {
    let _scope = test_price_store_scope();
    let database = test_database();
    database.import_bars("fut.csv", FUT_BARS, "fut", 0);
    let reader = database.reader("fut", "fut1");
    let bar = |start: i64, end: i64, prices: [i64; 4], volume: u64, open_interest: u64| {
        let [open, high, low, close] = prices.map(|price| price * PRICE / 10);
        IntradayHistoryBar {
            start_us: OCT_1 + start * MINUTE,
            end_us: OCT_1 + end * MINUTE,
            open,
            high,
            low,
            close,
            volume,
            open_interest,
            trade_count: 0,
            flags: BAR_FLAG_IMPORTED,
        }
    };
    // Prices in tenths. Worked out by hand from the four rows above.
    assert_eq!(
        reader.whole("1m").bars,
        [
            bar(0, 1, [1000, 1010, 990, 1005], 10, 500),
            bar(1, 2, [1005, 1020, 1000, 1010], 20, 600),
            bar(2, 3, [1010, 1010, 980, 990], 30, 550),
            bar(5, 6, [990, 995, 985, 990], 5, 700),
        ]
    );
    assert_eq!(
        reader.whole("5m").bars,
        [
            bar(0, 5, [1000, 1020, 980, 990], 60, 550),
            bar(5, 10, [990, 995, 985, 990], 5, 700),
        ]
    );
    assert_eq!(
        reader.whole("2m").bars,
        [
            bar(0, 2, [1000, 1020, 990, 1010], 30, 600),
            bar(2, 4, [1010, 1010, 980, 990], 30, 550),
            bar(4, 6, [990, 995, 985, 990], 5, 700),
        ]
    );
    assert_eq!(
        reader.whole("1h").bars,
        [bar(0, 60, [1000, 1020, 980, 990], 65, 700)]
    );
}

/// Trades for `EDGE` on `XCH`, on the two sides of 09:15 and of 15:30 on a
/// +05:30 clock (03:45 and 10:00 UTC), and of that clock's midnight (18:30 UTC).
const EDGE_TICKS: &str = "symbol,price,size,timestamp\n\
EDGE,100,1,2026-10-05 03:44:59.999999\n\
EDGE,100.1,2,2026-10-05 03:45:00\n\
EDGE,100.2,3,2026-10-05 09:59:59.999999\n\
EDGE,100.3,4,2026-10-05 10:00:00\n\
EDGE,100.4,5,2026-10-05 18:29:59.999999\n\
EDGE,100.5,6,2026-10-05 18:30:00\n\
EDGE,100.6,7,2026-10-06 00:00:10\n";

#[test]
fn records_at_the_edge_of_a_session_and_of_a_day_fall_on_the_right_side() {
    let _scope = test_price_store_scope();
    let database = test_database();
    database.import_ticks("edge.csv", EDGE_TICKS, "xch", 0);
    let oct_5 = OCT_1 + 4 * DAY;
    let (open_us, close_us) = (
        oct_5 + 3 * 3_600 * SECOND + 45 * MINUTE,
        oct_5 + 10 * 3_600 * SECOND,
    );
    let midnight_us = oct_5 + 18 * 3_600 * SECOND + 30 * MINUTE;
    let shape = |page: &IntradayHistoryPage| -> Vec<(i64, i64, u32, u64)> {
        page.bars
            .iter()
            .map(|bar| (bar.start_us, bar.end_us, bar.trade_count, bar.volume))
            .collect()
    };

    // A day session of 09:15 to 15:30: the first moment is inside, the last
    // moment is outside. Two records of one hour fall on different sides.
    let session = Reader {
        clock: clock_of("session"),
        ..database.reader("xch", "edge")
    };
    assert_eq!(
        shape(&session.whole("1t")),
        [(open_us, open_us, 1, 2), (close_us - 1, close_us - 1, 1, 3),]
    );
    assert_eq!(
        shape(&session.whole("1m")),
        [
            (open_us, open_us + MINUTE, 1, 2),
            (close_us - MINUTE, close_us, 1, 3),
        ]
    );
    // Shown or not is decided for each record, also when the answer changes
    // inside one hour: 03:44 is outside and 03:45 is inside.
    assert_eq!(shape(&session.whole("1h")).len(), 2);

    // A day cut at midnight on +05:30: the trade at 18:30:00 UTC opens the
    // next day. Bars of two trades are counted from each day's first trade.
    let local = Reader {
        clock: clock_of("+0530"),
        ..database.reader("xch", "edge")
    };
    assert_eq!(
        shape(&local.whole("2t")),
        [
            (open_us - 1, open_us, 2, 3),
            (close_us - 1, close_us, 2, 7),
            (midnight_us - 1, midnight_us - 1, 1, 5),
            (midnight_us, oct_5 + DAY + 10 * SECOND, 2, 13),
        ]
    );
    // The same trades in days cut at midnight UTC: the trade at 18:30:00
    // stays in its day, and the last trade stands alone in the next.
    let utc = database.reader("xch", "edge");
    assert_eq!(
        shape(&utc.whole("2t")),
        [
            (open_us - 1, open_us, 2, 3),
            (close_us - 1, close_us, 2, 7),
            (midnight_us - 1, midnight_us, 2, 11),
            (oct_5 + DAY + 10 * SECOND, oct_5 + DAY + 10 * SECOND, 1, 7),
        ]
    );
}

#[test]
fn a_continuation_past_the_end_of_a_range_reads_the_range() {
    let _scope = test_price_store_scope();
    let database = database_of("btc", SpikeFilter::default());
    let reader = database.reader("crypto", "btcusd");
    for frame in ["1s", "1t", "3t", "1m"] {
        let newest = reader.page(frame, FROM, TO, 2, None).unwrap();
        let continuation = newest.metadata.history_page.next_before.clone().unwrap();
        let older = reader
            .page(frame, FROM, TO, 2, Some(&continuation))
            .unwrap();
        assert_eq!(older.bars.len(), 2, "{frame}");
        // A range that ends inside the older page: the continuation of the
        // newest page stands after its end and changes nothing.
        let to_us = older.bars[1].start_us;
        let fresh = reader.page(frame, FROM, to_us, 2, None).unwrap();
        assert!(fresh.bars.iter().all(|bar| bar.start_us < to_us), "{frame}");
        assert!(!fresh.bars.is_empty(), "{frame}");
        assert_eq!(
            reader
                .page(frame, FROM, to_us, 2, Some(&continuation))
                .unwrap(),
            fresh,
            "{frame}"
        );
    }
}

#[test]
fn files_with_different_decimals_are_never_read_together() {
    let _scope = test_price_store_scope();
    let database = test_database();
    let trade = |time_us: i64| TickRecord {
        time_us,
        price: 100 * PRICE,
        size: 1,
        flags: 0,
        sequence: 0,
    };
    for (day, size_scale) in [(0, 1), (1, 1_000)] {
        let start_us = OCT_1 + day * DAY;
        let spec = IntradayPartitionSpec {
            symbol: "MIX".to_string(),
            exchange: "XCH".to_string(),
            price_scale: 100_000_000,
            size_scale,
            partition_start_us: start_us,
            partition_end_us: start_us + DAY,
        };
        let path =
            tick_partition_path(database.root(), "XCH", "MIX", start_us.div_euclid(DAY)).unwrap();
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(
            path,
            encode_tick_partition(&spec, &[trade(start_us + SECOND)]).unwrap(),
        )
        .unwrap();
    }
    let reader = database.reader("xch", "mix");
    let mixed = "MIX on XCH has files stored with different price or size decimals. They cannot be read together.";
    assert_refused(reader.page("1t", FROM, TO, 10, None), mixed);
    assert_refused(reader.page("1s", FROM, TO, 10, None), mixed);
    // A request that reads one of the two files reads it.
    let page = reader.page("1t", FROM, OCT_1 + DAY, 10, None).unwrap();
    assert_eq!((page.bars.len(), page.metadata.size_scale), (1, Some(1)));
    let page = reader.page("1t", OCT_1 + DAY, TO, 10, None).unwrap();
    assert_eq!(
        (page.bars.len(), page.metadata.size_scale),
        (1, Some(1_000))
    );
}

#[test]
fn a_bar_file_that_is_not_the_one_recorded_is_reported() {
    let _scope = test_price_store_scope();
    let database = database_of("abc", SpikeFilter::default());
    let reader = database.reader("xch", "abc");
    assert_eq!(reader.whole("1m").metadata.bar_months_not_current, 0);
    // The month file is replaced by one with as many bars and another close.
    let path = bar_partition_path(database.root(), "XCH", "ABC", OCT_1).unwrap();
    let (header, mut records) = read_bar_partition(&path).unwrap().unwrap();
    records[0].close += 1;
    records[0].high = records[0].high.max(records[0].close);
    fs::write(&path, encode_bar_partition(&header.spec, &records).unwrap()).unwrap();
    let page = reader.whole("1m");
    assert_eq!(page.bars.len(), records.len());
    assert_eq!(page.bars[0].close, records[0].close);
    assert_eq!(page.metadata.bar_months_not_current, 1);
}

#[test]
fn bars_built_before_more_trades_arrived_are_reported() {
    let _scope = test_price_store_scope();
    let (cases, _) = expected_cases();
    let database = database_of("abc", SpikeFilter::default());
    let reader = database.reader("xch", "abc");
    assert_eq!(reader.whole("1m").metadata.bar_months_not_current, 0);
    // A day of trades reaches the tick store and the bars are not built
    // again: the month's bars no longer come from today's trades.
    let start_us = OCT_1 + 2 * DAY;
    let spec = IntradayPartitionSpec {
        symbol: "ABC".to_string(),
        exchange: "XCH".to_string(),
        price_scale: 100_000_000,
        size_scale: 1_000,
        partition_start_us: start_us,
        partition_end_us: start_us + DAY,
    };
    let trade = TickRecord {
        time_us: start_us + SECOND,
        price: 111 * PRICE,
        size: 1_000,
        flags: 0,
        sequence: 0,
    };
    let path =
        tick_partition_path(database.root(), "XCH", "ABC", start_us.div_euclid(DAY)).unwrap();
    fs::write(path, encode_tick_partition(&spec, &[trade]).unwrap()).unwrap();
    let page = reader.whole("1m");
    assert_eq!(page.bars, bars_of(&cases, "abc utc 100bp 1m"));
    assert_eq!(page.metadata.bar_months_not_current, 1);
    // Tick time frames show the new trade at once.
    assert_eq!(reader.whole("1t").bars.len(), 8);
}

// ---------------------------------------------------------------------------
// The real limits and the benchmarks of the plan. These write large files, so
// they run on request only:
//
//   cargo test --release intraday_history -- --ignored --nocapture --test-threads 1
// ---------------------------------------------------------------------------

const BENCH_EXCHANGE: &str = "BENCH";
const BENCH_SYMBOL: &str = "LOAD";

/// A steady walk inside 1% of 100.00: no trade is ever left out.
fn bench_price(index: u64) -> i64 {
    100 * PRICE + (index * 7 % 50) as i64 * (PRICE / 100)
}

fn bench_spec(start_us: i64, end_us: i64) -> IntradayPartitionSpec {
    IntradayPartitionSpec {
        symbol: BENCH_SYMBOL.to_string(),
        exchange: BENCH_EXCHANGE.to_string(),
        price_scale: 100_000_000,
        size_scale: 1,
        partition_start_us: start_us,
        partition_end_us: end_us,
    }
}

/// Writes one tick day file with `count` trades spread evenly over the day.
/// Returns the volume written.
fn write_bench_tick_day(root: &Path, day: i64, count: u64, first_index: u64) -> u64 {
    let start_us = OCT_1 + day * DAY;
    let step_us = DAY / count as i64;
    let records: Vec<TickRecord> = (0..count)
        .map(|index| TickRecord {
            time_us: start_us + index as i64 * step_us,
            price: bench_price(first_index + index),
            size: 1 + index % 3,
            flags: 0,
            sequence: 0,
        })
        .collect();
    let path =
        tick_partition_path(root, BENCH_EXCHANGE, BENCH_SYMBOL, start_us.div_euclid(DAY)).unwrap();
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    let spec = bench_spec(start_us, start_us + DAY);
    fs::write(path, encode_tick_partition(&spec, &records).unwrap()).unwrap();
    records.iter().map(|record| record.size).sum()
}

/// Writes month files of 1-minute bars, going back from October 2026, until
/// `count` bars are stored. Returns the volume written.
fn write_bench_bar_months(root: &Path, count: u64) -> u64 {
    let mut volume = 0;
    let mut left = count;
    let mut time_us = OCT_1;
    while left > 0 {
        let (start_us, end_us) = bar_partition_bounds_us(time_us).unwrap();
        let take = (((end_us - start_us) / MINUTE) as u64).min(left);
        let records: Vec<BarRecord> = (0..take)
            .map(|minute| {
                let price = bench_price(minute);
                BarRecord {
                    start_us: start_us + minute as i64 * MINUTE,
                    open: price,
                    high: price + PRICE / 100,
                    low: price - PRICE / 100,
                    close: price,
                    volume: 10 + minute % 5,
                    open_interest: 0,
                    trade_count: 0,
                    flags: BAR_FLAG_IMPORTED,
                }
            })
            .collect();
        let path = bar_partition_path(root, BENCH_EXCHANGE, BENCH_SYMBOL, start_us).unwrap();
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let spec = bench_spec(start_us, end_us);
        fs::write(path, encode_bar_partition(&spec, &records).unwrap()).unwrap();
        volume += records.iter().map(|record| record.volume).sum::<u64>();
        left -= take;
        time_us = start_us - 1;
    }
    volume
}

/// What paging a whole range with the real limits came to.
struct Paged {
    bars: u64,
    requests: u32,
    most_records: u64,
    volume: u64,
    seconds: f64,
    slowest_seconds: f64,
}

fn page_through(database: &TestDatabase, frame: &str) -> Paged {
    page_through_days(database, frame, MAX_INTRADAY_REQUEST_RECORDS)
}

/// Pages a whole range. `most_records` is the most one request may read:
/// the limit of the contract, or the size of a day that is read in parts.
fn page_through_days(database: &TestDatabase, frame: &str, most_records: u64) -> Paged {
    let reader = database.reader(BENCH_EXCHANGE, BENCH_SYMBOL);
    let mut paged = Paged {
        bars: 0,
        requests: 0,
        most_records: 0,
        volume: 0,
        seconds: 0.0,
        slowest_seconds: 0.0,
    };
    let mut before: Option<String> = None;
    let mut oldest_start_us = i64::MAX;
    loop {
        let started = Instant::now();
        let input = reader.input(frame, FROM, TO, 4_096, before.as_deref());
        let page = read_intraday_history(database.root(), &database.connection, &input).unwrap();
        let seconds = started.elapsed().as_secs_f64();
        paged.seconds += seconds;
        paged.slowest_seconds = paged.slowest_seconds.max(seconds);
        paged.requests += 1;
        assert!(page.bars.len() <= MAX_INTRADAY_PAGE_BARS);
        assert!(page.metadata.records_read <= most_records);
        // In time order inside a page, and each page older than the one before.
        assert!(page
            .bars
            .windows(2)
            .all(|pair| pair[0].start_us <= pair[1].start_us));
        if let (Some(first), Some(last)) = (page.bars.first(), page.bars.last()) {
            assert!(last.start_us <= oldest_start_us);
            oldest_start_us = first.start_us;
        }
        paged.bars += page.bars.len() as u64;
        paged.most_records = paged.most_records.max(page.metadata.records_read);
        paged.volume += page.bars.iter().map(|bar| bar.volume).sum::<u64>();
        before = page.metadata.history_page.next_before;
        if before.is_none() {
            return paged;
        }
    }
}

fn print_paged(frame: &str, paged: &Paged) {
    println!(
        "  {frame}: {} bars in {} requests, {:.1} s in all, slowest request {:.3} s, most records in one request {}",
        paged.bars, paged.requests, paged.seconds, paged.slowest_seconds, paged.most_records
    );
}

/// The newest page, as a chart asks for it first.
fn print_first_page(database: &TestDatabase, frame: &str, what: &str) {
    let reader = database.reader(BENCH_EXCHANGE, BENCH_SYMBOL);
    let started = Instant::now();
    let input = reader.input(frame, FROM, TO, 4_096, None);
    let page = read_intraday_history(database.root(), &database.connection, &input).unwrap();
    println!(
        "  {frame}: first page of {} bars from {} {what} in {:.3} s",
        page.bars.len(),
        page.metadata.records_read,
        started.elapsed().as_secs_f64()
    );
}

fn bench_tick_store(days: i64, per_day: u64) -> (TestDatabase, u64) {
    let database = test_database();
    let started = Instant::now();
    let volume = (0..days)
        .map(|day| write_bench_tick_day(database.root(), day, per_day, day as u64 * per_day))
        .sum();
    println!(
        "  wrote {} trades in {days} day files in {:.1} s",
        days as u64 * per_day,
        started.elapsed().as_secs_f64()
    );
    (database, volume)
}

fn run_tick_benchmark(label: &str, days: i64, per_day: u64, frames: &[(&str, u64)]) {
    let _scope = test_price_store_scope();
    println!("{label}:");
    let (database, volume) = bench_tick_store(days, per_day);
    for frame in ["1t", "1s"] {
        print_first_page(&database, frame, "trades");
    }
    for &(frame, expected_bars) in frames {
        let paged = page_through(&database, frame);
        print_paged(frame, &paged);
        assert_eq!(paged.bars, expected_bars, "{frame}");
        assert_eq!(
            paged.volume, volume,
            "{frame}: every trade is in exactly one bar"
        );
    }
}

fn run_bar_benchmark(label: &str, count: u64) {
    let _scope = test_price_store_scope();
    println!("{label}:");
    let database = test_database();
    let started = Instant::now();
    let volume = write_bench_bar_months(database.root(), count);
    println!(
        "  wrote {count} 1-minute bars in month files in {:.1} s",
        started.elapsed().as_secs_f64()
    );
    for frame in ["1m", "1h"] {
        print_first_page(&database, frame, "1-minute bars");
    }
    for frame in ["1m", "5m", "1h"] {
        let paged = page_through(&database, frame);
        print_paged(frame, &paged);
        assert_eq!(
            paged.volume, volume,
            "{frame}: every minute is in exactly one bar"
        );
        if frame == "1m" {
            assert_eq!(paged.bars, count);
        }
    }
}

#[test]
#[ignore = "writes 160 MB of tick files; run on request"]
fn the_real_record_limit_stops_a_request_between_two_days() {
    let _scope = test_price_store_scope();
    // Two days of 1,000,000 trades fit one request exactly; a third does not.
    let (database, volume) = bench_tick_store(3, 1_000_000);
    let reader = database.reader(BENCH_EXCHANGE, BENCH_SYMBOL);
    let read = |frame: &str, before: Option<&str>| {
        let input = reader.input(frame, FROM, TO, 4_096, before);
        read_intraday_history(database.root(), &database.connection, &input).unwrap()
    };
    assert!(
        read("1h", None).bars.is_empty(),
        "no 1-minute bars are stored"
    );
    let newer = read("1800s", None);
    assert_eq!(
        newer.metadata.history_page.stopped_by,
        IntradayHistoryStop::Records
    );
    assert_eq!(newer.metadata.records_read, 2_000_000);
    assert_eq!(newer.bars.len(), 96);
    assert_eq!(newer.bars[0].start_us, OCT_1 + DAY);
    let older = read("1800s", newer.metadata.history_page.next_before.as_deref());
    assert_eq!(
        older.metadata.history_page.stopped_by,
        IntradayHistoryStop::End
    );
    assert_eq!(older.metadata.records_read, 1_000_000);
    assert_eq!(older.bars.len(), 48);
    let bars = joined(&[newer, older]);
    assert_eq!(bars.iter().map(|bar| bar.volume).sum::<u64>(), volume);
    assert_eq!(
        bars.iter()
            .map(|bar| u64::from(bar.trade_count))
            .sum::<u64>(),
        3_000_000
    );
    for (half_hour, bar) in bars.iter().enumerate() {
        assert_eq!(bar.start_us, OCT_1 + half_hour as i64 * 30 * MINUTE);
        assert_eq!(bar.end_us, bar.start_us + 30 * MINUTE);
    }

    // One day above the limit is read in parts.
    let large = test_database();
    write_bench_tick_day(large.root(), 0, 2_000_001, 0);
    let input = large
        .reader(BENCH_EXCHANGE, BENCH_SYMBOL)
        .input("1t", FROM, TO, 4_096, None);
    let page = read_intraday_history(large.root(), &large.connection, &input).unwrap();
    assert_eq!(page.bars.len(), 4_096);
    assert_eq!(page.metadata.records_read, 2_000_001);
    assert_eq!(
        page.metadata.history_page.stopped_by,
        IntradayHistoryStop::Bars
    );
    // A day of exactly the limit is read.
    let exact = test_database();
    write_bench_tick_day(exact.root(), 0, 2_000_000, 0);
    let input = exact
        .reader(BENCH_EXCHANGE, BENCH_SYMBOL)
        .input("1t", FROM, TO, 4_096, None);
    let page = read_intraday_history(exact.root(), &exact.connection, &input).unwrap();
    assert_eq!(page.bars.len(), 4_096);
    assert_eq!(page.metadata.records_read, 2_000_000);
    assert_eq!(
        page.metadata.history_page.stopped_by,
        IntradayHistoryStop::Bars
    );
}

#[test]
#[ignore = "benchmark of the plan: 1 million trades; run on request"]
fn benchmark_1_million_trades() {
    // Four days of 250,000 trades, about three a second.
    run_tick_benchmark(
        "1,000,000 trades",
        4,
        250_000,
        &[
            ("1t", 1_000_000),
            ("100t", 10_000),
            ("1s", 4 * 86_400),
            ("30s", 4 * 2_880),
        ],
    );
}

#[test]
#[ignore = "benchmark of the plan: 10 million trades; run on request"]
fn benchmark_10_million_trades() {
    // Ten days of 1,000,000 trades, about twelve a second.
    run_tick_benchmark(
        "10,000,000 trades",
        10,
        1_000_000,
        &[("100t", 100_000), ("1s", 10 * 86_400), ("30s", 10 * 2_880)],
    );
}

/// The most memory this process has held since `reset_peak_memory`, in MB.
/// Linux only; `None` elsewhere.
fn peak_memory_mb() -> Option<u64> {
    let status = fs::read_to_string("/proc/self/status").ok()?;
    let line = status.lines().find(|line| line.starts_with("VmHWM:"))?;
    let kilobytes: u64 = line.split_whitespace().nth(1)?.parse().ok()?;
    Some(kilobytes / 1_024)
}

fn reset_peak_memory() {
    // Writing 5 clears the peak the kernel remembers. It does nothing elsewhere.
    let _ = fs::write("/proc/self/clear_refs", "5");
}

#[test]
#[ignore = "benchmark: one day of 10 million trades, read in parts; run on request"]
fn benchmark_one_day_of_10_million_trades() {
    // One trade every 8.64 milliseconds: five times the record limit in one day.
    const TRADES: u64 = 10_000_000;
    let _scope = test_price_store_scope();
    println!("One day of 10,000,000 trades:");
    let (database, volume) = bench_tick_store(1, TRADES);
    reset_peak_memory();
    let before_mb = peak_memory_mb();
    for frame in ["1t", "1s"] {
        print_first_page(&database, frame, "trades");
    }
    for (frame, expected_bars) in [("100t", 100_000), ("1s", 86_400), ("30s", 2_880)] {
        let paged = page_through_days(&database, frame, TRADES);
        print_paged(frame, &paged);
        assert_eq!(paged.bars, expected_bars, "{frame}");
        assert_eq!(
            paged.volume, volume,
            "{frame}: every trade is in exactly one bar"
        );
        assert_eq!(paged.most_records, TRADES);
    }
    if let (Some(before_mb), Some(peak_mb)) = (before_mb, peak_memory_mb()) {
        println!(
            "  memory: {before_mb} MB held before the reads, {peak_mb} MB at most during them"
        );
    }
}

#[test]
#[ignore = "benchmark of the plan: 1 million 1-minute bars; run on request"]
fn benchmark_1_million_minute_bars() {
    run_bar_benchmark("1,000,000 1-minute bars", 1_000_000);
}

#[test]
#[ignore = "benchmark of the plan: 10 million 1-minute bars; run on request"]
fn benchmark_10_million_minute_bars() {
    run_bar_benchmark("10,000,000 1-minute bars", 10_000_000);
}

#[test]
fn ieod_i6_the_stored_intraday_settings_of_the_exchange_are_used() {
    use crate::database::intraday_settings_store::write_intraday_settings;

    let _scope = test_price_store_scope();
    let bank = database_of("bank", SpikeFilter::default());
    let read = |exchange: &str| {
        let input = bank
            .reader(exchange, "banknifty")
            .input("1m", FROM, TO, 4_096, None);
        read_intraday_history(bank.root(), &bank.connection, &input).unwrap()
    };
    let all = read("index");
    // The minute of the day, on the market's +05:30 clock, of the first bar.
    let minute_of_day =
        |start_us: i64| (start_us / MICROS_PER_MINUTE + 330).rem_euclid(1_440) as u16;
    let first_minute = minute_of_day(all.bars[0].start_us);
    let expected: Vec<IntradayHistoryBar> = all
        .bars
        .iter()
        .filter(|bar| minute_of_day(bar.start_us) == first_minute)
        .copied()
        .collect();
    assert!(!expected.is_empty() && expected.len() < all.bars.len());
    let input = bank
        .reader("index", "banknifty")
        .input("1m", FROM, TO, 1, None);
    let page = read_intraday_history(bank.root(), &bank.connection, &input).unwrap();
    let before = page.metadata.history_page.next_before.clone().unwrap();

    // A day session of that one minute, stored for another exchange name,
    // changes nothing here.
    let mut one_minute = IntradaySettings::neutral(330);
    one_minute.filtering = SessionFilter::DaySessionOnly;
    one_minute.day_session = SessionHours {
        start_minute: first_minute,
        end_minute: first_minute + 1,
    };
    write_intraday_settings(&bank.connection, Some("other"), &one_minute).unwrap();
    assert_eq!(read("index").bars, all.bars);

    // Stored for this exchange name, only the bars of the session are read.
    write_intraday_settings(&bank.connection, Some("INDEX"), &one_minute).unwrap();
    let filtered = read("index");
    assert_eq!(filtered.bars, expected);

    // A continuation made with the old settings no longer belongs to the
    // request, so a chart reads again from the newest page.
    let input = bank
        .reader("index", "banknifty")
        .input("1m", FROM, TO, 1, Some(&before));
    assert_refused(
        read_intraday_history(bank.root(), &bank.connection, &input),
        WRONG_CONTINUATION,
    );
}

// ---------------------------------------------------------------------------
// Range bars (phase I8). The rule itself is fixed in `intraday_range.rs`; the
// tests here read range bars the way a chart does.

/// The hand-checked days of the range-bar phase, for `RNG` on `XR` with a
/// price step of 0.5. With `10r` the range is 5.
///
/// ```text
///  1 October                         high-low    bar
///  00:00:01  100.0   size  1          0           A
///  00:00:02  102.0   size  2          2.0         A
///  00:00:03   98.5   size  3          3.5         A
///  00:00:04  103.5   size  4          5.0         A   complete, exactly the range
///  00:00:05  103.5   size  5          0           B
///  00:00:06  104.5   size  6          1.0         B
///  00:00:07  125.0   size  7         21.5         B   complete, a jump of four ranges
///  00:00:08  125.5   size  8          0           C
///  00:00:09  110.0   size  9         15.5         C   complete, a jump down of three
///  00:00:10  109.5   size 10          0           D
///  00:00:11  112.5   size 11          3.0         D
///  00:00:12  107.5   size 12          5.0         D   complete
///  00:00:13  108.0   size 13          0           E
///  23:59:59  109.0   size 14          1.0         E   the day ends, E stays short
///  2 October
///  00:00:00  109.5   size  1          0           F   a new day opens a new bar
///  00:00:01  114.5   size  2          5.0         F   complete
///  00:00:02  114.5   size  3          0           G
/// ```
const RANGE_TICKS: &str = "symbol,price,size,timestamp\n\
RNG,100.0,1,2026-10-01 00:00:01\n\
RNG,102.0,2,2026-10-01 00:00:02\n\
RNG,98.5,3,2026-10-01 00:00:03\n\
RNG,103.5,4,2026-10-01 00:00:04\n\
RNG,103.5,5,2026-10-01 00:00:05\n\
RNG,104.5,6,2026-10-01 00:00:06\n\
RNG,125.0,7,2026-10-01 00:00:07\n\
RNG,125.5,8,2026-10-01 00:00:08\n\
RNG,110.0,9,2026-10-01 00:00:09\n\
RNG,109.5,10,2026-10-01 00:00:10\n\
RNG,112.5,11,2026-10-01 00:00:11\n\
RNG,107.5,12,2026-10-01 00:00:12\n\
RNG,108.0,13,2026-10-01 00:00:13\n\
RNG,109.0,14,2026-10-01 23:59:59\n\
RNG,109.5,1,2026-10-02 00:00:00\n\
RNG,114.5,2,2026-10-02 00:00:01\n\
RNG,114.5,3,2026-10-02 00:00:02\n";

fn range_database(step: &str) -> TestDatabase {
    let database = test_database();
    database.import_ticks("rng.csv", RANGE_TICKS, "xr", 0);
    write_price_step(
        &database.connection,
        "XR",
        "RNG",
        Some(parse_price_step(step).unwrap()),
    )
    .unwrap();
    database
}

/// A reader of the range fixture with every trade counted in the prices, so
/// the hand-checked table above is all there is to know.
fn range_reader(database: &TestDatabase) -> Reader<'_> {
    let mut reader = database.reader("xr", "rng");
    reader.filter = SpikeFilter::Off;
    reader
}

/// A bar written the way the table reads: seconds after the start of
/// 1 October for its first and last trade, prices times two (the step is
/// 0.5), volume and trade count.
fn range_bar(
    first_s: i64,
    last_s: i64,
    ohlc_halves: [i64; 4],
    volume: u64,
    trade_count: u32,
) -> IntradayHistoryBar {
    let [open, high, low, close] = ohlc_halves.map(|halves| halves * PRICE / 2);
    IntradayHistoryBar {
        start_us: OCT_1 + first_s * SECOND,
        end_us: OCT_1 + last_s * SECOND,
        open,
        high,
        low,
        close,
        volume,
        open_interest: 0,
        trade_count,
        flags: BAR_FLAG_BUILT_FROM_TICKS,
    }
}

const LAST_SECOND: i64 = 86_399;

fn hand_checked_10r() -> Vec<IntradayHistoryBar> {
    vec![
        range_bar(1, 4, [200, 207, 197, 207], 10, 4),
        range_bar(5, 7, [207, 250, 207, 250], 18, 3),
        range_bar(8, 9, [251, 251, 220, 220], 17, 2),
        range_bar(10, 12, [219, 225, 215, 215], 33, 3),
        range_bar(13, LAST_SECOND, [216, 218, 216, 218], 27, 2),
        range_bar(86_400, 86_401, [219, 229, 219, 229], 3, 2),
        range_bar(86_402, 86_402, [229, 229, 229, 229], 3, 1),
    ]
}

#[test]
fn range_bars_are_the_hand_checked_bars() {
    let _scope = test_price_store_scope();
    let database = range_database("0.5");
    let reader = range_reader(&database);
    let page = reader.whole("10r");
    assert_eq!(page.bars, hand_checked_10r());
    assert_eq!(page.metadata.time_frame, "10r");
    assert_eq!(page.metadata.source, IntradayHistorySource::Ticks);
    assert_eq!(page.metadata.price_scale, Some(PRICE as u32));
    assert_eq!(page.metadata.history_page.next_before, None);
    assert_eq!(
        page.metadata.history_page.stopped_by,
        IntradayHistoryStop::End
    );

    // The bar a trade jumps in is taller than the range: bar B runs from
    // 103.5 to 125 with a range of 5. No bar stands between B and C.
    let bar_b = page.bars[1];
    assert_eq!(bar_b.high - bar_b.low, 43 * PRICE / 2);
    assert_eq!(page.bars[2].start_us, bar_b.end_us + SECOND);

    // Twice the range, worked out by hand from the same table:
    //   100 .. 125 (26.5 at the jump), 125.5 .. 110 (15.5), then 109.5 to
    //   the end of the day (5.0, never 10), and one short bar on 2 October.
    assert_eq!(
        reader.whole("20r").bars,
        vec![
            range_bar(1, 7, [200, 250, 197, 250], 28, 7),
            range_bar(8, 9, [251, 251, 220, 220], 17, 2),
            range_bar(10, LAST_SECOND, [219, 225, 215, 218], 60, 5),
            range_bar(86_400, 86_402, [219, 229, 219, 229], 6, 3),
        ]
    );

    // The same range asked for with another step: 5 ranges of 1 are 10
    // ranges of 0.5.
    write_price_step(
        &database.connection,
        "XR",
        "RNG",
        Some(parse_price_step("1").unwrap()),
    )
    .unwrap();
    let mut wider_step = reader.whole("5r").bars;
    assert_eq!(wider_step, hand_checked_10r());
    // A range larger than any move of a day: one bar a day.
    wider_step = reader.whole("10000r").bars;
    assert_eq!(
        wider_step,
        vec![
            range_bar(1, LAST_SECOND, [200, 251, 197, 218], 105, 14),
            range_bar(86_400, 86_402, [219, 229, 219, 229], 6, 3),
        ]
    );
}

#[test]
fn range_bars_restart_with_the_trading_day_of_the_market() {
    let _scope = test_price_store_scope();
    let database = range_database("0.5");
    let mut reader = range_reader(&database);
    // A market five and a half hours ahead of UTC: its day starts at 18:30
    // UTC, so the trade at 23:59:59 UTC belongs to the next trading day and
    // bar E ends at 00:00:13. The next day then runs 109.0, 109.5, 114.5
    // (5.5, complete) and 114.5.
    reader.clock = DailyBarClock::neutral(330);
    assert_eq!(
        reader.whole("10r").bars,
        vec![
            range_bar(1, 4, [200, 207, 197, 207], 10, 4),
            range_bar(5, 7, [207, 250, 207, 250], 18, 3),
            range_bar(8, 9, [251, 251, 220, 220], 17, 2),
            range_bar(10, 12, [219, 225, 215, 215], 33, 3),
            range_bar(13, 13, [216, 216, 216, 216], 13, 1),
            range_bar(LAST_SECOND, 86_401, [218, 229, 218, 229], 17, 3),
            range_bar(86_402, 86_402, [229, 229, 229, 229], 3, 1),
        ]
    );
}

#[test]
fn range_bars_page_like_tick_bars() {
    let _scope = test_price_store_scope();
    let database = range_database("0.5");
    let reader = range_reader(&database);
    let expected = hand_checked_10r();
    for limit in [1, 2, 3, 4, 5, 6, 7, 4_096] {
        let pages = reader.pages("10r", FROM, TO, limit);
        assert_eq!(joined(&pages), expected, "pages of {limit}");
        for page in &pages[..pages.len() - 1] {
            assert_eq!(page.bars.len(), limit, "pages of {limit}");
            assert_eq!(
                page.metadata.history_page.stopped_by,
                IntradayHistoryStop::Bars
            );
        }
    }
    // A continuation inside a day names the day and the number of the bar.
    let first = reader.page("10r", FROM, TO, 3, None).unwrap();
    assert_eq!(first.bars, expected[4..]);
    let before = first.metadata.history_page.next_before.clone().unwrap();
    assert!(before.starts_with("1:10r:"), "{before}");
    assert!(before.ends_with(&format!(":{OCT_1}:4")), "{before}");
    let second = reader.page("10r", FROM, TO, 3, Some(&before)).unwrap();
    assert_eq!(second.bars, expected[1..4]);
    // The same continuation gives the same page again.
    assert_eq!(
        reader.page("10r", FROM, TO, 3, Some(&before)).unwrap(),
        second
    );

    // A bar belongs to a range of time by its start, and comes whole.
    let from_us = OCT_1 + 6 * SECOND;
    let to_us = OCT_1 + 13 * SECOND;
    let inside = reader.page("10r", from_us, to_us, 4_096, None).unwrap();
    assert_eq!(inside.bars, expected[2..4]);
    assert_eq!(
        joined(&reader.pages("10r", from_us, to_us, 1)),
        expected[2..4]
    );
    let from_bar_b = reader
        .page("10r", OCT_1 + 5 * SECOND, OCT_1 + 6 * SECOND, 4_096, None)
        .unwrap();
    assert_eq!(from_bar_b.bars, expected[1..2]);

    // The record limit stops between two trading days, never inside one.
    let mut small = reader;
    small.limits = IntradayHistoryLimits {
        max_page_bars: 4_096,
        max_records: 14,
    };
    let pages = small.pages("10r", FROM, TO, 4_096);
    assert_eq!(pages.len(), 2);
    assert_eq!(pages[0].bars, expected[5..]);
    assert_eq!(
        pages[0].metadata.history_page.stopped_by,
        IntradayHistoryStop::Records
    );
    assert_eq!(pages[1].bars, expected[..5]);
}

#[test]
fn a_continuation_of_range_bars_belongs_to_one_price_step() {
    let _scope = test_price_store_scope();
    let database = range_database("0.5");
    let read = |frame: &str, before: Option<&str>| {
        let input = database
            .reader("xr", "rng")
            .input(frame, FROM, TO, 2, before);
        read_intraday_history(database.root(), &database.connection, &input)
    };
    let before = read("10r", None)
        .unwrap()
        .metadata
        .history_page
        .next_before
        .unwrap();
    assert!(read("10r", Some(&before)).is_ok());
    // Another time frame, and tick bars with the same count, are other requests.
    assert_refused(read("20r", Some(&before)), WRONG_CONTINUATION);
    assert_refused(
        read("10t", Some(&before.replacen("10r", "10t", 1))),
        WRONG_CONTINUATION,
    );
    // Another step cuts other bars, so a chart reads again from the newest page.
    write_price_step(
        &database.connection,
        "XR",
        "RNG",
        Some(parse_price_step("0.25").unwrap()),
    )
    .unwrap();
    assert_refused(read("10r", Some(&before)), WRONG_CONTINUATION);
    // With the step removed, range bars cannot be read at all.
    write_price_step(&database.connection, "XR", "RNG", None).unwrap();
    assert_refused(
        read("10r", None),
        "RNG on XR has no price step yet. Range bars need one.",
    );
    // Other time frames never need a step.
    assert_eq!(read("1t", None).unwrap().bars.len(), 2);
}

#[test]
fn a_left_out_trade_counts_in_a_range_bar_and_not_in_its_range() {
    let _scope = test_price_store_scope();
    let database = database_of("abc", SpikeFilter::default());
    write_price_step(
        &database.connection,
        "XCH",
        "ABC",
        Some(parse_price_step("0.1").unwrap()),
    )
    .unwrap();
    let reader = database.reader("xch", "abc");
    // The 1% filter leaves out 150 and 200. With `10r` the range is 1:
    //   100, 101                      -> complete (1.0)
    //   150 (left out), 100.5, 100.6, 200 (left out), 100.7, 110
    //                                 -> complete (9.5); 150 and 200 count
    //                                    in the volume only
    //   2 October: 110.5              -> a new day, a new bar
    let cents = |value: i64| value * PRICE / 100;
    let page = reader.whole("10r");
    assert_eq!(
        page.bars,
        vec![
            IntradayHistoryBar {
                start_us: OCT_1 + 5 * SECOND,
                end_us: OCT_1 + 30 * SECOND,
                open: cents(10_000),
                high: cents(10_100),
                low: cents(10_000),
                close: cents(10_100),
                volume: 1_500,
                open_interest: 0,
                trade_count: 2,
                flags: BAR_FLAG_BUILT_FROM_TICKS,
            },
            IntradayHistoryBar {
                start_us: OCT_1 + 40 * SECOND,
                end_us: OCT_1 + DAY - 1,
                open: cents(10_050),
                high: cents(11_000),
                low: cents(10_050),
                close: cents(11_000),
                volume: 9_000,
                open_interest: 0,
                trade_count: 6,
                flags: BAR_FLAG_BUILT_FROM_TICKS | BAR_FLAG_SPIKE_FILTERED,
            },
            IntradayHistoryBar {
                start_us: OCT_1 + DAY,
                end_us: OCT_1 + DAY,
                open: cents(11_050),
                high: cents(11_050),
                low: cents(11_050),
                close: cents(11_050),
                volume: 2_000,
                open_interest: 0,
                trade_count: 1,
                flags: BAR_FLAG_BUILT_FROM_TICKS,
            },
        ]
    );
    assert_eq!(filter_sums(&[page]), (1, Some(2), Some(0)));
    // With the filter off, 150 completes the first bar it joins and 200
    // completes the next one: every trade counts.
    let mut unfiltered = reader;
    unfiltered.filter = SpikeFilter::Off;
    let bars = unfiltered.whole("10r").bars;
    let ranges: Vec<(i64, i64, u32)> = bars
        .iter()
        .map(|bar| (bar.low, bar.high, bar.trade_count))
        .collect();
    assert_eq!(
        ranges,
        vec![
            (cents(10_000), cents(10_100), 2),
            (cents(10_050), cents(15_000), 2),
            (cents(10_060), cents(20_000), 2),
            (cents(10_070), cents(11_000), 2),
            (cents(11_050), cents(11_050), 1),
        ]
    );
}

#[test]
fn the_price_step_commands_store_exact_text_and_suggest_from_the_newest_day() {
    let _scope = test_price_store_scope();
    let database = test_database();
    database.import_ticks("rng.csv", RANGE_TICKS, "xr", 0);
    database.import_ticks("btc.csv", BTC, "crypto", 0);
    let get = |exchange: &str, symbol: &str| {
        get_intraday_price_step(
            database.root(),
            &database.connection,
            &IntradayPriceStepInput {
                version: 1,
                exchange: exchange.to_string(),
                symbol: symbol.to_string(),
            },
        )
    };
    let save = |symbol: &str, step: Option<&str>| {
        save_intraday_price_step(
            database.root(),
            &database.connection,
            &SaveIntradayPriceStepInput {
                version: 1,
                exchange: "xr".to_string(),
                symbol: symbol.to_string(),
                price_step: step.map(str::to_string),
            },
        )
    };
    // Nothing is stored yet. The newest day of RNG is 2 October: 109.5,
    // 114.5, 114.5, so its one price change is 5.
    let fresh = get(" xr ", "rng").unwrap();
    assert_eq!(
        fresh,
        IntradayPriceStepResult {
            version: 1,
            exchange: "XR".to_string(),
            symbol: "RNG".to_string(),
            price_step: None,
            suggested_price_step: Some("5".to_string()),
            has_ticks: true,
        }
    );
    // The newest day of the BTCUSD cut is 17 October, with five trades and
    // four changes that each appear once; the smallest is 0.20916066.
    assert_eq!(
        get("crypto", "btcusd").unwrap().suggested_price_step,
        Some("0.20916066".to_string())
    );
    // A symbol without trades has no suggestion, and that is no error.
    let unknown = get("xr", "nothing").unwrap();
    assert_eq!(
        (
            unknown.price_step,
            unknown.suggested_price_step,
            unknown.has_ticks
        ),
        (None, None, false)
    );

    // Saving stores the shortest exact text, per symbol. With a step
    // stored, no suggestion is worked out any more.
    let saved = save("rng", Some(" 0.50 ")).unwrap();
    assert_eq!(saved.price_step, Some("0.5".to_string()));
    assert_eq!(saved.suggested_price_step, None);
    assert!(saved.has_ticks);
    assert_eq!(
        get("XR", "RNG").unwrap().price_step,
        Some("0.5".to_string())
    );
    assert_eq!(get("crypto", "btcusd").unwrap().price_step, None);
    let stored: String = database
        .connection
        .query_row(
            "SELECT value FROM settings WHERE key = 'intraday.priceStep.v1.XR/RNG'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(stored, "0.5");
    // A wrong step is refused and the stored one stays.
    for wrong in ["0", "-1", "abc", "0.000000001", ""] {
        assert!(save("rng", Some(wrong)).is_err(), "{wrong:?}");
    }
    assert_eq!(
        get("xr", "rng").unwrap().price_step,
        Some("0.5".to_string())
    );
    // Left out, the step is removed, and the suggestion is back.
    let removed = save("rng", None).unwrap();
    assert_eq!(removed.price_step, None);
    assert_eq!(removed.suggested_price_step, Some("5".to_string()));
    assert_eq!(get("xr", "rng").unwrap().price_step, None);

    // Requests outside the contract.
    assert_refused(
        get_intraday_price_step(
            database.root(),
            &database.connection,
            &IntradayPriceStepInput {
                version: 2,
                exchange: "xr".to_string(),
                symbol: "rng".to_string(),
            },
        ),
        "Unsupported price step version.",
    );
    assert!(get("xr", "../rng").is_err());
    assert!(get("", "rng").is_err());
    let parsed: SaveIntradayPriceStepInput =
        serde_json::from_str(r#"{"version":1,"exchange":"xr","symbol":"rng","priceStep":"0.5"}"#)
            .unwrap();
    assert_eq!(parsed.price_step.as_deref(), Some("0.5"));
    assert!(serde_json::from_str::<SaveIntradayPriceStepInput>(
        r#"{"version":1,"exchange":"xr","symbol":"rng","step":"0.5"}"#
    )
    .is_err());
    assert_eq!(
        serde_json::to_string(&fresh).unwrap(),
        r#"{"version":1,"exchange":"XR","symbol":"RNG","priceStep":null,"suggestedPriceStep":"5","hasTicks":true}"#
    );
}

#[test]
fn reading_range_bars_changes_nothing() {
    let _scope = test_price_store_scope();
    let database = range_database("0.5");
    let files = tree(database.root());
    let rows = tables(&database.connection);
    let reader = range_reader(&database);
    reader.whole("10r");
    reader.pages("1r", FROM, TO, 2);
    get_intraday_price_step(
        database.root(),
        &database.connection,
        &IntradayPriceStepInput {
            version: 1,
            exchange: "xr".to_string(),
            symbol: "rng".to_string(),
        },
    )
    .unwrap();
    assert_eq!(tree(database.root()), files);
    assert_eq!(tables(&database.connection), rows);
}

#[path = "intraday_history_renko_tests.rs"]
mod renko;
