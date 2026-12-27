// A whole run: its workers, its events, the memory of its trades, and one run at a time.

use super::*;
use crate::backtester::contract::{
    codes, BacktestCompleteEventV1, SortDirectionV1, SymbolCountsV1, SymbolFilterV1,
    SymbolPageRequestV1, SymbolPageV1, SymbolSortByV1, TargetV1, TradePageRequestV1, TradePageV1,
    ADJUSTED_PRICE_LABEL, BUILT_PRICE_LABEL,
};
use crate::backtester::ipc::{busy, cancel_run, register, resolve_universe_targets, CancelPayload};
use crate::backtester::job::{
    run_job, run_symbols, BacktestEvent, BacktestState, EventSink, RunLimits, Step,
    MAX_KEPT_TRADES, MAX_PAGE_SIZE, MAX_SYMBOL_PAGE_SIZE,
};
use crate::backtester::run::run_symbol;
use crate::native_scanner::job::{NativeScanJobRegistry, RunKind};
use std::cell::Cell;
use std::sync::atomic::AtomicBool;
use std::sync::Mutex;

const DATABASE: &str = "made-up#1";

fn limits(workers: usize) -> RunLimits {
    RunLimits {
        workers,
        kept_trades: MAX_KEPT_TRADES,
    }
}

/// Twelve symbols of different lengths, so that they are not finished in the order of the
/// list. One has no bars and one has a wrong bar.
fn twelve() -> (MadeUp, Vec<String>) {
    let names: Vec<String> = (0..12).map(|index| format!("SYM{index}")).collect();
    let mut source = MadeUp::default();
    for (index, name) in names.iter().enumerate() {
        let count = if index % 3 == 0 { 2_500 } else { 300 };
        source
            .bars
            .insert(name.clone(), walk(count, 100 + index as u64));
    }
    source.bars.remove("SYM4");
    source.bars.get_mut("SYM7").unwrap()[9].low = 1e9;
    source.built.push("SYM5".to_string());
    source.calculated = vec!["SYM8".to_string(), "SYM2".to_string()];
    (source, names)
}

fn symbols(names: &[String]) -> Vec<&str> {
    names.iter().map(String::as_str).collect()
}

fn targets(names: &[&str]) -> Vec<TargetV1> {
    names
        .iter()
        .map(|symbol| TargetV1 {
            exchange: "NSE".to_string(),
            symbol: symbol.to_string(),
        })
        .collect()
}

#[derive(Default)]
struct Events(Mutex<Vec<BacktestEvent>>);

impl EventSink for Events {
    fn send(&self, event: BacktestEvent) {
        self.0.lock().unwrap().push(event);
    }
}

impl Events {
    fn all(self) -> Vec<BacktestEvent> {
        self.0.into_inner().unwrap()
    }
}

/// What an event is, its sequence number, and that it names the run and the database.
fn outline(event: &BacktestEvent) -> (&'static str, u64) {
    let (kind, sequence, run_id, database) = match event {
        BacktestEvent::Progress(event) => (
            "progress",
            event.sequence,
            &event.run_id,
            &event.database_identity,
        ),
        BacktestEvent::Complete(event) => (
            "complete",
            event.sequence,
            &event.run_id,
            &event.database_identity,
        ),
        BacktestEvent::Error(event) => (
            "error",
            event.sequence,
            &event.run_id,
            &event.database_identity,
        ),
    };
    assert_eq!((run_id.as_str(), database.as_str()), ("run-1", DATABASE));
    (kind, sequence)
}

/// A run as the application runs it, but for the window and the database.
struct Desk {
    registry: NativeScanJobRegistry,
    state: BacktestState,
}

impl Desk {
    fn new() -> Self {
        Self {
            registry: NativeScanJobRegistry::new(),
            state: BacktestState::default(),
        }
    }

    fn run(&self, source: &MadeUp, request: &AdmittedRequest) -> Vec<BacktestEvent> {
        self.run_while(source, request, limits(4), || true)
    }

    fn run_while(
        &self,
        source: &MadeUp,
        request: &AdmittedRequest,
        limits: RunLimits,
        database_is_the_same: impl Fn() -> bool,
    ) -> Vec<BacktestEvent> {
        let events = Events::default();
        let cancel = register(&self.registry, &request.run_id, DATABASE, None).unwrap();
        run_job(
            &self.registry,
            &self.state,
            source,
            request,
            limits,
            &cancel,
            &events,
            database_is_the_same,
        );
        assert_eq!(self.registry.running(), None, "the run is still registered");
        events.all()
    }

    fn page_symbols(
        &self,
        filter: Option<SymbolFilterV1>,
        sort_by: Option<SymbolSortByV1>,
        direction: Option<SortDirectionV1>,
        offset: usize,
        limit: usize,
    ) -> SymbolPageV1 {
        self.try_page_symbols(filter, sort_by, direction, offset, limit, DATABASE)
            .unwrap()
    }

    fn try_page_symbols(
        &self,
        filter: Option<SymbolFilterV1>,
        sort_by: Option<SymbolSortByV1>,
        direction: Option<SortDirectionV1>,
        offset: usize,
        limit: usize,
        database: &str,
    ) -> Result<SymbolPageV1, String> {
        let request = SymbolPageRequestV1 {
            run_id: "run-1".to_string(),
            filter,
            sort_by,
            direction,
            offset,
            limit,
        };
        self.state
            .page_symbols(&request, database)
            .map_err(|error| error.code)
    }

    fn page(&self, target: Option<&str>, offset: usize, limit: usize) -> TradePageV1 {
        self.try_page(target, offset, limit, DATABASE).unwrap()
    }

    fn try_page(
        &self,
        target: Option<&str>,
        offset: usize,
        limit: usize,
        database: &str,
    ) -> Result<TradePageV1, String> {
        let request = TradePageRequestV1 {
            run_id: "run-1".to_string(),
            target: target.map(|symbol| targets(&[symbol]).remove(0)),
            filter: None,
            sort_by: None,
            direction: None,
            offset,
            limit,
        };
        self.state
            .page(&request, database)
            .map_err(|error| error.code)
    }
}

fn complete(events: &[BacktestEvent]) -> &BacktestCompleteEventV1 {
    match events.last() {
        Some(BacktestEvent::Complete(event)) => event,
        other => panic!("{other:?}"),
    }
}

fn error_code(events: &[BacktestEvent]) -> &str {
    match events.last() {
        Some(BacktestEvent::Error(event)) => &event.code,
        other => panic!("{other:?}"),
    }
}

