// One symbol, on made-up bars.

use super::*;
use crate::backtester::contract::{
    ExitReasonV1, SymbolStatusV1, TradeV1, ADJUSTED_PRICE_LABEL, BUILT_PRICE_LABEL,
    TOO_FEW_TO_JUDGE,
};
use crate::backtester::flags::{flags_for, FlagContext, Flags};
use crate::backtester::run::{run_symbol, SymbolRun};
use crate::native_scanner::ast::{parse_native_scan_request_v1, PriceBasisV1};
use crate::native_scanner::scan::{execute_scan, ScanDataSource, ScanExecutionOptions, ScanTarget};
use std::sync::atomic::AtomicBool;

fn run(source: &MadeUp, request: &AdmittedRequest) -> SymbolRun {
    run_symbol(source, request, &target("INFY"), &AtomicBool::new(false)).unwrap()
}

fn eval_flags(
    entry: &crate::backtester::flags::SignalSource,
    exit: Option<&crate::backtester::flags::SignalSource>,
    bars: &[NativeBar],
    first_entry_index: usize,
) -> Flags {
    let cancel = AtomicBool::new(false);
    let ctx = FlagContext {
        exchange: "NSE",
        symbol: "INFY",
        first_entry_index,
        cancel: &cancel,
    };
    flags_for(entry, exit, bars, &ctx).unwrap().unwrap()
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
            let flags = eval_flags(&request.entry, request.exit.as_ref(), &bars, 0);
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

                let part = eval_flags(&request.entry, request.exit.as_ref(), &bars[..=cut], 0);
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
    let flags = eval_flags(&request.entry, request.exit.as_ref(), &bars, 0);
    // The averages from the second bar on: 11, 12.5, 11, 9, 11.5 and 14.5.
    let (yes, no) = (Some(true), Some(false));
    assert_eq!(flags.exit, [None, yes, yes, no, no, yes, yes]);
    assert_eq!(flags.entry, [None, yes, no, no, no, yes, no]);
    let without_exit = eval_flags(&request.entry, None, &bars, 0);
    assert_eq!(without_exit.exit, [no; 7]);
}

