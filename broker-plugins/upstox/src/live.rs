//! The connection for live prices, in the mode `full`: it is the one with the
//! volume of the day, for 2,000 symbols. No other mode is used beside it,
//! because Upstox allows less symbols then.
//!
//! Upstox sends the state of the markets, then the last known values of each
//! symbol, and then each change as a whole: also when only an offer is new.

use std::collections::{HashMap, HashSet};
use std::io::{ErrorKind, Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::time::{Duration, Instant};

use eod_broker_kit::broker::BrokerPriceV1;
use eod_broker_kit::PriceLine;
use prost::Message as _;
use serde_json::json;
use tungstenite::{HandshakeError, Message, WebSocket};

use crate::history::shown_price;
use crate::messages::{Feed, FeedResponse, FIRST, LIVE};
use crate::time::now;
use crate::web::{shown, Problem};

const AT_ONCE: usize = 100;
/// The answer is the sign of life. Upstox also pings when it has nothing to say.
const PING: Duration = Duration::from_secs(10);
const SILENCE: Duration = Duration::from_secs(30);
/// How long the end of the line can stay unseen.
const LOOK_AGAIN: Duration = Duration::from_millis(200);
/// A clock is never quite right. Indian time that was sent as if it were UTC
/// would be 19,800 seconds ahead.
const MOST_AHEAD_MS: i64 = 120_000;
const MS_US: i64 = 1_000;
const BROKE: &str = "The connection to Upstox broke.";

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

/// What was asked for: Upstox's name, the place in the app's list, and whether
/// it is an index, which has no volume.
pub type Wanted = Vec<(String, u32, bool)>;

/// Hands over the live prices until the line is closed. An error is the end of
/// the connection. The address works once and has a secret in it.
pub fn follow(
    address: &str,
    wanted: Wanted,
    line: &PriceLine,
    until: Instant,
) -> Result<(), Problem> {
    let mut socket = connect(address, until)?;
    let wait = socket.get_ref().tcp().set_read_timeout(Some(LOOK_AGAIN));
    wait.map_err(|_| Problem::from(BROKE))?;
    let names: Vec<_> = wanted.iter().map(|(name, ..)| name.as_str()).collect();
    // A symbol can be there twice, once by its name and once by its code.
    let mut once = HashSet::new();
    let names: Vec<_> = names
        .into_iter()
        .filter(|name| once.insert(*name))
        .collect();
    for (number, part) in names.chunks(AT_ONCE).enumerate() {
        let ask = json!({
            "guid": format!("tickanvil-{number}"),
            "method": "sub",
            "data": { "mode": "full", "instrumentKeys": part },
        });
        // Upstox reads it only as a binary message.
        send(&mut socket, Message::binary(ask.to_string().into_bytes()))?;
    }
    line.connected();

    let mut reader = Reader::new(&wanted);
    let mut told = false;
    let (mut heard, mut pinged) = (Instant::now(), Instant::now());
    while !line.is_closed() {
        if heard.elapsed() >= SILENCE {
            return Err("Upstox gave no sign of life for 30 seconds.".into());
        }
        if pinged.elapsed() >= PING {
            pinged = Instant::now();
            send(&mut socket, Message::Ping(Default::default()))?;
        }
        let message = match socket.read() {
            Ok(message) => message,
            Err(tungstenite::Error::Io(error)) if is_wait(&error) => continue,
            Err(_) => return Err(BROKE.into()),
        };
        heard = Instant::now();
        match message {
            Message::Binary(bytes) => {
                // One message that cannot be read is no reason to lose the others.
                let Ok(said) = FeedResponse::decode(bytes.as_ref()) else {
                    continue;
                };
                let (prices, unusable) = reader.hear(&said, now() * 1_000);
                if !prices.is_empty() {
                    line.prices(prices);
                }
                for one in unusable {
                    line.note(one.note());
                }
            }
            // Its documents know no text. It may say there what is wrong.
            Message::Text(text) if !told => {
                told = true;
                let says = shown(&text, secret_of(address));
                line.note(&format!("Upstox sent a text instead of prices.{says}"));
            }
            Message::Close(_) => return Err("Upstox ended the connection. It allows two at a time for each user, also those of your other programs.".into()),
            Message::Ping(_) | Message::Pong(_) => line.alive(),
            _ => {}
        }
    }
    let _ = socket.close(None);
    let _ = socket.flush();
    Ok(())
}

/// What comes after `code=`.
fn secret_of(address: &str) -> &str {
    let code = address
        .split(['?', '&'])
        .find_map(|part| part.strip_prefix("code="));
    code.unwrap_or(address)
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

/// The name of the PC in an address such as `wss://host:443/path?code=…`.
/// `None` for another form, and for one that could be read in two ways.
pub fn host_of<'a>(address: &'a str, scheme: &str) -> Option<&'a str> {
    let rest = address.strip_prefix(scheme)?.strip_prefix("://")?;
    let place = rest.split(['/', '?', '#']).next()?;
    let host = place.split(':').next()?;
    let good = !host.is_empty()
        && host
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-'));
    let port = place.strip_prefix(host)?;
    let good_port = port.is_empty() || port[1..].parse::<u16>().is_ok();
    (good && good_port).then_some(host)
}

