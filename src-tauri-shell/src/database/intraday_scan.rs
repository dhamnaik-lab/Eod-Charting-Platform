// The scan of stored intraday bars (scanner roadmap, phase 7).
//
// - Bars come from `read_intraday_history`, the read the charts use, so a scan
//   sees the bars a chart shows: same sessions, same spike filter.
// - Only closed bars are judged. A bar is closed when the exchange's data goes
//   past its end; see `is_closed`.
// - Each symbol is scanned on its latest trading day. A symbol whose latest day
//   is older than its exchange's is named, never shown as a fresh match.
// - Candle patterns, signals and the user's own signal rules also look at the
//   bars before that day. These are read only when one is chosen, and no other
//   rule sees them. Each looks at its own number of bars, whatever else is
//   chosen, so no rule changes the matches of another.
// - Workers read symbols side by side, each with a read-only connection. The
//   report is put in one fixed order, whatever the number of workers.
// - Nothing here writes, and no market is named: hours come from the settings.

use std::borrow::Cow;
use std::cmp::Reverse;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::ops::Range;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use super::intraday_bar_build::SpikeFilter;
use super::intraday_bar_refresh::read_spike_filter;
use super::intraday_bar_store::PARTITION_STORE_BARS;
use super::intraday_daily_build::DailyBarClock;
use super::intraday_format::{
    BAR_FLAG_BUILT_FROM_TICKS, BAR_FLAG_SPIKE_FILTERED, MICROS_PER_DAY, MICROS_PER_MINUTE,
};
use super::intraday_history::{
    read_intraday_history_with, IntradayHistoryBar, IntradayHistoryInput, IntradayHistoryLimits,
    INTRADAY_HISTORY_VERSION, MAX_INTRADAY_PAGE_BARS,
};
use super::intraday_scan_candles::{candle_id, Candles, CANDLES_NOTE_ID, CANDLE_BARS_BEFORE};
use super::intraday_scan_own_signals::{OwnRule, OWN_RULE_PREFIX};
use super::intraday_scan_rules::{evaluate, DayBars, Hit, IntradayRule, PreviousDay, RuleSettings};
use super::intraday_scan_signals::{Signal, Signals};
use super::intraday_settings_store::stored_daily_bar_clock;
use super::intraday_store::PARTITION_STORE_TICKS;
use super::intraday_symbols::table_exists;
use super::intraday_tick_csv::{normalize_name, validate_exchange, validate_symbol};
use super::intraday_time::{trading_day, BarSource, TimeFrame, TradingDay};
use crate::native_scanner::custom_signals::MAX_CUSTOM_SIGNAL_RULES;
use crate::native_scanner::reader::NativeBar;

/// The version of the request, the progress and the report.
pub const INTRADAY_SCAN_VERSION: u32 = 1;
/// The longest bar a scan accepts. The shortest is the stored one of 1 minute.
pub const MAX_INTRADAY_SCAN_MINUTES: u32 = 240;
/// The most symbols one scan reads.
pub const MAX_INTRADAY_SCAN_TARGETS: usize = 5_000;
/// The most bars back a match may lie.
pub const MAX_WITHIN_BARS: u32 = 288;
pub const DEFAULT_INTRADAY_SCAN_WORKERS: usize = 4;
/// The most matches one report holds. All 44 candle patterns give about 70
/// matches for one symbol and one day of 5-minute bars.
pub const MAX_INTRADAY_SCAN_MATCHES: usize = 50_000;

/// How far before the end of an exchange's data a symbol's bars are looked for.
const LOOK_BACK_US: i64 = 31 * MICROS_PER_DAY;
/// Two whole trading days of minutes: the scanned day and the one before it.
const MINUTES_READ: usize = 2 * 1_440;
/// How many bars before the scanned day candles and signals look at. In 60 days
/// of three symbols, 200 gave the matches a chart gives with all bars. The
/// start does not move while the day goes on, so no earlier answer changes. An
/// own rule looks at no fewer, and at more when its averages are longer.
const HISTORY_BARS: usize = 300;
/// How far back these bars are looked for. A session of six hours holds two
/// bars of 4 hours, so 300 of them take 150 trading days. For more bars it is
/// as much longer. A read stops when it has its bars.
const HISTORY_LOOK_BACK_US: i64 = 400 * MICROS_PER_DAY;
/// A day is cut where its sessions start and end, and each piece can end with a
/// shorter bar.
const MOST_PIECES_OF_A_DAY: usize = 5;
const PROGRESS_EVERY: Duration = Duration::from_millis(100);

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct IntradayScanTarget {
    pub exchange: String,
    pub symbol: String,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct IntradayScanInput {
    pub version: u32,
    /// Minutes or hours, from `1m` to `4h`.
    pub time_frame: String,
    /// The symbols to scan. Left out: every symbol with stored intraday data.
    #[serde(default)]
    pub targets: Option<Vec<IntradayScanTarget>>,
    /// Rules of `intraday_scan_rules.rs`, candle patterns, signals and own rules,
    /// by their ids.
    pub rules: Vec<String>,
    /// What the own rules among them are. Left out when none is chosen.
    #[serde(default)]
    pub own_rules: Vec<OwnRule>,
    pub opening_range_minutes: u32,
    pub volume_factor_percent: u32,
    pub volume_average_bars: u32,
    /// How many of the newest closed bars a match may lie on. Left out: the
    /// whole trading day.
    #[serde(default)]
    pub within_bars: Option<u32>,
}

/// One bar of one symbol that fulfils one rule.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IntradayScanMatch {
    pub exchange: String,
    pub symbol: String,
    pub rule_id: Cow<'static, str>,
    /// The name of an own rule, as it was when the scan was started.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rule_label: Option<String>,
    pub direction: &'static str,
    pub time_frame: String,
    /// The bar, in UTC microseconds: start inclusive, end exclusive.
    pub bar_start_us: i64,
    pub bar_end_us: i64,
    pub close: f64,
    pub volume: f64,
    /// The price the rule compares with.
    pub level: Option<f64>,
    pub volume_ratio: Option<f64>,
    /// The bar holds minutes built from ticks.
    pub from_ticks: bool,
    /// The spike filter left a trade out of the bar's prices.
    pub spike_filtered: bool,
}

