//! The list of one broker, kept in a small SQLite file. It can be deleted at
//! any time: the broker gives it again.

use std::path::Path;

use eod_plugin_sdk::broker::{BrokerListedV1, BrokerSymbolKindV1};
use rusqlite::{params, params_from_iter, Connection, OpenFlags, OptionalExtension, Row};
use serde::Serialize;

use crate::failed;

/// A file of another form is made anew.
const FORM: i32 = 2;
const COLUMNS: &str = "code, name, description, kind, exchange, symbol, expiry, strike, \
                       lot_size, price_step, isin";
const MOST_WORDS: usize = 8;

pub struct SymbolList {
    connection: Connection,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ListInfo {
    /// In milliseconds since 1970.
    pub loaded_at_ms: i64,
    pub count: u64,
    /// Which plugin gave it. Another one may give another list.
    pub source: String,
}

#[derive(Clone, Debug, Default)]
pub struct Search<'a> {
    /// Every word has to be in the symbol, the broker's name or the company.
    pub text: &'a str,
    pub kind: Option<BrokerSymbolKindV1>,
    pub exchange: Option<&'a str>,
    pub limit: usize,
}

#[derive(Clone, Debug)]
pub struct Found {
    pub symbols: Vec<BrokerListedV1>,
    /// How many there are without the limit.
    pub total: u64,
}

/// Everything but letters and digits as a hyphen: AmiBroker's `M-M` for `M&M`.
pub(crate) fn with_hyphens(symbol: &str) -> String {
    let hyphen = |c: char| if c.is_alphanumeric() { c } else { '-' };
    symbol.chars().map(hyphen).collect()
}

pub(crate) fn kind_text(kind: BrokerSymbolKindV1) -> &'static str {
    match kind {
        BrokerSymbolKindV1::Share => "share",
        BrokerSymbolKindV1::Index => "index",
        BrokerSymbolKindV1::Future => "future",
        BrokerSymbolKindV1::Call => "call",
        BrokerSymbolKindV1::Put => "put",
    }
}

fn read(row: &Row) -> rusqlite::Result<BrokerListedV1> {
    let kind: String = row.get(3)?;
    let lot_size: Option<i64> = row.get(8)?;
    Ok(BrokerListedV1 {
        code: row.get(0)?,
        name: row.get(1)?,
        description: row.get(2)?,
        kind: match kind.as_str() {
            "index" => BrokerSymbolKindV1::Index,
            "future" => BrokerSymbolKindV1::Future,
            "call" => BrokerSymbolKindV1::Call,
            "put" => BrokerSymbolKindV1::Put,
            _ => BrokerSymbolKindV1::Share,
        },
        exchange: row.get(4)?,
        symbol: row.get(5)?,
        expiry: row.get(6)?,
        strike: row.get(7)?,
        lot_size: lot_size.and_then(|size| u64::try_from(size).ok()),
        price_step: row.get(9)?,
        isin: row.get(10)?,
    })
}