fn connect(address: &str, until: Instant) -> Result<Socket, Problem> {
    let secure = address.starts_with("wss://");
    let scheme = if secure { "wss" } else { "ws" };
    let host = host_of(address, scheme).ok_or(BROKE)?;
    let after = &address[scheme.len() + 3 + host.len()..];
    let port = after.strip_prefix(':').map(|rest| {
        let digits = rest.bytes().take_while(u8::is_ascii_digit).count();
        rest[..digits].parse().unwrap_or(443)
    });
    let port = port.unwrap_or(443);
    let unreachable =
        || Problem::from("Upstox could not be reached. Check the internet connection.");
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
        let insecure = "The secure connection to Upstox could not be made.";
        let tls = native_tls::TlsConnector::new().map_err(|_| Problem::from(insecure))?;
        Box::new(
            tls.connect(host, tcp)
                .map_err(|_| Problem::from(insecure))?,
        )
    } else {
        Box::new(tcp)
    };
    match tungstenite::client(address, stream) {
        Ok((socket, _)) => Ok(socket),
        Err(HandshakeError::Failure(tungstenite::Error::Http(answer))) => {
            let status = answer.status().as_u16();
            Err(format!("Upstox refused the connection for live prices (HTTP {status}). It allows two at a time for each user, also those of your other programs.").into())
        }
        Err(_) => Err("Upstox did not answer to the connection for live prices.".into()),
    }
}

#[derive(Default)]
struct Known {
    places: Vec<u32>,
    is_index: bool,
    /// Of the last price, in milliseconds.
    time: i64,
    volume: Option<u64>,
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

impl Unusable {
    fn note(self) -> &'static str {
        match self {
            Self::Price => "Upstox sent a price that cannot be read. Such prices are left out.",
            Self::Time => "Upstox sent a price without a time that can be read. Such prices are left out, because they could be old.",
            Self::Ahead => "Upstox sent a price with a time that is ahead of this PC. Such prices are left out. Check the clock of this PC.",
        }
    }
}

struct Reader {
    symbols: HashMap<String, Known>,
    /// The time at Upstox when this connection began, in milliseconds.
    began: Option<i64>,
    noted: Vec<Unusable>,
}

impl Reader {
    fn new(wanted: &Wanted) -> Self {
        let mut symbols: HashMap<String, Known> = HashMap::new();
        for (name, place, is_index) in wanted {
            let known = symbols.entry(name.clone()).or_default();
            known.places.push(*place);
            known.is_index = *is_index;
        }
        Self {
            symbols,
            began: None,
            noted: Vec::new(),
        }
    }

    /// The new prices of a message in the app's order, and what the user is
    /// told of those that are left out, each thing once.
    fn hear(&mut self, said: &FeedResponse, now: i64) -> (Vec<BrokerPriceV1>, Vec<Unusable>) {
        let began = *self.began.get_or_insert(said.sent);
        let (mut prices, mut unusable) = (Vec::new(), Vec::new());
        if said.kind != FIRST && said.kind != LIVE {
            return (prices, unusable);
        }
        for (name, feed) in &said.feeds {
            let Some(known) = self.symbols.get_mut(name) else {
                continue;
            };
            // The first values can be old, so they are only remembered: the
            // app could make an old minute anew from this one price.
            match known.take(feed, said.kind == FIRST, began, now) {
                Some(Ok(price)) => {
                    let places = known.places.iter();
                    prices.extend(places.map(|place| BrokerPriceV1 {
                        symbol: *place,
                        ..price.clone()
                    }));
                }
                Some(Err(one)) if !self.noted.contains(&one) => {
                    self.noted.push(one);
                    unusable.push(one);
                }
                _ => {}
            }
        }
        prices.sort_by_key(|price| price.symbol);
        (prices, unusable)
    }
}

