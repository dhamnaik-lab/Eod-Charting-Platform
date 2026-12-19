// Reading tick CSV files (IEOD-01, phase I3).
//
// Design: docs/plans/2026-12-18_IST_INTRADAY_TICK_TO_EOD_DESIGN.md, sections 8.1 and 8.3.
//
// This module turns one CSV row into one trade, or into a reason why the row
// is rejected. It writes nothing. `intraday_tick_import.rs` stores the trades.
//
// - Columns are found by header name, in any order and any letter case.
// - The file's time zone is given by the caller. Nothing here guesses it.
// - Prices and sizes are read as exact decimals. No floating point is used, so
//   a value is stored exactly as the file gives it or the row is rejected.
// - No market is named: no trading hours, no calendar and no symbol list.

use std::fs::File;
use std::path::Path;

use super::intraday_format::{
    civil_from_days, days_from_civil, utc_day_number, EXCHANGE_FIELD_SIZE,
    INTRADAY_DEFAULT_PRICE_SCALE, MICROS_PER_DAY, MICROS_PER_MINUTE, MICROS_PER_SECOND,
    SYMBOL_FIELD_SIZE, TICK_SIDE_BUY, TICK_SIDE_SELL, TICK_SIDE_UNKNOWN,
};
use super::intraday_time::validate_market_utc_offset;
use super::storage_paths;

/// The preview shows this many rows (design section 8.1).
pub const TICK_CSV_PREVIEW_ROWS: usize = 100;
/// Prices are stored with 8 decimals, the default price scale of the format.
pub const TICK_CSV_PRICE_DECIMALS: u32 = 8;
/// A size scale is at most 1,000,000,000, so sizes keep at most 9 decimals.
pub const TICK_CSV_MAX_SIZE_DECIMALS: u32 = 9;

const SYMBOL_HEADERS: [&str; 3] = ["product_symbol", "symbol", "ticker"];
const PRICE_HEADERS: [&str; 1] = ["price"];
const SIZE_HEADERS: [&str; 3] = ["size", "quantity", "volume"];
const TIMESTAMP_HEADERS: [&str; 1] = ["timestamp"];
const DATE_HEADERS: [&str; 1] = ["date"];
const TIME_HEADERS: [&str; 1] = ["time"];
const BUYER_ROLE_HEADERS: [&str; 1] = ["buyer_role"];
const SIDE_HEADERS: [&str; 1] = ["side"];

/// How a tick CSV file is to be read. The dialog of a later phase fills this in.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TickCsvOptions {
    /// The name every row is stored under. Needed when the file has no symbol
    /// column. When the file has one too, the file must hold one symbol only.
    pub symbol: Option<String>,
    /// The file's time zone as minutes east of UTC, in steps of 15 minutes.
    pub file_utc_offset_minutes: i16,
    /// How many decimals of a size are kept: 0 to 9.
    pub size_decimals: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TimeColumns {
    Timestamp(usize),
    DateAndTime(usize, usize),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SideColumn {
    /// `maker` or `taker`: the buyer's part in the trade.
    BuyerRole(usize),
    /// `buy` or `sell`: the side of the taker.
    Side(usize),
}

/// Which column of the file holds which field.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TickCsvColumns {
    symbol: Option<usize>,
    price: usize,
    size: usize,
    time: TimeColumns,
    side: Option<SideColumn>,
    /// The header names in use, for the preview: field, then the file's own header.
    pub used: Vec<(String, String)>,
}

/// One trade read from one row, ready to be stored.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedTick {
    pub symbol: String,
    /// Microseconds since 1 January 1970 UTC.
    pub time_us: i64,
    /// The price times 100,000,000.
    pub price: i64,
    /// The size times ten to the power of the chosen size decimals.
    pub size: u64,
    /// `TICK_SIDE_UNKNOWN`, `TICK_SIDE_BUY` or `TICK_SIDE_SELL`.
    pub side: u32,
}

/// One row of the preview: the trade as it will be stored, or why it is rejected.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TickCsvPreviewRow {
    /// The line of the file the row starts on. The header is line 1.
    pub line: u64,
    pub result: Result<ParsedTick, String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TickCsvPreview {
    pub columns: Vec<(String, String)>,
    pub rows: Vec<TickCsvPreviewRow>,
    /// The most size decimals that are not zero in the previewed rows, so the
    /// dialog can suggest the size decimals to keep.
    pub size_decimals_seen: u32,
}

/// Trims a name and puts it in upper case, as today's CSV import does.
pub fn normalize_name(value: &str) -> String {
    value.trim().to_uppercase()
}

fn validate_store_name(label: &str, value: &str, field_size: usize) -> Result<(), String> {
    if value.is_empty() {
        return Err(format!("The {label} is empty."));
    }
    if value.len() > field_size {
        return Err(format!(
            "The {label} {value:?} is longer than {field_size} bytes."
        ));
    }
    if value.chars().any(char::is_control) {
        return Err(format!("The {label} {value:?} holds a control character."));
    }
    storage_paths::validate_component(value)
        .map_err(|_| format!("The {label} {value:?} cannot be used as a folder name."))
}

/// A symbol must fit the file header and be safe as a folder name.
pub fn validate_symbol(symbol: &str) -> Result<(), String> {
    validate_store_name("symbol", symbol, SYMBOL_FIELD_SIZE)
}

/// An exchange name must fit the file header and be safe as a folder name.
pub fn validate_exchange(exchange: &str) -> Result<(), String> {
    validate_store_name("exchange name", exchange, EXCHANGE_FIELD_SIZE)
}

