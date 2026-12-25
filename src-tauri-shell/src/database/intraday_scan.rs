// The scan of stored intraday bars (scanner roadmap, phase 7).
//
// - Bars come from `read_intraday_history`, the read the charts use, so a scan
//   sees the bars a chart shows: same sessions, same spike filter.
// - Only closed bars are judged. A bar is closed when the exchange's data goes
//   past its end; see `is_closed`.
// - Each symbol is scanned on its latest trading day. A symbol whose latest day
//   is older than its exchange's is named, never shown as a fresh match.
// - Candle patterns also look at the bars before that day. These are read only
//   when a pattern is chosen, and no other rule sees them.
// - Workers read symbols side by side, each with a read-only connection. The
//   report is put in one fixed order, whatever the number of workers.
// - Nothing here writes, and no market is named: hours come from the settings.

use std::cmp::Reverse;
use std::collections::{BTreeMap, BTreeSet, HashMap};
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
use super::intraday_scan_candles::{
    candle_id, Candles, CANDLES_NOTE_ID, CANDLE_BARS_BEFORE, CANDLE_HISTORY_BARS,
};
use super::intraday_scan_rules::{evaluate, DayBars, Hit, IntradayRule, PreviousDay, RuleSettings};
use super::intraday_settings_store::stored_daily_bar_clock;
use super::intraday_store::PARTITION_STORE_TICKS;
use super::intraday_symbols::table_exists;
use super::intraday_tick_csv::{normalize_name, validate_exchange, validate_symbol};
use super::intraday_time::{trading_day, TimeFrame, TradingDay};

/// The version of the request, the progress and the report.
pub const INTRADAY_SCAN_VERSION: u32 = 1;
/// The time frames a scan accepts.
pub const INTRADAY_SCAN_TIME_FRAMES: [&str; 2] = ["5m", "15m"];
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
const PROGRESS_EVERY: Duration = Duration::from_millis(100);

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct IntradayScanTarget {
    pub exchange: String,
    pub symbol: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct IntradayScanInput {
    pub version: u32,
    /// `5m` or `15m`.
    pub time_frame: String,
    /// The symbols to scan. Left out: every symbol with stored intraday data.
    #[serde(default)]
    pub targets: Option<Vec<IntradayScanTarget>>,
    /// Rules of `intraday_scan_rules.rs` and candle patterns, by their ids.
    pub rules: Vec<String>,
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
    pub rule_id: &'static str,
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
    pub rule_id: Option<&'static str>,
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
    settings: RuleSettings,
    within_bars: Option<u32>,
}

impl Plan {
    fn new(input: &IntradayScanInput) -> Result<Plan, String> {
        if input.version != INTRADAY_SCAN_VERSION {
            return Err("Unsupported intraday scan version.".to_string());
        }
        let time_frame = TimeFrame::parse(&input.time_frame)?.normalized();
        let time_frame_text = time_frame.to_text();
        if !INTRADAY_SCAN_TIME_FRAMES.contains(&time_frame_text.as_str()) {
            return Err(format!(
                "An intraday scan reads {} bars, not {time_frame_text}.",
                INTRADAY_SCAN_TIME_FRAMES.join(" or ")
            ));
        }
        let seconds = time_frame
            .fixed_seconds()
            .ok_or("The time frame has no fixed length.")?;
        let mut rules = Vec::new();
        let mut candles = Vec::new();
        for id in &input.rules {
            if let Some(candle) = candle_id(id) {
                if !candles.contains(&candle) {
                    candles.push(candle);
                }
                continue;
            }
            let rule =
                IntradayRule::from_id(id).ok_or_else(|| format!("Unknown intraday rule: {id}."))?;
            if !rules.contains(&rule) {
                rules.push(rule);
            }
        }
        if rules.is_empty() && candles.is_empty() {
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
            settings,
            within_bars: input.within_bars,
        })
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
    // What keeps candles from being looked for. The other rules go on without
    // the bars before the day.
    let mut no_candles = None;
    let mut all_bars = if scope.plan.candles.is_empty() {
        bars_of_day()?.0
    } else {
        let day_length = ((day.end_us - day.start_us) / scope.plan.time_frame_us) as usize;
        match bars_from(from_us, CANDLE_HISTORY_BARS + day_length) {
            Ok((bars, some_not_current, _, _)) => {
                // The scanned day itself was checked with the 1-minute bars above.
                no_candles = some_not_current.then(|| {
                    "The 1-minute bars of an earlier month are out of date, so no candle was looked for. Use Rebuild bars in File > Intraday Settings.".to_string()
                });
                bars
            }
            Err(error) => {
                no_candles = Some(format!(
                    "The bars before the day could not be read, so no candle was looked for. {error}"
                ));
                bars_of_day()?.0
            }
        }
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
        let mut note = |message| {
            notes.push(IntradayScanNote {
                exchange: target.exchange.clone(),
                symbol: target.symbol.clone(),
                rule_id: Some(rule.id()),
                message,
            })
        };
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
                    rule.id(),
                    hit,
                    bars,
                    price_scale,
                    size_scale,
                )
            })),
            Err(reason) => note(reason.text()),
        }
    }
    if !scope.plan.candles.is_empty() {
        let (hits, message) = match no_candles {
            Some(message) => (Vec::new(), Some(message)),
            None => find_candles(
                scope,
                connection,
                target,
                &day,
                &all_bars,
                first_of_day,
                price_scale,
            )?,
        };
        matches.extend(hits.iter().map(|(candle, hit)| {
            scan_match(
                scope.plan,
                target,
                candle,
                hit,
                bars,
                price_scale,
                size_scale,
            )
        }));
        // One note for all patterns: what is missing is the same for each.
        notes.extend(message.map(|message| IntradayScanNote {
            exchange: target.exchange.clone(),
            symbol: target.symbol.clone(),
            rule_id: Some(CANDLES_NOTE_ID),
            message,
        }));
    }
    Ok(Outcome::Judged {
        day,
        last_bar_end_us,
        matches,
        notes,
    })
}

