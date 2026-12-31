// Version 1 of the intraday partition file formats (IEOD-01, phase I1; the
// header checksum was added in phase I3, before any file was written).
//
// Design: docs/plans/2026-12-18_IST_INTRADAY_TICK_TO_EOD_DESIGN.md, section 4.
//
// This module is a pure codec. It turns a validated partition into bytes and
// bytes back into a validated partition. It opens no file, builds no path and
// knows no market: trading hours, calendars and time zones are settings and
// are never stored in these files. `EOD1` is not touched.
//
// Two stores share one header layout:
// - Ticks ("TKT1"): one file per symbol per UTC day, 32-byte trade records.
// - 1-minute bars ("IBR1"): one file per symbol per UTC month, 64-byte records.
// 1-second bars are in the form of the 1-minute bars, with another bar length and
// one file per symbol per UTC day. Only a broker's past prices are stored so.
//
// All numbers are little-endian, as in `EOD1`.
//
// Header (128 bytes):
// - 0..4: Magic "TKT1" or "IBR1"
// - 4..6: Version (u16)
// - 6..8: Record size (u16): 32 for ticks, 64 for bars
// - 8..16: Record count (u64)
// - 16..20: Price scale (u32)
// - 20..24: Size scale (u32)
// - 24..56: Symbol (32 bytes, null-padded)
// - 56..72: Exchange (16 bytes, null-padded)
// - 72..80: Partition start (i64, UTC microseconds, inclusive)
// - 80..88: Partition end (i64, UTC microseconds, exclusive)
// - 88..92: Bar length in seconds (u32): 0 for ticks, 60 for 1-minute bars, 1 for 1-second bars
// - 92..96: Record kind (u32): 1 = trade; 2 (quote) and 3 (depth) are reserved
// - 96..100: CRC-32 of all record bytes (u32)
// - 100..104: CRC-32 of header bytes 0..100 (u32), so the header is covered too
// - 104..128: Reserved, zero
//
// Tick record (32 bytes):
// - 0..8: Time (i64, microseconds since 1 January 1970 UTC)
// - 8..16: Price (i64, scaled)
// - 16..24: Size (u64, scaled)
// - 24..28: Flags (u32): bits 0-1 are the side, other bits zero
// - 28..32: Sequence (u32): 0 for the first record at a time, then 1, 2, ...
//
// Bar record (64 bytes):
// - 0..8: Bar start (i64, microseconds since 1 January 1970 UTC)
// - 8..16: Open (i64, scaled)
// - 16..24: High (i64, scaled)
// - 24..32: Low (i64, scaled)
// - 32..40: Close (i64, scaled)
// - 40..48: Volume (u64, scaled)
// - 48..56: Open interest (u64)
// - 56..60: Trade count (u32): 0 for an imported bar
// - 60..64: Flags (u32): bit 0 built from ticks, bit 1 imported, bit 2 reserved
//   (zero), bit 3 the spike filter left out at least one tick

pub const INTRADAY_HEADER_SIZE: usize = 128;
/// The header checksum at bytes 100..104 covers the header bytes before it.
const HEADER_CRC_OFFSET: usize = 100;
const HEADER_RESERVED_OFFSET: usize = 104;
pub const TICK_RECORD_SIZE: usize = 32;
pub const BAR_RECORD_SIZE: usize = 64;
pub const TICK_MAGIC: &[u8; 4] = b"TKT1";
pub const BAR_MAGIC: &[u8; 4] = b"IBR1";
pub const INTRADAY_FORMAT_VERSION: u16 = 1;

/// Default price scale: 8 decimals.
pub const INTRADAY_DEFAULT_PRICE_SCALE: u32 = 100_000_000;
/// Default size scale: whole sizes.
pub const INTRADAY_DEFAULT_SIZE_SCALE: u32 = 1;
/// Largest accepted price or size scale (9 decimals), the same bound `EOD1` uses.
pub const INTRADAY_MAX_SCALE: u32 = 1_000_000_000;

/// The only record kind version 1 writes. 2 (quote) and 3 (depth) are reserved.
pub const RECORD_KIND_TRADE: u32 = 1;
/// Bar length stored in a 1-minute bar partition.
pub const BAR_LENGTH_SECONDS_1M: u32 = 60;
/// The same of a 1-second bar partition.
pub const BAR_LENGTH_SECONDS_1S: u32 = 1;

pub const SYMBOL_FIELD_SIZE: usize = 32;
pub const EXCHANGE_FIELD_SIZE: usize = 16;

pub const MICROS_PER_SECOND: i64 = 1_000_000;
pub const MICROS_PER_MINUTE: i64 = 60 * MICROS_PER_SECOND;
pub const MICROS_PER_DAY: i64 = 86_400 * MICROS_PER_SECOND;

/// Tick flag bits 0-1: the side of the trade.
pub const TICK_SIDE_MASK: u32 = 0b11;
pub const TICK_SIDE_UNKNOWN: u32 = 0;
/// The buyer was the taker (a buy).
pub const TICK_SIDE_BUY: u32 = 1;
/// The buyer was the maker (a sell).
pub const TICK_SIDE_SELL: u32 = 2;

pub const BAR_FLAG_BUILT_FROM_TICKS: u32 = 1 << 0;
pub const BAR_FLAG_IMPORTED: u32 = 1 << 1;
/// Bit 2 is reserved and must be zero: trading hours are a view setting.
pub const BAR_FLAG_SPIKE_FILTERED: u32 = 1 << 3;
/// Bar created or edited manually in the Quote Editor. Preserved across automatic
/// tick-to-1m rebuilds unless explicitly overwritten.
pub const BAR_FLAG_MANUAL: u32 = 1 << 4;
const BAR_KNOWN_FLAGS: u32 =
    BAR_FLAG_BUILT_FROM_TICKS | BAR_FLAG_IMPORTED | BAR_FLAG_SPIKE_FILTERED | BAR_FLAG_MANUAL;

/// Dates outside these day numbers (about 10,000 years either side of 1970) are refused,
/// so no calendar arithmetic can overflow.
const MAX_ABS_DAYS: i64 = 3_660_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IntradayStore {
    Ticks,
    Bars1m,
    Bars1s,
}

impl IntradayStore {
    pub fn magic(self) -> &'static [u8; 4] {
        match self {
            IntradayStore::Ticks => TICK_MAGIC,
            IntradayStore::Bars1m | IntradayStore::Bars1s => BAR_MAGIC,
        }
    }

    pub fn record_size(self) -> usize {
        match self {
            IntradayStore::Ticks => TICK_RECORD_SIZE,
            IntradayStore::Bars1m | IntradayStore::Bars1s => BAR_RECORD_SIZE,
        }
    }

    pub fn bar_length_seconds(self) -> u32 {
        match self {
            IntradayStore::Ticks => 0,
            IntradayStore::Bars1m => BAR_LENGTH_SECONDS_1M,
            IntradayStore::Bars1s => BAR_LENGTH_SECONDS_1S,
        }
    }

    pub(crate) fn label(self) -> &'static str {
        match self {
            IntradayStore::Ticks => "tick",
            IntradayStore::Bars1m => "1-minute bar",
            IntradayStore::Bars1s => "1-second bar",
        }
    }
}

