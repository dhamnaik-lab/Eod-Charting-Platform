//! One symbol: read its bars, flag them, simulate, and add the figures up.
//!
//! Flags, trades and figures all come from one read of the canonical adjusted prices. The
//! raw prices are read a second time, only for a symbol with trades, and only to stand
//! beside them.

use super::admission::{calendar_date, AdmittedRequest};
use super::baseline::{SymbolCloses, TradeWindow};
use super::contract::{
    BuyAndHoldV1, ExitReasonV1, FiguresV1, RatesV1, RawPriceOfV1, SymbolResultV1, SymbolStatusV1,
    TradeV1, ADJUSTED_PRICE_LABEL, BUILT_PRICE_LABEL, TOO_FEW_TO_JUDGE,
};
use super::figures::{ClosedTrade, Counts, Figures, Rates, Tally};
use super::flags::{flags_for, FlagContext};
use super::simulator::{
    gain_between, has_range, simulate_unless, ExitReason, Gain, SimBar, SimFlags, SimResult,
    SimRules, Trade,
};
use crate::database::adjusted_eod::{CANONICAL_INCLUDE_DIVIDENDS, CANONICAL_INCLUDE_RIGHTS};
use crate::database::{read_backtest_symbol_facts, read_exchange_last_trade_date};
use crate::native_scanner::ast::PriceBasisV1;
use crate::native_scanner::database_source::ReadOnlyDatabaseSource;
use crate::native_scanner::reader::{NativeBar, MAX_WINDOW_BARS};
use crate::native_scanner::scan::{ScanDataSource, ScanTarget};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};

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
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SymbolFacts {
    /// The daily bars are the ones built from intraday data, which are not adjusted.
    pub built_bars: bool,
    /// Rising.
    pub dividend_dates: Vec<u32>,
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
            dividend_dates: facts.dividend_dates,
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
}

