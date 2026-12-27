//! Phase B7: Backtester-only formula functions and chart-matching indicators.
//!
//! Every indicator here mirrors the chart implementation under `src/indicators/standard/`
//! (backed by `technicalindicators@3.1.0`) and is verified bar-by-bar against the TypeScript
//! parity fixture `src/features/scanner/fixtures/backtesterIndicatorParityFixtures.v1.json`.
//!
//! Rounding: none of these six indicators round their outputs; full IEEE-754 `f64` values are
//! returned, matching the chart builders (`atr.ts`, `macd.ts`, `bollinger.ts`, `adx.ts`,
//! `supertrend.ts`, `stoch.ts`).

use super::{
    ema, sma, AdxOutputV1, BollingerBandV1, DonchianOutputV1, EmaState, EvalBar, MacdOutputV1,
    Series, StochOutputV1, SupertrendOutputV1,
};

// --- Formula functions matching customFormulaEngine.ts -----------------------------------

pub(super) fn unary_abs(values: &[Option<f64>]) -> Series {
    values.iter().map(|v| v.map(f64::abs)).collect()
}

pub(super) fn shift_ref(values: &[Option<f64>], lookback: usize) -> Series {
    (0..values.len())
        .map(|index| index.checked_sub(lookback).and_then(|src| values[src]))
        .collect()
}

pub(super) fn shift_change(values: &[Option<f64>], lookback: usize) -> Series {
    (0..values.len())
        .map(|index| {
            let current = values[index]?;
            let previous = index.checked_sub(lookback).and_then(|src| values[src])?;
            Some(current - previous)
        })
        .collect()
}

pub(super) fn rolling_extreme(values: &[Option<f64>], period: usize, is_max: bool) -> Series {
    let mut out = vec![None; values.len()];
    if period == 0 || values.len() < period {
        return out;
    }
    for index in (period - 1)..values.len() {
        let start = index + 1 - period;
        let mut best: Option<f64> = None;
        let mut complete = true;
        for &val in &values[start..=index] {
            let Some(num) = val else {
                complete = false;
                break;
            };
            best = Some(match best {
                None => num,
                Some(acc) => {
                    if is_max {
                        acc.max(num)
                    } else {
                        acc.min(num)
                    }
                }
            });
        }
        if complete {
            out[index] = best;
        }
    }
    out
}

pub(super) fn pointwise_extrema(series_list: &[Series], length: usize, is_max: bool) -> Series {
    let mut out = vec![None; length];
    if series_list.is_empty() {
        return out;
    }
    for (index, slot) in out.iter_mut().enumerate() {
        let mut best: Option<f64> = None;
        let mut complete = true;
        for series in series_list {
            let Some(num) = series[index] else {
                complete = false;
                break;
            };
            best = Some(match best {
                None => num,
                Some(acc) => {
                    if is_max {
                        acc.max(num)
                    } else {
                        acc.min(num)
                    }
                }
            });
        }
        if complete {
            *slot = best;
        }
    }
    out
}

// --- Chart indicators matching src/indicators/standard/* ---------------------------------

/// Wilder's smoothing EMA matching `technicalindicators` `WEMA`:
/// seeded by the SMA of the first `period` inputs, then `((v - prev) * (1 / period)) + prev`.
struct WemaState {
    period: usize,
    exponent: f64,
    seed_count: usize,
    seed_sum: f64,
    current: Option<f64>,
}

impl WemaState {
    fn new(period: usize) -> Self {
        Self {
            period,
            exponent: 1.0 / period as f64,
            seed_count: 0,
            seed_sum: 0.0,
            current: None,
        }
    }

    fn advance(&mut self, value: f64) -> Option<f64> {
        if self.period == 0 {
            return None;
        }
        if let Some(prev) = self.current {
            let next = ((value - prev) * self.exponent) + prev;
            self.current = Some(next);
            return Some(next);
        }
        self.seed_sum += value;
        self.seed_count += 1;
        if self.seed_count == self.period {
            let seed = self.seed_sum / self.period as f64;
            self.current = Some(seed);
            return Some(seed);
        }
        None
    }
}

/// Wilder's cumulative smoothing sum matching `technicalindicators` `WilderSmoothing`:
/// seeded with the sum of the first `period` inputs, then `prev - (prev / period) + value`.
struct WilderSumState {
    period: usize,
    count: usize,
    sum: f64,
    current: Option<f64>,
}

