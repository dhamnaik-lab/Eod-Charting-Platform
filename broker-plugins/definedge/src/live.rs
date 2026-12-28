//! The connection for live prices.
//!
//! Definedge sends the last known values of a symbol first (`tk`), and then
//! only what has changed (`tf`). So everything is kept here.

use std::collections::HashMap;
use std::io::{ErrorKind, Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::time::{Duration, Instant};

use eod_broker_kit::broker::{price_from_text, BrokerPriceV1};
use eod_broker_kit::PriceLine;
use serde::Deserialize;
use serde_json::{json, value::RawValue};
use tungstenite::{Message, WebSocket};

use crate::history::whole;
use crate::time::{now, SECOND_US};
use crate::web::Problem;
use crate::Session;

const AT_ONCE: usize = 100;
/// As Definedge's own library does. The answer is the sign of life.
const PING: Duration = Duration::from_secs(10);
/// Definedge asks for it, and gives no answer to it.
const HEARTBEAT: Duration = Duration::from_secs(50);
const SILENCE: Duration = Duration::from_secs(30);
/// How long the end of the line can stay unseen.
const LOOK_AGAIN: Duration = Duration::from_millis(200);
/// A clock is never quite right. Indian time that was sent as if it were UTC
/// would be 19,800 seconds ahead.
const MOST_AHEAD: i64 = 120;
const BROKE: &str = "The connection to Definedge broke.";

/// The connection, encrypted or (only in the tests) not.
trait Stream: Read + Write + Send {
    /// The very socket. A copy of it does not do for the time to wait: on
    /// Windows, each copy has its own.
    fn tcp(&self) -> &TcpStream;
}

impl Stream for TcpStream {
    fn tcp(&self) -> &TcpStream {
        self
    }
}

impl Stream for native_tls::TlsStream<TcpStream> {
    fn tcp(&self) -> &TcpStream {
        self.get_ref()
    }
}

type Socket = WebSocket<Box<dyn Stream>>;

/// What was asked for: Definedge's name, the place in the app's list, and
/// whether it is an index, which has no volume.
pub type Wanted = Vec<(String, u32, bool)>;

/// Hands over the live prices until the line is closed. An error is the end of
/// the connection.
pub fn follow(
    address: &str,
    session: &Session,
    wanted: Wanted,
    line: &PriceLine,
    until: Instant,
) -> Result<(), Problem> {
    let mut socket = connect(address, until)?;
    let wait = socket.get_ref().tcp().set_read_timeout(Some(LOOK_AGAIN));
    wait.map_err(|_| Problem::from(BROKE))?;
    let hello = json!({
        "t": "c",
        "uid": session.user,
        "actid": session.account,
        "source": "TRTP",
        "susertoken": session.socket_token,
    });
    send(&mut socket, Message::text(hello.to_string()))?;

    let names: Vec<_> = wanted.iter().map(|(name, ..)| name.clone()).collect();
    let mut reader = Reader::new(wanted);
    let mut connected = false;
    let (mut heard, mut pinged, mut beat) = (Instant::now(), Instant::now(), Instant::now());
    while !line.is_closed() {
        if !connected && Instant::now() >= until {
            return Err("Definedge did not answer to the login for live prices.".into());
        }
        if heard.elapsed() >= SILENCE {
            return Err("Definedge gave no sign of life for 30 seconds.".into());
        }
        if pinged.elapsed() >= PING {
            pinged = Instant::now();
            send(&mut socket, Message::Ping(Default::default()))?;
        }
        if beat.elapsed() >= HEARTBEAT {
            beat = Instant::now();
            send(&mut socket, Message::text(r#"{"t":"h"}"#))?;
        }
        let message = match socket.read() {
            Ok(message) => message,
            Err(tungstenite::Error::Io(error)) if is_wait(&error) => continue,
            Err(_) => return Err(BROKE.into()),
        };
        heard = Instant::now();
        let text = match &message {
            Message::Text(text) => text.as_bytes(),
            Message::Binary(bytes) => bytes,
            Message::Close(_) => return Err("Definedge ended the connection.".into()),
            _ => {
                if connected {
                    line.alive();
                }
                continue;
            }
        };
        // One message that cannot be read is no reason to lose the others.
        let Ok(said) = serde_json::from_slice::<Said>(text) else {
            continue;
        };
        match said.t.as_deref() {
            Some("ck") if !connected => {
                if said
                    .s
                    .as_deref()
                    .is_none_or(|s| !s.eq_ignore_ascii_case("OK"))
                {
                    return Err(Problem::login_ended());
                }
                for part in names.chunks(AT_ONCE) {
                    let ask = json!({ "t": "t", "k": part.join("#") });
                    send(&mut socket, Message::text(ask.to_string()))?;
                }
                connected = true;
                line.connected();
            }
            Some("tk") if connected => reader.first(&said),
            Some("tf") if connected => match reader.change(&said, now()) {
                Some(Ok(price)) => line.prices(vec![price]),
                Some(Err(unusable)) => {
                    if let Some(note) = reader.note(unusable) {
                        line.note(note);
                    }
                }
                None => {}
            },
            _ => {}
        }
    }
    let _ = socket.close(None);
    let _ = socket.flush();
    Ok(())
}

fn is_wait(error: &std::io::Error) -> bool {
    matches!(
        error.kind(),
        ErrorKind::WouldBlock | ErrorKind::TimedOut | ErrorKind::Interrupted
    )
}

fn send(socket: &mut Socket, message: Message) -> Result<(), Problem> {
    socket.send(message).map_err(|_| BROKE.into())
}

fn connect(address: &str, until: Instant) -> Result<Socket, Problem> {
    let (secure, rest) = match address.split_once("://") {
        Some(("wss", rest)) => (true, rest),
        Some((_, rest)) => (false, rest),
        None => return Err(BROKE.into()),
    };
    let place = rest.split('/').next().unwrap_or_default();
    let host = place.split(':').next().unwrap_or_default();
    let port = match place.split_once(':') {
        Some((_, port)) => port.parse().unwrap_or(443),
        None => 443,
    };
    let unreachable =
        || Problem::from("Definedge could not be reached. Check the internet connection.");
    let time_left = || until.saturating_duration_since(Instant::now());
    let mut tcp = None;
    for place in (host, port).to_socket_addrs().map_err(|_| unreachable())? {
        let left = time_left().min(Duration::from_secs(4));
        if left.is_zero() {
            break;
        }
        if let Ok(stream) = TcpStream::connect_timeout(&place, left) {
            tcp = Some(stream);
            break;
        }
    }
    let tcp = tcp.ok_or_else(unreachable)?;
    let left = Some(time_left().max(Duration::from_millis(100)));
    let _ = tcp.set_nodelay(true);
    let ready = tcp.set_read_timeout(left).and(tcp.set_write_timeout(left));
    ready.map_err(|_| unreachable())?;
    let stream: Box<dyn Stream> = if secure {
        let insecure = "The secure connection to Definedge could not be made.";
        let tls = native_tls::TlsConnector::new().map_err(|_| Problem::from(insecure))?;
        Box::new(
            tls.connect(host, tcp)
                .map_err(|_| Problem::from(insecure))?,
        )
    } else {
        Box::new(tcp)
    };
    let (socket, _) = tungstenite::client(address, stream)
        .map_err(|_| Problem::from("Definedge refused the connection for live prices."))?;
    Ok(socket)
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct Said {
    t: Option<String>,
    s: Option<String>,
    e: Option<String>,
    tk: Option<Box<RawValue>>,
    lp: Option<Box<RawValue>>,
    v: Option<Box<RawValue>>,
    ft: Option<Box<RawValue>>,
}

/// A number as it was written, in quotes or without.
fn written(value: &Option<Box<RawValue>>) -> Option<String> {
    let text = value.as_ref()?.get();
    if text.starts_with('"') {
        serde_json::from_str(text).ok()
    } else {
        Some(text.to_string())
    }
}

#[derive(Default)]
struct Known {
    place: u32,
    is_index: bool,
    price: Option<String>,
    volume: Option<u64>,
    time: Option<i64>,
    /// The price and volume that say nothing new.
    old: Option<(String, Option<u64>)>,
}

/// Why a price is left out.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Unusable {
    Price,
    Time,
    Ahead,
}

struct Reader {
    symbols: HashMap<String, Known>,
    noted: Vec<Unusable>,
}

impl Reader {
    fn new(wanted: Wanted) -> Self {
        let symbols = wanted.into_iter().map(|(name, place, is_index)| {
            let known = Known {
                place,
                is_index,
                ..Known::default()
            };
            (name, known)
        });
        Self {
            symbols: symbols.collect(),
            noted: Vec::new(),
        }
    }

    /// Takes over what a message says of its symbol.
    fn take(&mut self, said: &Said) -> Option<&mut Known> {
        let name = format!("{}|{}", said.e.as_deref()?, written(&said.tk)?);
        let known = self.symbols.get_mut(&name)?;
        if let Some(price) = written(&said.lp) {
            known.price = Some(price);
        }
        if let (Some(volume), false) = (written(&said.v), known.is_index) {
            known.volume = whole(&volume).or(known.volume);
        }
        if let Some(time) = written(&said.ft) {
            // Seconds since 1970, or nothing. No other form is guessed.
            let seconds = time.parse().ok();
            known.time = seconds.filter(|time| (1_000_000_000..100_000_000_000).contains(time));
        }
        Some(known)
    }

    /// The last known values. They can be old, so they are only remembered:
    /// the app could make an old minute anew from this one price.
    fn first(&mut self, said: &Said) {
        if let Some(known) = self.take(said) {
            known.old = known.price.clone().map(|price| (price, known.volume));
        }
    }

    /// `None` when neither the price nor the volume is new.
    fn change(&mut self, said: &Said, now: i64) -> Option<Result<BrokerPriceV1, Unusable>> {
        let known = self.take(said)?;
        let price = known.price.clone()?;
        let new = (price, known.volume);
        if known.old.as_ref() == Some(&new) {
            return None;
        }
        // Before the first trade of a new share.
        if new.0.bytes().all(|byte| matches!(byte, b'0' | b'.')) {
            return None;
        }
        if price_from_text(&new.0).is_none() {
            return Some(Err(Unusable::Price));
        }
        let Some(time) = known.time else {
            return Some(Err(Unusable::Time));
        };
        if time > now + MOST_AHEAD {
            return Some(Err(Unusable::Ahead));
        }
        known.old = Some(new.clone());
        Some(Ok(BrokerPriceV1 {
            symbol: known.place,
            time_us: time * SECOND_US,
            price: new.0,
            volume: new.1,
        }))
    }

    /// What the user is told of it, once.
    fn note(&mut self, unusable: Unusable) -> Option<&'static str> {
        if self.noted.contains(&unusable) {
            return None;
        }
        self.noted.push(unusable);
        Some(match unusable {
            Unusable::Price => "Definedge sent a price that cannot be read. Such prices are left out.",
            Unusable::Time => "Definedge sent a price without a time that can be read. Such prices are left out, because they could be old.",
            Unusable::Ahead => "Definedge sent a price with a time that is ahead of this PC. Such prices are left out. Check the clock of this PC.",
        })
    }
}

#[cfg(test)]
mod tests {
    use super::{Reader, Said, Unusable};

    const NOW: i64 = 1_798_083_900;

    fn said(text: &str) -> Said {
        serde_json::from_str(text).unwrap()
    }

    fn reader() -> Reader {
        let wanted = [("NSE|2885", 0, false), ("NSE|26000", 1, true)];
        Reader::new(
            wanted
                .map(|(name, place, index)| (name.to_string(), place, index))
                .to_vec(),
        )
    }

    #[test]
    fn only_a_new_price_or_volume_is_handed_over() {
        let mut reader = reader();
        let first =
            r#"{"t":"tk","e":"NSE","tk":"2885","lp":"1234.05","v":"100","ft":"1798083890"}"#;
        reader.first(&said(first));
        let mut hear = |rest: &str| {
            let text = format!(r#"{{"t":"tf","e":"NSE","tk":"2885"{rest}}}"#);
            reader.change(&said(&text), NOW)
        };
        // Only a bid, and only a later time.
        assert_eq!(hear(r#","bp1":"1234.00""#), None);
        assert_eq!(hear(r#","ft":"1798083895""#), None);
        let price = hear(r#","lp":"1234.10""#).unwrap().unwrap();
        // The volume and the time that were said before are still true.
        assert_eq!((price.price.as_str(), price.volume), ("1234.10", Some(100)));
        assert_eq!(price.time_us, 1_798_083_895_000_000);
        assert_eq!(hear(r#","lp":"1234.10""#), None);
        // The same price again, with more volume. Numbers without quotes.
        let price = hear(r#","v":150,"ft":1798083896"#).unwrap().unwrap();
        assert_eq!((price.price.as_str(), price.volume), ("1234.10", Some(150)));
    }

    #[test]
    fn an_index_has_no_volume() {
        let mut reader = reader();
        let text = r#"{"t":"tf","e":"NSE","tk":"26000","lp":"26001.15","v":"0","ft":"1798083890"}"#;
        let price = reader.change(&said(text), NOW).unwrap().unwrap();
        assert_eq!((price.symbol, price.volume), (1, None));
    }

    #[test]
    fn a_price_without_a_good_time_is_left_out_and_said_once() {
        for (time, wrong) in [
            ("", Unusable::Time),
            (r#","ft":"12:30:00""#, Unusable::Time),
            (r#","ft":"0""#, Unusable::Time),
            // Indian time, as if it were UTC.
            (r#","ft":"1798103700""#, Unusable::Ahead),
        ] {
            let mut reader = reader();
            let text = format!(r#"{{"t":"tf","e":"NSE","tk":"2885","lp":"1234.05"{time}}}"#);
            assert_eq!(reader.change(&said(&text), NOW), Some(Err(wrong)), "{time}");
            assert!(reader.note(wrong).is_some());
            assert!(reader.note(wrong).is_none());
        }
        let mut reader = reader();
        let text = r#"{"e":"NSE","tk":"2885","lp":"1e3","ft":"1798083890"}"#;
        assert_eq!(reader.change(&said(text), NOW), Some(Err(Unusable::Price)));
        for nothing in [
            r#"{"e":"NSE","tk":"2885","lp":"0.00","ft":"1798083890"}"#,
            r#"{"e":"BSE","tk":"2885","lp":"5","ft":"1798083890"}"#,
            r#"{"lp":"5"}"#,
        ] {
            assert_eq!(reader.change(&said(nothing), NOW), None, "{nothing}");
        }
    }
}
