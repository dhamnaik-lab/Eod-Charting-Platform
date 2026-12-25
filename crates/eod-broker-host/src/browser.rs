//! A login page in the user's browser, and the way back.
//!
//! The broker sends the browser to an address on this PC when the user has
//! logged in. The app listens there, only during such a login and only for
//! this PC, and hands the whole address to the broker's program. Nothing of
//! it is written or shown.

use std::io::{ErrorKind, Read, Write};
use std::net::{Ipv4Addr, Ipv6Addr, TcpListener, TcpStream};
use std::time::{Duration, Instant};

use eod_plugin_sdk::broker::BrokerSecretV1;

const MAX_ADDRESS_BYTES: usize = 8 * 1024;
const MAX_REQUEST_BYTES: usize = 64 * 1024;
const MAX_VISITORS: usize = 32;
/// Browsers open connections that they may never use.
const VISITOR_TIME: Duration = Duration::from_secs(10);

const DONE_PAGE: &str = "<!doctype html><meta charset=\"utf-8\"><title>EOD Chart</title><p>The login came back to EOD Chart. You can close this page.</p>";

/// The host of a login page, for the user to see. `None` when the address is
/// not one the app opens: it has to be `https`, or on this PC.
pub(crate) fn login_page_host(address: &str) -> Option<&str> {
    let plain = |b: u8| (0x21..=0x7e).contains(&b) && !br#""<>\^`{|}"#.contains(&b);
    if address.len() > MAX_ADDRESS_BYTES || !address.bytes().all(plain) {
        return None;
    }
    let (rest, secure) = match address.strip_prefix("https://") {
        Some(rest) => (rest, true),
        None => (address.strip_prefix("http://")?, false),
    };
    let host = rest.split(['/', '?', '#']).next().unwrap_or_default();
    // With an `@`, the host would not be what it looks like.
    let good = host.starts_with(|c: char| c.is_ascii_alphanumeric() || c == '[')
        && host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b".-:[]".contains(&b));
    (good && (secure || port_here(host).is_some())).then_some(host)
}

/// The port of `127.0.0.1:4711`, `localhost` or `[::1]`.
fn port_here(host: &str) -> Option<u16> {
    let rest = ["127.0.0.1", "localhost", "[::1]"]
        .iter()
        .find_map(|name| host.strip_prefix(name))?;
    match rest {
        "" => Some(80),
        _ => rest
            .strip_prefix(':')?
            .parse()
            .ok()
            .filter(|port| *port > 0),
    }
}

struct Visitor {
    stream: TcpStream,
    request: Vec<u8>,
    since: Instant,
}

/// Waits for the browser to come back.
pub(crate) struct BrowserReturn {
    doors: Vec<TcpListener>,
    /// Such as `http://127.0.0.1:4711`.
    start: String,
    path: String,
    visitors: Vec<Visitor>,
}

impl BrowserReturn {
    pub(crate) fn listen(return_to: &str) -> Result<Self, String> {
        let refused = || {
            "The broker's login page would not come back to this PC, so it was not opened."
                .to_string()
        };
        login_page_host(return_to).ok_or_else(refused)?;
        let rest = return_to.strip_prefix("http://").ok_or_else(refused)?;
        let (host, path) = rest.split_at(rest.find('/').unwrap_or(rest.len()));
        let port = port_here(host).ok_or_else(refused)?;
        if path.contains(['?', '#']) {
            return Err(refused());
        }
        let four = || TcpListener::bind((Ipv4Addr::LOCALHOST, port));
        let six = || TcpListener::bind((Ipv6Addr::LOCALHOST, port));
        let doors = if host.starts_with('[') {
            vec![six()]
        } else if host.starts_with('l') {
            // A browser may take either for `localhost`. One is enough.
            match (four(), six()) {
                (Ok(four), six) => std::iter::once(Ok(four)).chain(six.ok().map(Ok)).collect(),
                (Err(error), _) => vec![Err(error)],
            }
        } else {
            vec![four()]
        };
        let doors = doors
            .into_iter()
            .map(|door| {
                let door = door?;
                door.set_nonblocking(true)?;
                Ok(door)
            })
            .collect::<std::io::Result<Vec<_>>>()
            .map_err(|error| {
                format!("Another program uses port {port}, which this login needs: {error}")
            })?;
        Ok(Self {
            doors,
            start: format!("http://{host}"),
            path: if path.is_empty() { "/" } else { path }.to_string(),
            visitors: Vec::new(),
        })
    }