impl WilderSumState {
    fn new(period: usize) -> Self {
        Self {
            period,
            count: 0,
            sum: 0.0,
            current: None,
        }
    }

    fn advance(&mut self, value: f64) -> Option<f64> {
        if self.period == 0 {
            return None;
        }
        if let Some(prev) = self.current {
            let next = prev - (prev / self.period as f64) + value;
            self.current = Some(next);
            return Some(next);
        }
        self.count += 1;
        self.sum += value;
        if self.count == self.period {
            self.current = Some(self.sum);
            return Some(self.sum);
        }
        None
    }
}

/// Chart ATR (`src/indicators/standard/volatility/atr.ts`):
/// `TrueRange` skips bar 0; `WEMA` emits its first value at bar index `period`.
pub(crate) fn wilder_atr(bars: &[EvalBar], period: usize) -> Series {
    let mut out = vec![None; bars.len()];
    if period == 0 || bars.len() <= period {
        return out;
    }
    let mut wema = WemaState::new(period);
    for i in 1..bars.len() {
        let prev_close = bars[i - 1].close;
        let tr = (bars[i].high - bars[i].low)
            .max((bars[i].high - prev_close).abs())
            .max((bars[i].low - prev_close).abs());
        out[i] = wema.advance(tr);
    }
    out
}

/// Chart MACD (`src/indicators/standard/momentum/macd.ts`):
/// `SimpleMAOscillator: false`, `SimpleMASignal: false` (all EMAs).
/// First MACD value appears at bar `slow_period - 1` (once both fast and slow EMAs exist).
/// First signal and histogram values appear `signal_period - 1` bars later.
pub(super) fn macd_series(
    input: &[Option<f64>],
    fast_period: usize,
    slow_period: usize,
    signal_period: usize,
    output: MacdOutputV1,
) -> Series {
    let n = input.len();
    let mut out = vec![None; n];
    if fast_period == 0 || slow_period == 0 || signal_period == 0 {
        return out;
    }
    let fast_ema = ema(input, fast_period);
    let slow_ema = ema(input, slow_period);
    let mut signal_state = EmaState::new(signal_period);

    for i in 0..n {
        let (Some(fast), Some(slow)) = (fast_ema[i], slow_ema[i]) else {
            let _ = signal_state.advance(None);
            continue;
        };
        let macd_val = fast - slow;
        let sig_val = signal_state.advance(Some(macd_val));
        out[i] = match output {
            MacdOutputV1::Line => Some(macd_val),
            // Match `technicalindicators` MACD.js (`signal ? format(signal) : undefined`).
            MacdOutputV1::Signal => sig_val.filter(|&v| v != 0.0),
            MacdOutputV1::Histogram => sig_val.map(|sig| macd_val - sig),
        };
    }
    out
}

/// Chart Bollinger Bands (`src/indicators/standard/volatility/bollinger.ts` and `bollingerBandAt.ts`):
/// Population standard deviation over `period` bars; first value at index `period - 1`.
pub(super) fn bollinger_series(
    input: &[Option<f64>],
    period: usize,
    std_dev: f64,
    band: BollingerBandV1,
) -> Series {
    let mut out = vec![None; input.len()];
    if period == 0 || input.len() < period {
        return out;
    }
    for i in (period - 1)..input.len() {
        let start = i + 1 - period;
        let mut sum = 0.0;
        let mut complete = true;
        for &val in &input[start..=i] {
            let Some(num) = val else {
                complete = false;
                break;
            };
            sum += num;
        }
        if !complete {
            continue;
        }
        let mean = sum / period as f64;
        let mut sq_sum = 0.0;
        for &val in &input[start..=i] {
            let diff = val.unwrap() - mean;
            sq_sum += diff * diff;
        }
        let sd = (sq_sum / period as f64).sqrt();
        out[i] = Some(match band {
            BollingerBandV1::Middle => mean,
            BollingerBandV1::Upper => mean + std_dev * sd,
            BollingerBandV1::Lower => mean - std_dev * sd,
        });
    }
    out
}

