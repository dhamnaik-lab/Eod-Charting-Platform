//! A simulated Definedge, and the app's side of the plugin's program. Its
//! answers follow Definedge's documents. No real login is used here.

use std::io::{BufRead, BufReader, Cursor, Read, Write};
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc::{channel, Receiver};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use eod_broker_kit::broker::{BrokerFoundV1, BrokerMessageV1, BrokerPriceV1};
use sha2::{Digest, Sha256};
use tempfile::TempDir;
use tungstenite::{Message, WebSocket};

pub const TOKEN: &str = "made-up/token";
pub const SECRET: &str = "made-up-secret";
pub const CODE: &str = "424242";
const OTP_TOKEN: &str = "made-up-otp-token";
pub const SESSION: &str = "made-up-session-key";
const SOCKET: &str = "made-up-socket-token";
const USER: &str = "MADEUP1";
const SECRETS: [&str; 6] = [TOKEN, SECRET, OTP_TOKEN, SESSION, SOCKET, USER];

/// Lines as in the real list, with all fifteen columns.
pub const LIST: &str = "NSE,2885,RELIANCE,RELIANCE-EQ,EQ,01011980,10,1,EQ,0,2,1,INE002A01018,1.000000,RELIANCE INDUSTRIES LTD
BSE,500325,RELIANCE,RELIANCE,A,01011980,5,1,A,0,2,1,INE002A01018,1.000000,RELIANCE INDUSTRIES LTD.
NSE,2031,M&M,M&M-EQ,EQ,01011980,10,1,EQ,0,2,1,INE101A01026,1.000000,MAHINDRA, AND MAHINDRA LTD
NSE,26000,Nifty 50,Nifty 50,IDX,01011980,5,1,,0,2,1,,1.000000,
BSE,1,SENSEX,SENSEX,IDX,01011980,1,1,,0,2,1,,1.000000,
NFO,48757,RELIANCE,RELIANCE28JAN27F,FUTSTK,28012027,10,500,,0,2,1,,1.000000,
";

pub type Socket = WebSocket<TcpStream>;
/// What happens after the symbols were asked for. The connection ends with it.
pub type Live = Arc<dyn Fn(&mut Socket) + Send + Sync>;

/// The status and body for a request, such as `NSE/2885/minute/…`.
pub type History = Box<dyn Fn(&str) -> (u16, String) + Send>;

/// What the simulated Definedge does. A test changes what it is about.
pub struct Play {
    pub list: Option<Vec<u8>>,
    pub history: History,
    /// The session of the last login. Another program can end it.
    pub session: &'static str,
    /// The answer to the login for prices comes, or nothing does.
    pub hangs: bool,
    pub live: Live,
}

impl Default for Play {
    fn default() -> Self {
        Self {
            list: Some(packed(LIST)),
            history: Box::new(|_| (204, String::new())),
            session: SESSION,
            hangs: false,
            live: Arc::new(stay),
        }
    }
}

pub struct Definedge {
    web: u16,
    live: u16,
    play: Arc<Mutex<Play>>,
    /// Every address that was asked for, and every group of symbols.
    asked: Arc<Mutex<Vec<String>>>,
    /// Live connections that are open now.
    pub open: Arc<AtomicUsize>,
}

