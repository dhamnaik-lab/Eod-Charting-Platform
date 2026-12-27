// Tests of the figures.

use super::*;

/// Trades with these returns, one a day. A trade is for 1,000, so its profit is ten times
/// its return in percent.
fn trades(returns: impl IntoIterator<Item = f64>) -> Vec<ClosedTrade> {
    returns
        .into_iter()
        .zip(20_260_101..)
        .map(|(return_pct, exit_date)| ClosedTrade {
            exit_date,
            exit_time_us: None,
            reason: ExitKind::Signal,
            return_pct,
            profit: return_pct * 10.0,
            bars_held: 4,
            waited_bars: 0,
            mae_pct: None,
            mfe_pct: None,
        })
        .collect()
}

/// `wins` trades of +2% and the rest of -1%.
fn wins_of(wins: usize, count: usize) -> Figures {
    let returns = (0..count).map(|index| if index < wins { 2.0 } else { -1.0 });
    Tally::of(trades(returns), Counts::default()).figures()
}

#[test]
fn twenty_nine_trades_show_no_rate_and_thirty_show_one() {
    let few = wins_of(18, 29);
    assert_eq!((few.closed_trades, few.wins, few.losses), (29, 18, 11));
    assert_eq!(few.rates, None);
    // The counts and the total are there all the same.
    assert_eq!(few.average_bars_held, Some(4.0));
    assert!((few.total_profit - 250.0).abs() < 1e-9);
    assert!(wins_of(18, 30).rates.is_some());
}

#[test]
fn eighteen_wins_of_thirty_are_sixty_percent_within_42_to_75() {
    let rates = wins_of(18, 30).rates.unwrap();
    assert!((rates.win_rate_pct - 60.0).abs() < 1e-9);
    assert_eq!(rates.win_rate_low_pct.round(), 42.0);
    assert_eq!(rates.win_rate_high_pct.round(), 75.0);
    assert_eq!(rates.average_win_pct, Some(2.0));
    assert_eq!(rates.average_loss_pct, Some(-1.0));
    // (18 * 2 - 12 * 1) / 30
    assert!((rates.expectancy_pct - 0.8).abs() < 1e-12);
}

#[test]
fn a_win_rate_range_stays_within_0_and_100() {
    let all = wins_of(30, 30).rates.unwrap();
    assert_eq!((all.win_rate_pct, all.win_rate_high_pct), (100.0, 100.0));
    assert_eq!(all.win_rate_low_pct.round(), 89.0);
    assert_eq!(all.average_loss_pct, None);
    let none = wins_of(0, 30).rates.unwrap();
    assert_eq!((none.win_rate_pct, none.win_rate_low_pct), (0.0, 0.0));
    assert_eq!(none.win_rate_high_pct.round(), 11.0);
    assert_eq!(none.average_win_pct, None);
}

#[test]
fn the_largest_fall_is_from_the_highest_point_of_the_running_profit() {
    let of = |returns: &[f64]| {
        let rest = std::iter::repeat_n(0.0, 30 - returns.len());
        let trades = trades(returns.iter().copied().chain(rest));
        Tally::of(trades, Counts::default()).figures()
    };
    // Running: 50, 20, 60, 10, 40. From 60 to 10.
    let figures = of(&[5.0, -3.0, 4.0, -5.0, 3.0]);
    assert!((figures.rates.unwrap().largest_fall - 50.0).abs() < 1e-9);
    // Neither a win nor a loss.
    assert_eq!(
        (figures.wins, figures.losses, figures.unchanged),
        (3, 2, 25)
    );
    // It starts at zero, so a loss from the start is a fall.
    assert!((of(&[-2.0, -1.0, 9.0]).rates.unwrap().largest_fall - 30.0).abs() < 1e-9);
    assert_eq!(of(&[1.0, 2.0]).rates.unwrap().largest_fall, 0.0);
}

