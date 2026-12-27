// Tests of the simulator. The trades are worked out by hand from the bars beside them.

use super::ExitReason::*;
use super::*;

/// Costs 0.10% a side, 1,00,000 for each trade, no exit of its own.
const PLAIN: SimRules = SimRules {
    stop_loss_pct: None,
    target_pct: None,
    max_holding_bars: None,
    cost_pct_per_side: 0.10,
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
    side: TradeSide::Long,
};

/// Open, high, low and close of each bar.
fn bars(prices: &[(f64, f64, f64, f64)]) -> Vec<SimBar> {
    prices
        .iter()
        .zip(20_260_101..)
        .map(|(&(open, high, low, close), date)| SimBar {
            date,
            open,
            high,
            low,
            close,
        })
        .collect()
}

/// Yes on the named bars, no on the others.
fn on(count: usize, named: &[usize]) -> Vec<Option<bool>> {
    (0..count)
        .map(|index| Some(named.contains(&index)))
        .collect()
}

fn run(bars: &[SimBar], entries: &[usize], exits: &[usize], rules: SimRules) -> SimResult {
    let (entry, exit) = (on(bars.len(), entries), on(bars.len(), exits));
    let flags = SimFlags {
        entry: &entry,
        exit: &exit,
        short_entry: None,
        short_exit: None,
        atr: None,
    };
    simulate(bars, flags, &rules, 0)
}

/// A trade as it is written down by hand. The return is what the prices give after costs.
#[allow(clippy::too_many_arguments)]
fn trade(
    signal_bar: usize,
    (entry_bar, entry_price): (usize, f64),
    exit_signal_bar: Option<usize>,
    (exit_bar, exit_price): (usize, f64),
    reason: ExitReason,
    bars_held: u32,
    waited_bars: u32,
    return_pct: Option<f64>,
) -> Trade {
    Trade {
        signal_bar,
        entry_bar,
        entry_price,
        exit_signal_bar,
        exit_bar,
        exit_price,
        reason,
        side: PositionSide::Long,
        bars_held,
        waited_bars,
        mae_pct: None,
        mfe_pct: None,
        gain: return_pct.map(|return_pct| Gain {
            return_pct,
            profit: return_pct * 1_000.0,
        }),
    }
}

/// Everything is exact but the return and the profit, which are written with ten digits.
/// Pre-V1 hand-calculated fixtures omit `mae_pct`/`mfe_pct`, which have dedicated tests below.
fn assert_trades(found: &SimResult, expected: &[Trade]) {
    assert_eq!(found.trades.len(), expected.len(), "{found:#?}");
    for (found, expected) in found.trades.iter().zip(expected) {
        assert_eq!(
            Trade {
                gain: None,
                mae_pct: None,
                mfe_pct: None,
                ..*found
            },
            Trade {
                gain: None,
                mae_pct: None,
                mfe_pct: None,
                ..*expected
            }
        );
        match (found.gain, expected.gain) {
            (Some(found), Some(expected)) => {
                assert!(
                    (found.return_pct - expected.return_pct).abs() < 1e-9,
                    "{found:?}"
                );
                assert!((found.profit - expected.profit).abs() < 1e-6, "{found:?}");
            }
            (None, None) => {}
            different => panic!("{different:?}"),
        }
    }
}

#[test]
fn a_plain_entry_and_a_signal_exit() {
    let bars = bars(&[
        (100.0, 102.0, 99.0, 101.0),  // 0: the entry signal, on its close
        (101.0, 104.0, 100.0, 103.0), // 1: bought at the open, 101
        (103.0, 106.0, 102.0, 105.0),
        (105.0, 107.0, 104.0, 106.0), // 3: the exit signal, on its close
        (108.0, 109.0, 105.0, 106.0), // 4: sold at the open, 108
        (106.0, 107.0, 104.0, 105.0),
    ]);
    // Bought for 101 * 1.001 = 101.101, sold for 108 * 0.999 = 107.892.
    let expected = trade(
        0,
        (1, 101.0),
        Some(3),
        (4, 108.0),
        Signal,
        3,
        0,
        Some(6.7170453309),
    );
    let found = run(&bars, &[0], &[3], PLAIN);
    assert_trades(&found, &[expected]);
    assert_eq!(found.entries_without_range, 0);
    assert_eq!(found.signals_on_last_bar, 0);
    assert_eq!(found.signals_while_in_position, 0);
    // Without costs, 108 / 101 is 6.93% more.
    let free = SimRules {
        cost_pct_per_side: 0.0,
        ..PLAIN
    };
    let gain = run(&bars, &[0], &[3], free).trades[0].gain.unwrap();
    assert!((gain.return_pct - 6.9306930693).abs() < 1e-9);
}

#[test]
fn a_stop() {
    let rules = SimRules {
        stop_loss_pct: Some(5.0),
        ..PLAIN
    };
    let prices = [
        (100.0, 101.0, 99.0, 100.0), // 0: signal
        (100.0, 103.0, 98.0, 101.0), // 1: bought at 100, so the stop is 95
        (99.0, 100.0, 95.0, 97.0),   // 2: touches 95
        (97.0, 99.0, 96.0, 98.0),
    ];
    let stopped = |entry_bar, bar, held| {
        trade(
            entry_bar - 1,
            (entry_bar, 100.0),
            None,
            (bar, 95.0),
            Stop,
            held,
            0,
            Some(-5.1898101898),
        )
    };
    assert_trades(&run(&bars(&prices), &[0], &[], rules), &[stopped(1, 2, 2)]);
    // On the entry bar itself, after the open.
    let mut on_entry = prices;
    on_entry[1].2 = 94.0;
    assert_trades(
        &run(&bars(&on_entry), &[0], &[], rules),
        &[stopped(1, 1, 1)],
    );
}

#[test]
fn a_target() {
    let bars = bars(&[
        (100.0, 101.0, 99.0, 100.0),  // 0: signal
        (100.0, 105.0, 98.0, 104.0),  // 1: bought at 100, so the target is 110
        (104.0, 110.0, 103.0, 106.0), // 2: touches 110, not a hair more
        (106.0, 120.0, 105.0, 118.0),
    ]);
    let rules = SimRules {
        target_pct: Some(10.0),
        ..PLAIN
    };
    let expected = trade(
        0,
        (1, 100.0),
        None,
        (2, 110.0),
        Target,
        2,
        0,
        Some(9.7802197802),
    );
    assert_trades(&run(&bars, &[0], &[], rules), &[expected]);
}

