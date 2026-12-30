//! One symbol: read its bars, flag them, simulate, and add the figures up.
//!
//! Flags, trades and figures all come from one read of the canonical adjusted prices. The
//! raw prices are read a second time, only for a symbol with trades, and only to stand
//! beside them.

use super::admission::{calendar_date, AdmittedRequest};
use super::baseline::{SymbolCloses, TradeWindow};
use super::contract::{
    BuyAndHoldV1, ExitBreakdownEntryV1, ExitReasonV1, FiguresV1, PositionSideV1, RatesV1,
    RawPriceOfV1, SymbolResultV1, SymbolStatusV1, TradeV1, ADJUSTED_PRICE_LABEL,
    ADJUSTED_WITH_DIVIDENDS_PRICE_LABEL, BUILT_PRICE_LABEL, TOO_FEW_TO_JUDGE,
};
use super::figures::{ClosedTrade, Counts, ExitKind, Figures, Rates, Tally};
use super::flags::{flags_for_with_secondary, wilder_atr_for_bars, FlagContext};
use super::intraday::{run_intraday_symbol, IntradayBar, IntradaySymbolBars};
use super::simulator::{
    gain_between, gain_between_for_side, gain_breakdown_for_side, has_range, simulate_unless,
    ExitReason, Gain, PositionSide, SimBar, SimFlags, SimResult, SimRules, Trade,
};
use crate::database::adjusted_eod::{CANONICAL_INCLUDE_DIVIDENDS, CANONICAL_INCLUDE_RIGHTS};
use crate::database::{read_backtest_symbol_facts, read_exchange_last_trade_date, DividendFact};
use crate::native_scanner::ast::{EvalBar, PriceBasisV1};
use crate::native_scanner::database_source::ReadOnlyDatabaseSource;
use crate::native_scanner::reader::{NativeBar, MAX_WINDOW_BARS};
use crate::native_scanner::scan::{ScanDataSource, ScanTarget};
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};

/// Pre-evaluated market regime gate loaded once per run (Phase V5, decision F5).
/// Missing dates/bars always evaluate to `false` (block entry, never exit).
#[derive(Debug, Clone)]
pub(crate) enum RegimeSchedule {
    Daily(BTreeMap<u32, bool>),
    Intraday(BTreeMap<i64, bool>),
}

impl RegimeSchedule {
    pub(crate) fn allows_date(&self, date: u32) -> bool {
        match self {
            Self::Daily(map) => map.get(&date).copied().unwrap_or(false),
            Self::Intraday(_) => false,
        }
    }

    pub(crate) fn allows_intraday(&self, start_us: i64) -> bool {
        match self {
            Self::Intraday(map) => map.get(&start_us).copied().unwrap_or(false),
            Self::Daily(_) => false,
        }
    }
}

/// Pre-loaded secondary peer bars keyed strictly by `YYYYMMDD` date (daily) or UTC `start_us`
/// (intraday). Missing dates/timestamps always map to `None` (zero forward-fill, Phase ICT-4).
#[derive(Debug, Clone)]
pub(crate) enum SecondaryBars {
    Daily(BTreeMap<u32, EvalBar>),
    Intraday(BTreeMap<i64, EvalBar>),
}

impl SecondaryBars {
    pub(crate) fn align_daily(&self, bars: &[NativeBar]) -> Vec<Option<EvalBar>> {
        match self {
            Self::Daily(map) => bars.iter().map(|bar| map.get(&bar.date).copied()).collect(),
            Self::Intraday(_) => vec![None; bars.len()],
        }
    }

    pub(crate) fn align_intraday(&self, bars: &[IntradayBar]) -> Vec<Option<EvalBar>> {
        match self {
            Self::Intraday(map) => bars
                .iter()
                .map(|bar| map.get(&bar.start_us).copied())
                .collect(),
            Self::Daily(_) => vec![None; bars.len()],
        }
    }
}

/// Maximum bars read per symbol across pages of `MAX_WINDOW_BARS`.
pub const MAX_FULL_HISTORY_BARS: usize = 20_000;

/// Calendar days after a symbol's last bar before it counts as having stopped trading (E6).
pub const STOPPED_TRADING_CALENDAR_DAYS: i64 = 90;

/// What a run reads. The database in the application, made-up bars in tests.
pub trait BacktestSource: Sync {
    fn database_identity(&self) -> &str;

    /// The bars of a symbol up to a date, oldest first, at most `most` of them: the newest.
    fn bars(
        &self,
        target: &ScanTarget,
        basis: PriceBasisV1,
        up_to: Option<u32>,
        most: usize,
    ) -> Result<Vec<NativeBar>, String>;

    fn facts(&self, target: &ScanTarget) -> Result<SymbolFacts, String>;

    /// The newest `last_trade_date` in `adjusted_eod_sync_state` for `exchange`, capped at `up_to`.
    fn exchange_last_date(
        &self,
        _exchange: &str,
        _up_to: Option<u32>,
    ) -> Result<Option<u32>, String> {
        Ok(None)
    }

    /// The symbols read so far whose adjusted prices were calculated, because their adjusted
    /// file was not current.
    fn calculated_symbols(&self) -> Vec<ScanTarget>;

