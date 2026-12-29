//! What the page Settings > Brokers does: the list, adding, the switches,
//! removing, the login, and the connection for live prices.
//!
//! A broker's program runs while the user logs in or out, and while the
//! broker is connected for live prices: one program of a broker at a time. It
//! ends when the login is over or the user disconnects, and when its switch,
//! the section or the app is closed. Nothing here starts by itself.
//!
//! What the user types and what a broker keeps goes to that broker's program
//! and, encrypted, to its own file. It is never in an answer or an error: a
//! text of a broker that repeats a secret is shown without it.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use eod_plugin_sdk::broker::{
    is_broker_id, shown_text, BrokerHoursV1, BrokerListedV1, BrokerLoginFieldV1, BrokerManifestV1,
    BrokerMessageV1, BrokerOfferV1, BrokerSecretV1, BrokerSymbolKindV1, BrokerValuesV1,
    HostMessageV1,
};
use eod_plugin_sdk::live_feed::LiveSymbolV1;
use serde::Serialize;

use crate::browser::{login_page_host, BrowserReturn};
use crate::feed::{
    no_list, BrokerFeed, BrokerFeedHandle, BrokerFeedParts, BrokerFeedStatus, BrokerWire,
    FeedTimes, MAX_LISTED,
};
use crate::hidden::Hidden;
use crate::hours::{now_us, TradingSession};
use crate::live::{BrokerWatchlist, LiveChoices};
use crate::logins::{BrokerLoginKept, LoginStore};
use crate::package::BrokerPackage;
use crate::process::{BrokerEvent, BrokerProcess, BrokerTimes, LOOK_AGAIN};
use crate::store::{BrokerStore, InstalledBroker};

const OVER: &str = "This login is over. Choose Log in again.";
const STOPPED: &str = "The login was stopped.";
const NOT_INSTALLED: &str = "This broker is not installed.";
/// Messages of a broker for the user, for each step of a login.
const MAX_NOTES: usize = 5;
/// How much longer than a program's own end a switch waits for its feed.
const FEED_END_EXTRA: Duration = Duration::from_secs(2);
/// More than can wait for the app at a time.
const MAX_WAITING: usize = 1_000;

/// How long a login waits.
#[derive(Clone, Copy, Debug)]
pub struct DeskTimes {
    pub broker: BrokerTimes,
    /// For the broker's answer to a login.
    pub answer: Duration,
    /// For the user to come back from the broker's page in the browser.
    pub browser: Duration,
    /// For a broker that is connected for live prices.
    pub feed: FeedTimes,
}

impl Default for DeskTimes {
    fn default() -> Self {
        Self {
            broker: BrokerTimes::default(),
            answer: Duration::from_secs(60),
            browser: Duration::from_secs(10 * 60),
            feed: FeedTimes::STANDARD,
        }
    }
}

/// The whole page.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrokerOverview {
    pub on: bool,
    /// Whether logins are saved on this system.
    pub saves_logins: bool,
    pub brokers: Vec<BrokerRow>,
    /// The one broker that gives live prices.
    pub live_broker: Option<String>,
    /// The broker that is connected, or the last one that was.
    pub feed: Option<BrokerFeedStatus>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrokerRow {
    #[serde(flatten)]
    pub broker: InstalledBroker,
    pub login: BrokerLoginKept,
    /// The watchlist whose symbols get live prices.
    pub watchlist: Option<BrokerWatchlist>,
    /// How many symbols the broker allows. Known once its program has run.
    pub max_symbols: Option<u32>,
    /// The clock of the broker. Known once its program has run.
    pub utc_offset_minutes: Option<i16>,
    /// When its exchanges trade, on that clock.
    pub trading_hours: Vec<BrokerHoursV1>,
}

/// A picked folder, for the user to approve.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrokerReview {
    pub manifest: BrokerManifestV1,
    pub fingerprint: String,
    pub files: usize,
    /// The installed broker that it takes the place of.
    pub replaces: Option<BrokerReplaced>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrokerReplaced {
    /// Missing when its `broker.json` cannot be read any more.
    pub manifest: Option<BrokerManifestV1>,
    pub same_files: bool,
    /// The new files get this login.
    pub login: BrokerLoginKept,
}

