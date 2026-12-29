//! Symbols, live prices, and 1-minute and daily history from Definedge Securities,
//! through its Integrate API: <https://www.definedgesecurities.com/api-docs/>.
//!
//! - It gives data only. There is no order here.
//! - **Definedge allows one API login for each user.** A new one ends the one
//!   before it, also that of another program.
//! - **No text here may repeat a key or a password.** The app shows these texts.
//! - It does not connect again by itself. The app decides that.

mod history;
mod list;
mod live;
mod ticks;
mod time;
mod web;

use std::path::Path;
use std::process::ExitCode;
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use eod_broker_kit::broker::{
    BrokerBarSizeV1, BrokerBarV1, BrokerHistoryV1, BrokerHoursV1, BrokerListedV1,
    BrokerLoginFieldV1, BrokerReadyV1, BrokerSecretV1, BrokerSymbolKindV1, BrokerSymbolV1,
    BrokerVolumeUnitV1, BrokerVolumeV1, BROKER_CONTRACT_VERSION,
};
use eod_broker_kit::{run, Broker, Login, PriceLine};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};

use history::{decimals_of, Reach, Wanted};
use list::List;
use time::{last_time_of_day, now, DAY_S, SECOND_US};
use web::{in_address, Problem, Web};

/// The app waits 10 seconds for an answer when it connects.
const ANSWER: Duration = Duration::from_secs(8);
/// And 60 seconds in a login, after each step of the user.
const SIGN_IN: Duration = Duration::from_secs(20);
const LIST_AT_LOGIN: Duration = Duration::from_secs(30);
/// After the list could not be loaded, while an older one is there.
const TRY_AGAIN: Duration = Duration::from_secs(600);
const HISTORY: Duration = Duration::from_secs(50);
const ENDED: &str = "Definedge ends every login at 5:30 in the morning. Log in again.";

/// In days, for the app: it asks until nothing older comes.
const NO_LIMIT_DAYS: u32 = 36_500;
/// Its document says that it has the ticks of the last two sessions. With a
/// weekend and holidays between them, they are not older than this.
const TICK_DAYS: u32 = 7;

/// Where Definedge is.
pub struct Addresses {
    pub sign_in: String,
    pub quotes: String,
    pub history: String,
    pub list: String,
    pub live: String,
}

impl Addresses {
    pub fn real() -> Self {
        let text = str::to_string;
        Self {
            sign_in: text("https://signin.definedgesecurities.com/auth/realms/debroking/dsbpkc/"),
            quotes: text("https://integrate.definedgesecurities.com/dart/v1/quotes/"),
            history: text("https://data.definedgesecurities.com/sds/history/"),
            list: text("https://app.definedgesecurities.com/public/allmaster.zip"),
            live: text("wss://trade.definedgesecurities.com/NorenWSTRTP/"),
        }
    }
}

/// Runs the plugin until the app ends it.
pub fn start(addresses: Addresses) -> ExitCode {
    run(Definedge {
        addresses,
        web: Web::default(),
        session: None,
        list: None,
        list_failed: None,
        prices: None,
        reach: Reach::default(),
    })
}

/// What Definedge gives for one login. All of it is secret.
#[derive(Clone, Serialize, Deserialize)]
struct Session {
    session_key: String,
    socket_token: String,
    user: String,
    account: String,
    /// In seconds since 1970.
    ends: i64,
}

struct Definedge {
    addresses: Addresses,
    web: Web,
    session: Option<Session>,
    list: Option<List>,
    /// When the list could not be loaded.
    list_failed: Option<Instant>,
    /// The connection for prices.
    prices: Option<JoinHandle<()>>,
    reach: Reach,
}

impl Definedge {
    /// The login of today, as long as it lasts.
    fn session(&self) -> Result<Session, Problem> {
        match &self.session {
            Some(session) if session.ends > now() => Ok(session.clone()),
            Some(_) => Err(Problem {
                text: ENDED.to_string(),
                login_ended: true,
                not_served: false,
            }),
            None => Err("Log in first.".into()),
        }
    }

    /// Loads the list once a day. An older one is used for some days when
    /// there is no new one.
    fn list(&mut self, wait: Duration) -> Result<&List, Problem> {
        // The app gives each plugin a folder of its own and starts it there.
        let folder = Path::new(".");
        let older = self.list.take().or_else(|| List::kept(folder));
        let usable = older.as_ref().is_some_and(List::is_usable);
        // `find` comes here for each symbol, and must not try each time.
        let failed = self.list_failed;
        let wait_first = usable && failed.is_some_and(|at| at.elapsed() < TRY_AGAIN);
        let list = match older {
            Some(list) if list.is_new() || wait_first => list,
            older => match self.load_list(folder, wait) {
                Ok(list) => list,
                Err(problem) => {
                    self.list_failed = Some(Instant::now());
                    older.filter(|_| usable).ok_or(problem)?
                }
            },
        };
        Ok(self.list.insert(list))
    }

