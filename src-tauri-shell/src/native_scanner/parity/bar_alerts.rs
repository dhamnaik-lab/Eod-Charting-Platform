//! WP-05 Phase 5B: Rust parity verification against the TypeScript-generated bar-alert fixture.

use super::super::{
    bar_alerts::{evaluate_target, BarAlertBatch, BarAlertHitV1, BarAlertRule, EVALUATOR_VERSION},
    reader::{parse_scan_date, NativeBar},
    scan::ScanTarget,
};
use serde::Deserialize;

const BAR_ALERT_FIXTURE_JSON: &str =
    include_str!("../../../../src/features/scanner/fixtures/nativeBarAlertParityFixtures.v1.json");

#[derive(Debug, Deserialize)]
struct FixtureBar {
    date: String,
    open: f64,
    high: f64,
    low: f64,
    close: f64,
    volume: f64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BarAlertFixtureCase {
    id: String,
    exchange: String,
    symbol: String,
    lookback_bars: Option<usize>,
    bars: Vec<FixtureBar>,
    rules: Vec<BarAlertRule>,
    expected_hits: Vec<BarAlertHitV1>,
}

#[derive(Debug, Deserialize)]
struct BarAlertFixtureBundle {
    version: u32,
    cases: Vec<BarAlertFixtureCase>,
}

#[test]
fn wp05_bar_alerts_match_typescript_parity_fixture() {
    let bundle: BarAlertFixtureBundle =
        serde_json::from_str(BAR_ALERT_FIXTURE_JSON).expect("bar alert parity fixture must parse");
    assert_eq!(bundle.version, 1);
    assert!(!bundle.cases.is_empty());

    for case in bundle.cases {
        let target = ScanTarget {
            exchange: case.exchange.clone(),
            symbol: case.symbol.clone(),
        };
        let bars: Vec<NativeBar> = case
            .bars
            .iter()
            .map(|b| NativeBar {
                date: parse_scan_date(&b.date).expect("valid fixture date"),
                open: b.open,
                high: b.high,
                low: b.low,
                close: b.close,
                prev_close: None,
                volume: b.volume,
                open_interest: 0.0,
            })
            .collect();
        let batch = BarAlertBatch {
            evaluator_version: EVALUATOR_VERSION,
            rules: case.rules,
        };
        let actual = evaluate_target(&target, &bars, &batch, case.lookback_bars);
        assert_eq!(
            actual.len(),
            case.expected_hits.len(),
            "case `{}` hit count mismatch: actual={actual:?}, expected={:?}",
            case.id,
            case.expected_hits
        );
        for (got, exp) in actual.iter().zip(&case.expected_hits) {
            assert_eq!(got.rule_id, exp.rule_id, "case `{}` rule_id", case.id);
            assert_eq!(got.exchange, exp.exchange, "case `{}` exchange", case.id);
            assert_eq!(got.symbol, exp.symbol, "case `{}` symbol", case.id);
            assert_eq!(got.date, exp.date, "case `{}` date", case.id);
            let diff = (got.trigger_value - exp.trigger_value).abs();
            assert!(
                diff <= 1e-9,
                "case `{}` rule `{}` trigger_value mismatch: got {}, expected {} (diff={diff})",
                case.id,
                got.rule_id,
                got.trigger_value,
                exp.trigger_value
            );
        }
    }
}