/// Chart ADX / +DI / -DI (`src/indicators/standard/trend/adx.ts` / `technicalindicators` `ADX`):
/// All three lines emit their first value at bar index `2 * period - 1`.
pub(super) fn adx_series(bars: &[EvalBar], period: usize, output: AdxOutputV1) -> Series {
    let mut out = vec![None; bars.len()];
    if period == 0 || bars.len() < 2 * period {
        return out;
    }
    let mut tr_smooth = WilderSumState::new(period);
    let mut pdm_smooth = WilderSumState::new(period);
    let mut mdm_smooth = WilderSumState::new(period);
    let mut dx_wema = WemaState::new(period);

    for i in 1..bars.len() {
        let prev = &bars[i - 1];
        let curr = &bars[i];
        let tr = (curr.high - curr.low)
            .max((curr.high - prev.close).abs())
            .max((curr.low - prev.close).abs());
        let up_move = curr.high - prev.high;
        let down_move = prev.low - curr.low;
        let pdm = if up_move > down_move && up_move > 0.0 {
            up_move
        } else {
            0.0
        };
        let mdm = if down_move > up_move && down_move > 0.0 {
            down_move
        } else {
            0.0
        };

        let last_atr = tr_smooth.advance(tr);
        let last_apdm = pdm_smooth.advance(pdm);
        let last_amdm = mdm_smooth.advance(mdm);
        if let (Some(atr_sum), Some(apdm), Some(amdm)) = (last_atr, last_apdm, last_amdm) {
            let pdi = (apdm * 100.0) / atr_sum;
            let mdi = (amdm * 100.0) / atr_sum;
            let di_diff = (pdi - mdi).abs();
            let di_sum = pdi + mdi;
            let dx = (di_diff / di_sum) * 100.0;
            if let Some(adx_val) = dx_wema.advance(dx) {
                let selected = match output {
                    AdxOutputV1::Adx => adx_val,
                    AdxOutputV1::PlusDi => pdi,
                    AdxOutputV1::MinusDi => mdi,
                };
                out[i] = selected.is_finite().then_some(selected);
            }
        }
    }
    out
}

/// Chart Supertrend (`src/indicators/standard/trend/supertrend.ts`):
/// Uses chart Wilder ATR; first value at bar index `period`.
/// `Direction` returns `1.0` for uptrend and `-1.0` for downtrend.
pub(super) fn supertrend_series(
    bars: &[EvalBar],
    period: usize,
    multiplier: f64,
    output: SupertrendOutputV1,
) -> Series {
    let n = bars.len();
    let mut out = vec![None; n];
    if period == 0 || n <= period {
        return out;
    }
    let atr = wilder_atr(bars, period);
    let mut upper_band = vec![0.0_f64; n];
    let mut lower_band = vec![0.0_f64; n];
    let mut is_up = vec![true; n];

    for i in period..n {
        let Some(atr_val) = atr[i] else {
            continue;
        };
        let mid = (bars[i].high + bars[i].low) / 2.0;
        upper_band[i] = mid + multiplier * atr_val;
        lower_band[i] = mid - multiplier * atr_val;

        if i > period {
            if upper_band[i] > upper_band[i - 1] && bars[i - 1].close <= upper_band[i - 1] {
                upper_band[i] = upper_band[i - 1];
            }
            if lower_band[i] < lower_band[i - 1] && bars[i - 1].close >= lower_band[i - 1] {
                lower_band[i] = lower_band[i - 1];
            }
            if is_up[i - 1] {
                is_up[i] = bars[i].close >= lower_band[i];
            } else {
                is_up[i] = bars[i].close > upper_band[i];
            }
        }

        out[i] = Some(match output {
            SupertrendOutputV1::Value => {
                if is_up[i] {
                    lower_band[i]
                } else {
                    upper_band[i]
                }
            }
            SupertrendOutputV1::Direction => {
                if is_up[i] {
                    1.0
                } else {
                    -1.0
                }
            }
        });
    }
    out
}