/// What one partition file is for: whose data, at which scales, for which UTC range.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IntradayPartitionSpec {
    pub symbol: String,
    pub exchange: String,
    pub price_scale: u32,
    pub size_scale: u32,
    /// Inclusive, UTC microseconds.
    pub partition_start_us: i64,
    /// Exclusive, UTC microseconds.
    pub partition_end_us: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IntradayHeader {
    pub store: IntradayStore,
    pub record_count: u64,
    pub spec: IntradayPartitionSpec,
    pub records_crc32: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TickRecord {
    pub time_us: i64,
    pub price: i64,
    pub size: u64,
    pub flags: u32,
    pub sequence: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BarRecord {
    pub start_us: i64,
    pub open: i64,
    pub high: i64,
    pub low: i64,
    pub close: i64,
    pub volume: u64,
    pub open_interest: u64,
    pub trade_count: u32,
    pub flags: u32,
}

/// One step of the CRC-32 for one byte, a bit at a time.
const fn crc32_of_byte(byte: u32) -> u32 {
    let mut crc = byte;
    let mut bit = 0;
    while bit < 8 {
        let mask = (crc & 1).wrapping_neg();
        crc = (crc >> 1) ^ (0xEDB8_8320 & mask);
        bit += 1;
    }
    crc
}

/// `CRC32_TABLES[0]` takes one byte through the CRC-32. Table `n` takes a
/// byte that has `n` more bytes after it in a block of eight.
const CRC32_TABLES: [[u32; 256]; 8] = {
    let mut tables = [[0u32; 256]; 8];
    let mut byte = 0;
    while byte < 256 {
        tables[0][byte] = crc32_of_byte(byte as u32);
        byte += 1;
    }
    let mut table = 1;
    while table < 8 {
        let mut byte = 0;
        while byte < 256 {
            let before = tables[table - 1][byte];
            tables[table][byte] = (before >> 8) ^ tables[0][(before & 0xFF) as usize];
            byte += 1;
        }
        table += 1;
    }
    tables
};

/// CRC-32 over bytes that arrive in parts: `update` with each part in order,
/// then `finish`. The result is the `crc32` of all the bytes together.
#[derive(Debug, Clone, Copy)]
pub struct Crc32 {
    state: u32,
}

impl Crc32 {
    pub fn new() -> Self {
        Self { state: 0xFFFF_FFFF }
    }

    /// Eight bytes at a time through the tables, then the bytes that are left
    /// one at a time. The result is the one a bit-by-bit CRC-32 gives.
    pub fn update(&mut self, bytes: &[u8]) {
        let mut crc = self.state;
        let mut blocks = bytes.chunks_exact(8);
        for block in &mut blocks {
            let low = crc ^ u32::from_le_bytes([block[0], block[1], block[2], block[3]]);
            crc = CRC32_TABLES[7][(low & 0xFF) as usize]
                ^ CRC32_TABLES[6][((low >> 8) & 0xFF) as usize]
                ^ CRC32_TABLES[5][((low >> 16) & 0xFF) as usize]
                ^ CRC32_TABLES[4][(low >> 24) as usize]
                ^ CRC32_TABLES[3][block[4] as usize]
                ^ CRC32_TABLES[2][block[5] as usize]
                ^ CRC32_TABLES[1][block[6] as usize]
                ^ CRC32_TABLES[0][block[7] as usize];
        }
        for &byte in blocks.remainder() {
            crc = (crc >> 8) ^ CRC32_TABLES[0][((crc ^ u32::from(byte)) & 0xFF) as usize];
        }
        self.state = crc;
    }

    pub fn finish(self) -> u32 {
        !self.state
    }
}

impl Default for Crc32 {
    fn default() -> Self {
        Self::new()
    }
}

/// CRC-32 (IEEE 802.3, reflected polynomial 0xEDB88320), as used by zip and PNG.
pub fn crc32(bytes: &[u8]) -> u32 {
    let mut crc = Crc32::new();
    crc.update(bytes);
    crc.finish()
}

/// Days since 1 January 1970 for a proleptic Gregorian date.
pub(crate) fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let y = if month <= 2 { year - 1 } else { year };
    let era = y.div_euclid(400);
    let year_of_era = y.rem_euclid(400);
    let month_index = (month + 9) % 12;
    let day_of_year = (153 * month_index + 2) / 5 + day - 1;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    era * 146_097 + day_of_era - 719_468
}

/// Proleptic Gregorian `(year, month, day)` for days since 1 January 1970.
pub(crate) fn civil_from_days(days: i64) -> (i64, i64, i64) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let day_of_era = z.rem_euclid(146_097);
    let year_of_era =
        (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_index = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * month_index + 2) / 5 + 1;
    let month = if month_index < 10 {
        month_index + 3
    } else {
        month_index - 9
    };
    let year = year_of_era + era * 400 + if month <= 2 { 1 } else { 0 };
    (year, month, day)
}

pub(crate) fn utc_day_number(time_us: i64) -> Result<i64, String> {
    let days = time_us.div_euclid(MICROS_PER_DAY);
    if days.abs() > MAX_ABS_DAYS {
        return Err(format!(
            "Intraday time {time_us} is outside the supported date range."
        ));
    }
    Ok(days)
}

/// The UTC day `[start, end)` that holds `time_us`: the range of one tick partition.
pub fn tick_partition_bounds_us(time_us: i64) -> Result<(i64, i64), String> {
    let days = utc_day_number(time_us)?;
    Ok((days * MICROS_PER_DAY, (days + 1) * MICROS_PER_DAY))
}

/// The UTC calendar month `[start, end)` that holds `time_us`: the range of one
/// 1-minute bar partition.
pub fn bar_partition_bounds_us(time_us: i64) -> Result<(i64, i64), String> {
    let (year, month, _) = civil_from_days(utc_day_number(time_us)?);
    let (next_year, next_month) = if month == 12 {
        (year + 1, 1)
    } else {
        (year, month + 1)
    };
    Ok((
        days_from_civil(year, month, 1) * MICROS_PER_DAY,
        days_from_civil(next_year, next_month, 1) * MICROS_PER_DAY,
    ))
}

fn validate_name(label: &str, value: &str, field_size: usize) -> Result<(), String> {
    if value.is_empty() {
        return Err(format!("Intraday {label} is empty."));
    }
    if value.len() > field_size {
        return Err(format!(
            "Intraday {label} {value:?} is longer than {field_size} bytes."
        ));
    }
    if value.chars().any(char::is_control) {
        return Err(format!(
            "Intraday {label} {value:?} holds a control character."
        ));
    }
    Ok(())
}

fn validate_scale(label: &str, scale: u32) -> Result<(), String> {
    if scale == 0 || scale > INTRADAY_MAX_SCALE {
        return Err(format!(
            "Invalid intraday {label} scale {scale}; expected 1 to {INTRADAY_MAX_SCALE}."
        ));
    }
    Ok(())
}

fn validate_spec(store: IntradayStore, spec: &IntradayPartitionSpec) -> Result<(), String> {
    validate_name("symbol", &spec.symbol, SYMBOL_FIELD_SIZE)?;
    validate_name("exchange", &spec.exchange, EXCHANGE_FIELD_SIZE)?;
    validate_scale("price", spec.price_scale)?;
    validate_scale("size", spec.size_scale)?;
    let expected = match store {
        IntradayStore::Ticks | IntradayStore::Bars1s => {
            tick_partition_bounds_us(spec.partition_start_us)?
        }
        IntradayStore::Bars1m => bar_partition_bounds_us(spec.partition_start_us)?,
    };
    if (spec.partition_start_us, spec.partition_end_us) != expected {
        let unit = match store {
            IntradayStore::Ticks | IntradayStore::Bars1s => "UTC day",
            IntradayStore::Bars1m => "UTC calendar month",
        };
        return Err(format!(
            "Invalid {} partition range {}..{}; expected one whole {unit}.",
            store.label(),
            spec.partition_start_us,
            spec.partition_end_us
        ));
    }
    Ok(())
}

/// The checks every tick of a partition must pass, for ticks that arrive one
/// after another: `check` takes them in stored order.
#[derive(Debug, Default)]
pub(crate) struct TickOrderCheck {
    previous: Option<TickRecord>,
    index: u64,
}

impl TickOrderCheck {
    pub(crate) fn new() -> Self {
        Self::default()
    }

    pub(crate) fn check(
        &mut self,
        spec: &IntradayPartitionSpec,
        record: &TickRecord,
    ) -> Result<(), String> {
        let index = self.index;
        if record.time_us < spec.partition_start_us || record.time_us >= spec.partition_end_us {
            return Err(format!(
                "Tick {index} at {} is outside its partition.",
                record.time_us
            ));
        }
        if record.price <= 0 {
            return Err(format!(
                "Tick {index} has a non-positive price {}.",
                record.price
            ));
        }
        if record.flags & !TICK_SIDE_MASK != 0 || record.flags & TICK_SIDE_MASK == TICK_SIDE_MASK {
            return Err(format!(
                "Tick {index} has invalid flags {:#010x}.",
                record.flags
            ));
        }
        let expected_sequence = match &self.previous {
            Some(prior) if record.time_us < prior.time_us => {
                return Err(format!("Tick {index} is out of time order."));
            }
            Some(prior) if record.time_us == prior.time_us => prior
                .sequence
                .checked_add(1)
                .ok_or_else(|| format!("Tick {index} overflows the sequence number."))?,
            _ => 0,
        };
        if record.sequence != expected_sequence {
            return Err(format!(
                "Tick {index} has sequence {}; expected {expected_sequence}.",
                record.sequence
            ));
        }
        self.previous = Some(*record);
        self.index += 1;
        Ok(())
    }
}

fn validate_ticks(spec: &IntradayPartitionSpec, records: &[TickRecord]) -> Result<(), String> {
    let mut check = TickOrderCheck::new();
    for record in records {
        check.check(spec, record)?;
    }
    Ok(())
}