#[test]
fn a_stop_and_a_target_in_one_bar_count_as_the_stop() {
    let bars = bars(&[
        (100.0, 101.0, 99.0, 100.0),
        (100.0, 105.0, 98.0, 104.0), // bought at 100: stop 95, target 110
        (100.0, 112.0, 94.0, 109.0), // holds both
    ]);
    let rules = SimRules {
        stop_loss_pct: Some(5.0),
        target_pct: Some(10.0),
        ..PLAIN
    };
    let expected = trade(
        0,
        (1, 100.0),
        None,
        (2, 95.0),
        Stop,
        2,
        0,
        Some(-5.1898101898),
    );
    assert_trades(&run(&bars, &[0], &[], rules), &[expected]);
}

#[test]
fn a_gap_through_the_stop_or_the_target_fills_at_the_open() {
    let rules = SimRules {
        stop_loss_pct: Some(5.0),
        target_pct: Some(10.0),
        ..PLAIN
    };
    let after = |last| {
        bars(&[
            (100.0, 101.0, 99.0, 100.0),
            (100.0, 105.0, 98.0, 104.0), // bought at 100: stop 95, target 110
            last,
        ])
    };
    let gap = |price, reason, return_pct| {
        trade(
            0,
            (1, 100.0),
            None,
            (2, price),
            reason,
            1,
            0,
            Some(return_pct),
        )
    };
    // Opens at 93, under the stop. It cannot be sold at 95.
    let down = after((93.0, 111.0, 92.0, 94.0));
    assert_trades(
        &run(&down, &[0], &[], rules),
        &[gap(93.0, StopGap, -7.1858141858)],
    );
    // Opens at 112, over the target. It is sold there, though the low is under the stop.
    let up = after((112.0, 113.0, 90.0, 111.0));
    assert_trades(
        &run(&up, &[0], &[], rules),
        &[gap(112.0, TargetGap, 11.7762237762)],
    );
}

#[test]
fn a_bar_without_a_range_fills_nothing() {
    // On the entry: the order is dropped and counted. The next signal is taken again.
    let locked_entry = bars(&[
        (100.0, 101.0, 99.0, 100.0),  // 0: signal
        (105.0, 105.0, 105.0, 105.0), // 1: locked, the entry is dropped
        (106.0, 108.0, 104.0, 107.0), // 2: signal
        (107.0, 109.0, 106.0, 108.0), // 3: bought at 107
        (110.0, 111.0, 108.0, 109.0),
    ]);
    let found = run(&locked_entry, &[0, 2], &[], PLAIN);
    assert_eq!(found.entries_without_range, 1);
    assert_trades(
        &found,
        &[trade(
            2,
            (3, 107.0),
            None,
            (4, 109.0),
            OpenAtEnd,
            2,
            0,
            None,
        )],
    );

    // On the exit: the order waits, and the bars it waits are counted.
    let locked_exit = bars(&[
        (100.0, 101.0, 99.0, 100.0), // 0: signal
        (100.0, 102.0, 98.0, 101.0), // 1: bought at 100
        (101.0, 103.0, 99.0, 100.0), // 2: the exit signal
        (90.0, 90.0, 90.0, 90.0),    // 3: locked
        (85.0, 85.0, 85.0, 85.0),    // 4: locked
        (84.0, 88.0, 83.0, 86.0),    // 5: sold at 84
    ]);
    let expected = trade(
        0,
        (1, 100.0),
        Some(2),
        (5, 84.0),
        Signal,
        4,
        2,
        Some(-16.1678321678),
    );
    assert_trades(&run(&locked_exit, &[0], &[2], PLAIN), &[expected]);

    // A stop is not filled on such a bar either. The next open that can fill is a gap.
    let rules = SimRules {
        stop_loss_pct: Some(5.0),
        ..PLAIN
    };
    let expected = trade(
        0,
        (1, 100.0),
        None,
        (5, 84.0),
        StopGap,
        4,
        0,
        Some(-16.1678321678),
    );
    assert_trades(&run(&locked_exit, &[0], &[], rules), &[expected]);
}

/// A share cannot be sold on a locked bar, but its close can say that it is time to. The exit
/// waits for the next open that can fill, also when its condition held on that bar only.
#[test]
fn an_exit_signal_on_a_bar_without_a_range_waits_for_the_next_open() {
    let bars = bars(&[
        (100.0, 101.0, 99.0, 100.0), // 0: signal
        (100.0, 102.0, 98.0, 101.0), // 1: bought at 100
        (90.0, 90.0, 90.0, 90.0),    // 2: locked, with the exit signal
        (85.0, 85.0, 85.0, 85.0),    // 3: locked, the exit waits
        (84.0, 88.0, 83.0, 86.0),    // 4: sold at 84
        (86.0, 89.0, 85.0, 88.0),
    ]);
    let sold = |exit_signal_bar, waited_bars| {
        trade(
            0,
            (1, 100.0),
            Some(exit_signal_bar),
            (4, 84.0),
            Signal,
            3,
            waited_bars,
            Some(-16.1678321678),
        )
    };
    assert_trades(&run(&bars, &[0], &[2], PLAIN), &[sold(2, 1)]);
    // The first signal is the one that counts.
    assert_trades(&run(&bars, &[0], &[2, 3], PLAIN), &[sold(2, 1)]);
    assert_trades(&run(&bars, &[0], &[3], PLAIN), &[sold(3, 0)]);
    // On the last bar there is no next open. It stays open, and the signal is named.
    let found = run(&bars[..4], &[0], &[3], PLAIN).trades[0];
    assert_eq!((found.reason, found.exit_signal_bar), (OpenAtEnd, Some(3)));
}

#[test]
fn a_signal_on_the_last_bar_is_counted_and_makes_no_trade() {
    let bars = bars(&[
        (100.0, 101.0, 99.0, 100.0),
        (100.0, 102.0, 98.0, 101.0),
        (101.0, 103.0, 99.0, 102.0), // signal, and no next bar
    ]);
    let found = run(&bars, &[2], &[], PLAIN);
    assert_trades(&found, &[]);
    assert_eq!(found.signals_on_last_bar, 1);
}

