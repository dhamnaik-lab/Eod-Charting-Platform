//! NS-01: canonical, source-backed target enumeration.
//!
//! Targets come from the active database's `instruments` table, never from raw `.eod`
//! filenames, and the projection is deliberately minimal and read-only.
//!
//! Universe semantics are exact:
//! - `exchangeFilter` selects instruments dynamically for any validated exchange
//!   identifier (e.g. `NASDAQ`, `CRYPTO`, `NSE`, `BSE`), with optional `series_in` and
//!   `active_only` filtering. The stored symbol stays untouched.
//! - A name that a market's plugin gives (`activeNseEq`, `activeBse`) is such a filter
//!   already when it gets here; `ast` reads it.
//! - `explicitTargets` preserves caller order and removes case-insensitive duplicates.

use super::ast::{UniverseSourceV1, UniverseV1};
use rusqlite::Connection;

/// One resolved scan target.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReservedTarget {
    pub exchange: String,
    pub symbol: String,
}

impl ReservedTarget {
    pub fn key(&self) -> String {
        format!("{}:{}", self.exchange, self.symbol)
    }
}

/// Enumerates the canonical active targets for a validated universe.
pub fn enumerate_targets(
    connection: &Connection,
    universe: &UniverseV1,
) -> Result<Vec<ReservedTarget>, String> {
    match &universe.source {
        UniverseSourceV1::ExplicitTargets => Ok(universe
            .targets
            .iter()
            .map(|(exchange, symbol)| ReservedTarget {
                exchange: exchange.clone(),
                symbol: symbol.clone(),
            })
            .collect()),
        UniverseSourceV1::ExchangeFilter {
            exchange,
            series_in,
            active_only,
        } => enumerate_exchange_filter(
            connection,
            exchange,
            series_in.as_deref(),
            active_only.unwrap_or(true),
        ),
    }
}

fn normalize_exchange_identifier(raw: &str) -> Result<String, String> {
    let normalized = raw.trim().to_ascii_uppercase().replace('-', "_");
    let valid = !normalized.is_empty()
        && normalized.len() <= 16
        && !normalized.eq_ignore_ascii_case("ALL")
        && normalized
            .bytes()
            .next()
            .is_some_and(|b| b.is_ascii_alphanumeric())
        && normalized
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_');
    if !valid {
        return Err(format!("Unsupported exchange identifier: {raw}"));
    }
    Ok(normalized)
}

fn enum_err(exchange: &str, error: rusqlite::Error) -> String {
    format!("Unable to enumerate {exchange} instruments: {error}")
}

fn enumerate_exchange_filter(
    connection: &Connection,
    exchange: &str,
    series_in: Option<&[String]>,
    active_only: bool,
) -> Result<Vec<ReservedTarget>, String> {
    let exchange = normalize_exchange_identifier(exchange)?;
    let normalized_series: Vec<String> = series_in
        .unwrap_or(&[])
        .iter()
        .map(|s| s.trim().to_ascii_uppercase())
        .filter(|s| !s.is_empty())
        .collect();

    let active_clause = if active_only {
        " AND COALESCE(is_active, 1) = 1"
    } else {
        ""
    };

    let mut params: Vec<rusqlite::types::Value> = Vec::with_capacity(1 + normalized_series.len());
    params.push(rusqlite::types::Value::Text(exchange.clone()));

    let sql = if normalized_series.is_empty() {
        format!(
            "SELECT symbol FROM instruments
             WHERE UPPER(TRIM(exchange)) = ?{active_clause}
             ORDER BY symbol ASC"
        )
    } else {
        let placeholders = vec!["?"; normalized_series.len()].join(", ");
        for code in &normalized_series {
            params.push(rusqlite::types::Value::Text(code.clone()));
        }
        format!(
            "SELECT symbol FROM instruments
             WHERE UPPER(TRIM(exchange)) = ?{active_clause}
               AND UPPER(COALESCE(series, '')) IN ({placeholders})
             ORDER BY symbol ASC"
        )
    };

    let mut statement = connection
        .prepare(&sql)
        .map_err(|e| enum_err(&exchange, e))?;
    let rows: Vec<Result<String, rusqlite::Error>> = statement
        .query_map(rusqlite::params_from_iter(params), |row| row.get(0))
        .map_err(|e| enum_err(&exchange, e))?
        .collect();

    let mut seen = std::collections::BTreeSet::new();
    let mut targets = Vec::new();
    for row in rows {
        let symbol = row.map_err(|e| format!("Unable to read instrument row: {e}"))?;
        let trimmed = symbol.trim();
        if trimmed.is_empty() || !seen.insert(trimmed.to_ascii_uppercase()) {
            continue;
        }
        targets.push(ReservedTarget {
            exchange: exchange.clone(),
            symbol: trimmed.to_string(),
        });
    }
    Ok(targets)
}