    /// Reads stored intraday bars for one symbol (used only when `request.intraday.is_some()`).
    fn intraday_bars(
        &self,
        _target: &ScanTarget,
        _time_frame: &str,
        _to_date: Option<u32>,
        _square_off_minute: u32,
        _cancel: &AtomicBool,
    ) -> Result<Option<IntradaySymbolBars>, (SymbolStatusV1, String)> {
        Err((
            SymbolStatusV1::Refused,
            "Intraday bars are not available from this source.".to_string(),
        ))
    }
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct SymbolFacts {
    /// The daily bars are the ones built from intraday data, which are not adjusted.
    pub built_bars: bool,
    /// Dividend events (date + unadjusted cash amount per share), rising by date.
    pub dividends: Vec<DividendFact>,
}

/// Reads through the Scanner's read-only source, with a connection for each worker.
pub struct DatabaseBacktestSource {
    folder: PathBuf,
    source: ReadOnlyDatabaseSource,
}

impl DatabaseBacktestSource {
    pub(crate) fn new(folder: PathBuf, source: ReadOnlyDatabaseSource) -> Self {
        Self { folder, source }
    }
}

impl BacktestSource for DatabaseBacktestSource {
    fn database_identity(&self) -> &str {
        self.source.identity()
    }

    fn bars(
        &self,
        target: &ScanTarget,
        basis: PriceBasisV1,
        up_to: Option<u32>,
        most: usize,
    ) -> Result<Vec<NativeBar>, String> {
        let up_to = up_to
            .map(|date| {
                calendar_date(date)
                    .map(|date| date.format("%Y-%m-%d").to_string())
                    .ok_or_else(|| format!("{date} is not a date."))
            })
            .transpose()?;
        let adjusted = basis == PriceBasisV1::Adjusted;
        self.source.load_bars(
            target,
            up_to.as_deref(),
            most,
            basis,
            adjusted && CANONICAL_INCLUDE_DIVIDENDS,
            adjusted && CANONICAL_INCLUDE_RIGHTS,
        )
    }

    fn facts(&self, target: &ScanTarget) -> Result<SymbolFacts, String> {
        let connection = self.source.connection_for_current_thread()?;
        let connection = connection
            .lock()
            .map_err(|_| "The database connection of this worker is broken.".to_string())?;
        let facts = read_backtest_symbol_facts(
            &self.folder,
            &connection,
            &target.symbol,
            &target.exchange,
        )?;
        Ok(SymbolFacts {
            built_bars: facts.built_bars,
            dividends: facts.dividends,
        })
    }

    fn exchange_last_date(
        &self,
        exchange: &str,
        up_to: Option<u32>,
    ) -> Result<Option<u32>, String> {
        let connection = self.source.connection_for_current_thread()?;
        let connection = connection
            .lock()
            .map_err(|_| "The database connection of this worker is broken.".to_string())?;
        read_exchange_last_trade_date(&connection, exchange, up_to)
    }

