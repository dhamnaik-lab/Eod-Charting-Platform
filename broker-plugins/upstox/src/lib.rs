//! Symbols, live prices, and 1-minute and daily history from Upstox, through
//! its API: <https://upstox.com/developer/api-documentation/>.
//!
//! - It gives data only. There is no order here.
//! - The login is Upstox's **Analytics Token**: it can only read, lasts a year,
//!   and there is one for each account.
//! - **No text here may repeat the token.** The app shows these texts.
//! - It does not connect again by itself. The app decides that.
//! - Upstox allows its data for your own use only. Ask it before others get
//!   this plugin.

mod history;
mod list;
mod live;
mod messages;
mod time;
mod token;
mod web;

use std::path::Path;
use std::process::ExitCode;
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use eod_broker_kit::broker::{
    BrokerBarSizeV1, BrokerBarV1, BrokerHistoryV1, BrokerHoursV1, BrokerListedV1,
    BrokerLoginFieldV1, BrokerReadyV1, BrokerSymbolKindV1, BrokerSymbolV1, BrokerVolumeUnitV1,
    BrokerVolumeV1, BROKER_CONTRACT_VERSION,
};
use eod_broker_kit::{run, Broker, Login, PriceLine};
use serde::Deserialize;

use history::Wanted;
use list::List;
use time::{now, SECOND_US};
use web::{Problem, Web};

/// The app waits 10 seconds for an answer when it connects.
const ANSWER: Duration = Duration::from_secs(8);
/// And 60 seconds in a login.
const SIGN_IN: Duration = Duration::from_secs(20);
const LIST_AT_LOGIN: Duration = Duration::from_secs(30);
/// After the list could not be loaded, while an older one is there.
const TRY_AGAIN: Duration = Duration::from_secs(600);
const HISTORY: Duration = Duration::from_secs(50);

/// How far back the minutes of a new symbol go at first. Upstox has them since
/// January 2022, and allows one month in a request: for 2,000 symbols that
/// would be more than a day of requests.
const MINUTE_DAYS: u32 = 30;

/// Where Upstox is.
pub struct Addresses {
    /// Gives the address of the live prices, which works once.
    pub live: String,
    /// That address has to be of this scheme, and of this domain or below it.
    pub live_scheme: String,
    pub live_domain: String,
    pub history: String,
    pub lists: [String; 2],
}

impl Addresses {
    pub fn real() -> Self {
        let text = str::to_string;
        Self {
            live: text("https://api.upstox.com/v3/feed/market-data-feed/authorize"),
            live_scheme: text("wss"),
            live_domain: text("upstox.com"),
            history: text("https://api.upstox.com/v3/historical-candle/"),
            lists: ["NSE", "BSE"].map(|exchange| {
                format!("https://assets.upstox.com/market-quote/instruments/exchange/{exchange}.json.gz")
            }),
        }
    }
}

/// Runs the plugin until the app ends it.
pub fn start(addresses: Addresses) -> ExitCode {
    run(Upstox {
        addresses,
        web: Web::default(),
        token: None,
        list: None,
        list_failed: None,
        prices: None,
    })
}

struct Upstox {
    addresses: Addresses,
    web: Web,
    token: Option<String>,
    list: Option<List>,
    /// When the list could not be loaded.
    list_failed: Option<Instant>,
    /// The connection for prices.
    prices: Option<JoinHandle<()>>,
}

impl Upstox {
    fn token(&self) -> Result<String, Problem> {
        self.token.clone().ok_or_else(|| "Log in first.".into())
    }