#[test]
fn a_position_open_at_the_end_has_the_last_close_and_no_return() {
    let bars = bars(&[
        (100.0, 101.0, 99.0, 100.0), // signal
        (100.0, 102.0, 98.0, 101.0), // bought at 100
        (101.0, 103.0, 99.0, 102.5),
    ]);
    let open = trade(0, (1, 100.0), None, (2, 102.5), OpenAtEnd, 2, 0, None);
    assert_trades(&run(&bars, &[0], &[], PLAIN), &[open]);
    // An exit that was decided on the last close is still not a sale.
    let leaving = Trade {
        exit_signal_bar: Some(2),
        ..open
    };
    assert_trades(&run(&bars, &[0], &[2], PLAIN), &[leaving]);
}

#[test]
fn a_position_is_left_after_the_maximum_number_of_bars() {
    let bars = bars(&[
        (100.0, 101.0, 99.0, 100.0),  // 0: signal
        (100.0, 102.0, 98.0, 101.0),  // 1: bought at 100, the first bar held
        (101.0, 103.0, 99.0, 102.0),  // 2: the second
        (102.0, 104.0, 100.0, 103.0), // 3: the third
        (104.0, 105.0, 101.0, 102.0), // 4: sold at 104
        (102.0, 103.0, 100.0, 101.0),
    ]);
    let after = |most| {
        run(
            &bars,
            &[0],
            &[],
            SimRules {
                max_holding_bars: Some(most),
                ..PLAIN
            },
        )
    };
    let three = trade(
        0,
        (1, 100.0),
        Some(3),
        (4, 104.0),
        Time,
        3,
        0,
        Some(3.7922077922),
    );
    assert_trades(&after(3), &[three]);
    let one = after(1).trades[0];
    assert_eq!((one.exit_bar, one.exit_price, one.bars_held), (2, 101.0, 1));
}

#[test]
fn one_position_at_a_time_and_no_entry_on_the_bar_that_closes_one() {
    let flat = (100.0, 101.0, 99.0, 100.0);
    let bars = bars(&[flat; 9]);
    // Bought on 1, sold on 4. The signals on 2 and on 4 come while it is held. The one on 5
    // is taken.
    let found = run(&bars, &[0, 2, 4, 5], &[3], PLAIN);
    let days: Vec<_> = found
        .trades
        .iter()
        .map(|trade| (trade.signal_bar, trade.entry_bar, trade.exit_bar))
        .collect();
    assert_eq!(days, [(0, 1, 4), (5, 6, 8)]);
    assert_eq!(found.signals_while_in_position, 2);
}

#[test]
fn an_exit_that_waits_fills_before_a_gap_is_looked_at() {
    let bars = bars(&[
        (100.0, 101.0, 99.0, 100.0),
        (100.0, 102.0, 98.0, 101.0), // bought at 100, the stop is 95, and an exit signal
        (90.0, 92.0, 88.0, 91.0),    // opens under the stop
    ]);
    let rules = SimRules {
        stop_loss_pct: Some(5.0),
        ..PLAIN
    };
    let found = run(&bars, &[0], &[1], rules);
    assert_eq!(
        (found.trades[0].reason, found.trades[0].exit_price),
        (Signal, 90.0)
    );
}

/// On one bar the order is: stop, target, exit signal, time.
#[test]
fn a_stop_or_a_target_counts_before_an_exit_signal_of_the_same_bar() {
    let bars = bars(&[
        (100.0, 101.0, 99.0, 100.0), // signal
        (100.0, 102.0, 98.0, 101.0), // bought at 100, so the stop is 95
        (101.0, 104.0, 94.0, 96.0),  // touches the stop, with an exit signal on its close
        (90.0, 115.0, 89.0, 112.0),
    ]);
    let with = |stop_loss_pct, target_pct| SimRules {
        stop_loss_pct,
        target_pct,
        ..PLAIN
    };
    let first = |entries: &[usize], rules| {
        let trade = run(&bars, entries, &[2, 3], rules).trades[0];
        (trade.reason, trade.exit_bar, trade.exit_signal_bar)
    };
    assert_eq!(first(&[0], with(Some(5.0), None)), (Stop, 2, None));
    // Bought at 90 on bar 3, so the target is 99.
    assert_eq!(first(&[2], with(None, Some(10.0))), (Target, 3, None));
    // The signal is named when the time is up on the same bar.
    let rules = SimRules {
        max_holding_bars: Some(2),
        ..PLAIN
    };
    assert_eq!(first(&[0], rules), (Signal, 3, Some(2)));
}

#[test]
fn an_open_exactly_at_the_stop_or_the_target_is_filled_there() {
    let rules = SimRules {
        stop_loss_pct: Some(5.0),
        target_pct: Some(10.0),
        ..PLAIN
    };
    for (open, reason) in [(95.0, StopGap), (110.0, TargetGap)] {
        let bars = bars(&[
            (100.0, 101.0, 99.0, 100.0),
            (100.0, 102.0, 98.0, 101.0), // bought at 100
            (open, open + 1.0, open - 1.0, open),
        ]);
        let found = run(&bars, &[0], &[], rules).trades[0];
        assert_eq!((found.reason, found.exit_price), (reason, open));
    }
}

/// The time is also up on the close of a bar without a range.
#[test]
fn the_maximum_number_of_bars_can_end_on_a_locked_bar() {
    let bars = bars(&[
        (100.0, 101.0, 99.0, 100.0),  // signal
        (100.0, 102.0, 98.0, 101.0),  // bought at 100, the first bar held
        (90.0, 90.0, 90.0, 90.0),     // the second and last allowed one, locked
        (104.0, 105.0, 101.0, 103.0), // sold at 104
        (103.0, 105.0, 101.0, 102.0),
    ]);
    let rules = SimRules {
        max_holding_bars: Some(2),
        ..PLAIN
    };
    let expected = trade(
        0,
        (1, 100.0),
        Some(2),
        (3, 104.0),
        Time,
        2,
        0,
        Some(3.7922077922),
    );
    assert_trades(&run(&bars, &[0], &[], rules), &[expected]);
}