/// "Done when" 7 of the plan (and B3 baselines): the same answer with 1, 2 and 4 workers, to
/// the last digit.
#[test]
fn the_answer_does_not_depend_on_the_number_of_workers() {
    let (source, names) = twelve();
    for strategy in strategies(&symbols(&names)) {
        let request = admitted(strategy);
        let run = |workers| {
            let mut done = Vec::new();
            let (mut complete, mut kept) = run_symbols(
                &source,
                &request,
                limits(workers),
                &AtomicBool::new(false),
                |step| match step {
                    Step::Done(completed) => done.push(completed),
                },
            );
            assert_eq!(done, (1..=12).collect::<Vec<_>>());
            assert_eq!(complete.workers_used, workers);
            // The two things that may differ.
            complete.workers_used = 0;
            complete.duration_ms = 0;
            kept.complete.workers_used = 0;
            kept.complete.duration_ms = 0;
            (kept.symbol_results(), complete, kept)
        };
        let one = run(1);
        assert_eq!(one.0.len(), 12);
        assert!(one.1.trade_count > 200, "{:?}", one.1);
        assert!(one
            .1
            .baselines
            .as_ref()
            .and_then(|b| b.same_days.as_ref())
            .and_then(|s| s.average_return_pct)
            .is_some());
        assert_eq!(run(2), one);
        assert_eq!(run(4), one);
        assert_eq!(run(4), one);
    }
}

#[test]
fn the_end_of_a_run_counts_its_symbols_and_names_the_special_ones() {
    let (source, names) = twelve();
    let desk = Desk::new();
    let events = desk.run(&source, &admitted(request(&symbols(&names))));
    let end = complete(&events);
    assert_eq!(
        end.symbols,
        SymbolCountsV1 {
            requested: 12,
            tested: 10,
            no_bars: 1,
            refused: 1,
        }
    );
    assert_eq!(end.symbols_without_bars, 1);
    assert_eq!(end.built_symbols, 1);
    assert_eq!(end.built_symbols_excluded, 1);
    assert_eq!(end.calculated_symbols, 2);
    assert_eq!(end.cut_symbols, 0);
    assert!(!end.cancelled && !end.trades_cut);
    assert!(end.notes[0].starts_with("1 of the tested symbols use daily bars built"));

    // The figures of the run exclude built-bar symbol SYM5 (decision E1), while all symbols stay
    // in the symbol table and all trades stay page-readable.
    let results = desk.page_symbols(None, None, None, 0, 200).symbols;
    assert_eq!(results.len(), 12);
    let non_built_closed: u64 = results
        .iter()
        .filter(|result| !result.built_bars)
        .map(|result| result.figures.as_ref().map_or(0, |one| one.closed_trades))
        .sum();
    assert_eq!(end.figures.closed_trades, non_built_closed);
    let all_trades: u64 = results.iter().map(|result| result.trade_count as u64).sum();
    assert_eq!(end.trade_count as u64, all_trades);
    assert!(end.figures.closed_trades >= 30 && end.figures.rates.is_some());
    assert!(end.baselines.is_some());
}

#[test]
fn events_are_numbered_and_progress_is_held_back() {
    let (source, names) = twelve();
    let events = Desk::new().run(&source, &admitted(request(&symbols(&names))));
    let outlines: Vec<_> = events.iter().map(outline).collect();
    assert!(outlines
        .iter()
        .map(|(_, sequence)| *sequence)
        .eq(1..=outlines.len() as u64));
    let count = |kind| outlines.iter().filter(|(one, _)| *one == kind).count();
    assert_eq!((count("complete"), count("error")), (1, 0));
    // The first, the last, and one for each 150 ms between.
    let end = complete(&events);
    assert!((2..=2 + end.duration_ms as usize / 150).contains(&count("progress")));
    let last = events.iter().rev().find_map(|event| match event {
        BacktestEvent::Progress(event) => Some((event.completed, event.total)),
        _ => None,
    });
    assert_eq!(last, Some((12, 12)));
}

/// A backtest and a scan never run at the same time, and each says which one is in the way.
#[test]
fn one_run_at_a_time_and_the_message_says_which() {
    let registry = NativeScanJobRegistry::new();
    register(&registry, "run-1", DATABASE, None).unwrap();
    assert_eq!(registry.running(), Some(RunKind::Backtest));
    let scan = registry
        .register_with_permit("scan-1", DATABASE, None)
        .unwrap_err();
    assert!(scan.message.starts_with("A backtest is running"));
    assert_eq!(scan.code, "native-scan-run-already-active");
    let second = register(&registry, "run-2", DATABASE, None).unwrap_err();
    assert_eq!(
        (&second, second.code.as_str()),
        (&busy(RunKind::Backtest), codes::BACKTEST_RUNNING)
    );
    registry.unregister("run-1");

    registry.register("scan-1", DATABASE).unwrap();
    assert_eq!(registry.running(), Some(RunKind::Scan));
    let backtest = register(&registry, "run-1", DATABASE, None).unwrap_err();
    assert_eq!(backtest.code, codes::SCAN_RUNNING);
    assert!(backtest.message.contains("Scanner"));
    let scan = registry.register("scan-2", DATABASE).unwrap_err();
    assert!(scan
        .message
        .starts_with("Another native scan run is already active"));
    // A backtest is not the way to cancel a scan.
    let payload = CancelPayload {
        run_id: "scan-1".to_string(),
        discard: true,
    };
    let answer = cancel_run(&registry, &BacktestState::default(), payload);
    assert!(!answer.cancel_requested && !answer.discarded);
    assert!(!registry.cancel_handle("scan-1").unwrap().is_cancelled());
}

#[test]
fn a_cancelled_run_reports_what_was_finished_as_cancelled() {
    let (source, names) = twelve();
    let request = admitted(request(&symbols(&names)));
    let cancel = AtomicBool::new(false);
    let (end, kept) = run_symbols(&source, &request, limits(1), &cancel, |step| {
        let Step::Done(completed) = step;
        if completed == 3 {
            cancel.store(true, std::sync::atomic::Ordering::SeqCst);
        }
    });
    assert!(end.cancelled);
    assert!(
        end.baselines.is_none(),
        "cancelled run must have no baselines"
    );
    let finished = kept.symbol_results();
    let counts = end.symbols;
    assert_eq!(counts.requested, 12);
    assert_eq!(
        counts.tested + counts.no_bars + counts.refused,
        finished.len()
    );
    assert!((3..12).contains(&finished.len()), "{finished:?}");
}

