//! Pure NSE/BSE Bhavcopy URL templates, exchange key helpers, and BSE API filename validation.

use crate::calendar_pure::parse_trade_date;
use chrono::{Datelike, NaiveDate};

pub const EXCHANGE_UDIFF_START: &str = "2024-07-08";

pub const NSE_BASE_URL: &str = "https://www.nseindia.com";
pub const NSE_INDEX_HISTORY_PAGE_URL: &str =
    "https://www.nseindia.com/reports-indices-historical-index-data";
pub const NSE_INDEX_HISTORY_API_URL: &str =
    "https://www.nseindia.com/api/historicalOR/indicesHistory";
pub const BSE_BASE_URL: &str = "https://www.bseindia.com";
pub const BSE_INDEX_ARCHIVE_API_URL: &str =
    "https://api.bseindia.com/BseIndiaAPI/api/IndexArchDailyAllPar/w";
pub const BSE_INDEX_ARCHIVE_PAGE_URL: &str =
    "https://www.bseindia.com/indices/IndexArchiveData.html";

pub fn apply_template(template: &str, date: NaiveDate) -> String {
    let short_month = short_month_name(date.month());
    let date_key = date.format("%Y%m%d").to_string();
    let ddmmyyyy = date.format("%d%m%Y").to_string();
    let ddmmyy = date.format("%d%m%y").to_string();
    let yyyymmdd = date.format("%Y-%m-%d").to_string();
    let year = date.year().to_string();
    let month = format!("{:02}", date.month());
    let day = format!("{:02}", date.day());

    template
        .replace("{ddmmyyyy}", &ddmmyyyy)
        .replace("{ddmmyy}", &ddmmyy)
        .replace("{date_key}", &date_key)
        .replace("{yyyymmdd}", &yyyymmdd)
        .replace("{year}", &year)
        .replace("{month}", &month)
        .replace("{day}", &day)
        .replace("{MMM}", short_month)
}

pub fn short_month_name(month: u32) -> &'static str {
    match month {
        1 => "JAN",
        2 => "FEB",
        3 => "MAR",
        4 => "APR",
        5 => "MAY",
        6 => "JUN",
        7 => "JUL",
        8 => "AUG",
        9 => "SEP",
        10 => "OCT",
        11 => "NOV",
        _ => "DEC",
    }
}

pub fn normalize_exchange_key(exchange: &str) -> String {
    exchange
        .to_uppercase()
        .chars()
        .filter(|value| value.is_ascii_alphanumeric())
        .collect()
}

pub fn is_bse_exchange(exchange: &str) -> bool {
    normalize_exchange_key(exchange).starts_with("BSE")
}

pub fn bhavcopy_referer_for_exchange(exchange: &str) -> &'static str {
    match normalize_exchange_key(exchange).as_str() {
        "BSEINDEX" => "https://www.bseindia.com/bsedata/Index_Bhavcopy/",
        "BSE" => "https://www.bseindia.com/download/BhavCopy/Equity/",
        _ => "https://www.nseindia.com/",
    }
}

pub fn normalize_bse_api_filename(response_key: &str, filename: &str) -> String {
    if response_key == "dsIndexSum" {
        if let Some((_, suffix)) = filename.split_once('_') {
            return format!("IndexSummary_{suffix}");
        }
    }

    filename.to_string()
}

pub fn build_bse_index_archive_url(date: NaiveDate) -> String {
    // BSE's historical IndexArchDailyAllPar endpoint is sensitive to the
    // literal DD/MM/YYYY query representation. URL-encoding the slashes as
    // %2F can return HTTP 200 with an empty Table for valid trading dates.
    let api_date = date.format("%d/%m/%Y");
    format!("{BSE_INDEX_ARCHIVE_API_URL}?fmdt={api_date}&index=All&period=D&todt={api_date}")
}

fn is_html_text(value: &str) -> bool {
    let lowercase = value.trim_start().to_ascii_lowercase();
    lowercase.starts_with("<!doctype") || lowercase.starts_with("<html")
}

/// Only an explicitly empty array under the expected key establishes absence.
pub fn parse_bse_api_filename(bytes: &[u8], response_key: &str) -> Result<Option<String>, String> {
    let content = String::from_utf8_lossy(bytes);
    if is_html_text(&content) {
        return Err("BSE bhavcopy API returned HTML instead of JSON.".into());
    }
    let value: serde_json::Value = serde_json::from_str(&content)
        .map_err(|error| format!("BSE bhavcopy API JSON parse failed: {error}"))?;
    if value.get("error").and_then(|flag| flag.as_bool()) == Some(true) {
        return Err("BSE bhavcopy API reported an error.".into());
    }
    let items = value
        .get(response_key)
        .and_then(|value| value.as_array())
        .ok_or_else(|| format!("BSE bhavcopy API missing expected array: {response_key}"))?;
    if items.is_empty() {
        return Ok(None);
    }
    let filename = items[0]
        .get("filename")
        .and_then(|value| value.as_str())
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| "BSE bhavcopy API returned a row without a filename.".to_string())?;
    Ok(Some(filename.to_string()))
}

pub fn validated_bse_filename_url(
    base: &str,
    key: &str,
    name: &str,
    trade_date: &str,
) -> Result<(String, bool), String> {
    let filename = normalize_bse_api_filename(key, name.trim());
    if filename.is_empty()
        || !filename
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-' | b'.'))
        || filename.contains("..")
    {
        return Err("BSE API returned an unsafe filename.".into());
    }
    let lower = filename.to_ascii_lowercase();
    let date = parse_trade_date(trade_date)?;
    if ![
        date.format("%Y%m%d").to_string(),
        date.format("%d%m%Y").to_string(),
        date.format("%d%m%y").to_string(),
    ]
    .iter()
    .any(|token| filename.contains(token))
    {
        return Err("BSE API filename does not match the requested trading date.".into());
    }
    let zipped = if lower.ends_with(".zip") {
        true
    } else if lower.ends_with(".csv") {
        false
    } else {
        return Err("BSE API filename is not a CSV/ZIP source.".into());
    };
    if !matches!(
        base,
        "https://www.bseindia.com/download/BhavCopy/Equity/"
            | "https://www.bseindia.com/bsedata/Index_Bhavcopy/"
    ) {
        return Err("Unapproved BSE download base.".into());
    }
    Ok((format!("{base}{filename}"), zipped))
}
