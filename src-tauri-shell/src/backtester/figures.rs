//! Trades to figures, with the rule of 30 trades. Pure: it uses nothing but the types in
//! this file.
//!
//! Under [`MIN_TRADES_FOR_RATES`] closed trades there are counts only, no rate and no
//! average return. A few trades say too little, and a percentage would hide that.

use std::collections::BTreeMap;

pub const MIN_TRADES_FOR_RATES: u32 = 30;
/// 95% of a normal distribution lies within this many deviations.
const Z_95: f64 = 1.96;

/// Exit reason category kept pure inside `figures.rs` so this module imports nothing else.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum ExitKind {
    Signal,
    Time,
    Stop,
    StopGap,
    Target,
    TargetGap,
    TrailingStop,
    TrailingStopGap,
    BreakevenStop,
    BreakevenStopGap,
    AtrStop,
    AtrStopGap,
    AtrTarget,
    AtrTargetGap,
    OpenAtEnd,
    StoppedTrading,
    DayEnd,
}

/// Breakdown of closed trades grouped by exit reason (always populated, even under 30 trades).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ExitBreakdown {
    pub reason: ExitKind,
    pub count: u64,
    pub win_count: u64,
    pub total_profit: f64,
    pub average_return_pct: f64,
}

/// What the figures need from a closed trade.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ClosedTrade {
    /// `YYYYMMDD`.
    pub exit_date: u32,
    /// Optional intraday exit timestamp in UTC microseconds for deterministic streak ordering.
    pub exit_time_us: Option<i64>,
    pub reason: ExitKind,
    pub return_pct: f64,
    pub profit: f64,
    pub bars_held: u32,
    pub waited_bars: u32,
    pub mae_pct: Option<f64>,
    pub mfe_pct: Option<f64>,
}

/// What the figures need beside the closed trades.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Counts {
    pub open_at_end: u32,
    /// Bars the open trades were held on so far.
    pub open_bars_held: u32,
    /// Open trades whose exit waits, and the bars it waited so far.
    pub open_exits_waiting: u32,
    pub open_waited_bars: u32,
    pub entries_without_range: u32,
    pub signals_on_last_bar: u32,
    pub signals_while_in_position: u32,
    /// The bars of the test period.
    pub test_bars: u32,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Figures {
    pub closed_trades: u64,
    pub open_at_end: u64,
    pub wins: u64,
    pub losses: u64,
    /// Closed trades that gained exactly nothing. They are neither wins nor losses.
    pub unchanged: u64,
    pub entries_without_range: u64,
    pub signals_on_last_bar: u64,
    pub signals_while_in_position: u64,
    /// Trades whose exit had to wait, and the bars they waited in all. An exit that still
    /// waits at the end counts too.
    pub exits_that_waited: u64,
    pub waited_bars: u64,
    pub total_profit: f64,
    /// Of the closed trades. `None` without one.
    pub average_bars_held: Option<f64>,
    /// Of the bars of the test period. `None` without one.
    pub bars_in_position_pct: Option<f64>,
    /// Closed trades grouped by exit reason (always populated, even under 30 trades).
    pub exit_breakdown: Vec<ExitBreakdown>,
    /// `None` under [`MIN_TRADES_FOR_RATES`] closed trades: too few to judge.
    pub rates: Option<Rates>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Rates {
    pub win_rate_pct: f64,
    /// The 95% range of the win rate.
    pub win_rate_low_pct: f64,
    pub win_rate_high_pct: f64,
    /// `None` when there was no win.
    pub average_win_pct: Option<f64>,
    /// `None` when there was no loss. Below zero otherwise.
    pub average_loss_pct: Option<f64>,
    /// The average return of a trade.
    pub expectancy_pct: f64,
    /// How far the running profit fell from its highest point, at the end of a day. It
    /// starts at zero, so a loss from the start counts too. Never below zero.
    pub largest_fall: f64,
    /// `gross_profit / gross_loss.abs()`. `None` when gross loss is zero.
    pub profit_factor: Option<f64>,
    /// `average_win_pct / average_loss_pct.abs()`. `None` when there is no win or no loss.
    pub payoff_ratio: Option<f64>,
    pub median_return_pct: Option<f64>,
    pub max_win_streak: u32,
    pub max_loss_streak: u32,
    /// `sqrt(N) * mean(return_pct) / sample_stddev(return_pct)`. `None` if stddev is zero.
    pub sqn: Option<f64>,
    pub average_mae_pct: Option<f64>,
    pub average_mfe_pct: Option<f64>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq)]
