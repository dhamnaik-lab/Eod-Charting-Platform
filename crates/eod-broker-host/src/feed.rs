//! A running broker as a live feed (Broker section, step 4).
//!
//! [`BrokerFeed::connect`] starts the broker's program, logs in with the saved
//! login and asks for the symbols. [`BrokerFeed`] is then a feed of the app's
//! live feed: the app runs it on a thread of its own, and every price goes to
//! the live tick log first, as with any other feed.
//!
//! - A price is a snapshot. It becomes a tick when something traded since the
//!   snapshot before, or when the price changed.
//! - The time of a tick is the exchange's own time, as the broker sent it.
//! - A day's total volume becomes the volume of each step. The first total of
//!   a symbol, also after a gap, gives no volume: what traded before is not
//!   known.
//! - A price outside the trading hours of its exchange is left out and counted.
//!   Its volume is not given to the next one.
//! - A broken connection or an ended program records a gap and is tried again
//!   after a while. The program itself never connects again.
//!
//! No text of a login leaves here: what the broker says is shown without the
//! values it keeps.

use std::collections::{BTreeMap, VecDeque};
use std::convert::Infallible;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use eod_plugin_sdk::broker::{
    price_from_text, BrokerBarSizeV1, BrokerBarV1, BrokerHistoryV1, BrokerHoursV1, BrokerListedV1,
    BrokerMessageV1, BrokerPriceV1, BrokerReadyV1, BrokerSymbolKindV1, BrokerSymbolV1,
    BrokerValuesV1, BrokerVolumeV1, HostMessageV1,
};
use eod_plugin_sdk::live_feed::{
    LiveFeedInfoV1, LiveFeedKindV1, LiveFeedSinkV1, LiveFeedV1, LiveSequenceScopeV1, LiveSideV1,
    LiveSymbolV1, LiveTradeV1, RunningTotalStepV1, RunningTotalsV1, LIVE_FEED_STOPPED,
};
use eod_plugin_sdk::v1::{PluginError, PluginResult};
use serde::Serialize;

use crate::hidden::Hidden;
use crate::hours::{end_of_day_us, is_today, now_us, TradingHours, TradingSession};
use crate::process::{BrokerEvent, BrokerProcess, LOOK_AGAIN};

/// Symbols in one question to the broker.
const FIND_AT_A_TIME: usize = 1_000;
/// The status names this many symbols of a kind; the rest are counted.
const LISTED: usize = 200;
/// Messages of a broker for the user that the status keeps.
const MAX_NOTES: usize = 5;
const DAY_US: i64 = 86_400_000_000;
/// The numbers of the questions for the whole list begin here, and those of a
/// symbol search with 1.
const LIST_REQUESTS: u64 = 1 << 32;
/// And those of the questions for bars of the past.
const BAR_REQUESTS: u64 = 1 << 33;
/// More bars than one question can have: every minute of half a year.
const MAX_BARS: usize = 300_000;
/// More symbols than any broker has.
pub(crate) const MAX_LISTED: usize = 1_000_000;

/// How long a feed waits, and how often it tries again.
#[derive(Clone, Copy, Debug)]
pub struct FeedTimes {
    /// For an answer of the broker's program.
    pub answer: Duration,
    /// How long after each failure in a row the next try starts. The last one
    /// counts for every further failure.
    pub retry: [Duration; 4],
    /// After this many failures within `within`, the feed stops trying.
    pub failures: usize,
    pub within: Duration,
}

impl FeedTimes {
    /// As the design says: 10 seconds for an answer, a new try after 5, 15,
    /// 30 and 60 seconds, and the end after 5 failures within 10 minutes.
    pub const STANDARD: Self = Self {
        answer: Duration::from_secs(10),
        retry: [
            Duration::from_secs(5),
            Duration::from_secs(15),
            Duration::from_secs(30),
            Duration::from_secs(60),
        ],
        failures: 5,
        within: Duration::from_secs(600),
    };
}

impl Default for FeedTimes {
    fn default() -> Self {
        Self::STANDARD
    }
}

/// The way to a broker's program. [`BrokerProcess`] is the real one; a test
/// can stand in for a program.
pub trait BrokerWire: Send {
    fn ready(&self) -> &BrokerReadyV1;
    /// Never waits.
    fn send(&self, message: &HostMessageV1) -> Result<(), String>;
    fn next_event(&self, wait: Duration) -> Option<BrokerEvent>;
    /// Tells the program to stop, and ends it when it does not.
    fn stop(self: Box<Self>);
}

impl BrokerWire for BrokerProcess {
    fn ready(&self) -> &BrokerReadyV1 {
        BrokerProcess::ready(self)
    }

    fn send(&self, message: &HostMessageV1) -> Result<(), String> {
        BrokerProcess::send(self, message)
    }

    fn next_event(&self, wait: Duration) -> Option<BrokerEvent> {
        BrokerProcess::next_event(self, wait)
    }

    fn stop(self: Box<Self>) {
        BrokerProcess::stop(*self);
    }
}

/// Starts the broker's program anew. It gives up soon after the flag is set.
pub type StartBroker = Box<dyn FnMut(&AtomicBool) -> Result<Box<dyn BrokerWire>, String> + Send>;
/// Keeps the login as the broker changed it.
pub type KeepLogin = Box<dyn FnMut(&BrokerValuesV1) -> Result<(), String> + Send>;

/// What a feed is made of.
pub struct BrokerFeedParts {
    pub id: String,
    pub name: String,
    /// The symbols of the watchlist, by the app's own names.
    pub symbols: Vec<LiveSymbolV1>,
    /// The broker's own code of each, where the user has linked it to the
    /// broker's list. Empty for none.
    pub codes: Vec<Option<String>>,
    /// The saved login.
    pub saved: BrokerValuesV1,
    pub start: StartBroker,
    pub keep: KeepLogin,
    pub times: FeedTimes,
    /// The hours that the user has typed, by exchange and on the clock of the
    /// broker. They come before those of the broker.
    pub own_hours: BTreeMap<String, TradingSession>,
    /// The time of this PC, in UTC microseconds.
    pub clock: fn() -> i64,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum BrokerFeedPhase {
    /// The program starts, logs in, or waits for the broker.
    #[default]
    Connecting,
    Connected,
    /// The connection broke. The next try starts in a while.
    Waiting,
    Ended,
}

/// A symbol the broker sends no prices for any more.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrokerRemoved {
    /// As `EXCHANGE:SYMBOL`.
    pub symbol: String,
    pub reason: String,
}

