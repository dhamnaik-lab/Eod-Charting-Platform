use chrono::{Duration, NaiveDate};
use eod_plugin_sdk::v1::{PluginError, PluginResult, ReadOnlyDb};
use rusqlite::{params, Connection};
use std::collections::{HashMap, HashSet};
use std::path::Path;
use tauri::AppHandle;

use super::eod_binary_state::BinaryStateIndex;
use super::intraday_symbols::list_intraday_only_symbols;
use super::{
    map_identity_history_row, normalize_exchange, open_read_only_connection_for_folder,
    resolve_active_database_folder, with_active_connection, AppResult, IdentityHistoryRow,
    InstrumentRecord, InstrumentSummary, ListSymbolsInput, SearchSymbolsInput, SymbolSeriesFilter,
};
use crate::plugin_host::{installed_plugins, BackendPluginRegistry};
use eod_symbols::links::added;

#[derive(Clone, Debug)]
struct SearchEntry {
    summary: InstrumentSummary,
    symbols: Vec<String>,
    names: Vec<String>,
}

#[tauri::command]
pub async fn search_symbols(
    app: AppHandle,
    input: SearchSymbolsInput,
) -> AppResult<Vec<InstrumentSummary>> {
    tauri::async_runtime::spawn_blocking(move || search_symbols_internal(&app, input))
        .await
        .map_err(|error| error.to_string())?
}

fn search_symbols_internal(
    app: &AppHandle,
    input: SearchSymbolsInput,
) -> AppResult<Vec<InstrumentSummary>> {
    if input.query.trim().is_empty() {
        return Ok(Vec::new());
    }

    with_active_connection(app, |connection| {
        let results = list_instrument_summaries_with_series_values(
            connection,
            Some(input.query.as_str()),
            input.exchange.as_deref(),
            Some(input.limit.unwrap_or(30)),
            input.series_filter.as_ref(),
            input.series_values.as_deref(),
            false,
        )?;
        if input.include_intraday_only != Some(true) {
            return Ok(results);
        }
        Ok(with_intraday_only_symbols(
            connection,
            results,
            Some(input.query.as_str()),
            input.exchange.as_deref(),
            input.limit.unwrap_or(30),
        ))
    })
    .map(|value| value.unwrap_or_default())
}

/// IEOD-01 I6: a symbol that was only imported as intraday data has no row in
/// `instruments`. A caller that asks for it gets those symbols added to its
/// results, so that the symbol can be found and its chart opened. The same
/// holds for a symbol that was added in the Symbol Manager and has no price yet.
///
/// - A series filter does not apply to them: they have no series.
/// - A symbol that matches the query exactly comes first.
/// - Listing them never fails a search: on an error the results are returned
///   as they were.
fn with_intraday_only_symbols(
    connection: &Connection,
    mut results: Vec<InstrumentSummary>,
    query: Option<&str>,
    exchange: Option<&str>,
    limit: u32,
) -> Vec<InstrumentSummary> {
    let exchange = exchange
        .map(str::trim)
        .filter(|value| !value.is_empty() && !value.eq_ignore_ascii_case("all"))
        .map(str::to_uppercase);
    let exchanges: Vec<&str> = exchange.as_deref().into_iter().collect();
    let limit = limit.clamp(20, 50_000) as usize;
    let Ok(extra) = list_intraday_only_symbols(connection, query, &exchanges, limit) else {
        return results;
    };
    let wanted = query.map(|text| text.trim().to_uppercase());
    for symbol in extra {
        let last_date = symbol.last_utc_date();
        let is_exact = wanted.as_deref() == Some(symbol.symbol.as_str());
        let summary = InstrumentSummary {
            symbol: symbol.symbol,
            exchange: symbol.exchange,
            name: None,
            series: None,
            isin: None,
            is_active: true,
            lifecycle_status: Some("CURRENT".to_string()),
            last_price_date: last_date.clone(),
            exchange_latest_price_date: last_date,
            resolved_from_alias: None,
            matched_symbol: None,
            matched_name: None,
        };
        if is_exact {
            results.insert(0, summary);
        } else {
            results.push(summary);
        }
    }
    let Ok(without_prices) = added(connection, query, exchange.as_deref(), limit) else {
        return results;
    };
    let shown: HashSet<_> = results
        .iter()
        .map(|one| (one.exchange.clone(), one.symbol.clone()))
        .collect();
    for one in without_prices {
        if shown.contains(&(one.symbol.exchange.clone(), one.symbol.symbol.clone())) {
            continue;
        }
        let is_exact = wanted.as_deref() == Some(one.symbol.symbol.as_str());
        let summary = InstrumentSummary {
            symbol: one.symbol.symbol,
            exchange: one.symbol.exchange,
            name: one.name,
            series: None,
            isin: one.isin,
            is_active: true,
            lifecycle_status: Some("CURRENT".to_string()),
            last_price_date: None,
            exchange_latest_price_date: None,
            resolved_from_alias: None,
            matched_symbol: None,
            matched_name: None,
        };
        if is_exact {
            results.insert(0, summary);
        } else {
            results.push(summary);
        }
    }
    results
}

#[tauri::command]
pub async fn list_symbols(
    app: AppHandle,
    input: Option<ListSymbolsInput>,
) -> AppResult<Vec<InstrumentSummary>> {
    tauri::async_runtime::spawn_blocking(move || list_symbols_internal(&app, input))
        .await
        .map_err(|error| error.to_string())?
}

fn list_symbols_internal(
    app: &AppHandle,
    input: Option<ListSymbolsInput>,
) -> AppResult<Vec<InstrumentSummary>> {
    with_active_connection(app, |connection| {
        let results = list_instrument_summaries_with_series_values(
            connection,
            input.as_ref().and_then(|value| value.query.as_deref()),
            input.as_ref().and_then(|value| value.exchange.as_deref()),
            input.as_ref().and_then(|value| value.limit),
            input
                .as_ref()
                .and_then(|value| value.series_filter.as_ref()),
            input
                .as_ref()
                .and_then(|value| value.series_values.as_deref()),
            input
                .as_ref()
                .and_then(|value| value.include_inactive)
                .unwrap_or(false),
        )?;
        let Some(input) = input
            .as_ref()
            .filter(|value| value.include_intraday_only == Some(true))
        else {
            return Ok(results);
        };
        Ok(with_intraday_only_symbols(
            connection,
            results,
            input.query.as_deref(),
            input.exchange.as_deref(),
            input.limit.unwrap_or(250),
        ))
    })
    .map(|value| value.unwrap_or_default())
}

