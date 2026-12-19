// How the daily CSV import reads text: the delimiter, the header row, the
// columns, a date and one row.
//
// These functions were part of `imports.rs` and are moved here unchanged, so
// that the detection of a file's kind (`database/import_kind.rs`, one import
// screen, phase N1) reads a file with the daily importer's own rules and no
// second copy of them. One thing is added: `first_non_empty_lines` reads the
// first lines of text that is already open, and `read_first_non_empty_lines`
// now runs on it. Nothing here writes, and nothing here names a market.
//
// Design: docs/plans/2026-12-19_IST_ONE_IMPORT_SCREEN_DESIGN.md, section 3.

use std::fs::File;
use std::io::{BufRead, BufReader};
use std::path::Path;

type AppResult<T> = Result<T, String>;

#[derive(Clone, Debug)]
pub(crate) struct ParsedRow {
    pub(crate) symbol: String,
    pub(crate) exchange: String,
    pub(crate) date: String,
    pub(crate) open: f64,
    pub(crate) high: f64,
    pub(crate) low: f64,
    pub(crate) close: f64,
    pub(crate) volume: i64,
    pub(crate) open_interest: i64,
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct HeaderMap {
    pub(crate) symbol: usize,
    pub(crate) date: usize,
    pub(crate) open: usize,
    pub(crate) high: usize,
    pub(crate) low: usize,
    pub(crate) close: usize,
    pub(crate) volume: usize,
    pub(crate) open_interest: Option<usize>,
}

#[derive(Clone, Copy, Debug)]
pub(crate) enum DateFormat {
    Auto,
    YyyyMmDdCompact,
    YyyyDashMmDashDd,
    YyyySlashMmSlashDd,
    DdDashMmDashYyyy,
    DdSlashMmSlashYyyy,
    DdMmmYyyy,
}

pub(crate) fn default_header_map() -> HeaderMap {
    HeaderMap {
        symbol: 0,
        date: 1,
        open: 2,
        high: 3,
        low: 4,
        close: 5,
        volume: 6,
        open_interest: None,
    }
}

pub(crate) fn build_header_map(headers: &[String]) -> HeaderMap {
    let mut map = default_header_map();
    for (index, header) in headers.iter().enumerate() {
        let normalized = normalize_header(header);
        if matches!(
            normalized.as_str(),
            "symbol" | "sym" | "ticker" | "scrip" | "script"
        ) {
            map.symbol = index;
        }
        if matches!(
            normalized.as_str(),
            "date" | "dt" | "time" | "timestamp" | "traddt" | "traddate"
        ) {
            map.date = index;
        }
        if matches!(normalized.as_str(), "open" | "o" | "openprice") {
            map.open = index;
        }
        if matches!(normalized.as_str(), "high" | "h" | "highprice") {
            map.high = index;
        }
        if matches!(normalized.as_str(), "low" | "l" | "lowprice") {
            map.low = index;
        }
        if matches!(
            normalized.as_str(),
            "close" | "c" | "closeprice" | "ltp" | "last"
        ) {
            map.close = index;
        }
        if matches!(
            normalized.as_str(),
            "volume" | "vol" | "v" | "qty" | "tottrdqty" | "quantity"
        ) {
            map.volume = index;
        }
        if matches!(
            normalized.as_str(),
            "oi" | "openint" | "openinterest" | "openinterestval"
        ) {
            map.open_interest = Some(index);
        }
    }
    map
}

pub(crate) fn parse_row(
    fields: &[String],
    map: HeaderMap,
    exchange: &str,
    explicit_format: DateFormat,
) -> AppResult<ParsedRow> {
    let symbol = required(fields.get(map.symbol), "symbol")?.to_uppercase();
    let date = normalize_date(required(fields.get(map.date), "date")?, explicit_format)?;
    let open_interest = if let Some(idx) = map.open_interest {
        parse_number(fields.get(idx), "open_interest")
            .unwrap_or(0.0)
            .round() as i64
    } else {
        0
    };

    Ok(ParsedRow {
        symbol,
        exchange: exchange.to_string(),
        date,
        open: parse_number(fields.get(map.open), "open")?,
        high: parse_number(fields.get(map.high), "high")?,
        low: parse_number(fields.get(map.low), "low")?,
        close: parse_number(fields.get(map.close), "close")?,
        volume: parse_number(fields.get(map.volume), "volume")?.round() as i64,
        open_interest,
    })
}

pub(crate) fn parse_number(value: Option<&String>, label: &str) -> AppResult<f64> {
    let normalized = required(value, label)?.replace(',', "");
    normalized
        .parse::<f64>()
        .map_err(|_| format!("Invalid {label} value: {normalized}"))
}

pub(crate) fn required(value: Option<&String>, label: &str) -> AppResult<String> {
    let normalized = value.map(|value| value.trim()).unwrap_or("");
    if normalized.is_empty() {
        return Err(format!("Missing {label} value"));
    }
    Ok(normalized.to_string())
}

pub(crate) fn normalize_date(value: String, explicit_format: DateFormat) -> AppResult<String> {
    let format = match explicit_format {
        DateFormat::Auto => infer_date_format(&value),
        other => other,
    };
    match format {
        DateFormat::YyyyMmDdCompact
            if value.len() == 8 && value.chars().all(|ch| ch.is_ascii_digit()) =>
        {
            Ok(format!(
                "{}-{}-{}",
                &value[0..4],
                &value[4..6],
                &value[6..8]
            ))
        }
        DateFormat::YyyyDashMmDashDd if is_iso_date(&value) => Ok(value),
        DateFormat::YyyySlashMmSlashDd if is_slash_iso_date(&value) => Ok(value.replace('/', "-")),
        DateFormat::DdDashMmDashYyyy if matches_day_first_date(&value, '-') => {
            let parts = value.split('-').collect::<Vec<_>>();
            Ok(format!("{}-{}-{}", parts[2], parts[1], parts[0]))
        }
        DateFormat::DdSlashMmSlashYyyy if matches_day_first_date(&value, '/') => {
            let parts = value.split('/').collect::<Vec<_>>();
            Ok(format!("{}-{}-{}", parts[2], parts[1], parts[0]))
        }
        DateFormat::DdMmmYyyy => {
            let parts = value.split('-').collect::<Vec<_>>();
            if parts.len() != 3 {
                return Err(format!("Unsupported date format: {value}"));
            }
            Ok(format!(
                "{}-{}-{}",
                parts[2],
                month_name_to_number(parts[1])?,
                parts[0]
            ))
        }
        _ => Err(format!("Unsupported date format: {value}")),
    }
}

pub(crate) fn infer_date_format(value: &str) -> DateFormat {
    if value.len() == 8 && value.chars().all(|ch| ch.is_ascii_digit()) {
        return DateFormat::YyyyMmDdCompact;
    }
    if is_iso_date(value) {
        return DateFormat::YyyyDashMmDashDd;
    }
    if is_slash_iso_date(value) {
        return DateFormat::YyyySlashMmSlashDd;
    }
    if matches_day_first_date(value, '-') {
        return DateFormat::DdDashMmDashYyyy;
    }
    if matches_day_first_date(value, '/') {
        return DateFormat::DdSlashMmSlashYyyy;
    }
    if value.len() == 11 && value.matches('-').count() == 2 {
        return DateFormat::DdMmmYyyy;
    }
    DateFormat::YyyyDashMmDashDd
}

pub(crate) fn month_name_to_number(value: &str) -> AppResult<&'static str> {
    match value.trim().to_uppercase().as_str() {
        "JAN" => Ok("01"),
        "FEB" => Ok("02"),
        "MAR" => Ok("03"),
        "APR" => Ok("04"),
        "MAY" => Ok("05"),
        "JUN" => Ok("06"),
        "JUL" => Ok("07"),
        "AUG" => Ok("08"),
        "SEP" => Ok("09"),
        "OCT" => Ok("10"),
        "NOV" => Ok("11"),
        "DEC" => Ok("12"),
        other => Err(format!("Unsupported month token: {other}")),
    }
}