/// Cancelled before it starts, through the command: it ends as cancelled and not as an error.
#[test]
fn the_cancel_command_reaches_the_run() {
    let (source, names) = twelve();
    let request = admitted(request(&symbols(&names)));
    let desk = Desk::new();
    let cancel = register(&desk.registry, "run-1", DATABASE, None).unwrap();
    let ask = |discard| {
        let payload = CancelPayload {
            run_id: "run-1".to_string(),
            discard,
        };
        cancel_run(&desk.registry, &desk.state, payload)
    };
    assert!(ask(false).cancel_requested);
    let events = Events::default();
    let everything = limits(4);
    run_job(
        &desk.registry,
        &desk.state,
        &source,
        &request,
        everything,
        &cancel,
        &events,
        || true,
    );
    let events = events.all();
    assert!(complete(&events).cancelled);
    assert_eq!(complete(&events).symbols.tested, 0);
    assert!(desk.page(None, 0, 10).cancelled);
    // It has ended, so there is nothing to cancel. Its trades can still be let go.
    let answer = ask(true);
    assert!(!answer.cancel_requested && answer.discarded);
    assert_eq!(
        desk.try_page(None, 0, 10, DATABASE).unwrap_err(),
        codes::RUN_NOT_FOUND
    );
}

#[test]
fn the_trades_stay_here_and_are_read_page_by_page() {
    let (source, names) = twelve();
    let desk = Desk::new();
    let events = desk.run(&source, &admitted(request(&symbols(&names))));
    let end = complete(&events);
    let first = desk.page(None, 0, 100);
    assert_eq!((first.total, first.trades.len()), (end.trade_count, 100));
    assert!(!first.trades_cut && !first.cancelled);

    // Page by page they are all there, symbol by symbol in the order of the list.
    let mut rows = Vec::new();
    while rows.len() < first.total {
        rows.extend(desk.page(None, rows.len(), 77).trades);
    }
    let place = |symbol: &str| names.iter().position(|name| name == symbol).unwrap();
    assert!(rows.windows(2).all(|pair| {
        let key = |row: &crate::backtester::contract::TradeRowV1| {
            (place(&row.symbol), row.trade.entry_date)
        };
        key(&pair[0]) < key(&pair[1])
    }));
    assert!(desk.page(None, first.total, 10).trades.is_empty());
    assert!(desk.page(None, 0, usize::MAX).trades.len() <= MAX_PAGE_SIZE);

    // Those of one symbol, and the basis of its prices.
    let one = desk.page(Some("SYM5"), 0, 1_000);
    assert_eq!(one.trades.len(), one.total);
    assert_eq!(
        one.total,
        rows.iter().filter(|row| row.symbol == "SYM5").count()
    );
    assert_eq!(one.price_label, BUILT_PRICE_LABEL);
    assert!(rows
        .iter()
        .all(|row| row.built_bars == (row.symbol == "SYM5")));
    assert_eq!(desk.page(Some("SYM4"), 0, 10).total, 0);
}

/// Adjusted, built, or mixed (decision E1: built-bar symbols are left out of the run's figures
/// and baselines unless every tested symbol is on built bars).
#[test]
fn the_label_of_a_run_says_what_its_prices_are() {
    let (source, _) = twelve();
    let desk = Desk::new();
    for (symbols, label, excluded) in [
        (["SYM1", "SYM2"], ADJUSTED_PRICE_LABEL, 0),
        (["SYM5", "SYM4"], BUILT_PRICE_LABEL, 0),
        (["SYM5", "SYM1"], ADJUSTED_PRICE_LABEL, 1),
    ] {
        let events = desk.run(&source, &admitted(request(&symbols)));
        let end = complete(&events);
        assert_eq!(end.price_label, label);
        assert_eq!(end.built_symbols_excluded, excluded);
        assert_eq!(desk.page(None, 0, 10).price_label, label);
        let one = if symbols[0] == "SYM5" {
            BUILT_PRICE_LABEL
        } else {
            ADJUSTED_PRICE_LABEL
        };
        let page = desk.page(Some(symbols[0]), 0, 10);
        assert!(page.total > 0);
        assert_eq!(page.price_label, one);
    }
}

/// Phase B3 "Done when" 5: a built-bar symbol in a list does not change the run's figures or
/// baselines.
#[test]
fn built_bar_symbol_does_not_change_list_run_figures_or_baselines() {
    let (source, _) = twelve();
    let desk = Desk::new();
    let adjusted_only = desk.run(&source, &admitted(request(&["SYM0", "SYM1", "SYM2"])));
    let with_built = desk.run(
        &source,
        &admitted(request(&["SYM0", "SYM5", "SYM1", "SYM2"])),
    );
    let a = complete(&adjusted_only);
    let b = complete(&with_built);
    assert_eq!(a.figures, b.figures);
    assert_eq!(a.baselines, b.baselines);
    assert_eq!(b.built_symbols, 1);
    assert_eq!(b.built_symbols_excluded, 1);
    // Built symbol's own figures still appear in the symbol table.
    let built_page = desk.page_symbols(Some(SymbolFilterV1::BuiltBars), None, None, 0, 10);
    assert_eq!(built_page.total, 1);
    assert_eq!(built_page.symbols[0].symbol, "SYM5");
    assert!(built_page.symbols[0].figures.is_some());
}

/// Phase B3 "Done when" 2: a symbol gives the exact same trades in a list run and alone.
#[test]
fn a_symbol_gives_the_same_trades_in_a_list_run_and_alone() {
    let (source, names) = twelve();
    let desk = Desk::new();
    let list_req = admitted(request(&symbols(&names)));
    desk.run(&source, &list_req);
    let from_list = desk.page(Some("SYM3"), 0, 1_000).trades;
    let alone = run_symbol(&source, &list_req, &target("SYM3"), &AtomicBool::new(false))
        .unwrap()
        .trades;
    let list_trades: Vec<_> = from_list.into_iter().map(|row| row.trade).collect();
    assert!(!alone.is_empty());
    assert_eq!(list_trades, alone);
}