struct ExitBucket {
    count: u64,
    win_count: u64,
    total_profit: f64,
    return_sum: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct StreakPoint {
    exit_date: u32,
    exit_time_us: i64,
    symbol_index: u32,
    /// `1` for win, `-1` for loss, `0` for unchanged (resets both streaks).
    sign: i8,
}

/// Adds trades up, for one symbol or for a run.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Tally {
    closed: u64,
    wins: u64,
    losses: u64,
    open_at_end: u64,
    entries_without_range: u64,
    signals_on_last_bar: u64,
    signals_while_in_position: u64,
    exits_that_waited: u64,
    waited_bars: u64,
    closed_bars_held: u64,
    open_bars_held: u64,
    test_bars: u64,
    return_sum: f64,
    win_sum: f64,
    loss_sum: f64,
    gross_profit: f64,
    gross_loss: f64,
    profit_sum: f64,
    mae_sum: f64,
    mae_count: u64,
    mfe_sum: f64,
    mfe_count: u64,
    profit_by_day: BTreeMap<u32, f64>,
    exit_breakdown: BTreeMap<ExitKind, ExitBucket>,
    returns: Vec<f64>,
    outcomes: Vec<StreakPoint>,
}

impl Tally {
    pub fn of(trades: impl IntoIterator<Item = ClosedTrade>, counts: Counts) -> Self {
        let mut tally = Self {
            open_at_end: counts.open_at_end.into(),
            open_bars_held: counts.open_bars_held.into(),
            exits_that_waited: counts.open_exits_waiting.into(),
            waited_bars: counts.open_waited_bars.into(),
            entries_without_range: counts.entries_without_range.into(),
            signals_on_last_bar: counts.signals_on_last_bar.into(),
            signals_while_in_position: counts.signals_while_in_position.into(),
            test_bars: counts.test_bars.into(),
            ..Self::default()
        };
        for trade in trades {
            tally.closed += 1;
            tally.return_sum += trade.return_pct;
            tally.profit_sum += trade.profit;
            let sign = if trade.return_pct > 0.0 {
                tally.wins += 1;
                tally.win_sum += trade.return_pct;
                1
            } else if trade.return_pct < 0.0 {
                tally.losses += 1;
                tally.loss_sum += trade.return_pct;
                -1
            } else {
                0
            };
            if trade.profit > 0.0 {
                tally.gross_profit += trade.profit;
            } else if trade.profit < 0.0 {
                tally.gross_loss += trade.profit;
            }
            if let Some(mae) = trade.mae_pct {
                tally.mae_sum += mae;
                tally.mae_count += 1;
            }
            if let Some(mfe) = trade.mfe_pct {
                tally.mfe_sum += mfe;
                tally.mfe_count += 1;
            }
            tally.closed_bars_held += u64::from(trade.bars_held);
            tally.exits_that_waited += u64::from(trade.waited_bars > 0);
            tally.waited_bars += u64::from(trade.waited_bars);
            *tally.profit_by_day.entry(trade.exit_date).or_default() += trade.profit;
            let bucket = tally.exit_breakdown.entry(trade.reason).or_default();
            bucket.count += 1;
            bucket.win_count += u64::from(trade.return_pct > 0.0);
            bucket.total_profit += trade.profit;
            bucket.return_sum += trade.return_pct;
            tally.returns.push(trade.return_pct);
            tally.outcomes.push(StreakPoint {
                exit_date: trade.exit_date,
                exit_time_us: trade.exit_time_us.unwrap_or(0),
                symbol_index: 0,
                sign,
            });
        }
        tally
    }

