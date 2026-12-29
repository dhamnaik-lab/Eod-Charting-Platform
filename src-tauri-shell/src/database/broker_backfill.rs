// Past prices of the broker that is connected (backfill).
//
// Plan: docs/plans/2026-12-28_IST_BROKER_BACKFILL_PLAN.md.
//
// While a broker is connected, its program is asked for the 1-minute, daily and
// 1-second bars that the database does not have yet: for every live symbol after
// Connect and after a lost connection is back, and for the symbol of a chart
// that is opened. The rules are here, so they are the same for every broker.
//
// - One question at a time, with a pause between two. The prices go on.
// - Each symbol gets its newest part first, then its days, then its seconds, then
//   what is older. Seconds are only asked for when the program says that it has
//   them, and never further back than they are kept.
// - When seconds do not come, the minutes and days go on.
// - Only the connected broker is asked, and only for the very symbol.
// - A failure ends the question, never the prices. It is tried again later.
// - Nothing here is called when the app starts. The way to it from the page is in
//   `broker_backfill_command.rs`.

use std::collections::{HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use eod_broker_host::{
    AskedPeriod, BrokerFeedHandle, BrokerFeedPhase, PastBars, PastLimits, PastProblem,
};
use eod_plugin_sdk::broker::{BrokerBarSizeV1, BrokerBarV1, BrokerSymbolV1};
use eod_symbols::links::{self, AppSymbol};
use rusqlite::Connection;
use serde::Serialize;

use super::broker_daily::{
    asked_period, broker_days_owner, joined_days, read_broker_days, store_broker_days, BrokerBars,
    DaysOwner,
};
use super::broker_minutes::{bars_to_store, days_to_store, minutes_to_store, store_broker_minutes};
use super::broker_seconds::{store_broker_seconds, SECONDS_KEPT_DAYS};
use super::intraday_daily_build::{date_start_us, DailyBarClock};
use super::intraday_format::{
    civil_from_days, MICROS_PER_DAY, MICROS_PER_MINUTE, MICROS_PER_SECOND,
};
use super::intraday_settings_store::stored_daily_bar_clock;
use super::price_store_operation_lock::PRICE_STORE_OPERATION_BUSY_REASON;

/// For an answer of the broker's program.
const ANSWER: Duration = Duration::from_secs(90);
/// When the program names no pause.
const CAREFUL_PAUSE: Duration = Duration::from_secs(1);
/// The minutes around a new connection are finished only after it.
const ONCE_MORE: Duration = Duration::from_secs(5 * 60);
/// The last days are asked for once more, to find out whether the broker has
/// adjusted its past.
const DAYS_AGAIN_US: i64 = 10 * MICROS_PER_DAY;
/// So many answers in a row without a bar, each of 60 days, mean that the broker
/// has nothing older.
const EMPTY_PARTS: usize = 2;
/// The app knows no time before 1970.
const FIRST_DAY_US: i64 = MICROS_PER_DAY;
/// So many symbols in a row with the same refusal end the round.
const SAME_REFUSALS: usize = 3;
const LISTED_PROBLEMS: usize = 20;
const REPORT_EVERY: Duration = Duration::from_secs(1);
const LOOK_AGAIN: Duration = Duration::from_millis(300);

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PastPricesSymbol {
    pub exchange: String,
    pub symbol: String,
}

/// How the loading of past prices stands.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PastPricesStatus {
    pub database_path: String,
    pub loading: bool,
    pub symbols_done: u64,
    pub symbols_total: u64,
    /// The symbols whose stored bars were changed since the last report.
    pub changed: Vec<PastPricesSymbol>,
    pub problem_count: u64,
    /// The first of them, each with its symbol.
    pub problems: Vec<String>,
}

/// A symbol whose past prices are being loaded.
#[derive(Clone, Debug)]
struct Job {
    symbol: BrokerSymbolV1,
    /// The end of the last finished minute when it began. It stays, so that
    /// the job has an end.
    newest_us: Option<i64>,
    /// Its newest part was asked for.
    began: bool,
    days_done: bool,
    seconds_done: bool,
    /// Answers in a row without a bar, on the way back.
    empty_parts: usize,
}

