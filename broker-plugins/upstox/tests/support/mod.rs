//! A simulated Upstox, and the app's side of the plugin's program. Its answers
//! follow Upstox's documents. No real token is used here.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc::{channel, Receiver};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use eod_broker_kit::broker::{BrokerFoundV1, BrokerMessageV1, BrokerPriceV1};
use flate2::{write::GzEncoder, Compression};
use prost::Message as _;
use tempfile::TempDir;
use tungstenite::{Message, WebSocket};

// The very types of the plugin. Their numbers are checked in `live.rs`.
#[path = "../../src/messages.rs"]
mod messages;
use messages::{Feed, FeedResponse, FullFeed, IndexFeed, Last, MarketFeed};
#[allow(unused_imports)]
pub use messages::{FIRST, LIVE};

/// As long as a JSON Web Token, and no one.
pub const TOKEN: &str = "made-up.token.of-nobody";
const CODE: &str = "made-up-code";
const SECRETS: [&str; 2] = [TOKEN, CODE];

pub const RELIANCE: &str = "NSE_EQ|INE002A01018";
pub const RELIANCE_BSE: &str = "BSE_EQ|INE002A01018";
pub const NIFTY: &str = "NSE_INDEX|Nifty 50";

pub type Socket = WebSocket<TcpStream>;
/// What happens after the symbols were asked for. The connection ends with it.
pub type Live = Arc<dyn Fn(&mut Socket) + Send + Sync>;
/// The status and body for a request, such as `NSE_EQ%7CINE…/minutes/1/…`.
pub type History = Box<dyn Fn(&str) -> (u16, String) + Send>;

/// What the simulated Upstox does. A test changes what it is about.
pub struct Play {
    /// The lines of NSE and of BSE.
    pub lists: Option<[String; 2]>,
    pub history: History,
    /// The token that Upstox accepts.
    pub token: &'static str,
    /// The status of an answer to a good token.
    pub status: u16,
    /// The address for live prices, when it is another one than its own.
    pub address: Option<&'static str>,
    /// Its document names it `authorized_redirect_uri`. Only the first of
    /// these names has an address that works.
    pub address_names: &'static [&'static str],
    /// The connection for live prices gets no answer.
    pub hangs: bool,
    /// It is refused with this status.
    pub refuses: Option<u16>,
    /// How many groups of symbols come before `live`.
    pub groups: usize,
    pub live: Live,
}

pub fn share(segment: &str, series: &str, isin: &str, symbol: &str) -> String {
    format!(
        r#"{{"segment":"{segment}","name":"{symbol} LTD","exchange":"NSE","isin":"{isin}","instrument_type":"{series}","instrument_key":"{segment}|{isin}","lot_size":1,"freeze_quantity":100000.0,"exchange_token":"1","tick_size":5.0,"trading_symbol":"{symbol}","security_type":"NORMAL"}}"#
    )
}

pub fn index(segment: &str, name: &str) -> String {
    format!(
        r#"{{"segment":"{segment}","name":"{name}","instrument_type":"INDEX","instrument_key":"{segment}|{name}","exchange_token":"1","trading_symbol":"{name}"}}"#
    )
}

pub fn lists() -> [String; 2] {
    [
        [
            share("NSE_EQ", "EQ", "INE002A01018", "RELIANCE"),
            share("NSE_EQ", "EQ", "INE101A01026", "M&M"),
            share("NSE_EQ", "EQ", "INE000000001", "TWICE"),
            share("NSE_EQ", "BE", "INE000000002", "TWICE"),
            index("NSE_INDEX", "Nifty 50"),
        ]
        .join(","),
        [
            share("BSE_EQ", "A", "INE002A01018", "RELIANCE"),
            index("BSE_INDEX", "SENSEX"),
        ]
        .join(","),
    ]
}

impl Default for Play {
    fn default() -> Self {
        Self {
            lists: Some(lists()),
            history: Box::new(|_| (200, candles(&[]))),
            token: TOKEN,
            status: 200,
            address: None,
            address_names: &["authorized_redirect_uri"],
            hangs: false,
            refuses: None,
            groups: 1,
            live: Arc::new(stay),
        }
    }
}

