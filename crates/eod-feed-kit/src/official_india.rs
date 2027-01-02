//! The official sites of NSE and BSE. The plugins for the daily files and for Corporate
//! Actions of India both download there, and nothing else uses this module.
use reqwest::blocking::Client;
use reqwest::header::{HeaderMap, HeaderValue, ACCEPT, ACCEPT_LANGUAGE, USER_AGENT};
use std::time::Duration as StdDuration;

/// AUD-C-05: largest Bhavcopy or index response body accepted (a normal
/// zipped Bhavcopy is a few MB).
pub const MAX_BHAVCOPY_BODY_BYTES: u64 = 64 * 1024 * 1024;
/// AUD-C-05: largest official corporate-action JSON/text body accepted.
pub const MAX_CORPORATE_ACTION_BODY_BYTES: u64 = 16 * 1024 * 1024;
const MAX_OFFICIAL_REDIRECTS: usize = 3;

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

#[cfg(test)]
mod wave8b_tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::thread;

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