/// Chart Stochastic (`src/indicators/standard/momentum/stoch.ts`):
/// `rawK = (close - lowN) / (highN - lowN) * 100` (50 when `highN == lowN`),
/// then optional SMA smoothing for `%K` (`smooth_k`) and `%D` (`signal_period`).
pub(super) fn stoch_series(
    bars: &[EvalBar],
    period: usize,
    smooth_k: usize,
    signal_period: usize,
    output: StochOutputV1,
) -> Series {
    let n = bars.len();
    let mut raw_k = vec![None; n];
    if period == 0 || n < period {
        return raw_k;
    }
    for i in (period - 1)..n {
        let start = i + 1 - period;
        let mut high_val = f64::NEG_INFINITY;
        let mut low_val = f64::INFINITY;
        for bar in &bars[start..=i] {
            high_val = high_val.max(bar.high);
            low_val = low_val.min(bar.low);
        }
        raw_k[i] = Some(if high_val == low_val {
            50.0
        } else {
            ((bars[i].close - low_val) / (high_val - low_val)) * 100.0
        });
    }
    let k_values = if smooth_k <= 1 {
        raw_k
    } else {
        sma(&raw_k, smooth_k)
    };
    match output {
        StochOutputV1::K => k_values,
        StochOutputV1::D => {
            if signal_period <= 1 {
                k_values
            } else {
                sma(&k_values, signal_period)
            }
        }
    }
}

/// Chart VWAP (`src/indicators/standard/volume/vwap.ts`):
/// Cumulative `sum(typical_price * volume) / sum(volume)`.
/// Resets on every `bar.date` change when intraday bars (duplicate dates) are passed;
/// runs continuously on daily bars. Outputs `None` while cumulative volume is zero.
pub(super) fn vwap_series(bars: &[EvalBar]) -> Series {
    let intraday = bars.windows(2).any(|w| w[0].date == w[1].date);
    let mut out = Vec::with_capacity(bars.len());
    let mut cum_tpv = 0.0_f64;
    let mut cum_vol = 0.0_f64;
    let mut prev_date: Option<u32> = None;
    for bar in bars {
        if intraday && prev_date.is_some_and(|d| d != bar.date) {
            cum_tpv = 0.0;
            cum_vol = 0.0;
        }
        prev_date = Some(bar.date);
        let tp = (bar.high + bar.low + bar.close) / 3.0;
        cum_tpv += tp * bar.volume;
        cum_vol += bar.volume;
        out.push(if cum_vol > 0.0 {
            Some(cum_tpv / cum_vol)
        } else {
            None
        });
    }
    out
}

/// Chart Donchian Channels (`src/indicators/standard/volatility/donchian.ts`):
/// Inclusive rolling `period`-bar highest high, lowest low, and midpoint `(upper + lower) / 2`.
pub(super) fn donchian_series(bars: &[EvalBar], period: usize, output: DonchianOutputV1) -> Series {
    let n = bars.len();
    let mut out = vec![None; n];
    if period == 0 || n < period {
        return out;
    }
    for i in (period - 1)..n {
        let start = i + 1 - period;
        let mut upper = f64::NEG_INFINITY;
        let mut lower = f64::INFINITY;
        for bar in &bars[start..=i] {
            upper = upper.max(bar.high);
            lower = lower.min(bar.low);
        }
        out[i] = Some(match output {
            DonchianOutputV1::Upper => upper,
            DonchianOutputV1::Lower => lower,
            DonchianOutputV1::Mid => (upper + lower) / 2.0,
        });
    }
    out
}

/// Chart ROC (`src/indicators/standard/momentum/roc.ts`, `technicalindicators@3.1.0`):
/// `((x[i] - x[i - period]) / x[i - period]) * 100`. Returns `None` when denominator is 0 or non-finite.
pub(super) fn roc_series(values: &[Option<f64>], period: usize) -> Series {
    let n = values.len();
    let mut out = vec![None; n];
    if period == 0 || n <= period {
        return out;
    }
    for i in period..n {
        let (Some(curr), Some(prev)) = (values[i], values[i - period]) else {
            continue;
        };
        if prev != 0.0 && prev.is_finite() && curr.is_finite() {
            out[i] = Some(((curr - prev) / prev) * 100.0);
        }
    }
    out
}

/// Chart OBV (`src/indicators/standard/volume/obv.ts`, `technicalindicators@3.1.0`):
/// Starts at `None` on bar 0, then cumulative signed volume (`+vol` if close rises, `-vol` if falls).
pub(super) fn obv_series(bars: &[EvalBar]) -> Series {
    let n = bars.len();
    let mut out = vec![None; n];
    if n <= 1 {
        return out;
    }
    let mut acc = 0.0_f64;
    for i in 1..n {
        if bars[i].close > bars[i - 1].close {
            acc += bars[i].volume;
        } else if bars[i].close < bars[i - 1].close {
            acc -= bars[i].volume;
        }
        out[i] = Some(acc);
    }
    out
}