#[test]
fn a_signal_is_counted_on_every_bar_a_position_is_held() {
    let bars = bars(&[
        (100.0, 101.0, 99.0, 100.0),  // signal
        (100.0, 102.0, 98.0, 101.0),  // the entry bar
        (101.0, 101.0, 101.0, 101.0), // a locked bar
        (101.0, 103.0, 99.0, 102.0),  // the exit signal
        (102.0, 103.0, 99.0, 100.0),  // sold
        (100.0, 101.0, 99.0, 100.0),
    ]);
    let count = |entries: &[usize]| run(&bars, entries, &[3], PLAIN).signals_while_in_position;
    for bar in 1..=4 {
        assert_eq!(count(&[0, bar]), 1, "bar {bar}");
    }
    assert_eq!(count(&[0]), 0);
}

#[test]
fn no_signal_before_the_first_entry_bar_counts() {
    let bars = bars(&[(100.0, 101.0, 99.0, 100.0); 6]);
    let (entry, exit) = (on(6, &[1, 3]), on(6, &[]));
    let flags = SimFlags {
        entry: &entry,
        exit: &exit,
        short_entry: None,
        short_exit: None,
        atr: None,
    };
    let found = simulate(&bars, flags, &PLAIN, 2);
    assert_eq!(found.trades.len(), 1);
    assert_eq!(
        (found.trades[0].signal_bar, found.trades[0].entry_bar),
        (3, 4)
    );
    assert_eq!(found.signals_while_in_position, 0);
    // What is not known yet is not a yes.
    let unknown = [None; 6];
    let flags = SimFlags {
        entry: &unknown,
        exit: &unknown,
        short_entry: None,
        short_exit: None,
        atr: None,
    };
    assert_eq!(simulate(&bars, flags, &PLAIN, 0), SimResult::default());
}

#[test]
fn a_stopped_run_has_no_result_and_no_bars_have_no_trades() {
    let bars = bars(&[(100.0, 101.0, 99.0, 100.0); 6]);
    let flags = SimFlags {
        entry: &[],
        exit: &[],
        short_entry: None,
        short_exit: None,
        atr: None,
    };
    assert_eq!(simulate_unless(&bars, flags, &PLAIN, 0, || true), None);
    assert_eq!(simulate(&[], flags, &PLAIN, 0), SimResult::default());
}

/// Made-up numbers, always the same ones.
fn random(mut seed: u64) -> impl FnMut(u64) -> u64 {
    move |below| {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        seed % below
    }
}

/// What must hold for every trade, whatever the bars and the flags are.
#[test]
fn every_trade_of_many_made_up_runs_could_have_been_made() {
    let mut trades = 0;
    let mut reasons = std::collections::BTreeMap::new();
    for seed in 1..=60 {
        let mut random = random(seed * 7_919);
        let mut close = 1_000.0;
        let bars: Vec<SimBar> = (0..400)
            .map(|index| {
                let open = close + random(41) as f64 - 20.0;
                let locked = random(12) == 0;
                close = if locked {
                    open
                } else {
                    (open + random(61) as f64 - 30.0).max(100.0)
                };
                let room = |amount: u64| if locked { 0.0 } else { amount as f64 };
                SimBar {
                    date: index,
                    open,
                    high: open.max(close) + room(random(9)),
                    low: open.min(close) - room(random(9)),
                    close,
                }
            })
            .collect();
        let entry: Vec<_> = (0..400).map(|_| Some(random(8) == 0)).collect();
        let exit: Vec<_> = (0..400).map(|_| Some(random(15) == 0)).collect();
        let flags = SimFlags {
            entry: &entry,
            exit: &exit,
            short_entry: None,
            short_exit: None,
            atr: None,
        };
        let rules = SimRules {
            stop_loss_pct: (seed % 2 == 0).then_some(3.0),
            target_pct: (seed % 3 == 0).then_some(4.0),
            max_holding_bars: (seed % 5 == 0).then_some(12),
            ..PLAIN
        };
        let first = (seed % 4) as usize * 10;
        let result = simulate(&bars, flags, &rules, first);
        let mut free_from = 0;
        for trade in &result.trades {
            assert!(trade.signal_bar >= first && entry[trade.signal_bar] == Some(true));
            assert!(
                trade.signal_bar >= free_from,
                "an entry while in a position"
            );
            assert_eq!(trade.entry_bar, trade.signal_bar + 1, "not the next bar");
            assert_eq!(trade.entry_price, bars[trade.entry_bar].open);
            assert!(has_range(&bars[trade.entry_bar]));
            assert!(trade.exit_bar >= trade.entry_bar);
            let last = &bars[trade.exit_bar];
            // Nothing that had to end it sooner was passed over.
            let level = |percent: Option<f64>, sign: f64| {
                percent.map(|percent| trade.entry_price * (100.0 + sign * percent) / 100.0)
            };
            let stop = level(rules.stop_loss_pct, -1.0);
            let target = level(rules.target_pct, 1.0);
            // The bars it was held through to their close.
            let held_until = trade.exit_bar + usize::from(trade.reason == OpenAtEnd);
            for bar in bars[trade.entry_bar..held_until]
                .iter()
                .filter(|bar| has_range(bar))
            {
                assert!(stop.is_none_or(|stop| bar.low > stop), "a missed stop");
                assert!(
                    target.is_none_or(|target| bar.high < target),
                    "a missed target"
                );
            }
            let decided = (trade.entry_bar..held_until).find(|index| {
                let held = index - trade.entry_bar + 1;
                exit[*index] == Some(true)
                    || rules
                        .max_holding_bars
                        .is_some_and(|most| held >= most as usize)
            });
            assert_eq!(trade.exit_signal_bar, decided, "an exit on another close");
            // Only bars that could not fill lie between that close and the exit.
            let waited = decided.map_or(&[][..], |index| &bars[index + 1..held_until]);
            assert!(waited.iter().all(|bar| !has_range(bar)), "a missed exit");
            assert_eq!(trade.waited_bars as usize, waited.len());
            if trade.reason == OpenAtEnd {
                assert_eq!((trade.exit_bar, trade.gain), (399, None));
            } else {
                assert!(has_range(last), "sold on a bar without a range");
                assert!(last.low <= trade.exit_price && trade.exit_price <= last.high);
                assert!(trade.exit_signal_bar.is_none_or(|bar| bar < trade.exit_bar));
                if trade.reason.is_at_the_open() {
                    assert_eq!(trade.exit_price, last.open);
                }
                trades += 1;
            }
            *reasons.entry(format!("{:?}", trade.reason)).or_insert(0) += 1;
            free_from = trade.exit_bar + 1;
        }
        // Cut anywhere, the trades closed until then are the same.
        for cut in (20..400).step_by(29) {
            let flags = SimFlags {
                entry: &entry[..=cut],
                exit: &exit[..=cut],
                short_entry: None,
                short_exit: None,
                atr: None,
            };
            let shorter = simulate(&bars[..=cut], flags, &rules, first);
            let closed = |result: &SimResult| -> Vec<Trade> {
                result
                    .trades
                    .iter()
                    .filter(|trade| trade.gain.is_some() && trade.exit_bar <= cut)
                    .copied()
                    .collect()
            };
            assert_eq!(closed(&shorter), closed(&result), "seed {seed}, cut {cut}");
        }
    }
    assert!(trades > 1_000, "only {trades} trades");
    assert_eq!(reasons.len(), 7, "{reasons:?}");
}

