// The live tick log (scanner roadmap, phase 9).
//
// Record: docs/changes/2026-12-22_IST_SCN_PHASE9_LIVE_TICK_LOG.md.
//
// Every trade of a running feed is written here before anything else is done
// with it. A day file is written whole each time it changes, so it cannot
// take trades one by one; the log can. From time to time `live_tick_join.rs`
// joins the log with the tick store, and a log that was joined is removed.
//
// - Folder: <db>/intraday/live_log/. One log file is one delivery of a feed:
//   within it, equal trades are separate trades, as rows of one CSV file are.
// - A log file is only ever appended to, and only by the thread that owns it.
//   It starts with a header and the feed's own description, so it can be
//   joined on its own after the app was killed.
// - What is appended is a frame: length, kind, checksum and content, written
//   with one call. After a kill, the last frame may be cut short. Reading
//   stops there; every frame before it is whole.
// - The log takes no price-store operation lock. Nothing else writes in its
//   folder, so an import that runs for minutes does not stop it.
// - `in-use.lock` in the same folder is held by whoever writes or joins the
//   logs, so a second window of the app never joins a log that still grows.

use std::collections::{HashMap, VecDeque};
use std::fs::{self, File, OpenOptions, TryLockError};
use std::io::{BufReader, ErrorKind, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

use eod_plugin_sdk::live_feed::{
    LiveFeedInfoV1, LiveSideV1, LiveTradeV1, LIVE_MAX_TRADES_PER_CALL,
};

use super::intraday_format::{
    Crc32, MICROS_PER_SECOND, TICK_SIDE_BUY, TICK_SIDE_MASK, TICK_SIDE_SELL,
};
use super::intraday_store::INTRADAY_ROOT_DIR;
use super::storage_paths;

pub const INTRADAY_LIVE_LOG_DIR: &str = "live_log";
pub const LIVE_LOG_EXTENSION: &str = "tlg";
const LIVE_LOG_LOCK_FILE: &str = "in-use.lock";

const LOG_MAGIC: &[u8; 4] = b"TLG1";
const LOG_VERSION: u16 = 1;
const LOG_HEADER_SIZE: usize = 32;
const LOG_HEADER_CRC_OFFSET: usize = 28;
const FRAME_HEAD_SIZE: usize = 12;
const TRADE_SIZE: usize = 40;
const TRADES_HEAD_SIZE: usize = 8;

const FRAME_FEED: u8 = 1;
const FRAME_TRADES: u8 = 2;
const FRAME_GAP: u8 = 3;
const FRAME_END: u8 = 4;

/// The first frame holds the names of every symbol, so it may be larger than
/// a frame of trades.
const MAX_FRAME_CONTENT: usize = 16 * 1024 * 1024;
/// The largest frame a kill can cut short.
const MAX_TAIL_FRAME: u64 =
    (FRAME_HEAD_SIZE + TRADES_HEAD_SIZE + LIVE_MAX_TRADES_PER_CALL * TRADE_SIZE) as u64;

/// The trade is also in the log file before this one: it was copied so that a
/// later equal trade of the same time is seen to be another trade.
const TRADE_CARRIED: u32 = 1 << 8;
const TRADE_HAS_SEQUENCE: u32 = 1 << 9;

/// How far back trades are copied into the next file of the same delivery.
const CARRIED_US: i64 = 30 * MICROS_PER_SECOND;

/// One trade as the log holds it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct LoggedTrade {
    pub trade: LiveTradeV1,
    pub carried: bool,
}

/// What happened to the connection.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GapEvent {
    Started { start_us: i64 },
    Ended { end_us: i64 },
    Filled { start_us: i64, end_us: i64 },
}

/// One frame of a log file.
#[derive(Debug, PartialEq)]
pub enum LogFrame {
    Feed(LiveFeedInfoV1),
    Trades(Vec<LoggedTrade>),
    Gap(GapEvent),
    /// The feed was stopped, or came to its end, and nothing is missing.
    End,
}

/// How reading a log file ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LogEnd {
    /// Every byte belongs to a whole frame.
    Whole,
    /// The last frame was cut short, as a kill does. Nothing else is wrong.
    CutShort { at: u64 },
    /// A frame in the middle is not what was written.
    Damaged { at: u64 },
}

