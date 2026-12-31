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

use eod_symbols::links::added;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::Path;
use tauri::AppHandle;

use super::binary_eod::DEFAULT_SCALE;
use super::broker_seconds::second_file_days;
use super::exchanges::{is_reparse_or_symlink, validate_exchange_identifier};
use super::intraday_bar_store::{bar_file_months, PARTITION_STORE_BARS};
use super::intraday_format::{civil_from_days, utc_day_number, INTRADAY_DEFAULT_SIZE_SCALE};
use super::intraday_history::tick_file_days;
use super::intraday_store::PARTITION_STORE_TICKS;
use super::intraday_tick_csv::{normalize_name, validate_exchange, validate_symbol};
use super::intraday_time::{TimeFrame, TimeFrameUnit};
use super::storage_paths;
use super::{open_read_only_connection_for_folder, resolve_active_database_folder, AppResult};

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

/// Filter options for listing all symbols visible in Quote Editor.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuoteEditorSymbolFilter {
    pub query: Option<String>,
    pub exchange: Option<String>,
    pub store_filter: Option<String>,
    pub include_inactive: Option<bool>,
    pub watchlist_id: Option<i64>,
    pub limit: Option<usize>,
}

/// Unified symbol entry across SQLite, EOD binary stores, intraday stores, and Symbol Manager links.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuoteEditorSymbolEntry {
    pub symbol: String,
    pub exchange: String,
    pub name: String,
    pub is_active: bool,
    pub has_eod: bool,
    pub has_adjusted: bool,
    pub has_broker_daily: bool,
    pub has_bars_1m: bool,
    pub has_bars_1s: bool,
    pub has_ticks: bool,
    pub price_scale: u32,
    pub size_scale: u32,
    pub first_date: Option<String>,
    pub last_date: Option<String>,
}

fn format_utc_date(time_us: i64) -> Option<String> {
    let (year, month, day) = civil_from_days(utc_day_number(time_us).ok()?);
    Some(format!("{year:04}-{month:02}-{day:02}"))
}

fn merge_min_date(slot: &mut Option<String>, candidate: String) {
    match slot {
        Some(existing) if existing.as_str() <= candidate.as_str() => {}
        _ => *slot = Some(candidate),
    }
}

fn merge_max_date(slot: &mut Option<String>, candidate: String) {
    match slot {
        Some(existing) if existing.as_str() >= candidate.as_str() => {}
        _ => *slot = Some(candidate),
    }
}

fn upsert_quote_editor_entry(
    entries: &mut BTreeMap<(String, String), QuoteEditorSymbolEntry>,
    exchange: String,
    symbol: String,
) -> &mut QuoteEditorSymbolEntry {
    entries
        .entry((exchange.clone(), symbol.clone()))
        .or_insert_with(|| QuoteEditorSymbolEntry {
            symbol,
            exchange,
            name: String::new(),
            is_active: true,
            has_eod: false,
            has_adjusted: false,
            has_broker_daily: false,
            has_bars_1m: false,
            has_bars_1s: false,
            has_ticks: false,
            price_scale: DEFAULT_SCALE,
            size_scale: INTRADAY_DEFAULT_SIZE_SCALE,
            first_date: None,
            last_date: None,
        })
}

fn scan_eod_store_symbols(folder: &Path, root_parts: &[&str]) -> AppResult<Vec<(String, String)>> {
    let root = storage_paths::directory(folder, root_parts)?;
    let mut found = Vec::new();
    let exchanges = match fs::read_dir(&root) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(found),
        Err(error) => return Err(format!("Cannot list {}: {error}", root.display())),
    };
    for ex_entry in exchanges {
        let ex_entry = ex_entry.map_err(|error| error.to_string())?;
        let ex_path = ex_entry.path();
        let ex_meta = fs::symlink_metadata(&ex_path).map_err(|error| error.to_string())?;
        if !ex_meta.is_dir() || is_reparse_or_symlink(&ex_meta) {
            continue;
        }
        let Some(ex_name) = ex_entry.file_name().to_str().map(str::to_owned) else {
            continue;
        };
        let Ok(exchange) = validate_exchange_identifier(&ex_name) else {
            continue;
        };
        let files = match fs::read_dir(&ex_path) {
            Ok(entries) => entries,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => return Err(format!("Cannot list {}: {error}", ex_path.display())),
        };
        for file_entry in files {
            let file_entry = file_entry.map_err(|error| error.to_string())?;
            let file_path = file_entry.path();
            let file_meta = fs::symlink_metadata(&file_path).map_err(|error| error.to_string())?;
            if !file_meta.is_file() || is_reparse_or_symlink(&file_meta) {
                continue;
            }
            if file_path.extension().and_then(|ext| ext.to_str()) != Some("eod") {
                continue;
            }
            let Some(stem) = file_path.file_stem().and_then(|s| s.to_str()) else {
                continue;
            };
            let symbol = normalize_name(stem);
            if !symbol.is_empty() {
                found.push((exchange.clone(), symbol));
            }
        }
    }
    Ok(found)
}