    fn load_list(&mut self, folder: &Path, wait: Duration) -> Result<List, Problem> {
        let until = Instant::now() + wait;
        let answer = self.web.get(&self.addresses.list, None, until)?;
        if answer.status != 200 {
            let status = answer.status;
            return Err(
                format!("Definedge's list of symbols is not there (HTTP {status}).").into(),
            );
        }
        Ok(List::unpack(&answer.body, folder)?)
    }

    /// The login of an earlier start.
    fn use_kept(&mut self, login: &Login) -> Result<i64, String> {
        let session = login.saved("session").ok_or("Log in again.")?;
        let session: Session = serde_json::from_str(session).map_err(|_| "Log in again.")?;
        self.session = Some(session);
        let session = self.session().map_err(|problem| problem.text)?;
        // One price of RELIANCE, to see whether another program has ended the
        // login. Without this, the app would never ask for a new one.
        let address = format!("{}NSE/2885", self.addresses.quotes);
        let until = Instant::now() + ANSWER;
        match self.web.ask(&address, &session.session_key, until) {
            Err(problem) if problem.login_ended => {
                self.session = None;
                Err(problem.text)
            }
            // The internet may be away. The login is still good then, and the
            // next question says what is wrong.
            _ => Ok(session.ends),
        }
    }

    fn sign_in(&mut self, login: &mut Login) -> Result<Session, Problem> {
        #[derive(Deserialize)]
        struct Begun {
            otp_token: String,
        }
        #[derive(Deserialize)]
        struct Done {
            api_session_key: String,
            susertoken: String,
            uid: String,
            #[serde(default)]
            actid: String,
        }

        // An empty field means the one that was kept.
        let value = |name: &str| match login.typed(name).trim() {
            "" => login.saved(name).unwrap_or_default().to_string(),
            typed => typed.to_string(),
        };
        let (token, secret) = (value("apiToken"), value("apiSecret"));
        if token.is_empty() || secret.is_empty() {
            return Err("Fill in both the API token and the API secret.".into());
        }
        if !secret.bytes().all(|byte| byte.is_ascii_graphic()) {
            return Err(
                "The API secret has a character that cannot be right. Copy it again.".into(),
            );
        }

        let address = format!("{}login/{}", self.addresses.sign_in, in_address(&token));
        let until = Instant::now() + SIGN_IN;
        let answer = self
            .web
            .get(&address, Some(("api_secret", &secret)), until)?;
        let begun = answer
            .read::<Begun>()
            .filter(|one| !one.otp_token.is_empty());
        let Some(Begun { otp_token }) = begun else {
            let (status, says) = (answer.status, answer.says(&[&token, &secret]));
            return Err(match status {
                200 | 400 | 401 | 403 | 404 => format!("Definedge did not accept the API token and secret (HTTP {status}). Copy both again from MyAccount, Account, API Config.{says}"),
                _ => format!("Definedge could not be asked for a login (HTTP {status}). Try again later.{says}"),
            }
            .into());
        };

        let values = login.ask(vec![BrokerLoginFieldV1 {
            name: "code".to_string(),
            label: "One-time password, from SMS, email or your authenticator app".to_string(),
            secret: false,
        }])?;
        let code = values.get("code").map_or("", BrokerSecretV1::reveal).trim();
        // Not in Definedge's documents, but its own library sends it.
        let check = Sha256::digest(format!("{otp_token}{code}{secret}"));
        let check: String = check.iter().map(|byte| format!("{byte:02x}")).collect();
        let body = json!({ "otp_token": otp_token, "otp": code, "ac": check }).to_string();
        let address = format!("{}token", self.addresses.sign_in);
        let answer = self.web.post(&address, &body, Instant::now() + SIGN_IN)?;
        let done = answer.read::<Done>().filter(|done| {
            let needed = [&done.api_session_key, &done.susertoken, &done.uid];
            needed.iter().all(|value| !value.is_empty())
        });
        let Some(done) = done else {
            let says = answer.says(&[&token, &secret, &otp_token, code]);
            let status = answer.status;
            return Err(format!("Definedge did not accept the one-time password (HTTP {status}). Choose Log in to get a new one.{says}").into());
        };
        login.keep("apiToken", token);
        login.keep("apiSecret", secret);
        Ok(Session {
            session_key: done.api_session_key,
            socket_token: done.susertoken,
            account: if done.actid.is_empty() {
                done.uid.clone()
            } else {
                done.actid
            },
            user: done.uid,
            ends: last_time_of_day(now(), 5, 30) + DAY_S,
        })
    }
}