/// Ten to the power of `decimals`, for 0 to 9 decimals.
pub fn decimal_scale(decimals: u32) -> Result<u32, String> {
    if decimals > TICK_CSV_MAX_SIZE_DECIMALS {
        return Err(format!(
            "A size keeps at most {TICK_CSV_MAX_SIZE_DECIMALS} decimals; {decimals} were asked for."
        ));
    }
    Ok(10u32.pow(decimals))
}

/// Checks the options and returns them with the symbol name normalized.
pub fn validate_options(options: &TickCsvOptions) -> Result<TickCsvOptions, String> {
    validate_market_utc_offset(options.file_utc_offset_minutes)
        .map_err(|error| format!("The file's time zone is not valid. {error}"))?;
    decimal_scale(options.size_decimals)?;
    let symbol = match options.symbol.as_deref().map(normalize_name) {
        Some(name) if name.is_empty() => None,
        Some(name) => {
            validate_symbol(&name)?;
            Some(name)
        }
        None => None,
    };
    Ok(TickCsvOptions {
        symbol,
        file_utc_offset_minutes: options.file_utc_offset_minutes,
        size_decimals: options.size_decimals,
    })
}

/// Finds the one column whose normalized header is one of `names`.
pub(crate) fn find_column(
    headers: &[String],
    names: &[&str],
    field: &str,
) -> Result<Option<(usize, String)>, String> {
    let mut found: Option<(usize, String)> = None;
    for (index, header) in headers.iter().enumerate() {
        if names.contains(&header.as_str()) {
            if let Some((_, first)) = &found {
                return Err(format!(
                    "The file names the {field} twice, in columns {first:?} and {header:?}."
                ));
            }
            found = Some((index, header.clone()));
        }
    }
    Ok(found)
}

/// Header names as they are compared: without a byte-order mark, trimmed and
/// in lower case.
pub(crate) fn normalize_headers(headers: &[String]) -> Vec<String> {
    headers
        .iter()
        .enumerate()
        .map(|(index, header)| {
            let header = if index == 0 {
                header.trim_start_matches('\u{feff}')
            } else {
                header.as_str()
            };
            header.trim().to_ascii_lowercase()
        })
        .collect()
}

/// Where a file keeps the time of a row, as column numbers.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum FileTimeColumns {
    Timestamp(usize),
    /// The date column, then the time of day column.
    DateAndTime(usize, usize),
}

/// Finds the time columns of a tick or 1-minute bar file by the header names
/// both imports read, whatever else the file holds. `None` when the file has
/// no timestamp column and no pair of a date and a time column; an error when
/// it has both or names one twice. `headers` come from `normalize_headers`.
pub(crate) fn find_time_columns(headers: &[String]) -> Result<Option<FileTimeColumns>, String> {
    let timestamp = find_column(headers, &TIMESTAMP_HEADERS, "time")?;
    let date = find_column(headers, &DATE_HEADERS, "date")?;
    let time = find_column(headers, &TIME_HEADERS, "time of day")?;
    match (timestamp, date, time) {
        (Some((index, _)), None, None) => Ok(Some(FileTimeColumns::Timestamp(index))),
        (None, Some((date, _)), Some((time, _))) => {
            Ok(Some(FileTimeColumns::DateAndTime(date, time)))
        }
        (None, _, _) => Ok(None),
        _ => Err(
            "The file has a timestamp column and also a date or time column. Keep one of the two."
                .to_string(),
        ),
    }
}

/// Finds the symbol column of a tick or 1-minute bar file, if it has one.
/// `headers` come from `normalize_headers`.
pub(crate) fn find_symbol_column(headers: &[String]) -> Result<Option<usize>, String> {
    Ok(find_column(headers, &SYMBOL_HEADERS, "symbol")?.map(|(index, _)| index))
}

/// Finds the columns by header name. `symbol_named` says that the caller gives
/// the symbol, so the file may have no symbol column.
pub fn detect_columns(headers: &[String], symbol_named: bool) -> Result<TickCsvColumns, String> {
    let headers = normalize_headers(headers);
    let symbol = find_column(&headers, &SYMBOL_HEADERS, "symbol")?;
    let price = find_column(&headers, &PRICE_HEADERS, "price")?;
    let size = find_column(&headers, &SIZE_HEADERS, "size")?;
    let timestamp = find_column(&headers, &TIMESTAMP_HEADERS, "time")?;
    let date = find_column(&headers, &DATE_HEADERS, "date")?;
    let time = find_column(&headers, &TIME_HEADERS, "time of day")?;
    let buyer_role = find_column(&headers, &BUYER_ROLE_HEADERS, "buyer role")?;
    let side = find_column(&headers, &SIDE_HEADERS, "side")?;

    let mut missing: Vec<&str> = Vec::new();
    if symbol.is_none() && !symbol_named {
        missing.push("a symbol column (product_symbol, symbol or ticker), or a symbol name");
    }
    if price.is_none() {
        missing.push("a price column");
    }
    if size.is_none() {
        missing.push("a size column (size, quantity or volume)");
    }
    let time_columns = match (&timestamp, &date, &time) {
        (Some(_), None, None) => timestamp
            .as_ref()
            .map(|(index, _)| TimeColumns::Timestamp(*index)),
        (None, Some((date_index, _)), Some((time_index, _))) => {
            Some(TimeColumns::DateAndTime(*date_index, *time_index))
        }
        (None, None, None) | (None, Some(_), None) | (None, None, Some(_)) => {
            missing.push("a timestamp column, or a date column and a time column");
            None
        }
        _ => return Err(
            "The file has a timestamp column and also a date or time column. Keep one of the two."
                .to_string(),
        ),
    };
    if buyer_role.is_some() && side.is_some() {
        return Err(
            "The file has a buyer_role column and also a side column. Keep one of the two."
                .to_string(),
        );
    }
    if !missing.is_empty() {
        return Err(format!(
            "The file cannot be read as ticks. It needs {}.",
            missing.join("; ")
        ));
    }
    let (Some(price), Some(size), Some(time_columns)) = (price, size, time_columns) else {
        return Err("The file cannot be read as ticks.".to_string());
    };

    let mut used: Vec<(String, String)> = Vec::new();
    if let Some((_, header)) = &symbol {
        used.push(("symbol".to_string(), header.clone()));
    }
    used.push(("price".to_string(), price.1.clone()));
    used.push(("size".to_string(), size.1.clone()));
    for (field, column) in [
        ("time", &timestamp),
        ("date", &date),
        ("time of day", &time),
    ] {
        if let Some((_, header)) = column {
            used.push((field.to_string(), header.clone()));
        }
    }
    for (_, header) in [&buyer_role, &side].into_iter().flatten() {
        used.push(("side".to_string(), header.clone()));
    }
    Ok(TickCsvColumns {
        symbol: symbol.map(|(index, _)| index),
        price: price.0,
        size: size.0,
        time: time_columns,
        side: buyer_role
            .map(|(index, _)| SideColumn::BuyerRole(index))
            .or(side.map(|(index, _)| SideColumn::Side(index))),
        used,
    })
}