/// Why a symbol was not scanned.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum IntradaySkipReason {
    /// Nothing is stored for the symbol, or nothing in the exchange's last 31 days.
    NoBars,
    /// The 1-minute bars were not built from today's ticks and filter.
    BarsNotCurrent,
    /// The newest bar belongs to an older trading day than the exchange's.
    OlderDay,
    /// No bar of the latest trading day is closed yet.
    NoClosedBar,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IntradayScanSkip {
    pub exchange: String,
    pub symbol: String,
    pub reason: IntradaySkipReason,
}

/// A rule that could not be judged for a symbol, or a symbol that failed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IntradayScanNote {
    pub exchange: String,
    pub symbol: String,
    /// `None` when the whole symbol could not be read.
    pub rule_id: Option<Cow<'static, str>>,
    /// The name of an own rule, as it was when the scan was started.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rule_label: Option<String>,
    pub message: String,
}

/// Up to where the data of one exchange name goes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IntradayScanExchange {
    pub exchange: String,
    /// The latest trading day with a closed bar, as `YYYY-MM-DD`.
    pub trading_day: String,
    /// The end of the newest closed bar.
    pub last_bar_end_us: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IntradayScanReport {
    pub version: u32,
    pub time_frame: String,
    pub targets: usize,
    /// Symbols that were judged.
    pub scanned: usize,
    pub exchanges: Vec<IntradayScanExchange>,
    /// Newest bar first, then by exchange, symbol and rule.
    pub matches: Vec<IntradayScanMatch>,
    /// How many older matches were left out, see [`MAX_INTRADAY_SCAN_MATCHES`].
    pub matches_left_out: usize,
    pub skipped: Vec<IntradayScanSkip>,
    pub not_evaluated: Vec<IntradayScanNote>,
    pub failed: Vec<IntradayScanNote>,
    /// True when the scan was stopped. The report then holds what was done.
    pub cancelled: bool,
    pub elapsed_ms: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IntradayScanProgress {
    pub version: u32,
    pub done: usize,
    pub total: usize,
}

/// What tells a scan which bars are over.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ScanClock {
    /// A scan the user starts: the time on the wall, in UTC microseconds, and
    /// the data of every stored symbol of the exchange.
    Wall(i64),
    /// A scan of a running feed: only the stored data of the scanned symbols.
    /// The clock on the wall is ahead of what the feed has saved.
    Targets,
}

/// A checked request.
struct Plan {
    time_frame_text: String,
    time_frame_us: i64,
    rules: Vec<IntradayRule>,
    /// The ids of the chosen candle patterns.
    candles: Vec<&'static str>,
    signals: Vec<Signal>,
    own: Vec<OwnRule>,
    settings: RuleSettings,
    within_bars: Option<u32>,
}

/// How many bars before the scanned day an own rule looks at.
fn history_bars(rule: &OwnRule) -> usize {
    rule.bars_to_settle().max(HISTORY_BARS)
}

/// From when on these bars are looked for. Counted from the data and not from
/// today, so an old store can be scanned.
fn history_from_us(bars: usize, data_end_us: i64) -> i64 {
    let look_back_us = HISTORY_LOOK_BACK_US / HISTORY_BARS as i64 * bars as i64;
    (data_end_us - look_back_us).max(0)
}

impl Plan {
    /// The numbers of bars before the scanned day that the chosen rules look at.
    fn histories(&self) -> BTreeSet<usize> {
        let mut histories: BTreeSet<usize> = self.own.iter().map(history_bars).collect();
        if !self.candles.is_empty() || !self.signals.is_empty() {
            histories.insert(HISTORY_BARS);
        }
        histories
    }