/// SL-2: the whole-exchange Daily Scan covers only symbols with a bar in the last
/// `sessions` trading sessions of their exchange.
#[derive(Clone, Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListRecentlyTradedSymbolsInput {
    pub exchange: String,
    pub series_filter: Option<SymbolSeriesFilter>,
    #[serde(default)]
    pub series_values: Option<Vec<String>>,
    pub sessions: u32,
    pub limit: Option<u32>,
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentTradingCutoff {
    pub exchange: String,
    /// Latest bar date among the listed symbols of this exchange.
    pub latest_date: Option<String>,
    /// Oldest last-bar date that still counts as traded; None when nothing is excluded.
    pub cutoff_date: Option<String>,
    /// "sessions" (bhavcopy coverage receipts), "calendar" (fallback without receipts) or
    /// "unknown" (no last-bar dates for this exchange; nothing excluded).
    pub basis: &'static str,
    pub listed: usize,
    pub excluded: usize,
}

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentlyTradedSymbols {
    pub symbols: Vec<InstrumentSummary>,
    pub listed_count: usize,
    pub excluded_count: usize,
    pub sessions: u32,
    pub cutoffs: Vec<RecentTradingCutoff>,
    /// The symbols left out, with the last bar date that left them out.
    pub excluded: Vec<StaleSymbol>,
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StaleSymbol {
    pub exchange: String,
    pub symbol: String,
    pub last_date: String,
}

const MAX_RECENT_TRADING_SESSIONS: u32 = 60;

#[tauri::command]
pub async fn list_recently_traded_symbols(
    app: AppHandle,
    input: ListRecentlyTradedSymbolsInput,
) -> AppResult<RecentlyTradedSymbols> {
    tauri::async_runtime::spawn_blocking(move || {
        let folder_path = resolve_active_database_folder(&app)?
            .ok_or_else(|| "Open a database before listing symbols.".to_string())?;
        // Own read-only connection (as the market snapshot does), so a whole-exchange
        // listing does not hold the shared chart connection.
        let connection = open_read_only_connection_for_folder(&folder_path)?;
        let binary_last_dates = load_binary_last_dates(&folder_path);
        list_recently_traded_symbols_internal(&connection, &input, &binary_last_dates)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Last bar date (YYYY-MM-DD) per (exchange, symbol) from the verified binary EOD state
/// index. Empty when the index is missing, unreadable or not bootstrapped.
fn load_binary_last_dates(database_folder: &Path) -> HashMap<(String, String), String> {
    let Ok(index) = BinaryStateIndex::open_existing_read_only(database_folder) else {
        return HashMap::new();
    };
    let Ok(verified) = index.load_verified() else {
        return HashMap::new();
    };
    verified
        .into_values()
        .filter_map(|state| {
            let date = format_compact_date(state.last_date?)?;
            Some(((state.key.exchange, state.key.symbol), date))
        })
        .collect()
}

/// UX-22: the last date of each listed symbol, looked up by its key, and the latest of them for
/// each exchange. A plain `MAX(date) ... GROUP BY exchange` would read the whole price table.
const NEWEST_DATES_SQL: &str = "
    SELECT i.exchange, MAX((
      SELECT MAX(price.date)
      FROM eod_prices price
      WHERE price.symbol = i.symbol
        AND price.exchange = i.exchange
    ))
    FROM instruments i
    GROUP BY i.exchange
";

/// UX-22: the newest stored day of each exchange, from the two sources the recently-traded
/// listing uses: the binary state index and the price table. No symbol file is opened. It has
/// its own read-only connection, so a chart that opens meanwhile does not wait for it.
pub(in crate::database) fn newest_dates_by_exchange(
    database_folder: &Path,
) -> AppResult<HashMap<String, String>> {
    let connection = open_read_only_connection_for_folder(database_folder)?;
    Ok(newest_dates_from(
        &connection,
        &load_binary_last_dates(database_folder),
    ))
}

fn newest_dates_from(
    connection: &Connection,
    binary_last_dates: &HashMap<(String, String), String>,
) -> HashMap<String, String> {
    let mut newest: HashMap<String, String> = HashMap::new();
    let mut keep = |exchange: &str, date: &str| match newest.get_mut(exchange) {
        Some(known) if known.as_str() >= date => {}
        Some(known) => *known = date.to_string(),
        None => {
            newest.insert(exchange.to_string(), date.to_string());
        }
    };
    for ((exchange, _), date) in binary_last_dates {
        keep(exchange, date);
    }
    // A database without the price table still has the dates of the index.
    if let Ok(mut statement) = connection.prepare(NEWEST_DATES_SQL) {
        let rows = statement.query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?))
        });
        if let Ok(rows) = rows {
            for (exchange, date) in rows.flatten() {
                if let Some(date) = date {
                    keep(&exchange, &date);
                }
            }
        }
    }
    newest
}

fn format_compact_date(value: u32) -> Option<String> {
    let year = (value / 10_000) as i32;
    let date = NaiveDate::from_ymd_opt(year, (value / 100) % 100, value % 100)?;
    Some(date.format("%Y-%m-%d").to_string())
}

fn list_recently_traded_symbols_internal(
    connection: &Connection,
    input: &ListRecentlyTradedSymbolsInput,
    binary_last_dates: &HashMap<(String, String), String>,
) -> AppResult<RecentlyTradedSymbols> {
    if input.exchange.trim().is_empty() {
        return Err("Select an exchange before listing symbols.".to_string());
    }
    let sessions = input.sessions.clamp(1, MAX_RECENT_TRADING_SESSIONS);
    let listed = list_instrument_summaries_with_series_values(
        connection,
        None,
        Some(input.exchange.as_str()),
        input.limit,
        input.series_filter.as_ref(),
        input.series_values.as_deref(),
        false,
    )?;
    let last_dates: Vec<Option<String>> = listed
        .iter()
        .map(|item| {
            let binary = binary_last_dates
                .get(&(item.exchange.clone(), item.symbol.clone()))
                .cloned();
            match (binary, item.last_price_date.clone()) {
                (Some(binary), Some(sqlite)) => Some(binary.max(sqlite)),
                (binary, sqlite) => binary.or(sqlite),
            }
        })
        .collect();

    // One cutoff per exchange in the listing (an NSE listing also returns NSE_INDEX rows).
    let mut cutoffs: Vec<RecentTradingCutoff> = Vec::new();
    for item in &listed {
        if cutoffs.iter().any(|c| c.exchange == item.exchange) {
            continue;
        }
        let latest_date = listed
            .iter()
            .zip(&last_dates)
            .filter(|(other, _)| other.exchange == item.exchange)
            .filter_map(|(_, date)| date.clone())
            .max();
        let (cutoff_date, basis) = match latest_date.as_deref() {
            None => (None, "unknown"),
            Some(latest) => match session_cutoff(connection, &item.exchange, latest, sessions) {
                Some(cutoff) => (Some(cutoff), "sessions"),
                None => (calendar_cutoff(latest, sessions), "calendar"),
            },
        };
        cutoffs.push(RecentTradingCutoff {
            exchange: item.exchange.clone(),
            latest_date,
            cutoff_date,
            basis,
            listed: 0,
            excluded: 0,
        });
    }

    let listed_count = listed.len();
    let mut symbols = Vec::with_capacity(listed_count);
    let mut excluded = Vec::new();
    for (item, last_date) in listed.into_iter().zip(last_dates) {
        let Some(cutoff) = cutoffs.iter_mut().find(|c| c.exchange == item.exchange) else {
            symbols.push(item);
            continue;
        };
        cutoff.listed += 1;
        // Left out only when the last bar is known and older than the cutoff; a symbol with
        // no known bar stays in (the scan reports it as before).
        let stale_since =
            last_date.filter(|last| cutoff.cutoff_date.as_ref().is_some_and(|min| last < min));
        if let Some(last_date) = stale_since {
            cutoff.excluded += 1;
            excluded.push(StaleSymbol {
                exchange: item.exchange,
                symbol: item.symbol,
                last_date,
            });
        } else {
            symbols.push(item);
        }
    }
    let excluded_count = listed_count - symbols.len();
    Ok(RecentlyTradedSymbols {
        symbols,
        listed_count,
        excluded_count,
        sessions,
        cutoffs,
        excluded,
    })
}

fn is_valid_sql_identifier(name: &str) -> bool {
    let mut chars = name.chars();
    match chars.next() {
        Some(first) if first.is_ascii_alphabetic() || first == '_' => {
            chars.all(|ch| ch.is_ascii_alphanumeric() || ch == '_')
        }
        _ => false,
    }
}

struct SqliteSessionLookup<'a>(&'a Connection);

impl ReadOnlyDb for SqliteSessionLookup<'_> {
    fn lookup_external_id(
        &self,
        _exchange: &str,
        _symbol: &str,
        _id_kind: &str,
    ) -> PluginResult<Option<String>> {
        Ok(None)
    }

    fn list_related_symbols(&self, _exchange: &str, _symbol: &str) -> PluginResult<Vec<String>> {
        Ok(Vec::new())
    }

    fn lookup_exchange_session_date(
        &self,
        table: &str,
        exchange: &str,
        latest: &str,
        offset: u32,
    ) -> PluginResult<Option<String>> {
        if !is_valid_sql_identifier(table) {
            return Err(PluginError::invalid_input(format!(
                "Invalid session coverage table identifier: '{table}'"
            )));
        }
        let sql = format!(
            "SELECT trade_date FROM {table}
             WHERE exchange = ?1 AND trade_date <= ?2
             ORDER BY trade_date DESC
             LIMIT 1 OFFSET ?3"
        );
        Ok(self
            .0
            .query_row(&sql, params![exchange, latest, i64::from(offset)], |row| {
                row.get::<_, String>(0)
            })
            .ok())
    }
}

