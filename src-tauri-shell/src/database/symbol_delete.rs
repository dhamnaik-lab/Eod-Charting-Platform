// Takes one symbol out of a database, on the user's word.
//
// Record: docs/changes/2026-12-29_IST_DELETE_SYMBOL.md.
//
// - Its intraday prices go, with those that a broker gave, and it goes out of
//   every watchlist, out of the symbols that were added here, and out of the
//   links to a broker's list.
// - A symbol with official or imported daily data is refused. Its history and
//   its corporate actions are not to be lost by a click, and the next daily
//   update would bring it back. Nothing here writes into `eod_data/` or
//   `eod_adjusted/`.
// - Nothing is deleted while prices come in, or while the symbol is not typed
//   again.
// - The prices go first and the names last. After an interruption the symbol is
//   still there, and deleting it again finishes the work.

use std::path::Path;

use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

use super::intraday_maintenance::{
    delete_intraday_data, read_intraday_stored_data, DeleteIntradayDataInput, IntradayStoredData,
    IntradayStoredDataInput, INTRADAY_MAINTENANCE_VERSION,
};
use super::intraday_tick_csv::normalize_name;
use super::storage_paths;

/// What a delete would remove. Nothing is written for it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SymbolDeletePreview {
    pub exchange: String,
    pub symbol: String,
    pub intraday: IntradayStoredData,
    /// The names of the watchlists that it is in.
    pub watchlists: Vec<String>,
    /// Why it cannot be deleted now.
    pub refused: Option<String>,
}

fn failed(error: rusqlite::Error) -> String {
    format!("The symbol could not be looked up: {error}")
}

fn has_table(connection: &Connection, table: &str) -> Result<bool, String> {
    connection
        .query_row(
            "SELECT EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1)",
            [table],
            |row| row.get(0),
        )
        .map_err(failed)
}

/// Whether the symbol belongs to the daily work: it has an instrument, daily
/// prices of its own, or a corporate action.
fn has_daily_data(
    database_folder: &Path,
    connection: &Connection,
    exchange: &str,
    symbol: &str,
) -> Result<bool, String> {
    if storage_paths::eod_path(database_folder, exchange, symbol)?.exists()
        || storage_paths::adjusted_eod_path(database_folder, exchange, symbol)?.exists()
    {
        return Ok(true);
    }
    for table in ["instruments", "eod_prices", "corporate_actions"] {
        if !has_table(connection, table)? {
            continue;
        }
        let sql =
            format!("SELECT EXISTS (SELECT 1 FROM {table} WHERE exchange = ?1 AND symbol = ?2)");
        let there: bool = connection
            .query_row(&sql, [exchange, symbol], |row| row.get(0))
            .map_err(failed)?;
        if there {
            return Ok(true);
        }
    }
    Ok(false)
}

/// What the user is shown before. `busy` says why nothing can be deleted at
/// this moment, such as a connected broker.
pub fn read_symbol_delete(
    database_folder: &Path,
    connection: &Connection,
    exchange: &str,
    symbol: &str,
    busy: Option<String>,
) -> Result<SymbolDeletePreview, String> {
    let intraday = read_intraday_stored_data(
        database_folder,
        connection,
        &IntradayStoredDataInput {
            version: INTRADAY_MAINTENANCE_VERSION,
            exchange: exchange.to_string(),
            symbol: symbol.to_string(),
        },
    )?;
    // As they are stored, in capitals.
    let (exchange, symbol) = (intraday.exchange.clone(), intraday.symbol.clone());
    let watchlists = if has_table(connection, "watchlist_items")? {
        connection
            .prepare(
                "SELECT watchlists.name FROM watchlist_items
                 JOIN watchlists ON watchlists.id = watchlist_items.watchlist_id
                 WHERE watchlist_items.exchange = ?1 AND watchlist_items.symbol = ?2
                 ORDER BY watchlists.name",
            )
            .and_then(|mut select| {
                select
                    .query_map([&exchange, &symbol], |row| row.get(0))?
                    .collect()
            })
            .map_err(failed)?
    } else {
        Vec::new()
    };
    let refused = if has_daily_data(database_folder, connection, &exchange, &symbol)? {
        Some(format!(
            "{symbol} on {exchange} has daily data of its own, from an official download or an import. It cannot be deleted here, so that its history is not lost."
        ))
    } else {
        busy
    };
    Ok(SymbolDeletePreview {
        exchange,
        symbol,
        intraday,
        watchlists,
        refused,
    })
}

/// Which symbol goes. `confirm_symbol` is what the user typed.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DeleteSymbolInput {
    /// The database that the user saw.
    pub database_path: String,
    pub exchange: String,
    pub symbol: String,
    pub confirm_symbol: String,
}

/// Deletes the symbol, after every check was made once more.
///
/// The caller must not hold the price-store operation lock.
pub fn delete_symbol(
    database_folder: &Path,
    connection: &Connection,
    input: &DeleteSymbolInput,
    busy: Option<String>,
) -> Result<(), String> {
    let (exchange, symbol) = (&input.exchange, &input.symbol);
    let preview = read_symbol_delete(database_folder, connection, exchange, symbol, busy)?;
    if let Some(refused) = preview.refused {
        return Err(refused);
    }
    let (exchange, symbol) = (preview.exchange, preview.symbol);
    if normalize_name(&input.confirm_symbol) != symbol {
        return Err(format!("Type {symbol} to delete it. Nothing was deleted."));
    }
    delete_intraday_data(
        database_folder,
        connection,
        &DeleteIntradayDataInput {
            version: INTRADAY_MAINTENANCE_VERSION,
            exchange: exchange.clone(),
            symbol: symbol.clone(),
            confirm_symbol: input.confirm_symbol.clone(),
        },
    )?;
    let failed = |error: rusqlite::Error| {
        format!("The prices of {symbol} are deleted, but the symbol is still there: {error}. Delete it again.")
    };
    let transaction = connection.unchecked_transaction().map_err(failed)?;
    for table in ["watchlist_items", "broker_links", "market_symbols"] {
        if has_table(&transaction, table)? {
            let sql = format!("DELETE FROM {table} WHERE exchange = ?1 AND symbol = ?2");
            transaction
                .execute(&sql, params![exchange, symbol])
                .map_err(failed)?;
        }
    }
    transaction.commit().map_err(failed)?;
    crate::runtime::log_data_path_event(
        "INFO",
        &format!("symbol-deleted exchange={exchange} symbol={symbol}"),
    );
    Ok(())
}

#[cfg(test)]
#[path = "symbol_delete_tests.rs"]
mod tests;