/// Tests one symbol. `None` when the run was cancelled before it was finished.
pub fn run_symbol<S: BacktestSource + ?Sized>(
    source: &S,
    request: &AdmittedRequest,
    target: &ScanTarget,
    cancel: &AtomicBool,
) -> Option<SymbolRun> {
    let mut result = SymbolResultV1 {
        exchange: target.exchange.clone(),
        symbol: target.symbol.clone(),
        status: SymbolStatusV1::Tested,
        message: None,
        price_label: ADJUSTED_PRICE_LABEL.to_string(),
        built_bars: false,
        cut: false,
        stopped_trading: false,
        first_date: None,
        last_date: None,
        test_bars: 0,
        trade_count: 0,
        entries_under_turnover: 0,
        trades_with_dividend: 0,
        figures: None,
        buy_and_hold: None,
    };
    match test_symbol(source, request, target, cancel, &mut result) {
        Ok(tested) => tested.map(
            |(
                tally,
                trades,
                closes,
                trade_windows,
                stopped_trading_trades,
                stopped_trading_profit,
            )| {
                SymbolRun {
                    result,
                    tally,
                    trades,
                    closes: Some(closes),
                    trade_windows,
                    stopped_trading_trades,
                    stopped_trading_profit,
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
)>;

/// Reads up to `max_bars` in pages of `MAX_WINDOW_BARS`, checking that the shared overlap bar
/// between adjacent pages is identical. Returns `Ok(None)` if cancelled.
fn read_full_history<S: BacktestSource + ?Sized>(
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

    let flag_context = FlagContext {
        exchange: &target.exchange,
        symbol: &target.symbol,
        first_entry_index,
        cancel,
    };
    let Some(mut flags) =
        flags_for(&request.entry, request.exit.as_ref(), &bars, &flag_context).map_err(refused)?
    else {
        return Ok(None);
    };
    if let Some(min_turnover) = request.min_average_turnover {
        result.entries_under_turnover =
            apply_turnover_filter(&bars, &mut flags.entry, first_entry_index, min_turnover);
    }
    let closes = SymbolCloses {
        dates: bars.iter().map(|bar| bar.date).collect(),
        closes: bars.iter().map(|bar| bar.close as f32).collect(),
    };
    let bars: Vec<SimBar> = bars.iter().map(sim_bar).collect();
    let Some(simulated) = simulate_unless(
        &bars,
        SimFlags {
            entry: &flags.entry,
            exit: &flags.exit,
        },
        &request.rules,
        first_entry_index,
        stopped,
    ) else {
        return Ok(None);
    };

    // They are there to look at, so a symbol keeps its result when they cannot be read.
    let raw_bars = match (simulated.trades.first(), simulated.trades.last()) {
        (Some(first_trade), Some(last_trade)) => match read_full_history(
            source,
            target,
            PriceBasisV1::Raw,
            Some(bars[last_trade.exit_bar].date),
            MAX_FULL_HISTORY_BARS,
            Some(bars[first_trade.entry_bar].date),
            cancel,
        ) {
            Ok(Some(raw)) => raw,
            Ok(None) => return Ok(None),
            Err(reason) => {
                result.message = Some(format!("The raw prices cannot be shown: {reason}"));
                Vec::new()
            }
        },
        _ => Vec::new(),
    };
    let resolved = resolve_trades(&simulated.trades, stopped_trading, &request.rules);
    let trades: Vec<TradeV1> = resolved
        .iter()
        .map(|trade| describe_trade(trade, &bars, &raw_bars, &facts.dividend_dates))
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
    let tally = tally_of(&simulated, &resolved, &bars, result.test_bars);
    result.trade_count = trades.len();
    result.trades_with_dividend = trades
        .iter()
        .filter(|trade| trade.dividend_during_trade)
        .count();
    result.figures = Some(figures_to_v1(&tally.figures()));
    result.buy_and_hold = buy_and_hold(&bars, first_entry_index, &request.rules);
    Ok(Some((
        tally,
        trades,
        closes,
        trade_windows,
        stopped_trading_trades,
        stopped_trading_profit,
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

/// Why a bar cannot be used, with its date. A price of zero or less has no percentage.
fn what_is_wrong(bar: &NativeBar) -> Option<String> {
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
    gain: Option<Gain>,
}

fn resolve_trades<'a>(
    trades: &'a [Trade],
    stopped_trading: bool,
    rules: &SimRules,
) -> Vec<ResolvedTrade<'a>> {
    trades
        .iter()
        .map(|trade| {
            if stopped_trading && trade.reason == ExitReason::OpenAtEnd {
                ResolvedTrade {
                    trade,
                    reason: ExitReasonV1::StoppedTrading,
                    gain: Some(gain_between(trade.entry_price, trade.exit_price, rules)),
                }
            } else {
                ResolvedTrade {
                    trade,
                    reason: match trade.reason {
                        ExitReason::Signal => ExitReasonV1::Signal,
                        ExitReason::Time => ExitReasonV1::Time,
                        ExitReason::Stop => ExitReasonV1::Stop,
                        ExitReason::StopGap => ExitReasonV1::StopGap,
                        ExitReason::Target => ExitReasonV1::Target,
                        ExitReason::TargetGap => ExitReasonV1::TargetGap,
                        ExitReason::OpenAtEnd => ExitReasonV1::OpenAtEnd,
                    },
                    gain: trade.gain,
                }
            }
        })
        .collect()
}

fn describe_trade(
    resolved: &ResolvedTrade<'_>,
    bars: &[SimBar],
    raw_bars: &[NativeBar],
    dividend_dates: &[u32],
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
        bars_held: trade.bars_held,
        waited_bars: trade.waited_bars,
        return_pct: resolved.gain.map(|gain| gain.return_pct),
        profit: resolved.gain.map(|gain| gain.profit),
        // Whoever buys on the effective date is too late for the dividend. Whoever still
        // holds the share when that day opens gets it.
        dividend_during_trade: dividend_dates
            .iter()
            .any(|date| entry_date < *date && *date <= exit_date),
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
            return_pct: gain.return_pct,
            profit: gain.profit,
            bars_held: trade.trade.bars_held,
            waited_bars: trade.trade.waited_bars,
        })
    });
    Tally::of(closed, counts)
}

/// Bought at the open of the first bar on which an entry could be filled, and valued at the
/// last close as if it were sold there.
fn buy_and_hold(
    bars: &[SimBar],
    first_entry_index: usize,
    rules: &SimRules,
) -> Option<BuyAndHoldV1> {
    let entry = bars
        .iter()
        .skip(first_entry_index + 1)
        .find(|bar| has_range(bar))?;
    let last = bars.last()?;
    let gain = gain_between(entry.open, last.close, rules);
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
    }
}