/// An answer with these candles at 1234.05 to 1235.15.
pub fn candles(times: &[&str]) -> String {
    let one = |time: &&str| format!(r#"["{time}",1234.05,1236,1233.5,1235.15,900,0]"#);
    let all: Vec<_> = times.iter().map(one).collect();
    format!(
        r#"{{"status":"success","data":{{"candles":[{}]}}}}"#,
        all.join(",")
    )
}

pub fn wrong(code: &str, message: &str) -> String {
    format!(
        r#"{{"status":"error","errors":[{{"errorCode":"{code}","message":"{message}","propertyPath":null,"invalidValue":null,"error_code":"{code}"}}]}}"#
    )
}

/// One message with the values of these symbols: name, price, volume and time
/// in milliseconds.
pub fn values(kind: i32, all: &[(&str, f64, i64, i64)]) -> Vec<u8> {
    let feeds = all.iter().map(|(name, price, volume, time)| {
        let last = Some(Last {
            price: *price,
            time: *time,
        });
        let is_index = name.contains("_INDEX|");
        let full = FullFeed {
            market: (!is_index).then_some(MarketFeed {
                last,
                volume: *volume,
            }),
            index: is_index.then_some(IndexFeed { last }),
        };
        (name.to_string(), Feed { full: Some(full) })
    });
    FeedResponse {
        kind,
        feeds: feeds.collect::<HashMap<_, _>>(),
        sent: now_ms(),
    }
    .encode_to_vec()
}

pub struct Upstox {
    port: u16,
    play: Arc<Mutex<Play>>,
    /// Every address that was asked for, and every group of symbols.
    asked: Arc<Mutex<Vec<String>>>,
    /// Live connections that are open now.
    pub open: Arc<AtomicUsize>,
}

impl Upstox {
    pub fn start(play: Play) -> Self {
        let door = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let one = Self {
            port: door.local_addr().unwrap().port(),
            play: Arc::new(Mutex::new(play)),
            asked: Arc::default(),
            open: Arc::default(),
        };
        let (port, play) = (one.port, Arc::clone(&one.play));
        let (asked, open) = (Arc::clone(&one.asked), Arc::clone(&one.open));
        thread::spawn(move || {
            for visitor in door.incoming().flatten() {
                let (play, asked, open) =
                    (Arc::clone(&play), Arc::clone(&asked), Arc::clone(&open));
                thread::spawn(move || serve(visitor, port, &play, &asked, &open));
            }
        });
        one
    }

    pub fn play(&self) -> MutexGuard<'_, Play> {
        self.play.lock().unwrap()
    }

    /// What was asked for that begins with this.
    pub fn asked(&self, start: &str) -> Vec<String> {
        let asked = self.asked.lock().unwrap();
        let fits = asked.iter().filter(|one| one.starts_with(start));
        fits.cloned().collect()
    }

    pub fn port(&self) -> String {
        self.port.to_string()
    }
}

fn packed(lines: &str) -> Vec<u8> {
    let mut file = GzEncoder::new(Vec::new(), Compression::fast());
    write!(file, "[{lines}]").unwrap();
    file.finish().unwrap()
}

/// The first lines of a request, without taking them away.
fn head(visitor: &TcpStream) -> Option<String> {
    let mut seen = [0; 8 * 1024];
    let until = Instant::now() + Duration::from_secs(5);
    while Instant::now() < until {
        let count = visitor.peek(&mut seen).ok().filter(|count| *count > 0)?;
        let text = String::from_utf8_lossy(&seen[..count]);
        if text.contains("\r\n\r\n") {
            return Some(text.into_owned());
        }
        thread::sleep(Duration::from_millis(5));
    }
    None
}