/// The trading hours that count for an exchange of the feed.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrokerFeedHours {
    pub exchange: String,
    #[serde(flatten)]
    pub hours: TradingHours,
    /// The user has typed them, and not the broker.
    pub own: bool,
}

/// How a broker's feed stands, beyond what the live feed itself tells.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrokerFeedStatus {
    pub broker: String,
    pub name: String,
    pub phase: BrokerFeedPhase,
    /// While it waits: how long until the next try.
    pub retry_in_seconds: Option<u64>,
    /// Why the connection broke, or why the feed ended.
    pub problem: Option<String>,
    /// Symbols whose prices were asked for.
    pub symbol_count: u64,
    pub max_symbols: u32,
    /// Symbols of the watchlist the broker does not know.
    pub unknown_count: u64,
    /// The first of them, as `EXCHANGE:SYMBOL`.
    pub unknown: Vec<String>,
    pub removed_count: u64,
    pub removed: Vec<BrokerRemoved>,
    /// Prices the broker's program left out because it could not keep up.
    pub prices_left_out: u64,
    /// Prices that could not be used, such as one for a symbol not asked for.
    pub prices_refused: u64,
    /// The exchanges of the feed that have hours. Every price of another one
    /// counts.
    pub trading_hours: Vec<BrokerFeedHours>,
    /// Prices that were left out, because they are not of today or outside the
    /// trading hours.
    pub prices_outside_hours: u64,
    /// The user wants every price of today, as for a special session.
    pub saves_all_today: bool,
    /// Lines of the program that were no message.
    pub wrong_lines: u64,
    /// False when the broker sends no volume at all.
    pub sends_volume: bool,
    /// Symbols that came without a volume, such as an index.
    pub symbols_without_volume: u64,
    /// How often a day's total became smaller.
    pub volume_fell: u64,
    /// How often the connection came back.
    pub reconnects: u64,
    /// Failures since the user connected.
    pub failures: u64,
    /// What the broker said to the user last.
    pub notes: Vec<String>,
    /// Why a new key of the broker could not be saved.
    pub login_not_saved: Option<String>,
}

#[derive(Default)]
struct Board {
    status: BrokerFeedStatus,
    retry_at: Option<Instant>,
    ended: bool,
    /// The exchanges of the feed, each once.
    exchanges: Vec<String>,
    /// As the broker's program said.
    broker_hours: Vec<BrokerHoursV1>,
    utc_offset_minutes: i16,
    own_hours: BTreeMap<String, TradingSession>,
    /// What counts now, by exchange.
    hours: Arc<BTreeMap<String, TradingHours>>,
    /// Until then, every price of the day is saved.
    all_until_us: i64,
    /// The program that runs can give its whole list.
    gives_list: bool,
    list: ListQuestion,
    /// How often the list was asked for. A late answer is known by its number.
    list_asked: u64,
    /// What the program that runs says about the past.
    history: Vec<BrokerHistoryV1>,
    history_pause: Duration,
    bars: BarQuestion,
    /// As `list_asked`.
    bars_asked: u64,
}

/// Bars of the past that are asked for.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PastBars {
    pub symbol: BrokerSymbolV1,
    pub size: BrokerBarSizeV1,
    /// The first time that a bar may start.
    pub from_us: i64,
    /// The first time that is too late.
    pub to_us: i64,
}

/// Why no bars of the past came.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PastProblem {
    /// The broker is not connected at this moment.
    NotNow(String),
    /// The broker answered that it cannot, or gave no good answer.
    Refused(String),
}

impl PastProblem {
    pub fn text(&self) -> &str {
        match self {
            Self::NotNow(text) | Self::Refused(text) => text,
        }
    }
}

/// Bars of the past are asked for while the prices run.
#[derive(Default)]
enum BarQuestion {
    #[default]
    None,
    Asked(PastBars),
    /// The program was asked for this period, and gave these so far.
    Coming((i64, i64), Vec<BrokerBarV1>),
    Answered(Result<Vec<BrokerBarV1>, PastProblem>),
}

impl BarQuestion {
    fn waits(&self) -> bool {
        matches!(self, Self::Asked(_) | Self::Coming(..))
    }
}

/// The page asks for the whole list while the prices run.
#[derive(Default)]
enum ListQuestion {
    #[default]
    None,
    Asked(Vec<BrokerSymbolKindV1>),
    /// The program was asked, and gave these so far.
    Coming(Vec<BrokerListedV1>),
    Answered(Result<Vec<BrokerListedV1>, String>),
}

impl ListQuestion {
    fn waits(&self) -> bool {
        matches!(self, Self::Asked(_) | Self::Coming(_))
    }
}

impl Board {
    fn hours_of(&self, exchange: &str) -> Option<BrokerFeedHours> {
        let own = self.own_hours.get(exchange);
        let sessions: Vec<TradingSession> = match own {
            Some(own) => vec![*own],
            None => self
                .broker_hours
                .iter()
                .filter(|hours| hours.exchange == *exchange)
                .map(|hours| TradingSession {
                    start_minute: hours.start_minute,
                    end_minute: hours.end_minute,
                })
                .collect(),
        };
        (!sessions.is_empty()).then(|| BrokerFeedHours {
            exchange: exchange.to_string(),
            hours: TradingHours {
                utc_offset_minutes: self.utc_offset_minutes,
                sessions,
            },
            own: own.is_some(),
        })
    }

    fn choose_hours(&mut self) {
        let exchanges = self.exchanges.iter();
        let shown: Vec<_> = exchanges
            .filter_map(|exchange| self.hours_of(exchange))
            .collect();
        let by_exchange = shown
            .iter()
            .map(|one| (one.exchange.clone(), one.hours.clone()));
        self.hours = Arc::new(by_exchange.collect());
        self.status.trading_hours = shown;
    }
}

