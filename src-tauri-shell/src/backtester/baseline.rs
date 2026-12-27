//! The two baselines of a backtest run (phase B3, section 4.4 of the remaining-phases plan).
//!
//! Pure: closes and closed trade windows in, baseline figures out.
//!
//! 1. **Buy and hold:** the average of `buy_and_hold.return_pct` over the counted symbols.
//! 2. **The same days:** for each closed trade, the average return of every counted symbol that
//!    was active on the signal date, between the signal date's close and the exit end close,
//!    after the same percentage costs.

use super::contract::{BaselinesV1, BuyAndHoldBaselineV1, SameDaysBaselineV1, TOO_FEW_TO_JUDGE};
use super::figures::MIN_TRADES_FOR_RATES;
use super::simulator::{gain_between, SimRules};
use std::collections::BTreeMap;

/// Maximum memory for the forward-filled date x symbol close table (600 MB).
pub const MAX_BASELINE_TABLE_BYTES: usize = 600_000_000;

/// Sorted dates and closes of one counted symbol.
#[derive(Debug, Clone, PartialEq)]
pub struct SymbolCloses {
    pub dates: Vec<u32>,
    pub closes: Vec<f32>,
}

/// The dates of one closed trade for the same-days baseline.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TradeWindow {
    /// The close of the trade's signal date is the start of the baseline window.
    pub start_date: u32,
    pub exit_date: u32,
    /// When true, the end is the close of the last date of the run's calendar before `exit_date`.
    /// Otherwise, the end is the close of `exit_date`.
    pub exit_at_open: bool,
}

/// Computes both baselines for a finished, non-cancelled run.
pub fn compute_baselines(
    buy_and_hold_returns: &[f64],
    closes: Vec<SymbolCloses>,
    trades: &[TradeWindow],
    rules: &SimRules,
    workers: usize,
) -> BaselinesV1 {
    compute_baselines_with_limit(
        buy_and_hold_returns,
        closes,
        trades,
        rules,
        workers,
        MAX_BASELINE_TABLE_BYTES,
    )
}

pub(crate) fn compute_baselines_with_limit(
    buy_and_hold_returns: &[f64],
    closes: Vec<SymbolCloses>,
    trades: &[TradeWindow],
    rules: &SimRules,
    workers: usize,
    max_table_bytes: usize,
) -> BaselinesV1 {
    let buy_and_hold = (!buy_and_hold_returns.is_empty()).then(|| BuyAndHoldBaselineV1 {
        average_return_pct: buy_and_hold_returns.iter().sum::<f64>()
            / buy_and_hold_returns.len() as f64,
        symbol_count: buy_and_hold_returns.len(),
    });
    let same_days = compute_same_days(closes, trades, rules, workers, max_table_bytes);
    BaselinesV1 {
        buy_and_hold,
        same_days: Some(same_days),
    }
}

fn compute_same_days(
    closes: Vec<SymbolCloses>,
    trades: &[TradeWindow],
    rules: &SimRules,
    workers: usize,
    max_table_bytes: usize,
) -> SameDaysBaselineV1 {
    let trade_count = trades.len() as u64;
    let symbol_count = closes.len();
    if trade_count < u64::from(MIN_TRADES_FOR_RATES) {
        return SameDaysBaselineV1 {
            trade_count,
            symbol_count,
            average_return_pct: None,
            note: Some(TOO_FEW_TO_JUDGE.to_string()),
        };
    }
    match same_days_average(closes, trades, rules, workers, max_table_bytes) {
        Ok(Some(average_return_pct)) => SameDaysBaselineV1 {
            trade_count,
            symbol_count,
            average_return_pct: Some(average_return_pct),
            note: None,
        },
        Ok(None) => SameDaysBaselineV1 {
            trade_count,
            symbol_count,
            average_return_pct: None,
            note: Some("No counted symbols were available for the trade dates.".to_string()),
        },
        Err(reason) => SameDaysBaselineV1 {
            trade_count,
            symbol_count,
            average_return_pct: None,
            note: Some(reason),
        },
    }
}