impl Broker for Definedge {
    fn ready(&self) -> BrokerReadyV1 {
        let field = |name: &str, label: &str| BrokerLoginFieldV1 {
            name: name.to_string(),
            label: label.to_string(),
            secret: true,
        };
        BrokerReadyV1 {
            contract_version: BROKER_CONTRACT_VERSION,
            login_fields: vec![
                field("apiToken", "API token (empty for the kept one)"),
                field("apiSecret", "API secret (empty for the kept one)"),
            ],
            login_help: "Copy the API token and the API secret from Definedge's MyAccount: Account, API Config. Both are kept encrypted, so later you leave the fields empty and type only the one-time password. Definedge allows one API login at a time: this one ends that of your other programs, such as DhamTaHub-X with AmiBroker. Every login ends at 5:30 in the morning.".to_string(),
            max_symbols: 500,
            heartbeat_ms: 15_000,
            utc_offset_minutes: 330,
            time_precision_us: SECOND_US as u32,
            volume: BrokerVolumeV1::DayTotal,
            gives_symbol_list: true,
            trading_hours: trading_hours(),
            history: past(),
            history_pause_ms: 350,
        }
    }

    fn log_in(&mut self, login: &mut Login) -> Result<Option<i64>, String> {
        self.session = None;
        if login.nothing_typed() {
            return self.use_kept(login).map(|ends| Some(ends * SECOND_US));
        }
        let session = self.sign_in(login).map_err(|problem| problem.text)?;
        let kept = serde_json::to_string(&session).map_err(|_| "The login cannot be kept.")?;
        login.keep("session", kept);
        let ends = session.ends;
        self.session = Some(session);
        // There is more time for it now than at Connect. If it does not work,
        // `find` tries again and says why.
        let _ = self.list(LIST_AT_LOGIN);
        Ok(Some(ends * SECOND_US))
    }

    fn find(&mut self, symbol: &BrokerSymbolV1) -> Result<Option<String>, String> {
        let list = self.list(ANSWER).map_err(|problem| problem.text)?;
        Ok(list.find(symbol).map(|one| one.code))
    }

    fn symbol_list(&mut self, kinds: &[BrokerSymbolKindV1]) -> Result<Vec<BrokerListedV1>, String> {
        let list = self.list(LIST_AT_LOGIN).map_err(|problem| problem.text)?;
        Ok(list.of_kinds(kinds))
    }

    fn start_prices(&mut self, symbols: &[BrokerSymbolV1], line: PriceLine) -> Result<(), String> {
        let until = Instant::now() + ANSWER;
        let session = match self.session() {
            Ok(session) => session,
            Err(problem) => {
                end(&line, &problem);
                return Ok(());
            }
        };
        let list = match self.list(ANSWER) {
            Ok(list) => list,
            Err(problem) => {
                end(&line, &problem);
                return Ok(());
            }
        };
        let mut wanted = Vec::with_capacity(symbols.len());
        for (place, symbol) in symbols.iter().enumerate() {
            let one = list.find(symbol).ok_or_else(|| not_there(symbol))?;
            let is_index = is_index(&one);
            wanted.push((one.code, place as u32, is_index));
        }
        if !list.is_new() {
            line.note("Definedge's new list of symbols could not be loaded. The one of an earlier day is used.");
        }
        let address = self.addresses.live.clone();
        self.prices = Some(std::thread::spawn(move || {
            if let Err(problem) = live::follow(&address, &session, wanted, &line, until) {
                end(&line, &problem);
            }
        }));
        Ok(())
    }

    fn stop_prices(&mut self) {
        // The line is closed, so the thread ends soon. Definedge allows one
        // connection, so the old one has to be closed before a new one.
        if let Some(prices) = self.prices.take() {
            let _ = prices.join();
        }
    }

    fn history(
        &mut self,
        symbol: &BrokerSymbolV1,
        size: BrokerBarSizeV1,
        from_us: i64,
        to_us: i64,
    ) -> Result<Vec<BrokerBarV1>, String> {
        let text = |problem: Problem| problem.text;
        let session = self.session().map_err(text)?;
        let until = Instant::now() + HISTORY;
        let list = self.list(ANSWER).map_err(text)?;
        let one = list.find(symbol).ok_or_else(|| not_there(symbol))?;
        // Before that, it would be the prices of another contract.
        let own_start = list.own_start(&one, now(), Path::new("."));
        let from_us = own_start.map_or(from_us, |start| from_us.max(start * SECOND_US));
        if from_us >= to_us {
            return Ok(Vec::new());
        }
        let wanted = Wanted {
            place: &one.code,
            is_index: is_index(&one),
            decimals: decimals_of(one.price_step.as_deref()),
            size,
        };
        history::load(
            &mut self.web,
            &self.addresses.history,
            &session.session_key,
            &wanted,
            (from_us, to_us),
            &mut self.reach,
            until,
        )
        .map_err(text)
    }
}

