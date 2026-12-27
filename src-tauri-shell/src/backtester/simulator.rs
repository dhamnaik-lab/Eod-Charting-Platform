//! Bars and flags to trades. Pure: it uses nothing but the types in this file.
//!
//! One position at a time, buy side. A signal on the close of a bar fills at the open of
//! the next one, never on its own bar. A stop counts before a target when one bar holds
//! both. A bar with one single price (high equal to low) fills nothing, because a share
//! locked at its price band cannot be traded. The rules are those of section 6.5 of the
//! Backtester plan, and the step numbers below are its numbers.

/// A finished bar. `date` is `YYYYMMDD`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SimBar {
    pub date: u32,
    pub open: f64,
    pub high: f64,
    pub low: f64,
    pub close: f64,
}

/// One value for each bar: yes, no, or `None` while it is not known yet.
/// An entry is an event on one bar, an exit is a state.
#[derive(Debug, Clone, Copy)]
pub struct SimFlags<'a> {
    pub entry: &'a [Option<bool>],
    pub exit: &'a [Option<bool>],
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SimRules {
    /// Percent below the entry price.
    pub stop_loss_pct: Option<f64>,
    /// Percent above the entry price.
    pub target_pct: Option<f64>,
    /// The entry bar counts as 1.
    pub max_holding_bars: Option<u32>,
    /// 0.10 means 0.10%.
    pub cost_pct_per_side: f64,
    /// The same amount for each trade.
    pub trade_amount: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExitReason {
    Signal,
    Time,
    Stop,
    StopGap,
    Target,
    TargetGap,
    OpenAtEnd,
}

impl ExitReason {
    /// Whether the exit was filled at the open of its bar.
    pub fn is_at_the_open(self) -> bool {
        matches!(
            self,
            Self::Signal | Self::Time | Self::StopGap | Self::TargetGap
        )
    }
}

/// The gain of a closed trade, after costs.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Gain {
    pub return_pct: f64,
    pub profit: f64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Trade {
    /// The bar on whose close the entry signal came.
    pub signal_bar: usize,
    pub entry_bar: usize,
    pub entry_price: f64,
    /// The bar on whose close the exit was decided. A stop or a target needs none.
    pub exit_signal_bar: Option<usize>,
    /// For a trade that is still open, the last bar.
    pub exit_bar: usize,
    /// For a trade that is still open, the last close.
    pub exit_price: f64,
    pub reason: ExitReason,
    /// The bars the position was held on, the entry bar among them. A bar at whose open it
    /// was sold does not count.
    pub bars_held: u32,
    /// The bars on which an exit waited because nothing could be filled.
    pub waited_bars: u32,
    /// Worst adverse price excursion from entry fill while held, in percent (before costs, `<= 0`).
    pub mae_pct: Option<f64>,
    /// Best favorable price excursion from entry fill while held, in percent (before costs, `>= 0`).
    pub mfe_pct: Option<f64>,
    /// `None` while the trade is still open.
    pub gain: Option<Gain>,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct SimResult {
    /// In time order. Only the last one can be open.
    pub trades: Vec<Trade>,
    /// Entries dropped because their bar had no range.
    pub entries_without_range: u32,
    /// An entry signal on the last bar. There is no next bar to fill it.
    pub signals_on_last_bar: u32,
    /// Entry signals on a bar on which a position was held.
    pub signals_while_in_position: u32,
}

/// What a trade of `trade_amount` gains between two prices, after the cost on each side.
pub fn gain_between(entry_price: f64, exit_price: f64, rules: &SimRules) -> Gain {
    let buy = entry_price * (1.0 + rules.cost_pct_per_side / 100.0);
    let sell = exit_price * (1.0 - rules.cost_pct_per_side / 100.0);
    let return_pct = (sell / buy - 1.0) * 100.0;
    Gain {
        return_pct,
        profit: rules.trade_amount * return_pct / 100.0,
    }
}

struct Position {
    signal_bar: usize,
    entry_bar: usize,
    entry_price: f64,
    stop: Option<f64>,
    target: Option<f64>,
    /// The bar an exit was decided on, and why. It fills at the next open that can fill.
    leaving: Option<(usize, ExitReason)>,
    waited_bars: u32,
    /// Lowest and highest traded prices seen while the position was held (decision F3).
    min_price_seen: f64,
    max_price_seen: f64,
}

impl Position {
    fn enter(signal_bar: usize, entry_bar: usize, entry_price: f64, rules: &SimRules) -> Self {
        Self {
            signal_bar,
            entry_bar,
            entry_price,
            // Multiplied before divided, so that 10% above 100 is 110 and not a hair more:
            // a bar that touches the price must reach it.
            stop: rules
                .stop_loss_pct
                .map(|percent| entry_price * (100.0 - percent) / 100.0),
            target: rules
                .target_pct
                .map(|percent| entry_price * (100.0 + percent) / 100.0),
            leaving: None,
            waited_bars: 0,
            min_price_seen: entry_price,
            max_price_seen: entry_price,
        }
    }

    /// Goes through one bar. Answers with the price and the reason when the position is
    /// left on it.
    fn hold(
        &mut self,
        index: usize,
        bar: &SimBar,
        exit_value: Option<bool>,
        max_holding_bars: Option<u32>,
    ) -> Option<(f64, ExitReason)> {
        // 1. Nothing fills on a bar without a range. An exit can still be decided on its close.
        if !has_range(bar) {
            self.waited_bars += u32::from(self.leaving.is_some());
        } else if let Some((price, reason)) = self.fill(index, bar) {
            // Decision F3: on any exit bar, fold only the fill price (never post-fill high/low).
            self.min_price_seen = self.min_price_seen.min(price);
            self.max_price_seen = self.max_price_seen.max(price);
            return Some((price, reason));
        }
        // Position stayed open through this bar; include its full low/high range.
        self.min_price_seen = self.min_price_seen.min(bar.low);
        self.max_price_seen = self.max_price_seen.max(bar.high);
        // 6. and 7. are decided on the close, so they wait for the next open that can fill.
        //    What was decided first stays.
        if self.leaving.is_none() {
            let held = index - self.entry_bar + 1;
            if exit_value == Some(true) {
                self.leaving = Some((index, ExitReason::Signal));
            } else if max_holding_bars.is_some_and(|most| held >= most as usize) {
                self.leaving = Some((index, ExitReason::Time));
            }
        }
        None
    }

    /// What is sold on a bar with a range, if anything.
    fn fill(&self, index: usize, bar: &SimBar) -> Option<(f64, ExitReason)> {
        // 2. An exit decided on an earlier bar fills at the open.
        if let Some((_, reason)) = self.leaving {
            return Some((bar.open, reason));
        }
        // 3. A gap past the stop or the target fills at the open. The entry itself was at
        //    the open of its bar, so there is no gap on that one.
        if index > self.entry_bar {
            if self.stop.is_some_and(|stop| bar.open <= stop) {
                return Some((bar.open, ExitReason::StopGap));
            }
            if self.target.is_some_and(|target| bar.open >= target) {
                return Some((bar.open, ExitReason::TargetGap));
            }
        }
        // 4. The stop comes before the target: a bar does not say which came first.
        if let Some(stop) = self.stop.filter(|stop| bar.low <= *stop) {
            return Some((stop, ExitReason::Stop));
        }
        // 5.
        if let Some(target) = self.target.filter(|target| bar.high >= *target) {
            return Some((target, ExitReason::Target));
        }
        None
    }

    fn close(self, exit_bar: usize, price: f64, reason: ExitReason, rules: &SimRules) -> Trade {
        let still_open = reason == ExitReason::OpenAtEnd;
        let held = exit_bar - self.entry_bar + usize::from(!reason.is_at_the_open());
        let raw_mae =
            ((self.min_price_seen.min(self.entry_price) / self.entry_price) - 1.0) * 100.0;
        let raw_mfe =
            ((self.max_price_seen.max(self.entry_price) / self.entry_price) - 1.0) * 100.0;
        let mae_pct = if raw_mae == 0.0 { 0.0 } else { raw_mae };
        let mfe_pct = if raw_mfe == 0.0 { 0.0 } else { raw_mfe };
        Trade {
            signal_bar: self.signal_bar,
            entry_bar: self.entry_bar,
            entry_price: self.entry_price,
            exit_signal_bar: self.leaving.map(|(bar, _)| bar),
            exit_bar,
            exit_price: price,
            reason,
            bars_held: held as u32,
            waited_bars: self.waited_bars,
            mae_pct: Some(mae_pct),
            mfe_pct: Some(mfe_pct),
            gain: (!still_open).then(|| gain_between(self.entry_price, price, rules)),
        }
    }
}

enum State {
    Flat,
    /// An entry decided on the close of this bar waits for the next open.
    EntryWaits(usize),
    Held(Position),
}

/// Whether anything can be bought or sold on a bar.
pub fn has_range(bar: &SimBar) -> bool {
    bar.high > bar.low
}

/// Runs a strategy over the bars. No entry signal before `first_entry_index` counts; the
/// bars before it are there for the flags to warm up.
pub fn simulate(
    bars: &[SimBar],
    flags: SimFlags<'_>,
    rules: &SimRules,
    first_entry_index: usize,
) -> SimResult {
    simulate_unless(bars, flags, rules, first_entry_index, || false)
        .expect("a run that nobody stops comes to its end")
}

/// The same, but it asks before each bar whether to stop. `None` when it was stopped.
pub fn simulate_unless(
    bars: &[SimBar],
    flags: SimFlags<'_>,
    rules: &SimRules,
    first_entry_index: usize,
    stopped: impl Fn() -> bool,
) -> Option<SimResult> {
    let value = |values: &[Option<bool>], index: usize| values.get(index).copied().flatten();
    let mut result = SimResult::default();
    let mut state = State::Flat;
    for (index, bar) in bars.iter().enumerate() {
        if stopped() {
            return None;
        }
        let signal = index >= first_entry_index && value(flags.entry, index) == Some(true);
        let mut position = match state {
            State::Flat => {
                if signal && index + 1 < bars.len() {
                    state = State::EntryWaits(index);
                } else if signal {
                    result.signals_on_last_bar += 1;
                }
                continue;
            }
            // The flags give an entry on the bar a condition becomes true, so the bar after
            // a signal never has one of its own that this could lose.
            State::EntryWaits(_) if !has_range(bar) => {
                result.entries_without_range += 1;
                state = State::Flat;
                continue;
            }
            State::EntryWaits(signal_bar) => Position::enter(signal_bar, index, bar.open, rules),
            State::Held(position) => position,
        };
        // 8. No second position, and no new entry on the bar on which one was left.
        result.signals_while_in_position += u32::from(signal);
        let left = position.hold(index, bar, value(flags.exit, index), rules.max_holding_bars);
        state = match left {
            Some((price, reason)) => {
                result
                    .trades
                    .push(position.close(index, price, reason, rules));
                State::Flat
            }
            None => State::Held(position),
        };
    }
    if let (State::Held(position), Some(last)) = (state, bars.last()) {
        result.trades.push(position.close(
            bars.len() - 1,
            last.close,
            ExitReason::OpenAtEnd,
            rules,
        ));
    }
    Some(result)
}

#[cfg(test)]
#[path = "simulator_tests.rs"]
mod tests;
