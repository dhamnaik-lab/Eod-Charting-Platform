// The daily file built from 1-minute bars (IEOD-01, phase I4).
//
// Design: docs/plans/2026-12-18_IST_INTRADAY_TICK_TO_EOD_DESIGN.md, sections 4.1 and 6.3.
//
// A symbol that has 1-minute bars and no daily file gets a daily file built
// from its bars, so that every symbol has daily bars.
//
// - The built file lives in its own folder,
//   <db>/intraday/daily_built/<EXCHANGE>/<SYMBOL>.eod, in the `EOD1` format of
//   the daily store. Nothing here ever writes into `eod_data/` or
//   `eod_adjusted/`, so a daily file the user imported is never touched.
// - A symbol that has a file in `eod_data/` gets no built file, and a built
//   file left from before is removed.
// - Before the days from the bars come those that a broker gave, when there are
//   any (`broker_daily.rs`). They have a folder of their own and are kept.
// - A day is cut by "Daily bars use" of the Intraday settings, through
//   `intraday_time::trading_day`. No market is named here.
// - The row of the built file in `intraday_partition_state` records its origin:
//   the day-start settings and the bar files it was built from. The file is
//   rebuilt when either differs.
// - The same row says when the last bar of the file was stored. From that,
//   `last_built_day_is_unfinished` tells a day that was imported before it was over.

use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use rusqlite::Connection;

use super::broker_daily::read_broker_days;
use super::intraday_bar_store::{
    bar_file_months, bar_partition_name, bar_partition_path, delete_partition_state,
    read_bar_partition, read_partition_header, read_sourced_partition_state,
    upsert_sourced_partition_state, SourcedPartitionState,
};
use super::intraday_format::{
    crc32, days_from_civil, BarRecord, IntradayStore, EXCHANGE_FIELD_SIZE, MICROS_PER_DAY,
    MICROS_PER_MINUTE, SYMBOL_FIELD_SIZE,
};
use super::intraday_store::{replace_file, write_synced_file, PartitionState, INTRADAY_ROOT_DIR};
use super::intraday_time::{
    format_utc_offset, trading_day, DailyBarsUse, DailyChartsRead, IntradaySettings, TradingDay,
};
use super::storage_paths;

pub const INTRADAY_DAILY_BUILT_DIR: &str = "daily_built";
/// The `store` value of a built daily file in `intraday_partition_state`.
pub const PARTITION_STORE_DAILY_BUILT: &str = "daily_built";
/// A built daily file is one file per symbol, so its partition has one name.
pub const DAILY_BUILT_PARTITION: &str = "daily";

// The `EOD1` layout of the daily store (`binary_eod.rs`): a 128-byte header
// and 64-byte records.
const EOD_HEADER_SIZE: usize = 128;
const EOD_RECORD_SIZE: usize = 64;
const EOD_MAGIC: &[u8; 4] = b"EOD1";
const EOD_VERSION: u16 = 1;

/// The clock that cuts intraday bars into days.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DailyBarClock {
    pub settings: IntradaySettings,
    /// The PC's offset from UTC in minutes. Used only by "local time".
    pub pc_utc_offset_minutes: i16,
}

impl DailyBarClock {
    /// What a database without stored Intraday settings uses: midnight to
    /// midnight on the market's clock.
    pub fn neutral(market_utc_offset_minutes: i16) -> DailyBarClock {
        DailyBarClock {
            settings: IntradaySettings::neutral(market_utc_offset_minutes),
            pc_utc_offset_minutes: 0,
        }
    }

    /// The settings that decide where a day starts and what it is called, as
    /// text. Two clocks with the same text cut every bar into the same day.
    pub fn fingerprint(&self) -> String {
        let settings = &self.settings;
        match settings.daily_bars_use {
            DailyBarsUse::ExchangeTime => format!(
                "exchange{}",
                format_utc_offset(settings.market_utc_offset_minutes)
            ),
            DailyBarsUse::LocalTime => {
                format!("local{}", format_utc_offset(self.pc_utc_offset_minutes))
            }
            DailyBarsUse::SessionTimes => format!(
                "session{};night{};day{}",
                format_utc_offset(settings.market_utc_offset_minutes),
                settings.night_session.start_minute,
                settings.day_session.end_minute
            ),
        }
    }
}

/// One record of a built daily file. The fields are those of the daily
/// store's record, with flags always zero.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DailyRecord {
    /// The date as `YYYYMMDD`.
    pub date: u32,
    pub open: i64,
    pub high: i64,
    pub low: i64,
    pub close: i64,
    /// The close of the record before this one. Zero for the first record.
    pub prev_close: i64,
    /// Whole units. The daily format keeps no decimals of a volume.
    pub volume: u64,
    /// Whole units, like the volume.
    pub open_interest: u64,
}

struct OpenDay {
    day: TradingDay,
    open: i64,
    high: i64,
    low: i64,
    close: i64,
    /// The sum of the bars' volumes, still in the bars' size scale.
    scaled_volume: u128,
    /// The open interest of the day's last bar, in the bars' size scale.
    open_interest: u64,
}

/// Builds daily records from 1-minute bars pushed in time order.
pub struct DailyBarBuilder {
    clock: DailyBarClock,
    size_scale: u32,
    current: Option<OpenDay>,
    last_start_us: Option<i64>,
    first_day_start_us: Option<i64>,
    last_day_start_us: Option<i64>,
    records: Vec<DailyRecord>,
}