#[derive(Default)]
struct Shared {
    stop: AtomicBool,
    board: Mutex<Board>,
    ended: Condvar,
    /// One question for the list at a time.
    listing: Mutex<()>,
    listed: Condvar,
    /// One question for bars at a time.
    asking_bars: Mutex<()>,
    bars_came: Condvar,
}

impl Shared {
    fn board(&self) -> MutexGuard<'_, Board> {
        // Only counters and texts, whole after any panic.
        self.board.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn change(&self, change: impl FnOnce(&mut BrokerFeedStatus)) {
        change(&mut self.board().status);
    }

    fn end(&self, problem: Option<String>) {
        let mut board = self.board();
        if !board.ended {
            board.ended = true;
            board.retry_at = None;
            board.status.phase = BrokerFeedPhase::Ended;
            board.status.problem = problem;
        }
        drop(board);
        let meanwhile = "The broker was disconnected meanwhile.".to_string();
        self.answer_list(Err(meanwhile.clone()));
        self.answer_bars(Err(PastProblem::NotNow(meanwhile)));
        self.ended.notify_all();
    }

    /// Without a question, there is nothing to answer.
    fn answer_list(&self, answer: Result<Vec<BrokerListedV1>, String>) {
        let mut board = self.board();
        if board.list.waits() {
            board.list = ListQuestion::Answered(answer);
            self.listed.notify_all();
        }
    }

    /// Without a question, there is nothing to answer.
    fn answer_bars(&self, answer: Result<Vec<BrokerBarV1>, PastProblem>) {
        let mut board = self.board();
        if board.bars.waits() {
            board.bars = BarQuestion::Answered(answer);
            self.bars_came.notify_all();
        }
    }
}

/// The feed as the page sees it: how it stands, and the way to stop it.
#[derive(Clone)]
pub struct BrokerFeedHandle(Arc<Shared>);

impl BrokerFeedHandle {
    pub fn new(broker: &str, name: &str) -> Self {
        let shared = Shared::default();
        shared.change(|status| {
            status.broker = broker.to_string();
            status.name = name.to_string();
        });
        Self(Arc::new(shared))
    }

    pub fn status(&self) -> BrokerFeedStatus {
        let board = self.0.board();
        let mut status = board.status.clone();
        status.retry_in_seconds = board.retry_at.map(|at| {
            let left = at.saturating_duration_since(Instant::now());
            left.as_secs() + u64::from(left.subsec_nanos() > 0)
        });
        status.saves_all_today = board.all_until_us > now_us();
        status
    }

    /// Takes other hours of the user. They count from the next price on.
    pub fn set_own_hours(&self, own_hours: BTreeMap<String, TradingSession>) {
        let mut board = self.0.board();
        board.own_hours = own_hours;
        board.choose_hours();
    }

    /// Saves every price of today, from now until the day ends on the broker's
    /// clock.
    pub fn save_all_today(&self, now_us: i64) {
        let mut board = self.0.board();
        board.all_until_us = end_of_day_us(now_us, board.utc_offset_minutes);
    }

    /// Asks the program that gives the prices for its whole list. The prices go
    /// on meanwhile.
    pub fn symbol_list(
        &self,
        kinds: Vec<BrokerSymbolKindV1>,
        wait: Duration,
    ) -> Result<Vec<BrokerListedV1>, String> {
        let _one = self
            .0
            .listing
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        let until = Instant::now() + wait;
        let mut board = self.0.board();
        let name = board.status.name.clone();
        if board.ended || board.status.phase != BrokerFeedPhase::Connected {
            return Err(format!(
                "{name} is not connected at this moment. Try again soon."
            ));
        }
        if !board.gives_list {
            return Err(no_list(&name));
        }
        board.list = ListQuestion::Asked(kinds);
        while board.list.waits() {
            let left = until.saturating_duration_since(Instant::now());
            if left.is_zero() {
                board.list = ListQuestion::None;
                return Err(format!(
                    "{name} did not give its list of symbols within {} seconds.",
                    wait.as_secs()
                ));
            }
            board = self
                .0
                .listed
                .wait_timeout(board, left)
                .unwrap_or_else(PoisonError::into_inner)
                .0;
        }
        match std::mem::take(&mut board.list) {
            ListQuestion::Answered(answer) => answer,
            _ => Err(format!("{name} gave no list of symbols.")),
        }
    }

    /// What the program says about the past, with the pause that it wants
    /// between two questions. Both are empty when it says nothing.
    pub fn history(&self) -> (Vec<BrokerHistoryV1>, Duration) {
        let board = self.0.board();
        (board.history.clone(), board.history_pause)
    }

    /// The hours that count for an exchange, also for one that has no symbol
    /// in the watchlist. Without any, every time counts.
    pub fn hours_of(&self, exchange: &str) -> Option<TradingHours> {
        self.0.board().hours_of(exchange).map(|one| one.hours)
    }

    /// The clock of the broker.
    pub fn utc_offset_minutes(&self) -> i16 {
        self.0.board().utc_offset_minutes
    }

    /// Asks the program that gives the prices for bars of the past. The prices
    /// go on meanwhile. The bars are in order, and all within the period.
    pub fn past_bars(
        &self,
        asked: PastBars,
        wait: Duration,
    ) -> Result<Vec<BrokerBarV1>, PastProblem> {
        let _one = self
            .0
            .asking_bars
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        let until = Instant::now() + wait;
        let mut board = self.0.board();
        let name = board.status.name.clone();
        if board.ended || board.status.phase != BrokerFeedPhase::Connected {
            return Err(PastProblem::NotNow(format!(
                "{name} is not connected at this moment."
            )));
        }
        board.bars = BarQuestion::Asked(asked);
        while board.bars.waits() {
            let left = until.saturating_duration_since(Instant::now());
            if left.is_zero() {
                board.bars = BarQuestion::None;
                return Err(PastProblem::Refused(format!(
                    "{name} did not give its past prices within {} seconds.",
                    wait.as_secs()
                )));
            }
            board = self
                .0
                .bars_came
                .wait_timeout(board, left)
                .unwrap_or_else(PoisonError::into_inner)
                .0;
        }
        match std::mem::take(&mut board.bars) {
            BarQuestion::Answered(answer) => answer,
            _ => Err(PastProblem::Refused(format!("{name} gave no past prices."))),
        }
    }

