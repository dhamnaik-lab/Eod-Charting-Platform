//! The indicator formulas of TickAnvil.
//!
//! Every function reads rows of numbers, one for each bar, and fills rows of the same length.
//! `NaN` stands for "no value yet". The input has to be finite; the caller checks that.
//!
//! The sums and their order are those of `src/indicators/fastFormulas.ts`, so the values are the
//! same to the last digit. `rustIndicators.test.ts` compares them.

/// Whether every row has as many values as the first one.
fn same_length(rows: &[&[f64]]) -> bool {
    rows.windows(2).all(|pair| pair[0].len() == pair[1].len())
}

/// The sum of the last `period` values, kept up to date bar by bar.
struct RollingSum {
    period: usize,
    sum: f64,
}

impl RollingSum {
    fn new(period: usize) -> Self {
        Self { period, sum: 0.0 }
    }

    /// The average at bar `index`, or `None` while there are fewer than `period` bars.
    fn average_at(&mut self, values: &[f64], index: usize) -> Option<f64> {
        if index + 1 < self.period {
            self.sum += values[index];
            return None;
        }
        let leaving = if index >= self.period {
            values[index - self.period]
        } else {
            0.0
        };
        self.sum = self.sum - leaving + values[index];
        Some(self.sum / self.period as f64)
    }
}

/// An exponential average, fed bar by bar. It starts from the plain average of its first `period` values.
struct ExponentialAverage {
    period: usize,
    weight: f64,
    seen: usize,
    sum: f64,
    average: f64,
}

impl ExponentialAverage {
    fn new(period: usize) -> Self {
        Self {
            period,
            weight: 2.0 / (period as f64 + 1.0),
            seen: 0,
            sum: 0.0,
            average: 0.0,
        }
    }

    fn next(&mut self, value: f64) -> Option<f64> {
        if self.seen < self.period {
            self.seen += 1;
            self.sum += value;
            if self.seen < self.period {
                return None;
            }
            self.average = self.sum / self.period as f64;
            // The charts have always counted the value once more when this first average is 0.
            if self.average != 0.0 {
                return Some(self.average);
            }
        }
        self.average = (value - self.average) * self.weight + self.average;
        Some(self.average)
    }
}

/// Simple moving average. False when the rows or the period do not fit; `out` is then undefined.
pub fn sma(values: &[f64], period: usize, out: &mut [f64]) -> bool {
    if period == 0 || values.len() != out.len() {
        return false;
    }
    let mut window = RollingSum::new(period);
    for (index, slot) in out.iter_mut().enumerate() {
        *slot = window.average_at(values, index).unwrap_or(f64::NAN);
    }
    true
}

/// Exponential moving average.
pub fn ema(values: &[f64], period: usize, out: &mut [f64]) -> bool {
    if period == 0 || values.len() != out.len() {
        return false;
    }
    let mut average = ExponentialAverage::new(period);
    for (slot, &value) in out.iter_mut().zip(values) {
        *slot = average.next(value).unwrap_or(f64::NAN);
    }
    true
}

/// Relative strength index with Wilder's averages, in full: the chart rounds it to two decimals.
pub fn rsi(values: &[f64], period: usize, out: &mut [f64]) -> bool {
    if period == 0 || values.len() != out.len() {
        return false;
    }
    out.fill(f64::NAN);
    let count = period as f64;
    let (mut gains, mut losses) = (0.0, 0.0);
    let (mut average_gain, mut average_loss) = (0.0, 0.0);
    for index in 1..values.len() {
        let change = values[index] - values[index - 1];
        let gain = if change > 0.0 { change } else { 0.0 };
        let loss = if change < 0.0 { -change } else { 0.0 };
        if index <= period {
            gains += gain;
            losses += loss;
            if index < period {
                continue;
            }
            average_gain = gains / count;
            average_loss = losses / count;
        } else {
            average_gain = (average_gain * (count - 1.0) + gain) / count;
            average_loss = (average_loss * (count - 1.0) + loss) / count;
        }
        out[index] = if average_loss == 0.0 {
            100.0
        } else if average_gain == 0.0 {
            0.0
        } else {
            100.0 - 100.0 / (1.0 + average_gain / average_loss)
        };
    }
    true
}

