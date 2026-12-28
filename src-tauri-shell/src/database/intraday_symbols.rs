// Which symbols have intraday data, and how fine it is (IEOD-01, phase I6).
//
// A symbol that was only ever imported as ticks or 1-minute bars has no row in
// `instruments`, so the symbol search and the daily chart never saw it. This
// file answers two questions for them, and writes nothing:
//
// - which stored intraday symbols have no instrument row (the symbol search
//   adds them to its results);
// - what the finest stored data of one symbol is (the time frame menu shows a
//   finer entry as unavailable, with the reason).
//
// Nothing here names a market. The exchange name is the text the user typed
// at import.

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::path::Path;

use super::broker_seconds::second_file_days;
use super::intraday_bar_store::{bar_file_months, PARTITION_STORE_BARS};
use super::intraday_format::{civil_from_days, utc_day_number};
use super::intraday_history::tick_file_days;
use super::intraday_store::PARTITION_STORE_TICKS;
use super::intraday_tick_csv::{normalize_name, validate_exchange, validate_symbol};
use super::intraday_time::{TimeFrame, TimeFrameUnit};

/// The version of the coverage read. A request with another version is refused.
pub const INTRADAY_COVERAGE_VERSION: u32 = 1;

/// The most intraday-only symbols one search or list adds.
pub const MAX_INTRADAY_ONLY_SYMBOLS: usize = 5_000;

const PARTITION_STATE_TABLE: &str = "intraday_partition_state";

/// A stored intraday symbol that has no row in `instruments`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IntradayOnlySymbol {
    pub exchange: String,
    pub symbol: String,
    /// The time of its newest stored trade or bar, in UTC microseconds.
    pub last_time_us: i64,
}

impl IntradayOnlySymbol {
    /// The UTC date of the newest stored trade or bar, as `YYYY-MM-DD`.
    pub fn last_utc_date(&self) -> Option<String> {
        let (year, month, day) = civil_from_days(utc_day_number(self.last_time_us).ok()?);
        Some(format!("{year:04}-{month:02}-{day:02}"))
    }
}

pub(super) fn table_exists(connection: &Connection, table: &str) -> Result<bool, String> {
    connection
        .query_row(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?",
            params![table],
            |_| Ok(()),
        )
        .optional()
        .map(|row| row.is_some())
        .map_err(|error| format!("Cannot read the list of tables: {error}"))
}

/// The stored intraday symbols that have no row in `instruments`, in symbol
/// order.
///
/// - `query`: when given, only symbols that contain this text, without regard
///   to case.
/// - `exchanges`: when not empty, only these exchange names.
///
/// A database that never held intraday data has no partition table; the
/// answer is then empty. Nothing is created.
pub fn list_intraday_only_symbols(
    connection: &Connection,
    query: Option<&str>,
    exchanges: &[&str],
    limit: usize,
) -> Result<Vec<IntradayOnlySymbol>, String> {
    if limit == 0 || !table_exists(connection, PARTITION_STATE_TABLE)? {
        return Ok(Vec::new());
    }
    let has_instruments = table_exists(connection, "instruments")?;
    let needle = query
        .map(|text| text.trim().to_uppercase())
        .filter(|text| !text.is_empty());
    let known = if has_instruments {
        "AND NOT EXISTS (
           SELECT 1 FROM instruments i
           WHERE i.exchange = p.exchange AND i.symbol = p.symbol
         )"
    } else {
        ""
    };
    let sql = format!(
        "SELECT p.exchange, p.symbol, MAX(p.last_time_us)
         FROM {PARTITION_STATE_TABLE} p
         WHERE p.store IN (?1, ?2)
           AND (?3 IS NULL OR INSTR(UPPER(p.symbol), ?3) > 0)
           {known}
         GROUP BY p.exchange, p.symbol
         ORDER BY p.symbol ASC, p.exchange ASC"
    );
    let mut statement = connection
        .prepare(&sql)
        .map_err(|error| format!("Cannot list the intraday symbols: {error}"))?;
    let rows = statement
        .query_map(
            params![PARTITION_STORE_TICKS, PARTITION_STORE_BARS, needle],
            |row| {
                Ok(IntradayOnlySymbol {
                    exchange: row.get(0)?,
                    symbol: row.get(1)?,
                    last_time_us: row.get(2)?,
                })
            },
        )
        .map_err(|error| format!("Cannot list the intraday symbols: {error}"))?;
    let mut symbols = Vec::new();
    for row in rows {
        let symbol = row.map_err(|error| format!("Cannot list the intraday symbols: {error}"))?;
        if !exchanges.is_empty()
            && !exchanges
                .iter()
                .any(|exchange| exchange.eq_ignore_ascii_case(&symbol.exchange))
        {
            continue;
        }
        symbols.push(symbol);
        if symbols.len() >= limit.min(MAX_INTRADAY_ONLY_SYMBOLS) {
            break;
        }
    }
    Ok(symbols)
}

/// One request for the intraday coverage of a symbol.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct IntradayCoverageInput {
    pub version: u32,
    pub symbol: String,
    pub exchange: String,
}