fn validate_bars(
    store: IntradayStore,
    spec: &IntradayPartitionSpec,
    records: &[BarRecord],
) -> Result<(), String> {
    let length_us = i64::from(store.bar_length_seconds()) * MICROS_PER_SECOND;
    let unit = match store {
        IntradayStore::Bars1s => "second",
        _ => "minute",
    };
    let mut previous_start: Option<i64> = None;
    for (index, record) in records.iter().enumerate() {
        if record.start_us < spec.partition_start_us || record.start_us >= spec.partition_end_us {
            return Err(format!(
                "Bar {index} at {} is outside its partition.",
                record.start_us
            ));
        }
        if record.start_us.rem_euclid(length_us) != 0 {
            return Err(format!(
                "Bar {index} at {} does not start on a whole {unit}.",
                record.start_us
            ));
        }
        if previous_start.is_some_and(|prior| record.start_us <= prior) {
            return Err(format!(
                "Bar {index} is out of time order or repeats a {unit}."
            ));
        }
        if record.open <= 0 || record.high <= 0 || record.low <= 0 || record.close <= 0 {
            return Err(format!("Bar {index} has a non-positive price."));
        }
        if record.high < record.low
            || record.high < record.open
            || record.high < record.close
            || record.low > record.open
            || record.low > record.close
        {
            return Err(format!(
                "Bar {index} has a high or low that does not hold its open and close."
            ));
        }
        if record.flags & !BAR_KNOWN_FLAGS != 0 {
            return Err(format!(
                "Bar {index} has invalid flags {:#010x}.",
                record.flags
            ));
        }
        let built = record.flags & BAR_FLAG_BUILT_FROM_TICKS != 0;
        let imported = record.flags & BAR_FLAG_IMPORTED != 0;
        let manual = record.flags & BAR_FLAG_MANUAL != 0;
        if (built && imported) || (!manual && !built && !imported) {
            return Err(format!(
                "Bar {index} must be either built from ticks or imported."
            ));
        }
        if !manual
            && imported
            && (record.trade_count != 0 || record.flags & BAR_FLAG_SPIKE_FILTERED != 0)
        {
            return Err(format!(
                "Imported bar {index} carries a trade count or a spike-filter flag."
            ));
        }
        if manual && !built && (record.flags & BAR_FLAG_SPIKE_FILTERED != 0) {
            return Err(format!(
                "Manual bar {index} without built-from-ticks carries a spike-filter flag."
            ));
        }
        if !manual && built && record.trade_count == 0 {
            return Err(format!("Bar {index} built from ticks has no trade."));
        }
        previous_start = Some(record.start_us);
    }
    Ok(())
}

pub fn encode_tick_record(record: &TickRecord) -> [u8; TICK_RECORD_SIZE] {
    let mut buf = [0u8; TICK_RECORD_SIZE];
    buf[0..8].copy_from_slice(&record.time_us.to_le_bytes());
    buf[8..16].copy_from_slice(&record.price.to_le_bytes());
    buf[16..24].copy_from_slice(&record.size.to_le_bytes());
    buf[24..28].copy_from_slice(&record.flags.to_le_bytes());
    buf[28..32].copy_from_slice(&record.sequence.to_le_bytes());
    buf
}

pub fn decode_tick_record(buf: &[u8; TICK_RECORD_SIZE]) -> TickRecord {
    TickRecord {
        time_us: read_i64(buf, 0),
        price: read_i64(buf, 8),
        size: read_u64(buf, 16),
        flags: read_u32(buf, 24),
        sequence: read_u32(buf, 28),
    }
}

pub fn encode_bar_record(record: &BarRecord) -> [u8; BAR_RECORD_SIZE] {
    let mut buf = [0u8; BAR_RECORD_SIZE];
    buf[0..8].copy_from_slice(&record.start_us.to_le_bytes());
    buf[8..16].copy_from_slice(&record.open.to_le_bytes());
    buf[16..24].copy_from_slice(&record.high.to_le_bytes());
    buf[24..32].copy_from_slice(&record.low.to_le_bytes());
    buf[32..40].copy_from_slice(&record.close.to_le_bytes());
    buf[40..48].copy_from_slice(&record.volume.to_le_bytes());
    buf[48..56].copy_from_slice(&record.open_interest.to_le_bytes());
    buf[56..60].copy_from_slice(&record.trade_count.to_le_bytes());
    buf[60..64].copy_from_slice(&record.flags.to_le_bytes());
    buf
}

pub fn decode_bar_record(buf: &[u8; BAR_RECORD_SIZE]) -> BarRecord {
    BarRecord {
        start_us: read_i64(buf, 0),
        open: read_i64(buf, 8),
        high: read_i64(buf, 16),
        low: read_i64(buf, 24),
        close: read_i64(buf, 32),
        volume: read_u64(buf, 40),
        open_interest: read_u64(buf, 48),
        trade_count: read_u32(buf, 56),
        flags: read_u32(buf, 60),
    }
}

fn read_u16(bytes: &[u8], offset: usize) -> u16 {
    u16::from_le_bytes([bytes[offset], bytes[offset + 1]])
}

fn read_u32(bytes: &[u8], offset: usize) -> u32 {
    let mut raw = [0u8; 4];
    raw.copy_from_slice(&bytes[offset..offset + 4]);
    u32::from_le_bytes(raw)
}

fn read_u64(bytes: &[u8], offset: usize) -> u64 {
    let mut raw = [0u8; 8];
    raw.copy_from_slice(&bytes[offset..offset + 8]);
    u64::from_le_bytes(raw)
}

fn read_i64(bytes: &[u8], offset: usize) -> i64 {
    let mut raw = [0u8; 8];
    raw.copy_from_slice(&bytes[offset..offset + 8]);
    i64::from_le_bytes(raw)
}

fn encode_header(
    store: IntradayStore,
    spec: &IntradayPartitionSpec,
    record_count: u64,
    records_crc32: u32,
) -> [u8; INTRADAY_HEADER_SIZE] {
    let mut buf = [0u8; INTRADAY_HEADER_SIZE];
    buf[0..4].copy_from_slice(store.magic());
    buf[4..6].copy_from_slice(&INTRADAY_FORMAT_VERSION.to_le_bytes());
    buf[6..8].copy_from_slice(&(store.record_size() as u16).to_le_bytes());
    buf[8..16].copy_from_slice(&record_count.to_le_bytes());
    buf[16..20].copy_from_slice(&spec.price_scale.to_le_bytes());
    buf[20..24].copy_from_slice(&spec.size_scale.to_le_bytes());
    buf[24..24 + spec.symbol.len()].copy_from_slice(spec.symbol.as_bytes());
    buf[56..56 + spec.exchange.len()].copy_from_slice(spec.exchange.as_bytes());
    buf[72..80].copy_from_slice(&spec.partition_start_us.to_le_bytes());
    buf[80..88].copy_from_slice(&spec.partition_end_us.to_le_bytes());
    buf[88..92].copy_from_slice(&store.bar_length_seconds().to_le_bytes());
    buf[92..96].copy_from_slice(&RECORD_KIND_TRADE.to_le_bytes());
    buf[96..100].copy_from_slice(&records_crc32.to_le_bytes());
    let header_crc32 = crc32(&buf[..HEADER_CRC_OFFSET]);
    buf[HEADER_CRC_OFFSET..HEADER_RESERVED_OFFSET].copy_from_slice(&header_crc32.to_le_bytes());
    buf
}

fn decode_name(label: &str, field: &[u8]) -> Result<String, String> {
    let length = field
        .iter()
        .position(|&byte| byte == 0)
        .unwrap_or(field.len());
    if field[length..].iter().any(|&byte| byte != 0) {
        return Err(format!("Intraday {label} field holds bytes after its end."));
    }
    let value = std::str::from_utf8(&field[..length])
        .map_err(|_| format!("Intraday {label} field is not valid UTF-8."))?;
    validate_name(label, value, field.len())?;
    Ok(value.to_string())
}

