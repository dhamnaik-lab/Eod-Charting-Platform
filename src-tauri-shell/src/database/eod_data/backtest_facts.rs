//! What a backtest says beside the result of a symbol, and does not calculate with,
//! plus Backtester-specific universe and exchange-date lookups (Phase B8).

use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

use rusqlite::{params, Connection, OptionalExtension};

use super::daily_source::reads_built_daily;
use super::{built_daily_file_exists, date_to_u32, resolve_instrument_context, AppResult};
use crate::database::{normalize_exchange, normalize_symbol};

/// One dividend event for a symbol on an effective date (`YYYYMMDD`).
/// Multiple valid cash dividends on the same effective date are summed into one entry.
/// An entry with `cash_amount: None` records a dividend whose stored cash amount is missing or non-positive.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct DividendFact {
    pub date: u32,
    pub cash_amount: Option<f64>,
}

pub(crate) struct BacktestSymbolFacts {
    /// Its daily bars are the ones built from its intraday data, which are never adjusted.
    pub built_bars: bool,
    /// Dividend dates and cash amounts (per share, unadjusted), rising by date, also under older names.
    pub dividends: Vec<DividendFact>,
}

pub(crate) struct BacktestUniverseResolution {
    /// `(exchange, symbol)` sorted deterministically by symbol ascending.
    pub targets: Vec<(String, String)>,
    /// Inactive symbols skipped when `series_in` was chosen because they had no stored series.
    pub inactive_without_series_skipped: usize,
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
            dividends: Vec::new(),
        });
    };
    let mut by_date: BTreeMap<u32, (f64, bool, usize)> = BTreeMap::new();
    for action in &context.corporate_actions {
        if action.action_type != "DIVIDEND" {
            continue;
        }
        let date = date_to_u32(&action.effective_date);
        if date == 0 {
            continue;
        }
        let entry = by_date.entry(date).or_insert((0.0, false, 0));
        match action.cash_amount {
            Some(amount) if amount.is_finite() && amount > 0.0 => {
                entry.0 += amount;
                entry.1 = true;
            }
            _ => {
                entry.2 += 1;
            }
        }
    }
    let mut dividends = Vec::new();
    for (date, (sum, has_valid, missing_count)) in by_date {
        if has_valid {
            dividends.push(DividendFact {
                date,
                cash_amount: Some(sum),
            });
        }
        for _ in 0..missing_count {
            dividends.push(DividendFact {
                date,
                cash_amount: None,
            });
        }
    }
    Ok(BacktestSymbolFacts {
        built_bars: reads_built_daily(folder, connection, &context)?,
        dividends,
    })
}

/// The newest `last_trade_date` in `adjusted_eod_sync_state` for `exchange`, capped at `up_to`.
pub(crate) fn read_exchange_last_trade_date(
    connection: &Connection,
    exchange: &str,
    up_to: Option<u32>,
) -> AppResult<Option<u32>> {
    let exchange = normalize_exchange(exchange)?;
    let newest: Option<String> = connection
        .query_row(
            "SELECT MAX(last_trade_date)
             FROM adjusted_eod_sync_state
             WHERE UPPER(TRIM(exchange)) = ?1
               AND last_trade_date IS NOT NULL
               AND TRIM(last_trade_date) <> ''",
            params![exchange],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| error.to_string())?
        .flatten();
    let Some(newest) = newest else {
        return Ok(None);
    };
    let parsed = date_to_u32(&newest);
    if parsed == 0 {
        return Ok(None);
    }
    Ok(Some(match up_to {
        Some(limit) => parsed.min(limit),
        None => parsed,
    }))
}

