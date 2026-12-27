// Phase B6 "Done when" tests:
// 1. Round-trip save/close/open for daily, list, dividend, and intraday runs.
// 2. Per-database isolation & expectedDatabasePath guard.
// 3. Damaged file & newer-schema file left byte-for-byte untouched with clear messages.
// 4. Mid-save failure rolls back atomically leaving no half run.
// 5. Delete leaves other runs intact; market-data.sqlite3 & price files stay untouched.
// 6. 250,000 made-up trades saves 200,000 and marks saved_trades_cut = true while figures keep all.

use super::*;
use crate::backtester::contract::{
    codes, BaselinesV1, CompareBacktestRunsInputV1, CompareRunRefV1, ExitReasonV1, FiguresV1,
    RawPriceOfV1, SavedSymbolPageRequestV1, SavedTradePageRequestV1, SymbolFilterV1,
    SymbolResultV1, SymbolSortByV1, TargetV1, TradeV1, ADJUSTED_PRICE_LABEL,
    ADJUSTED_WITH_DIVIDENDS_PRICE_LABEL, INTRADAY_PRICE_LABEL,
};
use crate::backtester::intraday::{IntradayBar, IntradaySymbolBars};
use crate::backtester::job::{run_symbols, RunLimits, MAX_KEPT_TRADES};
use crate::backtester::saved_runs::{
    delete_saved_run_in_folder, list_saved_runs_in_folder, open_saved_run_in_folder,
    page_saved_symbols_in_folder, page_saved_trades_in_folder, rename_saved_run_in_folder,
    save_run_to_folder, save_run_to_folder_with_hook, verify_database_path, MAX_SAVED_TRADES,
    SAVED_RUNS_SCHEMA_VERSION,
};
use crate::database::intraday_format::{MICROS_PER_DAY, MICROS_PER_MINUTE};
use crate::database::storage_paths::backtests_runs_path;
use rusqlite::{params, Connection};
use std::sync::atomic::AtomicBool;

fn assert_f64_close(a: f64, b: f64, label: &str) {
    let tol = 1e-12 * a.abs().max(b.abs()).max(1.0);
    assert!(
        (a - b).abs() <= tol,
        "{label}: {a:?} != {b:?} (diff {})",
        (a - b).abs()
    );
}

fn assert_opt_f64_close(a: Option<f64>, b: Option<f64>, label: &str) {
    match (a, b) {
        (Some(x), Some(y)) => assert_f64_close(x, y, label),
        (None, None) => {}
        _ => panic!("{label}: {a:?} != {b:?}"),
    }
}

fn assert_figures_match(a: &FiguresV1, b: &FiguresV1) {
    assert_eq!(a.closed_trades, b.closed_trades);
    assert_eq!(a.open_at_end, b.open_at_end);
    assert_eq!(a.wins, b.wins);
    assert_eq!(a.losses, b.losses);
    assert_eq!(a.unchanged, b.unchanged);
    assert_eq!(a.entries_without_range, b.entries_without_range);
    assert_eq!(a.signals_on_last_bar, b.signals_on_last_bar);
    assert_eq!(a.signals_while_in_position, b.signals_while_in_position);
    assert_eq!(a.exits_that_waited, b.exits_that_waited);
    assert_eq!(a.waited_bars, b.waited_bars);
    assert_f64_close(a.total_profit, b.total_profit, "total_profit");
    assert_opt_f64_close(
        a.average_bars_held,
        b.average_bars_held,
        "average_bars_held",
    );
    assert_opt_f64_close(
        a.bars_in_position_pct,
        b.bars_in_position_pct,
        "bars_in_position_pct",
    );
    assert_eq!(a.note, b.note);
    match (&a.rates, &b.rates) {
        (Some(x), Some(y)) => {
            assert_f64_close(x.win_rate_pct, y.win_rate_pct, "win_rate_pct");
            assert_f64_close(x.win_rate_low_pct, y.win_rate_low_pct, "win_rate_low_pct");
            assert_f64_close(
                x.win_rate_high_pct,
                y.win_rate_high_pct,
                "win_rate_high_pct",
            );
            assert_opt_f64_close(x.average_win_pct, y.average_win_pct, "average_win_pct");
            assert_opt_f64_close(x.average_loss_pct, y.average_loss_pct, "average_loss_pct");
            assert_f64_close(x.expectancy_pct, y.expectancy_pct, "expectancy_pct");
            assert_f64_close(x.largest_fall, y.largest_fall, "largest_fall");
        }
        (None, None) => {}
        _ => panic!("rates mismatch: {:?} != {:?}", a.rates, b.rates),
    }
}

fn assert_baselines_match(a: &Option<BaselinesV1>, b: &Option<BaselinesV1>) {
    match (a, b) {
        (None, None) => {}
        (Some(x), Some(y)) => {
            match (&x.buy_and_hold, &y.buy_and_hold) {
                (Some(xb), Some(yb)) => {
                    assert_eq!(xb.symbol_count, yb.symbol_count);
                    assert_f64_close(xb.average_return_pct, yb.average_return_pct, "bh");
                }
                (None, None) => {}
                _ => panic!("buy_and_hold baseline mismatch"),
            }
            match (&x.same_days, &y.same_days) {
                (Some(xs), Some(ys)) => {
                    assert_eq!(xs.trade_count, ys.trade_count);
                    assert_eq!(xs.symbol_count, ys.symbol_count);
                    assert_eq!(xs.note, ys.note);
                    assert_opt_f64_close(xs.average_return_pct, ys.average_return_pct, "same_days");
                }
                (None, None) => {}
                _ => panic!("same_days baseline mismatch"),
            }
        }
        _ => panic!("baselines mismatch"),
    }
}

