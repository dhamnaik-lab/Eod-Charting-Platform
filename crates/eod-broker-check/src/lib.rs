//! Checks a broker plugin folder: it installs a copy in a folder of its own,
//! runs the program as the app does, and says what is right and wrong.
//!
//! It touches nothing of the app: not its brokers, its logins or its
//! databases. A login is only in the memory, and is gone afterwards. It does
//! not log out, because that could end the user's login elsewhere.
//!
//! **It cannot tell whether a plugin is safe, or whether its prices are the
//! right ones.** The guide `docs/ADD_A_BROKER.md` says how to compare them.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::Path;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use eod_broker_host::{
    login_page_host, BrokerEnd, BrokerEvent, BrokerPackage, BrokerProcess, BrokerStore,
    BrokerTimes, BrowserReturn,
};
use eod_plugin_sdk::broker::{
    shown_text, BrokerBarSizeV1, BrokerBarV1, BrokerFoundV1, BrokerHistoryV1, BrokerListedV1,
    BrokerLoginFieldV1, BrokerMessageV1, BrokerOfferV1, BrokerPriceV1, BrokerReadyV1,
    BrokerSecretV1, BrokerSymbolKindV1, BrokerSymbolV1, BrokerValuesV1, BrokerVolumeV1,
    HostMessageV1,
};
use tempfile::TempDir;

/// As long as the app waits for an answer.
const ANSWER: Duration = Duration::from_secs(10);
/// As long as the app waits for the answer to a login.
const LOGIN_ANSWER: Duration = Duration::from_secs(60);
const BROWSER: Duration = Duration::from_secs(10 * 60);
/// The program may have to load its list first.
const LIST: Duration = Duration::from_secs(60);
/// A download of history may take its time.
const HISTORY: Duration = Duration::from_secs(60);
/// Prices that were on their way when they were stopped.
const AFTER_STOP: Duration = Duration::from_secs(3);
const QUIET: Duration = Duration::from_secs(2);
const LOOK_AGAIN: Duration = Duration::from_millis(100);
/// How far a PC's clock may be behind the exchange's.
const CLOCK_US: i64 = 5 * SECOND_US;
const SECOND_US: i64 = 1_000_000;
const MINUTE_US: i64 = 60 * SECOND_US;
const DAY_US: i64 = 24 * 60 * MINUTE_US;
/// Shorter values are in half of all words.
const SHORTEST_SECRET: usize = 3;
const NO_SUCH: &str = "NO-SUCH-SYMBOL";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Outcome {
    Pass,
    Fail,
    NotChecked,
}

/// One line of the report.
#[derive(Clone, Debug)]
pub struct Finding {
    pub outcome: Outcome,
    pub what: &'static str,
    pub detail: String,
}

/// How much is checked.
pub struct Wanted {
    pub log_in: bool,
    /// Symbols that the broker has, by the app's own names.
    pub symbols: Vec<BrokerSymbolV1>,
    /// How long prices are watched.
    pub prices: Duration,
}

/// The person at the keyboard, or a test.
pub trait Person {
    /// `None` when they do not want to go on.
    fn fill_in(&mut self, help: &str, fields: &[BrokerLoginFieldV1]) -> Option<BrokerValuesV1>;
    /// Opens the broker's login page. `host` can be shown, the address not.
    fn open_page(&mut self, host: &str, address: &str) -> Result<(), String>;
    /// Hears each finding as soon as it is there.
    fn hear(&mut self, finding: &Finding);
}

/// Checks a plugin folder. The folder itself is only read.
pub fn check(folder: &Path, wanted: &Wanted, person: &mut dyn Person) -> Vec<Finding> {
    let mut check = Check {
        person,
        findings: Vec::new(),
        secrets: Vec::new(),
        wrong_lines: 0,
        repeated: false,
    };
    if let Err((what, problem)) = check.everything(folder, wanted) {
        check.add(Outcome::Fail, what, problem);
    }
    check.findings
}

/// The step that failed, and why.
type Failed = (&'static str, String);

struct Check<'a> {
    person: &'a mut dyn Person,
    findings: Vec<Finding>,
    secrets: Vec<String>,
    wrong_lines: usize,
    /// Whether a text of the broker had a part of the login in it.
    repeated: bool,
}