    fn new(input: &IntradayScanInput) -> Result<Plan, String> {
        if input.version != INTRADAY_SCAN_VERSION {
            return Err("Unsupported intraday scan version.".to_string());
        }
        let time_frame = TimeFrame::parse(&input.time_frame)?.normalized();
        let time_frame_text = time_frame.to_text();
        let seconds = time_frame
            .fixed_seconds()
            .filter(|&seconds| {
                time_frame.source() == BarSource::MinuteBars
                    && seconds <= MAX_INTRADAY_SCAN_MINUTES * 60
            })
            .ok_or_else(|| {
                format!(
                    "An intraday scan reads bars of 1 minute to 4 hours, not {time_frame_text}."
                )
            })?;
        let own_rules = checked_own_rules(input)?;
        let mut rules = Vec::new();
        let mut candles = Vec::new();
        let mut signals = Vec::new();
        let mut own: Vec<OwnRule> = Vec::new();
        for id in &input.rules {
            if id.starts_with(OWN_RULE_PREFIX) {
                let rule = own_rules
                    .get(id.as_str())
                    .ok_or_else(|| format!("The own signal rule {id} was not described."))?;
                if !own.contains(rule) {
                    own.push((*rule).clone());
                }
                continue;
            }
            if let Some(candle) = candle_id(id) {
                if !candles.contains(&candle) {
                    candles.push(candle);
                }
                continue;
            }
            if let Some(signal) = Signal::from_id(id) {
                if !signals.contains(&signal) {
                    signals.push(signal);
                }
                continue;
            }
            let rule =
                IntradayRule::from_id(id).ok_or_else(|| format!("Unknown intraday rule: {id}."))?;
            if !rules.contains(&rule) {
                rules.push(rule);
            }
        }
        if rules.is_empty() && candles.is_empty() && signals.is_empty() && own.is_empty() {
            return Err("Choose at least one intraday rule.".to_string());
        }
        let settings = RuleSettings {
            opening_range_minutes: input.opening_range_minutes,
            volume_factor_percent: input.volume_factor_percent,
            volume_average_bars: input.volume_average_bars,
        };
        settings.validate()?;
        if input
            .within_bars
            .is_some_and(|bars| !(1..=MAX_WITHIN_BARS).contains(&bars))
        {
            return Err(format!(
                "A match may lie on the newest 1 to {MAX_WITHIN_BARS} bars."
            ));
        }
        Ok(Plan {
            time_frame_text,
            time_frame_us: i64::from(seconds) * 1_000_000,
            rules,
            candles,
            signals,
            own,
            settings,
            within_bars: input.within_bars,
        })
    }
}

/// The own rules a request describes, by their ids. Each must be one that is
/// asked for.
fn checked_own_rules(input: &IntradayScanInput) -> Result<HashMap<&str, &OwnRule>, String> {
    if input.own_rules.len() > MAX_CUSTOM_SIGNAL_RULES {
        return Err(format!(
            "A scan judges at most {MAX_CUSTOM_SIGNAL_RULES} own signal rules. This one has {}.",
            input.own_rules.len()
        ));
    }
    let mut rules = HashMap::new();
    for rule in &input.own_rules {
        rule.check()?;
        if !input.rules.contains(&rule.id) {
            return Err(format!(
                "The signal rule \"{}\" was not chosen.",
                rule.label
            ));
        }
        if rules.insert(rule.id.as_str(), rule).is_some() {
            return Err(format!(
                "The signal rule \"{}\" was described twice.",
                rule.label
            ));
        }
    }
    Ok(rules)
}

/// What a match or a note says of its rule.
#[derive(Debug, Clone)]
struct RuleName {
    id: Cow<'static, str>,
    /// Only an own rule has one. The app knows the names of the others.
    label: Option<String>,
}

impl From<&'static str> for RuleName {
    fn from(id: &'static str) -> RuleName {
        RuleName {
            id: Cow::Borrowed(id),
            label: None,
        }
    }
}

impl From<&OwnRule> for RuleName {
    fn from(rule: &OwnRule) -> RuleName {
        RuleName {
            id: Cow::Owned(rule.id.clone()),
            label: Some(rule.label.clone()),
        }
    }
}

impl RuleName {
    fn note(self, target: &IntradayScanTarget, message: String) -> IntradayScanNote {
        IntradayScanNote {
            exchange: target.exchange.clone(),
            symbol: target.symbol.clone(),
            rule_id: Some(self.id),
            rule_label: self.label,
            message,
        }
    }
}

/// What every worker needs to know before it reads a symbol.
struct Scope<'a> {
    folder: &'a Path,
    plan: &'a Plan,
    filter: SpikeFilter,
    /// The settings of each exchange name in the scan.
    clocks: BTreeMap<String, DailyBarClock>,
    /// Up to where the data of each exchange name goes, in UTC microseconds.
    data_ends: HashMap<String, i64>,
    has_actions: bool,
    clock: ScanClock,
}

/// What one symbol gave.
enum Outcome {
    Skipped(IntradaySkipReason),
    Failed(String),
    Judged {
        day: TradingDay,
        last_bar_end_us: i64,
        matches: Vec<IntradayScanMatch>,
        notes: Vec<IntradayScanNote>,
    },
}

/// Checks a request without reading anything.
pub fn check_intraday_scan_input(input: &IntradayScanInput) -> Result<(), String> {
    Plan::new(input).map(|_| ())
}

