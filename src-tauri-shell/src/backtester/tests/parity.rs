// "Done when" 5 of the plan: the engine's entry bars are the chart's signal bars. TypeScript
// wrote them down in `src/features/scanner/__tests__/backtesterSignalParity.test.ts`.

use super::*;
use crate::backtester::flags::{flags_for, FlagContext, SignalSource};
use crate::backtester::run::run_symbol;
use crate::native_scanner::ast::{evaluate_expression, EvalBar, ExprV1};
use serde::Deserialize;
use std::sync::atomic::AtomicBool;

const FIXTURE: &str = include_str!(
    "../../../../src/features/scanner/fixtures/backtesterSignalParityFixtures.v1.json"
);

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Fixture {
    version: u32,
    /// Date, and open, high, low and close in hundredths.
    bars: Vec<(u32, u32, u32, u32, u32)>,
    cases: Vec<Case>,
    formulas: Vec<Formula>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Case {
    rule: Value,
    signal_bars: Vec<usize>,
}

/// The numbers the chart draws for a formula.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Formula {
    formula: String,
    expression: Value,
    values: Vec<Option<f64>>,
}

fn fixture() -> (Vec<NativeBar>, Vec<Case>, Vec<Formula>) {
    let fixture: Fixture = serde_json::from_str(FIXTURE).unwrap();
    assert_eq!(fixture.version, 1);
    let price = |hundredths: u32| f64::from(hundredths) / 100.0;
    let bars = fixture
        .bars
        .iter()
        .map(|&(date, open, high, low, close)| {
            bar(date, price(open), price(high), price(low), price(close))
        })
        .collect();
    (bars, fixture.cases, fixture.formulas)
}

fn yes_bars(values: &[Option<bool>]) -> Vec<usize> {
    (0..values.len())
        .filter(|bar| values[*bar] == Some(true))
        .collect()
}

#[test]
fn the_entries_are_on_the_bars_the_chart_marks() {
    let (bars, cases, _) = fixture();
    assert!(cases.len() >= 6 && bars.len() >= 500);
    for case in cases {
        let mut request = request(&["INFY"]);
        request["entry"] = json!({ "kind": "signalRule", "rule": case.rule });
        request["exit"] = Value::Null;
        request["rules"] = json!({ "maxHoldingBars": 1, "costPctPerSide": 0, "tradeAmount": 1 });
        let request = admitted(request);
        let cancel = AtomicBool::new(false);
        let ctx = FlagContext {
            exchange: "NSE",
            symbol: "INFY",
            first_entry_index: 0,
            cancel: &cancel,
        };
        let flags = flags_for(&request.entry, None, &bars, &ctx)
            .unwrap()
            .unwrap();
        assert_eq!(yes_bars(&flags.entry), case.signal_bars, "{}", case.rule);

        // And through a whole run: each trade starts on the bar after one of them, and the
        // others are counted. None is lost.
        let source = MadeUp::with(&[("INFY", bars.clone())]);
        let run = run_symbol(&source, &request, &target("INFY"), &AtomicBool::new(false)).unwrap();
        let figures = run.result.figures.unwrap();
        for trade in &run.trades {
            let signal = bars.partition_point(|bar| bar.date < trade.signal_date);
            assert!(case.signal_bars.contains(&signal));
            assert_eq!(trade.entry_date, bars[signal + 1].date);
        }
        assert_eq!(
            run.trades.len() as u64
                + figures.entries_without_range
                + figures.signals_on_last_bar
                + figures.signals_while_in_position,
            case.signal_bars.len() as u64
        );
    }
}

/// A formula's RSI has all its decimals and the chart's has two. The last case compares with
/// a number at which that makes a difference, so the note on such a run is needed. A signal
/// rule sees the chart's number, as the test above shows.
#[test]
fn a_formula_sees_more_decimals_of_an_rsi_than_the_chart() {
    let (bars, cases, _) = fixture();
    let case = cases.last().unwrap();
    let level = case.rule["seriesB"]["value"].as_f64().unwrap();
    let mut request = request(&["INFY"]);
    request["entry"] = expression(json!({
        "kind": "crossover", "left": indicator("rsi", 14), "right": number(level),
    }));
    let request = admitted(request);
    let cancel = AtomicBool::new(false);
    let ctx = FlagContext {
        exchange: "NSE",
        symbol: "INFY",
        first_entry_index: 0,
        cancel: &cancel,
    };
    let flags = flags_for(&request.entry, None, &bars, &ctx)
        .unwrap()
        .unwrap();
    let formula = yes_bars(&flags.entry);
    assert_ne!(formula, case.signal_bars);
    let close_to = |bar: &usize| formula.iter().any(|other| bar.abs_diff(*other) <= 1);
    let far = case.signal_bars.iter().filter(|bar| !close_to(bar)).count();
    assert!(far <= 1, "{formula:?} and {:?}", case.signal_bars);
}

