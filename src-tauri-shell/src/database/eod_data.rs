use chrono::NaiveDate;
use rusqlite::{params, params_from_iter, types::Value, Connection, OptionalExtension};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::Path;
use tauri::AppHandle;

use super::binary_eod::{date_to_u32, u32_to_date, BinaryEodFile, EodRecord};
use super::connection_registry::{resolve_active_database_folder, with_connection_for_folder};
pub(super) mod backtest_facts;
#[cfg(all(test, feature = "plugin-india-ca"))]
mod bse_code_history;
pub(crate) mod daily_source;
pub(super) mod forward_cursor;
#[cfg(all(test, feature = "plugin-india-ca"))]
mod index_alias_history;
pub(in crate::database) mod latest_closes;
pub(in crate::database) mod read_time_mapping;
mod symbol_resolution;
use super::{
    get_price_storage_mode, map_identity_history_row, normalize_exchange,
    normalize_optional_trade_date, normalize_symbol, question_marks, round_price,
    trim_numeric_string, AppResult, BuiltDaily, ChartEventRecord, CorporateActionRow,
    EodDataInputPayload, EodDataResult, EodHistoryPage, EodHistoryPageInput, EodRow,
    InstrumentRecord, InstrumentSummary, PriceRow, PriceStorageMode, ResolvedInstrumentContext,
    SymbolTransition,
};
use symbol_resolution::{augment_context, resolve_provider_alias};
pub(crate) use symbol_resolution::{
    guard_previous_close, plugin_context, provider_plugin, validate_merged_rows,
};

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EodDataBinaryResult {
    pub requested_symbol: String,
    pub requested_exchange: String,
    pub adjusted: bool,
    pub include_dividend_adjustments: bool,
    pub include_rights_adjustments: bool,
    pub instrument: Option<InstrumentSummary>,
    pub bar_count: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bars_b64: Option<String>,
    pub events: Vec<ChartEventRecord>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub built_daily: Option<BuiltDaily>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub history_page: Option<EodHistoryPage>,
}

const CHART_HISTORY_VERSION: u16 = 1;
const MAX_CHART_PAGE_BARS: usize = 4096;
const RAW_HEADER_BYTES: u32 = 24;
const CHART_ROW_BYTES: u16 = 64;

fn encode_b64_bytes(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 63) as usize] as char);
        out.push(TABLE[((n >> 12) & 63) as usize] as char);
        out.push(if chunk.len() > 1 {
            TABLE[((n >> 6) & 63) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[(n & 63) as usize] as char
        } else {
            '='
        });
    }
    out
}

pub fn encode_eod_rows_binary_b64(rows: &[EodRow]) -> String {
    let mut buf = Vec::with_capacity(rows.len() * usize::from(CHART_ROW_BYTES));
    append_chart_rows(&mut buf, rows, false);
    encode_b64_bytes(&buf)
}

fn append_chart_rows(buf: &mut Vec<u8>, rows: &[EodRow], raw: bool) {
    for row in rows {
        let ymd = date_to_u32(&row.date);
        let flags: u32 = if row.prev_close.is_some() { 1 } else { 0 };
        buf.extend_from_slice(&ymd.to_le_bytes());
        buf.extend_from_slice(&flags.to_le_bytes());
        buf.extend_from_slice(&row.open.to_le_bytes());
        buf.extend_from_slice(&row.high.to_le_bytes());
        buf.extend_from_slice(&row.low.to_le_bytes());
        buf.extend_from_slice(&row.close.to_le_bytes());
        buf.extend_from_slice(&row.prev_close.unwrap_or(0.0).to_le_bytes());
        if raw {
            buf.extend_from_slice(&row.volume.to_le_bytes());
            buf.extend_from_slice(&row.open_interest.to_le_bytes());
        } else {
            buf.extend_from_slice(&(row.volume as f64).to_le_bytes());
            buf.extend_from_slice(&(row.open_interest as f64).to_le_bytes());
        }
    }
}

fn split_binary_result(
    res: EodDataResult,
    bars_b64: Option<String>,
) -> (EodDataBinaryResult, Vec<EodRow>) {
    let metadata = EodDataBinaryResult {
        requested_symbol: res.requested_symbol,
        requested_exchange: res.requested_exchange,
        adjusted: res.adjusted,
        include_dividend_adjustments: res.include_dividend_adjustments,
        include_rights_adjustments: res.include_rights_adjustments,
        instrument: res.instrument,
        bar_count: res.bars.len(),
        bars_b64,
        events: res.events,
        built_daily: res.built_daily,
        history_page: res.history_page,
    };
    (metadata, res.bars)
}

#[tauri::command]
pub async fn get_eod_data_binary(
    app: AppHandle,
    input: EodDataInputPayload,
) -> AppResult<EodDataBinaryResult> {
    let res = get_eod_data(app, input).await?;
    let bars_b64 = encode_eod_rows_binary_b64(&res.bars);
    Ok(split_binary_result(res, Some(bars_b64)).0)
}

#[tauri::command]
pub async fn get_eod_data_raw(
    app: AppHandle,
    input: EodDataInputPayload,
) -> AppResult<tauri::ipc::Response> {
    let res = get_eod_data(app, input).await?;
    encode_raw_eod_result(res).map(tauri::ipc::Response::new)
}

fn encode_raw_eod_result(res: EodDataResult) -> AppResult<Vec<u8>> {
    let (metadata, rows) = split_binary_result(res, None);
    let metadata = serde_json::to_vec(&metadata).map_err(|error| error.to_string())?;
    let size_error = || "Raw chart response exceeds its wire size limit.".to_string();
    let count = u32::try_from(rows.len()).map_err(|_| size_error())?;
    let metadata_len = u32::try_from(metadata.len()).map_err(|_| size_error())?;
    let bars_offset = RAW_HEADER_BYTES
        .checked_add(metadata_len)
        .ok_or_else(size_error)?;
    let end = count
        .checked_mul(u32::from(CHART_ROW_BYTES))
        .and_then(|length| bars_offset.checked_add(length))
        .ok_or_else(size_error)?;

    // EODI v1 is an IPC envelope. It is independent of the EOD1 disk layout.
    let mut buf = Vec::with_capacity(end as usize);
    buf.extend_from_slice(b"EODI");
    buf.extend_from_slice(&CHART_HISTORY_VERSION.to_le_bytes());
    buf.extend_from_slice(&CHART_ROW_BYTES.to_le_bytes());
    buf.extend_from_slice(&count.to_le_bytes());
    buf.extend_from_slice(&RAW_HEADER_BYTES.to_le_bytes());
    buf.extend_from_slice(&metadata_len.to_le_bytes());
    buf.extend_from_slice(&bars_offset.to_le_bytes());
    buf.extend_from_slice(&metadata);
    append_chart_rows(&mut buf, &rows, true);
    Ok(buf)
}

fn chart_page_end(page: &EodHistoryPageInput, from: &str, to: &str) -> AppResult<Option<String>> {
    if page.version != CHART_HISTORY_VERSION || !(1..=MAX_CHART_PAGE_BARS).contains(&page.limit) {
        return Err("Unsupported chart history page version or size.".to_string());
    }
    let parse = |value: &str| {
        NaiveDate::parse_from_str(value, "%Y-%m-%d")
            .ok()
            .filter(|date| {
                value.len() == 10
                    && !value.starts_with("0000")
                    && date.format("%Y-%m-%d").to_string() == value
            })
            .ok_or_else(|| format!("Invalid chart history date: {value}"))
    };
    let start = parse(from)?;
    let mut end = parse(to)?;
    if let Some(before) = page.before.as_deref() {
        let before = parse(before)?;
        if before <= start {
            return Ok(None);
        }
        end = end.min(before.pred_opt().ok_or("Chart history cursor underflow.")?);
    }
    Ok((end >= start).then(|| end.format("%Y-%m-%d").to_string()))
}

