//! Phase 3: Rust-side consumption of the shared cross-language adjusted parity fixture.

use super::super::{
    ast::{parse_native_scan_request_v1, SUPPORTED_PATTERN_IDS},
    database_source::ReadOnlyDatabaseSource,
    scan::{execute_scan, ScanExecutionOptions, ScanTarget},
};
use crate::database::adjusted_eod::{
    sync_adjusted_eod_for_folder, verify_targets_adjusted_eod_fresh, CANONICAL_ADJUSTED_BASIS_KEY,
};
use crate::database::read_adjusted_scan_bars_from_store_for_folder;
use crate::database::prepare_database_connection;
use crate::scanner_contract::ScannerScalarValueV1;
use rusqlite::Connection;
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;

const ADJUSTED_FIXTURE_JSON: &str =
    include_str!("../../../../src/features/scanner/fixtures/nativeAdjustedParityFixtures.v1.json");

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AdjustedFixtureAction {
    id: i64,
    symbol: String,
    exchange: String,
    effective_date: String,
    action_type: String,
    factor: f64,
    adjust_volume: i64,
    cash_amount: Option<f64>,
    source: String,
}

#[derive(Debug, Deserialize)]
struct AdjustedFixtureBar {
    date: String,
    open: f64,
    high: f64,
    low: f64,
    close: f64,
    volume: f64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AdjustedFixtureMatch {
    scanner_id: String,
    date: String,
    direction: String,
    values: Map<String, Value>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AdjustedFixtureScenario {
    id: String,
    exchange: String,
    symbol: String,
    lookback_bars: usize,
    scanner_ids: Vec<String>,
    corporate_actions: Vec<AdjustedFixtureAction>,
    raw_bars: Vec<AdjustedFixtureBar>,
    expected_adjusted_bars: Vec<AdjustedFixtureBar>,
    expected_adjusted_matches: Vec<AdjustedFixtureMatch>,
    expected_raw_matches: Vec<AdjustedFixtureMatch>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AdjustedFixtureBundle {
    version: u32,
    basis_key: String,
    scenarios: Vec<AdjustedFixtureScenario>,
}

struct ParityTempDir {
    path: PathBuf,
}

impl ParityTempDir {
    fn new(tag: &str) -> Self {
        let mut path = std::env::temp_dir();
        path.push(format!(
            "native_scan_phase3_parity_{tag}_{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&path).expect("create parity temp dir");
        Self { path }
    }
}

impl Drop for ParityTempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.path);
    }
}

fn rule_json_for_id(id: &str) -> Value {
    if SUPPORTED_PATTERN_IDS.contains(&id) {
        return json!({ "id": id, "expression": { "kind": "pattern", "id": id } });
    }
    let field = |name: &str, lookback: usize| json!({ "kind": "field", "field": name, "lookback": lookback });
    let num = |value: f64| json!({ "kind": "number", "value": value });
    let bin = |op: &str, left: Value, right: Value| json!({ "kind": "binary", "op": op, "left": left, "right": right });
    let valid_daily = || {
        bin(
            "and",
            bin("gt", field("close", 0), num(0.0)),
            bin("gt", field("close", 1), num(0.0)),
        )
    };
    let pct_change = || {
        bin(
            "mul",
            bin(
                "div",
                bin("sub", field("close", 0), field("close", 1)),
                field("close", 1),
            ),
            num(100.0),
        )
    };
    let vol_sma_20 =
        || json!({ "kind": "indicator", "name": "sma", "period": 20, "input": field("volume", 1) });

    let expression = match id {
        "prev_day_high_break" => bin("gt", field("close", 0), field("high", 1)),
        "prev_day_low_break" => bin("lt", field("close", 0), field("low", 1)),
        "gap_up" => bin("gt", field("open", 0), field("high", 1)),
        "gap_down" => bin("lt", field("open", 0), field("low", 1)),
        "top_gainers" => bin(
            "and",
            valid_daily(),
            bin(
                "and",
                bin("gte", field("volume", 0), num(0.0)),
                bin("gt", pct_change(), num(0.0)),
            ),
        ),
        "top_losers" => bin(
            "and",
            valid_daily(),
            bin(
                "and",
                bin("gte", field("volume", 0), num(0.0)),
                bin("lt", pct_change(), num(0.0)),
            ),
        ),
        "volume_surge" => bin(
            "and",
            valid_daily(),
            bin(
                "and",
                bin("gt", vol_sma_20(), num(0.0)),
                bin(
                    "gte",
                    bin("div", field("volume", 0), vol_sma_20()),
                    num(1.5),
                ),
            ),
        ),
        other => panic!("unexpected rule id in adjusted parity fixture: {other}"),
    };
    json!({ "id": id, "expression": expression })
}

fn scalar_matches_json(actual: Option<&ScannerScalarValueV1>, expected: &Value) -> bool {
    match (actual, expected) {
        (Some(ScannerScalarValueV1::Integer(v)), Value::Number(n)) => n
            .as_f64()
            .is_some_and(|exp| ((*v as f64) - exp).abs() <= 1e-4),
        (Some(ScannerScalarValueV1::Float(v)), Value::Number(n)) => {
            n.as_f64().is_some_and(|exp| (v - exp).abs() <= 1e-4)
        }
        (Some(ScannerScalarValueV1::Text(v)), Value::String(exp)) => v == exp,
        (Some(ScannerScalarValueV1::Bool(v)), Value::Bool(exp)) => v == exp,
        (Some(ScannerScalarValueV1::Null), Value::Null) => true,
        _ => false,
    }
}

fn assert_matches_fixture(
    scenario_id: &str,
    mode: &str,
    actual: &[super::super::scan::ScanMatchRecord],
    expected: &[AdjustedFixtureMatch],
) {
    let mut actual_map: BTreeMap<String, &super::super::scan::ScanMatchRecord> = BTreeMap::new();
    for m in actual {
        actual_map.insert(m.rule_id.clone(), m);
    }
    let expected_ids: Vec<&str> = expected.iter().map(|e| e.scanner_id.as_str()).collect();
    let actual_ids: Vec<&str> = actual_map.keys().map(String::as_str).collect();
    let mut sorted_expected = expected_ids.clone();
    sorted_expected.sort_unstable();
    assert_eq!(
        actual_ids, sorted_expected,
        "scenario `{scenario_id}` ({mode}) rule ids mismatch"
    );

    for exp in expected {
        let got = actual_map[&exp.scanner_id];
        assert_eq!(
            got.date, exp.date,
            "scenario `{scenario_id}` ({mode}) date for {}",
            exp.scanner_id
        );
        assert_eq!(
            got.direction.as_deref(),
            Some(exp.direction.as_str()),
            "scenario `{scenario_id}` ({mode}) direction for {}",
            exp.scanner_id
        );
        let values = got.values.as_ref().expect("match values");
        for (k, exp_v) in &exp.values {
            assert!(
                scalar_matches_json(values.get(k), exp_v),
                "scenario `{scenario_id}` ({mode}) rule `{}` field `{k}`: got {:?}, expected {exp_v}",
                exp.scanner_id,
                values.get(k)
            );
        }
    }
}

#[test]
fn phase3_adjusted_scanner_matches_typescript_parity_fixtures() {
    let bundle: AdjustedFixtureBundle =
        serde_json::from_str(ADJUSTED_FIXTURE_JSON).expect("adjusted parity fixture must parse");
    assert_eq!(bundle.version, 1);
    assert_eq!(bundle.basis_key, CANONICAL_ADJUSTED_BASIS_KEY);
    assert_eq!(bundle.scenarios.len(), 3);

    for scenario in &bundle.scenarios {
        let temp = ParityTempDir::new(&scenario.id);
        let conn = Connection::open(temp.path.join("market-data.sqlite3")).expect("open db");
        prepare_database_connection(&conn).expect("prepare db");
        conn.execute(
            "INSERT OR REPLACE INTO settings (key, value) VALUES ('price_storage_mode', 'hybrid')",
            [],
        )
        .expect("set hybrid mode");

        conn.execute(
            "INSERT INTO instruments (symbol, exchange, series, bse_security_code, name, is_active, lifecycle_status)
             VALUES (?1, ?2, ?3, ?4, ?5, 1, 'CURRENT')",
            rusqlite::params![
                scenario.symbol,
                scenario.exchange,
                if scenario.exchange == "NSE" { Some("EQ") } else { None::<&str> },
                if scenario.exchange == "BSE" { Some(scenario.symbol.as_str()) } else { None::<&str> },
                scenario.symbol,
            ],
        )
        .expect("insert instrument");

        for bar in &scenario.raw_bars {
            conn.execute(
                "INSERT INTO eod_prices (symbol, exchange, date, open, high, low, close, volume)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                rusqlite::params![
                    scenario.symbol,
                    scenario.exchange,
                    bar.date,
                    bar.open,
                    bar.high,
                    bar.low,
                    bar.close,
                    bar.volume as i64,
                ],
            )
            .expect("insert raw bar");
        }

        for action in &scenario.corporate_actions {
            conn.execute(
                "INSERT INTO corporate_actions
                   (id, symbol, exchange, effective_date, action_type, factor, adjust_volume, cash_amount, source)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                rusqlite::params![
                    action.id,
                    action.symbol,
                    action.exchange,
                    action.effective_date,
                    action.action_type,
                    action.factor,
                    action.adjust_volume,
                    action.cash_amount,
                    action.source,
                ],
            )
            .expect("insert corporate action");
        }

        sync_adjusted_eod_for_folder(&temp.path, &conn, false).expect("sync eod_adjusted");
        let pairs = vec![(scenario.exchange.clone(), scenario.symbol.clone())];
        verify_targets_adjusted_eod_fresh(&temp.path, &conn, &pairs)
            .expect("adjusted preflight must succeed");

        let adjusted_bars = read_adjusted_scan_bars_from_store_for_folder(
            &temp.path,
            &conn,
            &scenario.symbol,
            &scenario.exchange,
            None,
            scenario.lookback_bars,
        )
        .expect("read adjusted scan bars");
        assert_eq!(
            adjusted_bars.len(),
            scenario.expected_adjusted_bars.len(),
            "scenario `{}` adjusted bar count",
            scenario.id
        );
        for (got, exp) in adjusted_bars.iter().zip(&scenario.expected_adjusted_bars) {
            let exp_date = exp.date.replace('-', "").parse::<u32>().unwrap();
            assert_eq!(got.date, exp_date, "scenario `{}` bar date", scenario.id);
            assert!((got.open - exp.open).abs() <= 1e-4, "{} open", scenario.id);
            assert!((got.high - exp.high).abs() <= 1e-4, "{} high", scenario.id);
            assert!((got.low - exp.low).abs() <= 1e-4, "{} low", scenario.id);
            assert!(
                (got.close - exp.close).abs() <= 1e-4,
                "{} close",
                scenario.id
            );
            assert!(
                (got.volume - exp.volume).abs() <= 1e-4,
                "{} volume",
                scenario.id
            );
        }
        drop(conn);

        let source = ReadOnlyDatabaseSource::open(temp.path.clone()).expect("open ro source");
        let targets = vec![ScanTarget {
            exchange: scenario.exchange.clone(),
            symbol: scenario.symbol.clone(),
        }];
        let rules_json: Vec<Value> = scenario
            .scanner_ids
            .iter()
            .map(|id| rule_json_for_id(id))
            .collect();

        let adj_req = parse_native_scan_request_v1(&json!({
            "schemaVersion": 1,
            "requestedRunId": format!("parity-adj-{}", scenario.id),
            "universe": {
                "source": "explicitTargets",
                "targets": [{ "exchange": scenario.exchange, "symbol": scenario.symbol }]
            },
            "evaluation": {
                "evaluateHistory": false,
                "lookbackBars": scenario.lookback_bars,
                "priceBasis": "adjusted",
                "includeDividendAdjustments": false,
                "includeRightsAdjustments": true
            },
            "rules": rules_json
        }))
        .expect("adjusted parity request");
        let adj_report = execute_scan(
            &source,
            &adj_req,
            &targets,
            &AtomicBool::new(false),
            ScanExecutionOptions::default(),
            |_| {},
        );
        assert_eq!(
            adj_report.counts.failed, 0,
            "scenario `{}` adj",
            scenario.id
        );
        assert_matches_fixture(
            &scenario.id,
            "adjusted",
            &adj_report.matches,
            &scenario.expected_adjusted_matches,
        );

        let raw_req = parse_native_scan_request_v1(&json!({
            "schemaVersion": 1,
            "requestedRunId": format!("parity-raw-{}", scenario.id),
            "universe": {
                "source": "explicitTargets",
                "targets": [{ "exchange": scenario.exchange, "symbol": scenario.symbol }]
            },
            "evaluation": {
                "evaluateHistory": false,
                "lookbackBars": scenario.lookback_bars,
                "priceBasis": "raw"
            },
            "rules": rules_json
        }))
        .expect("raw parity request");
        let raw_report = execute_scan(
            &source,
            &raw_req,
            &targets,
            &AtomicBool::new(false),
            ScanExecutionOptions::default(),
            |_| {},
        );
        assert_eq!(
            raw_report.counts.failed, 0,
            "scenario `{}` raw",
            scenario.id
        );
        assert_matches_fixture(
            &scenario.id,
            "raw",
            &raw_report.matches,
            &scenario.expected_raw_matches,
        );
    }
}
