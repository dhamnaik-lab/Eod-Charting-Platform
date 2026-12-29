//! SCN-4: the one place that chooses which daily bars a symbol is read from.
//!
//! The daily chart, the TypeScript scanner (which reads the chart's bars) and the native
//! scanner all ask here, so they read the same bars:
//! - with "Daily charts read: always bars built from intraday data", the daily file built
//!   from the symbol's 1-minute bars, when it has one;
//! - otherwise the symbol's own daily bars, and the built file only when it has none.
//!
//! A day that was imported before its trading was over is shown on the chart and left out
//! of a scan: its high, low, close and volume can still change.

use std::path::Path;

use rusqlite::Connection;
use tauri::AppHandle;

use super::{
    built_daily_file_exists, daily_charts_always_built, guard_previous_close,
    load_unified_price_rows_bounded, normalize_optional_trade_date, read_built_daily_rows,
    recompute_prev_close, resolve_active_database_folder, resolve_instrument_context,
    scan_price_bar_from_row, AppResult, BuiltDaily, ResolvedInstrumentContext, ScanPriceBar,
    SCAN_PADDING_BARS,
};
use crate::database::broker_daily::broker_days_owner;
use crate::database::intraday_daily_build::{
    last_built_day_is_unfinished, INTRADAY_DAILY_BUILT_DIR,
};
use crate::database::intraday_settings_store::read_intraday_settings;
use crate::database::intraday_store::INTRADAY_ROOT_DIR;
use crate::database::{
    binary_eod::MAX_WINDOW_BARS, normalize_exchange, normalize_symbol,
    open_read_only_connection_for_folder, BrokerDaysInfo,
};

const FIRST_DATE: &str = "1900-01-01";
const LAST_DATE: &str = "2100-12-31";

/// Whether the daily bars of an instrument are the ones built from its intraday data.
pub(crate) fn reads_built_daily(
    folder: &Path,
    connection: &Connection,
    context: &ResolvedInstrumentContext,
) -> AppResult<bool> {
    if !built_daily_file_exists(folder, &context.exchange, &context.current_symbol) {
        return Ok(false);
    }
    if daily_charts_always_built(connection, &context.exchange) {
        return Ok(true);
    }
    let own_bars =
        load_unified_price_rows_bounded(folder, connection, context, FIRST_DATE, LAST_DATE, 1)?;
    Ok(own_bars.is_empty())
}

/// What a reader should know about a built daily file: whether its last day is unfinished,
/// and whether its days come from a broker.
pub(crate) fn describe_built_daily(
    folder: &Path,
    connection: &Connection,
    exchange: &str,
    symbol: &str,
) -> AppResult<BuiltDaily> {
    let unfinished = read_intraday_settings(connection, Some(exchange)).is_ok_and(|stored| {
        last_built_day_is_unfinished(connection, exchange, symbol, &stored.settings)
    });
    let unfinished_date = if unfinished {
        read_built_daily_rows(folder, exchange, symbol, FIRST_DATE, LAST_DATE, Some(1))?
            .and_then(|rows| rows.last().map(|row| row.date.clone()))
    } else {
        None
    };
    let broker_days = if daily_charts_always_built(connection, exchange) {
        None
    } else {
        broker_days_owner(folder, connection, exchange, symbol)?.map(|owner| BrokerDaysInfo {
            broker_name: owner.name,
            adjusted: owner.adjusted,
        })
    };
    Ok(BuiltDaily {
        unfinished_date,
        broker_days,
    })
}

