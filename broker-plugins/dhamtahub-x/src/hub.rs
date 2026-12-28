//! The connection to DhamTaHub-X: plain web requests to this PC, and nowhere
//! else. Its guide is `docs/CONNECT_AN_APP.md` in DhamTaHub-X.
//!
//! The requests are HTTP/1.0. The answer then ends with the connection and is
//! not sent in chunks, so this needs no library.

use std::io::{ErrorKind, Read, Write};
use std::net::{Ipv4Addr, TcpStream};
use std::time::{Duration, Instant};

use serde::de::DeserializeOwned;
use serde::Deserialize;

pub const USUAL_PORT: u16 = 4510;

const CONNECT: Duration = Duration::from_secs(3);
/// How soon it is noticed that nobody waits any more.
const LOOK_AGAIN: Duration = Duration::from_millis(250);
const PART: usize = 64 * 1024;
const LONGEST_HEAD: usize = 64 * 1024;
/// History of many years is far below.
const LONGEST_ANSWER: usize = 256 * 1024 * 1024;

const NOT_OPEN: &str = "DhamTaHub-X does not answer. Open it, and switch on \"Let other apps connect\" there under Settings, Other Apps. If its port was changed, choose Forget login… here and log in again.";
const TOO_SLOW: &str = "DhamTaHub-X is open, but it did not answer in time. Its list of symbols can take half a minute after the first login of a day. Try again then.";
const NOT_THE_HUB: &str = "Another program answers on this port, or DhamTaHub-X has a version that is not known here. Its port is shown under Settings, Other Apps. If it was changed, choose Forget login… here and log in again.";
const WRONG_KEY: &str = "DhamTaHub-X does not know this key. Add EOD Chart there under Settings, Other Apps, and paste the key that it shows.";
pub const BROKE: &str = "The connection to DhamTaHub-X has ended.";

/// Why something did not work, fit to be shown to the user.
pub struct Problem {
    pub wrong_key: bool,
    pub text: String,
}

impl From<String> for Problem {
    fn from(text: String) -> Self {
        Self {
            wrong_key: false,
            text,
        }
    }
}

impl From<&str> for Problem {
    fn from(text: &str) -> Self {
        text.to_string().into()
    }
}

/// `/v1/status`.
#[derive(Deserialize)]
pub struct Status {
    /// `None` when no broker gives live prices there.
    pub broker: Option<String>,
    pub connected: bool,
    pub symbols_allowed: usize,
}

#[derive(Deserialize)]
struct Refusal {
    error: String,
    message: String,
}

/// Where DhamTaHub-X is, and the key for it. The key goes into one header.
#[derive(Clone)]
pub struct Hub {
    pub port: u16,
    pub key: String,
}

impl Hub {
    /// Without a port, it is the usual one.
    pub fn new(key: &str, port: &str) -> Result<Self, String> {
        let (key, port) = (key.trim(), port.trim());
        if key.is_empty() {
            return Err("Paste the key that DhamTaHub-X shows.".to_string());
        }
        // A key with a line end could add a header of its own.
        if !key.bytes().all(|byte| byte.is_ascii_graphic()) {
            return Err(WRONG_KEY.to_string());
        }
        let port = match port {
            "" => Some(USUAL_PORT),
            port => port.parse().ok().filter(|port| *port >= 1024),
        };
        Ok(Self {
            port: port.ok_or("The port has to be a number from 1024 to 65535.")?,
            key: key.to_string(),
        })
    }

    pub fn status(&self, until: Instant) -> Result<Status, Problem> {
        self.read("/v1/status", until)
    }

    /// Asks for one whole answer.
    pub fn read<T: DeserializeOwned>(&self, path: &str, until: Instant) -> Result<T, Problem> {
        let body = self.open(path, until, &|| false)?.rest(until)?;
        serde_json::from_slice(&body).map_err(|_| NOT_THE_HUB.into())
    }