fn assert_symbols_match(a: &[SymbolResultV1], b: &[SymbolResultV1]) {
    assert_eq!(a.len(), b.len());
    for (x, y) in a.iter().zip(b.iter()) {
        assert_eq!(x.exchange, y.exchange);
        assert_eq!(x.symbol, y.symbol);
        assert_eq!(x.status, y.status);
        assert_eq!(x.message, y.message);
        assert_eq!(x.price_label, y.price_label);
        assert_eq!(x.built_bars, y.built_bars);
        assert_eq!(x.cut, y.cut);
        assert_eq!(x.stopped_trading, y.stopped_trading);
        assert_eq!(x.first_date, y.first_date);
        assert_eq!(x.last_date, y.last_date);
        assert_eq!(x.test_bars, y.test_bars);
        assert_eq!(x.trade_count, y.trade_count);
        assert_eq!(x.trades_with_dividend, y.trades_with_dividend);
        assert_eq!(x.dividends_unpriced, y.dividends_unpriced);
        match (&x.figures, &y.figures) {
            (Some(xf), Some(yf)) => assert_figures_match(xf, yf),
            (None, None) => {}
            _ => panic!("symbol figures mismatch for {}", x.symbol),
        }
        match (&x.buy_and_hold, &y.buy_and_hold) {
            (Some(xb), Some(yb)) => {
                assert_eq!(xb.entry_date, yb.entry_date);
                assert_eq!(xb.last_date, yb.last_date);
                assert_f64_close(xb.entry_price, yb.entry_price, "bh entry_price");
                assert_f64_close(xb.last_close, yb.last_close, "bh last_close");
                assert_f64_close(xb.return_pct, yb.return_pct, "bh return_pct");
                assert_f64_close(xb.profit, yb.profit, "bh profit");
            }
            (None, None) => {}
            _ => panic!("symbol buy_and_hold mismatch for {}", x.symbol),
        }
    }
}

fn temp_db_folder(prefix: &str) -> tempfile::TempDir {
    let dir = tempfile::Builder::new().prefix(prefix).tempdir().unwrap();
    let conn = Connection::open(dir.path().join("market-data.sqlite3")).unwrap();
    crate::database::prepare_database_connection(&conn).unwrap();
    conn.execute(
        "INSERT INTO instruments (symbol, exchange, series, name, is_active, lifecycle_status)
         VALUES ('INFY', 'NSE', 'EQ', 'Infosys', 1, 'CURRENT')",
        [],
    )
    .unwrap();
    drop(conn);
    dir
}

struct SimpleIntraday(Vec<IntradayBar>);

impl BacktestSource for SimpleIntraday {
    fn database_identity(&self) -> &str {
        "intraday-save-test#1"
    }
    fn bars(
        &self,
        _target: &ScanTarget,
        _basis: PriceBasisV1,
        _up_to: Option<u32>,
        _most: usize,
    ) -> Result<Vec<NativeBar>, String> {
        Err("not daily".to_string())
    }
    fn facts(&self, _target: &ScanTarget) -> Result<SymbolFacts, String> {
        Ok(SymbolFacts::default())
    }
    fn calculated_symbols(&self) -> Vec<ScanTarget> {
        Vec::new()
    }
    fn intraday_bars(
        &self,
        _target: &ScanTarget,
        _time_frame: &str,
        _to_date: Option<u32>,
        _square_off_minute: u32,
        _cancel: &AtomicBool,
    ) -> Result<Option<IntradaySymbolBars>, (crate::backtester::contract::SymbolStatusV1, String)>
    {
        Ok(Some(IntradaySymbolBars {
            bars: self.0.clone(),
            cut: false,
            price_change_dates: Vec::new(),
            market_utc_offset_minutes: 330,
        }))
    }
}

