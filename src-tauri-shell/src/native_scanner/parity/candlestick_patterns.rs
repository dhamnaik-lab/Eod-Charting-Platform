//! Cross-language parity proof for all 44 TradingView candlestick patterns.
//!
//! Consumes `src/features/scanner/fixtures/nativeCandlestickParityFixtures.v1.json`,
//! generated directly by the TypeScript `evaluateCandlestickScannerDefinitions` engine,
//! and replays every scenario through the Rust `native_scanner` executor (`execute_scan`).

use crate::native_scanner::ast::{parse_native_scan_request_v1, PriceBasisV1};
use crate::native_scanner::candlestick_patterns::{CandleProps, SUPPORTED_CANDLESTICK_PATTERN_IDS};
use crate::native_scanner::reader::{parse_scan_date, NativeBar};
use crate::native_scanner::scan::{execute_scan, ScanDataSource, ScanExecutionOptions, ScanTarget};
use crate::scanner_contract::ScannerScalarValueV1 as Scalar;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::BTreeSet;
use std::sync::atomic::AtomicBool;

const CANDLESTICK_FIXTURE_JSON: &str = include_str!(
    "../../../../src/features/scanner/fixtures/nativeCandlestickParityFixtures.v1.json"
);

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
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
struct FixtureHistory {
    first_matched_date: String,
    last_matched_date: String,
    match_count: u64,
}