    /// Loads the list once a day. An older one is used for some days when
    /// there is no new one.
    fn list(&mut self, wait: Duration) -> Result<&List, Problem> {
        // The app gives each plugin a folder of its own and starts it there.
        let folder = Path::new(".");
        let older = self.list.take().or_else(|| List::of_folder(folder));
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

    fn load_list(&self, folder: &Path, wait: Duration) -> Result<List, Problem> {
        let until = Instant::now() + wait;
        let mut packed = Vec::new();
        for address in &self.addresses.lists {
            let answer = self.web.file(address, until)?;
            if answer.status != 200 {
                let status = answer.status;
                return Err(
                    format!("Upstox's list of symbols is not there (HTTP {status}).").into(),
                );
            }
            packed.push(answer.body);
        }
        Ok(List::unpack(&packed, folder)?)
    }

    /// Asks for an address for live prices. It reads nothing of the account and
    /// changes nothing, so it also shows whether the token is good.
    fn live_address(&mut self, token: &str, until: Instant) -> Result<String, Problem> {
        #[derive(Deserialize)]
        struct Said {
            data: Data,
        }
        #[derive(Deserialize)]
        struct Data {
            authorized_redirect_uri: Option<String>,
            // The older name, which its own library reads. An answer can have
            // both, so this is no `alias`: serde refuses two of one field.
            #[serde(rename = "authorizedRedirectUri")]
            older: Option<String>,
        }
        let answer = self.web.ask(&self.addresses.live, token, until)?;
        let address = answer
            .read::<Said>()
            .and_then(|said| said.data.authorized_redirect_uri.or(said.data.older))
            .ok_or(
                "Upstox's answer with the address for live prices has another form than expected.",
            )?;
        let domain = &self.addresses.live_domain;
        let is_upstox = |address: &String| {
            live::host_of(address, &self.addresses.live_scheme).is_some_and(|host| {
                let below = host.strip_suffix(domain.as_str());
                below.is_some_and(|below| below.is_empty() || below.ends_with('.'))
            })
        };
        if !is_upstox(&address) {
            return Err("Upstox gave an address for live prices that is not its own, or not encrypted. It was not used.".into());
        }
        Ok(address)
    }
}

impl Broker for Upstox {
    fn ready(&self) -> BrokerReadyV1 {
        BrokerReadyV1 {
            contract_version: BROKER_CONTRACT_VERSION,
            login_fields: vec![BrokerLoginFieldV1 {
                name: "token".to_string(),
                label: "Analytics Token (empty for the kept one)".to_string(),
                secret: true,
            }],
            login_help: "On Upstox's page Developer Apps, open Analytics, generate the token and copy it. It can only read: no order can be placed with it. It lasts a year and is kept encrypted. Upstox has one for each account, so use the same one in your other programs. Its prices are for your own use only.".to_string(),
            max_symbols: 2_000,
            heartbeat_ms: 15_000,
            utc_offset_minutes: 330,
            time_precision_us: 1_000,
            volume: BrokerVolumeV1::DayTotal,
            gives_symbol_list: true,
            trading_hours: trading_hours(),
            history: past(),
            history_pause_ms: 1_000,
        }
    }

    fn log_in(&mut self, login: &mut Login) -> Result<Option<i64>, String> {
        self.token = None;
        let typed = login.typed("token").trim();
        // An empty field means the one that was kept.
        let is_kept = typed.is_empty();
        let token = if is_kept {
            login.saved("token").unwrap_or_default().to_string()
        } else {
            typed.to_string()
        };
        if token.is_empty() {
            return Err(if login.nothing_typed() {
                "Log in again.".to_string()
            } else {
                "Fill in the Analytics Token.".to_string()
            });
        }
        if !token.bytes().all(|byte| byte.is_ascii_graphic()) {
            return Err(
                "The token has a character that cannot be right. Copy it again.".to_string(),
            );
        }
        let ends = token::end_of(&token);
        if ends.is_some_and(|ends| ends <= now()) {
            return Err(
                "This Analytics Token has ended. Make a new one at Upstox, and log in with it."
                    .to_string(),
            );
        }
        let wait = if login.nothing_typed() {
            ANSWER
        } else {
            SIGN_IN
        };
        match self.live_address(&token, Instant::now() + wait) {
            // The internet may be away. The kept token is still good then, and
            // the next question says what is wrong.
            Err(problem) if problem.login_ended || !is_kept => return Err(problem.text),
            _ => {}
        }
        if !login.nothing_typed() {
            login.keep("token", token.clone());
            // There is more time for it now than at Connect. If it does not
            // work, `find` tries again and says why.
            let _ = self.list(LIST_AT_LOGIN);
        }
        self.token = Some(token);
        Ok(ends.map(|ends| ends * SECOND_US))
    }

    fn log_out(&mut self, login: &mut Login) {
        self.token = None;
        login.forget_all();
    }