/// Scans the stored bars. Matches lie on bars that `clock` says are over.
pub fn run_intraday_scan(
    folder: &Path,
    connect: &(dyn Fn() -> Result<Connection, String> + Sync),
    input: &IntradayScanInput,
    clock: ScanClock,
    workers: usize,
    cancel: &AtomicBool,
    progress: &mut dyn FnMut(IntradayScanProgress),
) -> Result<IntradayScanReport, String> {
    let started = Instant::now();
    let plan = Plan::new(input)?;
    let connection = connect()?;
    let last_times = stored_last_times(&connection)?;
    let targets = match &input.targets {
        Some(targets) => checked_targets(targets)?,
        None => last_times.keys().cloned().collect(),
    };
    if targets.len() > MAX_INTRADAY_SCAN_TARGETS {
        return Err(format!(
            "An intraday scan reads at most {MAX_INTRADAY_SCAN_TARGETS} symbols. This one has {}.",
            targets.len()
        ));
    }
    let mut clocks = BTreeMap::new();
    let mut data_ends: HashMap<String, i64> = HashMap::new();
    for target in &targets {
        if !clocks.contains_key(&target.exchange) {
            let clock = stored_daily_bar_clock(
                &connection,
                &target.exchange,
                crate::runtime::pc_utc_offset_minutes(),
            )?;
            clocks.insert(target.exchange.clone(), clock);
        }
    }
    let scanned: BTreeSet<&IntradayScanTarget> = targets.iter().collect();
    for (target, &last_us) in &last_times {
        let last_us = match clock {
            // Every stored symbol of an exchange tells the time, also one that
            // is not scanned.
            ScanClock::Wall(now_us) => last_us.min(now_us),
            ScanClock::Targets if scanned.contains(target) => last_us,
            ScanClock::Targets => continue,
        };
        let end = data_ends.entry(target.exchange.clone()).or_insert(last_us);
        *end = (*end).max(last_us);
    }
    let scope = Scope {
        folder,
        plan: &plan,
        filter: read_spike_filter(&connection)?,
        clocks,
        data_ends,
        has_actions: table_exists(&connection, "corporate_actions")?,
        clock,
    };
    drop(connection);

    let outcomes = scan_targets(&scope, connect, &targets, workers, cancel, progress)?;
    let mut report = build_report(&plan, &targets, outcomes);
    report.cancelled = cancel.load(Ordering::Acquire);
    report.elapsed_ms = started.elapsed().as_millis() as u64;
    Ok(report)
}

/// Reads and judges every symbol. The answers keep the order of the targets; a
/// symbol no worker came to is left out.
fn scan_targets(
    scope: &Scope<'_>,
    connect: &(dyn Fn() -> Result<Connection, String> + Sync),
    targets: &[IntradayScanTarget],
    workers: usize,
    cancel: &AtomicBool,
    progress: &mut dyn FnMut(IntradayScanProgress),
) -> Result<Vec<Option<Outcome>>, String> {
    let total = targets.len();
    let mut outcomes: Vec<Option<Outcome>> = (0..total).map(|_| None).collect();
    let mut report = |done| {
        progress(IntradayScanProgress {
            version: INTRADAY_SCAN_VERSION,
            done,
            total,
        })
    };
    report(0);
    let next = AtomicUsize::new(0);
    let (sender, receiver) = mpsc::channel();
    std::thread::scope(|threads| {
        for _ in 0..workers.clamp(1, total.max(1)) {
            let (sender, next) = (sender.clone(), &next);
            threads.spawn(move || {
                let connection = match connect() {
                    Ok(connection) => connection,
                    Err(error) => {
                        let _ = sender.send(Err(error));
                        return;
                    }
                };
                while !cancel.load(Ordering::Acquire) {
                    let index = next.fetch_add(1, Ordering::Relaxed);
                    let Some(target) = targets.get(index) else {
                        return;
                    };
                    let outcome =
                        scan_symbol(scope, &connection, target).unwrap_or_else(Outcome::Failed);
                    if sender.send(Ok((index, outcome))).is_err() {
                        return;
                    }
                }
            });
        }
        drop(sender);
        let mut done = 0;
        let mut reported = Instant::now();
        let mut failure = None;
        for message in receiver {
            match message {
                Ok((index, outcome)) => {
                    outcomes[index] = Some(outcome);
                    done += 1;
                    if done == total || reported.elapsed() >= PROGRESS_EVERY {
                        report(done);
                        reported = Instant::now();
                    }
                }
                Err(error) => failure = Some(error),
            }
        }
        // One connection that cannot be opened is no reason to lose the scan
        // when the other workers finished it.
        match failure {
            Some(error) if done < total && !cancel.load(Ordering::Acquire) => Err(error),
            _ => Ok(()),
        }
    })?;
    Ok(outcomes)
}

fn checked_targets(targets: &[IntradayScanTarget]) -> Result<Vec<IntradayScanTarget>, String> {
    let mut checked = BTreeSet::new();
    for target in targets {
        let target = IntradayScanTarget {
            exchange: normalize_name(&target.exchange),
            symbol: normalize_name(&target.symbol),
        };
        validate_exchange(&target.exchange)?;
        validate_symbol(&target.symbol)?;
        checked.insert(target);
    }
    Ok(checked.into_iter().collect())
}

