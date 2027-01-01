// Universal Quotations Editor — Phase 4A read-only anomaly scanner.
//
// Scans daily EOD (raw/adjusted), broker daily, 1-minute, 1-second, and raw
// tick stores via `open_read_only_connection_for_folder`, detecting:
// - ZERO_OR_NEG_PRICE (error)
// - OHLC_BOUNDS (error, suggestedFix = CLAMP_HL)
// - UNADJUSTED_SPIKE (warning, CA-aware via `corporate_actions`, suggestedFix = INTERPOLATE)
// - ZERO_VOL_FLAT (warning, suggestedFix = DELETE)
// - CALENDAR_GAP (warning, holiday-aware via the calendars that plugins keep in the database)
//
// Zero writes, zero `chrono-tz`. Fixed UTC minute offsets reuse `intraday_quote_editor`.

use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use tauri::AppHandle;

use super::adjusted_eod::try_read_fresh_adjusted_price_rows;
use super::binary_eod::{date_to_u32, u32_to_date, BinaryEodFile, DEFAULT_SCALE};
use super::broker_daily::read_broker_days_for_editor;
use super::broker_seconds::{read_second_partition, second_file_days, second_partition_path};
use super::eod_data::{
    apply_corporate_adjustments, load_unified_price_rows, resolve_instrument_context,
};
use super::intraday_bar_store::{bar_file_months, bar_partition_path, read_bar_partition};
use super::intraday_format::{bar_partition_bounds_us, MICROS_PER_DAY, MICROS_PER_MINUTE};
use super::intraday_history::tick_file_days;
use super::intraday_quote_editor::{
    checked_symbol_key, format_timestamp_us, format_yyyymmdd_iso, parse_iso_date_to_day_number,
    parse_iso_date_to_yyyymmdd, resolve_timezone_offset, unscale_i64, unscale_u64, QuoteTimezone,
};
use super::intraday_store::{read_tick_partition, tick_partition_path};
use super::storage_paths::{adjusted_eod_path, eod_path};
use super::{
    get_price_storage_mode, open_read_only_connection_for_folder, resolve_active_database_folder,
    AppResult, PriceRow, PriceStorageMode,
};
use crate::plugin_host::database_hooks::SavedCalendarHook;

const FIRST_EOD_DATE: &str = "1900-01-01";
const LAST_EOD_DATE: &str = "2100-12-31";
const DEFAULT_SPIKE_THRESHOLD_PCT: f64 = 30.0;
const MIN_SPIKE_THRESHOLD_PCT: f64 = 5.0;
const MAX_SPIKE_THRESHOLD_PCT: f64 = 500.0;
const DEFAULT_MAX_CALENDAR_GAP_DAYS: u32 = 5;
const MIN_CALENDAR_GAP_DAYS: u32 = 2;
const MAX_CALENDAR_GAP_DAYS: u32 = 60;
const DEFAULT_ANOMALY_LIMIT: usize = 500;
const MAX_ANOMALY_LIMIT: usize = 2_000;
const FLOAT_EPS: f64 = 1e-9;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum QuoteAnomalyStore {
    DailyRaw,
    DailyAdj,
    BrokerDaily,
    // `snake_case` alone makes these `bars1m` and `bars1s`, which the app never sends.
    #[serde(rename = "bars_1m")]
    Bars1m,
    #[serde(rename = "bars_1s")]
    Bars1s,
    Ticks,
}

