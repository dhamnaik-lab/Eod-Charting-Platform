//! A run over the list of symbols: its workers, its events, and the memory of its trades.
//!
//! - Workers take the symbols one by one. The results are put in the order of the list
//!   before anything is added up, so they do not depend on the number of workers.
//! - A run is a job of the Scanner's registry, so a backtest and a native scan never run at
//!   the same time, and closing the application cancels either.
//! - The trades stay here. The window asks for a page of them.

use super::admission::{AdmittedRegime, AdmittedRequest};
use super::analytics::build_analytics_for_kept;
use super::baseline::{compute_baselines, SymbolCloses, TradeWindow};
use super::contract::{
    codes, BacktestAnalyticsRequestV1, BacktestAnalyticsV1, BacktestCompleteEventV1,
    BacktestErrorEventV1, BacktestErrorV1, BacktestProgressEventV1, BacktestRequestV1,
    SortDirectionV1, SymbolCountsV1, SymbolFilterV1, SymbolPageRequestV1, SymbolPageV1,
    SymbolResultV1, SymbolSortByV1, SymbolStatusV1, TargetV1, TradeFilterV1, TradePageRequestV1,
    TradePageV1, TradeRowV1, TradeSortByV1, TradeV1, ADJUSTED_PRICE_LABEL,
    ADJUSTED_WITH_DIVIDENDS_PRICE_LABEL, BUILT_PRICE_LABEL, CONTRACT_VERSION, INTRADAY_PRICE_LABEL,
};
use super::figures::{Tally, MIN_TRADES_FOR_RATES};
use super::flags::eval_bar;
use super::intraday::split_by_price_changes;
use super::run::{
    figures_to_v1, read_full_history, run_symbol_with_context, what_is_wrong, BacktestSource,
    CostTotals, RegimeSchedule, SecondaryBars, SymbolRun, MAX_FULL_HISTORY_BARS,
};
use crate::native_scanner::ast::{evaluate_expression, EvalBar, EvalValue, ExprV1, PriceBasisV1};
use crate::native_scanner::job::{
    NativeScanJobRegistry, RunCancelState, DEFAULT_PROGRESS_INTERVAL_MS,
};
use crate::native_scanner::reader::NativeBar;
use crate::native_scanner::scan::{effective_worker_count, ScanTarget};
use std::cmp::Ordering as CmpOrdering;
use std::collections::{BTreeMap, HashSet};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{mpsc, Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

/// The most trades a run keeps for the list. The figures count every trade.
pub const MAX_KEPT_TRADES: usize = 1_000_000;
pub const MAX_PAGE_SIZE: usize = 1_000;
/// The most symbols returned by one page of `page_backtest_symbols`.
pub const MAX_SYMBOL_PAGE_SIZE: usize = 200;
/// The check reads a file, so it is not done for every symbol. The one after the last symbol
/// decides.
const DATABASE_CHECK_INTERVAL: Duration = Duration::from_millis(100);

// --- Events ------------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq)]
pub enum BacktestEvent {
    Progress(BacktestProgressEventV1),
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
pub(super) struct KeptSymbol {
    pub(super) target: TargetV1,
    pub(super) built_bars: bool,
    pub(super) trades: Vec<TradeV1>,
}

#[derive(Debug, Clone, PartialEq)]
pub(super) struct KeptSymbolResult {
    /// Position of the symbol in the run's target list.
    pub(super) index: usize,
    pub(super) calculated: bool,
    pub(super) result: SymbolResultV1,
}

/// The symbol results and trades of a run, in the order of its list and then of time.
#[derive(Debug, Clone, PartialEq)]
pub struct KeptRun {
    pub(super) run_id: String,
    pub(super) database_identity: String,
    pub(super) price_label: &'static str,
    pub(super) include_dividends: bool,
    pub(super) is_intraday: bool,
    pub(super) request: BacktestRequestV1,
    pub(super) complete: BacktestCompleteEventV1,
    pub(super) symbol_results: Vec<KeptSymbolResult>,
    pub(super) symbols: Vec<KeptSymbol>,
    pub(super) trades_cut: bool,
    pub(super) cancelled: bool,
}

impl KeptRun {
    pub fn symbol_results(&self) -> Vec<SymbolResultV1> {
        self.symbol_results
            .iter()
            .map(|entry| entry.result.clone())
            .collect()
    }

    pub fn page_symbols(&self, request: &SymbolPageRequestV1) -> SymbolPageV1 {
        filter_and_page_symbols(
            &self.run_id,
            &self.symbol_results,
            request.filter.unwrap_or_default(),
            request.sort_by.unwrap_or_default(),
            request.direction.unwrap_or_default(),
            request.offset,
            request.limit,
            self.cancelled,
        )
    }

    pub fn analytics(&self) -> BacktestAnalyticsV1 {
        build_analytics_for_kept(self)
    }

    pub fn page_trades(&self, request: &TradePageRequestV1) -> TradePageV1 {
        self.page(request)
    }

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
        .map_or(self.price_label, |built| {
            price_label_of(built, self.include_dividends, self.is_intraday)
        });
        let filter = request.filter.clone().unwrap_or_default();
        let sort_by = request.sort_by.unwrap_or_default();
        let direction = request.direction.unwrap_or_default();
        if matches!(filter, TradeFilterV1::All)
            && sort_by == TradeSortByV1::Chronological
            && direction == SortDirectionV1::Asc
        {
            return TradePageV1 {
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
            };
        }
        let rows: Vec<TradeRowV1> = symbols()
            .flat_map(|symbol| symbol.trades.iter().map(move |trade| (symbol, trade)))
            .map(|(symbol, trade)| TradeRowV1 {
                exchange: symbol.target.exchange.clone(),
                symbol: symbol.target.symbol.clone(),
                built_bars: symbol.built_bars,
                trade: *trade,
            })
            .collect();
        filter_and_page_trades(
            &self.run_id,
            price_label,
            rows,
            &filter,
            sort_by,
            direction,
            request.offset,
            request.limit,
            self.trades_cut,
            self.cancelled,
        )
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

    /// A page of the kept symbols. They belong to a database: once another one is active, or
    /// its file was replaced, they are let go.
    pub fn page_symbols(
        &self,
        request: &SymbolPageRequestV1,
        active_database: &str,
    ) -> Result<SymbolPageV1, BacktestErrorV1> {
        self.with(|memory| {
            let kept = memory
                .last
                .as_ref()
                .filter(|run| run.run_id == request.run_id)
                .ok_or_else(|| {
                    error(
                        codes::RUN_NOT_FOUND,
                        "The results of this run are not kept. Run the backtest again.",
                    )
                })?;
            if active_database != kept.database_identity {
                memory.last = None;
                return Err(error(
                    codes::DATABASE_CHANGED,
                    "The active database has changed. Run the backtest again.",
                ));
            }
            Ok(kept.page_symbols(request))
        })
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

    /// Computes analytics (curves, monthly rollup, histogram, MAE/MFE) directly over the kept
    /// run without keeping a second copy of all trades.
    pub fn analytics(
        &self,
        request: &BacktestAnalyticsRequestV1,
        active_database: &str,
    ) -> Result<BacktestAnalyticsV1, BacktestErrorV1> {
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
            Ok(kept.analytics())
        })
    }

    /// Clones the kept run for saving to disk without holding the state mutex across I/O.
    pub fn snapshot_kept(
        &self,
        run_id: &str,
        active_database: &str,
    ) -> Result<KeptRun, BacktestErrorV1> {
        self.with(|memory| {
            let kept = memory
                .last
                .as_ref()
                .filter(|run| run.run_id == run_id)
                .ok_or_else(|| {
                    error(
                        codes::RUN_NOT_FOUND,
                        "The results of this run are not kept. Run the backtest again.",
                    )
                })?;
            if active_database != kept.database_identity {
                memory.last = None;
                return Err(error(
                    codes::DATABASE_CHANGED,
                    "The active database has changed. Run the backtest again.",
                ));
            }
            Ok(kept.clone())
        })
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) fn filter_and_page_trades(
    run_id: &str,
    price_label: &str,
    rows: Vec<TradeRowV1>,
    filter: &TradeFilterV1,
    sort_by: TradeSortByV1,
    direction: SortDirectionV1,
    offset: usize,
    limit: usize,
    trades_cut: bool,
    cancelled: bool,
) -> TradePageV1 {
    let mut matched: Vec<(usize, TradeRowV1)> = rows
        .into_iter()
        .enumerate()
        .filter(|(_, row)| match filter {
            TradeFilterV1::All => true,
            TradeFilterV1::Wins => row.trade.return_pct.is_some_and(|ret| ret > 0.0),
            TradeFilterV1::Losses => row.trade.return_pct.is_some_and(|ret| ret < 0.0),
            TradeFilterV1::Reason { reason } => row.trade.reason == *reason,
            TradeFilterV1::Symbol { exchange, symbol } => {
                row.exchange.trim().eq_ignore_ascii_case(exchange.trim())
                    && row.symbol.trim().eq_ignore_ascii_case(symbol.trim())
            }
            TradeFilterV1::Year { year } => (row.trade.exit_date / 10_000) == *year,
        })
        .collect();
    matched.sort_by(|left, right| compare_trade_rows(left, right, sort_by, direction));
    let total = matched.len();
    let limit = limit.clamp(1, MAX_PAGE_SIZE);
    let trades = matched
        .into_iter()
        .skip(offset)
        .take(limit)
        .map(|(_, row)| row)
        .collect();
    TradePageV1 {
        run_id: run_id.to_string(),
        price_label: price_label.to_string(),
        total,
        offset,
        trades,
        trades_cut,
        cancelled,
    }
}

fn trade_chrono_key(entry: &(usize, TradeRowV1)) -> (u32, i64, u32, i64, usize) {
    let t = &entry.1.trade;
    (
        t.entry_date,
        t.entry_time_us.unwrap_or(0),
        t.exit_date,
        t.exit_time_us.unwrap_or(0),
        entry.0,
    )
}

fn compare_trade_rows(
    left: &(usize, TradeRowV1),
    right: &(usize, TradeRowV1),
    sort_by: TradeSortByV1,
    direction: SortDirectionV1,
) -> CmpOrdering {
    let primary = match sort_by {
        TradeSortByV1::Chronological => {
            let ord = trade_chrono_key(left).cmp(&trade_chrono_key(right));
            match direction {
                SortDirectionV1::Asc => ord,
                SortDirectionV1::Desc => ord.reverse(),
            }
        }
        TradeSortByV1::ReturnPct => {
            compare_option_f64(left.1.trade.return_pct, right.1.trade.return_pct, direction)
        }
        TradeSortByV1::Profit => {
            compare_option_f64(left.1.trade.profit, right.1.trade.profit, direction)
        }
        TradeSortByV1::BarsHeld => {
            let ord = left.1.trade.bars_held.cmp(&right.1.trade.bars_held);
            match direction {
                SortDirectionV1::Asc => ord,
                SortDirectionV1::Desc => ord.reverse(),
            }
        }
        TradeSortByV1::MaePct => {
            compare_option_f64(left.1.trade.mae_pct, right.1.trade.mae_pct, direction)
        }
        TradeSortByV1::MfePct => {
            compare_option_f64(left.1.trade.mfe_pct, right.1.trade.mfe_pct, direction)
        }
        TradeSortByV1::Symbol => {
            let ord = left
                .1
                .symbol
                .to_ascii_uppercase()
                .cmp(&right.1.symbol.to_ascii_uppercase())
                .then_with(|| {
                    left.1
                        .exchange
                        .to_ascii_uppercase()
                        .cmp(&right.1.exchange.to_ascii_uppercase())
                })
                .then_with(|| left.1.symbol.cmp(&right.1.symbol))
                .then_with(|| left.1.exchange.cmp(&right.1.exchange));
            match direction {
                SortDirectionV1::Asc => ord,
                SortDirectionV1::Desc => ord.reverse(),
            }
        }
    };
    primary.then_with(|| trade_chrono_key(left).cmp(&trade_chrono_key(right)))
}

#[allow(clippy::too_many_arguments)]
pub(super) fn filter_and_page_symbols(
    run_id: &str,
    symbol_results: &[KeptSymbolResult],
    filter: SymbolFilterV1,
    sort_by: SymbolSortByV1,
    direction: SortDirectionV1,
    offset: usize,
    limit: usize,
    cancelled: bool,
) -> SymbolPageV1 {
    let mut matched: Vec<&KeptSymbolResult> = symbol_results
        .iter()
        .filter(|entry| match filter {
            SymbolFilterV1::All => true,
            SymbolFilterV1::Tested => entry.result.status == SymbolStatusV1::Tested,
            SymbolFilterV1::NotTested => entry.result.status != SymbolStatusV1::Tested,
            SymbolFilterV1::BuiltBars => entry.result.built_bars,
            SymbolFilterV1::Cut => entry.result.cut,
            SymbolFilterV1::Calculated => entry.calculated,
        })
        .collect();
    matched.sort_by(|left, right| compare_symbol_results(left, right, sort_by, direction));
    let total = matched.len();
    let limit = limit.clamp(1, MAX_SYMBOL_PAGE_SIZE);
    let symbols = matched
        .into_iter()
        .skip(offset)
        .take(limit)
        .map(|entry| entry.result.clone())
        .collect();
    SymbolPageV1 {
        run_id: run_id.to_string(),
        total,
        offset,
        symbols,
        cancelled,
    }
}

fn price_label_of(built_bars: bool, include_dividends: bool, is_intraday: bool) -> &'static str {
    if is_intraday {
        INTRADAY_PRICE_LABEL
    } else if built_bars {
        BUILT_PRICE_LABEL
    } else if include_dividends {
        ADJUSTED_WITH_DIVIDENDS_PRICE_LABEL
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

fn compare_symbol_results(
    left: &KeptSymbolResult,
    right: &KeptSymbolResult,
    sort_by: SymbolSortByV1,
    direction: SortDirectionV1,
) -> CmpOrdering {
    let primary = match sort_by {
        SymbolSortByV1::ListOrder => match direction {
            SortDirectionV1::Asc => left.index.cmp(&right.index),
            SortDirectionV1::Desc => right.index.cmp(&left.index),
        },
        SymbolSortByV1::TotalProfit => compare_option_f64(
            left.result.figures.as_ref().map(|fig| fig.total_profit),
            right.result.figures.as_ref().map(|fig| fig.total_profit),
            direction,
        ),
        SymbolSortByV1::ClosedTrades => compare_option_u64(
            left.result.figures.as_ref().map(|fig| fig.closed_trades),
            right.result.figures.as_ref().map(|fig| fig.closed_trades),
            direction,
        ),
        SymbolSortByV1::Name => {
            let ordering = left
                .result
                .symbol
                .to_ascii_uppercase()
                .cmp(&right.result.symbol.to_ascii_uppercase())
                .then_with(|| {
                    left.result
                        .exchange
                        .to_ascii_uppercase()
                        .cmp(&right.result.exchange.to_ascii_uppercase())
                })
                .then_with(|| left.result.symbol.cmp(&right.result.symbol))
                .then_with(|| left.result.exchange.cmp(&right.result.exchange));
            match direction {
                SortDirectionV1::Asc => ordering,
                SortDirectionV1::Desc => ordering.reverse(),
            }
        }
    };
    primary.then_with(|| left.index.cmp(&right.index))
}

fn compare_option_f64(
    left: Option<f64>,
    right: Option<f64>,
    direction: SortDirectionV1,
) -> CmpOrdering {
    match (left, right) {
        (Some(a), Some(b)) => {
            let ordering = a.total_cmp(&b);
            match direction {
                SortDirectionV1::Asc => ordering,
                SortDirectionV1::Desc => ordering.reverse(),
            }
        }
        (Some(_), None) => CmpOrdering::Less,
        (None, Some(_)) => CmpOrdering::Greater,
        (None, None) => CmpOrdering::Equal,
    }
}

fn compare_option_u64(
    left: Option<u64>,
    right: Option<u64>,
    direction: SortDirectionV1,
) -> CmpOrdering {
    match (left, right) {
        (Some(a), Some(b)) => {
            let ordering = a.cmp(&b);
            match direction {
                SortDirectionV1::Asc => ordering,
                SortDirectionV1::Desc => ordering.reverse(),
            }
        }
        (Some(_), None) => CmpOrdering::Less,
        (None, Some(_)) => CmpOrdering::Greater,
        (None, None) => CmpOrdering::Equal,
    }
}

// --- The run -----------------------------------------------------------------------------

/// What happens while a run goes on.
#[derive(Debug)]
pub enum Step {
    /// So many symbols are finished, whichever they are.
    Done(usize),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RunLimits {
    pub workers: usize,
    pub kept_trades: usize,
}

#[derive(Default)]
struct BasisBucket {
    tally: Tally,
    tested: usize,
    trades_with_dividend: usize,
    dividends_unpriced: usize,
    entries_under_turnover: u64,
    entries_blocked_by_regime: u64,
    entries_outside_price_filter: u64,
    entries_missing_atr: u64,
    conflicting_long_short_signals: u64,
    entries_after_square_off: u64,
    unclosed_day_trades: u64,
    unclosed_day_value: f64,
    stopped_trading_trades: u64,
    stopped_trading_profit: f64,
    price_only_return_sum: f64,
    price_only_closed_count: u64,
    gross_profit_sum: f64,
    charges_paid_sum: f64,
    slippage_cost_sum: f64,
    bh_returns: Vec<f64>,
    closes: Vec<SymbolCloses>,
    trade_windows: Vec<TradeWindow>,
}

/// Adds the symbols of a run up, in the order of the list.
struct Collector {
    adjusted: BasisBucket,
    built: BasisBucket,
    counts: SymbolCountsV1,
    built_count: usize,
    without_bars_count: usize,
    cut_count: usize,
    symbol_results: Vec<KeptSymbolResult>,
    kept: Vec<KeptSymbol>,
    kept_trades: usize,
    trade_count: usize,
    limit: usize,
}

impl Collector {
    fn new(requested: usize, limit: usize) -> Self {
        Self {
            adjusted: BasisBucket::default(),
            built: BasisBucket::default(),
            counts: SymbolCountsV1 {
                requested,
                ..SymbolCountsV1::default()
            },
            built_count: 0,
            without_bars_count: 0,
            cut_count: 0,
            symbol_results: Vec::with_capacity(requested.min(4_096)),
            kept: Vec::new(),
            kept_trades: 0,
            trade_count: 0,
            limit,
        }
    }

    fn take(&mut self, index: usize, run: SymbolRun) {
        let SymbolRun {
            result,
            tally,
            mut trades,
            closes,
            trade_windows,
            stopped_trading_trades,
            stopped_trading_profit,
            price_only_return_sum,
            price_only_closed_count,
            cost_totals,
        } = run;
        let target = TargetV1 {
            exchange: result.exchange.clone(),
            symbol: result.symbol.clone(),
        };
        let is_tested = result.status == SymbolStatusV1::Tested;
        match result.status {
            SymbolStatusV1::Tested => self.counts.tested += 1,
            SymbolStatusV1::Refused => self.counts.refused += 1,
            SymbolStatusV1::NoBars => {
                self.counts.no_bars += 1;
                self.without_bars_count += 1;
            }
        }
        if result.built_bars {
            self.built_count += 1;
        }
        if result.cut {
            self.cut_count += 1;
        }
        if is_tested {
            let had_adjusted = self.adjusted.tested > 0;
            let bucket = if result.built_bars {
                &mut self.built
            } else {
                &mut self.adjusted
            };
            bucket.tested += 1;
            bucket.tally.add_with_symbol_index(&tally, index as u32);
            bucket.trades_with_dividend += result.trades_with_dividend;
            bucket.dividends_unpriced += result.dividends_unpriced;
            bucket.entries_under_turnover += result.entries_under_turnover;
            bucket.entries_blocked_by_regime += result.entries_blocked_by_regime;
            bucket.entries_outside_price_filter += result.entries_outside_price_filter;
            bucket.entries_missing_atr += u64::from(result.entries_missing_atr);
            bucket.conflicting_long_short_signals += result.conflicting_long_short_signals;
            bucket.entries_after_square_off += result.entries_after_square_off;
            bucket.unclosed_day_trades += result.unclosed_day_trades;
            bucket.unclosed_day_value += result.unclosed_day_value;
            bucket.stopped_trading_trades += stopped_trading_trades;
            bucket.stopped_trading_profit += stopped_trading_profit;
            bucket.price_only_return_sum += price_only_return_sum;
            bucket.price_only_closed_count += price_only_closed_count;
            bucket.gross_profit_sum += cost_totals.gross_profit;
            bucket.charges_paid_sum += cost_totals.charges_paid;
            bucket.slippage_cost_sum += cost_totals.slippage_cost;
            if let Some(bh) = result.buy_and_hold {
                bucket.bh_returns.push(bh.return_pct);
            }
            // Built-bar closes are only needed if every tested symbol turns out to be on built bars.
            if !result.built_bars || !had_adjusted {
                if let Some(closes) = closes {
                    bucket.closes.push(closes);
                }
                bucket.trade_windows.extend(trade_windows);
            }
            if !result.built_bars && !had_adjusted {
                // Once at least one adjusted symbol is tested, built-bar symbols are excluded
                // from the run's tally and baselines (decision E1), so drop their closes now.
                self.built.closes.clear();
                self.built.closes.shrink_to_fit();
                self.built.trade_windows.clear();
                self.built.trade_windows.shrink_to_fit();
            }
        }
        self.trade_count += trades.len();
        trades.truncate(self.limit - self.kept_trades);
        trades.shrink_to_fit();
        self.kept_trades += trades.len();
        let built_bars = result.built_bars;
        if !trades.is_empty() {
            self.kept.push(KeptSymbol {
                target,
                built_bars,
                trades,
            });
        }
        self.symbol_results.push(KeptSymbolResult {
            index,
            calculated: false,
            result,
        });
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

/// Evaluates a regime expression as a boolean state series (true on every bar where it holds,
/// NOT rising-edge entry events).
fn evaluate_regime_states(
    expression: &ExprV1,
    bars: &[NativeBar],
) -> Result<Vec<Option<bool>>, String> {
    let eval_bars: Vec<EvalBar> = bars
        .iter()
        .map(|bar| EvalBar {
            date: bar.date,
            open: bar.open,
            high: bar.high,
            low: bar.low,
            close: bar.close,
            volume: bar.volume,
        })
        .collect();
    match evaluate_expression(expression, &eval_bars)? {
        EvalValue::Boolean(values) => Ok(values),
        EvalValue::Numeric(_) => {
            Err("The regime formula gives a number, not true/false.".to_string())
        }
    }
}

/// Loads and evaluates the market regime benchmark once for the entire run (Phase V5).
fn load_regime_schedule<S: BacktestSource + ?Sized>(
    source: &S,
    request: &AdmittedRequest,
    regime: &AdmittedRegime,
    cancel: &AtomicBool,
) -> Result<Option<RegimeSchedule>, String> {
    if let Some(intraday) = &request.intraday {
        let Some(data) = source
            .intraday_bars(
                &regime.benchmark,
                &intraday.time_frame,
                request.to_date,
                intraday.square_off_minute,
                cancel,
            )
            .map_err(|(_status, message)| {
                format!(
                    "Regime benchmark {}:{} cannot be read: {message}",
                    regime.benchmark.exchange, regime.benchmark.symbol
                )
            })?
        else {
            return Ok(None);
        };
        if data.bars.is_empty() {
            return Err(format!(
                "Regime benchmark {}:{} has no intraday bars.",
                regime.benchmark.exchange, regime.benchmark.symbol
            ));
        }
        if let Some(reason) = data.bars.iter().find_map(|b| what_is_wrong(&b.bar)) {
            return Err(format!(
                "Regime benchmark {}:{} cannot be used: {reason}",
                regime.benchmark.exchange, regime.benchmark.symbol
            ));
        }
        let mut map = BTreeMap::new();
        for segment in split_by_price_changes(&data.bars, &data.price_change_dates) {
            if cancel.load(Ordering::SeqCst) {
                return Ok(None);
            }
            let seg_native: Vec<_> = segment.iter().map(|b| b.bar.clone()).collect();
            let states = evaluate_regime_states(&regime.expression, &seg_native)?;
            for (bar, allow) in segment.iter().zip(states.iter()) {
                map.insert(bar.start_us, *allow == Some(true));
            }
        }
        Ok(Some(RegimeSchedule::Intraday(map)))
    } else {
        let Some(bars) = read_full_history(
            source,
            &regime.benchmark,
            PriceBasisV1::Adjusted,
            request.to_date,
            MAX_FULL_HISTORY_BARS,
            None,
            cancel,
        )
        .map_err(|message| {
            format!(
                "Regime benchmark {}:{} cannot be read: {message}",
                regime.benchmark.exchange, regime.benchmark.symbol
            )
        })?
        else {
            return Ok(None);
        };
        if bars.is_empty() {
            return Err(format!(
                "Regime benchmark {}:{} has no bars.",
                regime.benchmark.exchange, regime.benchmark.symbol
            ));
        }
        if let Some(reason) = bars.iter().find_map(what_is_wrong) {
            return Err(format!(
                "Regime benchmark {}:{} cannot be used: {reason}",
                regime.benchmark.exchange, regime.benchmark.symbol
            ));
        }
        if cancel.load(Ordering::SeqCst) {
            return Ok(None);
        }
        let states = evaluate_regime_states(&regime.expression, &bars)?;
        let mut map = BTreeMap::new();
        for (bar, allow) in bars.iter().zip(states.iter()) {
            map.insert(bar.date, *allow == Some(true));
        }
        Ok(Some(RegimeSchedule::Daily(map)))
    }
}

/// Loads the optional secondary peer symbol once for the entire run (Phase ICT-4).
/// Missing dates/timestamps remain absent so downstream alignment fails closed.
fn load_secondary_bars<S: BacktestSource + ?Sized>(
    source: &S,
    request: &AdmittedRequest,
    target: &ScanTarget,
    cancel: &AtomicBool,
) -> Result<Option<SecondaryBars>, String> {
    if let Some(intraday) = &request.intraday {
        let Some(data) = source
            .intraday_bars(
                target,
                &intraday.time_frame,
                request.to_date,
                intraday.square_off_minute,
                cancel,
            )
            .map_err(|(_status, message)| {
                format!(
                    "Secondary symbol {}:{} cannot be read: {message}",
                    target.exchange, target.symbol
                )
            })?
        else {
            return Ok(None);
        };
        if data.bars.is_empty() {
            return Err(format!(
                "Secondary symbol {}:{} has no intraday bars.",
                target.exchange, target.symbol
            ));
        }
        if let Some(reason) = data.bars.iter().find_map(|b| what_is_wrong(&b.bar)) {
            return Err(format!(
                "Secondary symbol {}:{} cannot be used: {reason}",
                target.exchange, target.symbol
            ));
        }
        let mut map = BTreeMap::new();
        for bar in &data.bars {
            map.insert(bar.start_us, eval_bar(&bar.bar));
        }
        Ok(Some(SecondaryBars::Intraday(map)))
    } else {
        let Some(bars) = read_full_history(
            source,
            target,
            PriceBasisV1::Adjusted,
            request.to_date,
            MAX_FULL_HISTORY_BARS,
            None,
            cancel,
        )
        .map_err(|message| {
            format!(
                "Secondary symbol {}:{} cannot be read: {message}",
                target.exchange, target.symbol
            )
        })?
        else {
            return Ok(None);
        };
        if bars.is_empty() {
            return Err(format!(
                "Secondary symbol {}:{} has no bars.",
                target.exchange, target.symbol
            ));
        }
        if let Some(reason) = bars.iter().find_map(what_is_wrong) {
            return Err(format!(
                "Secondary symbol {}:{} cannot be used: {reason}",
                target.exchange, target.symbol
            ));
        }
        let mut map = BTreeMap::new();
        for bar in &bars {
            map.insert(bar.date, eval_bar(bar));
        }
        Ok(Some(SecondaryBars::Daily(map)))
    }
}

fn refused_symbol_run(request: &AdmittedRequest, target: &ScanTarget, message: &str) -> SymbolRun {
    let price_label = if request.intraday.is_some() {
        INTRADAY_PRICE_LABEL
    } else if request.include_dividends {
        ADJUSTED_WITH_DIVIDENDS_PRICE_LABEL
    } else {
        ADJUSTED_PRICE_LABEL
    };
    SymbolRun {
        result: SymbolResultV1 {
            exchange: target.exchange.clone(),
            symbol: target.symbol.clone(),
            status: SymbolStatusV1::Refused,
            message: Some(message.to_string()),
            price_label: price_label.to_string(),
            built_bars: false,
            cut: false,
            stopped_trading: false,
            first_date: None,
            last_date: None,
            test_bars: 0,
            trade_count: 0,
            entries_under_turnover: 0,
            entries_blocked_by_regime: 0,
            entries_outside_price_filter: 0,
            entries_missing_atr: 0,
            conflicting_long_short_signals: 0,
            entries_after_square_off: 0,
            unclosed_day_trades: 0,
            unclosed_day_value: 0.0,
            market_utc_offset_minutes: None,
            trades_with_dividend: 0,
            dividends_unpriced: 0,
            figures: None,
            buy_and_hold: None,
        },
        tally: Tally::default(),
        trades: Vec::new(),
        closes: None,
        trade_windows: Vec::new(),
        stopped_trading_trades: 0,
        stopped_trading_profit: 0.0,
        price_only_return_sum: 0.0,
        price_only_closed_count: 0,
        cost_totals: CostTotals::default(),
    }
}

/// Runs a request over its symbols and answers with the run's figures and its trades. The
/// sequence number of the event is set when it is sent.
pub fn run_symbols<S: BacktestSource + ?Sized>(
    source: &S,
    request: &AdmittedRequest,
    limits: RunLimits,
    cancel: &AtomicBool,
    mut on_step: impl FnMut(Step),
) -> (BacktestCompleteEventV1, KeptRun) {
    let started = Instant::now();
    let total = request.targets.len();
    let workers = effective_worker_count(limits.workers, total);
    let mut collector = Collector::new(total, limits.kept_trades);
    let mut completed = 0;

    let regime_schedule: Option<Arc<RegimeSchedule>> = match &request.regime {
        Some(regime) => match load_regime_schedule(source, request, regime, cancel) {
            Ok(Some(schedule)) => Some(Arc::new(schedule)),
            Ok(None) => None,
            Err(message) => {
                for (index, target) in request.targets.iter().enumerate() {
                    collector.take(index, refused_symbol_run(request, target, &message));
                    completed += 1;
                    on_step(Step::Done(completed));
                }
                None
            }
        },
        None => None,
    };
    let regime_failed =
        request.regime.is_some() && regime_schedule.is_none() && completed == total && total > 0;
    let regime_cancelled = request.regime.is_some() && regime_schedule.is_none() && !regime_failed;

    let secondary_bars: Option<Arc<SecondaryBars>> = if !regime_failed && !regime_cancelled {
        match &request.secondary_symbol {
            Some(target) => match load_secondary_bars(source, request, target, cancel) {
                Ok(Some(peer)) => Some(Arc::new(peer)),
                Ok(None) => None,
                Err(message) => {
                    for (index, tgt) in request.targets.iter().enumerate() {
                        collector.take(index, refused_symbol_run(request, tgt, &message));
                        completed += 1;
                        on_step(Step::Done(completed));
                    }
                    None
                }
            },
            None => None,
        }
    } else {
        None
    };
    let secondary_failed = !regime_failed
        && !regime_cancelled
        && request.secondary_symbol.is_some()
        && secondary_bars.is_none()
        && completed == total
        && total > 0;
    let secondary_cancelled = !regime_failed
        && !regime_cancelled
        && request.secondary_symbol.is_some()
        && secondary_bars.is_none()
        && !secondary_failed;

    if !regime_failed && !regime_cancelled && !secondary_failed && !secondary_cancelled {
        let next = AtomicUsize::new(0);
        let (send, results) = mpsc::channel::<(usize, SymbolRun)>();
        let regime_ref = regime_schedule.as_deref();
        let secondary_ref = secondary_bars.as_deref();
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
                        let Some(run) = run_symbol_with_context(
                            source,
                            request,
                            target,
                            regime_ref,
                            secondary_ref,
                            cancel,
                        ) else {
                            break;
                        };
                        if send.send((index, run)).is_err() {
                            break;
                        }
                    }
                });
            }
            drop(send);
            let mut waiting = BTreeMap::new();
            let mut expected = 0;
            for (index, run) in results {
                completed += 1;
                on_step(Step::Done(completed));
                waiting.insert(index, run);
                while let Some(run) = waiting.remove(&expected) {
                    collector.take(expected, run);
                    expected += 1;
                }
            }
            // Of a cancelled run, what was finished after a symbol that was not.
            for (index, run) in waiting {
                collector.take(index, run);
            }
        });
    }

    let cancelled = completed < total;
    let trades_cut = collector.kept_trades < collector.trade_count;
    let is_intraday = request.intraday.is_some();
    let use_built = !is_intraday && collector.adjusted.tested == 0 && collector.built.tested > 0;
    let (counted, built_symbols_excluded, price_label) = if is_intraday {
        (collector.adjusted, 0, INTRADAY_PRICE_LABEL)
    } else if use_built {
        (collector.built, 0, BUILT_PRICE_LABEL)
    } else {
        (
            collector.adjusted,
            collector.built.tested,
            if request.include_dividends {
                ADJUSTED_WITH_DIVIDENDS_PRICE_LABEL
            } else {
                ADJUSTED_PRICE_LABEL
            },
        )
    };

    let calculated_keys: HashSet<String> = source
        .calculated_symbols()
        .iter()
        .map(ScanTarget::key)
        .collect();
    let mut calculated_symbols = 0_usize;
    if !calculated_keys.is_empty() {
        for entry in &mut collector.symbol_results {
            let key = format!("{}:{}", entry.result.exchange, entry.result.symbol);
            if calculated_keys.contains(&key) {
                entry.calculated = true;
                calculated_symbols += 1;
            }
        }
    }

    let baselines = if cancelled || is_intraday {
        None
    } else {
        Some(compute_baselines(
            &counted.bh_returns,
            counted.closes,
            &counted.trade_windows,
            &request.rules,
            workers,
        ))
    };

    let mut notes = request.notes.clone();
    if built_symbols_excluded > 0 {
        notes.push(format!(
            "{built_symbols_excluded} of the tested symbols use daily bars built from intraday \
             data, which are not adjusted. They are shown in the symbol table and left out of \
             the run's figures and baselines."
        ));
    } else if use_built {
        notes.push(format!(
            "{} of the tested symbols use daily bars built from intraday data, which are not \
             adjusted. A split or a bonus looks like a fall there.",
            counted.tested
        ));
    }
    let figures = figures_to_v1(&counted.tally.figures());
    let total_profit_if_stopped_worthless = (counted.stopped_trading_trades > 0).then(|| {
        figures.total_profit
            - counted.stopped_trading_profit
            - (counted.stopped_trading_trades as f64) * request.rules.trade_amount
    });
    let price_only_average_return_pct = (request.include_dividends
        && !use_built
        && counted.price_only_closed_count >= u64::from(MIN_TRADES_FOR_RATES))
    .then(|| counted.price_only_return_sum / counted.price_only_closed_count as f64);
    let has_detailed_costs = request.rules.has_detailed_costs() && figures.closed_trades > 0;
    let complete = BacktestCompleteEventV1 {
        version: CONTRACT_VERSION,
        run_id: request.run_id.clone(),
        sequence: 0,
        database_identity: source.database_identity().to_string(),
        cancelled,
        duration_ms: started.elapsed().as_millis() as u64,
        workers_used: workers,
        price_label: price_label.to_string(),
        time_frame: request.intraday.as_ref().map(|i| i.time_frame.clone()),
        square_off_minute: request.intraday.as_ref().map(|i| i.square_off_minute),
        notes,
        symbols: collector.counts,
        figures,
        baselines,
        entries_under_turnover: counted.entries_under_turnover,
        entries_blocked_by_regime: counted.entries_blocked_by_regime,
        entries_outside_price_filter: counted.entries_outside_price_filter,
        entries_missing_atr: counted.entries_missing_atr,
        conflicting_long_short_signals: counted.conflicting_long_short_signals,
        entries_after_square_off: counted.entries_after_square_off,
        unclosed_day_trades: counted.unclosed_day_trades,
        unclosed_day_value: counted.unclosed_day_value,
        trades_with_dividend: counted.trades_with_dividend,
        dividends_unpriced: counted.dividends_unpriced,
        price_only_average_return_pct,
        calculated_symbols,
        built_symbols: collector.built_count,
        built_symbols_excluded,
        symbols_without_bars: collector.without_bars_count,
        cut_symbols: collector.cut_count,
        inactive_without_series_skipped: request.inactive_without_series_skipped,
        stopped_trading_trades: counted.stopped_trading_trades,
        stopped_trading_profit: counted.stopped_trading_profit,
        total_profit_if_stopped_worthless,
        total_gross_profit: has_detailed_costs.then_some(counted.gross_profit_sum),
        total_charges_paid: has_detailed_costs.then_some(counted.charges_paid_sum),
        total_slippage_cost: has_detailed_costs.then_some(counted.slippage_cost_sum),
        trade_count: collector.trade_count,
        kept_trades: collector.kept_trades,
        trades_cut,
    };
    let kept = KeptRun {
        run_id: request.run_id.clone(),
        database_identity: source.database_identity().to_string(),
        price_label,
        include_dividends: request.include_dividends,
        is_intraday,
        request: request.original_request.clone(),
        complete: complete.clone(),
        symbol_results: collector.symbol_results,
        symbols: collector.kept,
        trades_cut,
        cancelled,
    };
    (complete, kept)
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