#[derive(Debug, Deserialize)]
struct FixtureValues {
    close: f64,
    body_pct: f64,
    candles: i64,
    pattern_label: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FixtureExpectedMatch {
    scanner_id: String,
    scanner_name: String,
    category_id: String,
    category_name: String,
    date: String,
    direction: String,
    score: f64,
    reasons: Vec<String>,
    values: FixtureValues,
    history: Option<FixtureHistory>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FixtureScenario {
    id: String,
    exchange: String,
    symbol: String,
    evaluate_history: bool,
    scanner_ids: Vec<String>,
    bars: Vec<FixtureBar>,
    expected_matches: Vec<FixtureExpectedMatch>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FixtureBundle {
    version: u32,
    pattern_count: usize,
    covered_pattern_ids: Vec<String>,
    scenarios: Vec<FixtureScenario>,
}

struct InMemorySource {
    bars: Vec<NativeBar>,
}

impl ScanDataSource for InMemorySource {
    fn database_identity(&self) -> &str {
        "in-memory-candlestick-parity"
    }

    fn load_bars(
        &self,
        _target: &ScanTarget,
        as_of_date: Option<&str>,
        max_bars: usize,
        _price_basis: PriceBasisV1,
        _include_dividend_adjustments: bool,
        _include_rights_adjustments: bool,
    ) -> Result<Vec<NativeBar>, String> {
        let cutoff = as_of_date.map(parse_scan_date).transpose()?;
        let filtered: Vec<NativeBar> = self
            .bars
            .iter()
            .copied()
            .filter(|bar| cutoff.is_none_or(|limit| bar.date <= limit))
            .collect();
        let start = filtered.len().saturating_sub(max_bars);
        Ok(filtered[start..].to_vec())
    }
}

fn scalar_f64(value: &Scalar) -> f64 {
    match value {
        Scalar::Integer(v) => *v as f64,
        Scalar::Float(v) => *v,
        other => panic!("expected numeric scalar, got {other:?}"),
    }
}

#[test]
fn native_candlestick_patterns_all_44_match_typescript_parity_fixtures() {
    let bundle: FixtureBundle =
        serde_json::from_str(CANDLESTICK_FIXTURE_JSON).expect("parse candlestick parity fixture");
    assert_eq!(bundle.version, 1);
    assert_eq!(bundle.pattern_count, 44);
    assert_eq!(SUPPORTED_CANDLESTICK_PATTERN_IDS.len(), 44);
    assert_eq!(bundle.covered_pattern_ids.len(), 44);

    let covered_set: BTreeSet<&str> = bundle
        .covered_pattern_ids
        .iter()
        .map(String::as_str)
        .collect();
    for id in SUPPORTED_CANDLESTICK_PATTERN_IDS {
        assert!(
            covered_set.contains(id),
            "fixture bundle must cover candlestick pattern {id}"
        );
    }

    let mut matched_ids_seen = BTreeSet::new();
    for scenario in &bundle.scenarios {
        let native_bars: Vec<NativeBar> = scenario
            .bars
            .iter()
            .map(|bar| NativeBar {
                date: parse_scan_date(&bar.date).expect("valid fixture ISO date"),
                open: bar.open,
                high: bar.high,
                low: bar.low,
                close: bar.close,
                prev_close: None,
                volume: bar.volume,
                open_interest: 0.0,
            })
            .collect();

        // Sanity-check CandleProps directly on the bar slice.
        let props = CandleProps::compute(&native_bars);
        assert_eq!(props.body.len(), native_bars.len());

        let rules_json: Vec<Value> = scenario
            .scanner_ids
            .iter()
            .map(|id| json!({ "id": id, "expression": { "kind": "pattern", "id": id } }))
            .collect();
        let request = parse_native_scan_request_v1(&json!({
            "schemaVersion": 1,
            "requestedRunId": format!("candle-parity-{}", scenario.id),
            "universe": {
                "source": "explicitTargets",
                "targets": [{ "exchange": scenario.exchange, "symbol": scenario.symbol }]
            },
            "evaluation": {
                "evaluateHistory": scenario.evaluate_history,
                "lookbackBars": if scenario.evaluate_history { Value::Null } else { json!(scenario.bars.len().max(250)) },
                "priceBasis": "raw"
            },
            "rules": rules_json
        }))
        .unwrap_or_else(|issues| panic!("scenario {} failed validation: {issues:?}", scenario.id));

        let target = ScanTarget {
            exchange: scenario.exchange.clone(),
            symbol: scenario.symbol.clone(),
        };
        let source = InMemorySource { bars: native_bars };
        let report = execute_scan(
            &source,
            &request,
            &[target],
            &AtomicBool::new(false),
            ScanExecutionOptions::default().with_worker_count(1),
            |_| {},
        );

        assert_eq!(report.counts.failed, 0, "scenario {} failed", scenario.id);
        assert_eq!(
            report.matches.len(),
            scenario.expected_matches.len(),
            "scenario {} match count mismatch.\nRust: {:?}\nTS: {:?}",
            scenario.id,
            report
                .matches
                .iter()
                .map(|m| (&m.rule_id, &m.date))
                .collect::<Vec<_>>(),
            scenario
                .expected_matches
                .iter()
                .map(|m| (&m.scanner_id, &m.date))
                .collect::<Vec<_>>()
        );

        let mut actual_sorted = report.matches.clone();
        actual_sorted.sort_by(|a, b| a.date.cmp(&b.date).then_with(|| a.rule_id.cmp(&b.rule_id)));
        let mut expected_sorted: Vec<&FixtureExpectedMatch> =
            scenario.expected_matches.iter().collect();
        expected_sorted.sort_by(|a, b| {
            a.date
                .cmp(&b.date)
                .then_with(|| a.scanner_id.cmp(&b.scanner_id))
        });

        for (actual, expected) in actual_sorted.iter().zip(expected_sorted.iter()) {
            matched_ids_seen.insert(actual.rule_id.clone());
            assert_eq!(actual.rule_id, expected.scanner_id, "{}", scenario.id);
            assert_eq!(
                actual.scanner_name.as_deref(),
                Some(expected.scanner_name.as_str()),
                "{} / {}",
                scenario.id,
                expected.scanner_id
            );
            assert_eq!(
                actual.category_id.as_deref(),
                Some(expected.category_id.as_str()),
                "{} / {}",
                scenario.id,
                expected.scanner_id
            );
            assert_eq!(
                actual.category_name.as_deref(),
                Some(expected.category_name.as_str()),
                "{} / {}",
                scenario.id,
                expected.scanner_id
            );
            assert_eq!(
                actual.date, expected.date,
                "{} / {}",
                scenario.id, expected.scanner_id
            );
            assert_eq!(
                actual.direction.as_deref(),
                Some(expected.direction.as_str()),
                "{} / {}",
                scenario.id,
                expected.scanner_id
            );
            assert_eq!(
                actual.score,
                Some(expected.score),
                "{} / {}",
                scenario.id,
                expected.scanner_id
            );
            assert_eq!(
                actual.reasons.as_ref(),
                Some(&expected.reasons),
                "{} / {}",
                scenario.id,
                expected.scanner_id
            );

            let values = actual
                .values
                .as_ref()
                .expect("candlestick match must populate scalar values");
            assert!(
                (scalar_f64(&values["close"]) - expected.values.close).abs() <= 1e-9,
                "{} / {} close mismatch",
                scenario.id,
                expected.scanner_id
            );
            assert!(
                (scalar_f64(&values["body_pct"]) - expected.values.body_pct).abs() <= 1e-9,
                "{} / {} body_pct mismatch",
                scenario.id,
                expected.scanner_id
            );
            assert_eq!(
                values["candles"],
                Scalar::Integer(expected.values.candles),
                "{} / {} candles mismatch",
                scenario.id,
                expected.scanner_id
            );
            assert_eq!(
                values["pattern_label"],
                Scalar::Text(expected.values.pattern_label.clone()),
                "{} / {} pattern_label mismatch",
                scenario.id,
                expected.scanner_id
            );

            match (&actual.history, &expected.history) {
                (Some(ah), Some(eh)) => {
                    assert_eq!(ah.first_matched_date, eh.first_matched_date);
                    assert_eq!(ah.last_matched_date, eh.last_matched_date);
                    assert_eq!(ah.match_count, eh.match_count);
                }
                (None, None) => {}
                (ah, eh) => panic!(
                    "scenario {} / {} history mismatch: rust={ah:?} ts={eh:?}",
                    scenario.id, expected.scanner_id
                ),
            }
        }
    }

    assert_eq!(
        matched_ids_seen.len(),
        44,
        "every single one of the 44 candlestick patterns must be positively verified in Rust"
    );
}
