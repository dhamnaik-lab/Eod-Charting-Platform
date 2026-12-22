// The replay feed (scanner roadmap, phase 9).
//
// Plays one stored day of trades again through the live feed contract, at the
// speed it happened, ten times faster, or as fast as it can be stored. It is
// the first feed there is: it needs no broker, no sign-in and no network, and
// what comes out can be compared with what went in.
//
// The day files are only read. Trades of several symbols come in the order of
// their times, as a provider sends them.

use std::cmp::Reverse;
use std::collections::BinaryHeap;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use eod_plugin_sdk::live_feed::{
    LiveFeedInfoV1, LiveFeedKindV1, LiveFeedSinkV1, LiveFeedV1, LiveSequenceScopeV1, LiveSideV1,
    LiveSymbolV1, LiveTradeV1, LIVE_MAX_TRADES_PER_CALL,
};
use eod_plugin_sdk::v1::{PluginError, PluginResult};
use serde::{Deserialize, Serialize};

use super::intraday_format::{TickRecord, TICK_SIDE_BUY, TICK_SIDE_MASK, TICK_SIDE_SELL};
use super::intraday_store::{tick_partition_names, tick_partition_path};
use super::intraday_tick_csv::TICK_CSV_PRICE_SCALE;
use super::intraday_tick_stream::TickFileStream;

const READ_RECORDS: usize = 4_096;
const HEARTBEAT: Duration = Duration::from_secs(1);
const LONGEST_SLEEP: Duration = Duration::from_millis(50);

/// The most symbols one replay plays.
pub const REPLAY_MAX_SYMBOLS: usize = 50;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum ReplaySpeed {
    /// As it happened.
    #[serde(rename = "1x")]
    AsItHappened,
    #[serde(rename = "10x")]
    TenTimes,
    /// As fast as the trades can be stored.
    #[serde(rename = "full")]
    Full,
}

impl ReplaySpeed {
    /// How long after its start a replay sends a trade that happened
    /// `elapsed_us` after the first one. `None` means at once.
    fn due(self, elapsed_us: i64) -> Option<Duration> {
        let elapsed_us = u64::try_from(elapsed_us).unwrap_or(0);
        match self {
            ReplaySpeed::AsItHappened => Some(Duration::from_micros(elapsed_us)),
            ReplaySpeed::TenTimes => Some(Duration::from_micros(elapsed_us / 10)),
            ReplaySpeed::Full => None,
        }
    }
}

/// What to play and where to store it. Every name is already checked.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ReplayRequest {
    pub exchange: String,
    pub symbols: Vec<String>,
    /// The UTC day.
    pub day_number: i64,
    pub speed: ReplaySpeed,
    /// The exchange name the trades are stored under.
    pub save_as_exchange: String,
    /// The market time zone of the database.
    pub utc_offset_minutes: i16,
}

#[derive(Debug)]
pub struct ReplayFeed {
    info: LiveFeedInfoV1,
    files: Vec<PathBuf>,
    total: u64,
    speed: ReplaySpeed,
}

/// One day file on its way through the replay.
struct Cursor {
    stream: TickFileStream,
    records: Vec<TickRecord>,
    at: usize,
}

impl Cursor {
    fn open(path: &Path) -> Result<Option<Self>, String> {
        let Some(stream) = TickFileStream::open(path)? else {
            return Ok(None);
        };
        Ok(Some(Self {
            stream,
            records: Vec::new(),
            at: 0,
        }))
    }

    /// The next trade, without taking it. `None` at the end of the file.
    fn peek(&mut self) -> Result<Option<TickRecord>, String> {
        if self.at == self.records.len() {
            self.at = 0;
            if !self.stream.next_part(READ_RECORDS, &mut self.records)? {
                return Ok(None);
            }
        }
        Ok(self.records.get(self.at).copied())
    }
}

