//! A run over the list of symbols: its workers, its events, and the memory of its trades.
//!
//! - Workers take the symbols one by one. The results are put in the order of the list
//!   before anything is added up, so they do not depend on the number of workers.
//! - A run is a job of the Scanner's registry, so a backtest and a native scan never run at
//!   the same time, and closing the application cancels either.
//! - The trades stay here. The window asks for a page of them.

use super::admission::AdmittedRequest;
use super::contract::{
    codes, BacktestCompleteEventV1, BacktestErrorEventV1, BacktestErrorV1, BacktestProgressEventV1,
    BacktestSymbolEventV1, SymbolCountsV1, SymbolResultV1, SymbolStatusV1, TargetV1,
    TradePageRequestV1, TradePageV1, TradeRowV1, TradeV1, ADJUSTED_PRICE_LABEL, BUILT_PRICE_LABEL,
    CONTRACT_VERSION, MIXED_PRICE_LABEL,
};
use super::figures::Tally;
use super::run::{figures_to_v1, run_symbol, BacktestSource, SymbolRun};
use crate::native_scanner::job::{
    NativeScanJobRegistry, RunCancelState, DEFAULT_PROGRESS_INTERVAL_MS,
};
use crate::native_scanner::scan::{effective_worker_count, ScanTarget};
use std::collections::BTreeMap;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{mpsc, Mutex, PoisonError};
use std::time::{Duration, Instant};

/// The most trades a run keeps for the list. The figures count every trade.
pub const MAX_KEPT_TRADES: usize = 1_000_000;
pub const MAX_PAGE_SIZE: usize = 1_000;
/// The check reads a file, so it is not done for every symbol. The one after the last symbol
/// decides.
const DATABASE_CHECK_INTERVAL: Duration = Duration::from_millis(100);

// --- Events ------------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq)]
pub enum BacktestEvent {
    Progress(BacktestProgressEventV1),
    Symbol(Box<BacktestSymbolEventV1>),
    Complete(Box<BacktestCompleteEventV1>),
    Error(BacktestErrorEventV1),
}

/// Where the events go: the window in the application, a list in tests.
pub trait EventSink {
    fn send(&self, event: BacktestEvent);
}

/// Numbers the events of a run and holds progress back to one event in 150 ms.
struct Announcer<'a> {
    sink: &'a dyn EventSink,
    run_id: &'a str,
    database_identity: &'a str,
    sequence: u64,
    last_progress: Option<Instant>,
}

impl Announcer<'_> {
    fn next(&mut self) -> u64 {
        self.sequence += 1;
        self.sequence
    }

    fn progress(&mut self, completed: usize, total: usize) {
        let interval = Duration::from_millis(DEFAULT_PROGRESS_INTERVAL_MS);
        let too_soon = self
            .last_progress
            .is_some_and(|last| last.elapsed() < interval);
        if too_soon && completed < total {
            return;
        }
        self.last_progress = Some(Instant::now());
        let event = BacktestProgressEventV1 {
            version: CONTRACT_VERSION,
            sequence: self.next(),
            run_id: self.run_id.to_string(),
            database_identity: self.database_identity.to_string(),
            completed,
            total,
        };
        self.sink.send(BacktestEvent::Progress(event));
    }

    fn symbol(&mut self, index: usize, result: &SymbolResultV1) {
        let event = BacktestSymbolEventV1 {
            version: CONTRACT_VERSION,
            sequence: self.next(),
            run_id: self.run_id.to_string(),
            database_identity: self.database_identity.to_string(),
            index,
            result: result.clone(),
        };
        self.sink.send(BacktestEvent::Symbol(Box::new(event)));
    }

    fn complete(&mut self, mut event: BacktestCompleteEventV1) {
        event.sequence = self.next();
        self.sink.send(BacktestEvent::Complete(Box::new(event)));
    }

    fn error(&mut self, code: &str, message: &str) {
        let event = BacktestErrorEventV1 {
            version: CONTRACT_VERSION,
            sequence: self.next(),
            run_id: self.run_id.to_string(),
            database_identity: self.database_identity.to_string(),
            code: code.to_string(),
            message: message.to_string(),
        };
        self.sink.send(BacktestEvent::Error(event));
    }
}

// --- The memory of the last run ------------------------------------------------------------

#[derive(Debug, Clone, PartialEq)]
struct KeptSymbol {
    target: TargetV1,
    built_bars: bool,
    trades: Vec<TradeV1>,
}

/// The trades of a run, in the order of its list and then of time.
#[derive(Debug, Clone, PartialEq)]
pub struct KeptRun {
    run_id: String,
    database_identity: String,
    price_label: &'static str,
    symbols: Vec<KeptSymbol>,
    trades_cut: bool,
    cancelled: bool,
}

