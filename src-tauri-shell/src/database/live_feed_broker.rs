// A broker as the live feed (Broker section, step 4).
//
// Design: docs/plans/2026-12-25_IST_BROKER_SECTION_DESIGN.md, sections 5, 6
// and 8. Record: docs/changes/2026-12-26_IST_BROKER_LIVE_FEED.md.
//
// What a broker's program says becomes a feed in `crates/eod-broker-host`,
// which is tested by itself. Here that feed is given to the app's one live
// feed: the symbols of the chosen watchlist go in, and every price goes to
// the live tick log first, then to the day files and the 1-minute bars, as a
// replay's do. Nothing here writes a daily price file.
//
// Nothing here is called when the app starts: a broker is connected only
// after the user pressed Connect.

use eod_broker_host::BrokerWatchlist;
use eod_plugin_sdk::live_feed::LiveSymbolV1;
use rusqlite::{Connection, OptionalExtension};

use super::intraday_tick_csv::{normalize_name, validate_exchange, validate_symbol};

/// The symbols of a watchlist, by the names their intraday prices are stored
/// under: the same as their daily prices have.
///
/// The list must still have the name it was picked by. In another database
/// the same number can be another list.
pub(crate) fn watchlist_symbols(
    connection: &Connection,
    watchlist: &BrokerWatchlist,
) -> Result<Vec<LiveSymbolV1>, String> {
    let failed = |error: rusqlite::Error| format!("The watchlist could not be read: {error}");
    let name: Option<String> = connection
        .query_row(
            "SELECT name FROM watchlists WHERE id = ?1",
            [watchlist.id],
            |row| row.get(0),
        )
        .optional()
        .map_err(failed)?;
    if name.as_deref() != Some(watchlist.name.as_str()) {
        return Err(format!(
            "The watchlist {:?} is not in this database. Pick a watchlist again.",
            watchlist.name
        ));
    }
    let mut statement = connection
        .prepare(
            "SELECT exchange, symbol FROM watchlist_items
             WHERE watchlist_id = ?1 ORDER BY sort_order ASC, symbol ASC",
        )
        .map_err(failed)?;
    let rows = statement
        .query_map([watchlist.id], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(failed)?;
    let mut seen = std::collections::HashSet::new();
    let mut symbols = Vec::new();
    for row in rows {
        let (exchange, symbol) = row.map_err(failed)?;
        let (exchange, symbol) = (normalize_name(&exchange), normalize_name(&symbol));
        validate_exchange(&exchange)
            .and_then(|()| validate_symbol(&symbol))
            .map_err(|problem| {
                format!(
                    "A symbol of this watchlist cannot get intraday prices. {problem} Take it out of the watchlist, then choose Connect."
                )
            })?;
        if seen.insert((exchange.clone(), symbol.clone())) {
            symbols.push(LiveSymbolV1 { exchange, symbol });
        }
    }
    if symbols.is_empty() {
        return Err(format!(
            "The watchlist {:?} has no symbols.",
            watchlist.name
        ));
    }
    Ok(symbols)
}

#[cfg(test)]
#[path = "live_feed_broker_tests.rs"]
mod tests;