/// The finished days, with the UTC start of the first and of the last day.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DailyBars {
    pub records: Vec<DailyRecord>,
    pub first_day_start_us: i64,
    pub last_day_start_us: i64,
}

impl DailyBarBuilder {
    /// `size_scale` is the size scale of the bars: a volume of `size_scale`
    /// is one whole unit.
    pub fn new(clock: DailyBarClock, size_scale: u32) -> Result<DailyBarBuilder, String> {
        if size_scale == 0 {
            return Err("The size scale of the bars is zero.".to_string());
        }
        Ok(DailyBarBuilder {
            clock,
            size_scale,
            current: None,
            last_start_us: None,
            first_day_start_us: None,
            last_day_start_us: None,
            records: Vec::new(),
        })
    }

    pub fn push(&mut self, bar: &BarRecord) -> Result<(), String> {
        if self.last_start_us.is_some_and(|last| bar.start_us <= last) {
            return Err(format!(
                "The bar at {} does not come after the bar before it; daily bars need bars in time order.",
                bar.start_us
            ));
        }
        self.last_start_us = Some(bar.start_us);
        let same_day = self
            .current
            .as_ref()
            .is_some_and(|open| bar.start_us < open.day.end_us);
        if !same_day {
            self.close_day()?;
            let day = trading_day(
                &self.clock.settings,
                self.clock.pc_utc_offset_minutes,
                bar.start_us,
            )?;
            self.first_day_start_us.get_or_insert(day.start_us);
            self.last_day_start_us = Some(day.start_us);
            self.current = Some(OpenDay {
                day,
                open: bar.open,
                high: bar.high,
                low: bar.low,
                close: bar.close,
                scaled_volume: 0,
                open_interest: 0,
            });
        }
        if let Some(open) = self.current.as_mut() {
            open.high = open.high.max(bar.high);
            open.low = open.low.min(bar.low);
            open.close = bar.close;
            open.scaled_volume += u128::from(bar.volume);
            // A daily bar takes the open interest of its last bar.
            open.open_interest = bar.open_interest;
        }
        Ok(())
    }

    fn close_day(&mut self) -> Result<(), String> {
        let Some(open) = self.current.take() else {
            return Ok(());
        };
        let day = open.day;
        let date = u32::try_from(day.year * 10_000 + day.month * 100 + day.day)
            .ok()
            .filter(|_| (1..=9999).contains(&day.year))
            .ok_or_else(|| {
                format!(
                    "The day {}-{:02}-{:02} cannot be stored in a daily file.",
                    day.year, day.month, day.day
                )
            })?;
        // Rounded to the nearest whole unit; a half is rounded up.
        let scale = u128::from(self.size_scale);
        let volume = u64::try_from((open.scaled_volume + scale / 2) / scale)
            .map_err(|_| format!("The volume of {date} is too large to store."))?;
        let open_interest = ((u128::from(open.open_interest) + scale / 2) / scale) as u64;
        let prev_close = self.records.last().map_or(0, |record| record.close);
        self.records.push(DailyRecord {
            date,
            open: open.open,
            high: open.high,
            low: open.low,
            close: open.close,
            prev_close,
            volume,
            open_interest,
        });
        Ok(())
    }

    /// The days built from the bars pushed so far. `None` when no bar was pushed.
    pub fn finish(mut self) -> Result<Option<DailyBars>, String> {
        self.close_day()?;
        let (Some(first_day_start_us), Some(last_day_start_us)) =
            (self.first_day_start_us, self.last_day_start_us)
        else {
            return Ok(None);
        };
        Ok(Some(DailyBars {
            records: self.records,
            first_day_start_us,
            last_day_start_us,
        }))
    }
}

/// Reads the bytes of an `EOD1` daily file that [`encode_daily_file`] made: its
/// symbol, exchange, price scale and records.
pub(super) fn decode_daily_file(
    bytes: &[u8],
) -> Result<(String, String, u32, Vec<DailyRecord>), String> {
    let damaged = || "The daily file is damaged.".to_string();
    let u32_at = |place: usize| -> Option<u32> {
        let four = bytes.get(place..place + 4)?.try_into().ok()?;
        Some(u32::from_le_bytes(four))
    };
    let u64_at = |place: usize| -> Option<u64> {
        let eight = bytes.get(place..place + 8)?.try_into().ok()?;
        Some(u64::from_le_bytes(eight))
    };
    let text_at = |place: usize, size: usize| -> Option<String> {
        let field = bytes.get(place..place + size)?;
        let end = field.iter().position(|byte| *byte == 0).unwrap_or(size);
        String::from_utf8(field[..end].to_vec()).ok()
    };
    let version = u32::from(EOD_VERSION) | (EOD_RECORD_SIZE as u32) << 16;
    let count = u32_at(8).ok_or_else(damaged)? as usize;
    let whole = count
        .checked_mul(EOD_RECORD_SIZE)
        .is_some_and(|size| bytes.len() == EOD_HEADER_SIZE + size);
    if !bytes.starts_with(EOD_MAGIC) || u32_at(4) != Some(version) || !whole {
        return Err(damaged());
    }
    let read = |place: usize| -> Option<DailyRecord> {
        let number = |field: usize| u64_at(place + 8 + field * 8);
        Some(DailyRecord {
            date: u32_at(place)?,
            open: number(0)? as i64,
            high: number(1)? as i64,
            low: number(2)? as i64,
            close: number(3)? as i64,
            prev_close: number(4)? as i64,
            volume: number(5)?,
            open_interest: number(6)?,
        })
    };
    let records = (0..count)
        .map(|record| read(EOD_HEADER_SIZE + record * EOD_RECORD_SIZE))
        .collect::<Option<Vec<_>>>()
        .ok_or_else(damaged)?;
    let names = text_at(16, SYMBOL_FIELD_SIZE).zip(text_at(48, EXCHANGE_FIELD_SIZE));
    let (symbol, exchange) = names.ok_or_else(damaged)?;
    let price_scale = u32_at(12).ok_or_else(damaged)?;
    Ok((symbol, exchange, price_scale, records))
}