impl Known {
    /// `None` when neither the price nor the volume is new.
    fn take(
        &mut self,
        feed: &Feed,
        is_first: bool,
        began: i64,
        now: i64,
    ) -> Option<Result<BrokerPriceV1, Unusable>> {
        let full = feed.full.as_ref()?;
        let (last, volume) = match (&full.market, &full.index) {
            (Some(market), _) => (market.last?, market.volume),
            (None, Some(index)) => (index.last?, 0),
            _ => return None,
        };
        // Before the first trade of a new share.
        if last.price == 0.0 {
            return None;
        }
        // Zero is also what stands for "not said".
        let volume = u64::try_from(volume).ok().filter(|volume| *volume > 0);
        let volume = volume.or(self.volume).filter(|_| !self.is_index);
        let Some(price) = shown_price(last.price) else {
            return Some(Err(Unusable::Price));
        };
        let new = (price, volume);
        if self.old.as_ref() == Some(&new) {
            return None;
        }
        // Milliseconds since 1970, or nothing. No other form is guessed.
        if !(1_000_000_000_000..100_000_000_000_000).contains(&last.time) {
            return Some(Err(Unusable::Time));
        }
        if last.time > now + MOST_AHEAD_MS {
            return Some(Err(Unusable::Ahead));
        }
        // A message that was overtaken by a later one.
        if last.time < self.time {
            return None;
        }
        let is_old = is_first || (self.old.is_none() && last.time < began);
        (self.time, self.volume, self.old) = (last.time, volume, Some(new.clone()));
        if is_old {
            return None;
        }
        Some(Ok(BrokerPriceV1 {
            symbol: 0,
            time_us: last.time * MS_US,
            price: new.0,
            volume: new.1,
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::{host_of, secret_of, Reader, Unusable};
    use crate::messages::{Feed, FeedResponse, FullFeed, IndexFeed, Last, MarketFeed, FIRST, LIVE};
    use prost::Message;

    const NOW: i64 = 1_798_083_900_000;
    const SHARE: &str = "NSE_EQ|INE002A01018";
    const INDEX: &str = "NSE_INDEX|Nifty 50";

    fn reader() -> Reader {
        let wanted = [(SHARE, 0, false), (INDEX, 1, true)];
        let wanted = wanted.map(|(name, place, index)| (name.to_string(), place, index));
        Reader::new(&wanted.to_vec())
    }

    fn said(kind: i32, name: &str, price: f64, volume: i64, time: i64) -> FeedResponse {
        let last = Some(Last { price, time });
        let full = if name == INDEX {
            FullFeed {
                market: None,
                index: Some(IndexFeed { last }),
            }
        } else {
            FullFeed {
                market: Some(MarketFeed { last, volume }),
                index: None,
            }
        };
        FeedResponse {
            kind,
            feeds: [(name.to_string(), Feed { full: Some(full) })].into(),
            sent: NOW - 60_000,
        }
    }

    /// Price, volume and time of the one price, if there is one.
    fn heard(reader: &mut Reader, said: &FeedResponse) -> Option<(String, Option<u64>, i64)> {
        let (mut prices, unusable) = reader.hear(said, NOW);
        assert!(unusable.is_empty(), "{unusable:?}");
        assert!(prices.len() < 2);
        let price = prices.pop()?;
        Some((price.price, price.volume, price.time_us))
    }

    #[test]
    fn only_a_new_price_or_volume_is_handed_over() {
        let mut reader = reader();
        let mut hear =
            |kind, price, volume, time| heard(&mut reader, &said(kind, SHARE, price, volume, time));
        assert_eq!(hear(FIRST, 1234.05, 100, NOW - 90_000), None);
        // Only an offer is new.
        assert_eq!(hear(LIVE, 1234.05, 100, NOW - 90_000), None);
        let price = hear(LIVE, 1234.1, 100, NOW - 5_500).unwrap();
        assert_eq!(price, ("1234.10".into(), Some(100), (NOW - 5_500) * 1_000));
        // The same price again, with more volume.
        let price = hear(LIVE, 1234.1, 150, NOW - 4_000).unwrap();
        assert_eq!((price.0.as_str(), price.1), ("1234.10", Some(150)));
        // The volume is not said, or the message is late.
        assert_eq!(hear(LIVE, 1234.1, 0, NOW - 3_000), None);
        assert_eq!(hear(LIVE, 1230.0, 120, NOW - 4_500), None);
        assert_eq!(hear(LIVE, 1235.0, 0, NOW - 3_000).unwrap().1, Some(150));
    }

    #[test]
    fn without_first_values_only_a_price_since_the_start_counts() {
        let mut reader = reader();
        let old = said(LIVE, SHARE, 1234.05, 100, NOW - 60_001);
        assert_eq!(heard(&mut reader, &old), None);
        let new = said(LIVE, INDEX, 26001.15, 0, NOW - 59_000);
        let price = heard(&mut reader, &new).unwrap();
        // An index has no volume.
        assert_eq!((price.0.as_str(), price.1), ("26001.15", None));
    }

    #[test]
    fn a_price_without_a_good_time_is_left_out_and_said_once() {
        for (price, time, wrong) in [
            (1234.05, 0, Unusable::Time),
            // Seconds, and not milliseconds.
            (1234.05, NOW / 1_000, Unusable::Time),
            // Indian time, as if it were UTC.
            (1234.05, NOW + 19_800_000, Unusable::Ahead),
            (-1.0, NOW, Unusable::Price),
        ] {
            let mut reader = reader();
            let wrong_one = said(LIVE, SHARE, price, 1, time);
            assert_eq!(reader.hear(&wrong_one, NOW), (vec![], vec![wrong]));
            assert_eq!(reader.hear(&wrong_one, NOW), (vec![], vec![]));
        }
        let mut reader = reader();
        for nothing in [
            said(LIVE, SHARE, 0.0, 0, 0),
            said(LIVE, "NSE_EQ|INE101A01026", 5.0, 1, NOW),
            said(2, SHARE, 5.0, 1, NOW),
        ] {
            assert_eq!(reader.hear(&nothing, NOW), (vec![], vec![]));
        }
    }

    /// Written by hand from the numbers in Upstox's `.proto` file, with fields
    /// that are not read here, so that the types are not only tested against
    /// themselves.
    #[test]
    fn a_message_is_read_by_the_numbers_of_upstox() {
        fn part(number: u8, bytes: &[u8]) -> Vec<u8> {
            let mut one = vec![number << 3 | 2, bytes.len() as u8];
            one.extend(bytes);
            one
        }
        fn whole(number: u8, mut value: u64) -> Vec<u8> {
            let mut one = vec![number << 3];
            while value > 127 {
                one.push(value as u8 | 128);
                value >>= 7;
            }
            one.push(value as u8);
            one
        }
        fn decimal(number: u8, value: f64) -> Vec<u8> {
            let mut one = vec![number << 3 | 1];
            one.extend(value.to_le_bytes());
            one
        }
        let time = NOW as u64;
        let ltpc = [
            decimal(1, 1234.05),
            whole(2, time),
            whole(3, 7),
            decimal(4, 1230.0),
        ];
        let offer = part(1, &[whole(1, 5), decimal(2, 1234.0)].concat());
        let market = [
            part(1, &ltpc.concat()),
            part(2, &offer),
            decimal(5, 1233.3),
            whole(6, 51_200),
            decimal(7, 1.0),
            // `casEligible`, whose number 16 takes two bytes.
            vec![0x80, 0x01, 0x01],
        ];
        let market = market.concat();
        let feed = [part(2, &part(1, &market)), whole(4, 1)].concat();
        let entry = [part(1, SHARE.as_bytes()), part(2, &feed)].concat();
        let bytes = [whole(1, 1), part(2, &entry), whole(3, time)].concat();
        let read = FeedResponse::decode(bytes.as_slice()).unwrap();
        let mut expected = said(LIVE, SHARE, 1234.05, 51_200, NOW);
        expected.sent = NOW;
        assert_eq!(read, expected);
    }

    #[test]
    fn the_host_of_an_address_is_read_in_one_way_only() {
        let host = |address| host_of(address, "wss");
        assert_eq!(
            host("wss://xyz.upstox.com/market-data-feeder/v3?requestId=1&code=2"),
            Some("xyz.upstox.com")
        );
        assert_eq!(host("wss://xyz.upstox.com:443/"), Some("xyz.upstox.com"));
        for wrong in [
            "ws://xyz.upstox.com/",
            "https://xyz.upstox.com/",
            "wss://xyz.upstox.com@other.com/",
            "wss://other.com\\.upstox.com/",
            "wss://",
            "wss://:443/",
            "wss://xyz.upstox.com:x/",
        ] {
            assert_eq!(host(wrong), None, "{wrong}");
        }
        assert_eq!(secret_of("wss://a/b?requestId=1&code=abc&x=1"), "abc");
    }
}