fn serve(
    visitor: TcpStream,
    port: u16,
    play: &Mutex<Play>,
    asked: &Mutex<Vec<String>>,
    open: &AtomicUsize,
) {
    let Some(head) = head(&visitor) else {
        return;
    };
    let path = head.split(' ').nth(1).unwrap().to_string();
    if path.starts_with("/live?") {
        open.fetch_add(1, Ordering::SeqCst);
        serve_live(visitor, &path, play, asked);
        open.fetch_sub(1, Ordering::SeqCst);
        return;
    }
    asked.lock().unwrap().push(path.clone());
    let play = play.lock().unwrap();
    let bearer = format!("bearer {}", play.token);
    let known = head.lines().any(|line| {
        let header = line.split_once(": ");
        header.is_some_and(|(name, value)| {
            name.eq_ignore_ascii_case("authorization") && value.eq_ignore_ascii_case(&bearer)
        })
    });
    let refused = || {
        (
            401,
            wrong("UDAPI100050", "Invalid token used to access API").into_bytes(),
        )
    };
    let (status, body) = if let Some(file) = path.strip_prefix("/list/") {
        // The token goes nowhere else.
        assert!(!head.to_lowercase().contains("authorization"), "{head}");
        let place = ["NSE.json.gz", "BSE.json.gz"];
        let place = place.iter().position(|one| *one == file).unwrap();
        match &play.lists {
            Some(lists) => (200, packed(&lists[place])),
            None => (503, Vec::new()),
        }
    } else if !known {
        refused()
    } else if path == "/authorize" {
        let own = format!("ws://127.0.0.1:{port}/live?requestId=1&code={CODE}");
        let address = play.address.map_or(own, str::to_string);
        let mut data = serde_json::Map::new();
        for (place, name) in play.address_names.iter().enumerate() {
            let other = "wss://other.com/".to_string();
            let value = if place == 0 { address.clone() } else { other };
            data.insert(name.to_string(), value.into());
        }
        let good = serde_json::json!({ "status": "success", "data": data }).to_string();
        (play.status, good.into_bytes())
    } else if let Some(wanted) = path.strip_prefix("/history/") {
        let (status, body) = (play.history)(wanted);
        (status, body.into_bytes())
    } else {
        panic!("{path}")
    };
    drop(play);
    let mut visitor = visitor;
    // So that it is not reset while the answer is on its way.
    let mut taken = BufReader::new(visitor.try_clone().unwrap());
    let mut line = String::new();
    while taken.read_line(&mut line).unwrap_or(0) > 2 {
        line.clear();
    }
    let head = format!(
        "HTTP/1.1 {status} Any\r\nConnection: close\r\nContent-Length: {}\r\n\r\n",
        body.len()
    );
    let _ = visitor.write_all(head.as_bytes());
    let _ = visitor.write_all(&body);
}

fn serve_live(mut visitor: TcpStream, path: &str, play: &Mutex<Play>, asked: &Mutex<Vec<String>>) {
    assert_eq!(path, format!("/live?requestId=1&code={CODE}"));
    let (hangs, refuses, groups, live) = {
        let play = play.lock().unwrap();
        (
            play.hangs,
            play.refuses,
            play.groups,
            Arc::clone(&play.live),
        )
    };
    if hangs {
        return thread::sleep(Duration::from_secs(60));
    }
    if let Some(status) = refuses {
        let answer = format!("HTTP/1.1 {status} Any\r\nContent-Length: 0\r\n\r\n");
        let _ = visitor.write_all(answer.as_bytes());
        return thread::sleep(Duration::from_millis(200));
    }
    let Ok(mut socket) = tungstenite::accept(visitor) else {
        return;
    };
    for _ in 0..groups {
        let Some(group) = read(&mut socket) else {
            return;
        };
        assert_eq!(
            (&group["method"], &group["data"]["mode"]),
            (&"sub".into(), &"full".into())
        );
        let keys = group["data"]["instrumentKeys"].as_array().unwrap();
        let keys: Vec<_> = keys.iter().map(|key| key.as_str().unwrap()).collect();
        asked
            .lock()
            .unwrap()
            .push(format!("live {}", keys.join("#")));
    }
    // The state of the markets comes first.
    let state = FeedResponse {
        kind: 2,
        feeds: HashMap::new(),
        sent: now_ms() - 60_000,
    };
    say(&mut socket, state.encode_to_vec());
    live(&mut socket);
}

/// Upstox reads only binary messages.
fn read(socket: &mut Socket) -> Option<serde_json::Value> {
    loop {
        match socket.read().ok()? {
            Message::Binary(bytes) => return serde_json::from_slice(&bytes).ok(),
            Message::Text(_) | Message::Close(_) => return None,
            _ => {}
        }
    }
}

pub fn say(socket: &mut Socket, message: Vec<u8>) -> bool {
    socket.send(Message::binary(message)).is_ok()
}

/// Until the plugin leaves. Pings are answered.
pub fn stay(socket: &mut Socket) {
    while socket.read().is_ok() {}
}

pub fn now_ms() -> i64 {
    let time = SystemTime::now().duration_since(UNIX_EPOCH).unwrap();
    time.as_millis() as i64
}

pub fn now() -> i64 {
    now_ms() / 1_000
}

/// The plugin's program with the simulated Upstox, as the app talks to it.
pub struct Plugin {
    program: Child,
    input: Option<ChildStdin>,
    messages: Receiver<BrokerMessageV1>,
}