/// Backtester's own exchange enumeration when `include_inactive` is enabled.
///
/// Leaves out `lifecycle_status = 'OLD_SYMBOL'`, resolves each symbol through
/// `resolve_instrument_context` so renamed companies count once under their current symbol,
/// applies `series_in` when non-empty, and counts inactive symbols skipped for having no series.
pub(crate) fn resolve_backtest_universe_with_inactive(
    connection: &Connection,
    exchange: &str,
    series_in: &[String],
) -> AppResult<BacktestUniverseResolution> {
    let exchange = normalize_exchange(exchange)?;
    let wanted_series: BTreeSet<String> = series_in
        .iter()
        .map(|item| item.trim().to_ascii_uppercase())
        .filter(|item| !item.is_empty())
        .collect();

    let has_lifecycle_column = table_has_column(connection, "instruments", "lifecycle_status")?;
    let sql = if has_lifecycle_column {
        "SELECT symbol, series, COALESCE(is_active, 1) AS is_active
         FROM instruments
         WHERE UPPER(TRIM(exchange)) = ?1
           AND UPPER(COALESCE(lifecycle_status, 'CURRENT')) <> 'OLD_SYMBOL'
         ORDER BY COALESCE(is_active, 1) DESC, symbol ASC"
    } else {
        "SELECT symbol, series, COALESCE(is_active, 1) AS is_active
         FROM instruments
         WHERE UPPER(TRIM(exchange)) = ?1
         ORDER BY COALESCE(is_active, 1) DESC, symbol ASC"
    };

    let mut statement = connection.prepare(sql).map_err(|error| error.to_string())?;
    let rows: Vec<(String, Option<String>, i64)> = statement
        .query_map(params![exchange], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, Option<String>>(1)?,
                row.get::<_, i64>(2)?,
            ))
        })
        .map_err(|error| error.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| error.to_string())?;

    let mut seen_canonical = BTreeSet::new();
    let mut targets = Vec::new();
    let mut inactive_without_series_skipped = 0_usize;

    for (raw_symbol, raw_series, raw_active) in rows {
        let trimmed = raw_symbol.trim();
        if trimmed.is_empty() {
            continue;
        }
        // If a single symbol has ambiguous identity history, let it pass through under its stored
        // symbol so per-symbol refusal reports it instead of aborting the whole exchange run.
        let context = resolve_instrument_context(connection, trimmed, &exchange)
            .ok()
            .flatten();
        let (canonical_symbol, canonical_series, canonical_active) = match context {
            Some(ctx) => {
                if ctx
                    .current_instrument
                    .as_ref()
                    .and_then(|instrument| instrument.lifecycle_status.as_deref())
                    .is_some_and(|status| status.eq_ignore_ascii_case("OLD_SYMBOL"))
                {
                    continue;
                }
                let symbol = ctx.current_symbol.trim().to_string();
                let series = ctx
                    .current_instrument
                    .as_ref()
                    .and_then(|instrument| instrument.series.clone())
                    .or(raw_series);
                let is_active = ctx
                    .current_instrument
                    .as_ref()
                    .map(|instrument| instrument.is_active)
                    .unwrap_or(raw_active != 0);
                (symbol, series, is_active)
            }
            None => (trimmed.to_string(), raw_series, raw_active != 0),
        };
        if canonical_symbol.is_empty()
            || !seen_canonical.insert(canonical_symbol.to_ascii_uppercase())
        {
            continue;
        }
        if !wanted_series.is_empty() {
            let series_norm = canonical_series
                .as_deref()
                .map(str::trim)
                .unwrap_or("")
                .to_ascii_uppercase();
            if series_norm.is_empty() {
                if !canonical_active {
                    inactive_without_series_skipped += 1;
                }
                continue;
            }
            if !wanted_series.contains(&series_norm) {
                continue;
            }
        }
        targets.push((exchange.clone(), canonical_symbol));
    }

    targets.sort_by(|left, right| left.0.cmp(&right.0).then_with(|| left.1.cmp(&right.1)));
    Ok(BacktestUniverseResolution {
        targets,
        inactive_without_series_skipped,
    })
}

fn table_has_column(connection: &Connection, table: &str, column: &str) -> AppResult<bool> {
    let pragma = format!("PRAGMA table_info({table})");
    let mut statement = connection
        .prepare(&pragma)
        .map_err(|error| error.to_string())?;
    let names: Vec<String> = statement
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|error| error.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| error.to_string())?;
    Ok(names.iter().any(|name| name.eq_ignore_ascii_case(column)))
}