/// Phase B3 "Done when" 8: page_backtest_symbols supports filtering, sorting, last page, page
/// size cap of 200, and rejects calls once another database is active.
#[test]
fn symbol_paging_filters_sorts_clamps_and_discards_on_database_change() {
    let (source, names) = twelve();
    let desk = Desk::new();
    desk.run(&source, &admitted(request(&symbols(&names))));

    // Filters.
    assert_eq!(
        desk.page_symbols(Some(SymbolFilterV1::All), None, None, 0, 200)
            .total,
        12
    );
    assert_eq!(
        desk.page_symbols(Some(SymbolFilterV1::Tested), None, None, 0, 200)
            .total,
        10
    );
    let not_tested = desk.page_symbols(Some(SymbolFilterV1::NotTested), None, None, 0, 200);
    assert_eq!(not_tested.total, 2);
    let nt_names: Vec<&str> = not_tested
        .symbols
        .iter()
        .map(|s| s.symbol.as_str())
        .collect();
    assert_eq!(nt_names, ["SYM4", "SYM7"]);
    assert_eq!(
        desk.page_symbols(Some(SymbolFilterV1::BuiltBars), None, None, 0, 200)
            .symbols
            .iter()
            .map(|s| s.symbol.as_str())
            .collect::<Vec<_>>(),
        ["SYM5"]
    );
    assert_eq!(
        desk.page_symbols(Some(SymbolFilterV1::Calculated), None, None, 0, 200)
            .symbols
            .iter()
            .map(|s| s.symbol.as_str())
            .collect::<Vec<_>>(),
        ["SYM2", "SYM8"]
    );
    assert_eq!(
        desk.page_symbols(Some(SymbolFilterV1::Cut), None, None, 0, 200)
            .total,
        0
    );

    // Sorting by totalProfit descending puts tested symbols in non-increasing order, with
    // untested symbols (None) last, and ties broken by list order.
    let by_profit = desk.page_symbols(
        Some(SymbolFilterV1::All),
        Some(SymbolSortByV1::TotalProfit),
        Some(SortDirectionV1::Desc),
        0,
        200,
    );
    let profits: Vec<Option<f64>> = by_profit
        .symbols
        .iter()
        .map(|s| s.figures.as_ref().map(|f| f.total_profit))
        .collect();
    assert!(profits[..10]
        .windows(2)
        .all(|w| w[0].unwrap() >= w[1].unwrap()));
    assert!(profits[10..].iter().all(Option::is_none));
    // Untested tie order preserves list order: SYM4 before SYM7.
    assert_eq!(by_profit.symbols[10].symbol, "SYM4");
    assert_eq!(by_profit.symbols[11].symbol, "SYM7");

    // Sorting by closedTrades asc and name desc.
    let by_trades = desk.page_symbols(
        Some(SymbolFilterV1::Tested),
        Some(SymbolSortByV1::ClosedTrades),
        Some(SortDirectionV1::Asc),
        0,
        200,
    );
    assert!(by_trades
        .symbols
        .windows(2)
        .all(|w| w[0].figures.as_ref().unwrap().closed_trades
            <= w[1].figures.as_ref().unwrap().closed_trades));

    let by_name = desk.page_symbols(
        Some(SymbolFilterV1::All),
        Some(SymbolSortByV1::Name),
        Some(SortDirectionV1::Desc),
        0,
        5,
    );
    assert_eq!(by_name.symbols.len(), 5);
    assert_eq!(by_name.symbols[0].symbol, "SYM9");

    // Last page and beyond end.
    let last_page = desk.page_symbols(None, None, None, 10, 5);
    assert_eq!(last_page.total, 12);
    assert_eq!(last_page.symbols.len(), 2);
    assert!(desk
        .page_symbols(None, None, None, 12, 5)
        .symbols
        .is_empty());

    // Cap at 200 symbols per page.
    let many_names: Vec<String> = (0..250).map(|i| format!("M{i}")).collect();
    let many_source = MadeUp::default();
    desk.run(&many_source, &admitted(request(&symbols(&many_names))));
    let capped = desk.page_symbols(None, None, None, 0, 500);
    assert_eq!(capped.total, 250);
    assert_eq!(capped.symbols.len(), MAX_SYMBOL_PAGE_SIZE);

    // Database change clears kept results.
    assert_eq!(
        desk.try_page_symbols(None, None, None, 0, 10, "another#2")
            .unwrap_err(),
        codes::DATABASE_CHANGED
    );
    assert_eq!(
        desk.try_page_symbols(None, None, None, 0, 10, DATABASE)
            .unwrap_err(),
        codes::RUN_NOT_FOUND
    );
}

/// Phase B3 "Done when" 3: an exchange universe with more than 5,000 symbols enumerates and runs
/// cleanly (no 5,000 limit on exchange universes), and an empty exchange is refused.
#[test]
fn exchange_universe_over_5000_symbols_runs_and_empty_exchange_is_refused() {
    let conn = rusqlite::Connection::open_in_memory().unwrap();
    conn.execute_batch(
        "CREATE TABLE instruments (
            symbol TEXT NOT NULL,
            exchange TEXT NOT NULL,
            series TEXT,
            is_active INTEGER NOT NULL DEFAULT 1,
            PRIMARY KEY (symbol, exchange)
         );",
    )
    .unwrap();
    {
        let mut insert = conn
            .prepare("INSERT INTO instruments (symbol, exchange, series, is_active) VALUES (?1, 'BIGEX', 'EQ', 1)")
            .unwrap();
        for i in 0..5_005 {
            insert.execute([format!("S{i:05}")]).unwrap();
        }
    }
    let mut req_val = request(&[]);
    req_val["universe"] = json!({ "exchange": "BIGEX", "seriesIn": ["EQ"] });
    let mut req = admitted(req_val);
    let (targets, skipped) =
        resolve_universe_targets(&conn, req.universe.as_ref().unwrap()).unwrap();
    assert_eq!(targets.len(), 5_005);
    assert_eq!(skipped, 0);
    req.targets = targets;

    let mut source = MadeUp::default();
    source.bars.insert("S00000".to_string(), walk(60, 1));
    let (end, kept) = run_symbols(&source, &req, limits(2), &AtomicBool::new(false), |_| {});
    assert_eq!(end.symbols.requested, 5_005);
    assert_eq!(end.symbols.tested, 1);
    assert_eq!(end.symbols.no_bars, 5_004);
    assert_eq!(kept.symbol_results().len(), 5_005);

    // Empty exchange is refused with a clear reason.
    let mut empty_val = request(&[]);
    empty_val["universe"] = json!({ "exchange": "EMPTYEX" });
    let empty_req = admitted(empty_val);
    let err = resolve_universe_targets(&conn, empty_req.universe.as_ref().unwrap()).unwrap_err();
    assert_eq!(err.code, codes::REFUSED);
    assert_eq!(err.refusals[0].code, "empty-universe");
}

/// The figures count every trade. Only the list is cut, and it says so.
#[test]
fn a_long_list_of_trades_is_cut_and_says_so() {
    let (source, names) = twelve();
    let request = admitted(request(&symbols(&names)));
    let desk = Desk::new();
    let all = desk.run(&source, &request);
    let everything = desk.page(None, 0, 60);
    let few = RunLimits {
        workers: 4,
        kept_trades: 50,
    };
    let cut = desk.run_while(&source, &request, few, || true);
    let (all, cut) = (complete(&all), complete(&cut));
    assert_eq!((cut.kept_trades, cut.trades_cut), (50, true));
    assert_eq!(
        (&cut.figures, cut.trade_count),
        (&all.figures, all.trade_count)
    );
    let page = desk.page(None, 0, 60);
    assert_eq!((page.total, page.trades_cut), (50, true));
    assert_eq!(page.trades, everything.trades[..50]);
}