/// Builds the bytes of an `EOD1` daily file. Records must be in date order,
/// one per date.
pub fn encode_daily_file(
    symbol: &str,
    exchange: &str,
    price_scale: u32,
    records: &[DailyRecord],
) -> Result<Vec<u8>, String> {
    if symbol.is_empty() || symbol.len() > SYMBOL_FIELD_SIZE {
        return Err(format!(
            "The symbol {symbol:?} does not fit a daily file's header."
        ));
    }
    if exchange.is_empty() || exchange.len() > EXCHANGE_FIELD_SIZE {
        return Err(format!(
            "The exchange name {exchange:?} does not fit a daily file's header."
        ));
    }
    if price_scale == 0 || price_scale > 1_000_000_000 {
        return Err(format!(
            "The price scale {price_scale} cannot be stored in a daily file."
        ));
    }
    if records.is_empty() {
        return Err("A daily file needs at least one record.".to_string());
    }
    let record_count = u32::try_from(records.len())
        .map_err(|_| "A daily file cannot hold that many records.".to_string())?;
    let mut bytes = vec![0u8; EOD_HEADER_SIZE];
    bytes[0..4].copy_from_slice(EOD_MAGIC);
    bytes[4..6].copy_from_slice(&EOD_VERSION.to_le_bytes());
    bytes[6..8].copy_from_slice(&(EOD_RECORD_SIZE as u16).to_le_bytes());
    bytes[8..12].copy_from_slice(&record_count.to_le_bytes());
    bytes[12..16].copy_from_slice(&price_scale.to_le_bytes());
    bytes[16..16 + symbol.len()].copy_from_slice(symbol.as_bytes());
    bytes[48..48 + exchange.len()].copy_from_slice(exchange.as_bytes());
    bytes.reserve(records.len() * EOD_RECORD_SIZE);
    let mut previous_date: Option<u32> = None;
    for record in records {
        if previous_date.is_some_and(|previous| record.date <= previous) {
            return Err(format!(
                "The daily record of {} does not come after the record before it.",
                record.date
            ));
        }
        previous_date = Some(record.date);
        bytes.extend_from_slice(&record.date.to_le_bytes());
        bytes.extend_from_slice(&0u32.to_le_bytes());
        for price in [
            record.open,
            record.high,
            record.low,
            record.close,
            record.prev_close,
        ] {
            bytes.extend_from_slice(&price.to_le_bytes());
        }
        bytes.extend_from_slice(&record.volume.to_le_bytes());
        bytes.extend_from_slice(&record.open_interest.to_le_bytes());
    }
    Ok(bytes)
}

/// The folder that holds the built daily files of one exchange name. Every
/// part of the path is checked; nothing is created.
pub fn daily_built_directory(database_folder: &Path, exchange: &str) -> Result<PathBuf, String> {
    storage_paths::directory(
        database_folder,
        &[INTRADAY_ROOT_DIR, INTRADAY_DAILY_BUILT_DIR, exchange],
    )
}

/// The path of a symbol's built daily file. Nothing is created.
pub fn daily_built_path(
    database_folder: &Path,
    exchange: &str,
    symbol: &str,
) -> Result<PathBuf, String> {
    let directory = daily_built_directory(database_folder, exchange)?;
    storage_paths::eod_file(&directory, symbol)
}

/// What a refresh of one symbol's built daily file did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DailyFileOutcome {
    /// The file was written with this many days.
    Built { days: u64 },
    /// The file already matched its bars and the day-start settings.
    Current,
    /// A built file was removed: the symbol now has a daily file of its own,
    /// or it has no bars left.
    Removed,
    /// The symbol has a daily file of its own or no bars, and had no built file.
    NotNeeded,
}

/// The last bar of a built daily file and when it was stored. It follows the
/// source fingerprint in the file's row, as `last=<bar start>@<stored>`, both in
/// UTC microseconds. A row written before this has none.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct LastBarStamp {
    bar_start_us: i64,
    stored_at_us: i64,
}

fn split_source(text: &str) -> (&str, Option<LastBarStamp>) {
    let Some((fingerprint, stamp)) = text.rsplit_once("last=") else {
        return (text, None);
    };
    let stamp = stamp.split_once('@').and_then(|(bar, stored)| {
        Some(LastBarStamp {
            bar_start_us: bar.parse().ok()?,
            stored_at_us: stored.parse().ok()?,
        })
    });
    (fingerprint, stamp)
}