/// MACD of exponential averages: the line, its signal and their distance.
///
/// The fast period may not be the longer one.
pub fn macd(
    values: &[f64],
    (fast_period, slow_period, signal_period): (usize, usize, usize),
    line: &mut [f64],
    signal: &mut [f64],
    histogram: &mut [f64],
) -> bool {
    if fast_period == 0
        || signal_period == 0
        || fast_period > slow_period
        || !same_length(&[values, line, signal, histogram])
    {
        return false;
    }
    line.fill(f64::NAN);
    signal.fill(f64::NAN);
    histogram.fill(f64::NAN);
    let mut fast_average = ExponentialAverage::new(fast_period);
    let mut slow_average = ExponentialAverage::new(slow_period);
    let mut signal_average = ExponentialAverage::new(signal_period);
    let mut newest_line = None;
    let mut newest_signal = None;
    for (index, &value) in values.iter().enumerate() {
        let fast = fast_average.next(value);
        let slow = slow_average.next(value);
        if let (Some(fast), Some(slow)) = (fast, slow) {
            // As the charts always did: an average of exactly 0 keeps the values of the bar before.
            if fast != 0.0 && slow != 0.0 {
                let distance = fast - slow;
                newest_line = Some(distance);
                newest_signal = signal_average.next(distance);
            }
        } else {
            continue;
        }
        let Some(line_value) = newest_line else {
            continue;
        };
        line[index] = line_value;
        if let Some(signal_value) = newest_signal {
            signal[index] = signal_value;
            histogram[index] = line_value - signal_value;
        }
    }
    true
}

/// Average true range with Wilder's average. The first bar has no bar before it and is left out.
pub fn atr(highs: &[f64], lows: &[f64], closes: &[f64], period: usize, out: &mut [f64]) -> bool {
    if period == 0 || !same_length(&[highs, lows, closes, out]) {
        return false;
    }
    out.fill(f64::NAN);
    let weight = 1.0 / period as f64;
    let (mut sum, mut average) = (0.0, 0.0);
    for index in 1..closes.len() {
        let before = closes[index - 1];
        let range = (highs[index] - lows[index])
            .max((highs[index] - before).abs())
            .max((lows[index] - before).abs());
        if index <= period {
            sum += range;
            if index < period {
                continue;
            }
            average = sum / period as f64;
        } else {
            average = (range - average) * weight + average;
        }
        out[index] = average;
    }
    true
}

