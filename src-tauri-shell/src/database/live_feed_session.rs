// A running live feed (scanner roadmap, phase 9).
//
// Record: docs/changes/2026-12-22_IST_SCN_PHASE9_LIVE_TICK_LOG.md.
//
// One feed runs at a time, on four threads:
//
// 1. The feed itself sends trades. They go into a queue of fixed size. When
//    the queue is full the feed waits; no trade is ever dropped.
// 2. The log writer takes them from the queue and appends them to the live
//    tick log at once, and has the disk keep them once a second.
// 3. The joiner joins the log with the tick store from time to time. It takes
//    the price-store operation lock only for that. When an import or a
//    download holds the lock, the join waits and the log goes on growing.
// 4. The reporter tells the screen how the feed stands, at most four times a
//    second. An update the screen misses is no loss: each says everything.
//
// Nothing here starts on its own. A feed starts when the user starts it.

use std::collections::{BTreeMap, HashMap, VecDeque};
use std::panic::AssertUnwindSafe;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{
    sync_channel, Receiver, RecvTimeoutError, SyncSender, TryRecvError, TrySendError,
};
use std::sync::{Condvar, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use eod_plugin_sdk::live_feed::{
    LiveFeedInfoV1, LiveFeedKindV1, LiveFeedSinkV1, LiveFeedV1, LiveSequenceScopeV1, LiveTradeV1,
    LIVE_FEED_STOPPED, LIVE_MAX_TRADES_PER_CALL,
};
use eod_plugin_sdk::v1::{PluginError, PluginResult};
use rusqlite::Connection;
use serde::Serialize;

use super::intraday_bar_store::find_other_size_scale;
use super::intraday_store::{ensure_partition_state_table, tick_day_number, tick_partition_names};
use super::intraday_tick_csv::{
    decimal_scale, normalize_name, validate_exchange, validate_symbol, TICK_CSV_PRICE_SCALE,
};
use super::live_tick_join::{join_live_log, retire_live_log};
use super::live_tick_log::{
    live_log_directory, live_log_files, GapEvent, LiveLogLock, LiveLogWriter,
};
use super::live_ticks_recent::{LivePlace, LiveTicks, RecentTicks};
use super::price_store_operation_lock::PRICE_STORE_OPERATION_BUSY_REASON;

/// The version of the live feed requests and of the status.
pub const LIVE_FEED_VERSION: u32 = 1;

/// The status names this many symbols; the rest are counted.
const LISTED_SYMBOLS: usize = 20;
/// A feed is stale after this many missed signs of life, but not sooner than
/// `STALE_AT_LEAST`.
const STALE_HEARTBEATS: u32 = 3;
const STALE_AT_LEAST: Duration = Duration::from_secs(5);
/// A live trade that arrives this long after it happened is delayed.
const DELAYED_AFTER_US: i64 = 5_000_000;
/// How many separate runs of sequence numbers are remembered.
const SEQUENCE_RUNS: usize = 65_536;

/// The limits a running feed works within.
#[derive(Clone, Debug)]
pub struct LiveFeedLimits {
    /// Calls of the feed that may wait in the queue.
    pub queued_calls: usize,
    /// How often the disk is made to keep what was written.
    pub sync_every: Duration,
    /// How often the log joins the tick store, at the soonest.
    pub join_every: Duration,
    /// After a join, this many times its length passes before the next.
    pub join_rest: u32,
    /// How soon a join that found the price store busy is tried again.
    pub busy_retry: Duration,
    /// How long a feed that ended waits for a busy price store.
    pub last_join_wait: Duration,
    /// A log file longer than this is followed by a new one.
    pub log_file_bytes: u64,
    /// How often the screen hears from the feed, at the soonest.
    pub report_every: Duration,
}

impl Default for LiveFeedLimits {
    fn default() -> Self {
        Self {
            queued_calls: 256,
            sync_every: Duration::from_secs(1),
            join_every: Duration::from_secs(60),
            join_rest: 10,
            busy_retry: Duration::from_secs(2),
            last_join_wait: Duration::from_secs(30),
            log_file_bytes: 256 * 1024 * 1024,
            report_every: Duration::from_millis(250),
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum LiveFeedState {
    Connected,
    /// Trades arrive late, or faster than they can be written.
    Delayed,
    /// The feed gives no sign of life, or lost its connection.
    Stale,
    Replaying,
    #[default]
    Stopped,
}

/// How a feed stands, as the screen shows it.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveFeedStatus {
    pub version: u32,
    pub state: LiveFeedState,
    pub feed_name: Option<String>,
    pub symbol_count: u64,
    /// The first symbols, as `EXCHANGE:SYMBOL`.
    pub symbols: Vec<String>,
    pub last_trade_time_us: Option<i64>,
    pub trades_received: u64,
    /// Trades in the live log. They survive a kill of the app.
    pub trades_logged: u64,
    /// Trades of the log that are in the day files.
    pub trades_joined: u64,
    /// Trades of those that the day files did not have yet.
    pub trades_stored: u64,
    /// Trades found in the log of an earlier feed that the app was closed or
    /// killed on, joined now.
    pub trades_recovered: u64,
    /// Trades a feed sent twice, by their sequence number.
    pub trades_repeated: u64,
    /// Trades that came after a newer trade of the same symbol.
    pub trades_late: u64,
    /// Trades that cannot be stored, such as one with a price of zero.
    pub trades_refused: u64,
    pub first_refusal: Option<String>,
    pub gaps: u64,
    pub open_gaps: u64,
    /// How far a replay has come.
    pub progress_done: u64,
    pub progress_total: u64,
    /// How often the day files were changed. Charts read again when it rises.
    pub saves: u64,
    /// Why the last join did not happen. The trades are safe in the log.
    pub save_note: Option<String>,
    /// How the feed ended, or what stopped it.
    pub end_note: Option<String>,
    pub failed: bool,
}

/// What only the session itself needs to know to work out its state.
#[derive(Default)]
struct Signs {
    last_life: Option<Instant>,
    last_slowed: Option<Instant>,
    last_delay_us: i64,
    kind: Option<LiveFeedKindV1>,
    heartbeat: Duration,
    time_precision_us: i64,
    running: bool,
    /// Every symbol of the feed, as `(exchange, symbol)`.
    symbols: Vec<(String, String)>,
    /// The time and price of the last trade of each symbol. Zero for none.
    last_prices: Vec<(i64, i64)>,
    size_scale: u32,
    database_folder: PathBuf,
}

#[derive(Default)]
struct Board {
    status: LiveFeedStatus,
    signs: Signs,
}

/// One log file and how far it was joined.
struct LogPart {
    path: PathBuf,
    length: u64,
    joined: u64,
    /// Nothing more is written to it.
    closed: bool,
    /// An earlier feed wrote it.
    earlier: bool,
}

#[derive(Default)]
struct Parts {
    files: VecDeque<LogPart>,
    writer_done: bool,
}

/// A feed that runs or ran: it can be asked how it stands and told to stop.
#[derive(Default)]
pub struct LiveFeedSession {
    stop: AtomicBool,
    board: Mutex<Board>,
    parts: Mutex<Parts>,
    parts_changed: Condvar,
    /// The newest ticks, for charts that move with each price.
    recent: Mutex<RecentTicks>,
}

fn locked<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    // Both guarded values are only counters and paths, whole after any panic.
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

fn now_us() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|elapsed| i64::try_from(elapsed.as_micros()).ok())
        .unwrap_or(0)
}

fn stopped() -> PluginError {
    PluginError::new(LIVE_FEED_STOPPED, "The live feed was stopped.")
}

impl LiveFeedSession {
    pub fn new() -> Self {
        Self::default()
    }

    /// Asks the feed to stop. What it sent is still logged and joined.
    pub fn stop(&self) {
        self.stop.store(true, Ordering::SeqCst);
    }

    pub fn is_running(&self) -> bool {
        locked(&self.board).signs.running
    }

    /// Marks the session as running before its threads exist, so that a
    /// second start is refused from the first moment on.
    pub fn begin(&self) {
        locked(&self.board).signs.running = true;
    }

    /// Notes that the feed could not be started.
    pub fn fail(&self, error: String) {
        let mut board = locked(&self.board);
        board.signs.running = false;
        board.status.failed = true;
        board.status.end_note = Some(error);
    }

    /// Every symbol of the feed under its stored names, as `(exchange, symbol)`.
    /// Empty until the feed has started.
    pub fn symbols(&self) -> Vec<(String, String)> {
        locked(&self.board).signs.symbols.clone()
    }

    /// The last price of each symbol that had one: its names, the time and the
    /// price in the store's scale.
    pub fn last_prices(&self) -> Vec<((String, String), i64, i64)> {
        let board = locked(&self.board);
        let signs = &board.signs;
        let prices = signs.symbols.iter().zip(&signs.last_prices);
        prices
            .filter(|(_, (time_us, _))| *time_us > 0)
            .map(|(symbol, (time_us, price))| (symbol.clone(), *time_us, *price))
            .collect()
    }

    /// The place of a symbol in the feed.
    pub fn symbol_index(&self, exchange: &str, symbol: &str) -> Option<u32> {
        let board = locked(&self.board);
        let is_it = |one: &(String, String)| one.0 == exchange && one.1 == symbol;
        let place = board.signs.symbols.iter().position(is_it)?;
        u32::try_from(place).ok()
    }

    pub(super) fn recent<T>(&self, look: impl FnOnce(&RecentTicks) -> T) -> T {
        look(&locked(&self.recent))
    }

    /// The newest ticks of a symbol, and the place that they reach to. The day
    /// files are read after them: see `live_ticks_recent.rs`.
    pub(super) fn live_ticks(&self, index: u32) -> (LivePlace, Option<LiveTicks>) {
        let size_scale = locked(&self.board).signs.size_scale;
        self.recent(|recent| {
            let ticks = recent.of(index, TICK_CSV_PRICE_SCALE, size_scale);
            (recent.place(index), ticks)
        })
    }

    /// Past prices of a symbol were stored into this database. Its live charts read
    /// the files again: a brick has a number that counts the bricks before it.
    pub(super) fn past_prices_stored(&self, folder: &Path, exchange: &str, symbol: &str) {
        if !self.saves_into(folder) {
            return;
        }
        if let Some(index) = self.symbol_index(exchange, symbol) {
            locked(&self.recent).past_stored(index);
        }
    }

    /// The database the feed saves into, from its start on.
    pub fn database_folder(&self) -> Option<PathBuf> {
        let board = locked(&self.board);
        let folder = &board.signs.database_folder;
        (!folder.as_os_str().is_empty()).then(|| folder.clone())
    }

    /// Whether the feed has started and saves into this database.
    pub fn saves_into(&self, database_folder: &Path) -> bool {
        locked(&self.board).signs.database_folder == database_folder
    }

    pub fn status(&self) -> LiveFeedStatus {
        let board = locked(&self.board);
        let mut status = board.status.clone();
        status.version = LIVE_FEED_VERSION;
        status.state = state_of(&board);
        status
    }

    fn count(&self, change: impl FnOnce(&mut LiveFeedStatus)) {
        change(&mut locked(&self.board).status);
    }
}

fn state_of(board: &Board) -> LiveFeedState {
    let signs = &board.signs;
    let (true, Some(kind)) = (signs.running, signs.kind) else {
        return LiveFeedState::Stopped;
    };
    let quiet_for = signs
        .last_life
        .map_or(Duration::ZERO, |life| life.elapsed());
    if board.status.open_gaps > 0
        || quiet_for
            > signs
                .heartbeat
                .saturating_mul(STALE_HEARTBEATS)
                .max(STALE_AT_LEAST)
    {
        return LiveFeedState::Stale;
    }
    if kind == LiveFeedKindV1::Replay {
        return LiveFeedState::Replaying;
    }
    let slowed = signs
        .last_slowed
        .is_some_and(|slowed| slowed.elapsed() < Duration::from_secs(2));
    if slowed || signs.last_delay_us > DELAYED_AFTER_US + signs.time_precision_us {
        LiveFeedState::Delayed
    } else {
        LiveFeedState::Connected
    }
}

/// What the feed's thread hands to the log writer.
enum Message {
    Trades(Vec<LiveTradeV1>),
    NewDelivery,
    Gap(GapEvent),
}

/// Core's end of the contract. It lives on the feed's thread.
struct Sink<'a> {
    session: &'a LiveFeedSession,
    symbol_count: usize,
    queue: SyncSender<Message>,
}