const FOLDER: &str = "The folder is a broker plugin";
const STARTS: &str = "The program starts and says what it needs";
const REFUSES: &str = "It gives no prices before the login";
const LOGS_IN: &str = "The login works";
const KEEPS: &str = "The kept login works in a new start";
const FINDS: &str = "It knows only the exact names of symbols";
const LISTS: &str = "Its list of symbols follows the rules";
const CONNECTS: &str = "It connects for live prices";
const PRICES: &str = "The live prices follow the rules";
const STOPS_PRICES: &str = "The prices end when they are stopped";
const MINUTES: &str = "The 1-minute history follows the rules";
const DAYS: &str = "The daily history follows the rules";
const SECONDS: &str = "The 1-second history follows the rules";
const LINES: &str = "Every message is valid";
const SECRETS: &str = "No text repeats a part of the login";
const ENDS: &str = "The program ends by itself";

impl Check<'_> {
    fn add(&mut self, outcome: Outcome, what: &'static str, detail: impl Into<String>) {
        let finding = Finding {
            outcome,
            what,
            detail: detail.into(),
        };
        self.person.hear(&finding);
        self.findings.push(finding);
    }

    fn everything(&mut self, folder: &Path, wanted: &Wanted) -> Result<(), Failed> {
        let at = |what: &'static str| move |problem: String| (what, problem);
        let package = BrokerPackage::read(folder).map_err(at(FOLDER))?;
        let manifest = package.manifest().clone();
        let place = TempDir::new()
            .map_err(|error| (FOLDER, format!("No folder for the check: {error}")))?;
        let store = BrokerStore::new(place.path().join("brokers"));
        store
            .install(&package)
            .and_then(|_| store.set_on(true))
            .and_then(|()| store.set_enabled(&manifest.id, true))
            .map_err(at(FOLDER))?;
        self.add(
            Outcome::Pass,
            FOLDER,
            format!(
                "{} {}, by {}. Fingerprint {}",
                manifest.name,
                manifest.version,
                manifest.publisher,
                package.fingerprint()
            ),
        );

        let start = || {
            store
                .open(&manifest.id)
                .and_then(|approved| BrokerProcess::start(&approved, BrokerTimes::default()))
        };
        let mut broker = start().map_err(at(STARTS))?;
        let ready = broker.ready().clone();
        let volume = match ready.volume {
            BrokerVolumeV1::None => "no volume",
            BrokerVolumeV1::DayTotal => "the day's volume",
        };
        self.add(
            Outcome::Pass,
            STARTS,
            format!(
                "{} login fields, {} symbols at most, {volume}",
                ready.login_fields.len(),
                ready.max_symbols
            ),
        );
        self.before_the_login(&broker, &ready)?;
        if wanted.log_in {
            let kept = self.log_in(&broker, &ready)?;
            broker = self.log_in_again(broker, &ready, kept, start)?;
            self.with_a_login(&broker, &ready, wanted, &manifest.offers)?;
        } else {
            self.add(
                Outcome::NotChecked,
                LOGS_IN,
                "Nor symbols, prices and history. Add --log-in for them.",
            );
        }
        match broker.stop() {
            BrokerEnd::ByItself => self.add(Outcome::Pass, ENDS, ""),
            BrokerEnd::Forced => self.add(
                Outcome::Fail,
                ENDS,
                "It did not end within 3 seconds after \"stop\".",
            ),
        }
        match self.wrong_lines {
            0 => self.add(Outcome::Pass, LINES, ""),
            count => self.add(
                Outcome::Fail,
                LINES,
                format!("{count} lines were no valid message. The program's output is only for messages."),
            ),
        }
        if self.repeated {
            self.add(
                Outcome::Fail,
                SECRETS,
                "A problem, a note or a wrong line had a part of the login in it.",
            );
        } else if wanted.log_in {
            self.add(Outcome::Pass, SECRETS, "");
        }
        Ok(())
    }

    // ----- talking -----

    fn hide(&mut self, value: &BrokerSecretV1) {
        let value = value.reveal().trim();
        if value.chars().count() >= SHORTEST_SECRET {
            self.secrets.push(value.to_string());
        }
    }

    /// A text of the broker, fit to be shown. Notes when it repeats a secret.
    fn shown(&mut self, text: &str) -> String {
        let mut shown = text.to_string();
        for secret in &self.secrets {
            if shown.contains(secret.as_str()) {
                self.repeated = true;
                shown = shown.replace(secret.as_str(), "***");
            }
        }
        shown_text(&shown)
    }

    /// The next message, or `None` when none comes until then.
    fn hear(
        &mut self,
        broker: &BrokerProcess,
        until: Instant,
    ) -> Result<Option<BrokerMessageV1>, String> {
        loop {
            let left = until.saturating_duration_since(Instant::now());
            match broker.next_event(left) {
                None if left.is_zero() => return Ok(None),
                None => {}
                Some(BrokerEvent::Fault(_)) => self.wrong_lines += 1,
                Some(BrokerEvent::Ended(reason)) => return Err(reason),
                Some(BrokerEvent::Message(message)) => {
                    // Every text is looked at, also when nobody asked for it.
                    match &message {
                        BrokerMessageV1::Log { message, .. }
                        | BrokerMessageV1::Failed { message, .. } => {
                            self.shown(message);
                        }
                        BrokerMessageV1::Disconnected { reason }
                        | BrokerMessageV1::Removed { reason, .. } => {
                            self.shown(reason);
                        }
                        BrokerMessageV1::LoginState {
                            problem: Some(problem),
                            ..
                        } => {
                            self.shown(problem);
                        }
                        BrokerMessageV1::SaveSecret { value, .. } => self.hide(value),
                        _ => {}
                    }
                    return Ok(Some(message));
                }
            }
        }
    }

    fn no_answer(within: Duration) -> String {
        format!("No answer within {} seconds.", within.as_secs())
    }

    // ----- the steps -----

    fn before_the_login(
        &mut self,
        broker: &BrokerProcess,
        ready: &BrokerReadyV1,
    ) -> Result<(), Failed> {
        let at = |problem: String| (REFUSES, problem);
        // A message of a later version, which the program has to leave out.
        broker.send(&HostMessageV1::Unknown).map_err(at)?;
        if ready.login_fields.is_empty() {
            self.add(Outcome::NotChecked, REFUSES, "This broker needs no login.");
            return Ok(());
        }
        broker
            .send(&HostMessageV1::StartPrices {
                symbols: vec![no_such_symbol()],
            })
            .map_err(at)?;
        let until = Instant::now() + ANSWER;
        loop {
            match self.hear(broker, until).map_err(at)? {
                None => return Err(at(Self::no_answer(ANSWER))),
                Some(BrokerMessageV1::Failed { .. } | BrokerMessageV1::Disconnected { .. }) => {
                    break
                }
                Some(BrokerMessageV1::LoginState {
                    logged_in: false, ..
                }) => break,
                Some(BrokerMessageV1::Connected | BrokerMessageV1::Prices { .. }) => {
                    return Err(at("It connected without a login.".to_string()))
                }
                Some(_) => {}
            }
        }
        self.add(Outcome::Pass, REFUSES, "");
        Ok(())
    }

    /// Logs in as the login form does. Gives what the broker wants to keep.
    fn log_in(
        &mut self,
        broker: &BrokerProcess,
        ready: &BrokerReadyV1,
    ) -> Result<BrokerValuesV1, Failed> {
        let at = |problem: String| (LOGS_IN, problem);
        let values = if ready.login_fields.is_empty() {
            BrokerValuesV1::new()
        } else {
            self.fill_in(&ready.login_help, &ready.login_fields)
                .ok_or_else(|| at("You did not log in.".to_string()))?
        };
        broker
            .send(&HostMessageV1::Login {
                values,
                saved: BTreeMap::new(),
            })
            .map_err(at)?;
        let mut kept = BrokerValuesV1::new();
        let mut until = Instant::now() + LOGIN_ANSWER;
        loop {
            match self.hear(broker, until).map_err(at)? {
                None => return Err(at(Self::no_answer(LOGIN_ANSWER))),
                Some(BrokerMessageV1::LoginState {
                    logged_in: true, ..
                }) => break,
                Some(BrokerMessageV1::LoginState { problem, .. }) => {
                    let problem = problem.unwrap_or_else(|| "It gave no reason.".to_string());
                    return Err(at(self.shown(&problem)));
                }
                Some(BrokerMessageV1::Failed { message, .. }) => {
                    return Err(at(self.shown(&message)))
                }
                Some(BrokerMessageV1::SaveSecret { name, value }) => {
                    kept.insert(name, value);
                }
                Some(BrokerMessageV1::DeleteSecret { name }) => {
                    kept.remove(&name);
                }
                Some(BrokerMessageV1::Ask { request_id, fields }) => {
                    let values = self.fill_in("", &fields);
                    broker
                        .send(&HostMessageV1::Answer { request_id, values })
                        .map_err(at)?;
                    until = Instant::now() + LOGIN_ANSWER;
                }
                Some(BrokerMessageV1::OpenBrowser {
                    request_id,
                    address,
                    return_to,
                }) => {
                    let address = self.browse(&address, &return_to).map_err(at)?;
                    broker
                        .send(&HostMessageV1::BrowserReturned {
                            request_id,
                            address,
                        })
                        .map_err(at)?;
                    until = Instant::now() + LOGIN_ANSWER;
                }
                Some(_) => {}
            }
        }
        self.add(Outcome::Pass, LOGS_IN, "");
        Ok(kept)
    }

    fn fill_in(&mut self, help: &str, fields: &[BrokerLoginFieldV1]) -> Option<BrokerValuesV1> {
        let values = self.person.fill_in(help, fields)?;
        for field in fields.iter().filter(|field| field.secret) {
            if let Some(value) = values.get(&field.name) {
                self.hide(value);
            }
        }
        Some(values)
    }

    fn browse(
        &mut self,
        address: &BrokerSecretV1,
        return_to: &str,
    ) -> Result<Option<BrokerSecretV1>, String> {
        let host = login_page_host(address.reveal())
            .ok_or("The login page is not https, so the app would not open it.")?
            .to_string();
        let mut back = BrowserReturn::listen(return_to)?;
        self.person.open_page(&host, address.reveal())?;
        let until = Instant::now() + BROWSER;
        while Instant::now() < until {
            if let Some(address) = back.address() {
                return Ok(Some(address));
            }
            std::thread::sleep(LOOK_AGAIN);
        }
        Ok(None)
    }

    /// The app starts the program anew for Connect, with the kept login only.
    fn log_in_again(
        &mut self,
        broker: BrokerProcess,
        ready: &BrokerReadyV1,
        kept: BrokerValuesV1,
        start: impl Fn() -> Result<BrokerProcess, String>,
    ) -> Result<BrokerProcess, Failed> {
        let at = |problem: String| (KEEPS, problem);
        if kept.is_empty() && !ready.login_fields.is_empty() {
            return Err(at(
                "The broker keeps nothing for the next login, so the app cannot connect it."
                    .to_string(),
            ));
        }
        broker.stop();
        let broker = start().map_err(at)?;
        broker
            .send(&HostMessageV1::Login {
                values: BTreeMap::new(),
                saved: kept,
            })
            .map_err(at)?;
        let until = Instant::now() + ANSWER;
        loop {
            match self.hear(&broker, until).map_err(at)? {
                None => return Err(at(Self::no_answer(ANSWER))),
                Some(BrokerMessageV1::LoginState {
                    logged_in: true, ..
                }) => break,
                Some(BrokerMessageV1::LoginState { problem, .. }) => {
                    let problem = self.shown(&problem.unwrap_or_default());
                    return Err(at(format!("It was refused. {problem}")));
                }
                Some(BrokerMessageV1::Failed { message, .. }) => {
                    return Err(at(self.shown(&message)))
                }
                Some(BrokerMessageV1::Ask { .. } | BrokerMessageV1::OpenBrowser { .. }) => {
                    return Err(at(
                        "It asks the user again. For Connect, the kept login has to be enough."
                            .to_string(),
                    ))
                }
                Some(_) => {}
            }
        }
        self.add(Outcome::Pass, KEEPS, "");
        Ok(broker)
    }

    fn with_a_login(
        &mut self,
        broker: &BrokerProcess,
        ready: &BrokerReadyV1,
        wanted: &Wanted,
        offers: &[BrokerOfferV1],
    ) -> Result<(), Failed> {
        if wanted.symbols.is_empty() {
            self.add(
                Outcome::NotChecked,
                FINDS,
                "Nor prices and history. Name a symbol that the broker has, such as NSE:RELIANCE.",
            );
            return Ok(());
        }
        self.find(broker, &wanted.symbols)?;
        // With its code, a symbol is known whatever its name is. The prices
        // below are asked for by names, and history by codes.
        let mut linked = wanted.symbols.clone();
        if ready.gives_symbol_list {
            self.list(broker, &mut linked)?;
        }
        if offers.contains(&BrokerOfferV1::LivePrices) {
            self.live(broker, ready, wanted)?;
        } else {
            self.add(Outcome::NotChecked, CONNECTS, "It offers no live prices.");
        }
        if offers.contains(&BrokerOfferV1::History) {
            let symbol = &linked[0];
            let now = now_us() / MINUTE_US * MINUTE_US;
            self.history(
                broker,
                symbol,
                BrokerBarSizeV1::Minute,
                now - 7 * DAY_US,
                now,
            )?;
            self.history(broker, symbol, BrokerBarSizeV1::Day, now - 30 * DAY_US, now)?;
            // The app never asks a program for them that does not name any.
            let of_symbol = |one: &&BrokerHistoryV1| one.exchange == symbol.exchange;
            let has_seconds = |one: &BrokerHistoryV1| one.second_days > 0;
            if ready
                .history
                .iter()
                .find(of_symbol)
                .is_some_and(has_seconds)
            {
                self.history(broker, symbol, BrokerBarSizeV1::Second, now - DAY_US, now)?;
            }
        } else {
            self.add(Outcome::NotChecked, MINUTES, "It offers no history.");
        }
        Ok(())
    }

    fn find(&mut self, broker: &BrokerProcess, known: &[BrokerSymbolV1]) -> Result<(), Failed> {
        let at = |problem: String| (FINDS, problem);
        let mut asked = known.to_vec();
        for symbol in known {
            let other =
                |symbol_name: String, exchange: &str| BrokerSymbolV1::new(exchange, symbol_name);
            asked.push(other(
                format!("{}{NO_SUCH}", symbol.symbol),
                &symbol.exchange,
            ));
            asked.push(other(symbol.symbol.clone(), NO_SUCH));
            let small = symbol.symbol.to_lowercase();
            if small != symbol.symbol {
                asked.push(other(small, &symbol.exchange));
            }
        }
        broker
            .send(&HostMessageV1::FindSymbols {
                request_id: 1,
                symbols: asked.clone(),
            })
            .map_err(at)?;
        let until = Instant::now() + ANSWER;
        let found: Vec<BrokerFoundV1> = loop {
            match self.hear(broker, until).map_err(at)? {
                None => return Err(at(Self::no_answer(ANSWER))),
                Some(BrokerMessageV1::Symbols {
                    request_id: 1,
                    symbols,
                }) => break symbols,
                Some(BrokerMessageV1::Failed { message, .. }) => {
                    return Err(at(self.shown(&message)))
                }
                Some(_) => {}
            }
        };
        let same = found.len() == asked.len()
            && found.iter().zip(&asked).all(|(found, asked)| {
                found.exchange == asked.exchange && found.symbol == asked.symbol
            });
        if !same {
            return Err(at(
                "It did not answer for each symbol that was asked for, in the same order."
                    .to_string(),
            ));
        }
        let wrong = found
            .iter()
            .enumerate()
            .find(|(place, found)| found.known != (*place < known.len()));
        if let Some((_, wrong)) = wrong {
            let name = format!("{}:{}", wrong.exchange, wrong.symbol);
            return Err(at(if wrong.known {
                format!("It says that it has {name}, which is no symbol.")
            } else {
                format!("It does not know {name}. Name a symbol that this broker has.")
            }));
        }
        self.add(Outcome::Pass, FINDS, format!("{} known", known.len()));
        Ok(())
    }

    /// Reads the whole list. Gives each wanted symbol the code it has there.
    fn list(
        &mut self,
        broker: &BrokerProcess,
        wanted: &mut [BrokerSymbolV1],
    ) -> Result<(), Failed> {
        let at = |problem: String| (LISTS, problem);
        let kinds = vec![
            BrokerSymbolKindV1::Share,
            BrokerSymbolKindV1::Index,
            BrokerSymbolKindV1::Future,
            BrokerSymbolKindV1::Call,
            BrokerSymbolKindV1::Put,
        ];
        broker
            .send(&HostMessageV1::ListSymbols {
                request_id: 4,
                kinds: kinds.clone(),
            })
            .map_err(at)?;
        let wrong_lines = self.wrong_lines;
        let until = Instant::now() + LIST;
        let mut all: Vec<BrokerListedV1> = Vec::new();
        loop {
            match self.hear(broker, until).map_err(at)? {
                // One wrong symbol makes the whole message a wrong line.
                None if self.wrong_lines > wrong_lines => {
                    return Err(at("A symbol in the list was not valid.".to_string()))
                }
                None => return Err(at(Self::no_answer(LIST))),
                Some(BrokerMessageV1::SymbolList {
                    request_id: 4,
                    symbols,
                    more,
                }) => {
                    all.extend(symbols);
                    if !more {
                        break;
                    }
                }
                Some(BrokerMessageV1::Failed { message, .. }) => {
                    return Err(at(self.shown(&message)))
                }
                Some(_) => {}
            }
        }
        let (mut codes, mut names) = (HashSet::new(), HashSet::new());
        for one in &all {
            if !codes.insert(&one.code) {
                return Err(at(format!("The code {} is there twice.", one.code)));
            }
            let name = format!("{}:{}", one.exchange, one.app_symbol());
            if names.contains(&name) {
                return Err(at(format!("{name} is there twice.")));
            }
            names.insert(name);
        }
        for symbol in wanted.iter_mut() {
            let listed = all
                .iter()
                .find(|one| one.exchange == symbol.exchange && one.app_symbol() == symbol.symbol);
            let name = format!("{}:{}", symbol.exchange, symbol.symbol);
            let listed = listed.ok_or_else(|| at(format!("{name} is known, but not in it.")))?;
            symbol.code = Some(listed.code.clone());
        }
        // The code counts, also under a name that the broker does not have.
        let renamed: Vec<_> = wanted
            .iter()
            .map(|symbol| BrokerSymbolV1 {
                code: symbol.code.clone(),
                ..no_such_symbol()
            })
            .collect();
        self.known_by_code(broker, &renamed)?;
        let count = |kind: &BrokerSymbolKindV1| all.iter().filter(|one| one.kind == *kind).count();
        let [shares, indices, futures, calls, puts] = [0, 1, 2, 3, 4].map(|at| count(&kinds[at]));
        self.add(
            Outcome::Pass,
            LISTS,
            format!(
                "{shares} shares, {indices} indices, {futures} futures, {} options",
                calls + puts
            ),
        );
        Ok(())
    }

    fn known_by_code(
        &mut self,
        broker: &BrokerProcess,
        symbols: &[BrokerSymbolV1],
    ) -> Result<(), Failed> {
        let at = |problem: String| (LISTS, problem);
        let mut asked = symbols.to_vec();
        asked.push(BrokerSymbolV1 {
            code: Some(NO_SUCH.to_string()),
            ..no_such_symbol()
        });
        broker
            .send(&HostMessageV1::FindSymbols {
                request_id: 5,
                symbols: asked,
            })
            .map_err(at)?;
        let until = Instant::now() + ANSWER;
        loop {
            match self.hear(broker, until).map_err(at)? {
                None => return Err(at(Self::no_answer(ANSWER))),
                Some(BrokerMessageV1::Symbols {
                    request_id: 5,
                    symbols: found,
                }) => {
                    let known: Vec<_> = found.iter().map(|one| one.known).collect();
                    let right: Vec<_> = (0..=symbols.len())
                        .map(|place| place < symbols.len())
                        .collect();
                    if known != right {
                        return Err(at(
                            "It does not go by the code when a symbol comes with one.".to_string(),
                        ));
                    }
                    return Ok(());
                }
                Some(BrokerMessageV1::Failed { message, .. }) => {
                    return Err(at(self.shown(&message)))
                }
                Some(_) => {}
            }
        }
    }

    fn live(
        &mut self,
        broker: &BrokerProcess,
        ready: &BrokerReadyV1,
        wanted: &Wanted,
    ) -> Result<(), Failed> {
        let at = |problem: String| (CONNECTS, problem);
        broker
            .send(&HostMessageV1::StartPrices {
                symbols: wanted.symbols.clone(),
            })
            .map_err(at)?;
        let until = Instant::now() + ANSWER;
        loop {
            match self.hear(broker, until).map_err(at)? {
                None => return Err(at(Self::no_answer(ANSWER))),
                Some(BrokerMessageV1::Connected) => break,
                Some(BrokerMessageV1::Prices { .. }) => {
                    return Err(at(
                        "Prices came before \"connected\". The app would leave them out."
                            .to_string(),
                    ))
                }
                Some(
                    BrokerMessageV1::Failed { message, .. }
                    | BrokerMessageV1::Disconnected { reason: message },
                ) => return Err(at(self.shown(&message))),
                Some(BrokerMessageV1::LoginState { problem, .. }) => {
                    return Err(at(self.shown(&problem.unwrap_or_default())))
                }
                Some(_) => {}
            }
        }
        self.add(Outcome::Pass, CONNECTS, "");

        let at = |problem: String| (PRICES, problem);
        let mut watched = Watched::new(ready, wanted.symbols.len());
        let end = Instant::now() + wanted.prices;
        // Twice the time, because a message may just have missed the first.
        let silence = Duration::from_millis(ready.heartbeat_ms.saturating_mul(2)).max(QUIET);
        let mut last = Instant::now();
        while Instant::now() < end {
            match self.hear(broker, end.min(last + silence)).map_err(at)? {
                None if last.elapsed() >= silence => {
                    return Err(at(format!(
                        "It said nothing for {} seconds. It promised something every {} ms.",
                        silence.as_secs(),
                        ready.heartbeat_ms
                    )))
                }
                None => {}
                Some(message) => {
                    last = Instant::now();
                    match message {
                        BrokerMessageV1::Prices { prices } => watched.look(&prices).map_err(at)?,
                        BrokerMessageV1::Disconnected { reason } => {
                            let reason = self.shown(&reason);
                            return Err(at(format!("The connection ended. {reason}")));
                        }
                        _ => {}
                    }
                }
            }
        }
        let with_prices = watched.last.len();
        let detail = format!(
            "{} prices for {with_prices} of {} symbols",
            watched.count,
            wanted.symbols.len()
        );
        if watched.count == 0 {
            self.add(
                Outcome::NotChecked,
                PRICES,
                "No price came. Check again while the market is open.",
            );
        } else if ready.volume == BrokerVolumeV1::DayTotal && !watched.volume {
            self.add(
                Outcome::NotChecked,
                PRICES,
                format!("{detail}. No price had a volume. That is right only for an index."),
            );
        } else {
            self.add(Outcome::Pass, PRICES, detail);
        }
        self.stop_prices(broker)
    }

    fn stop_prices(&mut self, broker: &BrokerProcess) -> Result<(), Failed> {
        let at = |problem: String| (STOPS_PRICES, problem);
        broker.send(&HostMessageV1::StopPrices).map_err(at)?;
        let until = Instant::now() + AFTER_STOP;
        while let Some(message) = self.hear(broker, until).map_err(at)? {
            if matches!(message, BrokerMessageV1::Disconnected { .. }) {
                break;
            }
        }
        let until = Instant::now() + QUIET;
        while let Some(message) = self.hear(broker, until).map_err(at)? {
            if matches!(message, BrokerMessageV1::Prices { .. }) {
                return Err(at("Prices still come.".to_string()));
            }
        }
        self.add(Outcome::Pass, STOPS_PRICES, "");
        Ok(())
    }

    fn history(
        &mut self,
        broker: &BrokerProcess,
        symbol: &BrokerSymbolV1,
        size: BrokerBarSizeV1,
        from_us: i64,
        to_us: i64,
    ) -> Result<(), Failed> {
        let (what, request_id) = match size {
            BrokerBarSizeV1::Minute => (MINUTES, 2),
            BrokerBarSizeV1::Day => (DAYS, 3),
            BrokerBarSizeV1::Second => (SECONDS, 4),
        };
        let at = |problem: String| (what, problem);
        broker
            .send(&HostMessageV1::History {
                request_id,
                symbol: symbol.clone(),
                size,
                from_us,
                to_us,
            })
            .map_err(at)?;
        let wrong_lines = self.wrong_lines;
        let until = Instant::now() + HISTORY;
        let mut all: Vec<BrokerBarV1> = Vec::new();
        loop {
            match self.hear(broker, until).map_err(at)? {
                // A wrong bar makes the whole message a wrong line.
                None if self.wrong_lines > wrong_lines => {
                    return Err(at(
                        "A bar was not valid, or the bars were not in order.".to_string()
                    ))
                }
                None => return Err(at(Self::no_answer(HISTORY))),
                Some(BrokerMessageV1::Bars {
                    request_id: answered,
                    bars,
                    more,
                }) if answered == request_id => {
                    all.extend(bars);
                    if !more {
                        break;
                    }
                }
                Some(BrokerMessageV1::Failed { message, .. }) => {
                    return Err(at(self.shown(&message)))
                }
                Some(_) => {}
            }
        }
        if all.is_empty() {
            self.add(Outcome::NotChecked, what, "It gave no bar for this period.");
            return Ok(());
        }
        if all.windows(2).any(|two| two[0].time_us >= two[1].time_us) {
            return Err(at(
                "The bars are not in order, or one came twice.".to_string()
            ));
        }
        let outside = |bar: &BrokerBarV1| !(from_us..to_us).contains(&bar.time_us);
        if all.iter().any(outside) {
            return Err(at(
                "A bar starts outside the period that was asked for.".to_string()
            ));
        }
        let minute = size == BrokerBarSizeV1::Minute;
        if minute && all.iter().any(|bar| bar.time_us % MINUTE_US != 0) {
            return Err(at(
                "A 1-minute bar does not start at a full minute.".to_string()
            ));
        }
        let second = size == BrokerBarSizeV1::Second;
        if second && all.iter().any(|bar| bar.time_us % SECOND_US != 0) {
            return Err(at(
                "A 1-second bar does not start at a full second.".to_string()
            ));
        }
        self.add(Outcome::Pass, what, format!("{} bars", all.len()));
        Ok(())
    }
}

