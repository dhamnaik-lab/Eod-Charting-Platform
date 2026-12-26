// A run on a database and price files as the application keeps them.

use super::*;
use crate::backtester::contract::{
    BacktestCompleteEventV1, SymbolFilterV1, SymbolPageRequestV1, SymbolResultV1, SymbolStatusV1,
    TradeV1, BUILT_PRICE_LABEL,
};
use crate::backtester::job::{run_symbols, KeptRun, RunLimits, MAX_KEPT_TRADES};
use crate::backtester::run::{run_symbol, DatabaseBacktestSource};
use crate::database::adjusted_eod::sync_adjusted_eod_for_folder;
use crate::database::binary_eod::{BinaryEodFile, EodRecord, DEFAULT_SCALE};
use crate::database::intraday_daily_build::daily_built_path;
use crate::native_scanner::database_source::ReadOnlyDatabaseSource;
use rusqlite::{params, Connection};
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;

const COUNT: usize = 400;
/// The day of the 1 to 2 split of `SPLIT`.
const SPLIT_DAY: usize = 200;

/// Like `tempfile::tempdir`, and the name says whose it is.
fn folder() -> tempfile::TempDir {
    tempfile::Builder::new()
        .prefix("backtester_b1_")
        .tempdir()
        .unwrap()
}

fn iso(date: u32) -> String {
    format!(
        "{:04}-{:02}-{:02}",
        date / 10_000,
        date / 100 % 100,
        date % 100
    )
}

fn open_database(folder: &Path) -> Connection {
    let connection = Connection::open(folder.join("market-data.sqlite3")).unwrap();
    crate::database::prepare_database_connection(&connection).unwrap();
    connection
        .execute_batch(
            "INSERT OR REPLACE INTO settings (key, value) VALUES ('price_storage_mode', 'hybrid');
             INSERT INTO instruments (symbol, exchange, series, name, is_active, lifecycle_status)
             VALUES ('PLAIN', 'NSE', 'EQ', 'Plain', 1, 'CURRENT'),
                    ('SPLIT', 'NSE', 'EQ', 'Split', 1, 'CURRENT'),
                    ('EMPTY', 'NSE', 'EQ', 'Empty', 1, 'CURRENT'),
                    ('BUILT', 'NSE', 'EQ', 'Built', 1, 'CURRENT'),
                    ('WRONG', 'NSE', 'EQ', 'Wrong', 1, 'CURRENT');",
        )
        .unwrap();
    connection
}

fn write_prices(connection: &Connection, symbol: &str, bars: &[NativeBar]) {
    let mut insert = connection
        .prepare(
            "INSERT INTO eod_prices (symbol, exchange, date, open, high, low, close, volume)
             VALUES (?1, 'NSE', ?2, ?3, ?4, ?5, ?6, 1000)",
        )
        .unwrap();
    for bar in bars {
        insert
            .execute(params![
                symbol,
                iso(bar.date),
                bar.open,
                bar.high,
                bar.low,
                bar.close
            ])
            .unwrap();
    }
}

/// `PLAIN` is a walk. `SPLIT` is the same walk in twice the price until its split, so its
/// adjusted prices are those of `PLAIN`. It pays dividends too, and those are not adjusted.
/// `EMPTY` has no bars. `BUILT` has only a daily file built from intraday data. `WRONG` has a
/// bar with a high below its low.
fn seed(folder: &Path) -> Connection {
    let connection = open_database(folder);
    let bars = walk(COUNT, 42);
    write_prices(&connection, "PLAIN", &bars);
    let mut doubled = bars.clone();
    for bar in &mut doubled[..SPLIT_DAY] {
        (bar.open, bar.high) = (bar.open * 2.0, bar.high * 2.0);
        (bar.low, bar.close) = (bar.low * 2.0, bar.close * 2.0);
    }
    write_prices(&connection, "SPLIT", &doubled);
    let mut wrong = bars[..60].to_vec();
    wrong[30].high = wrong[30].low - 1.0;
    write_prices(&connection, "WRONG", &wrong);
    let mut action = connection
        .prepare(
            "INSERT INTO corporate_actions
               (symbol, exchange, effective_date, action_type, factor, adjust_volume, source)
             VALUES ('SPLIT', 'NSE', ?1, ?2, ?3, ?4, 'NSE_API')",
        )
        .unwrap();
    action
        .execute(params![iso(bars[SPLIT_DAY].date), "SPLIT", 2.0, 1])
        .unwrap();
    for day in (0..COUNT).step_by(25) {
        action
            .execute(params![iso(bars[day].date), "DIVIDEND", 1.25, 0])
            .unwrap();
    }
    drop(action);

    let path = daily_built_path(folder, "NSE", "BUILT").unwrap();
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    let scaled = |price: f64| (price * f64::from(DEFAULT_SCALE)).round() as i64;
    let mut records: Vec<EodRecord> = bars
        .iter()
        .map(|bar| EodRecord {
            date: bar.date,
            flags: 0,
            open: scaled(bar.open),
            high: scaled(bar.high),
            low: scaled(bar.low),
            close: scaled(bar.close),
            prev_close: 0,
            volume: 10,
            oi: 0,
        })
        .collect();
    BinaryEodFile::write_all(path, "BUILT", "NSE", DEFAULT_SCALE, &mut records).unwrap();
    connection
}