/// What the user is asked or told next.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum BrokerLoginStep {
    /// Fill in the broker's own fields.
    Form {
        fields: Vec<BrokerLoginFieldV1>,
        help: String,
        problem: Option<String>,
    },
    /// The broker asks for something more, such as a one-time password.
    Question { fields: Vec<BrokerLoginFieldV1> },
    /// The user logs in on the broker's page, and the app waits.
    Browser { host: String },
    /// Logged in. The program has ended.
    Done {
        ends_at_us: Option<i64>,
        kept: BrokerLoginKept,
        problem: Option<String>,
    },
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrokerLoginAnswer {
    /// The number of this login. The next answer names it.
    pub login: u64,
    pub step: BrokerLoginStep,
    /// What the broker said to the user meanwhile.
    pub notes: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrokerLogOut {
    /// False when the broker had ended the login already.
    pub was_logged_in: bool,
    pub kept: BrokerLoginKept,
    pub problem: Option<String>,
}

type OpenBrowser = Box<dyn Fn(&str) -> bool + Send + Sync>;

pub struct BrokerDesk {
    store: Arc<BrokerStore>,
    logins: Arc<LoginStore>,
    live: Arc<LiveChoices>,
    times: DeskTimes,
    open_browser: OpenBrowser,
    /// The folder the user looks at in the approval window.
    shown: Mutex<Option<BrokerPackage>>,
    /// The login that runs.
    login: Mutex<Option<Arc<Login>>>,
    /// The broker that is connected for live prices, or the last one.
    feed: Mutex<Option<BrokerFeedHandle>>,
}

struct Login {
    number: u64,
    broker: String,
    ended: AtomicBool,
    /// Held during every step. Empty when no program runs.
    talk: Mutex<Option<Talk>>,
}

struct Talk {
    process: BrokerProcess,
    stage: Stage,
    saved: BrokerValuesV1,
    /// Why the last change of the login was not saved.
    not_saved: Option<String>,
    /// What must not be shown.
    secrets: Hidden,
    notes: Vec<String>,
}

enum Stage {
    Form,
    Question {
        request_id: u64,
        fields: Vec<BrokerLoginFieldV1>,
    },
    Browser {
        request_id: u64,
        back: BrowserReturn,
    },
}

fn hold<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

impl BrokerDesk {
    /// `root` is a folder of this user only. `open_browser` opens an address
    /// that was checked before, and says whether that worked.
    pub fn new(
        root: impl Into<PathBuf>,
        times: DeskTimes,
        open_browser: impl Fn(&str) -> bool + Send + Sync + 'static,
    ) -> Self {
        let root = root.into();
        Self {
            logins: Arc::new(LoginStore::new(root.join("logins"))),
            live: Arc::new(LiveChoices::new(&root)),
            store: Arc::new(BrokerStore::new(root)),
            times,
            open_browser: Box::new(open_browser),
            shown: Mutex::default(),
            login: Mutex::default(),
            feed: Mutex::default(),
        }
    }

    pub fn overview(&self) -> Result<BrokerOverview, String> {
        let list = self.store.list()?;
        let mut live = self.live.read();
        let row = |broker: InstalledBroker| {
            let choice = live.brokers.remove(&broker.id).unwrap_or_default();
            BrokerRow {
                login: self.logins.kept(&broker.id),
                watchlist: choice.watchlist,
                max_symbols: choice.max_symbols,
                utc_offset_minutes: choice.utc_offset_minutes,
                trading_hours: choice.trading_hours,
                broker,
            }
        };
        let brokers: Vec<BrokerRow> = list.brokers.into_iter().map(row).collect();
        Ok(BrokerOverview {
            on: list.on,
            saves_logins: self.logins.writes(),
            // A broker that was removed gives no prices.
            live_broker: live
                .live_broker
                .filter(|id| brokers.iter().any(|row| row.broker.id == *id)),
            brokers,
            feed: hold(&self.feed).as_ref().map(BrokerFeedHandle::status),
        })
    }

    /// Reads a folder for the approval window. Nothing in it runs.
    pub fn review(&self, folder: &Path) -> Result<BrokerReview, String> {
        *hold(&self.shown) = None;
        let package = BrokerPackage::read(folder)?;
        let id = &package.manifest().id;
        let replaces = self.store.get(id)?.map(|installed| BrokerReplaced {
            same_files: installed.fingerprint == package.fingerprint(),
            manifest: installed.manifest,
            login: self.logins.kept(id),
        });
        let review = BrokerReview {
            manifest: package.manifest().clone(),
            fingerprint: package.fingerprint().to_string(),
            files: package.files().len(),
            replaces,
        };
        *hold(&self.shown) = Some(package);
        Ok(review)
    }

    /// Installs the folder that was shown last, switched off. The fingerprint
    /// says which one the user approved.
    pub fn approve(&self, fingerprint: &str) -> Result<(), String> {
        let shown = hold(&self.shown).take();
        let package = shown
            .filter(|package| package.fingerprint() == fingerprint)
            .ok_or("Pick the broker's folder again.")?;
        self.end_login_of(&package.manifest().id);
        self.end_feed_of(&package.manifest().id);
        self.store.install(&package).map(|_| ())
    }

    /// Lets an approved broker be used. For an app without switches of its own,
    /// in which the approval is what allows a broker. One whose files have
    /// changed since then is refused.
    pub fn allow(&self, id: &str) -> Result<(), String> {
        self.store.set_enabled(id, true)?;
        self.store.set_on(true)
    }

    /// The name of an installed broker, and `None` for any other.
    pub fn name_of(&self, id: &str) -> Result<Option<String>, String> {
        Ok(self.store.get(id)?.as_ref().map(name_of))
    }

    /// Whether an installed broker offers this. The error is for the user.
    pub fn check_offer(&self, id: &str, offer: BrokerOfferV1) -> Result<(), String> {
        let installed = self.store.get(id)?.ok_or(NOT_INSTALLED)?;
        let offers = installed
            .manifest
            .as_ref()
            .is_some_and(|manifest| manifest.offers(offer));
        if !offers {
            let what = match offer {
                BrokerOfferV1::Symbols => "symbols",
                BrokerOfferV1::LivePrices => "live prices",
                BrokerOfferV1::History => "history",
                BrokerOfferV1::Trading => "trading",
            };
            return Err(format!("{} offers no {what}.", name_of(&installed)));
        }
        Ok(())
    }

    /// Switches the section. Switching it off ends every broker program.
    pub fn set_on(&self, on: bool) -> Result<(), String> {
        // First the switch, so that nothing starts again meanwhile.
        let result = self.store.set_on(on);
        if !on {
            self.end_login(None);
            self.disconnect();
        }
        result
    }

    /// Switches one broker. Switching it off ends its program.
    pub fn set_enabled(&self, id: &str, enabled: bool) -> Result<(), String> {
        let result = self.store.set_enabled(id, enabled);
        if !enabled {
            self.end_login_of(id);
            self.end_feed_of(id);
        }
        result
    }

    /// Removes a broker, the files its program kept, and its login.
    pub fn remove(&self, id: &str) -> Result<(), String> {
        self.end_login_of(id);
        self.end_feed_of(id);
        let removed = self.store.remove(id);
        // Also when only some of its own files are left.
        match self.store.get(id) {
            Ok(None) => {
                let _ = self.live.change(|live| {
                    live.brokers.remove(id);
                    live.live_broker.take_if(|live| live == id);
                });
                removed.and(self.forget_login(id))
            }
            _ => removed,
        }
    }

    /// Deletes the saved login on this PC. The broker is not told.
    pub fn forget_login(&self, id: &str) -> Result<(), String> {
        if !is_broker_id(id) {
            return Err(NOT_INSTALLED.to_string());
        }
        self.end_login_of(id);
        // A connected broker would only write it again.
        self.end_feed_of(id);
        self.logins.forget(id)
    }

    /// Makes this broker the one that gives live prices, or takes that away.
    /// Only one broker has it.
    pub fn use_for_live_prices(&self, id: &str, used: bool) -> Result<(), String> {
        if !used {
            self.store.get(id)?.ok_or(NOT_INSTALLED)?;
            self.end_feed_of(id);
            return self.live.change(|live| {
                live.live_broker.take_if(|live| live == id);
            });
        }
        self.check_offer(id, BrokerOfferV1::LivePrices)?;
        // The broker that had it before is disconnected.
        self.end_feed_if(|feed| feed.status().broker != id);
        self.live
            .change(|live| live.live_broker = Some(id.to_string()))
    }

    /// Picks the watchlist whose symbols get live prices from this broker.
    pub fn set_watchlist(
        &self,
        id: &str,
        watchlist: Option<BrokerWatchlist>,
    ) -> Result<(), String> {
        let installed = self.store.get(id)?.ok_or(NOT_INSTALLED)?;
        if self.is_connected(id) {
            return Err(format!(
                "{} is connected. Choose Disconnect before you pick another watchlist.",
                name_of(&installed)
            ));
        }
        let watchlist = watchlist.map(BrokerWatchlist::checked).transpose()?;
        self.live.change(|live| {
            live.brokers.entry(id.to_string()).or_default().watchlist = watchlist;
        })
    }

    /// How many symbols a broker allows. Known once its program has run.
    pub fn max_symbols_of(&self, id: &str) -> Option<u32> {
        self.live.read().brokers.remove(id)?.max_symbols
    }

    /// The clock of a broker, as minutes from UTC. Known once its program has
    /// run.
    pub fn utc_offset_of(&self, id: &str) -> Option<i16> {
        self.live.read().brokers.remove(id)?.utc_offset_minutes
    }

    /// The watchlist that was picked for this broker.
    pub fn watchlist_of(&self, id: &str) -> Option<BrokerWatchlist> {
        self.live.read().brokers.remove(id)?.watchlist
    }

    /// Starts the broker's program with the saved login and asks it for these
    /// symbols. The answer is a feed for the app's live feed; the program runs
    /// until that feed has ended.
    ///
    /// `codes` has the broker's own code of each symbol that the user has
    /// linked to the broker's list, and may be empty. `own_hours` has the
    /// trading hours that the user has typed, by exchange.
    ///
    /// Nothing is tried twice here. An error names what the user can do.
    pub fn connect(
        &self,
        id: &str,
        symbols: Vec<LiveSymbolV1>,
        codes: Vec<Option<String>>,
        own_hours: BTreeMap<String, TradingSession>,
    ) -> Result<BrokerFeed, String> {
        let installed = self.store.get(id)?.ok_or(NOT_INSTALLED)?;
        let name = name_of(&installed);
        if self.live.read().live_broker.as_deref() != Some(id) {
            return Err(format!("Choose Use for live prices for {name} first."));
        }
        if symbols.is_empty() {
            return Err("This watchlist has no symbols.".to_string());
        }
        let handle = BrokerFeedHandle::new(id, &name);
        {
            let mut feed = hold(&self.feed);
            if feed.as_ref().is_some_and(|feed| !feed.has_ended()) {
                return Err("A broker is connected already. Choose Disconnect first.".to_string());
            }
            *feed = Some(handle.clone());
        }
        // One program of a broker at a time.
        self.end_login_of(id);
        let saved = match self.logins.read(id) {
            Ok(saved) => saved,
            Err(problem) => {
                hold(&self.feed).take();
                return Err(format!("{problem} Choose Log in… again."));
            }
        };
        let (store, live, broker, times) = (
            Arc::clone(&self.store),
            Arc::clone(&self.live),
            id.to_string(),
            self.times.broker,
        );
        let (logins, kept_for) = (Arc::clone(&self.logins), id.to_string());
        let parts = BrokerFeedParts {
            id: id.to_string(),
            name,
            symbols,
            codes,
            saved,
            // The switches and the fingerprint are checked before each start.
            start: Box::new(move |given_up| {
                let approved = store.open(&broker)?;
                let process = BrokerProcess::start_unless(&approved, times, given_up)?;
                live.learn(&broker, process.ready());
                Ok(Box::new(process) as Box<dyn BrokerWire>)
            }),
            keep: Box::new(move |saved| logins.write(&kept_for, saved)),
            times: self.times.feed,
            own_hours,
            clock: now_us,
        };
        BrokerFeed::connect(parts, &handle)
    }

    /// The user has changed the trading hours while a broker is connected.
    pub fn set_own_hours(&self, own_hours: BTreeMap<String, TradingSession>) {
        if let Some(feed) = hold(&self.feed).as_ref() {
            feed.set_own_hours(own_hours);
        }
    }

    /// Saves every price of today from now on, as for a special session.
    pub fn save_all_today(&self) -> Result<(), String> {
        match hold(&self.feed).as_ref().filter(|feed| !feed.has_ended()) {
            Some(feed) => {
                feed.save_all_today(now_us());
                Ok(())
            }
            None => Err("No broker is connected. Choose Connect first.".to_string()),
        }
    }

    /// Whether the last connection saves every price of today, also after it
    /// has ended.
    pub fn saves_all_today(&self) -> bool {
        hold(&self.feed)
            .as_ref()
            .is_some_and(|feed| feed.status().saves_all_today)
    }

    /// Asks the broker for everything of these kinds. While it is connected, its
    /// program that runs is asked, and the prices go on. Otherwise its program
    /// is started for it and ended again, and no login is sent.
    pub fn symbol_list(
        &self,
        id: &str,
        kinds: Vec<BrokerSymbolKindV1>,
    ) -> Result<Vec<BrokerListedV1>, String> {
        let installed = self.store.get(id)?.ok_or(NOT_INSTALLED)?;
        let name = name_of(&installed);
        // One program of a broker at a time.
        if self.is_connected(id) {
            let feed = hold(&self.feed).clone().ok_or(NOT_INSTALLED)?;
            return feed.symbol_list(kinds, self.times.answer);
        }
        let process = BrokerProcess::start(&self.store.open(id)?, self.times.broker)?;
        self.live.learn(id, process.ready());
        let list = if process.ready().gives_symbol_list {
            self.read_list(&process, &name, kinds)
        } else {
            Err(no_list(&name))
        };
        process.stop();
        list
    }

    fn read_list(
        &self,
        process: &BrokerProcess,
        name: &str,
        kinds: Vec<BrokerSymbolKindV1>,
    ) -> Result<Vec<BrokerListedV1>, String> {
        const REQUEST: u64 = 1;
        process.send(&HostMessageV1::ListSymbols {
            request_id: REQUEST,
            kinds,
        })?;
        let until = Instant::now() + self.times.answer;
        let mut all = Vec::new();
        loop {
            let left = until.saturating_duration_since(Instant::now());
            match process.next_event(left) {
                None if left.is_zero() => {
                    return Err(format!(
                        "{name} did not give its list of symbols within {} seconds.",
                        self.times.answer.as_secs()
                    ))
                }
                None => {}
                // A part of the list may be missing then.
                Some(BrokerEvent::Fault(reason)) => return Err(reason),
                Some(BrokerEvent::Ended(reason)) => return Err(format!("{name}: {reason}")),
                Some(BrokerEvent::Message(BrokerMessageV1::SymbolList {
                    request_id: REQUEST,
                    symbols,
                    more,
                })) => {
                    all.extend(symbols);
                    if all.len() > MAX_LISTED {
                        return Err(format!("The list of {name} is too long."));
                    }
                    if !more {
                        return Ok(all);
                    }
                }
                Some(BrokerEvent::Message(BrokerMessageV1::Failed { message, .. })) => {
                    return Err(shown_text(&message))
                }
                Some(_) => {}
            }
        }
    }

    /// Ends the connection for live prices. It returns when the program has
    /// ended, or does not end in time.
    pub fn disconnect(&self) {
        self.end_feed_if(|_| true);
    }

    fn end_feed_of(&self, id: &str) {
        self.end_feed_if(|feed| feed.status().broker == id);
    }

    fn end_feed_if(&self, is_it: impl Fn(&BrokerFeedHandle) -> bool) {
        let feed = hold(&self.feed).clone();
        if let Some(feed) = feed.filter(|feed| !feed.has_ended() && is_it(feed)) {
            feed.stop();
            feed.wait_until_ended(self.times.broker.stop + FEED_END_EXTRA);
        }
    }

    /// Whether this broker gives live prices now, or tries to.
    pub fn is_connected(&self, id: &str) -> bool {
        hold(&self.feed)
            .as_ref()
            .is_some_and(|feed| !feed.has_ended() && feed.status().broker == id)
    }

    /// The connection of this broker, to ask it for bars of the past.
    pub fn connected_feed(&self, id: &str) -> Option<BrokerFeedHandle> {
        let feed = hold(&self.feed).clone();
        feed.filter(|feed| !feed.has_ended() && feed.status().broker == id)
    }

    /// A login and a connection cannot run together.
    fn refuse_while_connected(&self, id: &str) -> Result<(), String> {
        if self.is_connected(id) {
            return Err("This broker is connected. Choose Disconnect first.".to_string());
        }
        Ok(())
    }

    /// Starts the broker's program for a login. A saved login is tried first.
    ///
    /// An error, here and in the next steps, means that the login is over.
    pub fn start_login(&self, id: &str) -> Result<BrokerLoginAnswer, String> {
        self.refuse_while_connected(id)?;
        let login = self.begin(id);
        let mut place = hold(&login.talk);
        let unread = self.open(&login, &mut place)?;
        self.step(&login, &mut place, |talk| {
            let asks = !talk.process.ready().login_fields.is_empty();
            if talk.saved.is_empty() && asks {
                let problem = unread.map(|problem| format!("{problem} Log in again."));
                return Ok(talk.form(problem));
            }
            let had_saved = !talk.saved.is_empty();
            match self.log_in(&login, talk, BTreeMap::new())? {
                BrokerLoginStep::Form { problem, .. } if had_saved => {
                    let problem = problem.filter(|text| !text.trim().is_empty());
                    let why = problem.as_deref().unwrap_or("The saved login has ended.");
                    let why = why.trim();
                    Ok(talk.form(Some(format!(
                        "{why} Where a field says so, leave it empty: the saved value is used."
                    ))))
                }
                step => Ok(step),
            }
        })
    }

    /// Goes on with what the user typed.
    pub fn answer_login(
        &self,
        number: u64,
        values: BrokerValuesV1,
    ) -> Result<BrokerLoginAnswer, String> {
        let login = self.running(number)?;
        let mut place = hold(&login.talk);
        self.step(&login, &mut place, |talk| match &talk.stage {
            Stage::Form => {
                let fields = talk.process.ready().login_fields.clone();
                talk.hide_later(&fields, &values);
                self.hear_waiting(&login, talk)?;
                self.log_in(&login, talk, values)
            }
            Stage::Question { request_id, fields } => {
                let (request_id, fields) = (*request_id, fields.clone());
                talk.hide_later(&fields, &values);
                // The broker may have gone on without an answer.
                if let Some(step) = self.next_waiting(&login, talk)? {
                    return Ok(step);
                }
                talk.stage = Stage::Form;
                talk.process.send(&HostMessageV1::Answer {
                    request_id,
                    values: Some(values),
                })?;
                self.next(&login, talk, self.times.answer)
            }
            Stage::Browser { .. } => self.next(&login, talk, self.times.browser),
        })
    }

    /// Waits until the user comes back from the browser and the broker has
    /// answered.
    pub fn wait_for_browser(&self, number: u64) -> Result<BrokerLoginAnswer, String> {
        self.answer_login(number, BTreeMap::new())
    }

    /// Ends the login with this number, or the one that runs. It returns when
    /// the program has ended.
    pub fn end_login(&self, number: Option<u64>) {
        self.end_login_if(|login| number.is_none_or(|number| login.number == number));
    }

    fn end_login_of(&self, id: &str) {
        self.end_login_if(|login| login.broker == id);
    }

    fn end_login_if(&self, is_it: impl Fn(&Login) -> bool) {
        let login = hold(&self.login).take_if(|login| is_it(login));
        if let Some(login) = login {
            login.end();
        }
    }

    /// Tells the broker to end the login, and keeps what the broker leaves.
    pub fn log_out(&self, id: &str) -> Result<BrokerLogOut, String> {
        if self.logins.kept(id) == BrokerLoginKept::Nothing {
            return Err("There is no login to end.".to_string());
        }
        self.refuse_while_connected(id)?;
        let login = self.begin(id);
        let mut place = hold(&login.talk);
        if let Some(problem) = self.open(&login, &mut place)? {
            self.over(&login, &mut place);
            return Err(format!("{problem} Choose Forget login."));
        }
        let mut out = None;
        // A program knows its login only after it was given to it.
        self.step(&login, &mut place, |talk| {
            let step = self.log_in(&login, talk, BTreeMap::new())?;
            let was_logged_in = matches!(step, BrokerLoginStep::Done { .. });
            let mut problem = None;
            if was_logged_in {
                talk.process.send(&HostMessageV1::Logout)?;
                if let BrokerLoginStep::Form { problem: said, .. } =
                    self.next(&login, talk, self.times.answer)?
                {
                    problem = said;
                }
            }
            out = Some(BrokerLogOut {
                was_logged_in,
                kept: self.logins.kept(id),
                problem: talk.not_saved.take().or(problem),
            });
            Ok(talk.done(None, self.logins.kept(id)))
        })?;
        out.ok_or_else(|| STOPPED.to_string())
    }

    /// Makes a new login the one that runs, and ends the one before.
    fn begin(&self, id: &str) -> Arc<Login> {
        static COUNT: AtomicU64 = AtomicU64::new(1);
        let login = Arc::new(Login {
            number: COUNT.fetch_add(1, Ordering::Relaxed),
            broker: id.to_string(),
            ended: AtomicBool::new(false),
            talk: Mutex::default(),
        });
        let before = hold(&self.login).replace(Arc::clone(&login));
        if let Some(before) = before {
            before.end();
        }
        login
    }

    fn running(&self, number: u64) -> Result<Arc<Login>, String> {
        hold(&self.login)
            .as_ref()
            .filter(|login| login.number == number)
            .cloned()
            .ok_or_else(|| OVER.to_string())
    }

    /// Starts the program. The answer is why a saved login cannot be used.
    fn open(&self, login: &Arc<Login>, place: &mut Option<Talk>) -> Result<Option<String>, String> {
        let start = || {
            let approved = self.store.open(&login.broker)?;
            BrokerProcess::start_unless(&approved, self.times.broker, &login.ended)
        };
        let process = match start() {
            Ok(process) => process,
            Err(problem) => {
                self.over(login, place);
                return Err(problem);
            }
        };
        self.live.learn(&login.broker, process.ready());
        let (saved, unread) = match self.logins.read(&login.broker) {
            Ok(saved) => (saved, None),
            Err(problem) => (BTreeMap::new(), Some(problem)),
        };
        let mut talk = Talk {
            process,
            stage: Stage::Form,
            saved: BTreeMap::new(),
            not_saved: None,
            secrets: Hidden::default(),
            notes: Vec::new(),
        };
        saved.values().for_each(|value| talk.hide(value));
        talk.saved = saved;
        *place = Some(talk);
        Ok(unread)
    }

    /// Does one step, and ends the program when the login is over with it.
    fn step(
        &self,
        login: &Arc<Login>,
        place: &mut Option<Talk>,
        work: impl FnOnce(&mut Talk) -> Result<BrokerLoginStep, String>,
    ) -> Result<BrokerLoginAnswer, String> {
        let talk = place.as_mut().ok_or(OVER)?;
        let result = work(talk);
        let notes = std::mem::take(&mut talk.notes);
        let stopped = login.ended.load(Ordering::SeqCst);
        if stopped || !matches!(&result, Ok(step) if !matches!(step, BrokerLoginStep::Done { .. }))
        {
            self.over(login, place);
        }
        if stopped {
            return Err(STOPPED.to_string());
        }
        match result {
            Ok(step) => Ok(BrokerLoginAnswer {
                login: login.number,
                step,
                notes,
            }),
            // The last thing it said may be the reason.
            Err(problem) => Err(match notes.last() {
                Some(note) => format!("{problem} It said: {note}"),
                None => problem,
            }),
        }
    }

    fn over(&self, login: &Arc<Login>, place: &mut Option<Talk>) {
        hold(&self.login).take_if(|running| Arc::ptr_eq(running, login));
        if let Some(talk) = place.take() {
            talk.process.stop();
        }
    }

    fn log_in(
        &self,
        login: &Login,
        talk: &mut Talk,
        values: BrokerValuesV1,
    ) -> Result<BrokerLoginStep, String> {
        talk.process.send(&HostMessageV1::Login {
            values,
            saved: talk.saved.clone(),
        })?;
        self.next(login, talk, self.times.answer)
    }

    /// Waits for the broker's next step.
    fn next(
        &self,
        login: &Login,
        talk: &mut Talk,
        wait: Duration,
    ) -> Result<BrokerLoginStep, String> {
        let mut wait = wait;
        let mut since = Instant::now();
        loop {
            if login.ended.load(Ordering::SeqCst) {
                return Err(STOPPED.to_string());
            }
            if let Stage::Browser { request_id, back } = &mut talk.stage {
                if let Some(address) = back.address() {
                    let request_id = *request_id;
                    talk.hide_address(&address);
                    talk.stage = Stage::Form;
                    talk.process.send(&HostMessageV1::BrowserReturned {
                        request_id,
                        address: Some(address),
                    })?;
                    (wait, since) = (self.times.answer, Instant::now());
                }
            }
            if since.elapsed() >= wait {
                let who = match talk.stage {
                    Stage::Browser { .. } => "The browser did not come back",
                    _ => "The broker's program did not answer",
                };
                return Err(format!(
                    "{who} within {} seconds. The login was stopped.",
                    wait.as_secs_f32()
                ));
            }
            if let Some(event) = talk.process.next_event(LOOK_AGAIN) {
                if let Some(step) = self.hear(login, talk, event)? {
                    return Ok(step);
                }
            }
        }
    }

    /// The step that a waiting message asks for already.
    fn next_waiting(
        &self,
        login: &Login,
        talk: &mut Talk,
    ) -> Result<Option<BrokerLoginStep>, String> {
        for _ in 0..MAX_WAITING {
            let Some(event) = talk.process.next_event(Duration::ZERO) else {
                break;
            };
            if let Some(step) = self.hear(login, talk, event)? {
                return Ok(Some(step));
            }
        }
        Ok(None)
    }

    /// Before a login, a message can only be late. What it keeps still counts.
    fn hear_waiting(&self, login: &Login, talk: &mut Talk) -> Result<(), String> {
        for _ in 0..MAX_WAITING {
            match talk.process.next_event(Duration::ZERO) {
                Some(BrokerEvent::Message(
                    BrokerMessageV1::LoginState { .. }
                    | BrokerMessageV1::Failed { .. }
                    | BrokerMessageV1::Ask { .. }
                    | BrokerMessageV1::OpenBrowser { .. },
                )) => {}
                Some(event) => {
                    self.hear(login, talk, event)?;
                }
                None => break,
            }
        }
        Ok(())
    }

    fn hear(
        &self,
        login: &Login,
        talk: &mut Talk,
        event: BrokerEvent,
    ) -> Result<Option<BrokerLoginStep>, String> {
        let message = match event {
            BrokerEvent::Message(message) => message,
            BrokerEvent::Fault(_) => return Ok(None),
            BrokerEvent::Ended(reason) => return Err(reason),
        };
        Ok(match message {
            BrokerMessageV1::SaveSecret { name, value } => {
                talk.hide(&value);
                talk.saved.insert(name, value);
                self.keep(login, talk);
                None
            }
            BrokerMessageV1::DeleteSecret { name } => {
                if talk.saved.remove(&name).is_some() {
                    self.keep(login, talk);
                }
                None
            }
            BrokerMessageV1::LoginState {
                logged_in: true,
                ends_at_us,
                ..
            } => Some(talk.done(ends_at_us, self.logins.kept(&login.broker))),
            BrokerMessageV1::LoginState { problem, .. } => {
                let problem = problem.map(|problem| talk.shown(&problem));
                Some(talk.form(problem.filter(|problem| !problem.is_empty())))
            }
            BrokerMessageV1::Failed { message, .. } => {
                let problem = talk.shown(&message);
                Some(talk.form(Some(problem)))
            }
            BrokerMessageV1::Ask { request_id, fields } => {
                talk.stage = Stage::Question {
                    request_id,
                    fields: fields.clone(),
                };
                let clean = |mut field: BrokerLoginFieldV1| {
                    field.label = talk.shown(&field.label);
                    field
                };
                Some(BrokerLoginStep::Question {
                    fields: fields.into_iter().map(clean).collect(),
                })
            }
            BrokerMessageV1::OpenBrowser {
                request_id,
                address,
                return_to,
            } => {
                let host = login_page_host(address.reveal())
                    .ok_or("The broker named a login page that is not safe to open.")?
                    .to_string();
                // Gives the port free, if it is the same one.
                talk.stage = Stage::Form;
                let back = BrowserReturn::listen(&return_to)?;
                if !(self.open_browser)(address.reveal()) {
                    return Err("The browser could not be opened.".to_string());
                }
                talk.stage = Stage::Browser { request_id, back };
                Some(BrokerLoginStep::Browser { host })
            }
            BrokerMessageV1::Log { message, .. } => {
                let note = talk.shown(&message);
                if talk.notes.len() >= MAX_NOTES {
                    talk.notes.remove(0);
                }
                talk.notes.push(note);
                None
            }
            // Prices and the like mean nothing during a login.
            _ => None,
        })
    }

    fn keep(&self, login: &Login, talk: &mut Talk) {
        talk.not_saved = self.logins.write(&login.broker, &talk.saved).err();
    }
}

impl Login {
    fn end(&self) {
        self.ended.store(true, Ordering::SeqCst);
        // A step that runs notices it soon, and stops the program itself.
        if let Some(talk) = hold(&self.talk).take() {
            talk.process.stop();
        }
    }
}

impl Talk {
    /// Back to the form.
    fn form(&mut self, problem: Option<String>) -> BrokerLoginStep {
        self.stage = Stage::Form;
        let ready = self.process.ready();
        BrokerLoginStep::Form {
            fields: ready.login_fields.clone(),
            help: shown_text(&ready.login_help),
            problem,
        }
    }

    fn done(&mut self, ends_at_us: Option<i64>, kept: BrokerLoginKept) -> BrokerLoginStep {
        self.stage = Stage::Form;
        BrokerLoginStep::Done {
            ends_at_us,
            kept,
            problem: self.not_saved.clone(),
        }
    }

    fn hide(&mut self, value: &BrokerSecretV1) {
        self.secrets.hide(value);
    }

    fn hide_later(&mut self, fields: &[BrokerLoginFieldV1], values: &BrokerValuesV1) {
        for field in fields.iter().filter(|field| field.secret) {
            if let Some(value) = values.get(&field.name) {
                self.hide(value);
            }
        }
    }

    /// The address the browser came back to, and each value in it.
    fn hide_address(&mut self, address: &BrokerSecretV1) {
        self.hide(address);
        let values = address.reveal().split_once('?').map_or("", |(_, all)| all);
        for value in values.split('&').filter_map(|part| part.split_once('=')) {
            self.hide(&BrokerSecretV1::new(value.1));
        }
    }

    /// A text of the broker, fit to be shown and without its secrets.
    fn shown(&self, text: &str) -> String {
        self.secrets.shown(text)
    }
}

fn name_of(broker: &InstalledBroker) -> String {
    broker
        .manifest
        .as_ref()
        .map_or_else(|| broker.id.clone(), |manifest| manifest.name.clone())
}