impl Job {
    fn new(symbol: BrokerSymbolV1) -> Self {
        Self {
            symbol,
            newest_us: None,
            began: false,
            days_done: false,
            seconds_done: false,
            empty_parts: 0,
        }
    }

    fn name(&self) -> String {
        format!("{}:{}", self.symbol.exchange, self.symbol.symbol)
    }
}

enum Trouble {
    /// The broker is not connected at this moment. The job waits.
    NotNow,
    /// The broker refused. It may do so for every symbol.
    Refused(String),
    /// It is about this symbol alone.
    Left(String),
}

impl From<PastProblem> for Trouble {
    fn from(problem: PastProblem) -> Self {
        match problem {
            PastProblem::NotNow(_) => Self::NotNow,
            PastProblem::Refused(text) => Self::Refused(text),
        }
    }
}

#[derive(Default)]
struct Work {
    queue: VecDeque<Job>,
    /// Those of charts, each once for a connection.
    charts: HashSet<(String, String)>,
    /// Symbols in a row whose seconds were refused, in this round.
    seconds_refused: usize,
    status: PastPricesStatus,
}

/// The loading of past prices for one connection.
pub(super) struct Backfill {
    folder: PathBuf,
    owner: DaysOwner,
    feed: BrokerFeedHandle,
    /// The live symbols that the broker knows.
    live: Vec<BrokerSymbolV1>,
    /// How long after a new connection every symbol is looked at once more.
    once_more: Duration,
    work: Mutex<Work>,
    finished: AtomicBool,
}

fn hold<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    // Lists and counters, whole after any panic.
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

fn now_us() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|elapsed| i64::try_from(elapsed.as_micros()).ok())
        .unwrap_or(0)
}

/// When the day of a time began on a clock.
fn day_start_us(time_us: i64, utc_offset_minutes: i16) -> i64 {
    let offset = i64::from(utc_offset_minutes) * MICROS_PER_MINUTE;
    (time_us + offset).div_euclid(MICROS_PER_DAY) * MICROS_PER_DAY - offset
}

impl Backfill {
    pub(super) fn new(
        folder: &Path,
        broker: &str,
        feed: BrokerFeedHandle,
        live: Vec<BrokerSymbolV1>,
    ) -> Self {
        let mut work = Work::default();
        work.status.database_path = folder.to_string_lossy().into_owned();
        Self {
            folder: folder.to_path_buf(),
            owner: DaysOwner {
                broker: broker.to_string(),
                name: feed.status().name,
                adjusted: false,
            },
            feed,
            live,
            once_more: ONCE_MORE,
            work: Mutex::new(work),
            finished: AtomicBool::new(false),
        }
    }

    pub(super) fn folder(&self) -> &Path {
        &self.folder
    }

    pub(super) fn broker(&self) -> &str {
        &self.owner.broker
    }

    pub(super) fn is_over(&self) -> bool {
        self.feed.has_ended()
    }

    /// Whether nothing is stored any more. This comes a moment after the end of
    /// the connection.
    pub(super) fn is_finished(&self) -> bool {
        self.finished.load(Ordering::SeqCst)
    }

    /// Whether the broker has anything of the past for a symbol.
    pub(super) fn has_past_of(
        &self,
        connection: &Connection,
        symbol: &AppSymbol,
    ) -> Result<bool, String> {
        let kind = links::kind_of(connection, symbol)?;
        let (history, _) = self.feed.history();
        Ok(PastLimits::of(&history, &symbol.exchange, kind).is_some())
    }

