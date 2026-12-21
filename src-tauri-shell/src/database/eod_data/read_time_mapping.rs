//! Reviewed, reversible read-time date mapping (CA-02C).
//!
//! A mapping is one settings row. It changes which stored bar is read on a
//! listed date, or leaves a quarantined date out of the merged history. It
//! never changes a stored bar. Removing the row restores the previous
//! reading exactly. With no mapping the reader behaves as before.
use super::*;
use eod_plugin_india_ca::mixed_history::{ReadDecision, ReadTimeMap};

pub(in crate::database) fn key(exchange: &str, symbol: &str) -> String {
    format!("read_time_date_map_v1:{exchange}:{symbol}")
}

/// Load a usable mapping. A missing table, missing row, unreadable JSON or a
/// row in any other shape is no mapping, which keeps the existing fail-closed
/// conflict check in force.
pub(in crate::database) fn load(
    connection: &Connection,
    exchange: &str,
    symbol: &str,
) -> Option<ReadTimeMap> {
    let raw: String = connection
        .query_row(
            "SELECT value FROM settings WHERE key = ?",
            [key(exchange, symbol)],
            |row| row.get(0),
        )
        .ok()?;
    serde_json::from_str::<ReadTimeMap>(&raw)
        .ok()
        .filter(|map| map.valid_for(exchange, symbol))
}

/// Rows to merge for one date, or `None` when the date is quarantined or the
/// mapped history has no bar for it.
pub(super) fn apply(
    map: Option<&ReadTimeMap>,
    date: &str,
    rows: Vec<PriceRow>,
) -> Option<Vec<PriceRow>> {
    match map.map(|map| map.decide(date)) {
        Some(ReadDecision::Quarantined) => None,
        Some(ReadDecision::UseRoute(route)) => {
            let kept: Vec<PriceRow> = rows.into_iter().filter(|row| row.symbol == route).collect();
            (!kept.is_empty()).then_some(kept)
        }
        _ => Some(rows),
    }
}
