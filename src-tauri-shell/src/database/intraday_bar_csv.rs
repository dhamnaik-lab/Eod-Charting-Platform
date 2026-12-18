// Reading 1-minute bar CSV files (IEOD-01, phase I4).
//
// Design: docs/plans/2026-12-18_IST_INTRADAY_TICK_TO_EOD_DESIGN.md, sections 8.2 and 8.3.
//
// This module turns one CSV row into one bar, or into a reason why the row is
// rejected. It writes nothing. `intraday_bar_import.rs` stores the bars.
//
// - Columns are found by header name, in any order and any letter case.
// - The time of a row is the start of its bar, on the file's clock. The file's
//   time zone is given by the caller. Nothing here guesses it.
// - Prices, volume and open interest are read as exact decimals. No floating
//   point is used, so a value is stored exactly as the file gives it or the
//   row is rejected.
// - No row is left out for its time of day, and no market is named.

use std::fs::File;
use std::path::Path;

use super::intraday_tick_csv::{
    find_column, normalize_headers, normalize_name, parse_file_time_us, parse_named_price,
    parse_named_size, parse_timestamp_us, record_field, record_line, validate_options, SymbolNamer,
    TickCsvOptions,
};

/// The preview shows this many rows.
pub const BAR_CSV_PREVIEW_ROWS: usize = 100;

const SYMBOL_HEADERS: [&str; 3] = ["ticker", "symbol", "product_symbol"];
const TIMESTAMP_HEADERS: [&str; 1] = ["timestamp"];
const DATE_HEADERS: [&str; 1] = ["date"];
const TIME_HEADERS: [&str; 1] = ["time"];
const OPEN_HEADERS: [&str; 1] = ["open"];
const HIGH_HEADERS: [&str; 1] = ["high"];
const LOW_HEADERS: [&str; 1] = ["low"];
const CLOSE_HEADERS: [&str; 1] = ["close"];
const VOLUME_HEADERS: [&str; 1] = ["volume"];
const OPEN_INTEREST_HEADERS: [&str; 3] = ["openinterest", "open_interest", "oi"];

/// How a bar CSV file is to be read: the symbol name when the file has no
/// symbol column, the file's time zone, and how many decimals of a volume and
/// of an open interest are kept. These are the options of a tick file.
pub type BarCsvOptions = TickCsvOptions;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TimeColumns {
    Timestamp(usize),
    DateAndTime(usize, usize),
}

/// Which column of the file holds which field.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BarCsvColumns {
    symbol: Option<usize>,
    time: TimeColumns,
    open: usize,
    high: usize,
    low: usize,
    close: usize,
    volume: Option<usize>,
    open_interest: Option<usize>,
    /// The header names in use, for the preview: field, then the file's own header.
    pub used: Vec<(String, String)>,
}

/// One bar read from one row, ready to be stored.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedBar {
    pub symbol: String,
    /// The start of the bar in microseconds since 1 January 1970 UTC.
    pub start_us: i64,
    /// Prices times 100,000,000.
    pub open: i64,
    pub high: i64,
    pub low: i64,
    pub close: i64,
    /// The volume times ten to the power of the chosen size decimals. 0 when
    /// the file has no volume column or the field is empty.
    pub volume: u64,
    /// The open interest, scaled like the volume. 0 when the file has none.
    pub open_interest: u64,
}

/// One row of the preview: the bar as it will be stored, or why it is rejected.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BarCsvPreviewRow {
    /// The line of the file the row starts on. The header is line 1.
    pub line: u64,
    pub result: Result<ParsedBar, String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BarCsvPreview {
    pub columns: Vec<(String, String)>,
    pub rows: Vec<BarCsvPreviewRow>,
}