    /// Goes on until the connection ends. `report` hears how it stands.
    pub(super) fn run(&self, connection: &Connection, report: &dyn Fn(&PastPricesStatus)) {
        let run = std::panic::AssertUnwindSafe(|| self.follow(connection, report));
        if std::panic::catch_unwind(run).is_err() {
            crate::runtime::log_data_path_event("WARN", "past-prices: stopped unexpectedly");
            self.problem("Loading past prices stopped unexpectedly.".to_string());
        }
        hold(&self.work).queue.clear();
        self.finished.store(true, Ordering::SeqCst);
        self.tell(report);
    }

    fn follow(&self, connection: &Connection, report: &dyn Fn(&PastPricesStatus)) {
        let mut rounds = vec![Instant::now(), Instant::now() + self.once_more];
        let mut reconnects = 0;
        let mut told = Instant::now();
        let mut refusals: (String, usize) = (String::new(), 0);
        while !self.feed.has_ended() {
            let feed = self.feed.status();
            if feed.reconnects > reconnects {
                reconnects = feed.reconnects;
                rounds.extend([Instant::now(), Instant::now() + self.once_more]);
            }
            if feed.phase != BrokerFeedPhase::Connected {
                std::thread::sleep(LOOK_AGAIN);
                continue;
            }
            let waiting = rounds.len();
            rounds.retain(|due| *due > Instant::now());
            if rounds.len() < waiting {
                refusals = (String::new(), 0);
                self.start_round();
                self.tell(report);
            }
            let Some(mut job) = hold(&self.work).queue.pop_front() else {
                std::thread::sleep(LOOK_AGAIN);
                continue;
            };
            match self.step(connection, &mut job) {
                Ok(true) => {
                    refusals.1 = 0;
                    hold(&self.work).queue.push_back(job);
                }
                Ok(false) => self.done(),
                Err(Trouble::NotNow) => {
                    hold(&self.work).queue.push_front(job);
                    std::thread::sleep(LOOK_AGAIN);
                    continue;
                }
                Err(Trouble::Left(reason)) => {
                    self.problem(format!("{}: {reason}", job.name()));
                    self.done();
                }
                Err(Trouble::Refused(reason)) => {
                    self.done();
                    refusals.1 = if refusals.0 == reason {
                        refusals.1 + 1
                    } else {
                        1
                    };
                    if refusals.1 >= SAME_REFUSALS {
                        // It is not about the symbols. The next Connect tries again.
                        self.problem(reason.clone());
                        hold(&self.work).queue.clear();
                    } else {
                        self.problem(format!("{}: {reason}", job.name()));
                    }
                    refusals.0 = reason;
                }
            }
            let idle = hold(&self.work).queue.is_empty();
            if idle || told.elapsed() >= REPORT_EVERY {
                self.tell(report);
                told = Instant::now();
            }
            self.pause();
        }
    }

    /// Between two questions, as long as the broker wants it.
    fn pause(&self) {
        let (_, pause) = self.feed.history();
        std::thread::sleep(if pause.is_zero() {
            CAREFUL_PAUSE
        } else {
            pause
        });
    }

    /// Puts every live symbol into the queue that is not there yet.
    fn start_round(&self) {
        let mut work = hold(&self.work);
        work.seconds_refused = 0;
        if work.queue.is_empty() {
            work.status.symbols_done = 0;
            work.status.symbols_total = 0;
            work.status.problem_count = 0;
            work.status.problems.clear();
        }
        let waiting: HashSet<_> = work.queue.iter().map(|job| job.symbol.clone()).collect();
        for symbol in self.live.iter().filter(|one| !waiting.contains(one)) {
            work.queue.push_back(Job::new(symbol.clone()));
            work.status.symbols_total += 1;
        }
    }

    fn done(&self) {
        hold(&self.work).status.symbols_done += 1;
    }

    fn problem(&self, text: String) {
        let status = &mut hold(&self.work).status;
        status.problem_count += 1;
        if status.problems.len() < LISTED_PROBLEMS {
            status.problems.push(text);
        }
    }