fn source(folder: &Path) -> DatabaseBacktestSource {
    let source = ReadOnlyDatabaseSource::open(folder.to_path_buf()).unwrap();
    DatabaseBacktestSource::new(folder.to_path_buf(), source)
}

const SYMBOLS: [&str; 5] = ["PLAIN", "SPLIT", "EMPTY", "BUILT", "UNKNOWN"];

fn run_all(
    folder: &Path,
    request: &AdmittedRequest,
) -> (Vec<SymbolResultV1>, BacktestCompleteEventV1, KeptRun) {
    let limits = RunLimits {
        workers: 4,
        kept_trades: MAX_KEPT_TRADES,
    };
    let (complete, kept) = run_symbols(
        &source(folder),
        request,
        limits,
        &AtomicBool::new(false),
        |_| {},
    );
    (kept.symbol_results(), complete, kept)
}

fn trades(folder: &Path, request: &AdmittedRequest, symbol: &str) -> Vec<TradeV1> {
    run_symbol(
        &source(folder),
        request,
        &target(symbol),
        &AtomicBool::new(false),
    )
    .unwrap()
    .trades
}

/// Every file under a folder with what is in it.
fn contents(folder: &Path) -> BTreeMap<PathBuf, Vec<u8>> {
    let mut found = BTreeMap::new();
    let mut folders = vec![folder.to_path_buf()];
    while let Some(folder) = folders.pop() {
        for entry in std::fs::read_dir(folder).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                folders.push(path);
            } else {
                found.insert(path.clone(), std::fs::read(&path).unwrap());
            }
        }
    }
    found
}

/// "Done when" 8 of the plan. Not one byte of the database or of a price file changes, no
/// file is added, and none goes. That holds also where the adjusted file is missing and its
/// prices are calculated. SQLite puts its two helper files beside any database that is read;
/// the one for changes stays empty.
#[test]
fn a_run_changes_no_file() {
    for with_adjusted_files in [true, false] {
        let folder = folder();
        let connection = seed(folder.path());
        if with_adjusted_files {
            sync_adjusted_eod_for_folder(folder.path(), &connection, false).unwrap();
        }
        connection.close().unwrap();
        let before = contents(folder.path());
        let adjusted = |path: &PathBuf| path.to_string_lossy().contains("eod_adjusted");
        assert_eq!(before.keys().any(adjusted), with_adjusted_files);
        assert!(before.len() >= 2, "{:?}", before.keys());
        for strategy in strategies(&SYMBOLS) {
            let (results, _, _) = run_all(folder.path(), &admitted(strategy));
            assert!(results[0].trade_count > 5);
        }
        let mut after = contents(folder.path());
        let database = folder.path().join("market-data.sqlite3");
        let beside = |ending: &str| PathBuf::from(format!("{}{ending}", database.display()));
        let changes = after.remove(&beside("-wal"));
        assert!(changes.is_none_or(|changes| changes.is_empty()));
        after.remove(&beside("-shm"));
        assert!(before.keys().eq(after.keys()), "{:?}", after.keys());
        for (path, bytes) in &before {
            assert!(after[path] == *bytes, "{} changed", path.display());
        }
    }
}