/// Pure calculation of the same-days baseline without the 30-trade gate.
/// Exposed to crate tests so small hand-worked examples can check the exact math directly.
pub(crate) fn same_days_average(
    closes: Vec<SymbolCloses>,
    trades: &[TradeWindow],
    rules: &SimRules,
    workers: usize,
    max_table_bytes: usize,
) -> Result<Option<f64>, String> {
    if closes.is_empty() || trades.is_empty() {
        return Ok(None);
    }

    // Calendar: every date on which at least one counted symbol has a bar.
    let mut calendar: Vec<u32> = closes
        .iter()
        .flat_map(|symbol| symbol.dates.iter().copied())
        .collect();
    calendar.sort_unstable();
    calendar.dedup();

    let date_count = calendar.len();
    let sym_count = closes.len();
    if date_count == 0 {
        return Ok(None);
    }

    let table_bytes = date_count
        .checked_mul(sym_count)
        .and_then(|cells| cells.checked_mul(std::mem::size_of::<f32>()));
    if table_bytes.is_none_or(|bytes| bytes > max_table_bytes) {
        let needed_mb = (date_count as f64 * sym_count as f64 * 4.0 / 1_000_000.0).ceil() as u64;
        let limit_mb = (max_table_bytes / 1_000_000).max(1);
        return Err(format!(
            "The same-days baseline was left out: its price table needs about {needed_mb} MB, \
             above the {limit_mb} MB limit."
        ));
    }

    // Group trades by their (start_idx, end_idx) calendar pair in fixed sorted order.
    let mut pair_counts: BTreeMap<(usize, usize), u64> = BTreeMap::new();
    for trade in trades {
        let Some(start_idx) = calendar.binary_search(&trade.start_date).ok() else {
            continue;
        };
        let end_idx = if trade.exit_at_open {
            let exit_pos = calendar.partition_point(|&date| date < trade.exit_date);
            let Some(prev) = exit_pos.checked_sub(1) else {
                continue;
            };
            prev
        } else {
            let pos = calendar.partition_point(|&date| date <= trade.exit_date);
            let Some(last) = pos.checked_sub(1) else {
                continue;
            };
            last
        };
        if end_idx < start_idx {
            continue;
        }
        *pair_counts.entry((start_idx, end_idx)).or_default() += 1;
    }

    if pair_counts.is_empty() {
        return Ok(None);
    }

    // Build forward-filled close table: row-major [date_idx * sym_count + sym_idx].
    let mut first_idx = vec![u32::MAX; sym_count];
    let mut last_idx = vec![0_u32; sym_count];
    let mut table = vec![0.0_f32; date_count * sym_count];

    for (sym_idx, symbol) in closes.into_iter().enumerate() {
        if symbol.dates.is_empty() {
            continue;
        }
        let Ok(first) = calendar.binary_search(&symbol.dates[0]) else {
            continue;
        };
        let Ok(last) = calendar.binary_search(symbol.dates.last().unwrap()) else {
            continue;
        };
        first_idx[sym_idx] = first as u32;
        last_idx[sym_idx] = last as u32;

        let mut bar_pos = 0_usize;
        let mut current = symbol.closes[0];
        for (cal_idx, &cal_date) in calendar.iter().enumerate().skip(first) {
            while bar_pos + 1 < symbol.dates.len() && symbol.dates[bar_pos + 1] <= cal_date {
                bar_pos += 1;
                current = symbol.closes[bar_pos];
            }
            table[cal_idx * sym_count + sym_idx] = current;
        }
    }

    let pairs: Vec<((usize, usize), u64)> = pair_counts.into_iter().collect();
    let worker_count = workers.clamp(1, pairs.len());
    let mut pair_averages: Vec<Option<f64>> = vec![None; pairs.len()];

    if worker_count == 1 {
        for (slot, ((start_idx, end_idx), _)) in pair_averages.iter_mut().zip(&pairs) {
            *slot = evaluate_pair(
                &table, &first_idx, &last_idx, sym_count, *start_idx, *end_idx, rules,
            );
        }
    } else {
        let chunk_size = pairs.len().div_ceil(worker_count);
        std::thread::scope(|scope| {
            for (pair_chunk, out_chunk) in pairs
                .chunks(chunk_size)
                .zip(pair_averages.chunks_mut(chunk_size))
            {
                let table = &table;
                let first_idx = &first_idx;
                let last_idx = &last_idx;
                scope.spawn(move || {
                    for (((start_idx, end_idx), _), out) in pair_chunk.iter().zip(out_chunk) {
                        *out = evaluate_pair(
                            table, first_idx, last_idx, sym_count, *start_idx, *end_idx, rules,
                        );
                    }
                });
            }
        });
    }

    // Add pair contributions in the fixed sorted order of `pairs`.
    let mut weighted_sum = 0.0_f64;
    let mut counted_trades = 0_u64;
    for ((_, count), avg) in pairs.iter().zip(pair_averages) {
        if let Some(avg) = avg {
            weighted_sum += avg * (*count as f64);
            counted_trades += *count;
        }
    }
    Ok((counted_trades > 0).then(|| weighted_sum / counted_trades as f64))
}