fn assert_excursion(trade: &Trade, expected_mae: f64, expected_mfe: f64) {
    let mae = trade.mae_pct.expect("mae_pct must be populated");
    let mfe = trade.mfe_pct.expect("mfe_pct must be populated");
    assert!(
        (mae - expected_mae).abs() < 1e-9,
        "mae {mae} != {expected_mae}"
    );
    assert!(
        (mfe - expected_mfe).abs() < 1e-9,
        "mfe {mfe} != {expected_mfe}"
    );
}

#[test]
fn mae_mfe_immediate_stop_uses_fill_price_only() {
    let rules = SimRules {
        stop_loss_pct: Some(5.0),
        ..PLAIN
    };
    let data = bars(&[
        (100.0, 102.0, 99.0, 101.0), // 0: entry signal
        (100.0, 103.0, 92.0, 96.0), // 1: enter 100, stop 95 hit intrabar (low 92 & high 103 ignored)
    ]);
    let found = run(&data, &[0], &[], rules);
    assert_eq!(found.trades.len(), 1);
    assert_eq!(found.trades[0].reason, Stop);
    assert_excursion(&found.trades[0], -5.0, 0.0);
}

#[test]
fn mae_mfe_gap_down_exit_ignores_exit_bar_low_and_high() {
    let rules = SimRules {
        stop_loss_pct: Some(5.0),
        ..PLAIN
    };
    let data = bars(&[
        (100.0, 101.0, 99.0, 100.0), // 0: entry signal
        (100.0, 102.0, 98.0, 101.0), // 1: enter 100, held through full bar -> [-2%, +2%]
        (90.0, 115.0, 70.0, 95.0),   // 2: gap down to 90 -> exit at open, ignore low 70 & high 115
    ]);
    let found = run(&data, &[0], &[], rules);
    assert_eq!(found.trades.len(), 1);
    assert_eq!(found.trades[0].reason, StopGap);
    assert_excursion(&found.trades[0], -10.0, 2.0);
}

#[test]
fn mae_mfe_signal_exit_at_open_ignores_exit_bar_extremes() {
    let data = bars(&[
        (100.0, 101.0, 99.0, 100.0), // 0: entry signal
        (100.0, 104.0, 97.0, 103.0), // 1: enter 100, exit signal on close -> [-3%, +4%]
        (106.0, 130.0, 80.0, 105.0), // 2: exit at open 106, ignore low 80 & high 130
    ]);
    let found = run(&data, &[0], &[1], PLAIN);
    assert_eq!(found.trades.len(), 1);
    assert_eq!(found.trades[0].reason, Signal);
    assert_excursion(&found.trades[0], -3.0, 6.0);
}

#[test]
fn mae_mfe_entry_bar_dip_then_profit() {
    let data = bars(&[
        (100.0, 101.0, 99.0, 100.0),  // 0: entry signal
        (100.0, 102.0, 95.0, 101.0),  // 1: enter 100, dips to 95 then closes 101
        (101.0, 110.0, 99.0, 109.0),  // 2: peaks 110, exit signal on close
        (108.0, 120.0, 100.0, 105.0), // 3: exit at open 108 (high 120 ignored)
    ]);
    let found = run(&data, &[0], &[2], PLAIN);
    assert_eq!(found.trades.len(), 1);
    assert_eq!(found.trades[0].reason, Signal);
    assert_excursion(&found.trades[0], -5.0, 10.0);
}

#[test]
fn mae_mfe_open_at_end_includes_last_bar_range() {
    let data = bars(&[
        (100.0, 101.0, 99.0, 100.0), // 0: entry signal
        (100.0, 105.0, 96.0, 103.0), // 1: enter 100
        (102.0, 112.0, 99.0, 107.0), // 2: last bar, still held
    ]);
    let found = run(&data, &[0], &[], PLAIN);
    assert_eq!(found.trades.len(), 1);
    assert_eq!(found.trades[0].reason, OpenAtEnd);
    assert_excursion(&found.trades[0], -4.0, 12.0);
}

fn run_with_atr(
    bars: &[SimBar],
    entries: &[usize],
    exits: &[usize],
    atr: &[Option<f64>],
    rules: SimRules,
) -> SimResult {
    let (entry, exit) = (on(bars.len(), entries), on(bars.len(), exits));
    let flags = SimFlags {
        entry: &entry,
        exit: &exit,
        short_entry: None,
        short_exit: None,
        atr: Some(atr),
    };
    simulate(bars, flags, &rules, 0)
}