/// Flags, trades and figures are on the adjusted prices, so a split is no fall. The raw
/// prices stand beside them as they were traded.
#[test]
fn a_split_in_the_middle_changes_no_trade() {
    let folder = folder();
    let connection = seed(folder.path());
    sync_adjusted_eod_for_folder(folder.path(), &connection, false).unwrap();
    let split_date = dates(COUNT)[SPLIT_DAY];
    for strategy in strategies(&["PLAIN", "SPLIT"]) {
        let request = admitted(strategy);
        let plain = trades(folder.path(), &request, "PLAIN");
        let split = trades(folder.path(), &request, "SPLIT");
        assert!(plain.len() > 5 && plain.iter().any(|trade| trade.exit_date < split_date));
        let without_its_own = |trades: &[TradeV1]| -> Vec<TradeV1> {
            trades
                .iter()
                .map(|trade| TradeV1 {
                    entry_raw_price: None,
                    exit_raw_price: None,
                    dividend_during_trade: false,
                    ..*trade
                })
                .collect()
        };
        assert_eq!(without_its_own(&plain), without_its_own(&split));
        for (plain, split) in plain.iter().zip(&split) {
            let factor = |date: u32| if date < split_date { 2.0 } else { 1.0 };
            assert_eq!(plain.entry_raw_price, Some(plain.entry_price));
            assert_eq!(
                split.entry_raw_price,
                Some(split.entry_price * factor(split.entry_date))
            );
            assert_eq!(
                split.exit_raw_price,
                plain
                    .exit_raw_price
                    .map(|price| price * factor(split.exit_date))
            );
            // The dividends of `SPLIT` are on every 25th bar, and `PLAIN` has none.
            let days = dates(COUNT);
            let paid = (0..COUNT)
                .step_by(25)
                .any(|day| split.entry_date < days[day] && days[day] <= split.exit_date);
            assert_eq!(split.dividend_during_trade, paid);
            assert!(!plain.dividend_during_trade);
        }
        assert!(split.iter().any(|trade| trade.dividend_during_trade));
    }
}

/// Without a current adjusted file the prices are calculated, and they are the same.
#[test]
fn a_symbol_without_an_adjusted_file_has_the_same_result_and_is_named() {
    let folder = folder();
    let connection = seed(folder.path());
    let request = admitted(request(&SYMBOLS));
    let (calculated, end, kept) = run_all(folder.path(), &request);
    assert_eq!(end.calculated_symbols, 2);
    let calc_page = kept.page_symbols(&SymbolPageRequestV1 {
        run_id: "run-1".to_string(),
        filter: Some(SymbolFilterV1::Calculated),
        sort_by: None,
        direction: None,
        offset: 0,
        limit: 200,
    });
    let calc_names: Vec<&str> = calc_page
        .symbols
        .iter()
        .map(|s| s.symbol.as_str())
        .collect();
    assert_eq!(calc_names, ["PLAIN", "SPLIT"]);
    sync_adjusted_eod_for_folder(folder.path(), &connection, false).unwrap();
    let (stored, end, _) = run_all(folder.path(), &request);
    assert_eq!(end.calculated_symbols, 0);
    assert_eq!(calculated, stored);
}

#[test]
fn every_symbol_of_a_run_says_what_it_was_tested_on() {
    let folder = folder();
    let connection = seed(folder.path());
    sync_adjusted_eod_for_folder(folder.path(), &connection, false).unwrap();
    let symbols = ["PLAIN", "SPLIT", "EMPTY", "BUILT", "UNKNOWN", "WRONG"];
    let (results, end, _) = run_all(folder.path(), &admitted(request(&symbols)));
    let statuses: Vec<SymbolStatusV1> = results.iter().map(|result| result.status).collect();
    use SymbolStatusV1::*;
    assert_eq!(statuses, [Tested, Tested, NoBars, Tested, Refused, Refused]);
    // An unknown symbol says why, and it is no result.
    assert!(results[4].message.as_ref().unwrap().contains("UNKNOWN"));
    // A wrong bar is named by its date.
    let day = iso(dates(31)[30]);
    let message = results[5].message.as_ref().unwrap();
    assert!(message.contains(&day), "{message}");
    assert_eq!((end.symbols.tested, end.symbols.refused), (3, 2));

    // The built bars of `BUILT` are the prices of `PLAIN`, so its trades are too. They are
    // named as not adjusted and left out of the run's figures (decision E1).
    assert_eq!(end.built_symbols, 1);
    assert_eq!(end.built_symbols_excluded, 1);
    assert_eq!(results[3].price_label, BUILT_PRICE_LABEL);
    assert_eq!(results[3].figures, results[0].figures);
    assert_eq!(end.symbols_without_bars, 1);
}

/// The end date bounds every read, the raw one too.
#[test]
fn an_end_date_bounds_the_run() {
    let folder = folder();
    let connection = seed(folder.path());
    sync_adjusted_eod_for_folder(folder.path(), &connection, false).unwrap();
    let days = dates(COUNT);
    let mut request = request(&["SPLIT"]);
    request["fromDate"] = json!(days[100]);
    request["toDate"] = json!(days[299]);
    let (results, _, _) = run_all(folder.path(), &admitted(request));
    let result = &results[0];
    assert_eq!(
        (result.first_date, result.last_date),
        (Some(days[0]), Some(days[299]))
    );
    assert_eq!(result.test_bars, 200);
}