impl QuoteAnomalyStore {
    fn is_daily(self) -> bool {
        matches!(self, Self::DailyRaw | Self::DailyAdj | Self::BrokerDaily)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum QuoteAnomalyKind {
    OhlcBounds,
    ZeroOrNegPrice,
    UnadjustedSpike,
    ZeroVolFlat,
    CalendarGap,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum QuoteAnomalySeverity {
    Error,
    Warning,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum QuoteAnomalySuggestedFix {
    ClampHl,
    Interpolate,
    Delete,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuoteAnomalyItem {
    pub row_key: String,
    pub date: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub time: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub timestamp_us: Option<i64>,
    pub kind: QuoteAnomalyKind,
    pub severity: QuoteAnomalySeverity,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub suggested_fix: Option<QuoteAnomalySuggestedFix>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanQuoteAnomaliesInput {
    pub store: QuoteAnomalyStore,
    pub exchange: String,
    pub symbol: String,
    pub from_date: Option<String>,
    pub to_date: Option<String>,
    pub timezone: Option<QuoteTimezone>,
    pub spike_threshold_pct: Option<f64>,
    pub max_calendar_gap_days: Option<u32>,
    pub limit: Option<usize>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanQuoteAnomaliesResult {
    pub items: Vec<QuoteAnomalyItem>,
    pub scanned_rows: usize,
    pub total_found: usize,
    pub truncated: bool,
    pub error_count: usize,
    pub warning_count: usize,
    pub resolved_offset_minutes: i32,
}

struct OhlcSample {
    row_key: String,
    date: String,
    time: Option<String>,
    timestamp_us: Option<i64>,
    day_number: Option<i64>,
    open: f64,
    high: f64,
    low: f64,
    close: f64,
    volume: f64,
}

struct TickSample {
    row_key: String,
    date: String,
    time: String,
    timestamp_us: i64,
    price: f64,
    size: f64,
}

#[derive(Default)]
struct AnomalyCollector {
    items: Vec<QuoteAnomalyItem>,
    limit: usize,
    total_found: usize,
    error_count: usize,
    warning_count: usize,
}

impl AnomalyCollector {
    fn new(limit: usize) -> Self {
        Self {
            items: Vec::new(),
            limit,
            total_found: 0,
            error_count: 0,
            warning_count: 0,
        }
    }

    fn push(&mut self, item: QuoteAnomalyItem) {
        self.total_found += 1;
        match item.severity {
            QuoteAnomalySeverity::Error => self.error_count += 1,
            QuoteAnomalySeverity::Warning => self.warning_count += 1,
        }
        if self.items.len() < self.limit {
            self.items.push(item);
        }
    }

    fn into_result(
        self,
        scanned_rows: usize,
        resolved_offset_minutes: i32,
    ) -> ScanQuoteAnomaliesResult {
        let truncated = self.total_found > self.items.len();
        ScanQuoteAnomaliesResult {
            items: self.items,
            scanned_rows,
            total_found: self.total_found,
            truncated,
            error_count: self.error_count,
            warning_count: self.warning_count,
            resolved_offset_minutes,
        }
    }
}

fn normalize_date_opt(raw: Option<&str>) -> AppResult<Option<String>> {
    let Some(value) = raw else {
        return Ok(None);
    };
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    let _ = parse_iso_date_to_day_number(trimmed)?;
    Ok(Some(trimmed.to_string()))
}

fn time_bounds_for_offset(
    from_date: Option<&str>,
    to_date: Option<&str>,
    offset_minutes: i16,
) -> AppResult<(Option<i64>, Option<i64>)> {
    let shift_us = i64::from(offset_minutes)
        .checked_mul(MICROS_PER_MINUTE)
        .ok_or_else(|| "Timezone offset overflows timestamp arithmetic.".to_string())?;
    let from_us = match from_date {
        Some(text) => {
            let day = parse_iso_date_to_day_number(text)?;
            let local_start = day
                .checked_mul(MICROS_PER_DAY)
                .ok_or_else(|| "fromDate overflows timestamp range.".to_string())?;
            Some(
                local_start
                    .checked_sub(shift_us)
                    .ok_or_else(|| "fromDate overflows timezone shift.".to_string())?,
            )
        }
        None => None,
    };
    let to_us = match to_date {
        Some(text) => {
            let day = parse_iso_date_to_day_number(text)?;
            let local_end = day
                .checked_add(1)
                .and_then(|next_day| next_day.checked_mul(MICROS_PER_DAY))
                .and_then(|next_start| next_start.checked_sub(1))
                .ok_or_else(|| "toDate overflows timestamp range.".to_string())?;
            Some(
                local_end
                    .checked_sub(shift_us)
                    .ok_or_else(|| "toDate overflows timezone shift.".to_string())?,
            )
        }
        None => None,
    };
    Ok((from_us, to_us))
}

fn has_table(connection: &Connection, table_name: &str) -> AppResult<bool> {
    connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1)",
            params![table_name],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())
}

fn load_corporate_action_days(
    connection: &Connection,
    exchange: &str,
    symbol: &str,
) -> AppResult<BTreeSet<i64>> {
    if !has_table(connection, "corporate_actions")? {
        return Ok(BTreeSet::new());
    }
    let mut statement = connection
        .prepare(
            "SELECT effective_date FROM corporate_actions
             WHERE exchange = ?1 AND symbol = ?2",
        )
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map(params![exchange, symbol], |row| {
            let date: String = row.get(0)?;
            Ok(date)
        })
        .map_err(|error| error.to_string())?;
    let mut days = BTreeSet::new();
    for row in rows {
        let date = row.map_err(|error| error.to_string())?;
        if let Ok(day) = parse_iso_date_to_day_number(&date) {
            days.insert(day);
        }
    }
    Ok(days)
}

fn has_nearby_corporate_action(ca_days: &BTreeSet<i64>, day_number: i64) -> bool {
    ca_days.contains(&day_number)
        || ca_days.contains(&(day_number - 1))
        || ca_days.contains(&(day_number + 1))
}

fn is_weekday(day_number: i64) -> bool {
    // Unix epoch (1970-01-01, day 0) was Thursday (4); Mon..Fri = 1..=5.
    matches!((day_number + 4).rem_euclid(7), 1..=5)
}

fn count_missing_trading_days(
    connection: &Connection,
    exchange: &str,
    prev_day: i64,
    curr_day: i64,
    calendars: &[SavedCalendarHook],
) -> usize {
    if curr_day <= prev_day + 1 {
        return 0;
    }
    let mut missing = 0usize;
    let mut day = prev_day + 1;
    while day < curr_day {
        if is_weekday(day) {
            let iso = if calendars.is_empty() {
                None
            } else {
                day.checked_mul(MICROS_PER_DAY)
                    .and_then(|us| format_timestamp_us(us, 0, false).ok())
                    .map(|(date, _)| date)
            };
            let is_holiday = iso.is_some_and(|date| {
                calendars.iter().any(|calendar| {
                    matches!(
                        (calendar.holiday_name)(connection, exchange, &date),
                        Ok(Some(_))
                    )
                })
            });
            if !is_holiday {
                missing += 1;
            }
        }
        day += 1;
    }
    missing
}

fn is_finite_positive(value: f64) -> bool {
    value.is_finite() && value > 0.0
}

fn scan_ohlc_samples(
    samples: &[OhlcSample],
    is_daily: bool,
    check_corporate_actions: bool,
    connection: &Connection,
    exchange: &str,
    ca_days: &BTreeSet<i64>,
    spike_threshold_pct: f64,
    max_calendar_gap_days: u32,
    collector: &mut AnomalyCollector,
) {
    let calendars = if is_daily {
        crate::india_plugins::register_builtin_plugins();
        crate::plugin_host::global_registry().saved_calendars(connection)
    } else {
        Vec::new()
    };
    let mut prev_valid_close: Option<f64> = None;
    let mut prev_day_sample: Option<(i64, &str)> = None;

    for sample in samples {
        let prices_valid = is_finite_positive(sample.open)
            && is_finite_positive(sample.high)
            && is_finite_positive(sample.low)
            && is_finite_positive(sample.close);
        let volume_invalid = !sample.volume.is_finite() || sample.volume < 0.0;
        let has_zero_or_neg = !prices_valid || volume_invalid;

        if has_zero_or_neg {
            let reason = if !prices_valid {
                format!(
                    "Non-positive or invalid OHLC price (O={} H={} L={} C={}).",
                    sample.open, sample.high, sample.low, sample.close
                )
            } else {
                format!("Invalid negative volume ({}).", sample.volume)
            };
            let suggested_fix = if samples.len() > 1 {
                Some(QuoteAnomalySuggestedFix::Interpolate)
            } else {
                Some(QuoteAnomalySuggestedFix::Delete)
            };
            collector.push(QuoteAnomalyItem {
                row_key: sample.row_key.clone(),
                date: sample.date.clone(),
                time: sample.time.clone(),
                timestamp_us: sample.timestamp_us,
                kind: QuoteAnomalyKind::ZeroOrNegPrice,
                severity: QuoteAnomalySeverity::Error,
                message: reason,
                suggested_fix,
            });
        } else {
            let max_oc = sample.open.max(sample.close);
            let min_oc = sample.open.min(sample.close);
            let ohlc_broken = sample.high + FLOAT_EPS < max_oc.max(sample.low)
                || sample.low - FLOAT_EPS > min_oc.min(sample.high)
                || sample.high + FLOAT_EPS < sample.low;
            if ohlc_broken {
                collector.push(QuoteAnomalyItem {
                    row_key: sample.row_key.clone(),
                    date: sample.date.clone(),
                    time: sample.time.clone(),
                    timestamp_us: sample.timestamp_us,
                    kind: QuoteAnomalyKind::OhlcBounds,
                    severity: QuoteAnomalySeverity::Error,
                    message: format!(
                        "OHLC bounds violated (O={} H={} L={} C={}).",
                        sample.open, sample.high, sample.low, sample.close
                    ),
                    suggested_fix: Some(QuoteAnomalySuggestedFix::ClampHl),
                });
            }

            let is_flat = (sample.high - sample.low).abs() <= FLOAT_EPS
                && (sample.open - sample.close).abs() <= FLOAT_EPS;
            if sample.volume <= 0.0 && is_flat {
                collector.push(QuoteAnomalyItem {
                    row_key: sample.row_key.clone(),
                    date: sample.date.clone(),
                    time: sample.time.clone(),
                    timestamp_us: sample.timestamp_us,
                    kind: QuoteAnomalyKind::ZeroVolFlat,
                    severity: QuoteAnomalySeverity::Warning,
                    message: format!("Zero-volume flat bar at {}.", sample.close),
                    suggested_fix: Some(QuoteAnomalySuggestedFix::Delete),
                });
            }

            if let Some(prev_close) = prev_valid_close {
                let pct = ((sample.close - prev_close).abs() / prev_close) * 100.0;
                if pct >= spike_threshold_pct {
                    let suppressed_by_ca = check_corporate_actions
                        && sample
                            .day_number
                            .is_some_and(|day| has_nearby_corporate_action(ca_days, day));
                    if !suppressed_by_ca {
                        collector.push(QuoteAnomalyItem {
                            row_key: sample.row_key.clone(),
                            date: sample.date.clone(),
                            time: sample.time.clone(),
                            timestamp_us: sample.timestamp_us,
                            kind: QuoteAnomalyKind::UnadjustedSpike,
                            severity: QuoteAnomalySeverity::Warning,
                            message: format!(
                                "Price jump of {:.2}% ({:.4} -> {:.4}) with no matching corporate action.",
                                pct, prev_close, sample.close
                            ),
                            suggested_fix: Some(QuoteAnomalySuggestedFix::Interpolate),
                        });
                    }
                }
            }
            prev_valid_close = Some(sample.close);
        }

        if is_daily {
            if let Some(curr_day) = sample.day_number {
                if let Some((prev_day, prev_date)) = prev_day_sample {
                    let missing = count_missing_trading_days(
                        connection, exchange, prev_day, curr_day, &calendars,
                    );
                    if missing >= usize::try_from(max_calendar_gap_days).unwrap_or(usize::MAX) {
                        collector.push(QuoteAnomalyItem {
                            row_key: sample.row_key.clone(),
                            date: sample.date.clone(),
                            time: None,
                            timestamp_us: None,
                            kind: QuoteAnomalyKind::CalendarGap,
                            severity: QuoteAnomalySeverity::Warning,
                            message: format!(
                                "{missing} expected trading days missing between {prev_date} and {}.",
                                sample.date
                            ),
                            suggested_fix: None,
                        });
                    }
                }
                prev_day_sample = Some((curr_day, sample.date.as_str()));
            }
        }
    }
}

fn scan_tick_samples(
    samples: &[TickSample],
    spike_threshold_pct: f64,
    collector: &mut AnomalyCollector,
) {
    let mut prev_valid_price: Option<f64> = None;
    for sample in samples {
        let price_valid = is_finite_positive(sample.price);
        let size_invalid = !sample.size.is_finite() || sample.size < 0.0;
        if !price_valid || size_invalid {
            collector.push(QuoteAnomalyItem {
                row_key: sample.row_key.clone(),
                date: sample.date.clone(),
                time: Some(sample.time.clone()),
                timestamp_us: Some(sample.timestamp_us),
                kind: QuoteAnomalyKind::ZeroOrNegPrice,
                severity: QuoteAnomalySeverity::Error,
                message: if !price_valid {
                    format!("Non-positive or invalid tick price ({}).", sample.price)
                } else {
                    format!("Invalid negative tick size ({}).", sample.size)
                },
                suggested_fix: Some(QuoteAnomalySuggestedFix::Delete),
            });
            continue;
        }
        if let Some(prev_price) = prev_valid_price {
            let pct = ((sample.price - prev_price).abs() / prev_price) * 100.0;
            if pct >= spike_threshold_pct {
                collector.push(QuoteAnomalyItem {
                    row_key: sample.row_key.clone(),
                    date: sample.date.clone(),
                    time: Some(sample.time.clone()),
                    timestamp_us: Some(sample.timestamp_us),
                    kind: QuoteAnomalyKind::UnadjustedSpike,
                    severity: QuoteAnomalySeverity::Warning,
                    message: format!(
                        "Tick price jump of {:.2}% ({:.4} -> {:.4}).",
                        pct, prev_price, sample.price
                    ),
                    suggested_fix: Some(QuoteAnomalySuggestedFix::Delete),
                });
            }
        }
        prev_valid_price = Some(sample.price);
    }
}

fn load_raw_daily_samples(
    database_folder: &Path,
    connection: &Connection,
    exchange: &str,
    symbol: &str,
    from_date: Option<&str>,
    to_date: Option<&str>,
) -> AppResult<Vec<OhlcSample>> {
    let storage_mode = get_price_storage_mode(connection)?;
    let mut merged: BTreeMap<u32, OhlcSample> = BTreeMap::new();

    let bin_path = eod_path(database_folder, exchange, symbol)?;
    if bin_path.exists() {
        let bin_file = BinaryEodFile::open(&bin_path)?;
        let price_scale = if bin_file.header.price_scale > 0 {
            bin_file.header.price_scale
        } else {
            DEFAULT_SCALE
        };
        let scale = f64::from(price_scale);
        let start_u32 = from_date.map(date_to_u32).unwrap_or(0);
        let end_u32 = to_date.map(date_to_u32).unwrap_or(99_999_999);
        for record in bin_file.read_range(start_u32, end_u32)? {
            let date = u32_to_date(record.date);
            merged.insert(
                record.date,
                OhlcSample {
                    day_number: parse_iso_date_to_day_number(&date).ok(),
                    row_key: date.clone(),
                    date,
                    time: None,
                    timestamp_us: None,
                    open: record.open as f64 / scale,
                    high: record.high as f64 / scale,
                    low: record.low as f64 / scale,
                    close: record.close as f64 / scale,
                    volume: record.volume as f64,
                },
            );
        }
    }

    if storage_mode == PriceStorageMode::Hybrid {
        let mut statement = connection
            .prepare(
                "SELECT date, open, high, low, close, volume
                 FROM eod_prices
                 WHERE symbol = ?1 AND exchange = ?2
                   AND (?3 IS NULL OR date >= ?3)
                   AND (?4 IS NULL OR date <= ?4)
                 ORDER BY date ASC",
            )
            .map_err(|error| error.to_string())?;
        let rows = statement
            .query_map(params![symbol, exchange, from_date, to_date], |row| {
                let date_str: String = row.get(0)?;
                let open: f64 = row.get(1)?;
                let high: f64 = row.get(2)?;
                let low: f64 = row.get(3)?;
                let close: f64 = row.get(4)?;
                let volume: i64 = row.get(5)?;
                Ok((date_str, open, high, low, close, volume))
            })
            .map_err(|error| error.to_string())?;
        for row_res in rows {
            let (date_str, open, high, low, close, volume) =
                row_res.map_err(|error| error.to_string())?;
            let date_u32 = date_to_u32(&date_str);
            merged.entry(date_u32).or_insert(OhlcSample {
                day_number: parse_iso_date_to_day_number(&date_str).ok(),
                row_key: date_str.clone(),
                date: date_str,
                time: None,
                timestamp_us: None,
                open,
                high,
                low,
                close,
                volume: volume as f64,
            });
        }
    }

    Ok(merged.into_values().collect())
}

fn load_adjusted_daily_samples(
    database_folder: &Path,
    connection: &Connection,
    exchange: &str,
    symbol: &str,
    from_date: Option<&str>,
    to_date: Option<&str>,
) -> AppResult<Vec<OhlcSample>> {
    let from = from_date.unwrap_or(FIRST_EOD_DATE);
    let to = to_date.unwrap_or(LAST_EOD_DATE);
    let rows: Vec<PriceRow> =
        if let Some(context) = resolve_instrument_context(connection, symbol, exchange)? {
            if let Some(cached) = try_read_fresh_adjusted_price_rows(
                database_folder,
                connection,
                &context,
                from,
                to,
                None,
            )? {
                cached
            } else {
                let raw_rows =
                    load_unified_price_rows(database_folder, connection, &context, from, to)?;
                apply_corporate_adjustments(raw_rows, &context.corporate_actions, false, false)?
            }
        } else {
            let adj_path = adjusted_eod_path(database_folder, exchange, symbol)?;
            if !adj_path.exists() {
                return Ok(Vec::new());
            }
            let adj_file = BinaryEodFile::open(&adj_path)?;
            let scale = f64::from(if adj_file.header.price_scale > 0 {
                adj_file.header.price_scale
            } else {
                DEFAULT_SCALE
            });
            let start_u32 = date_to_u32(from);
            let end_u32 = date_to_u32(to);
            adj_file
                .read_range(start_u32, end_u32)?
                .into_iter()
                .map(|record| PriceRow {
                    symbol: symbol.to_string(),
                    date: u32_to_date(record.date),
                    open: record.open as f64 / scale,
                    high: record.high as f64 / scale,
                    low: record.low as f64 / scale,
                    close: record.close as f64 / scale,
                    prev_close: (record.prev_close > 0).then(|| record.prev_close as f64 / scale),
                    volume: record.volume as i64,
                    open_interest: record.oi as i64,
                })
                .collect()
        };

    Ok(rows
        .into_iter()
        .map(|row| OhlcSample {
            day_number: parse_iso_date_to_day_number(&row.date).ok(),
            row_key: row.date.clone(),
            date: row.date,
            time: None,
            timestamp_us: None,
            open: row.open,
            high: row.high,
            low: row.low,
            close: row.close,
            volume: row.volume as f64,
        })
        .collect())
}

fn load_broker_daily_samples(
    database_folder: &Path,
    connection: &Connection,
    exchange: &str,
    symbol: &str,
    from_date: Option<&str>,
    to_date: Option<&str>,
) -> AppResult<Vec<OhlcSample>> {
    let from_ymd = from_date.map(parse_iso_date_to_yyyymmdd).transpose()?;
    let to_ymd = to_date.map(parse_iso_date_to_yyyymmdd).transpose()?;
    let Some((_, price_scale, mut records)) =
        read_broker_days_for_editor(database_folder, connection, exchange, symbol)?
    else {
        return Ok(Vec::new());
    };
    records.sort_by_key(|record| record.date);
    let mut samples = Vec::new();
    for record in records {
        if from_ymd.is_some_and(|f| record.date < f) || to_ymd.is_some_and(|t| record.date > t) {
            continue;
        }
        let date = format_yyyymmdd_iso(record.date);
        samples.push(OhlcSample {
            day_number: parse_iso_date_to_day_number(&date).ok(),
            row_key: date.clone(),
            date,
            time: None,
            timestamp_us: None,
            open: unscale_i64(record.open, price_scale),
            high: unscale_i64(record.high, price_scale),
            low: unscale_i64(record.low, price_scale),
            close: unscale_i64(record.close, price_scale),
            volume: record.volume as f64,
        });
    }
    Ok(samples)
}

fn load_bar_1m_samples(
    database_folder: &Path,
    exchange: &str,
    symbol: &str,
    from_us: Option<i64>,
    to_us: Option<i64>,
    offset_minutes: i16,
) -> AppResult<Vec<OhlcSample>> {
    let months = bar_file_months(database_folder, exchange, symbol)?;
    let mut samples = Vec::new();
    for month_start_us in months {
        let (part_start, part_end) = bar_partition_bounds_us(month_start_us)?;
        if from_us.is_some_and(|f| part_end <= f) || to_us.is_some_and(|t| part_start > t) {
            continue;
        }
        let path = bar_partition_path(database_folder, exchange, symbol, month_start_us)?;
        let Some((header, records)) = read_bar_partition(&path)? else {
            continue;
        };
        for record in records {
            if from_us.is_some_and(|f| record.start_us < f)
                || to_us.is_some_and(|t| record.start_us > t)
            {
                continue;
            }
            let (date, time) = format_timestamp_us(record.start_us, offset_minutes, false)?;
            samples.push(OhlcSample {
                row_key: record.start_us.to_string(),
                date,
                time: Some(time),
                timestamp_us: Some(record.start_us),
                day_number: None,
                open: unscale_i64(record.open, header.spec.price_scale),
                high: unscale_i64(record.high, header.spec.price_scale),
                low: unscale_i64(record.low, header.spec.price_scale),
                close: unscale_i64(record.close, header.spec.price_scale),
                volume: unscale_u64(record.volume, header.spec.size_scale),
            });
        }
    }
    Ok(samples)
}

fn load_bar_1s_samples(
    database_folder: &Path,
    exchange: &str,
    symbol: &str,
    from_us: Option<i64>,
    to_us: Option<i64>,
    offset_minutes: i16,
) -> AppResult<Vec<OhlcSample>> {
    let days = second_file_days(database_folder, exchange, symbol)?;
    let mut samples = Vec::new();
    for day_number in days {
        let part_start = day_number * MICROS_PER_DAY;
        let part_end = (day_number + 1) * MICROS_PER_DAY;
        if from_us.is_some_and(|f| part_end <= f) || to_us.is_some_and(|t| part_start > t) {
            continue;
        }
        let path = second_partition_path(database_folder, exchange, symbol, day_number)?;
        let Some((header, records)) = read_second_partition(&path)? else {
            continue;
        };
        for record in records {
            if from_us.is_some_and(|f| record.start_us < f)
                || to_us.is_some_and(|t| record.start_us > t)
            {
                continue;
            }
            let (date, time) = format_timestamp_us(record.start_us, offset_minutes, false)?;
            samples.push(OhlcSample {
                row_key: record.start_us.to_string(),
                date,
                time: Some(time),
                timestamp_us: Some(record.start_us),
                day_number: None,
                open: unscale_i64(record.open, header.spec.price_scale),
                high: unscale_i64(record.high, header.spec.price_scale),
                low: unscale_i64(record.low, header.spec.price_scale),
                close: unscale_i64(record.close, header.spec.price_scale),
                volume: unscale_u64(record.volume, header.spec.size_scale),
            });
        }
    }
    Ok(samples)
}

fn load_tick_samples(
    database_folder: &Path,
    exchange: &str,
    symbol: &str,
    from_us: Option<i64>,
    to_us: Option<i64>,
    offset_minutes: i16,
) -> AppResult<Vec<TickSample>> {
    let days = tick_file_days(database_folder, exchange, symbol)?;
    let mut samples = Vec::new();
    for day_number in days {
        let part_start = day_number * MICROS_PER_DAY;
        let part_end = (day_number + 1) * MICROS_PER_DAY;
        if from_us.is_some_and(|f| part_end <= f) || to_us.is_some_and(|t| part_start > t) {
            continue;
        }
        let path = tick_partition_path(database_folder, exchange, symbol, day_number)?;
        let Some((header, records)) = read_tick_partition(&path)? else {
            continue;
        };
        for record in records {
            if from_us.is_some_and(|f| record.time_us < f)
                || to_us.is_some_and(|t| record.time_us > t)
            {
                continue;
            }
            let (date, time) = format_timestamp_us(record.time_us, offset_minutes, true)?;
            samples.push(TickSample {
                row_key: format!("{}:{}", record.time_us, record.sequence),
                date,
                time,
                timestamp_us: record.time_us,
                price: unscale_i64(record.price, header.spec.price_scale),
                size: unscale_u64(record.size, header.spec.size_scale),
            });
        }
    }
    Ok(samples)
}

pub(crate) fn scan_quote_anomalies_from_folder(
    folder_path: &Path,
    input: ScanQuoteAnomaliesInput,
    pc_utc_offset_minutes: i16,
) -> AppResult<ScanQuoteAnomaliesResult> {
    let (exchange, symbol) = checked_symbol_key(&input.exchange, &input.symbol)?;
    let from_date = normalize_date_opt(input.from_date.as_deref())?;
    let to_date = normalize_date_opt(input.to_date.as_deref())?;
    if let (Some(f), Some(t)) = (from_date.as_deref(), to_date.as_deref()) {
        if f > t {
            return Err("fromDate must not be after toDate.".to_string());
        }
    }

    let spike_threshold_pct = input
        .spike_threshold_pct
        .unwrap_or(DEFAULT_SPIKE_THRESHOLD_PCT)
        .clamp(MIN_SPIKE_THRESHOLD_PCT, MAX_SPIKE_THRESHOLD_PCT);
    let max_calendar_gap_days = input
        .max_calendar_gap_days
        .unwrap_or(DEFAULT_MAX_CALENDAR_GAP_DAYS)
        .clamp(MIN_CALENDAR_GAP_DAYS, MAX_CALENDAR_GAP_DAYS);
    let limit = input
        .limit
        .unwrap_or(DEFAULT_ANOMALY_LIMIT)
        .clamp(1, MAX_ANOMALY_LIMIT);

    let connection = open_read_only_connection_for_folder(folder_path)?;
    let tz = input.timezone.unwrap_or(QuoteTimezone::Market);
    let resolved_offset_minutes = if input.store.is_daily() {
        0
    } else {
        resolve_timezone_offset(&connection, &exchange, tz, pc_utc_offset_minutes)?
    };
    let mut collector = AnomalyCollector::new(limit);

    match input.store {
        QuoteAnomalyStore::DailyRaw => {
            let samples = load_raw_daily_samples(
                folder_path,
                &connection,
                &exchange,
                &symbol,
                from_date.as_deref(),
                to_date.as_deref(),
            )?;
            let ca_days = load_corporate_action_days(&connection, &exchange, &symbol)?;
            scan_ohlc_samples(
                &samples,
                true,
                true,
                &connection,
                &exchange,
                &ca_days,
                spike_threshold_pct,
                max_calendar_gap_days,
                &mut collector,
            );
            Ok(collector.into_result(samples.len(), i32::from(resolved_offset_minutes)))
        }
        QuoteAnomalyStore::DailyAdj => {
            let samples = load_adjusted_daily_samples(
                folder_path,
                &connection,
                &exchange,
                &symbol,
                from_date.as_deref(),
                to_date.as_deref(),
            )?;
            let empty_ca = BTreeSet::new();
            scan_ohlc_samples(
                &samples,
                true,
                false,
                &connection,
                &exchange,
                &empty_ca,
                spike_threshold_pct,
                max_calendar_gap_days,
                &mut collector,
            );
            Ok(collector.into_result(samples.len(), i32::from(resolved_offset_minutes)))
        }
        QuoteAnomalyStore::BrokerDaily => {
            let samples = load_broker_daily_samples(
                folder_path,
                &connection,
                &exchange,
                &symbol,
                from_date.as_deref(),
                to_date.as_deref(),
            )?;
            let ca_days = load_corporate_action_days(&connection, &exchange, &symbol)?;
            scan_ohlc_samples(
                &samples,
                true,
                true,
                &connection,
                &exchange,
                &ca_days,
                spike_threshold_pct,
                max_calendar_gap_days,
                &mut collector,
            );
            Ok(collector.into_result(samples.len(), i32::from(resolved_offset_minutes)))
        }
        QuoteAnomalyStore::Bars1m => {
            let (from_us, to_us) = time_bounds_for_offset(
                from_date.as_deref(),
                to_date.as_deref(),
                resolved_offset_minutes,
            )?;
            let samples = load_bar_1m_samples(
                folder_path,
                &exchange,
                &symbol,
                from_us,
                to_us,
                resolved_offset_minutes,
            )?;
            let empty_ca = BTreeSet::new();
            scan_ohlc_samples(
                &samples,
                false,
                false,
                &connection,
                &exchange,
                &empty_ca,
                spike_threshold_pct,
                max_calendar_gap_days,
                &mut collector,
            );
            Ok(collector.into_result(samples.len(), i32::from(resolved_offset_minutes)))
        }
        QuoteAnomalyStore::Bars1s => {
            let (from_us, to_us) = time_bounds_for_offset(
                from_date.as_deref(),
                to_date.as_deref(),
                resolved_offset_minutes,
            )?;
            let samples = load_bar_1s_samples(
                folder_path,
                &exchange,
                &symbol,
                from_us,
                to_us,
                resolved_offset_minutes,
            )?;
            let empty_ca = BTreeSet::new();
            scan_ohlc_samples(
                &samples,
                false,
                false,
                &connection,
                &exchange,
                &empty_ca,
                spike_threshold_pct,
                max_calendar_gap_days,
                &mut collector,
            );
            Ok(collector.into_result(samples.len(), i32::from(resolved_offset_minutes)))
        }
        QuoteAnomalyStore::Ticks => {
            let (from_us, to_us) = time_bounds_for_offset(
                from_date.as_deref(),
                to_date.as_deref(),
                resolved_offset_minutes,
            )?;
            let samples = load_tick_samples(
                folder_path,
                &exchange,
                &symbol,
                from_us,
                to_us,
                resolved_offset_minutes,
            )?;
            scan_tick_samples(&samples, spike_threshold_pct, &mut collector);
            Ok(collector.into_result(samples.len(), i32::from(resolved_offset_minutes)))
        }
    }
}

#[tauri::command]
pub async fn scan_quote_anomalies(
    app: AppHandle,
    input: ScanQuoteAnomaliesInput,
) -> AppResult<ScanQuoteAnomaliesResult> {
    crate::ui_thread::run_off_main_thread(move || {
        let folder_path = resolve_active_database_folder(&app)?
            .ok_or_else(|| "Open a database before scanning quote anomalies.".to_string())?;
        scan_quote_anomalies_from_folder(
            &folder_path,
            input,
            crate::runtime::pc_utc_offset_minutes(),
        )
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::intraday_bar_store::bar_partition_path;
    use crate::database::intraday_format::{
        encode_bar_partition, encode_tick_partition, BarRecord, IntradayPartitionSpec, TickRecord,
        BAR_FLAG_IMPORTED, INTRADAY_DEFAULT_PRICE_SCALE, TICK_SIDE_BUY,
    };
    use crate::database::intraday_store::{tick_partition_path, write_synced_file};
    use crate::database::open_connection_for_folder;
    use crate::database::storage_mode::{set_price_storage_mode, PriceStorageMode};
    use tempfile::tempdir;

    fn seed_daily_fixture(folder: &Path) -> Connection {
        let conn = open_connection_for_folder(folder, true).unwrap();
        set_price_storage_mode(&conn, PriceStorageMode::Hybrid).unwrap();
        conn.execute(
            "INSERT INTO instruments (symbol, exchange, name, series, is_active)
             VALUES ('ABC', 'NSE', 'ABC Corp', 'EQ', 1)",
            [],
        )
        .unwrap();
        conn
    }

    #[test]
    fn detects_ohlc_bounds_zero_price_and_zero_vol_flat() {
        let dir = tempdir().unwrap();
        let conn = seed_daily_fixture(dir.path());
        // Day 1: clean
        conn.execute(
            "INSERT INTO eod_prices (symbol, exchange, date, open, high, low, close, volume, open_interest)
             VALUES ('ABC', 'NSE', '2026-01-05', 100.0, 105.0, 99.0, 102.0, 1000, 0)",
            [],
        )
        .unwrap();
        // Day 2: OHLC bounds violation (high < close)
        conn.execute(
            "INSERT INTO eod_prices (symbol, exchange, date, open, high, low, close, volume, open_interest)
             VALUES ('ABC', 'NSE', '2026-01-06', 102.0, 103.0, 100.0, 108.0, 1500, 0)",
            [],
        )
        .unwrap();
        // Day 3: zero price
        conn.execute(
            "INSERT INTO eod_prices (symbol, exchange, date, open, high, low, close, volume, open_interest)
             VALUES ('ABC', 'NSE', '2026-01-07', 0.0, 105.0, 99.0, 102.0, 500, 0)",
            [],
        )
        .unwrap();
        // Day 4: zero volume flat bar
        conn.execute(
            "INSERT INTO eod_prices (symbol, exchange, date, open, high, low, close, volume, open_interest)
             VALUES ('ABC', 'NSE', '2026-01-08', 102.0, 102.0, 102.0, 102.0, 0, 0)",
            [],
        )
        .unwrap();
        drop(conn);

        let result = scan_quote_anomalies_from_folder(
            dir.path(),
            ScanQuoteAnomaliesInput {
                store: QuoteAnomalyStore::DailyRaw,
                exchange: "NSE".to_string(),
                symbol: "ABC".to_string(),
                from_date: None,
                to_date: None,
                timezone: Some(QuoteTimezone::Utc),
                spike_threshold_pct: Some(30.0),
                max_calendar_gap_days: Some(5),
                limit: Some(50),
            },
            0,
        )
        .unwrap();

        assert_eq!(result.scanned_rows, 4);
        assert!(result.items.iter().any(|item| item.date == "2026-01-06"
            && item.kind == QuoteAnomalyKind::OhlcBounds
            && item.suggested_fix == Some(QuoteAnomalySuggestedFix::ClampHl)));
        assert!(result.items.iter().any(|item| item.date == "2026-01-07"
            && item.kind == QuoteAnomalyKind::ZeroOrNegPrice
            && item.severity == QuoteAnomalySeverity::Error));
        assert!(result.items.iter().any(|item| item.date == "2026-01-08"
            && item.kind == QuoteAnomalyKind::ZeroVolFlat
            && item.suggested_fix == Some(QuoteAnomalySuggestedFix::Delete)));
    }

    #[test]
    fn suppresses_spike_when_matching_corporate_action_exists() {
        let dir = tempdir().unwrap();
        let conn = seed_daily_fixture(dir.path());
        conn.execute(
            "INSERT INTO eod_prices (symbol, exchange, date, open, high, low, close, volume, open_interest)
             VALUES ('ABC', 'NSE', '2026-02-02', 200.0, 205.0, 198.0, 200.0, 1000, 0)",
            [],
        )
        .unwrap();
        // 50% drop with NO CA
        conn.execute(
            "INSERT INTO eod_prices (symbol, exchange, date, open, high, low, close, volume, open_interest)
             VALUES ('ABC', 'NSE', '2026-02-03', 100.0, 102.0, 99.0, 100.0, 2000, 0)",
            [],
        )
        .unwrap();
        // Calm session separating non-CA spike from CA spike beyond ±1 day window
        conn.execute(
            "INSERT INTO eod_prices (symbol, exchange, date, open, high, low, close, volume, open_interest)
             VALUES ('ABC', 'NSE', '2026-02-05', 100.0, 102.0, 99.0, 100.0, 1800, 0)",
            [],
        )
        .unwrap();
        // 50% drop WITH CA on 2026-02-06
        conn.execute(
            "INSERT INTO eod_prices (symbol, exchange, date, open, high, low, close, volume, open_interest)
             VALUES ('ABC', 'NSE', '2026-02-06', 50.0, 52.0, 49.0, 50.0, 4000, 0)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO corporate_actions (symbol, exchange, effective_date, action_type, factor, adjust_volume)
             VALUES ('ABC', 'NSE', '2026-02-06', 'SPLIT', 2.0, 1)",
            [],
        )
        .unwrap();
        drop(conn);

        let result = scan_quote_anomalies_from_folder(
            dir.path(),
            ScanQuoteAnomaliesInput {
                store: QuoteAnomalyStore::DailyRaw,
                exchange: "NSE".to_string(),
                symbol: "ABC".to_string(),
                from_date: None,
                to_date: None,
                timezone: Some(QuoteTimezone::Utc),
                spike_threshold_pct: Some(30.0),
                max_calendar_gap_days: Some(5),
                limit: Some(50),
            },
            0,
        )
        .unwrap();

        let spikes: Vec<&QuoteAnomalyItem> = result
            .items
            .iter()
            .filter(|item| item.kind == QuoteAnomalyKind::UnadjustedSpike)
            .collect();
        assert_eq!(spikes.len(), 1);
        assert_eq!(spikes[0].date, "2026-02-03");
    }

    #[test]
    fn calendar_gap_respects_weekends_and_market_holidays() {
        let dir = tempdir().unwrap();
        let conn = seed_daily_fixture(dir.path());
        let has_holidays = has_table(&conn, "market_holidays").unwrap();
        if !has_holidays {
            conn.execute_batch(
                "CREATE TABLE market_holidays (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    date TEXT NOT NULL UNIQUE,
                    name TEXT NOT NULL,
                    source TEXT NOT NULL DEFAULT 'USER',
                    created_at TEXT NOT NULL DEFAULT (datetime('now'))
                );",
            )
            .unwrap();
        }
        // Mark Tue 2026-03-03 as holiday; Mon 2026-03-02 -> Wed 2026-03-04 has 0 missing trading days.
        conn.execute(
            "INSERT OR IGNORE INTO market_holidays (date, name, source)
             VALUES ('2026-03-03', 'Fixture Holiday', 'USER')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO eod_prices (symbol, exchange, date, open, high, low, close, volume, open_interest)
             VALUES ('ABC', 'NSE', '2026-03-02', 100.0, 102.0, 99.0, 101.0, 1000, 0)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO eod_prices (symbol, exchange, date, open, high, low, close, volume, open_interest)
             VALUES ('ABC', 'NSE', '2026-03-04', 101.0, 103.0, 100.0, 102.0, 1000, 0)",
            [],
        )
        .unwrap();
        // Genuine 5+ weekday gap: 2026-03-04 -> 2026-03-16 (7 missing weekdays)
        conn.execute(
            "INSERT INTO eod_prices (symbol, exchange, date, open, high, low, close, volume, open_interest)
             VALUES ('ABC', 'NSE', '2026-03-16', 102.0, 104.0, 101.0, 103.0, 1000, 0)",
            [],
        )
        .unwrap();
        drop(conn);

        let result = scan_quote_anomalies_from_folder(
            dir.path(),
            ScanQuoteAnomaliesInput {
                store: QuoteAnomalyStore::DailyRaw,
                exchange: "NSE".to_string(),
                symbol: "ABC".to_string(),
                from_date: None,
                to_date: None,
                timezone: Some(QuoteTimezone::Utc),
                spike_threshold_pct: Some(30.0),
                max_calendar_gap_days: Some(2),
                limit: Some(50),
            },
            0,
        )
        .unwrap();

        let gaps: Vec<&QuoteAnomalyItem> = result
            .items
            .iter()
            .filter(|item| item.kind == QuoteAnomalyKind::CalendarGap)
            .collect();
        assert_eq!(gaps.len(), 1);
        assert_eq!(gaps[0].date, "2026-03-16");
    }

    #[test]
    fn calendar_gap_takes_holidays_of_any_market_from_its_plugin() {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        // Thu 2 July to Mon 6 July 2026. Friday was a holiday in the United States.
        let day = |text| parse_iso_date_to_day_number(text).unwrap();
        let (from, to) = (day("2026-07-02"), day("2026-07-06"));
        let calendar = SavedCalendarHook {
            is_present: |_| true,
            holiday_name: |_, exchange, date| {
                Ok((exchange == "NASDAQ" && date == "2026-07-03")
                    .then(|| "Independence Day".to_string()))
            },
        };
        let missing = |exchange, calendars: &[SavedCalendarHook]| {
            count_missing_trading_days(&conn, exchange, from, to, calendars)
        };
        assert_eq!(missing("NASDAQ", &[calendar]), 0);
        assert_eq!(missing("LSE", &[calendar]), 1);
        assert_eq!(missing("NASDAQ", &[]), 1);
    }

    #[test]
    fn scans_intraday_bars_and_ticks_with_exact_row_keys() {
        let dir = tempdir().unwrap();
        let _conn = seed_daily_fixture(dir.path());
        let scale = INTRADAY_DEFAULT_PRICE_SCALE;
        let day_number = parse_iso_date_to_day_number("2026-08-03").unwrap();
        let day_start_us = day_number * MICROS_PER_DAY;
        let month_start_us = parse_iso_date_to_day_number("2026-08-01").unwrap() * MICROS_PER_DAY;
        let month_end_us = parse_iso_date_to_day_number("2026-09-01").unwrap() * MICROS_PER_DAY;

        let bar_spec = IntradayPartitionSpec {
            symbol: "ABC".to_string(),
            exchange: "NSE".to_string(),
            price_scale: scale,
            size_scale: 1,
            partition_start_us: month_start_us,
            partition_end_us: month_end_us,
        };
        let bar_ts = day_start_us + 9 * 60 * MICROS_PER_MINUTE;
        let bar_bytes = encode_bar_partition(
            &bar_spec,
            &[BarRecord {
                start_us: bar_ts,
                open: 100 * i64::from(scale),
                high: 100 * i64::from(scale),
                low: 100 * i64::from(scale),
                close: 100 * i64::from(scale),
                volume: 0, // zero-volume flat bar
                open_interest: 0,
                trade_count: 0,
                flags: BAR_FLAG_IMPORTED,
            }],
        )
        .unwrap();
        let bar_path = bar_partition_path(dir.path(), "NSE", "ABC", month_start_us).unwrap();
        std::fs::create_dir_all(bar_path.parent().unwrap()).unwrap();
        write_synced_file(&bar_path, &bar_bytes).unwrap();

        let tick_spec = IntradayPartitionSpec {
            symbol: "ABC".to_string(),
            exchange: "NSE".to_string(),
            price_scale: scale,
            size_scale: 1,
            partition_start_us: day_start_us,
            partition_end_us: day_start_us + MICROS_PER_DAY,
        };
        let tick_ts = day_start_us + 9 * 60 * MICROS_PER_MINUTE + 1_000_000;
        let tick_bytes = encode_tick_partition(
            &tick_spec,
            &[
                TickRecord {
                    time_us: tick_ts,
                    price: 100 * i64::from(scale),
                    size: 10,
                    sequence: 0,
                    flags: TICK_SIDE_BUY,
                },
                TickRecord {
                    time_us: tick_ts,
                    price: 150 * i64::from(scale), // +50% spike on sequence 1
                    size: 10,
                    sequence: 1,
                    flags: TICK_SIDE_BUY,
                },
            ],
        )
        .unwrap();
        let tick_path = tick_partition_path(dir.path(), "NSE", "ABC", day_number).unwrap();
        std::fs::create_dir_all(tick_path.parent().unwrap()).unwrap();
        write_synced_file(&tick_path, &tick_bytes).unwrap();

        let bar_result = scan_quote_anomalies_from_folder(
            dir.path(),
            ScanQuoteAnomaliesInput {
                store: QuoteAnomalyStore::Bars1m,
                exchange: "NSE".to_string(),
                symbol: "ABC".to_string(),
                from_date: None,
                to_date: None,
                timezone: Some(QuoteTimezone::Utc),
                spike_threshold_pct: Some(30.0),
                max_calendar_gap_days: Some(5),
                limit: Some(50),
            },
            0,
        )
        .unwrap();
        assert_eq!(bar_result.items.len(), 1);
        assert_eq!(bar_result.items[0].row_key, bar_ts.to_string());
        assert_eq!(bar_result.items[0].kind, QuoteAnomalyKind::ZeroVolFlat);
        assert_eq!(bar_result.items[0].timestamp_us, Some(bar_ts));

        let tick_result = scan_quote_anomalies_from_folder(
            dir.path(),
            ScanQuoteAnomaliesInput {
                store: QuoteAnomalyStore::Ticks,
                exchange: "NSE".to_string(),
                symbol: "ABC".to_string(),
                from_date: None,
                to_date: None,
                timezone: Some(QuoteTimezone::Utc),
                spike_threshold_pct: Some(30.0),
                max_calendar_gap_days: Some(5),
                limit: Some(50),
            },
            0,
        )
        .unwrap();
        assert_eq!(tick_result.items.len(), 1);
        assert_eq!(tick_result.items[0].row_key, format!("{tick_ts}:1"));
        assert_eq!(tick_result.items[0].kind, QuoteAnomalyKind::UnadjustedSpike);
        assert_eq!(tick_result.items[0].timestamp_us, Some(tick_ts));
    }

    #[test]
    fn store_names_are_the_ones_the_app_sends() {
        // `QuoteStoreKind` in src/types/desktop.ts.
        for (name, store) in [
            ("daily_raw", QuoteAnomalyStore::DailyRaw),
            ("daily_adj", QuoteAnomalyStore::DailyAdj),
            ("broker_daily", QuoteAnomalyStore::BrokerDaily),
            ("bars_1m", QuoteAnomalyStore::Bars1m),
            ("bars_1s", QuoteAnomalyStore::Bars1s),
            ("ticks", QuoteAnomalyStore::Ticks),
        ] {
            let sent = serde_json::Value::String(name.to_string());
            assert_eq!(
                serde_json::from_value::<QuoteAnomalyStore>(sent).unwrap(),
                store
            );
        }
    }
}
