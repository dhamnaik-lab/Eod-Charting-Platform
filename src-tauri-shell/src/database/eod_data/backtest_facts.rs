//! What a backtest says beside the result of a symbol, and does not calculate with.

use std::path::Path;

use rusqlite::Connection;

use super::daily_source::reads_built_daily;
use super::{built_daily_file_exists, date_to_u32, resolve_instrument_context, AppResult};
use crate::database::{normalize_exchange, normalize_symbol};

pub(crate) struct BacktestSymbolFacts {
    /// Its daily bars are the ones built from its intraday data, which are never adjusted.
    pub built_bars: bool,
    /// The effective dates of its dividends, `YYYYMMDD`, also of those under an older name.
    pub dividend_dates: Vec<u32>,
}

pub(crate) fn read_backtest_symbol_facts(
    folder: &Path,
    connection: &Connection,
    symbol: &str,
    exchange: &str,
) -> AppResult<BacktestSymbolFacts> {
    let symbol = normalize_symbol(symbol)?;
    let exchange = normalize_exchange(exchange)?;
    let Some(context) = resolve_instrument_context(connection, &symbol, &exchange)? else {
        return Ok(BacktestSymbolFacts {
            built_bars: built_daily_file_exists(folder, &exchange, &symbol),
            dividend_dates: Vec::new(),
        });
    };
    let mut dividend_dates: Vec<u32> = context
        .corporate_actions
        .iter()
        .filter(|action| action.action_type == "DIVIDEND")
        .map(|action| date_to_u32(&action.effective_date))
        .collect();
    dividend_dates.sort_unstable();
    Ok(BacktestSymbolFacts {
        built_bars: reads_built_daily(folder, connection, &context)?,
        dividend_dates,
    })
}