/// Done when #1 & #5: round-trip for daily, list, dividend, and intraday runs; rename & delete;
/// `market-data.sqlite3` unchanged; newer-prices detection when main DB advances.
#[test]
fn b6_save_open_rename_delete_round_trip_all_run_types_and_main_db_untouched() {
    let dir = temp_db_folder("backtester_b6_rt_");
    let main_db_path = dir.path().join("market-data.sqlite3");
    let main_db_before = std::fs::read(&main_db_path).unwrap();
    let runs_path = backtests_runs_path(dir.path()).unwrap();

    // Listing before any save creates NO file!
    assert!(!runs_path.exists());
    assert!(list_saved_runs_in_folder(dir.path()).unwrap().is_empty());
    assert!(!runs_path.exists());

    let limits = RunLimits {
        workers: 2,
        kept_trades: MAX_KEPT_TRADES,
    };

    // 1) Daily run
    let daily_bars = walk(250, 11);
    let daily_src = MadeUp::with(&[("INFY", daily_bars.clone())]);
    let daily_req = admitted(request(&["INFY"]));
    let (daily_complete, daily_kept) = run_symbols(
        &daily_src,
        &daily_req,
        limits,
        &AtomicBool::new(false),
        |_| {},
    );
    let daily_saved =
        save_run_to_folder(dir.path(), &daily_kept, "Daily EMA", None, "NSE:INFY").unwrap();
    assert!(runs_path.is_file());
    assert_eq!(daily_saved.price_label, ADJUSTED_PRICE_LABEL);

    // 2) List run (3 symbols)
    let list_src = MadeUp::with(&[
        ("INFY", walk(200, 1)),
        ("TCS", walk(200, 2)),
        ("WIPRO", walk(200, 3)),
    ]);
    let list_req = admitted(request(&["INFY", "TCS", "WIPRO"]));
    let (list_complete, list_kept) = run_symbols(
        &list_src,
        &list_req,
        limits,
        &AtomicBool::new(false),
        |_| {},
    );
    let list_saved = save_run_to_folder(
        dir.path(),
        &list_kept,
        "Watchlist 3",
        Some("Core IT"),
        "watchlists (Core)",
    )
    .unwrap();

    // 3) Dividend run
    let mut div_src = MadeUp::with(&[("INFY", daily_bars.clone())]);
    div_src.dividend_facts.insert(
        "INFY".to_string(),
        daily_bars
            .iter()
            .step_by(20)
            .map(|b| DividendFact {
                date: b.date,
                cash_amount: Some(4.0),
            })
            .collect(),
    );
    let mut div_req_val = request(&["INFY"]);
    div_req_val["rules"]["includeDividends"] = json!(true);
    let div_req = admitted(div_req_val);
    let (div_complete, div_kept) =
        run_symbols(&div_src, &div_req, limits, &AtomicBool::new(false), |_| {});
    let div_saved = save_run_to_folder(dir.path(), &div_kept, "Div Run", None, "NSE:INFY").unwrap();
    assert_eq!(div_saved.price_label, ADJUSTED_WITH_DIVIDENDS_PRICE_LABEL);

    // 4) Intraday run
    let sq = 915_u32;
    let base_midnight = 20_458_i64 * MICROS_PER_DAY - 330 * MICROS_PER_MINUTE;
    let intra_bars: Vec<IntradayBar> = [
        (555, 560, 100.0, 107.0, 99.0, 106.0),
        (560, 565, 100.0, 102.0, 98.0, 101.0),
        (910, 915, 102.0, 104.0, 101.0, 103.0),
        (915, 920, 104.0, 105.0, 103.0, 104.0),
    ]
    .into_iter()
    .map(|(s, e, o, h, l, c)| IntradayBar {
        bar: bar(20260105, o, h, l, c),
        start_us: base_midnight + i64::from(s) * MICROS_PER_MINUTE,
        end_us: base_midnight + i64::from(e) * MICROS_PER_MINUTE,
        trading_day: 20260105,
        at_or_after_square_off: e >= sq,
    })
    .collect();
    let mut intra_req_val = request(&["INFY"]);
    intra_req_val["timeFrame"] = json!("5m");
    intra_req_val["squareOffMinute"] = json!(sq);
    intra_req_val["entry"] = expression(compare("gt", price("close"), number(105.0)));
    intra_req_val["exit"] = Value::Null;
    let intra_req = admitted(intra_req_val);
    let (intra_complete, intra_kept) = run_symbols(
        &SimpleIntraday(intra_bars),
        &intra_req,
        limits,
        &AtomicBool::new(false),
        |_| {},
    );
    let intra_saved =
        save_run_to_folder(dir.path(), &intra_kept, "5m Intraday", None, "NSE:INFY").unwrap();
    assert_eq!(intra_saved.price_label, INTRADAY_PRICE_LABEL);

    // Cancelled run cannot be saved!
    let mut cancelled_kept = daily_kept.clone();
    cancelled_kept.cancelled = true;
    let cancel_err =
        save_run_to_folder(dir.path(), &cancelled_kept, "Bad", None, "NSE:INFY").unwrap_err();
    assert_eq!(cancel_err.code, codes::REFUSED);

    // Verify all 4 open back identically (figures, symbols, trades, labels, requests).
    for (saved_id, orig_complete, orig_kept) in [
        (&daily_saved.id, &daily_complete, &daily_kept),
        (&list_saved.id, &list_complete, &list_kept),
        (&div_saved.id, &div_complete, &div_kept),
        (&intra_saved.id, &intra_complete, &intra_kept),
    ] {
        let opened = open_saved_run_in_folder(dir.path(), saved_id).unwrap();
        assert_figures_match(&opened.complete.figures, &orig_complete.figures);
        assert_eq!(opened.complete.price_label, orig_complete.price_label);
        assert_baselines_match(&opened.complete.baselines, &orig_complete.baselines);
        assert_eq!(opened.complete.time_frame, orig_complete.time_frame);
        assert_eq!(opened.request, orig_kept.request);

        let syms = page_saved_symbols_in_folder(
            dir.path(),
            &SavedSymbolPageRequestV1 {
                expected_database_path: dir.path().display().to_string(),
                saved_run_id: saved_id.clone(),
                filter: Some(SymbolFilterV1::All),
                sort_by: Some(SymbolSortByV1::ListOrder),
                direction: None,
                offset: 0,
                limit: 200,
            },
        )
        .unwrap();
        assert_symbols_match(&syms.symbols, &orig_kept.symbol_results());

        let trades = page_saved_trades_in_folder(
            dir.path(),
            &SavedTradePageRequestV1 {
                expected_database_path: dir.path().display().to_string(),
                saved_run_id: saved_id.clone(),
                target: None,
                filter: None,
                sort_by: None,
                direction: None,
                offset: 0,
                limit: 1_000,
            },
        )
        .unwrap();
        assert_eq!(trades.total, orig_complete.kept_trades);
        assert_eq!(trades.price_label, orig_complete.price_label);
        if orig_complete.time_frame.is_some() {
            assert!(trades.trades[0].trade.entry_time_us.is_some());
        }
    }

    // Target-filtered trade paging on the list run works cleanly.
    let tcs_trades = page_saved_trades_in_folder(
        dir.path(),
        &SavedTradePageRequestV1 {
            expected_database_path: dir.path().display().to_string(),
            saved_run_id: list_saved.id.clone(),
            target: Some(TargetV1 {
                exchange: "NSE".to_string(),
                symbol: "TCS".to_string(),
            }),
            filter: None,
            sort_by: None,
            direction: None,
            offset: 0,
            limit: 1_000,
        },
    )
    .unwrap();
    assert!(tcs_trades.trades.iter().all(|t| t.symbol == "TCS"));

    // Rename & Delete one run leaves the other 3 intact.
    let renamed = rename_saved_run_in_folder(dir.path(), &daily_saved.id, "Daily Renamed").unwrap();
    assert_eq!(renamed.name, "Daily Renamed");
    let deleted = delete_saved_run_in_folder(dir.path(), &div_saved.id).unwrap();
    assert!(deleted.deleted);
    let remaining = list_saved_runs_in_folder(dir.path()).unwrap();
    assert_eq!(remaining.len(), 3);
    assert!(remaining.iter().any(|r| r.name == "Daily Renamed"));
    assert!(!remaining.iter().any(|r| r.id == div_saved.id));

    // Main database file is byte-for-byte untouched by every backtest & saved-run command!
    assert_eq!(std::fs::read(&main_db_path).unwrap(), main_db_before);

    // If the main database later gets a newer price date, opening reports `database_has_newer_prices = true`.
    let conn = Connection::open(&main_db_path).unwrap();
    conn.execute(
        "INSERT INTO eod_prices (symbol, exchange, date, open, high, low, close, volume)
         VALUES ('INFY', 'NSE', '2029-12-31', 100, 101, 99, 100, 1000)",
        params![],
    )
    .unwrap();
    drop(conn);
    let reopened = open_saved_run_in_folder(dir.path(), &daily_saved.id).unwrap();
    assert!(reopened.database_has_newer_prices);
    assert_eq!(reopened.database_latest_price_date, Some(20291231));
}