    fn find(&mut self, symbol: &BrokerSymbolV1) -> Result<Option<String>, String> {
        let list = self.list(ANSWER).map_err(|problem| problem.text)?;
        Ok(list.find(symbol).map(|one| one.code.clone()))
    }

    fn symbol_list(&mut self, kinds: &[BrokerSymbolKindV1]) -> Result<Vec<BrokerListedV1>, String> {
        let list = self.list(LIST_AT_LOGIN).map_err(|problem| problem.text)?;
        Ok(list.of_kinds(kinds))
    }

    fn start_prices(&mut self, symbols: &[BrokerSymbolV1], line: PriceLine) -> Result<(), String> {
        let until = Instant::now() + ANSWER;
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
            wanted.push((one.code.clone(), place as u32, is_index(one)));
        }
        if !list.is_new() {
            line.note("Upstox's new list of symbols could not be loaded. The one of an earlier day is used.");
        }
        let address = self
            .token()
            .and_then(|token| self.live_address(&token, until));
        let address = match address {
            Ok(address) => address,
            Err(problem) => {
                end(&line, &problem);
                return Ok(());
            }
        };
        self.prices = Some(std::thread::spawn(move || {
            if let Err(problem) = live::follow(&address, wanted, &line, until) {
                end(&line, &problem);
            }
        }));
        Ok(())
    }

    fn stop_prices(&mut self) {
        // The line is closed, so the thread ends soon. Upstox allows two
        // connections, so the old one is closed before a new one.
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
        let token = self.token().map_err(text)?;
        let until = Instant::now() + HISTORY;
        if from_us >= to_us {
            return Ok(Vec::new());
        }
        let list = self.list(ANSWER).map_err(text)?;
        let one = list.find(symbol).ok_or_else(|| not_there(symbol))?.clone();
        let wanted = Wanted {
            code: &one.code,
            is_index: is_index(&one),
            size,
        };
        let (web, address) = (&mut self.web, &self.addresses.history);
        history::load(web, address, &token, &wanted, (from_us, to_us), until).map_err(text)
    }
}

/// The same as in the Definedge plugin, because they are those of the exchanges:
/// from the open to the closing auction and some minutes for its result, and
/// for shares of BSE until the end of its closing session.
fn trading_hours() -> Vec<BrokerHoursV1> {
    const OPEN: u16 = 9 * 60 + 15;
    const AFTER_THE_AUCTION: u16 = 15 * 60 + 45;
    const AFTER_THE_CLOSING_SESSION: u16 = 16 * 60;
    [
        ("NSE", AFTER_THE_AUCTION),
        ("BSE", AFTER_THE_CLOSING_SESSION),
        ("NSE_INDEX", AFTER_THE_AUCTION),
        ("BSE_INDEX", AFTER_THE_AUCTION),
    ]
    .map(|(exchange, end_minute)| BrokerHoursV1 {
        exchange: exchange.to_string(),
        start_minute: OPEN,
        end_minute,
    })
    .to_vec()
}

/// What Upstox has of the past.
///
/// - Its document does not say whether past prices are adjusted for splits and
///   bonuses. Upstox itself says so on its community page, with a share of NSE
///   as the example. At Definedge, the days of BSE turned out not to be, so
///   they are not called adjusted here before someone has compared them.
/// - What the volume counts is not documented for shares, so it is not promised.
fn past() -> Vec<BrokerHistoryV1> {
    ["NSE", "BSE", "NSE_INDEX", "BSE_INDEX"]
        .map(|exchange| BrokerHistoryV1 {
            exchange: exchange.to_string(),
            kinds: Vec::new(),
            minute_days: MINUTE_DAYS,
            second_days: 0,
            daily_days: history::daily_days(),
            daily_adjusted: exchange == "NSE",
            expired_contracts: false,
            volume: BrokerVolumeUnitV1::NotKnown,
            live_volume: BrokerVolumeUnitV1::NotKnown,
        })
        .to_vec()
}

fn is_index(one: &BrokerListedV1) -> bool {
    one.kind == BrokerSymbolKindV1::Index
}

fn not_there(symbol: &BrokerSymbolV1) -> String {
    format!(
        "Upstox does not have {}:{}.",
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