/// The `sessions`-th most recent trading date on or before `latest`, resolved through the
/// exchange's registered calendar provider. None when no provider owns the exchange or the
/// provider's coverage table is missing or holds fewer sessions.
fn session_cutoff(
    connection: &Connection,
    exchange: &str,
    latest: &str,
    sessions: u32,
) -> Option<String> {
    crate::india_plugins::register_builtin_plugins();
    session_cutoff_with_registry(
        connection,
        crate::plugin_host::global_registry(),
        exchange,
        latest,
        sessions,
    )
}

fn session_cutoff_with_registry(
    connection: &Connection,
    registry: &crate::plugin_host::BackendPluginRegistry,
    exchange: &str,
    latest: &str,
    sessions: u32,
) -> Option<String> {
    let plugin = registry.calendar_plugin(exchange)?;
    let provider = plugin.calendar_provider()?;
    provider
        .recent_session_cutoff(&SqliteSessionLookup(connection), exchange, latest, sessions)
        .ok()
        .flatten()
}

/// Fallback without coverage receipts: about `sessions` weekdays back from `latest`
/// (seven calendar days per five sessions).
fn calendar_cutoff(latest: &str, sessions: u32) -> Option<String> {
    let latest = NaiveDate::parse_from_str(latest, "%Y-%m-%d").ok()?;
    let days = (i64::from(sessions.saturating_sub(1)) * 7 + 4) / 5;
    let cutoff = latest - Duration::days(days);
    Some(cutoff.format("%Y-%m-%d").to_string())
}

#[cfg(test)]
fn list_instrument_summaries_internal(
    connection: &Connection,
    query: Option<&str>,
    exchange: Option<&str>,
    limit: Option<u32>,
    series_filter: Option<&SymbolSeriesFilter>,
    include_inactive: bool,
) -> AppResult<Vec<InstrumentSummary>> {
    list_instrument_summaries_with_series_values(
        connection,
        query,
        exchange,
        limit,
        series_filter,
        None,
        include_inactive,
    )
}

pub(super) fn list_instrument_summaries_with_series_values(
    connection: &Connection,
    query: Option<&str>,
    exchange: Option<&str>,
    limit: Option<u32>,
    series_filter: Option<&SymbolSeriesFilter>,
    series_values: Option<&[String]>,
    include_inactive: bool,
) -> AppResult<Vec<InstrumentSummary>> {
    let trimmed_query = query.unwrap_or("").trim();
    let effective_limit = limit
        .map(|value| value.clamp(20, 50_000) as usize)
        .unwrap_or(250);
    let normalized_exchange = match exchange {
        Some(value) if !value.trim().is_empty() && !value.trim().eq_ignore_ascii_case("all") => {
            Some(normalize_exchange(value)?)
        }
        _ => None,
    };
    let (scoped_series_exchange, scoped_series_mask) =
        resolve_scoped_series_filter(installed_plugins(), series_filter)?;
    let scoped_series_mask = scoped_series_mask.as_deref();
    let series_values_mask = build_series_values_mask(series_values);
    if trimmed_query.is_empty() {
        return list_basic_instrument_summaries(
            connection,
            normalized_exchange.as_deref(),
            scoped_series_exchange,
            scoped_series_mask,
            series_values_mask.as_deref(),
            effective_limit,
            include_inactive,
        );
    }
    let direct_results = search_basic_instrument_summaries(
        connection,
        trimmed_query,
        normalized_exchange.as_deref(),
        scoped_series_exchange,
        scoped_series_mask,
        series_values_mask.as_deref(),
        effective_limit,
        include_inactive,
    )?;
    if direct_results.len() >= std::cmp::min(effective_limit, 20) {
        return Ok(direct_results);
    }
    let entries = build_instrument_search_entries(
        connection,
        normalized_exchange.as_deref(),
        scoped_series_exchange,
        scoped_series_mask,
        series_values_mask.as_deref(),
        include_inactive,
    )?;
    let mut ranked = rank_instrument_entries(entries, trimmed_query);
    let mut merged = Vec::new();
    let mut seen = HashSet::new();
    for summary in direct_results.into_iter().chain(ranked.drain(..)) {
        let key = format!("{}:{}", summary.exchange, summary.symbol);
        if seen.insert(key) {
            merged.push(summary);
            if merged.len() >= effective_limit {
                break;
            }
        }
    }
    Ok(merged)
}

fn build_series_values_mask(values: Option<&[String]>) -> Option<String> {
    let cleaned: Vec<String> = values
        .unwrap_or(&[])
        .iter()
        .map(|v| v.trim().to_ascii_uppercase())
        .filter(|v| !v.is_empty() && !v.contains('|'))
        .collect();
    if cleaned.is_empty() {
        None
    } else {
        Some(format!("|{}|", cleaned.join("|")))
    }
}

fn list_basic_instrument_summaries(
    connection: &Connection,
    exchange: Option<&str>,
    scoped_series_exchange: Option<&str>,
    scoped_series_mask: Option<&str>,
    series_values_mask: Option<&str>,
    limit: usize,
    include_inactive: bool,
) -> AppResult<Vec<InstrumentSummary>> {
    let (exchange_primary, exchange_secondary) = exchange_filter_members(exchange);
    let sql = "
      SELECT
        i.symbol,
        i.exchange,
        i.isin,
        i.name,
        i.series,
        COALESCE(i.is_active, 1) AS is_active,
        COALESCE(i.lifecycle_status, CASE WHEN COALESCE(i.is_active, 1) = 1 THEN 'CURRENT' ELSE 'UNKNOWN_INACTIVE' END) AS lifecycle_status,
        (
          SELECT MAX(price.date)
          FROM eod_prices price
          WHERE price.symbol = i.symbol
            AND price.exchange = i.exchange
        ) AS last_price_date,
        latest.exchange_latest_price_date
      FROM instruments i
      LEFT JOIN (
        SELECT exchange, MAX(date) AS exchange_latest_price_date
        FROM eod_prices
        GROUP BY exchange
      ) latest ON latest.exchange = i.exchange
      WHERE (? IS NULL OR i.exchange = ? OR i.exchange = ?)
        AND (? = 1 OR COALESCE(i.is_active, 1) = 1)
        AND (? IS NULL OR i.exchange <> ? OR INSTR(?, '|' || UPPER(COALESCE(i.series, '')) || '|') > 0)
        AND (? IS NULL OR INSTR(?, '|' || UPPER(COALESCE(i.series, '')) || '|') > 0)
      ORDER BY i.symbol ASC
      LIMIT ?
    ";

    let mut statement = connection.prepare(sql).map_err(|error| error.to_string())?;
    let rows = statement
        .query_map(
            params![
                exchange_primary.as_deref(),
                exchange_primary.as_deref(),
                exchange_secondary.as_deref(),
                include_inactive as i64,
                scoped_series_exchange,
                scoped_series_exchange,
                scoped_series_mask,
                series_values_mask,
                series_values_mask,
                limit as i64
            ],
            |row| {
                Ok(InstrumentSummary {
                    symbol: row.get(0)?,
                    exchange: row.get(1)?,
                    isin: row.get(2)?,
                    name: row.get(3)?,
                    series: row.get(4)?,
                    is_active: row.get::<_, i64>(5)? != 0,
                    lifecycle_status: row.get(6)?,
                    last_price_date: row.get(7)?,
                    exchange_latest_price_date: row.get(8)?,
                    resolved_from_alias: None,
                    matched_symbol: None,
                    matched_name: None,
                })
            },
        )
        .map_err(|error| error.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| error.to_string())?;

    Ok(rows)
}