/// From the open to the closing auction and some minutes for its result. NSE
/// and BSE trade until 15:30, and the auction runs until 15:40.
///
/// Shares of BSE count until the end of the closing session, from 15:50 to
/// 16:00. One without a price from the auction gets its closing price only
/// then, as `BSE:NSE` did on 28 December 2026.
///
/// Futures and options of shares and indices trade until 15:45.
///
/// MCX trades from 09:00 until 23:30, and until 23:55 while the USA have
/// winter time. The later one counts all year: nothing trades between the two.
/// Farm goods end earlier.
fn trading_hours() -> Vec<BrokerHoursV1> {
    const OPEN: u16 = 9 * 60 + 15;
    const AFTER_THE_AUCTION: u16 = 15 * 60 + 45;
    const AFTER_THE_CLOSING_SESSION: u16 = 16 * 60;
    let hours = |(exchange, start_minute, end_minute): (&str, u16, u16)| BrokerHoursV1 {
        exchange: exchange.to_string(),
        start_minute,
        end_minute,
    };
    [
        ("NSE", OPEN, AFTER_THE_AUCTION),
        ("BSE", OPEN, AFTER_THE_CLOSING_SESSION),
        ("NSE_INDEX", OPEN, AFTER_THE_AUCTION),
        ("BSE_INDEX", OPEN, AFTER_THE_AUCTION),
        ("NFO", OPEN, AFTER_THE_AUCTION),
        ("BFO", OPEN, AFTER_THE_AUCTION),
        ("MCX", 9 * 60, 23 * 60 + 55),
    ]
    .map(hours)
    .to_vec()
}

/// What Definedge has of the past. No limit is named: its document speaks of
/// "about 150 days" of minutes, and the app asks until nothing older comes. It
/// also says that days are adjusted. Those of `BSE:TCS` are not: they halve at
/// its bonuses of 2009 and 2018, and those of `NSE:TCS` do not. Whether
/// it still has contracts that have ended is not documented, so it is not
/// promised, and neither is what the volume of a contract counts.
///
/// A contract has no days here. They would be those of older contracts, and
/// would change with each one that ends. The app makes them from the minutes,
/// of which [`List::own_start`] keeps only those of the contract.
///
/// Its ticks are given as 1-second bars, see `ticks.rs`.
fn past() -> Vec<BrokerHistoryV1> {
    let has_contracts = |exchange: &str| matches!(exchange, "NFO" | "BFO" | "MCX");
    let one = |(exchange, volume): (&str, BrokerVolumeUnitV1)| BrokerHistoryV1 {
        exchange: exchange.to_string(),
        kinds: Vec::new(),
        minute_days: NO_LIMIT_DAYS,
        second_days: TICK_DAYS,
        daily_days: if has_contracts(exchange) {
            0
        } else {
            NO_LIMIT_DAYS
        },
        daily_adjusted: exchange == "NSE",
        expired_contracts: false,
        volume,
        live_volume: volume,
    };
    [
        ("NSE", BrokerVolumeUnitV1::Units),
        ("BSE", BrokerVolumeUnitV1::Units),
        ("NSE_INDEX", BrokerVolumeUnitV1::NotKnown),
        ("BSE_INDEX", BrokerVolumeUnitV1::NotKnown),
        ("NFO", BrokerVolumeUnitV1::NotKnown),
        ("BFO", BrokerVolumeUnitV1::NotKnown),
        ("MCX", BrokerVolumeUnitV1::NotKnown),
    ]
    .map(one)
    .to_vec()
}

/// By the list, and not by the app's exchange: an index can have another one
/// there.
fn is_index(one: &BrokerListedV1) -> bool {
    one.kind == BrokerSymbolKindV1::Index
}

fn not_there(symbol: &BrokerSymbolV1) -> String {
    format!(
        "Definedge does not have {}:{}.",
        symbol.exchange, symbol.symbol
    )
}

/// Ends the connection for prices.
fn end(line: &PriceLine, problem: &Problem) {
    if problem.login_ended {
        line.login_ended(&problem.text);
    } else {
        line.disconnected(&problem.text);
    }
}
