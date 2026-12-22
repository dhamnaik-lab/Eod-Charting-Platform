//! SCN-3: Cup and Handle, VCP and Base on Base at any length in their range. Replays the cases
//! that `patternLengthsSCN3.test.ts` generates, through the native scan path.

use super::super::scan::{execute_scan, ScanExecutionOptions, ScanTarget, TargetStatus};
use super::{
    assert_pattern_record_matches_expected, parse_native_scan_request_v1,
    ChartPattern50ExpectedResult, InlineScanSource,
};
use crate::native_scanner::reader::NativeBar;
use chrono::{Datelike, Duration, NaiveDate};
use serde::Deserialize;
use std::collections::BTreeMap;
use std::sync::atomic::AtomicBool;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Fixture {
    start_date: String,
    series: BTreeMap<String, Vec<[f64; 5]>>,
    cases: Vec<Case>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Case {
    id: String,
    series: String,
    end: usize,
    pattern_id: String,
    expected: Option<ChartPattern50ExpectedResult>,
}

#[test]
fn scn3_base_patterns_of_any_length_match_typescript_parity() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../../src/features/scanner/fixtures/chartPatternLengthParityFixtures.v1.json"
    ))
    .expect("shared pattern length fixture must parse");
    let start = NaiveDate::parse_from_str(&fixture.start_date, "%Y-%m-%d").unwrap();
    let target = ScanTarget {
        exchange: "NSE".to_string(),
        symbol: "LENGTH".to_string(),
    };

    let mut matched = 0usize;
    for case in &fixture.cases {
        let bars: Vec<NativeBar> = fixture.series[&case.series][..case.end]
            .iter()
            .enumerate()
            .map(|(index, [open, high, low, close, volume])| {
                let date = start + Duration::days(index as i64);
                NativeBar {
                    date: date.year() as u32 * 10_000 + date.month() * 100 + date.day(),
                    open: *open,
                    high: *high,
                    low: *low,
                    close: *close,
                    volume: *volume,
                    prev_close: None,
                    open_interest: 0.0,
                }
            })
            .collect();
        let request = parse_native_scan_request_v1(&serde_json::json!({
            "schemaVersion": 1,
            "requestedRunId": "scn3-pattern-lengths",
            "universe": {
                "source": "explicitTargets",
                "targets": [{ "exchange": target.exchange, "symbol": target.symbol }]
            },
            "evaluation": { "evaluateHistory": false, "lookbackBars": 800, "priceBasis": "raw" },
            "rules": [{
                "id": case.pattern_id,
                "expression": { "kind": "pattern", "id": case.pattern_id }
            }]
        }))
        .unwrap_or_else(|issues| panic!("{} invalid request: {issues:?}", case.id));
        let source = InlineScanSource {
            identity: "scn3-pattern-lengths#1".to_string(),
            bars_by_key: BTreeMap::from([(target.key(), bars)]),
            errors_by_key: BTreeMap::new(),
        };
        let report = execute_scan(
            &source,
            &request,
            std::slice::from_ref(&target),
            &AtomicBool::new(false),
            ScanExecutionOptions::default(),
            |_| {},
        );
        match &case.expected {
            Some(expected) => {
                assert_eq!(report.matches.len(), 1, "{} must match in Rust", case.id);
                assert_pattern_record_matches_expected(&case.id, &report.matches[0], expected);
                matched += 1;
            }
            None => assert_eq!(
                report.outcomes[0].status,
                TargetStatus::NoMatch,
                "{}",
                case.id
            ),
        }
    }
    assert!(matched >= 30, "only {matched} matching cases");
}