/// Done when #2: a second database has its own saved runs, and `verify_database_path` refuses mismatches.
#[test]
fn b6_second_database_has_isolated_saved_runs() {
    let db1 = temp_db_folder("backtester_b6_db1_");
    let db2 = temp_db_folder("backtester_b6_db2_");
    let src = MadeUp::with(&[("INFY", walk(120, 5))]);
    let req = admitted(request(&["INFY"]));
    let (_, kept) = run_symbols(
        &src,
        &req,
        RunLimits {
            workers: 1,
            kept_trades: MAX_KEPT_TRADES,
        },
        &AtomicBool::new(false),
        |_| {},
    );

    save_run_to_folder(db1.path(), &kept, "Only in DB1", None, "NSE:INFY").unwrap();
    assert_eq!(list_saved_runs_in_folder(db1.path()).unwrap().len(), 1);
    assert_eq!(list_saved_runs_in_folder(db2.path()).unwrap().len(), 0);
    assert!(verify_database_path(db1.path(), &db1.path().display().to_string()).is_ok());
    let mismatch = verify_database_path(db1.path(), &db2.path().display().to_string()).unwrap_err();
    assert_eq!(mismatch.code, codes::DATABASE_CHANGED);
}

/// Done when #3: a damaged file AND a newer-schema file are left byte-for-byte identical across
/// every command (list, open, save, rename, delete), with clear error messages.
#[test]
fn b6_damaged_and_newer_files_are_left_byte_for_byte_untouched() {
    let src = MadeUp::with(&[("INFY", walk(120, 9))]);
    let req = admitted(request(&["INFY"]));
    let (_, kept) = run_symbols(
        &src,
        &req,
        RunLimits {
            workers: 1,
            kept_trades: MAX_KEPT_TRADES,
        },
        &AtomicBool::new(false),
        |_| {},
    );

    // Case A: damaged file (not valid SQLite).
    let dir_dmg = temp_db_folder("backtester_b6_dmg_");
    let dmg_path = backtests_runs_path(dir_dmg.path()).unwrap();
    std::fs::create_dir_all(dmg_path.parent().unwrap()).unwrap();
    let garbage = b"THIS IS CORRUPT NOT SQLITE DATA 1234567890".to_vec();
    std::fs::write(&dmg_path, &garbage).unwrap();

    assert_eq!(
        list_saved_runs_in_folder(dir_dmg.path()).unwrap_err().code,
        codes::SAVED_RUNS_DAMAGED
    );
    assert_eq!(
        open_saved_run_in_folder(dir_dmg.path(), "any")
            .unwrap_err()
            .code,
        codes::SAVED_RUNS_DAMAGED
    );
    assert_eq!(
        save_run_to_folder(dir_dmg.path(), &kept, "Try Save", None, "NSE:INFY")
            .unwrap_err()
            .code,
        codes::SAVED_RUNS_DAMAGED
    );
    assert_eq!(
        rename_saved_run_in_folder(dir_dmg.path(), "any", "New")
            .unwrap_err()
            .code,
        codes::SAVED_RUNS_DAMAGED
    );
    assert_eq!(
        delete_saved_run_in_folder(dir_dmg.path(), "any")
            .unwrap_err()
            .code,
        codes::SAVED_RUNS_DAMAGED
    );
    assert_eq!(std::fs::read(&dmg_path).unwrap(), garbage);

    // Case B: valid SQLite schema from a newer version (`schema_version = SAVED_RUNS_SCHEMA_VERSION + 1`).
    let dir_new = temp_db_folder("backtester_b6_new_");
    save_run_to_folder(dir_new.path(), &kept, "Seed", None, "NSE:INFY").unwrap();
    let new_path = backtests_runs_path(dir_new.path()).unwrap();
    {
        let conn = Connection::open(&new_path).unwrap();
        conn.execute(
            "UPDATE meta SET value = ?1 WHERE key = 'schema_version'",
            params![(SAVED_RUNS_SCHEMA_VERSION + 1).to_string()],
        )
        .unwrap();
    }
    let before_newer = std::fs::read(&new_path).unwrap();

    assert_eq!(
        list_saved_runs_in_folder(dir_new.path()).unwrap_err().code,
        codes::SAVED_RUNS_NEWER
    );
    assert_eq!(
        open_saved_run_in_folder(dir_new.path(), "any")
            .unwrap_err()
            .code,
        codes::SAVED_RUNS_NEWER
    );
    assert_eq!(
        save_run_to_folder(dir_new.path(), &kept, "Try Save", None, "NSE:INFY")
            .unwrap_err()
            .code,
        codes::SAVED_RUNS_NEWER
    );
    assert_eq!(
        rename_saved_run_in_folder(dir_new.path(), "any", "New")
            .unwrap_err()
            .code,
        codes::SAVED_RUNS_NEWER
    );
    assert_eq!(
        delete_saved_run_in_folder(dir_new.path(), "any")
            .unwrap_err()
            .code,
        codes::SAVED_RUNS_NEWER
    );
    assert_eq!(std::fs::read(&new_path).unwrap(), before_newer);
}

