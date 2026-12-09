//! Shared HTTP transport primitives for official NSE/BSE sources.
//!
//! Bhavcopy-independent: approved-host checks, the bounded redirect policy,
//! size-capped body reads, the shared client builder and the session warm-up.
//! `crate::bhavcopy::transport` re-exports these items; `database` imports
//! them from here so it never depends on the Bhavcopy module (P0-D3).
use reqwest::blocking::Client;
use reqwest::header::{HeaderMap, HeaderValue, ACCEPT, ACCEPT_LANGUAGE, USER_AGENT};
use std::thread;
use std::time::Duration as StdDuration;

/// AUD-C-05: largest Bhavcopy or index response body accepted (a normal
/// zipped Bhavcopy is a few MB).
pub const MAX_BHAVCOPY_BODY_BYTES: u64 = 64 * 1024 * 1024;
/// AUD-C-05: largest official corporate-action JSON/text body accepted.
pub const MAX_CORPORATE_ACTION_BODY_BYTES: u64 = 16 * 1024 * 1024;
const MAX_OFFICIAL_REDIRECTS: usize = 3;
pub const BODY_TOO_LARGE_PREFIX: &str = "SOURCE_RESPONSE_TOO_LARGE";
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

pub fn is_html_response(value: &str) -> bool {
    let lowercase = value.trim_start().to_ascii_lowercase();
    lowercase.starts_with("<!doctype") || lowercase.starts_with("<html")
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
}