    /// Asks the feed to stop. Its program is told, and ended when it does
    /// not end by itself.
    pub fn stop(&self) {
        self.0.stop.store(true, Ordering::SeqCst);
    }

    pub fn has_ended(&self) -> bool {
        self.0.board().ended
    }

    /// Waits until the program has ended. False when that takes longer.
    pub fn wait_until_ended(&self, wait: Duration) -> bool {
        let until = Instant::now() + wait;
        let mut board = self.0.board();
        while !board.ended {
            let left = until.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return false;
            }
            board = self
                .0
                .ended
                .wait_timeout(board, left)
                .unwrap_or_else(PoisonError::into_inner)
                .0;
        }
        true
    }
}

pub(crate) fn no_list(name: &str) -> String {
    format!(
        "This version of {name} gives no list of symbols. Add a newer one in Settings > Brokers."
    )
}

/// How a feed ends.
enum End {
    /// The user, a switch or the app stopped it.
    Stopped,
    Failed(String),
}

/// The connection or the program is gone. It is tried again.
struct Broke {
    reason: String,
    /// The program has ended, or does not answer and is to be ended.
    gone: bool,
}

enum Step {
    End(End),
    Broke(Broke),
}

impl From<End> for Step {
    fn from(end: End) -> Self {
        Self::End(end)
    }
}

impl From<Broke> for Step {
    fn from(broke: Broke) -> Self {
        Self::Broke(broke)
    }
}

fn sunk(error: PluginError) -> Step {
    if error.code == LIVE_FEED_STOPPED {
        End::Stopped.into()
    } else {
        End::Failed(error.message).into()
    }
}

/// A connected broker, ready to be run as a live feed. When it is dropped,
/// its program is ended.
pub struct BrokerFeed {
    shared: Arc<Shared>,
    info: LiveFeedInfoV1,
    name: String,
    /// The symbols the broker knows, as its program is asked for them.
    symbols: Vec<BrokerSymbolV1>,
    wire: Option<Box<dyn BrokerWire>>,
    start: StartBroker,
    keep: KeepLogin,
    times: FeedTimes,
    saved: BrokerValuesV1,
    hidden: Hidden,
    volume: BrokerVolumeV1,
    /// The broker's time zone, for the change of the day.
    offset_us: i64,
    day: i64,
    totals: RunningTotalsV1,
    /// The last price of each symbol that became a tick. Zero for none.
    last_price: Vec<i64>,
    /// The last price of each symbol that was left out. Zero for none.
    last_outside: Vec<i64>,
    clock: fn() -> i64,
    /// Whether a symbol came with a volume: 0 not seen, 1 with, 2 without.
    volume_seen: Vec<u8>,
    /// The newest exchange time, and when it arrived.
    newest_us: Option<i64>,
    newest_at: Instant,
    /// The start of the gap that is open.
    gap_from: Option<i64>,
    failures: VecDeque<Instant>,
    /// Failures in a row.
    attempts: usize,
    connected_before: bool,
}

impl BrokerFeed {
    /// Starts the program, logs in with the saved login and asks the broker
    /// for every symbol. Nothing is tried twice here: an error goes to the
    /// user, who chooses Connect again.
    pub fn connect(parts: BrokerFeedParts, handle: &BrokerFeedHandle) -> Result<Self, String> {
        let shared = Arc::clone(&handle.0);
        let mut feed = Self {
            shared,
            info: LiveFeedInfoV1 {
                feed_id: format!("broker-{}", parts.id),
                name: parts.name.clone(),
                kind: LiveFeedKindV1::Live,
                symbols: Vec::new(),
                utc_offset_minutes: 0,
                time_precision_us: 1,
                size_decimals: 0,
                sequence: LiveSequenceScopeV1::None,
                heartbeat_ms: 1,
            },
            name: parts.name,
            symbols: Vec::new(),
            wire: None,
            start: parts.start,
            keep: parts.keep,
            times: parts.times,
            saved: parts.saved,
            hidden: Hidden::default(),
            volume: BrokerVolumeV1::None,
            offset_us: 0,
            day: i64::MIN,
            totals: RunningTotalsV1::new(),
            last_price: Vec::new(),
            last_outside: Vec::new(),
            clock: parts.clock,
            volume_seen: Vec::new(),
            newest_us: None,
            newest_at: Instant::now(),
            gap_from: None,
            failures: VecDeque::new(),
            attempts: 0,
            connected_before: false,
        };
        let saved: Vec<_> = feed.saved.values().cloned().collect();
        saved.iter().for_each(|value| feed.hidden.hide(value));
        feed.shared.board().own_hours = parts.own_hours;
        match feed.first_connection(parts.symbols, parts.codes) {
            Ok(()) => Ok(feed),
            Err(step) => {
                let problem = match step {
                    Step::End(End::Stopped) => "The connection was stopped.".to_string(),
                    Step::End(End::Failed(problem)) => problem,
                    Step::Broke(broke) => broke.reason,
                };
                if let Some(wire) = feed.wire.take() {
                    wire.stop();
                }
                feed.shared.end(Some(problem.clone()));
                Err(problem)
            }
        }
    }

    /// This feed goes on for one that was stopped a moment ago. What came
    /// between the two is recorded as a gap.
    pub fn go_on_from(&mut self, newest_us: i64) {
        self.newest_us = Some(newest_us);
    }

