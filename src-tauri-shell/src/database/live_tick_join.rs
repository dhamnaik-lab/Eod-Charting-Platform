// The live tick log joins the tick store (scanner roadmap, phase 9).
//
// Record: docs/changes/2026-12-22_IST_SCN_PHASE9_LIVE_TICK_LOG.md.
//
// A join reads a log file from its start and hands its trades to the CSV
// import's own merge, as if the file so far were a CSV file. The rule for
// equal trades is the import's: the store holds as many copies of a trade as
// the file that has the most of them. So a join that is repeated, or that was
// stopped by a kill, adds nothing twice, and the day files are byte for byte
// the ones an import of the same rows writes.
//
// Only the symbol days that got a trade since the last join are merged.
//
// The gaps a feed reported are kept in `intraday_feed_gaps`, one row for each
// symbol and gap, until a backfill fills them.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

use eod_plugin_sdk::live_feed::{LiveFeedInfoV1, LiveFeedKindV1};
use rusqlite::{params, Connection};

use super::intraday_format::MICROS_PER_MINUTE;
use super::intraday_partial_minutes::note_partial_minutes;
use super::intraday_store::{replace_file, tick_day_number};
use super::intraday_tick_csv::ParsedTick;
use super::intraday_tick_import::{join_live_ticks, LiveTickJoin, TickImportLimits};
use super::live_tick_log::{
    live_log_files, read_live_log, read_live_log_feed, side_flags, GapEvent, LiveLogLock, LogEnd,
    LogFrame,
};

/// What one join did.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct LiveJoinReport {
    /// Trades of the log that were not joined before.
    pub trades_read: u64,
    /// Trades the store did not have yet.
    pub trades_stored: u64,
    pub day_files_written: u64,
    pub gaps_changed: bool,
    /// The log file is damaged in the middle. Its trades up to there are
    /// joined; the rest cannot be read.
    pub damaged: bool,
}

/// Joins what a log file holds between `from` and `length` with the tick
/// store. `from` is where the last join of the same file ended, or 0. With
/// `ends`, nothing more is written to the file.
///
/// The caller must not hold the price-store operation lock.
pub fn join_live_log(
    database_folder: &Path,
    connection: &Connection,
    path: &Path,
    from: u64,
    length: Option<u64>,
    ends: bool,
) -> Result<LiveJoinReport, String> {
    let mut feed: Option<LiveFeedInfoV1> = None;
    let mut seen = SeenTimes::default();
    let mut touched: HashSet<(u32, i64)> = HashSet::new();
    let mut gaps: Vec<GapEvent> = Vec::new();
    let mut report = LiveJoinReport::default();
    let end = read_live_log(path, length, &mut |at, frame| {
        match frame {
            LogFrame::Feed(info) => feed = Some(info),
            LogFrame::Trades(trades) => {
                for logged in &trades {
                    seen.add(
                        logged.carried,
                        logged.trade.symbol_index,
                        logged.trade.time_us,
                    );
                }
                if at < from {
                    return Ok(());
                }
                for logged in trades.iter().filter(|logged| !logged.carried) {
                    report.trades_read += 1;
                    touched.insert((
                        logged.trade.symbol_index,
                        tick_day_number(logged.trade.time_us),
                    ));
                }
            }
            LogFrame::Gap(event) if at >= from => gaps.push(event),
            LogFrame::Gap(_) | LogFrame::End => {}
        }
        Ok(())
    })?;
    report.damaged = matches!(end, LogEnd::Damaged { .. });
    let Some(feed) = feed else {
        // A kill while the file was being started: it holds no trade yet.
        return Ok(report);
    };
    if touched
        .iter()
        .any(|&(symbol, _)| symbol as usize >= feed.symbols.len())
    {
        return Err(format!(
            "The live log {} names a symbol its feed does not have. It is left as it is.",
            path.display()
        ));
    }
    // Before the ticks: with them the bars are built, and a bar of the broker
    // that is there for such a minute already must not give way.
    if feed.kind == LiveFeedKindV1::Live {
        note_partial_minutes(connection, &seen.partial(&feed, ends))?;
    }
    let exchanges: BTreeSet<&str> = touched
        .iter()
        .map(|&(symbol, _)| feed.symbols[symbol as usize].exchange.as_str())
        .collect();
    for exchange in exchanges {
        let joined = join_live_ticks(
            database_folder,
            connection,
            &LiveTickJoin {
                exchange,
                utc_offset_minutes: feed.utc_offset_minutes,
                size_decimals: feed.size_decimals,
            },
            &TickImportLimits::default(),
            &mut |push| {
                read_live_log(path, length, &mut |_, frame| {
                    let LogFrame::Trades(trades) = frame else {
                        return Ok(());
                    };
                    for logged in &trades {
                        let trade = &logged.trade;
                        let day = tick_day_number(trade.time_us);
                        if !touched.contains(&(trade.symbol_index, day)) {
                            continue;
                        }
                        let named = &feed.symbols[trade.symbol_index as usize];
                        if named.exchange != exchange {
                            continue;
                        }
                        push(ParsedTick {
                            symbol: named.symbol.clone(),
                            time_us: trade.time_us,
                            price: trade.price,
                            size: trade.size,
                            side: side_flags(trade.side),
                        })?;
                    }
                    Ok(())
                })
                .map(|_| ())
            },
        )?;
        report.trades_stored += joined.rows_stored;
        report.day_files_written += joined.partitions_written;
    }
    report.gaps_changed = record_gaps(connection, &feed, &gaps)?;
    Ok(report)
}