/// Finds the columns by header name. `symbol_named` says that the caller gives
/// the symbol, so the file may have no symbol column.
pub fn detect_bar_columns(headers: &[String], symbol_named: bool) -> Result<BarCsvColumns, String> {
    let headers = normalize_headers(headers);
    let symbol = find_column(&headers, &SYMBOL_HEADERS, "symbol")?;
    let timestamp = find_column(&headers, &TIMESTAMP_HEADERS, "time")?;
    let date = find_column(&headers, &DATE_HEADERS, "date")?;
    let time = find_column(&headers, &TIME_HEADERS, "time of day")?;
    let open = find_column(&headers, &OPEN_HEADERS, "open")?;
    let high = find_column(&headers, &HIGH_HEADERS, "high")?;
    let low = find_column(&headers, &LOW_HEADERS, "low")?;
    let close = find_column(&headers, &CLOSE_HEADERS, "close")?;
    let volume = find_column(&headers, &VOLUME_HEADERS, "volume")?;
    let open_interest = find_column(&headers, &OPEN_INTEREST_HEADERS, "open interest")?;

    let mut missing: Vec<&str> = Vec::new();
    if symbol.is_none() && !symbol_named {
        missing.push("a symbol column (ticker, symbol or product_symbol), or a symbol name");
    }
    let time_columns = match (&timestamp, &date, &time) {
        (Some((index, _)), None, None) => Some(TimeColumns::Timestamp(*index)),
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
    for (column, name) in [
        (&open, "an open column"),
        (&high, "a high column"),
        (&low, "a low column"),
        (&close, "a close column"),
    ] {
        if column.is_none() {
            missing.push(name);
        }
    }
    if !missing.is_empty() {
        return Err(format!(
            "The file cannot be read as 1-minute bars. It needs {}.",
            missing.join("; ")
        ));
    }
    let (Some(time_columns), Some(open), Some(high), Some(low), Some(close)) =
        (time_columns, open, high, low, close)
    else {
        return Err("The file cannot be read as 1-minute bars.".to_string());
    };

    let mut used: Vec<(String, String)> = Vec::new();
    for (field, column) in [
        ("symbol", &symbol),
        ("time", &timestamp),
        ("date", &date),
        ("time of day", &time),
    ] {
        if let Some((_, header)) = column {
            used.push((field.to_string(), header.clone()));
        }
    }
    for (field, column) in [
        ("open", &open),
        ("high", &high),
        ("low", &low),
        ("close", &close),
    ] {
        used.push((field.to_string(), column.1.clone()));
    }
    for (field, column) in [("volume", &volume), ("open interest", &open_interest)] {
        if let Some((_, header)) = column {
            used.push((field.to_string(), header.clone()));
        }
    }
    Ok(BarCsvColumns {
        symbol: symbol.map(|(index, _)| index),
        time: time_columns,
        open: open.0,
        high: high.0,
        low: low.0,
        close: close.0,
        volume: volume.map(|(index, _)| index),
        open_interest: open_interest.map(|(index, _)| index),
        used,
    })
}

/// Reads the rows of one file.
#[derive(Debug, Clone)]
pub struct BarCsvRowParser {
    columns: BarCsvColumns,
    options: BarCsvOptions,
    namer: SymbolNamer,
}

impl BarCsvRowParser {
    /// `options` must come from `validate_options`.
    pub fn new(columns: BarCsvColumns, options: BarCsvOptions) -> Self {
        let namer = SymbolNamer::new(options.symbol.clone());
        Self {
            columns,
            options,
            namer,
        }
    }

    pub fn columns(&self) -> &BarCsvColumns {
        &self.columns
    }

    /// An optional size: 0 when the file has no such column or the field is empty.
    fn size(
        &self,
        record: &csv::ByteRecord,
        column: Option<usize>,
        label: &str,
    ) -> Result<u64, String> {
        let Some(index) = column else {
            return Ok(0);
        };
        match record_field(record, index, label)? {
            "" => Ok(0),
            text => parse_named_size(label, text, self.options.size_decimals),
        }
    }

    /// Reads one row. An error is the reason the row is rejected.
    pub fn parse(&mut self, record: &csv::ByteRecord) -> Result<ParsedBar, String> {
        let from_file = match self.columns.symbol {
            Some(index) => Some(normalize_name(record_field(record, index, "symbol")?)),
            None => None,
        };
        let symbol = self.namer.name(from_file)?;
        let offset = self.options.file_utc_offset_minutes;
        let start_us = match self.columns.time {
            TimeColumns::Timestamp(index) => {
                parse_timestamp_us(record_field(record, index, "time")?, offset)?
            }
            TimeColumns::DateAndTime(date_index, time_index) => parse_file_time_us(
                record_field(record, date_index, "date")?,
                record_field(record, time_index, "time")?,
                offset,
            )?,
        };
        let price = |index: usize, label: &str| -> Result<i64, String> {
            parse_named_price(label, record_field(record, index, label)?)
        };
        let open = price(self.columns.open, "open")?;
        let high = price(self.columns.high, "high")?;
        let low = price(self.columns.low, "low")?;
        let close = price(self.columns.close, "close")?;
        if high < low {
            return Err("The high is below the low.".to_string());
        }
        if open > high || open < low {
            return Err("The open is outside the high and the low.".to_string());
        }
        if close > high || close < low {
            return Err("The close is outside the high and the low.".to_string());
        }
        let volume = self.size(record, self.columns.volume, "volume")?;
        let open_interest = self.size(record, self.columns.open_interest, "open interest")?;
        Ok(ParsedBar {
            symbol,
            start_us,
            open,
            high,
            low,
            close,
            volume,
            open_interest,
        })
    }
}

/// Opens a bar CSV file as a stream and finds its columns.
pub fn open_bar_csv(
    path: &Path,
    options: &BarCsvOptions,
) -> Result<(csv::Reader<File>, BarCsvRowParser), String> {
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
    let columns = detect_bar_columns(&headers, options.symbol.is_some())?;
    Ok((reader, BarCsvRowParser::new(columns, options)))
}

/// Reads the first rows of a file as they would be stored. Nothing is written.
pub fn preview_bar_csv(path: &Path, options: &BarCsvOptions) -> Result<BarCsvPreview, String> {
    let (mut reader, mut parser) = open_bar_csv(path, options)?;
    let mut rows = Vec::new();
    let mut record = csv::ByteRecord::new();
    while rows.len() < BAR_CSV_PREVIEW_ROWS {
        let more = reader
            .read_byte_record(&mut record)
            .map_err(|error| format!("Cannot read the file: {error}"))?;
        if !more {
            break;
        }
        rows.push(BarCsvPreviewRow {
            line: record_line(&record),
            result: parser.parse(&record),
        });
    }
    Ok(BarCsvPreview {
        columns: parser.columns().used.clone(),
        rows,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    // 24 September 2024 00:00:00 UTC in microseconds.
    const SEP_24: i64 = 1_727_136_000_000_000;
    const MINUTE: i64 = 60_000_000;
    const PRICE: i64 = 100_000_000;

    fn options(symbol: Option<&str>, offset: i16, size_decimals: u32) -> BarCsvOptions {
        BarCsvOptions {
            symbol: symbol.map(str::to_string),
            file_utc_offset_minutes: offset,
            size_decimals,
        }
    }

    fn headers(names: &[&str]) -> Vec<String> {
        names.iter().map(|name| name.to_string()).collect()
    }

    fn write_csv(dir: &tempfile::TempDir, text: &str) -> std::path::PathBuf {
        let path = dir.path().join("bars.csv");
        let mut file = File::create(&path).unwrap();
        file.write_all(text.as_bytes()).unwrap();
        path
    }

    fn parse_all(
        text: &str,
        options: &BarCsvOptions,
    ) -> Result<Vec<Result<ParsedBar, String>>, String> {
        let dir = tempfile::tempdir().unwrap();
        let path = write_csv(&dir, text);
        let (mut reader, mut parser) = open_bar_csv(&path, options)?;
        let mut rows = Vec::new();
        let mut record = csv::ByteRecord::new();
        while reader.read_byte_record(&mut record).unwrap() {
            rows.push(parser.parse(&record));
        }
        Ok(rows)
    }

    fn assert_refused<T: std::fmt::Debug>(result: Result<T, String>, expected: &str) {
        let error = result.expect_err("must be refused");
        assert!(
            error.contains(expected),
            "expected an error containing {expected:?}, got {error:?}"
        );
    }

    #[test]
    fn a_row_of_the_sample_layout_is_read_exactly() {
        // The first row of the owner's BANKNIFTY sample. 11:01 at +05:30 is
        // 05:31 UTC: 5 * 60 + 31 = 331 minutes after midnight.
        let rows = parse_all(
            "Ticker,Date,Time,Open,High,Low,Close,Volume,OpenInterest\n\
             BANKNIFTY,2024-09-24,11:01:00,54004.90,54014.45,53977.05,53983.50,0,0\n",
            &options(None, 330, 0),
        )
        .unwrap();
        assert_eq!(
            rows,
            [Ok(ParsedBar {
                symbol: "BANKNIFTY".to_string(),
                start_us: SEP_24 + 331 * MINUTE,
                open: 5_400_490_000_000,
                high: 5_401_445_000_000,
                low: 5_397_705_000_000,
                close: 5_398_350_000_000,
                volume: 0,
                open_interest: 0,
            })]
        );
    }

    #[test]
    fn columns_are_found_by_name_in_any_order_and_case() {
        let columns = detect_bar_columns(
            &headers(&[
                "\u{feff}CLOSE",
                " Low ",
                "HIGH",
                "open",
                "TimeStamp",
                "OI",
                "Symbol",
            ]),
            false,
        )
        .unwrap();
        assert_eq!(
            columns.used,
            [
                ("symbol".to_string(), "symbol".to_string()),
                ("time".to_string(), "timestamp".to_string()),
                ("open".to_string(), "open".to_string()),
                ("high".to_string(), "high".to_string()),
                ("low".to_string(), "low".to_string()),
                ("close".to_string(), "close".to_string()),
                ("open interest".to_string(), "oi".to_string()),
            ]
        );
        // A timestamp column, no volume, a symbol name, sizes with 3 decimals.
        let rows = parse_all(
            "close,low,high,open,timestamp,oi\n\
             1.5,1.25,2,1.75,2024-09-24T00:02:00,12.345\n\
             1.5,1.25,2,1.75,2024-09-24 00:03:00,\n",
            &options(Some("abc"), 0, 3),
        )
        .unwrap();
        let first = ParsedBar {
            symbol: "ABC".to_string(),
            start_us: SEP_24 + 2 * MINUTE,
            open: 175 * PRICE / 100,
            high: 2 * PRICE,
            low: 125 * PRICE / 100,
            close: 150 * PRICE / 100,
            volume: 0,
            open_interest: 12_345,
        };
        assert_eq!(
            rows,
            [
                Ok(first.clone()),
                Ok(ParsedBar {
                    start_us: SEP_24 + 3 * MINUTE,
                    open_interest: 0,
                    ..first
                }),
            ]
        );
    }

    #[test]
    fn a_file_without_the_needed_columns_is_refused() {
        assert_refused(
            detect_bar_columns(&headers(&["date", "open", "high", "close"]), false),
            "It needs a symbol column (ticker, symbol or product_symbol), or a symbol name; a timestamp column, or a date column and a time column; a low column.",
        );
        assert_refused(
            detect_bar_columns(
                &headers(&["timestamp", "date", "open", "high", "low", "close"]),
                true,
            ),
            "Keep one of the two",
        );
        assert_refused(
            detect_bar_columns(
                &headers(&[
                    "ticker",
                    "symbol",
                    "timestamp",
                    "open",
                    "high",
                    "low",
                    "close",
                ]),
                false,
            ),
            "names the symbol twice",
        );
        assert_refused(
            detect_bar_columns(
                &headers(&[
                    "timestamp",
                    "open",
                    "high",
                    "low",
                    "close",
                    "oi",
                    "OpenInterest",
                ]),
                true,
            ),
            "names the open interest twice",
        );
        // A tick file is not a bar file.
        assert_refused(
            detect_bar_columns(&headers(&["symbol", "price", "size", "timestamp"]), false),
            "It needs an open column; a high column; a low column; a close column.",
        );
    }

    #[test]
    fn rows_that_cannot_be_stored_are_rejected_with_a_reason() {
        let rows = parse_all(
            "ticker,timestamp,open,high,low,close,volume,openinterest\n\
             A,2024-09-24 00:00:00,10,12,9,11,5,7\n\
             A,2024-09-24 00:01:00,10,9,12,11,5,7\n\
             A,2024-09-24 00:02:00,13,12,9,11,5,7\n\
             A,2024-09-24 00:03:00,10,12,9,8,5,7\n\
             A,2024-09-24 00:04:00,0,12,9,11,5,7\n\
             A,2024-09-24 00:05:00,10,12,-9,11,5,7\n\
             A,2024-09-24 00:06:00,10,12,9,11,-5,7\n\
             A,2024-09-24 00:07:00,10,12,9,11,5,-7\n\
             A,2024-09-24 00:08:00,10,12,9,11,5.5,7\n\
             A,2024-09-24 00:09:00,10,12,9,eleven,5,7\n\
             A,2024-09-24 24:00:00,10,12,9,11,5,7\n\
             A,2024-09-24 00:11:00,10,12,9\n\
             A,2024-09-24 00:12:00,10.123456789,12,9,11,5,7\n\
             A,2024-09-24 00:13:00,10,10,10,10,,\n",
            &options(None, 0, 0),
        )
        .unwrap();
        let reasons: Vec<String> = rows
            .iter()
            .map(|row| match row {
                Ok(bar) => format!("ok {}", (bar.start_us - SEP_24) / MINUTE),
                Err(reason) => reason.clone(),
            })
            .collect();
        assert_eq!(
            reasons,
            [
                "ok 0",
                "The high is below the low.",
                "The open is outside the high and the low.",
                "The close is outside the high and the low.",
                "The open \"0\" is zero or negative.",
                "The low \"-9\" is zero or negative.",
                "The volume \"-5\" is negative.",
                "The open interest \"-7\" is negative.",
                "The volume \"5.5\" has more than 0 decimals.",
                "The close \"eleven\" is not a number.",
                "The time \"2024-09-24 24:00:00\" cannot be read. Expected YYYY-MM-DD HH:MM:SS with up to six decimals.",
                "The row has no close field.",
                "The open \"10.123456789\" has more than 8 decimals.",
                "ok 13",
            ]
        );
    }

    #[test]
    fn one_symbol_name_covers_a_file_with_one_symbol_only() {
        let rows = parse_all(
            "ticker,timestamp,open,high,low,close\n\
             X1,2024-09-24 00:00:00,1,1,1,1\n\
             x1,2024-09-24 00:01:00,1,1,1,1\n\
             X2,2024-09-24 00:02:00,1,1,1,1\n",
            &options(Some("named"), 0, 0),
        )
        .unwrap();
        assert_eq!(rows[0].as_ref().unwrap().symbol, "NAMED");
        assert_eq!(rows[1].as_ref().unwrap().symbol, "NAMED");
        assert_eq!(
            rows[2],
            Err("The row is for \"X2\", but the file is imported under one symbol name and began with \"X1\".".to_string())
        );
        // Without a name, each row keeps its own symbol, and a name that
        // cannot be a folder is rejected.
        let rows = parse_all(
            "ticker,timestamp,open,high,low,close\n\
             x1,2024-09-24 00:00:00,1,1,1,1\n\
             ../x,2024-09-24 00:01:00,1,1,1,1\n",
            &options(None, 0, 0),
        )
        .unwrap();
        assert_eq!(rows[0].as_ref().unwrap().symbol, "X1");
        assert_refused(rows[1].clone(), "cannot be used as a folder name");
    }

    #[test]
    fn the_preview_reads_the_first_rows_and_writes_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let mut text = String::from("ticker,date,time,open,high,low,close\n");
        for minute in 0..150 {
            text.push_str(&format!(
                "A,2024-09-24,{:02}:{:02}:00,1,1,1,1\n",
                minute / 60,
                minute % 60
            ));
        }
        let path = write_csv(&dir, &text);
        let preview = preview_bar_csv(&path, &options(None, 0, 0)).unwrap();
        assert_eq!(preview.rows.len(), BAR_CSV_PREVIEW_ROWS);
        assert_eq!(preview.rows[0].line, 2);
        assert_eq!(preview.rows[99].line, 101);
        assert_eq!(
            preview.rows[99].result.as_ref().unwrap().start_us,
            SEP_24 + 99 * MINUTE
        );
        assert_eq!(preview.columns[0], ("symbol".into(), "ticker".into()));
        assert_eq!(fs_entries(dir.path()), ["bars.csv"]);
        assert_refused(
            preview_bar_csv(&dir.path().join("missing.csv"), &options(None, 0, 0)),
            "Cannot open the file",
        );
    }

    fn fs_entries(directory: &Path) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(directory)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }
}