    /// The address the browser came back to, once it has. It never waits.
    pub(crate) fn address(&mut self) -> Option<BrokerSecretV1> {
        for door in &self.doors {
            while let Ok((stream, _)) = door.accept() {
                if self.visitors.len() < MAX_VISITORS && stream.set_nonblocking(true).is_ok() {
                    self.visitors.push(Visitor {
                        stream,
                        request: Vec::new(),
                        since: Instant::now(),
                    });
                }
            }
        }
        let mut waiting = Vec::new();
        let mut found = None;
        for mut visitor in self.visitors.drain(..) {
            match visitor.read() {
                Reading::More if visitor.since.elapsed() < VISITOR_TIME => waiting.push(visitor),
                Reading::More | Reading::Gone => {}
                Reading::Asks(target) => {
                    let path = target.split('?').next().unwrap_or_default();
                    let right = path == self.path && found.is_none();
                    visitor.answer(right);
                    if right {
                        found = Some(BrokerSecretV1::new(format!("{}{target}", self.start)));
                    }
                }
            }
        }
        self.visitors = waiting;
        found
    }
}

enum Reading {
    More,
    Gone,
    /// What follows the host in the address.
    Asks(String),
}

impl Visitor {
    fn read(&mut self) -> Reading {
        let mut part = [0; 4_096];
        loop {
            match self.stream.read(&mut part) {
                Ok(0) => return Reading::Gone,
                Ok(count) => self.request.extend_from_slice(&part[..count]),
                Err(error) if error.kind() == ErrorKind::WouldBlock => return Reading::More,
                Err(error) if error.kind() == ErrorKind::Interrupted => continue,
                Err(_) => return Reading::Gone,
            }
            if self.request.windows(4).any(|end| end == b"\r\n\r\n") {
                break;
            }
            if self.request.len() > MAX_REQUEST_BYTES {
                return Reading::Gone;
            }
        }
        let line = self.request.split(|b| *b == b'\r').next();
        let line = line.and_then(|line| std::str::from_utf8(line).ok());
        let mut words = line.unwrap_or_default().split(' ');
        match (words.next(), words.next()) {
            (Some("GET"), Some(target)) if target.starts_with('/') => {
                Reading::Asks(target.to_string())
            }
            _ => Reading::Gone,
        }
    }

    fn answer(mut self, right: bool) {
        let (status, page) = if right {
            ("200 OK", DONE_PAGE)
        } else {
            ("404 Not Found", "")
        };
        let text = format!(
            "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\n\r\n{page}",
            page.len()
        );
        // The browser may be gone already. The login goes on either way.
        let _ = self.stream.set_nonblocking(false);
        let _ = self.stream.set_write_timeout(Some(Duration::from_secs(1)));
        let _ = self.stream.write_all(text.as_bytes());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_secure_page_or_one_on_this_pc_is_opened() {
        for (address, host) in [
            ("https://login.example.com/a?b=c", "login.example.com"),
            ("https://login.example.com:8443", "login.example.com:8443"),
            ("http://127.0.0.1:4711/x", "127.0.0.1:4711"),
            ("http://localhost/x", "localhost"),
        ] {
            assert_eq!(login_page_host(address), Some(host), "{address}");
        }
        for address in [
            "http://login.example.com/",
            "http://127.0.0.1.example.com/",
            "http://localhost:0/",
            "https://bank.example@evil.example/",
            "https:///x",
            "file:///C:/Windows/System32/calc.exe",
            "calc.exe",
            "https://example.com/\" & calc",
            "https://example.com/a b",
            "",
        ] {
            assert_eq!(login_page_host(address), None, "{address}");
        }
    }

    #[test]
    fn it_listens_only_on_this_pc() {
        for return_to in [
            "https://127.0.0.1:4711/back",
            "http://192.168.1.5:4711/back",
            "http://example.com/back",
            "http://127.0.0.1:4711/back?x=1",
            "http://127.0.0.1:99999/back",
        ] {
            assert!(BrowserReturn::listen(return_to).is_err(), "{return_to}");
        }
    }

    #[test]
    fn it_takes_the_page_it_waits_for_and_no_other() {
        let free = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = free.local_addr().unwrap().port();
        let taken = BrowserReturn::listen(&format!("http://127.0.0.1:{port}/back"));
        assert!(taken.err().unwrap().contains("Another program"));
        drop(free);

        let mut back = BrowserReturn::listen(&format!("http://localhost:{port}/back")).unwrap();
        let _unused = TcpStream::connect(("127.0.0.1", port)).unwrap();
        let ask = |target: &str| {
            let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
            write!(stream, "GET {target} HTTP/1.1\r\nHost: localhost\r\n\r\n").unwrap();
            stream
        };
        let heard = |mut stream: TcpStream| {
            let mut text = String::new();
            stream.read_to_string(&mut text).unwrap();
            text
        };
        let mut wait = || {
            for _ in 0..50 {
                if let Some(address) = back.address() {
                    return Some(address);
                }
                std::thread::sleep(Duration::from_millis(10));
            }
            None
        };
        let icon = ask("/favicon.ico");
        assert_eq!(wait(), None);
        assert!(heard(icon).starts_with("HTTP/1.1 404"));
        let right = ask("/back?code=hidden-4711");
        let address = wait().unwrap();
        assert_eq!(
            address.reveal(),
            format!("http://localhost:{port}/back?code=hidden-4711")
        );
        let page = heard(right);
        assert!(page.contains("close this page") && !page.contains("4711"));
    }
}