impl Sink<'_> {
    fn send(&self, message: Message) -> PluginResult<()> {
        if self.session.stop.load(Ordering::SeqCst) {
            return Err(stopped());
        }
        let message = match self.queue.try_send(message) {
            Ok(()) => return Ok(()),
            Err(TrySendError::Full(message)) => message,
            // The writer gave up; it has already said why.
            Err(TrySendError::Disconnected(_)) => return Err(stopped()),
        };
        locked(&self.session.board).signs.last_slowed = Some(Instant::now());
        self.queue.send(message).map_err(|_| stopped())?;
        // The wait was on Core's side and is no silence of the feed.
        self.alive();
        Ok(())
    }

    fn alive(&self) {
        locked(&self.session.board).signs.last_life = Some(Instant::now());
    }

    fn refusal(&self, trade: &LiveTradeV1) -> Option<String> {
        if trade.symbol_index as usize >= self.symbol_count {
            return Some(format!(
                "The feed sent a trade for symbol {}, and it has only {}.",
                trade.symbol_index, self.symbol_count
            ));
        }
        if trade.price <= 0 {
            return Some("The feed sent a trade whose price is zero or negative.".to_string());
        }
        if trade.time_us <= 0 || tick_partition_names(tick_day_number(trade.time_us)).is_err() {
            return Some(format!(
                "The feed sent a trade with the time {}, which is no date.",
                trade.time_us
            ));
        }
        None
    }
}

