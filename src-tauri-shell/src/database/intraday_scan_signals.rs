// The ready-made signals of the intraday scan (scanner roadmap, part 7c).
//
// - They are the four of the daily Scanner (`native_scanner/preset_signals.rs`):
//   EMA 20 across SMA 50, and RSI 14 back across 30 or 70. The averages are
//   added up as the chart adds them, and RSI is compared as the chart shows
//   it, with two decimals.
// - The daily Scanner judges the last bar only. Here every bar of a day is
//   judged, so each average is worked out once for all bars. A test compares
//   the two on every bar.
// - A signal belongs to the bar on which the line is crossed.

use std::cmp::Ordering;
use std::ops::Range;

use super::intraday_scan_rules::{Direction, Hit};
use crate::native_scanner::ast::{ema, rsi};
use crate::native_scanner::preset_signals::compare_chart_rsi;
use crate::native_scanner::reader::NativeBar;

const FAST_EMA: usize = 20;
const SLOW_SMA: usize = 50;
const RSI: usize = 14;
const OVERSOLD: f64 = 30.0;
const OVERBOUGHT: f64 = 70.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Signal {
    GoldenCross,
    DeathCross,
    RsiOversoldBounce,
    RsiOverboughtDrop,
}

impl Signal {
    pub const ALL: [Signal; 4] = [
        Self::GoldenCross,
        Self::DeathCross,
        Self::RsiOversoldBounce,
        Self::RsiOverboughtDrop,
    ];

    pub fn id(self) -> &'static str {
        match self {
            Self::GoldenCross => "signal_golden_cross",
            Self::DeathCross => "signal_death_cross",
            Self::RsiOversoldBounce => "signal_rsi_oversold_bounce",
            Self::RsiOverboughtDrop => "signal_rsi_overbought_drop",
        }
    }

    pub fn from_id(id: &str) -> Option<Signal> {
        Self::ALL.into_iter().find(|signal| signal.id() == id)
    }

    /// How many bars must lie before a bar: enough for a value on the bar
    /// before it too.
    pub fn bars_before(self) -> usize {
        match self {
            Self::GoldenCross | Self::DeathCross => SLOW_SMA,
            Self::RsiOversoldBounce | Self::RsiOverboughtDrop => RSI + 1,
        }
    }

    fn is_upward(self) -> bool {
        matches!(self, Self::GoldenCross | Self::RsiOversoldBounce)
    }
}

/// The averages of one symbol, a value for each bar that has one.
pub struct Signals {
    fast: Vec<Option<f64>>,
    slow: Vec<Option<f64>>,
    rsi: Vec<Option<f64>>,
}

impl Signals {
    pub fn new(bars: &[NativeBar]) -> Signals {
        let closes: Vec<_> = bars.iter().map(|bar| Some(bar.close)).collect();
        Signals {
            fast: ema(&closes, FAST_EMA),
            slow: chart_sma(bars, SLOW_SMA, |bar| bar.close),
            rsi: rsi(&closes, RSI),
        }
    }

    /// On which side of its line the signal stands at a bar.
    fn side(&self, signal: Signal, bar: usize) -> Option<Ordering> {
        match signal {
            Signal::GoldenCross | Signal::DeathCross => {
                self.fast[bar]?.partial_cmp(&self.slow[bar]?)
            }
            Signal::RsiOversoldBounce => compare_chart_rsi(self.rsi[bar]?, OVERSOLD),
            Signal::RsiOverboughtDrop => compare_chart_rsi(self.rsi[bar]?, OVERBOUGHT),
        }
    }

    /// The bars of `judged` on which a signal comes, in time order. The level
    /// of a cross is the price of the slow average. RSI has none, as it is no price.
    pub fn hits(&self, signal: Signal, judged: Range<usize>, price_scale: f64) -> Vec<Hit> {
        let (beyond, direction) = if signal.is_upward() {
            (Ordering::Greater, Direction::Bullish)
        } else {
            (Ordering::Less, Direction::Bearish)
        };
        judged
            .filter(|&bar| {
                let before = bar.checked_sub(1).and_then(|bar| self.side(signal, bar));
                before.is_some_and(|side| side != beyond) && self.side(signal, bar) == Some(beyond)
            })
            .map(|bar| Hit {
                bar,
                direction,
                level: match signal {
                    Signal::GoldenCross | Signal::DeathCross => {
                        self.slow[bar].map(|price| price * price_scale)
                    }
                    Signal::RsiOversoldBounce | Signal::RsiOverboughtDrop => None,
                },
                volume_ratio: None,
            })
            .collect()
    }
}