/// The sign, whole digits and decimal digits of a plain decimal number.
fn split_decimal<'a>(label: &str, text: &'a str) -> Result<(bool, &'a str, &'a str), String> {
    let (negative, unsigned) = match text.strip_prefix('-') {
        Some(rest) => (true, rest),
        None => (false, text),
    };
    let (whole, fraction) = match unsigned.split_once('.') {
        Some((whole, fraction)) => (whole, fraction),
        None => (unsigned, ""),
    };
    let digits_only = |part: &str| part.bytes().all(|byte| byte.is_ascii_digit());
    if (whole.is_empty() && fraction.is_empty()) || !digits_only(whole) || !digits_only(fraction) {
        return Err(format!("The {label} {text:?} is not a number."));
    }
    Ok((negative, whole, fraction))
}

/// Reads a plain decimal number as a whole number of `10^-decimals` units.
/// Decimals beyond `decimals` must be zero, so nothing is ever rounded.
/// The sign is returned beside the size of the number.
pub fn parse_decimal(label: &str, text: &str, decimals: u32) -> Result<(bool, u64), String> {
    let (negative, whole, fraction) = split_decimal(label, text)?;
    let kept = decimals as usize;
    if fraction.len() > kept
        && fraction.as_bytes()[kept..]
            .iter()
            .any(|&digit| digit != b'0')
    {
        return Err(format!(
            "The {label} {text:?} has more than {decimals} decimals."
        ));
    }
    let mut value: u64 = 0;
    let fraction_digits = fraction.bytes().chain(std::iter::repeat(b'0')).take(kept);
    for digit in whole.bytes().chain(fraction_digits) {
        value = value
            .checked_mul(10)
            .and_then(|value| value.checked_add(u64::from(digit - b'0')))
            .ok_or_else(|| format!("The {label} {text:?} is too large."))?;
    }
    Ok((negative && value != 0, value))
}

/// How many decimals of a plain decimal number are not zero.
fn significant_decimals(text: &str) -> Option<u32> {
    let (_, _, fraction) = split_decimal("size", text).ok()?;
    Some(fraction.trim_end_matches('0').len() as u32)
}

fn parse_price(text: &str) -> Result<i64, String> {
    parse_named_price("price", text)
}

/// Reads a price with up to eight decimals. Zero and negative prices are refused.
pub(crate) fn parse_named_price(label: &str, text: &str) -> Result<i64, String> {
    let (negative, value) = parse_decimal(label, text, TICK_CSV_PRICE_DECIMALS)?;
    if negative || value == 0 {
        return Err(format!("The {label} {text:?} is zero or negative."));
    }
    i64::try_from(value).map_err(|_| format!("The {label} {text:?} is too large."))
}

fn parse_size(text: &str, decimals: u32) -> Result<u64, String> {
    parse_named_size("size", text, decimals)
}

/// Reads a size with up to `decimals` decimals. A negative size is refused.
pub(crate) fn parse_named_size(label: &str, text: &str, decimals: u32) -> Result<u64, String> {
    let (negative, value) = parse_decimal(label, text, decimals)?;
    if negative {
        return Err(format!("The {label} {text:?} is negative."));
    }
    Ok(value)
}

fn parse_digits(text: &str, length: usize) -> Option<i64> {
    if text.len() != length || !text.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    text.parse::<i64>().ok()
}

/// Reads `YYYY-MM-DD` as a day number (days since 1 January 1970).
fn parse_date(text: &str) -> Option<i64> {
    let mut parts = text.split('-');
    let year = parse_digits(parts.next()?, 4)?;
    let month = parse_digits(parts.next()?, 2)?;
    let day = parse_digits(parts.next()?, 2)?;
    if parts.next().is_some() || !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    let days = days_from_civil(year, month, day);
    // 30 February and the like come back as another date.
    (civil_from_days(days) == (year, month, day)).then_some(days)
}