impl LiveFeedSinkV1 for Sink<'_> {
    fn trades(&self, trades: &[LiveTradeV1]) -> PluginResult<()> {
        if trades.len() > LIVE_MAX_TRADES_PER_CALL {
            return Err(PluginError::invalid_input(format!(
                "A live feed sends at most {LIVE_MAX_TRADES_PER_CALL} trades at a time."
            )));
        }
        let mut good = Vec::with_capacity(trades.len());
        let mut refused = 0;
        let mut first_refusal = None;
        for trade in trades {
            match self.refusal(trade) {
                None => good.push(*trade),
                Some(reason) => {
                    refused += 1;
                    first_refusal.get_or_insert(reason);
                }
            }
        }
        let arrived_us = now_us();
        let newest_us = good.iter().map(|trade| trade.time_us).max();
        let mut last: Vec<(usize, i64, i64)> = Vec::with_capacity(good.len());
        for trade in &good {
            last.push((trade.symbol_index as usize, trade.time_us, trade.price));
        }
        if !good.is_empty() {
            self.send(Message::Trades(good))?;
        }
        let mut board = locked(&self.session.board);
        board.signs.last_life = Some(Instant::now());
        if let Some(newest_us) = newest_us {
            board.signs.last_delay_us = arrived_us - newest_us;
        }
        for (place, time_us, price) in last {
            if let Some(known) = board.signs.last_prices.get_mut(place) {
                *known = (time_us, price);
            }
        }
        board.status.trades_received += trades.len() as u64;
        board.status.trades_refused += refused;
        if board.status.first_refusal.is_none() {
            board.status.first_refusal = first_refusal;
        }
        Ok(())
    }

    fn heartbeat(&self) -> PluginResult<()> {
        if self.stop_requested() {
            return Err(stopped());
        }
        self.alive();
        Ok(())
    }

    fn delivery_started(&self) -> PluginResult<()> {
        self.send(Message::NewDelivery)
    }

    fn gap_started(&self, start_us: i64) -> PluginResult<()> {
        self.send(Message::Gap(GapEvent::Started { start_us }))?;
        self.session.count(|status| {
            status.gaps += 1;
            status.open_gaps = 1;
        });
        Ok(())
    }

    fn gap_ended(&self, end_us: i64) -> PluginResult<()> {
        self.send(Message::Gap(GapEvent::Ended { end_us }))?;
        self.send(Message::NewDelivery)?;
        self.session.count(|status| status.open_gaps = 0);
        self.alive();
        Ok(())
    }

    fn gap_filled(&self, start_us: i64, end_us: i64) -> PluginResult<()> {
        self.send(Message::Gap(GapEvent::Filled { start_us, end_us }))
    }

    fn progress(&self, done: u64, total: u64) {
        self.session.count(|status| {
            status.progress_done = done;
            status.progress_total = total;
        });
    }

    fn stop_requested(&self) -> bool {
        self.session.stop.load(Ordering::SeqCst)
    }
}