/// Reads and validates the 128-byte header at the start of `bytes`, including
/// its own checksum, so a header can be trusted without reading the records.
/// It does not look at the records; `decode_tick_partition` and
/// `decode_bar_partition` validate the whole file.
pub fn decode_intraday_header(bytes: &[u8]) -> Result<IntradayHeader, String> {
    if bytes.len() < INTRADAY_HEADER_SIZE {
        return Err(format!(
            "Truncated intraday file: {} bytes, a header needs {INTRADAY_HEADER_SIZE}.",
            bytes.len()
        ));
    }
    let store = match &bytes[0..4] {
        magic if magic == TICK_MAGIC => IntradayStore::Ticks,
        magic if magic == BAR_MAGIC && read_u32(bytes, 88) == BAR_LENGTH_SECONDS_1S => {
            IntradayStore::Bars1s
        }
        magic if magic == BAR_MAGIC => IntradayStore::Bars1m,
        _ => return Err("Invalid intraday magic: expected TKT1 or IBR1.".to_string()),
    };
    let version = read_u16(bytes, 4);
    if version != INTRADAY_FORMAT_VERSION {
        return Err(format!(
            "Unsupported intraday version {version}; expected {INTRADAY_FORMAT_VERSION}."
        ));
    }
    let header_crc32 = read_u32(bytes, HEADER_CRC_OFFSET);
    let actual_header_crc32 = crc32(&bytes[..HEADER_CRC_OFFSET]);
    if actual_header_crc32 != header_crc32 {
        return Err(format!(
            "Intraday header CRC-32 mismatch: stored {header_crc32:#010x}, header {actual_header_crc32:#010x}."
        ));
    }
    let record_size = read_u16(bytes, 6) as usize;
    if record_size != store.record_size() {
        return Err(format!(
            "Unsupported {} record size {record_size}; expected {}.",
            store.label(),
            store.record_size()
        ));
    }
    let bar_length = read_u32(bytes, 88);
    if bar_length != store.bar_length_seconds() {
        return Err(format!(
            "Unsupported {} bar length {bar_length}; expected {}.",
            store.label(),
            store.bar_length_seconds()
        ));
    }
    let record_kind = read_u32(bytes, 92);
    if record_kind != RECORD_KIND_TRADE {
        return Err(format!(
            "Unsupported intraday record kind {record_kind}; expected {RECORD_KIND_TRADE}."
        ));
    }
    if bytes[HEADER_RESERVED_OFFSET..INTRADAY_HEADER_SIZE]
        .iter()
        .any(|&byte| byte != 0)
    {
        return Err("Intraday header reserved bytes are not zero.".to_string());
    }
    let spec = IntradayPartitionSpec {
        symbol: decode_name("symbol", &bytes[24..56])?,
        exchange: decode_name("exchange", &bytes[56..72])?,
        price_scale: read_u32(bytes, 16),
        size_scale: read_u32(bytes, 20),
        partition_start_us: read_i64(bytes, 72),
        partition_end_us: read_i64(bytes, 80),
    };
    validate_spec(store, &spec)?;
    Ok(IntradayHeader {
        store,
        record_count: read_u64(bytes, 8),
        spec,
        records_crc32: read_u32(bytes, 96),
    })
}

fn encode_partition(
    store: IntradayStore,
    spec: &IntradayPartitionSpec,
    record_count: usize,
    record_bytes: Vec<u8>,
) -> Vec<u8> {
    let header = encode_header(store, spec, record_count as u64, crc32(&record_bytes));
    let mut file = Vec::with_capacity(INTRADAY_HEADER_SIZE + record_bytes.len());
    file.extend_from_slice(&header);
    file.extend_from_slice(&record_bytes);
    file
}

/// Builds the bytes of one tick partition file. Records must already be sorted
/// by time, then sequence, and lie inside the partition's UTC day.
pub fn encode_tick_partition(
    spec: &IntradayPartitionSpec,
    records: &[TickRecord],
) -> Result<Vec<u8>, String> {
    validate_spec(IntradayStore::Ticks, spec)?;
    if records.is_empty() {
        return Err("A tick partition needs at least one record.".to_string());
    }
    validate_ticks(spec, records)?;
    let mut record_bytes = Vec::with_capacity(records.len() * TICK_RECORD_SIZE);
    for record in records {
        record_bytes.extend_from_slice(&encode_tick_record(record));
    }
    Ok(encode_partition(
        IntradayStore::Ticks,
        spec,
        records.len(),
        record_bytes,
    ))
}

/// Builds the bytes of one 1-minute bar partition file. Records must already be
/// sorted by start time, one per minute, inside the partition's UTC month.
pub fn encode_bar_partition(
    spec: &IntradayPartitionSpec,
    records: &[BarRecord],
) -> Result<Vec<u8>, String> {
    encode_bars(IntradayStore::Bars1m, spec, records)
}

/// The same for 1-second bars, one per second, inside the partition's UTC day.
pub fn encode_second_partition(
    spec: &IntradayPartitionSpec,
    records: &[BarRecord],
) -> Result<Vec<u8>, String> {
    encode_bars(IntradayStore::Bars1s, spec, records)
}

fn encode_bars(
    store: IntradayStore,
    spec: &IntradayPartitionSpec,
    records: &[BarRecord],
) -> Result<Vec<u8>, String> {
    validate_spec(store, spec)?;
    if records.is_empty() {
        return Err(format!(
            "A {} partition needs at least one record.",
            store.label()
        ));
    }
    validate_bars(store, spec, records)?;
    let mut record_bytes = Vec::with_capacity(records.len() * BAR_RECORD_SIZE);
    for record in records {
        record_bytes.extend_from_slice(&encode_bar_record(record));
    }
    Ok(encode_partition(store, spec, records.len(), record_bytes))
}

/// Validates the header, the file length and the CRC-32, and returns the header
/// with the record bytes.
fn decode_partition(
    expected: IntradayStore,
    bytes: &[u8],
) -> Result<(IntradayHeader, &[u8]), String> {
    let header = decode_intraday_header(bytes)?;
    if header.store != expected {
        return Err(format!(
            "Expected a {} partition; found a {} partition.",
            expected.label(),
            header.store.label()
        ));
    }
    if header.record_count == 0 {
        return Err(format!(
            "A {} partition needs at least one record.",
            expected.label()
        ));
    }
    let record_bytes = &bytes[INTRADAY_HEADER_SIZE..];
    let expected_length = header
        .record_count
        .checked_mul(expected.record_size() as u64)
        .ok_or_else(|| "Intraday record count overflows the file length.".to_string())?;
    if record_bytes.len() as u64 != expected_length {
        return Err(format!(
            "Intraday file length does not match its record count: {} record bytes, expected {expected_length}.",
            record_bytes.len()
        ));
    }
    let actual_crc32 = crc32(record_bytes);
    if actual_crc32 != header.records_crc32 {
        return Err(format!(
            "Intraday record CRC-32 mismatch: header {:#010x}, records {actual_crc32:#010x}.",
            header.records_crc32
        ));
    }
    Ok((header, record_bytes))
}

/// Reads one whole tick partition file and refuses it unless every check passes.
pub fn decode_tick_partition(bytes: &[u8]) -> Result<(IntradayHeader, Vec<TickRecord>), String> {
    let (header, record_bytes) = decode_partition(IntradayStore::Ticks, bytes)?;
    let mut records = Vec::with_capacity(record_bytes.len() / TICK_RECORD_SIZE);
    for chunk in record_bytes.chunks_exact(TICK_RECORD_SIZE) {
        let mut raw = [0u8; TICK_RECORD_SIZE];
        raw.copy_from_slice(chunk);
        records.push(decode_tick_record(&raw));
    }
    validate_ticks(&header.spec, &records)?;
    Ok((header, records))
}

/// Reads one whole 1-minute bar partition file and refuses it unless every check passes.
pub fn decode_bar_partition(bytes: &[u8]) -> Result<(IntradayHeader, Vec<BarRecord>), String> {
    decode_bars(IntradayStore::Bars1m, bytes)
}

/// The same for 1-second bars.
pub fn decode_second_partition(bytes: &[u8]) -> Result<(IntradayHeader, Vec<BarRecord>), String> {
    decode_bars(IntradayStore::Bars1s, bytes)
}

fn decode_bars(
    store: IntradayStore,
    bytes: &[u8],
) -> Result<(IntradayHeader, Vec<BarRecord>), String> {
    let (header, record_bytes) = decode_partition(store, bytes)?;
    let mut records = Vec::with_capacity(record_bytes.len() / BAR_RECORD_SIZE);
    for chunk in record_bytes.chunks_exact(BAR_RECORD_SIZE) {
        let mut raw = [0u8; BAR_RECORD_SIZE];
        raw.copy_from_slice(chunk);
        records.push(decode_bar_record(&raw));
    }
    validate_bars(store, &header.spec, &records)?;
    Ok((header, records))
}

#[cfg(test)]
mod tests {
    use super::*;