/// The first and the last time of each symbol in a log file. A file belongs to
/// one connection: a new one starts a new file.
#[derive(Default)]
struct SeenTimes {
    times: HashMap<u32, (i64, i64)>,
    /// The file goes on for one that became too long. Its first minutes are
    /// whole then, together with those of the file before.
    goes_on: bool,
}

impl SeenTimes {
    fn add(&mut self, carried: bool, symbol: u32, time_us: i64) {
        self.goes_on |= carried;
        let times = self.times.entry(symbol).or_insert((time_us, time_us));
        times.0 = times.0.min(time_us);
        times.1 = times.1.max(time_us);
    }

    /// The minutes that the feed saw only a part of. In the first one of a
    /// symbol, what traded before its first price is not known. In the last
    /// one of the feed, what came after the end is not.
    fn partial<'a>(&self, feed: &'a LiveFeedInfoV1, ends: bool) -> Vec<(&'a str, &'a str, i64)> {
        let minute = |time_us: i64| time_us.div_euclid(MICROS_PER_MINUTE);
        let newest = self.times.values().map(|(_, last)| *last).max();
        let mut partial = Vec::new();
        for (symbol, (first, last)) in &self.times {
            let Some(named) = feed.symbols.get(*symbol as usize) else {
                continue;
            };
            let mut note = |time| partial.push((&*named.exchange, &*named.symbol, time));
            if !self.goes_on {
                note(*first);
            }
            if ends && newest.map(minute) == Some(minute(*last)) {
                note(*last);
            }
        }
        partial
    }
}

fn ensure_gap_table(connection: &Connection) -> Result<(), String> {
    connection
        .execute_batch(
            "
            CREATE TABLE IF NOT EXISTS intraday_feed_gaps (
              exchange TEXT NOT NULL,
              symbol TEXT NOT NULL,
              start_us INTEGER NOT NULL,
              end_us INTEGER,
              filled_at TEXT,
              feed_id TEXT NOT NULL,
              PRIMARY KEY (exchange, symbol, start_us)
            );
            ",
        )
        .map_err(|error| format!("Cannot create the table of live gaps: {error}"))
}

/// Stores the gaps a feed reported, for every symbol of the feed. Storing the
/// same events again changes nothing.
fn record_gaps(
    connection: &Connection,
    feed: &LiveFeedInfoV1,
    events: &[GapEvent],
) -> Result<bool, String> {
    if events.is_empty() {
        return Ok(false);
    }
    let failed = |error: rusqlite::Error| format!("Cannot store the live gaps: {error}");
    ensure_gap_table(connection)?;
    let transaction = connection.unchecked_transaction().map_err(failed)?;
    let mut changed = 0;
    for event in events {
        for named in &feed.symbols {
            changed += match *event {
                GapEvent::Started { start_us } => transaction.execute(
                    "INSERT OR IGNORE INTO intraday_feed_gaps (exchange, symbol, start_us, feed_id)
                     VALUES (?1, ?2, ?3, ?4)",
                    params![named.exchange, named.symbol, start_us, feed.feed_id],
                ),
                GapEvent::Ended { end_us } => transaction.execute(
                    "UPDATE intraday_feed_gaps SET end_us = ?4
                     WHERE exchange = ?1 AND symbol = ?2 AND feed_id = ?3
                       AND end_us IS NULL AND start_us <= ?4",
                    params![named.exchange, named.symbol, feed.feed_id, end_us],
                ),
                GapEvent::Filled { start_us, end_us } => transaction.execute(
                    "UPDATE intraday_feed_gaps SET filled_at = datetime('now')
                     WHERE exchange = ?1 AND symbol = ?2 AND filled_at IS NULL
                       AND start_us >= ?3 AND end_us <= ?4",
                    params![named.exchange, named.symbol, start_us, end_us],
                ),
            }
            .map_err(failed)?;
        }
    }
    transaction.commit().map_err(failed)?;
    Ok(changed > 0)
}