impl Plugin {
    /// `folder` is the plugin's own, which stays from one start to the next.
    pub fn start(upstox: &Upstox, folder: &TempDir) -> Self {
        let mut program = Command::new(env!("CARGO_BIN_EXE_upstox_simulated"))
            .env("UPSTOX_SIMULATED", upstox.port())
            .current_dir(folder.path())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let output = program.stdout.take().unwrap();
        let (sender, messages) = channel();
        thread::spawn(move || {
            for line in BufReader::new(output).lines() {
                let line = line.unwrap();
                // What is kept is the one message that may have a secret.
                let kept = line.starts_with(r#"{"type":"saveSecret""#);
                let secret = SECRETS.iter().any(|secret| line.contains(secret));
                assert!(kept || !secret, "{line}");
                let message = BrokerMessageV1::from_line(&line).unwrap();
                if sender.send(message).is_err() {
                    return;
                }
            }
        });
        let input = program.stdin.take();
        Self {
            program,
            input,
            messages,
        }
    }

    /// Started and logged in with what the app has kept, as Connect does it.
    pub fn logged_in(upstox: &Upstox, folder: &TempDir) -> Self {
        let mut plugin = Self::start(upstox, folder);
        plugin.log_in_again(TOKEN);
        assert_eq!(plugin.login_problem(), None);
        plugin
    }

    pub fn log_in_again(&mut self, token: &str) {
        let login = serde_json::json!({ "type": "login", "saved": { "token": token } });
        self.say(&login.to_string());
    }

    pub fn log_in(&mut self, token: &str) {
        let login = serde_json::json!({ "type": "login", "values": { "token": token } });
        self.say(&login.to_string());
    }

    pub fn say(&mut self, line: &str) {
        let input = self.input.as_mut().unwrap();
        writeln!(input, "{line}").unwrap();
    }

    /// The next message, in the time that the app gives.
    pub fn next(&self) -> BrokerMessageV1 {
        self.next_within(10)
    }

    pub fn next_within(&self, seconds: u64) -> BrokerMessageV1 {
        self.messages
            .recv_timeout(Duration::from_secs(seconds))
            .expect("no message in time")
    }

    pub fn is_silent_for(&self, wait: Duration) -> bool {
        self.messages.recv_timeout(wait).is_err()
    }

    pub fn login_problem(&self) -> Option<String> {
        match self.next() {
            BrokerMessageV1::LoginState {
                logged_in, problem, ..
            } => {
                assert_eq!(logged_in, problem.is_none());
                problem
            }
            other => panic!("{other:?}"),
        }
    }

    pub fn break_reason(&self, seconds: u64) -> String {
        match self.next_within(seconds) {
            BrokerMessageV1::Disconnected { reason } => reason,
            other => panic!("{other:?}"),
        }
    }

    pub fn find(&mut self, symbols: &str) -> Result<Vec<BrokerFoundV1>, String> {
        self.say(&format!(
            r#"{{"type":"findSymbols","requestId":1,"symbols":[{}]}}"#,
            listed(symbols)
        ));
        match self.next() {
            BrokerMessageV1::Symbols { symbols, .. } => Ok(symbols),
            BrokerMessageV1::Failed { message, .. } => Err(message),
            other => panic!("{other:?}"),
        }
    }

    pub fn start_prices(&mut self, symbols: &str) {
        self.say(&format!(
            r#"{{"type":"startPrices","symbols":[{}]}}"#,
            listed(symbols)
        ));
    }

    pub fn next_prices(&self) -> Vec<BrokerPriceV1> {
        match self.next() {
            BrokerMessageV1::Prices { prices } => prices,
            other => panic!("{other:?}"),
        }
    }

    /// Whether it ends in the 3 seconds that the app gives it.
    pub fn ends(mut self, last_word: Option<&str>) -> bool {
        if let Some(word) = last_word {
            self.say(word);
        }
        self.input = None;
        let until = Instant::now() + Duration::from_secs(3);
        while Instant::now() < until {
            if self.program.try_wait().unwrap().is_some() {
                return true;
            }
            thread::sleep(Duration::from_millis(20));
        }
        false
    }
}

impl Drop for Plugin {
    fn drop(&mut self) {
        let _ = self.program.kill();
        let _ = self.program.wait();
    }
}

/// `NSE:RELIANCE NSE:M&M` as symbols of a message.
fn listed(symbols: &str) -> String {
    let symbols = symbols.split(' ').map(|symbol| {
        let (exchange, symbol) = symbol.split_once(':').unwrap();
        format!(r#"{{"exchange":"{exchange}","symbol":"{symbol}"}}"#)
    });
    symbols.collect::<Vec<_>>().join(",")
}