impl KeptRun {
    fn page(&self, request: &TradePageRequestV1) -> TradePageV1 {
        let wanted = |symbol: &&KeptSymbol| {
            request
                .target
                .as_ref()
                .is_none_or(|target| *target == symbol.target)
        };
        let symbols = || self.symbols.iter().filter(wanted);
        let price_label = match &request.target {
            Some(_) => symbols().next().map(|symbol| symbol.built_bars),
            None => None,
        }
        .map_or(self.price_label, price_label_of);
        TradePageV1 {
            run_id: self.run_id.clone(),
            price_label: price_label.to_string(),
            total: symbols().map(|symbol| symbol.trades.len()).sum(),
            offset: request.offset,
            trades: symbols()
                .flat_map(|symbol| symbol.trades.iter().map(move |trade| (symbol, trade)))
                .skip(request.offset)
                .take(request.limit.clamp(1, MAX_PAGE_SIZE))
                .map(|(symbol, trade)| TradeRowV1 {
                    exchange: symbol.target.exchange.clone(),
                    symbol: symbol.target.symbol.clone(),
                    built_bars: symbol.built_bars,
                    trade: *trade,
                })
                .collect(),
            trades_cut: self.trades_cut,
            cancelled: self.cancelled,
        }
    }
}

#[derive(Default)]
struct Memory {
    last: Option<KeptRun>,
    /// A run whose window was closed before it ended. Its trades are not kept.
    unwanted: Option<String>,
}

/// The state the application holds: the trades of the last run, and of no other.
#[derive(Default)]
pub struct BacktestState {
    memory: Mutex<Memory>,
}

impl BacktestState {
    fn with<T>(&self, change: impl FnOnce(&mut Memory) -> T) -> T {
        change(&mut self.memory.lock().unwrap_or_else(PoisonError::into_inner))
    }

    /// Lets go of what was kept. A new run starts with this.
    pub fn forget(&self) {
        self.with(|memory| memory.last = None);
    }

    /// Lets go of one run, also when it is still running. A run that is about to end may have
    /// kept its trades already, so both places are looked at.
    pub fn discard(&self, run_id: &str, still_running: bool) -> bool {
        self.with(|memory| {
            let kept = memory.last.take_if(|run| run.run_id == run_id).is_some();
            if still_running {
                memory.unwanted = Some(run_id.to_string());
            }
            kept || still_running
        })
    }

    fn keep(&self, run: KeptRun) {
        self.with(|memory| {
            let unwanted = memory.unwanted.as_ref() == Some(&run.run_id);
            memory.last = (!unwanted).then_some(run);
        });
    }

    fn ended(&self, run_id: &str) {
        self.with(|memory| {
            memory.unwanted.take_if(|unwanted| unwanted == run_id);
        });
    }

    /// A page of the kept trades. They belong to a database: once another one is active, or
    /// its file was replaced, they are let go.
    pub fn page(
        &self,
        request: &TradePageRequestV1,
        active_database: &str,
    ) -> Result<TradePageV1, BacktestErrorV1> {
        self.with(|memory| {
            let kept = memory
                .last
                .as_ref()
                .filter(|run| run.run_id == request.run_id)
                .ok_or_else(|| {
                    error(
                        codes::RUN_NOT_FOUND,
                        "The trades of this run are not kept. Run the backtest again.",
                    )
                })?;
            if active_database != kept.database_identity {
                memory.last = None;
                return Err(error(
                    codes::DATABASE_CHANGED,
                    "The active database has changed. Run the backtest again.",
                ));
            }
            Ok(kept.page(request))
        })
    }
}

fn price_label_of(built_bars: bool) -> &'static str {
    if built_bars {
        BUILT_PRICE_LABEL
    } else {
        ADJUSTED_PRICE_LABEL
    }
}

pub(super) fn error(code: &str, message: impl Into<String>) -> BacktestErrorV1 {
    BacktestErrorV1 {
        code: code.to_string(),
        message: message.into(),
        refusals: Vec::new(),
    }
}

// --- The run -----------------------------------------------------------------------------

/// What happens while a run goes on.
#[derive(Debug)]
pub enum Step<'a> {
    /// So many symbols are finished, whichever they are.
    Done(usize),
    /// The result of a symbol. They come in the order of the list.
    Symbol(usize, &'a SymbolResultV1),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RunLimits {
    pub workers: usize,
    pub kept_trades: usize,
}

