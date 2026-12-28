//! How the symbols of a database fit a broker's list.
//!
//! Two tables in the user's database, made when they are first needed:
//!
//! - `market_symbols` has the symbols that the user added from a broker's
//!   list. They are apart from `instruments`, which belongs to the daily work:
//!   Bhavcopy, Corporate Actions and the daily scanner.
//! - `broker_links` has what the user decided for one broker: this symbol is
//!   that one of the list, or it is not.
//!
//! A symbol whose name is the very one of the list needs no link. That is so
//! for every contract: its name says which one it is.

use std::collections::HashMap;

use eod_plugin_sdk::broker::{BrokerListedV1, BrokerSymbolKindV1};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;

use crate::list::kind_text;
use crate::{failed, SymbolList};

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct AppSymbol {
    pub exchange: String,
    pub symbol: String,
}

impl From<&BrokerListedV1> for AppSymbol {
    fn from(listed: &BrokerListedV1) -> Self {
        Self::new(&listed.exchange, listed.app_symbol())
    }
}

impl AppSymbol {
    pub fn new(exchange: impl Into<String>, symbol: impl Into<String>) -> Self {
        Self {
            exchange: exchange.into(),
            symbol: symbol.into(),
        }
    }
}

/// What the user decided.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Link {
    /// This symbol of the list.
    To {
        /// Its name there. A code can change from one list to the next.
        listed: AppSymbol,
        name: String,
        code: String,
    },
    /// The one that was offered is another one.
    No,
}

/// Why a symbol is offered although its name is another one.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Reason {
    /// The ISIN is the same: the share was renamed.
    SameIsin,
    /// The exchange has an index of this name, and no share.
    IsAnIndex,
    /// The same but for its signs, such as `M-M` for `M&M`.
    OtherSigns,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum SymbolState {
    /// The very name is in the list.
    Known {
        name: String,
        /// The same name, but the database and the broker have two ISINs.
        isin_differs: bool,
    },
    Linked {
        name: String,
    },
    /// The user is asked whether it is this one.
    Question {
        reason: Reason,
        offered: Box<BrokerListedV1>,
    },
    /// The user said that the one that was offered is another one.
    NotTheSame,
    /// It was linked, and the list does not have that one any more.
    Gone {
        name: String,
    },
    /// A contract whose last day is over. Its prices stay.
    Expired {
        /// Such as `2026-12-29`.
        on: String,
    },
    Unknown,
}

fn has_table(connection: &Connection, table: &str) -> Result<bool, String> {
    connection
        .query_row(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1",
            [table],
            |_| Ok(()),
        )
        .optional()
        .map(|found| found.is_some())
        .map_err(failed)
}

fn make_tables(connection: &Connection) -> Result<(), String> {
    connection
        .execute_batch(
            "CREATE TABLE IF NOT EXISTS market_symbols (
               exchange TEXT NOT NULL,
               symbol TEXT NOT NULL,
               kind TEXT NOT NULL,
               name TEXT,
               underlying TEXT,
               expiry TEXT,
               strike TEXT,
               lot_size INTEGER,
               price_step TEXT,
               isin TEXT,
               added_at TEXT NOT NULL DEFAULT (datetime('now')),
               PRIMARY KEY (exchange, symbol)
             );
             CREATE TABLE IF NOT EXISTS broker_links (
               broker TEXT NOT NULL,
               exchange TEXT NOT NULL,
               symbol TEXT NOT NULL,
               -- Missing when the user said no.
               listed_exchange TEXT,
               listed_symbol TEXT,
               name TEXT,
               code TEXT,
               linked_at TEXT NOT NULL DEFAULT (datetime('now')),
               PRIMARY KEY (broker, exchange, symbol)
             );",
        )
        .map_err(failed)
}

pub type Links = HashMap<AppSymbol, Link>;

/// Everything that was decided for a broker. Nothing is made.
pub fn read_links(connection: &Connection, broker: &str) -> Result<Links, String> {
    if !has_table(connection, "broker_links")? {
        return Ok(Links::new());
    }
    let sql = "SELECT exchange, symbol, listed_exchange, listed_symbol, name, code
               FROM broker_links WHERE broker = ?1";
    let mut statement = connection.prepare(sql).map_err(failed)?;
    let rows = statement
        .query_map([broker], |row| {
            let key = AppSymbol::new(row.get::<_, String>(0)?, row.get::<_, String>(1)?);
            let listed: (Option<String>, Option<String>) = (row.get(2)?, row.get(3)?);
            let link = match listed {
                (Some(exchange), Some(symbol)) => Link::To {
                    name: row.get::<_, Option<String>>(4)?.unwrap_or_default(),
                    code: row.get::<_, Option<String>>(5)?.unwrap_or_default(),
                    listed: AppSymbol { exchange, symbol },
                },
                _ => Link::No,
            };
            Ok((key, link))
        })
        .map_err(failed)?;
    rows.collect::<Result<_, _>>().map_err(failed)
}