    fn first_connection(
        &mut self,
        asked: Vec<LiveSymbolV1>,
        codes: Vec<Option<String>>,
    ) -> Result<(), Step> {
        let started =
            (self.start)(&self.shared.stop).map_err(|reason| Broke { reason, gone: true })?;
        let ready = started.ready().clone();
        self.wire = Some(started);
        let name = self.name.clone();
        if !ready.login_fields.is_empty() && self.saved.is_empty() {
            return Err(End::Failed(format!(
                "{name} has no saved login. Choose Log in… first, then Connect."
            ))
            .into());
        }
        self.log_in(None)?;
        let allowed = ready.max_symbols as usize;
        if asked.len() > allowed {
            return Err(End::Failed(format!(
                "This watchlist has {} symbols, and {name} allows {allowed}. Pick a watchlist with at most {allowed} symbols.",
                asked.len()
            ))
            .into());
        }
        // A broker without a list knows no codes, and gets none.
        let mut codes = codes.into_iter().filter(|_| ready.gives_symbol_list);
        let asked: Vec<BrokerSymbolV1> = asked
            .into_iter()
            .map(|symbol| BrokerSymbolV1 {
                exchange: symbol.exchange,
                symbol: symbol.symbol,
                code: codes.next().flatten(),
            })
            .collect();
        let mut known = Vec::with_capacity(asked.len());
        let mut unknown = Vec::new();
        for (number, some) in asked.chunks(FIND_AT_A_TIME).enumerate() {
            let found = self.find(number as u64 + 1, some)?;
            for (symbol, found) in some.iter().zip(found) {
                if found {
                    known.push(symbol.clone());
                } else {
                    unknown.push(format!("{}:{}", symbol.exchange, symbol.symbol));
                }
            }
        }
        if known.is_empty() {
            return Err(End::Failed(format!(
                "{} knows none of the {} symbols of this watchlist.",
                self.name,
                asked.len()
            ))
            .into());
        }
        self.last_price = vec![0; known.len()];
        self.last_outside = vec![0; known.len()];
        self.volume_seen = vec![0; known.len()];
        self.volume = ready.volume;
        self.offset_us = i64::from(ready.utc_offset_minutes) * 60_000_000;
        self.info.utc_offset_minutes = ready.utc_offset_minutes;
        self.info.time_precision_us = ready.time_precision_us;
        self.info.heartbeat_ms = ready.heartbeat_ms;
        self.shared.change(|status| {
            status.symbol_count = known.len() as u64;
            status.max_symbols = ready.max_symbols;
            status.unknown_count = unknown.len() as u64;
            status.unknown = unknown.into_iter().take(LISTED).collect();
            status.sends_volume = ready.volume != BrokerVolumeV1::None;
        });
        {
            let mut board = self.shared.board();
            for symbol in &known {
                if !board.exchanges.contains(&symbol.exchange) {
                    board.exchanges.push(symbol.exchange.clone());
                }
            }
            board.broker_hours = ready.trading_hours;
            board.utc_offset_minutes = ready.utc_offset_minutes;
            board.gives_list = ready.gives_symbol_list;
            board.history = ready.history;
            board.history_pause = Duration::from_millis(u64::from(ready.history_pause_ms));
            board.choose_hours();
        }
        self.info.symbols = known
            .iter()
            .map(|symbol| LiveSymbolV1 {
                exchange: symbol.exchange.clone(),
                symbol: symbol.symbol.clone(),
            })
            .collect();
        self.symbols = known;
        Ok(())
    }

    fn stop_asked(&self, sink: Option<&dyn LiveFeedSinkV1>) -> bool {
        self.shared.stop.load(Ordering::SeqCst) || sink.is_some_and(|sink| sink.stop_requested())
    }

    fn send(&self, message: &HostMessageV1) -> Result<(), Broke> {
        let gone = |reason: String| Broke { reason, gone: true };
        let wire = self
            .wire
            .as_ref()
            .ok_or_else(|| gone("The broker's program has ended.".to_string()))?;
        wire.send(message).map_err(gone)
    }

    /// The program's next message. Without one until `until`, the program
    /// counts as silent and is ended.
    fn next(
        &mut self,
        until: Option<Instant>,
        sink: Option<&dyn LiveFeedSinkV1>,
    ) -> Result<BrokerMessageV1, Step> {
        loop {
            if self.stop_asked(sink) {
                return Err(End::Stopped.into());
            }
            if until.is_none() {
                self.pass_list_question()?;
                self.pass_bar_question()?;
            }
            let left = until.map_or(LOOK_AGAIN, |until| {
                until.saturating_duration_since(Instant::now())
            });
            if left.is_zero() {
                return Err(Broke {
                    reason: format!(
                        "{} did not answer within {} seconds and was stopped.",
                        self.name,
                        self.times.answer.as_secs_f32()
                    ),
                    gone: true,
                }
                .into());
            }
            let Some(wire) = self.wire.as_ref() else {
                return Err(Broke {
                    reason: "The broker's program has ended.".to_string(),
                    gone: true,
                }
                .into());
            };
            match wire.next_event(left.min(LOOK_AGAIN)) {
                None => {}
                Some(BrokerEvent::Message(message)) => return Ok(message),
                Some(BrokerEvent::Fault(_)) => self.shared.change(|status| status.wrong_lines += 1),
                Some(BrokerEvent::Ended(reason)) => return Err(Broke { reason, gone: true }.into()),
            }
        }
    }

    /// Only while the prices run: then no other question waits.
    fn pass_list_question(&self) -> Result<(), Step> {
        let question = {
            let mut board = self.shared.board();
            if !matches!(board.list, ListQuestion::Asked(_)) {
                return Ok(());
            }
            board.list_asked += 1;
            let request_id = LIST_REQUESTS + board.list_asked;
            match std::mem::replace(&mut board.list, ListQuestion::Coming(Vec::new())) {
                ListQuestion::Asked(kinds) => HostMessageV1::ListSymbols { request_id, kinds },
                _ => return Ok(()),
            }
        };
        Ok(self.send(&question)?)
    }

    /// As the question for the list.
    fn pass_bar_question(&self) -> Result<(), Step> {
        let question = {
            let mut board = self.shared.board();
            let BarQuestion::Asked(asked) = &board.bars else {
                return Ok(());
            };
            let asked = asked.clone();
            board.bars_asked += 1;
            board.bars = BarQuestion::Coming((asked.from_us, asked.to_us), Vec::new());
            HostMessageV1::History {
                request_id: BAR_REQUESTS + board.bars_asked,
                symbol: asked.symbol,
                size: asked.size,
                from_us: asked.from_us,
                to_us: asked.to_us,
            }
        };
        Ok(self.send(&question)?)
    }

    fn is_bars(&self, request_id: u64) -> bool {
        request_id == BAR_REQUESTS + self.shared.board().bars_asked
    }