pub(crate) fn is_iso_date(value: &str) -> bool {
    value.len() == 10
        && value.chars().enumerate().all(|(index, ch)| match index {
            4 | 7 => ch == '-',
            _ => ch.is_ascii_digit(),
        })
}

pub(crate) fn is_slash_iso_date(value: &str) -> bool {
    value.len() == 10
        && value.chars().enumerate().all(|(index, ch)| match index {
            4 | 7 => ch == '/',
            _ => ch.is_ascii_digit(),
        })
}

pub(crate) fn matches_day_first_date(value: &str, separator: char) -> bool {
    value.len() == 10
        && value.chars().enumerate().all(|(index, ch)| match index {
            2 | 5 => ch == separator,
            _ => ch.is_ascii_digit(),
        })
}

pub(crate) fn detect_header(fields: &[String]) -> bool {
    fields.iter().any(|field| {
        matches!(
            normalize_header(field).as_str(),
            "symbol"
                | "sym"
                | "ticker"
                | "scrip"
                | "script"
                | "date"
                | "dt"
                | "time"
                | "timestamp"
                | "traddt"
                | "traddate"
                | "open"
                | "o"
                | "openprice"
                | "high"
                | "h"
                | "highprice"
                | "low"
                | "l"
                | "lowprice"
                | "close"
                | "c"
                | "closeprice"
                | "ltp"
                | "last"
                | "volume"
                | "vol"
                | "v"
                | "qty"
                | "tottrdqty"
                | "quantity"
        )
    })
}