/// Done when #4: a failure in the middle of a save rolls back the transaction leaving NO half run.
#[test]
fn b6_mid_save_failure_leaves_no_half_run() {
    let dir = temp_db_folder("backtester_b6_rb_");
    let src = MadeUp::with(&[("INFY", walk(120, 3))]);
    let req = admitted(request(&["INFY"]));
    let (_, kept) = run_symbols(
        &src,
        &req,
        RunLimits {
            workers: 1,
            kept_trades: MAX_KEPT_TRADES,
        },
        &AtomicBool::new(false),
        |_| {},
    );

    let err = save_run_to_folder_with_hook(
        dir.path(),
        &kept,
        "Will Fail Mid-Save",
        None,
        "NSE:INFY",
        MAX_SAVED_TRADES,
        |_| Err("simulated failure after symbols insert".to_string()),
    )
    .unwrap_err();
    assert!(err.message.contains("simulated failure"));

    // No half run in `runs`, `run_symbols`, or `run_trades`!
    assert!(list_saved_runs_in_folder(dir.path()).unwrap().is_empty());
    let conn = Connection::open(backtests_runs_path(dir.path()).unwrap()).unwrap();
    let counts: (i64, i64, i64) = (
        conn.query_row("SELECT COUNT(*) FROM runs", [], |r| r.get(0))
            .unwrap(),
        conn.query_row("SELECT COUNT(*) FROM run_symbols", [], |r| r.get(0))
            .unwrap(),
        conn.query_row("SELECT COUNT(*) FROM run_trades", [], |r| r.get(0))
            .unwrap(),
    );
    assert_eq!(counts, (0, 0, 0));
}