/// Bollinger Bands: the plain average, plus and minus `deviations` population deviations.
pub fn bollinger(
    values: &[f64],
    period: usize,
    deviations: f64,
    middle: &mut [f64],
    upper: &mut [f64],
    lower: &mut [f64],
) -> bool {
    if period == 0 || !same_length(&[values, middle, upper, lower]) {
        return false;
    }
    let mut window = RollingSum::new(period);
    for index in 0..values.len() {
        let Some(average) = window.average_at(values, index) else {
            middle[index] = f64::NAN;
            upper[index] = f64::NAN;
            lower[index] = f64::NAN;
            continue;
        };
        let squares = values[index + 1 - period..=index]
            .iter()
            .fold(0.0, |sum, value| {
                let distance = value - average;
                sum + distance * distance
            });
        let width = (squares / period as f64).sqrt() * deviations;
        middle[index] = average;
        upper[index] = average + width;
        lower[index] = average - width;
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    const CLOSES: [f64; 8] = [10.0, 11.0, 12.0, 11.0, 13.0, 14.0, 13.0, 15.0];

    fn rounded(values: &[f64]) -> Vec<Option<f64>> {
        values
            .iter()
            .map(|value| (!value.is_nan()).then(|| (value * 1e6).round() / 1e6))
            .collect()
    }

    #[test]
    fn sma_starts_at_the_last_bar_of_its_first_window() {
        let mut out = [0.0; 8];
        assert!(sma(&CLOSES, 4, &mut out));
        let expected = [
            None,
            None,
            None,
            Some(11.0),
            Some(11.75),
            Some(12.5),
            Some(12.75),
            Some(13.75),
        ];
        assert_eq!(rounded(&out), expected);
    }

    #[test]
    fn ema_starts_from_the_plain_average() {
        let mut out = [0.0; 8];
        assert!(ema(&CLOSES, 3, &mut out));
        let expected = [
            None,
            None,
            Some(11.0),
            Some(11.0),
            Some(12.0),
            Some(13.0),
            Some(13.0),
            Some(14.0),
        ];
        assert_eq!(rounded(&out), expected);
    }

    #[test]
    fn rsi_is_100_without_a_loss_and_0_without_a_gain() {
        let mut out = [0.0; 4];
        assert!(rsi(&[1.0, 2.0, 3.0, 4.0], 2, &mut out));
        assert_eq!(rounded(&out), [None, None, Some(100.0), Some(100.0)]);
        assert!(rsi(&[4.0, 3.0, 2.0, 1.0], 2, &mut out));
        assert_eq!(rounded(&out), [None, None, Some(0.0), Some(0.0)]);
    }

    #[test]
    fn rsi_follows_wilder() {
        let mut out = [0.0; 5];
        assert!(rsi(&[10.0, 11.0, 10.0, 12.0, 11.0], 2, &mut out));
        // Averages 0.5/0.5, then 1.25/0.25, then 0.625/0.625.
        let expected = [None, None, Some(50.0), Some(83.333333), Some(50.0)];
        assert_eq!(rounded(&out), expected);
    }

    #[test]
    fn macd_is_the_distance_of_its_averages() {
        let (mut line, mut signal, mut histogram) = ([0.0; 8], [0.0; 8], [0.0; 8]);
        let (mut fast, mut slow) = ([0.0; 8], [0.0; 8]);
        assert!(macd(
            &CLOSES,
            (2, 4, 3),
            &mut line,
            &mut signal,
            &mut histogram
        ));
        assert!(ema(&CLOSES, 2, &mut fast) && ema(&CLOSES, 4, &mut slow));
        for index in 0..8 {
            if index < 3 {
                assert!(line[index].is_nan());
            } else {
                assert_eq!(line[index], fast[index] - slow[index]);
            }
            if index < 5 {
                assert!(signal[index].is_nan() && histogram[index].is_nan());
            } else {
                assert_eq!(histogram[index], line[index] - signal[index]);
            }
        }
    }

    #[test]
    fn atr_counts_gaps_and_leaves_the_first_bar_out() {
        let mut out = [0.0; 4];
        let highs = [10.0, 15.0, 15.0, 9.0];
        let lows = [9.0, 14.0, 13.0, 8.0];
        let closes = [9.5, 14.5, 14.0, 8.5];
        assert!(atr(&highs, &lows, &closes, 2, &mut out));
        // True ranges 5.5, 2 and 6.
        assert_eq!(rounded(&out), [None, None, Some(3.75), Some(4.875)]);
    }

    #[test]
    fn bollinger_uses_the_population_deviation() {
        let (mut middle, mut upper, mut lower) = ([0.0; 3], [0.0; 3], [0.0; 3]);
        assert!(bollinger(
            &[1.0, 3.0, 5.0],
            2,
            2.0,
            &mut middle,
            &mut upper,
            &mut lower
        ));
        assert_eq!(rounded(&middle), [None, Some(2.0), Some(4.0)]);
        assert_eq!(rounded(&upper), [None, Some(4.0), Some(6.0)]);
        assert_eq!(rounded(&lower), [None, Some(0.0), Some(2.0)]);
    }

    #[test]
    fn rows_and_periods_that_do_not_fit_are_refused() {
        let mut short = [0.0; 3];
        let (mut a, mut b, mut c) = ([0.0; 8], [0.0; 8], [0.0; 8]);
        assert!(!sma(&CLOSES, 3, &mut short));
        assert!(!sma(&CLOSES, 0, &mut a));
        assert!(!ema(&CLOSES, 0, &mut a));
        assert!(!rsi(&CLOSES, 3, &mut short));
        assert!(!atr(&CLOSES, &short, &CLOSES, 3, &mut a));
        assert!(!macd(&CLOSES, (5, 4, 3), &mut a, &mut b, &mut c));
        assert!(!bollinger(&CLOSES, 3, 2.0, &mut a, &mut b, &mut short));
    }

    #[test]
    fn few_or_no_bars_give_no_value() {
        let mut none: [f64; 0] = [];
        assert!(sma(&[], 3, &mut none) && ema(&[], 3, &mut none) && rsi(&[], 3, &mut none));
        assert!(atr(&[], &[], &[], 3, &mut none));
        let mut two = [0.0; 2];
        assert!(sma(&CLOSES[..2], 3, &mut two));
        assert!(two.iter().all(|value| value.is_nan()));
    }
}