/// Phase B3 "Done when" 11: timing on a marked disposable copy of the database.
/// Refuses any folder that does not contain `DISPOSABLE_SCAN_TIMING_COPY`.
#[test]
#[ignore = "timing on a marked disposable copy; set EOD_BACKTEST_TIMING_COPY"]
fn backtest_nse_timing_on_marked_copy() {
    let folder =
        PathBuf::from(std::env::var("EOD_BACKTEST_TIMING_COPY").expect("EOD_BACKTEST_TIMING_COPY"));
    assert!(
        folder.join("DISPOSABLE_SCAN_TIMING_COPY").is_file(),
        "not a marked copy: {}",
        folder.display()
    );
    let connection = Connection::open(folder.join("market-data.sqlite3")).unwrap();
    let mut req_val = request(&[]);
    req_val["universe"] = json!({
        "exchange": "NSE",
        "seriesIn": ["EQ", "BE", "BZ", "SM", "ST", "SZ"]
    });
    let mut req = admitted(req_val);
    req.targets = crate::backtester::ipc::resolve_universe_targets(
        &connection,
        req.universe.as_ref().unwrap(),
    )
    .expect("enumerate NSE series");
    drop(connection);
    let started = std::time::Instant::now();
    let limits = RunLimits {
        workers: 4,
        kept_trades: MAX_KEPT_TRADES,
    };
    let (end, _kept) = run_symbols(
        &source(&folder),
        &req,
        limits,
        &AtomicBool::new(false),
        |_| {},
    );
    println!(
        "TIMING_B3_NSE targets={} tested={} trades={} duration_ms={} elapsed_ms={} bh={:?} same_days={:?}",
        end.symbols.requested,
        end.symbols.tested,
        end.trade_count,
        end.duration_ms,
        started.elapsed().as_millis(),
        end.baselines.as_ref().and_then(|b| b.buy_and_hold),
        end.baselines.as_ref().and_then(|b| b.same_days.as_ref()),
    );
}

/// Phase B4 "Done when" 5: measure 1 symbol and 100 symbols with a chart pattern on the marked
/// disposable copy so `MAX_CHART_PATTERN_TARGETS` keeps runs under 30 minutes.
#[test]
#[ignore = "timing on a marked disposable copy; set EOD_BACKTEST_TIMING_COPY"]
fn backtest_b4_chart_pattern_timing_on_marked_copy() {
    let folder =
        PathBuf::from(std::env::var("EOD_BACKTEST_TIMING_COPY").expect("EOD_BACKTEST_TIMING_COPY"));
    assert!(
        folder.join("DISPOSABLE_SCAN_TIMING_COPY").is_file(),
        "not a marked copy: {}",
        folder.display()
    );
    let connection = Connection::open(folder.join("market-data.sqlite3")).unwrap();
    let mut base_val = request(&["RELIANCE"]);
    base_val["entry"] = json!({ "kind": "pattern", "id": "chart_double_bottom" });
    base_val["exit"] = Value::Null;
    base_val["rules"] = json!({ "stopLossPct": 5.0, "targetPct": 10.0, "maxHoldingBars": 20, "costPctPerSide": 0.1, "tradeAmount": 100_000 });

    let mut universe_val = base_val.clone();
    universe_val["targets"] = json!([]);
    universe_val["universe"] = json!({ "exchange": "NSE", "seriesIn": ["EQ"] });
    let universe_req = admitted(universe_val);
    let all_eq = crate::backtester::ipc::resolve_universe_targets(
        &connection,
        universe_req.universe.as_ref().unwrap(),
    )
    .expect("enumerate NSE EQ");
    drop(connection);

    let limits = RunLimits {
        workers: 4,
        kept_trades: MAX_KEPT_TRADES,
    };

    // 1 symbol (RELIANCE, or first available EQ symbol)
    let one_target = all_eq
        .iter()
        .find(|t| t.symbol == "RELIANCE")
        .cloned()
        .unwrap_or_else(|| all_eq[0].clone());
    let mut one_req = admitted(base_val.clone());
    one_req.targets = vec![one_target.clone()];
    let (end1, _) = run_symbols(
        &source(&folder),
        &one_req,
        limits,
        &AtomicBool::new(false),
        |_| {},
    );

    // 100 symbols spread across the EQ list
    let step = (all_eq.len() / 100).max(1);
    let hundred_targets: Vec<ScanTarget> = all_eq.into_iter().step_by(step).take(100).collect();
    let mut hundred_req = admitted(base_val);
    hundred_req.targets = hundred_targets;
    let (end100, _) = run_symbols(
        &source(&folder),
        &hundred_req,
        limits,
        &AtomicBool::new(false),
        |_| {},
    );

    println!(
        "TIMING_B4_PATTERN one_symbol={} one_ms={} one_trades={} hundred_count={} hundred_tested={} hundred_ms={} hundred_trades={}",
        one_target.symbol,
        end1.duration_ms,
        end1.trade_count,
        end100.symbols.requested,
        end100.symbols.tested,
        end100.duration_ms,
        end100.trade_count,
    );
}