/// Up to where the stored data of every symbol goes: just after its last
/// trade, or the end of its last imported 1-minute bar when that is later.
fn stored_last_times(connection: &Connection) -> Result<BTreeMap<IntradayScanTarget, i64>, String> {
    if !table_exists(connection, "intraday_partition_state")? {
        return Ok(BTreeMap::new());
    }
    let failed = |error: rusqlite::Error| format!("Cannot list the intraday symbols: {error}");
    let mut statement = connection
        .prepare(
            "SELECT exchange, symbol,
                    MAX(CASE WHEN store = ?1 THEN last_time_us END),
                    MAX(CASE WHEN store = ?2 THEN last_time_us END)
             FROM intraday_partition_state
             WHERE store IN (?1, ?2)
             GROUP BY exchange, symbol",
        )
        .map_err(failed)?;
    let rows = statement
        .query_map(
            params![PARTITION_STORE_TICKS, PARTITION_STORE_BARS],
            |row| {
                Ok((
                    IntradayScanTarget {
                        exchange: row.get(0)?,
                        symbol: row.get(1)?,
                    },
                    row.get::<_, Option<i64>>(2)?,
                    row.get::<_, Option<i64>>(3)?,
                ))
            },
        )
        .map_err(failed)?;
    let mut last_times = BTreeMap::new();
    for row in rows {
        let (target, last_tick_us, last_bar_us) = row.map_err(failed)?;
        let tick_end = last_tick_us.map(|time_us| time_us + 1);
        let bar_end = last_bar_us
            .filter(|&start_us| last_tick_us.is_none_or(|tick_us| start_us > tick_us))
            .map(|start_us| start_us + MICROS_PER_MINUTE);
        if let Some(end_us) = tick_end.max(bar_end) {
            last_times.insert(target, end_us);
        }
    }
    Ok(last_times)
}

/// Whether nothing can be added to a bar any more.
///
/// The exchange's own data tells the time: once any of its symbols has a later
/// trade, the bar is over. The last bar of a session has no later trade, so
/// the clock on the wall closes it when the data goes to its last minute, or
/// when the trading day is over.
fn is_closed(end_us: i64, day_end_us: i64, data_end_us: i64, clock: ScanClock) -> bool {
    end_us <= data_end_us
        || match clock {
            ScanClock::Wall(now_us) => {
                now_us >= end_us
                    && (data_end_us >= end_us - MICROS_PER_MINUTE || now_us >= day_end_us)
            }
            ScanClock::Targets => false,
        }
}

fn read_bars(
    scope: &Scope<'_>,
    connection: &Connection,
    target: &IntradayScanTarget,
    clock: &DailyBarClock,
    time_frame: &str,
    range: (i64, i64),
    limit: usize,
) -> Result<(Vec<IntradayHistoryBar>, bool, f64, f64), String> {
    let page = read_intraday_history_with(
        scope.folder,
        connection,
        &IntradayHistoryInput {
            version: INTRADAY_HISTORY_VERSION,
            symbol: target.symbol.clone(),
            exchange: target.exchange.clone(),
            time_frame: time_frame.to_string(),
            from_us: range.0,
            to_us: range.1,
            limit,
            before: None,
            renko: None,
        },
        clock,
        scope.filter,
        IntradayHistoryLimits::CONTRACT,
    )?;
    Ok((
        page.bars,
        page.metadata.bar_months_not_current > 0,
        f64::from(page.metadata.price_scale.unwrap_or(1)),
        f64::from(page.metadata.size_scale.unwrap_or(1)),
    ))
}