/// Done when #6: a run with 250,000 made-up trades saves exactly 200,000 (`MAX_SAVED_TRADES`)
/// and sets `saved_trades_cut = true`, while `trade_count` and figures keep all 250,000.
#[test]
fn b6_run_of_250000_trades_saves_200000_and_marks_cut() {
    let dir = temp_db_folder("backtester_b6_250k_");
    let src = MadeUp::with(&[("INFY", walk(60, 1))]);
    let req = admitted(request(&["INFY"]));
    let (_, mut kept) = run_symbols(
        &src,
        &req,
        RunLimits {
            workers: 1,
            kept_trades: MAX_KEPT_TRADES,
        },
        &AtomicBool::new(false),
        |_| {},
    );

    let sample_trade = TradeV1 {
        signal_date: 20200101,
        entry_date: 20200102,
        entry_price: 100.0,
        entry_raw_price: Some(100.0),
        exit_signal_date: Some(20200103),
        exit_date: 20200104,
        exit_price: 101.0,
        exit_raw_price: Some(101.0),
        exit_raw_price_of: RawPriceOfV1::Open,
        reason: ExitReasonV1::Signal,
        side: Default::default(),
        bars_held: 2,
        waited_bars: 0,
        return_pct: Some(1.0),
        profit: Some(1_000.0),
        dividend_cash: None,
        dividend_during_trade: false,
        signal_time_us: None,
        entry_time_us: None,
        exit_time_us: None,
        mae_pct: Some(-0.5),
        mfe_pct: Some(2.0),
    };
    kept.symbols.clear();
    kept.symbols.push(crate::backtester::job::KeptSymbol {
        target: TargetV1 {
            exchange: "NSE".to_string(),
            symbol: "INFY".to_string(),
        },
        built_bars: false,
        trades: vec![sample_trade; 250_000],
    });
    kept.complete.trade_count = 250_000;
    kept.complete.kept_trades = 250_000;
    kept.complete.trades_cut = false;
    kept.complete.figures.closed_trades = 250_000;

    let saved = save_run_to_folder(dir.path(), &kept, "Huge 250k", None, "NSE:INFY").unwrap();
    assert_eq!(saved.trade_count, 250_000);
    assert_eq!(saved.saved_trades_count, MAX_SAVED_TRADES);
    assert_eq!(saved.saved_trades_count, 200_000);
    assert!(saved.saved_trades_cut);

    let opened = open_saved_run_in_folder(dir.path(), &saved.id).unwrap();
    assert_eq!(opened.complete.trade_count, 250_000);
    assert_eq!(opened.complete.figures.closed_trades, 250_000);
    assert_eq!(opened.complete.kept_trades, 200_000);
    assert!(opened.complete.trades_cut);

    let last_page = page_saved_trades_in_folder(
        dir.path(),
        &SavedTradePageRequestV1 {
            expected_database_path: dir.path().display().to_string(),
            saved_run_id: saved.id,
            target: None,
            filter: None,
            sort_by: None,
            direction: None,
            offset: 199_990,
            limit: 50,
        },
    )
    .unwrap();
    assert_eq!(last_page.total, 200_000);
    assert_eq!(last_page.trades.len(), 10);
    assert!(last_page.trades_cut);
}

#[test]
fn v1_analytics_match_live_and_open_legacy_saved_run_without_mae_mfe() {
    use crate::backtester::saved_runs::get_saved_analytics_in_folder;

    let dir = tempfile::tempdir().unwrap();
    let source = MadeUp::with(&[("INFY", walk(400, 21))]);
    let req = admitted(request(&["INFY"]));
    let (_, kept) = run_symbols(
        &source,
        &req,
        RunLimits {
            workers: 1,
            kept_trades: MAX_KEPT_TRADES,
        },
        &AtomicBool::new(false),
        |_| {},
    );
    let saved = save_run_to_folder(dir.path(), &kept, "V1 Analytics", None, "NSE:INFY").unwrap();
    let live_analytics = kept.analytics();
    let saved_analytics = get_saved_analytics_in_folder(dir.path(), &saved.id).unwrap();
    assert_eq!(
        live_analytics.equity_curve.len(),
        saved_analytics.equity_curve.len()
    );
    for (a, b) in live_analytics
        .equity_curve
        .iter()
        .zip(&saved_analytics.equity_curve)
    {
        assert_eq!((a.date, a.time_us), (b.date, b.time_us));
        assert_f64_close(a.value, b.value, "equity_curve.value");
    }
    assert_eq!(
        live_analytics.drawdown_curve.len(),
        saved_analytics.drawdown_curve.len()
    );
    for (a, b) in live_analytics
        .drawdown_curve
        .iter()
        .zip(&saved_analytics.drawdown_curve)
    {
        assert_eq!((a.date, a.time_us), (b.date, b.time_us));
        assert_f64_close(a.value, b.value, "drawdown_curve.value");
    }
    assert_eq!(
        live_analytics.monthly_returns.len(),
        saved_analytics.monthly_returns.len()
    );
    for (a, b) in live_analytics
        .monthly_returns
        .iter()
        .zip(&saved_analytics.monthly_returns)
    {
        assert_eq!(
            (a.year, a.month, a.trade_count),
            (b.year, b.month, b.trade_count)
        );
        assert_f64_close(a.total_profit, b.total_profit, "monthly.total_profit");
        assert_f64_close(a.avg_return_pct, b.avg_return_pct, "monthly.avg_return_pct");
    }
    assert_eq!(
        live_analytics.return_histogram,
        saved_analytics.return_histogram
    );
    assert_eq!(
        live_analytics.mae_mfe_points.len(),
        saved_analytics.mae_mfe_points.len()
    );
    for (a, b) in live_analytics
        .mae_mfe_points
        .iter()
        .zip(&saved_analytics.mae_mfe_points)
    {
        assert_eq!(
            (&a.exchange, &a.symbol, a.entry_date, a.exit_date, a.is_win),
            (&b.exchange, &b.symbol, b.entry_date, b.exit_date, b.is_win)
        );
        assert_f64_close(a.mae_pct, b.mae_pct, "mae_pct");
        assert_f64_close(a.mfe_pct, b.mfe_pct, "mfe_pct");
        assert_f64_close(a.return_pct, b.return_pct, "return_pct");
    }
    assert_eq!(
        live_analytics.mae_mfe_total_count,
        saved_analytics.mae_mfe_total_count
    );

    // Strip V1 optional fields to simulate a legacy B6 schema_version = 1 saved run.
    let db_path = backtests_runs_path(dir.path()).unwrap();
    let conn = Connection::open(&db_path).unwrap();
    let (complete_json,): (String,) = conn
        .query_row(
            "SELECT complete_json FROM runs WHERE id = ?1",
            params![saved.id],
            |row| Ok((row.get(0)?,)),
        )
        .unwrap();
    let mut complete_val: serde_json::Value = serde_json::from_str(&complete_json).unwrap();
    complete_val["figures"]
        .as_object_mut()
        .unwrap()
        .remove("exitBreakdown");
    if let Some(rates) = complete_val["figures"]["rates"].as_object_mut() {
        for key in [
            "profitFactor",
            "payoffRatio",
            "medianReturnPct",
            "maxWinStreak",
            "maxLossStreak",
            "sqn",
            "averageMaePct",
            "averageMfePct",
        ] {
            rates.remove(key);
        }
    }
    conn.execute(
        "UPDATE runs SET complete_json = ?1 WHERE id = ?2",
        params![serde_json::to_string(&complete_val).unwrap(), saved.id],
    )
    .unwrap();
    let mut stmt = conn
        .prepare("SELECT place, trade_json FROM run_trades WHERE run_id = ?1")
        .unwrap();
    let rows: Vec<(i64, String)> = stmt
        .query_map(params![saved.id], |row| Ok((row.get(0)?, row.get(1)?)))
        .unwrap()
        .collect::<Result<Vec<_>, _>>()
        .unwrap();
    drop(stmt);
    for (place, json) in rows {
        let mut trade_val: serde_json::Value = serde_json::from_str(&json).unwrap();
        let obj = trade_val.as_object_mut().unwrap();
        obj.remove("maePct");
        obj.remove("mfePct");
        conn.execute(
            "UPDATE run_trades SET trade_json = ?1 WHERE run_id = ?2 AND place = ?3",
            params![serde_json::to_string(&trade_val).unwrap(), saved.id, place],
        )
        .unwrap();
    }
    drop(conn);

    let opened = open_saved_run_in_folder(dir.path(), &saved.id).unwrap();
    assert!(opened.complete.figures.exit_breakdown.is_empty());
    let legacy_analytics = get_saved_analytics_in_folder(dir.path(), &saved.id).unwrap();
    assert_eq!(legacy_analytics.closed_trades, live_analytics.closed_trades);
    assert_eq!(legacy_analytics.equity_curve, live_analytics.equity_curve);
    assert!(legacy_analytics.mae_mfe_points.is_empty());
    assert_eq!(legacy_analytics.mae_mfe_total_count, 0);
}