/// The simple average of a price of the bars, added up in the order the chart
/// uses: the oldest price goes before the new one comes.
pub fn chart_sma(
    bars: &[NativeBar],
    period: usize,
    price: impl Fn(&NativeBar) -> f64,
) -> Vec<Option<f64>> {
    let mut sum = 0.0;
    bars.iter()
        .enumerate()
        .map(|(index, bar)| {
            if index >= period {
                sum -= price(&bars[index - period]);
            }
            sum += price(bar);
            (index + 1 >= period).then(|| sum / period as f64)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::native_scanner::preset_signals::{evaluate, supported_ids};
    use crate::native_scanner::scan::ScanTarget;

    /// A made-up walk with prices of two decimals, in steps of 0.05.
    fn walk(count: usize, mut seed: u64) -> Vec<NativeBar> {
        let mut random = move |below: u64| {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            seed % below
        };
        let mut steps = 4_000_i64;
        (0..count)
            .map(|index| {
                steps += random(21) as i64 - 10;
                let close = steps as f64 * 5.0 / 100.0;
                NativeBar {
                    date: 20_000 + index as u32,
                    open: close,
                    high: close,
                    low: close,
                    close,
                    prev_close: None,
                    volume: 1.0,
                    open_interest: 0.0,
                }
            })
            .collect()
    }

    #[test]
    fn the_signals_are_the_ready_made_ones_of_the_daily_scanner() {
        let daily: Vec<_> = supported_ids().collect();
        assert_eq!(Signal::ALL.map(Signal::id).to_vec(), daily);
        for signal in Signal::ALL {
            assert_eq!(Signal::from_id(signal.id()), Some(signal));
        }
        assert_eq!(Signal::from_id("signal_active_custom_rules"), None);
    }

    #[test]
    fn every_bar_gets_the_answer_the_daily_scanner_gives_for_a_last_bar() {
        let target = ScanTarget {
            exchange: "X".to_string(),
            symbol: "ABC".to_string(),
        };
        for seed in [3, 77, 1_234] {
            let bars = walk(600, seed);
            let signals = Signals::new(&bars);
            for signal in Signal::ALL {
                let found: Vec<_> = signals
                    .hits(signal, 0..bars.len(), 100.0)
                    .iter()
                    .map(|hit| hit.bar)
                    .collect();
                let daily: Vec<_> = (0..bars.len())
                    .filter(|&last| evaluate(signal.id(), &target, &bars[..=last]).is_some())
                    .collect();
                assert_eq!(found, daily, "{signal:?} with seed {seed}");
                assert!(!found.is_empty(), "{signal:?} never came with seed {seed}");
                // No signal comes before the bars it needs, and none is lost there.
                assert!(found[0] >= signal.bars_before());
                assert_eq!(signals.side(signal, signal.bars_before() - 2), None);
                assert!(signals.side(signal, signal.bars_before() - 1).is_some());
            }
        }
    }

    #[test]
    fn a_cross_names_the_price_of_the_slow_average_and_rsi_names_none() {
        let bars = walk(600, 77);
        let signals = Signals::new(&bars);
        let cross = signals.hits(Signal::GoldenCross, 0..600, 100.0)[0];
        let closes = &bars[cross.bar + 1 - SLOW_SMA..=cross.bar];
        let average = closes.iter().map(|bar| bar.close).sum::<f64>() / SLOW_SMA as f64;
        assert!((cross.level.unwrap() / 100.0 - average).abs() < 1e-6);
        assert_eq!(cross.direction, Direction::Bullish);
        let drop = signals.hits(Signal::RsiOverboughtDrop, 0..600, 100.0)[0];
        assert_eq!((drop.level, drop.direction), (None, Direction::Bearish));
    }
}