    /// Adds the trades of another symbol. The last digits depend on the order of adding, so
    /// a run adds its symbols in the order of its list.
    pub fn add(&mut self, other: &Self) {
        self.add_with_symbol_index(other, 0);
    }

    /// Adds the trades of another symbol tagged with `symbol_index` so streaks remain
    /// deterministically ordered by `(exit_date, exit_time_us, symbol_index)`.
    pub fn add_with_symbol_index(&mut self, other: &Self, symbol_index: u32) {
        self.closed += other.closed;
        self.wins += other.wins;
        self.losses += other.losses;
        self.open_at_end += other.open_at_end;
        self.entries_without_range += other.entries_without_range;
        self.signals_on_last_bar += other.signals_on_last_bar;
        self.signals_while_in_position += other.signals_while_in_position;
        self.exits_that_waited += other.exits_that_waited;
        self.waited_bars += other.waited_bars;
        self.closed_bars_held += other.closed_bars_held;
        self.open_bars_held += other.open_bars_held;
        self.test_bars += other.test_bars;
        self.return_sum += other.return_sum;
        self.win_sum += other.win_sum;
        self.loss_sum += other.loss_sum;
        self.gross_profit += other.gross_profit;
        self.gross_loss += other.gross_loss;
        self.profit_sum += other.profit_sum;
        self.mae_sum += other.mae_sum;
        self.mae_count += other.mae_count;
        self.mfe_sum += other.mfe_sum;
        self.mfe_count += other.mfe_count;
        for (day, profit) in &other.profit_by_day {
            *self.profit_by_day.entry(*day).or_default() += profit;
        }
        for (reason, bucket) in &other.exit_breakdown {
            let entry = self.exit_breakdown.entry(*reason).or_default();
            entry.count += bucket.count;
            entry.win_count += bucket.win_count;
            entry.total_profit += bucket.total_profit;
            entry.return_sum += bucket.return_sum;
        }
        self.returns.extend_from_slice(&other.returns);
        self.outcomes
            .extend(other.outcomes.iter().map(|item| StreakPoint {
                symbol_index,
                ..*item
            }));
    }

    pub fn figures(&self) -> Figures {
        let exit_breakdown = self
            .exit_breakdown
            .iter()
            .filter(|(_, bucket)| bucket.count > 0)
            .map(|(reason, bucket)| ExitBreakdown {
                reason: *reason,
                count: bucket.count,
                win_count: bucket.win_count,
                total_profit: bucket.total_profit,
                average_return_pct: bucket.return_sum / bucket.count as f64,
            })
            .collect();
        Figures {
            closed_trades: self.closed,
            open_at_end: self.open_at_end,
            wins: self.wins,
            losses: self.losses,
            unchanged: self.closed - self.wins - self.losses,
            entries_without_range: self.entries_without_range,
            signals_on_last_bar: self.signals_on_last_bar,
            signals_while_in_position: self.signals_while_in_position,
            exits_that_waited: self.exits_that_waited,
            waited_bars: self.waited_bars,
            total_profit: self.profit_sum,
            average_bars_held: average(self.closed_bars_held as f64, self.closed),
            bars_in_position_pct: average(
                (self.closed_bars_held + self.open_bars_held) as f64 * 100.0,
                self.test_bars,
            ),
            exit_breakdown,
            rates: (self.closed >= u64::from(MIN_TRADES_FOR_RATES)).then(|| self.rates()),
        }
    }