    fn changed(&self, symbol: &BrokerSymbolV1) {
        let changed = &mut hold(&self.work).status.changed;
        let one = PastPricesSymbol {
            exchange: symbol.exchange.clone(),
            symbol: symbol.symbol.clone(),
        };
        if !changed.contains(&one) {
            changed.push(one);
        }
    }

    fn tell(&self, report: &dyn Fn(&PastPricesStatus)) {
        let status = {
            let mut work = hold(&self.work);
            work.status.loading = !work.queue.is_empty();
            let status = work.status.clone();
            work.status.changed.clear();
            status
        };
        report(&status);
    }

    /// One question for a symbol. True when there is more to ask.
    fn step(&self, connection: &Connection, job: &mut Job) -> Result<bool, Trouble> {
        let left = Trouble::Left;
        let symbol = &job.symbol;
        let names = AppSymbol::new(&symbol.exchange, &symbol.symbol);
        let kind = links::kind_of(connection, &names).map_err(left)?;
        let (history, _) = self.feed.history();
        let limits = PastLimits::of(&history, &symbol.exchange, kind).ok_or_else(|| {
            left(format!(
                "{} has no past prices for this kind of symbol.",
                self.owner.name
            ))
        })?;
        let now = now_us();
        let offset = self.feed.utc_offset_minutes();
        if !limits.expired_contracts {
            let today = date_text(now, offset);
            if let Some(day) = links::expired_on(connection, &names, &today).map_err(left)? {
                return Err(left(format!(
                    "This contract ended on {day}. {} is not asked for its past prices.",
                    self.owner.name
                )));
            }
        }
        let clock = stored_daily_bar_clock(
            connection,
            &symbol.exchange,
            crate::runtime::pc_utc_offset_minutes(),
        )
        .map_err(left)?;
        let newest_us = *job
            .newest_us
            .get_or_insert_with(|| AskedPeriod::finished_minutes(now));
        let wants_days = !job.days_done && limits.daily_days > 0;
        let wants_seconds = !job.seconds_done && limits.second_days > 0;
        if !((wants_days || wants_seconds) && job.began) {
            let known = asked_period(
                connection,
                &self.owner.broker,
                &symbol.exchange,
                &symbol.symbol,
                BrokerBars::Minutes,
            )
            .map_err(left)?;
            let back_us = i64::from(limits.minute_days) * MICROS_PER_DAY;
            let oldest_us = (now - back_us).max(FIRST_DAY_US);
            let next = (limits.minute_days > 0)
                .then(|| AskedPeriod::next_minutes(known, oldest_us, newest_us))
                .flatten();
            if let Some(next) = next {
                let goes_back = known.is_none_or(|known| next.to_us <= known.from_us);
                let end =
                    Some(oldest_us).filter(|_| goes_back && job.empty_parts + 1 >= EMPTY_PARTS);
                let came = self.minutes(connection, symbol, &limits, next, known, end, &clock)?;
                job.empty_parts = if goes_back && !came {
                    job.empty_parts + 1
                } else {
                    0
                };
                job.began = true;
                return Ok(true);
            }
            if !wants_days && !wants_seconds {
                return Ok(false);
            }
            job.began = true;
        }
        if wants_days {
            self.days(connection, symbol, &limits, now, &clock)?;
            job.days_done = true;
        } else {
            job.seconds_done = self.seconds(connection, symbol, &limits, now, newest_us)?;
        }
        Ok(limits.minute_days > 0 || (limits.second_days > 0 && !job.seconds_done))
    }