/// Whether a bar has a yes is decided by the numbers behind it, so those are compared, and not
/// only the answer.
#[test]
fn the_numbers_inside_a_formula_are_the_ones_the_chart_draws() {
    let (bars, _, formulas) = fixture();
    let bars: Vec<EvalBar> = bars
        .iter()
        .map(|bar| EvalBar {
            date: bar.date,
            open: bar.open,
            high: bar.high,
            low: bar.low,
            close: bar.close,
            volume: bar.volume,
        })
        .collect();
    assert!(formulas.len() >= 5);
    for formula in formulas {
        // Read by the validator, as part of a condition a strategy can have.
        let mut request = request(&["INFY"]);
        request["entry"] = expression(compare("gt", formula.expression, number(0.0)));
        let SignalSource::Expression(ExprV1::Binary { left, .. }) = admitted(request).entry else {
            panic!("{} is not a comparison", formula.formula);
        };
        let values = evaluate_expression(&left, &bars).unwrap().numeric();
        assert_eq!(values.len(), formula.values.len());
        for (bar, (ours, theirs)) in values.iter().zip(&formula.values).enumerate() {
            let same = match (ours, theirs) {
                (Some(ours), Some(theirs)) => (ours - theirs).abs() < 1e-9,
                (ours, theirs) => ours == theirs,
            };
            assert!(
                same,
                "{} on bar {bar}: {ours:?} and {theirs:?}",
                formula.formula
            );
        }
    }
}