fn has_gap_table(connection: &Connection) -> Result<bool, String> {
    connection
        .query_row(
            "SELECT EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'intraday_feed_gaps')",
            [],
            |row| row.get(0),
        )
        .map_err(|error| format!("Cannot read the live gaps: {error}"))
}

/// Whether trades may be missing between two times (the end not included), so
/// that a bar of that time is not to be trusted yet.
pub fn has_open_gap(
    connection: &Connection,
    exchange: &str,
    symbol: &str,
    start_us: i64,
    end_us: i64,
) -> Result<bool, String> {
    if !has_gap_table(connection)? {
        return Ok(false);
    }
    connection
        .query_row(
            "SELECT EXISTS (
               SELECT 1 FROM intraday_feed_gaps
               WHERE exchange = ?1 AND symbol = ?2 AND filled_at IS NULL
                 AND start_us < ?4 AND (end_us IS NULL OR end_us > ?3))",
            params![exchange, symbol, start_us, end_us],
            |row| row.get(0),
        )
        .map_err(|error| format!("Cannot read the live gaps: {error}"))
}

/// Marks the gaps of a symbol within a period as filled. How many there were.
pub(super) fn fill_gaps(
    connection: &Connection,
    exchange: &str,
    symbol: &str,
    from_us: i64,
    to_us: i64,
) -> Result<usize, String> {
    if !has_gap_table(connection)? {
        return Ok(0);
    }
    connection
        .execute(
            "UPDATE intraday_feed_gaps SET filled_at = datetime('now')
             WHERE exchange = ?1 AND symbol = ?2 AND filled_at IS NULL
               AND start_us >= ?3 AND end_us <= ?4",
            params![exchange, symbol, from_us, to_us],
        )
        .map_err(|error| format!("Cannot update the live gaps: {error}"))
}

/// Removes the gaps of a symbol whose intraday data was deleted.
pub(super) fn delete_gaps(
    connection: &Connection,
    exchange: &str,
    symbol: &str,
) -> Result<(), String> {
    if has_gap_table(connection)? {
        connection
            .execute(
                "DELETE FROM intraday_feed_gaps WHERE exchange = ?1 AND symbol = ?2",
                params![exchange, symbol],
            )
            .map_err(|error| format!("Cannot update the live gaps: {error}"))?;
    }
    Ok(())
}

/// Whether a log that is not joined yet belongs to a feed with this symbol.
pub(super) fn symbol_waits_in_log(
    database_folder: &Path,
    exchange: &str,
    symbol: &str,
) -> Result<bool, String> {
    Ok(live_log_files(database_folder)?.iter().any(|path| {
        read_live_log_feed(path).is_some_and(|feed| {
            feed.symbols
                .iter()
                .any(|named| named.exchange == exchange && named.symbol == symbol)
        })
    }))
}

/// Puts a log away that was joined as far as it can be read. A whole one is
/// removed; a damaged one is kept under another name.
pub(super) fn retire_live_log(path: &Path, damaged: bool) -> Result<(), String> {
    if damaged {
        let mut name = path.as_os_str().to_owned();
        name.push(".damaged");
        crate::runtime::log_data_path_event(
            "WARN",
            &format!("live-tick-log-damaged: {}", path.display()),
        );
        return replace_file(path, &PathBuf::from(name));
    }
    fs::remove_file(path)
        .map_err(|error| format!("Cannot remove the live log {}: {error}", path.display()))
}

/// What saving the waiting logs of a database did.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct WaitingLogsReport {
    pub logs_saved: u64,
    pub trades_read: u64,
    pub trades_stored: u64,
    pub damaged_logs: u64,
}

/// Joins every log a stopped or killed feed left behind.
///
/// The caller must not hold the price-store operation lock.
pub fn save_waiting_live_logs(
    database_folder: &Path,
    connection: &Connection,
) -> Result<WaitingLogsReport, String> {
    let mut report = WaitingLogsReport::default();
    if live_log_files(database_folder)?.is_empty() {
        return Ok(report);
    }
    let _lock = LiveLogLock::acquire(database_folder)?;
    // Listed again: the feed that held the lock may have joined some of them.
    for path in live_log_files(database_folder)? {
        let joined = join_live_log(database_folder, connection, &path, 0, None, true)?;
        retire_live_log(&path, joined.damaged)?;
        report.logs_saved += 1;
        report.trades_read += joined.trades_read;
        report.trades_stored += joined.trades_stored;
        report.damaged_logs += u64::from(joined.damaged);
    }
    Ok(report)
}

#[cfg(test)]
#[path = "live_tick_join_tests.rs"]
pub(crate) mod tests;