/// Reads `HH:MM:SS` with zero to six decimals of a second, as microseconds of the day.
fn parse_time_of_day(text: &str) -> Option<i64> {
    let (clock, fraction) = match text.split_once('.') {
        Some((clock, fraction)) => (clock, fraction),
        None => (text, ""),
    };
    if text.ends_with('.')
        || fraction.len() > 6
        || !fraction.bytes().all(|byte| byte.is_ascii_digit())
    {
        return None;
    }
    let mut parts = clock.split(':');
    let hour = parse_digits(parts.next()?, 2)?;
    let minute = parse_digits(parts.next()?, 2)?;
    let second = parse_digits(parts.next()?, 2)?;
    if parts.next().is_some() || hour > 23 || minute > 59 || second > 59 {
        return None;
    }
    let mut micros: i64 = 0;
    for digit in fraction.bytes().chain(std::iter::repeat(b'0')).take(6) {
        micros = micros * 10 + i64::from(digit - b'0');
    }
    Some(
        hour * 60 * MICROS_PER_MINUTE
            + minute * MICROS_PER_MINUTE
            + second * MICROS_PER_SECOND
            + micros,
    )
}

/// Turns a date and a time of day on the file's clock into UTC microseconds.
pub fn parse_file_time_us(
    date_text: &str,
    time_text: &str,
    file_utc_offset_minutes: i16,
) -> Result<i64, String> {
    let unreadable = || {
        format!(
            "The time {:?} cannot be read. Expected YYYY-MM-DD HH:MM:SS with up to six decimals.",
            format!("{date_text} {time_text}")
        )
    };
    let days = parse_date(date_text).ok_or_else(unreadable)?;
    let micros_of_day = parse_time_of_day(time_text).ok_or_else(unreadable)?;
    let time_us = days * MICROS_PER_DAY + micros_of_day
        - i64::from(file_utc_offset_minutes) * MICROS_PER_MINUTE;
    // The store names its folders and files by the UTC date, as YYYY and YYYYMMDD.
    let (utc_year, _, _) = civil_from_days(utc_day_number(time_us).map_err(|_| unreadable())?);
    if !(1..=9999).contains(&utc_year) {
        return Err(format!(
            "The time {:?} is outside the years 0001 to 9999 in UTC.",
            format!("{date_text} {time_text}")
        ));
    }
    Ok(time_us)
}

/// Reads `YYYY-MM-DD HH:MM:SS`, also with a `T` between date and time.
pub(crate) fn parse_timestamp_us(text: &str, file_utc_offset_minutes: i16) -> Result<i64, String> {
    let split = text
        .split_once(' ')
        .or_else(|| text.split_once('T'))
        .unwrap_or((text, ""));
    parse_file_time_us(split.0, split.1, file_utc_offset_minutes)
}

fn parse_side(column: SideColumn, text: &str) -> Result<u32, String> {
    let value = text.to_ascii_lowercase();
    match (column, value.as_str()) {
        (_, "") => Ok(TICK_SIDE_UNKNOWN),
        // The buyer took the offer: a buy. The buyer was resting: a sell.
        (SideColumn::BuyerRole(_), "taker") => Ok(TICK_SIDE_BUY),
        (SideColumn::BuyerRole(_), "maker") => Ok(TICK_SIDE_SELL),
        (SideColumn::Side(_), "buy") => Ok(TICK_SIDE_BUY),
        (SideColumn::Side(_), "sell") => Ok(TICK_SIDE_SELL),
        (SideColumn::BuyerRole(_), _) => {
            Err(format!("The buyer role {text:?} is not maker or taker."))
        }
        (SideColumn::Side(_), _) => Err(format!("The side {text:?} is not buy or sell.")),
    }
}

/// One field of a row as trimmed text.
pub(crate) fn record_field<'a>(
    record: &'a csv::ByteRecord,
    index: usize,
    label: &str,
) -> Result<&'a str, String> {
    let bytes = record
        .get(index)
        .ok_or_else(|| format!("The row has no {label} field."))?;
    std::str::from_utf8(bytes)
        .map(str::trim)
        .map_err(|_| format!("The {label} field is not valid text."))
}

/// Works out the name a row is stored under. It remembers the file's first
/// symbol, so a second symbol is noticed when one symbol name was given for
/// the whole file.
#[derive(Debug, Clone)]
pub(crate) struct SymbolNamer {
    named: Option<String>,
    file_symbol: Option<String>,
}

impl SymbolNamer {
    /// `named` is the symbol name from validated options.
    pub(crate) fn new(named: Option<String>) -> Self {
        Self {
            named,
            file_symbol: None,
        }
    }

    /// `from_file` is the row's own symbol, already normalized, when the file
    /// has a symbol column.
    pub(crate) fn name(&mut self, from_file: Option<String>) -> Result<String, String> {
        match (&self.named, from_file) {
            (Some(named), None) => Ok(named.clone()),
            (Some(named), Some(from_file)) => {
                let first = self.file_symbol.get_or_insert_with(|| from_file.clone());
                if *first != from_file {
                    return Err(format!(
                        "The row is for {from_file:?}, but the file is imported under one symbol name and began with {first:?}."
                    ));
                }
                Ok(named.clone())
            }
            (None, Some(from_file)) => {
                validate_symbol(&from_file)?;
                Ok(from_file)
            }
            (None, None) => Err("The row has no symbol.".to_string()),
        }
    }
}

/// Reads the rows of one file.
#[derive(Debug, Clone)]
pub struct TickCsvRowParser {
    columns: TickCsvColumns,
    options: TickCsvOptions,
    namer: SymbolNamer,
}

impl TickCsvRowParser {
    /// `options` must come from `validate_options`.
    pub fn new(columns: TickCsvColumns, options: TickCsvOptions) -> Self {
        let namer = SymbolNamer::new(options.symbol.clone());
        Self {
            columns,
            options,
            namer,
        }
    }

    pub fn columns(&self) -> &TickCsvColumns {
        &self.columns
    }