#[tauri::command]
pub async fn get_eod_data(app: AppHandle, input: EodDataInputPayload) -> AppResult<EodDataResult> {
    tauri::async_runtime::spawn_blocking(move || {
        let requested_symbol = normalize_symbol(&input.symbol)?;
        let requested_exchange = normalize_exchange(&input.exchange)?;
        let folder_path = resolve_active_database_folder(&app)?
            .ok_or_else(|| "No active database".to_string())?;

        with_connection_for_folder(&app, &folder_path, false, |connection| {
            read_chart_data(
                &folder_path,
                connection,
                &input,
                &requested_symbol,
                &requested_exchange,
            )
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

pub(crate) fn read_chart_data(
    folder_path: &Path,
    connection: &Connection,
    input: &EodDataInputPayload,
    requested_symbol: &str,
    requested_exchange: &str,
) -> AppResult<EodDataResult> {
    let adjusted = input.adjusted.unwrap_or(false);
    let include_dividend_adjustments = input.include_dividend_adjustments.unwrap_or(false);
    let include_rights_adjustments = input.include_rights_adjustments.unwrap_or(false);
    let page = input.history_page.as_ref();
    let page_result = |next_before| {
        page.map(|_| EodHistoryPage {
            version: CHART_HISTORY_VERSION,
            next_before,
        })
    };

    let empty = || EodDataResult {
        requested_symbol: requested_symbol.to_string(),
        requested_exchange: requested_exchange.to_string(),
        adjusted,
        include_dividend_adjustments,
        include_rights_adjustments,
        instrument: None,
        bars: Vec::new(),
        events: Vec::new(),
        built_daily: None,
        history_page: page_result(None),
    };

    let from = normalize_optional_trade_date(input.from.as_deref())?
        .unwrap_or_else(|| "1900-01-01".to_string());
    let to = normalize_optional_trade_date(input.to.as_deref())?
        .unwrap_or_else(|| "2100-12-31".to_string());
    let page_end = match page {
        Some(page) => chart_page_end(page, &from, &to)?,
        None => None,
    };

    let resolve_identity = input.resolve_identity.unwrap_or(true);
    let context = if resolve_identity {
        resolve_instrument_context(connection, requested_symbol, requested_exchange)?
    } else {
        resolve_exact_instrument_context(connection, requested_symbol, requested_exchange)?
    };
    let Some(context) = context else {
        // IEOD-01 I6: a symbol imported only as intraday data has no instrument
        // row. Its daily chart reads the daily file built from its 1-minute bars.
        let limit = page.map(|page| page.limit + 1);
        let range_end = match (page, page_end.as_deref()) {
            (Some(_), None) => None,
            (Some(_), Some(end)) => Some(end),
            (None, _) => Some(to.as_str()),
        };
        let built_rows = match range_end {
            Some(end) => read_built_daily_rows(
                folder_path,
                requested_exchange,
                requested_symbol,
                &from,
                end,
                limit,
            )?,
            None => built_daily_file_exists(folder_path, requested_exchange, requested_symbol)
                .then(Vec::new),
        };
        let Some(built_rows) = built_rows else {
            return Ok(empty());
        };
        let price_rows = recompute_prev_close(built_rows);
        let start = page.map_or(0, |page| price_rows.len().saturating_sub(page.limit));
        let next_before = (start > 0).then(|| price_rows[start].date.clone());
        let last_date = price_rows.last().map(|row| row.date.clone());
        return Ok(EodDataResult {
            requested_symbol: requested_symbol.to_string(),
            requested_exchange: requested_exchange.to_string(),
            adjusted,
            include_dividend_adjustments,
            include_rights_adjustments,
            instrument: Some(InstrumentSummary {
                symbol: requested_symbol.to_string(),
                exchange: requested_exchange.to_string(),
                name: None,
                series: None,
                isin: None,
                is_active: true,
                lifecycle_status: Some("CURRENT".to_string()),
                last_price_date: last_date.clone(),
                exchange_latest_price_date: last_date,
                resolved_from_alias: Some(false),
                matched_symbol: None,
                matched_name: None,
            }),
            bars: price_rows
                .into_iter()
                .skip(start)
                .map(|row| EodRow {
                    date: row.date,
                    open: row.open,
                    high: row.high,
                    low: row.low,
                    close: row.close,
                    prev_close: row.prev_close,
                    volume: row.volume,
                    open_interest: row.open_interest,
                })
                .collect(),
            events: Vec::new(),
            built_daily: Some(daily_source::describe_built_daily(
                folder_path,
                connection,
                requested_exchange,
                requested_symbol,
            )?),
            history_page: page_result(next_before),
        });
    };

    let is_canonical_adjusted = resolve_identity
        && adjusted
        && include_dividend_adjustments == super::adjusted_eod::CANONICAL_INCLUDE_DIVIDENDS
        && include_rights_adjustments == super::adjusted_eod::CANONICAL_INCLUDE_RIGHTS;

    // The one choice of daily bar, shared with the scanners (SCN-4). Built bars
    // are shown as imported, with no adjustment.
    let reads_built = daily_source::reads_built_daily(folder_path, connection, &context)?;
    let built_rows = if reads_built {
        let symbol = context.current_symbol.as_str();
        match (page, page_end.as_deref()) {
            (Some(page), Some(end)) => read_built_daily_rows(
                folder_path,
                &context.exchange,
                symbol,
                &from,
                end,
                Some(page.limit + 1),
            )?,
            (Some(_), None) => {
                built_daily_file_exists(folder_path, &context.exchange, symbol).then(Vec::new)
            }
            (None, _) => {
                read_built_daily_rows(folder_path, &context.exchange, symbol, &from, &to, None)?
            }
        }
    } else {
        None
    };

    let fast_path_rows = if built_rows.is_some() {
        None
    } else if is_canonical_adjusted {
        match (page, page_end.as_deref()) {
            (Some(page), Some(end)) => super::adjusted_eod::try_read_fresh_adjusted_price_rows(
                folder_path,
                connection,
                &context,
                &from,
                end,
                Some(page.limit + 1),
            )?,
            (Some(_), None) => Some(Vec::new()),
            (None, _) => super::adjusted_eod::try_read_fresh_adjusted_price_rows(
                folder_path,
                connection,
                &context,
                &from,
                &to,
                None,
            )?,
        }
    } else {
        None
    };

    let price_rows = if let Some(rows) = built_rows {
        recompute_prev_close(rows)
    } else if let Some(rows) = fast_path_rows {
        recompute_prev_close(rows)
    } else {
        let raw_rows = match (page, page_end.as_deref()) {
            (Some(page), Some(end)) => load_unified_price_rows_bounded(
                folder_path,
                connection,
                &context,
                &from,
                end,
                page.limit + 1,
            )?,
            (Some(_), None) => Vec::new(),
            (None, _) => load_unified_price_rows(folder_path, connection, &context, &from, &to)?,
        };
        if adjusted {
            apply_corporate_adjustments(
                raw_rows,
                &context.corporate_actions,
                include_dividend_adjustments,
                include_rights_adjustments,
            )?
        } else {
            raw_rows
        }
    };
    let price_rows = guard_previous_close(requested_exchange, requested_symbol, price_rows);
    // The extra merged bar supplies the first returned bar's previous close
    // and proves an older page exists. Apply all adjustments before trimming.
    let start = page.map_or(0, |page| price_rows.len().saturating_sub(page.limit));
    let next_before = (start > 0).then(|| price_rows[start].date.clone());

    Ok(EodDataResult {
        requested_symbol: requested_symbol.to_string(),
        requested_exchange: requested_exchange.to_string(),
        adjusted,
        include_dividend_adjustments,
        include_rights_adjustments,
        instrument: Some(InstrumentSummary {
            symbol: context.current_symbol.clone(),
            exchange: context.exchange.clone(),
            name: context.current_name.clone(),
            series: context
                .current_instrument
                .as_ref()
                .and_then(|instrument| instrument.series.clone()),
            isin: context.isin.clone(),
            is_active: context
                .current_instrument
                .as_ref()
                .map(|instrument| instrument.is_active)
                .unwrap_or(true),
            lifecycle_status: context
                .current_instrument
                .as_ref()
                .and_then(|instrument| instrument.lifecycle_status.clone())
                .or_else(|| Some("CURRENT".to_string())),
            last_price_date: price_rows.last().map(|row| row.date.clone()),
            exchange_latest_price_date: price_rows.last().map(|row| row.date.clone()),
            resolved_from_alias: Some(context.resolved_from_alias),
            matched_symbol: if context.resolved_from_alias {
                Some(context.requested_symbol.to_string())
            } else {
                None
            },
            matched_name: None,
        }),
        bars: price_rows
            .into_iter()
            .skip(start)
            .map(|row| EodRow {
                date: row.date,
                open: row.open,
                high: row.high,
                low: row.low,
                close: row.close,
                prev_close: row.prev_close,
                volume: row.volume,
                open_interest: row.open_interest,
            })
            .collect(),
        events: build_chart_events(&context, &from, &to),
        built_daily: if reads_built {
            Some(daily_source::describe_built_daily(
                folder_path,
                connection,
                &context.exchange,
                &context.current_symbol,
            )?)
        } else {
            None
        },
        history_page: page_result(next_before),
    })
}

/// One completed bar returned by the native-scanner read gateway, in real price units.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ScanPriceBar {
    pub date: u32,
    pub open: f64,
    pub high: f64,
    pub low: f64,
    pub close: f64,
    pub prev_close: Option<f64>,
    pub volume: f64,
    pub open_interest: f64,
}

/// How many extra rows are loaded *before* the requested window so that the
/// previous-close and index-adjacency semantics stay identical to a full read.
///
/// Keep the existing padding bound for predecessor reads. Registered exchange
/// providers decide whether a previous close may be displayed across a gap.
pub(crate) const SCAN_PADDING_BARS: usize = 8;

/// Native-scanner read gateway (NS-01/NS-02).
///
/// Returns a bounded, date-ascending window of completed bars for one target with the
/// *same* canonical resolution, unified binary/Hybrid read and approved adjustment
/// projection that `get_eod_data` uses. Read-only by construction: it never writes, never
/// mutates corporate actions and never touches `.eod` files.
///
/// A symbol whose daily chart reads bars built from intraday data is scanned on the same
/// bars, without an unfinished last day (`daily_source`).
///
/// `window` is clamped to the native reader bound. `as_of_date` is inclusive.
///
/// Reads are genuinely bounded: at most `window + SCAN_PADDING_BARS` rows are
/// materialized, never the full history. See the in-function rationale for why the
/// truncated slice produces identical bars.
#[allow(clippy::too_many_arguments)]
pub fn read_scan_bars_for_folder(
    folder_path: &Path,
    connection: &Connection,
    requested_symbol: &str,
    requested_exchange: &str,
    as_of_date: Option<&str>,
    window: usize,
    adjusted: bool,
    include_dividend_adjustments: bool,
    include_rights_adjustments: bool,
) -> Result<Vec<ScanPriceBar>, String> {
    let symbol = normalize_symbol(requested_symbol)?;
    let exchange = normalize_exchange(requested_exchange)?;
    let context = resolve_instrument_context(connection, &symbol, &exchange)?;
    if let Some(bars) = daily_source::read_built_scan_bars(
        folder_path,
        connection,
        context.as_ref(),
        &exchange,
        &symbol,
        as_of_date,
        window,
    )? {
        return Ok(bars);
    }
    let Some(context) = context else {
        return Err(format!(
            "Target {exchange}:{symbol} has no resolvable instrument identity."
        ));
    };
    let from = "1900-01-01";
    let to = match as_of_date {
        Some(value) => normalize_optional_trade_date(Some(value))?
            .ok_or_else(|| format!("Invalid as-of date for {exchange}:{symbol}."))?,
        None => "2100-12-31".to_string(),
    };

    let bounded = window.min(super::binary_eod::MAX_WINDOW_BARS).max(1);

    // Genuinely bounded read: at most `bounded + SCAN_PADDING_BARS` rows are
    // materialized, never the whole history.
    //
    // Correctness of the truncated slice, consumer by consumer:
    //
    // - `apply_corporate_adjustments` multiplies a row by the factors of actions whose
    //   `effective_date` is *after* that row. Those factors come from the corporate-action
    //   rows in `context` (read from the database, not from the price slice), so an action
    //   older than the slice still contributes its factor to every in-window row; it
    //   simply has no older rows left to rescale. Adjusted prices are never derived from
    //   neighbouring adjusted rows here.
    // - The dividend presence gate asks only whether *some* loaded row precedes the
    //   effective date. A dividend older than the slice is therefore skipped, which is
    //   equivalent: it would have had no in-window row to rescale either way.
    // - `recompute_prev_close` and `guard_previous_close` look back exactly one
    //   bar, which `SCAN_PADDING_BARS` supplies. The first window row still sees its real
    //   predecessor, so `prev_close` and the >7-day index break behave identically.
    // - Per-date identity/alias selection (`select_preferred_price_row`,
    //   `validate_index_alias_rows`, `validate_bse_code_rows`) does not depend on which
    //   older dates are present.
    //
    // The `p3_*` tests assert bounded and full reads agree bar-for-bar for the raw,
    // adjusted and binary paths rather than relying on this argument alone.
    let rows = load_unified_price_rows_bounded(
        folder_path,
        connection,
        &context,
        from,
        &to,
        bounded.saturating_add(SCAN_PADDING_BARS),
    )?;
    let rows = if adjusted {
        apply_corporate_adjustments(
            rows,
            &context.corporate_actions,
            include_dividend_adjustments,
            include_rights_adjustments,
        )?
    } else {
        rows
    };
    let rows = guard_previous_close(&exchange, &context.current_symbol, rows);

    let start = rows.len().saturating_sub(bounded);
    rows[start..].iter().map(scan_price_bar_from_row).collect()
}

/// Bars of one target on the canonical adjusted basis.
#[derive(Debug, Clone, PartialEq)]
pub struct AdjustedScanBars {
    pub bars: Vec<ScanPriceBar>,
    /// The adjusted file was missing, out of date or damaged, so the bars were calculated
    /// from the raw prices.
    pub calculated: bool,
}

/// Native-scanner gateway for canonical adjusted prices (`split_bonus_demerger_rights_v1`).
///
/// A current `<db>/eod_adjusted/` file is read. Any other one is never used: the same rows
/// are then calculated from the raw prices with the calculation that writes the file, as the
/// chart does. The built daily bars of `read_scan_bars_for_folder` are read here too,
/// unadjusted. Read-only.
pub fn read_adjusted_scan_bars_for_folder(
    folder_path: &Path,
    connection: &Connection,
    requested_symbol: &str,
    requested_exchange: &str,
    as_of_date: Option<&str>,
    window: usize,
) -> Result<AdjustedScanBars, String> {
    let symbol = normalize_symbol(requested_symbol)?;
    let exchange = normalize_exchange(requested_exchange)?;
    let context = resolve_instrument_context(connection, &symbol, &exchange)?;
    if let Some(bars) = daily_source::read_built_scan_bars(
        folder_path,
        connection,
        context.as_ref(),
        &exchange,
        &symbol,
        as_of_date,
        window,
    )? {
        return Ok(AdjustedScanBars {
            bars,
            calculated: false,
        });
    }
    let Some(context) = context else {
        return Err(format!(
            "Target {exchange}:{symbol} has no resolvable instrument identity."
        ));
    };

    let from = "1900-01-01";
    let to = match as_of_date {
        Some(value) => normalize_optional_trade_date(Some(value))?
            .ok_or_else(|| format!("Invalid as-of date for {exchange}:{symbol}."))?,
        None => "2100-12-31".to_string(),
    };

    let bounded = window.min(super::binary_eod::MAX_WINDOW_BARS).max(1);
    let fetch_limit = bounded.saturating_add(SCAN_PADDING_BARS);

    let stored = super::adjusted_eod::try_read_fresh_adjusted_price_rows(
        folder_path,
        connection,
        &context,
        from,
        &to,
        Some(fetch_limit),
    )?;
    let (rows, calculated) = match stored {
        Some(rows) => (rows, false),
        None => {
            // The whole history, as the refresh reads it: a bounded raw read could end up
            // with fewer bars where a reviewed mapping leaves dates out.
            let mut rows = super::adjusted_eod::calculate_adjusted_price_rows(
                folder_path,
                connection,
                &context,
            )?;
            let has_rows = !rows.is_empty();
            rows.retain(|row| row.date <= to);
            let start = rows.len().saturating_sub(fetch_limit);
            (rows.split_off(start), has_rows)
        }
    };
    let rows = recompute_prev_close(rows);
    let rows = guard_previous_close(&context.exchange, &context.current_symbol, rows);
    let start = rows.len().saturating_sub(bounded);
    let bars = rows[start..]
        .iter()
        .map(scan_price_bar_from_row)
        .collect::<AppResult<Vec<_>>>()?;
    Ok(AdjustedScanBars { bars, calculated })
}

fn scan_price_bar_from_row(row: &PriceRow) -> AppResult<ScanPriceBar> {
    let date = date_to_u32(&row.date);
    if date == 0 {
        return Err(format!("Invalid price row date for {}.", row.symbol));
    }
    let finite = |value: f64, label: &str| -> AppResult<f64> {
        if !value.is_finite() {
            return Err(format!(
                "Non-finite {label} on {} for {}.",
                row.date, row.symbol
            ));
        }
        Ok(value)
    };
    let open = finite(row.open, "open")?;
    let high = finite(row.high, "high")?;
    let low = finite(row.low, "low")?;
    let close = finite(row.close, "close")?;
    if high < low {
        return Err(format!(
            "Price row on {} for {} has high < low.",
            row.date, row.symbol
        ));
    }
    let prev_close = match row.prev_close {
        Some(value) => Some(finite(value, "prev_close")?),
        None => None,
    };
    Ok(ScanPriceBar {
        date,
        open,
        high,
        low,
        close,
        prev_close,
        volume: row.volume.max(0) as f64,
        open_interest: row.open_interest.max(0) as f64,
    })
}

fn resolve_exact_instrument_context(
    connection: &Connection,
    requested_symbol: &str,
    exchange: &str,
) -> AppResult<Option<ResolvedInstrumentContext>> {
    let Some(requested_instrument) =
        find_instrument_record(connection, requested_symbol, exchange)?
    else {
        return Ok(None);
    };
    let isin = requested_instrument.isin.clone();
    let current_name = requested_instrument.name.clone();
    let related_symbols = vec![requested_symbol.to_string()];
    let corporate_actions =
        load_corporate_actions(connection, exchange, &related_symbols, isin.as_deref())?;

    Ok(Some(ResolvedInstrumentContext {
        requested_symbol: requested_symbol.to_string(),
        exchange: exchange.to_string(),
        current_symbol: requested_symbol.to_string(),
        current_name,
        isin,
        current_instrument: Some(requested_instrument),
        related_symbols,
        identity_history: Vec::new(),
        symbol_transitions: Vec::new(),
        corporate_actions,
        resolved_from_alias: false,
    }))
}

pub(crate) fn validate_provider_file_identity(
    resolver: Option<&dyn eod_plugin_sdk::v1::SymbolResolutionProvider>,
    exchange: &str,
    symbol: &str,
    file: &BinaryEodFile,
) -> AppResult<()> {
    if resolver
        .is_some_and(|resolver| resolver.requires_verified_bar_file_identity(exchange, symbol))
        && (file.header.symbol != symbol
            || file.header.exchange != exchange
            || file.header.price_scale == 0)
    {
        return Err(format!(
            "{exchange} security-code file identity/scale mismatch: {symbol}"
        ));
    }
    Ok(())
}

pub(crate) fn same_chart_settlement(exchange: &str, requested: &str, candidate: &str) -> bool {
    provider_plugin(exchange)
        .and_then(|plugin| {
            plugin
                .symbol_resolver()
                .map(|resolver| resolver.same_history_partition(exchange, requested, candidate))
        })
        // Existing India databases remain readable without the resolver.
        // Keep their distinct bar histories apart even if an ISIN is shared.
        .unwrap_or_else(|| {
            exchange != "BSE" || requested.ends_with('#') == candidate.ends_with('#')
        })
}

pub(crate) fn canonical_member_symbols(context: &ResolvedInstrumentContext) -> Vec<String> {
    let mut members: Vec<String> = context
        .related_symbols
        .iter()
        .filter(|symbol| same_chart_settlement(&context.exchange, &context.current_symbol, symbol))
        .cloned()
        .collect();
    if members.is_empty() {
        members.push(context.current_symbol.clone());
    }
    members.sort();
    members.dedup();
    members
}

fn history_matches_chart_settlement(
    exchange: &str,
    requested: &str,
    row: &super::IdentityHistoryRow,
) -> bool {
    [&row.current_symbol, &row.old_symbol, &row.new_symbol]
        .into_iter()
        .flatten()
        .filter(|symbol| !symbol.is_empty())
        .all(|symbol| same_chart_settlement(exchange, requested, symbol))
}

pub(super) fn resolve_instrument_context(
    connection: &Connection,
    requested_symbol: &str,
    exchange: &str,
) -> AppResult<Option<ResolvedInstrumentContext>> {
    let requested_instrument = find_instrument_record(connection, requested_symbol, exchange)?;
    let alias_row = connection
        .query_row(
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
              WHERE exchange = ?
                AND (
                  old_symbol = ?
                  OR new_symbol = ?
                  OR current_symbol = ?
                )
              ORDER BY effective_date DESC, id DESC
              LIMIT 1
            ",
            params![
                exchange,
                requested_symbol,
                requested_symbol,
                requested_symbol
            ],
            map_identity_history_row,
        )
        .optional()
        .map_err(|error| error.to_string())?
        .filter(|row| history_matches_chart_settlement(exchange, requested_symbol, row));

    let current_symbol = alias_row
        .as_ref()
        .and_then(|row| row.current_symbol.clone())
        .or_else(|| alias_row.as_ref().and_then(|row| row.new_symbol.clone()))
        .or_else(|| requested_instrument.as_ref().map(|row| row.symbol.clone()))
        .unwrap_or_else(|| requested_symbol.to_string());
    let current_instrument = find_instrument_record(connection, &current_symbol, exchange)?
        .or(requested_instrument.clone());
    let current_name = current_instrument
        .as_ref()
        .and_then(|row| row.name.clone())
        .or_else(|| alias_row.as_ref().and_then(|row| row.current_name.clone()))
        .or_else(|| alias_row.as_ref().and_then(|row| row.new_name.clone()))
        .or_else(|| alias_row.as_ref().and_then(|row| row.old_name.clone()))
        .or_else(|| {
            requested_instrument
                .as_ref()
                .and_then(|row| row.name.clone())
        });
    let isin = current_instrument
        .as_ref()
        .and_then(|row| row.isin.clone())
        .or_else(|| alias_row.as_ref().and_then(|row| row.isin.clone()))
        .or_else(|| {
            requested_instrument
                .as_ref()
                .and_then(|row| row.isin.clone())
        });

    if current_instrument.is_none() && alias_row.is_none() {
        return resolve_provider_alias(connection, requested_symbol, exchange);
    }

    let history_sql = if isin.is_some() {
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
          WHERE exchange = ?
            AND (
              current_symbol = ?
              OR old_symbol = ?
              OR new_symbol = ?
              OR isin = ?
            )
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
          WHERE exchange = ?
            AND (
              current_symbol = ?
              OR old_symbol = ?
              OR new_symbol = ?
            )
          ORDER BY effective_date ASC, id ASC
        "
    };
    let mut history_statement = connection
        .prepare(history_sql)
        .map_err(|error| error.to_string())?;
    let mut identity_history = if let Some(isin_value) = isin.clone() {
        history_statement
            .query_map(
                params![
                    exchange,
                    current_symbol,
                    requested_symbol,
                    requested_symbol,
                    isin_value
                ],
                map_identity_history_row,
            )
            .map_err(|error| error.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| error.to_string())?
    } else {
        history_statement
            .query_map(
                params![exchange, current_symbol, requested_symbol, requested_symbol],
                map_identity_history_row,
            )
            .map_err(|error| error.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| error.to_string())?
    };

    identity_history
        .retain(|row| history_matches_chart_settlement(exchange, requested_symbol, row));

    // Current ISIN lookup does not reach predecessors whose ISIN changed later.
    // Follow persisted ticker edges backwards without inferring any ISIN period.
    for predecessor in load_chart_predecessor_history(connection, exchange, &current_symbol)? {
        if !identity_history.iter().any(|row| row.id == predecessor.id) {
            identity_history.push(predecessor);
        }
    }
    identity_history.sort_by(|a, b| {
        a.effective_date
            .cmp(&b.effective_date)
            .then(a.id.cmp(&b.id))
    });
    let mut seen_rename_rows = HashSet::new();
    identity_history.retain(|row| {
        !matches!(row.change_type.as_str(), "SYMBOL_CHANGE" | "BOTH")
            || seen_rename_rows.insert((
                row.exchange.clone(),
                row.isin.clone(),
                row.current_symbol.clone(),
                row.old_symbol.clone(),
                row.new_symbol.clone(),
                row.effective_date.clone(),
                row.change_type.clone(),
            ))
    });

    let mut related_symbols = HashSet::from([requested_symbol.to_string(), current_symbol.clone()]);
    if let Some(instrument) = current_instrument.as_ref() {
        related_symbols.insert(instrument.symbol.clone());
    }
    for row in &identity_history {
        for symbol in [&row.current_symbol, &row.old_symbol, &row.new_symbol]
            .into_iter()
            .flatten()
        {
            related_symbols.insert(symbol.clone());
        }
    }

    if let Some(isin_value) = isin.clone() {
        let mut same_isin_statement = connection
            .prepare(
                "
                  SELECT symbol
                  FROM instruments
                  WHERE exchange = ?
                    AND isin = ?
                ",
            )
            .map_err(|error| error.to_string())?;
        let same_isin_rows = same_isin_statement
            .query_map(params![exchange, isin_value], |row| row.get::<_, String>(0))
            .map_err(|error| error.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| error.to_string())?;
        for symbol in same_isin_rows {
            if same_chart_settlement(exchange, requested_symbol, &symbol) {
                related_symbols.insert(symbol);
            }
        }
    }

    let mut symbol_transitions = identity_history
        .iter()
        .filter(|row| row.change_type == "SYMBOL_CHANGE" || row.change_type == "BOTH")
        .map(|row| SymbolTransition {
            effective_date: row.effective_date.clone(),
            old_symbol: row.old_symbol.clone(),
            new_symbol: row
                .new_symbol
                .clone()
                .or_else(|| row.current_symbol.clone()),
        })
        .collect::<Vec<_>>();
    symbol_transitions.sort_by(|left, right| left.effective_date.cmp(&right.effective_date));

    let related_symbols = related_symbols.into_iter().collect::<Vec<_>>();
    let corporate_actions =
        load_corporate_actions(connection, exchange, &related_symbols, isin.as_deref())?;

    let context = ResolvedInstrumentContext {
        requested_symbol: requested_symbol.to_string(),
        exchange: exchange.to_string(),
        current_symbol: current_symbol.clone(),
        current_name,
        isin,
        current_instrument,
        related_symbols,
        identity_history,
        symbol_transitions,
        corporate_actions,
        resolved_from_alias: requested_symbol != current_symbol
            || alias_row
                .as_ref()
                .and_then(|row| row.old_symbol.clone())
                .as_deref()
                == Some(requested_symbol),
    };
    Ok(Some(augment_context(connection, context)?))
}

fn load_chart_predecessor_history(
    connection: &Connection,
    exchange: &str,
    current_symbol: &str,
) -> AppResult<Vec<super::IdentityHistoryRow>> {
    let mut history = Vec::new();
    let mut symbol = current_symbol.to_string();
    let mut visited = HashSet::from([symbol.clone()]);
    let mut later_date: Option<String> = None;
    let mut statement = connection.prepare(
        "SELECT MIN(id), exchange, isin, current_symbol, current_name, old_symbol,
                old_name, new_symbol, new_name, effective_date, change_type
         FROM instrument_identity_history
         WHERE exchange = ? AND new_symbol = ?
           AND change_type IN ('SYMBOL_CHANGE', 'BOTH')
         GROUP BY exchange, isin, current_symbol, old_symbol, new_symbol, effective_date, change_type
         ORDER BY effective_date, MIN(id) LIMIT 2"
    ).map_err(|error| error.to_string())?;
    loop {
        let edges = statement
            .query_map(params![exchange, symbol], map_identity_history_row)
            .map_err(|error| error.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| error.to_string())?
            .into_iter()
            .filter(|row| history_matches_chart_settlement(exchange, current_symbol, row))
            .collect::<Vec<_>>();
        if edges.is_empty() {
            return Ok(history);
        }
        if edges.len() != 1 {
            return Err(format!(
                "Ambiguous chart predecessor history for {exchange}:{symbol}."
            ));
        }
        if history.len() == 32 {
            return Err("Chart predecessor history exceeds 32 transitions.".to_string());
        }
        let edge = edges.into_iter().next().unwrap();
        let predecessor = edge
            .old_symbol
            .as_deref()
            .filter(|value| !value.trim().is_empty())
            .ok_or_else(|| "Chart predecessor history has no old symbol.".to_string())?;
        if !visited.insert(predecessor.to_string()) {
            return Err("Chart predecessor history contains a cycle.".to_string());
        }
        if later_date
            .as_deref()
            .is_some_and(|date| edge.effective_date.as_str() >= date)
        {
            return Err(
                "Chart predecessor dates must increase along the rename chain.".to_string(),
            );
        }
        symbol = predecessor.to_string();
        later_date = Some(edge.effective_date.clone());
        history.push(edge);
    }
}

fn load_corporate_actions(
    connection: &Connection,
    exchange: &str,
    related_symbols: &[String],
    isin: Option<&str>,
) -> AppResult<Vec<CorporateActionRow>> {
    if related_symbols.is_empty() && isin.is_none() {
        return Ok(Vec::new());
    }

    // Resolve each identity branch through its existing index. A combined
    // symbol/ISIN OR can otherwise scan every action in the exchange when
    // planner statistics are absent. UNION also keeps overlapping aliases unique.
    let mut matches = Vec::new();
    let mut values = vec![Value::Text(exchange.to_string())];
    if !related_symbols.is_empty() {
        matches.push(format!(
            "SELECT id FROM corporate_actions WHERE exchange = ? AND symbol IN ({})",
            question_marks(related_symbols.len())
        ));
        values.push(Value::Text(exchange.to_string()));
        values.extend(
            related_symbols
                .iter()
                .cloned()
                .map(Value::Text)
                .collect::<Vec<_>>(),
        );
    }
    if let Some(isin_value) = isin {
        matches.push("SELECT id FROM corporate_actions WHERE isin = ?".to_string());
        values.push(Value::Text(isin_value.to_string()));
    }

    let sql = format!(
        "
          SELECT
            id,
            effective_date,
            action_type,
            factor,
            adjust_volume,
            ratio_num,
            ratio_den,
            old_face_value,
            new_face_value,
            cash_amount,
            source
          FROM corporate_actions NOT INDEXED
          WHERE exchange = ?
            AND id IN ({})
            AND action_type IN ('SPLIT', 'BONUS', 'DIVIDEND', 'RIGHTS', 'DEMERGER')
          ORDER BY effective_date ASC, id ASC
        ",
        matches.join(" UNION ")
    );

    let mut statement = connection
        .prepare(&sql)
        .map_err(|error| error.to_string())?;
    let actions = statement
        .query_map(params_from_iter(values), |row| {
            Ok(CorporateActionRow {
                id: row.get(0)?,
                effective_date: row.get(1)?,
                action_type: row.get(2)?,
                factor: row.get(3)?,
                adjust_volume: row.get(4)?,
                ratio_num: row.get(5)?,
                ratio_den: row.get(6)?,
                old_face_value: row.get(7)?,
                new_face_value: row.get(8)?,
                cash_amount: row.get(9)?,
                source: row.get(10)?,
            })
        })
        .map_err(|error| error.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| error.to_string())?;
    Ok(actions)
}

pub(super) fn load_unified_price_rows(
    folder_path: &Path,
    connection: &Connection,
    context: &ResolvedInstrumentContext,
    from: &str,
    to: &str,
) -> AppResult<Vec<PriceRow>> {
    let storage_mode = get_price_storage_mode(connection)?;
    load_unified_price_rows_with_mode(folder_path, connection, context, from, to, storage_mode)
}

/// Loads at most `limit` rows (the newest within `from..=to`) instead of the whole
/// history, then runs exactly the same merge/validation pipeline as the unbounded loader.
///
/// Bounding is per related symbol: each `.eod` file and each SQLite symbol contributes at
/// most `limit` rows. Identity/alias resolution still runs over whatever was read, and
/// `prev_close` is recomputed across the slice, so the newest rows are byte-identical to
/// an unbounded read of the same dates.
pub(super) fn load_unified_price_rows_bounded(
    folder_path: &Path,
    connection: &Connection,
    context: &ResolvedInstrumentContext,
    from: &str,
    to: &str,
    limit: usize,
) -> AppResult<Vec<PriceRow>> {
    let storage_mode = get_price_storage_mode(connection)?;
    let mut raw_rows = Vec::new();
    let from_u32 = date_to_u32(from);
    let to_u32 = date_to_u32(to);
    let limit = limit.max(1);

    let plugin = provider_plugin(&context.exchange);
    let resolver = plugin
        .as_deref()
        .and_then(|plugin| plugin.symbol_resolver());
    let resolved = resolver.map(|_| plugin_context(context));
    for symbol in &context.related_symbols {
        if !same_chart_settlement(&context.exchange, &context.current_symbol, symbol) {
            continue;
        }
        let bin_path = super::storage_paths::eod_path(folder_path, &context.exchange, symbol)?;
        if bin_path.exists() {
            let bin_file = BinaryEodFile::open(&bin_path)?;
            validate_provider_file_identity(resolver, &context.exchange, symbol, &bin_file)?;
            // Seeks to the newest `limit` records instead of decoding the whole file.
            let records = bin_file.read_range_bounded(from_u32, to_u32, limit)?;
            for r in records {
                raw_rows.push(eod_record_to_price_row(
                    &r,
                    symbol,
                    bin_file.header.price_scale,
                ));
            }
        } else if storage_mode == PriceStorageMode::Hybrid {
            let mut statement = connection
                .prepare(
                    "
                      SELECT
                        symbol,
                        date,
                        open,
                        high,
                        low,
                        close,
                        prev_close,
                        volume,
                        open_interest
                      FROM eod_prices
                      WHERE exchange = ?
                        AND symbol = ?
                        AND date BETWEEN ? AND ?
                      ORDER BY date DESC
                      LIMIT ?
                    ",
                )
                .map_err(|error| error.to_string())?;
            let sql_rows = statement
                .query_map(
                    params![context.exchange, symbol, from, to, limit as i64],
                    |row| {
                        Ok(PriceRow {
                            symbol: row.get(0)?,
                            date: row.get(1)?,
                            open: row.get(2)?,
                            high: row.get(3)?,
                            low: row.get(4)?,
                            close: row.get(5)?,
                            prev_close: row.get(6)?,
                            volume: row.get(7)?,
                            open_interest: row.get(8).unwrap_or(0),
                        })
                    },
                )
                .map_err(|error| error.to_string())?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|error| error.to_string())?;
            raw_rows.extend(sql_rows);
        }
    }

    let mut by_date = HashMap::<String, Vec<PriceRow>>::new();
    for row in raw_rows {
        by_date.entry(row.date.clone()).or_default().push(row);
    }

    let date_map = read_time_mapping::load(connection, &context.exchange, &context.current_symbol);
    let mut rows = by_date.into_iter().collect::<Vec<_>>();
    rows.sort_by(|left, right| left.0.cmp(&right.0));
    let merged = rows
        .into_iter()
        .map(|(date, rows)| {
            // CA-02C: a reviewed mapping may pick one history or quarantine the date.
            let Some(rows) = read_time_mapping::apply(date_map.as_deref(), &date, rows) else {
                return Ok(None);
            };
            if let Some(resolved) = &resolved {
                validate_merged_rows(resolver, &date, &rows, resolved)?;
            }
            Ok(select_preferred_price_row(&date, &rows, context))
        })
        .collect::<AppResult<Vec<_>>>()?
        .into_iter()
        .flatten()
        .collect::<Vec<_>>();
    let merged = recompute_prev_close(merged);
    Ok(guard_previous_close(
        &context.exchange,
        &context.current_symbol,
        merged,
    ))
}

pub(super) fn load_unified_price_rows_with_mode(
    folder_path: &Path,
    connection: &Connection,
    context: &ResolvedInstrumentContext,
    from: &str,
    to: &str,
    storage_mode: PriceStorageMode,
) -> AppResult<Vec<PriceRow>> {
    let mut raw_rows = Vec::new();
    let from_u32 = date_to_u32(from);
    let to_u32 = date_to_u32(to);

    let plugin = provider_plugin(&context.exchange);
    let resolver = plugin
        .as_deref()
        .and_then(|plugin| plugin.symbol_resolver());
    let resolved = resolver.map(|_| plugin_context(context));
    for symbol in &context.related_symbols {
        if !same_chart_settlement(&context.exchange, &context.current_symbol, symbol) {
            continue;
        }
        let bin_path = super::storage_paths::eod_path(folder_path, &context.exchange, symbol)?;
        if bin_path.exists() {
            let bin_file = BinaryEodFile::open(&bin_path)?;
            validate_provider_file_identity(resolver, &context.exchange, symbol, &bin_file)?;
            let records = bin_file.read_range(from_u32, to_u32)?;
            for r in records {
                raw_rows.push(eod_record_to_price_row(
                    &r,
                    symbol,
                    bin_file.header.price_scale,
                ));
            }
        } else if storage_mode == PriceStorageMode::Hybrid {
            // Fallback to SQLite for this symbol in Hybrid mode
            let mut statement = connection
                .prepare(
                    "
                      SELECT
                        symbol,
                        date,
                        open,
                        high,
                        low,
                        close,
                        prev_close,
                        volume,
                        open_interest
                      FROM eod_prices
                      WHERE exchange = ?
                        AND symbol = ?
                        AND date BETWEEN ? AND ?
                      ORDER BY date ASC
                    ",
                )
                .map_err(|error| error.to_string())?;
            let sql_rows = statement
                .query_map(params![context.exchange, symbol, from, to], |row| {
                    Ok(PriceRow {
                        symbol: row.get(0)?,
                        date: row.get(1)?,
                        open: row.get(2)?,
                        high: row.get(3)?,
                        low: row.get(4)?,
                        close: row.get(5)?,
                        prev_close: row.get(6)?,
                        volume: row.get(7)?,
                        open_interest: row.get(8).unwrap_or(0),
                    })
                })
                .map_err(|error| error.to_string())?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|error| error.to_string())?;
            raw_rows.extend(sql_rows);
        }
    }

    let mut by_date = HashMap::<String, Vec<PriceRow>>::new();
    for row in raw_rows {
        by_date.entry(row.date.clone()).or_default().push(row);
    }

    let date_map = read_time_mapping::load(connection, &context.exchange, &context.current_symbol);
    let mut rows = by_date.into_iter().collect::<Vec<_>>();
    rows.sort_by(|left, right| left.0.cmp(&right.0));
    let merged = rows
        .into_iter()
        .map(|(date, rows)| {
            // CA-02C: a reviewed mapping may pick one history or quarantine the date.
            let Some(rows) = read_time_mapping::apply(date_map.as_deref(), &date, rows) else {
                return Ok(None);
            };
            if let Some(resolved) = &resolved {
                validate_merged_rows(resolver, &date, &rows, resolved)?;
            }
            Ok(select_preferred_price_row(&date, &rows, context))
        })
        .collect::<AppResult<Vec<_>>>()?
        .into_iter()
        .flatten()
        .collect::<Vec<_>>();
    let merged = recompute_prev_close(merged);
    Ok(guard_previous_close(
        &context.exchange,
        &context.current_symbol,
        merged,
    ))
}

/// IEOD-01 I6: whether the Intraday settings of an exchange name say that daily
/// charts always read bars built from intraday data. Settings that cannot be
/// read count as "no", so a daily chart still opens from its own daily file.
fn daily_charts_always_built(connection: &Connection, exchange: &str) -> bool {
    super::intraday_settings_store::read_intraday_settings(connection, Some(exchange))
        .map(|stored| {
            stored.settings.daily_charts_read
                == super::intraday_time::DailyChartsRead::AlwaysIntraday
        })
        .unwrap_or(false)
}

/// IEOD-01 I6: whether a symbol has a daily file built from its 1-minute bars.
/// A name that is not safe as a path has none.
pub(crate) fn built_daily_file_exists(folder_path: &Path, exchange: &str, symbol: &str) -> bool {
    super::intraday_daily_build::daily_built_path(folder_path, exchange, symbol)
        .map(|path| path.exists())
        .unwrap_or(false)
}

/// IEOD-01 I6: the rows of a symbol's built daily file within `from..=to`,
/// oldest first; with a limit, the newest rows of the range. `None` when the
/// symbol has no built daily file. The file is only read.
pub(crate) fn read_built_daily_rows(
    folder_path: &Path,
    exchange: &str,
    symbol: &str,
    from: &str,
    to: &str,
    limit: Option<usize>,
) -> AppResult<Option<Vec<PriceRow>>> {
    if !built_daily_file_exists(folder_path, exchange, symbol) {
        return Ok(None);
    }
    let path = super::intraday_daily_build::daily_built_path(folder_path, exchange, symbol)?;
    let file = BinaryEodFile::open(&path)?;
    if !file.header.symbol.eq_ignore_ascii_case(symbol)
        || !file.header.exchange.eq_ignore_ascii_case(exchange)
    {
        return Err(format!(
            "The built daily file {} is for {} on {}, not for {symbol} on {exchange}.",
            path.display(),
            file.header.symbol,
            file.header.exchange
        ));
    }
    let (from, to) = (date_to_u32(from), date_to_u32(to));
    let records = match limit {
        Some(limit) => file.read_range_bounded(from, to, limit)?,
        None => file.read_range(from, to)?,
    };
    Ok(Some(
        records
            .iter()
            .map(|record| eod_record_to_price_row(record, symbol, file.header.price_scale))
            .collect(),
    ))
}

pub(crate) fn eod_record_to_price_row(r: &EodRecord, symbol: &str, scale: u32) -> PriceRow {
    PriceRow {
        symbol: symbol.to_string(),
        date: u32_to_date(r.date),
        open: r.open as f64 / scale as f64,
        high: r.high as f64 / scale as f64,
        low: r.low as f64 / scale as f64,
        close: r.close as f64 / scale as f64,
        prev_close: Some(r.prev_close as f64 / scale as f64),
        volume: r.volume as i64,
        open_interest: r.oi as i64,
    }
}

pub(crate) fn select_preferred_price_row(
    date: &str,
    rows: &[PriceRow],
    context: &ResolvedInstrumentContext,
) -> Option<PriceRow> {
    if rows.is_empty() {
        return None;
    }
    let expected_symbol = get_expected_symbol_for_date(context, date);
    if let Some(row) = rows.iter().find(|row| row.symbol == expected_symbol) {
        return Some(row.clone());
    }
    if let Some(row) = rows.iter().find(|row| row.symbol == context.current_symbol) {
        return Some(row.clone());
    }

    rows.iter().cloned().max_by(|left, right| {
        left.volume
            .cmp(&right.volume)
            .then_with(|| right.symbol.cmp(&left.symbol))
    })
}

fn get_expected_symbol_for_date(context: &ResolvedInstrumentContext, date: &str) -> String {
    if context.symbol_transitions.is_empty() {
        return context.current_symbol.clone();
    }

    let mut active_symbol = context
        .symbol_transitions
        .first()
        .and_then(|transition| {
            transition
                .old_symbol
                .clone()
                .or_else(|| transition.new_symbol.clone())
        })
        .unwrap_or_else(|| context.current_symbol.clone());

    for transition in &context.symbol_transitions {
        if date < transition.effective_date.as_str() {
            return active_symbol;
        }
        if let Some(new_symbol) = transition.new_symbol.clone() {
            active_symbol = new_symbol;
        }
    }

    active_symbol
}

pub(super) fn load_canonical_adjusted_price_rows(
    folder_path: &Path,
    connection: &Connection,
    context: &ResolvedInstrumentContext,
    include_dividend_adjustments: bool,
    include_rights_adjustments: bool,
) -> AppResult<Vec<PriceRow>> {
    let raw_rows =
        load_unified_price_rows(folder_path, connection, context, "1900-01-01", "2100-12-31")?;
    let adjusted_rows = apply_corporate_adjustments(
        raw_rows,
        &context.corporate_actions,
        include_dividend_adjustments,
        include_rights_adjustments,
    )?;
    Ok(guard_previous_close(
        &context.exchange,
        &context.current_symbol,
        adjusted_rows,
    ))
}

pub(crate) fn apply_corporate_adjustments(
    rows: Vec<PriceRow>,
    actions: &[CorporateActionRow],
    include_dividend_adjustments: bool,
    include_rights_adjustments: bool,
) -> AppResult<Vec<PriceRow>> {
    let readable_actions = build_readable_adjustment_actions(
        &rows,
        actions,
        include_dividend_adjustments,
        include_rights_adjustments,
    )?;
    if readable_actions.is_empty() {
        return Ok(recompute_prev_close(rows));
    }

    let adjusted_rows = rows
        .into_iter()
        .map(|row| {
            let mut price_factor = 1.0;
            let mut volume_factor = 1.0;
            for action in &readable_actions {
                if row.date < action.effective_date {
                    price_factor *= action.factor;
                    if action.adjust_volume == 1 {
                        volume_factor *= action.factor;
                    }
                }
            }

            if price_factor == 1.0 && volume_factor == 1.0 {
                return row;
            }

            PriceRow {
                open: round_price(row.open / price_factor),
                high: round_price(row.high / price_factor),
                low: round_price(row.low / price_factor),
                close: round_price(row.close / price_factor),
                prev_close: row
                    .prev_close
                    .map(|value| round_price(value / price_factor)),
                volume: ((row.volume as f64) * volume_factor).round().max(0.0) as i64,
                open_interest: ((row.open_interest as f64) * volume_factor)
                    .round()
                    .max(0.0) as i64,
                ..row
            }
        })
        .collect::<Vec<_>>();
    Ok(recompute_prev_close(adjusted_rows))
}

fn build_readable_adjustment_actions(
    rows: &[PriceRow],
    actions: &[CorporateActionRow],
    include_dividend_adjustments: bool,
    include_rights_adjustments: bool,
) -> AppResult<Vec<CorporateActionRow>> {
    let filtered_actions = actions
        .iter()
        .filter(|action| {
            if action.source.as_deref() == Some("LEGACY_MUTATED") {
                return false;
            }
            match action.action_type.as_str() {
                "SPLIT" | "BONUS" | "DEMERGER" => true,
                "DIVIDEND" => include_dividend_adjustments,
                "RIGHTS" => include_rights_adjustments,
                _ => false,
            }
        })
        .cloned()
        .collect::<Vec<_>>();

    let mut readable_actions = Vec::new();
    // Sorted, so dividends always apply oldest ex-date first. Multiplying the
    // same factors in another order can change the last digit of the result.
    let mut dividends_by_date: BTreeMap<String, Vec<CorporateActionRow>> = BTreeMap::new();
    for action in filtered_actions {
        if action.action_type == "DIVIDEND" {
            dividends_by_date
                .entry(action.effective_date.clone())
                .or_default()
                .push(action);
        } else {
            readable_actions.push(action);
        }
    }

    for (effective_date, dividend_actions) in dividends_by_date {
        if !rows.iter().any(|row| row.date < effective_date) {
            continue;
        }

        // Approval recorded F = P / (P - D) against the actual cum-date close.
        // Sum D/P = 1 - 1/F for same-day components, rather than deriving a new
        // basis from whichever bars happen to be in a chart/export date range.
        let mut total_price_reduction = 0.0;
        let total_cash = dividend_actions.iter().try_fold(0.0, |total, action| {
            let cash = action.cash_amount.ok_or_else(|| {
                format!(
                    "Dividend adjustment on {effective_date} is missing a cash amount per share."
                )
            })?;
            if !cash.is_finite() || cash <= 0.0 {
                return Err(format!(
                    "Dividend adjustment on {effective_date} requires positive cash amounts."
                ));
            }
            if !action.factor.is_finite() || action.factor <= 1.0 {
                return Err(format!(
                    "Dividend adjustment on {effective_date} requires a valid recorded factor."
                ));
            }
            total_price_reduction += 1.0 - 1.0 / action.factor;
            Ok(total + cash)
        })?;
        if !total_cash.is_finite()
            || !total_price_reduction.is_finite()
            || total_price_reduction <= 0.0
            || total_price_reduction >= 1.0
        {
            return Err(format!(
                "Combined dividend cash on {effective_date} must be positive and smaller than the local previous close."
            ));
        }

        let mut combined_action = dividend_actions[0].clone();
        combined_action.cash_amount = Some(total_cash);
        combined_action.factor = 1.0 / (1.0 - total_price_reduction);
        combined_action.adjust_volume = 0;
        readable_actions.push(combined_action);
    }

    Ok(readable_actions)
}

pub(crate) fn recompute_prev_close(rows: Vec<PriceRow>) -> Vec<PriceRow> {
    let mut previous_close = None;
    rows.into_iter()
        .map(|row| {
            let next_row = PriceRow {
                prev_close: previous_close,
                ..row
            };
            previous_close = Some(next_row.close);
            next_row
        })
        .collect()
}

pub(super) fn build_chart_events(
    context: &ResolvedInstrumentContext,
    from: &str,
    to: &str,
) -> Vec<ChartEventRecord> {
    let mut events = Vec::new();

    for action in &context.corporate_actions {
        if action.effective_date.as_str() < from || action.effective_date.as_str() > to {
            continue;
        }
        let ratio_text = if let (Some(num), Some(den)) = (action.ratio_num, action.ratio_den) {
            Some(format!(
                "{}:{}",
                trim_numeric_string(num),
                trim_numeric_string(den)
            ))
        } else {
            None
        };
        let face_value_text = if let (Some(old_value), Some(new_value)) =
            (action.old_face_value, action.new_face_value)
        {
            format!(
                " | FV {} -> {}",
                trim_numeric_string(old_value),
                trim_numeric_string(new_value)
            )
        } else {
            String::new()
        };
        let event_type = action.action_type.clone();
        let cash_text = action
            .cash_amount
            .map(|value| format!(" Rs {}", trim_numeric_string(value)))
            .unwrap_or_default();
        let (label, description) = match event_type.as_str() {
            "SPLIT" => (
                "S",
                format!(
                    "Split{}{}",
                    ratio_text
                        .as_ref()
                        .map(|value| format!(" {value}"))
                        .unwrap_or_default(),
                    face_value_text
                ),
            ),
            "BONUS" => (
                "B",
                format!(
                    "Bonus{}",
                    ratio_text
                        .as_ref()
                        .map(|value| format!(" {value}"))
                        .unwrap_or_default()
                ),
            ),
            "DIVIDEND" => ("D", format!("Dividend{}", cash_text)),
            "RIGHTS" => (
                "R",
                format!(
                    "Rights{}{}",
                    ratio_text
                        .as_ref()
                        .map(|value| format!(" {value}"))
                        .unwrap_or_default(),
                    if cash_text.is_empty() {
                        String::new()
                    } else {
                        format!(" @{}", cash_text)
                    }
                ),
            ),
            _ => continue,
        };
        events.push(ChartEventRecord {
            id: format!("corp-{}", action.id),
            effective_date: action.effective_date.clone(),
            event_type,
            label: label.to_string(),
            description,
        });
    }

    for change in &context.identity_history {
        if change.effective_date.as_str() < from || change.effective_date.as_str() > to {
            continue;
        }
        if change.change_type == "NAME_CHANGE" || change.change_type == "BOTH" {
            events.push(ChartEventRecord {
                id: format!("name-{}", change.id),
                effective_date: change.effective_date.clone(),
                event_type: "NAME_CHANGE".to_string(),
                label: "N".to_string(),
                description: format!(
                    "Name change: {} -> {}",
                    change
                        .old_name
                        .clone()
                        .unwrap_or_else(|| "Unknown".to_string()),
                    change
                        .new_name
                        .clone()
                        .or_else(|| change.current_name.clone())
                        .unwrap_or_else(|| "Unknown".to_string())
                ),
            });
        }
        if change.change_type == "SYMBOL_CHANGE" || change.change_type == "BOTH" {
            events.push(ChartEventRecord {
                id: format!("symbol-{}", change.id),
                effective_date: change.effective_date.clone(),
                event_type: "SYMBOL_CHANGE".to_string(),
                label: "T".to_string(),
                description: format!(
                    "Ticker change: {} -> {}",
                    change
                        .old_symbol
                        .clone()
                        .unwrap_or_else(|| "Unknown".to_string()),
                    change
                        .new_symbol
                        .clone()
                        .or_else(|| change.current_symbol.clone())
                        .unwrap_or_else(|| "Unknown".to_string())
                ),
            });
        }
    }

    events.sort_by(|left, right| {
        left.effective_date
            .cmp(&right.effective_date)
            .then_with(|| left.label.cmp(&right.label))
    });
    events
}

pub(super) fn find_instrument_record(
    connection: &Connection,
    symbol: &str,
    exchange: &str,
) -> AppResult<Option<InstrumentRecord>> {
    connection
        .query_row(
            "
              SELECT symbol, exchange, isin, name, series, COALESCE(is_active, 1), sector, industry
              FROM instruments
              WHERE symbol = ? AND exchange = ?
            ",
            params![symbol, exchange],
            |row| {
                Ok(InstrumentRecord {
                    symbol: row.get(0)?,
                    exchange: row.get(1)?,
                    isin: row.get(2)?,
                    name: row.get(3)?,
                    series: row.get(4)?,
                    is_active: row.get::<_, i64>(5)? != 0,
                    lifecycle_status: None,
                    last_price_date: None,
                    exchange_latest_price_date: None,
                    sector: row.get(6)?,
                    industry: row.get(7)?,
                })
            },
        )
        .optional()
        .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::set_price_storage_mode;
    use rusqlite::params;
    use std::fs;
    use tempfile::tempdir;

    #[test]
    fn corporate_action_lookup_preserves_alias_isin_union_and_order() {
        let connection = Connection::open_in_memory().unwrap();
        connection.execute_batch(
            "CREATE TABLE corporate_actions (
                id INTEGER PRIMARY KEY, symbol TEXT, exchange TEXT, isin TEXT,
                effective_date TEXT, action_type TEXT, factor REAL DEFAULT 2,
                adjust_volume INTEGER DEFAULT 1, ratio_num REAL, ratio_den REAL,
                old_face_value REAL, new_face_value REAL, cash_amount REAL, source TEXT
             );
             CREATE INDEX lookup_symbol ON corporate_actions(exchange,symbol,effective_date);
             CREATE INDEX lookup_isin ON corporate_actions(isin,effective_date);
             INSERT INTO corporate_actions(id,symbol,exchange,isin,effective_date,action_type) VALUES
                (1,'OLD','NSE','MATCH','2026-08-01','SPLIT'),
                (2,'NEW','NSE','MATCH','2026-08-01','BONUS'),
                (3,'ALIAS','NSE','OTHER','2026-08-02','DIVIDEND'),
                (4,'NEW','BSE','MATCH','2026-08-01','SPLIT'),
                (5,'OTHER','NSE','OTHER','2026-08-01','BONUS'),
                (6,'NEW','NSE','MATCH','2026-08-01','OTHER'),
                (7,'RENAMED','NSE','MATCH','2026-07-01','RIGHTS'),
                (8,'UNLISTED','NSE','','2026-06-01','DEMERGER');"
        ).unwrap();
        let ids = |symbols: &[&str], isin: Option<&str>, exchange: &str| {
            load_corporate_actions(
                &connection,
                exchange,
                &symbols.iter().map(|s| s.to_string()).collect::<Vec<_>>(),
                isin,
            )
            .unwrap()
            .into_iter()
            .map(|action| action.id)
            .collect::<Vec<_>>()
        };
        assert_eq!(
            ids(&["NEW", "ALIAS", "NEW"], Some("MATCH"), "NSE"),
            vec![7, 1, 2, 3]
        );
        assert_eq!(ids(&["ALIAS"], None, "NSE"), vec![3]);
        assert_eq!(ids(&[], Some("MATCH"), "NSE"), vec![7, 1, 2]);
        assert!(ids(&[], None, "NSE").is_empty());
        assert_eq!(ids(&["NEW"], Some("MATCH"), "BSE"), vec![4]);
        assert_eq!(ids(&[], Some(""), "NSE"), vec![8]);
    }

    // Characterization only. This documents the open ownership decision,
    // not a rule that either settlement is entitled to the other's action.
    #[test]
    fn p4b6_shared_settlement_isin_exposes_both_action_ids() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(
            "CREATE TABLE corporate_actions (
            id INTEGER PRIMARY KEY, symbol TEXT, exchange TEXT, isin TEXT,
            effective_date TEXT, action_type TEXT, factor REAL DEFAULT 2,
            adjust_volume INTEGER DEFAULT 1, ratio_num REAL, ratio_den REAL,
            old_face_value REAL, new_face_value REAL, cash_amount REAL, source TEXT);
            INSERT INTO corporate_actions(id,symbol,exchange,isin,effective_date,action_type) VALUES
              (1,'ABC','BSE','SHARED','2026-02-02','SPLIT'),
              (2,'ABC#','BSE','SHARED','2026-02-02','SPLIT');",
        )
        .unwrap();
        for symbol in ["ABC", "ABC#"] {
            let rows =
                load_corporate_actions(&db, "BSE", &[symbol.into()], Some("SHARED")).unwrap();
            assert_eq!(rows.iter().map(|row| row.id).collect::<Vec<_>>(), [1, 2]);
            assert_eq!(
                load_corporate_actions(&db, "BSE", &[symbol.into()], None)
                    .unwrap()
                    .len(),
                1
            );
        }
    }

    fn chart_rename_chain_db() -> Connection {
        let connection = setup_test_db();
        connection
            .execute_batch(
                "ALTER TABLE instruments ADD COLUMN isin TEXT;
             ALTER TABLE instruments ADD COLUMN series TEXT;
             ALTER TABLE instruments ADD COLUMN is_active INTEGER;
             ALTER TABLE instruments ADD COLUMN sector TEXT;
             ALTER TABLE instruments ADD COLUMN industry TEXT;
             CREATE TABLE instrument_identity_history (
               id INTEGER PRIMARY KEY, exchange TEXT, isin TEXT, current_symbol TEXT,
               current_name TEXT, old_symbol TEXT, old_name TEXT, new_symbol TEXT,
               new_name TEXT, effective_date TEXT, change_type TEXT);
             CREATE TABLE corporate_actions (
               id INTEGER PRIMARY KEY, symbol TEXT, exchange TEXT, isin TEXT,
               effective_date TEXT, action_type TEXT, factor REAL, adjust_volume INTEGER,
               ratio_num REAL, ratio_den REAL, old_face_value REAL, new_face_value REAL,
               cash_amount REAL, source TEXT);
             INSERT INTO instruments(symbol,exchange,isin,is_active) VALUES
               ('WEIZFOREX','NSE','OLDISIN',0), ('EBIXFOREX','NSE',NULL,0),
               ('DELPHIFX','NSE','NEWISIN',1);
             INSERT INTO instrument_identity_history
               (id,exchange,isin,current_symbol,old_symbol,new_symbol,effective_date,change_type)
             VALUES (1,'NSE',NULL,'EBIXFOREX','WEIZFOREX','EBIXFOREX','2020-03-20','SYMBOL_CHANGE'),
               (2,'NSE','NEWISIN','DELPHIFX','EBIXFOREX','DELPHIFX','2021-09-01','BOTH'),
               (3,'BSE',NULL,'WEIZFOREX','UNRELATED','WEIZFOREX','2010-01-01','SYMBOL_CHANGE');",
            )
            .unwrap();
        connection
    }

    #[test]
    fn ipc01_pages_reassemble_canonical_history_across_alias_and_storage() {
        let connection = chart_rename_chain_db();
        set_price_storage_mode(&connection, PriceStorageMode::Hybrid).unwrap();
        connection
            .execute_batch(
                "INSERT INTO eod_prices(symbol,exchange,date,open,high,low,close,volume,open_interest) VALUES
                  ('EBIXFOREX','NSE','2020-03-20',52,54,48,50,222,8),
                  ('DELPHIFX','NSE','2021-09-01',54,56,50,52,333,10);
                 INSERT INTO corporate_actions(id,symbol,exchange,isin,effective_date,
                  action_type,factor,adjust_volume,cash_amount,source) VALUES
                  (1,'DELPHIFX','NSE','NEWISIN','2020-03-20','SPLIT',2,1,NULL,'NSE_API'),
                  (2,'DELPHIFX','NSE','NEWISIN','2021-09-01','DIVIDEND',1.25,0,10,'NSE_API');",
            )
            .unwrap();
        let dir = tempdir().unwrap();
        let binary_dir = dir.path().join("eod_data").join("NSE");
        fs::create_dir_all(&binary_dir).unwrap();
        let mut records = [20200317, 20200318, 20200319].map(|date| EodRecord {
            date,
            flags: 0,
            open: 9900,
            high: 10200,
            low: 9800,
            close: 10000,
            prev_close: 0,
            volume: 111,
            oi: 7,
        });
        BinaryEodFile::write_all(
            binary_dir.join("WEIZFOREX.eod"),
            "WEIZFOREX",
            "NSE",
            100,
            &mut records,
        )
        .unwrap();

        let read = |request: &EodDataInputPayload| {
            read_chart_data(
                dir.path(),
                &connection,
                request,
                &request.symbol,
                &request.exchange,
            )
        };
        for adjusted in [false, true] {
            let mut request: EodDataInputPayload = serde_json::from_value(serde_json::json!({
                "symbol": "DELPHIFX",
                "exchange": "NSE",
                "adjusted": adjusted,
                "includeDividendAdjustments": true,
                "includeRightsAdjustments": true
            }))
            .unwrap();
            let full = read(&request).unwrap();
            assert_eq!(full.bars.len(), 5);
            assert!(!full.events.is_empty());
            assert!(full.history_page.is_none());
            let mut stitched = Vec::new();
            let mut before = None;
            for expected_count in [2, 2, 1] {
                request.history_page = Some(EodHistoryPageInput {
                    version: 1,
                    limit: 2,
                    before,
                });
                let page = read(&request).unwrap();
                assert_eq!(page.bars.len(), expected_count);
                assert_eq!(
                    serde_json::to_value(page.events).unwrap(),
                    serde_json::to_value(&full.events).unwrap()
                );
                before = page.history_page.unwrap().next_before;
                stitched.splice(..0, page.bars);
            }
            assert!(before.is_none());
            assert_eq!(
                serde_json::to_value(stitched).unwrap(),
                serde_json::to_value(full.bars).unwrap()
            );
            request.history_page.as_mut().unwrap().before = Some("2020-03-17".to_string());
            let empty = read(&request).unwrap();
            assert!(empty.bars.is_empty());
            assert!(empty.history_page.unwrap().next_before.is_none());
            request.history_page.as_mut().unwrap().before = Some("2020-02-30".to_string());
            assert!(read(&request).is_err());
        }
    }

    #[test]
    fn ipc01_raw_wire_preserves_signed_64_bit_fields_and_empty_envelopes() {
        for count in [0, 1] {
            let result = EodDataResult {
                requested_symbol: "TEST".to_string(),
                requested_exchange: "NSE".to_string(),
                adjusted: false,
                include_dividend_adjustments: false,
                include_rights_adjustments: false,
                instrument: None,
                bars: (0..count)
                    .map(|_| EodRow {
                        date: "2025-01-01".to_string(),
                        open: 1.0,
                        high: 2.0,
                        low: 0.5,
                        close: 1.25,
                        prev_close: Some(1.5),
                        volume: i64::MAX,
                        open_interest: i64::MIN,
                    })
                    .collect(),
                events: Vec::new(),
                built_daily: None,
                history_page: None,
            };
            let bytes = encode_raw_eod_result(result).unwrap();
            let u32_at = |offset| u32::from_le_bytes(bytes[offset..offset + 4].try_into().unwrap());
            assert_eq!(&bytes[..8], b"EODI\x01\x00\x40\x00");
            assert_eq!(u32_at(8), count);
            assert_eq!(u32_at(12), RAW_HEADER_BYTES);
            let offset = u32_at(20) as usize;
            assert_eq!(offset, (RAW_HEADER_BYTES + u32_at(16)) as usize);
            assert_eq!(bytes.len(), offset + count as usize * 64);
            let metadata: serde_json::Value = serde_json::from_slice(&bytes[24..offset]).unwrap();
            assert_eq!(metadata["barCount"], count);
            assert!(metadata.get("barsB64").is_none());
            if count > 0 {
                assert_eq!(&bytes[offset + 48..offset + 56], &i64::MAX.to_le_bytes());
                assert_eq!(&bytes[offset + 56..offset + 64], &i64::MIN.to_le_bytes());
            }
        }
    }

    fn bse_settlement_db() -> Connection {
        let connection = chart_rename_chain_db();
        connection
            .execute_batch(
                "INSERT INTO instruments(symbol,exchange,isin,is_active) VALUES
               ('OLDTCS','BSE','TCSISIN',0), ('TCS','BSE','TCSISIN',1),
               ('OLDTCS#','BSE','TCSISIN',0), ('TCS#','BSE','TCSISIN',1);
             INSERT INTO instrument_identity_history
               (id,exchange,isin,current_symbol,old_symbol,new_symbol,effective_date,change_type)
             VALUES (10,'BSE','TCSISIN','TCS','OLDTCS','TCS','2025-08-01','SYMBOL_CHANGE'),
               (11,'BSE','TCSISIN','TCS#','OLDTCS#','TCS#','2025-08-01','SYMBOL_CHANGE');",
            )
            .unwrap();
        connection
    }

    #[test]
    fn bse_settlement_binary_charts_preserve_same_cycle_renames_without_cross_fill() {
        let connection = bse_settlement_db();
        let dir = tempdir().unwrap();
        let binary_dir = dir.path().join("eod_data").join("BSE");
        fs::create_dir_all(&binary_dir).unwrap();
        for (symbol, data) in [
            ("OLDTCS", vec![(20250731, 3100.0, 100)]),
            (
                "TCS",
                vec![(20250811, 3040.35, 82049), (20261023, 2528.0, 200)],
            ),
            ("OLDTCS#", vec![(20250731, 3090.0, 1)]),
            ("TCS#", vec![(20250811, 3040.35, 1), (20250812, 3050.0, 2)]),
        ] {
            let mut records = data
                .into_iter()
                .map(|(date, close, volume)| EodRecord {
                    date,
                    flags: 0,
                    open: (close * 10000.0) as i64,
                    high: (close * 10000.0) as i64,
                    low: (close * 10000.0) as i64,
                    close: (close * 10000.0) as i64,
                    prev_close: 0,
                    volume,
                    oi: 0,
                })
                .collect::<Vec<_>>();
            BinaryEodFile::write_all(
                binary_dir.join(format!("{symbol}.eod")),
                symbol,
                "BSE",
                10000,
                &mut records,
            )
            .unwrap();
        }
        for mode in [PriceStorageMode::Binary, PriceStorageMode::Hybrid] {
            set_price_storage_mode(&connection, mode).unwrap();
            for (symbol, expected_symbols, expected_dates, expected_volumes) in [
                (
                    "TCS",
                    vec!["OLDTCS", "TCS"],
                    vec!["2025-07-31", "2025-08-11", "2026-10-23"],
                    vec![100, 82049, 200],
                ),
                (
                    "TCS#",
                    vec!["OLDTCS#", "TCS#"],
                    vec!["2025-07-31", "2025-08-11", "2025-08-12"],
                    vec![1, 1, 2],
                ),
            ] {
                let context = resolve_instrument_context(&connection, symbol, "BSE")
                    .unwrap()
                    .unwrap();
                let mut related = context.related_symbols.clone();
                related.sort();
                assert_eq!(related, expected_symbols);
                assert_eq!(context.symbol_transitions.len(), 1);
                assert_eq!(
                    get_expected_symbol_for_date(&context, "2025-07-31"),
                    expected_symbols[0]
                );
                let rows = load_unified_price_rows(
                    dir.path(),
                    &connection,
                    &context,
                    "1900-01-01",
                    "2100-01-01",
                )
                .unwrap();
                assert_eq!(
                    rows.iter().map(|row| row.date.as_str()).collect::<Vec<_>>(),
                    expected_dates
                );
                assert_eq!(
                    rows.iter().map(|row| row.volume).collect::<Vec<_>>(),
                    expected_volumes
                );
            }
        }
    }

    #[test]
    fn bse_settlement_hybrid_loader_filters_opposite_cycle_in_supplied_context() {
        let connection = bse_settlement_db();
        set_price_storage_mode(&connection, PriceStorageMode::Hybrid).unwrap();
        connection
            .execute_batch(
                "INSERT INTO eod_prices(symbol,exchange,date,open,high,low,close,volume) VALUES
               ('TCS','BSE','2026-10-23',2500,2530,2490,2528,82049),
               ('TCS#','BSE','2025-08-11',3040,3040,3040,3040.35,1);",
            )
            .unwrap();
        let dir = tempdir().unwrap();
        for (symbol, opposite, expected_date, expected_volume) in [
            ("TCS", "TCS#", "2026-10-23", 82049),
            ("TCS#", "TCS", "2025-08-11", 1),
        ] {
            let mut context = resolve_instrument_context(&connection, symbol, "BSE")
                .unwrap()
                .unwrap();
            context.related_symbols.push(opposite.to_string());
            let rows = load_unified_price_rows(
                dir.path(),
                &connection,
                &context,
                "1900-01-01",
                "2100-01-01",
            )
            .unwrap();
            assert_eq!(rows.len(), 1);
            assert_eq!(rows[0].date, expected_date);
            assert_eq!(rows[0].volume, expected_volume);
        }
    }

    #[test]
    fn bse_settlement_cross_cycle_history_is_not_a_ticker_rename() {
        let connection = bse_settlement_db();
        connection
            .execute_batch(
                "INSERT INTO instrument_identity_history
               (id,exchange,isin,current_symbol,old_symbol,new_symbol,effective_date,change_type)
             VALUES (12,'BSE','TCSISIN','TCS#','TCS','TCS#','2026-01-01','SYMBOL_CHANGE');",
            )
            .unwrap();
        for symbol in ["TCS", "TCS#"] {
            let context = resolve_instrument_context(&connection, symbol, "BSE")
                .unwrap()
                .unwrap();
            assert_eq!(context.current_symbol, symbol);
            assert!(context.identity_history.iter().all(|row| row.id != 12));
            assert!(context
                .related_symbols
                .iter()
                .all(|related| { related.ends_with('#') == symbol.ends_with('#') }));
        }
    }

    #[test]
    fn chart_rename_chain_routes_old_prices_and_existing_dividends_once() {
        let connection = chart_rename_chain_db();
        set_price_storage_mode(&connection, PriceStorageMode::Hybrid).unwrap();
        let events = [
            (10199, "2015-09-04", "2015-09-03", 245.4, 7.5),
            (9769, "2016-03-18", "2016-03-17", 188.15, 7.5),
            (8699, "2017-08-14", "2017-08-11", 707.85, 3.0),
            (7991, "2018-07-30", "2018-07-27", 538.8, 1.0),
        ];
        for (id, date, previous, close, cash) in events {
            connection
                .execute(
                    "INSERT INTO corporate_actions(id,symbol,exchange,isin,effective_date,
                 action_type,factor,adjust_volume,cash_amount,source)
                 VALUES (?,'EBIXFOREX','NSE','OLDISIN',?,'DIVIDEND',?,0,?,'NSE_API')",
                    params![id, date, close / (close - cash), cash],
                )
                .unwrap();
            for trade_date in [previous, date] {
                connection
                    .execute(
                        "INSERT INTO eod_prices(symbol,exchange,date,open,high,low,close,volume)
                     VALUES ('WEIZFOREX','NSE',?,?,?,?,?,100)",
                        params![trade_date, close, close, close, close],
                    )
                    .unwrap();
            }
        }
        let context = resolve_instrument_context(&connection, "DELPHIFX", "NSE")
            .unwrap()
            .unwrap();
        assert_eq!(context.current_symbol, "DELPHIFX");
        assert_eq!(context.isin.as_deref(), Some("NEWISIN"));
        let mut symbols = context.related_symbols.clone();
        symbols.sort();
        assert_eq!(symbols, vec!["DELPHIFX", "EBIXFOREX", "WEIZFOREX"]);
        assert_eq!(context.symbol_transitions.len(), 2);
        assert_eq!(
            get_expected_symbol_for_date(&context, "2015-09-03"),
            "WEIZFOREX"
        );
        assert_eq!(
            get_expected_symbol_for_date(&context, "2020-03-20"),
            "EBIXFOREX"
        );
        assert_eq!(
            get_expected_symbol_for_date(&context, "2021-09-01"),
            "DELPHIFX"
        );
        assert_eq!(context.corporate_actions.len(), 4);
        let dir = tempdir().unwrap();
        let rows = load_unified_price_rows(
            dir.path(),
            &connection,
            &context,
            "1900-01-01",
            "2100-01-01",
        )
        .unwrap();
        assert_eq!(rows.len(), 8);
        let binary_dir = dir.path().join("eod_data").join("NSE");
        fs::create_dir_all(&binary_dir).unwrap();
        let path = binary_dir.join("WEIZFOREX.eod");
        let mut records = rows
            .iter()
            .map(|row| EodRecord {
                date: date_to_u32(&row.date),
                flags: 0,
                open: (row.open * 10000.0).round() as i64,
                high: (row.high * 10000.0).round() as i64,
                low: (row.low * 10000.0).round() as i64,
                close: (row.close * 10000.0).round() as i64,
                prev_close: 0,
                volume: row.volume as u64,
                oi: 0,
            })
            .collect::<Vec<_>>();
        BinaryEodFile::write_all(&path, "WEIZFOREX", "NSE", 10000, &mut records).unwrap();
        let original_bytes = fs::read(&path).unwrap();
        set_price_storage_mode(&connection, PriceStorageMode::Binary).unwrap();
        let rows = load_unified_price_rows(
            dir.path(),
            &connection,
            &context,
            "1900-01-01",
            "2100-01-01",
        )
        .unwrap();
        assert_eq!(rows.len(), 8);
        let adjusted =
            apply_corporate_adjustments(rows.clone(), &context.corporate_actions, true, false)
                .unwrap();
        for (raw, actual) in rows.iter().zip(&adjusted) {
            let product: f64 = context
                .corporate_actions
                .iter()
                .filter(|action| raw.date < action.effective_date)
                .map(|action| action.factor)
                .product();
            assert_eq!(actual.close, round_price(raw.close / product));
            assert_eq!(actual.volume, raw.volume);
        }
        let disabled =
            apply_corporate_adjustments(rows.clone(), &context.corporate_actions, false, false)
                .unwrap();
        assert_eq!(disabled[0].close, rows[0].close);
        let exact = resolve_exact_instrument_context(&connection, "DELPHIFX", "NSE")
            .unwrap()
            .unwrap();
        assert_eq!(exact.related_symbols, vec!["DELPHIFX"]);
        assert!(exact.corporate_actions.is_empty());
        assert_eq!(fs::read(path).unwrap(), original_bytes);
    }

    #[test]
    fn chart_rename_chain_rejects_ambiguous_cyclic_and_unordered_history() {
        for (sql, reason) in [
            ("INSERT INTO instrument_identity_history SELECT 4,exchange,isin,current_symbol,current_name,'OTHER',old_name,new_symbol,new_name,effective_date,change_type FROM instrument_identity_history WHERE id=1", "Ambiguous"),
            ("UPDATE instrument_identity_history SET old_symbol='DELPHIFX' WHERE id=1", "cycle"),
            ("UPDATE instrument_identity_history SET effective_date='2022-01-01' WHERE id=1", "dates"),
        ] {
            let connection = chart_rename_chain_db();
            connection.execute_batch(sql).unwrap();
            let error = resolve_instrument_context(&connection, "DELPHIFX", "NSE").err().unwrap();
            assert!(error.contains(reason), "{error}");
        }
    }

    #[test]
    fn chart_rename_chain_duplicate_edges_preserve_evidence_and_expose_conflicts() {
        let connection = chart_rename_chain_db();
        for id in [4, 5, 6] {
            connection.execute("INSERT INTO instrument_identity_history
                SELECT ?,exchange,isin,current_symbol,current_name,old_symbol,old_name,new_symbol,new_name,effective_date,change_type
                FROM instrument_identity_history WHERE id=2", [id]).unwrap();
        }
        // Repeated ingestion may enrich descriptive names without changing the ticker edge.
        connection.execute("UPDATE instrument_identity_history SET old_name='Enriched company name' WHERE id=5", []).unwrap();
        connection.execute_batch("PRAGMA query_only=ON").unwrap();
        let context = resolve_instrument_context(&connection, "DELPHIFX", "NSE")
            .unwrap()
            .unwrap();
        assert_eq!(context.symbol_transitions.len(), 2);
        assert_eq!(context.identity_history.len(), 2);
        assert_eq!(
            connection
                .query_row(
                    "SELECT COUNT(*) FROM instrument_identity_history",
                    [],
                    |r| r.get::<_, i64>(0)
                )
                .unwrap(),
            6
        );
        connection.execute_batch("PRAGMA query_only=OFF").unwrap();
        // A later contradictory observation must not be hidden by LIMIT 2 duplicates.
        for mutation in [
            "old_symbol='OTHER'",
            "effective_date='2021-09-02'",
            "isin='OTHER'",
        ] {
            connection
                .execute(
                    &format!("UPDATE instrument_identity_history SET {mutation} WHERE id=6"),
                    [],
                )
                .unwrap();
            let error = load_chart_predecessor_history(&connection, "NSE", "DELPHIFX")
                .err()
                .unwrap();
            assert!(error.contains("Ambiguous"), "{error}");
            connection
                .execute("DELETE FROM instrument_identity_history WHERE id=6", [])
                .unwrap();
            connection.execute("INSERT INTO instrument_identity_history SELECT 6,exchange,isin,current_symbol,current_name,old_symbol,old_name,new_symbol,new_name,effective_date,change_type FROM instrument_identity_history WHERE id=2", []).unwrap();
        }
    }

    #[test]
    #[ignore = "Explicit read-only acceptance on a disposable online backup"]
    fn chart_rename_chain_chembondch_copy_acceptance() {
        let folder = std::path::PathBuf::from(std::env::var("CA_DUPLICATE_EDGE_AUDIT").unwrap());
        assert!(folder.is_absolute());
        assert_eq!(
            folder.file_name().unwrap(),
            "ca-duplicate-chart-edges-20261024"
        );
        let connection = Connection::open_with_flags(
            folder.join("market-data.sqlite3"),
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
        )
        .unwrap();
        connection.execute_batch("PRAGMA query_only=ON").unwrap();
        let count = || {
            connection.query_row("SELECT COUNT(*) FROM instrument_identity_history WHERE exchange='NSE' AND old_symbol='CHEMBONDIN' AND new_symbol='CHEMBONDCH'", [], |r| r.get::<_, i64>(0)).unwrap()
        };
        assert_eq!(count(), 2);
        let context = resolve_instrument_context(&connection, "CHEMBONDCH", "NSE")
            .unwrap()
            .unwrap();
        assert!(context.related_symbols.iter().any(|s| s == "CHEMBONDIN"));
        assert_eq!(
            context
                .symbol_transitions
                .iter()
                .filter(|e| e.old_symbol.as_deref() == Some("CHEMBONDIN")
                    && e.new_symbol.as_deref() == Some("CHEMBONDCH"))
                .count(),
            1
        );
        assert_eq!(count(), 2);
        println!("PASS CHEMBONDCH: two retained evidence rows, one logical chart transition; read-only resolution succeeds.");
    }

    #[test]
    fn chart_rename_chain_enforces_depth_bound() {
        let connection = chart_rename_chain_db();
        connection
            .execute("DELETE FROM instrument_identity_history", [])
            .unwrap();
        for index in 0..33 {
            connection
                .execute(
                    "INSERT INTO instrument_identity_history
                 (exchange,old_symbol,new_symbol,effective_date,change_type)
                 VALUES ('NSE',?,?,?,'SYMBOL_CHANGE')",
                    params![
                        format!("S{index}"),
                        format!("S{}", index + 1),
                        format!("{:04}-01-01", 1900 + index)
                    ],
                )
                .unwrap();
        }
        assert!(load_chart_predecessor_history(&connection, "NSE", "S33")
            .err()
            .unwrap()
            .contains("32 transitions"));
        assert_eq!(
            load_chart_predecessor_history(&connection, "NSE", "S32")
                .unwrap()
                .len(),
            32
        );
    }

    fn setup_test_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute(
            "CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT DEFAULT (datetime('now')))",
            [],
        ).unwrap();
        conn.execute(
            "CREATE TABLE instruments (symbol TEXT, exchange TEXT, name TEXT, updated_at TEXT, PRIMARY KEY(symbol, exchange))",
            [],
        ).unwrap();
        conn.execute(
            "CREATE TABLE eod_prices (
                symbol TEXT,
                exchange TEXT,
                date TEXT,
                open REAL,
                high REAL,
                low REAL,
                close REAL,
                prev_close REAL,
                volume INTEGER,
                open_interest INTEGER,
                PRIMARY KEY(symbol, exchange, date)
            )",
            [],
        )
        .unwrap();
        conn
    }

    fn phase5a_price_row(date: &str, close: f64) -> PriceRow {
        PriceRow {
            symbol: "TEST".to_string(),
            date: date.to_string(),
            open: close,
            high: close,
            low: close,
            close,
            prev_close: None,
            volume: 1_000,
            open_interest: 0,
        }
    }

    fn phase5a_dividend_action(id: i64, cash_amount: f64, factor: f64) -> CorporateActionRow {
        CorporateActionRow {
            id,
            effective_date: "2026-06-04".to_string(),
            action_type: "DIVIDEND".to_string(),
            factor,
            adjust_volume: 0,
            ratio_num: None,
            ratio_den: None,
            old_face_value: None,
            new_face_value: None,
            cash_amount: Some(cash_amount),
            source: Some("TEST".to_string()),
        }
    }

    #[test]
    fn ca_stabilization_dividend_adjustments_are_independent_of_requested_range() {
        let rows = vec![
            phase5a_price_row("2026-06-01", 90.0),
            phase5a_price_row("2026-06-03", 100.0),
            phase5a_price_row("2026-06-04", 95.0),
        ];
        let actions = vec![phase5a_dividend_action(1, 5.0, 100.0 / 95.0)];
        let full = apply_corporate_adjustments(rows.clone(), &actions, true, false).unwrap();
        let historical =
            apply_corporate_adjustments(vec![rows[0].clone()], &actions, true, false).unwrap();
        assert_eq!(historical[0].close, 85.5);
        assert_eq!(historical[0].close, full[0].close);
        assert_eq!(historical[0].volume, rows[0].volume);

        let components = vec![
            phase5a_dividend_action(1, 3.0, 100.0 / 97.0),
            phase5a_dividend_action(2, 2.0, 100.0 / 98.0),
        ];
        let combined =
            apply_corporate_adjustments(vec![rows[0].clone()], &components, true, false).unwrap();
        assert_eq!(combined[0].close, full[0].close);
        let raw = apply_corporate_adjustments(rows.clone(), &actions, false, false).unwrap();
        assert_eq!(raw[0].close, 90.0);
    }

    #[test]
    fn dividends_on_different_dates_always_apply_oldest_first() {
        let rows = vec![phase5a_price_row("2013-01-01", 906.6)];
        // Twelve ex-dates, given newest first, with a split among them.
        let mut actions = (1..=12)
            .rev()
            .map(|year| CorporateActionRow {
                effective_date: format!("{}-07-15", 2013 + year),
                ..phase5a_dividend_action(year, year as f64, 100.0 / (100.0 - year as f64 * 0.7))
            })
            .collect::<Vec<_>>();
        actions.insert(5, phase1_split_action(99, "2020-01-10", 5.0));

        let ordered = build_readable_adjustment_actions(&rows, &actions, true, false).unwrap();
        assert_eq!(ordered[0].action_type, "SPLIT");
        let dates = ordered[1..]
            .iter()
            .map(|action| action.effective_date.clone())
            .collect::<Vec<_>>();
        let expected = (1..=12)
            .map(|year| format!("{}-07-15", 2013 + year))
            .collect::<Vec<_>>();
        assert_eq!(dates, expected);

        // The combined factor is the same to the last bit in every read.
        let product = |list: &[CorporateActionRow]| {
            list.iter()
                .fold(1.0_f64, |total, action| total * action.factor)
                .to_bits()
        };
        let first = product(&ordered);
        for _ in 0..50 {
            let again = build_readable_adjustment_actions(&rows, &actions, true, false).unwrap();
            assert_eq!(product(&again), first);
        }
    }

    #[test]
    fn phase5a_adjusted_chart_aggregates_same_day_dividend_cash() {
        let rows = vec![
            phase5a_price_row("2026-06-03", 100.0),
            phase5a_price_row("2026-06-04", 95.0),
        ];
        let actions = vec![
            phase5a_dividend_action(1, 3.0, 100.0 / 97.0),
            phase5a_dividend_action(2, 2.0, 100.0 / 98.0),
        ];

        let adjusted = apply_corporate_adjustments(rows, &actions, true, false).unwrap();

        assert_eq!(adjusted[0].close, 95.0);
        assert_eq!(adjusted[1].close, 95.0);
        assert_eq!(adjusted[1].prev_close, Some(95.0));
    }

    #[test]
    fn phase5a_adjusted_chart_rejects_invalid_combined_dividend_cash() {
        let rows = vec![
            phase5a_price_row("2026-06-03", 100.0),
            phase5a_price_row("2026-06-04", 1.0),
        ];
        let actions = vec![
            phase5a_dividend_action(1, 60.0, 2.5),
            phase5a_dividend_action(2, 50.0, 2.0),
        ];

        let error = apply_corporate_adjustments(rows, &actions, true, false).unwrap_err();

        assert!(error.contains("Combined dividend cash"));
    }

    fn phase1_split_action(id: i64, effective_date: &str, factor: f64) -> CorporateActionRow {
        CorporateActionRow {
            id,
            effective_date: effective_date.to_string(),
            action_type: "SPLIT".to_string(),
            factor,
            adjust_volume: 1,
            ratio_num: Some(factor),
            ratio_den: Some(1.0),
            old_face_value: None,
            new_face_value: None,
            cash_amount: None,
            source: Some("TEST".to_string()),
        }
    }

    #[test]
    fn phase1_split_adjustment_preserves_real_plus_five_percent_ex_date_gap() {
        let rows = vec![
            PriceRow {
                symbol: "TEST".to_string(),
                date: "2026-08-13".to_string(),
                open: 98.0,
                high: 102.0,
                low: 97.0,
                close: 100.0,
                prev_close: None,
                volume: 1_000,
                open_interest: 200,
            },
            PriceRow {
                symbol: "TEST".to_string(),
                date: "2026-08-14".to_string(),
                open: 52.5,
                high: 54.0,
                low: 51.0,
                close: 53.0,
                prev_close: Some(100.0),
                volume: 2_400,
                open_interest: 450,
            },
        ];
        let adjusted = apply_corporate_adjustments(
            rows,
            &[phase1_split_action(1, "2026-08-14", 2.0)],
            false,
            false,
        )
        .unwrap();

        assert_eq!(adjusted[0].open, 49.0);
        assert_eq!(adjusted[0].high, 51.0);
        assert_eq!(adjusted[0].low, 48.5);
        assert_eq!(adjusted[0].close, 50.0);
        assert_eq!(adjusted[0].volume, 2_000);
        assert_eq!(adjusted[0].open_interest, 400);
        assert_eq!(adjusted[1].open, 52.5);
        assert_eq!(adjusted[1].close, 53.0);
        assert_eq!(adjusted[1].volume, 2_400);
        assert_eq!(adjusted[1].prev_close, Some(50.0));
        assert!(((adjusted[1].open / adjusted[0].close - 1.0) * 100.0 - 5.0).abs() < 1e-9);
    }

    #[test]
    fn phase1_split_adjustment_preserves_real_minus_five_percent_ex_date_gap() {
        let rows = vec![
            phase5a_price_row("2026-08-13", 100.0),
            PriceRow {
                open: 47.5,
                high: 49.0,
                low: 46.0,
                close: 48.0,
                ..phase5a_price_row("2026-08-14", 48.0)
            },
        ];
        let adjusted = apply_corporate_adjustments(
            rows,
            &[phase1_split_action(1, "2026-08-14", 2.0)],
            false,
            false,
        )
        .unwrap();

        assert_eq!(adjusted[0].close, 50.0);
        assert_eq!(adjusted[1].open, 47.5);
        assert_eq!(adjusted[1].prev_close, Some(50.0));
        assert!(((adjusted[1].open / adjusted[0].close - 1.0) * 100.0 + 5.0).abs() < 1e-9);
    }

    #[test]
    fn phase1_multiple_split_bonus_factors_accumulate_only_before_each_effective_date() {
        let rows = vec![
            phase5a_price_row("2020-01-01", 600.0),
            phase5a_price_row("2024-01-01", 400.0),
            phase5a_price_row("2026-08-14", 205.0),
        ];
        let mut bonus = phase1_split_action(1, "2022-01-01", 1.5);
        bonus.action_type = "BONUS".to_string();
        let split = phase1_split_action(2, "2026-08-14", 2.0);
        let adjusted = apply_corporate_adjustments(rows, &[bonus, split], false, false).unwrap();

        assert_eq!(adjusted[0].close, 200.0);
        assert_eq!(adjusted[1].close, 200.0);
        assert_eq!(adjusted[2].close, 205.0);
        assert_eq!(adjusted[2].prev_close, Some(200.0));
    }

    #[test]
    fn test_load_unified_price_rows_hybrid_mode() {
        let conn = setup_test_db();
        set_price_storage_mode(&conn, PriceStorageMode::Hybrid).unwrap();

        // Add SQLite data
        conn.execute(
            "INSERT INTO eod_prices (symbol, exchange, date, open, high, low, close, volume) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            params!["TEST", "NSE", "2024-05-15", 100.0, 110.0, 90.0, 105.0, 1000],
        ).unwrap();

        let dir = tempdir().unwrap();
        let eod_dir = dir.path().join("eod_data").join("NSE");
        fs::create_dir_all(&eod_dir).unwrap();

        let context = ResolvedInstrumentContext {
            requested_symbol: "TEST".to_string(),
            exchange: "NSE".to_string(),
            current_symbol: "TEST".to_string(),
            current_name: Some("Test".to_string()),
            isin: None,
            current_instrument: None,
            related_symbols: vec!["TEST".to_string()],
            identity_history: Vec::new(),
            symbol_transitions: Vec::new(),
            corporate_actions: Vec::new(),
            resolved_from_alias: false,
        };

        let rows = load_unified_price_rows(dir.path(), &conn, &context, "2024-05-01", "2024-05-31")
            .unwrap();

        // Hybrid mode with missing .eod file should fallback to SQLite
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].date, "2024-05-15");
    }

    #[test]
    fn test_load_unified_price_rows_binary_mode() {
        let conn = setup_test_db();
        set_price_storage_mode(&conn, PriceStorageMode::Binary).unwrap();

        // Add SQLite data
        conn.execute(
            "INSERT INTO eod_prices (symbol, exchange, date, open, high, low, close, volume) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            params!["TEST", "NSE", "2024-05-15", 100.0, 110.0, 90.0, 105.0, 1000],
        ).unwrap();

        let dir = tempdir().unwrap();
        let eod_dir = dir.path().join("eod_data").join("NSE");
        fs::create_dir_all(&eod_dir).unwrap();

        let context = ResolvedInstrumentContext {
            requested_symbol: "TEST".to_string(),
            exchange: "NSE".to_string(),
            current_symbol: "TEST".to_string(),
            current_name: Some("Test".to_string()),
            isin: None,
            current_instrument: None,
            related_symbols: vec!["TEST".to_string()],
            identity_history: Vec::new(),
            symbol_transitions: Vec::new(),
            corporate_actions: Vec::new(),
            resolved_from_alias: false,
        };

        let rows = load_unified_price_rows(dir.path(), &conn, &context, "2024-05-01", "2024-05-31")
            .unwrap();

        // Binary mode with missing .eod file should NOT fallback to SQLite
        assert_eq!(rows.len(), 0);
    }

    fn setup_phase2_db(folder: &Path) -> Connection {
        let db_file = folder.join(crate::database::DATABASE_FILE_NAME);
        let conn = Connection::open(&db_file).unwrap();
        crate::database::bootstrap::prepare_database_connection(&conn).unwrap();
        conn
    }

    fn write_phase2_raw_eod(folder: &Path, exchange: &str, symbol: &str, bars: &[(u32, f64, u64)]) {
        let path =
            crate::database::storage_paths::eod_write_path(folder, exchange, symbol).unwrap();
        let scale = crate::database::binary_eod::DEFAULT_SCALE;
        let mut records: Vec<EodRecord> = bars
            .iter()
            .enumerate()
            .map(|(idx, &(date, close, volume))| {
                let scaled = (close * scale as f64).round() as i64;
                let prev_close = if idx == 0 {
                    0
                } else {
                    (bars[idx - 1].1 * scale as f64).round() as i64
                };
                EodRecord {
                    date,
                    flags: 0,
                    open: scaled,
                    high: (close * 1.05 * scale as f64).round() as i64,
                    low: (close * 0.95 * scale as f64).round() as i64,
                    close: scaled,
                    prev_close,
                    volume,
                    oi: 0,
                }
            })
            .collect();
        BinaryEodFile::write_all(path, symbol, exchange, scale, &mut records).unwrap();
    }

    fn phase2_chart_request(
        symbol: &str,
        exchange: &str,
        adjusted: bool,
        include_dividend_adjustments: bool,
        include_rights_adjustments: bool,
        resolve_identity: bool,
        history_page: Option<EodHistoryPageInput>,
    ) -> EodDataInputPayload {
        EodDataInputPayload {
            symbol: symbol.to_string(),
            exchange: exchange.to_string(),
            from: None,
            to: None,
            adjusted: Some(adjusted),
            include_dividend_adjustments: Some(include_dividend_adjustments),
            include_rights_adjustments: Some(include_rights_adjustments),
            resolve_identity: Some(resolve_identity),
            history_page,
        }
    }

    #[test]
    fn p4b11_warm_and_reopened_chart_reads_dividend_without_rewriting_raw() {
        let dir = tempdir().unwrap();
        let folder = dir.path();
        let conn = setup_phase2_db(folder);
        conn.execute_batch(
            "INSERT INTO instruments(symbol,exchange,name,is_active) VALUES ('DIVTEST','NSE','Test',1);",
        )
        .unwrap();
        write_phase2_raw_eod(
            folder,
            "NSE",
            "DIVTEST",
            &[(20240101, 100.0, 100), (20240102, 95.0, 110)],
        );
        let path =
            crate::database::storage_paths::eod_write_path(folder, "NSE", "DIVTEST").unwrap();
        let raw = std::fs::read(&path).unwrap();
        let report =
            crate::database::adjusted_eod::sync_adjusted_eod_for_folder(folder, &conn, false)
                .unwrap();
        assert_eq!(report.symbols_written, 1);
        let read = |db: &Connection, adjusted, dividends| {
            let input =
                phase2_chart_request("DIVTEST", "NSE", adjusted, dividends, true, true, None);
            read_chart_data(folder, db, &input, "DIVTEST", "NSE").unwrap()
        };
        assert_eq!(read(&conn, true, false).bars[0].close, 100.0);
        assert_eq!(read(&conn, true, true).bars[0].close, 100.0);
        // Simulate the committed ledger state without invoking financial approval.
        conn.execute_batch(
            "INSERT INTO corporate_actions
             (symbol,exchange,effective_date,action_type,factor,adjust_volume,cash_amount,source)
             VALUES ('DIVTEST','NSE','2024-01-02','DIVIDEND',100.0/95.0,0,5.0,'NSE_API');",
        )
        .unwrap();
        let verify = |db: &Connection| {
            let chart = read(db, true, true);
            assert_eq!(chart.bars[0].close, 95.0);
            assert_eq!(chart.bars[1].close, 95.0);
            assert_eq!(read(db, true, false).bars[0].close, 100.0);
            assert_eq!(read(db, false, true).bars[0].close, 100.0);
            assert_eq!(std::fs::read(&path).unwrap(), raw);
        };
        verify(&conn);
        drop(conn);
        verify(&setup_phase2_db(folder));
    }

    #[test]
    fn phase2_fast_path_matches_on_the_fly_full_paginated_and_rename_alias_reads() {
        let dir = tempdir().unwrap();
        let folder = dir.path();
        let conn = setup_phase2_db(folder);
        conn.execute_batch(
            "INSERT INTO instruments(symbol,exchange,isin,name,is_active) VALUES
               ('OLDCO','NSE','ISIN1','Old Co',0),
               ('NEWCO','NSE','ISIN1','New Co',1);
             INSERT INTO instrument_identity_history
               (exchange,isin,current_symbol,old_symbol,new_symbol,effective_date,change_type)
             VALUES ('NSE','ISIN1','NEWCO','OLDCO','NEWCO','2024-01-03','SYMBOL_CHANGE');
             INSERT INTO corporate_actions
               (id,symbol,exchange,isin,effective_date,action_type,factor,adjust_volume,cash_amount,source)
             VALUES
               (1,'NEWCO','NSE','ISIN1','2024-01-03','SPLIT',2.0,1,NULL,'NSE_API'),
               (2,'NEWCO','NSE','ISIN1','2024-01-04','RIGHTS',1.25,0,NULL,'NSE_API'),
               (3,'NEWCO','NSE','ISIN1','2024-01-05','DIVIDEND',1.1,0,10.0,'NSE_API');",
        )
        .unwrap();
        write_phase2_raw_eod(
            folder,
            "NSE",
            "OLDCO",
            &[(20240101, 250.0, 100), (20240102, 260.0, 110)],
        );
        write_phase2_raw_eod(
            folder,
            "NSE",
            "NEWCO",
            &[
                (20240103, 125.0, 220),
                (20240104, 100.0, 250),
                (20240105, 102.0, 260),
            ],
        );

        let full_req = phase2_chart_request("NEWCO", "NSE", true, false, true, true, None);
        let alias_req = phase2_chart_request("OLDCO", "NSE", true, false, true, true, None);
        let oracle_full = read_chart_data(folder, &conn, &full_req, "NEWCO", "NSE").unwrap();
        let oracle_alias = read_chart_data(folder, &conn, &alias_req, "OLDCO", "NSE").unwrap();

        let report =
            crate::database::adjusted_eod::sync_adjusted_eod_for_folder(folder, &conn, false)
                .unwrap();
        assert_eq!(report.symbols_written, 1);

        let fast_full = read_chart_data(folder, &conn, &full_req, "NEWCO", "NSE").unwrap();
        let fast_alias = read_chart_data(folder, &conn, &alias_req, "OLDCO", "NSE").unwrap();
        assert_eq!(
            serde_json::to_value(&fast_full).unwrap(),
            serde_json::to_value(&oracle_full).unwrap()
        );
        assert_eq!(
            serde_json::to_value(&fast_alias).unwrap(),
            serde_json::to_value(&oracle_alias).unwrap()
        );
        assert_eq!(fast_alias.bars.len(), 5);
        assert_eq!(fast_alias.bars[0].close, 100.0);

        let mut stitched = Vec::new();
        let mut before = None;
        for expected_count in [2, 2, 1] {
            let page_req = phase2_chart_request(
                "NEWCO",
                "NSE",
                true,
                false,
                true,
                true,
                Some(EodHistoryPageInput {
                    version: 1,
                    limit: 2,
                    before,
                }),
            );
            let page = read_chart_data(folder, &conn, &page_req, "NEWCO", "NSE").unwrap();
            assert_eq!(page.bars.len(), expected_count);
            before = page.history_page.unwrap().next_before;
            stitched.splice(..0, page.bars);
        }
        assert!(before.is_none());
        assert_eq!(
            serde_json::to_value(&stitched).unwrap(),
            serde_json::to_value(&oracle_full.bars).unwrap()
        );
    }

    #[test]
    fn phase2_non_canonical_requests_bypass_adjusted_store() {
        let dir = tempdir().unwrap();
        let folder = dir.path();
        let conn = setup_phase2_db(folder);
        conn.execute_batch(
            "INSERT INTO instruments(symbol,exchange,isin,name,is_active) VALUES
               ('OLDCO','NSE','ISIN1','Old Co',0),
               ('NEWCO','NSE','ISIN1','New Co',1);
             INSERT INTO instrument_identity_history
               (exchange,isin,current_symbol,old_symbol,new_symbol,effective_date,change_type)
             VALUES ('NSE','ISIN1','NEWCO','OLDCO','NEWCO','2024-01-03','SYMBOL_CHANGE');
             INSERT INTO corporate_actions
               (id,symbol,exchange,isin,effective_date,action_type,factor,adjust_volume,cash_amount,source)
             VALUES
               (1,'NEWCO','NSE','ISIN1','2024-01-03','SPLIT',2.0,1,NULL,'NSE_API'),
               (2,'NEWCO','NSE','ISIN1','2024-01-04','RIGHTS',1.25,0,NULL,'NSE_API'),
               (3,'NEWCO','NSE','ISIN1','2024-01-05','DIVIDEND',1.25,0,20.0,'NSE_API');",
        )
        .unwrap();
        write_phase2_raw_eod(folder, "NSE", "OLDCO", &[(20240102, 250.0, 100)]);
        write_phase2_raw_eod(
            folder,
            "NSE",
            "NEWCO",
            &[(20240103, 125.0, 200), (20240105, 100.0, 250)],
        );

        crate::database::adjusted_eod::sync_adjusted_eod_for_folder(folder, &conn, false).unwrap();

        // Dividend ON -> bypasses Option A store and includes dividend factor.
        let with_div = read_chart_data(
            folder,
            &conn,
            &phase2_chart_request("NEWCO", "NSE", true, true, true, true, None),
            "NEWCO",
            "NSE",
        )
        .unwrap();
        assert_eq!(with_div.bars[0].close, 80.0);

        // Rights OFF -> bypasses Option A store and omits rights factor.
        let no_rights = read_chart_data(
            folder,
            &conn,
            &phase2_chart_request("NEWCO", "NSE", true, false, false, true, None),
            "NEWCO",
            "NSE",
        )
        .unwrap();
        assert_eq!(no_rights.bars[0].close, 125.0);

        // Raw mode -> bypasses Option A store and returns unadjusted prices.
        let raw = read_chart_data(
            folder,
            &conn,
            &phase2_chart_request("NEWCO", "NSE", false, false, true, true, None),
            "NEWCO",
            "NSE",
        )
        .unwrap();
        assert_eq!(raw.bars[0].close, 250.0);

        // Exact identity lookup -> bypasses merged eod_adjusted/<CURRENT_SYMBOL>.eod.
        let exact_old = read_chart_data(
            folder,
            &conn,
            &phase2_chart_request("OLDCO", "NSE", true, false, true, false, None),
            "OLDCO",
            "NSE",
        )
        .unwrap();
        assert_eq!(exact_old.bars.len(), 1);
        assert_eq!(exact_old.bars[0].date, "2024-01-02");
        assert_eq!(exact_old.bars[0].close, 100.0);
    }

    #[test]
    fn phase2_stale_or_corrupt_adjusted_store_fails_closed_to_on_the_fly_adjustment() {
        let dir = tempdir().unwrap();
        let folder = dir.path();
        let conn = setup_phase2_db(folder);
        conn.execute(
            "INSERT INTO instruments(symbol,exchange,name,is_active) VALUES ('FAST','NSE','Fast',1)",
            [],
        )
        .unwrap();
        write_phase2_raw_eod(
            folder,
            "NSE",
            "FAST",
            &[(20240101, 200.0, 100), (20240102, 100.0, 200)],
        );
        conn.execute(
            "INSERT INTO corporate_actions(id,symbol,exchange,effective_date,action_type,factor,adjust_volume,source)
             VALUES (1,'FAST','NSE','2024-01-02','SPLIT',2.0,1,'NSE_API')",
            [],
        )
        .unwrap();

        crate::database::adjusted_eod::sync_adjusted_eod_for_folder(folder, &conn, false).unwrap();
        let context = resolve_instrument_context(&conn, "FAST", "NSE")
            .unwrap()
            .unwrap();
        let req = phase2_chart_request("FAST", "NSE", true, false, true, true, None);

        // Corrupt header of identical byte length -> fast-path rejects, read_chart_data falls back safely.
        let adj_path =
            crate::database::storage_paths::adjusted_eod_path(folder, "NSE", "FAST").unwrap();
        let valid_bytes = fs::read(&adj_path).unwrap();
        let mut corrupt_bytes = valid_bytes.clone();
        corrupt_bytes[0..4].copy_from_slice(b"BAD!");
        fs::write(&adj_path, &corrupt_bytes).unwrap();
        assert!(
            crate::database::adjusted_eod::try_read_fresh_adjusted_price_rows(
                folder,
                &conn,
                &context,
                "1900-01-01",
                "2100-12-31",
                None,
            )
            .unwrap()
            .is_none()
        );
        let after_corrupt = read_chart_data(folder, &conn, &req, "FAST", "NSE").unwrap();
        assert_eq!(after_corrupt.bars.len(), 2);
        assert_eq!(after_corrupt.bars[0].close, 100.0);

        // Restore bytes, then make store stale via a new BONUS -> fallback returns newly adjusted close.
        fs::write(&adj_path, &valid_bytes).unwrap();
        conn.execute(
            "INSERT INTO corporate_actions(id,symbol,exchange,effective_date,action_type,factor,adjust_volume,source)
             VALUES (2,'FAST','NSE','2024-01-02','BONUS',2.0,1,'NSE_API')",
            [],
        )
        .unwrap();
        let stale_ca_context = resolve_instrument_context(&conn, "FAST", "NSE")
            .unwrap()
            .unwrap();
        assert!(
            crate::database::adjusted_eod::try_read_fresh_adjusted_price_rows(
                folder,
                &conn,
                &stale_ca_context,
                "1900-01-01",
                "2100-12-31",
                None,
            )
            .unwrap()
            .is_none()
        );
        let after_ca_stale = read_chart_data(folder, &conn, &req, "FAST", "NSE").unwrap();
        assert_eq!(after_ca_stale.bars[0].close, 50.0);

        // Re-sync, then mutate raw .eod -> fallback exposes newest raw bar immediately.
        crate::database::adjusted_eod::sync_adjusted_eod_for_folder(folder, &conn, false).unwrap();
        write_phase2_raw_eod(
            folder,
            "NSE",
            "FAST",
            &[
                (20240101, 200.0, 100),
                (20240102, 100.0, 200),
                (20240103, 105.0, 300),
            ],
        );
        assert!(
            crate::database::adjusted_eod::try_read_fresh_adjusted_price_rows(
                folder,
                &conn,
                &stale_ca_context,
                "1900-01-01",
                "2100-12-31",
                None,
            )
            .unwrap()
            .is_none()
        );
        let after_raw_stale = read_chart_data(folder, &conn, &req, "FAST", "NSE").unwrap();
        assert_eq!(after_raw_stale.bars.len(), 3);
        assert_eq!(after_raw_stale.bars[2].date, "2024-01-03");
        assert_eq!(after_raw_stale.bars[2].close, 105.0);
    }

    #[test]
    fn phase2_nse_index_gap_applies_compiled_provider_policy_on_fast_path() {
        let dir = tempdir().unwrap();
        let folder = dir.path();
        let conn = setup_phase2_db(folder);
        conn.execute(
            "INSERT INTO instruments(symbol,exchange,name,is_active) VALUES ('NIFTY 50','NSE_INDEX','Nifty 50',1)",
            [],
        )
        .unwrap();
        write_phase2_raw_eod(
            folder,
            "NSE_INDEX",
            "NIFTY 50",
            &[
                (20240101, 21000.0, 0),
                (20240102, 21100.0, 0),
                (20240112, 21500.0, 0),
            ],
        );

        let req = phase2_chart_request("NIFTY 50", "NSE_INDEX", true, false, true, true, None);
        let oracle = read_chart_data(folder, &conn, &req, "NIFTY 50", "NSE_INDEX").unwrap();

        crate::database::adjusted_eod::sync_adjusted_eod_for_folder(folder, &conn, false).unwrap();
        let fast = read_chart_data(folder, &conn, &req, "NIFTY 50", "NSE_INDEX").unwrap();

        assert_eq!(fast.bars[0].prev_close, None);
        assert_eq!(fast.bars[1].prev_close, Some(21000.0));
        let expected = (!cfg!(feature = "plugin-india-ca")).then_some(21100.0);
        assert_eq!(fast.bars[2].prev_close, expected);
        assert_eq!(
            serde_json::to_value(&fast).unwrap(),
            serde_json::to_value(&oracle).unwrap()
        );
    }

    #[test]
    fn adjusted_scan_bars_are_the_same_from_the_store_and_calculated() {
        let dir = tempdir().unwrap();
        let folder = dir.path();
        let conn = setup_phase2_db(folder);
        conn.execute_batch(
            "INSERT INTO instruments(symbol,exchange,name,is_active) VALUES
               ('SCANADJ','NSE','Scan Adj',1),
               ('EMPTY0','NSE','Empty',1);
             INSERT INTO corporate_actions
               (id,symbol,exchange,effective_date,action_type,factor,adjust_volume,cash_amount,source)
             VALUES
               (1,'SCANADJ','NSE','2024-01-03','SPLIT',2.0,1,NULL,'NSE_API'),
               (2,'SCANADJ','NSE','2024-01-04','RIGHTS',1.25,0,NULL,'NSE_API'),
               (3,'SCANADJ','NSE','2024-01-05','DIVIDEND',1.25,0,10.0,'NSE_API');",
        )
        .unwrap();
        write_phase2_raw_eod(
            folder,
            "NSE",
            "SCANADJ",
            &[
                (20240101, 250.0, 100),
                (20240102, 250.0, 110),
                (20240103, 125.0, 220),
                (20240104, 100.0, 240),
                (20240105, 110.0, 260),
            ],
        );

        let read = |symbol: &str, as_of: Option<&str>, window: usize| {
            read_adjusted_scan_bars_for_folder(folder, &conn, symbol, "NSE", as_of, window).unwrap()
        };
        // Every window and end date, one of them on a day without a bar.
        let read_all = || {
            let mut reads = Vec::new();
            for as_of in [
                None,
                Some("2024-01-04"),
                Some("2024-01-06"),
                Some("2023-12-31"),
            ] {
                for window in [1, 2, 3, 100] {
                    reads.push(read("SCANADJ", as_of, window));
                }
            }
            reads
        };
        let bars_of = |reads: &[AdjustedScanBars]| {
            reads
                .iter()
                .map(|read| read.bars.clone())
                .collect::<Vec<_>>()
        };
        let sync = || {
            crate::database::adjusted_eod::sync_adjusted_eod_for_folder(folder, &conn, false)
                .unwrap()
        };

        // No store at all: the prices are calculated.
        let without_store = read_all();
        assert!(without_store.iter().all(|read| read.calculated));
        assert!(!read("EMPTY0", None, 10).calculated);

        // From the store: the same bars, and those of the accepted adjusted read.
        sync();
        let from_store = read_all();
        assert!(from_store.iter().all(|read| !read.calculated));
        assert_eq!(bars_of(&without_store), bars_of(&from_store));
        let oracle = read_scan_bars_for_folder(
            folder,
            &conn,
            "SCANADJ",
            "NSE",
            Some("2024-01-04"),
            3,
            true,
            false,
            true,
        )
        .unwrap();
        assert_eq!(read("SCANADJ", Some("2024-01-04"), 3).bars, oracle);
        assert!(read("EMPTY0", None, 10).bars.is_empty());

        // A damaged file of the same size is not used.
        let adj_path =
            crate::database::storage_paths::adjusted_eod_path(folder, "NSE", "SCANADJ").unwrap();
        let valid_bytes = fs::read(&adj_path).unwrap();
        let mut corrupt_bytes = valid_bytes.clone();
        corrupt_bytes[0..4].copy_from_slice(b"BAD!");
        fs::write(&adj_path, &corrupt_bytes).unwrap();
        let from_damaged = read_all();
        assert!(from_damaged.iter().all(|read| read.calculated));
        assert_eq!(bars_of(&from_damaged), bars_of(&from_store));
        fs::write(&adj_path, &valid_bytes).unwrap();
        assert!(!read("SCANADJ", None, 10).calculated);

        // A later corporate action: the old file is not used, and the calculated bars are
        // those of the next refresh.
        conn.execute(
            "INSERT INTO corporate_actions(id,symbol,exchange,effective_date,action_type,factor,adjust_volume,source)
             VALUES (4,'SCANADJ','NSE','2024-01-05','BONUS',3.0,1,'NSE_API')",
            [],
        )
        .unwrap();
        let after_action = read_all();
        assert!(after_action.iter().all(|read| read.calculated));
        assert_ne!(bars_of(&after_action), bars_of(&from_store));
        assert_eq!(
            fs::read(&adj_path).unwrap(),
            valid_bytes,
            "nothing is written"
        );
        sync();
        let refreshed = read_all();
        assert!(refreshed.iter().all(|read| !read.calculated));
        assert_eq!(bars_of(&after_action), bars_of(&refreshed));

        // A new daily bar, as after an update.
        write_phase2_raw_eod(
            folder,
            "NSE",
            "SCANADJ",
            &[
                (20240101, 250.0, 100),
                (20240102, 250.0, 110),
                (20240103, 125.0, 220),
                (20240104, 100.0, 240),
                (20240105, 110.0, 260),
                (20240108, 40.35, 300),
            ],
        );
        let after_update = read_all();
        assert!(after_update.iter().all(|read| read.calculated));
        assert_eq!(after_update[3].bars.last().unwrap().close, 40.35);
        sync();
        assert_eq!(bars_of(&after_update), bars_of(&read_all()));
    }

    /// A reviewed mapping can leave dates out. The calculated window must still be full.
    #[cfg(feature = "plugin-india-ca")]
    #[test]
    fn calculated_scan_bars_equal_the_stored_ones_when_dates_are_left_out() {
        let dir = tempdir().unwrap();
        let folder = dir.path();
        let conn = setup_phase2_db(folder);
        conn.execute_batch(
            "INSERT INTO instruments(symbol,exchange,name,is_active) VALUES ('MAPPED','NSE','Mapped',1);",
        )
        .unwrap();
        let bars: Vec<(u32, f64, u64)> = (1..=28)
            .map(|day| (20240200 + day, 100.0 + f64::from(day), 10))
            .collect();
        write_phase2_raw_eod(folder, "NSE", "MAPPED", &bars);
        let entries: Vec<serde_json::Value> = (10..=24)
            .map(|day| {
                serde_json::json!({
                    "date": format!("2024-02-{day}"), "decision": "QUARANTINE", "route": null
                })
            })
            .collect();
        let map = serde_json::json!({
            "version": "READ_TIME_DATE_MAP_V1", "exchange": "NSE", "symbol": "MAPPED",
            "ruleVersion": "t", "reviewFingerprint": "t", "reviewedAt": "t", "entries": entries
        });
        conn.execute(
            "INSERT INTO settings (key, value) VALUES (?, ?)",
            params![read_time_mapping::key("NSE", "MAPPED"), map.to_string()],
        )
        .unwrap();
        assert!(read_time_mapping::load(&conn, "NSE", "MAPPED").is_some());

        let read = || {
            read_adjusted_scan_bars_for_folder(folder, &conn, "MAPPED", "NSE", None, 10).unwrap()
        };
        let calculated = read();
        assert!(calculated.calculated);
        assert_eq!(calculated.bars.len(), 10);
        crate::database::adjusted_eod::sync_adjusted_eod_for_folder(folder, &conn, false).unwrap();
        let stored = read();
        assert!(!stored.calculated);
        assert_eq!(calculated.bars, stored.bars);
    }

    fn write_built_daily_file(folder: &Path, exchange: &str, symbol: &str, bars: &[(u32, f64)]) {
        let path =
            crate::database::intraday_daily_build::daily_built_path(folder, exchange, symbol)
                .unwrap();
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let scale = crate::database::binary_eod::DEFAULT_SCALE;
        let mut records: Vec<EodRecord> = bars
            .iter()
            .map(|&(date, close)| {
                let scaled = (close * scale as f64).round() as i64;
                EodRecord {
                    date,
                    flags: 0,
                    open: scaled,
                    high: scaled,
                    low: scaled,
                    close: scaled,
                    prev_close: 0,
                    volume: 10,
                    oi: 0,
                }
            })
            .collect();
        BinaryEodFile::write_all(path, symbol, exchange, scale, &mut records).unwrap();
    }

    #[test]
    fn ieod_i6_daily_charts_read_the_built_file_only_when_the_settings_say_so() {
        use crate::database::intraday_settings_store::{
            clear_exchange_intraday_settings, write_intraday_settings,
        };
        use crate::database::intraday_time::{DailyChartsRead, IntradaySettings};

        let dir = tempdir().unwrap();
        let folder = dir.path();
        let conn = setup_phase2_db(folder);
        conn.execute_batch(
            "INSERT INTO instruments(symbol,exchange,name,is_active) VALUES ('BOTH','XCH','Both',1);",
        )
        .unwrap();
        write_phase2_raw_eod(
            folder,
            "XCH",
            "BOTH",
            &[(20261001, 50.0, 10), (20261002, 51.0, 10)],
        );
        write_built_daily_file(
            folder,
            "XCH",
            "BOTH",
            &[(20261001, 100.0), (20261002, 101.0), (20261003, 102.0)],
        );
        let closes = || {
            let input = phase2_chart_request("BOTH", "XCH", false, false, false, true, None);
            let result = read_chart_data(folder, &conn, &input, "BOTH", "XCH").unwrap();
            assert_eq!(result.instrument.as_ref().unwrap().symbol, "BOTH");
            result
                .bars
                .iter()
                .map(|bar| bar.close)
                .collect::<Vec<f64>>()
        };

        // A new database reads the symbol's own daily file.
        assert_eq!(closes(), vec![50.0, 51.0]);

        // The exchange name's settings can say "always built from intraday".
        let mut always = IntradaySettings::neutral(0);
        always.daily_charts_read = DailyChartsRead::AlwaysIntraday;
        write_intraday_settings(&conn, Some("XCH"), &always).unwrap();
        assert_eq!(closes(), vec![100.0, 101.0, 102.0]);

        // Stored for another exchange name, it changes nothing here.
        clear_exchange_intraday_settings(&conn, "XCH").unwrap();
        write_intraday_settings(&conn, Some("OTHER"), &always).unwrap();
        assert_eq!(closes(), vec![50.0, 51.0]);

        // Stored for the database, every exchange name without its own copy
        // follows it. A symbol without a built file keeps its own daily file.
        write_intraday_settings(&conn, None, &always).unwrap();
        assert_eq!(closes(), vec![100.0, 101.0, 102.0]);
        std::fs::remove_file(
            crate::database::intraday_daily_build::daily_built_path(folder, "XCH", "BOTH").unwrap(),
        )
        .unwrap();
        assert_eq!(closes(), vec![50.0, 51.0]);
    }

    #[test]
    fn ux08_the_watchlist_read_gives_the_closes_of_the_daily_chart() {
        use super::latest_closes::tests::{input, read_rows};

        let dir = tempdir().unwrap();
        let folder = dir.path();
        let conn = setup_phase2_db(folder);
        conn.execute_batch(
            "INSERT INTO instruments(symbol,exchange,name,is_active) VALUES
             ('LISTED','XCH','Listed',1),('EMPTY','XCH','Empty',1);",
        )
        .unwrap();
        write_phase2_raw_eod(
            folder,
            "XCH",
            "LISTED",
            &[
                (20261001, 50.0, 10),
                (20261002, 51.0, 10),
                (20261005, 49.5, 10),
            ],
        );
        write_built_daily_file(
            folder,
            "CRYPTO",
            "COIN",
            &[(20261003, 7.0), (20261004, 8.0)],
        );

        for adjusted in [false, true] {
            let asked = input(
                &[
                    ("xch", "listed"),
                    ("XCH", "EMPTY"),
                    ("XCH", "UNKNOWN"),
                    ("CRYPTO", "COIN"),
                    ("", ""),
                ],
                2,
                adjusted,
            );
            let rows = read_rows(folder, &conn, &asked);
            // Every row answers the item it was asked for, in the same words and order.
            assert_eq!(rows.len(), asked.symbols.len());
            assert_eq!(rows[0].symbol, "listed");
            assert_eq!(rows[0].closes, vec![51.0, 49.5]);
            assert_eq!(rows[0].last_date.as_deref(), Some("2026-10-05"));
            assert_eq!(rows[3].closes, vec![7.0, 8.0]);
            assert_eq!(rows[3].last_date.as_deref(), Some("2026-10-04"));
            for row in [&rows[1], &rows[2], &rows[4]] {
                assert!(row.closes.is_empty());
                assert_eq!(row.last_date, None);
            }

            let mut chart =
                phase2_chart_request("LISTED", "XCH", adjusted, false, false, true, None);
            chart.symbol = "LISTED".to_string();
            let chart = read_chart_data(folder, &conn, &chart, "LISTED", "XCH").unwrap();
            let closes: Vec<f64> = chart.bars.iter().map(|bar| bar.close).collect();
            assert_eq!(rows[0].closes, closes[closes.len() - 2..]);
        }
    }

    #[test]
    fn ieod_i6_an_intraday_only_symbol_reads_its_built_daily_file() {
        let dir = tempdir().unwrap();
        let folder = dir.path();
        let conn = setup_phase2_db(folder);
        write_built_daily_file(
            folder,
            "CRYPTO",
            "BTCUSD",
            &[
                (20261001, 100.0),
                (20261002, 101.0),
                (20261003, 102.0),
                (20261004, 103.0),
                (20261005, 104.0),
            ],
        );
        let read = |symbol: &str, page: Option<EodHistoryPageInput>| {
            let input = phase2_chart_request(symbol, "CRYPTO", false, false, false, true, page);
            read_chart_data(folder, &conn, &input, symbol, "CRYPTO").unwrap()
        };

        // No instrument row and no built daily file: nothing, as before.
        let missing = read("ETHUSD", None);
        assert!(missing.instrument.is_none());
        assert!(missing.bars.is_empty());

        let full = read("BTCUSD", None);
        let instrument = full.instrument.as_ref().unwrap();
        assert_eq!(instrument.symbol, "BTCUSD");
        assert_eq!(instrument.exchange, "CRYPTO");
        assert_eq!(instrument.last_price_date.as_deref(), Some("2026-10-05"));
        assert_eq!(full.bars.len(), 5);
        assert_eq!(full.bars[0].date, "2026-10-01");
        assert_eq!(full.bars[4].close, 104.0);
        assert_eq!(full.bars[1].prev_close, Some(100.0));
        assert!(full.events.is_empty());
        assert!(full.history_page.is_none());

        // Pages go backward, two bars at a time, with no gap and no repeat.
        let mut dates = Vec::new();
        let mut before = None;
        for _ in 0..4 {
            let page = read(
                "BTCUSD",
                Some(EodHistoryPageInput {
                    version: 1,
                    limit: 2,
                    before: before.clone(),
                }),
            );
            let mut page_dates: Vec<String> =
                page.bars.iter().map(|bar| bar.date.clone()).collect();
            page_dates.extend(dates);
            dates = page_dates;
            before = page.history_page.unwrap().next_before;
            if before.is_none() {
                break;
            }
        }
        assert!(before.is_none());
        assert_eq!(
            dates,
            vec![
                "2026-10-01",
                "2026-10-02",
                "2026-10-03",
                "2026-10-04",
                "2026-10-05"
            ]
        );
    }

    /// Marks the last day of a built daily file as stored `minutes` after midnight UTC.
    fn mark_built_day_stored_at(conn: &Connection, exchange: &str, symbol: &str, minutes: i64) {
        use crate::database::intraday_bar_store::{
            upsert_sourced_partition_state, SourcedPartitionState,
        };
        use crate::database::intraday_daily_build::{
            DAILY_BUILT_PARTITION, PARTITION_STORE_DAILY_BUILT,
        };
        use crate::database::intraday_store::{ensure_partition_state_table, PartitionState};

        // 3 October 2026 00:00:00 UTC.
        let day_start_us = 1_790_985_600_000_000_i64;
        ensure_partition_state_table(conn).unwrap();
        upsert_sourced_partition_state(
            conn,
            &SourcedPartitionState {
                state: PartitionState {
                    exchange: exchange.to_string(),
                    symbol: symbol.to_string(),
                    store: PARTITION_STORE_DAILY_BUILT.to_string(),
                    partition: DAILY_BUILT_PARTITION.to_string(),
                    record_count: 3,
                    first_time_us: day_start_us,
                    last_time_us: day_start_us,
                    crc32: 0,
                    price_scale: 1,
                    size_scale: 1,
                },
                source_fingerprint: Some(format!(
                    "exchange+00:00|202610:3:0;last={day_start_us}@{}",
                    day_start_us + minutes * 60_000_000
                )),
                spike_filter: None,
            },
        )
        .unwrap();
    }

    /// SCN-4: the chart, which the TypeScript scanner reads, and both native reads take the
    /// same daily bars. Only an unfinished built day is left out of the native ones.
    #[test]
    fn scn4_the_chart_and_the_native_scanner_read_the_same_daily_bars() {
        use crate::database::adjusted_eod::{
            compute_scan_cache_fingerprints, sync_adjusted_eod_for_folder,
            verify_targets_adjusted_eod_fresh,
        };
        use crate::database::intraday_settings_store::write_intraday_settings;
        use crate::database::intraday_time::{DailyChartsRead, IntradaySettings};
        use daily_source::{built_daily_symbols, DailySourceTarget};

        let dir = tempdir().unwrap();
        let folder = dir.path();
        let conn = setup_phase2_db(folder);
        conn.execute_batch(
            "INSERT INTO instruments(symbol,exchange,name,is_active) VALUES
               ('BOTH','XCH','Both',1), ('OWN','XCH','Own',1), ('LISTED','XCH','Listed',1);
             INSERT INTO corporate_actions
               (id,symbol,exchange,effective_date,action_type,factor,adjust_volume,cash_amount,source)
             VALUES (1,'BOTH','XCH','2026-10-02','SPLIT',2.0,1,NULL,'NSE_API');",
        )
        .unwrap();
        let own = [(20261001, 50.0, 10), (20261002, 25.0, 10)];
        write_phase2_raw_eod(folder, "XCH", "BOTH", &own);
        write_phase2_raw_eod(folder, "XCH", "OWN", &own);
        let built = [(20261001, 100.0), (20261002, 101.0), (20261003, 102.0)];
        // BOTH has two files, LISTED has an instrument row and no daily bars, and ONLY has
        // nothing but intraday data.
        for symbol in ["BOTH", "LISTED", "ONLY"] {
            write_built_daily_file(folder, "XCH", symbol, &built);
        }
        sync_adjusted_eod_for_folder(folder, &conn, false).unwrap();

        let chart = |symbol: &str, adjusted: bool| {
            let input = phase2_chart_request(symbol, "XCH", adjusted, false, adjusted, true, None);
            let result = read_chart_data(folder, &conn, &input, symbol, "XCH").unwrap();
            let bars: Vec<(u32, f64, Option<f64>)> = result
                .bars
                .iter()
                .map(|bar| (date_to_u32(&bar.date), bar.close, bar.prev_close))
                .collect();
            (bars, result.built_daily)
        };
        let native = |symbol: &str, adjusted: bool, window: usize| {
            let bars = if adjusted {
                read_adjusted_scan_bars_for_folder(folder, &conn, symbol, "XCH", None, window)
                    .map(|read| read.bars)
            } else {
                read_scan_bars_for_folder(
                    folder, &conn, symbol, "XCH", None, window, false, false, false,
                )
            };
            bars.unwrap()
                .iter()
                .map(|bar| (bar.date, bar.close, bar.prev_close))
                .collect::<Vec<_>>()
        };
        let targets = ["BOTH", "OWN", "LISTED", "ONLY"].map(|symbol| DailySourceTarget {
            exchange: "XCH".to_string(),
            symbol: symbol.to_string(),
        });
        let named = || {
            built_daily_symbols(folder, &conn, &targets)
                .unwrap()
                .into_iter()
                .map(|item| (item.symbol, item.unfinished_date))
                .collect::<Vec<_>>()
        };
        let pairs = targets
            .iter()
            .map(|target| (target.exchange.clone(), target.symbol.clone()))
            .collect::<Vec<_>>();
        let fingerprints = || compute_scan_cache_fingerprints(folder, &conn, &pairs, true).unwrap();
        let assert_same = |built_symbols: &[&str]| {
            for symbol in ["BOTH", "OWN", "LISTED", "ONLY"] {
                for adjusted in [false, true] {
                    let (bars, source) = chart(symbol, adjusted);
                    assert_eq!(bars, native(symbol, adjusted, 100), "{symbol} {adjusted}");
                    assert_eq!(
                        source.is_some(),
                        built_symbols.contains(&symbol),
                        "{symbol}"
                    );
                    // A short window is the end of the long one.
                    assert_eq!(bars[bars.len() - 2..], native(symbol, adjusted, 2));
                }
            }
            let names: Vec<_> = named().into_iter().map(|item| item.0).collect();
            assert_eq!(names, built_symbols);
            verify_targets_adjusted_eod_fresh(folder, &conn, &pairs).unwrap();
        };

        // By default the own daily bars win, and built bars stand in for a missing file.
        assert_same(&["LISTED", "ONLY"]);
        assert_eq!(native("BOTH", false, 100)[0].1, 50.0);
        assert_eq!(native("BOTH", true, 100)[0].1, 25.0);
        assert_eq!(native("LISTED", true, 100)[0].1, 100.0);
        let by_default = fingerprints();

        // "Always bars built from intraday data" holds for the scanners too.
        let mut always = IntradaySettings::neutral(0);
        always.daily_charts_read = DailyChartsRead::AlwaysIntraday;
        write_intraday_settings(&conn, None, &always).unwrap();
        assert_same(&["BOTH", "LISTED", "ONLY"]);
        assert_eq!(native("BOTH", true, 100)[0].1, 100.0);
        let always_built = fingerprints();
        assert_ne!(always_built[0], by_default[0]);
        assert_eq!(always_built[1], by_default[1]);

        // A rebuilt file is a new state of the scan cache.
        write_built_daily_file(
            folder,
            "XCH",
            "BOTH",
            &[
                (20261001, 100.0),
                (20261002, 101.0),
                (20261003, 109.0),
                (20261004, 1.0),
            ],
        );
        let rebuilt = fingerprints();
        assert_ne!(rebuilt[0], always_built[0]);
        assert_eq!(rebuilt[1..], always_built[1..]);
        write_built_daily_file(folder, "XCH", "BOTH", &built);

        // Stored at 11:00 on its last day: the chart shows the day, a scan leaves it out.
        let before = fingerprints();
        for symbol in ["BOTH", "ONLY"] {
            mark_built_day_stored_at(&conn, "XCH", symbol, 660);
            for adjusted in [false, true] {
                let (bars, source) = chart(symbol, adjusted);
                assert_eq!(bars.len(), 3);
                let unfinished = source.unwrap().unfinished_date;
                assert_eq!(unfinished.as_deref(), Some("2026-10-03"));
                assert_eq!(native(symbol, adjusted, 100), bars[..2]);
                assert_eq!(native(symbol, adjusted, 2), bars[..2]);
            }
        }
        assert_ne!(fingerprints()[0], before[0]);
        let day = || Some("2026-10-03".to_string());
        assert_eq!(
            named(),
            vec![
                ("BOTH".to_string(), day()),
                ("LISTED".to_string(), None),
                ("ONLY".to_string(), day())
            ]
        );
        // Stored after the day was over, it is a day like any other.
        mark_built_day_stored_at(&conn, "XCH", "BOTH", 1_440);
        assert_eq!(native("BOTH", false, 100).len(), 3);
    }
}