    fn calculated_symbols(&self) -> Vec<ScanTarget> {
        self.source.calculated_targets()
    }
}

/// Number of bars averaged for the turnover entry filter.
pub const TURNOVER_FILTER_WINDOW: usize = 20;

/// Aggregate gross/charges/slippage totals across a symbol's closed trades (Phase V4).
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct CostTotals {
    pub gross_profit: f64,
    pub charges_paid: f64,
    pub slippage_cost: f64,
}

/// Everything a run keeps of one symbol.
#[derive(Debug, Clone, PartialEq)]
pub struct SymbolRun {
    pub result: SymbolResultV1,
    pub tally: Tally,
    pub trades: Vec<TradeV1>,
    pub closes: Option<SymbolCloses>,
    pub trade_windows: Vec<TradeWindow>,
    pub stopped_trading_trades: u64,
    pub stopped_trading_profit: f64,
    pub price_only_return_sum: f64,
    pub price_only_closed_count: u64,
    pub cost_totals: CostTotals,
}

/// Tests one symbol. `None` when the run was cancelled before it was finished.
pub fn run_symbol<S: BacktestSource + ?Sized>(
    source: &S,
    request: &AdmittedRequest,
    target: &ScanTarget,
    cancel: &AtomicBool,
) -> Option<SymbolRun> {
    run_symbol_with_regime(source, request, target, None, cancel)
}

/// Tests one symbol with an optional pre-evaluated market regime schedule (Phase V5).
pub(crate) fn run_symbol_with_regime<S: BacktestSource + ?Sized>(
    source: &S,
    request: &AdmittedRequest,
    target: &ScanTarget,
    regime: Option<&RegimeSchedule>,
    cancel: &AtomicBool,
) -> Option<SymbolRun> {
    run_symbol_with_context(source, request, target, regime, None, cancel)
}

/// Tests one symbol with optional pre-evaluated regime schedule and secondary peer bars (Phase ICT-4).
pub(crate) fn run_symbol_with_context<S: BacktestSource + ?Sized>(
    source: &S,
    request: &AdmittedRequest,
    target: &ScanTarget,
    regime: Option<&RegimeSchedule>,
    secondary: Option<&SecondaryBars>,
    cancel: &AtomicBool,
) -> Option<SymbolRun> {
    if let Some(intraday) = &request.intraday {
        return run_intraday_symbol(source, request, intraday, target, regime, secondary, cancel);
    }
    let default_label = if request.include_dividends {
        ADJUSTED_WITH_DIVIDENDS_PRICE_LABEL
    } else {
        ADJUSTED_PRICE_LABEL
    };
    let mut result = SymbolResultV1 {
        exchange: target.exchange.clone(),
        symbol: target.symbol.clone(),
        status: SymbolStatusV1::Tested,
        message: None,
        price_label: default_label.to_string(),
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
    };
    match test_symbol(
        source,
        request,
        target,
        regime,
        secondary,
        cancel,
        &mut result,
    ) {
        Ok(tested) => tested.map(
            |(
                tally,
                trades,
                closes,
                trade_windows,
                stopped_trading_trades,
                stopped_trading_profit,
                price_only_return_sum,
                price_only_closed_count,
                cost_totals,
            )| {
                SymbolRun {
                    result,
                    tally,
                    trades,
                    closes: Some(closes),
                    trade_windows,
                    stopped_trading_trades,
                    stopped_trading_profit,
                    price_only_return_sum,
                    price_only_closed_count,
                    cost_totals,
                }
            },
        ),
        Err((status, message)) => {
            result.status = status;
            result.message = Some(message);
            Some(SymbolRun {
                result,
                tally: Tally::default(),
                trades: Vec::new(),
                closes: None,
                trade_windows: Vec::new(),
                stopped_trading_trades: 0,
                stopped_trading_profit: 0.0,
                price_only_return_sum: 0.0,
                price_only_closed_count: 0,
                cost_totals: CostTotals::default(),
            })
        }
    }
}

type Tested = Option<(
    Tally,
    Vec<TradeV1>,
    SymbolCloses,
    Vec<TradeWindow>,
    u64,
    f64,
    f64,
    u64,
    CostTotals,
)>;

/// Reads up to `max_bars` in pages of `MAX_WINDOW_BARS`, checking that the shared overlap bar
/// between adjacent pages is identical. Returns `Ok(None)` if cancelled.
pub(super) fn read_full_history<S: BacktestSource + ?Sized>(
    source: &S,
    target: &ScanTarget,
    basis: PriceBasisV1,
    up_to: Option<u32>,
    max_bars: usize,
    earliest_needed_date: Option<u32>,
    cancel: &AtomicBool,
) -> Result<Option<Vec<NativeBar>>, String> {
    let mut pages_newest_first: Vec<Vec<NativeBar>> = Vec::new();
    let mut total_unique = 0_usize;
    let mut page_up_to = up_to;
    let mut expected_overlap: Option<NativeBar> = None;

    loop {
        if cancel.load(Ordering::SeqCst) {
            return Ok(None);
        }
        let remaining = max_bars.saturating_sub(total_unique);
        if remaining == 0 {
            break;
        }
        let overlap_count = usize::from(expected_overlap.is_some());
        let ask = (remaining + overlap_count).min(MAX_WINDOW_BARS);
        let mut page = source.bars(target, basis, page_up_to, ask)?;
        if cancel.load(Ordering::SeqCst) {
            return Ok(None);
        }
        if page.len() > ask {
            return Err(
                "The source returned more bars than requested for a history page.".to_string(),
            );
        }
        if page.windows(2).any(|pair| pair[0].date >= pair[1].date) {
            return Err("A historical page contains unsorted or duplicate dates.".to_string());
        }
        if let Some(bound) = page_up_to {
            if page.last().is_some_and(|bar| bar.date > bound) {
                return Err("The source returned bars after the requested page date.".to_string());
            }
        }
        if let Some(expected) = expected_overlap.take() {
            if page.last() != Some(&expected) {
                return Err(
                    "Historical page overlap changed while reading; refusing inconsistent symbol."
                        .to_string(),
                );
            }
            page.pop();
        }
        if page.is_empty() {
            break;
        }
        let oldest_bar = page[0].clone();
        let raw_len = page.len() + overlap_count;
        total_unique += page.len();
        pages_newest_first.push(page);

        if earliest_needed_date.is_some_and(|needed| oldest_bar.date <= needed) {
            break;
        }
        if raw_len < ask || total_unique >= max_bars {
            break;
        }
        page_up_to = Some(oldest_bar.date);
        expected_overlap = Some(oldest_bar);
    }

    let mut combined = Vec::with_capacity(total_unique);
    for page in pages_newest_first.into_iter().rev() {
        combined.extend(page);
    }
    Ok(Some(combined))
}

fn is_stopped_trading(last_bar_date: u32, exchange_last_date: Option<u32>) -> bool {
    let Some(exchange_last) = exchange_last_date.and_then(calendar_date) else {
        return false;
    };
    let Some(symbol_last) = calendar_date(last_bar_date) else {
        return false;
    };
    (exchange_last - symbol_last).num_days() > STOPPED_TRADING_CALENDAR_DAYS
}

fn test_symbol<S: BacktestSource + ?Sized>(
    source: &S,
    request: &AdmittedRequest,
    target: &ScanTarget,
    regime: Option<&RegimeSchedule>,
    secondary: Option<&SecondaryBars>,
    cancel: &AtomicBool,
    result: &mut SymbolResultV1,
) -> Result<Tested, (SymbolStatusV1, String)> {
    // The reader stops at a bar with a high below its low or a price that is no number, and
    // names its date. So a wrong bar can end here as well as below.
    let refused = |message| (SymbolStatusV1::Refused, message);
    let stopped = || cancel.load(Ordering::SeqCst);
    if stopped() {
        return Ok(None);
    }
    let Some(bars) = read_full_history(
        source,
        target,
        PriceBasisV1::Adjusted,
        request.to_date,
        MAX_FULL_HISTORY_BARS,
        None,
        cancel,
    )
    .map_err(refused)?
    else {
        return Ok(None);
    };
    let (Some(first), Some(last)) = (bars.first(), bars.last()) else {
        return Err((SymbolStatusV1::NoBars, "There are no bars.".to_string()));
    };
    result.first_date = Some(first.date);
    result.last_date = Some(last.date);
    let facts = source.facts(target).map_err(refused)?;
    result.built_bars = facts.built_bars;
    if facts.built_bars {
        result.price_label = BUILT_PRICE_LABEL.to_string();
    }
    if let Some(reason) = bars.iter().find_map(what_is_wrong) {
        return Err(refused(reason));
    }
    result.cut = bars.len() == MAX_FULL_HISTORY_BARS && has_older_bar(source, target, first.date);
    let exchange_last = source
        .exchange_last_date(&target.exchange, request.to_date)
        .map_err(refused)?;
    let stopped_trading = is_stopped_trading(last.date, exchange_last);
    result.stopped_trading = stopped_trading;

    // The bars before the start date are there for the indicators to warm up.
    let first_entry_index = request
        .from_date
        .map_or(0, |from| bars.partition_point(|bar| bar.date < from));
    result.test_bars = bars.len() - first_entry_index;
    if result.test_bars == 0 {
        return Err((
            SymbolStatusV1::NoBars,
            "There are no bars in the test period.".to_string(),
        ));
    }

    let aligned_secondary = secondary.map(|peer| peer.align_daily(&bars));
    let flag_context = FlagContext {
        exchange: &target.exchange,
        symbol: &target.symbol,
        first_entry_index,
        cancel,
    };
    let Some(mut flags) = flags_for_with_secondary(
        &request.entry,
        request.exit.as_ref(),
        &bars,
        aligned_secondary.as_deref(),
        &flag_context,
    )
    .map_err(refused)?
    else {
        return Ok(None);
    };
    let mut short_flags = match &request.short_entry {
        Some(short_entry) => {
            let Some(sf) = flags_for_with_secondary(
                short_entry,
                request.short_exit.as_ref(),
                &bars,
                aligned_secondary.as_deref(),
                &flag_context,
            )
            .map_err(refused)?
            else {
                return Ok(None);
            };
            Some(sf)
        }
        None => None,
    };
    if let Some(min_turnover) = request.min_average_turnover {
        result.entries_under_turnover =
            apply_turnover_filter(&bars, &mut flags.entry, first_entry_index, min_turnover);
        if let Some(sf) = short_flags.as_mut() {
            result.entries_under_turnover +=
                apply_turnover_filter(&bars, &mut sf.entry, first_entry_index, min_turnover);
        }
    }
    if let Some(schedule) = regime {
        result.entries_blocked_by_regime =
            apply_daily_regime_filter(&bars, &mut flags.entry, first_entry_index, schedule);
        if let Some(sf) = short_flags.as_mut() {
            result.entries_blocked_by_regime +=
                apply_daily_regime_filter(&bars, &mut sf.entry, first_entry_index, schedule);
        }
    }
    if request.min_close_price.is_some() || request.max_close_price.is_some() {
        result.entries_outside_price_filter = apply_price_filter(
            &bars,
            &mut flags.entry,
            first_entry_index,
            request.min_close_price,
            request.max_close_price,
        );
        if let Some(sf) = short_flags.as_mut() {
            result.entries_outside_price_filter += apply_price_filter(
                &bars,
                &mut sf.entry,
                first_entry_index,
                request.min_close_price,
                request.max_close_price,
            );
        }
    }
    let closes = SymbolCloses {
        dates: bars.iter().map(|bar| bar.date).collect(),
        closes: bars.iter().map(|bar| bar.close as f32).collect(),
    };
    let atr_values = request
        .rules
        .has_atr_rule()
        .then(|| wilder_atr_for_bars(&bars, request.rules.atr_period.unwrap_or(14) as usize));
    let bars: Vec<SimBar> = bars.iter().map(sim_bar).collect();
    let Some(simulated) = simulate_unless(
        &bars,
        SimFlags {
            entry: &flags.entry,
            exit: &flags.exit,
            short_entry: short_flags.as_ref().map(|sf| sf.entry.as_slice()),
            short_exit: short_flags.as_ref().map(|sf| sf.exit.as_slice()),
            atr: atr_values.as_deref(),
        },
        &request.rules,
        first_entry_index,
        stopped,
    ) else {
        return Ok(None);
    };
    result.entries_missing_atr = simulated.entries_missing_atr;
    result.conflicting_long_short_signals = simulated.conflicting_long_short_signals;

    let include_dividends = request.include_dividends && !facts.built_bars;

    // Raw bars stand beside trades and also convert unadjusted dividend cash to the adjusted
    // basis (`adjusted_close(before) / raw_close(before)`). A symbol keeps its result when raw
    // prices cannot be read; missing raw bars simply leave dividends unpriced and counted.
    let need_raw_for_dividends = include_dividends && !facts.dividends.is_empty();
    let raw_bounds = match (simulated.trades.first(), simulated.trades.last()) {
        (Some(first_trade), Some(last_trade)) => {
            let earliest = if need_raw_for_dividends {
                bars[first_entry_index]
                    .date
                    .min(bars[first_trade.entry_bar].date)
            } else {
                bars[first_trade.entry_bar].date
            };
            let latest = if need_raw_for_dividends {
                bars.last()
                    .unwrap()
                    .date
                    .max(bars[last_trade.exit_bar].date)
            } else {
                bars[last_trade.exit_bar].date
            };
            Some((earliest, latest))
        }
        _ if need_raw_for_dividends => {
            Some((bars[first_entry_index].date, bars.last().unwrap().date))
        }
        _ => None,
    };
    let raw_bars = match raw_bounds {
        Some((earliest, latest)) => match read_full_history(
            source,
            target,
            PriceBasisV1::Raw,
            Some(latest),
            MAX_FULL_HISTORY_BARS,
            Some(earliest),
            cancel,
        ) {
            Ok(Some(raw)) => raw,
            Ok(None) => return Ok(None),
            Err(reason) => {
                result.message = Some(format!("The raw prices cannot be shown: {reason}"));
                Vec::new()
            }
        },
        None => Vec::new(),
    };

    let (resolved, dividends_unpriced) = resolve_trades(
        &simulated.trades,
        stopped_trading,
        include_dividends,
        &bars,
        &raw_bars,
        &facts.dividends,
        &request.rules,
    );
    let trades: Vec<TradeV1> = resolved
        .iter()
        .map(|trade| describe_trade(trade, &bars, &raw_bars, &facts.dividends))
        .collect();
    let trade_windows: Vec<TradeWindow> = resolved
        .iter()
        .filter(|trade| trade.gain.is_some())
        .map(|trade| TradeWindow {
            start_date: bars[trade.trade.signal_bar].date,
            exit_date: bars[trade.trade.exit_bar].date,
            exit_at_open: trade.trade.reason.is_at_the_open(),
        })
        .collect();
    let stopped_trading_trades = resolved
        .iter()
        .filter(|trade| trade.reason == ExitReasonV1::StoppedTrading)
        .count() as u64;
    let stopped_trading_profit = resolved
        .iter()
        .filter(|trade| trade.reason == ExitReasonV1::StoppedTrading)
        .filter_map(|trade| trade.gain.map(|gain| gain.profit))
        .sum::<f64>();
    let mut price_only_return_sum = 0.0_f64;
    let mut price_only_closed_count = 0_u64;
    let mut cost_totals = CostTotals::default();
    let track_costs = request.rules.has_detailed_costs();
    for trade in &resolved {
        if let Some(gain) = trade.price_only_gain {
            price_only_return_sum += gain.return_pct;
            price_only_closed_count += 1;
        }
        if track_costs && trade.gain.is_some() {
            let bd = gain_breakdown_for_side(
                trade.trade.side,
                trade.trade.entry_price,
                trade.trade.exit_price,
                &request.rules,
            );
            let div_profit = match trade.dividend_cash {
                Some(cash) => {
                    let eff_entry = trade.trade.entry_price
                        * (1.0 + request.rules.effective_slippage_pct() / 100.0);
                    (request.rules.trade_amount / eff_entry) * cash
                }
                None => 0.0,
            };
            cost_totals.gross_profit += bd.gross_profit + div_profit;
            cost_totals.charges_paid += bd.charges_paid;
            cost_totals.slippage_cost += bd.slippage_cost;
        }
    }
    let tally = tally_of(&simulated, &resolved, &bars, result.test_bars);
    result.trade_count = trades.len();
    result.trades_with_dividend = trades
        .iter()
        .filter(|trade| trade.dividend_during_trade)
        .count();
    result.dividends_unpriced = dividends_unpriced;
    result.figures = Some(figures_to_v1(&tally.figures()));
    result.buy_and_hold = buy_and_hold(
        &bars,
        &raw_bars,
        &facts.dividends,
        include_dividends,
        first_entry_index,
        &request.rules,
    );
    Ok(Some((
        tally,
        trades,
        closes,
        trade_windows,
        stopped_trading_trades,
        stopped_trading_profit,
        price_only_return_sum,
        price_only_closed_count,
        cost_totals,
    )))
}

/// Drops entry signals from `first_entry_index` onward whose 20-bar average turnover
/// (`close * volume`) is below `min_turnover`, or that have fewer than 20 bars up to them.
fn apply_turnover_filter(
    bars: &[NativeBar],
    entry: &mut [Option<bool>],
    first_entry_index: usize,
    min_turnover: f64,
) -> u64 {
    let mut dropped = 0_u64;
    for index in first_entry_index..entry.len() {
        if entry[index] != Some(true) {
            continue;
        }
        let passes = if index + 1 < TURNOVER_FILTER_WINDOW {
            false
        } else {
            let start = index + 1 - TURNOVER_FILTER_WINDOW;
            let mut sum = 0.0_f64;
            let mut valid = true;
            for bar in &bars[start..=index] {
                let turnover = bar.close * bar.volume;
                if !turnover.is_finite() || turnover < 0.0 {
                    valid = false;
                    break;
                }
                sum += turnover;
            }
            valid && (sum / TURNOVER_FILTER_WINDOW as f64) >= min_turnover
        };
        if !passes {
            entry[index] = Some(false);
            dropped += 1;
        }
    }
    dropped
}

/// Blocks entry signals from `first_entry_index` onward when the regime schedule is `false`
/// or missing for that bar's date (decision F5). Never modifies exits.
fn apply_daily_regime_filter(
    bars: &[NativeBar],
    entry: &mut [Option<bool>],
    first_entry_index: usize,
    regime: &RegimeSchedule,
) -> u64 {
    let mut blocked = 0_u64;
    for index in first_entry_index..entry.len() {
        if entry[index] != Some(true) {
            continue;
        }
        if !regime.allows_date(bars[index].date) {
            entry[index] = Some(false);
            blocked += 1;
        }
    }
    blocked
}

/// Returns whether a signal-bar close passes the optional `[min_close, max_close]` bounds.
pub(super) fn price_passes_filter(
    close: f64,
    min_close: Option<f64>,
    max_close: Option<f64>,
) -> bool {
    if !close.is_finite() {
        return false;
    }
    if let Some(min_p) = min_close {
        if close < min_p {
            return false;
        }
    }
    if let Some(max_p) = max_close {
        if close > max_p {
            return false;
        }
    }
    true
}

/// Blocks entry signals from `first_entry_index` onward whose close lies outside
/// `[min_close, max_close]`. Never modifies exits.
fn apply_price_filter(
    bars: &[NativeBar],
    entry: &mut [Option<bool>],
    first_entry_index: usize,
    min_close: Option<f64>,
    max_close: Option<f64>,
) -> u64 {
    let mut blocked = 0_u64;
    for index in first_entry_index..entry.len() {
        if entry[index] != Some(true) {
            continue;
        }
        if !price_passes_filter(bars[index].close, min_close, max_close) {
            entry[index] = Some(false);
            blocked += 1;
        }
    }
    blocked
}

/// Why a bar cannot be used, with its date. A price of zero or less has no percentage.
pub(super) fn what_is_wrong(bar: &NativeBar) -> Option<String> {
    let prices = [bar.open, bar.high, bar.low, bar.close];
    let reason = if prices.iter().any(|price| !price.is_finite()) {
        "has a price that is not a number"
    } else if bar.high < bar.low {
        "has a high below its low"
    } else if prices.iter().any(|price| *price <= 0.0) {
        "has a price that is not above zero"
    } else {
        return None;
    };
    Some(format!("The bar of {} {reason}.", readable_date(bar.date)))
}

fn readable_date(date: u32) -> String {
    match calendar_date(date) {
        Some(date) => date.format("%Y-%m-%d").to_string(),
        None => date.to_string(),
    }
}

/// Whether there is a bar before a date. One that cannot be read is there too.
fn has_older_bar<S: BacktestSource + ?Sized>(
    source: &S,
    target: &ScanTarget,
    first_date: u32,
) -> bool {
    let day_before = calendar_date(first_date)
        .and_then(|date| date.pred_opt())
        .and_then(|date| date.format("%Y%m%d").to_string().parse().ok());
    day_before.is_some_and(|day_before| {
        source
            .bars(target, PriceBasisV1::Adjusted, Some(day_before), 1)
            .map_or(true, |bars| !bars.is_empty())
    })
}

fn sim_bar(bar: &NativeBar) -> SimBar {
    SimBar {
        date: bar.date,
        open: bar.open,
        high: bar.high,
        low: bar.low,
        close: bar.close,
    }
}

struct ResolvedTrade<'a> {
    trade: &'a Trade,
    reason: ExitReasonV1,
    /// Total gain (including dividend cash when enabled and priced).
    gain: Option<Gain>,
    /// Price-only gain (always without dividend cash) for Baseline 2 like-for-like comparison.
    price_only_gain: Option<Gain>,
    /// Sum of adjusted dividend cash per share added to this trade (`None` when off or none priced).
    dividend_cash: Option<f64>,
}