    fn field<'a>(
        record: &'a csv::ByteRecord,
        index: usize,
        label: &str,
    ) -> Result<&'a str, String> {
        record_field(record, index, label)
    }

    fn symbol(&mut self, record: &csv::ByteRecord) -> Result<String, String> {
        let from_file = match self.columns.symbol {
            Some(index) => Some(normalize_name(Self::field(record, index, "symbol")?)),
            None => None,
        };
        self.namer.name(from_file)
    }

    /// Reads one row. An error is the reason the row is rejected.
    pub fn parse(&mut self, record: &csv::ByteRecord) -> Result<ParsedTick, String> {
        let symbol = self.symbol(record)?;
        let price = parse_price(Self::field(record, self.columns.price, "price")?)?;
        let size = parse_size(
            Self::field(record, self.columns.size, "size")?,
            self.options.size_decimals,
        )?;
        let offset = self.options.file_utc_offset_minutes;
        let time_us = match self.columns.time {
            TimeColumns::Timestamp(index) => {
                parse_timestamp_us(Self::field(record, index, "time")?, offset)?
            }
            TimeColumns::DateAndTime(date_index, time_index) => parse_file_time_us(
                Self::field(record, date_index, "date")?,
                Self::field(record, time_index, "time")?,
                offset,
            )?,
        };
        let side = match self.columns.side {
            Some(column) => {
                let index = match column {
                    SideColumn::BuyerRole(index) | SideColumn::Side(index) => index,
                };
                parse_side(column, Self::field(record, index, "side")?)?
            }
            None => TICK_SIDE_UNKNOWN,
        };
        Ok(ParsedTick {
            symbol,
            time_us,
            price,
            size,
            side,
        })
    }

    /// How many size decimals of this row are not zero, when the size can be read.
    fn size_decimals_of(&self, record: &csv::ByteRecord) -> Option<u32> {
        significant_decimals(Self::field(record, self.columns.size, "size").ok()?)
    }
}

/// Opens a tick CSV file as a stream and finds its columns. The file is never
/// read into memory as a whole.
pub fn open_tick_csv(
    path: &Path,
    options: &TickCsvOptions,
) -> Result<(csv::Reader<File>, TickCsvRowParser), String> {
    let options = validate_options(options)?;
    let file = File::open(path)
        .map_err(|error| format!("Cannot open the file {}: {error}", path.display()))?;
    let mut reader = csv::ReaderBuilder::new()
        .has_headers(true)
        .flexible(true)
        .from_reader(file);
    let headers: Vec<String> = reader
        .byte_headers()
        .map_err(|error| format!("Cannot read the file's header row: {error}"))?
        .iter()
        .map(|field| String::from_utf8_lossy(field).into_owned())
        .collect();
    let columns = detect_columns(&headers, options.symbol.is_some())?;
    Ok((reader, TickCsvRowParser::new(columns, options)))
}

/// The line a record starts on, for messages. The header is line 1.
pub fn record_line(record: &csv::ByteRecord) -> u64 {
    record.position().map_or(0, csv::Position::line)
}

/// Reads the first rows of a file as they would be stored. Nothing is written.
pub fn preview_tick_csv(path: &Path, options: &TickCsvOptions) -> Result<TickCsvPreview, String> {
    let (mut reader, mut parser) = open_tick_csv(path, options)?;
    let mut rows = Vec::new();
    let mut size_decimals_seen = 0;
    let mut record = csv::ByteRecord::new();
    while rows.len() < TICK_CSV_PREVIEW_ROWS {
        let more = reader
            .read_byte_record(&mut record)
            .map_err(|error| format!("Cannot read the file: {error}"))?;
        if !more {
            break;
        }
        if let Some(decimals) = parser.size_decimals_of(&record) {
            size_decimals_seen = size_decimals_seen.max(decimals);
        }
        rows.push(TickCsvPreviewRow {
            line: record_line(&record),
            result: parser.parse(&record),
        });
    }
    Ok(TickCsvPreview {
        columns: parser.columns().used.clone(),
        rows,
        size_decimals_seen,
    })
}