impl SymbolList {
    /// Takes the place of the list that was there. When something goes wrong,
    /// the old one stays.
    pub fn write(
        path: &Path,
        source: &str,
        loaded_at_ms: i64,
        symbols: &[BrokerListedV1],
    ) -> Result<(), String> {
        let failed = |error: &dyn std::fmt::Display| {
            format!("The broker's list of symbols could not be kept: {error}")
        };
        if let Some(folder) = path.parent() {
            std::fs::create_dir_all(folder).map_err(|error| failed(&error))?;
        }
        let write = || -> rusqlite::Result<()> {
            let mut connection = Connection::open(path)?;
            connection.busy_timeout(std::time::Duration::from_secs(5))?;
            let transaction = connection.transaction()?;
            transaction.execute_batch(
                "DROP TABLE IF EXISTS listed;
                 DROP TABLE IF EXISTS about;
                 CREATE TABLE about (loaded_at_ms INTEGER NOT NULL, source TEXT NOT NULL);
                 CREATE TABLE listed (
                   code TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT,
                   kind TEXT NOT NULL, exchange TEXT NOT NULL, symbol TEXT NOT NULL,
                   expiry TEXT, strike TEXT, lot_size INTEGER, price_step TEXT, isin TEXT,
                   app_symbol TEXT NOT NULL, hyphens TEXT NOT NULL, words TEXT NOT NULL,
                   -- Shares and indices, then futures, then options.
                   place INTEGER NOT NULL
                 );",
            )?;
            transaction.execute(
                "INSERT INTO about VALUES (?1, ?2)",
                params![loaded_at_ms, source],
            )?;
            {
                let mut insert = transaction.prepare(
                    "INSERT INTO listed VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15)",
                )?;
                for one in symbols {
                    let about = one.description.as_deref().unwrap_or_default();
                    let app_symbol = one.app_symbol();
                    let words = format!("{app_symbol} {} {about}", one.name).to_uppercase();
                    let place = match one.kind {
                        BrokerSymbolKindV1::Share | BrokerSymbolKindV1::Index => 0,
                        BrokerSymbolKindV1::Future => 1,
                        BrokerSymbolKindV1::Call | BrokerSymbolKindV1::Put => 2,
                    };
                    insert.execute(params![
                        one.code,
                        one.name,
                        one.description,
                        kind_text(one.kind),
                        one.exchange,
                        one.symbol,
                        one.expiry,
                        one.strike,
                        one.lot_size.and_then(|size| i64::try_from(size).ok()),
                        one.price_step,
                        one.isin,
                        app_symbol,
                        with_hyphens(&one.symbol),
                        words,
                        place,
                    ])?;
                }
            }
            transaction.execute_batch(
                "CREATE INDEX listed_name ON listed (app_symbol, exchange);
                 CREATE INDEX listed_isin ON listed (isin);
                 CREATE INDEX listed_hyphens ON listed (hyphens);",
            )?;
            transaction.pragma_update(None, "user_version", FORM)?;
            transaction.commit()
        };
        write().map_err(|error| failed(&error))
    }

    /// `None` when there is no list yet, or only one of another form.
    pub fn open(path: &Path) -> Result<Option<Self>, String> {
        if !path.is_file() {
            return Ok(None);
        }
        let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
        let connection = Connection::open_with_flags(path, flags).map_err(failed)?;
        connection
            .busy_timeout(std::time::Duration::from_secs(5))
            .map_err(failed)?;
        let form = connection.query_row("PRAGMA user_version", [], |row| row.get::<_, i32>(0));
        // A damaged file counts as none, and the next list takes its place.
        Ok((form.ok() == Some(FORM)).then_some(Self { connection }))
    }

    pub fn info(&self) -> Result<ListInfo, String> {
        let sql = "SELECT loaded_at_ms, source, (SELECT COUNT(*) FROM listed) FROM about";
        self.connection
            .query_row(sql, [], |row| {
                Ok(ListInfo {
                    loaded_at_ms: row.get(0)?,
                    source: row.get(1)?,
                    count: row.get::<_, i64>(2)?.unsigned_abs(),
                })
            })
            .map_err(failed)
    }

    fn one(&self, condition: &str, values: &[&str]) -> Result<Option<BrokerListedV1>, String> {
        // Two that fit cannot be told apart, so none is taken.
        let mut found = self.several(condition, values)?;
        Ok(if found.len() == 1 { found.pop() } else { None })
    }

    fn several(&self, condition: &str, values: &[&str]) -> Result<Vec<BrokerListedV1>, String> {
        let sql = format!("SELECT {COLUMNS} FROM listed WHERE {condition} LIMIT 2");
        let mut statement = self.connection.prepare_cached(&sql).map_err(failed)?;
        let rows = statement
            .query_map(params_from_iter(values), read)
            .map_err(failed)?;
        rows.collect::<Result<_, _>>().map_err(failed)
    }

    /// A symbol by its very name in the app. That of a contract has its last
    /// day.
    pub fn by_name(&self, exchange: &str, symbol: &str) -> Result<Option<BrokerListedV1>, String> {
        self.one("exchange = ?1 AND app_symbol = ?2", &[exchange, symbol])
    }