pub fn side_flags(side: LiveSideV1) -> u32 {
    match side {
        LiveSideV1::Unknown => 0,
        LiveSideV1::Buy => TICK_SIDE_BUY,
        LiveSideV1::Sell => TICK_SIDE_SELL,
    }
}

fn side_of(flags: u32) -> LiveSideV1 {
    match flags & TICK_SIDE_MASK {
        TICK_SIDE_BUY => LiveSideV1::Buy,
        TICK_SIDE_SELL => LiveSideV1::Sell,
        _ => LiveSideV1::Unknown,
    }
}

/// The folder of the live logs. Nothing is created.
pub fn live_log_directory(database_folder: &Path) -> Result<PathBuf, String> {
    storage_paths::directory(database_folder, &[INTRADAY_ROOT_DIR, INTRADAY_LIVE_LOG_DIR])
}

/// The log files in the folder, oldest first.
pub fn live_log_files(database_folder: &Path) -> Result<Vec<PathBuf>, String> {
    let directory = live_log_directory(database_folder)?;
    let describe =
        |error: std::io::Error| format!("Cannot read the folder {}: {error}", directory.display());
    let entries = match fs::read_dir(&directory) {
        Ok(entries) => entries,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(describe(error)),
    };
    let mut files = Vec::new();
    for entry in entries {
        let entry = entry.map_err(describe)?;
        let is_log = Path::new(&entry.file_name())
            .extension()
            .is_some_and(|extension| extension == LIVE_LOG_EXTENSION);
        if is_log && entry.file_type().map_err(describe)?.is_file() {
            files.push(entry.path());
        }
    }
    files.sort();
    Ok(files)
}

/// Held while the logs of a database are written or joined.
#[derive(Debug)]
pub struct LiveLogLock {
    _file: File,
}

impl LiveLogLock {
    /// Creates the log folder and takes its lock. An error means that a feed
    /// runs, or that waiting trades are being saved, here or in another
    /// window of the app.
    pub fn acquire(database_folder: &Path) -> Result<Self, String> {
        let directory = live_log_directory(database_folder)?;
        fs::create_dir_all(&directory)
            .map_err(|error| format!("Cannot create {}: {error}", directory.display()))?;
        let path = storage_paths::file(&directory, LIVE_LOG_LOCK_FILE)?;
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(&path)
            .map_err(|error| format!("Cannot open {}: {error}", path.display()))?;
        match file.try_lock() {
            Ok(()) => Ok(Self { _file: file }),
            Err(TryLockError::WouldBlock) => Err(
                "A live feed of this database is running, or its waiting ticks are being saved. Stop it, or try again when it finishes."
                    .to_string(),
            ),
            Err(TryLockError::Error(error)) => {
                Err(format!("Cannot lock {}: {error}", path.display()))
            }
        }
    }
}

fn frame(kind: u8, content: &[u8]) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(FRAME_HEAD_SIZE + content.len());
    bytes.extend_from_slice(&(content.len() as u32).to_le_bytes());
    bytes.extend_from_slice(&[kind, 0, 0, 0]);
    let mut crc = Crc32::new();
    crc.update(&bytes);
    crc.update(content);
    bytes.extend_from_slice(&crc.finish().to_le_bytes());
    bytes.extend_from_slice(content);
    bytes
}

fn trades_content(arrival_us: i64, trades: &[LoggedTrade]) -> Vec<u8> {
    let mut content = Vec::with_capacity(TRADES_HEAD_SIZE + trades.len() * TRADE_SIZE);
    content.extend_from_slice(&arrival_us.to_le_bytes());
    for LoggedTrade { trade, carried } in trades {
        let mut flags = side_flags(trade.side);
        if *carried {
            flags |= TRADE_CARRIED;
        }
        if trade.sequence.is_some() {
            flags |= TRADE_HAS_SEQUENCE;
        }
        content.extend_from_slice(&trade.symbol_index.to_le_bytes());
        content.extend_from_slice(&flags.to_le_bytes());
        content.extend_from_slice(&trade.time_us.to_le_bytes());
        content.extend_from_slice(&trade.price.to_le_bytes());
        content.extend_from_slice(&trade.size.to_le_bytes());
        content.extend_from_slice(&trade.sequence.unwrap_or(0).to_le_bytes());
    }
    content
}