/// The price scale every imported tick file uses.
pub const TICK_CSV_PRICE_SCALE: u32 = INTRADAY_DEFAULT_PRICE_SCALE;

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    // 1 October 2026 00:00:00 UTC in microseconds.
    const OCT_1: i64 = 1_790_812_800_000_000;

    fn options(symbol: Option<&str>, offset: i16, size_decimals: u32) -> TickCsvOptions {
        TickCsvOptions {
            symbol: symbol.map(str::to_string),
            file_utc_offset_minutes: offset,
            size_decimals,
        }
    }

    fn headers(names: &[&str]) -> Vec<String> {
        names.iter().map(|name| name.to_string()).collect()
    }

    fn write_csv(dir: &tempfile::TempDir, text: &str) -> std::path::PathBuf {
        let path = dir.path().join("ticks.csv");
        let mut file = File::create(&path).unwrap();
        file.write_all(text.as_bytes()).unwrap();
        path
    }

    fn assert_refused<T: std::fmt::Debug>(result: Result<T, String>, expected: &str) {
        let error = result.expect_err("the input must be refused");
        assert!(
            error.contains(expected),
            "expected an error containing {expected:?}, got {error:?}"
        );
    }

    #[test]
    fn decimals_are_read_exactly_and_never_rounded() {
        assert_eq!(
            parse_decimal("price", "83576.5", 8),
            Ok((false, 8_357_650_000_000))
        );
        assert_eq!(
            parse_decimal("price", "81591.29083934", 8),
            Ok((false, 8_159_129_083_934))
        );
        assert_eq!(parse_decimal("price", "0.00000001", 8), Ok((false, 1)));
        assert_eq!(parse_decimal("price", ".5", 8), Ok((false, 50_000_000)));
        assert_eq!(parse_decimal("price", "7.", 8), Ok((false, 700_000_000)));
        assert_eq!(parse_decimal("size", "10.0", 0), Ok((false, 10)));
        assert_eq!(parse_decimal("size", "10.000000000000", 0), Ok((false, 10)));
        assert_eq!(parse_decimal("size", "0.125", 3), Ok((false, 125)));
        assert_eq!(parse_decimal("size", "0.1250", 3), Ok((false, 125)));
        assert_eq!(parse_decimal("size", "23907", 0), Ok((false, 23_907)));
        assert_eq!(parse_decimal("size", "-3", 0), Ok((true, 3)));
        assert_eq!(parse_decimal("size", "-0.0", 0), Ok((false, 0)));
        assert_eq!(
            parse_decimal("size", "18446744073709551615", 0),
            Ok((false, u64::MAX))
        );
        assert_refused(
            parse_decimal("size", "18446744073709551616", 0),
            "too large",
        );
        assert_refused(parse_decimal("size", "10.5", 0), "more than 0 decimals");
        assert_refused(
            parse_decimal("price", "1.000000001", 8),
            "more than 8 decimals",
        );
        for text in [
            "", ".", "-", "1e5", "+1", "1,5", "1.2.3", " 1", "abc", "0x10", "1 000",
        ] {
            assert_refused(parse_decimal("price", text, 8), "is not a number");
        }
    }

    #[test]
    fn prices_and_sizes_follow_the_rejection_rules() {
        assert_eq!(parse_price("83576.5"), Ok(8_357_650_000_000));
        assert_refused(parse_price("0"), "zero or negative");
        assert_refused(parse_price("0.000"), "zero or negative");
        assert_refused(parse_price("-1.5"), "zero or negative");
        assert_refused(parse_price("92233720368.54775808"), "too large");
        assert_eq!(parse_price("92233720368.54775807"), Ok(i64::MAX));
        assert_eq!(parse_size("0", 0), Ok(0));
        assert_eq!(parse_size("1.5", 1), Ok(15));
        assert_refused(parse_size("-1", 0), "is negative");
        assert_eq!(significant_decimals("10.0"), Some(0));
        assert_eq!(significant_decimals("0.1250"), Some(3));
        assert_eq!(significant_decimals("7"), Some(0));
        assert_eq!(significant_decimals("x"), None);
    }

    #[test]
    fn times_are_read_on_the_files_clock() {
        assert_eq!(
            parse_timestamp_us("2026-10-01 00:00:00.225703", 0),
            Ok(OCT_1 + 225_703)
        );
        assert_eq!(parse_timestamp_us("2026-10-01T00:00:00", 0), Ok(OCT_1));
        assert_eq!(
            parse_timestamp_us("2026-10-01 00:00:00.5", 0),
            Ok(OCT_1 + 500_000)
        );
        assert_eq!(
            parse_timestamp_us("2026-10-01 23:59:59.999999", 0),
            Ok(OCT_1 + MICROS_PER_DAY - 1)
        );
        // 05:30 on a clock that is 5 hours 30 minutes ahead of UTC is midnight UTC.
        assert_eq!(parse_timestamp_us("2026-10-01 05:30:00", 330), Ok(OCT_1));
        // 00:10 on that clock is still the day before in UTC.
        assert_eq!(
            parse_timestamp_us("2026-10-01 00:10:00", 330),
            Ok(OCT_1 - 320 * MICROS_PER_MINUTE)
        );
        // 19:00 on a clock 5 hours behind UTC is midnight UTC of the next day.
        assert_eq!(parse_timestamp_us("2026-09-30 19:00:00", -300), Ok(OCT_1));
        assert_eq!(
            parse_file_time_us("2026-10-01", "09:15:00", 0),
            Ok(OCT_1 + 555 * MICROS_PER_MINUTE)
        );
        // 29 February exists in 2028 and not in 2026.
        assert!(parse_timestamp_us("2028-02-29 12:00:00", 0).is_ok());
        assert_eq!(parse_timestamp_us("1970-01-01 00:00:00", 0), Ok(0));
        assert_eq!(
            parse_timestamp_us("1969-12-31 23:59:59", 0),
            Ok(-MICROS_PER_SECOND)
        );
        // The first and the last moment the store can name.
        assert_eq!(
            parse_timestamp_us("0001-01-01 00:00:00", 0),
            Ok(-719_162 * MICROS_PER_DAY)
        );
        assert_eq!(
            parse_timestamp_us("9999-12-31 23:59:59.999999", 0),
            Ok(2_932_897 * MICROS_PER_DAY - 1)
        );
        assert_refused(
            parse_timestamp_us("0000-12-31 23:59:59", 0),
            "outside the years",
        );
        // One minute past midnight on a clock ahead of UTC is still the year before in UTC.
        assert_refused(
            parse_timestamp_us("0001-01-01 00:01:00", 330),
            "outside the years",
        );
        assert_refused(
            parse_timestamp_us("9999-12-31 23:59:00", -300),
            "outside the years",
        );
        for text in [
            "2026-02-29 12:00:00",
            "2026-02-30 12:00:00",
            "2026-13-01 00:00:00",
            "2026-00-10 00:00:00",
            "2026-10-00 00:00:00",
            "2026-10-32 00:00:00",
            "2026-10-01 24:00:00",
            "2026-10-01 23:60:00",
            "2026-10-01 23:59:60",
            "2026-10-01 00:00:00.1234567",
            "2026-10-01 00:00:00.",
            "2026-10-01 00:00",
            "2026-10-01",
            "2026-10-01 0:00:00",
            "26-10-01 00:00:00",
            "2026/10/01 00:00:00",
            "01-10-2026 00:00:00",
            "2026-10-01 00:00:00Z",
            "2026-10-01 00:00:00+05:30",
            "2026-10-01  00:00:00",
            "1790812800",
            "",
        ] {
            assert_refused(parse_timestamp_us(text, 0), "cannot be read");
        }
    }

    #[test]
    fn columns_are_found_by_name_in_any_order_and_case() {
        let columns = detect_columns(
            &headers(&["product_symbol", "price", "size", "timestamp", "buyer_role"]),
            false,
        )
        .unwrap();
        assert_eq!(columns.symbol, Some(0));
        assert_eq!(columns.time, TimeColumns::Timestamp(3));
        assert_eq!(columns.side, Some(SideColumn::BuyerRole(4)));
        assert_eq!(
            columns.used,
            vec![
                ("symbol".to_string(), "product_symbol".to_string()),
                ("price".to_string(), "price".to_string()),
                ("size".to_string(), "size".to_string()),
                ("time".to_string(), "timestamp".to_string()),
                ("side".to_string(), "buyer_role".to_string()),
            ]
        );

        let columns = detect_columns(
            &headers(&[
                "\u{feff}Time",
                " DATE ",
                "Side",
                "Quantity",
                "PRICE",
                "Ticker",
                "note",
            ]),
            false,
        )
        .unwrap();
        assert_eq!(columns.symbol, Some(5));
        assert_eq!(columns.price, 4);
        assert_eq!(columns.size, 3);
        assert_eq!(columns.time, TimeColumns::DateAndTime(1, 0));
        assert_eq!(columns.side, Some(SideColumn::Side(2)));

        let columns = detect_columns(&headers(&["timestamp", "price", "volume"]), true).unwrap();
        assert_eq!(columns.symbol, None);
        assert_eq!(columns.side, None);

        assert_refused(
            detect_columns(&headers(&["timestamp", "price", "volume"]), false),
            "a symbol column",
        );
        assert_refused(
            detect_columns(&headers(&["symbol", "size", "timestamp"]), false),
            "a price column",
        );
        assert_refused(
            detect_columns(&headers(&["symbol", "price", "timestamp"]), false),
            "a size column",
        );
        assert_refused(
            detect_columns(&headers(&["symbol", "price", "size"]), false),
            "a timestamp column",
        );
        assert_refused(
            detect_columns(&headers(&["symbol", "price", "size", "date"]), false),
            "a timestamp column",
        );
        assert_refused(
            detect_columns(
                &headers(&["symbol", "price", "size", "timestamp", "date", "time"]),
                false,
            ),
            "Keep one of the two",
        );
        assert_refused(
            detect_columns(
                &headers(&["symbol", "price", "size", "volume", "timestamp"]),
                false,
            ),
            "names the size twice",
        );
        assert_refused(
            detect_columns(
                &headers(&["symbol", "ticker", "price", "size", "timestamp"]),
                false,
            ),
            "names the symbol twice",
        );
        assert_refused(
            detect_columns(
                &headers(&["symbol", "price", "size", "timestamp", "side", "buyer_role"]),
                false,
            ),
            "Keep one of the two",
        );
        assert_refused(
            detect_columns(&headers(&["a", "b"]), true),
            "a price column",
        );
    }

    #[test]
    fn options_and_names_are_checked() {
        let valid = validate_options(&options(Some("  btcusd "), 330, 3)).unwrap();
        assert_eq!(valid.symbol.as_deref(), Some("BTCUSD"));
        assert_eq!(
            validate_options(&options(Some("  "), 0, 0)).unwrap().symbol,
            None
        );
        assert_refused(
            validate_options(&options(None, 7, 0)),
            "time zone is not valid",
        );
        assert_refused(
            validate_options(&options(None, 900, 0)),
            "time zone is not valid",
        );
        assert_refused(
            validate_options(&options(None, 0, 10)),
            "at most 9 decimals",
        );
        assert_refused(validate_options(&options(Some("A/B"), 0, 0)), "folder name");
        assert_refused(validate_options(&options(Some("CON"), 0, 0)), "folder name");
        assert_refused(
            validate_options(&options(Some(&"X".repeat(33)), 0, 0)),
            "longer than 32 bytes",
        );
        assert!(validate_symbol(&"X".repeat(32)).is_ok());
        assert!(validate_symbol("M&M").is_ok());
        assert!(validate_symbol("INDEX 50").is_ok());
        assert_refused(validate_symbol(""), "is empty");
        assert_refused(validate_symbol("A\u{7}B"), "control character");
        assert_refused(validate_symbol("A:B"), "folder name");
        assert_refused(validate_symbol("ABC."), "folder name");
        assert!(validate_exchange("CRYPTO").is_ok());
        assert_refused(validate_exchange(&"E".repeat(17)), "longer than 16 bytes");
        assert_refused(validate_exchange(".."), "folder name");
        assert_eq!(decimal_scale(0), Ok(1));
        assert_eq!(decimal_scale(9), Ok(1_000_000_000));
    }

    #[test]
    fn rows_become_trades_or_reasons() {
        let dir = tempfile::tempdir().unwrap();
        let path = write_csv(
            &dir,
            "product_symbol,price,size,timestamp,buyer_role\n\
             btcusd,83576.5,10.0,2026-10-01 00:00:00.225703,maker\n\
             BTCUSD,83567.5,1.0,2026-10-01 00:00:00.832494,taker\n\
             BTCUSD,83568.5,36.0,2026-10-01 00:00:01,\n\
             BTCUSD,0,1,2026-10-01 00:00:02,maker\n\
             BTCUSD,83568.5,-1,2026-10-01 00:00:02,maker\n\
             BTCUSD,83568.5,1.5,2026-10-01 00:00:02,maker\n\
             BTCUSD,83568.5,1,2026-10-01 00:00:02,both\n\
             BTCUSD,83568.5,1,yesterday,maker\n\
             BTCUSD,83568.5\n\
             A/B,83568.5,1,2026-10-01 00:00:02,maker\n\
             ,83568.5,1,2026-10-01 00:00:02,maker\n\
             \"ETH,USD\", 2000.25 , 3 , 2026-10-01 00:00:03 , TAKER \n",
        );
        let preview = preview_tick_csv(&path, &options(None, 0, 0)).unwrap();
        assert_eq!(preview.size_decimals_seen, 1);
        assert_eq!(preview.rows.len(), 12);
        let lines: Vec<u64> = preview.rows.iter().map(|row| row.line).collect();
        assert_eq!(lines, (2..=13).collect::<Vec<u64>>());
        assert_eq!(
            preview.rows[0].result,
            Ok(ParsedTick {
                symbol: "BTCUSD".to_string(),
                time_us: OCT_1 + 225_703,
                price: 8_357_650_000_000,
                size: 10,
                side: TICK_SIDE_SELL,
            })
        );
        assert_eq!(preview.rows[1].result.as_ref().unwrap().side, TICK_SIDE_BUY);
        assert_eq!(
            preview.rows[2].result.as_ref().unwrap().side,
            TICK_SIDE_UNKNOWN
        );
        assert_eq!(
            preview.rows[2].result.as_ref().unwrap().time_us,
            OCT_1 + MICROS_PER_SECOND
        );
        let reasons = [
            (3, "zero or negative"),
            (4, "is negative"),
            (5, "more than 0 decimals"),
            (6, "not maker or taker"),
            (7, "cannot be read"),
            (8, "no size field"),
            (9, "folder name"),
            (10, "symbol is empty"),
        ];
        for (index, expected) in reasons {
            assert_refused(preview.rows[index].result.clone(), expected);
        }
        assert_eq!(
            preview.rows[11].result,
            Ok(ParsedTick {
                symbol: "ETH,USD".to_string(),
                time_us: OCT_1 + 3 * MICROS_PER_SECOND,
                price: 200_025_000_000,
                size: 3,
                side: TICK_SIDE_BUY,
            })
        );
    }

    #[test]
    fn one_symbol_name_holds_for_the_whole_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = write_csv(
            &dir,
            "date,time,price,quantity,side\n\
             2026-10-01,05:30:00,100.5,2.125,buy\n\
             2026-10-01,05:30:01.5,100.25,0.5,SELL\n\
             2026-10-01,05:30:02,100.25,0.5,hold\n",
        );
        assert_refused(
            preview_tick_csv(&path, &options(None, 330, 3)),
            "a symbol column",
        );
        let preview = preview_tick_csv(&path, &options(Some("abc"), 330, 3)).unwrap();
        assert_eq!(preview.size_decimals_seen, 3);
        assert_eq!(
            preview.rows[0].result,
            Ok(ParsedTick {
                symbol: "ABC".to_string(),
                time_us: OCT_1,
                price: 10_050_000_000,
                size: 2_125,
                side: TICK_SIDE_BUY,
            })
        );
        assert_eq!(
            preview.rows[1].result,
            Ok(ParsedTick {
                symbol: "ABC".to_string(),
                time_us: OCT_1 + 1_500_000,
                price: 10_025_000_000,
                size: 500,
                side: TICK_SIDE_SELL,
            })
        );
        assert_refused(preview.rows[2].result.clone(), "not buy or sell");

        // A file with a symbol column, imported under one name, must hold one symbol.
        let path = write_csv(
            &dir,
            "symbol,price,size,timestamp\n\
             XBT,100,1,2026-10-01 00:00:00\n\
             xbt,101,1,2026-10-01 00:00:01\n\
             ETH,102,1,2026-10-01 00:00:02\n\
             XBT,103,1,2026-10-01 00:00:03\n",
        );
        let preview = preview_tick_csv(&path, &options(Some("BTCUSD"), 0, 0)).unwrap();
        assert_eq!(preview.rows[0].result.as_ref().unwrap().symbol, "BTCUSD");
        assert_eq!(preview.rows[1].result.as_ref().unwrap().symbol, "BTCUSD");
        assert_refused(preview.rows[2].result.clone(), "one symbol name");
        assert_eq!(preview.rows[3].result.as_ref().unwrap().symbol, "BTCUSD");
    }

    #[test]
    fn the_preview_stops_at_one_hundred_rows_and_writes_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let mut text = String::from("symbol,price,size,timestamp\n");
        for second in 0..150 {
            text.push_str(&format!(
                "ABC,100,1,2026-10-01 00:{:02}:{:02}\n",
                second / 60,
                second % 60
            ));
        }
        let path = write_csv(&dir, &text);
        let preview = preview_tick_csv(&path, &options(None, 0, 0)).unwrap();
        assert_eq!(preview.rows.len(), TICK_CSV_PREVIEW_ROWS);
        assert_eq!(preview.rows[99].line, 101);
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);

        assert_refused(
            preview_tick_csv(&dir.path().join("missing.csv"), &options(None, 0, 0)),
            "Cannot open the file",
        );
        let empty = write_csv(&dir, "");
        assert_refused(
            preview_tick_csv(&empty, &options(None, 0, 0)),
            "a price column",
        );
    }
}