#[allow(clippy::too_many_arguments)]
fn search_basic_instrument_summaries(
    connection: &Connection,
    query: &str,
    exchange: Option<&str>,
    scoped_series_exchange: Option<&str>,
    scoped_series_mask: Option<&str>,
    series_values_mask: Option<&str>,
    limit: usize,
    include_inactive: bool,
) -> AppResult<Vec<InstrumentSummary>> {
    let (exchange_primary, exchange_secondary) = exchange_filter_members(exchange);
    let normalized_query = query.trim().to_uppercase();
    let prefix_query = format!("{normalized_query}%");
    let contains_query = format!("%{normalized_query}%");
    let sql = "
      SELECT
        i.symbol,
        i.exchange,
        i.isin,
        i.name,
        i.series,
        COALESCE(i.is_active, 1) AS is_active,
        COALESCE(i.lifecycle_status, CASE WHEN COALESCE(i.is_active, 1) = 1 THEN 'CURRENT' ELSE 'UNKNOWN_INACTIVE' END) AS lifecycle_status,
        (
          SELECT MAX(price.date)
          FROM eod_prices price
          WHERE price.symbol = i.symbol
            AND price.exchange = i.exchange
        ) AS last_price_date,
        latest.exchange_latest_price_date
      FROM instruments i
      LEFT JOIN (
        SELECT exchange, MAX(date) AS exchange_latest_price_date
        FROM eod_prices
        GROUP BY exchange
      ) latest ON latest.exchange = i.exchange
      WHERE (? IS NULL OR i.exchange = ? OR i.exchange = ?)
        AND (? = 1 OR COALESCE(i.is_active, 1) = 1)
        AND (? IS NULL OR i.exchange <> ? OR INSTR(?, '|' || UPPER(COALESCE(i.series, '')) || '|') > 0)
        AND (? IS NULL OR INSTR(?, '|' || UPPER(COALESCE(i.series, '')) || '|') > 0)
        AND (
          UPPER(i.symbol) LIKE ?
          OR UPPER(COALESCE(i.name, '')) LIKE ?
        )
      ORDER BY
        CASE
          WHEN UPPER(i.symbol) = ? THEN 0
          WHEN UPPER(i.symbol) LIKE ? THEN 1
          WHEN UPPER(i.symbol) LIKE ? THEN 2
          WHEN UPPER(COALESCE(i.name, '')) LIKE ? THEN 3
          ELSE 4
        END,
        i.symbol ASC
      LIMIT ?
    ";

    let mut statement = connection.prepare(sql).map_err(|error| error.to_string())?;
    let rows = statement
        .query_map(
            params![
                exchange_primary.as_deref(),
                exchange_primary.as_deref(),
                exchange_secondary.as_deref(),
                include_inactive as i64,
                scoped_series_exchange,
                scoped_series_exchange,
                scoped_series_mask,
                series_values_mask,
                series_values_mask,
                contains_query,
                contains_query,
                normalized_query,
                prefix_query,
                contains_query,
                prefix_query,
                limit as i64
            ],
            |row| {
                Ok(InstrumentSummary {
                    symbol: row.get(0)?,
                    exchange: row.get(1)?,
                    isin: row.get(2)?,
                    name: row.get(3)?,
                    series: row.get(4)?,
                    is_active: row.get::<_, i64>(5)? != 0,
                    lifecycle_status: row.get(6)?,
                    last_price_date: row.get(7)?,
                    exchange_latest_price_date: row.get(8)?,
                    resolved_from_alias: None,
                    matched_symbol: None,
                    matched_name: None,
                })
            },
        )
        .map_err(|error| error.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| error.to_string())?;

    Ok(rows)
}

fn build_instrument_search_entries(
    connection: &Connection,
    exchange: Option<&str>,
    scoped_series_exchange: Option<&str>,
    scoped_series_mask: Option<&str>,
    series_values_mask: Option<&str>,
    include_inactive: bool,
) -> AppResult<Vec<SearchEntry>> {
    let (exchange_primary, exchange_secondary) = exchange_filter_members(exchange);
    let sql = if exchange.is_some() {
        "
          SELECT
            i.symbol,
            i.exchange,
            i.isin,
            i.name,
            i.series,
            COALESCE(i.is_active, 1) AS is_active,
            COALESCE(i.lifecycle_status, CASE WHEN COALESCE(i.is_active, 1) = 1 THEN 'CURRENT' ELSE 'UNKNOWN_INACTIVE' END) AS lifecycle_status,
            (
              SELECT MAX(price.date)
              FROM eod_prices price
              WHERE price.symbol = i.symbol
                AND price.exchange = i.exchange
            ) AS last_price_date,
            latest.exchange_latest_price_date
          FROM instruments i
          LEFT JOIN (
            SELECT exchange, MAX(date) AS exchange_latest_price_date
            FROM eod_prices
            GROUP BY exchange
          ) latest ON latest.exchange = i.exchange
          WHERE (i.exchange = ? OR i.exchange = ?)
            AND (? = 1 OR COALESCE(i.is_active, 1) = 1)
            AND (? IS NULL OR i.exchange <> ? OR INSTR(?, '|' || UPPER(COALESCE(i.series, '')) || '|') > 0)
            AND (? IS NULL OR INSTR(?, '|' || UPPER(COALESCE(i.series, '')) || '|') > 0)
          ORDER BY i.symbol ASC
        "
    } else {
        "
          SELECT
            i.symbol,
            i.exchange,
            i.isin,
            i.name,
            i.series,
            COALESCE(i.is_active, 1) AS is_active,
            COALESCE(i.lifecycle_status, CASE WHEN COALESCE(i.is_active, 1) = 1 THEN 'CURRENT' ELSE 'UNKNOWN_INACTIVE' END) AS lifecycle_status,
            (
              SELECT MAX(price.date)
              FROM eod_prices price
              WHERE price.symbol = i.symbol
                AND price.exchange = i.exchange
            ) AS last_price_date,
            latest.exchange_latest_price_date
          FROM instruments i
          LEFT JOIN (
            SELECT exchange, MAX(date) AS exchange_latest_price_date
            FROM eod_prices
            GROUP BY exchange
          ) latest ON latest.exchange = i.exchange
          WHERE (? = 1 OR COALESCE(i.is_active, 1) = 1)
            AND (? IS NULL OR i.exchange <> ? OR INSTR(?, '|' || UPPER(COALESCE(i.series, '')) || '|') > 0)
            AND (? IS NULL OR INSTR(?, '|' || UPPER(COALESCE(i.series, '')) || '|') > 0)
          ORDER BY i.symbol ASC
        "
    };
    let mut instrument_statement = connection.prepare(sql).map_err(|error| error.to_string())?;
    let instruments = if exchange.is_some() {
        instrument_statement
            .query_map(
                params![
                    exchange_primary.as_deref(),
                    exchange_secondary.as_deref(),
                    include_inactive as i64,
                    scoped_series_exchange,
                    scoped_series_exchange,
                    scoped_series_mask,
                    series_values_mask,
                    series_values_mask
                ],
                |row| {
                    Ok(InstrumentRecord {
                        symbol: row.get(0)?,
                        exchange: row.get(1)?,
                        isin: row.get(2)?,
                        name: row.get(3)?,
                        series: row.get(4)?,
                        is_active: row.get::<_, i64>(5)? != 0,
                        lifecycle_status: row.get(6)?,
                        last_price_date: row.get(7)?,
                        exchange_latest_price_date: row.get(8)?,
                        sector: None,
                        industry: None,
                    })
                },
            )
            .map_err(|error| error.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| error.to_string())?
    } else {
        instrument_statement
            .query_map(
                params![
                    include_inactive as i64,
                    scoped_series_exchange,
                    scoped_series_exchange,
                    scoped_series_mask,
                    series_values_mask,
                    series_values_mask
                ],
                |row| {
                    Ok(InstrumentRecord {
                        symbol: row.get(0)?,
                        exchange: row.get(1)?,
                        isin: row.get(2)?,
                        name: row.get(3)?,
                        series: row.get(4)?,
                        is_active: row.get::<_, i64>(5)? != 0,
                        lifecycle_status: row.get(6)?,
                        last_price_date: row.get(7)?,
                        exchange_latest_price_date: row.get(8)?,
                        sector: None,
                        industry: None,
                    })
                },
            )
            .map_err(|error| error.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| error.to_string())?
    };

    let history_rows = load_identity_history_rows(connection, exchange)?;
    let mut map = HashMap::<String, SearchEntry>::new();

    for instrument in instruments {
        let key = format!("{}:{}", instrument.exchange, instrument.symbol);
        let entry = map.entry(key).or_insert_with(|| SearchEntry {
            summary: InstrumentSummary {
                symbol: instrument.symbol.clone(),
                exchange: instrument.exchange.clone(),
                name: instrument.name.clone(),
                series: instrument.series.clone(),
                isin: instrument.isin.clone(),
                is_active: instrument.is_active,
                lifecycle_status: instrument.lifecycle_status.clone(),
                last_price_date: instrument.last_price_date.clone(),
                exchange_latest_price_date: instrument.exchange_latest_price_date.clone(),
                resolved_from_alias: None,
                matched_symbol: None,
                matched_name: None,
            },
            symbols: Vec::new(),
            names: Vec::new(),
        });
        if !entry.symbols.contains(&instrument.symbol) {
            entry.symbols.push(instrument.symbol.clone());
        }
        if let Some(name) = instrument.name {
            if !entry.names.contains(&name) {
                entry.names.push(name);
            }
        }
    }

    for row in history_rows {
        let Some(current_symbol) = row
            .current_symbol
            .clone()
            .or_else(|| row.new_symbol.clone())
            .or_else(|| row.old_symbol.clone())
        else {
            continue;
        };
        let current_name = row
            .current_name
            .clone()
            .or_else(|| row.new_name.clone())
            .or_else(|| row.old_name.clone());
        let key = format!("{}:{}", row.exchange, current_symbol);
        if (scoped_series_mask.is_some() || series_values_mask.is_some()) && !map.contains_key(&key)
        {
            continue;
        }
        let entry = map.entry(key).or_insert_with(|| SearchEntry {
            summary: InstrumentSummary {
                symbol: row
                    .current_symbol
                    .clone()
                    .or_else(|| row.new_symbol.clone())
                    .or_else(|| row.old_symbol.clone())
                    .unwrap_or_default(),
                exchange: row.exchange.clone(),
                name: current_name,
                series: None,
                isin: row.isin.clone(),
                is_active: false,
                lifecycle_status: Some("OLD_SYMBOL".to_string()),
                last_price_date: None,
                exchange_latest_price_date: None,
                resolved_from_alias: None,
                matched_symbol: None,
                matched_name: None,
            },
            symbols: Vec::new(),
            names: Vec::new(),
        });

        for symbol in [row.old_symbol, row.new_symbol].into_iter().flatten() {
            if !entry.symbols.contains(&symbol) {
                entry.symbols.push(symbol);
            }
        }

        for name in [row.old_name, row.new_name, row.current_name]
            .into_iter()
            .flatten()
        {
            if !entry.names.contains(&name) {
                entry.names.push(name);
            }
        }
    }

    Ok(map.into_values().collect())
}

