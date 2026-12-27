//! Curves, monthly P&L rollup, return distribution histogram, and MAE/MFE summary (Phase V1).
//!
//! Pure computation over closed `TradeV1` records; computes directly from `KeptRun` or streamed
//! SQLite rows without cloning the full trade list.

use super::contract::{
    BacktestAnalyticsV1, CurvePointV1, HistogramBinV1, MaeMfePointV1, MonthlyProfitV1, TradeV1,
};
use super::figures::MIN_TRADES_FOR_RATES;
use super::job::KeptRun;
use std::collections::{BTreeMap, BTreeSet};

pub const MAX_CURVE_POINTS: usize = 1_000;
pub const MAX_HISTOGRAM_BINS: usize = 24;
pub const MAX_MAE_MFE_POINTS: usize = 1_000;

fn normalize_zero(value: f64) -> f64 {
    if value == 0.0 {
        0.0
    } else {
        value
    }
}

/// Streams closed trades into compact analytics summaries without duplicating `TradeV1` vectors.
pub struct AnalyticsBuilder {
    run_id: String,
    is_intraday: bool,
    trades_cut: bool,
    cancelled: bool,
    closed_trades: u64,
    profit_by_day: BTreeMap<u32, f64>,
    monthly: BTreeMap<(u32, u32), (u64, f64, f64)>,
    returns: Vec<f64>,
    mae_mfe_points: Vec<MaeMfePointV1>,
    mae_mfe_seen: usize,
    mae_mfe_stride: usize,
}

impl AnalyticsBuilder {
    pub fn new(
        run_id: String,
        is_intraday: bool,
        expected_mae_mfe_count: usize,
        trades_cut: bool,
        cancelled: bool,
    ) -> Self {
        let mae_mfe_stride = if expected_mae_mfe_count <= MAX_MAE_MFE_POINTS {
            1
        } else {
            expected_mae_mfe_count.div_ceil(MAX_MAE_MFE_POINTS)
        };
        Self {
            run_id,
            is_intraday,
            trades_cut,
            cancelled,
            closed_trades: 0,
            profit_by_day: BTreeMap::new(),
            monthly: BTreeMap::new(),
            returns: Vec::new(),
            mae_mfe_points: Vec::with_capacity(expected_mae_mfe_count.min(MAX_MAE_MFE_POINTS)),
            mae_mfe_seen: 0,
            mae_mfe_stride,
        }
    }

    pub fn push(&mut self, exchange: &str, symbol: &str, trade: &TradeV1) {
        let (Some(return_pct), Some(profit)) = (trade.return_pct, trade.profit) else {
            return;
        };
        if !return_pct.is_finite() || !profit.is_finite() {
            return;
        }
        self.closed_trades += 1;
        *self.profit_by_day.entry(trade.exit_date).or_default() += profit;
        let year = trade.exit_date / 10_000;
        let month = (trade.exit_date / 100) % 100;
        if (1..=12).contains(&month) {
            let entry = self.monthly.entry((year, month)).or_default();
            entry.0 += 1;
            entry.1 += profit;
            entry.2 += return_pct;
        }
        self.returns.push(return_pct);
        if let (Some(mae_pct), Some(mfe_pct)) = (trade.mae_pct, trade.mfe_pct) {
            if mae_pct.is_finite() && mfe_pct.is_finite() {
                if self.mae_mfe_seen % self.mae_mfe_stride == 0
                    && self.mae_mfe_points.len() < MAX_MAE_MFE_POINTS
                {
                    self.mae_mfe_points.push(MaeMfePointV1 {
                        exchange: exchange.to_string(),
                        symbol: symbol.to_string(),
                        entry_date: trade.entry_date,
                        exit_date: trade.exit_date,
                        mae_pct: normalize_zero(mae_pct),
                        mfe_pct: normalize_zero(mfe_pct),
                        return_pct,
                        is_win: return_pct > 0.0,
                    });
                }
                self.mae_mfe_seen += 1;
            }
        }
    }