#[test]
fn trades_that_close_on_one_day_count_together_in_the_running_profit() {
    let one_day = |return_pct| {
        let mut day = trades([return_pct]);
        day[0].exit_date = 20_260_301;
        Tally::of(day, Counts::default())
    };
    let mut run = Tally::of(trades([0.0; 28]), Counts::default());
    run.add(&one_day(-4.0));
    run.add(&one_day(5.0));
    assert_eq!(run.figures().rates.unwrap().largest_fall, 0.0);
}

#[test]
fn a_run_counts_what_its_symbols_count() {
    let counts = |scale| Counts {
        open_at_end: scale,
        open_bars_held: 10 * scale,
        open_exits_waiting: scale,
        open_waited_bars: 5 * scale,
        entries_without_range: 2 * scale,
        signals_on_last_bar: 3 * scale,
        signals_while_in_position: 4 * scale,
        test_bars: 100 * scale,
    };
    let mut waited = trades([1.0, -1.0]);
    waited[1].waited_bars = 3;
    let first = Tally::of(waited, counts(1));
    let figures = first.figures();
    // One closed trade that waited 3 bars, and the open one that waits for 5.
    assert_eq!((figures.exits_that_waited, figures.waited_bars), (2, 8));
    // 2 trades of 4 bars and an open one of 10, in 100 bars.
    assert!((figures.bars_in_position_pct.unwrap() - 18.0).abs() < 1e-9);

    let mut run = Tally::default();
    assert_eq!(run.figures().average_bars_held, None);
    assert_eq!(run.figures().bars_in_position_pct, None);
    run.add(&first);
    run.add(&Tally::of(trades([2.0]), counts(2)));
    let figures = run.figures();
    assert_eq!(
        (figures.closed_trades, figures.wins, figures.losses),
        (3, 2, 1)
    );
    assert_eq!((figures.open_at_end, figures.entries_without_range), (3, 6));
    assert_eq!(figures.signals_on_last_bar, 9);
    assert_eq!(figures.signals_while_in_position, 12);
    assert!((figures.total_profit - 20.0).abs() < 1e-9);
    // 3 trades of 4 bars and open ones of 10 and 20, in 300 bars.
    assert!((figures.bars_in_position_pct.unwrap() - 14.0).abs() < 1e-9);
}