/// The chosen candle patterns on the bars of the day, which start at
/// `first_of_day`, and what has to be said about bars that were not judged.
fn find_candles(
    scope: &Scope<'_>,
    connection: &Connection,
    target: &IntradayScanTarget,
    day: &TradingDay,
    bars: &[IntradayHistoryBar],
    first_of_day: usize,
    price_scale: f64,
) -> Result<(Vec<(&'static str, Hit)>, Option<String>), String> {
    let clock = scope
        .clocks
        .get(&target.exchange)
        .ok_or("The exchange has no settings.")?;
    let day_of = |bar: &IntradayHistoryBar| {
        trading_day(&clock.settings, clock.pc_utc_offset_minutes, bar.start_us)
    };
    // Prices from before a split are on another scale. A pattern must not take
    // the difference for a move.
    let action = match bars.first() {
        Some(first) if scope.has_actions && first_of_day > 0 => {
            price_change_between(connection, target, &day_of(first)?, day)?
        }
        _ => None,
    };
    let mut usable = 0;
    if let Some(date) = &action {
        while usable < first_of_day && day_text(&day_of(&bars[usable])?) < *date {
            usable += 1;
        }
    }
    let candles = Candles::new(&bars[usable..], first_of_day - usable, price_scale);
    let hits = scope
        .plan
        .candles
        .iter()
        .flat_map(|&candle| {
            candles
                .hits(candle)
                .into_iter()
                .map(move |hit| (candle, hit))
        })
        .collect();
    if candles.not_judged() == 0 {
        return Ok((hits, None));
    }
    let mut message = if candles.none_judged() {
        format!("No bar of the day has {CANDLE_BARS_BEFORE} bars before it, so no candle was looked for.")
    } else {
        format!("The first bars of the day have fewer than {CANDLE_BARS_BEFORE} bars before them, so no candle was looked for there.")
    };
    if let Some(date) = action {
        message.push_str(&format!(
            " A split, bonus or other price change took effect on {date}, and bars from before it are not used."
        ));
    }
    Ok((hits, Some(message)))
}

fn scan_match(
    plan: &Plan,
    target: &IntradayScanTarget,
    rule_id: &'static str,
    hit: &Hit,
    bars: &[IntradayHistoryBar],
    price_scale: f64,
    size_scale: f64,
) -> IntradayScanMatch {
    let bar = &bars[hit.bar];
    IntradayScanMatch {
        exchange: target.exchange.clone(),
        symbol: target.symbol.clone(),
        rule_id,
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
                        Some(bars) => {
                            found.bar_end_us > latest_end_us - i64::from(bars) * plan.time_frame_us
                        }
                    }));
            }
        }
    }
    // Targets are in exchange and symbol order and the sort is stable, so equal
    // times stay in that order, and rules in the order they were asked for, with
    // the candle patterns last.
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
