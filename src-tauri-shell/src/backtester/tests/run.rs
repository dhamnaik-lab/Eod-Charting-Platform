// One symbol, on made-up bars.

use super::*;
use crate::backtester::contract::{
    ExitReasonV1, SymbolStatusV1, TradeV1, ADJUSTED_PRICE_LABEL, BUILT_PRICE_LABEL,
    TOO_FEW_TO_JUDGE,
};
use crate::backtester::flags::flags_for;
use crate::backtester::run::{run_symbol, SymbolRun};
use std::sync::atomic::AtomicBool;

fn run(source: &MadeUp, request: &AdmittedRequest) -> SymbolRun {
    run_symbol(source, request, &target("INFY"), &AtomicBool::new(false)).unwrap()
}

/// "Done when" 2 and 3 of the plan. A strategy knows nothing of what comes later: cut the
/// history anywhere, and the trades that were closed by then and the flags until then are
/// the same.
#[test]
fn cutting_the_history_changes_nothing_before_the_cut() {
    for seed in [11, 12, 13] {
        let bars = walk(700, seed);
        let source = MadeUp::with(&[("INFY", bars.clone())]);
        for strategy in strategies(&["INFY"]) {
            let request = admitted(strategy);
            let full = run(&source, &request);
            let flags = flags_for(&request.entry, request.exit.as_ref(), &bars).unwrap();
            let mut compared = 0;
            let cuts: Vec<usize> = (60..700).step_by(37).collect();
            assert!(cuts.len() >= 12);
            for cut in cuts {
                let until = bars[cut].date;
                let shorter = run(
                    &source,
                    &AdmittedRequest {
                        to_date: Some(until),
                        ..request.clone()
                    },
                );
                assert_eq!(shorter.result.last_date, Some(until));
                let closed = |run: &SymbolRun| -> Vec<TradeV1> {
                    let mut trades = run.trades.clone();
                    trades.retain(|trade| trade.return_pct.is_some() && trade.exit_date <= until);
                    trades
                };
                assert_eq!(closed(&shorter), closed(&full), "seed {seed}, cut {cut}");
                compared += closed(&full).len();

                let part = flags_for(&request.entry, request.exit.as_ref(), &bars[..=cut]).unwrap();
                assert_eq!(part.entry, flags.entry[..=cut]);
                assert_eq!(part.exit, flags.exit[..=cut]);
            }
            assert!(compared > 50, "only {compared} trades were compared");
        }
    }
}

/// An entry is the bar on which a condition becomes true, an exit is every bar on which it
/// holds, and what is not known yet is neither.
#[test]
fn an_entry_is_an_event_and_an_exit_is_a_state() {
    let bars: Vec<NativeBar> = [10.0, 12.0, 13.0, 9.0, 9.0, 14.0, 15.0]
        .into_iter()
        .zip(dates(7))
        .map(|(close, date)| bar(date, close, close + 1.0, close - 1.0, close))
        .collect();
    let mut request = request(&["INFY"]);
    let above = expression(compare("gt", price("close"), indicator("sma", 2)));
    request["entry"] = above.clone();
    request["exit"] = above;
    let request = admitted(request);
    let flags = flags_for(&request.entry, request.exit.as_ref(), &bars).unwrap();
    // The averages from the second bar on: 11, 12.5, 11, 9, 11.5 and 14.5.
    let (yes, no) = (Some(true), Some(false));
    assert_eq!(flags.exit, [None, yes, yes, no, no, yes, yes]);
    assert_eq!(flags.entry, [None, yes, no, no, no, yes, no]);
    let without_exit = flags_for(&request.entry, None, &bars).unwrap();
    assert_eq!(without_exit.exit, [no; 7]);
}

#[test]
fn a_signal_rule_is_not_known_before_its_averages_are() {
    let request = admitted(request(&["INFY"]));
    let flags = flags_for(&request.entry, request.exit.as_ref(), &walk(60, 3)).unwrap();
    // A crossing of EMA 9 and EMA 21 needs a value on the bar before, and so does RSI 14.
    assert_eq!(
        flags
            .entry
            .iter()
            .take_while(|value| value.is_none())
            .count(),
        21
    );
    assert_eq!(
        flags
            .exit
            .iter()
            .take_while(|value| value.is_none())
            .count(),
        15
    );
}