#[test]
fn v2_saved_trade_filter_sort_parity_and_ab_comparison_warnings_and_readonly() {
    use crate::backtester::contract::{
        SortDirectionV1, TradeFilterV1, TradePageRequestV1, TradeSortByV1,
    };
    use crate::backtester::saved_runs::compare_saved_runs_in_folder;

    let dir = tempfile::tempdir().unwrap();
    let source = MadeUp::with(&[("INFY", walk(450, 29)), ("TCS", walk(450, 31))]);
    let req_a = admitted(request(&["INFY"]));
    let (_, kept_a) = run_symbols(
        &source,
        &req_a,
        RunLimits {
            workers: 1,
            kept_trades: MAX_KEPT_TRADES,
        },
        &AtomicBool::new(false),
        |_| {},
    );
    let mut req_b_val = request(&["INFY", "TCS"]);
    req_b_val["rules"]["includeDividends"] = json!(true);
    req_b_val["fromDate"] = json!(20200601);
    let req_b = admitted(req_b_val);
    let (_, kept_b) = run_symbols(
        &source,
        &req_b,
        RunLimits {
            workers: 1,
            kept_trades: MAX_KEPT_TRADES,
        },
        &AtomicBool::new(false),
        |_| {},
    );

    let saved_a = save_run_to_folder(dir.path(), &kept_a, "Run A", None, "NSE:INFY").unwrap();
    let saved_b =
        save_run_to_folder(dir.path(), &kept_b, "Run B", None, "NSE:INFY, NSE:TCS").unwrap();

    // Parity between live KeptRun filter_and_page_trades and saved run for Losses + MaePct Asc.
    let saved_page = page_saved_trades_in_folder(
        dir.path(),
        &SavedTradePageRequestV1 {
            expected_database_path: dir.path().display().to_string(),
            saved_run_id: saved_a.id.clone(),
            target: None,
            filter: Some(TradeFilterV1::Losses),
            sort_by: Some(TradeSortByV1::MaePct),
            direction: Some(SortDirectionV1::Asc),
            offset: 0,
            limit: 50,
        },
    )
    .unwrap();
    let live_req = TradePageRequestV1 {
        run_id: kept_a.run_id.clone(),
        target: None,
        filter: Some(TradeFilterV1::Losses),
        sort_by: Some(TradeSortByV1::MaePct),
        direction: Some(SortDirectionV1::Asc),
        offset: 0,
        limit: 50,
    };
    let live_page = kept_a.page_trades(&live_req);
    assert_eq!(saved_page.total, live_page.total);
    assert_eq!(saved_page.trades.len(), live_page.trades.len());
    for (s, l) in saved_page.trades.iter().zip(&live_page.trades) {
        assert_eq!(
            (
                &s.exchange,
                &s.symbol,
                s.trade.entry_date,
                s.trade.exit_date,
                s.trade.reason
            ),
            (
                &l.exchange,
                &l.symbol,
                l.trade.entry_date,
                l.trade.exit_date,
                l.trade.reason
            )
        );
        assert_f64_close(
            s.trade.mae_pct.unwrap_or(0.0),
            l.trade.mae_pct.unwrap_or(0.0),
            "mae_pct parity",
        );
    }
    assert!(saved_page
        .trades
        .windows(2)
        .all(|w| w[0].trade.mae_pct.unwrap_or(0.0) <= w[1].trade.mae_pct.unwrap_or(0.0)));

    // Record file bytes before read-only A/B compare.
    let runs_db = backtests_runs_path(dir.path()).unwrap();
    let before_bytes = std::fs::read(&runs_db).unwrap();
    let cmp = compare_saved_runs_in_folder(dir.path(), &saved_a.id, &saved_b.id).unwrap();
    let after_bytes = std::fs::read(&runs_db).unwrap();
    assert_eq!(
        before_bytes, after_bytes,
        "compare must leave backtest_runs.sqlite untouched"
    );
    assert_eq!(
        cmp.deltas.closed_trades_delta,
        kept_b.complete.figures.closed_trades as i64 - kept_a.complete.figures.closed_trades as i64
    );
    assert_f64_close(
        cmp.deltas.total_profit_delta,
        kept_b.complete.figures.total_profit - kept_a.complete.figures.total_profit,
        "total_profit_delta",
    );
    assert!(cmp
        .compatibility_warnings
        .iter()
        .any(|w| w.contains("Different symbol scopes")));
    assert!(cmp
        .compatibility_warnings
        .iter()
        .any(|w| w.contains("Different date ranges")));
    assert!(cmp
        .compatibility_warnings
        .iter()
        .any(|w| w.contains("Different dividend settings")));
}