#[test]
fn v1_rich_metrics_match_hand_calculations_and_edge_cases() {
    // 0-loss profit factor -> None; 0-win profit factor -> Some(0.0); payoff_ratio -> None.
    let all_wins = wins_of(30, 30).rates.unwrap();
    assert_eq!(all_wins.profit_factor, None);
    assert_eq!(all_wins.payoff_ratio, None);
    assert_eq!(all_wins.max_win_streak, 30);
    assert_eq!(all_wins.max_loss_streak, 0);
    assert_eq!(all_wins.median_return_pct, Some(2.0));
    assert_eq!(all_wins.sqn, None); // stddev == 0

    let all_losses = wins_of(0, 30).rates.unwrap();
    assert_eq!(all_losses.profit_factor, Some(0.0));
    assert_eq!(all_losses.payoff_ratio, None);
    assert_eq!(all_losses.max_win_streak, 0);
    assert_eq!(all_losses.max_loss_streak, 30);
    assert_eq!(all_losses.sqn, None);

    // Even count (30): 18 wins of +2% (+360), 12 losses of -1% (-120).
    let mixed = wins_of(18, 30).rates.unwrap();
    assert!((mixed.profit_factor.unwrap() - 3.0).abs() < 1e-12);
    assert!((mixed.payoff_ratio.unwrap() - 2.0).abs() < 1e-12);
    assert_eq!(mixed.median_return_pct, Some(2.0));
    // mean = 0.8; 18*(1.2^2) + 12*(-1.8^2) = 25.92 + 38.88 = 64.8; sample var = 64.8 / 29
    let expected_sd = (64.8_f64 / 29.0).sqrt();
    let expected_sqn = 30.0_f64.sqrt() * 0.8 / expected_sd;
    assert!((mixed.sqn.unwrap() - expected_sqn).abs() < 1e-12);

    // Odd count (31) median + MAE/MFE averages + unchanged resets streaks.
    let mut seq = vec![1.0, 2.0, 3.0, 0.0, -1.0, -2.0, -3.0, -4.0];
    seq.extend(std::iter::repeat_n(0.5, 23)); // 31 total
    let list: Vec<ClosedTrade> = seq
        .into_iter()
        .enumerate()
        .map(|(i, ret)| ClosedTrade {
            exit_date: 20_260_101 + i as u32,
            exit_time_us: None,
            reason: if i % 2 == 0 {
                ExitKind::Target
            } else {
                ExitKind::Stop
            },
            return_pct: ret,
            profit: ret * 100.0,
            bars_held: 2,
            waited_bars: 0,
            mae_pct: Some(-1.0 - (i % 3) as f64), // avg = -(1+2+0)*... wait exact below
            mfe_pct: Some(2.0),
        })
        .collect();
    let mae_expected = list.iter().map(|t| t.mae_pct.unwrap()).sum::<f64>() / list.len() as f64;
    let figs = Tally::of(list, Counts::default()).figures();
    let rates = figs.rates.unwrap();
    // Sorted: -4, -3, -2, -1, 0, 0.5 x23, 1, 2, 3 -> index 15 is 0.5
    assert_eq!(rates.median_return_pct, Some(0.5));
    assert_eq!(rates.max_win_streak, 23); // 0.0 resets streak after [1,2,3]
    assert_eq!(rates.max_loss_streak, 4);
    assert!((rates.average_mae_pct.unwrap() - mae_expected).abs() < 1e-12);
    assert!((rates.average_mfe_pct.unwrap() - 2.0).abs() < 1e-12);
    assert_eq!(figs.exit_breakdown.len(), 2);
    assert_eq!(figs.exit_breakdown[0].reason, ExitKind::Stop);
    assert_eq!(figs.exit_breakdown[0].count, 15);
    assert_eq!(figs.exit_breakdown[1].reason, ExitKind::Target);
    assert_eq!(figs.exit_breakdown[1].count, 16);

    // Even-count median between two middle elements (-1 and +3 -> +1.0).
    let mut even_seq: Vec<f64> = (0..15).map(|_| -1.0).collect();
    even_seq.extend((0..15).map(|_| 3.0));
    assert_eq!(
        Tally::of(trades(even_seq), Counts::default())
            .figures()
            .rates
            .unwrap()
            .median_return_pct,
        Some(1.0)
    );

    // Exit breakdown is populated even under 30 trades while rates stay withheld.
    let small = Tally::of(trades([2.0, -1.0]), Counts::default()).figures();
    assert_eq!(small.rates, None);
    assert_eq!(small.exit_breakdown.len(), 1);
    assert_eq!(small.exit_breakdown[0].count, 2);
    assert_eq!(small.exit_breakdown[0].win_count, 1);
    assert!((small.exit_breakdown[0].average_return_pct - 0.5).abs() < 1e-12);

    // Deterministic cross-symbol streak ordering by (exit_date, exit_time_us, symbol_index).
    let mk_one = |date, time, ret| {
        Tally::of(
            [ClosedTrade {
                exit_date: date,
                exit_time_us: time,
                reason: ExitKind::Signal,
                return_pct: ret,
                profit: ret * 10.0,
                bars_held: 1,
                waited_bars: 0,
                mae_pct: None,
                mfe_pct: None,
            }],
            Counts::default(),
        )
    };
    let mut combined = Tally::of(trades([0.0; 27]), Counts::default());
    // Same date 20260301: sym 2 (+1) vs sym 1 (-1) vs sym 0 (+1) -> chronological order: W, L, W (streak 1).
    combined.add_with_symbol_index(&mk_one(20_260_301, None, 1.0), 2);
    combined.add_with_symbol_index(&mk_one(20_260_301, None, -1.0), 1);
    combined.add_with_symbol_index(&mk_one(20_260_301, None, 1.0), 0);
    let combined_rates = combined.figures().rates.unwrap();
    assert_eq!(combined_rates.max_win_streak, 1);
    assert_eq!(combined_rates.max_loss_streak, 1);
}