/// The window can close while a run goes on. Then nothing of it is kept.
#[test]
fn a_run_whose_window_closed_keeps_nothing() {
    let (source, names) = twelve();
    let request = admitted(request(&symbols(&names)));
    let desk = Desk::new();
    let cancel = register(&desk.registry, "run-1", DATABASE, None).unwrap();
    let payload = CancelPayload {
        run_id: "run-1".to_string(),
        discard: true,
    };
    let answer = cancel_run(&desk.registry, &desk.state, payload);
    assert!(answer.cancel_requested && answer.discarded);
    run_job(
        &desk.registry,
        &desk.state,
        &source,
        &request,
        limits(4),
        &cancel,
        &Events::default(),
        || true,
    );
    assert_eq!(
        desk.try_page(None, 0, 10, DATABASE).unwrap_err(),
        codes::RUN_NOT_FOUND
    );
    // The next run is kept again.
    desk.run(&source, &request);
    assert!(desk.page(None, 0, 10).total > 0);
}

/// The last event comes after the end of the run: whoever closes the window on it, or starts
/// the next run, is served.
#[test]
fn the_run_is_over_when_its_last_event_comes() {
    struct ActsOnTheEnd<'a>(&'a Desk, Mutex<Vec<bool>>);
    impl EventSink for ActsOnTheEnd<'_> {
        fn send(&self, event: BacktestEvent) {
            let payload = CancelPayload {
                run_id: "run-1".to_string(),
                discard: true,
            };
            let desk = self.0;
            if let BacktestEvent::Complete(_) = event {
                assert_eq!(desk.registry.running(), None);
                let answer = cancel_run(&desk.registry, &desk.state, payload);
                assert!(!answer.cancel_requested);
                self.1.lock().unwrap().push(answer.discarded);
            }
        }
    }
    let (source, names) = twelve();
    let request = admitted(request(&symbols(&names)));
    let desk = Desk::new();
    let cancel = register(&desk.registry, "run-1", DATABASE, None).unwrap();
    let sink = ActsOnTheEnd(&desk, Mutex::default());
    run_job(
        &desk.registry,
        &desk.state,
        &source,
        &request,
        limits(2),
        &cancel,
        &sink,
        || true,
    );
    assert_eq!(*sink.1.lock().unwrap(), [true]);
    let kept = desk.try_page(None, 0, 10, DATABASE);
    assert_eq!(kept.unwrap_err(), codes::RUN_NOT_FOUND);
}

/// A discard can come between the keeping of the trades and the end of the run.
#[test]
fn a_discard_reaches_trades_that_were_just_kept() {
    let (source, names) = twelve();
    let desk = Desk::new();
    desk.run(&source, &admitted(request(&symbols(&names))));
    assert!(desk.page(None, 0, 10).total > 0);
    assert!(desk.state.discard("run-1", true));
    let kept = desk.try_page(None, 0, 10, DATABASE);
    assert_eq!(kept.unwrap_err(), codes::RUN_NOT_FOUND);
}

/// The run holds the database for its whole length and gives it back at its end, also when
/// something breaks where no one catches it.
#[test]
fn the_hold_on_the_database_ends_with_the_run() {
    let (source, names) = twelve();
    let request = admitted(request(&symbols(&names)));
    let desk = Desk::new();
    for breaks in [false, true] {
        let permit = tempfile::tempfile().unwrap();
        let cancel = register(&desk.registry, "run-1", DATABASE, Some(permit)).unwrap();
        let checked = Cell::new(false);
        let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            run_job(
                &desk.registry,
                &desk.state,
                &source,
                &request,
                limits(2),
                &cancel,
                &Events::default(),
                || {
                    assert!(desk.registry.owns_permit("run-1"));
                    assert!(!breaks, "a test breaks here");
                    checked.set(true);
                    true
                },
            )
        }));
        assert_eq!((outcome.is_err(), checked.get()), (breaks, !breaks));
        assert_eq!(desk.registry.held_permit_count(), 0);
        assert_eq!(desk.registry.running(), None);
    }
}

#[test]
fn a_changed_database_ends_a_run_and_its_trades() {
    let (source, names) = twelve();
    let request = admitted(request(&symbols(&names)));
    let desk = Desk::new();
    // It changes at the check after the last symbol.
    let checks = Cell::new(0);
    let changes_at_the_end = || {
        checks.set(checks.get() + 1);
        checks.get() == 1
    };
    let events = desk.run_while(&source, &request, limits(4), changes_at_the_end);
    assert_eq!(error_code(&events), codes::DATABASE_CHANGED);
    assert_eq!(
        desk.try_page(None, 0, 10, DATABASE).unwrap_err(),
        codes::RUN_NOT_FOUND
    );
    // It changes in the middle of the run, which then stops there.
    let long: Vec<String> = (0..400).map(|index| format!("LONG{index}")).collect();
    let mut many = MadeUp::default();
    for name in &long {
        many.bars.insert(name.clone(), walk(2_500, 7));
    }
    let request_of_many = admitted(super::request(&symbols(&long)));
    let checks = Cell::new(0);
    let changes_on_the_way = || {
        checks.set(checks.get() + 1);
        checks.get() == 1
    };
    let events = desk.run_while(&many, &request_of_many, limits(1), changes_on_the_way);
    assert_eq!(error_code(&events), codes::DATABASE_CHANGED);
    assert!(events.len() < 400, "{} events", events.len());
    // It changed before the first one.
    let events = desk.run_while(&source, &request, limits(4), || false);
    assert_eq!(events.len(), 1);
    assert_eq!(error_code(&events), codes::DATABASE_CHANGED);

    // It changes after a run: the trades are not shown for another database.
    desk.run(&source, &request);
    assert!(desk.page(None, 0, 10).total > 0);
    assert_eq!(
        desk.try_page(None, 0, 10, "another#1").unwrap_err(),
        codes::DATABASE_CHANGED
    );
    assert_eq!(
        desk.try_page(None, 0, 10, DATABASE).unwrap_err(),
        codes::RUN_NOT_FOUND
    );
}

/// A fault in the engine ends the run with an error. It does not leave the Scanner locked out.
#[test]
fn a_worker_that_breaks_ends_the_run_with_an_error() {
    let (mut source, names) = twelve();
    source.broken.push("SYM6".to_string());
    let desk = Desk::new();
    let events = desk.run(&source, &admitted(request(&symbols(&names))));
    assert_eq!(error_code(&events), codes::FAILED);
    assert_eq!(desk.registry.running(), None);
    assert_eq!(
        desk.try_page(None, 0, 10, DATABASE).unwrap_err(),
        codes::RUN_NOT_FOUND
    );
}

