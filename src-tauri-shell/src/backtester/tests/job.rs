// A whole run: its workers, its events, the memory of its trades, and one run at a time.

use super::*;
use crate::backtester::contract::{
    codes, BacktestCompleteEventV1, SymbolCountsV1, SymbolResultV1, TargetV1, TradePageRequestV1,
    TradePageV1, ADJUSTED_PRICE_LABEL, BUILT_PRICE_LABEL, MIXED_PRICE_LABEL,
};
use crate::backtester::ipc::{busy, cancel_run, register, CancelPayload};
use crate::backtester::job::{
    run_job, run_symbols, BacktestEvent, BacktestState, EventSink, RunLimits, Step,
    MAX_KEPT_TRADES, MAX_PAGE_SIZE,
};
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
        BacktestEvent::Symbol(event) => (
            "symbol",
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

/// "Done when" 7 of the plan: the same answer with 1, 2 and 4 workers, to the last digit.
#[test]
fn the_answer_does_not_depend_on_the_number_of_workers() {
    let (source, names) = twelve();
    for strategy in strategies(&symbols(&names)) {
        let request = admitted(strategy);
        let run = |workers| {
            let mut results: Vec<(usize, SymbolResultV1)> = Vec::new();
            let mut done = Vec::new();
            let (mut complete, kept) = run_symbols(
                &source,
                &request,
                limits(workers),
                &AtomicBool::new(false),
                |step| match step {
                    Step::Done(completed) => done.push(completed),
                    Step::Symbol(index, result) => results.push((index, result.clone())),
                },
            );
            assert_eq!(done, (1..=12).collect::<Vec<_>>());
            assert_eq!(complete.workers_used, workers);
            // The two things that may differ.
            complete.workers_used = 0;
            complete.duration_ms = 0;
            (results, complete, kept)
        };
        let one = run(1);
        assert!(one.0.iter().map(|(index, _)| *index).eq(0..12));
        assert!(one.1.trade_count > 200, "{:?}", one.1);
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
    assert_eq!(end.symbols_without_bars, targets(&["SYM4"]));
    assert_eq!(end.built_symbols, targets(&["SYM5"]));
    assert_eq!(end.calculated_symbols, targets(&["SYM2", "SYM8"]));
    assert!(end.cut_symbols.is_empty() && !end.cancelled && !end.trades_cut);
    assert!(end.notes[0].starts_with("1 of the tested symbols use daily bars built"));

    // The figures of the run are those of its symbols together.
    let results: Vec<&SymbolResultV1> = events
        .iter()
        .filter_map(|event| match event {
            BacktestEvent::Symbol(event) => Some(&event.result),
            _ => None,
        })
        .collect();
    let sum = |count: fn(&SymbolResultV1) -> u64| -> u64 {
        results.iter().map(|result| count(result)).sum()
    };
    assert_eq!(
        end.figures.closed_trades,
        sum(|result| result.figures.as_ref().map_or(0, |one| one.closed_trades))
    );
    assert_eq!(
        end.trade_count as u64,
        sum(|result| result.trade_count as u64)
    );
    assert!(end.figures.closed_trades >= 30 && end.figures.rates.is_some());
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
    assert_eq!(
        (count("symbol"), count("complete"), count("error")),
        (12, 1, 0)
    );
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
    let mut results = Vec::new();
    let (end, _) = run_symbols(&source, &request, limits(1), &cancel, |step| {
        if let Step::Symbol(index, _) = step {
            results.push(index);
            if index == 2 {
                cancel.store(true, std::sync::atomic::Ordering::SeqCst);
            }
        }
    });
    assert!(end.cancelled);
    let counts = end.symbols;
    assert_eq!(counts.requested, 12);
    assert_eq!(
        counts.tested + counts.no_bars + counts.refused,
        results.len()
    );
    assert!((3..12).contains(&results.len()), "{results:?}");
    assert!(results.iter().copied().eq(0..results.len()));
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

/// Adjusted, built, or both: the label of a run says what its figures rest on.
#[test]
fn the_label_of_a_run_says_what_its_prices_are() {
    let (source, _) = twelve();
    let desk = Desk::new();
    for (symbols, label) in [
        (["SYM1", "SYM2"], ADJUSTED_PRICE_LABEL),
        (["SYM5", "SYM4"], BUILT_PRICE_LABEL),
        (["SYM5", "SYM1"], MIXED_PRICE_LABEL),
    ] {
        let events = desk.run(&source, &admitted(request(&symbols)));
        assert_eq!(complete(&events).price_label, label);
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
        "tradesWithDividend",
        "calculatedSymbols",
        "builtSymbols",
        "symbolsWithoutBars",
        "cutSymbols",
        "tradeCount",
        "keptTrades",
        "tradesCut",
    ] {
        assert!(end.get(field).is_some(), "{field}");
    }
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
        "dividendDuringTrade",
    ] {
        assert!(row.contains_key(field), "{field}");
    }
}