    fn bars(&self, bars: Vec<BrokerBarV1>, more: bool) {
        let refused = |text: &str| Err(PastProblem::Refused(format!("{} {text}", self.name)));
        let answer = {
            let mut board = self.shared.board();
            // Nobody waits any more.
            let BarQuestion::Coming((from_us, to_us), all) = &mut board.bars else {
                return;
            };
            let after = all.last().map_or(*from_us - 1, |last| last.time_us);
            // Those of one message are in order already.
            let good = bars.first().is_none_or(|first| first.time_us > after)
                && bars.last().is_none_or(|last| last.time_us < *to_us);
            all.extend(bars);
            if !good {
                refused("gave past prices of another time than was asked for.")
            } else if all.len() > MAX_BARS {
                refused("gave too many past prices at a time.")
            } else if more {
                return;
            } else {
                Ok(std::mem::take(all))
            }
        };
        self.shared.answer_bars(answer);
    }

    /// Whether this answers the last question for the list.
    fn is_list(&self, request_id: u64) -> bool {
        request_id == LIST_REQUESTS + self.shared.board().list_asked
    }

    fn listed(&self, symbols: Vec<BrokerListedV1>, more: bool) {
        let answer = {
            let mut board = self.shared.board();
            // Nobody waits any more.
            let ListQuestion::Coming(all) = &mut board.list else {
                return;
            };
            all.extend(symbols);
            if all.len() > MAX_LISTED {
                Err(format!("The list of {} is too long.", self.name))
            } else if more {
                return;
            } else {
                Ok(std::mem::take(all))
            }
        };
        self.shared.answer_list(answer);
    }

    /// What needs no answer: a key to keep, and a word for the user.
    fn quiet(&mut self, message: BrokerMessageV1) {
        match message {
            BrokerMessageV1::SaveSecret { name, value } => {
                self.hidden.hide(&value);
                self.saved.insert(name, value);
                self.keep_login();
            }
            BrokerMessageV1::DeleteSecret { name } => {
                if self.saved.remove(&name).is_some() {
                    self.keep_login();
                }
            }
            BrokerMessageV1::Log { message, .. } => {
                let note = self.hidden.shown(&message);
                self.shared.change(|status| {
                    if status.notes.len() >= MAX_NOTES {
                        status.notes.remove(0);
                    }
                    status.notes.push(note);
                });
            }
            _ => {}
        }
    }

    fn keep_login(&mut self) {
        let not_saved = (self.keep)(&self.saved).err();
        self.shared
            .change(|status| status.login_not_saved = not_saved);
    }

    fn login_ended(&self, problem: Option<String>) -> Step {
        let said = problem.map(|problem| self.hidden.shown(&problem));
        let said = said.filter(|said| !said.is_empty()).unwrap_or_default();
        End::Failed(
            format!(
                "The login of {} has ended. {said} Choose Log in…, then Connect.",
                self.name
            )
            .replace("  ", " "),
        )
        .into()
    }

    fn new_login_asked(&self) -> Step {
        End::Failed(format!(
            "{} asks for a new login. Choose Log in…, then Connect.",
            self.name
        ))
        .into()
    }

    /// Logs in with what the broker kept. A login that is not accepted is
    /// not tried again.
    fn log_in(&mut self, sink: Option<&dyn LiveFeedSinkV1>) -> Result<(), Step> {
        self.send(&HostMessageV1::Login {
            values: BTreeMap::new(),
            saved: self.saved.clone(),
        })?;
        let until = Instant::now() + self.times.answer;
        loop {
            match self.next(Some(until), sink)? {
                BrokerMessageV1::LoginState {
                    logged_in: true, ..
                } => return Ok(()),
                BrokerMessageV1::LoginState { problem, .. } => {
                    return Err(self.login_ended(problem))
                }
                BrokerMessageV1::Failed { message, .. } => {
                    return Err(self.login_ended(Some(message)))
                }
                BrokerMessageV1::Ask { .. } | BrokerMessageV1::OpenBrowser { .. } => {
                    return Err(self.new_login_asked())
                }
                other => self.quiet(other),
            }
        }
    }

    /// Whether the broker has each of these symbols. Only an answer for the
    /// very symbol that was asked for counts.
    fn find(&mut self, request_id: u64, asked: &[BrokerSymbolV1]) -> Result<Vec<bool>, Step> {
        self.send(&HostMessageV1::FindSymbols {
            request_id,
            symbols: asked.to_vec(),
        })?;
        let until = Instant::now() + self.times.answer;
        loop {
            match self.next(Some(until), None)? {
                BrokerMessageV1::Symbols {
                    request_id: answered,
                    symbols,
                } if answered == request_id => {
                    let same = symbols.len() == asked.len()
                        && symbols.iter().zip(asked).all(|(found, asked)| {
                            found.exchange == asked.exchange && found.symbol == asked.symbol
                        });
                    if !same {
                        return Err(End::Failed(format!(
                            "{} answered for other symbols than it was asked for. Nothing was connected.",
                            self.name
                        ))
                        .into());
                    }
                    return Ok(symbols.iter().map(|found| found.known).collect());
                }
                BrokerMessageV1::Failed {
                    request_id: Some(answered),
                    message,
                } if answered == request_id => {
                    return Err(End::Failed(format!(
                        "{} could not look up the symbols: {}",
                        self.name,
                        self.hidden.shown(&message)
                    ))
                    .into())
                }
                BrokerMessageV1::LoginState {
                    logged_in: false,
                    problem,
                    ..
                } => return Err(self.login_ended(problem)),
                other => self.quiet(other),
            }
        }
    }