fn scan_symbol(
    scope: &Scope<'_>,
    connection: &Connection,
    target: &IntradayScanTarget,
) -> Result<Outcome, String> {
    let clock = scope
        .clocks
        .get(&target.exchange)
        .ok_or("The exchange has no settings.")?;
    let Some(&data_end_us) = scope.data_ends.get(&target.exchange) else {
        return Ok(Outcome::Skipped(IntradaySkipReason::NoBars));
    };
    let until_us = match scope.clock {
        ScanClock::Wall(now_us) => now_us,
        ScanClock::Targets => data_end_us,
    };
    // Counted from the data and not from today, so an old store can be scanned.
    let from_us = (data_end_us - LOOK_BACK_US).max(0);
    let (minutes, not_current, price_scale, size_scale) = read_bars(
        scope,
        connection,
        target,
        clock,
        "1m",
        (from_us, until_us),
        MINUTES_READ,
    )?;
    if not_current {
        return Ok(Outcome::Skipped(IntradaySkipReason::BarsNotCurrent));
    }
    let Some(last_minute) = minutes.last() else {
        return Ok(Outcome::Skipped(IntradaySkipReason::NoBars));
    };
    let day_of = |bar: &IntradayHistoryBar| {
        trading_day(&clock.settings, clock.pc_utc_offset_minutes, bar.start_us)
    };
    let day = day_of(last_minute)?;
    let day_start = minutes.partition_point(|bar| bar.start_us < day.start_us);
    let (earlier, today) = minutes.split_at(day_start);
    let previous = match earlier.last() {
        Some(last) => {
            let start_us = day_of(last)?.start_us;
            let from = earlier.partition_point(|bar| bar.start_us < start_us);
            let bars = &earlier[from..];
            Some(PreviousDay {
                high: bars.iter().map(|bar| bar.high).max().unwrap_or(last.high),
                low: bars.iter().map(|bar| bar.low).min().unwrap_or(last.low),
                close: last.close,
            })
        }
        None => None,
    };
    let bars_from = |from_us: i64, limit: usize| {
        read_bars(
            scope,
            connection,
            target,
            clock,
            &scope.plan.time_frame_text,
            (from_us, day.end_us.min(until_us)),
            limit.min(MAX_INTRADAY_PAGE_BARS),
        )
    };
    let bars_of_day = || bars_from(day.start_us, MAX_INTRADAY_PAGE_BARS);
    // One read serves every rule: the longest history that can be read. What
    // is wrong with a longer one keeps only the rules that look at it from
    // being judged. The nine rules go on without any bars before the day.
    let histories = scope.plan.histories();
    let mut unreadable: BTreeMap<usize, String> = BTreeMap::new();
    let bars_a_day = (MICROS_PER_DAY / scope.plan.time_frame_us) as usize;
    let mut read = None;
    for &bars in histories.iter().rev() {
        let problem = match bars_from(
            history_from_us(bars, data_end_us),
            bars + bars_a_day + MOST_PIECES_OF_A_DAY,
        ) {
            Ok((found, false, _, _)) => {
                read = Some(found);
                break;
            }
            // The scanned day itself was checked with the 1-minute bars above.
            Ok(_) => "The 1-minute bars of an earlier month are out of date. Use Rebuild bars in File > Intraday Settings.".to_string(),
            Err(error) => format!("The bars before the day could not be read. {error}"),
        };
        unreadable.insert(bars, problem);
    }
    let mut all_bars = match read {
        Some(bars) => bars,
        None => bars_of_day()?.0,
    };
    all_bars.retain(|bar| is_closed(bar.end_us, day.end_us, data_end_us, scope.clock));
    let first_of_day = all_bars.partition_point(|bar| bar.start_us < day.start_us);
    let bars = &all_bars[first_of_day..];
    let Some(last_bar) = bars.last() else {
        return Ok(Outcome::Skipped(IntradaySkipReason::NoClosedBar));
    };
    let last_bar_end_us = last_bar.end_us;
    let action = match (scope.has_actions, earlier.last()) {
        (true, Some(last)) => price_change_between(connection, target, &day_of(last)?, &day)?,
        _ => None,
    };
    let view = DayBars {
        bars,
        minutes: today,
        previous,
        opening_start_us: opening_start_us(clock, &day),
    };
    let mut matches = Vec::new();
    let mut notes = Vec::new();
    for &rule in &scope.plan.rules {
        let name = RuleName::from(rule.id());
        let mut note = |message| notes.push(name.clone().note(target, message));
        if let Some(date) = action.as_ref().filter(|_| rule.needs_previous_day()) {
            note(format!(
                "A split, bonus or other price change took effect on {date}. Intraday prices are not adjusted, so the day before is not compared."
            ));
            continue;
        }
        match evaluate(rule, &scope.plan.settings, &view) {
            Ok(hits) => matches.extend(hits.iter().map(|hit| {
                scan_match(
                    scope.plan,
                    target,
                    &name,
                    hit,
                    bars,
                    price_scale,
                    size_scale,
                )
            })),
            Err(reason) => note(reason.text()),
        }
    }
    let mut readable = BTreeMap::new();
    for bars in histories {
        if !unreadable.contains_key(&bars) {
            let from_us = history_from_us(bars, data_end_us);
            let first = first_of_day
                .saturating_sub(bars)
                .max(all_bars.partition_point(|bar| bar.start_us < from_us));
            let history = History::new(
                scope,
                connection,
                target,
                &day,
                &all_bars,
                first..first_of_day,
                price_scale,
            )?;
            readable.insert(bars, history);
        }
    }
    // The history of a rule, or what is said when it could not be read.
    let history_of = |bars: usize| readable.get(&bars).ok_or_else(|| unreadable[&bars].clone());
    let mut note = |name: &RuleName, message| notes.push(name.clone().note(target, message));
    let mut take = |name: &RuleName, history: &History<'_>, hits: Vec<Hit>| {
        matches.extend(hits.iter().map(|hit| {
            scan_match(
                scope.plan,
                target,
                name,
                hit,
                history.bars,
                price_scale,
                size_scale,
            )
        }))
    };
    if !scope.plan.candles.is_empty() {
        // One note for all patterns: what is missing is the same for each.
        let all_candles = RuleName::from(CANDLES_NOTE_ID);
        match history_of(HISTORY_BARS) {
            Ok(history) => {
                let candles = Candles::new(&history.prices);
                let judged = history.judged(CANDLE_BARS_BEFORE);
                for &candle in &scope.plan.candles {
                    let hits = candles.hits(candle, judged.clone());
                    take(&RuleName::from(candle), history, hits);
                }
                if let Some(message) = history.too_few(CANDLE_BARS_BEFORE) {
                    note(&all_candles, message);
                }
            }
            Err(message) => note(&all_candles, message),
        }
    }
    if !scope.plan.signals.is_empty() {
        match history_of(HISTORY_BARS) {
            Ok(history) => {
                let signals = Signals::new(&history.prices);
                for &signal in &scope.plan.signals {
                    let name = RuleName::from(signal.id());
                    let judged = history.judged(signal.bars_before());
                    take(&name, history, signals.hits(signal, judged, price_scale));
                    if let Some(message) = history.too_few(signal.bars_before()) {
                        note(&name, message);
                    }
                }
            }
            Err(message) => {
                for signal in &scope.plan.signals {
                    note(&RuleName::from(signal.id()), message.clone());
                }
            }
        }
    }
    for rule in &scope.plan.own {
        let name = RuleName::from(rule);
        match history_of(history_bars(rule)) {
            Ok(history) => {
                let judged = history.judged(rule.bars_before());
                take(
                    &name,
                    history,
                    rule.hits(&history.prices, judged, price_scale),
                );
                if let Some(message) = history.too_few(rule.bars_before()) {
                    note(&name, message);
                }
            }
            Err(message) => note(&name, message),
        }
    }
    Ok(Outcome::Judged {
        day,
        last_bar_end_us,
        matches,
        notes,
    })
}