/// Adds the symbols of a run up, in the order of the list.
struct Collector {
    tally: Tally,
    counts: SymbolCountsV1,
    trades_with_dividend: usize,
    built: Vec<TargetV1>,
    tested_on_built: usize,
    without_bars: Vec<TargetV1>,
    cut: Vec<TargetV1>,
    kept: Vec<KeptSymbol>,
    kept_trades: usize,
    trade_count: usize,
    limit: usize,
}

impl Collector {
    fn new(requested: usize, limit: usize) -> Self {
        Self {
            tally: Tally::default(),
            counts: SymbolCountsV1 {
                requested,
                ..SymbolCountsV1::default()
            },
            trades_with_dividend: 0,
            built: Vec::new(),
            tested_on_built: 0,
            without_bars: Vec::new(),
            cut: Vec::new(),
            kept: Vec::new(),
            kept_trades: 0,
            trade_count: 0,
            limit,
        }
    }

    /// What the prices behind the figures of the run are.
    fn price_label(&self) -> &'static str {
        match self.tested_on_built {
            0 => ADJUSTED_PRICE_LABEL,
            built if built == self.counts.tested => BUILT_PRICE_LABEL,
            _ => MIXED_PRICE_LABEL,
        }
    }

    fn take(&mut self, run: SymbolRun) {
        let SymbolRun {
            result,
            tally,
            mut trades,
        } = run;
        let target = TargetV1 {
            exchange: result.exchange,
            symbol: result.symbol,
        };
        match result.status {
            SymbolStatusV1::Tested => self.counts.tested += 1,
            SymbolStatusV1::Refused => self.counts.refused += 1,
            SymbolStatusV1::NoBars => {
                self.counts.no_bars += 1;
                self.without_bars.push(target.clone());
            }
        }
        if result.built_bars {
            self.built.push(target.clone());
            self.tested_on_built += usize::from(result.status == SymbolStatusV1::Tested);
        }
        if result.cut {
            self.cut.push(target.clone());
        }
        self.tally.add(&tally);
        self.trades_with_dividend += result.trades_with_dividend;
        self.trade_count += trades.len();
        trades.truncate(self.limit - self.kept_trades);
        trades.shrink_to_fit();
        self.kept_trades += trades.len();
        if !trades.is_empty() {
            self.kept.push(KeptSymbol {
                target,
                built_bars: result.built_bars,
                trades,
            });
        }
    }
}

/// Stops the other workers when one of them breaks, so that the error comes at once.
struct StopOthersOnPanic<'a>(&'a AtomicBool);

impl Drop for StopOthersOnPanic<'_> {
    fn drop(&mut self) {
        if std::thread::panicking() {
            self.0.store(true, Ordering::SeqCst);
        }
    }
}

