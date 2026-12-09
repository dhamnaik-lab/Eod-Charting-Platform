use super::types::*;
use reqwest::blocking::Client;
use reqwest::header::{ACCEPT, REFERER};
use std::thread;
use std::time::Duration as StdDuration;

/// Shared, Bhavcopy-independent HTTP primitives live in `crate::http_transport`
/// (P0-D3); re-exported here so existing Bhavcopy callers keep compiling.
pub use crate::http_transport::*;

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

pub fn fetch_candidate_bytes(
    client: &Client,
    url: &str,
    referer: &str,
    retries: usize,
) -> Result<Option<Vec<u8>>, String> {
    let mut backoff_ms = 1_000_u64;
    let mut last_error: Option<String> = None;

    for attempt in 1..=retries {
        let mut request = client.get(url).header(REFERER, referer);
        if url.starts_with(BSE_INDEX_ARCHIVE_API_URL) {
            request = request
                .header(REFERER, BSE_INDEX_ARCHIVE_PAGE_URL)
                .header(ACCEPT, "application/json, text/plain, */*")
                .header("Origin", BSE_BASE_URL);
        }
        match request.send() {
            Ok(response) => {
                let status = response.status();
                if status.is_success() {
                    let bytes = match read_limited_body(response, MAX_BHAVCOPY_BODY_BYTES) {
                        Ok(b) => b,
                        Err(error) => {
                            // An oversized body is a refusal, not a transient fault.
                            if error.starts_with(BODY_TOO_LARGE_PREFIX) {
                                return Err(format!("{error} ({url})"));
                            }
                            last_error = Some(error);
                            if attempt < retries {
                                thread::sleep(StdDuration::from_millis(backoff_ms));
                                backoff_ms *= 2;
                                continue;
                            }
                            return Err(last_error.unwrap());
                        }
                    };
                    return Ok(Some(bytes));
                }
                if status.as_u16() == 404 {
                    return Ok(None);
                }
                if status.as_u16() == 403 {
                    return Err(format!("HTTP 403: source request blocked for {url}"));
                }
                if status.as_u16() == 429 || status.as_u16() >= 500 {
                    last_error = Some(format!("HTTP {}: {}", status.as_u16(), status));
                    if attempt < retries {
                        thread::sleep(StdDuration::from_millis(backoff_ms));
                        backoff_ms *= 2;
                        continue;
                    }
                } else {
                    return Err(format!("HTTP {}: {}", status.as_u16(), status));
                }
            }
            Err(error) => {
                let mut detailed = error.to_string();
                let mut source = std::error::Error::source(&error);
                while let Some(err) = source {
                    detailed.push_str(&format!(" -> {err}"));
                    source = err.source();
                }
                last_error = Some(detailed);
                if attempt < retries {
                    thread::sleep(StdDuration::from_millis(backoff_ms));
                    backoff_ms *= 2;
                    continue;
                }
            }
        }
    }

    Err(last_error.unwrap_or_else(|| format!("Request failed for {url}")))
}

pub fn fetch_candidate_content_bytes(
    client: &Client,
    candidate: &Candidate,
    referer: &str,
    retries: usize,
    trade_date: &str,
) -> Result<Option<Vec<u8>>, String> {
    let Some(download_base) = candidate.bse_download_base else {
        return fetch_candidate_bytes(client, &candidate.url, referer, retries);
    };
    let response_key = candidate
        .bse_response_key
        .ok_or_else(|| "BSE candidate missing response key".to_string())?;
    let Some(api_bytes) = fetch_candidate_bytes(client, &candidate.url, referer, retries)? else {
        return Err("BSE filename discovery endpoint returned HTTP 404.".into());
    };
    let Some(filename) = parse_bse_api_filename(&api_bytes, response_key)? else {
        return Ok(None);
    };
    let (download_url, _) =
        validated_bse_filename_url(download_base, response_key, &filename, trade_date)?;
    fetch_candidate_bytes(client, &download_url, referer, retries)?
        .map(Some)
        .ok_or_else(|| "BSE API referenced a file that returned HTTP 404.".to_string())
}

/// Only an explicitly empty array under the expected key establishes absence.
pub(super) fn parse_bse_api_filename(
    bytes: &[u8],
    response_key: &str,
) -> AppResult<Option<String>> {
    let content = String::from_utf8_lossy(bytes);
    if is_html_response(&content) {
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

pub(super) fn validated_bse_filename_url(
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
    let date = super::calendar::parse_trade_date(trade_date)?;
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

#[cfg(test)]
mod wave8b_tests {

    #[test]
    fn wave8b_url_overrides_must_be_official_https() {
        use crate::bhavcopy::settings::{default_settings, validate_url_overrides};
        let mut settings = default_settings();
        assert!(validate_url_overrides(&settings).is_ok());
        settings.nse_equity_url_override =
            Some("https://nsearchives.nseindia.com/x/{ddmmyyyy}.csv".into());
        assert!(validate_url_overrides(&settings).is_ok());
        for bad in [
            "http://nsearchives.nseindia.com/x.csv",
            "https://example.com/{ddmmyyyy}.csv",
            "https://nseindia.com.evil.example/x.csv",
        ] {
            settings.nse_equity_url_override = Some(bad.into());
            let error = validate_url_overrides(&settings).unwrap_err();
            assert!(error.contains("NSE equity"), "{error}");
        }
        settings.nse_equity_url_override = None;
        settings.bse_index_url_override = Some("http://www.bseindia.com/x.csv".into());
        assert!(validate_url_overrides(&settings)
            .unwrap_err()
            .contains("BSE index"));
        // A stored bad override is skipped when candidates are built.
        let date = chrono::NaiveDate::from_ymd_opt(2026, 11, 24).unwrap();
        let bad = "https://example.com/x.csv".to_string();
        let candidates = crate::bhavcopy::sources::generate_nse_candidates(date, Some(&bad));
        assert!(candidates.iter().all(|c| !c.url.contains("example.com")));
    }
}