/// The bars that candles, signals and own rules look at: the last ones before
/// the scanned day, and the closed ones of the day.
struct History<'a> {
    bars: &'a [IntradayHistoryBar],
    /// The same bars with prices as decimals, the way a chart gets them. On a
    /// border case whole numbers can give another answer than the chart.
    prices: Vec<NativeBar>,
    /// The place of the day's first bar.
    day_start: usize,
    /// The date of a split or bonus. Bars from before it are left out: their
    /// prices are on another scale, and that is no move.
    price_change: Option<String>,
}

impl<'a> History<'a> {
    /// `bars` are in time order. `before` are the ones to look at from before
    /// the day, and those after them are of the day.
    fn new(
        scope: &Scope<'_>,
        connection: &Connection,
        target: &IntradayScanTarget,
        day: &TradingDay,
        bars: &'a [IntradayHistoryBar],
        before: Range<usize>,
        price_scale: f64,
    ) -> Result<History<'a>, String> {
        let clock = scope
            .clocks
            .get(&target.exchange)
            .ok_or("The exchange has no settings.")?;
        let day_of = |bar: &IntradayHistoryBar| {
            trading_day(&clock.settings, clock.pc_utc_offset_minutes, bar.start_us)
        };
        let (mut from, first_of_day) = (before.start, before.end);
        let mut price_change = None;
        if scope.has_actions && from < first_of_day {
            price_change = price_change_between(connection, target, &day_of(&bars[from])?, day)?;
        }
        if let Some(date) = &price_change {
            while from < first_of_day && day_text(&day_of(&bars[from])?) < *date {
                from += 1;
            }
        }
        let bars = &bars[from..];
        let price = |units: i64| units as f64 / price_scale;
        let prices = bars
            .iter()
            .map(|bar| NativeBar {
                // Only the order of the bars counts here, not their dates.
                date: 0,
                open: price(bar.open),
                high: price(bar.high),
                low: price(bar.low),
                close: price(bar.close),
                prev_close: None,
                volume: bar.volume as f64,
                open_interest: 0.0,
            })
            .collect();
        Ok(History {
            bars,
            prices,
            day_start: first_of_day - from,
            price_change,
        })
    }

    /// The bars of the day that have at least `needed` bars before them.
    fn judged(&self, needed: usize) -> Range<usize> {
        self.day_start.max(needed).min(self.bars.len())..self.bars.len()
    }

    /// What has to be said when some bars of the day have fewer before them.
    fn too_few(&self, needed: usize) -> Option<String> {
        let judged = self.judged(needed);
        if judged.start == self.day_start {
            return None;
        }
        let mut message = if needed == 1 {
            "The first bar of the day has no bar before it.".to_string()
        } else if judged.is_empty() {
            format!("No bar of the day has {needed} bars before it.")
        } else {
            format!("The first bars of the day have fewer than {needed} bars before them.")
        };
        if let Some(date) = &self.price_change {
            message.push_str(&format!(
                " A split, bonus or other price change took effect on {date}, and bars from before it are not used."
            ));
        }
        Some(message)
    }
}

fn scan_match(
    plan: &Plan,
    target: &IntradayScanTarget,
    name: &RuleName,
    hit: &Hit,
    bars: &[IntradayHistoryBar],
    price_scale: f64,
    size_scale: f64,
) -> IntradayScanMatch {
    let bar = &bars[hit.bar];
    IntradayScanMatch {
        exchange: target.exchange.clone(),
        symbol: target.symbol.clone(),
        rule_id: name.id.clone(),
        rule_label: name.label.clone(),
        direction: hit.direction.as_str(),
        time_frame: plan.time_frame_text.clone(),
        bar_start_us: bar.start_us,
        bar_end_us: bar.end_us,
        close: bar.close as f64 / price_scale,
        volume: bar.volume as f64 / size_scale,
        level: hit.level.map(|level| level / price_scale),
        volume_ratio: hit.volume_ratio,
        from_ticks: bar.flags & BAR_FLAG_BUILT_FROM_TICKS != 0,
        spike_filtered: bar.flags & BAR_FLAG_SPIKE_FILTERED != 0,
    }
}