    /// Sends a request and waits for the beginning of its answer. A refusal is
    /// an error. It gives up soon after `given_up` says so.
    pub fn open(
        &self,
        path: &str,
        until: Instant,
        given_up: &dyn Fn() -> bool,
    ) -> Result<Answer, Problem> {
        let not_open = |_| Problem::from(NOT_OPEN);
        let place = (Ipv4Addr::LOCALHOST, self.port).into();
        let mut stream = TcpStream::connect_timeout(&place, CONNECT).map_err(not_open)?;
        let request = format!(
            "GET {path} HTTP/1.0\r\nHost: 127.0.0.1:{}\r\nAuthorization: Bearer {}\r\n\r\n",
            self.port, self.key
        );
        stream
            .set_read_timeout(Some(LOOK_AGAIN))
            .and_then(|()| stream.set_write_timeout(Some(CONNECT)))
            .and_then(|()| stream.write_all(request.as_bytes()))
            .map_err(not_open)?;
        let mut answer = Answer {
            stream,
            waiting: Vec::new(),
        };
        let status = loop {
            if let Some(status) = answer.take_head()? {
                break status;
            }
            if answer.waiting.len() > LONGEST_HEAD {
                return Err(NOT_THE_HUB.into());
            }
            answer.wait(until, given_up)?;
        };
        if status == 200 {
            return Ok(answer);
        }
        let body = answer.rest(until)?;
        let refusal: Refusal = serde_json::from_slice(&body).map_err(|_| NOT_THE_HUB)?;
        Err(if refusal.error == "wrong_key" {
            Problem {
                wrong_key: true,
                text: WRONG_KEY.to_string(),
            }
        } else {
            // It never has the key in it. This makes sure.
            refusal.message.replace(&self.key, "***").into()
        })
    }
}

/// An answer that is still coming.
pub struct Answer {
    stream: TcpStream,
    /// What has come and is not used yet.
    pub waiting: Vec<u8>,
}

impl Answer {
    /// Waits a moment for more. `None` when nothing came, and false at the end.
    pub fn more(&mut self) -> Result<Option<bool>, Problem> {
        let mut part = [0; PART];
        match self.stream.read(&mut part) {
            Ok(count) => {
                self.waiting.extend_from_slice(&part[..count]);
                Ok(Some(count > 0))
            }
            Err(error) => match error.kind() {
                ErrorKind::WouldBlock | ErrorKind::TimedOut | ErrorKind::Interrupted => Ok(None),
                _ => Err(BROKE.into()),
            },
        }
    }

    /// The status of the answer, once its head is complete. The head is gone
    /// from `waiting` then.
    fn take_head(&mut self) -> Result<Option<u16>, Problem> {
        let end = self.waiting.windows(4).position(|four| four == b"\r\n\r\n");
        let Some(end) = end else { return Ok(None) };
        let status = std::str::from_utf8(&self.waiting[..end])
            .ok()
            .filter(|head| head.starts_with("HTTP/1."))
            .and_then(|head| head.split(' ').nth(1)?.parse().ok())
            .ok_or(NOT_THE_HUB)?;
        self.waiting.drain(..end + 4);
        Ok(Some(status))
    }

    fn wait(&mut self, until: Instant, given_up: &dyn Fn() -> bool) -> Result<(), Problem> {
        while Instant::now() < until && !given_up() {
            match self.more()? {
                None => {}
                Some(true) => return Ok(()),
                Some(false) => return Err(BROKE.into()),
            }
        }
        Err(TOO_SLOW.into())
    }

    fn rest(mut self, until: Instant) -> Result<Vec<u8>, Problem> {
        loop {
            match self.more()? {
                Some(false) => return Ok(self.waiting),
                _ if Instant::now() >= until => return Err(TOO_SLOW.into()),
                _ if self.waiting.len() > LONGEST_ANSWER => return Err(NOT_THE_HUB.into()),
                _ => {}
            }
        }
    }
}

/// A name as it may be in an address.
pub fn in_address(name: &str) -> String {
    let mut text = String::with_capacity(name.len());
    for byte in name.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'.' | b'_') {
            text.push(char::from(byte));
        } else {
            text.push_str(&format!("%{byte:02X}"));
        }
    }
    text
}

#[cfg(test)]
mod tests {
    use super::{in_address, Hub};

    #[test]
    fn a_key_and_a_port_are_looked_at_before_they_are_used() {
        for (key, port) in [
            ("k", ""),
            (" k ", " 4511 "),
            ("dthx_a-b_c", "1024"),
            ("k", "65535"),
        ] {
            assert!(Hub::new(key, port).is_ok(), "{key} {port}");
        }
        for (key, port) in [
            ("", ""),
            ("a b", ""),
            ("a\r\nX: 1", ""),
            ("ключ", ""),
            ("k", "80"),
            ("k", "65536"),
            ("k", "x"),
            ("k", "-1"),
        ] {
            assert!(Hub::new(key, port).is_err(), "{key} {port}");
        }
    }

    #[test]
    fn a_name_cannot_change_the_address() {
        assert_eq!(in_address("NIFTY-29DEC2026-FUT"), "NIFTY-29DEC2026-FUT");
        assert_eq!(in_address("A&B C,é"), "A%26B%20C%2C%C3%A9");
    }
}