/// Computes `(sum_adjusted_cash, priced_count, unpriced_count)` for dividends in
/// `entry_date < effective_date <= exit_date`, converting unadjusted cash via
/// `cash_amount * adjusted_close(before) / raw_close(before)`.
fn dividend_cash_between(
    entry_date: u32,
    exit_date: u32,
    bars: &[SimBar],
    raw_bars: &[NativeBar],
    dividends: &[DividendFact],
) -> (f64, usize, usize) {
    let mut sum = 0.0_f64;
    let mut priced = 0_usize;
    let mut unpriced = 0_usize;
    for dividend in dividends {
        if !(entry_date < dividend.date && dividend.date <= exit_date) {
            continue;
        }
        let Some(cash_amount) = dividend.cash_amount.filter(|v| v.is_finite() && *v > 0.0) else {
            unpriced += 1;
            continue;
        };
        let before_idx = bars.partition_point(|bar| bar.date < dividend.date);
        if before_idx == 0 {
            unpriced += 1;
            continue;
        }
        let before_adj = &bars[before_idx - 1];
        let before_raw = raw_bars
            .binary_search_by_key(&before_adj.date, |bar| bar.date)
            .ok()
            .map(|index| &raw_bars[index]);
        let Some(before_raw) = before_raw.filter(|bar| bar.close.is_finite() && bar.close > 0.0)
        else {
            unpriced += 1;
            continue;
        };
        let adjusted_cash = cash_amount * before_adj.close / before_raw.close;
        if !adjusted_cash.is_finite() || adjusted_cash <= 0.0 {
            unpriced += 1;
            continue;
        }
        sum += adjusted_cash;
        priced += 1;
    }
    (sum, priced, unpriced)
}