/// The sequence numbers seen so far, as runs without a hole.
#[derive(Default)]
struct SeenNumbers {
    /// First number of each run to its last.
    runs: BTreeMap<u64, u64>,
}

impl SeenNumbers {
    /// Takes a number. False when it was there already.
    fn insert(&mut self, number: u64) -> bool {
        let before = self
            .runs
            .range(..=number)
            .next_back()
            .map(|(&first, &last)| (first, last));
        if before.is_some_and(|(_, last)| number <= last) {
            return false;
        }
        let mut first = number;
        let mut last = number;
        if let Some((run, run_last)) = before {
            if run_last + 1 == number {
                first = run;
            }
        }
        if let Some(next) = number.checked_add(1) {
            if let Some(next_last) = self.runs.remove(&next) {
                last = next_last;
            }
        }
        self.runs.insert(first, last);
        // The oldest run is forgotten first. A trade of it that is repeated
        // much later is then taken for a new one, which loses nothing.
        if self.runs.len() > SEQUENCE_RUNS {
            self.runs.pop_first();
        }
        true
    }
}

/// The log writer's thread.
struct Writer<'a> {
    session: &'a LiveFeedSession,
    limits: &'a LiveFeedLimits,
    directory: PathBuf,
    feed: LiveFeedInfoV1,
    started_us: i64,
    part: u32,
    log: LiveLogWriter,
    /// Whether the log file holds a trade of its own.
    used: bool,
    seen: HashMap<u32, SeenNumbers>,
    newest_us: HashMap<u32, i64>,
}