    /// One question for 1-second bars. True when nothing more is asked for: all
    /// is there, or the broker refused. A refusal does not end the job.
    fn seconds(
        &self,
        connection: &Connection,
        symbol: &BrokerSymbolV1,
        limits: &PastLimits,
        now: i64,
        newest_us: i64,
    ) -> Result<bool, Trouble> {
        if hold(&self.work).seconds_refused >= SAME_REFUSALS {
            return Ok(true);
        }
        let names = (symbol.exchange.as_str(), symbol.symbol.as_str());
        let kept_us = i64::from(SECONDS_KEPT_DAYS) * MICROS_PER_DAY;
        let back_us = kept_us.min(i64::from(limits.second_days) * MICROS_PER_DAY);
        let (broker, bars) = (&self.owner.broker, BrokerBars::Seconds);
        let known =
            asked_period(connection, broker, names.0, names.1, bars).map_err(Trouble::Left)?;
        let Some(period) = AskedPeriod::next_seconds(known, now - back_us, newest_us) else {
            return Ok(true);
        };
        let bars = match self.ask(symbol, BrokerBarSizeV1::Second, period) {
            Err(Trouble::Refused(reason)) => {
                hold(&self.work).seconds_refused += 1;
                let (exchange, name) = names;
                self.problem(format!("{exchange}:{name}, 1-second bars: {reason}"));
                return Ok(true);
            }
            answer => answer?,
        };
        hold(&self.work).seconds_refused = 0;
        let hours = self.feed.hours_of(names.0);
        let keeps_volume = limits.same_volume;
        let bars = bars_to_store(&bars, MICROS_PER_SECOND, hours.as_ref(), keeps_volume);
        let asked = period.with(known);
        let (folder, owner) = (&self.folder, &self.owner);
        let changed = self.store(|| {
            store_broker_seconds(
                folder,
                connection,
                owner,
                names,
                &bars,
                asked,
                now - kept_us,
            )
        })?;
        if changed {
            self.changed(symbol);
        }
        Ok(false)
    }

    fn ask(
        &self,
        symbol: &BrokerSymbolV1,
        size: BrokerBarSizeV1,
        period: AskedPeriod,
    ) -> Result<Vec<BrokerBarV1>, Trouble> {
        let asked = PastBars {
            symbol: symbol.clone(),
            size,
            from_us: period.from_us,
            to_us: period.to_us,
        };
        Ok(self.feed.past_bars(asked, ANSWER)?)
    }

    /// Waits while a download, an import or the live feed saves prices.
    fn store<T>(&self, mut store: impl FnMut() -> Result<T, String>) -> Result<T, Trouble> {
        loop {
            match store() {
                Ok(done) => return Ok(done),
                Err(error) if !error.starts_with(PRICE_STORE_OPERATION_BUSY_REASON) => {
                    return Err(Trouble::Left(error));
                }
                // What came is asked for again after the next Connect.
                Err(_) if self.feed.has_ended() => return Err(Trouble::NotNow),
                Err(_) => std::thread::sleep(LOOK_AGAIN),
            }
        }
    }

    /// Loads and stores one period. False when the broker has no bar there.
    /// With `end`, an empty answer means that there is nothing back to this time.
    #[allow(clippy::too_many_arguments)]
    fn minutes(
        &self,
        connection: &Connection,
        symbol: &BrokerSymbolV1,
        limits: &PastLimits,
        period: AskedPeriod,
        known: Option<AskedPeriod>,
        end: Option<i64>,
        clock: &DailyBarClock,
    ) -> Result<bool, Trouble> {
        let bars = self.ask(symbol, BrokerBarSizeV1::Minute, period)?;
        let came = !bars.is_empty();
        let mut asked = period.with(known);
        if let Some(end) = end.filter(|_| !came) {
            asked.from_us = asked.from_us.min(end);
        }
        let hours = self.feed.hours_of(&symbol.exchange);
        let bars = minutes_to_store(&bars, hours.as_ref(), limits.same_volume);
        let changed = self.store(|| {
            store_broker_minutes(
                &self.folder,
                connection,
                &self.owner,
                (&symbol.exchange, &symbol.symbol),
                &bars,
                (period, asked),
                clock,
            )
        })?;
        if changed {
            self.changed(symbol);
        }
        Ok(came)
    }