fn matches_store_filter(entry: &QuoteEditorSymbolEntry, store_filter: Option<&str>) -> bool {
    match store_filter {
        None => true,
        Some("daily_raw") => entry.has_eod,
        Some("daily_adj") => entry.has_adjusted,
        Some("broker_daily") => entry.has_broker_daily,
        Some("bars_1m") => entry.has_bars_1m,
        Some("bars_1s") => entry.has_bars_1s,
        Some("ticks") => entry.has_ticks,
        _ => false,
    }
}

pub fn list_quote_editor_symbols_internal(
    connection: &Connection,
    folder_path: Option<&Path>,
    filter: &QuoteEditorSymbolFilter,
) -> AppResult<Vec<QuoteEditorSymbolEntry>> {
    let exchange_filter = match filter.exchange.as_deref().map(str::trim) {
        None | Some("") => None,
        Some(raw) if raw.eq_ignore_ascii_case("ALL") => None,
        Some(raw) => Some(validate_exchange_identifier(raw)?),
    };
    let store_filter = match filter.store_filter.as_deref().map(str::trim) {
        None | Some("") => None,
        Some(raw) if raw.eq_ignore_ascii_case("ALL") => None,
        Some(raw) => {
            let normalized = raw.to_ascii_lowercase();
            match normalized.as_str() {
                "daily_raw" | "daily_adj" | "broker_daily" | "bars_1m" | "bars_1s" | "ticks" => {
                    Some(normalized)
                }
                _ => {
                    return Err(format!("Unsupported Quote Editor store filter: {raw}"));
                }
            }
        }
    };
    let watchlist_members = if let Some(watchlist_id) = filter.watchlist_id {
        if !table_exists(connection, "watchlist_items")? {
            return Ok(Vec::new());
        }
        let mut statement = connection
            .prepare("SELECT exchange, symbol FROM watchlist_items WHERE watchlist_id = ?1")
            .map_err(|error| error.to_string())?;
        let members = statement
            .query_map([watchlist_id], |row| {
                let exchange: String = row.get(0)?;
                let symbol: String = row.get(1)?;
                Ok((normalize_name(&exchange), normalize_name(&symbol)))
            })
            .map_err(|error| error.to_string())?
            .collect::<Result<HashSet<_>, _>>()
            .map_err(|error| error.to_string())?;
        if members.is_empty() {
            return Ok(Vec::new());
        }
        Some(members)
    } else {
        None
    };

    let mut entries: BTreeMap<(String, String), QuoteEditorSymbolEntry> = BTreeMap::new();

    if table_exists(connection, "instruments")? {
        let mut pragma = connection
            .prepare("PRAGMA table_info(instruments)")
            .map_err(|error| error.to_string())?;
        let columns = pragma
            .query_map([], |row| row.get::<_, String>(1))
            .map_err(|error| error.to_string())?
            .collect::<Result<HashSet<_>, _>>()
            .map_err(|error| error.to_string())?;
        let name_expr = if columns.contains("name") {
            "COALESCE(name, '')"
        } else {
            "''"
        };
        let active_expr = if columns.contains("is_active") {
            "COALESCE(is_active, 1)"
        } else {
            "1"
        };
        let sql = format!("SELECT symbol, exchange, {name_expr}, {active_expr} FROM instruments");
        let mut statement = connection
            .prepare(&sql)
            .map_err(|error| error.to_string())?;
        let rows = statement
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, i64>(3)? != 0,
                ))
            })
            .map_err(|error| error.to_string())?;
        for row in rows {
            let (raw_symbol, raw_exchange, name, is_active) =
                row.map_err(|error| error.to_string())?;
            let symbol = normalize_name(&raw_symbol);
            let exchange = normalize_name(&raw_exchange);
            if symbol.is_empty() || exchange.is_empty() {
                continue;
            }
            let entry = upsert_quote_editor_entry(&mut entries, exchange, symbol);
            if !name.trim().is_empty() {
                entry.name = name;
            }
            entry.is_active = is_active;
        }
    }

    if table_exists(connection, "eod_prices")? {
        let mut statement = connection
            .prepare(
                "SELECT exchange, symbol, MIN(date), MAX(date)
                 FROM eod_prices
                 GROUP BY exchange, symbol",
            )
            .map_err(|error| error.to_string())?;
        let rows = statement
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, Option<String>>(2)?,
                    row.get::<_, Option<String>>(3)?,
                ))
            })
            .map_err(|error| error.to_string())?;
        for row in rows {
            let (raw_exchange, raw_symbol, first_date, last_date) =
                row.map_err(|error| error.to_string())?;
            let exchange = normalize_name(&raw_exchange);
            let symbol = normalize_name(&raw_symbol);
            if symbol.is_empty() || exchange.is_empty() {
                continue;
            }
            let entry = upsert_quote_editor_entry(&mut entries, exchange, symbol);
            entry.has_eod = true;
            if let Some(first) = first_date.filter(|d| !d.trim().is_empty()) {
                merge_min_date(&mut entry.first_date, first);
            }
            if let Some(last) = last_date.filter(|d| !d.trim().is_empty()) {
                merge_max_date(&mut entry.last_date, last);
            }
        }
    }

    if let Some(folder) = folder_path {
        for (exchange, symbol) in scan_eod_store_symbols(folder, &["eod_data"])? {
            let entry = upsert_quote_editor_entry(&mut entries, exchange, symbol);
            entry.has_eod = true;
        }
        for (exchange, symbol) in scan_eod_store_symbols(folder, &["eod_adjusted"])? {
            let entry = upsert_quote_editor_entry(&mut entries, exchange, symbol);
            entry.has_adjusted = true;
        }
        for (exchange, symbol) in scan_eod_store_symbols(folder, &["intraday", "broker_daily"])? {
            let entry = upsert_quote_editor_entry(&mut entries, exchange, symbol);
            entry.has_broker_daily = true;
        }
    }

    if table_exists(connection, PARTITION_STATE_TABLE)? {
        let mut statement = connection
            .prepare(
                "SELECT exchange, symbol, store, MIN(first_time_us), MAX(last_time_us),
                        MAX(price_scale), MAX(size_scale)
                 FROM intraday_partition_state
                 WHERE store IN ('ticks', 'bars_1m', 'bars_1s')
                 GROUP BY exchange, symbol, store",
            )
            .map_err(|error| error.to_string())?;
        let rows = statement
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, i64>(3)?,
                    row.get::<_, i64>(4)?,
                    row.get::<_, i64>(5)?,
                    row.get::<_, i64>(6)?,
                ))
            })
            .map_err(|error| error.to_string())?;
        for row in rows {
            let (raw_exchange, raw_symbol, store, first_us, last_us, price_scale, size_scale) =
                row.map_err(|error| error.to_string())?;
            let exchange = normalize_name(&raw_exchange);
            let symbol = normalize_name(&raw_symbol);
            if symbol.is_empty() || exchange.is_empty() {
                continue;
            }
            let entry = upsert_quote_editor_entry(&mut entries, exchange, symbol);
            match store.as_str() {
                "ticks" => entry.has_ticks = true,
                "bars_1m" => entry.has_bars_1m = true,
                "bars_1s" => entry.has_bars_1s = true,
                _ => {}
            }
            if !entry.has_eod && price_scale > 0 {
                entry.price_scale = price_scale as u32;
            }
            if size_scale > 0 {
                entry.size_scale = size_scale as u32;
            }
            if let Some(first) = format_utc_date(first_us) {
                merge_min_date(&mut entry.first_date, first);
            }
            if let Some(last) = format_utc_date(last_us) {
                merge_max_date(&mut entry.last_date, last);
            }
        }
    }

    for item in added(connection, None, None, 50_000)? {
        let exchange = normalize_name(&item.symbol.exchange);
        let symbol = normalize_name(&item.symbol.symbol);
        if symbol.is_empty() || exchange.is_empty() {
            continue;
        }
        let entry = upsert_quote_editor_entry(&mut entries, exchange, symbol);
        if entry.name.trim().is_empty() {
            if let Some(name) = item.name.filter(|n| !n.trim().is_empty()) {
                entry.name = name;
            }
        }
    }

    let include_inactive = filter.include_inactive.unwrap_or(false);
    let needle = filter
        .query
        .as_deref()
        .map(|text| text.trim().to_uppercase())
        .filter(|text| !text.is_empty());
    let limit = filter.limit.unwrap_or(5_000).clamp(1, 20_000);

    let mut result: Vec<QuoteEditorSymbolEntry> = entries
        .into_values()
        .filter(|entry| {
            if !entry.is_active && !include_inactive {
                return false;
            }
            if let Some(ref ex) = exchange_filter {
                if !entry.exchange.eq_ignore_ascii_case(ex) {
                    return false;
                }
            }
            if !matches_store_filter(entry, store_filter.as_deref()) {
                return false;
            }
            if let Some(ref members) = watchlist_members {
                if !members.contains(&(entry.exchange.clone(), entry.symbol.clone())) {
                    return false;
                }
            }
            if let Some(ref q) = needle {
                if !entry.symbol.to_uppercase().contains(q)
                    && !entry.name.to_uppercase().contains(q)
                {
                    return false;
                }
            }
            true
        })
        .collect();

    result.sort_by(|left, right| {
        if let Some(ref q) = needle {
            let left_exact = left.symbol.eq_ignore_ascii_case(q);
            let right_exact = right.symbol.eq_ignore_ascii_case(q);
            if left_exact != right_exact {
                return right_exact.cmp(&left_exact);
            }
        }
        left.symbol
            .cmp(&right.symbol)
            .then_with(|| left.exchange.cmp(&right.exchange))
    });
    result.truncate(limit);
    Ok(result)
}