impl Writer<'_> {
    fn run(&mut self, queue: &Receiver<Message>) -> Result<(), String> {
        let mut unsynced_since: Option<Instant> = None;
        let mut held: Option<Message> = None;
        loop {
            let message = match held.take() {
                Some(message) => message,
                None => {
                    let wait = unsynced_since.map_or(self.limits.sync_every, |since| {
                        self.limits.sync_every.saturating_sub(since.elapsed())
                    });
                    match queue.recv_timeout(wait) {
                        Ok(message) => message,
                        Err(RecvTimeoutError::Timeout) => {
                            self.log.sync()?;
                            unsynced_since = None;
                            continue;
                        }
                        Err(RecvTimeoutError::Disconnected) => break,
                    }
                }
            };
            match message {
                Message::Trades(mut trades) => {
                    // Small calls that wait together are written together.
                    while trades.len() < LIVE_MAX_TRADES_PER_CALL {
                        match queue.try_recv() {
                            Ok(Message::Trades(more)) => trades.extend(more),
                            Ok(other) => {
                                held = Some(other);
                                break;
                            }
                            Err(TryRecvError::Empty | TryRecvError::Disconnected) => break,
                        }
                    }
                    self.trades(trades)?;
                }
                Message::Gap(event) => {
                    self.log.gap(event)?;
                    self.tell_length(false);
                }
                Message::NewDelivery => {
                    // With sequence numbers a repeat was already left out, so
                    // every trade that is left is one of its own.
                    if self.used && self.feed.sequence == LiveSequenceScopeV1::None {
                        self.next_file(&[])?;
                    }
                }
            }
            if self.log.length() > self.limits.log_file_bytes {
                let carried = self.log.carry_over();
                self.next_file(&carried)?;
            }
            if self.log.is_synced() {
                unsynced_since = None;
            } else if unsynced_since.get_or_insert_with(Instant::now).elapsed()
                >= self.limits.sync_every
            {
                self.log.sync()?;
                unsynced_since = None;
            }
        }
        self.log.end()?;
        self.log.sync()
    }

    fn trades(&mut self, mut trades: Vec<LiveTradeV1>) -> Result<(), String> {
        let sent = trades.len();
        let scope = self.feed.sequence;
        let seen = &mut self.seen;
        trades.retain(|trade| {
            let counted_with = match scope {
                LiveSequenceScopeV1::None => return true,
                LiveSequenceScopeV1::PerSymbol => trade.symbol_index,
                LiveSequenceScopeV1::PerFeed => 0,
            };
            trade
                .sequence
                .is_none_or(|number| seen.entry(counted_with).or_default().insert(number))
        });
        self.log.trades(now_us(), &trades)?;
        locked(&self.session.recent).add(&trades);
        self.used |= !trades.is_empty();
        let mut late = 0;
        let mut newest = None;
        for trade in &trades {
            let before = self
                .newest_us
                .entry(trade.symbol_index)
                .or_insert(trade.time_us);
            if trade.time_us < *before {
                late += 1;
            }
            *before = trade.time_us.max(*before);
            newest = newest.max(Some(*before));
        }
        self.tell_length(false);
        self.session.count(|status| {
            status.trades_logged += trades.len() as u64;
            status.trades_repeated += (sent - trades.len()) as u64;
            status.trades_late += late;
            status.last_trade_time_us = status.last_trade_time_us.max(newest);
        });
        Ok(())
    }

    /// Closes the log file and starts the next one.
    fn next_file(&mut self, carried: &[LiveTradeV1]) -> Result<(), String> {
        self.log.sync()?;
        self.part += 1;
        let next = LiveLogWriter::create(
            &self.directory,
            self.started_us,
            self.part,
            &self.feed,
            carried,
        )?;
        self.tell_length(true);
        self.log = next;
        self.used = false;
        self.add_part();
        Ok(())
    }

    fn add_part(&self) {
        locked(&self.session.parts).files.push_back(LogPart {
            path: self.log.path().to_path_buf(),
            length: self.log.length(),
            joined: 0,
            closed: false,
            earlier: false,
        });
    }

    /// Tells the joiner how far the log may be read.
    fn tell_length(&self, closed: bool) {
        let mut parts = locked(&self.session.parts);
        if let Some(part) = parts.files.back_mut() {
            part.length = self.log.length();
            part.closed = closed;
        }
        drop(parts);
        if closed {
            self.session.parts_changed.notify_all();
        }
    }
}