/// Keeps what the user decided: this symbol of the list, or with `None` that
/// the one that was offered is another one.
pub fn decide(
    connection: &Connection,
    broker: &str,
    symbol: &AppSymbol,
    listed: Option<&BrokerListedV1>,
) -> Result<(), String> {
    make_tables(connection)?;
    connection
        .execute(
            "INSERT OR REPLACE INTO broker_links
               (broker, exchange, symbol, listed_exchange, listed_symbol, name, code)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                broker,
                symbol.exchange,
                symbol.symbol,
                listed.map(|one| &one.exchange),
                listed.map(BrokerListedV1::app_symbol),
                listed.map(|one| &one.name),
                listed.map(|one| &one.code),
            ],
        )
        .map(|_| ())
        .map_err(failed)
}

/// Takes a decision back. The user is asked again.
pub fn undo(connection: &Connection, broker: &str, symbol: &AppSymbol) -> Result<(), String> {
    if !has_table(connection, "broker_links")? {
        return Ok(());
    }
    connection
        .execute(
            "DELETE FROM broker_links WHERE broker = ?1 AND exchange = ?2 AND symbol = ?3",
            params![broker, symbol.exchange, symbol.symbol],
        )
        .map(|_| ())
        .map_err(failed)
}

/// The ISIN that the database has, from the daily work or from an earlier list.
pub fn isin_of(connection: &Connection, symbol: &AppSymbol) -> Result<Option<String>, String> {
    for table in ["instruments", "market_symbols"] {
        if !has_table(connection, table)? {
            continue;
        }
        let sql = format!("SELECT isin FROM {table} WHERE exchange = ?1 AND symbol = ?2");
        let isin: Option<Option<String>> = connection
            .query_row(&sql, [&symbol.exchange, &symbol.symbol], |row| row.get(0))
            .optional()
            .map_err(failed)?;
        let isin = isin.flatten().map(|isin| isin.trim().to_string());
        if let Some(isin) = isin.filter(|isin| !isin.is_empty()) {
            return Ok(Some(isin));
        }
    }
    Ok(None)
}

/// How one symbol fits the list. `isin` is the one the database has.
pub fn state_of(
    list: &SymbolList,
    symbol: &AppSymbol,
    isin: Option<&str>,
    link: Option<&Link>,
) -> Result<SymbolState, String> {
    if let Some(Link::To { listed, name, .. }) = link {
        let found = list.by_name(&listed.exchange, &listed.symbol)?;
        return Ok(match found {
            Some(found) => SymbolState::Linked { name: found.name },
            None => SymbolState::Gone { name: name.clone() },
        });
    }
    let (exchange, name) = (symbol.exchange.as_str(), symbol.symbol.as_str());
    if let Some(found) = list.by_name(exchange, name)? {
        let isin_differs =
            matches!((isin, &found.isin), (Some(ours), Some(theirs)) if ours != theirs);
        return Ok(SymbolState::Known {
            name: found.name,
            isin_differs,
        });
    }
    if link == Some(&Link::No) {
        return Ok(SymbolState::NotTheSame);
    }
    let same_isin = match isin {
        Some(isin) => list.by_isin(exchange, isin)?,
        None => None,
    };
    let offered = match same_isin {
        Some(found) => Some((Reason::SameIsin, found)),
        None => match list.index_of(exchange, name)? {
            Some(found) => Some((Reason::IsAnIndex, found)),
            None => list
                .by_hyphens(exchange, name)?
                .map(|found| (Reason::OtherSigns, found)),
        },
    };
    Ok(match offered {
        Some((reason, offered)) => SymbolState::Question {
            reason,
            offered: Box::new(offered),
        },
        None => SymbolState::Unknown,
    })
}

/// The broker's code for each symbol that the user has linked, and `None` for
/// all others: those are known by their names, or not at all.
///
/// A linked symbol that the list does not have any more gets none either. Its
/// old code could mean another one now.
pub fn codes(
    links: &Links,
    list: Option<&SymbolList>,
    symbols: &[AppSymbol],
) -> Result<Vec<Option<String>>, String> {
    symbols
        .iter()
        .map(|symbol| match (links.get(symbol), list) {
            (Some(Link::To { listed, .. }), Some(list)) => {
                let found = list.by_name(&listed.exchange, &listed.symbol)?;
                Ok(found.map(|found| found.code))
            }
            // Without a list, the plugin itself says whether the code is good.
            (Some(Link::To { code, .. }), None) => Ok(Some(code.clone())),
            _ => Ok(None),
        })
        .collect()
}