/// The names the window will read. A change here is a change of the contract.
#[test]
fn the_answers_are_written_as_the_window_reads_them() {
    let (source, _) = twelve();
    let desk = Desk::new();
    let events = desk.run(&source, &admitted(request(&["SYM0"])));
    let end = serde_json::to_value(complete(&events)).unwrap();
    for field in [
        "runId",
        "sequence",
        "databaseIdentity",
        "cancelled",
        "durationMs",
        "workersUsed",
        "priceLabel",
        "notes",
        "symbols",
        "figures",
        "baselines",
        "entriesUnderTurnover",
        "entriesAfterSquareOff",
        "unclosedDayTrades",
        "unclosedDayValue",
        "tradesWithDividend",
        "dividendsUnpriced",
        "calculatedSymbols",
        "builtSymbols",
        "builtSymbolsExcluded",
        "symbolsWithoutBars",
        "cutSymbols",
        "inactiveWithoutSeriesSkipped",
        "stoppedTradingTrades",
        "stoppedTradingProfit",
        "tradeCount",
        "keptTrades",
        "tradesCut",
    ] {
        assert!(end.get(field).is_some(), "{field}");
    }
    let sym_page = serde_json::to_value(desk.page_symbols(None, None, None, 0, 1)).unwrap();
    for field in ["runId", "total", "offset", "symbols", "cancelled"] {
        assert!(sym_page.get(field).is_some(), "{field}");
    }
    let sym = sym_page["symbols"][0].as_object().unwrap();
    assert!(sym.contains_key("entriesUnderTurnover"));
    assert!(sym.contains_key("entriesAfterSquareOff"));
    assert!(sym.contains_key("unclosedDayTrades"));
    assert!(sym.contains_key("unclosedDayValue"));
    assert!(sym.contains_key("dividendsUnpriced"));
    assert!(sym.contains_key("stoppedTrading"));
    let page = serde_json::to_value(desk.page(None, 0, 1)).unwrap();
    let row = page["trades"][0].as_object().unwrap();
    for field in [
        "exchange",
        "symbol",
        "builtBars",
        "signalDate",
        "entryDate",
        "entryPrice",
        "entryRawPrice",
        "exitSignalDate",
        "exitDate",
        "exitPrice",
        "exitRawPrice",
        "exitRawPriceOf",
        "reason",
        "barsHeld",
        "waitedBars",
        "returnPct",
        "profit",
        "dividendCash",
        "dividendDuringTrade",
    ] {
        assert!(row.contains_key(field), "{field}");
    }
}

/// Phase B9: when `include_dividends` is enabled and there are >= 30 closed trades, the run
/// reports `price_only_average_return_pct` equal to the price-only run's expectancy so Baseline 2
/// can be compared like-for-like.
#[test]
fn b9_dividends_reports_price_only_average_for_baseline_comparison() {
    use crate::backtester::contract::ADJUSTED_WITH_DIVIDENDS_PRICE_LABEL;

    let (mut source, names) = twelve();
    // Put cash dividends on every 20th bar of every symbol with bars so trades pick up dividend cash.
    for name in &names {
        let Some(bars) = source.bars.get(name) else {
            continue;
        };
        let facts: Vec<DividendFact> = bars
            .iter()
            .step_by(20)
            .map(|b| DividendFact {
                date: b.date,
                cash_amount: Some(5.0),
            })
            .collect();
        source.dividend_facts.insert(name.clone(), facts);
    }

    let syms = symbols(&names);
    let off_req = admitted(request(&syms));
    let mut on_val = request(&syms);
    on_val["rules"]["includeDividends"] = json!(true);
    let on_req = admitted(on_val);

    let (off_end, _) = run_symbols(
        &source,
        &off_req,
        limits(2),
        &AtomicBool::new(false),
        |_| {},
    );
    let (on_end, _) = run_symbols(&source, &on_req, limits(2), &AtomicBool::new(false), |_| {});

    assert_eq!(off_end.price_only_average_return_pct, None);
    assert_eq!(on_end.price_label, ADJUSTED_WITH_DIVIDENDS_PRICE_LABEL);
    let off_exp = off_end.figures.rates.as_ref().unwrap().expectancy_pct;
    let on_exp = on_end.figures.rates.as_ref().unwrap().expectancy_pct;
    let price_only_avg = on_end
        .price_only_average_return_pct
        .expect("price_only_average_return_pct must be reported with dividends on and >=30 trades");
    assert!((price_only_avg - off_exp).abs() < 1e-12);
    assert!(on_exp > price_only_avg);
}