/// Runs a request over its symbols and answers with the run's figures and its trades. The
/// sequence number of the event is set when it is sent.
pub fn run_symbols<S: BacktestSource + ?Sized>(
    source: &S,
    request: &AdmittedRequest,
    limits: RunLimits,
    cancel: &AtomicBool,
    mut on_step: impl FnMut(Step<'_>),
) -> (BacktestCompleteEventV1, KeptRun) {
    let started = Instant::now();
    let total = request.targets.len();
    let workers = effective_worker_count(limits.workers, total);
    let mut collector = Collector::new(total, limits.kept_trades);
    let mut completed = 0;
    let next = AtomicUsize::new(0);
    let (send, results) = mpsc::channel::<(usize, SymbolRun)>();
    std::thread::scope(|scope| {
        for _ in 0..workers {
            let (send, next) = (send.clone(), &next);
            scope.spawn(move || {
                let _guard = StopOthersOnPanic(cancel);
                loop {
                    let index = next.fetch_add(1, Ordering::SeqCst);
                    let Some(target) = request.targets.get(index) else {
                        break;
                    };
                    // It answers with nothing when the run was cancelled.
                    let Some(run) = run_symbol(source, request, target, cancel) else {
                        break;
                    };
                    if send.send((index, run)).is_err() {
                        break;
                    }
                }
            });
        }
        drop(send);
        let mut take = |index: usize, run: SymbolRun, on_step: &mut dyn FnMut(Step<'_>)| {
            on_step(Step::Symbol(index, &run.result));
            collector.take(run);
        };
        let mut waiting = BTreeMap::new();
        let mut expected = 0;
        for (index, run) in results {
            completed += 1;
            on_step(Step::Done(completed));
            waiting.insert(index, run);
            while let Some(run) = waiting.remove(&expected) {
                take(expected, run, &mut on_step);
                expected += 1;
            }
        }
        // Of a cancelled run, what was finished after a symbol that was not.
        for (index, run) in waiting {
            take(index, run, &mut on_step);
        }
    });

    let cancelled = completed < total;
    let trades_cut = collector.kept_trades < collector.trade_count;
    let price_label = collector.price_label();
    let mut notes = request.notes.clone();
    if collector.tested_on_built > 0 {
        notes.push(format!(
            "{} of the tested symbols use daily bars built from intraday data, which are not \
             adjusted. A split or a bonus looks like a fall there.",
            collector.tested_on_built
        ));
    }
    let complete = BacktestCompleteEventV1 {
        version: CONTRACT_VERSION,
        run_id: request.run_id.clone(),
        sequence: 0,
        database_identity: source.database_identity().to_string(),
        cancelled,
        duration_ms: started.elapsed().as_millis() as u64,
        workers_used: workers,
        price_label: price_label.to_string(),
        notes,
        symbols: collector.counts,
        figures: figures_to_v1(&collector.tally.figures()),
        trades_with_dividend: collector.trades_with_dividend,
        calculated_symbols: calculated_in_order(source, request),
        built_symbols: collector.built,
        symbols_without_bars: collector.without_bars,
        cut_symbols: collector.cut,
        trade_count: collector.trade_count,
        kept_trades: collector.kept_trades,
        trades_cut,
    };
    let kept = KeptRun {
        run_id: request.run_id.clone(),
        database_identity: source.database_identity().to_string(),
        price_label,
        symbols: collector.kept,
        trades_cut,
        cancelled,
    };
    (complete, kept)
}

fn calculated_in_order<S: BacktestSource + ?Sized>(
    source: &S,
    request: &AdmittedRequest,
) -> Vec<TargetV1> {
    let calculated = source.calculated_symbols();
    if calculated.is_empty() {
        return Vec::new();
    }
    let calculated: std::collections::HashSet<String> =
        calculated.iter().map(ScanTarget::key).collect();
    request
        .targets
        .iter()
        .filter(|target| calculated.contains(&target.key()))
        .map(|target| TargetV1 {
            exchange: target.exchange.clone(),
            symbol: target.symbol.clone(),
        })
        .collect()
}

/// Ends the registration of a run, also when something broke on the way. A run that stayed
/// registered would keep every later backtest and scan out.
struct Registration<'a> {
    registry: &'a NativeScanJobRegistry,
    state: &'a BacktestState,
    run_id: &'a str,
}

impl Drop for Registration<'_> {
    fn drop(&mut self) {
        self.registry.unregister(self.run_id);
        self.state.ended(self.run_id);
    }
}

/// Everything around a run that was registered: it announces it, keeps its trades and ends
/// its registration, however the run ends.
#[allow(clippy::too_many_arguments)]
pub fn run_job<S: BacktestSource + ?Sized>(
    registry: &NativeScanJobRegistry,
    state: &BacktestState,
    source: &S,
    request: &AdmittedRequest,
    limits: RunLimits,
    cancel: &RunCancelState,
    sink: &dyn EventSink,
    database_is_the_same: impl Fn() -> bool,
) {
    let registration = Registration {
        registry,
        state,
        run_id: &request.run_id,
    };
    let mut announcer = Announcer {
        sink,
        run_id: &request.run_id,
        database_identity: source.database_identity(),
        sequence: 0,
        last_progress: None,
    };
    let total = request.targets.len();
    let mut database_changed = !database_is_the_same();
    if database_changed {
        cancel.request();
    }
    let mut last_check = Instant::now();
    // A panic is caught, so that the window hears of it.
    let outcome = catch_unwind(AssertUnwindSafe(|| {
        run_symbols(source, request, limits, cancel.flag(), |step| {
            if !database_changed && last_check.elapsed() >= DATABASE_CHECK_INTERVAL {
                last_check = Instant::now();
                database_changed = !database_is_the_same();
                if database_changed {
                    cancel.request();
                }
            }
            match step {
                _ if database_changed => {}
                Step::Done(completed) => announcer.progress(completed, total),
                Step::Symbol(index, result) => announcer.symbol(index, result),
            }
        })
    }));
    let last_event = if database_changed || !database_is_the_same() {
        Err((
            codes::DATABASE_CHANGED,
            "The backtest stopped because the active database changed. It has no result.",
        ))
    } else {
        match outcome {
            Ok((complete, kept)) => {
                state.keep(kept);
                Ok(complete)
            }
            Err(_) => Err((codes::FAILED, "The backtest stopped unexpectedly.")),
        }
    };
    // The run is over before its last event says so. Whoever starts the next one on that
    // event is let in.
    drop(registration);
    match last_event {
        Ok(complete) => announcer.complete(complete),
        Err((code, message)) => announcer.error(code, message),
    }
}