/// What intraday data one symbol has.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IntradayCoverage {
    pub version: u32,
    pub symbol: String,
    pub exchange: String,
    /// `1t` when the symbol has ticks, else `1s` when it has 1-second bars, `1m`
    /// when it has only 1-minute bars, none when it has none of them. The same rule as the history read.
    pub finest_time_frame: Option<String>,
    pub has_ticks: bool,
    pub has_minute_bars: bool,
}

/// Reads what intraday files one symbol has. It looks at the files, as the
/// history read does, so the two always agree. Nothing is created.
pub fn read_intraday_coverage(
    database_folder: &Path,
    input: &IntradayCoverageInput,
) -> Result<IntradayCoverage, String> {
    if input.version != INTRADAY_COVERAGE_VERSION {
        return Err(format!(
            "Unsupported intraday coverage version {}; this build reads version {INTRADAY_COVERAGE_VERSION}.",
            input.version
        ));
    }
    let symbol = normalize_name(&input.symbol);
    let exchange = normalize_name(&input.exchange);
    validate_symbol(&symbol)?;
    validate_exchange(&exchange)?;
    let has_ticks = !tick_file_days(database_folder, &exchange, &symbol)?.is_empty();
    let has_minute_bars = !bar_file_months(database_folder, &exchange, &symbol)?.is_empty();
    let finest_time_frame = if has_ticks {
        Some(TimeFrame::new(1, TimeFrameUnit::Tick)?.to_text())
    } else if !second_file_days(database_folder, &exchange, &symbol)?.is_empty() {
        Some(TimeFrame::new(1, TimeFrameUnit::Second)?.to_text())
    } else if has_minute_bars {
        Some(TimeFrame::new(1, TimeFrameUnit::Minute)?.to_text())
    } else {
        None
    };
    Ok(IntradayCoverage {
        version: INTRADAY_COVERAGE_VERSION,
        symbol,
        exchange,
        finest_time_frame,
        has_ticks,
        has_minute_bars,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::intraday_store::ensure_partition_state_table;
    use std::fs;

    fn database() -> Connection {
        let connection = Connection::open_in_memory().unwrap();
        connection
            .execute_batch(
                "CREATE TABLE instruments (
                   symbol TEXT NOT NULL,
                   exchange TEXT NOT NULL,
                   PRIMARY KEY(symbol, exchange)
                 );",
            )
            .unwrap();
        connection
    }

    fn add_partition(
        connection: &Connection,
        exchange: &str,
        symbol: &str,
        store: &str,
        partition: &str,
        last_time_us: i64,
    ) {
        connection
            .execute(
                "INSERT INTO intraday_partition_state
                   (exchange, symbol, store, partition_name, record_count, first_time_us,
                    last_time_us, crc32, price_scale, size_scale)
                 VALUES (?, ?, ?, ?, 1, 0, ?, 0, 100, 1)",
                params![exchange, symbol, store, partition, last_time_us],
            )
            .unwrap();
    }

    #[test]
    fn a_database_without_intraday_data_lists_nothing_and_creates_nothing() {
        let connection = database();
        assert_eq!(
            list_intraday_only_symbols(&connection, None, &[], 100).unwrap(),
            Vec::new()
        );
        assert!(!table_exists(&connection, PARTITION_STATE_TABLE).unwrap());
    }

    #[test]
    fn symbols_without_an_instrument_row_are_listed_once_with_their_newest_time() {
        let connection = database();
        ensure_partition_state_table(&connection).unwrap();
        // 2026-10-05 00:00:00 UTC and one day later, in microseconds.
        let first_day = 1_791_158_400_000_000_i64;
        let second_day = first_day + 86_400_000_000;
        add_partition(
            &connection,
            "CRYPTO",
            "BTCUSD",
            "ticks",
            "20261005",
            first_day + 5,
        );
        add_partition(
            &connection,
            "CRYPTO",
            "BTCUSD",
            "ticks",
            "20261006",
            second_day + 7,
        );
        add_partition(
            &connection,
            "CRYPTO",
            "BTCUSD",
            "bars_1m",
            "202610",
            second_day,
        );
        add_partition(
            &connection,
            "CRYPTO",
            "BTCUSD",
            "daily_built",
            "daily",
            second_day,
        );
        add_partition(
            &connection,
            "NSE",
            "BANKNIFTY",
            "bars_1m",
            "202610",
            first_day,
        );
        add_partition(
            &connection,
            "NSE",
            "RELIANCE",
            "bars_1m",
            "202610",
            first_day,
        );
        connection
            .execute(
                "INSERT INTO instruments (symbol, exchange) VALUES ('RELIANCE', 'NSE')",
                [],
            )
            .unwrap();

        let listed = list_intraday_only_symbols(&connection, None, &[], 100).unwrap();
        assert_eq!(
            listed,
            vec![
                IntradayOnlySymbol {
                    exchange: "NSE".to_string(),
                    symbol: "BANKNIFTY".to_string(),
                    last_time_us: first_day,
                },
                IntradayOnlySymbol {
                    exchange: "CRYPTO".to_string(),
                    symbol: "BTCUSD".to_string(),
                    last_time_us: second_day + 7,
                },
            ]
        );
        assert_eq!(listed[1].last_utc_date().as_deref(), Some("2026-10-06"));
    }

    #[test]
    fn a_symbol_that_has_only_a_built_daily_row_is_not_listed() {
        let connection = database();
        ensure_partition_state_table(&connection).unwrap();
        add_partition(&connection, "X", "ONLYDAILY", "daily_built", "daily", 1);
        assert_eq!(
            list_intraday_only_symbols(&connection, None, &[], 100).unwrap(),
            Vec::new()
        );
    }

    #[test]
    fn the_query_the_exchanges_and_the_limit_narrow_the_list() {
        let connection = database();
        ensure_partition_state_table(&connection).unwrap();
        add_partition(&connection, "CRYPTO", "BTCUSD", "ticks", "20261005", 10);
        add_partition(&connection, "CRYPTO", "ETHUSD", "ticks", "20261005", 10);
        add_partition(&connection, "NSE", "BANKNIFTY", "bars_1m", "202610", 10);

        let names = |query: Option<&str>, exchanges: &[&str], limit: usize| -> Vec<String> {
            list_intraday_only_symbols(&connection, query, exchanges, limit)
                .unwrap()
                .into_iter()
                .map(|symbol| symbol.symbol)
                .collect()
        };
        assert_eq!(names(Some("usd"), &[], 100), vec!["BTCUSD", "ETHUSD"]);
        assert_eq!(
            names(Some("  "), &[], 100),
            vec!["BANKNIFTY", "BTCUSD", "ETHUSD"]
        );
        assert_eq!(names(None, &["nse"], 100), vec!["BANKNIFTY"]);
        assert_eq!(
            names(None, &["NSE", "CRYPTO"], 2),
            vec!["BANKNIFTY", "BTCUSD"]
        );
        assert_eq!(names(None, &[], 0), Vec::<String>::new());
        assert_eq!(names(Some("NIFTY50"), &[], 100), Vec::<String>::new());
    }

    #[test]
    fn a_database_without_an_instruments_table_lists_every_stored_symbol() {
        let connection = Connection::open_in_memory().unwrap();
        ensure_partition_state_table(&connection).unwrap();
        add_partition(&connection, "CRYPTO", "BTCUSD", "ticks", "20261005", 10);
        assert_eq!(
            list_intraday_only_symbols(&connection, None, &[], 100)
                .unwrap()
                .len(),
            1
        );
    }

    fn coverage(folder: &Path, symbol: &str, exchange: &str) -> IntradayCoverage {
        read_intraday_coverage(
            folder,
            &IntradayCoverageInput {
                version: INTRADAY_COVERAGE_VERSION,
                symbol: symbol.to_string(),
                exchange: exchange.to_string(),
            },
        )
        .unwrap()
    }

    #[test]
    fn coverage_follows_the_stored_files() {
        let folder = tempfile::tempdir().unwrap();
        let none = coverage(folder.path(), " btcusd ", "crypto");
        assert_eq!(none.symbol, "BTCUSD");
        assert_eq!(none.exchange, "CRYPTO");
        assert_eq!(none.finest_time_frame, None);
        assert!(!none.has_ticks && !none.has_minute_bars);
        assert!(
            !folder.path().join("intraday").exists(),
            "a coverage read creates nothing"
        );

        let bars = folder.path().join("intraday/bars_1m/CRYPTO/BTCUSD");
        fs::create_dir_all(&bars).unwrap();
        fs::write(bars.join("202610.ibr"), b"").unwrap();
        let minute = coverage(folder.path(), "BTCUSD", "CRYPTO");
        assert_eq!(minute.finest_time_frame.as_deref(), Some("1m"));
        assert!(!minute.has_ticks && minute.has_minute_bars);

        let ticks = folder.path().join("intraday/ticks/CRYPTO/BTCUSD/2026");
        fs::create_dir_all(&ticks).unwrap();
        fs::write(ticks.join("20261005.tkt"), b"").unwrap();
        let tick = coverage(folder.path(), "BTCUSD", "CRYPTO");
        assert_eq!(tick.finest_time_frame.as_deref(), Some("1t"));
        assert!(tick.has_ticks && tick.has_minute_bars);
    }

    #[test]
    fn coverage_refuses_another_version_and_unsafe_names() {
        let folder = tempfile::tempdir().unwrap();
        let read = |version: u32, symbol: &str, exchange: &str| {
            read_intraday_coverage(
                folder.path(),
                &IntradayCoverageInput {
                    version,
                    symbol: symbol.to_string(),
                    exchange: exchange.to_string(),
                },
            )
        };
        assert!(read(2, "BTCUSD", "CRYPTO")
            .unwrap_err()
            .contains("version 2"));
        assert!(read(1, "", "CRYPTO").is_err());
        assert!(read(1, "../BTCUSD", "CRYPTO").is_err());
        assert!(read(1, "BTCUSD", "A/B").is_err());
    }
}