impl ReplayFeed {
    /// Opens the day files and checks every trade and checksum in them, so a
    /// damaged file is refused before the first trade is sent.
    pub fn open(database_folder: &Path, request: &ReplayRequest) -> Result<Self, String> {
        let (_, day) = tick_partition_names(request.day_number)?;
        if request.symbols.is_empty() || request.symbols.len() > REPLAY_MAX_SYMBOLS {
            return Err(format!("Name 1 to {REPLAY_MAX_SYMBOLS} symbols to replay."));
        }
        let mut files = Vec::with_capacity(request.symbols.len());
        let mut size_scale = None;
        let mut total = 0;
        for symbol in &request.symbols {
            let path = tick_partition_path(
                database_folder,
                &request.exchange,
                symbol,
                request.day_number,
            )?;
            let Some(mut cursor) = Cursor::open(&path)? else {
                return Err(format!(
                    "{symbol} on {} has no stored ticks for the UTC day {day}.",
                    request.exchange
                ));
            };
            let spec = &cursor.stream.header().spec;
            if spec.price_scale != TICK_CSV_PRICE_SCALE {
                return Err(format!(
                    "{symbol} is stored with another price scale and cannot be replayed."
                ));
            }
            if *size_scale.get_or_insert(spec.size_scale) != spec.size_scale {
                return Err(
                    "These symbols are stored with different size decimals. Replay them one at a time."
                        .to_string(),
                );
            }
            total += cursor.stream.header().record_count;
            while cursor.stream.next_part(READ_RECORDS, &mut cursor.records)? {}
            files.push(path);
        }
        Ok(Self {
            info: LiveFeedInfoV1 {
                feed_id: "core-replay".to_string(),
                name: format!("Replay of {day}"),
                kind: LiveFeedKindV1::Replay,
                symbols: request
                    .symbols
                    .iter()
                    .map(|symbol| LiveSymbolV1 {
                        exchange: request.save_as_exchange.clone(),
                        symbol: symbol.clone(),
                    })
                    .collect(),
                utc_offset_minutes: request.utc_offset_minutes,
                time_precision_us: 1,
                size_decimals: size_scale.unwrap_or(1).checked_ilog10().unwrap_or(0),
                // A stored tick file numbers its trades only within a microsecond.
                sequence: LiveSequenceScopeV1::None,
                heartbeat_ms: HEARTBEAT.as_millis() as u64,
            },
            files,
            total,
            speed: request.speed,
        })
    }

    /// Waits until `due` after `started`. False when the feed is to stop.
    fn wait(
        &self,
        sink: &dyn LiveFeedSinkV1,
        started: Instant,
        due: Duration,
        heartbeat: &mut Instant,
    ) -> PluginResult<bool> {
        loop {
            if sink.stop_requested() {
                return Ok(false);
            }
            let left = due.saturating_sub(started.elapsed());
            if left.is_zero() {
                return Ok(true);
            }
            if heartbeat.elapsed() >= HEARTBEAT {
                sink.heartbeat()?;
                *heartbeat = Instant::now();
            }
            std::thread::sleep(left.min(LONGEST_SLEEP));
        }
    }
}

fn unreadable(error: String) -> PluginError {
    PluginError::new("LIVE_REPLAY_UNREADABLE", error)
}

impl LiveFeedV1 for ReplayFeed {
    fn info(&self) -> &LiveFeedInfoV1 {
        &self.info
    }

    fn run(&mut self, sink: &dyn LiveFeedSinkV1) -> PluginResult<()> {
        let mut cursors = Vec::with_capacity(self.files.len());
        let mut next = BinaryHeap::with_capacity(self.files.len());
        for (index, path) in self.files.iter().enumerate() {
            let mut cursor = Cursor::open(path)
                .map_err(unreadable)?
                .ok_or_else(|| unreadable(format!("{} is gone.", path.display())))?;
            if let Some(record) = cursor.peek().map_err(unreadable)? {
                next.push(Reverse((record.time_us, index)));
            }
            cursors.push(cursor);
        }
        let started = Instant::now();
        let mut heartbeat = started;
        let mut first_us = None;
        let mut sent = 0u64;
        let mut batch: Vec<LiveTradeV1> = Vec::with_capacity(LIVE_MAX_TRADES_PER_CALL);
        while let Some(Reverse((time_us, index))) = next.pop() {
            let elapsed_us = time_us - *first_us.get_or_insert(time_us);
            let due = self.speed.due(elapsed_us);
            let early = due.is_some_and(|due| started.elapsed() < due);
            if !batch.is_empty() && (early || batch.len() == LIVE_MAX_TRADES_PER_CALL) {
                sink.trades(&batch)?;
                sent += batch.len() as u64;
                batch.clear();
                sink.progress(sent, self.total);
                heartbeat = Instant::now();
            }
            if sink.stop_requested() {
                return Ok(());
            }
            if let Some(due) = due.filter(|_| early) {
                if !self.wait(sink, started, due, &mut heartbeat)? {
                    return Ok(());
                }
            }
            let cursor = &mut cursors[index];
            let record = cursor
                .peek()
                .map_err(unreadable)?
                .ok_or_else(|| unreadable("A replayed day ended early.".to_string()))?;
            cursor.at += 1;
            batch.push(LiveTradeV1 {
                symbol_index: index as u32,
                time_us: record.time_us,
                price: record.price,
                size: record.size,
                side: match record.flags & TICK_SIDE_MASK {
                    TICK_SIDE_BUY => LiveSideV1::Buy,
                    TICK_SIDE_SELL => LiveSideV1::Sell,
                    _ => LiveSideV1::Unknown,
                },
                sequence: None,
            });
            if let Some(record) = cursor.peek().map_err(unreadable)? {
                next.push(Reverse((record.time_us, index)));
            }
        }
        sink.trades(&batch)?;
        sink.progress(sent + batch.len() as u64, self.total);
        Ok(())
    }
}

#[cfg(test)]
#[path = "live_feed_replay_tests.rs"]
mod tests;