#[test]
fn v2_compare_runs_input_deserializes_camel_case_saved_and_current_refs() {
    let camel = r#"{
        "expectedDatabasePath": "E:\\db",
        "runA": { "kind": "saved", "savedRunId": "saved-1" },
        "runB": { "kind": "current", "runId": "run-2" }
    }"#;
    let parsed: CompareBacktestRunsInputV1 = serde_json::from_str(camel).unwrap();
    assert_eq!(parsed.expected_database_path, r"E:\db");
    assert_eq!(
        parsed.run_a,
        CompareRunRefV1::Saved {
            saved_run_id: "saved-1".into(),
        }
    );
    assert_eq!(
        parsed.run_b,
        CompareRunRefV1::Current {
            run_id: "run-2".into(),
        }
    );

    let snake_saved = r#"{
        "expectedDatabasePath": "E:\\db",
        "runA": { "kind": "saved", "saved_run_id": "saved-1" },
        "runB": { "kind": "saved", "saved_run_id": "saved-2" }
    }"#;
    assert!(serde_json::from_str::<CompareBacktestRunsInputV1>(snake_saved).is_err());

    let snake_current = r#"{
        "expectedDatabasePath": "E:\\db",
        "runA": { "kind": "current", "run_id": "run-1" },
        "runB": { "kind": "current", "run_id": "run-2" }
    }"#;
    assert!(serde_json::from_str::<CompareBacktestRunsInputV1>(snake_current).is_err());
}

#[test]
fn v4_saved_run_preserves_itemized_cost_snapshot_and_trade_size_stays_208() {
    assert_eq!(std::mem::size_of::<TradeV1>(), 208);
    let dir = temp_db_folder("backtester_v4_cost_snap_");
    let src = MadeUp::with(&[("INFY", walk(120, 9))]);
    let mut req_val = request(&["INFY"]);
    req_val["rules"]["costModel"] = json!({
        "kind": "itemized",
        "brokeragePct": 0.0,
        "brokerageFlatPerOrder": 0.0,
        "sttBuyPct": 0.1,
        "sttSellPct": 0.1,
        "exchangeTxnPct": 0.00297,
        "sebiPct": 0.0001,
        "stampBuyPct": 0.015,
        "gstPct": 18.0,
        "dpChargePerSell": 15.93,
        "slippagePctPerSide": 0.05
    });
    let req = admitted(req_val);
    let (_, kept) = run_symbols(
        &src,
        &req,
        RunLimits {
            workers: 1,
            kept_trades: MAX_KEPT_TRADES,
        },
        &AtomicBool::new(false),
        |_| {},
    );
    assert!(kept.complete.total_charges_paid.is_some());
    assert!(kept.complete.total_slippage_cost.is_some());
    let saved = save_run_to_folder(dir.path(), &kept, "CNC Snapshot", None, "NSE:INFY").unwrap();
    let opened = open_saved_run_in_folder(dir.path(), &saved.id).unwrap();
    assert_eq!(
        opened.request.rules.cost_model,
        req.original_request.rules.cost_model
    );
    assert_eq!(
        opened.complete.total_charges_paid,
        kept.complete.total_charges_paid
    );
    assert_eq!(
        opened.complete.total_slippage_cost,
        kept.complete.total_slippage_cost
    );
}