    // 1 October 2026 00:00:00 UTC and the month around it, in microseconds.
    const DAY_START: i64 = 1_790_812_800_000_000;
    const DAY_END: i64 = 1_790_899_200_000_000;
    const MONTH_END: i64 = 1_793_491_200_000_000;

    fn tick_spec() -> IntradayPartitionSpec {
        IntradayPartitionSpec {
            symbol: "BTCUSD".to_string(),
            exchange: "CRYPTO".to_string(),
            price_scale: INTRADAY_DEFAULT_PRICE_SCALE,
            size_scale: INTRADAY_DEFAULT_SIZE_SCALE,
            partition_start_us: DAY_START,
            partition_end_us: DAY_END,
        }
    }

    fn bar_spec() -> IntradayPartitionSpec {
        IntradayPartitionSpec {
            partition_end_us: MONTH_END,
            ..tick_spec()
        }
    }

    fn sample_ticks() -> Vec<TickRecord> {
        vec![
            TickRecord {
                time_us: DAY_START + 225_703,
                price: 8_530_050_000_000,
                size: 3,
                flags: TICK_SIDE_BUY,
                sequence: 0,
            },
            TickRecord {
                time_us: DAY_START + 225_703,
                price: 8_530_000_000_000,
                size: 12,
                flags: TICK_SIDE_SELL,
                sequence: 1,
            },
            TickRecord {
                time_us: DAY_END - 1,
                price: 8_531_000_000_000,
                size: 1,
                flags: TICK_SIDE_UNKNOWN,
                sequence: 0,
            },
        ]
    }

    fn sample_bars() -> Vec<BarRecord> {
        vec![
            BarRecord {
                start_us: DAY_START,
                open: 8_530_000_000_000,
                high: 8_532_500_000_000,
                low: 8_529_950_000_000,
                close: 8_531_000_000_000,
                volume: 4_321,
                open_interest: 0,
                trade_count: 187,
                flags: BAR_FLAG_BUILT_FROM_TICKS | BAR_FLAG_SPIKE_FILTERED,
            },
            BarRecord {
                start_us: DAY_START + 2 * MICROS_PER_MINUTE,
                open: 8_531_000_000_000,
                high: 8_531_000_000_000,
                low: 8_531_000_000_000,
                close: 8_531_000_000_000,
                volume: 0,
                open_interest: 77,
                trade_count: 0,
                flags: BAR_FLAG_IMPORTED,
            },
        ]
    }

    /// Rewrites both checksums after a test edits record bytes, so the test
    /// reaches the check it is aimed at instead of stopping at a checksum.
    fn reseal(file: &mut [u8]) {
        let crc = crc32(&file[INTRADAY_HEADER_SIZE..]);
        file[96..100].copy_from_slice(&crc.to_le_bytes());
        reseal_header(file);
    }

    /// Rewrites only the header checksum after a test edits a header field.
    fn reseal_header(file: &mut [u8]) {
        let crc = crc32(&file[..100]);
        file[100..104].copy_from_slice(&crc.to_le_bytes());
    }

    fn assert_refused<T: std::fmt::Debug>(result: Result<T, String>, expected: &str) {
        let error = result.expect_err("the input must be refused");
        assert!(
            error.contains(expected),
            "expected an error containing {expected:?}, got {error:?}"
        );
    }

    #[test]
    fn crc32_matches_the_standard_check_values() {
        assert_eq!(crc32(b""), 0);
        assert_eq!(crc32(b"123456789"), 0xCBF4_3926);
        assert_eq!(crc32(b"a"), 0xE8B7_BE43);
    }

    /// The CRC-32 as its definition reads, a bit at a time.
    fn crc32_bit_by_bit(bytes: &[u8]) -> u32 {
        let mut crc = 0xFFFF_FFFF_u32;
        for &byte in bytes {
            crc ^= u32::from(byte);
            for _ in 0..8 {
                let mask = (crc & 1).wrapping_neg();
                crc = (crc >> 1) ^ (0xEDB8_8320 & mask);
            }
        }
        !crc
    }

    #[test]
    fn the_crc32_through_tables_is_the_crc32_bit_by_bit() {
        let mut state = 0x9E37_79B9_7F4A_7C15_u64;
        let bytes: Vec<u8> = (0..4_099)
            .map(|_| {
                state = state
                    .wrapping_mul(6_364_136_223_846_793_005)
                    .wrapping_add(1_442_695_040_888_963_407);
                (state >> 56) as u8
            })
            .collect();
        // Every length around the block of eight, from every start.
        for start in 0..9 {
            for length in 0..70 {
                let slice = &bytes[start..start + length];
                assert_eq!(crc32(slice), crc32_bit_by_bit(slice), "{start}+{length}");
            }
        }
        assert_eq!(crc32(&bytes), crc32_bit_by_bit(&bytes));
        // In parts of every size, whatever the part's place in a block.
        for size in [1, 3, 7, 8, 9, 64, 1_000] {
            let mut crc = Crc32::new();
            for part in bytes.chunks(size) {
                crc.update(part);
            }
            assert_eq!(crc.finish(), crc32_bit_by_bit(&bytes), "parts of {size}");
        }
    }

    #[test]
    fn partition_bounds_follow_the_utc_calendar() {
        assert_eq!(
            tick_partition_bounds_us(DAY_START + 225_703).unwrap(),
            (DAY_START, DAY_END)
        );
        assert_eq!(
            tick_partition_bounds_us(DAY_END - 1).unwrap(),
            (DAY_START, DAY_END)
        );
        assert_eq!(
            bar_partition_bounds_us(DAY_END + 5).unwrap(),
            (DAY_START, MONTH_END)
        );
        // February of a leap year: 1 February 2024 to 1 March 2024.
        assert_eq!(
            bar_partition_bounds_us(1_706_745_600_000_000 + 1).unwrap(),
            (1_706_745_600_000_000, 1_709_251_200_000_000)
        );
        // December rolls into January of the next year: 1 December 2026 to 1 January 2027.
        assert_eq!(
            bar_partition_bounds_us(1_798_761_600_000_000 - 1).unwrap(),
            (1_796_083_200_000_000, 1_798_761_600_000_000)
        );
        // Times before 1970 still fall into whole days and months.
        assert_eq!(tick_partition_bounds_us(-1).unwrap(), (-MICROS_PER_DAY, 0));
        assert_eq!(
            bar_partition_bounds_us(-1).unwrap(),
            (-31 * MICROS_PER_DAY, 0)
        );
        assert_refused(tick_partition_bounds_us(i64::MAX), "supported date range");
        assert_refused(bar_partition_bounds_us(i64::MIN), "supported date range");
    }

    #[test]
    fn tick_record_bytes_are_golden() {
        let record = TickRecord {
            time_us: 0x0102_0304_0506_0708,
            price: 0x1112_1314_1516_1718,
            size: 0x2122_2324_2526_2728,
            flags: TICK_SIDE_SELL,
            sequence: 0x4142_4344,
        };
        let expected: [u8; TICK_RECORD_SIZE] = [
            0x08, 0x07, 0x06, 0x05, 0x04, 0x03, 0x02, 0x01, // time
            0x18, 0x17, 0x16, 0x15, 0x14, 0x13, 0x12, 0x11, // price
            0x28, 0x27, 0x26, 0x25, 0x24, 0x23, 0x22, 0x21, // size
            0x02, 0x00, 0x00, 0x00, // flags
            0x44, 0x43, 0x42, 0x41, // sequence
        ];
        assert_eq!(encode_tick_record(&record), expected);
        assert_eq!(decode_tick_record(&expected), record);
    }

    #[test]
    fn bar_record_bytes_are_golden() {
        let record = BarRecord {
            start_us: 0x0102_0304_0506_0708,
            open: 0x1112_1314_1516_1718,
            high: 0x2122_2324_2526_2728,
            low: 0x3132_3334_3536_3738,
            close: 0x4142_4344_4546_4748,
            volume: 0x5152_5354_5556_5758,
            open_interest: 0x6162_6364_6566_6768,
            trade_count: 0x7172_7374,
            flags: 0x0000_0009,
        };
        let expected: [u8; BAR_RECORD_SIZE] = [
            0x08, 0x07, 0x06, 0x05, 0x04, 0x03, 0x02, 0x01, // start
            0x18, 0x17, 0x16, 0x15, 0x14, 0x13, 0x12, 0x11, // open
            0x28, 0x27, 0x26, 0x25, 0x24, 0x23, 0x22, 0x21, // high
            0x38, 0x37, 0x36, 0x35, 0x34, 0x33, 0x32, 0x31, // low
            0x48, 0x47, 0x46, 0x45, 0x44, 0x43, 0x42, 0x41, // close
            0x58, 0x57, 0x56, 0x55, 0x54, 0x53, 0x52, 0x51, // volume
            0x68, 0x67, 0x66, 0x65, 0x64, 0x63, 0x62, 0x61, // open interest
            0x74, 0x73, 0x72, 0x71, // trade count
            0x09, 0x00, 0x00, 0x00, // flags
        ];
        assert_eq!(encode_bar_record(&record), expected);
        assert_eq!(decode_bar_record(&expected), record);
    }