fn evaluate_pair(
    table: &[f32],
    first_idx: &[u32],
    last_idx: &[u32],
    sym_count: usize,
    start_idx: usize,
    end_idx: usize,
    rules: &SimRules,
) -> Option<f64> {
    let start_row = &table[start_idx * sym_count..(start_idx + 1) * sym_count];
    let end_row = &table[end_idx * sym_count..(end_idx + 1) * sym_count];
    let start_u32 = start_idx as u32;
    let mut sum = 0.0_f64;
    let mut eligible = 0_u64;
    for s in 0..sym_count {
        if first_idx[s] <= start_u32 && start_u32 <= last_idx[s] {
            let start_price = f64::from(start_row[s]);
            let end_price = f64::from(end_row[s]);
            if start_price > 0.0 && end_price > 0.0 {
                sum += gain_between(start_price, end_price, rules).return_pct;
                eligible += 1;
            }
        }
    }
    (eligible > 0).then(|| sum / eligible as f64)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rules(cost: f64) -> SimRules {
        SimRules {
            stop_loss_pct: None,
            target_pct: None,
            max_holding_bars: None,
            cost_pct_per_side: cost,
            trade_amount: 100_000.0,
            trailing_stop_pct: None,
            atr_period: None,
            atr_stop_mult: None,
            atr_target_mult: None,
            atr_trailing_mult: None,
            breakeven_trigger_pct: None,
            breakeven_offset_pct: None,
            cost_model: None,
            slippage_pct_per_side: None,
            side: crate::backtester::simulator::TradeSide::Long,
        }
    }

    #[test]
    fn baselines_match_hand_calculation_with_late_starter_and_early_stopper() {
        // 5 calendar days: 10, 11, 12, 13, 14.
        // A trades all 5 days: 100, 110, 120, 130, 140
        // B starts late (day 12): 50, 60, 75
        // C stops early (days 10..=12): 200, 180, 160 (last close stays 160 afterwards)
        let closes = vec![
            SymbolCloses {
                dates: vec![20240110, 20240111, 20240112, 20240113, 20240114],
                closes: vec![100.0, 110.0, 120.0, 130.0, 140.0],
            },
            SymbolCloses {
                dates: vec![20240112, 20240113, 20240114],
                closes: vec![50.0, 60.0, 75.0],
            },
            SymbolCloses {
                dates: vec![20240110, 20240111, 20240112],
                closes: vec![200.0, 180.0, 160.0],
            },
        ];
        let rules = rules(0.1);
        let gain = |a: f64, b: f64| gain_between(a, b, &rules).return_pct;

        // Trade 1: signal day 10, exit at close of day 13.
        // Eligible on day 10: A (100 -> 130) and C (200 -> 160, stopped on day 12 so last close is 160).
        // B started on day 12 so it is excluded!
        let expected_t1 = (gain(100.0, 130.0) + gain(200.0, 160.0)) / 2.0;

        // Trade 2: signal day 12, exit at open of day 14 -> end is close of day 13 (last date before 14).
        // Eligible on day 12: A (120 -> 130), B (50 -> 60), C (160 -> 160, last bar is on day 12 >= start).
        let expected_t2 = (gain(120.0, 130.0) + gain(50.0, 60.0) + gain(160.0, 160.0)) / 3.0;

        // Trade 3: signal day 13, exit at close of day 14.
        // Eligible on day 13: A (130 -> 140), B (60 -> 75). C stopped on day 12 < 13, so excluded!
        let expected_t3 = (gain(130.0, 140.0) + gain(60.0, 75.0)) / 2.0;

        let expected = (expected_t1 + expected_t2 + expected_t3) / 3.0;
        let trades = vec![
            TradeWindow {
                start_date: 20240110,
                exit_date: 20240113,
                exit_at_open: false,
            },
            TradeWindow {
                start_date: 20240112,
                exit_date: 20240114,
                exit_at_open: true,
            },
            TradeWindow {
                start_date: 20240113,
                exit_date: 20240114,
                exit_at_open: false,
            },
        ];

        for workers in [1, 2, 4] {
            let got = same_days_average(
                closes.clone(),
                &trades,
                &rules,
                workers,
                MAX_BASELINE_TABLE_BYTES,
            )
            .unwrap()
            .unwrap();
            assert!(
                (got - expected).abs() < 1e-12,
                "workers={workers}: {got} vs {expected}"
            );
        }

        // Repeat 10x to reach 30 trades -> passes the 30-trade gate; 29 trades does not.
        let thirty: Vec<TradeWindow> = trades.iter().copied().cycle().take(30).collect();
        let bh = [40.0, 50.0, -20.0];
        let under = compute_baselines(&bh, closes.clone(), &thirty[..29], &rules, 2);
        assert_eq!(under.buy_and_hold.unwrap().symbol_count, 3);
        assert!((under.buy_and_hold.unwrap().average_return_pct - 70.0 / 3.0).abs() < 1e-12);
        assert_eq!(under.same_days.as_ref().unwrap().average_return_pct, None);
        assert_eq!(
            under.same_days.as_ref().unwrap().note.as_deref(),
            Some(TOO_FEW_TO_JUDGE)
        );

        let full_1 = compute_baselines(&bh, closes.clone(), &thirty, &rules, 1);
        let full_2 = compute_baselines(&bh, closes.clone(), &thirty, &rules, 2);
        let full_4 = compute_baselines(&bh, closes.clone(), &thirty, &rules, 4);
        assert_eq!(full_1, full_2);
        assert_eq!(full_1, full_4);
        assert!((full_1.same_days.unwrap().average_return_pct.unwrap() - expected).abs() < 1e-12);
    }

    #[test]
    fn omits_same_days_baseline_above_memory_limit() {
        let closes = vec![
            SymbolCloses {
                dates: vec![20240101, 20240102, 20240103],
                closes: vec![100.0, 105.0, 110.0],
            },
            SymbolCloses {
                dates: vec![20240101, 20240102, 20240103],
                closes: vec![50.0, 52.0, 55.0],
            },
        ];
        let trades = vec![
            TradeWindow {
                start_date: 20240101,
                exit_date: 20240103,
                exit_at_open: false,
            };
            30
        ];
        // Table needs 3 * 2 * 4 = 24 bytes; limit of 20 bytes omits it with a reason.
        let result =
            compute_baselines_with_limit(&[10.0, 10.0], closes, &trades, &rules(0.0), 1, 20);
        let same_days = result.same_days.unwrap();
        assert_eq!(same_days.average_return_pct, None);
        assert!(same_days.note.unwrap().contains("left out"));
    }
}