    /// One try: a program if none runs, the prices, and then every message
    /// until something ends it.
    fn attempt(&mut self, sink: &dyn LiveFeedSinkV1) -> Result<Infallible, Step> {
        self.shared.board().retry_at = None;
        self.shared
            .change(|status| status.phase = BrokerFeedPhase::Connecting);
        if self.wire.is_none() {
            let started =
                (self.start)(&self.shared.stop).map_err(|reason| Broke { reason, gone: true })?;
            self.wire = Some(started);
            self.log_in(Some(sink))?;
        }
        self.start_prices(sink)?;
        loop {
            match self.next(None, Some(sink))? {
                BrokerMessageV1::Prices { prices } => self.prices(sink, prices)?,
                BrokerMessageV1::Alive => self.alive(sink)?,
                BrokerMessageV1::Disconnected { reason } => {
                    let reason = self.hidden.shown(&reason);
                    return Err(Broke {
                        reason: if reason.is_empty() {
                            format!("{} lost its connection.", self.name)
                        } else {
                            reason
                        },
                        gone: false,
                    }
                    .into());
                }
                BrokerMessageV1::Removed { symbol, reason } => self.removed(symbol, &reason),
                BrokerMessageV1::SymbolList {
                    request_id,
                    symbols,
                    more,
                } if self.is_list(request_id) => self.listed(symbols, more),
                BrokerMessageV1::Failed {
                    request_id: Some(request_id),
                    message,
                } if self.is_list(request_id) => {
                    self.shared.answer_list(Err(self.hidden.shown(&message)))
                }
                BrokerMessageV1::Bars {
                    request_id,
                    bars,
                    more,
                } if self.is_bars(request_id) => self.bars(bars, more),
                BrokerMessageV1::Failed {
                    request_id: Some(request_id),
                    message,
                } if self.is_bars(request_id) => self
                    .shared
                    .answer_bars(Err(PastProblem::Refused(self.hidden.shown(&message)))),
                BrokerMessageV1::Skipped { count } => {
                    self.shared.change(|status| {
                        status.prices_left_out = status.prices_left_out.saturating_add(count);
                    });
                }
                BrokerMessageV1::LoginState {
                    logged_in: false,
                    problem,
                    ..
                } => return Err(self.login_ended(problem)),
                BrokerMessageV1::Ask { .. } | BrokerMessageV1::OpenBrowser { .. } => {
                    return Err(self.new_login_asked())
                }
                other => self.quiet(other),
            }
        }
    }

    fn start_prices(&mut self, sink: &dyn LiveFeedSinkV1) -> Result<(), Step> {
        self.send(&HostMessageV1::StartPrices {
            symbols: self.symbols.clone(),
        })?;
        let until = Instant::now() + self.times.answer;
        loop {
            match self.next(Some(until), Some(sink))? {
                BrokerMessageV1::Connected => break,
                BrokerMessageV1::Failed {
                    request_id: None,
                    message,
                } => {
                    return Err(Broke {
                        reason: self.hidden.shown(&message),
                        gone: false,
                    }
                    .into())
                }
                BrokerMessageV1::Disconnected { reason } => {
                    return Err(Broke {
                        reason: self.hidden.shown(&reason),
                        gone: false,
                    }
                    .into())
                }
                BrokerMessageV1::LoginState {
                    logged_in: false,
                    problem,
                    ..
                } => return Err(self.login_ended(problem)),
                BrokerMessageV1::Ask { .. } | BrokerMessageV1::OpenBrowser { .. } => {
                    return Err(self.new_login_asked())
                }
                other => self.quiet(other),
            }
        }
        self.attempts = 0;
        let again = std::mem::replace(&mut self.connected_before, true);
        self.shared.change(|status| {
            status.phase = BrokerFeedPhase::Connected;
            status.problem = None;
            status.reconnects += u64::from(again);
        });
        Ok(())
    }

    fn removed(&mut self, symbol: u32, reason: &str) {
        let named = self.info.symbols.get(symbol as usize);
        let symbol = named.map_or_else(
            || format!("symbol {symbol}"),
            |named| format!("{}:{}", named.exchange, named.symbol),
        );
        let reason = self.hidden.shown(reason);
        self.shared.change(|status| {
            status.removed_count += 1;
            if status.removed.len() < LISTED {
                status.removed.push(BrokerRemoved { symbol, reason });
            }
        });
    }

    /// Connected, and nothing new.
    fn alive(&mut self, sink: &dyn LiveFeedSinkV1) -> Result<(), Step> {
        if let Some(from) = self.gap_from.take() {
            // No price yet. The exchange's clock went on as this one did.
            let passed = self.newest_at.elapsed().as_micros();
            let end = from.saturating_add(i64::try_from(passed).unwrap_or(i64::MAX));
            sink.gap_ended(end).map_err(sunk)?;
        }
        sink.heartbeat().map_err(sunk)
    }

    fn prices(
        &mut self,
        sink: &dyn LiveFeedSinkV1,
        prices: Vec<BrokerPriceV1>,
    ) -> Result<(), Step> {
        let trades = self.trades_of(&prices);
        if trades.is_empty() {
            return self.alive(sink);
        }
        if let Some(from) = self.gap_from.take() {
            let first = trades.iter().map(|trade| trade.time_us).min();
            sink.gap_ended(first.unwrap_or(from).max(from))
                .map_err(sunk)?;
        }
        sink.trades(&trades).map_err(sunk)?;
        let newest = trades.iter().map(|trade| trade.time_us).max();
        self.newest_us = self.newest_us.max(newest);
        self.newest_at = Instant::now();
        Ok(())
    }