/// An exit that still waits when the bars end is counted, with the bars it waited.
#[test]
fn an_exit_that_waits_at_the_end_is_counted() {
    let days = dates(6);
    let locked = |date| bar(date, 80.0, 80.0, 80.0, 80.0);
    let bars = vec![
        bar(days[0], 100.0, 101.0, 99.0, 99.5),
        bar(days[1], 100.0, 102.0, 99.0, 101.0), // the signal
        bar(days[2], 100.0, 103.0, 89.0, 90.0),  // bought at 100, and the exit signal
        locked(days[3]),
        locked(days[4]),
        locked(days[5]),
    ];
    let mut request = request(&["INFY"]);
    request["entry"] = expression(compare("gt", price("close"), price("open")));
    request["exit"] = expression(compare("lt", price("close"), number(95.0)));
    request["rules"] = json!({ "costPctPerSide": 0.1, "tradeAmount": 100_000 });
    let run = run(&MadeUp::with(&[("INFY", bars)]), &admitted(request));
    let figures = run.result.figures.unwrap();
    assert_eq!((figures.closed_trades, figures.open_at_end), (0, 1));
    assert_eq!((figures.exits_that_waited, figures.waited_bars), (1, 3));
    assert_eq!(run.trades[0].reason, ExitReasonV1::OpenAtEnd);
}

/// The bars before the start date warm the averages up, and no entry comes from them.
#[test]
fn a_start_date_leaves_the_averages_as_they_are() {
    let bars = walk(700, 21);
    let source = MadeUp::with(&[("INFY", bars.clone())]);
    let [_, formulas] = strategies(&["INFY"]);
    let all = admitted(formulas);
    let start = bars[400].date;
    let later = AdmittedRequest {
        from_date: Some(start),
        ..all.clone()
    };
    let (all, later) = (run(&source, &all), run(&source, &later));
    assert_eq!((all.result.test_bars, later.result.test_bars), (700, 300));
    assert_eq!(later.result.first_date, Some(bars[0].date));
    assert!(later.trades.iter().all(|trade| trade.signal_date >= start));
    // Once both have no position, they go on alike.
    let last = later.trades.last().unwrap();
    assert!(later.trades.len() > 3 && all.trades.contains(last));
    // Buy and hold starts at the first bar that could be bought on: the one after the first.
    let hold = later.result.buy_and_hold.unwrap();
    let bought = bars[401..].iter().find(|bar| bar.high > bar.low).unwrap();
    assert_eq!(
        (hold.entry_date, hold.entry_price),
        (bought.date, bought.open)
    );
    assert_eq!(hold.last_close, bars[699].close);
    let expected = (hold.last_close * 0.999 / (hold.entry_price * 1.001) - 1.0) * 100.0;
    assert!((hold.return_pct - expected).abs() < 1e-9);
    assert!((hold.profit - expected * 1_000.0).abs() < 1e-6);
}

/// Bars that go up by 1 a day, with a close above the open on every second one.
fn staircase(count: usize) -> (Vec<NativeBar>, Value) {
    let bars = dates(count)
        .into_iter()
        .enumerate()
        .map(|(index, date)| {
            let open = 100.0 + index as f64;
            let close = open + (index % 2) as f64;
            bar(date, open, open + 3.0, open - 3.0, close)
        })
        .collect();
    let mut request = request(&["INFY"]);
    request["entry"] = expression(compare("gt", price("close"), price("open")));
    request["exit"] = Value::Null;
    request["rules"] = json!({ "maxHoldingBars": 1, "costPctPerSide": 0.1, "tradeAmount": 1000 });
    (bars, request)
}

/// "Done when" 6 of the plan, on a whole symbol: 29 closed trades show no rate, 30 show one.
#[test]
fn fewer_than_thirty_trades_are_too_few_to_judge() {
    // An entry on bar 1 is bought on 2 and sold on 3, which has the next signal but still
    // holds a position. So there is a trade for every four bars.
    let (bars, request) = staircase(120);
    let request = admitted(request);
    let figures = |bars: &[NativeBar]| {
        let run = run(&MadeUp::with(&[("INFY", bars.to_vec())]), &request);
        run.result.figures.unwrap()
    };
    let few = figures(&bars[..29 * 4]);
    assert_eq!((few.closed_trades, few.open_at_end), (29, 0));
    assert_eq!(few.rates, None);
    assert_eq!(few.note.as_deref(), Some(TOO_FEW_TO_JUDGE));
    let enough = figures(&bars[..30 * 4]);
    assert_eq!(enough.closed_trades, 30);
    assert!(enough.rates.is_some() && enough.note.is_none());
    assert_eq!(enough.signals_while_in_position, 30);
}