/// The start of the day session inside a trading day, or of the day itself
/// when no day session is set.
fn opening_start_us(clock: &DailyBarClock, day: &TradingDay) -> i64 {
    let session = clock.settings.day_session;
    if !session.is_set() {
        return day.start_us;
    }
    let market_us = i64::from(clock.settings.market_utc_offset_minutes) * MICROS_PER_MINUTE;
    let day_start_time_us = (day.start_us + market_us).rem_euclid(MICROS_PER_DAY);
    day.start_us
        + (i64::from(session.start_minute) * MICROS_PER_MINUTE - day_start_time_us)
            .rem_euclid(MICROS_PER_DAY)
}

fn day_text(day: &TradingDay) -> String {
    format!("{:04}-{:02}-{:02}", day.year, day.month, day.day)
}

/// The date of an approved action that changed the price after `before` and up
/// to `day`. Such a day cannot be compared with the one before it.
fn price_change_between(
    connection: &Connection,
    target: &IntradayScanTarget,
    before: &TradingDay,
    day: &TradingDay,
) -> Result<Option<String>, String> {
    connection
        .query_row(
            "SELECT effective_date FROM corporate_actions
             WHERE exchange = ?1 AND symbol = ?2 AND factor <> 1
               AND effective_date > ?3 AND effective_date <= ?4
             ORDER BY effective_date DESC LIMIT 1",
            params![
                target.exchange,
                target.symbol,
                day_text(before),
                day_text(day)
            ],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| format!("Cannot read the corporate actions: {error}"))
}

fn build_report(
    plan: &Plan,
    targets: &[IntradayScanTarget],
    outcomes: Vec<Option<Outcome>>,
) -> IntradayScanReport {
    // The latest day and bar of each exchange, over every symbol that was judged.
    let mut latest: BTreeMap<&str, (TradingDay, i64)> = BTreeMap::new();
    for (target, outcome) in targets.iter().zip(&outcomes) {
        if let Some(Outcome::Judged {
            day,
            last_bar_end_us,
            ..
        }) = outcome
        {
            let entry = latest
                .entry(target.exchange.as_str())
                .or_insert((*day, *last_bar_end_us));
            if *last_bar_end_us > entry.1 {
                *entry = (*day, *last_bar_end_us);
            }
        }
    }
    let mut report = IntradayScanReport {
        version: INTRADAY_SCAN_VERSION,
        time_frame: plan.time_frame_text.clone(),
        targets: targets.len(),
        scanned: 0,
        exchanges: latest
            .iter()
            .map(|(exchange, (day, last_bar_end_us))| IntradayScanExchange {
                exchange: exchange.to_string(),
                trading_day: day_text(day),
                last_bar_end_us: *last_bar_end_us,
            })
            .collect(),
        matches: Vec::new(),
        matches_left_out: 0,
        skipped: Vec::new(),
        not_evaluated: Vec::new(),
        failed: Vec::new(),
        cancelled: false,
        elapsed_ms: 0,
    };
    for (target, outcome) in targets.iter().zip(outcomes) {
        let mut skip = |reason| {
            report.skipped.push(IntradayScanSkip {
                exchange: target.exchange.clone(),
                symbol: target.symbol.clone(),
                reason,
            })
        };
        match outcome {
            None => {}
            Some(Outcome::Skipped(reason)) => skip(reason),
            Some(Outcome::Failed(message)) => report.failed.push(IntradayScanNote {
                exchange: target.exchange.clone(),
                symbol: target.symbol.clone(),
                rule_id: None,
                rule_label: None,
                message,
            }),
            Some(Outcome::Judged {
                day,
                matches,
                notes,
                ..
            }) => {
                let (latest_day, latest_end_us) = latest[target.exchange.as_str()];
                if day.start_us < latest_day.start_us {
                    skip(IntradaySkipReason::OlderDay);
                    continue;
                }
                report.scanned += 1;
                report.not_evaluated.extend(notes);
                report
                    .matches
                    .extend(matches.into_iter().filter(|found| match plan.within_bars {
                        None => true,
                        // The last bar of a session can be shorter than the
                        // others. It counts as one bar too.
                        Some(bars) => {
                            latest_end_us - found.bar_end_us
                                <= (i64::from(bars) - 1) * plan.time_frame_us
                        }
                    }));
            }
        }
    }
    // Targets are in exchange and symbol order and the sort is stable, so equal
    // times stay in that order, and rules in the order they were asked for, with
    // the candle patterns, the signals and then the own rules last.
    report
        .matches
        .sort_by_key(|found| Reverse(found.bar_end_us));
    keep_newest(&mut report, MAX_INTRADAY_SCAN_MATCHES);
    report
}

/// Leaves the oldest matches out when there are more than `most`, and says how many.
fn keep_newest(report: &mut IntradayScanReport, most: usize) {
    report.matches_left_out = report.matches.len().saturating_sub(most);
    report.matches.truncate(most);
}

#[cfg(test)]
#[path = "intraday_scan_tests.rs"]
pub(crate) mod tests;