fn gain_with_dividend_cash(
    entry_price: f64,
    exit_price: f64,
    adjusted_cash: f64,
    rules: &SimRules,
) -> Gain {
    if rules.has_detailed_costs() {
        let bd = gain_breakdown_for_side(PositionSide::Long, entry_price, exit_price, rules);
        let eff_entry = entry_price * (1.0 + rules.effective_slippage_pct() / 100.0);
        let div_profit = (rules.trade_amount / eff_entry) * adjusted_cash;
        let profit = bd.profit + div_profit;
        return Gain {
            return_pct: (profit / rules.trade_amount) * 100.0,
            profit,
        };
    }
    let buy = entry_price * (1.0 + rules.cost_pct_per_side / 100.0);
    let sell = exit_price * (1.0 - rules.cost_pct_per_side / 100.0);
    let return_pct = ((sell + adjusted_cash) / buy - 1.0) * 100.0;
    Gain {
        return_pct,
        profit: rules.trade_amount * return_pct / 100.0,
    }
}

fn resolve_trades<'a>(
    trades: &'a [Trade],
    stopped_trading: bool,
    include_dividends: bool,
    bars: &[SimBar],
    raw_bars: &[NativeBar],
    dividends: &[DividendFact],
    rules: &SimRules,
) -> (Vec<ResolvedTrade<'a>>, usize) {
    let mut total_unpriced = 0_usize;
    let resolved = trades
        .iter()
        .map(|trade| {
            let (reason, price_only_gain) =
                if stopped_trading && trade.reason == ExitReason::OpenAtEnd {
                    (
                        ExitReasonV1::StoppedTrading,
                        Some(gain_between_for_side(
                            trade.side,
                            trade.entry_price,
                            trade.exit_price,
                            rules,
                        )),
                    )
                } else {
                    (
                        match trade.reason {
                            ExitReason::Signal => ExitReasonV1::Signal,
                            ExitReason::Time => ExitReasonV1::Time,
                            ExitReason::Stop => ExitReasonV1::Stop,
                            ExitReason::StopGap => ExitReasonV1::StopGap,
                            ExitReason::Target => ExitReasonV1::Target,
                            ExitReason::TargetGap => ExitReasonV1::TargetGap,
                            ExitReason::TrailingStop => ExitReasonV1::TrailingStop,
                            ExitReason::TrailingStopGap => ExitReasonV1::TrailingStopGap,
                            ExitReason::BreakevenStop => ExitReasonV1::BreakevenStop,
                            ExitReason::BreakevenStopGap => ExitReasonV1::BreakevenStopGap,
                            ExitReason::AtrStop => ExitReasonV1::AtrStop,
                            ExitReason::AtrStopGap => ExitReasonV1::AtrStopGap,
                            ExitReason::AtrTarget => ExitReasonV1::AtrTarget,
                            ExitReason::AtrTargetGap => ExitReasonV1::AtrTargetGap,
                            ExitReason::OpenAtEnd => ExitReasonV1::OpenAtEnd,
                        },
                        trade.gain,
                    )
                };
            let (gain, dividend_cash) = if include_dividends
                && trade.side == PositionSide::Long
                && price_only_gain.is_some()
            {
                let entry_date = bars[trade.entry_bar].date;
                let exit_date = bars[trade.exit_bar].date;
                let (sum_cash, priced, unpriced) =
                    dividend_cash_between(entry_date, exit_date, bars, raw_bars, dividends);
                total_unpriced += unpriced;
                if priced > 0 {
                    (
                        Some(gain_with_dividend_cash(
                            trade.entry_price,
                            trade.exit_price,
                            sum_cash,
                            rules,
                        )),
                        Some(sum_cash),
                    )
                } else {
                    (price_only_gain, None)
                }
            } else {
                (price_only_gain, None)
            };
            ResolvedTrade {
                trade,
                reason,
                gain,
                price_only_gain,
                dividend_cash,
            }
        })
        .collect();
    (resolved, total_unpriced)
}

