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
