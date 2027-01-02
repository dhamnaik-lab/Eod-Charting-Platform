//! Downloads with a limit, for the official files of any market.
use reqwest::blocking::Client;
use std::thread;
use std::time::Duration as StdDuration;

pub const BODY_TOO_LARGE_PREFIX: &str = "SOURCE_RESPONSE_TOO_LARGE";
/// A body that broke off mid-transfer; callers may retry it once like before.
pub const BODY_READ_FAILED_PREFIX: &str = "SOURCE_BODY_READ_FAILED";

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
}
