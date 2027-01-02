//! Reviewed, reversible read-time date mapping (CA-02C).
//!
//! A mapping is one settings row. It changes which stored bar is read on a
//! listed date, or leaves a quarantined date out of the merged history. It
//! never changes a stored bar. Removing the row restores the previous
//! reading exactly. With no mapping the reader behaves as before.
//!
//! The rules belong to the symbol plugin of the exchange, which reads the saved
//! text. Without that plugin there is no mapping, so the fail-closed conflict
//! check stays in force.
use super::*;
use eod_plugin_sdk::v1::{ReadTimeDateMapV1, ReadTimeDecisionV1};
use std::sync::Arc;

pub(in crate::database) fn key(exchange: &str, symbol: &str) -> String {
    format!("read_time_date_map_v1:{exchange}:{symbol}")
}

/// The saved text of a mapping, usable or not.
pub(in crate::database) fn saved_text(
    connection: &Connection,
    exchange: &str,
    symbol: &str,
) -> Option<String> {
    connection
        .query_row(
            "SELECT value FROM settings WHERE key = ?",
            [key(exchange, symbol)],
            |row| row.get(0),
        )
        .ok()
}

fn read_saved(exchange: &str, symbol: &str, saved: &str) -> Option<Arc<dyn ReadTimeDateMapV1>> {
    provider_plugin(exchange)?
        .symbol_resolver()?
        .read_time_date_map(exchange, symbol, saved)
}

/// Load a usable mapping. A missing table, missing row, unreadable JSON or a
/// row in any other shape is no mapping, which keeps the existing fail-closed
/// conflict check in force.
pub(in crate::database) fn load(
    connection: &Connection,
    exchange: &str,
    symbol: &str,
) -> Option<Arc<dyn ReadTimeDateMapV1>> {
    read_saved(exchange, symbol, &saved_text(connection, exchange, symbol)?)
}

#[derive(Default)]
pub(crate) struct ReadTimeMappingsBundle {
    pub routing_versions: HashMap<(String, String), String>,
    pub maps: HashMap<(String, String), Arc<dyn ReadTimeDateMapV1>>,
}

/// Bulk-load all reviewed read-time date mappings and their raw routing SHA-256
/// hashes (matching `adjusted_eod::resilience::routing_version`).
/// Missing table or unreadable JSON degrades gracefully without aborting.
pub(crate) fn load_all(connection: &Connection) -> ReadTimeMappingsBundle {
    use sha2::{Digest, Sha256};

    const PREFIX: &str = "read_time_date_map_v1:";
    let mut bundle = ReadTimeMappingsBundle::default();
    let Ok(mut stmt) = connection
        .prepare("SELECT key, value FROM settings WHERE key LIKE 'read_time_date_map_v1:%'")
    else {
        return bundle;
    };
    let Ok(rows) = stmt.query_map([], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
    }) else {
        return bundle;
    };
    for row in rows.flatten() {
        let (full_key, raw) = row;
        let Some(rest) = full_key.strip_prefix(PREFIX) else {
            continue;
        };
        let Some((exchange, symbol)) = rest.split_once(':') else {
            continue;
        };
        let version = format!("{:x}", Sha256::digest(raw.as_bytes()));
        let map_key = (exchange.to_string(), symbol.to_string());
        bundle.routing_versions.insert(map_key.clone(), version);
        if let Some(map) = read_saved(exchange, symbol, &raw) {
            bundle.maps.insert(map_key, map);
        }
    }
    bundle
}

/// Rows to merge for one date, or `None` when the date is quarantined or the
/// mapped history has no bar for it.
pub(crate) fn apply(
    map: Option<&dyn ReadTimeDateMapV1>,
    date: &str,
    rows: Vec<PriceRow>,
) -> Option<Vec<PriceRow>> {
    match map.map(|map| map.decide(date)) {
        Some(ReadTimeDecisionV1::Quarantined) => None,
        Some(ReadTimeDecisionV1::UseRoute(route)) => {
            let kept: Vec<PriceRow> = rows.into_iter().filter(|row| row.symbol == route).collect();
            (!kept.is_empty()).then_some(kept)
        }
        _ => Some(rows),
    }
}