fn describe_trade(
    resolved: &ResolvedTrade<'_>,
    bars: &[SimBar],
    raw_bars: &[NativeBar],
    dividends: &[DividendFact],
) -> TradeV1 {
    let trade = resolved.trade;
    let raw_bar = |date: u32| {
        raw_bars
            .binary_search_by_key(&date, |bar| bar.date)
            .ok()
            .map(|index| &raw_bars[index])
    };
    let (entry_date, exit_date) = (bars[trade.entry_bar].date, bars[trade.exit_bar].date);
    let exit_raw_price_of = if trade.reason.is_at_the_open() {
        RawPriceOfV1::Open
    } else {
        RawPriceOfV1::Close
    };
    TradeV1 {
        signal_date: bars[trade.signal_bar].date,
        entry_date,
        entry_price: trade.entry_price,
        entry_raw_price: raw_bar(entry_date).map(|bar| bar.open),
        exit_signal_date: trade.exit_signal_bar.map(|bar| bars[bar].date),
        exit_date,
        exit_price: trade.exit_price,
        exit_raw_price: raw_bar(exit_date).map(|bar| match exit_raw_price_of {
            RawPriceOfV1::Open => bar.open,
            RawPriceOfV1::Close => bar.close,
        }),
        exit_raw_price_of,
        reason: resolved.reason,
        side: match trade.side {
            PositionSide::Long => PositionSideV1::Long,
            PositionSide::Short => PositionSideV1::Short,
        },
        bars_held: trade.bars_held,
        waited_bars: trade.waited_bars,
        return_pct: resolved.gain.map(|gain| gain.return_pct),
        profit: resolved.gain.map(|gain| gain.profit),
        dividend_cash: resolved.dividend_cash,
        // Whoever buys on the effective date is too late for the dividend. Whoever still
        // holds the share when that day opens gets it.
        dividend_during_trade: dividends
            .iter()
            .any(|dividend| entry_date < dividend.date && dividend.date <= exit_date),
        signal_time_us: None,
        entry_time_us: None,
        exit_time_us: None,
        mae_pct: trade.mae_pct,
        mfe_pct: trade.mfe_pct,
    }
}