fn word(bytes: &[u8]) -> [u8; 8] {
    let mut raw = [0u8; 8];
    raw.copy_from_slice(&bytes[..8]);
    raw
}

fn half(bytes: &[u8]) -> [u8; 4] {
    let mut raw = [0u8; 4];
    raw.copy_from_slice(&bytes[..4]);
    raw
}

/// Reads the content of a frame whose checksum was right. `None` means that
/// this version did not write it.
fn read_frame(kind: u8, content: &[u8]) -> Option<LogFrame> {
    match kind {
        FRAME_FEED => serde_json::from_slice(content).ok().map(LogFrame::Feed),
        FRAME_TRADES => {
            let trades = content.get(TRADES_HEAD_SIZE..)?;
            if trades.len() % TRADE_SIZE != 0 {
                return None;
            }
            Some(LogFrame::Trades(
                trades
                    .chunks_exact(TRADE_SIZE)
                    .map(|raw| {
                        let flags = u32::from_le_bytes(half(&raw[4..]));
                        let sequence = u64::from_le_bytes(word(&raw[32..]));
                        LoggedTrade {
                            trade: LiveTradeV1 {
                                symbol_index: u32::from_le_bytes(half(raw)),
                                time_us: i64::from_le_bytes(word(&raw[8..])),
                                price: i64::from_le_bytes(word(&raw[16..])),
                                size: u64::from_le_bytes(word(&raw[24..])),
                                side: side_of(flags),
                                sequence: (flags & TRADE_HAS_SEQUENCE != 0).then_some(sequence),
                            },
                            carried: flags & TRADE_CARRIED != 0,
                        }
                    })
                    .collect(),
            ))
        }
        FRAME_GAP if content.len() == 24 => {
            let first = i64::from_le_bytes(word(&content[8..]));
            let second = i64::from_le_bytes(word(&content[16..]));
            match u64::from_le_bytes(word(content)) {
                1 => Some(GapEvent::Started { start_us: first }),
                2 => Some(GapEvent::Ended { end_us: first }),
                3 => Some(GapEvent::Filled {
                    start_us: first,
                    end_us: second,
                }),
                _ => None,
            }
            .map(LogFrame::Gap)
        }
        FRAME_END if content.is_empty() => Some(LogFrame::End),
        _ => None,
    }
}

/// Fills `buffer` as far as the file goes and returns how much that was.
fn read_up_to(reader: &mut impl Read, buffer: &mut [u8]) -> std::io::Result<usize> {
    let mut filled = 0;
    while filled < buffer.len() {
        match reader.read(&mut buffer[filled..]) {
            Ok(0) => break,
            Ok(count) => filled += count,
            Err(error) if error.kind() == ErrorKind::Interrupted => {}
            Err(error) => return Err(error),
        }
    }
    Ok(filled)
}

