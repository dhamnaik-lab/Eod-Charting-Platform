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
    gain_between, has_range, simulate_unless, ExitReason, SimBar, SimFlags, SimResult, SimRules,
    Trade,
};
use crate::database::adjusted_eod::{CANONICAL_INCLUDE_DIVIDENDS, CANONICAL_INCLUDE_RIGHTS};
use crate::database::read_backtest_symbol_facts;
use crate::native_scanner::ast::PriceBasisV1;
use crate::native_scanner::database_source::ReadOnlyDatabaseSource;
use crate::native_scanner::reader::{NativeBar, MAX_WINDOW_BARS};
use crate::native_scanner::scan::{ScanDataSource, ScanTarget};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};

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
        Ok(tested) => tested.map(|(tally, trades, closes, trade_windows)| SymbolRun {
            result,
            tally,
            trades,
            closes: Some(closes),
            trade_windows,
        }),
        Err((status, message)) => {
            result.status = status;
            result.message = Some(message);
            Some(SymbolRun {
                result,
                tally: Tally::default(),
                trades: Vec::new(),
                closes: None,
                trade_windows: Vec::new(),
            })
        }
    }
}

type Tested = Option<(Tally, Vec<TradeV1>, SymbolCloses, Vec<TradeWindow>)>;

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
    let bars = source
        .bars(
            target,
            PriceBasisV1::Adjusted,
            request.to_date,
            MAX_WINDOW_BARS,
        )
        .map_err(refused)?;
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
    result.cut = bars.len() == MAX_WINDOW_BARS && has_older_bar(source, target, first.date);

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
    let raw_bars = match simulated.trades.last() {
        Some(last) => source
            .bars(
                target,
                PriceBasisV1::Raw,
                Some(bars[last.exit_bar].date),
                MAX_WINDOW_BARS,
            )
            .unwrap_or_else(|reason| {
                result.message = Some(format!("The raw prices cannot be shown: {reason}"));
                Vec::new()
            }),
        None => Vec::new(),
    };
    let trades: Vec<TradeV1> = simulated
        .trades
        .iter()
        .map(|trade| describe_trade(trade, &bars, &raw_bars, &facts.dividend_dates))
        .collect();
    let trade_windows: Vec<TradeWindow> = simulated
        .trades
        .iter()
        .filter(|trade| trade.gain.is_some())
        .map(|trade| TradeWindow {
            start_date: bars[trade.signal_bar].date,
            exit_date: bars[trade.exit_bar].date,
            exit_at_open: trade.reason.is_at_the_open(),
        })
        .collect();
    let tally = tally_of(&simulated, &bars, result.test_bars);
    result.trade_count = trades.len();
    result.trades_with_dividend = trades
        .iter()
        .filter(|trade| trade.dividend_during_trade)
        .count();
    result.figures = Some(figures_to_v1(&tally.figures()));
    result.buy_and_hold = buy_and_hold(&bars, first_entry_index, &request.rules);
    Ok(Some((tally, trades, closes, trade_windows)))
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

fn describe_trade(
    trade: &Trade,
    bars: &[SimBar],
    raw_bars: &[NativeBar],
    dividend_dates: &[u32],
) -> TradeV1 {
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
        reason: match trade.reason {
            ExitReason::Signal => ExitReasonV1::Signal,
            ExitReason::Time => ExitReasonV1::Time,
            ExitReason::Stop => ExitReasonV1::Stop,
            ExitReason::StopGap => ExitReasonV1::StopGap,
            ExitReason::Target => ExitReasonV1::Target,
            ExitReason::TargetGap => ExitReasonV1::TargetGap,
            ExitReason::OpenAtEnd => ExitReasonV1::OpenAtEnd,
        },
        bars_held: trade.bars_held,
        waited_bars: trade.waited_bars,
        return_pct: trade.gain.map(|gain| gain.return_pct),
        profit: trade.gain.map(|gain| gain.profit),
        // Whoever buys on the effective date is too late for the dividend. Whoever still
        // holds the share when that day opens gets it.
        dividend_during_trade: dividend_dates
            .iter()
            .any(|date| entry_date < *date && *date <= exit_date),
    }
}

fn tally_of(simulated: &SimResult, bars: &[SimBar], test_bars: usize) -> Tally {
    let open = || simulated.trades.iter().filter(|trade| trade.gain.is_none());
    let counts = Counts {
        open_at_end: open().count() as u32,
        open_bars_held: open().map(|trade| trade.bars_held).sum(),
        open_exits_waiting: open().filter(|trade| trade.waited_bars > 0).count() as u32,
        open_waited_bars: open().map(|trade| trade.waited_bars).sum(),
        entries_without_range: simulated.entries_without_range,
        signals_on_last_bar: simulated.signals_on_last_bar,
        signals_while_in_position: simulated.signals_while_in_position,
        test_bars: test_bars as u32,
    };
    let closed = simulated.trades.iter().filter_map(|trade| {
        trade.gain.map(|gain| ClosedTrade {
            exit_date: bars[trade.exit_bar].date,
            return_pct: gain.return_pct,
            profit: gain.profit,
            bars_held: trade.bars_held,
            waited_bars: trade.waited_bars,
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
