//! Pure, Tauri-free and SQLite-free official NSE/BSE holiday parsers and URL policy.

use crate::calendar_pure::weekday_name;
use chrono::{Datelike, NaiveDate};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};

pub const NSE_URL: &str = "https://www.nseindia.com/api/holiday-master?type=trading";
pub const BSE_2026_BASE: &str =
    "https://www.bseindia.com/markets/MarketInfo/DispNewNoticesCirculars.aspx?page=20251212-8";
pub const BSE_2026_AMEND: &str =
    "https://www.bseindia.com/markets/MarketInfo/DispNewNoticesCirculars.aspx?page=20260112-8";

/// Hosts permitted as a holiday source.
pub const ALLOWED_HOLIDAY_SOURCE_HOSTS: &[&str] = &[
    "www.nseindia.com",
    "www.bseindia.com",
    "nsearchives.nseindia.com",
];

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OfficialHolidayRow {
    pub date: String,
    pub name: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OfficialHolidayExchangePreview {
    pub exchange: String,
    pub verified: bool,
    pub message: String,
    pub source_urls: Vec<String>,
    pub source_sha256: Option<String>,
    pub holidays: Vec<OfficialHolidayRow>,
    pub new_dates: Vec<String>,
    pub legacy_only_dates: Vec<String>,
    pub changed_names: Vec<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OfficialHolidaySyncPreview {
    pub token: String,
    pub year: i32,
    pub exchanges: Vec<OfficialHolidayExchangePreview>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OfficialHolidayAcceptedSnapshot {
    pub exchange: String,
    pub year: i32,
    pub accepted_at: String,
    pub record_count: i64,
    pub source_urls: Vec<String>,
    pub source_sha256: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OfficialHolidaySyncResult {
    pub year: i32,
    pub accepted: Vec<String>,
    pub records: usize,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HolidaySourceRow {
    pub exchange: String,
    pub year: i32,
    pub document_index: i32,
    pub url: String,
    pub parser: String,
    pub required_fragments: Vec<String>,
    pub expected_rows: Option<i64>,
    pub operator_note: Option<String>,
    pub updated_at: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OfficialHolidayEntry {
    pub exchange: String,
    pub date: String,
    pub name: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OfficialHolidayCsvGroup {
    pub exchange: String,
    pub year: i32,
    pub rows: usize,
    pub replaces_existing: usize,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OfficialHolidayCsvPreview {
    pub sha256: String,
    pub total_rows: usize,
    pub groups: Vec<OfficialHolidayCsvGroup>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OfficialHolidayCsvImportResult {
    pub rows: usize,
    pub groups: usize,
    pub years: Vec<i32>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HolidayCalendarView {
    pub year: i32,
    pub available_years: Vec<i32>,
    pub official_entries: Vec<OfficialHolidayEntry>,
    pub sources: Vec<HolidaySourceRow>,
    pub snapshots: Vec<OfficialHolidayAcceptedSnapshot>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ImportedHoliday {
    pub exchange: String,
    pub year: i32,
    pub date: String,
    pub name: String,
    pub source_urls: Option<String>,
    pub source_sha256: Option<String>,
}

pub fn validate_holiday_source_url(url: &str) -> Result<(), String> {
    let trimmed = url.trim();
    if trimmed.is_empty() || trimmed.chars().any(char::is_whitespace) {
        return Err("Holiday source URL is not a valid URL.".to_string());
    }
    let Some((scheme, remainder)) = trimmed.split_once("://") else {
        return Err("Holiday source URL is not a valid URL.".to_string());
    };
    if !scheme.eq_ignore_ascii_case("https") {
        return Err("Holiday source URL must use https.".into());
    }
    let authority = remainder.split(['/', '?', '#']).next().unwrap_or_default();
    if authority.is_empty() || authority.contains('@') {
        return Err("Holiday source URL is not a valid URL.".to_string());
    }
    let host_part = match authority.split_once(':') {
        Some((host, port)) => {
            if port.is_empty() || !port.chars().all(|ch| ch.is_ascii_digit()) {
                return Err("Holiday source URL is not a valid URL.".to_string());
            }
            host
        }
        None => authority,
    };
    let host = host_part.to_ascii_lowercase();
    if !ALLOWED_HOLIDAY_SOURCE_HOSTS
        .iter()
        .any(|allowed| host == *allowed)
    {
        return Err(format!("Holiday source host is not approved: {host}"));
    }
    Ok(())
}

pub fn parser_for_exchange(exchange: &str) -> Result<&'static str, String> {
    match exchange {
        "NSE" => Ok("NSE_JSON"),
        "BSE" => Ok("BSE_NOTICE_HTML"),
        other => Err(format!("Unsupported holiday source exchange: {other}")),
    }
}

fn bse_month_number(month: &str) -> Option<u32> {
    Some(match month {
        "January" => 1,
        "February" => 2,
        "March" => 3,
        "April" => 4,
        "May" => 5,
        "June" => 6,
        "July" => 7,
        "August" => 8,
        "September" => 9,
        "October" => 10,
        "November" => 11,
        "December" => 12,
        _ => return None,
    })
}

/// "January 26,2023" — the 2019–2021 and 2023–2025 BSE annual notices.
fn parse_bse_long_date(month: &str, day_year: &str) -> Option<NaiveDate> {
    let (day, year) = day_year.split_once(',')?;
    NaiveDate::from_ymd_opt(
        year.trim().parse().ok()?,
        bse_month_number(month)?,
        day.trim().parse().ok()?,
    )
}

/// "26 January 2024" — the 2024 BSE annual notice layout (three tokens).
fn parse_bse_day_month_year(day: &str, month: &str, year: &str) -> Option<NaiveDate> {
    NaiveDate::from_ymd_opt(
        year.parse().ok()?,
        bse_month_number(month)?,
        day.parse().ok()?,
    )
}

/// Convert first-party BSE notice visible text to tokens without treating
/// scripts, attributes, or hidden state as holiday data.
pub fn html_visible_text(html: &str) -> String {
    let mut text = String::with_capacity(html.len().min(100_000));
    let mut in_tag = false;
    let mut tag = String::new();
    let mut ignored: Option<String> = None;
    for ch in html.chars() {
        if ch == '<' {
            in_tag = true;
            tag.clear();
            text.push(' ');
            continue;
        }
        if in_tag {
            if ch == '>' {
                in_tag = false;
                let t = tag.trim().to_ascii_lowercase();
                if t.starts_with("script") || t.starts_with("style") {
                    ignored = Some(t.split_whitespace().next().unwrap_or("").to_string());
                }
                if t.starts_with("/script") || t.starts_with("/style") {
                    ignored = None;
                }
            } else {
                tag.push(ch);
            }
            continue;
        }
        if ignored.is_none() {
            text.push(ch);
        }
    }
    text.replace("&nbsp;", " ")
        .replace("&#160;", " ")
        .replace("&amp;", "&")
        .replace("&quot;", "\"")
        .replace("&#10;", " ")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

pub fn validate_rows(
    rows: Vec<OfficialHolidayRow>,
    year: i32,
) -> Result<Vec<OfficialHolidayRow>, String> {
    if rows.len() < 12 || rows.len() > 35 {
        return Err(format!("Unexpected official holiday count: {}", rows.len()));
    }
    let mut seen = HashSet::new();
    for row in &rows {
        let date = NaiveDate::parse_from_str(&row.date, "%Y-%m-%d")
            .map_err(|_| format!("Invalid official holiday date: {}", row.date))?;
        if date.year() != year || row.name.trim().is_empty() || row.name.len() > 160 {
            return Err("Official holiday year/name failed validation.".into());
        }
        if !seen.insert(row.date.as_str()) {
            return Err(format!("Duplicate official holiday: {}", row.date));
        }
    }
    let mut rows = rows;
    rows.sort_by(|a, b| a.date.cmp(&b.date));
    Ok(rows)
}

pub fn parse_nse_cash_market(bytes: &[u8], year: i32) -> Result<Vec<OfficialHolidayRow>, String> {
    let json: serde_json::Value = serde_json::from_slice(bytes)
        .map_err(|_| "NSE holiday response is not valid JSON.".to_string())?;
    let cm = json
        .get("CM")
        .and_then(|v| v.as_array())
        .ok_or_else(|| "NSE response lacks an equity cash-market (CM) array.".to_string())?;
    let mut rows = Vec::new();
    for value in cm {
        let date_str = value
            .get("tradingDate")
            .and_then(|v| v.as_str())
            .ok_or_else(|| "NSE CM row lacks tradingDate.".to_string())?;
        let date = NaiveDate::parse_from_str(date_str, "%d-%b-%Y")
            .map_err(|_| "NSE CM date format unrecognized.".to_string())?;
        if date.year() != year {
            continue;
        }
        let name = value
            .get("description")
            .and_then(|v| v.as_str())
            .ok_or_else(|| "NSE CM row lacks a description.".to_string())?;
        let weekday = value
            .get("weekDay")
            .and_then(|v| v.as_str())
            .ok_or_else(|| "NSE CM weekday absent.".to_string())?;
        if weekday_name(date.weekday()) != weekday {
            return Err(format!("NSE CM weekday mismatch: {date_str}"));
        }
        rows.push(OfficialHolidayRow {
            date: date.format("%Y-%m-%d").to_string(),
            name: name.trim().to_string(),
        });
    }
    validate_rows(rows, year)
}

/// Generic BSE annual-notice parser: the notice identity and the expected row
/// count come from the registry row, so a new year needs data, not code.
pub fn parse_bse_notice(
    html: &[u8],
    year: i32,
    required: &[String],
    expected_rows: Option<i64>,
) -> Result<Vec<OfficialHolidayRow>, String> {
    let raw = std::str::from_utf8(html).map_err(|_| "BSE notice is not UTF-8.".to_string())?;
    let text = html_visible_text(raw);
    if required
        .iter()
        .any(|fragment| !text.contains(fragment.as_str()))
    {
        return Err(format!(
            "BSE response is not the registered equity holiday notice for {year}."
        ));
    }
    let start = text
        .find("Trading Members are hereby informed")
        .ok_or_else(|| "BSE circular content not found.".to_string())?;
    let content = &text[start..];
    let tokens: Vec<&str> = content.split_whitespace().collect();
    let mut rows = Vec::new();
    let mut i = 1_usize;
    while i + 1 < tokens.len() {
        let parsed = match NaiveDate::parse_from_str(tokens[i], "%d-%b-%y") {
            Ok(date) => Some((date, i + 1)),
            Err(_) => {
                let long_form = if i + 1 < tokens.len() {
                    parse_bse_long_date(tokens[i], tokens[i + 1]).map(|date| (date, i + 2))
                } else {
                    None
                };
                long_form.or_else(|| {
                    if i + 2 < tokens.len() {
                        parse_bse_day_month_year(tokens[i], tokens[i + 1], tokens[i + 2])
                            .map(|date| (date, i + 3))
                    } else {
                        None
                    }
                })
            }
        };
        let Some((date, weekday_index)) = parsed else {
            i += 1;
            continue;
        };
        if date.year() != year {
            i += 1;
            continue;
        }
        let weekday = weekday_name(date.weekday());
        match tokens.get(weekday_index) {
            Some(token) if *token == weekday => {}
            _ => return Err("BSE circular weekday mismatch.".into()),
        }
        let row_number = (i.saturating_sub(18)..i)
            .rev()
            .find(|&j| {
                tokens[j]
                    .parse::<usize>()
                    .ok()
                    .is_some_and(|n| n > 0 && n <= 60)
            })
            .ok_or_else(|| "BSE circular row number missing.".to_string())?;
        let name = tokens[row_number + 1..i].join(" ");
        if name.is_empty() || name.len() > 160 {
            return Err("BSE circular holiday name invalid.".into());
        }
        rows.push(OfficialHolidayRow {
            date: date.format("%Y-%m-%d").to_string(),
            name,
        });
        i = weekday_index + 1;
    }
    if let Some(expected) = expected_rows {
        if rows.len() as i64 != expected {
            return Err(format!(
                "BSE notice for {year} expected {expected} dated rows, found {}.",
                rows.len()
            ));
        }
    } else if rows.is_empty() {
        return Err(format!("BSE notice for {year} produced no dated rows."));
    }
    validate_rows(rows, year)
}

pub fn parse_bse_base(html: &[u8], year: i32) -> Result<Vec<OfficialHolidayRow>, String> {
    if year != 2026 {
        return Err("BSE official circular source for this year has not been verified.".into());
    }
    let raw = std::str::from_utf8(html).map_err(|_| "BSE notice is not UTF-8.".to_string())?;
    let text = html_visible_text(raw);
    let required = [
        "Notice No. 20251212-8",
        "Trading Holidays for the Calendar Year 2026",
        "Equity and Equity Derivatives Segments",
        "Following Holidays are Falling on Saturday / Sunday",
        "Muhurat Trading",
    ];
    if required.iter().any(|fragment| !text.contains(fragment)) {
        return Err("BSE response is not the verified 2026 equity holiday circular.".into());
    }
    let start = text
        .find("Trading Members are hereby informed")
        .ok_or_else(|| "BSE circular content not found.".to_string())?;
    let content = &text[start..];
    let tokens: Vec<&str> = content.split_whitespace().collect();
    let mut rows = Vec::new();
    for i in 1..tokens.len().saturating_sub(1) {
        let Ok(date) = NaiveDate::parse_from_str(tokens[i], "%d-%b-%y") else {
            continue;
        };
        if date.year() != year {
            continue;
        }
        let weekday = weekday_name(date.weekday());
        if tokens[i + 1] != weekday {
            return Err("BSE circular weekday mismatch.".into());
        }
        let row_number = (i.saturating_sub(18)..i)
            .rev()
            .find(|&j| {
                tokens[j]
                    .parse::<usize>()
                    .ok()
                    .is_some_and(|n| n > 0 && n <= 25)
            })
            .ok_or_else(|| "BSE circular row number missing.".to_string())?;
        let name = tokens[row_number + 1..i].join(" ");
        if name.is_empty() || name.len() > 160 {
            return Err("BSE circular holiday name invalid.".into());
        }
        rows.push(OfficialHolidayRow {
            date: date.format("%Y-%m-%d").to_string(),
            name,
        });
    }
    if rows.len() != 19 {
        return Err(format!(
            "BSE base circular expected 19 dated rows, found {}",
            rows.len()
        ));
    }
    validate_rows(rows, year)
}

pub fn validate_bse_2026_amendment(html: &[u8]) -> Result<OfficialHolidayRow, String> {
    let raw = std::str::from_utf8(html).map_err(|_| "BSE amendment is not UTF-8.".to_string())?;
    let text = html_visible_text(raw);
    if !text.contains("Notice No. 20260112-8")
        || !text.contains(
            "Trading Holiday on account of Municipal Corporation Elections in Maharashtra 2026",
        )
        || !text.contains("January 15, 2026")
        || !text.contains("Equity Segment")
    {
        return Err(
            "BSE 15 January amendment could not be authenticated from its official text.".into(),
        );
    }
    Ok(OfficialHolidayRow {
        date: "2026-01-15".into(),
        name: "Municipal Corporation Elections in Maharashtra".into(),
    })
}

pub fn parse_registered_document(
    bytes: &[u8],
    document: &HolidaySourceRow,
    year: i32,
) -> Result<Vec<OfficialHolidayRow>, String> {
    match document.parser.as_str() {
        "NSE_JSON" => parse_nse_cash_market(bytes, year),
        "BSE_NOTICE_HTML" => parse_bse_notice(
            bytes,
            year,
            &document.required_fragments,
            document.expected_rows,
        ),
        "BSE_AMENDMENT_2026" => {
            let raw = std::str::from_utf8(bytes)
                .map_err(|_| "BSE amendment is not UTF-8.".to_string())?;
            let text = html_visible_text(raw);
            if document
                .required_fragments
                .iter()
                .any(|fragment| !text.contains(fragment.as_str()))
            {
                return Err(format!(
                    "BSE amendment for {year} could not be authenticated from its official text."
                ));
            }
            validate_bse_2026_amendment(bytes).map(|row| vec![row])
        }
        other => Err(format!("Unsupported holiday source parser: {other}")),
    }
}

/// Parse and validate an official-holiday CSV.
pub fn parse_official_holiday_csv(text: &str) -> Result<Vec<ImportedHoliday>, String> {
    let mut reader = csv::ReaderBuilder::new()
        .flexible(true)
        .trim(csv::Trim::All)
        .from_reader(text.as_bytes());
    let headers = reader.headers().map_err(|e| e.to_string())?.clone();
    let column = |want: &str| headers.iter().position(|h| h.eq_ignore_ascii_case(want));
    let (Some(exchange_at), Some(year_at), Some(date_at), Some(name_at)) = (
        column("exchange"),
        column("year"),
        column("date"),
        column("name"),
    ) else {
        return Err("Official holiday CSV needs exchange, year, date and name columns.".into());
    };
    let urls_at = column("source_urls");
    let sha_at = column("source_sha256");

    let mut rows: Vec<ImportedHoliday> = Vec::new();
    let mut seen = HashSet::<(String, String)>::new();
    for (line, record) in reader.records().enumerate() {
        let record = record.map_err(|e| format!("CSV line {}: {e}", line + 2))?;
        let field = |at: Option<usize>| {
            at.and_then(|i| record.get(i))
                .unwrap_or("")
                .trim()
                .to_string()
        };
        let exchange = field(Some(exchange_at)).to_uppercase();
        if exchange != "NSE" && exchange != "BSE" {
            return Err(format!(
                "CSV line {}: exchange must be NSE or BSE.",
                line + 2
            ));
        }
        let year: i32 = field(Some(year_at))
            .parse()
            .map_err(|_| format!("CSV line {}: year is not a number.", line + 2))?;
        if !(1990..=2100).contains(&year) {
            return Err(format!(
                "CSV line {}: year {year} is out of range.",
                line + 2
            ));
        }
        let date = field(Some(date_at));
        let parsed = NaiveDate::parse_from_str(&date, "%Y-%m-%d")
            .map_err(|_| format!("CSV line {}: date '{date}' is not YYYY-MM-DD.", line + 2))?;
        if parsed.year() != year {
            return Err(format!(
                "CSV line {}: date {date} does not belong to year {year}.",
                line + 2
            ));
        }
        let name = field(Some(name_at));
        if name.is_empty() || name.len() > 160 {
            return Err(format!("CSV line {}: holiday name is invalid.", line + 2));
        }
        if !seen.insert((exchange.clone(), date.clone())) {
            return Err(format!(
                "CSV line {}: duplicate {exchange} holiday on {date}.",
                line + 2
            ));
        }
        rows.push(ImportedHoliday {
            exchange,
            year,
            date,
            name,
            source_urls: urls_at.map(|_| field(urls_at)).filter(|v| !v.is_empty()),
            source_sha256: sha_at.map(|_| field(sha_at)).filter(|v| !v.is_empty()),
        });
    }
    if rows.is_empty() {
        return Err("Official holiday CSV has no data rows.".into());
    }
    let mut counts: BTreeMap<(String, i32), usize> = BTreeMap::new();
    for row in &rows {
        *counts.entry((row.exchange.clone(), row.year)).or_insert(0) += 1;
    }
    for ((exchange, year), count) in &counts {
        if !(12..=35).contains(count) {
            return Err(format!(
                "{exchange} {year} has {count} rows; an official calendar needs 12-35."
            ));
        }
    }
    Ok(rows)
}