/// Reads a log file frame by frame and gives each frame to `visit` with the
/// place it starts at. `length` is how far a log that still grows is to be
/// read; without it the file is read to its end.
///
/// An error means that the file could not be read or is not a log this
/// version knows, or it is an error of `visit`. A frame that is cut short or
/// damaged is not an error: everything before it was given to `visit`, and the
/// answer says where reading ended.
pub fn read_live_log(
    path: &Path,
    length: Option<u64>,
    visit: &mut dyn FnMut(u64, LogFrame) -> Result<(), String>,
) -> Result<LogEnd, String> {
    let unreadable =
        |error: std::io::Error| format!("Cannot read the live log {}: {error}", path.display());
    let file = File::open(path).map_err(unreadable)?;
    let on_disk = file.metadata().map_err(unreadable)?.len();
    let end = length.map_or(on_disk, |length| length.min(on_disk));
    let mut reader = BufReader::with_capacity(1 << 18, file.take(end));

    let mut head = [0u8; LOG_HEADER_SIZE];
    if read_up_to(&mut reader, &mut head).map_err(unreadable)? < LOG_HEADER_SIZE {
        return Ok(LogEnd::CutShort { at: 0 });
    }
    let mut crc = Crc32::new();
    crc.update(&head[..LOG_HEADER_CRC_OFFSET]);
    if &head[..4] != LOG_MAGIC || crc.finish().to_le_bytes() != head[LOG_HEADER_CRC_OFFSET..] {
        return Ok(LogEnd::Damaged { at: 0 });
    }
    let version = u16::from_le_bytes([head[4], head[5]]);
    if version != LOG_VERSION {
        return Err(format!(
            "The live log {} was written by a newer version of the app (log version {version}). It is left as it is.",
            path.display()
        ));
    }

    let mut at = LOG_HEADER_SIZE as u64;
    let mut content = Vec::new();
    while at < end {
        let mut frame_head = [0u8; FRAME_HEAD_SIZE];
        let left = end - at;
        if read_up_to(&mut reader, &mut frame_head).map_err(unreadable)? < FRAME_HEAD_SIZE {
            return Ok(LogEnd::CutShort { at });
        }
        let size = u32::from_le_bytes(half(&frame_head)) as usize;
        if (FRAME_HEAD_SIZE + size) as u64 > left {
            // Longer than what is left: cut short, unless more is left than a
            // frame can be long. The feed's own frame may be longer.
            let first = at == LOG_HEADER_SIZE as u64;
            return Ok(if left <= MAX_TAIL_FRAME || first {
                LogEnd::CutShort { at }
            } else {
                LogEnd::Damaged { at }
            });
        }
        if size > MAX_FRAME_CONTENT {
            return Ok(LogEnd::Damaged { at });
        }
        content.resize(size, 0);
        reader.read_exact(&mut content).map_err(unreadable)?;
        let mut crc = Crc32::new();
        crc.update(&frame_head[..8]);
        crc.update(&content);
        let whole = crc.finish().to_le_bytes() == frame_head[8..];
        let read = if whole {
            read_frame(frame_head[4], &content)
        } else {
            None
        };
        let frame_end = at + (FRAME_HEAD_SIZE + size) as u64;
        let Some(read) = read else {
            if whole {
                return Err(format!(
                    "The live log {} holds something this version of the app does not know. It is left as it is.",
                    path.display()
                ));
            }
            // A power cut can leave a last frame of the right length whose
            // content never reached the disk.
            return Ok(if frame_end == end {
                LogEnd::CutShort { at }
            } else {
                LogEnd::Damaged { at }
            });
        };
        visit(at, read)?;
        at = frame_end;
    }
    Ok(LogEnd::Whole)
}

/// The feed a log file belongs to, when that can still be read.
pub fn read_live_log_feed(path: &Path) -> Option<LiveFeedInfoV1> {
    let mut feed = None;
    // The first frame is enough: the error only ends the reading.
    let _ = read_live_log(path, None, &mut |_, frame| {
        if let LogFrame::Feed(info) = frame {
            feed = Some(info);
        }
        Err(String::new())
    });
    feed
}

/// The log file a feed writes to.
#[derive(Debug)]
pub struct LiveLogWriter {
    path: PathBuf,
    file: File,
    length: u64,
    synced: bool,
    /// The newest time of each symbol and its trades of the time just before,
    /// for the next file of the same delivery.
    recent: HashMap<u32, (i64, VecDeque<LiveTradeV1>)>,
}