/// What the live prices have shown so far.
struct Watched {
    symbols: usize,
    precision_us: i64,
    may_have_volume: bool,
    /// Time and volume of each symbol's last price.
    last: HashMap<u32, (i64, Option<u64>)>,
    count: usize,
    volume: bool,
}

impl Watched {
    fn new(ready: &BrokerReadyV1, symbols: usize) -> Self {
        Self {
            symbols,
            precision_us: i64::from(ready.time_precision_us),
            may_have_volume: ready.volume != BrokerVolumeV1::None,
            last: HashMap::new(),
            count: 0,
            volume: false,
        }
    }

    fn look(&mut self, prices: &[BrokerPriceV1]) -> Result<(), String> {
        for price in prices {
            self.count += 1;
            if price.symbol as usize >= self.symbols {
                return Err(format!(
                    "A price is for symbol {}. The list starts at 0 and has {} symbols.",
                    price.symbol, self.symbols
                ));
            }
            if price.time_us > now_us() + CLOCK_US {
                return Err(
                    "A price is from the future. Check the time zone, and the clock of this PC."
                        .to_string(),
                );
            }
            if price.time_us % self.precision_us != 0 {
                return Err("A time is finer than the precision that it named.".to_string());
            }
            if price.volume.is_some() && !self.may_have_volume {
                return Err("It sends a volume, and said that it has none.".to_string());
            }
            self.volume |= price.volume.is_some();
            if let Some((time_us, volume)) = self.last.get(&price.symbol) {
                if price.time_us < *time_us {
                    return Err("The time of a symbol went back.".to_string());
                }
                let same_day = price.time_us - time_us < DAY_US / 4;
                if same_day
                    && price
                        .volume
                        .zip(*volume)
                        .is_some_and(|(new, old)| new < old)
                {
                    return Err(
                        "A volume became smaller. It has to be the total of the day.".to_string(),
                    );
                }
            }
            self.last
                .insert(price.symbol, (price.time_us, price.volume));
        }
        Ok(())
    }
}

fn no_such_symbol() -> BrokerSymbolV1 {
    BrokerSymbolV1::new(NO_SUCH, NO_SUCH)
}

fn now_us() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |time| time.as_micros() as i64)
}
