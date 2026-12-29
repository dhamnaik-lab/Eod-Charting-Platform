//! A simulated DhamTaHub-X, and the app's side of the plugin's program.

#[path = "../../src/time.rs"]
#[allow(dead_code)]
pub mod time;

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc::{channel, Receiver};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use eod_broker_kit::broker::{BrokerFoundV1, BrokerMessageV1, BrokerPriceV1};

pub const KEY: &str = "dthx_made-up_key-for_tests";

pub type Live = Box<dyn Fn(&mut TcpStream) + Send + Sync>;

/// What the simulated DhamTaHub-X does. A test changes what it is about.
pub struct Play {
    pub broker: Option<&'static str>,
    pub connected: bool,
    pub allowed: usize,
    /// It takes a request and never answers.
    pub hangs: bool,
    /// The status and the body for `/v1/live` instead of prices.
    pub refuses_live: Option<(u16, String)>,
    /// Writes the lines of `/v1/live`. The connection ends with it.
    pub live: Live,
    pub history: String,
}

impl Default for Play {
    fn default() -> Self {
        Self {
            broker: Some("Definedge"),
            connected: true,
            allowed: 500,
            hangs: false,
            refuses_live: None,
            live: Box::new(|_| {}),
            history: r#"{"bars":[]}"#.to_string(),
        }
    }
}

pub struct Hub {
    pub port: u16,
    /// Every address that was asked for with the right key.
    pub asked: Arc<Mutex<Vec<String>>>,
    /// Whether the key is known. The user can remove it.
    pub knows_key: Arc<AtomicBool>,
    /// Live connections that are open now.
    pub open: Arc<AtomicUsize>,
}

impl Hub {
    pub fn start(play: Play) -> Self {
        let door = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let hub = Self {
            port: door.local_addr().unwrap().port(),
            asked: Arc::default(),
            knows_key: Arc::new(AtomicBool::new(true)),
            open: Arc::default(),
        };
        let play = Arc::new(play);
        let (port, asked) = (hub.port, Arc::clone(&hub.asked));
        let (knows_key, open) = (Arc::clone(&hub.knows_key), Arc::clone(&hub.open));
        thread::spawn(move || {
            for visitor in door.incoming().flatten() {
                let (play, asked) = (Arc::clone(&play), Arc::clone(&asked));
                let (knows_key, open) = (Arc::clone(&knows_key), Arc::clone(&open));
                thread::spawn(move || {
                    serve(visitor, port, &play, &asked, &knows_key, &open);
                });
            }
        });
        hub
    }

    pub fn count(&self, start: &str) -> usize {
        let asked = self.asked.lock().unwrap();
        asked.iter().filter(|path| path.starts_with(start)).count()
    }
}

fn serve(
    mut visitor: TcpStream,
    port: u16,
    play: &Play,
    asked: &Mutex<Vec<String>>,
    knows_key: &AtomicBool,
    open: &AtomicUsize,
) {
    let mut head = Vec::new();
    let mut byte = [0];
    while !head.ends_with(b"\r\n\r\n") {
        if visitor.read(&mut byte).unwrap_or(0) == 0 {
            return;
        }
        head.push(byte[0]);
    }
    if play.hangs {
        let _ = visitor.read(&mut byte);
        return;
    }
    let head = String::from_utf8(head).unwrap();
    let mut lines = head.lines();
    let path = lines
        .next()
        .unwrap()
        .strip_prefix("GET ")
        .and_then(|line| line.strip_suffix(" HTTP/1.0"))
        .unwrap()
        .to_string();
    let headers: Vec<_> = lines.collect();
    // DhamTaHub-X refuses every other host as a web page.
    assert!(headers.contains(&format!("Host: 127.0.0.1:{port}").as_str()));
    let known = headers.contains(&format!("Authorization: Bearer {KEY}").as_str());
    if !known || !knows_key.load(Ordering::SeqCst) {
        let body = r#"{"error":"wrong_key","message":"This key is not known here."}"#;
        return answer(&mut visitor, 401, body);
    }
    asked.lock().unwrap().push(path.clone());
    let (place, query) = path.split_once('?').unwrap_or((&path, ""));
    match place {
        "/v1/status" => {
            let broker = play
                .broker
                .map_or("null".to_string(), |name| format!("\"{name}\""));
            let body = format!(
                r#"{{"app":"TickAnvil","version":"1.0","broker":{broker},"connected":{},"login_ends":null,"symbols_in_use":3,"symbols_allowed":{}}}"#,
                play.connected, play.allowed
            );
            answer(&mut visitor, 200, &body);
        }
        "/v1/symbols" => answer(&mut visitor, 200, &symbols(query)),
        "/v1/history" => answer(&mut visitor, 200, &play.history),
        "/v1/live" => {
            if let Some((status, body)) = &play.refuses_live {
                return answer(&mut visitor, *status, body);
            }
            answer(&mut visitor, 200, "");
            open.fetch_add(1, Ordering::SeqCst);
            (play.live)(&mut visitor);
            open.fetch_sub(1, Ordering::SeqCst);
        }
        _ => panic!("{place}"),
    }
}

