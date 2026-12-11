//! Pure, Tauri-free and SQLite-free India trading-date and calendar helpers.

use crate::url_templates::normalize_exchange_key;
use chrono::{Duration, Local, NaiveDate, Timelike, Weekday};

pub const NSE_FULL_HISTORY_START: &str = "1994-11-03";
pub const NSE_INDEX_FULL_HISTORY_START: &str = "1990-07-03";
pub const BSE_FULL_HISTORY_START: &str = "1990-01-01";
pub const BSE_INDEX_FULL_HISTORY_START: &str = "1990-01-01";

pub const NSE_SPECIAL_TRADING_DAYS: &[(&str, &str)] = &[
    ("2019-10-27", "Muhurat Trading"),
    ("2020-02-01", "Union Budget live trading session"),
    ("2020-11-14", "Muhurat Trading"),
    ("2023-11-12", "Muhurat Trading"),
    ("2024-01-20", "Special live trading session"),
    (
        "2024-03-02",
        "Disaster-recovery special live trading session",
    ),
    (
        "2024-05-18",
        "Disaster-recovery special live trading session",
    ),
    ("2024-11-01", "Muhurat Trading"),
    ("2025-02-01", "Union Budget live trading session"),
    ("2025-10-21", "Muhurat Trading"),
    ("2026-02-01", "Union Budget live trading session"),
    ("2026-11-08", "Muhurat Trading"),
];

pub const BSE_SPECIAL_TRADING_DAYS: &[(&str, &str)] = &[
    ("2019-10-27", "Muhurat Trading"),
    ("2020-02-01", "Union Budget live trading session"),
    ("2020-11-14", "Muhurat Trading"),
    ("2023-11-12", "Muhurat Trading"),
    ("2024-01-20", "Special live trading session"),
    (
        "2024-03-02",
        "Disaster-recovery special live trading session",
    ),
    (
        "2024-05-18",
        "Disaster-recovery special live trading session",
    ),
    ("2024-11-01", "Muhurat Trading"),
    ("2025-02-01", "Union Budget live trading session"),
    ("2025-10-21", "Muhurat Trading"),
    ("2026-02-01", "Union Budget live trading session"),
    ("2026-11-08", "Muhurat Trading"),
];

pub const UPDATE_SAME_DAY_PROBE_AFTER_LOCAL_HOUR: u32 = 18;

/// Index diagnostics can carry a suffix; calendar lookup uses the bare date.
pub fn calendar_date_key(trade_date: &str) -> &str {
    trade_date.split_whitespace().next().unwrap_or(trade_date)
}

pub fn special_trading_day_name(exchange: &str, trade_date: &str) -> Option<&'static str> {
    let normalized_exchange = normalize_exchange_key(exchange);
    special_trading_day_name_for_normalized_exchange(&normalized_exchange, trade_date)
}

pub fn special_trading_day_name_for_normalized_exchange(
    normalized_exchange: &str,
    trade_date: &str,
) -> Option<&'static str> {
    let calendar = match normalized_exchange {
        "NSE" | "NSEINDEX" => NSE_SPECIAL_TRADING_DAYS,
        "BSE" | "BSEINDEX" => BSE_SPECIAL_TRADING_DAYS,
        _ => return None,
    };

    calendar
        .iter()
        .find_map(|(date, name)| (*date == trade_date).then_some(*name))
}

pub fn is_shared_cash_market_holiday_exchange(normalized_exchange: &str) -> bool {
    matches!(normalized_exchange, "NSE" | "NSEINDEX" | "BSE" | "BSEINDEX")
}

pub fn weekday_name(weekday: Weekday) -> &'static str {
    match weekday {
        Weekday::Mon => "Monday",
        Weekday::Tue => "Tuesday",
        Weekday::Wed => "Wednesday",
        Weekday::Thu => "Thursday",
        Weekday::Fri => "Friday",
        Weekday::Sat => "Saturday",
        Weekday::Sun => "Sunday",
    }
}

/// AUD-C-14: a user holiday must be a real calendar date in YYYY-MM-DD form.
pub fn validate_holiday_date(date: &str) -> Result<(), String> {
    if date.len() != 10
        || date.as_bytes()[4] != b'-'
        || date.as_bytes()[7] != b'-'
        || parse_trade_date(date).is_err()
    {
        return Err("Holiday date must be a real date in YYYY-MM-DD format.".to_string());
    }
    Ok(())
}

pub fn parse_trade_date(value: &str) -> Result<NaiveDate, String> {
    NaiveDate::parse_from_str(value, "%Y-%m-%d").map_err(|_| format!("Invalid trade date: {value}"))
}

pub fn generate_calendar_days(start_date: &str, end_date: &str) -> Result<Vec<String>, String> {
    let start = parse_trade_date(start_date)?;
    let end = parse_trade_date(end_date)?;
    let mut current = start;
    let mut days = Vec::new();

    while current <= end {
        days.push(current.format("%Y-%m-%d").to_string());
        current += Duration::days(1);
    }

    Ok(days)
}

pub fn today_trade_date() -> String {
    Local::now().date_naive().format("%Y-%m-%d").to_string()
}

pub fn update_end_trade_date() -> String {
    let now = Local::now();
    update_end_trade_date_for(now.date_naive(), now.hour())
}

pub fn update_end_trade_date_for(local_date: NaiveDate, local_hour: u32) -> String {
    let end_date = if local_hour >= UPDATE_SAME_DAY_PROBE_AFTER_LOCAL_HOUR {
        local_date
    } else {
        local_date - Duration::days(1)
    };
    end_date.format("%Y-%m-%d").to_string()
}

pub fn full_history_start_for_exchange(exchange: &str) -> &'static str {
    match normalize_exchange_key(exchange).as_str() {
        "NSE" => NSE_FULL_HISTORY_START,
        "NSEINDEX" => NSE_INDEX_FULL_HISTORY_START,
        "BSE" => BSE_FULL_HISTORY_START,
        "BSEINDEX" => BSE_INDEX_FULL_HISTORY_START,
        _ => BSE_FULL_HISTORY_START,
    }
}

pub fn format_exchange_log_label(exchange: &str) -> &'static str {
    match normalize_exchange_key(exchange).as_str() {
        "NSE" => "NSE",
        "BSE" => "BSE",
        "NSEINDEX" => "NSE Index",
        "BSEINDEX" => "BSE Index",
        _ => "Unknown",
    }
}

pub fn format_source_category_label(exchange: &str) -> &'static str {
    match normalize_exchange_key(exchange).as_str() {
        "NSE" => "NSE Equity",
        "BSE" => "BSE Equity",
        "NSEINDEX" => "NSE Indices",
        "BSEINDEX" => "BSE Index",
        _ => "Unknown",
    }
}