pub(super) fn exit_kind_from_v1(reason: ExitReasonV1) -> ExitKind {
    match reason {
        ExitReasonV1::Signal => ExitKind::Signal,
        ExitReasonV1::Time => ExitKind::Time,
        ExitReasonV1::Stop => ExitKind::Stop,
        ExitReasonV1::StopGap => ExitKind::StopGap,
        ExitReasonV1::Target => ExitKind::Target,
        ExitReasonV1::TargetGap => ExitKind::TargetGap,
        ExitReasonV1::TrailingStop => ExitKind::TrailingStop,
        ExitReasonV1::TrailingStopGap => ExitKind::TrailingStopGap,
        ExitReasonV1::BreakevenStop => ExitKind::BreakevenStop,
        ExitReasonV1::BreakevenStopGap => ExitKind::BreakevenStopGap,
        ExitReasonV1::AtrStop => ExitKind::AtrStop,
        ExitReasonV1::AtrStopGap => ExitKind::AtrStopGap,
        ExitReasonV1::AtrTarget => ExitKind::AtrTarget,
        ExitReasonV1::AtrTargetGap => ExitKind::AtrTargetGap,
        ExitReasonV1::OpenAtEnd => ExitKind::OpenAtEnd,
        ExitReasonV1::StoppedTrading => ExitKind::StoppedTrading,
        ExitReasonV1::DayEnd => ExitKind::DayEnd,
    }
}