const INDICATOR_FIXTURE: &str = include_str!(
    "../../../../src/features/scanner/fixtures/backtesterIndicatorParityFixtures.v1.json"
);

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct IndicatorFixture {
    version: u32,
    normal_bars: Vec<(u32, u32, u32, u32, u32)>,
    normal_cases: Vec<IndicatorCase>,
    equal_high_low_bars: Vec<(u32, u32, u32, u32, u32)>,
    equal_high_low_cases: Vec<IndicatorCase>,
    plan_buy_expression: Value,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct IndicatorCase {
    name: String,
    formula: String,
    expression: Value,
    values: Vec<Option<f64>>,
}

fn to_eval_bars(raw: &[(u32, u32, u32, u32, u32)]) -> (Vec<NativeBar>, Vec<EvalBar>) {
    let price = |hundredths: u32| f64::from(hundredths) / 100.0;
    let native: Vec<NativeBar> = raw
        .iter()
        .enumerate()
        .map(|(idx, &(date, open, high, low, close))| {
            let mut b = bar(date, price(open), price(high), price(low), price(close));
            b.volume = 1_000.0 + (idx % 17) as f64 * 250.0;
            b
        })
        .collect();
    let eval: Vec<EvalBar> = native
        .iter()
        .map(|b| EvalBar {
            date: b.date,
            open: b.open,
            high: b.high,
            low: b.low,
            close: b.close,
            volume: b.volume,
        })
        .collect();
    (native, eval)
}

fn close_within_1e9(ours: Option<f64>, theirs: Option<f64>) -> bool {
    match (ours, theirs) {
        (Some(a), Some(b)) => {
            let scale = 1.0_f64.max(a.abs()).max(b.abs());
            (a - b).abs() <= 1e-9 * scale
        }
        (a, b) => a == b,
    }
}

/// Phase B7 "Done when" 1, 2, 3, 4:
/// - Bar-by-bar parity to 1e-9 (relative for |v| > 1) on normal 420 bars and 100 equal-H/L bars,
///   with exact first known bar.
/// - Cut-invariance across 12+ cuts for every function and indicator.
/// - `BUY = close > sma(close, 50) and rsi(close, 14) < 40` runs from text to trades.
/// - Scanner refuses every new function in Rust.
#[test]
fn b7_indicators_and_formulas_match_chart_bar_by_bar_and_across_cuts() {
    let fx: IndicatorFixture = serde_json::from_str(INDICATOR_FIXTURE).unwrap();
    assert_eq!(fx.version, 1);
    assert!(fx.normal_bars.len() >= 400);
    assert!(fx.equal_high_low_bars.len() >= 100);

    let (normal_native, normal_eval) = to_eval_bars(&fx.normal_bars);
    let (_, equal_eval) = to_eval_bars(&fx.equal_high_low_bars);

    let check_suite = |label: &str, bars: &[EvalBar], cases: &[IndicatorCase], check_cuts: bool| {
        for case in cases {
            // 1. Scanner MUST refuse every new extension node.
            let scan_envelope = json!({
                "schemaVersion": 1,
                "requestedRunId": "scanner-must-refuse",
                "universe": { "source": "explicitTargets", "targets": [{ "exchange": "NSE", "symbol": "INFY" }] },
                "evaluation": { "evaluateHistory": false, "priceBasis": "raw" },
                "rules": [{ "id": "r1", "expression": compare("gt", case.expression.clone(), number(0.0)) }],
            });
            assert!(
                crate::native_scanner::ast::parse_native_scan_request_v1(&scan_envelope).is_err(),
                "Scanner must refuse B7 node for {}",
                case.formula
            );

            // 2. Backtester admits and evaluates bar-by-bar.
            let mut req = request(&["INFY"]);
            req["entry"] = expression(compare("gt", case.expression.clone(), number(0.0)));
            let SignalSource::Expression(ExprV1::Binary { left, .. }) = admitted(req).entry else {
                panic!("expected binary comparison for {}", case.formula);
            };
            let got = evaluate_expression(&left, bars).unwrap().numeric();
            assert_eq!(got.len(), case.values.len(), "{label}/{}", case.name);

            let first_got = got.iter().position(Option::is_some);
            let first_exp = case.values.iter().position(Option::is_some);
            assert_eq!(
                first_got, first_exp,
                "{label}/{}: first known bar mismatch",
                case.name
            );

            for (i, (&ours, &theirs)) in got.iter().zip(&case.values).enumerate() {
                assert!(
                    close_within_1e9(ours, theirs),
                    "{label}/{} ({}) bar {i}: rust={ours:?} chart={theirs:?}",
                    case.name,
                    case.formula
                );
            }

            // 3. Cut-invariance on 12+ cuts.
            if check_cuts {
                let cuts: Vec<usize> = (80..bars.len()).step_by(28).collect();
                assert!(cuts.len() >= 12);
                for cut in cuts {
                    let part = evaluate_expression(&left, &bars[..=cut]).unwrap().numeric();
                    assert_eq!(
                        part,
                        got[..=cut],
                        "{label}/{} changed at cut {cut}",
                        case.name
                    );
                }
            }
        }
    };

    check_suite("normal", &normal_eval, &fx.normal_cases, true);
    check_suite("equal_hl", &equal_eval, &fx.equal_high_low_cases, false);

    // Done when #3: `BUY = close > sma(close, 50) and rsi(close, 14) < 40` from text to trades.
    // Build a deterministic uptrend followed by a sharp short pullback so close stays above
    // SMA(50) while RSI(14) dips below 40, then recovers so the trade closes cleanly.
    let pullback_bars: Vec<NativeBar> = (0..95)
        .map(|i| {
            let close = if i < 60 {
                100.0 + (i as f64) * 2.0
            } else if i < 75 {
                218.0 - ((i - 59) as f64) * 1.8
            } else {
                191.0 + ((i - 74) as f64) * 1.5
            };
            bar(
                normal_native[i].date,
                close - 0.5,
                close + 1.0,
                close - 1.0,
                close,
            )
        })
        .collect();
    let mut buy_req = request(&["INFY"]);
    buy_req["entry"] = expression(fx.plan_buy_expression);
    buy_req["exit"] = Value::Null;
    buy_req["rules"] =
        json!({ "maxHoldingBars": 10, "costPctPerSide": 0.1, "tradeAmount": 100_000 });
    let buy_admitted = admitted(buy_req);
    let out = run_symbol(
        &MadeUp::with(&[("INFY", pullback_bars)]),
        &buy_admitted,
        &target("INFY"),
        &AtomicBool::new(false),
    )
    .unwrap();
    assert_eq!(
        out.result.status,
        crate::backtester::contract::SymbolStatusV1::Tested
    );
    assert!(
        !out.trades.is_empty(),
        "BUY = close > sma(close, 50) and rsi(close, 14) < 40 must produce trades"
    );
}

#[test]
fn v6_intraday_vwap_resets_per_trading_day_and_handles_zero_volume() {
    let bars = vec![
        EvalBar {
            date: 20260101,
            open: 100.0,
            high: 102.0,
            low: 98.0,
            close: 100.0,
            volume: 0.0, // cumulative vol 0 -> None
        },
        EvalBar {
            date: 20260101,
            open: 100.0,
            high: 103.0,
            low: 97.0,
            close: 100.0,
            volume: 100.0, // tp = 100 -> vwap 100
        },
        EvalBar {
            date: 20260101,
            open: 102.0,
            high: 108.0,
            low: 104.0,
            close: 106.0,
            volume: 100.0, // tp = 106 -> vwap 103
        },
        EvalBar {
            date: 20260102,
            open: 200.0,
            high: 203.0,
            low: 197.0,
            close: 200.0,
            volume: 50.0, // new trading day -> MUST reset to 200!
        },
    ];
    let expr = json!({ "kind": "chartIndicator", "name": "vwap" });
    let mut req = request(&["INFY"]);
    req["entry"] = expression(compare("gt", expr, number(0.0)));
    let SignalSource::Expression(ExprV1::Binary { left, .. }) = admitted(req).entry else {
        panic!("expected binary expression");
    };
    let got = evaluate_expression(&left, &bars).unwrap().numeric();
    assert_eq!(got, vec![None, Some(100.0), Some(103.0), Some(200.0)]);
}