    pub fn finish(mut self) -> BacktestAnalyticsV1 {
        let (equity_curve, drawdown_curve, max_drawdown) =
            downsample_curves(&self.profit_by_day, MAX_CURVE_POINTS);
        let monthly_returns = self
            .monthly
            .into_iter()
            .map(
                |((year, month), (trade_count, total_profit, sum_ret))| MonthlyProfitV1 {
                    year,
                    month,
                    trade_count,
                    total_profit,
                    avg_return_pct: sum_ret / trade_count as f64,
                },
            )
            .collect();
        self.returns.sort_by(f64::total_cmp);
        let return_histogram = build_histogram_from_sorted(&self.returns, MAX_HISTOGRAM_BINS);
        let median_return_pct = (self.closed_trades >= u64::from(MIN_TRADES_FOR_RATES))
            .then(|| median_sorted(&self.returns))
            .flatten();
        let mae_mfe_sampled = self.mae_mfe_seen > self.mae_mfe_points.len();
        BacktestAnalyticsV1 {
            run_id: self.run_id,
            closed_trades: self.closed_trades,
            is_intraday: self.is_intraday,
            equity_curve,
            drawdown_curve,
            max_drawdown,
            monthly_returns,
            return_histogram,
            median_return_pct,
            mae_mfe_points: self.mae_mfe_points,
            mae_mfe_total_count: self.mae_mfe_seen,
            mae_mfe_sampled,
            trades_cut: self.trades_cut,
            cancelled: self.cancelled,
        }
    }
}

/// Computes analytics directly over a live `KeptRun` without duplicating trade vectors.
pub fn build_analytics_for_kept(run: &KeptRun) -> BacktestAnalyticsV1 {
    let expected_mae_mfe = run
        .symbols
        .iter()
        .flat_map(|sym| sym.trades.iter())
        .filter(|trade| {
            trade.return_pct.is_some()
                && trade.profit.is_some()
                && trade.mae_pct.is_some()
                && trade.mfe_pct.is_some()
        })
        .count();
    let mut builder = AnalyticsBuilder::new(
        run.run_id.clone(),
        run.is_intraday,
        expected_mae_mfe,
        run.trades_cut,
        run.cancelled,
    );
    for sym in &run.symbols {
        for trade in &sym.trades {
            builder.push(&sym.target.exchange, &sym.target.symbol, trade);
        }
    }
    builder.finish()
}

/// Returns median of an already-sorted slice.
pub fn median_sorted(sorted: &[f64]) -> Option<f64> {
    if sorted.is_empty() {
        return None;
    }
    let mid = sorted.len() / 2;
    Some(if sorted.len() % 2 == 1 {
        sorted[mid]
    } else {
        (sorted[mid - 1] + sorted[mid]) / 2.0
    })
}

/// Builds cumulative running-profit and underwater drawdown curves grouped by `exit_date`,
/// deterministically downsampled to at most `max_points` while always preserving start, end,
/// global peak, global trough, max-drawdown trough, and the peak preceding that max drawdown.
pub fn downsample_curves(
    profit_by_day: &BTreeMap<u32, f64>,
    max_points: usize,
) -> (Vec<CurvePointV1>, Vec<CurvePointV1>, f64) {
    if profit_by_day.is_empty() || max_points == 0 {
        return (Vec::new(), Vec::new(), 0.0);
    }
    let mut dates = Vec::with_capacity(profit_by_day.len());
    let mut equities = Vec::with_capacity(profit_by_day.len());
    let mut drawdowns = Vec::with_capacity(profit_by_day.len());

    let (mut running, mut peak) = (0.0_f64, 0.0_f64);
    let mut peak_idx: Option<usize> = None;
    let mut global_peak = f64::NEG_INFINITY;
    let mut global_peak_idx = 0_usize;
    let mut global_trough = f64::INFINITY;
    let mut global_trough_idx = 0_usize;
    let mut min_dd = 0.0_f64;
    let mut max_dd_idx = 0_usize;
    let mut max_dd_peak_idx: Option<usize> = None;

    for (idx, (&date, &day_profit)) in profit_by_day.iter().enumerate() {
        running += day_profit;
        if running > peak {
            peak = running;
            peak_idx = Some(idx);
        }
        let dd = normalize_zero(running - peak);
        if running > global_peak {
            global_peak = running;
            global_peak_idx = idx;
        }
        if running < global_trough {
            global_trough = running;
            global_trough_idx = idx;
        }
        if dd < min_dd {
            min_dd = dd;
            max_dd_idx = idx;
            max_dd_peak_idx = peak_idx;
        }
        dates.push(date);
        equities.push(normalize_zero(running));
        drawdowns.push(dd);
    }

    let len = dates.len();
    let max_drawdown = normalize_zero(-min_dd);
    let indices: Vec<usize> = if len <= max_points {
        (0..len).collect()
    } else {
        let mut chosen = BTreeSet::new();
        chosen.insert(0);
        chosen.insert(len - 1);
        chosen.insert(global_peak_idx);
        chosen.insert(global_trough_idx);
        chosen.insert(max_dd_idx);
        if let Some(p_idx) = max_dd_peak_idx {
            chosen.insert(p_idx);
        }
        if chosen.len() < max_points && len > 2 {
            let remaining = max_points - chosen.len();
            let inner_len = len - 2;
            let bucket_count = (remaining / 2).max(1).min(inner_len);
            for bucket in 0..bucket_count {
                if chosen.len() >= max_points {
                    break;
                }
                let start = 1 + (bucket * inner_len) / bucket_count;
                let end = 1 + ((bucket + 1) * inner_len) / bucket_count;
                if start >= end {
                    continue;
                }
                let (mut min_i, mut max_i) = (start, start);
                for idx in (start + 1)..end {
                    if equities[idx] < equities[min_i] {
                        min_i = idx;
                    }
                    if equities[idx] > equities[max_i] {
                        max_i = idx;
                    }
                }
                chosen.insert(min_i);
                if chosen.len() < max_points {
                    chosen.insert(max_i);
                }
            }
        }
        chosen.into_iter().collect()
    };

    let equity_curve = indices
        .iter()
        .map(|&idx| CurvePointV1 {
            date: dates[idx],
            time_us: None,
            value: equities[idx],
        })
        .collect();
    let drawdown_curve = indices
        .iter()
        .map(|&idx| CurvePointV1 {
            date: dates[idx],
            time_us: None,
            value: drawdowns[idx],
        })
        .collect();
    (equity_curve, drawdown_curve, max_drawdown)
}

