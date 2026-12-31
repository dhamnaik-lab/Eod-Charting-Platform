// Universal Quotations Editor — Phase 2A intraday & broker_daily backend.
//
// - Provides bounded paged reads across `bars_1m`, `bars_1s`, `ticks`, and
//   `broker_daily` with market-agnostic offset timezone formatting.
// - Provides single-lease atomic batch mutations guarded by both in-memory live
//   feed state and on-disk waiting live tick logs (`LIVE_FEED_ACTIVE`).
// - Marks manually created/edited bars with `BAR_FLAG_MANUAL` (bit 4 = 0x10)
//   while leaving bit 2 (`0x04`) reserved zero.
// - Cascades tick edits to touched `bars_1m` UTC months (preserving manual
//   bars unless `overwrite_manual_bars` is true) and refreshes `daily_built/`.
// - Preserves existing `broker_daily` owner rows or assigns
//   `MANUAL_EDITOR_BROKER_ID` so `read_broker_days` keeps manual rows visible.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io::ErrorKind;
use std::path::Path;

use rusqlite::Connection;
use serde::{de, Deserialize, Deserializer, Serialize, Serializer};

use super::broker_daily::{read_broker_days_for_editor, save_broker_days_locked};
use super::broker_minutes::SIZE_SCALE as DEFAULT_SECOND_SIZE_SCALE;
use super::broker_seconds::{
    read_second_partition, second_file_days, second_partition_path, write_second_partition_locked,
};
use super::intraday_bar_refresh::{
    refresh_symbol_months_locked, with_refresh_lock, BarRefreshReport,
};
use super::intraday_bar_store::{
    bar_file_months, bar_month_start_us, bar_partition_name, bar_partition_path,
    bar_partition_state, bar_symbol_directory, delete_partition_state, read_bar_partition,
    read_sourced_partition_state, symbol_intraday_scales, upsert_sourced_partition_state,
    SourcedPartitionState, INTRADAY_BARS_DIR, PARTITION_STORE_BARS,
};
use super::intraday_daily_build::DailyRecord;
use super::intraday_format::{
    bar_partition_bounds_us, civil_from_days, days_from_civil, decode_bar_partition,
    decode_tick_partition, encode_bar_partition, encode_tick_partition, tick_partition_bounds_us,
    BarRecord, IntradayPartitionSpec, TickRecord, BAR_FLAG_BUILT_FROM_TICKS, BAR_FLAG_IMPORTED,
    BAR_FLAG_MANUAL, BAR_FLAG_SPIKE_FILTERED, INTRADAY_DEFAULT_PRICE_SCALE, MICROS_PER_DAY,
    MICROS_PER_MINUTE, MICROS_PER_SECOND, TICK_SIDE_BUY, TICK_SIDE_MASK, TICK_SIDE_SELL,
    TICK_SIDE_UNKNOWN,
};
use super::intraday_history::tick_file_days;
use super::intraday_maintenance::{ensure_no_active_live_feed, live_feed_block_reason};
use super::intraday_settings_store::stored_daily_bar_clock;
use super::intraday_store::{
    read_tick_partition, replace_file, tick_day_number, tick_partition_directory,
    tick_partition_names, tick_partition_path, upsert_partition_state, write_synced_file,
    PartitionState, INTRADAY_ROOT_DIR, INTRADAY_TICKS_DIR, PARTITION_STORE_TICKS,
};
use super::intraday_tick_csv::{
    normalize_name, validate_exchange, validate_symbol, TICK_CSV_PRICE_SCALE,
};
use super::intraday_time::validate_market_utc_offset;
use super::storage_paths;

const DEFAULT_PAGE_LIMIT: usize = 2_000;
const MAX_PAGE_LIMIT: usize = 5_000;
const MICROS_PER_HOUR: i64 = 60 * MICROS_PER_MINUTE;
const BAR_KNOWN_EDIT_FLAGS: u32 =
    BAR_FLAG_BUILT_FROM_TICKS | BAR_FLAG_IMPORTED | BAR_FLAG_SPIKE_FILTERED | BAR_FLAG_MANUAL;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum IntradayQuoteStore {
    #[serde(rename = "bars_1m")]
    Bars1m,
    #[serde(rename = "bars_1s")]
    Bars1s,
    #[serde(rename = "ticks")]
    Ticks,
    #[serde(rename = "broker_daily")]
    BrokerDaily,
}

/// Market-agnostic display timezone: either one of the three named modes or an
/// explicit UTC offset in 15-minute steps (`-720..=840`). No `chrono-tz`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum QuoteTimezone {
    #[default]
    Market,
    Utc,
    Local,
    Offset {
        offset_minutes: i16,
    },
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct OffsetTimezonePayload {
    offset_minutes: i16,
}

impl Serialize for QuoteTimezone {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: Serializer,
    {
        match *self {
            QuoteTimezone::Market => serializer.serialize_str("MARKET"),
            QuoteTimezone::Utc => serializer.serialize_str("UTC"),
            QuoteTimezone::Local => serializer.serialize_str("LOCAL"),
            QuoteTimezone::Offset { offset_minutes } => {
                OffsetTimezonePayload { offset_minutes }.serialize(serializer)
            }
        }
    }
}

impl<'de> Deserialize<'de> for QuoteTimezone {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: Deserializer<'de>,
    {
        struct QuoteTimezoneVisitor;

        impl<'de> de::Visitor<'de> for QuoteTimezoneVisitor {
            type Value = QuoteTimezone;

            fn expecting(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                formatter.write_str(r#""MARKET", "UTC", "LOCAL", or { "offsetMinutes": number }"#)
            }

            fn visit_str<E>(self, value: &str) -> Result<Self::Value, E>
            where
                E: de::Error,
            {
                match value {
                    "MARKET" => Ok(QuoteTimezone::Market),
                    "UTC" => Ok(QuoteTimezone::Utc),
                    "LOCAL" => Ok(QuoteTimezone::Local),
                    other => Err(E::custom(format!(
                        "Unsupported QuoteTimezone {other:?}; expected \"MARKET\", \"UTC\", or \"LOCAL\"."
                    ))),
                }
            }

            fn visit_map<A>(self, map: A) -> Result<Self::Value, A::Error>
            where
                A: de::MapAccess<'de>,
            {
                let payload =
                    OffsetTimezonePayload::deserialize(de::value::MapAccessDeserializer::new(map))?;
                validate_market_utc_offset(payload.offset_minutes).map_err(de::Error::custom)?;
                Ok(QuoteTimezone::Offset {
                    offset_minutes: payload.offset_minutes,
                })
            }
        }