    #[test]
    fn tick_header_bytes_are_golden() {
        let file = encode_tick_partition(&tick_spec(), &sample_ticks()).unwrap();
        assert_eq!(file.len(), INTRADAY_HEADER_SIZE + 3 * TICK_RECORD_SIZE);
        let mut expected = [0u8; INTRADAY_HEADER_SIZE];
        expected[0..4].copy_from_slice(b"TKT1");
        expected[4..6].copy_from_slice(&[0x01, 0x00]); // version 1
        expected[6..8].copy_from_slice(&[0x20, 0x00]); // record size 32
        expected[8..16].copy_from_slice(&[0x03, 0, 0, 0, 0, 0, 0, 0]); // 3 records
        expected[16..20].copy_from_slice(&[0x00, 0xE1, 0xF5, 0x05]); // 100,000,000
        expected[20..24].copy_from_slice(&[0x01, 0x00, 0x00, 0x00]); // size scale 1
        expected[24..30].copy_from_slice(b"BTCUSD");
        expected[56..62].copy_from_slice(b"CRYPTO");
        // 1,790,812,800,000,000 = 0x0006_5CBC_18CD_A000
        expected[72..80].copy_from_slice(&[0x00, 0xA0, 0xCD, 0x18, 0xBC, 0x5C, 0x06, 0x00]);
        // 1,790,899,200,000,000 = 0x0006_5CD0_36A5_0000
        expected[80..88].copy_from_slice(&[0x00, 0x00, 0xA5, 0x36, 0xD0, 0x5C, 0x06, 0x00]);
        expected[88..92].copy_from_slice(&[0, 0, 0, 0]); // ticks carry no bar length
        expected[92..96].copy_from_slice(&[0x01, 0x00, 0x00, 0x00]); // trades
                                                                     // The records' checksum, worked out outside this program (zlib's crc32
                                                                     // of the three golden records above): 0x58E7_C567.
        expected[96..100].copy_from_slice(&[0x67, 0xC5, 0xE7, 0x58]);
        assert_eq!(crc32(&file[INTRADAY_HEADER_SIZE..]), 0x58E7_C567);
        // The header's checksum over bytes 0..100, worked out the same way.
        expected[100..104].copy_from_slice(&[0xBA, 0x0C, 0x00, 0xC1]);
        assert_eq!(&file[..INTRADAY_HEADER_SIZE], &expected[..]);
    }

    #[test]
    fn bar_header_bytes_are_golden() {
        let file = encode_bar_partition(&bar_spec(), &sample_bars()).unwrap();
        assert_eq!(file.len(), INTRADAY_HEADER_SIZE + 2 * BAR_RECORD_SIZE);
        assert_eq!(&file[0..4], b"IBR1");
        assert_eq!(&file[4..6], &[0x01, 0x00]);
        assert_eq!(&file[6..8], &[0x40, 0x00]); // record size 64
        assert_eq!(&file[8..16], &[0x02, 0, 0, 0, 0, 0, 0, 0]);
        assert_eq!(&file[16..20], &[0x00, 0xE1, 0xF5, 0x05]);
        assert_eq!(&file[20..24], &[0x01, 0x00, 0x00, 0x00]);
        assert_eq!(&file[24..30], b"BTCUSD");
        assert!(file[30..56].iter().all(|&byte| byte == 0));
        assert_eq!(&file[56..62], b"CRYPTO");
        assert!(file[62..72].iter().all(|&byte| byte == 0));
        assert_eq!(
            &file[72..80],
            &[0x00, 0xA0, 0xCD, 0x18, 0xBC, 0x5C, 0x06, 0x00]
        );
        // 1,793,491,200,000,000 = 0x0006_5F2B_B5E2_4000
        assert_eq!(
            &file[80..88],
            &[0x00, 0x40, 0xE2, 0xB5, 0x2B, 0x5F, 0x06, 0x00]
        );
        let crc = crc32(&file[INTRADAY_HEADER_SIZE..]);
        assert_eq!(&file[96..100], &crc.to_le_bytes());
        assert_eq!(&file[88..92], &[0x3C, 0x00, 0x00, 0x00]); // 60 seconds
        assert_eq!(&file[92..96], &[0x01, 0x00, 0x00, 0x00]);
        let header_crc = crc32(&file[..100]);
        assert_eq!(&file[100..104], &header_crc.to_le_bytes());
        assert!(file[104..INTRADAY_HEADER_SIZE]
            .iter()
            .all(|&byte| byte == 0));
    }

    #[test]
    fn tick_partition_round_trips() {
        let records = sample_ticks();
        let file = encode_tick_partition(&tick_spec(), &records).unwrap();
        let (header, decoded) = decode_tick_partition(&file).unwrap();
        assert_eq!(header.store, IntradayStore::Ticks);
        assert_eq!(header.record_count, 3);
        assert_eq!(header.spec, tick_spec());
        assert_eq!(header.records_crc32, crc32(&file[INTRADAY_HEADER_SIZE..]));
        assert_eq!(decoded, records);
        // Encoding the same partition twice gives identical bytes.
        assert_eq!(file, encode_tick_partition(&tick_spec(), &records).unwrap());
    }

    #[test]
    fn bar_partition_round_trips() {
        let records = sample_bars();
        let file = encode_bar_partition(&bar_spec(), &records).unwrap();
        let (header, decoded) = decode_bar_partition(&file).unwrap();
        assert_eq!(header.store, IntradayStore::Bars1m);
        assert_eq!(header.record_count, 2);
        assert_eq!(header.spec, bar_spec());
        assert_eq!(decoded, records);
        assert_eq!(decode_intraday_header(&file).unwrap(), header);
    }

    #[test]
    fn names_fill_their_whole_field_and_keep_non_ascii_text() {
        let mut spec = tick_spec();
        spec.symbol = "S".repeat(SYMBOL_FIELD_SIZE);
        spec.exchange = "É".repeat(EXCHANGE_FIELD_SIZE / 2);
        let file = encode_tick_partition(&spec, &sample_ticks()).unwrap();
        let (header, _) = decode_tick_partition(&file).unwrap();
        assert_eq!(header.spec, spec);
    }

    #[test]
    fn invalid_specs_are_refused() {
        let ticks = sample_ticks();
        let mut spec = tick_spec();
        spec.symbol.clear();
        assert_refused(encode_tick_partition(&spec, &ticks), "symbol is empty");

        let mut spec = tick_spec();
        spec.symbol = "S".repeat(SYMBOL_FIELD_SIZE + 1);
        assert_refused(encode_tick_partition(&spec, &ticks), "longer than 32");

        let mut spec = tick_spec();
        spec.exchange = "E".repeat(EXCHANGE_FIELD_SIZE + 1);
        assert_refused(encode_tick_partition(&spec, &ticks), "longer than 16");

        let mut spec = tick_spec();
        spec.symbol = "BTC\0USD".to_string();
        assert_refused(encode_tick_partition(&spec, &ticks), "control character");

        let mut spec = tick_spec();
        spec.price_scale = 0;
        assert_refused(encode_tick_partition(&spec, &ticks), "price scale");

        let mut spec = tick_spec();
        spec.size_scale = INTRADAY_MAX_SCALE + 1;
        assert_refused(encode_tick_partition(&spec, &ticks), "size scale");

        // A tick partition is exactly one UTC day.
        let mut spec = tick_spec();
        spec.partition_start_us += 1;
        assert_refused(encode_tick_partition(&spec, &ticks), "one whole UTC day");
        let mut spec = tick_spec();
        spec.partition_end_us = MONTH_END;
        assert_refused(encode_tick_partition(&spec, &ticks), "one whole UTC day");

        // A bar partition is exactly one UTC calendar month.
        assert_refused(
            encode_bar_partition(&tick_spec(), &sample_bars()),
            "one whole UTC calendar month",
        );
        let mut spec = bar_spec();
        spec.partition_start_us = DAY_END;
        assert_refused(
            encode_bar_partition(&spec, &sample_bars()),
            "one whole UTC calendar month",
        );

        assert_refused(
            encode_tick_partition(&tick_spec(), &[]),
            "at least one record",
        );
        assert_refused(
            encode_bar_partition(&bar_spec(), &[]),
            "at least one record",
        );
    }

