// The scan of a running live feed (scanner roadmap, phase 10, first part).
//
// - A live feed saves its ticks about once a minute (`live_feed_session.rs`).
//   After each save this scans the feed's symbols again, over the whole
//   trading day, with the scan of stored bars (`intraday_scan.rs`).
// - So a live result is, by its making, the result a later scan of the stored
//   day gives. There is no second set of rules and no state to rebuild.
// - Each pass is compared with the one before. A match that is new is told
//   once. A match that is gone, because a late tick changed its bar, is told
//   as withdrawn.
// - While the feed runs, only its own data closes a bar. The clock on the wall
//   would close bars whose last ticks are not saved yet. It is asked once, when
//   the feed has ended, for the last bar of the session.
// - Nothing here writes. The results live as long as the feed.

use std::borrow::Cow;
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use rusqlite::Connection;
use serde::Serialize;

use super::intraday_scan::{
    run_intraday_scan, IntradayScanExchange, IntradayScanInput, IntradayScanMatch,
    IntradayScanNote, IntradayScanReport, IntradayScanSkip, IntradayScanTarget, ScanClock,
};
use super::live_feed_session::LiveFeedSession;

pub const LIVE_SCAN_VERSION: u32 = 1;

/// What one pass over the feed's symbols changed.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveScanUpdate {
    pub version: u32,
    /// Counts the passes from 1.
    pub pass: u64,
    /// The first pass shows what the day already held. Its matches are not news.
    pub first: bool,
    /// The feed has ended and this is the last pass.
    pub last: bool,
    /// How often the feed had saved its ticks when the pass began.
    pub saves: u64,
    pub time_frame: String,
    pub exchanges: Vec<IntradayScanExchange>,
    /// Matches that were not there after the pass before.
    pub added: Vec<IntradayScanMatch>,
    /// Matches of the pass before that a late tick took away.
    pub withdrawn: Vec<IntradayScanMatch>,
    /// Matches of the trading day that stand after this pass.
    pub standing: usize,
    pub targets: usize,
    pub scanned: usize,
    pub skipped: Vec<IntradayScanSkip>,
    pub not_evaluated: Vec<IntradayScanNote>,
    pub failed: Vec<IntradayScanNote>,
    pub elapsed_ms: u64,
}

/// What makes two matches the same: exchange, symbol, rule and bar.
type Key = (String, String, Cow<'static, str>, i64);

fn key(found: &IntradayScanMatch) -> Key {
    (
        found.exchange.clone(),
        found.symbol.clone(),
        found.rule_id.clone(),
        found.bar_start_us,
    )
}

/// Remembers the matches of the trading day between two passes.
#[derive(Default)]
pub struct LiveScanMemory {
    passes: u64,
    /// The trading day each exchange name was on.
    days: BTreeMap<String, String>,
    standing: BTreeMap<Key, IntradayScanMatch>,
}

impl LiveScanMemory {
    /// Compares a report over the whole trading day with the one before.
    pub fn take(&mut self, report: IntradayScanReport, saves: u64, last: bool) -> LiveScanUpdate {
        self.passes += 1;
        // Symbols this pass says nothing about keep what they had.
        let silent: BTreeSet<(&str, &str)> = report
            .skipped
            .iter()
            .map(|skip| (skip.exchange.as_str(), skip.symbol.as_str()))
            .chain(
                report
                    .failed
                    .iter()
                    .map(|note| (note.exchange.as_str(), note.symbol.as_str())),
            )
            .collect();
        for exchange in &report.exchanges {
            let day = self
                .days
                .insert(exchange.exchange.clone(), exchange.trading_day.clone());
            // A new trading day starts empty. Yesterday's matches are not withdrawn.
            if day.is_some_and(|day| day != exchange.trading_day) {
                self.standing
                    .retain(|(name, _, _, _), _| *name != exchange.exchange);
            }
        }
        let found: BTreeSet<Key> = report.matches.iter().map(key).collect();
        let gone: Vec<Key> = self
            .standing
            .keys()
            .filter(|known| {
                !found.contains(*known) && !silent.contains(&(known.0.as_str(), known.1.as_str()))
            })
            .cloned()
            .collect();
        let withdrawn = gone
            .iter()
            .filter_map(|known| self.standing.remove(known))
            .collect();
        let mut added = Vec::new();
        for found in report.matches {
            // A corrected bar can change the numbers of a match that still stands.
            if self.standing.insert(key(&found), found.clone()).is_none() {
                added.push(found);
            }
        }
        LiveScanUpdate {
            version: LIVE_SCAN_VERSION,
            pass: self.passes,
            first: self.passes == 1,
            last,
            saves,
            time_frame: report.time_frame,
            exchanges: report.exchanges,
            added,
            withdrawn,
            standing: self.standing.len(),
            targets: report.targets,
            scanned: report.scanned,
            skipped: report.skipped,
            not_evaluated: report.not_evaluated,
            failed: report.failed,
            elapsed_ms: report.elapsed_ms,
        }
    }
}

/// A live scan compares whole reports. A match that was only left out would be
/// told as withdrawn, so the scan ends and says why.
fn check_complete(report: &IntradayScanReport) -> Result<(), String> {
    if report.matches_left_out == 0 {
        return Ok(());
    }
    Err(format!(
        "The live scan was stopped: it found {} matches, and it can keep {}. Choose fewer rules and start it again.",
        report.matches.len() + report.matches_left_out,
        report.matches.len()
    ))
}

/// Scans the feed's symbols after every save, until the feed has ended or
/// `stop` is set.
///
/// `input` says which rules and time frame. An own rule stays as it is told
/// here, also when the user changes it meanwhile. Its targets and its limit to the
/// newest bars are not used: a live scan covers the feed's symbols and the
/// whole trading day.
pub fn run_live_scan(
    folder: &Path,
    connect: &(dyn Fn() -> Result<Connection, String> + Sync),
    session: &LiveFeedSession,
    input: &IntradayScanInput,
    workers: usize,
    look_every: Duration,
    stop: &AtomicBool,
    report: &mut dyn FnMut(LiveScanUpdate),
) -> Result<(), String> {
    let mut memory = LiveScanMemory::default();
    let mut input = input.clone();
    input.within_bars = None;
    let mut seen_saves = None;
    while !stop.load(Ordering::Acquire) {
        // Read in this order: a feed that ended after its state was read is
        // looked at again, and one that ended before has made its last save.
        let ended = !session.is_running();
        let saves = session.status().saves;
        let targets: Vec<IntradayScanTarget> = session
            .symbols()
            .into_iter()
            .map(|(exchange, symbol)| IntradayScanTarget { exchange, symbol })
            .collect();
        // A feed has no symbols until it has started.
        if !targets.is_empty() && (seen_saves != Some(saves) || ended) {
            input.targets = Some(targets);
            let clock = if ended {
                ScanClock::Wall(chrono::Utc::now().timestamp_micros())
            } else {
                ScanClock::Targets
            };
            let found =
                run_intraday_scan(folder, connect, &input, clock, workers, stop, &mut |_| {})?;
            if found.cancelled {
                return Ok(());
            }
            check_complete(&found)?;
            seen_saves = Some(saves);
            report(memory.take(found, saves, ended));
        }
        if ended {
            return Ok(());
        }
        std::thread::sleep(look_every);
    }
    Ok(())
}

#[cfg(test)]
#[path = "live_scan_tests.rs"]
mod tests;