pub(crate) fn normalize_header(value: &str) -> String {
    value
        .to_lowercase()
        .chars()
        .filter(|ch| ch.is_ascii_alphabetic())
        .collect()
}

pub(crate) fn detect_delimiter(line: &str) -> char {
    [',', '\t', ';']
        .into_iter()
        .max_by_key(|candidate| count_delimiter_occurrences(line, *candidate))
        .unwrap_or(',')
}

pub(crate) fn count_delimiter_occurrences(line: &str, delimiter: char) -> usize {
    let mut count = 0;
    let mut in_quotes = false;
    let chars = line.chars().collect::<Vec<_>>();
    let mut index = 0;
    while index < chars.len() {
        let ch = chars[index];
        if ch == '"' {
            if in_quotes && chars.get(index + 1) == Some(&'"') {
                index += 2;
                continue;
            }
            in_quotes = !in_quotes;
            index += 1;
            continue;
        }
        if !in_quotes && ch == delimiter {
            count += 1;
        }
        index += 1;
    }
    count
}

pub(crate) fn split_delimited_line(line: &str, delimiter: char) -> Vec<String> {
    let mut values = Vec::new();
    let mut current = String::new();
    let chars = line.chars().collect::<Vec<_>>();
    let mut in_quotes = false;
    let mut index = 0;

    while index < chars.len() {
        let ch = chars[index];
        if ch == '"' {
            if in_quotes && chars.get(index + 1) == Some(&'"') {
                current.push('"');
                index += 2;
                continue;
            }
            in_quotes = !in_quotes;
            index += 1;
            continue;
        }

        if !in_quotes && ch == delimiter {
            values.push(current);
            current = String::new();
            index += 1;
            continue;
        }

        current.push(ch);
        index += 1;
    }

    values.push(current);
    values
}

pub(crate) fn read_first_non_empty_lines(
    file_path: &Path,
    max_lines: usize,
) -> AppResult<Vec<String>> {
    let file = File::open(file_path).map_err(|error| error.to_string())?;
    first_non_empty_lines(BufReader::new(file), max_lines)
}

/// The first lines that are not blank, from text that is already open.
pub(crate) fn first_non_empty_lines(
    reader: impl BufRead,
    max_lines: usize,
) -> AppResult<Vec<String>> {
    let mut lines = Vec::new();

    for line_result in reader.lines() {
        let line = line_result.map_err(|error| error.to_string())?;
        if line.trim().is_empty() {
            continue;
        }
        lines.push(line);
        if lines.len() >= max_lines {
            break;
        }
    }

    Ok(lines)
}