#[test]
fn a_signal_rule_is_not_known_before_its_averages_are() {
    let request = admitted(request(&["INFY"]));
    let flags = eval_flags(&request.entry, request.exit.as_ref(), &walk(60, 3), 0);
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
fn a_symbol_with_more_than_20000_bars_is_marked_as_cut() {
    let request = admitted(request(&["INFY"]));
    let bars = walk(20_001, 9);
    let cut = |bars: &[NativeBar]| {
        let run = run(&MadeUp::with(&[("INFY", bars.to_vec())]), &request);
        (run.result.cut, run.result.test_bars, run.result.first_date)
    };
    assert_eq!(cut(&bars[1..]), (false, 20_000, Some(bars[1].date)));
    assert_eq!(cut(&bars), (true, 20_000, Some(bars[1].date)));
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

/// Series engineered to trigger a chart pattern (`chart_v_bottom`), a gap pattern
/// (`chart_breakaway_gap`), and a candlestick pattern (`candle_marubozu_white_bullish`).
fn pattern_test_series() -> Vec<NativeBar> {
    let days = dates(260);
    let mut bars: Vec<NativeBar> = Vec::with_capacity(260);
    for (i, &date) in days.iter().enumerate() {
        let mut b = bar(date, 100.0, 101.0, 99.0, 100.0);
        b.volume = 1_000.0;
        // Inject two breakaway gaps (bars 45 and 170) out of quiet 25-bar bases.
        if i == 45 || i == 170 {
            b = bar(date, 110.0, 113.0, 109.0, 112.0);
            b.volume = 4_000.0;
        } else if (46..=55).contains(&i) || (171..=180).contains(&i) {
            // Stay near 112 so the next wave builds cleanly.
            b = bar(date, 111.0, 113.0, 110.0, 112.0);
        } else if (70..=84).contains(&i) {
            // Sharp drop for a V-bottom (112 down to 70).
            let step = (i - 70) as f64;
            let p = 112.0 - step * 3.0;
            b = bar(date, p + 1.0, p + 2.0, p - 1.0, p);
            b.volume = 2_000.0;
        } else if (85..=96).contains(&i) {
            // Sharp V-recovery (70 back up to 118) + consecutive white marubozu candles.
            let step = (i - 84) as f64;
            let p = 70.0 + step * 4.0;
            b = bar(date, p - 3.5, p + 0.05, p - 3.55, p);
            b.volume = 3_500.0;
        } else if (195..=209).contains(&i) {
            let step = (i - 195) as f64;
            let p = 112.0 - step * 3.0;
            b = bar(date, p + 1.0, p + 2.0, p - 1.0, p);
            b.volume = 2_000.0;
        } else if (210..=221).contains(&i) {
            let step = (i - 209) as f64;
            let p = 70.0 + step * 4.0;
            b = bar(date, p - 3.5, p + 0.05, p - 3.55, p);
            b.volume = 3_500.0;
        }
        bars.push(b);
    }
    bars
}

struct SliceScanSource {
    bars: Vec<NativeBar>,
}

impl ScanDataSource for SliceScanSource {
    fn database_identity(&self) -> &str {
        "slice-scan#1"
    }

    fn load_bars(
        &self,
        _target: &ScanTarget,
        as_of_date: Option<&str>,
        window: usize,
        _price_basis: PriceBasisV1,
        _include_dividend_adjustments: bool,
        _include_rights_adjustments: bool,
    ) -> Result<Vec<NativeBar>, String> {
        let end = match as_of_date {
            Some(iso) => {
                let packed: u32 = iso.replace('-', "").parse().unwrap();
                self.bars.partition_point(|bar| bar.date <= packed)
            }
            None => self.bars.len(),
        };
        Ok(self.bars[end.saturating_sub(window)..end].to_vec())
    }
}

/// Phase B4 "Done when" 1 & 2:
/// - Entry bars do not change across 12+ cuts for a chart pattern, a gap, and a candlestick.
/// - Entry bars equal the first bars of the Scanner's grouped history where direction is bullish.
#[test]
fn pattern_entries_are_cut_invariant_and_match_scanner_grouped_history() {
    let bars = pattern_test_series();
    let scan_source = SliceScanSource { bars: bars.clone() };
    let bt_source = MadeUp::with(&[("INFY", bars.clone())]);

    for pattern_id in [
        "chart_v_bottom",
        "chart_breakaway_gap",
        "candle_marubozu_white_bullish",
    ] {
        let mut req_val = request(&["INFY"]);
        req_val["entry"] = json!({ "kind": "pattern", "id": pattern_id });
        req_val["exit"] = Value::Null;
        req_val["rules"] =
            json!({ "maxHoldingBars": 5, "costPctPerSide": 0.1, "tradeAmount": 100_000 });
        let req = admitted(req_val);

        let full_flags = eval_flags(&req.entry, None, &bars, 0);
        let entry_dates: Vec<String> = full_flags
            .entry
            .iter()
            .enumerate()
            .filter(|(_, flag)| **flag == Some(true))
            .map(|(i, _)| {
                let d = bars[i].date;
                format!("{:04}-{:02}-{:02}", d / 10_000, d / 100 % 100, d % 100)
            })
            .collect();
        assert!(
            !entry_dates.is_empty(),
            "{pattern_id} must produce at least one bullish entry on pattern_test_series"
        );

        // Compare against Scanner's execute_scan(evaluateHistory: true) bullish grouped first dates.
        let scan_req = parse_native_scan_request_v1(&json!({
            "schemaVersion": 1,
            "requestedRunId": format!("parity-{pattern_id}"),
            "universe": { "source": "explicitTargets", "targets": [{ "exchange": "NSE", "symbol": "INFY" }] },
            "evaluation": { "evaluateHistory": true, "priceBasis": "adjusted" },
            "rules": [{ "id": pattern_id, "expression": { "kind": "pattern", "id": pattern_id } }]
        }))
        .unwrap();
        let report = execute_scan(
            &scan_source,
            &scan_req,
            &[target("INFY")],
            &AtomicBool::new(false),
            ScanExecutionOptions {
                worker_count: 1,
                ..ScanExecutionOptions::default()
            },
            |_| {},
        );
        let mut scanner_bullish_first_dates: Vec<String> = report
            .matches
            .iter()
            .filter(|m| m.direction.as_deref() == Some("bullish"))
            .map(|m| {
                m.history
                    .as_ref()
                    .map(|h| h.first_matched_date.clone())
                    .unwrap_or_else(|| m.date.clone())
            })
            .collect();
        scanner_bullish_first_dates.sort();
        assert_eq!(
            entry_dates, scanner_bullish_first_dates,
            "{pattern_id} entry bars must equal Scanner bullish grouped first dates"
        );

        // Cut invariance across 12+ cuts.
        let full_run = run(&bt_source, &req);
        let cuts: Vec<usize> = (35..bars.len()).step_by(18).collect();
        assert!(cuts.len() >= 12);
        for cut in cuts {
            let part = eval_flags(&req.entry, None, &bars[..=cut], 0);
            assert_eq!(
                part.entry,
                full_flags.entry[..=cut],
                "{pattern_id} flags changed at cut {cut}"
            );
            let until = bars[cut].date;
            let shorter = run(
                &bt_source,
                &AdmittedRequest {
                    to_date: Some(until),
                    ..req.clone()
                },
            );
            let closed = |r: &SymbolRun| -> Vec<TradeV1> {
                r.trades
                    .iter()
                    .copied()
                    .filter(|t| t.return_pct.is_some() && t.exit_date <= until)
                    .collect()
            };
            assert_eq!(
                closed(&shorter),
                closed(&full_run),
                "{pattern_id} closed trades changed at cut {cut}"
            );
        }
    }
}

/// Phase B4 "Done when" 3: a start date in the middle of a consecutive run of pattern matches
/// produces NO entry on that date (only one bar before `first_entry_index` is needed to see it).
#[test]
fn start_date_in_middle_of_pattern_run_gives_no_entry_on_that_date() {
    let days = dates(60);
    let mut bars: Vec<NativeBar> = days
        .into_iter()
        .map(|date| bar(date, 100.0, 101.0, 99.0, 100.0))
        .collect();
    // Three consecutive large white marubozu candles at indices 40, 41, 42.
    for i in 40..=42 {
        let base = 100.0 + (i - 40) as f64 * 10.0;
        bars[i] = bar(bars[i].date, base, base + 9.0, base, base + 9.0);
    }

    let mut req_val = request(&["INFY"]);
    req_val["entry"] = json!({ "kind": "pattern", "id": "candle_marubozu_white_bullish" });
    req_val["exit"] = Value::Null;
    req_val["rules"] =
        json!({ "maxHoldingBars": 1, "costPctPerSide": 0.0, "tradeAmount": 100_000 });
    let base_req = admitted(req_val);
    let source = MadeUp::with(&[("INFY", bars.clone())]);

    // Full flags show the run starts on bar 40, not 41 or 42.
    let full = eval_flags(&base_req.entry, None, &bars, 0);
    assert_eq!(full.entry[40], Some(true));
    assert_eq!(full.entry[41], Some(false));
    assert_eq!(full.entry[42], Some(false));

    // Starting on bar 41 (middle of the run) must produce NO entry on bar 41 or 42.
    let mid_flags = eval_flags(&base_req.entry, None, &bars, 41);
    assert_eq!(mid_flags.entry[41], Some(false));
    assert_eq!(mid_flags.entry[42], Some(false));
    let mid_run = run(
        &source,
        &AdmittedRequest {
            from_date: Some(bars[41].date),
            ..base_req.clone()
        },
    );
    assert!(mid_run.trades.is_empty(), "{:?}", mid_run.trades);

    // Starting on bar 40 (start of the run) enters cleanly at bar 41 open.
    let start_run = run(
        &source,
        &AdmittedRequest {
            from_date: Some(bars[40].date),
            ..base_req
        },
    );
    assert_eq!(start_run.trades.len(), 1);
    assert_eq!(start_run.trades[0].signal_date, bars[40].date);
    assert_eq!(start_run.trades[0].entry_date, bars[41].date);
}

/// Phase B8 "Done when" 2: stopped-trading conversion on both sides of the 90-day boundary,
/// with an end date in the past, and cut-test behaviour.
#[test]
fn stopped_trading_uses_ninety_calendar_day_limit_and_caps_at_to_date() {
    use crate::backtester::admission::calendar_date;
    use crate::backtester::simulator::gain_between;
    use chrono::Days;

    // 40 rising bars: entry triggers early and stays open at the end (no exit/stop/target/max_bars).
    let days = dates(40);
    let bars: Vec<NativeBar> = days
        .iter()
        .enumerate()
        .map(|(i, &date)| {
            let p = 100.0 + i as f64;
            bar(date, p, p + 2.0, p - 1.0, p + 1.0)
        })
        .collect();
    let last_date = bars.last().unwrap().date;
    let last_naive = calendar_date(last_date).unwrap();
    let plus_days = |n: u64| -> u32 {
        let d = last_naive.checked_add_days(Days::new(n)).unwrap();
        d.format("%Y%m%d").to_string().parse().unwrap()
    };

    let mut req_val = request(&["INFY"]);
    req_val["entry"] = expression(compare("gt", price("close"), number(105.0)));
    req_val["exit"] = Value::Null;
    req_val["rules"] = json!({ "costPctPerSide": 0.1, "tradeAmount": 100_000.0 });
    let base_req = admitted(req_val);

    // 90 calendar days after last bar: still considered trading -> stays OpenAtEnd.
    let mut source_90 = MadeUp::with(&[("INFY", bars.clone())]);
    source_90.exchange_last = Some(plus_days(90));
    let at_90 = run(&source_90, &base_req);
    assert!(!at_90.result.stopped_trading);
    assert_eq!(at_90.trades.len(), 1);
    assert_eq!(at_90.trades[0].reason, ExitReasonV1::OpenAtEnd);
    assert_eq!(at_90.trades[0].return_pct, None);
    assert_eq!(at_90.result.figures.as_ref().unwrap().closed_trades, 0);
    assert_eq!(at_90.result.figures.as_ref().unwrap().open_at_end, 1);
    assert_eq!(at_90.stopped_trading_trades, 0);

    // 91 calendar days after last bar: stopped trading -> converts to StoppedTrading and counts.
    let mut source_91 = MadeUp::with(&[("INFY", bars.clone())]);
    source_91.exchange_last = Some(plus_days(91));
    let at_91 = run(&source_91, &base_req);
    let expected_gain = gain_between(
        at_91.trades[0].entry_price,
        bars.last().unwrap().close,
        &base_req.rules,
    );
    assert!(at_91.result.stopped_trading);
    assert_eq!(at_91.trades.len(), 1);
    assert_eq!(at_91.trades[0].reason, ExitReasonV1::StoppedTrading);
    assert_eq!(at_91.trades[0].return_pct, Some(expected_gain.return_pct));
    assert_eq!(at_91.trades[0].profit, Some(expected_gain.profit));
    assert_eq!(at_91.result.figures.as_ref().unwrap().closed_trades, 1);
    assert_eq!(at_91.result.figures.as_ref().unwrap().open_at_end, 0);
    assert_eq!(at_91.stopped_trading_trades, 1);
    assert!((at_91.stopped_trading_profit - expected_gain.profit).abs() < 1e-9);

    // End date in the past: exchange has data 200 days later, but `to_date` is only 60 days after
    // last bar -> capped at `to_date`, so NOT stopped yet!
    let mut source_200 = MadeUp::with(&[("INFY", bars.clone())]);
    source_200.exchange_last = Some(plus_days(200));
    let past_60 = run(
        &source_200,
        &AdmittedRequest {
            to_date: Some(plus_days(60)),
            ..base_req.clone()
        },
    );
    assert!(!past_60.result.stopped_trading);
    assert_eq!(past_60.trades[0].reason, ExitReasonV1::OpenAtEnd);

    // End date in the past, 91 days after last bar -> stopped!
    let past_91 = run(
        &source_200,
        &AdmittedRequest {
            to_date: Some(plus_days(91)),
            ..base_req
        },
    );
    assert!(past_91.result.stopped_trading);
    assert_eq!(past_91.trades[0].reason, ExitReasonV1::StoppedTrading);
}

/// Phase B8 "Done when" 3: a symbol of 7,900 bars is read whole in pages, its trades in the
/// latest part match a single-pass whole read, raw prices cover early trades too, and an overlap
/// mismatch between pages refuses the symbol.
#[test]
fn full_history_reads_7900_bars_in_pages_and_refuses_overlap_mismatch() {
    use crate::backtester::simulator::{simulate, SimBar, SimFlags};

    let bars = walk(7_900, 17);
    let req = admitted(request(&["INFY"]));
    let source = MadeUp::with(&[("INFY", bars.clone())]);
    let paged = run(&source, &req);

    assert_eq!(paged.result.status, SymbolStatusV1::Tested);
    assert!(!paged.result.cut);
    assert_eq!(paged.result.test_bars, 7_900);
    assert_eq!(paged.result.first_date, Some(bars[0].date));
    assert_eq!(paged.result.last_date, Some(bars[7_899].date));
    assert!(paged.trades.len() > 50);
    // Raw prices were also paged across > 5,000 bars so early trades carry raw prices.
    assert!(paged.trades[0].entry_date < bars[2_900].date);
    assert!(paged.trades[0].entry_raw_price.is_some());
    assert!(paged.trades[0].exit_raw_price.is_some());

    // Hand-made whole read: evaluate flags and simulate directly on all 7,900 bars.
    let flags = eval_flags(&req.entry, req.exit.as_ref(), &bars, 0);
    let sim_bars: Vec<SimBar> = bars
        .iter()
        .map(|b| SimBar {
            date: b.date,
            open: b.open,
            high: b.high,
            low: b.low,
            close: b.close,
        })
        .collect();
    let direct = simulate(
        &sim_bars,
        SimFlags {
            entry: &flags.entry,
            exit: &flags.exit,
            short_entry: None,
            short_exit: None,
            atr: None,
        },
        &req.rules,
        0,
    );
    let cutoff = bars[3_000].date;
    let paged_latest: Vec<(u32, u32, f64, f64)> = paged
        .trades
        .iter()
        .filter(|t| t.entry_date >= cutoff)
        .map(|t| (t.entry_date, t.exit_date, t.entry_price, t.exit_price))
        .collect();
    let direct_latest: Vec<(u32, u32, f64, f64)> = direct
        .trades
        .iter()
        .filter(|t| sim_bars[t.entry_bar].date >= cutoff)
        .map(|t| {
            (
                sim_bars[t.entry_bar].date,
                sim_bars[t.exit_bar].date,
                t.entry_price,
                t.exit_price,
            )
        })
        .collect();
    assert!(!paged_latest.is_empty());
    assert_eq!(paged_latest, direct_latest);

    // Changing the shared overlap bar between page 1 and page 2 refuses the symbol.
    let mut tampered = MadeUp::with(&[("INFY", bars)]);
    tampered.tamper_page_overlap = true;
    let refused = run(&tampered, &req);
    assert_eq!(refused.result.status, SymbolStatusV1::Refused);
    assert!(
        refused
            .result
            .message
            .as_deref()
            .unwrap_or("")
            .contains("overlap"),
        "{:?}",
        refused.result.message
    );
}

/// Phase B9 "Done when" 1, 2, 3: hand-checked dividend cash calculation, same-day dividends,
/// entry-date excluded / exit-date included, split ratio (`adjusted_close / raw_close`), missing
/// raw bar & missing amount counted not added, built bars unaffected, and option-off parity.
#[test]
fn b9_dividends_by_hand_boundaries_missing_data_and_option_off_parity() {
    use crate::backtester::contract::ADJUSTED_WITH_DIVIDENDS_PRICE_LABEL;

    // 25 flat bars at adjusted price 100.0 (MadeUp raw prices are 2x adjusted = 200.0, simulating
    // a 1-to-2 split between the dividends and today!).
    // Trigger entry signals on bar 1 (enters bar 2, exits bar 7 via maxHoldingBars=5 -> exit bar 7 open)
    // and bar 9 (enters bar 10, exits bar 15 open).
    let days = dates(25);
    let mut bars: Vec<NativeBar> = days
        .iter()
        .map(|&d| bar(d, 100.0, 102.0, 98.0, 100.0))
        .collect();
    bars[1].close = 105.0; // signal 1 -> enters bar 2 open (100), held 5 bars (2,3,4,5,6) -> exits bar 7 open (100)
    bars[1].high = 106.0;
    bars[9].close = 105.0; // signal 2 -> enters bar 10 open (100), held 5 bars (10..14) -> exits bar 15 open (100)
    bars[9].high = 106.0;

    let mut base_req_val = request(&["INFY"]);
    base_req_val["entry"] = expression(compare("gt", price("close"), number(103.0)));
    base_req_val["exit"] = Value::Null;
    base_req_val["rules"] = json!({
        "maxHoldingBars": 5,
        "costPctPerSide": 0.1,
        "tradeAmount": 100_000.0
    });
    let off_req = admitted(base_req_val.clone());

    let mut on_req_val = base_req_val;
    on_req_val["rules"]["includeDividends"] = json!(true);
    let on_req = admitted(on_req_val);

    let mut source = MadeUp::with(&[("INFY", bars.clone())]);
    source.dividend_facts.insert(
        "INFY".to_string(),
        vec![
            // Trade 1 (entry bar 2, exit bar 7):
            // - on entry date (bar 2): NOT received!
            DividendFact {
                date: bars[2].date,
                cash_amount: Some(40.0),
            },
            // - on bar 4: 1 dividend of raw ₹10 -> adjusted_cash = 10 * 100 / 200 = 5.0
            DividendFact {
                date: bars[4].date,
                cash_amount: Some(10.0),
            },
            // Trade 2 (entry bar 10, exit bar 15):
            // - on bar 12: two same-day dividends (raw ₹6 + ₹4 = ₹10 -> adjusted 5.0)
            DividendFact {
                date: bars[12].date,
                cash_amount: Some(6.0),
            },
            DividendFact {
                date: bars[12].date,
                cash_amount: Some(4.0),
            },
            // - on exit date (bar 15): RECEIVED! raw ₹8 -> adjusted 4.0
            DividendFact {
                date: bars[15].date,
                cash_amount: Some(8.0),
            },
        ],
    );

    // Done when #3: with option off, price-only return and labels are unchanged, dividend_cash is None.
    let off = run(&source, &off_req);
    assert_eq!(off.result.price_label, ADJUSTED_PRICE_LABEL);
    assert_eq!(off.result.dividends_unpriced, 0);
    assert_eq!(off.trades.len(), 2);
    assert!(off.trades.iter().all(|t| t.dividend_cash.is_none()));
    assert!(off.trades.iter().all(|t| t.dividend_during_trade));
    let off_no_divs = run(&MadeUp::with(&[("INFY", bars.clone())]), &off_req);
    assert_eq!(off.result.figures, off_no_divs.result.figures);
    assert_eq!(off.result.buy_and_hold, off_no_divs.result.buy_and_hold);

    // Done when #1: with option on, hand-checked returns match to 1e-12.
    let on = run(&source, &on_req);
    assert_eq!(on.result.price_label, ADJUSTED_WITH_DIVIDENDS_PRICE_LABEL);
    assert_eq!(on.result.dividends_unpriced, 0);
    assert_eq!(on.trades.len(), 2);

    let buy = 100.0 * 1.001;
    let sell = 100.0 * 0.999;
    // Trade 1: entry bar 2 excluded, only bar 4 (adjusted 5.0) included.
    let expected_r1 = ((sell + 5.0) / buy - 1.0) * 100.0;
    assert_eq!(on.trades[0].dividend_cash, Some(5.0));
    assert!((on.trades[0].return_pct.unwrap() - expected_r1).abs() < 1e-12);
    assert!((on.trades[0].profit.unwrap() - 100_000.0 * expected_r1 / 100.0).abs() < 1e-9);

    // Trade 2: bar 12 (3.0 + 2.0 = 5.0) + exit date bar 15 (4.0) = 9.0 adjusted cash!
    let expected_r2 = ((sell + 9.0) / buy - 1.0) * 100.0;
    assert_eq!(on.trades[1].dividend_cash, Some(9.0));
    assert!((on.trades[1].return_pct.unwrap() - expected_r2).abs() < 1e-12);

    // Buy & Hold (enters bar 1 open = 100, ends bar 24 close = 100): receives ALL 5 dividends
    // (dates 2, 4, 12, 12, 15 all satisfy bar[1].date < date <= bar[24].date -> 20+5+3+2+4 = 34.0)!
    let bh = on.result.buy_and_hold.unwrap();
    let expected_bh = ((sell + 34.0) / buy - 1.0) * 100.0;
    assert!((bh.return_pct - expected_bh).abs() < 1e-12);

    // Done when #2a: missing cash amount is counted, not added, trade keeps mark.
    let mut missing_amt = MadeUp::with(&[("INFY", bars.clone())]);
    missing_amt.dividend_facts.insert(
        "INFY".to_string(),
        vec![DividendFact {
            date: bars[4].date,
            cash_amount: None,
        }],
    );
    let res_missing_amt = run(&missing_amt, &on_req);
    assert_eq!(res_missing_amt.result.dividends_unpriced, 1);
    assert!(res_missing_amt.trades[0].dividend_during_trade);
    assert_eq!(res_missing_amt.trades[0].dividend_cash, None);
    assert_eq!(
        res_missing_amt.trades[0].return_pct,
        off.trades[0].return_pct
    );

    // Done when #2b: missing raw bars are counted, not added, trade keeps mark.
    let mut missing_raw = source.clone();
    missing_raw.without_raw = true;
    let res_missing_raw = run(&missing_raw, &on_req);
    // Trade 1 has 1 dividend (bar 4), Trade 2 has 3 entries (bar 12 x2 + bar 15) -> 4 unpriced!
    assert_eq!(res_missing_raw.result.dividends_unpriced, 4);
    assert!(res_missing_raw.trades[0].dividend_during_trade);
    assert_eq!(res_missing_raw.trades[0].dividend_cash, None);
    assert_eq!(
        res_missing_raw.trades[0].return_pct,
        off.trades[0].return_pct
    );

    // Built bars: dividends are never added and price label stays BUILT_PRICE_LABEL.
    let mut built_src = source;
    built_src.built.push("INFY".to_string());
    let res_built = run(&built_src, &on_req);
    assert_eq!(res_built.result.price_label, BUILT_PRICE_LABEL);
    assert!(res_built.trades.iter().all(|t| t.dividend_cash.is_none()));
    assert_eq!(res_built.result.figures, off.result.figures);
}

#[test]
fn v3_daily_dynamic_stops_are_12_cut_invariant() {
    let bars = walk(420, 31);
    let mut req_val = request(&["INFY"]);
    req_val["rules"]["stopLossPct"] = json!(6.0);
    req_val["rules"]["trailingStopPct"] = json!(4.0);
    req_val["rules"]["atrPeriod"] = json!(14);
    req_val["rules"]["atrStopMult"] = json!(2.0);
    req_val["rules"]["atrTargetMult"] = json!(3.5);
    req_val["rules"]["atrTrailingMult"] = json!(2.5);
    req_val["rules"]["breakevenTriggerPct"] = json!(3.0);
    req_val["rules"]["breakevenOffsetPct"] = json!(0.2);
    let req = admitted(req_val);
    let full = run(&MadeUp::with(&[("INFY", bars.clone())]), &req);
    assert_eq!(full.result.status, SymbolStatusV1::Tested);
    assert!(!full.trades.is_empty());
    for cut in (60..=390).step_by(30) {
        let short = run(&MadeUp::with(&[("INFY", bars[..cut].to_vec())]), &req);
        let cut_date = bars[cut - 1].date;
        let expected: Vec<_> = full
            .trades
            .iter()
            .filter(|t| t.return_pct.is_some() && t.exit_date <= cut_date)
            .collect();
        let got: Vec<_> = short
            .trades
            .iter()
            .filter(|t| t.return_pct.is_some())
            .collect();
        assert_eq!(got, expected, "daily V3 cut {cut}");
    }
}

#[test]
fn ict_smt_div_daily_executes_on_divergence_and_skips_missing_peer_date() {
    use crate::backtester::job::{run_symbols, RunLimits, MAX_KEPT_TRADES};

    // Bullish SMT at confirmIndex=7 (swings at 2 and 6): primary makes LL, peer makes HL.
    let d = dates(12);
    let prim_rows = [
        (200.0, 201.0, 198.0, 199.0),
        (199.0, 200.0, 195.0, 196.0),
        (196.0, 197.0, 190.0, 192.0), // low #1 = 190
        (192.0, 198.0, 191.0, 197.0), // confirm #1
        (197.0, 200.0, 196.0, 199.0),
        (199.0, 199.0, 193.0, 194.0),
        (194.0, 195.0, 185.0, 188.0), // low #2 = 185 (LL)
        (188.0, 192.0, 187.0, 191.0), // confirm #2 -> SMT+ fires here
        (191.0, 196.0, 190.0, 195.0),
        (195.0, 205.0, 194.0, 204.0),
        (204.0, 206.0, 202.0, 205.0),
        (205.0, 207.0, 203.0, 206.0),
    ];
    let peer_rows = [
        (100.0, 101.0, 98.0, 99.0),
        (99.0, 100.0, 95.0, 96.0),
        (96.0, 97.0, 88.0, 92.0), // peer low #1 = 88
        (92.0, 98.0, 91.0, 97.0),
        (97.0, 100.0, 96.0, 99.0),
        (99.0, 99.0, 94.0, 95.0),
        (95.0, 96.0, 90.0, 93.0), // peer low #2 = 90 (HL -> bullish SMT!)
        (93.0, 97.0, 92.0, 96.0),
        (96.0, 99.0, 95.0, 98.0),
        (98.0, 103.0, 97.0, 102.0),
        (102.0, 104.0, 100.0, 103.0),
        (103.0, 105.0, 101.0, 104.0),
    ];
    let prim_bars: Vec<NativeBar> = prim_rows
        .iter()
        .zip(&d)
        .map(|(&(o, h, l, c), &date)| bar(date, o, h, l, c))
        .collect();
    let peer_bars: Vec<NativeBar> = peer_rows
        .iter()
        .zip(&d)
        .map(|(&(o, h, l, c), &date)| bar(date, o, h, l, c))
        .collect();

    let mut req_val = request(&["INFY"]);
    req_val["entry"] = expression(compare(
        "eq",
        json!({ "kind": "chartIndicator", "name": "ict_smt_div", "leftLen": 2, "rightLen": 1 }),
        number(1.0),
    ));
    req_val["exit"] = json!(null);
    req_val["secondarySymbol"] = json!({ "exchange": "NSE", "symbol": "BANKNIFTY" });
    req_val["rules"] = json!({ "targetPct": 2.0, "costPctPerSide": 0.1, "tradeAmount": 100_000.0 });
    let req = admitted(req_val);
    let limits = RunLimits {
        workers: 1,
        kept_trades: MAX_KEPT_TRADES,
    };

    let full_src = MadeUp::with(&[
        ("INFY", prim_bars.clone()),
        ("BANKNIFTY", peer_bars.clone()),
    ]);
    let (complete_full, _) = run_symbols(&full_src, &req, limits, &AtomicBool::new(false), |_| {});
    assert_eq!(complete_full.symbols.tested, 1);
    assert_eq!(complete_full.figures.closed_trades, 1);

    // Drop peer bar on confirm date (index 7): zero forward-fill => 0 trades.
    let gapped_peer: Vec<NativeBar> = peer_bars
        .into_iter()
        .enumerate()
        .filter(|(i, _)| *i != 7)
        .map(|(_, b)| b)
        .collect();
    let gap_src = MadeUp::with(&[("INFY", prim_bars), ("BANKNIFTY", gapped_peer)]);
    let (complete_gap, _) = run_symbols(&gap_src, &req, limits, &AtomicBool::new(false), |_| {});
    assert_eq!(complete_gap.symbols.tested, 1);
    assert_eq!(complete_gap.figures.closed_trades, 0);
    assert_eq!(complete_gap.figures.open_at_end, 0);
}