    pub fn by_code(&self, code: &str) -> Result<Option<BrokerListedV1>, String> {
        self.one("code = ?1", &[code])
    }

    pub(crate) fn by_isin(
        &self,
        exchange: &str,
        isin: &str,
    ) -> Result<Option<BrokerListedV1>, String> {
        self.one(
            "isin = ?2 AND exchange = ?1 AND kind = 'share'",
            &[exchange, isin],
        )
    }

    /// An index of this name on the same exchange. The app keeps the indices
    /// of `NSE` under `NSE_INDEX`.
    pub(crate) fn index_of(
        &self,
        exchange: &str,
        symbol: &str,
    ) -> Result<Option<BrokerListedV1>, String> {
        let exchange = format!("{exchange}_INDEX");
        self.one(
            "exchange = ?1 AND symbol = ?2 AND kind = 'index'",
            &[&exchange, symbol],
        )
    }

    pub(crate) fn by_hyphens(
        &self,
        exchange: &str,
        symbol: &str,
    ) -> Result<Option<BrokerListedV1>, String> {
        self.one(
            "hyphens = ?2 AND exchange = ?1 AND symbol <> ?2 AND kind = 'share'",
            &[exchange, symbol],
        )
    }

    pub fn exchanges(&self) -> Result<Vec<String>, String> {
        let sql = "SELECT DISTINCT exchange FROM listed ORDER BY exchange";
        let mut statement = self.connection.prepare(sql).map_err(failed)?;
        let rows = statement.query_map([], |row| row.get(0)).map_err(failed)?;
        rows.collect::<Result<_, _>>().map_err(failed)
    }

    /// The very symbol or name first, then those of the symbol that is the
    /// first word, then those that begin with the text, the shortest first. A
    /// symbol comes before its contracts, and these by their last day.
    pub fn search(&self, search: &Search) -> Result<Found, String> {
        let text = search.text.trim().to_uppercase();
        let mut values: Vec<String> = Vec::new();
        let mut conditions = vec!["1".to_string()];
        for word in text.split_whitespace().take(MOST_WORDS) {
            values.push(word.to_string());
            conditions.push(format!("INSTR(words, ?{}) > 0", values.len()));
        }
        if let Some(kind) = search.kind {
            values.push(kind_text(kind).to_string());
            conditions.push(format!("kind = ?{}", values.len()));
        }
        if let Some(exchange) = search.exchange {
            values.push(exchange.to_string());
            conditions.push(format!("exchange = ?{}", values.len()));
        }
        let conditions = conditions.join(" AND ");
        let total: i64 = self
            .connection
            .query_row(
                &format!("SELECT COUNT(*) FROM listed WHERE {conditions}"),
                params_from_iter(&values),
                |row| row.get(0),
            )
            .map_err(failed)?;
        let first = text.split_whitespace().next().unwrap_or_default();
        values.push(first.to_string());
        let first = values.len();
        values.push(text);
        let whole = values.len();
        let sql = format!(
            "SELECT {COLUMNS} FROM listed WHERE {conditions}
             ORDER BY (app_symbol = ?{whole} OR UPPER(name) = ?{whole}) DESC, symbol = ?{first} DESC,
                      INSTR(symbol, ?{whole}) = 1 DESC, LENGTH(symbol), symbol, place, exchange DESC,
                      expiry, CAST(strike AS REAL), kind, code
             LIMIT {}",
            search.limit
        );
        let mut statement = self.connection.prepare(&sql).map_err(failed)?;
        let rows = statement
            .query_map(params_from_iter(&values), read)
            .map_err(failed)?;
        let symbols = rows.collect::<Result<_, _>>().map_err(failed)?;
        Ok(Found {
            symbols,
            total: total.unsigned_abs(),
        })
    }

    /// Whether the file can be read at all. For the message to the user.
    pub fn is_empty(&self) -> Result<bool, String> {
        let first = self
            .connection
            .query_row("SELECT 1 FROM listed LIMIT 1", [], |_| Ok(()))
            .optional()
            .map_err(failed)?;
        Ok(first.is_none())
    }
}