/// When a file was last written, in UTC microseconds.
fn written_at_us(path: &Path) -> Option<i64> {
    let modified = fs::metadata(path).ok()?.modified().ok()?;
    let since_epoch = modified.duration_since(std::time::UNIX_EPOCH).ok()?;
    i64::try_from(since_epoch.as_micros()).ok()
}

/// When the trading of a day is over: the last end of a session that is set, or
/// the end of the day when none is.
fn trading_end_us(settings: &IntradaySettings, day_start_us: i64) -> i64 {
    let day_start_on_clock =
        day_start_us + i64::from(settings.market_utc_offset_minutes) * MICROS_PER_MINUTE;
    [settings.day_session, settings.night_session]
        .into_iter()
        .filter(|session| session.is_set())
        .map(|session| {
            let end_on_clock = i64::from(session.end_minute) * MICROS_PER_MINUTE;
            match (end_on_clock - day_start_on_clock).rem_euclid(MICROS_PER_DAY) {
                0 => MICROS_PER_DAY,
                after_start => after_start,
            }
        })
        .max()
        .map_or(day_start_us + MICROS_PER_DAY, |after_start| {
            day_start_us + after_start
        })
}

/// Whether the last day of a symbol's built daily file was stored before that
/// day was over, so that its high, low, close and volume can still change. A
/// file that says nothing about it counts as finished.
pub(crate) fn last_built_day_is_unfinished(
    connection: &Connection,
    exchange: &str,
    symbol: &str,
    settings: &IntradaySettings,
) -> bool {
    let Ok(Some(row)) = read_sourced_partition_state(
        connection,
        exchange,
        symbol,
        PARTITION_STORE_DAILY_BUILT,
        DAILY_BUILT_PARTITION,
    ) else {
        return false;
    };
    row.source_fingerprint
        .as_deref()
        .and_then(|text| split_source(text).1)
        .is_some_and(|stamp| stamp.stored_at_us < trading_end_us(settings, row.state.last_time_us))
}

/// When a day such as 20261229 starts on a clock, in UTC microseconds.
pub(super) fn date_start_us(date: u32, utc_offset_minutes: i16) -> i64 {
    let date = i64::from(date);
    let days = days_from_civil(date / 10_000, date / 100 % 100, date % 100);
    days * MICROS_PER_DAY - i64::from(utc_offset_minutes) * MICROS_PER_MINUTE
}

/// The days of a broker, and after its last one those from the bars: that is
/// today, and what the broker did not have yet. `days` is not empty.
fn days_after(
    mut days: Vec<DailyRecord>,
    built: Option<DailyBars>,
    utc_offset_minutes: i16,
) -> DailyBars {
    let first = days.first().map_or(0, |day| day.date);
    let last = days.last().map_or(0, |day| day.date);
    let mut last_day_start_us = date_start_us(last, utc_offset_minutes);
    if let Some(built) = built {
        let newer = built.records.iter().filter(|day| day.date > last);
        let before = days.len();
        days.extend(newer);
        if days.len() > before {
            last_day_start_us = built.last_day_start_us;
        }
    }
    let mut prev_close = 0;
    for day in &mut days {
        day.prev_close = std::mem::replace(&mut prev_close, day.close);
    }
    DailyBars {
        records: days,
        first_day_start_us: date_start_us(first, utc_offset_minutes),
        last_day_start_us,
    }
}

fn remove_file_if_present(path: &Path) -> Result<bool, String> {
    match fs::remove_file(path) {
        Ok(()) => Ok(true),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(false),
        Err(error) => Err(format!("Cannot remove {}: {error}", path.display())),
    }
}