/// How a pass over the log files ended.
enum JoinPass {
    Done,
    /// The price store is held by an import or a download.
    Busy,
    Failed,
}

/// The joiner's thread.
struct Joiner<'a> {
    session: &'a LiveFeedSession,
    limits: &'a LiveFeedLimits,
    database_folder: &'a Path,
    connection: Connection,
}

impl Joiner<'_> {
    fn run(&self) {
        let mut next_join = Instant::now() + self.limits.join_every;
        loop {
            let mut parts = locked(&self.session.parts);
            while !parts.writer_done {
                let wait = next_join.saturating_duration_since(Instant::now());
                if wait.is_zero() {
                    break;
                }
                parts = self
                    .session
                    .parts_changed
                    .wait_timeout(parts, wait)
                    .unwrap_or_else(PoisonError::into_inner)
                    .0;
            }
            let last = parts.writer_done;
            drop(parts);
            if last {
                break;
            }
            let started = Instant::now();
            next_join = match self.join_all() {
                JoinPass::Busy => Instant::now() + self.limits.busy_retry,
                JoinPass::Done | JoinPass::Failed => {
                    let rest = started.elapsed() * self.limits.join_rest;
                    Instant::now() + rest.max(self.limits.join_every)
                }
            };
        }
        let give_up = Instant::now() + self.limits.last_join_wait;
        while matches!(self.join_all(), JoinPass::Busy) && Instant::now() < give_up {
            std::thread::sleep(self.limits.busy_retry);
        }
    }

    /// Joins every log file as far as it is written, oldest first and each one
    /// once. A file that cannot be joined keeps no other from being joined.
    ///
    /// What arrives meanwhile is for the next time. A live feed never pauses,
    /// so to wait for the end of the file here would join without a stop, and
    /// the rest after it would be as many times longer.
    fn join_all(&self) -> JoinPass {
        locked(&self.session.recent).save_begins();
        let pass = self.join_files();
        locked(&self.session.recent).save_ended(matches!(pass, JoinPass::Done));
        pass
    }

    fn join_files(&self) -> JoinPass {
        let paths: Vec<PathBuf> = locked(&self.session.parts)
            .files
            .iter()
            .map(|part| part.path.clone())
            .collect();
        let mut pass = JoinPass::Done;
        for path in paths {
            let (joined, length, closed, earlier) = {
                let parts = locked(&self.session.parts);
                let writer_done = parts.writer_done;
                let waiting = parts.files.iter().find(|part| {
                    part.path == path && (part.joined < part.length || part.closed || writer_done)
                });
                let Some(part) = waiting else {
                    continue;
                };
                (
                    part.joined,
                    part.length,
                    part.closed || writer_done,
                    part.earlier,
                )
            };
            let result = join_live_log(
                self.database_folder,
                &self.connection,
                &path,
                joined,
                Some(length),
                closed,
            )
            .and_then(|report| {
                if closed || report.damaged {
                    retire_live_log(&path, report.damaged)?;
                }
                Ok(report)
            });
            match result {
                Ok(report) => {
                    let mut parts = locked(&self.session.parts);
                    if closed || report.damaged {
                        parts.files.retain(|part| part.path != path);
                    } else if let Some(part) = parts.files.iter_mut().find(|part| part.path == path)
                    {
                        part.joined = length;
                    }
                    drop(parts);
                    self.session.count(|status| {
                        if earlier {
                            status.trades_recovered += report.trades_read;
                        } else {
                            status.trades_joined += report.trades_read;
                        }
                        status.trades_stored += report.trades_stored;
                        status.saves += u64::from(report.day_files_written > 0);
                        status.save_note = report.damaged.then(|| {
                            "A live log was damaged. Its ticks up to the damage are saved, and the file is kept."
                                .to_string()
                        });
                    });
                }
                Err(error) => {
                    let busy = error.starts_with(PRICE_STORE_OPERATION_BUSY_REASON);
                    self.session.count(|status| {
                        status.save_note = Some(if busy {
                            "Waiting for another import or download to finish. The ticks are safe in the live log."
                                .to_string()
                        } else {
                            error
                        });
                    });
                    if busy {
                        return JoinPass::Busy;
                    }
                    pass = JoinPass::Failed;
                }
            }
        }
        pass
    }
}