/// Whether the database has a symbol of this name, from wherever.
pub fn is_there(connection: &Connection, symbol: &AppSymbol) -> Result<bool, String> {
    for table in ["instruments", "market_symbols", "intraday_partition_state"] {
        if !has_table(connection, table)? {
            continue;
        }
        let sql = format!("SELECT 1 FROM {table} WHERE exchange = ?1 AND symbol = ?2 LIMIT 1");
        let found = connection
            .query_row(&sql, [&symbol.exchange, &symbol.symbol], |_| Ok(()))
            .optional()
            .map_err(failed)?;
        if found.is_some() {
            return Ok(true);
        }
    }
    Ok(false)
}

/// The last day of a contract that was added here, when it is before `today`.
/// Both are days such as `2026-12-29`.
pub fn expired_on(
    connection: &Connection,
    symbol: &AppSymbol,
    today: &str,
) -> Result<Option<String>, String> {
    if !has_table(connection, "market_symbols")? {
        return Ok(None);
    }
    connection
        .query_row(
            "SELECT expiry FROM market_symbols
             WHERE exchange = ?1 AND symbol = ?2 AND expiry < ?3",
            [symbol.exchange.as_str(), &symbol.symbol, today],
            |row| row.get(0),
        )
        .optional()
        .map_err(failed)
}

/// What a symbol is that was added here. `None` for one that came another way,
/// such as a share with prices of its own.
pub fn kind_of(
    connection: &Connection,
    symbol: &AppSymbol,
) -> Result<Option<BrokerSymbolKindV1>, String> {
    use BrokerSymbolKindV1::{Call, Future, Index, Put, Share};
    if !has_table(connection, "market_symbols")? {
        return Ok(None);
    }
    let text: Option<String> = connection
        .query_row(
            "SELECT kind FROM market_symbols WHERE exchange = ?1 AND symbol = ?2",
            [&symbol.exchange, &symbol.symbol],
            |row| row.get(0),
        )
        .optional()
        .map_err(failed)?;
    let kinds = [Share, Index, Future, Call, Put];
    Ok(text.and_then(|text| kinds.into_iter().find(|kind| kind_text(*kind) == text)))
}

/// Adds a symbol of the list under its own name. False when the database has it
/// already; then nothing is changed.
pub fn add(connection: &Connection, listed: &BrokerListedV1) -> Result<bool, String> {
    let symbol = AppSymbol::from(listed);
    if is_there(connection, &symbol)? {
        return Ok(false);
    }
    make_tables(connection)?;
    connection
        .execute(
            "INSERT INTO market_symbols
               (exchange, symbol, kind, name, underlying, expiry, strike, lot_size, price_step, isin)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                symbol.exchange,
                symbol.symbol,
                kind_text(listed.kind),
                listed.description.as_ref().unwrap_or(&listed.name),
                listed.kind.is_contract().then_some(&listed.symbol),
                listed.expiry,
                listed.strike,
                listed.lot_size.and_then(|size| i64::try_from(size).ok()),
                listed.price_step,
                listed.isin,
            ],
        )
        .map(|_| true)
        .map_err(failed)
}

/// Takes out a symbol that was added here. Its prices, if it has any, stay,
/// and so does every symbol that came another way.
pub fn remove(connection: &Connection, symbol: &AppSymbol) -> Result<bool, String> {
    if !has_table(connection, "market_symbols")? {
        return Ok(false);
    }
    connection
        .execute(
            "DELETE FROM market_symbols WHERE exchange = ?1 AND symbol = ?2",
            [&symbol.exchange, &symbol.symbol],
        )
        .map(|count| count > 0)
        .map_err(failed)
}

/// A symbol that was added here, for the symbol search of the app.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Added {
    pub symbol: AppSymbol,
    pub name: Option<String>,
    pub isin: Option<String>,
}

/// The symbols that were added here, in the order of their names. `text` has
/// to be in the symbol or its name.
pub fn added(
    connection: &Connection,
    text: Option<&str>,
    exchange: Option<&str>,
    limit: usize,
) -> Result<Vec<Added>, String> {
    if !has_table(connection, "market_symbols")? {
        return Ok(Vec::new());
    }
    let sql = "SELECT exchange, symbol, name, isin FROM market_symbols
               WHERE (?1 = '' OR INSTR(symbol, ?1) > 0 OR INSTR(UPPER(COALESCE(name, '')), ?1) > 0)
                 AND (?2 = '' OR exchange = ?2)
               ORDER BY symbol, exchange LIMIT ?3";
    let mut statement = connection.prepare(sql).map_err(failed)?;
    let text = text.unwrap_or_default().trim().to_uppercase();
    let rows = statement
        .query_map(
            params![
                text,
                exchange.unwrap_or_default(),
                i64::try_from(limit).unwrap_or(i64::MAX)
            ],
            |row| {
                Ok(Added {
                    symbol: AppSymbol::new(row.get::<_, String>(0)?, row.get::<_, String>(1)?),
                    name: row.get(2)?,
                    isin: row.get(3)?,
                })
            },
        )
        .map_err(failed)?;
    rows.collect::<Result<_, _>>().map_err(failed)
}