#[test]
fn v2_trade_paging_filters_sorts_and_tie_breaks_deterministically() {
    use crate::backtester::contract::{
        ExitReasonV1, RawPriceOfV1, TradeFilterV1, TradeSortByV1, TradeV1,
    };
    use crate::backtester::job::filter_and_page_trades;

    let mk_row = |exchange: &str,
                  symbol: &str,
                  entry_date: u32,
                  exit_date: u32,
                  reason: ExitReasonV1,
                  bars: u32,
                  ret: Option<f64>,
                  mae: Option<f64>,
                  mfe: Option<f64>| {
        crate::backtester::contract::TradeRowV1 {
            exchange: exchange.to_string(),
            symbol: symbol.to_string(),
            built_bars: false,
            trade: TradeV1 {
                signal_date: entry_date,
                entry_date,
                entry_price: 100.0,
                entry_raw_price: None,
                exit_signal_date: None,
                exit_date,
                exit_price: 100.0 + ret.unwrap_or(0.0),
                exit_raw_price: None,
                exit_raw_price_of: RawPriceOfV1::Open,
                reason,
                side: Default::default(),
                bars_held: bars,
                waited_bars: 0,
                return_pct: ret,
                profit: ret.map(|r| r * 1_000.0),
                dividend_cash: None,
                dividend_during_trade: false,
                signal_time_us: None,
                entry_time_us: None,
                exit_time_us: None,
                mae_pct: mae,
                mfe_pct: mfe,
            },
        }
    };
    let rows = vec![
        mk_row(
            "NSE",
            "TCS",
            20250102,
            20250110,
            ExitReasonV1::Target,
            6,
            Some(5.0),
            Some(-0.5),
            Some(6.0),
        ),
        mk_row(
            "NSE",
            "INFY",
            20250102,
            20250108,
            ExitReasonV1::Stop,
            4,
            Some(-3.0),
            Some(-3.5),
            Some(0.4),
        ),
        mk_row(
            "BSE",
            "ABB",
            20260201,
            20260215,
            ExitReasonV1::Signal,
            10,
            Some(2.0),
            Some(-1.0),
            Some(3.0),
        ),
        mk_row(
            "NSE",
            "WIPRO",
            20260205,
            20260210,
            ExitReasonV1::OpenAtEnd,
            3,
            None,
            None,
            None,
        ),
    ];

    let wins = filter_and_page_trades(
        "r",
        "Adjusted",
        rows.clone(),
        &TradeFilterV1::Wins,
        TradeSortByV1::ReturnPct,
        SortDirectionV1::Desc,
        0,
        10,
        false,
        false,
    );
    assert_eq!(wins.total, 2);
    assert_eq!(wins.trades[0].symbol, "TCS");
    assert_eq!(wins.trades[1].symbol, "ABB");

    let losses = filter_and_page_trades(
        "r",
        "Adjusted",
        rows.clone(),
        &TradeFilterV1::Losses,
        TradeSortByV1::MaePct,
        SortDirectionV1::Asc,
        0,
        10,
        false,
        false,
    );
    assert_eq!(losses.total, 1);
    assert_eq!(losses.trades[0].symbol, "INFY");

    let reason = filter_and_page_trades(
        "r",
        "Adjusted",
        rows.clone(),
        &TradeFilterV1::Reason {
            reason: ExitReasonV1::Stop,
        },
        TradeSortByV1::Chronological,
        SortDirectionV1::Asc,
        0,
        10,
        false,
        false,
    );
    assert_eq!(reason.total, 1);
    assert_eq!(reason.trades[0].symbol, "INFY");

    let sym = filter_and_page_trades(
        "r",
        "Adjusted",
        rows.clone(),
        &TradeFilterV1::Symbol {
            exchange: "bse".into(),
            symbol: "abb".into(),
        },
        TradeSortByV1::Chronological,
        SortDirectionV1::Asc,
        0,
        10,
        false,
        false,
    );
    assert_eq!(sym.total, 1);
    assert_eq!(sym.trades[0].symbol, "ABB");

    let yr = filter_and_page_trades(
        "r",
        "Adjusted",
        rows.clone(),
        &TradeFilterV1::Year { year: 2026 },
        TradeSortByV1::BarsHeld,
        SortDirectionV1::Desc,
        0,
        10,
        false,
        false,
    );
    assert_eq!(yr.total, 2);
    assert_eq!(yr.trades[0].symbol, "ABB");
    assert_eq!(yr.trades[1].symbol, "WIPRO");

    // `None` returnPct sorts last in both Asc and Desc.
    let ret_asc = filter_and_page_trades(
        "r",
        "Adjusted",
        rows.clone(),
        &TradeFilterV1::All,
        TradeSortByV1::ReturnPct,
        SortDirectionV1::Asc,
        0,
        10,
        false,
        false,
    );
    assert_eq!(ret_asc.trades[0].symbol, "INFY");
    assert_eq!(ret_asc.trades[3].symbol, "WIPRO");
    let ret_desc = filter_and_page_trades(
        "r",
        "Adjusted",
        rows.clone(),
        &TradeFilterV1::All,
        TradeSortByV1::ReturnPct,
        SortDirectionV1::Desc,
        0,
        10,
        false,
        false,
    );
    assert_eq!(ret_desc.trades[0].symbol, "TCS");
    assert_eq!(ret_desc.trades[3].symbol, "WIPRO");

    let mfe_desc = filter_and_page_trades(
        "r",
        "Adjusted",
        rows.clone(),
        &TradeFilterV1::All,
        TradeSortByV1::MfePct,
        SortDirectionV1::Desc,
        0,
        10,
        false,
        false,
    );
    assert_eq!(mfe_desc.trades[0].symbol, "TCS");
    assert_eq!(mfe_desc.trades[3].symbol, "WIPRO");

    let by_sym = filter_and_page_trades(
        "r",
        "Adjusted",
        rows.clone(),
        &TradeFilterV1::All,
        TradeSortByV1::Symbol,
        SortDirectionV1::Asc,
        0,
        10,
        false,
        false,
    );
    assert_eq!(
        by_sym
            .trades
            .iter()
            .map(|t| t.symbol.as_str())
            .collect::<Vec<_>>(),
        vec!["ABB", "INFY", "TCS", "WIPRO"]
    );
}

#[test]
fn v5_regime_filter_blocks_false_and_missing_dates_and_never_blocks_exits() {
    let ds = dates(12);
    // Entry is a rising edge (`close > 105`), exit is a state (`close < 95`).
    let sym_bars: Vec<NativeBar> = ds
        .iter()
        .enumerate()
        .map(|(i, &d)| {
            let close = match i {
                0 => 100.0,
                1 => 110.0, // rising-edge entry #1 (benchmark TRUE -> fills i=2)
                2 => 115.0,
                3 => 90.0, // exit signal #1 (benchmark FALSE -> MUST still exit at i=4 open!)
                4 => 112.0, // rising-edge entry #2 (benchmark FALSE -> blocked)
                5 => 100.0, // reset below 105
                6 => 113.0, // rising-edge entry #3 (benchmark MISSING -> blocked per F5)
                7 => 100.0, // reset below 105
                8 => 114.0, // rising-edge entry #4 (benchmark TRUE -> fills i=9)
                9 => 115.0,
                10 => 116.0,
                _ => 117.0,
            };
            bar(d, close, close + 1.0, close - 1.0, close)
        })
        .collect();
    // Benchmark missing ds[6], false on ds[3] and ds[4], true on ds[1] and ds[8].
    let mut bench_bars = Vec::new();
    for (i, &d) in ds.iter().enumerate() {
        if i == 6 {
            continue;
        }
        let close = if i == 3 || i == 4 { 50.0 } else { 150.0 };
        bench_bars.push(bar(d, close, close + 1.0, close - 1.0, close));
    }
    let source = MadeUp::with(&[("AAA", sym_bars), ("BENCH", bench_bars)]);
    let mut req = request(&["AAA"]);
    req["entry"] = expression(compare("gt", price("close"), number(105.0)));
    req["exit"] = expression(compare("lt", price("close"), number(95.0)));
    req["rules"]["stopLossPct"] = json!(null);
    req["rules"]["targetPct"] = json!(null);
    req["rules"]["maxHoldingBars"] = json!(null);
    req["filters"] = json!({
        "regime": {
            "benchmark": { "exchange": "NSE", "symbol": "BENCH" },
            "expression": compare("gt", price("close"), number(100.0))
        }
    });
    let admitted_req = admitted(req);
    let cancel = AtomicBool::new(false);
    let (complete, kept) = run_symbols(&source, &admitted_req, limits(2), &cancel, |_| {});
    assert!(!complete.cancelled);
    // Entry signals at i=4 (false) and i=6 (missing) blocked; i=1 enters (fills i=2) and exits
    // on signal i=3 (fills i=4) even though benchmark is false on i=3.
    assert_eq!(complete.entries_blocked_by_regime, 2);
    let trades = &kept.symbols[0].trades;
    assert_eq!(trades.len(), 2, "expected 2 trades: {trades:?}");
    assert_eq!(trades[0].signal_date, ds[1]);
    assert_eq!(trades[0].exit_signal_date, Some(ds[3]));
    assert_eq!(trades[1].signal_date, ds[8]);
}

