// The user's own signal rules in the intraday scan (scanner roadmap, part 7c).
//
// - A rule compares two sides: a price of the bar, a fixed number, or an EMA,
//   SMA or RSI with its own period. The app sends what each side is. Nothing
//   here knows about charts.
// - It matches as the chart marks it (`src/engine/Signals.ts`): on the bar on
//   which the first side goes past the second. "Greater than" and "less than"
//   match on that bar only, as the two crosses do.
// - EMA and RSI are those of the native scanner, and RSI is compared with two
//   decimals, as the chart shows it. A test compares every bar with the
//   answer of the Daily Scan (`native_scanner/custom_signals.rs`).
// - An average remembers the bars before it. Each rule says how many it needs,
//   so its answer does not depend on which other rules are chosen.

use std::ops::Range;

use serde::Deserialize;

use super::intraday_scan_rules::{Direction, Hit};
use super::intraday_scan_signals::chart_sma;
use crate::native_scanner::ast::{ema, rsi};
use crate::native_scanner::custom_signals::{
    round_chart_rsi, Condition, OhlcSource, MAX_LABEL_BYTES, MAX_RULE_ID_BYTES,
};
use crate::native_scanner::reader::NativeBar;

/// What the id of an own rule starts with. No other rule's id does, so an own
/// rule can never be taken for one of them.
pub const OWN_RULE_PREFIX: &str = "own:";
const MAX_AVERAGE_PERIOD: usize = 200;
const MAX_RSI_PERIOD: usize = 100;

/// A rule of the user, with all that is needed to judge it.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OwnRule {
    /// [`OWN_RULE_PREFIX`] and the id the rule was saved under.
    pub id: String,
    /// What the user calls it. Matches and notes carry it, so that a result can
    /// be read after the rule was renamed or deleted.
    pub label: String,
    pub condition_type: Condition,
    pub series_a: Side,
    pub series_b: Side,
}

/// What a rule compares.
#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
pub enum Side {
    Constant { value: f64 },
    Ohlc { source: OhlcSource },
    Ema { period: usize, source: OhlcSource },
    Sma { period: usize, source: OhlcSource },
    Rsi { period: usize, source: OhlcSource },
}

impl Side {
    fn check(self) -> Result<(), String> {
        let (name, period, most) = match self {
            Self::Constant { value } if !value.is_finite() => {
                return Err("compares with a number that is not valid".to_string());
            }
            Self::Constant { .. } | Self::Ohlc { .. } => return Ok(()),
            Self::Ema { period, .. } => ("EMA", period, MAX_AVERAGE_PERIOD),
            Self::Sma { period, .. } => ("SMA", period, MAX_AVERAGE_PERIOD),
            Self::Rsi { period, .. } => ("RSI", period, MAX_RSI_PERIOD),
        };
        if (1..=most).contains(&period) {
            return Ok(());
        }
        Err(format!(
            "uses {name} {period}. A scan calculates {name} 1 to {most}"
        ))
    }

    /// How many bars must lie before a bar: enough for a value on the bar
    /// before it too.
    fn bars_before(self) -> usize {
        match self {
            Self::Constant { .. } | Self::Ohlc { .. } => 1,
            Self::Ema { period, .. } | Self::Sma { period, .. } => period,
            Self::Rsi { period, .. } => period + 1,
        }
    }

    /// After how many bars the value no longer depends on where they start. In
    /// 60 days of three symbols the crosses of an EMA 200 were those of a chart
    /// with all bars from 1,000 bars on, and those of an RSI 50 from 500 on.
    fn bars_to_settle(self) -> usize {
        match self {
            Self::Constant { .. } | Self::Ohlc { .. } => 1,
            Self::Ema { period, .. } => 10 * period,
            Self::Sma { period, .. } => period + 1,
            Self::Rsi { period, .. } => 20 * period,
        }
    }

    /// A value for each bar that has one.
    fn values(self, bars: &[NativeBar]) -> Vec<Option<f64>> {
        let prices = |source: OhlcSource| -> Vec<Option<f64>> {
            bars.iter().map(|bar| Some(source.value(bar))).collect()
        };
        match self {
            Self::Constant { value } => vec![Some(value); bars.len()],
            Self::Ohlc { source } => prices(source),
            Self::Ema { period, source } => ema(&prices(source), period),
            Self::Sma { period, source } => chart_sma(bars, period, |bar| source.value(bar)),
            Self::Rsi { period, source } => rsi(&prices(source), period)
                .into_iter()
                .map(|value| value.map(round_chart_rsi))
                .collect(),
        }
    }
}

impl OwnRule {
    /// Checks what the app sent. The message names the rule.
    pub fn check(&self) -> Result<(), String> {
        let saved_id = self.id.strip_prefix(OWN_RULE_PREFIX).unwrap_or_default();
        if saved_id.trim().is_empty() || saved_id.len() > MAX_RULE_ID_BYTES {
            return Err("An own signal rule has an id that is not valid.".to_string());
        }
        if self.label.trim().is_empty() || self.label.len() > MAX_LABEL_BYTES {
            return Err("An own signal rule has no name, or one that is too long.".to_string());
        }
        self.series_a
            .check()
            .and_then(|()| self.series_b.check())
            .map_err(|reason| format!("The signal rule \"{}\" {reason}.", self.label))
    }

    /// How many bars must lie before a bar for the rule to be judged there.
    pub fn bars_before(&self) -> usize {
        self.series_a.bars_before().max(self.series_b.bars_before())
    }

    /// How many bars before the day the rule wants to look at.
    pub fn bars_to_settle(&self) -> usize {
        self.series_a
            .bars_to_settle()
            .max(self.series_b.bars_to_settle())
    }

    /// The bars of `judged` on which the first side goes past the second, in
    /// time order. The level is the price of the second side. With an RSI on
    /// either side there is none, as it is no price.
    pub fn hits(&self, bars: &[NativeBar], judged: Range<usize>, price_scale: f64) -> Vec<Hit> {
        let first = self.series_a.values(bars);
        let second = self.series_b.values(bars);
        let up = self.condition_type.is_up();
        let is_price = |side: Side| !matches!(side, Side::Rsi { .. });
        let has_level = is_price(self.series_a) && is_price(self.series_b);
        judged
            .filter_map(|bar| {
                let before = bar.checked_sub(1)?;
                let (first_before, second_before) = (first[before]?, second[before]?);
                let (first, second) = (first[bar]?, second[bar]?);
                let goes_past = if up {
                    first_before <= second_before && first > second
                } else {
                    first_before >= second_before && first < second
                };
                goes_past.then(|| Hit {
                    bar,
                    direction: if up {
                        Direction::Bullish
                    } else {
                        Direction::Bearish
                    },
                    level: has_level.then(|| second * price_scale),
                    volume_ratio: None,
                })
            })
            .collect()
    }
}

#[cfg(test)]
#[path = "intraday_scan_own_signals_tests.rs"]
pub(crate) mod tests;