/// The built daily bars a scan of this symbol reads, or `None` when it reads its own daily
/// bars. Bounded like the other scan reads, and without an unfinished last day.
pub(super) fn read_built_scan_bars(
    folder: &Path,
    connection: &Connection,
    context: Option<&ResolvedInstrumentContext>,
    exchange: &str,
    symbol: &str,
    as_of_date: Option<&str>,
    window: usize,
) -> AppResult<Option<Vec<ScanPriceBar>>> {
    let (exchange, symbol) = match context {
        Some(context) if reads_built_daily(folder, connection, context)? => {
            (context.exchange.as_str(), context.current_symbol.as_str())
        }
        None if built_daily_file_exists(folder, exchange, symbol) => (exchange, symbol),
        _ => return Ok(None),
    };
    let to = match as_of_date {
        Some(value) => normalize_optional_trade_date(Some(value))?
            .ok_or_else(|| format!("Invalid as-of date for {exchange}:{symbol}."))?,
        None => LAST_DATE.to_string(),
    };
    let bounded = window.clamp(1, MAX_WINDOW_BARS);
    // One more than the padding, for the unfinished day that is left out.
    let limit = bounded + SCAN_PADDING_BARS + 1;
    let Some(mut rows) =
        read_built_daily_rows(folder, exchange, symbol, FIRST_DATE, &to, Some(limit))?
    else {
        return Ok(None);
    };
    let unfinished = describe_built_daily(folder, connection, exchange, symbol)?.unfinished_date;
    rows.retain(|row| Some(&row.date) != unfinished.as_ref());
    let rows = recompute_prev_close(rows);
    let rows = match context {
        Some(_) => guard_previous_close(exchange, symbol, rows),
        None => rows,
    };
    let start = rows.len().saturating_sub(bounded);
    rows[start..]
        .iter()
        .map(scan_price_bar_from_row)
        .collect::<AppResult<Vec<_>>>()
        .map(Some)
}

#[derive(Clone, Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DailySourceTarget {
    pub exchange: String,
    pub symbol: String,
}

#[derive(Clone, Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ListBuiltDailySymbolsInput {
    pub targets: Vec<DailySourceTarget>,
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BuiltDailySymbol {
    pub exchange: String,
    pub symbol: String,
    /// The last day, when a scan leaves it out because it was not over.
    pub unfinished_date: Option<String>,
    /// Whose days are among them. Missing for none.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub broker_days: Option<BrokerDaysInfo>,
}

/// The targets of a scan that are read from built daily bars, so the window can say so.
/// Names come back as they were asked for.
#[tauri::command]
pub async fn list_built_daily_symbols(
    app: AppHandle,
    input: ListBuiltDailySymbolsInput,
) -> AppResult<Vec<BuiltDailySymbol>> {
    tauri::async_runtime::spawn_blocking(move || {
        let folder = resolve_active_database_folder(&app)?
            .ok_or_else(|| "No active database".to_string())?;
        let connection = open_read_only_connection_for_folder(&folder)?;
        built_daily_symbols(&folder, &connection, &input.targets)
    })
    .await
    .map_err(|error| error.to_string())?
}

pub(super) fn built_daily_symbols(
    folder: &Path,
    connection: &Connection,
    targets: &[DailySourceTarget],
) -> AppResult<Vec<BuiltDailySymbol>> {
    // Most databases hold no built daily file: nothing to resolve then.
    if !folder
        .join(INTRADAY_ROOT_DIR)
        .join(INTRADAY_DAILY_BUILT_DIR)
        .is_dir()
    {
        return Ok(Vec::new());
    }
    let mut built = Vec::new();
    for target in targets {
        let exchange = normalize_exchange(&target.exchange)?;
        let symbol = normalize_symbol(&target.symbol)?;
        let read_as = match resolve_instrument_context(connection, &symbol, &exchange)? {
            Some(context) if reads_built_daily(folder, connection, &context)? => {
                (context.exchange, context.current_symbol)
            }
            None if built_daily_file_exists(folder, &exchange, &symbol) => (exchange, symbol),
            _ => continue,
        };
        let about = describe_built_daily(folder, connection, &read_as.0, &read_as.1)?;
        built.push(BuiltDailySymbol {
            exchange: target.exchange.clone(),
            symbol: target.symbol.clone(),
            unfinished_date: about.unfinished_date,
            broker_days: about.broker_days,
        });
    }
    Ok(built)
}
