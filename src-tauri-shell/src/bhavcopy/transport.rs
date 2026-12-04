use super::types::*;
use reqwest::blocking::Client;
use reqwest::header::{HeaderMap, HeaderValue, ACCEPT, ACCEPT_LANGUAGE, REFERER, USER_AGENT};
use std::thread;
use std::time::Duration as StdDuration;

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

/// AUD-C-05: largest Bhavcopy or index response body accepted (a normal
/// zipped Bhavcopy is a few MB).
pub const MAX_BHAVCOPY_BODY_BYTES: u64 = 64 * 1024 * 1024;
/// AUD-C-05: largest official corporate-action JSON/text body accepted.
pub const MAX_CORPORATE_ACTION_BODY_BYTES: u64 = 16 * 1024 * 1024;
const MAX_OFFICIAL_REDIRECTS: usize = 3;
const BODY_TOO_LARGE_PREFIX: &str = "SOURCE_RESPONSE_TOO_LARGE";
/// A body that broke off mid-transfer; callers may retry it once like before.
pub const BODY_READ_FAILED_PREFIX: &str = "SOURCE_BODY_READ_FAILED";

/// AUD-C-05 / C-06 / F-02: official sources are https on nseindia.com or
/// bseindia.com (and their subdomains) only.
pub fn is_approved_official_url(url: &reqwest::Url) -> bool {
    if url.scheme() != "https" {
        return false;
    }
    let Some(host) = url.host_str() else {
        return false;
    };
    let host = host.to_ascii_lowercase();
    ["nseindia.com", "bseindia.com"]
        .iter()
        .any(|domain| host == *domain || host.ends_with(&format!(".{domain}")))
}

pub fn is_approved_official_url_text(url: &str) -> bool {
    reqwest::Url::parse(url.trim())
        .map(|parsed| is_approved_official_url(&parsed))
        .unwrap_or(false)
}

/// At most three redirects, each to an approved official https host.
pub fn official_redirect_policy() -> reqwest::redirect::Policy {
    reqwest::redirect::Policy::custom(|attempt| {
        if attempt.previous().len() >= MAX_OFFICIAL_REDIRECTS {
            attempt.error("too many redirects from an official source")
        } else if !is_approved_official_url(attempt.url()) {
            attempt.error("redirect to a host that is not an approved official source")
        } else {
            attempt.follow()
        }
    })
}

/// Reads a response body, refusing more than `limit` bytes. The declared
/// `Content-Length` is checked first; the stream is then capped at `limit + 1`
/// so a missing or false length cannot exhaust memory.
pub fn read_limited_body(
    mut response: reqwest::blocking::Response,
    limit: u64,
) -> Result<Vec<u8>, String> {
    use std::io::Read;
    if response
        .content_length()
        .is_some_and(|length| length > limit)
    {
        return Err(format!(
            "{BODY_TOO_LARGE_PREFIX}: the source declared more than {limit} bytes."
        ));
    }
    let mut body = Vec::new();
    (&mut response)
        .take(limit + 1)
        .read_to_end(&mut body)
        .map_err(|error| {
            let mut detail = error.to_string();
            let mut source = std::error::Error::source(&error);
            while let Some(cause) = source {
                detail.push_str(&format!(" -> {cause}"));
                source = cause.source();
            }
            format!("{BODY_READ_FAILED_PREFIX}: {detail}")
        })?;
    if body.len() as u64 > limit {
        return Err(format!(
            "{BODY_TOO_LARGE_PREFIX}: the source sent more than {limit} bytes."
        ));
    }
    Ok(body)
}

pub fn read_limited_text(
    response: reqwest::blocking::Response,
    limit: u64,
) -> Result<String, String> {
    read_limited_body(response, limit).map(|body| String::from_utf8_lossy(&body).into_owned())
}

pub fn create_http_client() -> Result<Client, String> {
    let mut headers = HeaderMap::new();
    headers.insert(
        USER_AGENT,
        HeaderValue::from_static(
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36",
        ),
    );
    headers.insert(
        ACCEPT,
        HeaderValue::from_static(
            "application/json,text/csv,application/zip,text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        ),
    );
    headers.insert(ACCEPT_LANGUAGE, HeaderValue::from_static("en-US,en;q=0.9"));
    Client::builder()
        .default_headers(headers)
        .http1_only()
        .pool_idle_timeout(StdDuration::from_secs(10))
        .pool_max_idle_per_host(4)
        .cookie_store(true)
        .redirect(official_redirect_policy())
        .timeout(StdDuration::from_secs(30))
        .build()
        .map_err(|error| error.to_string())
}

pub fn warm_session(client: &Client, base_url: &str) {
    if client.get(base_url).send().is_err() {
        thread::sleep(StdDuration::from_millis(150));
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

pub fn is_html_response(value: &str) -> bool {
    let lowercase = value.trim_start().to_ascii_lowercase();
    lowercase.starts_with("<!doctype") || lowercase.starts_with("<html")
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
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    fn serve_once(response: Vec<u8>) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut request = [0_u8; 1024];
                let _ = stream.read(&mut request);
                let _ = stream.write_all(&response);
            }
        });
        format!("http://{address}/")
    }

    fn plain_client() -> Client {
        Client::builder().build().unwrap()
    }

    #[test]
    fn wave8b_only_https_official_hosts_are_approved() {
        for ok in [
            "https://www.nseindia.com/x",
            "https://nsearchives.nseindia.com/content/a.csv",
            "https://api.bseindia.com/BseIndiaAPI/api/x",
            "https://www.bseindia.com/",
        ] {
            assert!(is_approved_official_url_text(ok), "{ok}");
        }
        for bad in [
            "http://www.nseindia.com/x",
            "https://nseindia.com.evil.example/x",
            "https://evilnseindia.com/x",
            "https://example.com/bseindia.com",
            "ftp://www.nseindia.com/x",
            "not a url",
        ] {
            assert!(!is_approved_official_url_text(bad), "{bad}");
        }
    }

    #[test]
    fn wave8b_body_limit_accepts_small_and_refuses_large_bodies() {
        let small = serve_once(
            b"HTTP/1.1 200 OK\r\nContent-Length: 5\r\nConnection: close\r\n\r\nhello".to_vec(),
        );
        let body = read_limited_body(plain_client().get(small).send().unwrap(), 100).unwrap();
        assert_eq!(body, b"hello");

        let declared = serve_once(
            b"HTTP/1.1 200 OK\r\nContent-Length: 1000\r\nConnection: close\r\n\r\nshort".to_vec(),
        );
        let error =
            read_limited_body(plain_client().get(declared).send().unwrap(), 100).unwrap_err();
        assert!(error.starts_with(BODY_TOO_LARGE_PREFIX), "{error}");

        let mut streamed = b"HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n".to_vec();
        streamed.extend(std::iter::repeat(b'x').take(500));
        let undeclared = serve_once(streamed);
        let error =
            read_limited_body(plain_client().get(undeclared).send().unwrap(), 100).unwrap_err();
        assert!(error.starts_with(BODY_TOO_LARGE_PREFIX), "{error}");
    }

    #[test]
    fn wave8b_redirects_stop_at_unapproved_hosts() {
        let target = serve_once(
            b"HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:9/\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                .to_vec(),
        );
        let client = Client::builder()
            .redirect(official_redirect_policy())
            .build()
            .unwrap();
        let error = client.get(target).send().unwrap_err();
        assert!(error.is_redirect(), "{error}");
    }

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