/// Builds a readable return histogram of at most `max_bins` bins with zero aligned to a bin edge.
pub fn build_histogram(returns: &[f64], max_bins: usize) -> Vec<HistogramBinV1> {
    let mut sorted: Vec<f64> = returns.iter().copied().filter(|v| v.is_finite()).collect();
    sorted.sort_by(f64::total_cmp);
    build_histogram_from_sorted(&sorted, max_bins)
}

fn build_histogram_from_sorted(sorted: &[f64], max_bins: usize) -> Vec<HistogramBinV1> {
    if sorted.is_empty() || max_bins == 0 {
        return Vec::new();
    }
    let min_r = sorted[0];
    let max_r = sorted[sorted.len() - 1];
    if (max_r - min_r).abs() <= f64::EPSILON {
        return vec![HistogramBinV1 {
            low_pct: min_r,
            high_pct: max_r,
            count: sorted.len() as u64,
        }];
    }
    const STEPS: &[f64] = &[
        0.1, 0.25, 0.5, 1.0, 2.0, 2.5, 5.0, 10.0, 20.0, 25.0, 50.0, 100.0, 200.0, 250.0, 500.0,
        1000.0,
    ];
    let span = max_r - min_r;
    let mut chosen: Option<(f64, f64, usize)> = None;
    for &step in STEPS {
        let lo = (min_r / step).floor() * step;
        let hi = (max_r / step).ceil() * step;
        let count = ((hi - lo) / step).round() as usize;
        if count >= 1 && count <= max_bins {
            chosen = Some((lo, step, count));
            break;
        }
    }
    let (lo, step, bin_count) = chosen.unwrap_or_else(|| {
        let raw_step = span / max_bins as f64;
        let mag = 10_f64.powf(raw_step.log10().ceil());
        let step = (raw_step / mag).ceil() * mag;
        let lo = (min_r / step).floor() * step;
        let hi = (max_r / step).ceil() * step;
        let count = (((hi - lo) / step).round() as usize).clamp(1, max_bins);
        (lo, step, count)
    });
    let mut counts = vec![0_u64; bin_count];
    for &value in sorted {
        let raw_idx = ((value - lo) / step).floor() as isize;
        let idx = raw_idx.clamp(0, bin_count as isize - 1) as usize;
        counts[idx] += 1;
    }
    counts
        .into_iter()
        .enumerate()
        .map(|(idx, count)| HistogramBinV1 {
            low_pct: normalize_zero(lo + idx as f64 * step),
            high_pct: normalize_zero(lo + (idx + 1) as f64 * step),
            count,
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::backtester::contract::{ExitReasonV1, RawPriceOfV1};

    #[test]
    fn downsampler_preserves_start_end_peak_trough_and_max_drawdown_on_50k_days() {
        let mut profit_by_day = BTreeMap::new();
        let mut expected_running = 0.0_f64;
        let mut expected_peak = 0.0_f64;
        let mut expected_max_dd = 0.0_f64;
        let mut expected_max_val = f64::NEG_INFINITY;
        let mut expected_min_val = f64::INFINITY;

        for day in 0_u32..50_000 {
            let date = 20_000_000 + day;
            let delta = if day == 12_345 {
                5_000.0
            } else if day == 12_500 {
                -9_500.0
            } else if day == 37_000 {
                20_000.0
            } else {
                ((day % 7) as f64 - 3.0) * 1.25
            };
            expected_running += delta;
            expected_peak = expected_peak.max(expected_running);
            expected_max_dd = expected_max_dd.max(expected_peak - expected_running);
            expected_max_val = expected_max_val.max(expected_running);
            expected_min_val = expected_min_val.min(expected_running);
            profit_by_day.insert(date, delta);
        }

        let (equity, drawdown, max_dd) = downsample_curves(&profit_by_day, MAX_CURVE_POINTS);
        assert!(equity.len() <= MAX_CURVE_POINTS);
        assert_eq!(equity.len(), drawdown.len());
        assert_eq!(equity.first().unwrap().date, 20_000_000);
        assert_eq!(equity.last().unwrap().date, 20_049_999);
        assert!((max_dd - expected_max_dd).abs() < 1e-6);

        let curve_max = equity
            .iter()
            .map(|p| p.value)
            .fold(f64::NEG_INFINITY, f64::max);
        let curve_min = equity.iter().map(|p| p.value).fold(f64::INFINITY, f64::min);
        let curve_min_dd = drawdown
            .iter()
            .map(|p| p.value)
            .fold(f64::INFINITY, f64::min);
        assert!((curve_max - expected_max_val).abs() < 1e-6);
        assert!((curve_min - expected_min_val).abs() < 1e-6);
        assert!(((-curve_min_dd) - expected_max_dd).abs() < 1e-6);
        // Dates strictly ascending with no duplicates.
        assert!(equity.windows(2).all(|pair| pair[0].date < pair[1].date));
    }

    #[test]
    fn monthly_rollup_and_histogram_match_hand_calculated_values() {
        let mut builder = AnalyticsBuilder::new("r1".to_string(), false, 0, false, false);
        let mk = |exit_date: u32, ret: f64, profit: f64| TradeV1 {
            signal_date: exit_date,
            entry_date: exit_date,
            entry_price: 100.0,
            entry_raw_price: None,
            exit_signal_date: None,
            exit_date,
            exit_price: 100.0 + ret,
            exit_raw_price: None,
            exit_raw_price_of: RawPriceOfV1::Open,
            reason: ExitReasonV1::Signal,
            side: Default::default(),
            bars_held: 2,
            waited_bars: 0,
            return_pct: Some(ret),
            profit: Some(profit),
            dividend_cash: None,
            dividend_during_trade: false,
            signal_time_us: None,
            entry_time_us: None,
            exit_time_us: None,
            mae_pct: None,
            mfe_pct: None,
        };
        builder.push("NSE", "TCS", &mk(20260110, -2.0, -200.0));
        builder.push("NSE", "TCS", &mk(20260120, 4.0, 400.0));
        builder.push("NSE", "TCS", &mk(20260205, 1.5, 150.0));
        let analytics = builder.finish();
        assert_eq!(analytics.closed_trades, 3);
        assert_eq!(analytics.median_return_pct, None); // < 30 trades rule
        assert_eq!(analytics.monthly_returns.len(), 2);
        assert_eq!(analytics.monthly_returns[0].year, 2026);
        assert_eq!(analytics.monthly_returns[0].month, 1);
        assert_eq!(analytics.monthly_returns[0].trade_count, 2);
        assert!((analytics.monthly_returns[0].total_profit - 200.0).abs() < 1e-9);
        assert!((analytics.monthly_returns[0].avg_return_pct - 1.0).abs() < 1e-9);
        assert_eq!(analytics.monthly_returns[1].month, 2);
        assert_eq!(analytics.monthly_returns[1].trade_count, 1);
        assert!(!analytics.return_histogram.is_empty());
        assert!(analytics.return_histogram.len() <= MAX_HISTOGRAM_BINS);
        assert_eq!(
            analytics
                .return_histogram
                .iter()
                .map(|bin| bin.count)
                .sum::<u64>(),
            3
        );
        // Zero sits cleanly on a bin edge when returns span negative and positive.
        assert!(analytics
            .return_histogram
            .iter()
            .any(|bin| bin.low_pct == 0.0 || bin.high_pct == 0.0));
    }

    #[test]
    fn zero_trade_and_identical_return_histogram_edge_cases() {
        let builder = AnalyticsBuilder::new("empty".to_string(), false, 0, false, false);
        let analytics = builder.finish();
        assert_eq!(analytics.closed_trades, 0);
        assert!(analytics.equity_curve.is_empty());
        assert!(analytics.drawdown_curve.is_empty());
        assert!(analytics.monthly_returns.is_empty());
        assert!(analytics.return_histogram.is_empty());
        assert!(analytics.mae_mfe_points.is_empty());
        assert_eq!(analytics.median_return_pct, None);

        let flat = build_histogram(&[3.0, 3.0, 3.0], MAX_HISTOGRAM_BINS);
        assert_eq!(flat.len(), 1);
        assert_eq!(flat[0].count, 3);
        assert_eq!(flat[0].low_pct, 3.0);
        assert_eq!(flat[0].high_pct, 3.0);
    }
}