/// The exchange that a named filter is for, and the mask of its series for the SQL above.
fn resolve_scoped_series_filter(
    plugins: &BackendPluginRegistry,
    filter: Option<&SymbolSeriesFilter>,
) -> AppResult<(Option<&'static str>, Option<String>)> {
    let Some(SymbolSeriesFilter::Named(name)) = filter else {
        return Ok((None, None));
    };
    let choice = plugins
        .series_filter(name)
        .ok_or_else(|| format!("No market of this app has a series filter \"{name}\"."))?;
    if choice.series.is_empty() {
        return Ok((None, None));
    }
    Ok((
        Some(choice.exchange),
        Some(format!("|{}|", choice.series.join("|"))),
    ))
}

fn exchange_filter_members(exchange: Option<&str>) -> (Option<String>, Option<String>) {
    match exchange {
        Some(value) if value.ends_with("_INDEX") => (Some(value.to_string()), None),
        Some(value) => (Some(value.to_string()), Some(format!("{value}_INDEX"))),
        None => (None, None),
    }
}

fn load_identity_history_rows(
    connection: &Connection,
    exchange: Option<&str>,
) -> AppResult<Vec<IdentityHistoryRow>> {
    let (exchange_primary, exchange_secondary) = exchange_filter_members(exchange);
    let history_sql = if exchange.is_some() {
        "
          SELECT
            id,
            exchange,
            isin,
            current_symbol,
            current_name,
            old_symbol,
            old_name,
            new_symbol,
            new_name,
            effective_date,
            change_type
          FROM instrument_identity_history
          WHERE exchange = ? OR exchange = ?
          ORDER BY effective_date ASC, id ASC
        "
    } else {
        "
          SELECT
            id,
            exchange,
            isin,
            current_symbol,
            current_name,
            old_symbol,
            old_name,
            new_symbol,
            new_name,
            effective_date,
            change_type
          FROM instrument_identity_history
          ORDER BY effective_date ASC, id ASC
        "
    };
    let mut history_statement = connection
        .prepare(history_sql)
        .map_err(|error| error.to_string())?;

    if exchange.is_some() {
        history_statement
            .query_map(
                params![exchange_primary.as_deref(), exchange_secondary.as_deref()],
                map_identity_history_row,
            )
            .map_err(|error| error.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| error.to_string())
    } else {
        history_statement
            .query_map([], map_identity_history_row)
            .map_err(|error| error.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| error.to_string())
    }
}

fn rank_instrument_entries(entries: Vec<SearchEntry>, query: &str) -> Vec<InstrumentSummary> {
    let normalized_query = query.trim().to_uppercase();
    let mut ranked = entries
        .into_iter()
        .filter_map(|entry| score_search_entry(entry, &normalized_query))
        .collect::<Vec<_>>();
    ranked.sort_by(|left, right| {
        left.0
            .cmp(&right.0)
            .then_with(|| left.1.summary.symbol.cmp(&right.1.summary.symbol))
    });

    let mut seen = HashSet::<String>::new();
    let mut results = Vec::new();
    for (_, entry, matched_symbol, matched_name, resolved_from_alias) in ranked {
        let key = format!("{}:{}", entry.summary.exchange, entry.summary.symbol);
        if !seen.insert(key) {
            continue;
        }
        results.push(InstrumentSummary {
            resolved_from_alias: Some(resolved_from_alias),
            matched_symbol,
            matched_name,
            ..entry.summary
        });
    }
    results
}