fn exit_reason_from_kind(kind: ExitKind) -> ExitReasonV1 {
    match kind {
        ExitKind::Signal => ExitReasonV1::Signal,
        ExitKind::Time => ExitReasonV1::Time,
        ExitKind::Stop => ExitReasonV1::Stop,
        ExitKind::StopGap => ExitReasonV1::StopGap,
        ExitKind::Target => ExitReasonV1::Target,
        ExitKind::TargetGap => ExitReasonV1::TargetGap,
        ExitKind::TrailingStop => ExitReasonV1::TrailingStop,
        ExitKind::TrailingStopGap => ExitReasonV1::TrailingStopGap,
        ExitKind::BreakevenStop => ExitReasonV1::BreakevenStop,
        ExitKind::BreakevenStopGap => ExitReasonV1::BreakevenStopGap,
        ExitKind::AtrStop => ExitReasonV1::AtrStop,
        ExitKind::AtrStopGap => ExitReasonV1::AtrStopGap,
        ExitKind::AtrTarget => ExitReasonV1::AtrTarget,
        ExitKind::AtrTargetGap => ExitReasonV1::AtrTargetGap,
        ExitKind::OpenAtEnd => ExitReasonV1::OpenAtEnd,
        ExitKind::StoppedTrading => ExitReasonV1::StoppedTrading,
        ExitKind::DayEnd => ExitReasonV1::DayEnd,
    }
}

fn tally_of(
    simulated: &SimResult,
    resolved: &[ResolvedTrade<'_>],
    bars: &[SimBar],
    test_bars: usize,
) -> Tally {
    let open = || resolved.iter().filter(|trade| trade.gain.is_none());
    let counts = Counts {
        open_at_end: open().count() as u32,
        open_bars_held: open().map(|trade| trade.trade.bars_held).sum(),
        open_exits_waiting: open().filter(|trade| trade.trade.waited_bars > 0).count() as u32,
        open_waited_bars: open().map(|trade| trade.trade.waited_bars).sum(),
        entries_without_range: simulated.entries_without_range,
        signals_on_last_bar: simulated.signals_on_last_bar,
        signals_while_in_position: simulated.signals_while_in_position,
        test_bars: test_bars as u32,
    };
    let closed = resolved.iter().filter_map(|trade| {
        trade.gain.map(|gain| ClosedTrade {
            exit_date: bars[trade.trade.exit_bar].date,
            exit_time_us: None,
            reason: exit_kind_from_v1(trade.reason),
            return_pct: gain.return_pct,
            profit: gain.profit,
            bars_held: trade.trade.bars_held,
            waited_bars: trade.trade.waited_bars,
            mae_pct: trade.trade.mae_pct,
            mfe_pct: trade.trade.mfe_pct,
        })
    });
    Tally::of(closed, counts)
}

/// Bought at the open of the first bar on which an entry could be filled, and valued at the
/// last close as if it were sold there. Includes dividend cash by the same rule when enabled.
fn buy_and_hold(
    bars: &[SimBar],
    raw_bars: &[NativeBar],
    dividends: &[DividendFact],
    include_dividends: bool,
    first_entry_index: usize,
    rules: &SimRules,
) -> Option<BuyAndHoldV1> {
    let entry = bars
        .iter()
        .skip(first_entry_index + 1)
        .find(|bar| has_range(bar))?;
    let last = bars.last()?;
    let gain = if include_dividends {
        let (sum_cash, priced, _) =
            dividend_cash_between(entry.date, last.date, bars, raw_bars, dividends);
        if priced > 0 {
            gain_with_dividend_cash(entry.open, last.close, sum_cash, rules)
        } else {
            gain_between(entry.open, last.close, rules)
        }
    } else {
        gain_between(entry.open, last.close, rules)
    };
    Some(BuyAndHoldV1 {
        entry_date: entry.date,
        entry_price: entry.open,
        last_date: last.date,
        last_close: last.close,
        return_pct: gain.return_pct,
        profit: gain.profit,
    })
}

pub(super) fn figures_to_v1(figures: &Figures) -> FiguresV1 {
    FiguresV1 {
        closed_trades: figures.closed_trades,
        open_at_end: figures.open_at_end,
        wins: figures.wins,
        losses: figures.losses,
        unchanged: figures.unchanged,
        entries_without_range: figures.entries_without_range,
        signals_on_last_bar: figures.signals_on_last_bar,
        signals_while_in_position: figures.signals_while_in_position,
        exits_that_waited: figures.exits_that_waited,
        waited_bars: figures.waited_bars,
        total_profit: figures.total_profit,
        average_bars_held: figures.average_bars_held,
        bars_in_position_pct: figures.bars_in_position_pct,
        exit_breakdown: figures
            .exit_breakdown
            .iter()
            .map(|entry| ExitBreakdownEntryV1 {
                reason: exit_reason_from_kind(entry.reason),
                count: entry.count,
                win_count: entry.win_count,
                total_profit: entry.total_profit,
                average_return_pct: entry.average_return_pct,
            })
            .collect(),
        rates: figures.rates.as_ref().map(rates_to_v1),
        note: figures
            .rates
            .is_none()
            .then(|| TOO_FEW_TO_JUDGE.to_string()),
    }
}

fn rates_to_v1(rates: &Rates) -> RatesV1 {
    RatesV1 {
        win_rate_pct: rates.win_rate_pct,
        win_rate_low_pct: rates.win_rate_low_pct,
        win_rate_high_pct: rates.win_rate_high_pct,
        average_win_pct: rates.average_win_pct,
        average_loss_pct: rates.average_loss_pct,
        expectancy_pct: rates.expectancy_pct,
        largest_fall: rates.largest_fall,
        profit_factor: rates.profit_factor,
        payoff_ratio: rates.payoff_ratio,
        median_return_pct: rates.median_return_pct,
        max_win_streak: Some(rates.max_win_streak),
        max_loss_streak: Some(rates.max_loss_streak),
        sqn: rates.sqn,
        average_mae_pct: rates.average_mae_pct,
        average_mfe_pct: rates.average_mfe_pct,
    }
}