    #[test]
    fn invalid_ticks_are_refused() {
        let spec = tick_spec();

        let mut ticks = sample_ticks();
        ticks[0].time_us = DAY_START - 1;
        assert_refused(
            encode_tick_partition(&spec, &ticks),
            "outside its partition",
        );

        let mut ticks = sample_ticks();
        ticks[2].time_us = DAY_END;
        assert_refused(
            encode_tick_partition(&spec, &ticks),
            "outside its partition",
        );

        let mut ticks = sample_ticks();
        ticks[0].price = 0;
        assert_refused(encode_tick_partition(&spec, &ticks), "non-positive price");

        let mut ticks = sample_ticks();
        ticks[1].price = -5;
        assert_refused(encode_tick_partition(&spec, &ticks), "non-positive price");

        let mut ticks = sample_ticks();
        ticks[0].flags = 3;
        assert_refused(encode_tick_partition(&spec, &ticks), "invalid flags");

        let mut ticks = sample_ticks();
        ticks[0].flags = TICK_SIDE_BUY | 0b100;
        assert_refused(encode_tick_partition(&spec, &ticks), "invalid flags");

        let mut ticks = sample_ticks();
        ticks.swap(1, 2);
        assert_refused(encode_tick_partition(&spec, &ticks), "out of time order");

        let mut ticks = sample_ticks();
        ticks[1].sequence = 0;
        assert_refused(encode_tick_partition(&spec, &ticks), "expected 1");

        let mut ticks = sample_ticks();
        ticks[2].sequence = 1;
        assert_refused(encode_tick_partition(&spec, &ticks), "expected 0");

        let mut ticks = sample_ticks();
        ticks[0].sequence = 7;
        assert_refused(encode_tick_partition(&spec, &ticks), "expected 0");
    }

    #[test]
    fn invalid_bars_are_refused() {
        let spec = bar_spec();

        let mut bars = sample_bars();
        bars[0].start_us = DAY_START - MICROS_PER_MINUTE;
        assert_refused(encode_bar_partition(&spec, &bars), "outside its partition");

        let mut bars = sample_bars();
        bars[1].start_us = MONTH_END;
        assert_refused(encode_bar_partition(&spec, &bars), "outside its partition");

        let mut bars = sample_bars();
        bars[1].start_us += MICROS_PER_SECOND;
        assert_refused(encode_bar_partition(&spec, &bars), "whole minute");

        let mut bars = sample_bars();
        bars[1].start_us = bars[0].start_us;
        assert_refused(encode_bar_partition(&spec, &bars), "repeats a minute");

        let mut bars = sample_bars();
        bars.swap(0, 1);
        assert_refused(encode_bar_partition(&spec, &bars), "out of time order");

        let mut bars = sample_bars();
        bars[0].low = 0;
        assert_refused(encode_bar_partition(&spec, &bars), "non-positive price");

        let mut bars = sample_bars();
        bars[0].high = bars[0].low - 1;
        assert_refused(encode_bar_partition(&spec, &bars), "high or low");

        let mut bars = sample_bars();
        bars[0].open = bars[0].high + 1;
        assert_refused(encode_bar_partition(&spec, &bars), "high or low");

        let mut bars = sample_bars();
        bars[0].close = bars[0].low - 1;
        assert_refused(encode_bar_partition(&spec, &bars), "high or low");

        // Bit 2 is reserved: no bar is marked as outside trading hours.
        let mut bars = sample_bars();
        bars[0].flags |= 1 << 2;
        assert_refused(encode_bar_partition(&spec, &bars), "invalid flags");

        let mut bars = sample_bars();
        bars[0].flags |= BAR_FLAG_IMPORTED;
        assert_refused(encode_bar_partition(&spec, &bars), "either built");

        let mut bars = sample_bars();
        bars[1].flags = 0;
        assert_refused(encode_bar_partition(&spec, &bars), "either built");

        let mut bars = sample_bars();
        bars[1].trade_count = 4;
        assert_refused(encode_bar_partition(&spec, &bars), "Imported bar");

        let mut bars = sample_bars();
        bars[1].flags |= BAR_FLAG_SPIKE_FILTERED;
        assert_refused(encode_bar_partition(&spec, &bars), "Imported bar");

        let mut bars = sample_bars();
        bars[0].trade_count = 0;
        assert_refused(encode_bar_partition(&spec, &bars), "has no trade");
    }

    #[test]
    fn cut_off_and_padded_files_are_refused() {
        let file = encode_tick_partition(&tick_spec(), &sample_ticks()).unwrap();
        assert_refused(decode_tick_partition(&[]), "Truncated intraday file");
        assert_refused(
            decode_tick_partition(&file[..INTRADAY_HEADER_SIZE - 1]),
            "Truncated intraday file",
        );
        // A header with no records, a record cut in half, and one whole record missing.
        for cut in [
            INTRADAY_HEADER_SIZE,
            file.len() - 1,
            file.len() - TICK_RECORD_SIZE,
        ] {
            assert_refused(
                decode_tick_partition(&file[..cut]),
                "does not match its record count",
            );
        }
        let mut padded = file.clone();
        padded.push(0);
        assert_refused(
            decode_tick_partition(&padded),
            "does not match its record count",
        );
        let mut extra_record = file.clone();
        extra_record.extend_from_slice(&[0u8; TICK_RECORD_SIZE]);
        assert_refused(
            decode_tick_partition(&extra_record),
            "does not match its record count",
        );

        let bars = encode_bar_partition(&bar_spec(), &sample_bars()).unwrap();
        assert_refused(
            decode_bar_partition(&bars[..bars.len() - BAR_RECORD_SIZE]),
            "does not match its record count",
        );
    }

    #[test]
    fn corrupt_headers_are_refused() {
        let file = encode_tick_partition(&tick_spec(), &sample_ticks()).unwrap();
        // Each field check is reached by resealing the header checksum after
        // the change; `any_changed_header_byte_is_refused` covers the unsealed case.
        let corrupt = |offset: usize, value: u8| {
            let mut bytes = file.clone();
            bytes[offset] = value;
            reseal_header(&mut bytes);
            decode_tick_partition(&bytes)
        };
        assert_refused(corrupt(0, b'X'), "Invalid intraday magic");
        assert_refused(corrupt(4, 2), "Unsupported intraday version");
        assert_refused(corrupt(6, 64), "record size");
        assert_refused(corrupt(8, 2), "does not match its record count");
        assert_refused(corrupt(15, 0xFF), "overflows the file length");
        assert_refused(corrupt(88, 60), "bar length");
        assert_refused(corrupt(92, 2), "record kind");
        assert_refused(corrupt(92, 3), "record kind");
        assert_refused(corrupt(96, file[96] ^ 0x01), "record CRC-32 mismatch");
        assert_refused(corrupt(104, 1), "reserved bytes");
        assert_refused(corrupt(127, 1), "reserved bytes");
        assert_refused(corrupt(24, 0), "holds bytes after its end");
        assert_refused(corrupt(31, b'X'), "holds bytes after its end");
        assert_refused(corrupt(24, 0xFF), "not valid UTF-8");
        assert_refused(corrupt(56, 0x07), "control character");
        assert_refused(corrupt(72, 1), "one whole UTC day");
        assert_refused(corrupt(80, 1), "one whole UTC day");

        let mut zero_scale = file.clone();
        zero_scale[16..20].copy_from_slice(&[0, 0, 0, 0]);
        reseal_header(&mut zero_scale);
        assert_refused(decode_tick_partition(&zero_scale), "price scale");
        let mut zero_size_scale = file.clone();
        zero_size_scale[20..24].copy_from_slice(&[0, 0, 0, 0]);
        reseal_header(&mut zero_size_scale);
        assert_refused(decode_tick_partition(&zero_size_scale), "size scale");
        let mut empty_symbol = file.clone();
        empty_symbol[24..56].fill(0);
        reseal_header(&mut empty_symbol);
        assert_refused(decode_tick_partition(&empty_symbol), "symbol is empty");
        let mut empty_exchange = file.clone();
        empty_exchange[56..72].fill(0);
        reseal_header(&mut empty_exchange);
        assert_refused(decode_tick_partition(&empty_exchange), "exchange is empty");
        let mut no_records = file[..INTRADAY_HEADER_SIZE].to_vec();
        no_records[8..16].fill(0);
        reseal_header(&mut no_records);
        assert_refused(decode_tick_partition(&no_records), "at least one record");
    }