/// Raw prices stand beside a trade and take no part in it. The made-up raw prices are twice
/// the adjusted ones.
#[test]
fn a_trade_carries_the_raw_prices_and_the_dividend_of_its_days() {
    let days = dates(8);
    let bars = vec![
        bar(days[0], 100.0, 101.0, 99.0, 99.5),
        bar(days[1], 100.0, 102.0, 99.0, 101.0), // the signal
        bar(days[2], 100.0, 103.0, 98.0, 102.0), // bought at 100, the stop is 95
        bar(days[3], 101.0, 104.0, 94.0, 97.0),  // sold at 95
        bar(days[4], 98.0, 99.0, 96.0, 98.5),    // the signal
        bar(days[5], 99.0, 101.0, 97.0, 98.0),   // bought at 99
        bar(days[6], 90.0, 92.0, 88.0, 91.0),    // sold at the open, 90
        bar(days[7], 91.0, 93.0, 90.0, 90.5),
    ];
    let mut request = request(&["INFY"]);
    request["entry"] = expression(compare("gt", price("close"), price("open")));
    request["exit"] = Value::Null;
    request["rules"] = json!({ "stopLossPct": 5, "costPctPerSide": 0.1, "tradeAmount": 100_000 });
    let request = admitted(request);
    let mut source = MadeUp::with(&[("INFY", bars)]);
    let run_with = |source: &MadeUp| run(source, &request);
    let found = run_with(&source);
    let shown: Vec<_> = found
        .trades
        .iter()
        .map(|trade| {
            (
                (trade.entry_date, trade.entry_price, trade.entry_raw_price),
                (trade.exit_date, trade.exit_price, trade.exit_raw_price),
                trade.reason,
            )
        })
        .collect();
    assert_eq!(
        shown,
        [
            (
                (days[2], 100.0, Some(200.0)),
                // A price inside the bar has no raw one, so the raw close stands there.
                (days[3], 95.0, Some(194.0)),
                ExitReasonV1::Stop,
            ),
            (
                (days[5], 99.0, Some(198.0)),
                (days[6], 90.0, Some(180.0)),
                ExitReasonV1::StopGap,
            ),
        ]
    );
    assert!(found
        .trades
        .iter()
        .all(|trade| !trade.dividend_during_trade));

    // A dividend counts for whoever held the share when its day opened.
    for (dividend, during) in [
        (days[2], [false, false]),
        (days[3], [true, false]),
        (days[4], [false, false]),
        (days[5], [false, false]),
        (days[6], [false, true]),
    ] {
        source.dividends.insert("INFY".to_string(), vec![dividend]);
        let found = run_with(&source);
        let marks: Vec<bool> = found
            .trades
            .iter()
            .map(|trade| trade.dividend_during_trade)
            .collect();
        assert_eq!(marks, during, "dividend on {dividend}");
        let count = during.iter().filter(|during| **during).count();
        assert_eq!(found.result.trades_with_dividend, count);
    }
}

#[test]
fn a_symbol_with_a_wrong_bar_is_refused_with_its_date() {
    let request = admitted(request(&["INFY"]));
    let good = walk(100, 5);
    type Change = fn(&mut NativeBar);
    let wrong: [(Change, &str); 4] = [
        (|bar| bar.high = bar.low - 1.0, "has a high below its low"),
        (
            |bar| bar.close = f64::NAN,
            "has a price that is not a number",
        ),
        (
            |bar| bar.high = f64::INFINITY,
            "has a price that is not a number",
        ),
        (|bar| bar.open = 0.0, "has a price that is not above zero"),
    ];
    for (change, reason) in wrong {
        let mut bars = good.clone();
        change(&mut bars[40]);
        let run = run(&MadeUp::with(&[("INFY", bars)]), &request);
        assert_eq!(run.result.status, SymbolStatusV1::Refused);
        let message = run.result.message.unwrap();
        // The 41st working day of 2020.
        assert_eq!(message, format!("The bar of 2020-02-26 {reason}."));
        assert!(run.trades.is_empty() && run.result.figures.is_none());
    }
}

#[test]
fn a_symbol_without_bars_or_that_cannot_be_read_says_so() {
    let request = admitted(request(&["INFY"]));
    let status = |source: &MadeUp, request: &AdmittedRequest| {
        let run = run(source, request);
        (run.result.status, run.result.message.unwrap())
    };
    let (found, _) = status(&MadeUp::default(), &request);
    assert_eq!(found, SymbolStatusV1::NoBars);

    let mut source = MadeUp::with(&[("INFY", walk(100, 5))]);
    let later = AdmittedRequest {
        from_date: Some(20_300_101),
        ..request.clone()
    };
    let (found, message) = status(&source, &later);
    assert_eq!(found, SymbolStatusV1::NoBars);
    assert!(message.contains("test period"));

    source.unreadable.push("INFY".to_string());
    let (found, message) = status(&source, &request);
    assert_eq!(
        (found, message.as_str()),
        (SymbolStatusV1::Refused, "The file is damaged.")
    );
}