/// Brings one symbol's built daily file in line with its 1-minute bars.
///
/// - `staged_file` is a path in the staging folder; the folder must exist. The
///   new file is written there and then moved into place.
/// - The caller holds the price-store operation lock.
pub(crate) fn refresh_daily_file(
    database_folder: &Path,
    connection: &Connection,
    staged_file: &Path,
    exchange: &str,
    symbol: &str,
    clock: &DailyBarClock,
) -> Result<DailyFileOutcome, String> {
    let built_path = daily_built_path(database_folder, exchange, symbol)?;
    let own_daily_file = storage_paths::eod_path(database_folder, exchange, symbol)?.exists();
    let months = bar_file_months(database_folder, exchange, symbol)?;
    // "Daily charts read: always bars built from intraday data" keeps the
    // built file beside the symbol's own daily file (design section 5.2).
    let always_built = clock.settings.daily_charts_read == DailyChartsRead::AlwaysIntraday;
    let broker = if own_daily_file || always_built {
        None
    } else {
        read_broker_days(database_folder, connection, exchange, symbol)?
    };
    if (own_daily_file && !always_built) || (months.is_empty() && broker.is_none()) {
        let removed = remove_file_if_present(&built_path)?;
        delete_partition_state(
            connection,
            exchange,
            symbol,
            PARTITION_STORE_DAILY_BUILT,
            DAILY_BUILT_PARTITION,
        )?;
        if removed {
            // The exchange folder goes too when this was its last file.
            let _ = fs::remove_dir(daily_built_directory(database_folder, exchange)?);
            let _ = fs::remove_dir(
                database_folder
                    .join(INTRADAY_ROOT_DIR)
                    .join(INTRADAY_DAILY_BUILT_DIR),
            );
            return Ok(DailyFileOutcome::Removed);
        }
        return Ok(DailyFileOutcome::NotNeeded);
    }

    // What the file is built from: the day-start settings and every bar file.
    let mut fingerprint = format!("{}|", clock.fingerprint());
    let mut scales: Option<(u32, u32)> = None;
    for &month_start_us in &months {
        let path = bar_partition_path(database_folder, exchange, symbol, month_start_us)?;
        let header = read_partition_header(&path)?
            .ok_or_else(|| format!("The bar file {} is gone.", path.display()))?;
        if header.store != IntradayStore::Bars1m
            || header.spec.symbol != symbol
            || header.spec.exchange != exchange
            || header.spec.partition_start_us != month_start_us
        {
            return Err(format!(
                "The bar file {} does not belong where it is stored: it is for {} on {}.",
                path.display(),
                header.spec.symbol,
                header.spec.exchange
            ));
        }
        let file_scales = (header.spec.price_scale, header.spec.size_scale);
        if *scales.get_or_insert(file_scales) != file_scales {
            return Err(format!(
                "The bar files of {symbol} on {exchange} do not use one price scale and one size scale."
            ));
        }
        fingerprint.push_str(&format!(
            "{}:{}:{:08x};",
            bar_partition_name(month_start_us)?,
            header.record_count,
            header.records_crc32
        ));
    }
    if let Some(broker) = &broker {
        fingerprint.push_str(&format!(
            "broker:{}:{:08x};",
            broker.records.len(),
            broker.crc32
        ));
    }
    // Bars and days of a broker have the same price scale: the store has one.
    let broker_scales = broker.as_ref().map(|broker| (broker.price_scale, 1));
    let Some((price_scale, size_scale)) = scales.or(broker_scales) else {
        return Err(format!("{symbol} on {exchange} has no bar file."));
    };
    if broker_scales.is_some_and(|(broker_scale, _)| broker_scale != price_scale) {
        return Err(format!(
            "The bar files and the broker's daily bars of {symbol} on {exchange} do not use one price scale."
        ));
    }

    let stored = read_sourced_partition_state(
        connection,
        exchange,
        symbol,
        PARTITION_STORE_DAILY_BUILT,
        DAILY_BUILT_PARTITION,
    )?;
    let existing = match fs::read(&built_path) {
        Ok(bytes) => Some(bytes),
        Err(error) if error.kind() == ErrorKind::NotFound => None,
        Err(error) => return Err(format!("Cannot read {}: {error}", built_path.display())),
    };
    let (stored_fingerprint, stored_stamp) = stored
        .as_ref()
        .and_then(|stored| stored.source_fingerprint.as_deref())
        .map_or((None, None), |text| {
            let (fingerprint, stamp) = split_source(text);
            (Some(fingerprint), stamp)
        });
    if let (Some(stored), Some(existing)) = (&stored, &existing) {
        if stored_fingerprint == Some(fingerprint.as_str()) && stored.state.crc32 == crc32(existing)
        {
            return Ok(DailyFileOutcome::Current);
        }
    }

    let mut builder = DailyBarBuilder::new(*clock, size_scale)?;
    let mut last_bar = None;
    for &month_start_us in &months {
        let path = bar_partition_path(database_folder, exchange, symbol, month_start_us)?;
        let (_, bars) = read_bar_partition(&path)?
            .ok_or_else(|| format!("The bar file {} is gone.", path.display()))?;
        for bar in &bars {
            builder.push(bar)?;
            last_bar = Some((bar.start_us, month_start_us));
        }
    }
    // The last bar keeps its first stored time: a rebuild with another filter or
    // another day start brings no newer trade.
    let broker_last = broker.as_ref().and_then(|broker| broker.records.last());
    let after_broker = |bar_start_us: i64| {
        broker_last.is_none_or(|day| {
            let offset = clock.settings.market_utc_offset_minutes;
            bar_start_us >= date_start_us(day.date, offset) + MICROS_PER_DAY
        })
    };
    // A last day of the broker is finished, so it needs no stamp.
    let last_bar = last_bar.filter(|(bar_start_us, _)| after_broker(*bar_start_us));
    if let Some((bar_start_us, month_start_us)) = last_bar {
        let path = bar_partition_path(database_folder, exchange, symbol, month_start_us)?;
        let stamp = stored_stamp
            .filter(|stamp| stamp.bar_start_us == bar_start_us)
            .or_else(|| {
                written_at_us(&path).map(|stored_at_us| LastBarStamp {
                    bar_start_us,
                    stored_at_us,
                })
            });
        if let Some(stamp) = stamp {
            fingerprint.push_str(&format!(
                "last={}@{}",
                stamp.bar_start_us, stamp.stored_at_us
            ));
        }
    }
    let daily = match broker {
        Some(broker) => {
            let offset = clock.settings.market_utc_offset_minutes;
            Some(days_after(broker.records, builder.finish()?, offset))
        }
        None => builder.finish()?,
    };
    let Some(daily) = daily else {
        return Err(format!("{symbol} on {exchange} has no bar."));
    };
    let bytes = encode_daily_file(symbol, exchange, price_scale, &daily.records)?;
    if existing.as_ref() != Some(&bytes) {
        write_synced_file(staged_file, &bytes)?;
        let directory = daily_built_directory(database_folder, exchange)?;
        fs::create_dir_all(&directory)
            .map_err(|error| format!("Cannot create {}: {error}", directory.display()))?;
        replace_file(staged_file, &built_path)?;
    }
    upsert_sourced_partition_state(
        connection,
        &SourcedPartitionState {
            state: PartitionState {
                exchange: exchange.to_string(),
                symbol: symbol.to_string(),
                store: PARTITION_STORE_DAILY_BUILT.to_string(),
                partition: DAILY_BUILT_PARTITION.to_string(),
                record_count: daily.records.len() as u64,
                first_time_us: daily.first_day_start_us,
                last_time_us: daily.last_day_start_us,
                crc32: crc32(&bytes),
                price_scale,
                // A daily volume is in whole units.
                size_scale: 1,
            },
            source_fingerprint: Some(fingerprint),
            spike_filter: None,
        },
    )?;
    Ok(DailyFileOutcome::Built {
        days: daily.records.len() as u64,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::intraday_format::{BAR_FLAG_BUILT_FROM_TICKS, BAR_FLAG_IMPORTED};
    use crate::database::intraday_time::{SessionFilter, SessionHours};

    const MINUTE: i64 = MICROS_PER_MINUTE;
    const HOUR: i64 = 60 * MINUTE;
    // 1 October 2026 00:00:00 UTC, a Thursday.
    const OCT_1: i64 = 1_790_812_800_000_000;

    fn bar(
        start_us: i64,
        ohlc: (i64, i64, i64, i64),
        volume: u64,
        open_interest: u64,
    ) -> BarRecord {
        BarRecord {
            start_us,
            open: ohlc.0,
            high: ohlc.1,
            low: ohlc.2,
            close: ohlc.3,
            volume,
            open_interest,
            trade_count: 0,
            flags: BAR_FLAG_IMPORTED,
        }
    }

    fn days(clock: DailyBarClock, size_scale: u32, bars: &[BarRecord]) -> DailyBars {
        let mut builder = DailyBarBuilder::new(clock, size_scale).unwrap();
        for bar in bars {
            builder.push(bar).unwrap();
        }
        builder.finish().unwrap().unwrap()
    }

    fn record(
        date: u32,
        ohlc: (i64, i64, i64, i64),
        prev_close: i64,
        volume: u64,
        open_interest: u64,
    ) -> DailyRecord {
        DailyRecord {
            date,
            open: ohlc.0,
            high: ohlc.1,
            low: ohlc.2,
            close: ohlc.3,
            prev_close,
            volume,
            open_interest,
        }
    }

    #[test]
    fn a_day_runs_from_midnight_to_midnight_on_the_markets_clock() {
        // A market at UTC+05:30: its 1 October starts at 18:30 UTC on 30 September.
        let clock = DailyBarClock::neutral(330);
        let market_midnight = OCT_1 - 5 * HOUR - 30 * MINUTE;
        let bars = [
            // The last minute of 30 September on the market's clock.
            bar(market_midnight - MINUTE, (90, 95, 85, 92), 5, 1),
            // 1 October on the market's clock: its first minute, a minute
            // before UTC midnight, one after it, and its last minute.
            bar(market_midnight, (100, 110, 99, 105), 10, 2),
            bar(OCT_1 - MINUTE, (105, 120, 104, 118), 20, 3),
            bar(OCT_1, (118, 119, 80, 81), 30, 4),
            bar(
                market_midnight + MICROS_PER_DAY - MINUTE,
                (81, 82, 81, 82),
                40,
                5,
            ),
            // 2 October on the market's clock.
            bar(market_midnight + MICROS_PER_DAY, (83, 84, 83, 84), 50, 6),
        ];
        assert_eq!(
            days(clock, 1, &bars),
            DailyBars {
                records: vec![
                    record(20260930, (90, 95, 85, 92), 0, 5, 1),
                    record(20261001, (100, 120, 80, 82), 92, 100, 5),
                    record(20261002, (83, 84, 83, 84), 82, 50, 6),
                ],
                first_day_start_us: market_midnight - MICROS_PER_DAY,
                last_day_start_us: market_midnight + MICROS_PER_DAY,
            }
        );
        // On a UTC clock the same bars are cut at UTC midnight.
        let utc = days(DailyBarClock::neutral(0), 1, &bars);
        // The last bar, 18:30 UTC on 1 October, then belongs to 1 October.
        assert_eq!(
            utc.records,
            vec![
                record(20260930, (90, 120, 85, 118), 0, 35, 3),
                record(20261001, (118, 119, 80, 84), 118, 120, 6),
            ]
        );
        assert_eq!(utc.first_day_start_us, OCT_1 - MICROS_PER_DAY);
        assert_eq!(utc.last_day_start_us, OCT_1);
    }

    #[test]
    fn the_day_follows_daily_bars_use() {
        let bars = [
            bar(OCT_1 + 10 * HOUR, (100, 101, 99, 100), 1, 0),
            bar(OCT_1 + 20 * HOUR, (100, 105, 100, 104), 2, 0),
        ];
        // Local time: the PC is at UTC-06:00, where 20:00 UTC is 14:00 and
        // 10:00 UTC is 04:00 of the same date.
        let mut local = DailyBarClock::neutral(330);
        local.settings.daily_bars_use = DailyBarsUse::LocalTime;
        local.pc_utc_offset_minutes = -360;
        assert_eq!(
            days(local, 1, &bars).records,
            vec![record(20261001, (100, 105, 99, 104), 0, 3, 0)]
        );
        // The PC at UTC+05:30: 20:00 UTC is 01:30 of 2 October.
        local.pc_utc_offset_minutes = 330;
        assert_eq!(
            days(local, 1, &bars).records,
            vec![
                record(20261001, (100, 101, 99, 100), 0, 1, 0),
                record(20261002, (100, 105, 100, 104), 100, 2, 0),
            ]
        );
        // Session times on a UTC market clock: the day begins when the night
        // session starts, 18:00, and is called by the date its day session
        // ends on. 10:00 belongs to 1 October and 20:00 to 2 October.
        let mut session = DailyBarClock::neutral(0);
        session.settings.filtering = SessionFilter::DayAndNightSessions;
        session.settings.day_session = SessionHours {
            start_minute: 8 * 60,
            end_minute: 17 * 60,
        };
        session.settings.night_session = SessionHours {
            start_minute: 18 * 60,
            end_minute: 7 * 60,
        };
        session.settings.daily_bars_use = DailyBarsUse::SessionTimes;
        let cut = days(session, 1, &bars);
        assert_eq!(
            cut.records,
            vec![
                record(20261001, (100, 101, 99, 100), 0, 1, 0),
                record(20261002, (100, 105, 100, 104), 100, 2, 0),
            ]
        );
        assert_eq!(cut.first_day_start_us, OCT_1 - 6 * HOUR);
        assert_eq!(cut.last_day_start_us, OCT_1 + 18 * HOUR);
    }

    #[test]
    fn the_settings_that_cut_a_day_make_the_fingerprint() {
        let mut clock = DailyBarClock::neutral(330);
        assert_eq!(clock.fingerprint(), "exchange+05:30");
        // The PC's clock does not matter until "local time" is chosen.
        clock.pc_utc_offset_minutes = -360;
        assert_eq!(clock.fingerprint(), "exchange+05:30");
        clock.settings.daily_bars_use = DailyBarsUse::LocalTime;
        assert_eq!(clock.fingerprint(), "local-06:00");
        clock.settings.daily_bars_use = DailyBarsUse::SessionTimes;
        clock.settings.day_session = SessionHours {
            start_minute: 555,
            end_minute: 930,
        };
        clock.settings.night_session = SessionHours {
            start_minute: 1_080,
            end_minute: 420,
        };
        assert_eq!(clock.fingerprint(), "session+05:30;night1080;day930");
        // A setting that only changes what a chart shows is not part of it.
        clock.settings.filter_weekends = true;
        assert_eq!(clock.fingerprint(), "session+05:30;night1080;day930");
    }

    #[test]
    fn a_volume_is_rounded_to_whole_units() {
        let clock = DailyBarClock::neutral(0);
        let volume_of = |volumes: &[u64], size_scale: u32| {
            let bars: Vec<BarRecord> = volumes
                .iter()
                .enumerate()
                .map(|(index, &volume)| bar(OCT_1 + index as i64 * MINUTE, (1, 1, 1, 1), volume, 0))
                .collect();
            days(clock, size_scale, &bars).records[0].volume
        };
        // With three size decimals, 1,000 is one whole unit.
        assert_eq!(volume_of(&[499], 1_000), 0);
        assert_eq!(volume_of(&[500], 1_000), 1);
        assert_eq!(volume_of(&[700, 700, 99], 1_000), 1);
        assert_eq!(volume_of(&[700, 700, 100], 1_000), 2);
        assert_eq!(
            volume_of(&[u64::MAX, u64::MAX], 1_000_000_000),
            36_893_488_147
        );
        assert_eq!(volume_of(&[7, 8], 1), 15);
        // A sum too large for the daily format is refused.
        let mut builder = DailyBarBuilder::new(clock, 1).unwrap();
        builder
            .push(&bar(OCT_1, (1, 1, 1, 1), u64::MAX, 0))
            .unwrap();
        builder
            .push(&bar(OCT_1 + MINUTE, (1, 1, 1, 1), 1, 0))
            .unwrap();
        assert!(builder.finish().unwrap_err().contains("too large"));
        assert!(DailyBarBuilder::new(clock, 0).is_err());
    }

    #[test]
    fn open_interest_is_that_of_the_days_last_bar_in_whole_units() {
        // With three size decimals, 1,000 is one whole unit.
        let bars = [
            bar(OCT_1, (1, 1, 1, 1), 0, 9_000),
            // The day's last bar: 2.5, below the bar before it, rounded up.
            bar(OCT_1 + MINUTE, (1, 1, 1, 1), 0, 2_500),
            // The next day: 2.499 is rounded down.
            bar(OCT_1 + MICROS_PER_DAY, (1, 1, 1, 1), 0, 2_499),
        ];
        assert_eq!(
            days(DailyBarClock::neutral(0), 1_000, &bars).records,
            vec![
                record(20261001, (1, 1, 1, 1), 0, 0, 3),
                record(20261002, (1, 1, 1, 1), 1, 0, 2),
            ]
        );
        // The largest value a bar can hold still fits.
        let largest = [bar(OCT_1, (1, 1, 1, 1), 0, u64::MAX)];
        assert_eq!(
            days(DailyBarClock::neutral(0), 1, &largest).records[0].open_interest,
            u64::MAX
        );
    }

    #[test]
    fn bars_must_come_in_time_order_and_no_bar_gives_no_day() {
        let clock = DailyBarClock::neutral(0);
        assert_eq!(DailyBarBuilder::new(clock, 1).unwrap().finish(), Ok(None));
        let mut builder = DailyBarBuilder::new(clock, 1).unwrap();
        builder
            .push(&bar(OCT_1 + MINUTE, (1, 1, 1, 1), 1, 0))
            .unwrap();
        assert!(builder
            .push(&bar(OCT_1 + MINUTE, (1, 1, 1, 1), 1, 0))
            .unwrap_err()
            .contains("time order"));
        assert!(builder
            .push(&bar(OCT_1, (1, 1, 1, 1), 1, 0))
            .unwrap_err()
            .contains("time order"));
        // A bar built from ticks counts the same as an imported one.
        let mut built = bar(OCT_1 + 2 * MINUTE, (2, 3, 1, 2), 4, 0);
        built.flags = BAR_FLAG_BUILT_FROM_TICKS;
        built.trade_count = 9;
        builder.push(&built).unwrap();
        assert_eq!(
            builder.finish().unwrap().unwrap().records,
            vec![record(20261001, (1, 3, 1, 2), 0, 5, 0)]
        );
    }

    #[test]
    fn a_daily_file_has_the_eod1_layout() {
        let records = [
            record(20261001, (100, 120, 80, 82), 0, 100, 5),
            record(20261002, (-1, i64::MAX, i64::MIN, 84), 82, u64::MAX, 6),
        ];
        let bytes = encode_daily_file("M&M", "XCH", 100_000_000, &records).unwrap();
        assert_eq!(bytes.len(), 128 + 2 * 64);
        // The header, field by field.
        assert_eq!(&bytes[0..4], b"EOD1");
        assert_eq!(bytes[4..6], [1, 0]);
        assert_eq!(bytes[6..8], [64, 0]);
        assert_eq!(bytes[8..12], [2, 0, 0, 0]);
        assert_eq!(bytes[12..16], 100_000_000u32.to_le_bytes());
        assert_eq!(&bytes[16..19], b"M&M");
        assert!(bytes[19..48].iter().all(|&byte| byte == 0));
        assert_eq!(&bytes[48..51], b"XCH");
        assert!(bytes[51..128].iter().all(|&byte| byte == 0));
        // The first record: date, flags, five prices, volume, open interest.
        let first = &bytes[128..192];
        assert_eq!(first[0..4], 20_261_001u32.to_le_bytes());
        assert_eq!(first[4..8], [0, 0, 0, 0]);
        assert_eq!(first[8..16], 100i64.to_le_bytes());
        assert_eq!(first[16..24], 120i64.to_le_bytes());
        assert_eq!(first[24..32], 80i64.to_le_bytes());
        assert_eq!(first[32..40], 82i64.to_le_bytes());
        assert_eq!(first[40..48], 0i64.to_le_bytes());
        assert_eq!(first[48..56], 100u64.to_le_bytes());
        assert_eq!(first[56..64], 5u64.to_le_bytes());
        let second = &bytes[192..256];
        assert_eq!(second[0..4], 20_261_002u32.to_le_bytes());
        assert_eq!(second[8..16], (-1i64).to_le_bytes());
        assert_eq!(second[16..24], i64::MAX.to_le_bytes());
        assert_eq!(second[24..32], i64::MIN.to_le_bytes());
        assert_eq!(second[40..48], 82i64.to_le_bytes());
        assert_eq!(second[48..56], u64::MAX.to_le_bytes());
        // The whole file against a checksum worked out apart from this code,
        // with Python's struct and zlib.
        assert_eq!(crc32(&bytes), 0x5399_4fe1);
    }

    #[test]
    fn a_daily_file_that_cannot_be_stored_is_refused() {
        let one = [record(20261001, (1, 1, 1, 1), 0, 0, 0)];
        assert!(encode_daily_file("", "XCH", 1, &one).is_err());
        assert!(encode_daily_file(&"S".repeat(33), "XCH", 1, &one).is_err());
        assert!(encode_daily_file(&"S".repeat(32), "XCH", 1, &one).is_ok());
        assert!(encode_daily_file("ABC", "", 1, &one).is_err());
        assert!(encode_daily_file("ABC", &"X".repeat(17), 1, &one).is_err());
        assert!(encode_daily_file("ABC", &"X".repeat(16), 1, &one).is_ok());
        assert!(encode_daily_file("ABC", "XCH", 0, &one).is_err());
        assert!(encode_daily_file("ABC", "XCH", 1_000_000_001, &one).is_err());
        assert!(encode_daily_file("ABC", "XCH", 1, &[]).is_err());
        let repeated = [one[0], one[0]];
        assert!(encode_daily_file("ABC", "XCH", 1, &repeated)
            .unwrap_err()
            .contains("does not come after"));
    }

    #[test]
    fn paths_follow_the_layout_and_stay_out_of_the_daily_store() {
        let root = tempfile::tempdir().unwrap();
        let path = daily_built_path(root.path(), "XCH", "M&M").unwrap();
        assert_eq!(
            path,
            root.path()
                .join("intraday")
                .join("daily_built")
                .join("XCH")
                .join("M&M.eod")
        );
        assert_eq!(fs::read_dir(root.path()).unwrap().count(), 0);
        for (exchange, symbol) in [("..", "ABC"), ("XCH", "A/B"), ("XCH", "CON"), ("", "ABC")] {
            assert!(daily_built_path(root.path(), exchange, symbol).is_err());
        }
    }
}