        deserializer.deserialize_any(QuoteTimezoneVisitor)
    }
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IntradayQuoteRangeInput {
    pub exchange: String,
    pub symbol: String,
    pub store: IntradayQuoteStore,
    pub partition: Option<String>,
    pub from_us: Option<i64>,
    pub to_us: Option<i64>,
    pub from_date: Option<String>,
    pub to_date: Option<String>,
    pub timezone: Option<QuoteTimezone>,
    pub offset: Option<usize>,
    pub limit: Option<usize>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IntradayQuoteRow {
    pub time_us: i64,
    pub display_date: String,
    pub display_time: String,
    pub open: Option<f64>,
    pub high: Option<f64>,
    pub low: Option<f64>,
    pub close: Option<f64>,
    pub prev_close: Option<f64>,
    pub price: Option<f64>,
    pub volume: Option<f64>,
    pub size: Option<f64>,
    pub open_interest: Option<f64>,
    pub trade_count: Option<u32>,
    pub sequence: Option<u32>,
    pub side: Option<String>,
    pub flags: u32,
    pub manual_flag: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IntradayQuotePage {
    pub rows: Vec<IntradayQuoteRow>,
    pub total_count: usize,
    pub offset: usize,
    pub limit: usize,
    pub price_scale: u32,
    pub size_scale: u32,
    pub available_partitions: Vec<String>,
    pub active_partition: Option<String>,
    pub resolved_utc_offset_minutes: i16,
    pub live_feed_active: bool,
    pub live_feed_reason: Option<String>,
    pub broker_owner_name: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IntradayQuoteUpsertRow {
    pub time_us: i64,
    pub date: Option<String>,
    pub open: Option<f64>,
    pub high: Option<f64>,
    pub low: Option<f64>,
    pub close: Option<f64>,
    pub price: Option<f64>,
    pub volume: Option<f64>,
    pub size: Option<f64>,
    pub open_interest: Option<f64>,
    pub trade_count: Option<u32>,
    pub sequence: Option<u32>,
    pub side: Option<String>,
    pub flags: Option<u32>,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IntradayQuoteDeleteKey {
    pub time_us: i64,
    pub sequence: Option<u32>,
    pub date: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchIntradayQuoteMutationRequest {
    pub exchange: String,
    pub symbol: String,
    pub store: IntradayQuoteStore,
    #[serde(default)]
    pub upserts: Vec<IntradayQuoteUpsertRow>,
    #[serde(default)]
    pub deletes: Vec<IntradayQuoteDeleteKey>,
    #[serde(default)]
    pub overwrite_manual_bars: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchIntradayQuoteMutationResult {
    pub upserted_count: usize,
    pub deleted_count: usize,
    pub partitions_written: usize,
    pub partitions_removed: usize,
    pub bars_1m_rebuilt: usize,
    pub daily_built_refreshed: bool,
}

pub(crate) fn checked_symbol_key(exchange: &str, symbol: &str) -> Result<(String, String), String> {
    let exchange = normalize_name(exchange);
    let symbol = normalize_name(symbol);
    validate_exchange(&exchange)?;
    validate_symbol(&symbol)?;
    Ok((exchange, symbol))
}

pub(crate) fn resolve_timezone_offset(
    connection: &Connection,
    exchange: &str,
    timezone: QuoteTimezone,
    pc_utc_offset_minutes: i16,
) -> Result<i16, String> {
    match timezone {
        QuoteTimezone::Market => {
            Ok(
                stored_daily_bar_clock(connection, exchange, pc_utc_offset_minutes)?
                    .settings
                    .market_utc_offset_minutes,
            )
        }
        QuoteTimezone::Utc => Ok(0),
        QuoteTimezone::Local => Ok(pc_utc_offset_minutes),
        QuoteTimezone::Offset { offset_minutes } => {
            validate_market_utc_offset(offset_minutes)?;
            Ok(offset_minutes)
        }
    }
}

pub(crate) fn format_timestamp_us(
    time_us: i64,
    offset_minutes: i16,
    include_micros: bool,
) -> Result<(String, String), String> {
    let shift_us = i64::from(offset_minutes)
        .checked_mul(MICROS_PER_MINUTE)
        .ok_or_else(|| "Timezone offset overflows timestamp arithmetic.".to_string())?;
    let local_us = time_us
        .checked_add(shift_us)
        .ok_or_else(|| format!("Timestamp {time_us} overflows with offset {offset_minutes}m."))?;
    let day_number = local_us.div_euclid(MICROS_PER_DAY);
    let rem_us = local_us.rem_euclid(MICROS_PER_DAY);
    let (year, month, day) = civil_from_days(day_number);
    let hour = rem_us / MICROS_PER_HOUR;
    let minute = (rem_us / MICROS_PER_MINUTE) % 60;
    let second = (rem_us / MICROS_PER_SECOND) % 60;
    let micros = rem_us % MICROS_PER_SECOND;
    let display_date = format!("{year:04}-{month:02}-{day:02}");
    let display_time = if include_micros && micros > 0 {
        format!("{hour:02}:{minute:02}:{second:02}.{micros:06}")
    } else {
        format!("{hour:02}:{minute:02}:{second:02}")
    };
    Ok((display_date, display_time))
}

pub(crate) fn parse_iso_date_to_day_number(text: &str) -> Result<i64, String> {
    let trimmed = text.trim();
    let bytes = trimmed.as_bytes();
    if bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-' {
        return Err(format!("Invalid date {trimmed:?}; expected YYYY-MM-DD."));
    }
    let year: i64 = trimmed[0..4]
        .parse()
        .map_err(|_| format!("Invalid year in date {trimmed:?}."))?;
    let month: u32 = trimmed[5..7]
        .parse()
        .map_err(|_| format!("Invalid month in date {trimmed:?}."))?;
    let day: u32 = trimmed[8..10]
        .parse()
        .map_err(|_| format!("Invalid day in date {trimmed:?}."))?;
    if !(1..=9999).contains(&year) || !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return Err(format!("Date {trimmed:?} is out of range."));
    }
    let day_number = days_from_civil(year, i64::from(month), i64::from(day));
    let (ry, rm, rd) = civil_from_days(day_number);
    if ry != year || rm != i64::from(month) || rd != i64::from(day) {
        return Err(format!("Date {trimmed:?} does not exist on the calendar."));
    }
    Ok(day_number)
}

pub(crate) fn parse_iso_date_to_yyyymmdd(text: &str) -> Result<u32, String> {
    let day_number = parse_iso_date_to_day_number(text)?;
    let (year, month, day) = civil_from_days(day_number);
    Ok((year as u32) * 10_000 + (month as u32) * 100 + (day as u32))
}

pub(crate) fn format_yyyymmdd_iso(date: u32) -> String {
    let year = date / 10_000;
    let month = (date / 100) % 100;
    let day = date % 100;
    format!("{year:04}-{month:02}-{day:02}")
}

pub(crate) fn day_start_us_from_yyyymmdd(date: u32) -> Result<i64, String> {
    let year = i64::from(date / 10_000);
    let month = i64::from((date / 100) % 100);
    let day = i64::from(date % 100);
    let day_number = days_from_civil(year, month, day);
    day_number
        .checked_mul(MICROS_PER_DAY)
        .ok_or_else(|| format!("Date {date} overflows microsecond range."))
}

fn parse_month_partition(text: &str) -> Result<i64, String> {
    let trimmed = text.trim();
    if trimmed.len() != 6 || !trimmed.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err(format!(
            "Invalid month partition {trimmed:?}; expected YYYYMM."
        ));
    }
    let year: i64 = trimmed[0..4]
        .parse()
        .map_err(|_| format!("Invalid year in partition {trimmed:?}."))?;
    let month: i64 = trimmed[4..6]
        .parse()
        .map_err(|_| format!("Invalid month in partition {trimmed:?}."))?;
    if !(1..=9999).contains(&year) || !(1..=12).contains(&month) {
        return Err(format!("Month partition {trimmed:?} is out of range."));
    }
    Ok(days_from_civil(year, month, 1) * MICROS_PER_DAY)
}

fn parse_day_partition(text: &str) -> Result<i64, String> {
    let trimmed = text.trim();
    if trimmed.len() != 8 || !trimmed.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err(format!(
            "Invalid day partition {trimmed:?}; expected YYYYMMDD."
        ));
    }
    let iso = format!("{}-{}-{}", &trimmed[0..4], &trimmed[4..6], &trimmed[6..8]);
    parse_iso_date_to_day_number(&iso)
}

fn resolved_time_bounds_us(
    input: &IntradayQuoteRangeInput,
    offset_minutes: i16,
) -> Result<(Option<i64>, Option<i64>), String> {
    let shift_us = i64::from(offset_minutes)
        .checked_mul(MICROS_PER_MINUTE)
        .ok_or_else(|| "Timezone offset overflows timestamp arithmetic.".to_string())?;
    let from_us = match (input.from_us, input.from_date.as_deref()) {
        (Some(value), _) => Some(value),
        (None, Some(date)) if !date.trim().is_empty() => {
            let local_start = parse_iso_date_to_day_number(date)?
                .checked_mul(MICROS_PER_DAY)
                .ok_or_else(|| "fromDate overflows timestamp arithmetic.".to_string())?;
            Some(
                local_start
                    .checked_sub(shift_us)
                    .ok_or_else(|| "fromDate overflows timezone shift.".to_string())?,
            )
        }
        _ => None,
    };
    let to_us = match (input.to_us, input.to_date.as_deref()) {
        (Some(value), _) => Some(value),
        (None, Some(date)) if !date.trim().is_empty() => {
            let local_end_inclusive = parse_iso_date_to_day_number(date)?
                .checked_add(1)
                .and_then(|next_day| next_day.checked_mul(MICROS_PER_DAY))
                .and_then(|next_start| next_start.checked_sub(1))
                .ok_or_else(|| "toDate overflows timestamp arithmetic.".to_string())?;
            Some(
                local_end_inclusive
                    .checked_sub(shift_us)
                    .ok_or_else(|| "toDate overflows timezone shift.".to_string())?,
            )
        }
        _ => None,
    };
    if let (Some(from), Some(to)) = (from_us, to_us) {
        if from > to {
            return Err("Start of range must not be after end of range.".to_string());
        }
    }
    Ok((from_us, to_us))
}

pub(crate) fn unscale_i64(value: i64, scale: u32) -> f64 {
    if scale == 0 {
        value as f64
    } else {
        value as f64 / f64::from(scale)
    }
}

pub(crate) fn unscale_u64(value: u64, scale: u32) -> f64 {
    if scale == 0 {
        value as f64
    } else {
        value as f64 / f64::from(scale)
    }
}

fn scale_positive_price(value: f64, scale: u32, label: &str) -> Result<i64, String> {
    if !value.is_finite() || value <= 0.0 {
        return Err(format!("{label} must be a positive finite number."));
    }
    if scale == 0 {
        return Err("Price scale cannot be zero.".to_string());
    }
    let scaled = (value * f64::from(scale)).round();
    if !scaled.is_finite() || scaled < 1.0 || scaled > i64::MAX as f64 {
        return Err(format!(
            "{label} ({value}) is out of range for price scale {scale}."
        ));
    }
    let integer = scaled as i64;
    if integer <= 0 {
        return Err(format!("{label} must round to a positive price unit."));
    }
    Ok(integer)
}

fn scale_non_negative_u64(value: f64, scale: u32, label: &str) -> Result<u64, String> {
    if !value.is_finite() || value < 0.0 {
        return Err(format!("{label} must be a non-negative finite number."));
    }
    if scale == 0 {
        return Err("Size scale cannot be zero.".to_string());
    }
    let scaled = (value * f64::from(scale)).round();
    if !scaled.is_finite() || scaled < 0.0 || scaled >= 18_446_744_073_709_551_616.0 {
        return Err(format!(
            "{label} ({value}) is out of range for size scale {scale}."
        ));
    }
    Ok(scaled as u64)
}

fn validate_ohlc(open: i64, high: i64, low: i64, close: i64, label: &str) -> Result<(), String> {
    if open <= 0 || high <= 0 || low <= 0 || close <= 0 {
        return Err(format!("{label} has a non-positive price."));
    }
    if high < low || high < open || high < close || low > open || low > close {
        return Err(format!(
            "{label} has a high or low that does not hold its open and close."
        ));
    }
    Ok(())
}

fn parse_tick_side(side: Option<&str>) -> Result<u32, String> {
    match side.map(|value| value.trim().to_ascii_uppercase()) {
        None => Ok(TICK_SIDE_UNKNOWN),
        Some(ref value) if value.is_empty() || value == "UNKNOWN" => Ok(TICK_SIDE_UNKNOWN),
        Some(ref value) if value == "BUY" => Ok(TICK_SIDE_BUY),
        Some(ref value) if value == "SELL" => Ok(TICK_SIDE_SELL),
        Some(other) => Err(format!(
            "Unsupported tick side {other:?}; expected \"UNKNOWN\", \"BUY\", or \"SELL\"."
        )),
    }
}

pub(crate) fn format_tick_side(flags: u32) -> &'static str {
    match flags & TICK_SIDE_MASK {
        TICK_SIDE_BUY => "BUY",
        TICK_SIDE_SELL => "SELL",
        _ => "UNKNOWN",
    }
}

fn remove_empty_dir(path: &Path) {
    let _ = fs::remove_dir(path);
}

fn remove_file_if_present(path: &Path) -> Result<bool, String> {
    match fs::remove_file(path) {
        Ok(()) => Ok(true),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(false),
        Err(error) => Err(format!("Cannot delete {}: {error}", path.display())),
    }
}

fn build_manual_bar_flags(
    existing: Option<&BarRecord>,
    requested: Option<u32>,
) -> Result<u32, String> {
    if let Some(flags) = requested {
        if flags & !BAR_KNOWN_EDIT_FLAGS != 0 {
            return Err(format!("Invalid bar flags {flags:#010x}."));
        }
    }
    let base = match (requested, existing) {
        (Some(flags), _) => flags,
        (None, Some(record)) => record.flags,
        (None, None) => BAR_FLAG_MANUAL,
    };
    let mut flags = base | BAR_FLAG_MANUAL;
    let built = flags & BAR_FLAG_BUILT_FROM_TICKS != 0;
    let imported = flags & BAR_FLAG_IMPORTED != 0;
    if built && imported {
        return Err("Bar flags cannot combine built-from-ticks and imported.".to_string());
    }
    if !built {
        flags &= !BAR_FLAG_SPIKE_FILTERED;
    }
    Ok(flags)
}

fn bar_record_to_row(
    record: &BarRecord,
    price_scale: u32,
    size_scale: u32,
    offset_minutes: i16,
) -> Result<IntradayQuoteRow, String> {
    let (display_date, display_time) = format_timestamp_us(record.start_us, offset_minutes, false)?;
    Ok(IntradayQuoteRow {
        time_us: record.start_us,
        display_date,
        display_time,
        open: Some(unscale_i64(record.open, price_scale)),
        high: Some(unscale_i64(record.high, price_scale)),
        low: Some(unscale_i64(record.low, price_scale)),
        close: Some(unscale_i64(record.close, price_scale)),
        prev_close: None,
        price: None,
        volume: Some(unscale_u64(record.volume, size_scale)),
        size: None,
        open_interest: Some(unscale_u64(record.open_interest, size_scale)),
        trade_count: Some(record.trade_count),
        sequence: None,
        side: None,
        flags: record.flags,
        manual_flag: record.flags & BAR_FLAG_MANUAL != 0,
    })
}

fn tick_record_to_row(
    record: &TickRecord,
    price_scale: u32,
    size_scale: u32,
    offset_minutes: i16,
) -> Result<IntradayQuoteRow, String> {
    let (display_date, display_time) = format_timestamp_us(record.time_us, offset_minutes, true)?;
    Ok(IntradayQuoteRow {
        time_us: record.time_us,
        display_date,
        display_time,
        open: None,
        high: None,
        low: None,
        close: None,
        prev_close: None,
        price: Some(unscale_i64(record.price, price_scale)),
        volume: None,
        size: Some(unscale_u64(record.size, size_scale)),
        open_interest: None,
        trade_count: None,
        sequence: Some(record.sequence),
        side: Some(format_tick_side(record.flags).to_string()),
        flags: record.flags,
        manual_flag: false,
    })
}

fn daily_record_to_row(record: &DailyRecord, price_scale: u32) -> Result<IntradayQuoteRow, String> {
    let time_us = day_start_us_from_yyyymmdd(record.date)?;
    Ok(IntradayQuoteRow {
        time_us,
        display_date: format_yyyymmdd_iso(record.date),
        display_time: String::new(),
        open: Some(unscale_i64(record.open, price_scale)),
        high: Some(unscale_i64(record.high, price_scale)),
        low: Some(unscale_i64(record.low, price_scale)),
        close: Some(unscale_i64(record.close, price_scale)),
        prev_close: (record.prev_close > 0).then(|| unscale_i64(record.prev_close, price_scale)),
        price: None,
        volume: Some(record.volume as f64),
        size: None,
        open_interest: Some(record.open_interest as f64),
        trade_count: None,
        sequence: None,
        side: None,
        flags: 0,
        manual_flag: false,
    })
}

pub(crate) fn list_intraday_quotes_range_internal(
    database_folder: &Path,
    connection: &Connection,
    input: &IntradayQuoteRangeInput,
    pc_utc_offset_minutes: i16,
) -> Result<IntradayQuotePage, String> {
    let (exchange, symbol) = checked_symbol_key(&input.exchange, &input.symbol)?;
    let offset = input.offset.unwrap_or(0);
    let limit = input
        .limit
        .unwrap_or(DEFAULT_PAGE_LIMIT)
        .clamp(1, MAX_PAGE_LIMIT);
    let timezone = input.timezone.unwrap_or_default();
    let resolved_offset =
        resolve_timezone_offset(connection, &exchange, timezone, pc_utc_offset_minutes)?;
    let live_feed_reason = live_feed_block_reason(database_folder, &exchange, &symbol)?;
    let live_feed_active = live_feed_reason.is_some();

    let default_scales =
        symbol_intraday_scales(connection, &exchange, &symbol)?.unwrap_or_else(|| {
            match input.store {
                IntradayQuoteStore::Bars1s => (TICK_CSV_PRICE_SCALE, DEFAULT_SECOND_SIZE_SCALE),
                IntradayQuoteStore::BrokerDaily => (TICK_CSV_PRICE_SCALE, 1),
                _ => (INTRADAY_DEFAULT_PRICE_SCALE, 1),
            }
        });

    match input.store {
        IntradayQuoteStore::Bars1m => {
            let months = bar_file_months(database_folder, &exchange, &symbol)?;
            let mut available_partitions: Vec<String> = months
                .iter()
                .rev()
                .map(|&month_start_us| bar_partition_name(month_start_us))
                .collect::<Result<Vec<_>, _>>()?;
            let (from_us, to_us) = resolved_time_bounds_us(input, resolved_offset)?;
            let (target_months, active_partition): (Vec<i64>, Option<String>) =
                if let Some(part) = input.partition.as_deref().filter(|s| !s.trim().is_empty()) {
                    let month_start = parse_month_partition(part)?;
                    (vec![month_start], Some(part.trim().to_string()))
                } else if from_us.is_none() && to_us.is_none() {
                    match months.iter().next_back().copied() {
                        Some(latest) => (vec![latest], Some(bar_partition_name(latest)?)),
                        None => (Vec::new(), None),
                    }
                } else {
                    let selected: Vec<i64> = months
                        .iter()
                        .copied()
                        .filter(|&month_start_us| {
                            let Ok((start, end)) = bar_partition_bounds_us(month_start_us) else {
                                return false;
                            };
                            from_us.is_none_or(|f| end > f) && to_us.is_none_or(|t| start <= t)
                        })
                        .collect();
                    (selected, None)
                };

            let mut all_records = Vec::new();
            let mut price_scale = default_scales.0;
            let mut size_scale = default_scales.1;
            for month_start_us in target_months {
                let path = bar_partition_path(database_folder, &exchange, &symbol, month_start_us)?;
                if let Some((header, records)) = read_bar_partition(&path)? {
                    price_scale = header.spec.price_scale;
                    size_scale = header.spec.size_scale;
                    for record in records {
                        if from_us.is_none_or(|f| record.start_us >= f)
                            && to_us.is_none_or(|t| record.start_us <= t)
                        {
                            all_records.push(record);
                        }
                    }
                }
            }
            all_records.sort_by(|left, right| right.start_us.cmp(&left.start_us));
            let total_count = all_records.len();
            let page_rows: Vec<IntradayQuoteRow> = all_records
                .into_iter()
                .skip(offset)
                .take(limit)
                .map(|record| bar_record_to_row(&record, price_scale, size_scale, resolved_offset))
                .collect::<Result<Vec<_>, _>>()?;
            available_partitions.shrink_to_fit();
            Ok(IntradayQuotePage {
                rows: page_rows,
                total_count,
                offset,
                limit,
                price_scale,
                size_scale,
                available_partitions,
                active_partition,
                resolved_utc_offset_minutes: resolved_offset,
                live_feed_active,
                live_feed_reason,
                broker_owner_name: None,
            })
        }
        IntradayQuoteStore::Bars1s => {
            let days = second_file_days(database_folder, &exchange, &symbol)?;
            let available_partitions: Vec<String> = days
                .iter()
                .rev()
                .map(|&day| tick_partition_names(day).map(|(_, name)| name))
                .collect::<Result<Vec<_>, _>>()?;
            let (from_us, to_us) = resolved_time_bounds_us(input, resolved_offset)?;
            let (target_days, active_partition): (Vec<i64>, Option<String>) =
                if let Some(part) = input.partition.as_deref().filter(|s| !s.trim().is_empty()) {
                    let day = parse_day_partition(part)?;
                    (vec![day], Some(part.trim().to_string()))
                } else if from_us.is_none() && to_us.is_none() {
                    match days.iter().next_back().copied() {
                        Some(latest) => (vec![latest], Some(tick_partition_names(latest)?.1)),
                        None => (Vec::new(), None),
                    }
                } else {
                    let selected: Vec<i64> = days
                        .iter()
                        .copied()
                        .filter(|&day| {
                            let start = day * MICROS_PER_DAY;
                            let end = (day + 1) * MICROS_PER_DAY;
                            from_us.is_none_or(|f| end > f) && to_us.is_none_or(|t| start <= t)
                        })
                        .collect();
                    (selected, None)
                };

            let mut all_records = Vec::new();
            let mut price_scale = default_scales.0;
            let mut size_scale = default_scales.1;
            for day_number in target_days {
                let path = second_partition_path(database_folder, &exchange, &symbol, day_number)?;
                if let Some((header, records)) = read_second_partition(&path)? {
                    price_scale = header.spec.price_scale;
                    size_scale = header.spec.size_scale;
                    for record in records {
                        if from_us.is_none_or(|f| record.start_us >= f)
                            && to_us.is_none_or(|t| record.start_us <= t)
                        {
                            all_records.push(record);
                        }
                    }
                }
            }
            all_records.sort_by(|left, right| right.start_us.cmp(&left.start_us));
            let total_count = all_records.len();
            let page_rows: Vec<IntradayQuoteRow> = all_records
                .into_iter()
                .skip(offset)
                .take(limit)
                .map(|record| bar_record_to_row(&record, price_scale, size_scale, resolved_offset))
                .collect::<Result<Vec<_>, _>>()?;
            Ok(IntradayQuotePage {
                rows: page_rows,
                total_count,
                offset,
                limit,
                price_scale,
                size_scale,
                available_partitions,
                active_partition,
                resolved_utc_offset_minutes: resolved_offset,
                live_feed_active,
                live_feed_reason,
                broker_owner_name: None,
            })
        }
        IntradayQuoteStore::Ticks => {
            let days = tick_file_days(database_folder, &exchange, &symbol)?;
            let available_partitions: Vec<String> = days
                .iter()
                .rev()
                .map(|&day| tick_partition_names(day).map(|(_, name)| name))
                .collect::<Result<Vec<_>, _>>()?;
            let (from_us, to_us) = resolved_time_bounds_us(input, resolved_offset)?;
            let (target_days, active_partition): (Vec<i64>, Option<String>) =
                if let Some(part) = input.partition.as_deref().filter(|s| !s.trim().is_empty()) {
                    let day = parse_day_partition(part)?;
                    (vec![day], Some(part.trim().to_string()))
                } else if from_us.is_none() && to_us.is_none() {
                    match days.iter().next_back().copied() {
                        Some(latest) => (vec![latest], Some(tick_partition_names(latest)?.1)),
                        None => (Vec::new(), None),
                    }
                } else {
                    let selected: Vec<i64> = days
                        .iter()
                        .copied()
                        .filter(|&day| {
                            let start = day * MICROS_PER_DAY;
                            let end = (day + 1) * MICROS_PER_DAY;
                            from_us.is_none_or(|f| end > f) && to_us.is_none_or(|t| start <= t)
                        })
                        .collect();
                    (selected, None)
                };

            let mut all_records = Vec::new();
            let mut price_scale = default_scales.0;
            let mut size_scale = default_scales.1;
            for day_number in target_days {
                let path = tick_partition_path(database_folder, &exchange, &symbol, day_number)?;
                if let Some((header, records)) = read_tick_partition(&path)? {
                    price_scale = header.spec.price_scale;
                    size_scale = header.spec.size_scale;
                    for record in records {
                        if from_us.is_none_or(|f| record.time_us >= f)
                            && to_us.is_none_or(|t| record.time_us <= t)
                        {
                            all_records.push(record);
                        }
                    }
                }
            }
            all_records.sort_by(|left, right| {
                right
                    .time_us
                    .cmp(&left.time_us)
                    .then_with(|| right.sequence.cmp(&left.sequence))
            });
            let total_count = all_records.len();
            let page_rows: Vec<IntradayQuoteRow> = all_records
                .into_iter()
                .skip(offset)
                .take(limit)
                .map(|record| tick_record_to_row(&record, price_scale, size_scale, resolved_offset))
                .collect::<Result<Vec<_>, _>>()?;
            Ok(IntradayQuotePage {
                rows: page_rows,
                total_count,
                offset,
                limit,
                price_scale,
                size_scale,
                available_partitions,
                active_partition,
                resolved_utc_offset_minutes: resolved_offset,
                live_feed_active,
                live_feed_reason,
                broker_owner_name: None,
            })
        }
        IntradayQuoteStore::BrokerDaily => {
            let from_ymd = input
                .from_date
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .map(parse_iso_date_to_yyyymmdd)
                .transpose()?;
            let to_ymd = input
                .to_date
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .map(parse_iso_date_to_yyyymmdd)
                .transpose()?;
            if let (Some(from), Some(to)) = (from_ymd, to_ymd) {
                if from > to {
                    return Err("Start date must not be after end date.".to_string());
                }
            }
            let Some((owner, price_scale, records)) =
                read_broker_days_for_editor(database_folder, connection, &exchange, &symbol)?
            else {
                return Ok(IntradayQuotePage {
                    rows: Vec::new(),
                    total_count: 0,
                    offset,
                    limit,
                    price_scale: default_scales.0,
                    size_scale: 1,
                    available_partitions: Vec::new(),
                    active_partition: None,
                    resolved_utc_offset_minutes: resolved_offset,
                    live_feed_active,
                    live_feed_reason,
                    broker_owner_name: None,
                });
            };
            let mut filtered: Vec<DailyRecord> = records
                .into_iter()
                .filter(|record| {
                    from_ymd.is_none_or(|f| record.date >= f)
                        && to_ymd.is_none_or(|t| record.date <= t)
                })
                .collect();
            filtered.sort_by(|left, right| right.date.cmp(&left.date));
            let total_count = filtered.len();
            let page_rows: Vec<IntradayQuoteRow> = filtered
                .into_iter()
                .skip(offset)
                .take(limit)
                .map(|record| daily_record_to_row(&record, price_scale))
                .collect::<Result<Vec<_>, _>>()?;
            Ok(IntradayQuotePage {
                rows: page_rows,
                total_count,
                offset,
                limit,
                price_scale,
                size_scale: 1,
                available_partitions: Vec::new(),
                active_partition: None,
                resolved_utc_offset_minutes: resolved_offset,
                live_feed_active,
                live_feed_reason,
                broker_owner_name: owner.map(|owner| owner.name),
            })
        }
    }
}

fn bar_upsert_to_record(
    row: &IntradayQuoteUpsertRow,
    existing: Option<&BarRecord>,
    price_scale: u32,
    size_scale: u32,
    unit_micros: i64,
    unit_label: &str,
) -> Result<BarRecord, String> {
    if row.time_us.rem_euclid(unit_micros) != 0 {
        return Err(format!(
            "Bar timestamp {} does not start on a whole {unit_label}.",
            row.time_us
        ));
    }
    let open = scale_positive_price(
        row.open
            .ok_or_else(|| "Bar open is required.".to_string())?,
        price_scale,
        "open",
    )?;
    let high = scale_positive_price(
        row.high
            .ok_or_else(|| "Bar high is required.".to_string())?,
        price_scale,
        "high",
    )?;
    let low = scale_positive_price(
        row.low.ok_or_else(|| "Bar low is required.".to_string())?,
        price_scale,
        "low",
    )?;
    let close = scale_positive_price(
        row.close
            .ok_or_else(|| "Bar close is required.".to_string())?,
        price_scale,
        "close",
    )?;
    validate_ohlc(open, high, low, close, &format!("Bar at {}", row.time_us))?;
    let volume = match row.volume {
        Some(value) => scale_non_negative_u64(value, size_scale, "volume")?,
        None => existing.map_or(0, |record| record.volume),
    };
    let open_interest = match row.open_interest {
        Some(value) => scale_non_negative_u64(value, size_scale, "openInterest")?,
        None => existing.map_or(0, |record| record.open_interest),
    };
    let trade_count = row
        .trade_count
        .unwrap_or_else(|| existing.map_or(0, |record| record.trade_count));
    let flags = build_manual_bar_flags(existing, row.flags)?;
    Ok(BarRecord {
        start_us: row.time_us,
        open,
        high,
        low,
        close,
        volume,
        open_interest,
        trade_count,
        flags,
    })
}

fn daily_record_date_from_upsert(row: &IntradayQuoteUpsertRow) -> Result<u32, String> {
    if let Some(date) = row.date.as_deref().filter(|text| !text.trim().is_empty()) {
        parse_iso_date_to_yyyymmdd(date)
    } else {
        let day_number = row.time_us.div_euclid(MICROS_PER_DAY);
        let (year, month, day) = civil_from_days(day_number);
        if !(1..=9999).contains(&year) {
            return Err(format!(
                "Broker daily timestamp {} is out of range.",
                row.time_us
            ));
        }
        Ok((year as u32) * 10_000 + (month as u32) * 100 + (day as u32))
    }
}

fn daily_record_date_from_delete(key: &IntradayQuoteDeleteKey) -> Result<u32, String> {
    if let Some(date) = key.date.as_deref().filter(|text| !text.trim().is_empty()) {
        parse_iso_date_to_yyyymmdd(date)
    } else {
        let day_number = key.time_us.div_euclid(MICROS_PER_DAY);
        let (year, month, day) = civil_from_days(day_number);
        if !(1..=9999).contains(&year) {
            return Err(format!(
                "Broker daily timestamp {} is out of range.",
                key.time_us
            ));
        }
        Ok((year as u32) * 10_000 + (month as u32) * 100 + (day as u32))
    }
}

pub(crate) fn batch_mutate_intraday_quotes_internal(
    database_folder: &Path,
    connection: &Connection,
    input: &BatchIntradayQuoteMutationRequest,
    pc_utc_offset_minutes: i16,
) -> Result<BatchIntradayQuoteMutationResult, String> {
    let (exchange, symbol) = checked_symbol_key(&input.exchange, &input.symbol)?;
    // Combined live-feed safety guard BEFORE acquiring `with_refresh_lock`.
    ensure_no_active_live_feed(database_folder, &exchange, &symbol)?;
    if input.upserts.is_empty() && input.deletes.is_empty() {
        return Ok(BatchIntradayQuoteMutationResult::default());
    }

    with_refresh_lock(database_folder, connection, |store| {
        // Re-check inside lock to close the race between guard and lock acquisition.
        ensure_no_active_live_feed(database_folder, &exchange, &symbol)?;
        let clock = stored_daily_bar_clock(connection, &exchange, pc_utc_offset_minutes)?;
        let mut result = BatchIntradayQuoteMutationResult::default();
        let symbol_scales = symbol_intraday_scales(connection, &exchange, &symbol)?;

        match input.store {
            IntradayQuoteStore::Bars1m => {
                let mut touched_months: BTreeSet<i64> = BTreeSet::new();
                let mut deletes_by_month: BTreeMap<i64, Vec<i64>> = BTreeMap::new();
                let mut upserts_by_month: BTreeMap<i64, Vec<&IntradayQuoteUpsertRow>> =
                    BTreeMap::new();

                for key in &input.deletes {
                    let month_start = bar_month_start_us(key.time_us)?;
                    touched_months.insert(month_start);
                    deletes_by_month
                        .entry(month_start)
                        .or_default()
                        .push(key.time_us);
                }
                for row in &input.upserts {
                    let month_start = bar_month_start_us(row.time_us)?;
                    touched_months.insert(month_start);
                    upserts_by_month.entry(month_start).or_default().push(row);
                }

                for month_start_us in touched_months {
                    let partition = bar_partition_name(month_start_us)?;
                    let path =
                        bar_partition_path(database_folder, &exchange, &symbol, month_start_us)?;
                    let existing = read_bar_partition(&path)?;
                    let existing_state = read_sourced_partition_state(
                        connection,
                        &exchange,
                        &symbol,
                        PARTITION_STORE_BARS,
                        &partition,
                    )?;
                    let (price_scale, size_scale) = existing
                        .as_ref()
                        .map(|(header, _)| (header.spec.price_scale, header.spec.size_scale))
                        .or(symbol_scales)
                        .unwrap_or((INTRADAY_DEFAULT_PRICE_SCALE, 1));
                    let mut bars: BTreeMap<i64, BarRecord> = existing
                        .map(|(_, records)| {
                            records
                                .into_iter()
                                .map(|record| (record.start_us, record))
                                .collect()
                        })
                        .unwrap_or_default();

                    if let Some(deletes) = deletes_by_month.get(&month_start_us) {
                        for &time_us in deletes {
                            if bars.remove(&time_us).is_some() {
                                result.deleted_count += 1;
                            }
                        }
                    }
                    if let Some(upserts) = upserts_by_month.get(&month_start_us) {
                        for row in upserts {
                            let existing_bar = bars.get(&row.time_us).copied();
                            let record = bar_upsert_to_record(
                                row,
                                existing_bar.as_ref(),
                                price_scale,
                                size_scale,
                                MICROS_PER_MINUTE,
                                "minute",
                            )?;
                            bars.insert(record.start_us, record);
                            result.upserted_count += 1;
                        }
                    }

                    if bars.is_empty() {
                        if remove_file_if_present(&path)? {
                            result.partitions_removed += 1;
                        }
                        delete_partition_state(
                            connection,
                            &exchange,
                            &symbol,
                            PARTITION_STORE_BARS,
                            &partition,
                        )?;
                        let symbol_dir = bar_symbol_directory(database_folder, &exchange, &symbol)?;
                        remove_empty_dir(&symbol_dir);
                        let bars_root = database_folder
                            .join(INTRADAY_ROOT_DIR)
                            .join(INTRADAY_BARS_DIR);
                        remove_empty_dir(&bars_root.join(&exchange));
                        remove_empty_dir(&bars_root);
                    } else {
                        let (start_us, end_us) = bar_partition_bounds_us(month_start_us)?;
                        let records: Vec<BarRecord> = bars.into_values().collect();
                        let spec = IntradayPartitionSpec {
                            symbol: symbol.clone(),
                            exchange: exchange.clone(),
                            price_scale,
                            size_scale,
                            partition_start_us: start_us,
                            partition_end_us: end_us,
                        };
                        let bytes = encode_bar_partition(&spec, &records)?;
                        let (header, _) = decode_bar_partition(&bytes)?;
                        let staged_file = store.staged_file("ibr")?;
                        write_synced_file(&staged_file, &bytes)?;
                        let directory = bar_symbol_directory(database_folder, &exchange, &symbol)?;
                        fs::create_dir_all(&directory).map_err(|error| {
                            format!("Cannot create {}: {error}", directory.display())
                        })?;
                        replace_file(&staged_file, &path)?;
                        let state = bar_partition_state(&header, &records)?;
                        let (source_fingerprint, spike_filter) = existing_state
                            .map(|prior| (prior.source_fingerprint, prior.spike_filter))
                            .unwrap_or((None, None));
                        upsert_sourced_partition_state(
                            connection,
                            &SourcedPartitionState {
                                state,
                                source_fingerprint,
                                spike_filter,
                            },
                        )?;
                        result.partitions_written += 1;
                    }
                }

                let mut refresh_report = BarRefreshReport::default();
                store.refresh_daily(&exchange, &symbol, &clock, &mut refresh_report)?;
                result.daily_built_refreshed =
                    refresh_report.daily_files_built > 0 || refresh_report.daily_files_removed > 0;
            }
            IntradayQuoteStore::Bars1s => {
                let mut touched_days: BTreeSet<i64> = BTreeSet::new();
                let mut deletes_by_day: BTreeMap<i64, Vec<i64>> = BTreeMap::new();
                let mut upserts_by_day: BTreeMap<i64, Vec<&IntradayQuoteUpsertRow>> =
                    BTreeMap::new();

                for key in &input.deletes {
                    let day_number = tick_day_number(key.time_us);
                    touched_days.insert(day_number);
                    deletes_by_day
                        .entry(day_number)
                        .or_default()
                        .push(key.time_us);
                }
                for row in &input.upserts {
                    let day_number = tick_day_number(row.time_us);
                    touched_days.insert(day_number);
                    upserts_by_day.entry(day_number).or_default().push(row);
                }

                for day_number in touched_days {
                    let path =
                        second_partition_path(database_folder, &exchange, &symbol, day_number)?;
                    let existing = read_second_partition(&path)?;
                    let (price_scale, size_scale) = existing
                        .as_ref()
                        .map(|(header, _)| (header.spec.price_scale, header.spec.size_scale))
                        .or(symbol_scales)
                        .unwrap_or((TICK_CSV_PRICE_SCALE, DEFAULT_SECOND_SIZE_SCALE));
                    let mut bars: BTreeMap<i64, BarRecord> = existing
                        .map(|(_, records)| {
                            records
                                .into_iter()
                                .map(|record| (record.start_us, record))
                                .collect()
                        })
                        .unwrap_or_default();

                    if let Some(deletes) = deletes_by_day.get(&day_number) {
                        for &time_us in deletes {
                            if bars.remove(&time_us).is_some() {
                                result.deleted_count += 1;
                            }
                        }
                    }
                    if let Some(upserts) = upserts_by_day.get(&day_number) {
                        for row in upserts {
                            let existing_bar = bars.get(&row.time_us).copied();
                            let record = bar_upsert_to_record(
                                row,
                                existing_bar.as_ref(),
                                price_scale,
                                size_scale,
                                MICROS_PER_SECOND,
                                "second",
                            )?;
                            bars.insert(record.start_us, record);
                            result.upserted_count += 1;
                        }
                    }

                    let records: Vec<BarRecord> = bars.into_values().collect();
                    let removed = write_second_partition_locked(
                        store,
                        connection,
                        database_folder,
                        &exchange,
                        &symbol,
                        day_number,
                        price_scale,
                        size_scale,
                        &records,
                    )?;
                    if removed {
                        result.partitions_removed += 1;
                    } else {
                        result.partitions_written += 1;
                    }
                }
            }
            IntradayQuoteStore::Ticks => {
                let mut touched_days: BTreeSet<i64> = BTreeSet::new();
                let mut deletes_by_day: BTreeMap<i64, Vec<&IntradayQuoteDeleteKey>> =
                    BTreeMap::new();
                let mut upserts_by_day: BTreeMap<i64, Vec<&IntradayQuoteUpsertRow>> =
                    BTreeMap::new();

                for key in &input.deletes {
                    let day_number = tick_day_number(key.time_us);
                    touched_days.insert(day_number);
                    deletes_by_day.entry(day_number).or_default().push(key);
                }
                for row in &input.upserts {
                    let day_number = tick_day_number(row.time_us);
                    touched_days.insert(day_number);
                    upserts_by_day.entry(day_number).or_default().push(row);
                }

                let mut touched_months: BTreeSet<i64> = BTreeSet::new();
                for day_number in touched_days {
                    touched_months.insert(bar_month_start_us(day_number * MICROS_PER_DAY)?);
                    let path =
                        tick_partition_path(database_folder, &exchange, &symbol, day_number)?;
                    let (_, partition) = tick_partition_names(day_number)?;
                    let existing = read_tick_partition(&path)?;
                    let (price_scale, size_scale) = existing
                        .as_ref()
                        .map(|(header, _)| (header.spec.price_scale, header.spec.size_scale))
                        .or(symbol_scales)
                        .unwrap_or((INTRADAY_DEFAULT_PRICE_SCALE, 1));

                    struct EditableTick {
                        original_key: Option<(i64, u32)>,
                        order: usize,
                        record: TickRecord,
                    }
                    let mut ticks: Vec<EditableTick> = existing
                        .map(|(_, records)| {
                            records
                                .into_iter()
                                .enumerate()
                                .map(|(order, record)| EditableTick {
                                    original_key: Some((record.time_us, record.sequence)),
                                    order,
                                    record,
                                })
                                .collect()
                        })
                        .unwrap_or_default();
                    let mut next_order = ticks.len();

                    if let Some(deletes) = deletes_by_day.get(&day_number) {
                        for key in deletes {
                            let before = ticks.len();
                            match key.sequence {
                                Some(seq) => ticks
                                    .retain(|item| item.original_key != Some((key.time_us, seq))),
                                None => ticks.retain(|item| item.record.time_us != key.time_us),
                            }
                            result.deleted_count += before - ticks.len();
                        }
                    }
                    if let Some(upserts) = upserts_by_day.get(&day_number) {
                        for row in upserts {
                            let price = scale_positive_price(
                                row.price
                                    .ok_or_else(|| "Tick price is required.".to_string())?,
                                price_scale,
                                "price",
                            )?;
                            let size = scale_non_negative_u64(
                                row.size
                                    .ok_or_else(|| "Tick size is required.".to_string())?,
                                size_scale,
                                "size",
                            )?;
                            let flags = parse_tick_side(row.side.as_deref())?;
                            let new_record = TickRecord {
                                time_us: row.time_us,
                                price,
                                size,
                                flags,
                                sequence: 0,
                            };
                            let replaced = row.sequence.and_then(|seq| {
                                ticks
                                    .iter_mut()
                                    .find(|item| item.original_key == Some((row.time_us, seq)))
                            });
                            if let Some(slot) = replaced {
                                slot.record = new_record;
                            } else {
                                ticks.push(EditableTick {
                                    original_key: None,
                                    order: next_order,
                                    record: new_record,
                                });
                                next_order += 1;
                            }
                            result.upserted_count += 1;
                        }
                    }

                    ticks.sort_by(|left, right| {
                        left.record
                            .time_us
                            .cmp(&right.record.time_us)
                            .then_with(|| left.order.cmp(&right.order))
                    });
                    let mut final_records: Vec<TickRecord> = Vec::with_capacity(ticks.len());
                    let mut last_time: Option<i64> = None;
                    let mut next_seq: u32 = 0;
                    for mut item in ticks {
                        if last_time == Some(item.record.time_us) {
                            next_seq = next_seq.checked_add(1).ok_or_else(|| {
                                "Tick sequence overflow at shared timestamp.".to_string()
                            })?;
                        } else {
                            last_time = Some(item.record.time_us);
                            next_seq = 0;
                        }
                        item.record.sequence = next_seq;
                        final_records.push(item.record);
                    }

                    if final_records.is_empty() {
                        if remove_file_if_present(&path)? {
                            result.partitions_removed += 1;
                        }
                        delete_partition_state(
                            connection,
                            &exchange,
                            &symbol,
                            PARTITION_STORE_TICKS,
                            &partition,
                        )?;
                        remove_empty_dir(&tick_partition_directory(
                            database_folder,
                            &exchange,
                            &symbol,
                            day_number,
                        )?);
                        remove_empty_dir(&storage_paths::directory(
                            database_folder,
                            &[INTRADAY_ROOT_DIR, INTRADAY_TICKS_DIR, &exchange, &symbol],
                        )?);
                        remove_empty_dir(&storage_paths::directory(
                            database_folder,
                            &[INTRADAY_ROOT_DIR, INTRADAY_TICKS_DIR, &exchange],
                        )?);
                        remove_empty_dir(&storage_paths::directory(
                            database_folder,
                            &[INTRADAY_ROOT_DIR, INTRADAY_TICKS_DIR],
                        )?);
                    } else {
                        let (start_us, end_us) =
                            tick_partition_bounds_us(day_number * MICROS_PER_DAY)?;
                        let spec = IntradayPartitionSpec {
                            symbol: symbol.clone(),
                            exchange: exchange.clone(),
                            price_scale,
                            size_scale,
                            partition_start_us: start_us,
                            partition_end_us: end_us,
                        };
                        let bytes = encode_tick_partition(&spec, &final_records)?;
                        let (header, _) = decode_tick_partition(&bytes)?;
                        let staged_file = store.staged_file("tkt")?;
                        write_synced_file(&staged_file, &bytes)?;
                        let directory = tick_partition_directory(
                            database_folder,
                            &exchange,
                            &symbol,
                            day_number,
                        )?;
                        fs::create_dir_all(&directory).map_err(|error| {
                            format!("Cannot create {}: {error}", directory.display())
                        })?;
                        replace_file(&staged_file, &path)?;
                        upsert_partition_state(
                            connection,
                            &PartitionState::of_ticks(&header, &final_records)?,
                        )?;
                        result.partitions_written += 1;
                    }
                }

                let mut refresh_report = BarRefreshReport::default();
                refresh_symbol_months_locked(
                    store,
                    &exchange,
                    &symbol,
                    Some(&touched_months),
                    input.overwrite_manual_bars,
                    &clock,
                    None,
                    &mut refresh_report,
                )?;
                result.bars_1m_rebuilt =
                    (refresh_report.bar_files_written + refresh_report.bar_files_removed) as usize;
                result.daily_built_refreshed =
                    refresh_report.daily_files_built > 0 || refresh_report.daily_files_removed > 0;
            }
            IntradayQuoteStore::BrokerDaily => {
                let existing =
                    read_broker_days_for_editor(database_folder, connection, &exchange, &symbol)?;
                let (price_scale, mut by_date): (u32, BTreeMap<u32, DailyRecord>) = match existing {
                    Some((_, scale, records)) => (
                        scale,
                        records
                            .into_iter()
                            .map(|record| (record.date, record))
                            .collect(),
                    ),
                    None => (
                        symbol_scales
                            .map(|(price_scale, _)| price_scale)
                            .unwrap_or(TICK_CSV_PRICE_SCALE),
                        BTreeMap::new(),
                    ),
                };

                for key in &input.deletes {
                    let date = daily_record_date_from_delete(key)?;
                    if by_date.remove(&date).is_some() {
                        result.deleted_count += 1;
                    }
                }
                for row in &input.upserts {
                    let date = daily_record_date_from_upsert(row)?;
                    let prior = by_date.get(&date).copied();
                    let open = scale_positive_price(
                        row.open
                            .ok_or_else(|| "Daily open is required.".to_string())?,
                        price_scale,
                        "open",
                    )?;
                    let high = scale_positive_price(
                        row.high
                            .ok_or_else(|| "Daily high is required.".to_string())?,
                        price_scale,
                        "high",
                    )?;
                    let low = scale_positive_price(
                        row.low
                            .ok_or_else(|| "Daily low is required.".to_string())?,
                        price_scale,
                        "low",
                    )?;
                    let close = scale_positive_price(
                        row.close
                            .ok_or_else(|| "Daily close is required.".to_string())?,
                        price_scale,
                        "close",
                    )?;
                    validate_ohlc(
                        open,
                        high,
                        low,
                        close,
                        &format!("Broker daily bar {}", format_yyyymmdd_iso(date)),
                    )?;
                    let volume = match row.volume {
                        Some(value) => scale_non_negative_u64(value, 1, "volume")?,
                        None => prior.map_or(0, |record| record.volume),
                    };
                    let open_interest = match row.open_interest {
                        Some(value) => scale_non_negative_u64(value, 1, "openInterest")?,
                        None => prior.map_or(0, |record| record.open_interest),
                    };
                    by_date.insert(
                        date,
                        DailyRecord {
                            date,
                            open,
                            high,
                            low,
                            close,
                            prev_close: 0,
                            volume,
                            open_interest,
                        },
                    );
                    result.upserted_count += 1;
                }

                let mut records: Vec<DailyRecord> = by_date.into_values().collect();
                let mut prev_close = 0_i64;
                for record in &mut records {
                    record.prev_close = prev_close;
                    prev_close = record.close;
                }
                let was_empty = records.is_empty();
                let refresh_report = save_broker_days_locked(
                    store,
                    database_folder,
                    connection,
                    (&exchange, &symbol),
                    &records,
                    price_scale,
                    &clock,
                )?;
                if was_empty {
                    if result.deleted_count > 0 {
                        result.partitions_removed = 1;
                    }
                } else {
                    result.partitions_written = 1;
                }
                result.daily_built_refreshed =
                    refresh_report.daily_files_built > 0 || refresh_report.daily_files_removed > 0;
            }
        }

        Ok(result)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::broker_daily::{
        broker_daily_path, broker_days_owner, note_asked, read_broker_days, BrokerBars, DaysOwner,
        MANUAL_EDITOR_BROKER_ID,
    };
    use crate::database::broker_seconds::PARTITION_STORE_SECONDS;
    use crate::database::intraday_daily_build::daily_built_path;
    use crate::database::intraday_store::read_partition_state;
    use crate::database::live_tick_join::tests::{database, feed, OCT_1};
    use crate::database::live_tick_log::{live_log_directory, LiveLogWriter};
    use crate::database::price_store_operation_lock::test_price_store_scope;
    use eod_broker_host::AskedPeriod;

    const EXCH: &str = "NSE";
    const SYM: &str = "TCS";

    #[test]
    fn quote_timezone_serde_and_offset_formatting() {
        assert_eq!(
            serde_json::to_string(&QuoteTimezone::Market).unwrap(),
            r#""MARKET""#
        );
        assert_eq!(
            serde_json::to_string(&QuoteTimezone::Utc).unwrap(),
            r#""UTC""#
        );
        assert_eq!(
            serde_json::to_string(&QuoteTimezone::Local).unwrap(),
            r#""LOCAL""#
        );
        assert_eq!(
            serde_json::to_string(&QuoteTimezone::Offset {
                offset_minutes: 330
            })
            .unwrap(),
            r#"{"offsetMinutes":330}"#
        );
        let parsed: QuoteTimezone = serde_json::from_str(r#"{"offsetMinutes":330}"#).unwrap();
        assert_eq!(
            parsed,
            QuoteTimezone::Offset {
                offset_minutes: 330
            }
        );
        assert!(serde_json::from_str::<QuoteTimezone>(r#""Asia/Kolkata""#).is_err());
        assert!(serde_json::from_str::<QuoteTimezone>(r#"{"offsetMinutes":320}"#).is_err());
        assert!(serde_json::from_str::<QuoteTimezone>(r#"{"offsetMinutes":900}"#).is_err());

        let (date, time) = format_timestamp_us(OCT_1 + 123_456, 330, true).unwrap();
        assert_eq!(date, "2026-10-01");
        assert_eq!(time, "05:30:00.123456");
    }

    #[test]
    fn bars_1m_edit_sets_manual_flag_and_survives_tick_rebuild() {
        let _lock = test_price_store_scope();
        let db = database();
        let first_min = OCT_1 + 60 * MICROS_PER_MINUTE;

        // Seed two ticks in first_min, which builds a 1-minute bar at 100..102.
        batch_mutate_intraday_quotes_internal(
            db.root(),
            &db.connection,
            &BatchIntradayQuoteMutationRequest {
                exchange: EXCH.to_string(),
                symbol: SYM.to_string(),
                store: IntradayQuoteStore::Ticks,
                upserts: vec![
                    IntradayQuoteUpsertRow {
                        time_us: first_min,
                        date: None,
                        open: None,
                        high: None,
                        low: None,
                        close: None,
                        price: Some(100.0),
                        volume: None,
                        size: Some(10.0),
                        open_interest: None,
                        trade_count: None,
                        sequence: None,
                        side: Some("BUY".to_string()),
                        flags: None,
                    },
                    IntradayQuoteUpsertRow {
                        time_us: first_min + 5 * MICROS_PER_SECOND,
                        date: None,
                        open: None,
                        high: None,
                        low: None,
                        close: None,
                        price: Some(102.0),
                        volume: None,
                        size: Some(5.0),
                        open_interest: None,
                        trade_count: None,
                        sequence: None,
                        side: Some("SELL".to_string()),
                        flags: None,
                    },
                ],
                deletes: Vec::new(),
                overwrite_manual_bars: false,
            },
            0,
        )
        .unwrap();

        // Manually override the 1-minute bar close to 150.0.
        batch_mutate_intraday_quotes_internal(
            db.root(),
            &db.connection,
            &BatchIntradayQuoteMutationRequest {
                exchange: EXCH.to_string(),
                symbol: SYM.to_string(),
                store: IntradayQuoteStore::Bars1m,
                upserts: vec![IntradayQuoteUpsertRow {
                    time_us: first_min,
                    date: None,
                    open: Some(100.0),
                    high: Some(155.0),
                    low: Some(99.0),
                    close: Some(150.0),
                    price: None,
                    volume: Some(25.0),
                    size: None,
                    open_interest: Some(0.0),
                    trade_count: Some(2),
                    sequence: None,
                    side: None,
                    flags: None,
                }],
                deletes: Vec::new(),
                overwrite_manual_bars: false,
            },
            0,
        )
        .unwrap();

        let page = list_intraday_quotes_range_internal(
            db.root(),
            &db.connection,
            &IntradayQuoteRangeInput {
                exchange: EXCH.to_string(),
                symbol: SYM.to_string(),
                store: IntradayQuoteStore::Bars1m,
                partition: None,
                from_us: None,
                to_us: None,
                from_date: None,
                to_date: None,
                timezone: Some(QuoteTimezone::Utc),
                offset: None,
                limit: None,
            },
            0,
        )
        .unwrap();
        assert_eq!(page.rows.len(), 1);
        assert!(page.rows[0].manual_flag);
        assert_eq!(page.rows[0].flags & BAR_FLAG_MANUAL, BAR_FLAG_MANUAL);
        assert_eq!(page.rows[0].close, Some(150.0));

        // Add another tick in the same minute with overwrite_manual_bars=false -> manual bar preserved.
        batch_mutate_intraday_quotes_internal(
            db.root(),
            &db.connection,
            &BatchIntradayQuoteMutationRequest {
                exchange: EXCH.to_string(),
                symbol: SYM.to_string(),
                store: IntradayQuoteStore::Ticks,
                upserts: vec![IntradayQuoteUpsertRow {
                    time_us: first_min + 10 * MICROS_PER_SECOND,
                    date: None,
                    open: None,
                    high: None,
                    low: None,
                    close: None,
                    price: Some(104.0),
                    volume: None,
                    size: Some(8.0),
                    open_interest: None,
                    trade_count: None,
                    sequence: None,
                    side: Some("BUY".to_string()),
                    flags: None,
                }],
                deletes: Vec::new(),
                overwrite_manual_bars: false,
            },
            0,
        )
        .unwrap();

        let after_preserve = list_intraday_quotes_range_internal(
            db.root(),
            &db.connection,
            &IntradayQuoteRangeInput {
                exchange: EXCH.to_string(),
                symbol: SYM.to_string(),
                store: IntradayQuoteStore::Bars1m,
                partition: None,
                from_us: None,
                to_us: None,
                from_date: None,
                to_date: None,
                timezone: Some(QuoteTimezone::Utc),
                offset: None,
                limit: None,
            },
            0,
        )
        .unwrap();
        assert!(after_preserve.rows[0].manual_flag);
        assert_eq!(after_preserve.rows[0].close, Some(150.0));

        // Edit tick with overwrite_manual_bars=true -> tick-built bar replaces manual bar.
        batch_mutate_intraday_quotes_internal(
            db.root(),
            &db.connection,
            &BatchIntradayQuoteMutationRequest {
                exchange: EXCH.to_string(),
                symbol: SYM.to_string(),
                store: IntradayQuoteStore::Ticks,
                upserts: vec![IntradayQuoteUpsertRow {
                    time_us: first_min + 10 * MICROS_PER_SECOND,
                    date: None,
                    open: None,
                    high: None,
                    low: None,
                    close: None,
                    price: Some(108.0),
                    volume: None,
                    size: Some(8.0),
                    open_interest: None,
                    trade_count: None,
                    sequence: Some(0),
                    side: Some("BUY".to_string()),
                    flags: None,
                }],
                deletes: Vec::new(),
                overwrite_manual_bars: true,
            },
            0,
        )
        .unwrap();

        let after_overwrite = list_intraday_quotes_range_internal(
            db.root(),
            &db.connection,
            &IntradayQuoteRangeInput {
                exchange: EXCH.to_string(),
                symbol: SYM.to_string(),
                store: IntradayQuoteStore::Bars1m,
                partition: None,
                from_us: None,
                to_us: None,
                from_date: None,
                to_date: None,
                timezone: Some(QuoteTimezone::Utc),
                offset: None,
                limit: None,
            },
            0,
        )
        .unwrap();
        assert!(!after_overwrite.rows[0].manual_flag);
        assert_eq!(after_overwrite.rows[0].close, Some(108.0));
    }

    #[test]
    fn ticks_edit_resequences_and_cascades_to_bars_1m_and_daily_built() {
        let _lock = test_price_store_scope();
        let db = database();
        let ts = OCT_1 + 120 * MICROS_PER_MINUTE;

        batch_mutate_intraday_quotes_internal(
            db.root(),
            &db.connection,
            &BatchIntradayQuoteMutationRequest {
                exchange: EXCH.to_string(),
                symbol: SYM.to_string(),
                store: IntradayQuoteStore::Ticks,
                upserts: vec![
                    IntradayQuoteUpsertRow {
                        time_us: ts,
                        date: None,
                        open: None,
                        high: None,
                        low: None,
                        close: None,
                        price: Some(200.0),
                        volume: None,
                        size: Some(1.0),
                        open_interest: None,
                        trade_count: None,
                        sequence: None,
                        side: Some("BUY".to_string()),
                        flags: None,
                    },
                    IntradayQuoteUpsertRow {
                        time_us: ts,
                        date: None,
                        open: None,
                        high: None,
                        low: None,
                        close: None,
                        price: Some(201.0),
                        volume: None,
                        size: Some(2.0),
                        open_interest: None,
                        trade_count: None,
                        sequence: None,
                        side: Some("SELL".to_string()),
                        flags: None,
                    },
                    IntradayQuoteUpsertRow {
                        time_us: ts,
                        date: None,
                        open: None,
                        high: None,
                        low: None,
                        close: None,
                        price: Some(205.0),
                        volume: None,
                        size: Some(3.0),
                        open_interest: None,
                        trade_count: None,
                        sequence: None,
                        side: Some("BUY".to_string()),
                        flags: None,
                    },
                ],
                deletes: Vec::new(),
                overwrite_manual_bars: false,
            },
            0,
        )
        .unwrap();

        // Delete middle tick (seq 1) -> remaining ticks must resequence densely to 0, 1.
        let mutated = batch_mutate_intraday_quotes_internal(
            db.root(),
            &db.connection,
            &BatchIntradayQuoteMutationRequest {
                exchange: EXCH.to_string(),
                symbol: SYM.to_string(),
                store: IntradayQuoteStore::Ticks,
                upserts: Vec::new(),
                deletes: vec![IntradayQuoteDeleteKey {
                    time_us: ts,
                    sequence: Some(1),
                    date: None,
                }],
                overwrite_manual_bars: false,
            },
            0,
        )
        .unwrap();
        assert_eq!(mutated.deleted_count, 1);
        assert!(mutated.bars_1m_rebuilt >= 1);
        assert!(daily_built_path(db.root(), EXCH, SYM).unwrap().is_file());

        let page = list_intraday_quotes_range_internal(
            db.root(),
            &db.connection,
            &IntradayQuoteRangeInput {
                exchange: EXCH.to_string(),
                symbol: SYM.to_string(),
                store: IntradayQuoteStore::Ticks,
                partition: None,
                from_us: None,
                to_us: None,
                from_date: None,
                to_date: None,
                timezone: Some(QuoteTimezone::Utc),
                offset: None,
                limit: None,
            },
            0,
        )
        .unwrap();
        assert_eq!(page.rows.len(), 2);
        assert_eq!(page.rows[0].sequence, Some(1));
        assert_eq!(page.rows[0].price, Some(205.0));
        assert_eq!(page.rows[1].sequence, Some(0));
        assert_eq!(page.rows[1].price, Some(200.0));
    }

    #[test]
    fn bars_1s_edit_and_delete_to_empty_cleans_partition_state() {
        let _lock = test_price_store_scope();
        let db = database();
        let sec = OCT_1 + 10 * MICROS_PER_SECOND;

        batch_mutate_intraday_quotes_internal(
            db.root(),
            &db.connection,
            &BatchIntradayQuoteMutationRequest {
                exchange: EXCH.to_string(),
                symbol: SYM.to_string(),
                store: IntradayQuoteStore::Bars1s,
                upserts: vec![IntradayQuoteUpsertRow {
                    time_us: sec,
                    date: None,
                    open: Some(50.0),
                    high: Some(51.0),
                    low: Some(49.5),
                    close: Some(50.5),
                    price: None,
                    volume: Some(12.0),
                    size: None,
                    open_interest: Some(0.0),
                    trade_count: Some(1),
                    sequence: None,
                    side: None,
                    flags: None,
                }],
                deletes: Vec::new(),
                overwrite_manual_bars: false,
            },
            0,
        )
        .unwrap();

        let day = tick_day_number(sec);
        let (_, partition) = tick_partition_names(day).unwrap();
        let path = second_partition_path(db.root(), EXCH, SYM, day).unwrap();
        assert!(path.is_file());
        assert!(read_partition_state(
            &db.connection,
            EXCH,
            SYM,
            PARTITION_STORE_SECONDS,
            &partition
        )
        .unwrap()
        .is_some());

        let deleted = batch_mutate_intraday_quotes_internal(
            db.root(),
            &db.connection,
            &BatchIntradayQuoteMutationRequest {
                exchange: EXCH.to_string(),
                symbol: SYM.to_string(),
                store: IntradayQuoteStore::Bars1s,
                upserts: Vec::new(),
                deletes: vec![IntradayQuoteDeleteKey {
                    time_us: sec,
                    sequence: None,
                    date: None,
                }],
                overwrite_manual_bars: false,
            },
            0,
        )
        .unwrap();
        assert_eq!(deleted.deleted_count, 1);
        assert_eq!(deleted.partitions_removed, 1);
        assert!(!path.exists());
        assert!(read_partition_state(
            &db.connection,
            EXCH,
            SYM,
            PARTITION_STORE_SECONDS,
            &partition
        )
        .unwrap()
        .is_none());
    }

    #[test]
    fn broker_daily_edit_preserves_existing_owner_and_assigns_manual_owner_when_missing() {
        let _lock = test_price_store_scope();
        let db = database();

        // Case 1: no owner row yet -> assigns manual_editor owner so read_broker_days returns Some.
        batch_mutate_intraday_quotes_internal(
            db.root(),
            &db.connection,
            &BatchIntradayQuoteMutationRequest {
                exchange: EXCH.to_string(),
                symbol: SYM.to_string(),
                store: IntradayQuoteStore::BrokerDaily,
                upserts: vec![IntradayQuoteUpsertRow {
                    time_us: 0,
                    date: Some("2026-10-01".to_string()),
                    open: Some(300.0),
                    high: Some(310.0),
                    low: Some(295.0),
                    close: Some(305.0),
                    price: None,
                    volume: Some(1_000.0),
                    size: None,
                    open_interest: Some(50.0),
                    trade_count: None,
                    sequence: None,
                    side: None,
                    flags: None,
                }],
                deletes: Vec::new(),
                overwrite_manual_bars: false,
            },
            0,
        )
        .unwrap();

        let owner = broker_days_owner(db.root(), &db.connection, EXCH, SYM)
            .unwrap()
            .expect("manual owner must exist");
        assert_eq!(owner.broker, MANUAL_EDITOR_BROKER_ID);
        assert!(read_broker_days(db.root(), &db.connection, EXCH, SYM)
            .unwrap()
            .is_some());
        assert!(daily_built_path(db.root(), EXCH, SYM).unwrap().is_file());

        // Case 2: replace owner with a real broker owner -> subsequent edit must preserve it.
        let real_owner = DaysOwner {
            broker: "definedge".to_string(),
            name: "Definedge".to_string(),
            adjusted: true,
        };
        note_asked(
            &db.connection,
            &real_owner,
            EXCH,
            SYM,
            BrokerBars::Days,
            AskedPeriod {
                from_us: OCT_1 - MICROS_PER_DAY,
                to_us: OCT_1 + MICROS_PER_DAY,
            },
        )
        .unwrap();
        // Keep a `1m` row too to confirm full `broker_daily` delete only drops `bars = '1d'`.
        note_asked(
            &db.connection,
            &real_owner,
            EXCH,
            SYM,
            BrokerBars::Minutes,
            AskedPeriod {
                from_us: OCT_1,
                to_us: OCT_1 + MICROS_PER_DAY,
            },
        )
        .unwrap();

        batch_mutate_intraday_quotes_internal(
            db.root(),
            &db.connection,
            &BatchIntradayQuoteMutationRequest {
                exchange: EXCH.to_string(),
                symbol: SYM.to_string(),
                store: IntradayQuoteStore::BrokerDaily,
                upserts: vec![IntradayQuoteUpsertRow {
                    time_us: 0,
                    date: Some("2026-10-02".to_string()),
                    open: Some(305.0),
                    high: Some(315.0),
                    low: Some(304.0),
                    close: Some(312.0),
                    price: None,
                    volume: Some(1_200.0),
                    size: None,
                    open_interest: Some(55.0),
                    trade_count: None,
                    sequence: None,
                    side: None,
                    flags: None,
                }],
                deletes: Vec::new(),
                overwrite_manual_bars: false,
            },
            0,
        )
        .unwrap();

        let kept_owner = broker_days_owner(db.root(), &db.connection, EXCH, SYM)
            .unwrap()
            .expect("broker owner must be preserved");
        assert_eq!(kept_owner, real_owner);

        // Full delete removes file and bars='1d' row, while leaving bars='1m' row intact.
        batch_mutate_intraday_quotes_internal(
            db.root(),
            &db.connection,
            &BatchIntradayQuoteMutationRequest {
                exchange: EXCH.to_string(),
                symbol: SYM.to_string(),
                store: IntradayQuoteStore::BrokerDaily,
                upserts: Vec::new(),
                deletes: vec![
                    IntradayQuoteDeleteKey {
                        time_us: 0,
                        sequence: None,
                        date: Some("2026-10-01".to_string()),
                    },
                    IntradayQuoteDeleteKey {
                        time_us: 0,
                        sequence: None,
                        date: Some("2026-10-02".to_string()),
                    },
                ],
                overwrite_manual_bars: false,
            },
            0,
        )
        .unwrap();
        assert!(!broker_daily_path(db.root(), EXCH, SYM).unwrap().exists());
        assert!(broker_days_owner(db.root(), &db.connection, EXCH, SYM)
            .unwrap()
            .is_none());
        let minutes_rows: i64 = db
            .connection
            .query_row(
                "SELECT COUNT(*) FROM intraday_broker_history WHERE exchange = ?1 AND symbol = ?2 AND bars = '1m'",
                [EXCH, SYM],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(minutes_rows, 1);
    }

    #[test]
    fn live_feed_waiting_log_blocks_intraday_mutation_with_live_feed_active() {
        let _lock = test_price_store_scope();
        let db = database();
        let log_dir = live_log_directory(db.root()).unwrap();
        fs::create_dir_all(&log_dir).unwrap();
        let _writer =
            LiveLogWriter::create(&log_dir, OCT_1, 0, &feed(&[(EXCH, SYM)]), &[]).unwrap();

        let err = batch_mutate_intraday_quotes_internal(
            db.root(),
            &db.connection,
            &BatchIntradayQuoteMutationRequest {
                exchange: EXCH.to_string(),
                symbol: SYM.to_string(),
                store: IntradayQuoteStore::Bars1m,
                upserts: vec![IntradayQuoteUpsertRow {
                    time_us: OCT_1 + MICROS_PER_MINUTE,
                    date: None,
                    open: Some(100.0),
                    high: Some(101.0),
                    low: Some(99.0),
                    close: Some(100.5),
                    price: None,
                    volume: Some(1.0),
                    size: None,
                    open_interest: Some(0.0),
                    trade_count: Some(0),
                    sequence: None,
                    side: None,
                    flags: None,
                }],
                deletes: Vec::new(),
                overwrite_manual_bars: false,
            },
            0,
        )
        .unwrap_err();
        assert!(
            err.starts_with("LIVE_FEED_ACTIVE:"),
            "unexpected error: {err}"
        );
        let month_path = bar_partition_path(db.root(), EXCH, SYM, OCT_1).unwrap();
        assert!(!month_path.exists());
    }
}