#[test]
fn v3_trailing_stop_ratchets_at_close_and_never_triggers_same_bar_f2() {
    let rules = SimRules {
        trailing_stop_pct: Some(5.0),
        ..PLAIN
    };
    // Bar 1: enter 100. High 120, low 105 (a 5% trail from 120 would be 114, which is ABOVE low 105!).
    // Per F2, bar 1's own high MUST NOT stop out bar 1's low. Trail of 114 activates on bar 2!
    let data = bars(&[
        (100.0, 101.0, 99.0, 100.0),  // 0: signal
        (100.0, 120.0, 105.0, 118.0), // 1: enter 100, held through; close ratchets trail -> 114
        (117.0, 119.0, 114.5, 118.0), // 2: low 114.5 > 114, holds
        (118.0, 118.5, 113.0, 115.0), // 3: hits 114 intrabar -> TrailingStop @ 114
    ]);
    let found = run(&data, &[0], &[], rules);
    assert_eq!(found.trades.len(), 1);
    assert_eq!(found.trades[0].reason, TrailingStop);
    assert_eq!(found.trades[0].exit_bar, 3);
    assert!((found.trades[0].exit_price - 114.0).abs() < 1e-9);

    // Gap below trailing stop fills at open with TrailingStopGap.
    let gap_data = bars(&[
        (100.0, 101.0, 99.0, 100.0),  // 0: signal
        (100.0, 120.0, 105.0, 118.0), // 1: trail -> 114 on close
        (110.0, 115.0, 109.0, 112.0), // 2: gap down to 110 <= 114 -> TrailingStopGap @ 110
    ]);
    let gapped = run(&gap_data, &[0], &[], rules);
    assert_eq!(gapped.trades[0].reason, TrailingStopGap);
    assert_eq!(gapped.trades[0].exit_price, 110.0);
}

#[test]
fn v3_atr_initial_stop_target_uses_signal_bar_and_skips_missing_atr() {
    let rules = SimRules {
        atr_period: Some(14),
        atr_stop_mult: Some(2.0),
        atr_target_mult: Some(3.0),
        ..PLAIN
    };
    let data = bars(&[
        (100.0, 101.0, 99.0, 100.0), // 0: signal with missing ATR -> skipped
        (100.0, 101.0, 99.0, 100.0), // 1: skipped entry bar
        (100.0, 101.0, 99.0, 100.0), // 2: signal with ATR=4.0 (stop=92, target=112)
        (100.0, 105.0, 98.0, 104.0), // 3: enter 100 (entry ATR=50 must NOT be used!)
        (104.0, 106.0, 91.5, 95.0),  // 4: hits AtrStop @ 92
    ]);
    let atr = [None, Some(4.0), Some(4.0), Some(50.0), Some(4.0)];
    let found = run_with_atr(&data, &[0, 2], &[], &atr, rules);
    assert_eq!(found.entries_missing_atr, 1);
    assert_eq!(found.trades.len(), 1);
    assert_eq!(found.trades[0].entry_bar, 3);
    assert_eq!(found.trades[0].reason, AtrStop);
    assert!((found.trades[0].exit_price - 92.0).abs() < 1e-9);

    // Target hit using signal bar ATR=4.0 -> target 112.
    let target_data = bars(&[
        (100.0, 101.0, 99.0, 100.0),  // 0: signal ATR=4.0
        (100.0, 106.0, 98.0, 105.0),  // 1: enter 100
        (106.0, 113.0, 105.0, 111.0), // 2: hits AtrTarget @ 112
    ]);
    let hit_target = run_with_atr(
        &target_data,
        &[0],
        &[],
        &[Some(4.0), Some(20.0), Some(20.0)],
        rules,
    );
    assert_eq!(hit_target.trades[0].reason, AtrTarget);
    assert!((hit_target.trades[0].exit_price - 112.0).abs() < 1e-9);
}

#[test]
fn v3_atr_trailing_stop_never_moves_downward() {
    let rules = SimRules {
        atr_period: Some(14),
        atr_trailing_mult: Some(2.0),
        ..PLAIN
    };
    let data = bars(&[
        (100.0, 101.0, 99.0, 100.0),  // 0: signal (ATR=2)
        (100.0, 110.0, 99.0, 109.0),  // 1: enter 100; close trail = 110 - 2*2 = 106
        (109.0, 110.0, 107.0, 108.0), // 2: ATR explodes to 10 -> 110 - 20 = 90 (MUST keep 106!)
        (108.0, 109.0, 105.5, 106.5), // 3: hits 106 -> TrailingStop @ 106
    ]);
    let atr = [Some(2.0), Some(2.0), Some(10.0), Some(10.0)];
    let found = run_with_atr(&data, &[0], &[], &atr, rules);
    assert_eq!(found.trades.len(), 1);
    assert_eq!(found.trades[0].reason, TrailingStop);
    assert!((found.trades[0].exit_price - 106.0).abs() < 1e-9);
}

#[test]
fn v3_breakeven_arms_at_close_with_offset_and_tightest_stop_wins() {
    let rules = SimRules {
        stop_loss_pct: Some(5.0),         // fixed stop 95
        breakeven_trigger_pct: Some(4.0), // trigger 104
        breakeven_offset_pct: Some(0.5),  // armed stop 100.5
        ..PLAIN
    };
    let data = bars(&[
        (100.0, 101.0, 99.0, 100.0),  // 0: signal
        (100.0, 105.0, 99.0, 103.0), // 1: high 105 >= 104, low 99 does NOT hit BE on same bar (F2)! close arms 100.5
        (102.0, 103.0, 100.0, 101.0), // 2: low 100 <= 100.5 -> BreakevenStop @ 100.5
    ]);
    let found = run(&data, &[0], &[], rules);
    assert_eq!(found.trades.len(), 1);
    assert_eq!(found.trades[0].reason, BreakevenStop);
    assert!((found.trades[0].exit_price - 100.5).abs() < 1e-9);
    assert_eq!(found.trades[0].exit_bar, 2);

    // Tightest stop wins: fixed 95 vs ATR 96 (ATR=2*2) vs BE 100.5 vs Trailing 107.8 (high 110, 2%).
    let combo = SimRules {
        stop_loss_pct: Some(5.0),
        trailing_stop_pct: Some(2.0),
        atr_period: Some(14),
        atr_stop_mult: Some(2.0),
        breakeven_trigger_pct: Some(4.0),
        breakeven_offset_pct: Some(0.5),
        ..PLAIN
    };
    let combo_data = bars(&[
        (100.0, 101.0, 99.0, 100.0), // 0: signal ATR=2 (fixed 95, ATR 96 -> ATR tighter)
        (100.0, 110.0, 98.0, 109.0), // 1: enter 100; close trail=107.8, BE=100.5 -> trail 107.8 wins
        (108.0, 109.0, 107.0, 107.5), // 2: hits 107.8 -> TrailingStop @ 107.8
    ]);
    let combo_found = run_with_atr(
        &combo_data,
        &[0],
        &[],
        &[Some(2.0), Some(2.0), Some(2.0)],
        combo,
    );
    assert_eq!(combo_found.trades[0].reason, TrailingStop);
    assert!((combo_found.trades[0].exit_price - 107.8).abs() < 1e-9);
}