    #[test]
    fn any_changed_header_byte_is_refused() {
        // With the header checksum, no single changed header byte goes unnoticed,
        // including a price scale changed to another valid scale.
        for file in [
            encode_tick_partition(&tick_spec(), &sample_ticks()).unwrap(),
            encode_bar_partition(&bar_spec(), &sample_bars()).unwrap(),
        ] {
            for offset in 0..INTRADAY_HEADER_SIZE {
                for flip in [0x01_u8, 0x80, 0xFF] {
                    let mut bytes = file.clone();
                    bytes[offset] ^= flip;
                    assert!(
                        decode_intraday_header(&bytes).is_err(),
                        "a change at header byte {offset} was accepted"
                    );
                }
            }
        }
        let file = encode_tick_partition(&tick_spec(), &sample_ticks()).unwrap();
        let mut rescaled = file.clone();
        rescaled[16..20].copy_from_slice(&1_000_000u32.to_le_bytes());
        assert_refused(decode_tick_partition(&rescaled), "header CRC-32 mismatch");
        let mut recount = file.clone();
        recount[8] = 2;
        assert_refused(decode_intraday_header(&recount), "header CRC-32 mismatch");
        // The stored header checksum itself.
        let mut bad_seal = file.clone();
        bad_seal[100] ^= 0x01;
        assert_refused(decode_tick_partition(&bad_seal), "header CRC-32 mismatch");
        // A header read alone is trusted only with its checksum.
        assert!(decode_intraday_header(&file[..INTRADAY_HEADER_SIZE]).is_ok());
    }

    #[test]
    fn a_changed_record_byte_fails_the_checksum() {
        let file = encode_tick_partition(&tick_spec(), &sample_ticks()).unwrap();
        for offset in [
            INTRADAY_HEADER_SIZE,
            INTRADAY_HEADER_SIZE + 9,
            file.len() - 1,
        ] {
            let mut bytes = file.clone();
            bytes[offset] ^= 0x40;
            assert_refused(decode_tick_partition(&bytes), "record CRC-32 mismatch");
        }
        let bars = encode_bar_partition(&bar_spec(), &sample_bars()).unwrap();
        let mut bytes = bars.clone();
        bytes[INTRADAY_HEADER_SIZE + 20] ^= 0x01;
        assert_refused(decode_bar_partition(&bytes), "record CRC-32 mismatch");
    }

    #[test]
    fn records_are_validated_even_when_the_checksum_matches() {
        // A file can carry a matching CRC-32 and still hold records the format forbids.
        let mut file = encode_tick_partition(&tick_spec(), &sample_ticks()).unwrap();
        let second = INTRADAY_HEADER_SIZE + TICK_RECORD_SIZE;
        file[second + 28..second + 32].copy_from_slice(&5u32.to_le_bytes());
        reseal(&mut file);
        assert_refused(decode_tick_partition(&file), "expected 1");

        let mut file = encode_tick_partition(&tick_spec(), &sample_ticks()).unwrap();
        file[INTRADAY_HEADER_SIZE + 24] = 3;
        reseal(&mut file);
        assert_refused(decode_tick_partition(&file), "invalid flags");

        let mut file = encode_bar_partition(&bar_spec(), &sample_bars()).unwrap();
        file[INTRADAY_HEADER_SIZE + 60] |= 1 << 2;
        reseal(&mut file);
        assert_refused(decode_bar_partition(&file), "invalid flags");

        let mut file = encode_bar_partition(&bar_spec(), &sample_bars()).unwrap();
        file[INTRADAY_HEADER_SIZE..INTRADAY_HEADER_SIZE + 8]
            .copy_from_slice(&(DAY_START + 1).to_le_bytes());
        reseal(&mut file);
        assert_refused(decode_bar_partition(&file), "whole minute");
    }

    #[test]
    fn one_store_is_never_read_as_the_other() {
        let ticks = encode_tick_partition(&tick_spec(), &sample_ticks()).unwrap();
        let bars = encode_bar_partition(&bar_spec(), &sample_bars()).unwrap();
        assert_refused(decode_bar_partition(&ticks), "Expected a 1-minute bar");
        assert_refused(decode_tick_partition(&bars), "Expected a tick");
        // Swapping only the magic leaves the record size and bar length wrong.
        let mut relabelled = ticks.clone();
        relabelled[0..4].copy_from_slice(BAR_MAGIC);
        reseal_header(&mut relabelled);
        assert_refused(decode_bar_partition(&relabelled), "record size");
        // An `EOD1` daily file is not an intraday file.
        let mut eod = vec![0u8; INTRADAY_HEADER_SIZE + 64];
        eod[0..4].copy_from_slice(b"EOD1");
        assert_refused(decode_intraday_header(&eod), "Invalid intraday magic");
    }

    #[test]
    fn manual_bar_flags_round_trip_and_reject_reserved_bit_2() {
        let spec_1m = bar_spec();
        let bars_1m = vec![
            BarRecord {
                start_us: DAY_START,
                open: 100,
                high: 110,
                low: 95,
                close: 105,
                volume: 50,
                open_interest: 10,
                trade_count: 0,
                flags: BAR_FLAG_MANUAL,
            },
            BarRecord {
                start_us: DAY_START + MICROS_PER_MINUTE,
                open: 105,
                high: 112,
                low: 102,
                close: 108,
                volume: 75,
                open_interest: 12,
                trade_count: 3,
                flags: BAR_FLAG_MANUAL,
            },
            BarRecord {
                start_us: DAY_START + 2 * MICROS_PER_MINUTE,
                open: 108,
                high: 115,
                low: 106,
                close: 110,
                volume: 80,
                open_interest: 15,
                trade_count: 0,
                flags: BAR_FLAG_MANUAL | BAR_FLAG_IMPORTED,
            },
            BarRecord {
                start_us: DAY_START + 3 * MICROS_PER_MINUTE,
                open: 110,
                high: 118,
                low: 109,
                close: 114,
                volume: 90,
                open_interest: 20,
                trade_count: 4,
                flags: BAR_FLAG_MANUAL | BAR_FLAG_BUILT_FROM_TICKS,
            },
        ];
        let encoded_1m = encode_bar_partition(&spec_1m, &bars_1m).unwrap();
        let (_, decoded_1m) = decode_bar_partition(&encoded_1m).unwrap();
        assert_eq!(decoded_1m, bars_1m);

        let spec_1s = IntradayPartitionSpec {
            partition_end_us: DAY_END,
            ..tick_spec()
        };
        let bars_1s = vec![
            BarRecord {
                start_us: DAY_START,
                flags: BAR_FLAG_MANUAL,
                trade_count: 0,
                ..bars_1m[0]
            },
            BarRecord {
                start_us: DAY_START + MICROS_PER_SECOND,
                flags: BAR_FLAG_MANUAL | BAR_FLAG_IMPORTED,
                trade_count: 0,
                ..bars_1m[2]
            },
            BarRecord {
                start_us: DAY_START + 2 * MICROS_PER_SECOND,
                flags: BAR_FLAG_MANUAL | BAR_FLAG_BUILT_FROM_TICKS,
                trade_count: 2,
                ..bars_1m[3]
            },
        ];
        let encoded_1s = encode_second_partition(&spec_1s, &bars_1s).unwrap();
        let (_, decoded_1s) = decode_second_partition(&encoded_1s).unwrap();
        assert_eq!(decoded_1s, bars_1s);

        // Bit 2 must stay reserved zero even with BAR_FLAG_MANUAL.
        let mut bad_bit2 = bars_1m[..1].to_vec();
        bad_bit2[0].flags = BAR_FLAG_MANUAL | (1 << 2);
        assert_refused(encode_bar_partition(&spec_1m, &bad_bit2), "invalid flags");

        // Built and imported together remain invalid with BAR_FLAG_MANUAL.
        let mut bad_both = bars_1m[..1].to_vec();
        bad_both[0].flags = BAR_FLAG_MANUAL | BAR_FLAG_BUILT_FROM_TICKS | BAR_FLAG_IMPORTED;
        assert_refused(encode_bar_partition(&spec_1m, &bad_both), "either built");

        // Manual bar without built-from-ticks cannot carry SPIKE_FILTERED.
        let mut bad_spike = bars_1m[..1].to_vec();
        bad_spike[0].flags = BAR_FLAG_MANUAL | BAR_FLAG_SPIKE_FILTERED;
        assert_refused(
            encode_bar_partition(&spec_1m, &bad_spike),
            "spike-filter flag",
        );
    }
}