    /// Turns snapshots into ticks.
    fn trades_of(&mut self, prices: &[BrokerPriceV1]) -> Vec<LiveTradeV1> {
        let mut trades = Vec::with_capacity(prices.len());
        let (mut refused, mut fell, mut without) = (0u64, 0u64, 0i64);
        let mut outside = 0u64;
        let now_us = (self.clock)();
        let (hours, all) = {
            let board = self.shared.board();
            (Arc::clone(&board.hours), board.all_until_us > now_us)
        };
        for snapshot in prices {
            let place = snapshot.symbol as usize;
            let price = price_from_text(&snapshot.price);
            let (Some(price), true) = (price, place < self.last_price.len()) else {
                refused += 1;
                continue;
            };
            let day = snapshot
                .time_us
                .saturating_add(self.offset_us)
                .div_euclid(DAY_US);
            if day > self.day {
                // The broker counts from zero again.
                self.day = day;
                self.totals.new_day();
            }
            let total = match self.volume {
                BrokerVolumeV1::DayTotal => snapshot.volume,
                BrokerVolumeV1::None => None,
            };
            let seen = if total.is_some() { 1 } else { 2 };
            if self.volume_seen[place] != seen {
                without += i64::from(seen == 2) - i64::from(self.volume_seen[place] == 2);
                self.volume_seen[place] = seen;
            }
            let traded = total.and_then(|total| match self.totals.next(snapshot.symbol, total) {
                RunningTotalStepV1::First => Some(0),
                RunningTotalStepV1::Unchanged => None,
                RunningTotalStepV1::Traded(size) => Some(size),
                RunningTotalStepV1::Fell { .. } => {
                    fell += 1;
                    Some(0)
                }
            });
            let size = match traded {
                Some(size) => size,
                // Nothing traded, or no volume is known: a tick only when
                // the price moved.
                None if self.last_price[place] != price => 0,
                None => continue,
            };
            let counts = hours
                .get(&self.info.symbols[place].exchange)
                .is_none_or(|hours| {
                    if all {
                        is_today(snapshot.time_us, now_us, hours.utc_offset_minutes)
                    } else {
                        hours.count(snapshot.time_us, now_us)
                    }
                });
            if !counts {
                // Its volume is in the total already, so no later price gets it.
                let last = std::mem::replace(&mut self.last_outside[place], price);
                outside += u64::from(size > 0 || last != price);
                continue;
            }
            self.last_price[place] = price;
            trades.push(LiveTradeV1 {
                symbol_index: snapshot.symbol,
                time_us: snapshot.time_us,
                price,
                size,
                side: LiveSideV1::Unknown,
                sequence: None,
            });
        }
        if refused + fell + outside != 0 || without != 0 {
            self.shared.change(|status| {
                status.prices_refused += refused;
                status.volume_fell += fell;
                status.prices_outside_hours += outside;
                status.symbols_without_volume =
                    status.symbols_without_volume.saturating_add_signed(without);
            });
        }
        trades
    }

    /// Records the gap, and waits for the next try. An error ends the feed.
    fn broke(&mut self, sink: &dyn LiveFeedSinkV1, broke: Broke) -> Result<(), End> {
        let unstep = |step: Step| match step {
            Step::End(end) => end,
            Step::Broke(broke) => End::Failed(broke.reason),
        };
        if broke.gone {
            if let Some(wire) = self.wire.take() {
                wire.stop();
            }
        }
        self.shared.answer_list(Err(format!(
            "{} lost its connection meanwhile. Try again soon.",
            self.name
        )));
        self.shared.answer_bars(Err(PastProblem::NotNow(format!(
            "{} lost its connection meanwhile.",
            self.name
        ))));
        if let (None, Some(newest)) = (self.gap_from, self.newest_us) {
            sink.gap_started(newest)
                .map_err(|error| unstep(sunk(error)))?;
            self.gap_from = Some(newest);
            // What trades during the gap is not known, as before the start.
            self.totals.new_day();
            self.last_price.fill(0);
        }
        let now = Instant::now();
        self.failures.push_back(now);
        while self
            .failures
            .front()
            .is_some_and(|first| now.duration_since(*first) > self.times.within)
        {
            self.failures.pop_front();
        }
        let reason = if broke.reason.is_empty() {
            format!("{} lost its connection.", self.name)
        } else {
            broke.reason
        };
        self.shared.change(|status| status.failures += 1);
        if self.failures.len() >= self.times.failures {
            return Err(End::Failed(format!(
                "{} failed {} times within {} minutes, so the app stopped trying. The last problem: {reason} Choose Connect to try again.",
                self.name,
                self.failures.len(),
                self.times.within.as_secs().div_ceil(60)
            )));
        }
        let delay = self.times.retry[self.attempts.min(self.times.retry.len() - 1)];
        self.attempts += 1;
        let until = now + delay;
        {
            let mut board = self.shared.board();
            board.retry_at = Some(until);
            board.status.phase = BrokerFeedPhase::Waiting;
            board.status.problem = Some(reason);
        }
        loop {
            if self.stop_asked(Some(sink)) {
                return Err(End::Stopped);
            }
            let left = until.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Ok(());
            }
            let Some(wire) = self.wire.as_ref() else {
                std::thread::sleep(left.min(LOOK_AGAIN));
                continue;
            };
            // A program that still runs is listened to, so that it never
            // waits and a new key is kept.
            match wire.next_event(left.min(LOOK_AGAIN)) {
                Some(BrokerEvent::Message(BrokerMessageV1::LoginState {
                    logged_in: false,
                    problem,
                    ..
                })) => return Err(unstep(self.login_ended(problem))),
                Some(BrokerEvent::Message(
                    BrokerMessageV1::Ask { .. } | BrokerMessageV1::OpenBrowser { .. },
                )) => return Err(unstep(self.new_login_asked())),
                Some(BrokerEvent::Message(message)) => self.quiet(message),
                Some(BrokerEvent::Ended(_)) => {
                    if let Some(wire) = self.wire.take() {
                        wire.stop();
                    }
                }
                Some(BrokerEvent::Fault(_)) | None => {}
            }
        }
    }
}

impl LiveFeedV1 for BrokerFeed {
    fn info(&self) -> &LiveFeedInfoV1 {
        &self.info
    }

    fn run(&mut self, sink: &dyn LiveFeedSinkV1) -> PluginResult<()> {
        if let Some(newest) = self.newest_us {
            sink.gap_started(newest)?;
            self.gap_from = Some(newest);
        }
        let end = loop {
            let step = match self.attempt(sink) {
                Ok(never) => match never {},
                Err(step) => step,
            };
            match step {
                Step::End(end) => break end,
                Step::Broke(broke) => {
                    if let Err(end) = self.broke(sink, broke) {
                        break end;
                    }
                }
            }
        };
        if let Some(wire) = self.wire.take() {
            wire.stop();
        }
        match end {
            End::Stopped => {
                self.shared.end(None);
                Err(PluginError::new(
                    LIVE_FEED_STOPPED,
                    "The live feed was stopped.",
                ))
            }
            End::Failed(problem) => {
                self.shared.end(Some(problem.clone()));
                Err(PluginError::new("BROKER_FEED_ENDED", problem))
            }
        }
    }
}

impl Drop for BrokerFeed {
    fn drop(&mut self) {
        if let Some(wire) = self.wire.take() {
            wire.stop();
        }
        self.shared.end(None);
    }
}