#[test]
fn v3_all_dynamic_stops_are_12_cut_invariant() {
    let rules = SimRules {
        stop_loss_pct: Some(6.0),
        target_pct: Some(12.0),
        trailing_stop_pct: Some(4.0),
        atr_period: Some(5),
        atr_stop_mult: Some(2.0),
        atr_target_mult: Some(3.5),
        atr_trailing_mult: Some(2.5),
        breakeven_trigger_pct: Some(3.0),
        breakeven_offset_pct: Some(0.2),
        max_holding_bars: Some(15),
        ..PLAIN
    };
    let mut rng = random(42_424_242);
    let mut close = 100.0_f64;
    let data: Vec<SimBar> = (0..260)
        .map(|i| {
            let open = (close + rng(9) as f64 - 4.0).max(20.0);
            close = (open + rng(11) as f64 - 5.0).max(20.0);
            SimBar {
                date: i,
                open,
                high: open.max(close) + rng(5) as f64,
                low: (open.min(close) - rng(5) as f64).max(1.0),
                close,
            }
        })
        .collect();
    let atr: Vec<Option<f64>> = (0..260)
        .map(|i| (i >= 10).then(|| 1.5 + (rng(30) as f64) / 10.0))
        .collect();
    let entry: Vec<Option<bool>> = (0..260).map(|_| Some(rng(7) == 0)).collect();
    let exit: Vec<Option<bool>> = (0..260).map(|_| Some(rng(17) == 0)).collect();
    let full = simulate(
        &data,
        SimFlags {
            entry: &entry,
            exit: &exit,
            short_entry: None,
            short_exit: None,
            atr: Some(&atr),
        },
        &rules,
        0,
    );
    assert!(full.trades.len() >= 10);
    for cut in (20..260).step_by(20).take(12) {
        let short = simulate(
            &data[..=cut],
            SimFlags {
                entry: &entry[..=cut],
                exit: &exit[..=cut],
                short_entry: None,
                short_exit: None,
                atr: Some(&atr[..=cut]),
            },
            &rules,
            0,
        );
        let closed = |r: &SimResult| -> Vec<Trade> {
            r.trades
                .iter()
                .filter(|t| t.gain.is_some() && t.exit_bar <= cut)
                .copied()
                .collect()
        };
        assert_eq!(closed(&short), closed(&full), "cut {cut}");
    }
}

#[test]
fn v4_nse_delivery_and_intraday_contract_notes_and_slippage() {
    // NSE Equity Delivery (CNC): ₹1,00,000 buy at 100, sell at 110 -> gross ₹10,000, sell_turnover ₹1,10,000
    let cnc = SimRules {
        cost_model: Some(CostModel::Itemized {
            brokerage_pct: 0.0,
            brokerage_flat_per_order: 0.0,
            brokerage_cap_per_order: None,
            stt_buy_pct: 0.1,
            stt_sell_pct: 0.1,
            exchange_txn_pct: 0.00297,
            sebi_pct: 0.0001,
            stamp_buy_pct: 0.015,
            gst_pct: 18.0,
            dp_charge_per_sell: 15.93,
            slippage_pct_per_side: 0.0,
        }),
        ..PLAIN
    };
    let bd = gain_breakdown(100.0, 110.0, &cnc);
    let stt = 100_000.0 * 0.001 + 110_000.0 * 0.001; // 210.0
    let txn = 210_000.0 * 0.0000297; // 6.237
    let sebi = 210_000.0 * 0.000001; // 0.21
    let stamp = 100_000.0 * 0.00015; // 15.0 (buy only)
    let gst = (0.0 + txn + sebi) * 0.18; // ONLY brok + txn + sebi (never STT or stamp!)
    let expected_charges = stt + txn + sebi + stamp + gst + 15.93;
    assert!((bd.gross_profit - 10_000.0).abs() < 1e-6);
    assert!((bd.slippage_cost - 0.0).abs() < 1e-9);
    assert!((bd.charges_paid - expected_charges).abs() < 1e-6);
    assert!((bd.profit - (10_000.0 - expected_charges)).abs() < 1e-6);
    assert!((bd.gross_profit - bd.slippage_cost - bd.charges_paid - bd.profit).abs() < 1e-9);

    // NSE Equity Intraday (MIS): 0.03% capped at ₹20/order; buy=₹1,00,000 -> cap ₹20, sell=₹1,10,000 -> cap ₹20.
    let mis = SimRules {
        cost_model: Some(CostModel::Itemized {
            brokerage_pct: 0.03,
            brokerage_flat_per_order: 0.0,
            brokerage_cap_per_order: Some(20.0),
            stt_buy_pct: 0.0,
            stt_sell_pct: 0.025,
            exchange_txn_pct: 0.00297,
            sebi_pct: 0.0001,
            stamp_buy_pct: 0.003,
            gst_pct: 18.0,
            dp_charge_per_sell: 0.0,
            slippage_pct_per_side: 0.05,
        }),
        ..PLAIN
    };
    let mbd = gain_breakdown(100.0, 110.0, &mis);
    let eff_buy = 100.0 * 1.0005;
    let eff_sell = 110.0 * 0.9995;
    let sell_turn = (100_000.0 / eff_buy) * eff_sell;
    let m_brok = 40.0; // capped ₹20 each side
    let m_stt = sell_turn * 0.00025;
    let m_txn = (100_000.0 + sell_turn) * 0.0000297;
    let m_sebi = (100_000.0 + sell_turn) * 0.000001;
    let m_stamp = 100_000.0 * 0.00003;
    let m_gst = (m_brok + m_txn + m_sebi) * 0.18;
    let m_charges = m_brok + m_stt + m_txn + m_sebi + m_stamp + m_gst;
    assert!(mbd.slippage_cost > 0.0);
    assert!((mbd.charges_paid - m_charges).abs() < 1e-6);
    assert!((mbd.gross_profit - mbd.slippage_cost - mbd.charges_paid - mbd.profit).abs() < 1e-9);

    // Slippage-only on Flat costs: buy fills worse upward, sell fills worse downward.
    let slipped = SimRules {
        cost_pct_per_side: 0.0,
        slippage_pct_per_side: Some(0.10),
        ..PLAIN
    };
    let sbd = gain_breakdown(100.0, 100.0, &slipped);
    assert!((sbd.gross_profit - 0.0).abs() < 1e-9);
    assert!(sbd.slippage_cost > 199.0 && sbd.slippage_cost < 201.0);
    assert!((sbd.charges_paid - 0.0).abs() < 1e-9);
    assert!((sbd.profit + sbd.slippage_cost).abs() < 1e-9);

    // Legacy Flat parity when slippage is None.
    let g_plain = gain_between(100.0, 110.0, &PLAIN);
    let legacy_ret = ((110.0 * 0.999) / (100.0 * 1.001) - 1.0) * 100.0;
    assert_eq!(g_plain.return_pct, legacy_ret);
}