impl LiveLogWriter {
    /// Starts a log file. `carried` are the trades `carry_over` of the file
    /// before gave; for a new delivery there are none.
    pub fn create(
        directory: &Path,
        started_us: i64,
        part: u32,
        feed: &LiveFeedInfoV1,
        carried: &[LiveTradeV1],
    ) -> Result<Self, String> {
        let path = storage_paths::file(
            directory,
            &format!("{started_us:020}-{part:06}.{LIVE_LOG_EXTENSION}"),
        )?;
        let file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
            .map_err(|error| format!("Cannot create the live log {}: {error}", path.display()))?;
        let mut writer = Self {
            path,
            file,
            length: 0,
            synced: true,
            recent: HashMap::new(),
        };
        let mut head = [0u8; LOG_HEADER_SIZE];
        head[..4].copy_from_slice(LOG_MAGIC);
        head[4..6].copy_from_slice(&LOG_VERSION.to_le_bytes());
        head[8..16].copy_from_slice(&started_us.to_le_bytes());
        let mut crc = Crc32::new();
        crc.update(&head[..LOG_HEADER_CRC_OFFSET]);
        head[LOG_HEADER_CRC_OFFSET..].copy_from_slice(&crc.finish().to_le_bytes());
        let mut bytes = head.to_vec();
        let feed = serde_json::to_vec(feed).map_err(|error| error.to_string())?;
        bytes.extend_from_slice(&frame(FRAME_FEED, &feed));
        writer.append(&bytes)?;
        for carried in carried.chunks(LIVE_MAX_TRADES_PER_CALL) {
            writer.append_trades(started_us, carried, true)?;
        }
        writer.sync()?;
        Ok(writer)
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// How long the file is. Everything up to here is whole frames.
    pub fn length(&self) -> u64 {
        self.length
    }

    pub fn is_synced(&self) -> bool {
        self.synced
    }

    fn append(&mut self, bytes: &[u8]) -> Result<(), String> {
        self.synced = false;
        if let Err(error) = self.file.write_all(bytes) {
            // Take away what was written of it, so the file ends whole.
            let _ = self.file.set_len(self.length);
            let _ = self.file.seek(SeekFrom::Start(self.length));
            return Err(format!(
                "Cannot write the live log {}: {error}",
                self.path.display()
            ));
        }
        self.length += bytes.len() as u64;
        Ok(())
    }

    fn append_trades(
        &mut self,
        arrival_us: i64,
        trades: &[LiveTradeV1],
        carried: bool,
    ) -> Result<(), String> {
        if trades.is_empty() {
            return Ok(());
        }
        let logged: Vec<LoggedTrade> = trades
            .iter()
            .map(|&trade| LoggedTrade { trade, carried })
            .collect();
        self.append(&frame(FRAME_TRADES, &trades_content(arrival_us, &logged)))?;
        for &trade in trades {
            let (newest_us, recent) = self
                .recent
                .entry(trade.symbol_index)
                .or_insert((trade.time_us, VecDeque::new()));
            *newest_us = trade.time_us.max(*newest_us);
            recent.push_back(trade);
            let carried_from = newest_us.saturating_sub(CARRIED_US);
            while recent
                .front()
                .is_some_and(|trade| trade.time_us < carried_from)
            {
                recent.pop_front();
            }
        }
        Ok(())
    }

    /// Writes trades that just arrived. When this returns, they survive a
    /// kill of the app; after the next `sync` also a power cut.
    pub fn trades(&mut self, arrival_us: i64, trades: &[LiveTradeV1]) -> Result<(), String> {
        trades
            .chunks(LIVE_MAX_TRADES_PER_CALL)
            .try_for_each(|trades| self.append_trades(arrival_us, trades, false))
    }

    pub fn gap(&mut self, event: GapEvent) -> Result<(), String> {
        let (code, first, second) = match event {
            GapEvent::Started { start_us } => (1u64, start_us, 0),
            GapEvent::Ended { end_us } => (2, end_us, 0),
            GapEvent::Filled { start_us, end_us } => (3, start_us, end_us),
        };
        let mut content = [0u8; 24];
        content[..8].copy_from_slice(&code.to_le_bytes());
        content[8..16].copy_from_slice(&first.to_le_bytes());
        content[16..].copy_from_slice(&second.to_le_bytes());
        self.append(&frame(FRAME_GAP, &content))
    }

    pub fn end(&mut self) -> Result<(), String> {
        self.append(&frame(FRAME_END, &[]))
    }

    pub fn sync(&mut self) -> Result<(), String> {
        if !self.synced {
            self.file.sync_data().map_err(|error| {
                format!("Cannot write the live log {}: {error}", self.path.display())
            })?;
            self.synced = true;
        }
        Ok(())
    }

    /// The trades the next log file of the same delivery starts with: the
    /// last 30 seconds of each symbol. An equal trade that comes later is then
    /// one more copy in that file, and not a repeat of this one.
    pub fn carry_over(&self) -> Vec<LiveTradeV1> {
        let mut symbols: Vec<&u32> = self.recent.keys().collect();
        symbols.sort();
        symbols
            .into_iter()
            .flat_map(|symbol| {
                let (newest_us, recent) = &self.recent[symbol];
                let carried_from = newest_us.saturating_sub(CARRIED_US);
                recent
                    .iter()
                    .filter(move |trade| trade.time_us >= carried_from)
                    .copied()
            })
            .collect()
    }
}

#[cfg(test)]
#[path = "live_tick_log_tests.rs"]
mod tests;