    /// The days until yesterday, on the clock of the broker. Today's comes from
    /// the minutes.
    fn days(
        &self,
        connection: &Connection,
        symbol: &BrokerSymbolV1,
        limits: &PastLimits,
        now: i64,
        clock: &DailyBarClock,
    ) -> Result<(), Trouble> {
        let left = Trouble::Left;
        let (folder, broker): (&Path, _) = (&self.folder, &self.owner.broker);
        let (exchange, name) = (symbol.exchange.as_str(), symbol.symbol.as_str());
        let offset = self.feed.utc_offset_minutes();
        let owner = DaysOwner {
            adjusted: limits.daily_adjusted,
            ..self.owner.clone()
        };
        let today_us = day_start_us(now, offset);
        let back_us = i64::from(limits.daily_days) * MICROS_PER_DAY;
        let whole = AskedPeriod {
            from_us: (today_us - back_us).max(day_start_us(FIRST_DAY_US, offset) + MICROS_PER_DAY),
            to_us: today_us,
        };
        let asked =
            asked_period(connection, broker, exchange, name, BrokerBars::Days).map_err(left)?;
        let there = broker_days_owner(folder, connection, exchange, name).map_err(left)?;
        let same = there.as_ref().is_none_or(|there| *there == owner);
        // A newer plugin can go further back than what was asked for.
        let reaches = asked.is_some_and(|asked| asked.from_us <= whole.from_us + MICROS_PER_DAY);
        if same && reaches && asked.is_some_and(|asked| asked.to_us >= whole.to_us) {
            return Ok(());
        }
        let stored = read_broker_days(folder, connection, exchange, name)
            .map_err(left)?
            .filter(|stored| reaches && stored.owner == owner);
        let to_store = |bars: Vec<BrokerBarV1>| days_to_store(&bars, offset, limits.same_volume);
        let mut joined = None;
        if let Some(stored) = &stored {
            let last = stored.records.last().map_or(0, |day| day.date);
            let from_us = (date_start_us(last, offset) - DAYS_AGAIN_US).max(whole.from_us);
            let period = AskedPeriod { from_us, ..whole };
            let came = to_store(self.ask(symbol, BrokerBarSizeV1::Day, period)?);
            joined = joined_days(&stored.records, &came);
            if joined.is_none() {
                self.pause();
            }
        }
        let days = match joined {
            Some(days) => days,
            None => to_store(self.ask(symbol, BrokerBarSizeV1::Day, whole)?),
        };
        let report = self.store(|| {
            let names = (exchange, name);
            store_broker_days(folder, connection, &owner, names, &days, whole, clock)
        })?;
        if report.daily_files_built > 0 || report.daily_files_removed > 0 {
            self.changed(symbol);
        }
        Ok(())
    }

    /// Puts the symbol of a chart before the others, once for a connection.
    pub(super) fn want(&self, symbol: BrokerSymbolV1) -> bool {
        let is_it =
            |one: &BrokerSymbolV1| one.exchange == symbol.exchange && one.symbol == symbol.symbol;
        let mut work = hold(&self.work);
        if self.live.iter().any(is_it) {
            // It is loaded anyway. The one that is looked at comes first.
            if let Some(place) = work.queue.iter().position(|job| is_it(&job.symbol)) {
                if let Some(job) = work.queue.remove(place) {
                    work.queue.push_front(job);
                }
            }
            return false;
        }
        let names = (symbol.exchange.clone(), symbol.symbol.clone());
        if !work.charts.insert(names) {
            return false;
        }
        if work.queue.is_empty() {
            work.status.symbols_done = 0;
            work.status.symbols_total = 0;
        }
        work.queue.push_front(Job::new(symbol));
        work.status.symbols_total += 1;
        true
    }
}

/// The day of a time on a clock, such as `2026-12-29`.
fn date_text(time_us: i64, utc_offset_minutes: i16) -> String {
    let local = time_us + i64::from(utc_offset_minutes) * MICROS_PER_MINUTE;
    let (year, month, day) = civil_from_days(local.div_euclid(MICROS_PER_DAY));
    format!("{year:04}-{month:02}-{day:02}")
}

#[cfg(test)]
#[path = "broker_backfill_tests.rs"]
mod tests;