/// Checks what a feed states against the database, and brings its names into
/// the form they are stored in.
fn checked_feed(
    connection: &Connection,
    mut feed: LiveFeedInfoV1,
) -> Result<LiveFeedInfoV1, String> {
    feed.validate().map_err(|error| error.message)?;
    let size_scale = decimal_scale(feed.size_decimals)?;
    ensure_partition_state_table(connection)?;
    let mut names = std::collections::HashSet::new();
    for named in &mut feed.symbols {
        named.exchange = normalize_name(&named.exchange);
        named.symbol = normalize_name(&named.symbol);
        validate_exchange(&named.exchange)?;
        validate_symbol(&named.symbol)?;
        if !names.insert((named.exchange.clone(), named.symbol.clone())) {
            return Err(format!(
                "The feed names {} on {} twice.",
                named.symbol, named.exchange
            ));
        }
        if find_other_size_scale(connection, &named.exchange, &named.symbol, size_scale)?.is_some()
        {
            return Err(format!(
                "{} on {} is already stored with other size decimals than this feed has.",
                named.symbol, named.exchange
            ));
        }
    }
    Ok(feed)
}

/// Runs a feed until it ends or is stopped, and joins what it sent with the
/// tick store. Logs that an earlier run left behind are joined first.
///
/// - `connection` is a connection of its own; the database's price files are
///   in `database_folder`.
/// - `report` is called with the status, at most once every `report_every`,
///   and once more at the end.
/// - An error means that the feed could not be started or that trades could
///   not be written. What was logged stays in the log until it is joined.
pub fn run_live_feed(
    database_folder: &Path,
    connection: Connection,
    feed: &mut dyn LiveFeedV1,
    session: &LiveFeedSession,
    limits: &LiveFeedLimits,
    report: &(dyn Fn(&LiveFeedStatus) + Sync),
) -> Result<(), String> {
    // A panic must not leave the session running for ever: no other feed could
    // be started then.
    let result = std::panic::catch_unwind(AssertUnwindSafe(|| {
        run_checked(database_folder, connection, feed, session, limits, report)
    }))
    .unwrap_or_else(|_| Err("The feed stopped unexpectedly.".to_string()));
    if let Err(error) = &result {
        session.fail(error.clone());
    } else {
        locked(&session.board).signs.running = false;
    }
    report(&session.status());
    result
}