fn answer(visitor: &mut TcpStream, status: u16, body: &str) {
    let head = format!("HTTP/1.1 {status} Any\r\nConnection: close\r\nCache-Control: no-store");
    let _ = write!(visitor, "{head}\r\n\r\n{body}");
}

/// Names as in the real list of Definedge of 24 December 2026. `INFRA` is a
/// fund on NSE and an index of BSE, and an index comes first.
fn symbols(query: &str) -> String {
    let list: &[(&str, &str, &str)] = match query {
        "kind=index&limit=1000000" => &[
            ("NIFTY", "NSE", "NIFTY"),
            ("NIFTY-IT", "NSE", "NIFTY IT"),
            ("INFRA", "BSE", "INFRA"),
        ],
        "kind=share&limit=1000000" => &[
            ("RELIANCE", "NSE", "RELIANCE"),
            ("M-M", "NSE", "M&M"),
            ("INFRA", "NSE", "INFRA"),
            ("AEGISTEST", "BSE", "AEGISTEST"),
        ],
        // With an exchange, the answer would be another name's.
        _ => panic!("{query}"),
    };
    let lines: Vec<_> = list
        .iter()
        .map(|(symbol, exchange, underlying)| {
            format!(
                r#"{{"symbol":"{symbol}","name":"Any","kind":"any","exchange":"{exchange}","underlying":"{underlying}","expiry":null,"strike":null,"lot_size":1,"tick_size":0.05}}"#
            )
        })
        .collect();
    format!(
        r#"{{"found":{},"symbols":[{}]}}"#,
        lines.len(),
        lines.join(",")
    )
}

pub fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs() as i64
}

pub fn status_line(connected: bool) -> String {
    format!("{{\"type\":\"status\",\"broker\":\"Definedge\",\"connected\":{connected}}}\n")
}

/// `time` is in seconds since 1970.
pub fn price_line(symbol: &str, time: i64, price: &str, volume: i64) -> String {
    format!(
        "{{\"type\":\"price\",\"symbol\":\"{symbol}\",\"time\":\"{}+05:30\",\"price\":{price},\"volume\":{volume},\"oi\":0,\"open\":null,\"high\":null,\"low\":null,\"previous_close\":1230.5}}\n",
        time::india_text(time)
    )
}

/// Until the plugin leaves.
pub fn stay(visitor: &mut TcpStream) {
    let _ = visitor.read(&mut [0]);
}

/// The plugin's program, as the app talks to it.
pub struct Plugin {
    program: Child,
    input: Option<ChildStdin>,
    messages: Receiver<BrokerMessageV1>,
}

impl Plugin {
    pub fn start() -> Self {
        let mut program = Command::new(env!("CARGO_BIN_EXE_eod-broker-dhamtahub-x"))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let output = program.stdout.take().unwrap();
        let (sender, messages) = channel();
        thread::spawn(move || {
            for line in BufReader::new(output).lines() {
                let line = line.unwrap();
                // The kept key is the one message that may have it.
                assert!(
                    !line.contains(KEY) || line.starts_with(r#"{"type":"saveSecret""#),
                    "{line}"
                );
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

    /// Started and logged in with what the app has kept.
    pub fn logged_in(hub: &Hub) -> Self {
        let mut plugin = Self::start();
        plugin.say(&format!(
            r#"{{"type":"login","saved":{{"key":"{KEY}","port":"{}"}}}}"#,
            hub.port
        ));
        assert_eq!(plugin.login_problem(), None);
        plugin
    }

    pub fn say(&mut self, line: &str) {
        let input = self.input.as_mut().unwrap();
        writeln!(input, "{line}").unwrap();
    }

    pub fn log_in(&mut self, key: &str, port: u16) {
        self.say(&format!(
            r#"{{"type":"login","values":{{"key":"{key}","port":"{port}"}}}}"#
        ));
    }

    pub fn next_within(&self, seconds: u64) -> BrokerMessageV1 {
        self.messages
            .recv_timeout(Duration::from_secs(seconds))
            .expect("no message in time")
    }

    /// The next message, in the time that the app gives.
    pub fn next(&self) -> BrokerMessageV1 {
        self.next_within(10)
    }

    pub fn is_silent_for(&self, wait: Duration) -> bool {
        self.messages.recv_timeout(wait).is_err()
    }

    pub fn login_problem(&self) -> Option<String> {
        loop {
            match self.next() {
                BrokerMessageV1::SaveSecret { .. } => {}
                BrokerMessageV1::LoginState {
                    logged_in, problem, ..
                } => {
                    assert_eq!(logged_in, problem.is_none());
                    return problem;
                }
                other => panic!("{other:?}"),
            }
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

    /// Why the prices ended. Everything before it is thrown away.
    pub fn disconnected_within(&self, seconds: u64) -> String {
        let until = Instant::now() + Duration::from_secs(seconds);
        loop {
            let left = until.saturating_duration_since(Instant::now());
            match self.messages.recv_timeout(left).expect("no end in time") {
                BrokerMessageV1::Disconnected { reason } => return reason,
                BrokerMessageV1::Failed { message, .. } => return message,
                _ => {}
            }
        }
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