    fn rates(&self) -> Rates {
        let (low, high) = win_rate_range(self.wins, self.closed);
        let average_win_pct = average(self.win_sum, self.wins);
        let average_loss_pct = average(self.loss_sum, self.losses);
        let expectancy_pct = self.return_sum / self.closed as f64;
        let profit_factor = if self.gross_loss < 0.0 {
            Some(self.gross_profit / self.gross_loss.abs())
        } else {
            None
        };
        let payoff_ratio = match (average_win_pct, average_loss_pct) {
            (Some(win), Some(loss)) if loss < 0.0 => Some(win / loss.abs()),
            _ => None,
        };
        let (median_return_pct, sqn) = return_distribution_stats(&self.returns, expectancy_pct);
        let (max_win_streak, max_loss_streak) = max_streaks(&self.outcomes);
        Rates {
            win_rate_pct: self.wins as f64 * 100.0 / self.closed as f64,
            win_rate_low_pct: low,
            win_rate_high_pct: high,
            average_win_pct,
            average_loss_pct,
            expectancy_pct,
            largest_fall: self.largest_fall(),
            profit_factor,
            payoff_ratio,
            median_return_pct,
            max_win_streak,
            max_loss_streak,
            sqn,
            average_mae_pct: average(self.mae_sum, self.mae_count),
            average_mfe_pct: average(self.mfe_sum, self.mfe_count),
        }
    }

    fn largest_fall(&self) -> f64 {
        let (mut running, mut highest, mut fall) = (0.0_f64, 0.0_f64, 0.0_f64);
        for profit in self.profit_by_day.values() {
            running += profit;
            highest = highest.max(running);
            fall = fall.max(highest - running);
        }
        fall
    }
}

fn return_distribution_stats(returns: &[f64], mean: f64) -> (Option<f64>, Option<f64>) {
    if returns.is_empty() {
        return (None, None);
    }
    let mut sorted = returns.to_vec();
    sorted.sort_by(f64::total_cmp);
    let mid = sorted.len() / 2;
    let median = if sorted.len() % 2 == 1 {
        sorted[mid]
    } else {
        (sorted[mid - 1] + sorted[mid]) / 2.0
    };
    let sqn = if sorted.len() >= 2 {
        let variance_sum: f64 = sorted
            .iter()
            .map(|value| {
                let diff = value - mean;
                diff * diff
            })
            .sum();
        let stddev = (variance_sum / (sorted.len() - 1) as f64).sqrt();
        if stddev > 0.0 && stddev.is_finite() {
            Some((sorted.len() as f64).sqrt() * mean / stddev)
        } else {
            None
        }
    } else {
        None
    };
    (Some(median), sqn)
}

fn max_streaks(outcomes: &[StreakPoint]) -> (u32, u32) {
    if outcomes.is_empty() {
        return (0, 0);
    }
    let mut ordered = outcomes.to_vec();
    ordered.sort_by_key(|item| (item.exit_date, item.exit_time_us, item.symbol_index));
    let (mut cur_win, mut cur_loss, mut max_win, mut max_loss) = (0_u32, 0_u32, 0_u32, 0_u32);
    for item in ordered {
        match item.sign {
            1 => {
                cur_win += 1;
                cur_loss = 0;
                max_win = max_win.max(cur_win);
            }
            -1 => {
                cur_loss += 1;
                cur_win = 0;
                max_loss = max_loss.max(cur_loss);
            }
            _ => {
                cur_win = 0;
                cur_loss = 0;
            }
        }
    }
    (max_win, max_loss)
}

fn average(sum: f64, count: u64) -> Option<f64> {
    (count > 0).then(|| sum / count as f64)
}

/// The Wilson score interval of a win rate, in percent. 18 wins of 30 give 42% to 75%.
fn win_rate_range(wins: u64, trades: u64) -> (f64, f64) {
    let count = trades as f64;
    let rate = wins as f64 / count;
    let z2 = Z_95 * Z_95;
    let middle = rate + z2 / (2.0 * count);
    let half = Z_95 * (rate * (1.0 - rate) / count + z2 / (4.0 * count * count)).sqrt();
    let scale = 100.0 / (1.0 + z2 / count);
    (
        ((middle - half) * scale).max(0.0),
        ((middle + half) * scale).min(100.0),
    )
}

#[cfg(test)]
#[path = "figures_tests.rs"]
mod tests;