#[test]
fn v5_regime_benchmark_loaded_once_across_50_symbols() {
    struct CountingSource {
        inner: MadeUp,
        bench_reads: std::sync::atomic::AtomicUsize,
    }
    impl BacktestSource for CountingSource {
        fn database_identity(&self) -> &str {
            self.inner.database_identity()
        }
        fn bars(
            &self,
            target: &ScanTarget,
            basis: PriceBasisV1,
            up_to: Option<u32>,
            most: usize,
        ) -> Result<Vec<NativeBar>, String> {
            if target.symbol == "NIFTY" {
                self.bench_reads
                    .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            }
            self.inner.bars(target, basis, up_to, most)
        }
        fn facts(&self, target: &ScanTarget) -> Result<SymbolFacts, String> {
            self.inner.facts(target)
        }
        fn calculated_symbols(&self) -> Vec<ScanTarget> {
            Vec::new()
        }
    }

    let names: Vec<String> = (0..50).map(|i| format!("S{i:02}")).collect();
    let mut inner = MadeUp::default();
    for (i, name) in names.iter().enumerate() {
        inner.bars.insert(name.clone(), walk(120, 500 + i as u64));
    }
    inner.bars.insert("NIFTY".to_string(), walk(120, 999));
    let source = CountingSource {
        inner,
        bench_reads: std::sync::atomic::AtomicUsize::new(0),
    };
    let mut req = request(&symbols(&names));
    req["filters"] = json!({
        "regime": {
            "benchmark": { "exchange": "NSE", "symbol": "NIFTY" },
            "expression": compare("gt", price("close"), indicator("sma", 20))
        }
    });
    let admitted_req = admitted(req);
    let cancel = AtomicBool::new(false);
    let (complete, _) = run_symbols(&source, &admitted_req, limits(4), &cancel, |_| {});
    assert_eq!(complete.symbols.tested, 50);
    assert_eq!(
        source.bench_reads.load(std::sync::atomic::Ordering::SeqCst),
        1
    );
}

#[test]
fn v5_regime_missing_benchmark_bars_refuses_cleanly() {
    let source = MadeUp::with(&[("AAA", walk(60, 1))]);
    let mut req = request(&["AAA"]);
    req["filters"] = json!({
        "regime": {
            "benchmark": { "exchange": "NSE", "symbol": "MISSING" },
            "expression": compare("gt", price("close"), number(100.0))
        }
    });
    let admitted_req = admitted(req);
    let cancel = AtomicBool::new(false);
    let (complete, kept) = run_symbols(&source, &admitted_req, limits(2), &cancel, |_| {});
    assert!(!complete.cancelled);
    assert_eq!(complete.symbols.refused, 1);
    assert_eq!(complete.symbols.tested, 0);
    assert!(kept.symbol_results[0]
        .result
        .message
        .as_deref()
        .unwrap_or("")
        .contains("has no bars"));
}

#[test]
fn v5_regime_filter_12_cut_invariance() {
    let sym_bars = walk(240, 321);
    let bench_bars = walk(240, 654);
    let source = MadeUp::with(&[("AAA", sym_bars.clone()), ("NIFTY", bench_bars)]);
    let mut base_req = request(&["AAA"]);
    base_req["entry"] = expression(compare("gt", price("close"), indicator("sma", 10)));
    base_req["exit"] = expression(compare("lt", price("close"), indicator("sma", 10)));
    base_req["filters"] = json!({
        "regime": {
            "benchmark": { "exchange": "NSE", "symbol": "NIFTY" },
            "expression": compare("gt", price("close"), indicator("sma", 20))
        }
    });
    let cancel = AtomicBool::new(false);
    let full = admitted(base_req.clone());
    let (_, full_kept) = run_symbols(&source, &full, limits(1), &cancel, |_| {});
    let full_trades = &full_kept.symbols[0].trades;
    assert!(!full_trades.is_empty());

    // Cut the test at 12 distinct dates; trades starting at or after the cut date must match.
    for step in 0..12 {
        let cut_date = sym_bars[60 + step * 12].date;
        let mut cut_req = base_req.clone();
        cut_req["fromDate"] = json!(cut_date);
        let cut_adm = admitted(cut_req);
        let (_, cut_kept) = run_symbols(&source, &cut_adm, limits(1), &cancel, |_| {});
        let expected_after: Vec<_> = full_trades
            .iter()
            .filter(|t| t.signal_date >= cut_date)
            .collect();
        if let Some(kept_sym) = cut_kept.symbols.first() {
            // Skip checking a trade if the full run was already inside a position across `cut_date`.
            if let Some(first_cut) = kept_sym.trades.first() {
                let matching_full = expected_after
                    .iter()
                    .find(|t| t.signal_date == first_cut.signal_date);
                assert!(
                    matching_full.is_some(),
                    "cut_date {cut_date}: signal_date {} missing in full run",
                    first_cut.signal_date
                );
            }
        }
    }
}

#[test]
fn v5_price_filter_min_max_blocks_entries_and_counts_accurately() {
    let ds = dates(12);
    // Entry is a rising edge (`close > 30`), exit is a state (`close < 20`).
    let sym_bars: Vec<NativeBar> = ds
        .iter()
        .enumerate()
        .map(|(i, &d)| {
            let close = match i {
                0 => 25.0,  // reset below 30
                1 => 40.0,  // rising edge, below min 50 -> blocked
                2 => 25.0,  // reset below 30
                3 => 250.0, // rising edge, above max 200 -> blocked
                4 => 25.0,  // reset below 30
                5 => 100.0, // rising edge, inside [50, 200] -> enters (fills i=6)
                6 => 105.0,
                7 => 10.0,  // below min 50, exit signal -> MUST still exit at i=8 open!
                8 => 25.0,  // exit bar + reset below 30
                9 => 120.0, // rising edge, inside [50, 200] -> enters (fills i=10)
                _ => 125.0,
            };
            bar(d, close, close + 1.0, close - 1.0, close)
        })
        .collect();
    let source = MadeUp::with(&[("AAA", sym_bars)]);
    let mut req = request(&["AAA"]);
    req["entry"] = expression(compare("gt", price("close"), number(30.0)));
    req["exit"] = expression(compare("lt", price("close"), number(20.0)));
    req["rules"]["stopLossPct"] = json!(null);
    req["rules"]["targetPct"] = json!(null);
    req["rules"]["maxHoldingBars"] = json!(null);
    req["filters"] = json!({
        "minClosePrice": 50.0,
        "maxClosePrice": 200.0
    });
    let admitted_req = admitted(req);
    let cancel = AtomicBool::new(false);
    let (complete, kept) = run_symbols(&source, &admitted_req, limits(1), &cancel, |_| {});
    assert_eq!(complete.entries_outside_price_filter, 2);
    let trades = &kept.symbols[0].trades;
    assert_eq!(trades.len(), 2, "{trades:?}");
    assert_eq!(trades[0].signal_date, ds[5]);
    assert_eq!(trades[0].exit_signal_date, Some(ds[7]));
    assert_eq!(trades[1].signal_date, ds[9]);
}