#[tauri::command]
pub async fn list_quote_editor_symbols(
    app: AppHandle,
    input: Option<QuoteEditorSymbolFilter>,
) -> AppResult<Vec<QuoteEditorSymbolEntry>> {
    let filter = input.unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || {
        let Some(folder_path) = resolve_active_database_folder(&app)? else {
            return Ok(Vec::new());
        };
        let connection = open_read_only_connection_for_folder(&folder_path)?;
        list_quote_editor_symbols_internal(&connection, Some(&folder_path), &filter)
    })
    .await
    .map_err(|error| error.to_string())?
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

    #[test]
    fn quote_editor_catalog_unifies_stores_and_filters_correctly() {
        let connection = Connection::open_in_memory().unwrap();
        connection
            .execute_batch(
                "CREATE TABLE instruments (
                   symbol TEXT NOT NULL,
                   exchange TEXT NOT NULL,
                   name TEXT,
                   is_active INTEGER NOT NULL DEFAULT 1,
                   PRIMARY KEY(symbol, exchange)
                 );
                 CREATE TABLE eod_prices (
                   symbol TEXT NOT NULL,
                   exchange TEXT NOT NULL,
                   date TEXT NOT NULL,
                   PRIMARY KEY(symbol, exchange, date)
                 );
                 CREATE TABLE market_symbols (
                   exchange TEXT NOT NULL,
                   symbol TEXT NOT NULL,
                   name TEXT,
                   isin TEXT,
                   PRIMARY KEY(exchange, symbol)
                 );
                 CREATE TABLE watchlist_items (
                   watchlist_id INTEGER NOT NULL,
                   exchange TEXT NOT NULL,
                   symbol TEXT NOT NULL
                 );
                 INSERT INTO instruments (symbol, exchange, name, is_active) VALUES
                   ('RELIANCE', 'NSE', 'Reliance Industries', 1),
                   ('OLDCO', 'NSE', 'Old Delisted Co', 0);
                 INSERT INTO eod_prices (symbol, exchange, date) VALUES
                   ('RELIANCE', 'NSE', '2025-01-02'),
                   ('RELIANCE', 'NSE', '2026-10-05');
                 INSERT INTO market_symbols (exchange, symbol, name, isin) VALUES
                   ('NASDAQ', 'NVDA', 'NVIDIA Corp', NULL);
                 INSERT INTO watchlist_items (watchlist_id, exchange, symbol) VALUES
                   (7, 'CRYPTO', 'BTCUSD'),
                   (7, 'NSE', 'RELIANCE');",
            )
            .unwrap();
        ensure_partition_state_table(&connection).unwrap();
        let day_us = 1_791_158_400_000_000_i64;
        connection
            .execute(
                "INSERT INTO intraday_partition_state
                   (exchange, symbol, store, partition_name, record_count, first_time_us,
                    last_time_us, crc32, price_scale, size_scale)
                 VALUES
                   ('CRYPTO', 'BTCUSD', 'ticks', '20261005', 5, ?1, ?2, 0, 100000000, 100000000),
                   ('CRYPTO', 'BTCUSD', 'bars_1m', '202610', 2, ?1, ?2, 0, 100000000, 100000000)",
                params![day_us, day_us + 60_000_000],
            )
            .unwrap();

        let folder = tempfile::tempdir().unwrap();
        fs::create_dir_all(folder.path().join("eod_data/NASDAQ")).unwrap();
        fs::write(folder.path().join("eod_data/NASDAQ/AAPL.eod"), b"").unwrap();
        fs::create_dir_all(folder.path().join("eod_adjusted/NSE")).unwrap();
        fs::write(folder.path().join("eod_adjusted/NSE/RELIANCE.eod"), b"").unwrap();
        fs::create_dir_all(folder.path().join("intraday/broker_daily/CRYPTO")).unwrap();
        fs::write(
            folder
                .path()
                .join("intraday/broker_daily/CRYPTO/BTCUSD.eod"),
            b"",
        )
        .unwrap();

        let active = list_quote_editor_symbols_internal(
            &connection,
            Some(folder.path()),
            &QuoteEditorSymbolFilter::default(),
        )
        .unwrap();
        let keys: Vec<(&str, &str)> = active
            .iter()
            .map(|e| (e.exchange.as_str(), e.symbol.as_str()))
            .collect();
        assert_eq!(
            keys,
            vec![
                ("NASDAQ", "AAPL"),
                ("CRYPTO", "BTCUSD"),
                ("NASDAQ", "NVDA"),
                ("NSE", "RELIANCE"),
            ]
        );
        let btc = active.iter().find(|e| e.symbol == "BTCUSD").unwrap();
        assert!(btc.has_ticks && btc.has_bars_1m && btc.has_broker_daily && !btc.has_eod);
        assert_eq!(btc.price_scale, 100_000_000);
        assert_eq!(btc.size_scale, 100_000_000);
        assert_eq!(btc.first_date.as_deref(), Some("2026-10-05"));
        let rel = active.iter().find(|e| e.symbol == "RELIANCE").unwrap();
        assert!(rel.has_eod && rel.has_adjusted);
        assert_eq!(rel.price_scale, DEFAULT_SCALE);
        assert_eq!(rel.first_date.as_deref(), Some("2025-01-02"));
        assert_eq!(rel.last_date.as_deref(), Some("2026-10-05"));

        let with_inactive = list_quote_editor_symbols_internal(
            &connection,
            Some(folder.path()),
            &QuoteEditorSymbolFilter {
                include_inactive: Some(true),
                ..Default::default()
            },
        )
        .unwrap();
        assert!(with_inactive
            .iter()
            .any(|e| e.symbol == "OLDCO" && !e.is_active));

        let ticks_only = list_quote_editor_symbols_internal(
            &connection,
            Some(folder.path()),
            &QuoteEditorSymbolFilter {
                store_filter: Some("ticks".to_string()),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(ticks_only.len(), 1);
        assert_eq!(ticks_only[0].symbol, "BTCUSD");

        let wl = list_quote_editor_symbols_internal(
            &connection,
            Some(folder.path()),
            &QuoteEditorSymbolFilter {
                watchlist_id: Some(7),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(wl.len(), 2);

        connection
            .execute(
                "INSERT INTO instruments (symbol, exchange, name, is_active)
                 VALUES ('AA', 'NSE', 'Alpha Exact', 1), ('AAX', 'NSE', 'Alpha Prefix', 1)",
                [],
            )
            .unwrap();
        let exact_first = list_quote_editor_symbols_internal(
            &connection,
            Some(folder.path()),
            &QuoteEditorSymbolFilter {
                query: Some("aa".to_string()),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(exact_first[0].symbol, "AA");
    }
}