impl Definedge {
    pub fn start(play: Play) -> Self {
        let door = || TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let (web, live) = (door(), door());
        let port = |door: &TcpListener| door.local_addr().unwrap().port();
        let one = Self {
            web: port(&web),
            live: port(&live),
            play: Arc::new(Mutex::new(play)),
            asked: Arc::default(),
            open: Arc::default(),
        };
        let (play, asked) = (Arc::clone(&one.play), Arc::clone(&one.asked));
        thread::spawn(move || {
            for visitor in web.incoming().flatten() {
                let (play, asked) = (Arc::clone(&play), Arc::clone(&asked));
                thread::spawn(move || serve(visitor, &play, &asked));
            }
        });
        let (play, asked, open) = (
            Arc::clone(&one.play),
            Arc::clone(&one.asked),
            Arc::clone(&one.open),
        );
        thread::spawn(move || {
            for visitor in live.incoming().flatten() {
                let (play, asked, open) =
                    (Arc::clone(&play), Arc::clone(&asked), Arc::clone(&open));
                thread::spawn(move || {
                    open.fetch_add(1, Ordering::SeqCst);
                    serve_live(visitor, &play, &asked);
                    open.fetch_sub(1, Ordering::SeqCst);
                });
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

    pub fn ports(&self) -> String {
        format!("{},{}", self.web, self.live)
    }
}

pub fn packed(list: &str) -> Vec<u8> {
    let mut archive = zip::ZipWriter::new(Cursor::new(Vec::new()));
    let options = zip::write::SimpleFileOptions::default();
    archive.start_file("allmaster.csv", options).unwrap();
    archive.write_all(list.as_bytes()).unwrap();
    archive.finish().unwrap().into_inner()
}

fn serve(mut visitor: TcpStream, play: &Mutex<Play>, asked: &Mutex<Vec<String>>) {
    let mut input = BufReader::new(visitor.try_clone().unwrap());
    let mut lines = Vec::new();
    loop {
        let mut line = String::new();
        if input.read_line(&mut line).unwrap_or(0) == 0 {
            return;
        }
        if line.trim_end().is_empty() {
            break;
        }
        lines.push(line.trim_end().to_string());
    }
    let header = |name: &str| {
        lines[1..].iter().find_map(|line| {
            let (key, value) = line.split_once(": ")?;
            key.eq_ignore_ascii_case(name).then(|| value.to_string())
        })
    };
    let path = lines[0].split(' ').nth(1).unwrap().to_string();
    asked.lock().unwrap().push(path.clone());
    let mut body = Vec::new();
    if let Some(length) = header("content-length") {
        let length = length.parse().unwrap();
        input.take(length).read_to_end(&mut body).unwrap();
    }
    let play = play.lock().unwrap();
    let known = header("authorization").as_deref() == Some(play.session);
    let (status, answer) = if path == "/allmaster.zip" {
        match &play.list {
            Some(list) => (200, list.clone()),
            None => (503, Vec::new()),
        }
    } else if let Some(token) = path.strip_prefix("/sign-in/login/") {
        let right = token == "made-up%2Ftoken" && header("api_secret").as_deref() == Some(SECRET);
        text(if right {
            (
                200,
                format!(r#"{{"otp_token":"{OTP_TOKEN}","message":"OTP is sent to mobile XXXX."}}"#),
            )
        } else {
            (400, format!(r#"{{"message":"{token} is wrong"}}"#))
        })
    } else if path == "/sign-in/token" {
        let check = Sha256::digest(format!("{OTP_TOKEN}{CODE}{SECRET}"));
        let check: String = check.iter().map(|byte| format!("{byte:02x}")).collect();
        let right = serde_json::json!({ "otp_token": OTP_TOKEN, "otp": CODE, "ac": check });
        text(
            if serde_json::from_slice::<serde_json::Value>(&body).unwrap() == right {
                (
                    200,
                    format!(
                        r#"{{"api_session_key":"{SESSION}","susertoken":"{SOCKET}","uid":"{USER}","actid":"{USER}"}}"#
                    ),
                )
            } else {
                (401, r#"{"message":"Invalid OTP"}"#.to_string())
            },
        )
    } else if path.starts_with("/quotes/") {
        text((
            200,
            if known {
                r#"{"status":"SUCCESS","ltp":"1234.05"}"#.to_string()
            } else {
                r#"{"status":"ERROR","message":"Session Expired : Invalid Session Key"}"#
                    .to_string()
            },
        ))
    } else if let Some(wanted) = path.strip_prefix("/history/") {
        text(if known {
            (play.history)(wanted)
        } else {
            (401, String::new())
        })
    } else {
        panic!("{path}")
    };
    drop(play);
    let head = format!(
        "HTTP/1.1 {status} Any\r\nConnection: close\r\nContent-Length: {}\r\n\r\n",
        answer.len()
    );
    let _ = visitor.write_all(head.as_bytes());
    let _ = visitor.write_all(&answer);
}

fn text((status, body): (u16, String)) -> (u16, Vec<u8>) {
    (status, body.into_bytes())
}

fn serve_live(visitor: TcpStream, play: &Mutex<Play>, asked: &Mutex<Vec<String>>) {
    let Ok(mut socket) = tungstenite::accept(visitor) else {
        return;
    };
    let Some(hello) = read(&mut socket) else {
        return;
    };
    let (session, hangs, live) = {
        let play = play.lock().unwrap();
        (play.session, play.hangs, Arc::clone(&play.live))
    };
    if hangs {
        return stay(&mut socket);
    }
    let right = serde_json::json!({
        "t": "c", "uid": USER, "actid": USER, "source": "TRTP", "susertoken": SOCKET
    });
    if hello != right || session != SESSION {
        say(&mut socket, r#"{"t":"ck","s":"NOT_OK"}"#);
        return stay(&mut socket);
    }
    say(
        &mut socket,
        &format!(r#"{{"t":"ck","s":"OK","uid":"{USER}"}}"#),
    );
    let Some(symbols) = read(&mut socket) else {
        return;
    };
    assert_eq!(symbols["t"], "t");
    let symbols = symbols["k"].as_str().unwrap().to_string();
    asked.lock().unwrap().push(format!("live {symbols}"));
    live(&mut socket);
}

pub fn read(socket: &mut Socket) -> Option<serde_json::Value> {
    loop {
        match socket.read().ok()? {
            Message::Text(text) => return serde_json::from_str(&text).ok(),
            Message::Close(_) => return None,
            _ => {}
        }
    }
}

pub fn say(socket: &mut Socket, text: &str) -> bool {
    socket.send(Message::text(text.to_string())).is_ok()
}

/// Until the plugin leaves. Pings are answered.
pub fn stay(socket: &mut Socket) {
    while socket.read().is_ok() {}
}

pub fn now() -> i64 {
    let time = SystemTime::now().duration_since(UNIX_EPOCH).unwrap();
    time.as_secs() as i64
}

/// The plugin's program with the simulated Definedge, as the app talks to it.
pub struct Plugin {
    program: Child,
    input: Option<ChildStdin>,
    messages: Receiver<BrokerMessageV1>,
}

impl Plugin {
    /// `folder` is the plugin's own, which stays from one start to the next.
    pub fn start(definedge: &Definedge, folder: &TempDir) -> Self {
        let mut program = Command::new(env!("CARGO_BIN_EXE_definedge_simulated"))
            .env("DEFINEDGE_SIMULATED", definedge.ports())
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

    /// Started and logged in with what the app has kept.
    pub fn logged_in(definedge: &Definedge, folder: &TempDir) -> Self {
        let mut plugin = Self::start(definedge, folder);
        plugin.log_in_again(now() + 3_600);
        assert_eq!(plugin.login_problem(), None);
        plugin
    }

    /// As Connect does it.
    pub fn log_in_again(&mut self, ends: i64) {
        let session = serde_json::json!({
            "session_key": SESSION, "socket_token": SOCKET, "user": USER, "account": USER, "ends": ends
        });
        let saved = serde_json::json!({
            "apiToken": TOKEN, "apiSecret": SECRET, "session": session.to_string()
        });
        self.say(&serde_json::json!({ "type": "login", "saved": saved }).to_string());
    }

    pub fn log_in(&mut self, token: &str, secret: &str, saved: bool) {
        let saved = if saved {
            serde_json::json!({ "apiToken": TOKEN, "apiSecret": SECRET })
        } else {
            serde_json::json!({})
        };
        let values = serde_json::json!({ "apiToken": token, "apiSecret": secret });
        let login = serde_json::json!({ "type": "login", "values": values, "saved": saved });
        self.say(&login.to_string());
    }

    /// Answers the question for the one-time password.
    pub fn type_code(&mut self, code: Option<&str>) {
        let BrokerMessageV1::Ask { request_id, fields } = self.next() else {
            panic!("no question");
        };
        assert_eq!(fields.len(), 1);
        let mut answer = serde_json::json!({ "type": "answer", "requestId": request_id });
        if let Some(code) = code {
            answer["values"] = serde_json::json!({ "code": code });
        }
        self.say(&answer.to_string());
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

    pub fn next_price(&self) -> BrokerPriceV1 {
        match self.next() {
            BrokerMessageV1::Prices { mut prices } => {
                assert_eq!(prices.len(), 1);
                prices.remove(0)
            }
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