/// Stable, deterministic ordering used for the final result set.
pub fn sort_targets(targets: &mut [ReservedTarget]) {
    targets.sort_by(|left, right| {
        left.exchange
            .cmp(&right.exchange)
            .then_with(|| left.symbol.cmp(&right.symbol))
    });
}

#[cfg(test)]
mod tests {
    use super::super::ast::parse_native_scan_request_v1;
    use super::*;
    use rusqlite::Connection;
    use serde_json::json;

    fn fixture_database() -> Connection {
        let connection = Connection::open_in_memory().expect("in-memory database");
        connection
            .execute_batch(
                "CREATE TABLE instruments (
                   symbol TEXT NOT NULL,
                   exchange TEXT NOT NULL DEFAULT 'NSE',
                   series TEXT,
                   is_active INTEGER NOT NULL DEFAULT 1,
                   PRIMARY KEY (symbol, exchange)
                 );",
            )
            .expect("create fixtures table");
        connection
            .execute_batch(
                "INSERT INTO instruments (symbol, exchange, series, is_active) VALUES
                   ('INFY','NSE','EQ',1),
                   ('TCS','NSE','EQ',1),
                   ('SMALLCAP','NSE','SM',1),
                   ('TRADEFORTRADE','NSE','BE',1),
                   ('DELISTED','NSE','EQ',0),
                   ('500180','BSE','B',1),
                   ('BSEONLY','BSE',NULL,1),
                   ('BSEDELISTED','BSE','B',0),
                   ('AAPL','NASDAQ','GS',1),
                   ('MSFT','NASDAQ','GS',1),
                   ('BTCUSD','CRYPTO','SPOT',1),
                   ('OLDCOIN','CRYPTO','SPOT',0);",
            )
            .expect("insert fixtures");
        connection
    }

    fn universe(source: UniverseSourceV1) -> UniverseV1 {
        UniverseV1 {
            source,
            targets: Vec::new(),
        }
    }

    fn named_universe(name: &str) -> Result<UniverseV1, String> {
        parse_native_scan_request_v1(&json!({
            "schemaVersion": 1,
            "requestedRunId": "named-universe",
            "universe": { "source": name },
            "evaluation": { "evaluateHistory": false, "priceBasis": "raw" },
            "rules": [
                { "id": "r1", "expression": { "kind": "field", "field": "close", "lookback": 0 } }
            ]
        }))
        .map(|request| request.universe)
        .map_err(|issues| issues[0].message.clone())
    }

    #[test]
    fn a_universe_that_no_plugin_names_is_refused_with_the_names_there_are() {
        let names = if cfg!(feature = "plugin-india-ca") {
            "explicitTargets, activeNseEq, activeBse"
        } else {
            "explicitTargets"
        };
        assert_eq!(
            named_universe("activeNasdaq").unwrap_err(),
            format!("request.universe.source must be {names} or exchangeFilter.")
        );
    }

    #[cfg(feature = "plugin-india-ca")]
    #[test]
    fn ns01_active_nse_eq_universe_is_series_eq_only() {
        let connection = fixture_database();
        let targets = enumerate_targets(&connection, &named_universe("activeNseEq").unwrap())
            .expect("enumerate");
        let symbols: Vec<&str> = targets
            .iter()
            .map(|target| target.symbol.as_str())
            .collect();
        assert_eq!(symbols, vec!["INFY", "TCS"]);
        assert!(targets.iter().all(|target| target.exchange == "NSE"));
    }

    #[cfg(feature = "plugin-india-ca")]
    #[test]
    fn ns01_narrow_nse_eq_universe_does_not_replace_the_broad_equity_universe() {
        let connection = fixture_database();
        let narrow = enumerate_targets(&connection, &named_universe("activeNseEq").unwrap())
            .expect("narrow");
        // The broad UI universe would also include SM/BE; the narrow one must not.
        assert!(!narrow.iter().any(|target| target.symbol == "SMALLCAP"));
        assert!(!narrow.iter().any(|target| target.symbol == "TRADEFORTRADE"));
        // ...and the broad row set still exists untouched in the database.
        let broad: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM instruments
                 WHERE exchange = 'NSE' AND COALESCE(is_active, 1) = 1
                   AND UPPER(COALESCE(series, '')) IN ('EQ','BE','BZ','SM','ST','SZ')",
                [],
                |row| row.get(0),
            )
            .expect("broad count");
        assert_eq!(broad, 4);
    }

    #[cfg(feature = "plugin-india-ca")]
    #[test]
    fn ns01_active_bse_universe_preserves_security_codes() {
        let connection = fixture_database();
        let targets =
            enumerate_targets(&connection, &named_universe("activeBse").unwrap()).expect("bse");
        let symbols: Vec<&str> = targets
            .iter()
            .map(|target| target.symbol.as_str())
            .collect();
        assert_eq!(symbols, vec!["500180", "BSEONLY"]);
    }

    #[test]
    fn ns01_exchange_filter_enumerates_non_indian_venues_and_series() {
        let connection = fixture_database();
        let nasdaq = enumerate_targets(
            &connection,
            &universe(UniverseSourceV1::ExchangeFilter {
                exchange: "NASDAQ".to_string(),
                series_in: Some(vec!["GS".to_string()]),
                active_only: Some(true),
            }),
        )
        .expect("nasdaq");
        let nasdaq_symbols: Vec<&str> = nasdaq.iter().map(|t| t.symbol.as_str()).collect();
        assert_eq!(nasdaq_symbols, vec!["AAPL", "MSFT"]);

        let crypto_all = enumerate_targets(
            &connection,
            &universe(UniverseSourceV1::ExchangeFilter {
                exchange: "CRYPTO".to_string(),
                series_in: None,
                active_only: Some(false),
            }),
        )
        .expect("crypto");
        let crypto_symbols: Vec<&str> = crypto_all.iter().map(|t| t.symbol.as_str()).collect();
        assert_eq!(crypto_symbols, vec!["BTCUSD", "OLDCOIN"]);

        assert!(enumerate_targets(
            &connection,
            &universe(UniverseSourceV1::ExchangeFilter {
                exchange: "TOO_LONG_EXCHANGE".to_string(),
                series_in: None,
                active_only: Some(true),
            }),
        )
        .is_err());
    }

    #[test]
    fn p1b_exchange_filter_request_parses_and_enumerates_multi_market_targets() {
        let connection = fixture_database();
        let payload = json!({
            "schemaVersion": 1,
            "requestedRunId": "p1b-nasdaq-run",
            "universe": {
                "source": "exchangeFilter",
                "exchange": "nasdaq",
                "seriesIn": ["gs"],
                "activeOnly": true
            },
            "evaluation": { "evaluateHistory": false, "priceBasis": "raw" },
            "rules": [
                { "id": "r1", "expression": { "kind": "field", "field": "close", "lookback": 0 } }
            ]
        });
        let request = parse_native_scan_request_v1(&payload).expect("valid exchangeFilter request");
        let targets = enumerate_targets(&connection, &request.universe).expect("enumerate");
        let keys: Vec<String> = targets.iter().map(ReservedTarget::key).collect();
        assert_eq!(keys, vec!["NASDAQ:AAPL", "NASDAQ:MSFT"]);

        let mut bad_payload = payload;
        bad_payload["universe"]["seriesIn"] = json!("GS");
        let issues = parse_native_scan_request_v1(&bad_payload).expect_err("non-array seriesIn");
        assert!(
            issues
                .iter()
                .any(|issue| issue.path == "request.universe.seriesIn"
                    && issue.code == "not-an-array")
        );
    }

    #[test]
    fn ns01_explicit_targets_preserve_order_and_are_deduplicated_upstream() {
        let connection = fixture_database();
        let explicit = UniverseV1 {
            source: UniverseSourceV1::ExplicitTargets,
            targets: vec![
                ("NSE".to_string(), "TCS".to_string()),
                ("NSE".to_string(), "INFY".to_string()),
            ],
        };
        let targets = enumerate_targets(&connection, &explicit).expect("explicit");
        assert_eq!(targets[0].symbol, "TCS");
        assert_eq!(targets[1].symbol, "INFY");
        assert_eq!(targets[0].key(), "NSE:TCS");
    }

    #[test]
    fn ns01_target_sorting_is_deterministic() {
        let mut targets = vec![
            ReservedTarget {
                exchange: "NSE".to_string(),
                symbol: "TCS".to_string(),
            },
            ReservedTarget {
                exchange: "BSE".to_string(),
                symbol: "500180".to_string(),
            },
            ReservedTarget {
                exchange: "NSE".to_string(),
                symbol: "INFY".to_string(),
            },
        ];
        sort_targets(&mut targets);
        let keys: Vec<String> = targets.iter().map(ReservedTarget::key).collect();
        assert_eq!(keys, vec!["BSE:500180", "NSE:INFY", "NSE:TCS"]);
    }
}