fn run_checked(
    database_folder: &Path,
    connection: Connection,
    feed: &mut dyn LiveFeedV1,
    session: &LiveFeedSession,
    limits: &LiveFeedLimits,
    report: &(dyn Fn(&LiveFeedStatus) + Sync),
) -> Result<(), String> {
    session.begin();
    let info = checked_feed(&connection, feed.info().clone())?;
    let _lock = LiveLogLock::acquire(database_folder)?;
    let directory = live_log_directory(database_folder)?;
    for path in live_log_files(database_folder)? {
        let length = std::fs::metadata(&path)
            .map_err(|error| format!("Cannot read {}: {error}", path.display()))?
            .len();
        locked(&session.parts).files.push_back(LogPart {
            path,
            length,
            joined: 0,
            closed: true,
            earlier: true,
        });
    }
    let started_us = now_us();
    let log = LiveLogWriter::create(&directory, started_us, 0, &info, &[])?;
    {
        let mut board = locked(&session.board);
        board.signs = Signs {
            last_life: Some(Instant::now()),
            kind: Some(info.kind),
            heartbeat: Duration::from_millis(info.heartbeat_ms),
            time_precision_us: i64::from(info.time_precision_us),
            running: true,
            symbols: info
                .symbols
                .iter()
                .map(|named| (named.exchange.clone(), named.symbol.clone()))
                .collect(),
            last_prices: vec![(0, 0); info.symbols.len()],
            size_scale: decimal_scale(info.size_decimals)?,
            database_folder: database_folder.to_path_buf(),
            ..Signs::default()
        };
        board.status.feed_name = Some(info.name.clone());
        board.status.symbol_count = info.symbols.len() as u64;
        board.status.symbols = info
            .symbols
            .iter()
            .take(LISTED_SYMBOLS)
            .map(|named| format!("{}:{}", named.exchange, named.symbol))
            .collect();
    }
    let symbol_count = info.symbols.len();
    let mut writer = Writer {
        session,
        limits,
        directory,
        feed: info,
        started_us,
        part: 0,
        log,
        used: false,
        seen: HashMap::new(),
        newest_us: HashMap::new(),
    };
    writer.add_part();
    let joiner = Joiner {
        session,
        limits,
        database_folder,
        connection,
    };
    let (queue, messages) = sync_channel(limits.queued_calls.max(1));
    let reporting = AtomicBool::new(true);

    let (fed, written) = std::thread::scope(|scope| {
        let writing = scope.spawn(move || {
            let written = std::panic::catch_unwind(AssertUnwindSafe(|| writer.run(&messages)))
                .unwrap_or_else(|_| Err("The live log writer stopped unexpectedly.".to_string()));
            // With the receiver gone, a feed that still sends is told to stop.
            drop(messages);
            let mut parts = locked(&session.parts);
            if let Some(part) = parts.files.back_mut() {
                part.length = writer.log.length();
            }
            parts.writer_done = true;
            drop(parts);
            session.parts_changed.notify_all();
            written
        });
        let joining = scope.spawn(move || joiner.run());
        let reporter = scope.spawn(|| {
            let mut told = None;
            while reporting.load(Ordering::SeqCst) {
                let status = session.status();
                if told.as_ref() != Some(&status) {
                    report(&status);
                    told = Some(status);
                }
                std::thread::park_timeout(limits.report_every);
            }
        });
        let sink = Sink {
            session,
            symbol_count,
            queue,
        };
        let fed = std::panic::catch_unwind(AssertUnwindSafe(|| feed.run(&sink)));
        drop(sink);
        let written = writing
            .join()
            .unwrap_or_else(|_| Err("The live log writer stopped unexpectedly.".to_string()));
        if joining.join().is_err() {
            session.count(|status| {
                status.save_note = Some(
                    "Saving the live ticks stopped unexpectedly. They are safe in the live log."
                        .to_string(),
                );
            });
        }
        reporting.store(false, Ordering::SeqCst);
        reporter.thread().unpark();
        (fed, written)
    });

    if let Err(error) = written {
        let status = session.status();
        let lost = status
            .trades_received
            .saturating_sub(status.trades_refused + status.trades_repeated + status.trades_logged);
        return Err(format!(
            "The feed was stopped, because its ticks could not be written. {lost} ticks it had sent are not in the log. {error}"
        ));
    }
    let asked = session.stop.load(Ordering::SeqCst);
    match fed {
        Ok(Ok(())) if !asked => {
            session.count(|status| status.end_note = Some("The feed came to its end.".to_string()));
            Ok(())
        }
        Ok(Err(error)) if error.code != LIVE_FEED_STOPPED => {
            Err(format!("The feed stopped. {}", error.message))
        }
        Err(_) => Err("The feed stopped unexpectedly.".to_string()),
        Ok(_) => {
            session.count(|status| status.end_note = Some("The feed was stopped.".to_string()));
            Ok(())
        }
    }
}

#[cfg(test)]
#[path = "live_feed_session_tests.rs"]
mod tests;