#[test]
fn v6_short_profit_uncapped_loss_stops_gap_trailing_and_conflicts() {
    // 1. Short profit and uncapped loss (> 100%).
    let free_short = SimRules {
        cost_pct_per_side: 0.0,
        side: TradeSide::Short,
        ..PLAIN
    };
    let win = gain_between_for_side(PositionSide::Short, 100.0, 80.0, &free_short);
    assert!((win.return_pct - 20.0).abs() < 1e-9);
    assert!((win.profit - 20_000.0).abs() < 1e-6);

    // Price doubles+ from 100 -> 250 => -150% loss (uncapped!).
    let big_loss = gain_between_for_side(PositionSide::Short, 100.0, 250.0, &free_short);
    assert!((big_loss.return_pct - (-150.0)).abs() < 1e-9);
    assert!((big_loss.profit - (-150_000.0)).abs() < 1e-6);

    // 2. Short gap-up past stop fills at open; stop beats target on same bar.
    let b = bars(&[
        (100.0, 101.0, 99.0, 100.0), // signal short
        (100.0, 102.0, 98.0, 100.0), // enter short at 100 (stop 105, target 90)
        (110.0, 112.0, 85.0, 95.0),  // gap up >= 105 -> fills at 110 (StopGap)
    ]);
    let entry = on(b.len(), &[0]);
    let exit = on(b.len(), &[]);
    let stop_rules = SimRules {
        stop_loss_pct: Some(5.0),
        target_pct: Some(10.0),
        cost_pct_per_side: 0.0,
        side: TradeSide::Short,
        ..PLAIN
    };
    let res = simulate(
        &b,
        SimFlags {
            entry: &entry,
            exit: &exit,
            short_entry: Some(&entry),
            short_exit: Some(&exit),
            atr: None,
        },
        &stop_rules,
        0,
    );
    assert_eq!(res.trades.len(), 1);
    let t = res.trades[0];
    assert_eq!(t.side, PositionSide::Short);
    assert_eq!(t.reason, StopGap);
    assert_eq!(t.exit_price, 110.0);
    assert!((t.gain.unwrap().return_pct - (-10.0)).abs() < 1e-9);
    // Short MAE uses worst high (110 on exit fill only per F3; 102 on bar 1).
    assert!((t.mae_pct.unwrap() - (-10.0)).abs() < 1e-9);
    // Short MFE uses best low (98 on bar 1; exit bar 2 ignores 85).
    assert!((t.mfe_pct.unwrap() - 2.0).abs() < 1e-9);

    // 3. Short trailing stop ratchets DOWN at close (active bar i + 1, F2).
    let tb = bars(&[
        (100.0, 101.0, 99.0, 100.0), // signal short
        (100.0, 102.0, 80.0, 85.0),  // enter 100; bar low 80 -> trailing stop 80*1.10 = 88 at close
        (84.0, 89.0, 83.0, 87.0),    // hits 88 -> TrailingStop at 88
    ]);
    let te = on(tb.len(), &[0]);
    let tx = on(tb.len(), &[]);
    let trail_rules = SimRules {
        trailing_stop_pct: Some(10.0),
        cost_pct_per_side: 0.0,
        side: TradeSide::Short,
        ..PLAIN
    };
    let tres = simulate(
        &tb,
        SimFlags {
            entry: &te,
            exit: &tx,
            short_entry: Some(&te),
            short_exit: Some(&tx),
            atr: None,
        },
        &trail_rules,
        0,
    );
    assert_eq!(tres.trades.len(), 1);
    assert_eq!(tres.trades[0].reason, TrailingStop);
    assert!((tres.trades[0].exit_price - 88.0).abs() < 1e-9);

    // 4. Both mode: simultaneous long + short skips both and increments counter.
    let bb = bars(&[
        (100.0, 101.0, 99.0, 100.0), // conflict!
        (100.0, 101.0, 99.0, 100.0), // short only
        (95.0, 96.0, 94.0, 95.0),    // fill short at 95
        (90.0, 91.0, 89.0, 90.0),    // cover signal
        (90.0, 91.0, 89.0, 90.0),    // cover at 90
    ]);
    let long_e = on(bb.len(), &[0]);
    let short_e = on(bb.len(), &[0, 1]);
    let long_x = on(bb.len(), &[]);
    let short_x = on(bb.len(), &[3]);
    let both_rules = SimRules {
        cost_pct_per_side: 0.0,
        side: TradeSide::Both,
        ..PLAIN
    };
    let bres = simulate(
        &bb,
        SimFlags {
            entry: &long_e,
            exit: &long_x,
            short_entry: Some(&short_e),
            short_exit: Some(&short_x),
            atr: None,
        },
        &both_rules,
        0,
    );
    assert_eq!(bres.conflicting_long_short_signals, 1);
    assert_eq!(bres.trades.len(), 1);
    assert_eq!(bres.trades[0].side, PositionSide::Short);
    assert_eq!(bres.trades[0].entry_bar, 2);
}