/// The raw prices are only there to look at.
#[test]
fn a_symbol_keeps_its_result_when_its_raw_prices_cannot_be_read() {
    let [_, formulas] = strategies(&["INFY"]);
    let request = admitted(formulas);
    let mut source = MadeUp::with(&[("INFY", walk(300, 5))]);
    let whole = run(&source, &request);
    source.without_raw = true;
    let found = run(&source, &request);
    assert_eq!(found.result.status, SymbolStatusV1::Tested);
    assert_eq!(found.result.figures, whole.result.figures);
    assert!(found.result.message.unwrap().starts_with("The raw prices"));
    assert!(found.trades.len() > 3 && whole.trades[0].entry_raw_price.is_some());
    assert!(found
        .trades
        .iter()
        .all(|trade| trade.entry_raw_price.is_none() && trade.exit_raw_price.is_none()));
}

#[test]
fn a_symbol_with_more_than_5000_bars_is_marked_as_cut() {
    let request = admitted(request(&["INFY"]));
    let bars = walk(5_001, 9);
    let cut = |bars: &[NativeBar]| {
        let run = run(&MadeUp::with(&[("INFY", bars.to_vec())]), &request);
        (run.result.cut, run.result.test_bars, run.result.first_date)
    };
    assert_eq!(cut(&bars[1..]), (false, 5_000, Some(bars[1].date)));
    assert_eq!(cut(&bars), (true, 5_000, Some(bars[1].date)));
}

#[test]
fn a_symbol_on_built_bars_does_not_claim_adjusted_prices() {
    let request = admitted(request(&["INFY"]));
    let mut source = MadeUp::with(&[("INFY", walk(100, 5))]);
    let found = run(&source, &request).result;
    assert_eq!(
        (found.built_bars, found.price_label.as_str()),
        (false, ADJUSTED_PRICE_LABEL)
    );
    source.built.push("INFY".to_string());
    let found = run(&source, &request).result;
    assert_eq!(
        (found.built_bars, found.price_label.as_str()),
        (true, BUILT_PRICE_LABEL)
    );
}

#[test]
fn a_cancelled_run_has_no_symbol_that_is_half_done() {
    let request = admitted(request(&["INFY"]));
    let source = MadeUp::with(&[("INFY", walk(100, 5))]);
    let cancelled = AtomicBool::new(true);
    assert_eq!(
        run_symbol(&source, &request, &target("INFY"), &cancelled),
        None
    );
}

/// Phase B3 "Done when" 6: turnover filter drops signals with fewer than 20 bars up to them,
/// drops signals whose 20-bar average close*volume is below the threshold, and allows signals
/// at or above the threshold.
#[test]
fn turnover_filter_checks_twenty_bar_average_before_entry() {
    let days = dates(30);
    // Construct 30 bars where close > open on bars 5 (too few bars: only 6 bars),
    // 20 (below threshold), and 25 (above threshold). Every other bar has close < open.
    let mut bars: Vec<NativeBar> = days
        .into_iter()
        .enumerate()
        .map(|(i, date)| {
            let mut b = bar(date, 100.0, 102.0, 98.0, 99.0);
            b.volume = 10.0; // turnover = 990
            if i == 5 || i == 20 || i == 25 {
                b.close = 101.0; // signal bar (close > open)
            }
            b
        })
        .collect();
    // Bars 6..=25: set bar 25 volume huge so 20-bar average ending at bar 25 is >= 5000,
    // while 20-bar average ending at bar 20 (bars 1..=20) is ~991 < 5000.
    bars[25].volume = 1_000.0; // 19 * 990 + 101 * 1000 = 119_810 / 20 = 5_990.5 >= 5000

    let mut req = request(&["INFY"]);
    req["entry"] = expression(compare("gt", price("close"), price("open")));
    req["exit"] = Value::Null;
    req["rules"] = json!({ "maxHoldingBars": 1, "costPctPerSide": 0.0, "tradeAmount": 100_000 });
    req["filters"] = json!({ "minAverageTurnover": 5_000.0 });
    let admitted_req = admitted(req);

    let out = run(&MadeUp::with(&[("INFY", bars.clone())]), &admitted_req);
    assert_eq!(out.result.entries_under_turnover, 2);
    assert_eq!(out.trades.len(), 1);
    assert_eq!(out.trades[0].signal_date, bars[25].date);
    assert_eq!(out.trades[0].entry_date, bars[26].date);
}
