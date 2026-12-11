//! Pure NIFTY historical backfill parsing, OHLC validation, and corroboration logic.

use crate::config::NseIndexHistoryResponse;
use crate::csv_helpers::map_index_symbol;
use chrono::NaiveDate;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};

pub const NIFTY_LAUNCH_DATE: &str = "1996-04-22";
pub const NIFTY_ALIASES: [&str; 4] = ["NIFTY", "NIFTY50", "CNXNIFTY", "SPCNXNIFTY"];

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NiftyHistoryInput {
    pub file_path: Option<String>,
    pub from_date: String,
    pub to_date: String,
    /// False means local review only, never a trust assertion.
    pub verify_official: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryRow {
    pub date: String,
    pub original_name: String,
    pub open: Option<f64>,
    pub high: Option<f64>,
    pub low: Option<f64>,
    pub close: Option<f64>,
    pub volume: Option<u64>,
    pub status: String,
    pub reason: String,
}

impl HistoryRow {
    pub fn prices(&self) -> Option<[f64; 4]> {
        Some([self.open?, self.high?, self.low?, self.close?])
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NiftyHistoryPreview {
    pub token: String,
    pub database_path: String,
    pub source_sha256: String,
    pub official_sha256: Option<String>,
    pub source_url: Option<String>,
    pub source_rows: usize,
    pub ready: usize,
    pub existing: usize,
    pub conflicts: usize,
    pub held: usize,
    pub rejected: usize,
    pub close_only: usize,
    pub status: String,
    pub certification_scope: String,
    pub evidence_path: String,
    pub rows: Vec<HistoryRow>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NiftyHistoryApplyInput {
    pub token: String,
    pub approved: bool,
}

pub fn validate_ohlc(p: [f64; 4]) -> Result<(), String> {
    if p.iter()
        .any(|v| !v.is_finite() || *v <= 0.0 || *v > 1_000_000_000.0)
    {
        return Err("Prices must be positive, finite and representable".into());
    }
    let [o, h, l, c] = p;
    if h < o.max(c).max(l) || l > o.min(c).min(h) {
        return Err("Invalid OHLC relationships".into());
    }
    Ok(())
}

pub fn historical_date(value: &str) -> Result<String, String> {
    for format in ["%Y-%m-%d", "%d %b %Y", "%d-%b-%Y", "%d-%m-%Y", "%Y%m%d"] {
        if let Ok(date) = NaiveDate::parse_from_str(value.trim(), format) {
            return Ok(date.format("%Y-%m-%d").to_string());
        }
    }
    Err(format!("Invalid historical date: {value}"))
}

pub fn optional_number(value: &str) -> Result<Option<f64>, String> {
    let v = value.trim();
    if ["", "-", "NA", "N/A", "NULL"].contains(&v.to_ascii_uppercase().as_str()) {
        return Ok(None);
    }
    let number = v
        .replace(',', "")
        .parse::<f64>()
        .map_err(|_| format!("Invalid numeric value: {v}"))?;
    if !number.is_finite() || number <= 0.0 || number > 1_000_000_000.0 {
        return Err(format!("Invalid price: {v}"));
    }
    Ok(Some(number))
}

pub fn parse_local(bytes: &[u8], today: &str) -> Result<Vec<HistoryRow>, String> {
    let text = std::str::from_utf8(bytes)
        .map_err(|_| "Historical CSV must be UTF-8")?
        .trim_start_matches('\u{feff}');
    let mut reader = csv::ReaderBuilder::new()
        .trim(csv::Trim::All)
        .from_reader(text.as_bytes());
    let headers = reader.headers().map_err(|e| e.to_string())?.clone();
    let column = |names: &[&str]| {
        headers
            .iter()
            .position(|h| names.iter().any(|n| h.eq_ignore_ascii_case(n)))
    };
    let name = column(&["Index Name", "Index_Name", "Symbol"])
        .ok_or("CSV must identify Index Name or Symbol explicitly")?;
    let date = column(&["Date", "Index Date", "Timestamp"]).ok_or("CSV missing Date")?;
    let cols = ["Open", "High", "Low", "Close"]
        .map(|n| column(&[n]).ok_or_else(|| format!("CSV missing {n}")));
    let [o, h, l, c] = cols;
    let cols = [o?, h?, l?, c?];
    let vol = column(&["Volume", "Total Traded Quantity"]);
    let mut rows = Vec::new();
    for (i, record) in reader.records().enumerate() {
        let r = record.map_err(|e| format!("CSV row {}: {e}", i + 2))?;
        let mut row = HistoryRow {
            date: r[date].into(),
            original_name: r[name].into(),
            open: None,
            high: None,
            low: None,
            close: None,
            volume: None,
            status: "HOLD".into(),
            reason: "Not verified against an official source".into(),
        };
        let parsed = (|| -> Result<(), String> {
            row.date = historical_date(&r[date])?;
            if row.date.as_str() < "1990-07-03" || row.date.as_str() > today {
                return Err("Date outside supported history or in the future".into());
            }
            if map_index_symbol(&row.original_name) != "NIFTY" {
                return Err("Only explicit NIFTY 50 aliases are supported".into());
            }
            row.open = optional_number(&r[cols[0]])?;
            row.high = optional_number(&r[cols[1]])?;
            row.low = optional_number(&r[cols[2]])?;
            row.close = optional_number(&r[cols[3]])?;
            if row.close.is_none() {
                return Err("Missing Close".into());
            }
            if let Some(p) = row.prices() {
                validate_ohlc(p)?;
            } else if [row.open, row.high, row.low].iter().any(Option::is_some) {
                return Err("Partially missing OHLC".into());
            }
            if let Some(v) = vol {
                let raw = r[v].replace(',', "");
                if !["", "-", "NA", "N/A"].contains(&raw.as_str()) {
                    let parsed = raw
                        .parse::<u64>()
                        .map_err(|_| "Volume must be a nonnegative integer")?;
                    if parsed > i64::MAX as u64 {
                        return Err("Volume exceeds storage limit".into());
                    }
                    // Source zero means unknown for an index; never invent volume.
                    row.volume = (parsed > 0).then_some(parsed);
                }
            }
            Ok(())
        })();
        if let Err(error) = parsed {
            row.status = "REJECTED".into();
            row.reason = error;
        }
        rows.push(row);
    }
    if rows.is_empty() {
        return Err("No historical observations in CSV".into());
    }
    mark_duplicates(&mut rows);
    Ok(rows)
}

pub fn mark_duplicates(rows: &mut [HistoryRow]) {
    let mut counts = HashMap::new();
    for row in rows.iter() {
        *counts.entry(row.date.clone()).or_insert(0usize) += 1;
    }
    for row in rows {
        if counts[&row.date] > 1 {
            row.status = "REJECTED".into();
            row.reason = "Duplicate date; retain and resolve all observations before import".into();
        }
    }
}

pub fn parse_official(
    bytes: &[u8],
    from: &str,
    to: &str,
    today: &str,
) -> Result<Vec<HistoryRow>, String> {
    let response: NseIndexHistoryResponse =
        serde_json::from_slice(bytes).map_err(|e| format!("NSE response schema error: {e}"))?;
    if response.error.unwrap_or(false) {
        return Err(response
            .show_message
            .unwrap_or("NSE API returned an error".into()));
    }
    let records = response
        .data
        .ok_or("NSE response missing data; availability is unknown")?;
    let mut rows = Vec::new();
    for record in records {
        let name = record
            .index_name
            .ok_or("NSE response missing index identity")?;
        if map_index_symbol(&name) != "NIFTY" {
            return Err(format!("Unexpected NSE index identity: {name}"));
        }
        let date = historical_date(&record.timestamp.ok_or("NSE response missing date")?)?;
        if date.as_str() < from || date.as_str() > to || date.as_str() > today {
            return Err("NSE returned a date outside the requested range".into());
        }
        let mut row = HistoryRow {
            date,
            original_name: name,
            open: record.open,
            high: record.high,
            low: record.low,
            close: record.close,
            volume: None,
            status: "HOLD".into(),
            reason: String::new(),
        };
        // Observed in pre-base history and 1996-10-30: zero marks an
        // unavailable O/H/L field. Retain other observed fields without filling it.
        row.open = row.open.filter(|v| *v != 0.0);
        row.high = row.high.filter(|v| *v != 0.0);
        row.low = row.low.filter(|v| *v != 0.0);
        if [row.open, row.high, row.low]
            .iter()
            .flatten()
            .any(|v| !v.is_finite() || *v <= 0.0)
        {
            return Err("Invalid official price".into());
        }
        if let Some(v) = record.traded_qty {
            if !v.is_finite() || v < 0.0 || v.fract() != 0.0 || v >= i64::MAX as f64 {
                return Err("Invalid official volume".into());
            }
            row.volume = (v > 0.0).then_some(v as u64);
        }
        if row.close.is_none_or(|v| !v.is_finite() || v <= 0.0) {
            return Err("Invalid official Close".into());
        }
        if let Some(p) = row.prices() {
            validate_ohlc(p)?;
        }
        rows.push(row);
    }
    mark_duplicates(&mut rows);
    if rows.iter().any(|r| r.status == "REJECTED") {
        return Err("Official response contains duplicate dates".into());
    }
    if rows.is_empty() {
        return Err(
            "NSE returned no observations; this does not prove a holiday or unavailable history"
                .into(),
        );
    }
    Ok(rows)
}

pub fn verify_rows(rows: &mut [HistoryRow], official: &[HistoryRow]) -> Vec<HistoryRow> {
    let by_date: BTreeMap<_, _> = official.iter().map(|r| (r.date.as_str(), r)).collect();
    let mut verified = Vec::new();
    for row in rows {
        if row.status == "REJECTED" {
            continue;
        }
        // Close-only conflicts still matter even though candle admission is held.
        if let Some(reference) = by_date.get(row.date.as_str()) {
            let local = [row.open, row.high, row.low, row.close];
            let remote = [
                reference.open,
                reference.high,
                reference.low,
                reference.close,
            ];
            if local
                .iter()
                .zip(remote)
                .any(|(a, b)| a.is_some() && b.is_some() && *a != b)
            {
                row.status = "CONFLICT".into();
                row.reason =
                    "Local and official prices disagree; both observations retained in evidence"
                        .into();
                continue;
            }
        }
        if row.prices().is_none() {
            row.reason =
                "Incomplete OHLC: observed fields retained; candle and analytics integration HOLD"
                    .into();
            continue;
        }
        if row.date.as_str() < NIFTY_LAUNCH_DATE {
            row.reason = "Pre-launch reconstructed OHLC: analytics integration HOLD".into();
            continue;
        }
        let Some(reference) = by_date.get(row.date.as_str()) else {
            row.reason = "No official corroboration for this date; HOLD".into();
            continue;
        };
        if row.prices() != reference.prices()
            || (row.volume.is_some() && row.volume != reference.volume)
        {
            row.status = "CONFLICT".into();
            row.reason =
                "Local and official observations disagree; both retained in evidence".into();
            continue;
        }
        row.status = "READY".into();
        row.reason =
            "Officially corroborated OHLC for this date; coverage completeness is not certified"
                .into();
        verified.push(row.clone());
    }
    verified
}

pub fn validate_window(input: &NiftyHistoryInput, today: &str) -> Result<(), String> {
    let from =
        NaiveDate::parse_from_str(&input.from_date, "%Y-%m-%d").map_err(|e| e.to_string())?;
    let to = NaiveDate::parse_from_str(&input.to_date, "%Y-%m-%d").map_err(|e| e.to_string())?;
    if from > to || input.from_date.as_str() < "1990-07-03" || input.to_date.as_str() > today {
        return Err("Select a valid historical range ending no later than today".into());
    }
    if input.verify_official && (to - from).num_days() > 365 {
        return Err(
            "Official verification is limited to 366 calendar days per explicit request".into(),
        );
    }
    if input.file_path.is_none() && !input.verify_official {
        return Err("Select a local file or request official acquisition".into());
    }
    Ok(())
}
