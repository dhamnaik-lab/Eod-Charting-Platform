use chrono::NaiveDate;
use csv::StringRecord;
use std::collections::{HashMap, HashSet};
use std::io::Read;

pub fn parse_identity_date(value: &str) -> Result<String, String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Err("Identity date is empty.".to_string());
    }
    let title_case = title_case_month_date(trimmed);
    for candidate in [trimmed.to_string(), title_case] {
        for format in ["%Y-%m-%d", "%d-%b-%Y", "%d-%B-%Y", "%d/%m/%Y"] {
            if let Ok(date) = NaiveDate::parse_from_str(&candidate, format) {
                return Ok(date.format("%Y-%m-%d").to_string());
            }
        }
    }
    Err(format!("Invalid NSE identity date: {value}"))
}

fn title_case_month_date(value: &str) -> String {
    value
        .split('-')
        .map(|part| {
            if part.chars().any(|ch| ch.is_ascii_alphabetic()) {
                let lower = part.to_ascii_lowercase();
                let mut chars = lower.chars();
                match chars.next() {
                    Some(first) => format!("{}{}", first.to_ascii_uppercase(), chars.as_str()),
                    None => part.to_string(),
                }
            } else {
                part.to_string()
            }
        })
        .collect::<Vec<_>>()
        .join("-")
}

#[derive(Clone, Debug)]
pub struct NseSecurityMasterRow {
    pub symbol: String,
    pub company_name: Option<String>,
    pub isin: Option<String>,
    pub series: Option<String>,
}

pub fn load_security_master_rows_from_reader<R: Read>(
    reader: &mut csv::Reader<R>,
    source_label: &str,
    allowed_series: Option<&HashSet<String>>,
    normalize_symbol: impl Fn(&str) -> Result<String, String>,
) -> Result<Vec<NseSecurityMasterRow>, String> {
    let headers = reader.headers().map_err(|error| error.to_string())?.clone();
    let header_map = build_header_map(&headers);
    let mut rows = Vec::new();

    for record in reader.records() {
        let record = record.map_err(|error| error.to_string())?;
        let raw_symbol = pick_field(&header_map, &record, &["symbol"])
            .ok_or_else(|| format!("Missing security master symbol in {}", source_label))?;
        let symbol = normalize_symbol(&raw_symbol)?;
        let series =
            pick_field(&header_map, &record, &["series"]).map(|value| value.to_ascii_uppercase());
        if let Some(allowed) = allowed_series {
            let Some(series_value) = series.as_ref() else {
                continue;
            };
            if !allowed.contains(series_value) {
                continue;
            }
        }
        rows.push(NseSecurityMasterRow {
            symbol,
            company_name: pick_field(&header_map, &record, &["nameofcompany"]),
            isin: pick_field(&header_map, &record, &["isinnumber"]),
            series,
        });
    }

    Ok(rows)
}

pub fn build_header_map(headers: &StringRecord) -> HashMap<String, usize> {
    headers
        .iter()
        .enumerate()
        .map(|(index, header)| (normalize_header(header), index))
        .collect()
}

pub fn pick_field(
    header_map: &HashMap<String, usize>,
    record: &StringRecord,
    candidates: &[&str],
) -> Option<String> {
    candidates.iter().find_map(|candidate| {
        header_map
            .get(*candidate)
            .and_then(|index| record.get(*index))
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string)
    })
}

pub fn normalize_header(value: &str) -> String {
    value
        .chars()
        .filter(|ch| ch.is_ascii_alphanumeric())
        .flat_map(|ch| ch.to_lowercase())
        .collect()
}