fn score_search_entry(
    entry: SearchEntry,
    normalized_query: &str,
) -> Option<(i32, SearchEntry, Option<String>, Option<String>, bool)> {
    let current_symbol = entry.summary.symbol.to_uppercase();
    let current_name = entry
        .summary
        .name
        .clone()
        .unwrap_or_default()
        .to_uppercase();
    let mut best_score = i32::MAX;
    let mut matched_symbol = None;
    let mut matched_name = None;
    let mut resolved_from_alias = false;

    if current_symbol == normalized_query {
        best_score = 0;
        matched_symbol = Some(entry.summary.symbol.clone());
    } else if current_symbol.starts_with(normalized_query) {
        best_score = 1;
        matched_symbol = Some(entry.summary.symbol.clone());
    } else if current_symbol.contains(normalized_query) {
        best_score = 2;
        matched_symbol = Some(entry.summary.symbol.clone());
    }

    for symbol in entry
        .symbols
        .iter()
        .filter(|value| value.to_uppercase() != current_symbol)
    {
        let normalized = symbol.to_uppercase();
        if normalized == normalized_query {
            if 3 < best_score {
                best_score = 3;
            }
            matched_symbol = Some(symbol.clone());
            resolved_from_alias = true;
        } else if normalized.starts_with(normalized_query) {
            if 4 < best_score {
                best_score = 4;
            }
            matched_symbol = Some(symbol.clone());
            resolved_from_alias = true;
        } else if normalized.contains(normalized_query) {
            if 5 < best_score {
                best_score = 5;
            }
            matched_symbol = Some(symbol.clone());
            resolved_from_alias = true;
        }
    }

    if !current_name.is_empty() {
        if current_name == normalized_query {
            best_score = best_score.min(6);
            matched_name = entry.summary.name.clone();
        } else if current_name.contains(normalized_query) {
            best_score = best_score.min(7);
            matched_name = entry.summary.name.clone();
        }
    }

    for name in entry
        .names
        .iter()
        .filter(|value| value.to_uppercase() != current_name)
    {
        let normalized = name.to_uppercase();
        if normalized == normalized_query {
            best_score = best_score.min(8);
            matched_name = Some(name.clone());
            resolved_from_alias = true;
        } else if normalized.contains(normalized_query) {
            best_score = best_score.min(9);
            matched_name = Some(name.clone());
            resolved_from_alias = true;
        }
    }

    if best_score == i32::MAX {
        return None;
    }

    Some((
        best_score,
        entry,
        matched_symbol,
        matched_name,
        resolved_from_alias,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::{params, Connection};

    fn setup_symbol_filter_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "
            CREATE TABLE instruments (
              symbol TEXT NOT NULL,
              exchange TEXT NOT NULL,
              isin TEXT,
              name TEXT,
              series TEXT,
              is_active INTEGER NOT NULL DEFAULT 1,
              lifecycle_status TEXT NOT NULL DEFAULT 'CURRENT',
              PRIMARY KEY(symbol, exchange)
            );
            CREATE TABLE instrument_identity_history (
              id INTEGER PRIMARY KEY,
              exchange TEXT NOT NULL DEFAULT 'NSE',
              isin TEXT,
              current_symbol TEXT,
              current_name TEXT,
              old_symbol TEXT,
              old_name TEXT,
              new_symbol TEXT,
              new_name TEXT,
              effective_date TEXT,
              change_type TEXT
            );
            CREATE TABLE eod_prices (
              symbol TEXT NOT NULL,
              exchange TEXT NOT NULL,
              date TEXT NOT NULL,
              open REAL NOT NULL DEFAULT 0,
              high REAL NOT NULL DEFAULT 0,
              low REAL NOT NULL DEFAULT 0,
              close REAL NOT NULL DEFAULT 0,
              volume INTEGER NOT NULL DEFAULT 0,
              PRIMARY KEY(symbol, exchange, date)
            );
            ",
        )
        .unwrap();

        for (symbol, exchange, name, series) in [
            ("MAINCO", "NSE", "Main Company", "EQ"),
            ("WATCHCO", "NSE", "Trade For Trade Company", "BE"),
            ("BZCO", "NSE", "BZ Trade For Trade Company", "BZ"),
            ("SMECO", "NSE", "SME Company", "SM"),
            ("1018GS2026", "NSE", "Government Security", "GS"),
            ("NIFTY", "NSE_INDEX", "Nifty 50", ""),
            ("500325", "BSE", "BSE Company", "A"),
            ("SENSEX", "BSE_INDEX", "Sensex", ""),
        ] {
            conn.execute(
                "
                  INSERT INTO instruments (symbol, exchange, name, series)
                  VALUES (?, ?, ?, ?)
                ",
                params![symbol, exchange, name, series],
            )
            .unwrap();
        }

        conn
    }

    #[cfg(feature = "plugin-india-ca")]
    fn symbols_for_filter(name: &str) -> Vec<String> {
        let conn = setup_symbol_filter_db();
        let filter = SymbolSeriesFilter::from(name.to_string());
        list_instrument_summaries_internal(&conn, None, None, Some(100), Some(&filter), false)
            .unwrap()
            .into_iter()
            .map(|item| format!("{}:{}", item.exchange, item.symbol))
            .collect()
    }

    #[test]
    fn a_series_filter_reads_its_name_and_an_unknown_one_is_refused() {
        let read = |name: &str| -> SymbolSeriesFilter {
            serde_json::from_value(serde_json::json!(name)).unwrap()
        };
        assert_eq!(read("all"), SymbolSeriesFilter::All);
        let unknown = read("usShares");
        let plugins = BackendPluginRegistry::new();
        for none in [None, Some(&SymbolSeriesFilter::All)] {
            assert_eq!(
                resolve_scoped_series_filter(&plugins, none).unwrap(),
                (None, None)
            );
        }
        let error = resolve_scoped_series_filter(&plugins, Some(&unknown)).unwrap_err();
        assert!(error.contains("usShares"), "{error}");
    }

    #[cfg(feature = "plugin-india-ca")]
    #[test]
    fn nse_eq_filter_keeps_only_eq_for_nse_and_leaves_bse_visible() {
        let symbols = symbols_for_filter("nseEq");

        assert!(symbols.contains(&"NSE:MAINCO".to_string()));
        assert!(symbols.contains(&"BSE:500325".to_string()));
        assert!(!symbols.contains(&"NSE:WATCHCO".to_string()));
        assert!(!symbols.contains(&"NSE:BZCO".to_string()));
        assert!(!symbols.contains(&"NSE:SMECO".to_string()));
        assert!(!symbols.contains(&"NSE:1018GS2026".to_string()));
    }

    #[cfg(feature = "plugin-india-ca")]
    #[test]
    fn nse_trade_for_trade_filter_keeps_eq_be_and_bz_for_nse() {
        let symbols = symbols_for_filter("nseEqTradeForTrade");

        assert!(symbols.contains(&"NSE:MAINCO".to_string()));
        assert!(symbols.contains(&"NSE:WATCHCO".to_string()));
        assert!(symbols.contains(&"NSE:BZCO".to_string()));
        assert!(!symbols.contains(&"NSE:SMECO".to_string()));
        assert!(!symbols.contains(&"NSE:1018GS2026".to_string()));
    }

    #[cfg(feature = "plugin-india-ca")]
    #[test]
    fn nse_equity_filter_keeps_equity_trade_for_trade_and_sme() {
        let symbols = symbols_for_filter("nseEquity");

        assert!(symbols.contains(&"NSE:MAINCO".to_string()));
        assert!(symbols.contains(&"NSE:WATCHCO".to_string()));
        assert!(symbols.contains(&"NSE:BZCO".to_string()));
        assert!(symbols.contains(&"NSE:SMECO".to_string()));
        assert!(symbols.contains(&"BSE:500325".to_string()));
        assert!(!symbols.contains(&"NSE:1018GS2026".to_string()));
    }

    #[cfg(feature = "plugin-india-ca")]
    #[test]
    fn nse_sme_filter_keeps_only_sme_series_for_nse() {
        let symbols = symbols_for_filter("nseSme");

        assert!(symbols.contains(&"NSE:SMECO".to_string()));
        assert!(symbols.contains(&"BSE:500325".to_string()));
        assert!(!symbols.contains(&"NSE:MAINCO".to_string()));
        assert!(!symbols.contains(&"NSE:WATCHCO".to_string()));
    }

    #[cfg(feature = "plugin-india-ca")]
    #[test]
    fn search_respects_nse_series_filter() {
        let conn = setup_symbol_filter_db();
        let results = list_instrument_summaries_internal(
            &conn,
            Some("watch"),
            None,
            Some(100),
            Some(&SymbolSeriesFilter::Named("nseEq".to_string())),
            false,
        )
        .unwrap();

        assert!(results.is_empty());
    }

    #[test]
    fn p1b_generic_series_values_filters_non_indian_exchanges_and_aliases() {
        let conn = setup_symbol_filter_db();
        conn.execute(
            "INSERT INTO instruments (symbol, exchange, name, series) VALUES ('META', 'NASDAQ', 'Meta Platforms', 'COMMON')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO instruments (symbol, exchange, name, series) VALUES ('BABA', 'NASDAQ', 'Alibaba Group', 'ADR')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO instrument_identity_history (exchange, current_symbol, old_symbol, new_symbol, effective_date, change_type) VALUES ('NASDAQ', 'META', 'FB', 'META', '2022-06-09', 'SYMBOL_CHANGE')",
            [],
        )
        .unwrap();

        let common = vec!["common".to_string()];
        let alias_hits = list_instrument_summaries_with_series_values(
            &conn,
            Some("FB"),
            Some("NASDAQ"),
            Some(50),
            None,
            Some(&common),
            false,
        )
        .unwrap();
        assert_eq!(alias_hits.len(), 1);
        assert_eq!(alias_hits[0].symbol, "META");
        assert_eq!(alias_hits[0].resolved_from_alias, Some(true));

        let adr = vec!["ADR".to_string()];
        let filtered_out = list_instrument_summaries_with_series_values(
            &conn,
            Some("FB"),
            Some("NASDAQ"),
            Some(50),
            None,
            Some(&adr),
            false,
        )
        .unwrap();
        assert!(filtered_out.is_empty());
    }

    #[test]
    fn inactive_symbols_require_explicit_include_inactive() {
        let conn = setup_symbol_filter_db();
        conn.execute(
            "
              INSERT INTO instruments (symbol, exchange, name, series, is_active, lifecycle_status)
              VALUES ('OLDCO', 'NSE', 'Old Company', 'EQ', 0, 'UNKNOWN_INACTIVE')
            ",
            [],
        )
        .unwrap();

        let active_only =
            list_instrument_summaries_internal(&conn, None, Some("NSE"), Some(100), None, false)
                .unwrap()
                .into_iter()
                .map(|item| item.symbol)
                .collect::<Vec<_>>();
        assert!(!active_only.contains(&"OLDCO".to_string()));

        let with_inactive =
            list_instrument_summaries_internal(&conn, None, Some("NSE"), Some(100), None, true)
                .unwrap()
                .into_iter()
                .find(|item| item.symbol == "OLDCO")
                .expect("inactive symbol should be returned when requested");
        assert!(!with_inactive.is_active);
        assert_eq!(
            with_inactive.lifecycle_status.as_deref(),
            Some("UNKNOWN_INACTIVE")
        );
    }

    #[test]
    fn exchange_tabs_include_matching_index_exchanges() {
        let conn = setup_symbol_filter_db();

        let nse_symbols =
            list_instrument_summaries_internal(&conn, None, Some("NSE"), Some(100), None, false)
                .unwrap()
                .into_iter()
                .map(|item| format!("{}:{}", item.exchange, item.symbol))
                .collect::<Vec<_>>();
        assert!(nse_symbols.contains(&"NSE:MAINCO".to_string()));
        assert!(nse_symbols.contains(&"NSE_INDEX:NIFTY".to_string()));
        assert!(!nse_symbols.contains(&"BSE_INDEX:SENSEX".to_string()));

        let bse_symbols =
            list_instrument_summaries_internal(&conn, None, Some("BSE"), Some(100), None, false)
                .unwrap()
                .into_iter()
                .map(|item| format!("{}:{}", item.exchange, item.symbol))
                .collect::<Vec<_>>();
        assert!(bse_symbols.contains(&"BSE:500325".to_string()));
        assert!(bse_symbols.contains(&"BSE_INDEX:SENSEX".to_string()));
        assert!(!bse_symbols.contains(&"NSE_INDEX:NIFTY".to_string()));
    }

    fn recently_traded_input(sessions: u32) -> ListRecentlyTradedSymbolsInput {
        ListRecentlyTradedSymbolsInput {
            exchange: "NSE".to_string(),
            series_filter: cfg!(feature = "plugin-india-ca")
                .then(|| SymbolSeriesFilter::Named("nseEquity".to_string())),
            series_values: None,
            sessions,
            limit: Some(50_000),
        }
    }

    fn listed_keys(result: &RecentlyTradedSymbols) -> Vec<String> {
        result
            .symbols
            .iter()
            .map(|item| format!("{}:{}", item.exchange, item.symbol))
            .collect()
    }

    fn binary_dates(entries: &[(&str, &str, &str)]) -> HashMap<(String, String), String> {
        entries
            .iter()
            .map(|(ex, sym, date)| ((ex.to_string(), sym.to_string()), date.to_string()))
            .collect()
    }

    #[test]
    fn ux22_the_newest_day_of_an_exchange_is_the_later_of_the_index_and_the_price_table() {
        let conn = setup_symbol_filter_db();
        conn.execute_batch(
            "INSERT INTO eod_prices(symbol, exchange, date) VALUES
               ('MAINCO', 'NSE', '2026-12-10'),
               ('WATCHCO', 'NSE', '2026-03-12'),
               ('500325', 'BSE', '2026-12-11');",
        )
        .unwrap();
        let dates = binary_dates(&[
            ("NSE", "MAINCO", "2026-12-11"),
            ("NSE", "WATCHCO", "2026-03-12"),
            ("BSE", "500325", "2026-12-09"),
            ("NSE_INDEX", "NIFTY", "2026-12-11"),
        ]);

        let newest = newest_dates_from(&conn, &dates);

        assert_eq!(newest.get("NSE").map(String::as_str), Some("2026-12-11"));
        assert_eq!(newest.get("BSE").map(String::as_str), Some("2026-12-11"));
        assert_eq!(
            newest.get("NSE_INDEX").map(String::as_str),
            Some("2026-12-11")
        );
        // An exchange with no stored day is not known, so its rows are shown as today.
        assert_eq!(newest.get("OTHER"), None);
        assert_eq!(newest.len(), 3);
    }

    #[test]
    fn ux22_the_newest_days_are_looked_up_without_reading_the_whole_price_table() {
        let conn = setup_symbol_filter_db();
        let mut statement = conn
            .prepare(&format!("EXPLAIN QUERY PLAN {NEWEST_DATES_SQL}"))
            .unwrap();
        let steps: Vec<String> = statement
            .query_map([], |row| row.get(3))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();

        assert!(
            steps.iter().any(|step| step.contains("SEARCH price")),
            "{steps:?}"
        );
        assert!(
            !steps.iter().any(|step| step.contains("SCAN price")),
            "{steps:?}"
        );
    }

    #[test]
    fn sl2_recently_traded_uses_the_tenth_coverage_session_per_exchange() {
        let conn = setup_symbol_filter_db();
        conn.execute_batch(
            "CREATE TABLE bhavcopy_coverage_v1 (
               exchange TEXT NOT NULL,
               trade_date TEXT NOT NULL,
               receipt_json TEXT NOT NULL DEFAULT '{}',
               receipt_sha256 TEXT NOT NULL DEFAULT '',
               pending_session TEXT,
               PRIMARY KEY(exchange, trade_date)
             );",
        )
        .unwrap();
        for exchange in ["NSE", "NSE_INDEX"] {
            for date in [
                "2026-12-11",
                "2026-12-10",
                "2026-12-09",
                "2026-12-08",
                "2026-12-07",
                "2026-12-04",
                "2026-12-03",
                "2026-12-02",
                "2026-12-01",
                "2026-11-30",
                "2026-11-27",
                "2026-11-26",
            ] {
                conn.execute(
                    "INSERT INTO bhavcopy_coverage_v1 (exchange, trade_date) VALUES (?, ?)",
                    params![exchange, date],
                )
                .unwrap();
            }
        }
        let dates = binary_dates(&[
            ("NSE", "MAINCO", "2026-12-11"),
            ("NSE", "WATCHCO", "2026-11-27"),
            ("NSE", "BZCO", "2026-11-30"),
            ("NSE_INDEX", "NIFTY", "2026-12-11"),
        ]);

        let input = recently_traded_input(10);
        let result = list_recently_traded_symbols_internal(&conn, &input, &dates).unwrap();

        // WATCHCO last traded before the 10th session; SMECO has no known bar and stays.
        assert_eq!(
            listed_keys(&result),
            vec!["NSE:BZCO", "NSE:MAINCO", "NSE_INDEX:NIFTY", "NSE:SMECO"]
        );
        assert_eq!(result.listed_count, 5);
        assert_eq!(result.excluded_count, 1);
        assert_eq!(result.sessions, 10);
        let stale = |symbol: &str, last_date: &str| StaleSymbol {
            exchange: "NSE".to_string(),
            symbol: symbol.to_string(),
            last_date: last_date.to_string(),
        };
        assert_eq!(result.excluded, vec![stale("WATCHCO", "2026-11-27")]);

        // SCN-3: one session names every symbol without a bar for the latest day.
        let latest_only =
            list_recently_traded_symbols_internal(&conn, &recently_traded_input(1), &dates)
                .unwrap();
        let mut behind = latest_only.excluded;
        behind.sort_by(|a, b| a.symbol.cmp(&b.symbol));
        assert_eq!(
            behind,
            vec![stale("BZCO", "2026-11-30"), stale("WATCHCO", "2026-11-27")]
        );
        let nse = result
            .cutoffs
            .iter()
            .find(|cutoff| cutoff.exchange == "NSE")
            .unwrap();
        assert_eq!(nse.latest_date.as_deref(), Some("2026-12-11"));
        assert_eq!(nse.cutoff_date.as_deref(), Some("2026-11-30"));
        assert_eq!(nse.basis, "sessions");
        assert_eq!((nse.listed, nse.excluded), (4, 1));
        let index = result
            .cutoffs
            .iter()
            .find(|cutoff| cutoff.exchange == "NSE_INDEX")
            .unwrap();
        assert_eq!(index.cutoff_date.as_deref(), Some("2026-11-30"));
        assert_eq!((index.listed, index.excluded), (1, 0));
    }

    #[test]
    fn sl2_recently_traded_falls_back_to_calendar_days_and_sqlite_dates() {
        let conn = setup_symbol_filter_db();
        for (symbol, date) in [("MAINCO", "2026-12-11"), ("WATCHCO", "2026-11-20")] {
            conn.execute(
                "INSERT INTO eod_prices (symbol, exchange, date) VALUES (?, 'NSE', ?)",
                params![symbol, date],
            )
            .unwrap();
        }

        let input = recently_traded_input(10);
        let none = HashMap::new();
        let result = list_recently_traded_symbols_internal(&conn, &input, &none).unwrap();

        let nse = result
            .cutoffs
            .iter()
            .find(|cutoff| cutoff.exchange == "NSE")
            .unwrap();
        assert_eq!(nse.basis, "calendar");
        assert_eq!(nse.cutoff_date.as_deref(), Some("2026-11-28"));
        assert!(!listed_keys(&result).contains(&"NSE:WATCHCO".to_string()));
        assert!(listed_keys(&result).contains(&"NSE:MAINCO".to_string()));
        assert!(listed_keys(&result).contains(&"NSE:SMECO".to_string()));
        assert_eq!(result.excluded_count, 1);
    }

    #[test]
    fn sl2_recently_traded_keeps_everything_when_no_bar_dates_are_known() {
        let conn = setup_symbol_filter_db();

        let input = recently_traded_input(10);
        let none = HashMap::new();
        let result = list_recently_traded_symbols_internal(&conn, &input, &none).unwrap();

        assert_eq!(result.excluded_count, 0);
        assert_eq!(result.symbols.len(), result.listed_count);
        let all_unknown = result
            .cutoffs
            .iter()
            .all(|cutoff| cutoff.basis == "unknown" && cutoff.cutoff_date.is_none());
        assert!(all_unknown);
    }

    #[test]
    fn sl2_recently_traded_rejects_a_blank_exchange_and_reads_compact_dates() {
        let conn = setup_symbol_filter_db();
        let mut input = recently_traded_input(10);
        input.exchange = " ".to_string();
        let none = HashMap::new();
        let blank = list_recently_traded_symbols_internal(&conn, &input, &none);
        assert!(blank.is_err());
        assert_eq!(format_compact_date(20261211).as_deref(), Some("2026-12-11"));
        assert_eq!(format_compact_date(20261341), None);
        assert_eq!(
            calendar_cutoff("2026-12-11", 1).as_deref(),
            Some("2026-12-11")
        );
    }

    #[test]
    fn sl2_recently_traded_supports_generic_series_values_on_non_india_exchange() {
        let conn = setup_symbol_filter_db();
        conn.execute(
            "INSERT INTO instruments (symbol, exchange, name, series, is_active) VALUES ('AAPL', 'NASDAQ', 'Apple', 'COMMON', 1)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO instruments (symbol, exchange, name, series, is_active) VALUES ('BABA', 'NASDAQ', 'Alibaba', 'ADR', 1)",
            [],
        )
        .unwrap();

        let input = ListRecentlyTradedSymbolsInput {
            exchange: "NASDAQ".to_string(),
            series_filter: None,
            series_values: Some(vec!["ADR".to_string()]),
            sessions: 10,
            limit: Some(50_000),
        };
        let none = HashMap::new();
        let result = list_recently_traded_symbols_internal(&conn, &input, &none).unwrap();
        assert_eq!(listed_keys(&result), vec!["NASDAQ:BABA".to_string()]);
    }

    #[test]
    fn wave4b1_session_cutoff_delegates_to_registered_calendar_provider_for_non_india_exchange() {
        use eod_plugin_sdk::v1::{
            EodBackendPlugin, ExchangeCalendarProvider, HostContext, PluginManifestV1,
            TradingDayStatus, HOST_API_VERSION_V1,
        };
        use serde_json::Value;
        use std::sync::Arc;

        struct UsCalendarProvider;

        impl ExchangeCalendarProvider for UsCalendarProvider {
            fn supported_exchanges(&self) -> &[&str] {
                &["NASDAQ"]
            }

            fn classify_date(
                &self,
                _exchange: &str,
                _trade_date: &str,
            ) -> PluginResult<TradingDayStatus> {
                Ok(TradingDayStatus::TradingDay)
            }

            fn recent_session_cutoff(
                &self,
                db: &dyn ReadOnlyDb,
                exchange: &str,
                latest: &str,
                sessions: u32,
            ) -> PluginResult<Option<String>> {
                db.lookup_exchange_session_date(
                    "us_session_coverage",
                    exchange,
                    latest,
                    sessions.saturating_sub(1),
                )
            }
        }

        struct UsCalendarPlugin {
            manifest: PluginManifestV1,
            calendar: UsCalendarProvider,
        }

        impl EodBackendPlugin for UsCalendarPlugin {
            fn manifest(&self) -> &PluginManifestV1 {
                &self.manifest
            }

            fn handle_command(
                &self,
                _ctx: &HostContext<'_>,
                action: &str,
                _payload: Value,
            ) -> PluginResult<Value> {
                Err(PluginError::unsupported_action(self.manifest.id, action))
            }

            fn calendar_provider(&self) -> Option<&dyn ExchangeCalendarProvider> {
                Some(&self.calendar)
            }
        }

        let conn = setup_symbol_filter_db();
        conn.execute(
            "CREATE TABLE us_session_coverage (exchange TEXT NOT NULL, trade_date TEXT NOT NULL)",
            [],
        )
        .unwrap();
        for date in ["2026-12-01", "2026-12-03", "2026-12-04"] {
            conn.execute(
                "INSERT INTO us_session_coverage (exchange, trade_date) VALUES ('NASDAQ', ?)",
                params![date],
            )
            .unwrap();
        }

        let registry = crate::plugin_host::BackendPluginRegistry::new();
        registry
            .register_plugin(Arc::new(UsCalendarPlugin {
                manifest: PluginManifestV1 {
                    id: "us-calendar-test",
                    name: "US Calendar Test",
                    version: "0.1.0",
                    host_api: HOST_API_VERSION_V1,
                    menus: vec![],
                    managed_db_dirs: vec![],
                    protected_settings: vec![],
                    mutating_actions: vec![],
                },
                calendar: UsCalendarProvider,
            }))
            .unwrap();

        assert_eq!(
            session_cutoff_with_registry(&conn, &registry, "NASDAQ", "2026-12-04", 2).as_deref(),
            Some("2026-12-03")
        );
        assert_eq!(
            session_cutoff_with_registry(&conn, &registry, "CRYPTO", "2026-12-04", 2),
            None
        );
        let lookup = SqliteSessionLookup(&conn);
        let err = lookup
            .lookup_exchange_session_date(
                "us_session_coverage; DROP TABLE instruments",
                "NASDAQ",
                "2026-12-04",
                0,
            )
            .unwrap_err();
        assert_eq!(err.code, "PLUGIN_INVALID_INPUT");
    }
}
