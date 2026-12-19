// Telling the kind of a picked file (one import screen, phase N1).
//
// Design: docs/plans/2026-12-19_IST_ONE_IMPORT_SCREEN_DESIGN.md, section 3.
//
// A picked CSV, TXT or TSV file is daily bars, 1-minute bars or ticks. This
// module reads the start of a file and says which, with the reason in a few
// words and with what each of the three readers said about it. It is a
// suggestion for the import screen: nothing is stored here, and the screen
// shows the kind before it runs an import.
//
// - It reads only. A file is opened for reading, and at most its first
//   `IMPORT_INSPECT_HEAD_BYTES` bytes are read.
// - It has no column rules of its own. The daily reader is the one of
//   `daily_csv_text.rs`; the tick and 1-minute bar readers are the ones of
//   `intraday_tick_csv.rs` and `intraday_bar_csv.rs`. Each sees the file as
//   its import does: the daily reader works out the delimiter and may read a
//   file with no header row, the intraday readers read commas and need one.
// - It reads values, not only column names: a column called `timestamp` can
//   hold a date, or a date and a time of day.
// - It names no market and no exchange.

use std::collections::HashSet;
use std::fs::File;
use std::io::Read;
use std::path::Path;

use serde::{Deserialize, Serialize};

use super::intraday_bar_csv::detect_bar_columns;
use super::intraday_format::MICROS_PER_DAY;
use super::intraday_tick_csv::{
    detect_columns, find_symbol_column, find_time_columns, normalize_headers, parse_file_time_us,
    parse_timestamp_us, record_field, record_line, FileTimeColumns,
};
use crate::daily_csv_text::{
    build_header_map, default_header_map, detect_delimiter, detect_header, first_non_empty_lines,
    normalize_date, parse_row, split_delimited_line, DateFormat, HeaderMap,
};

/// The version of the input and the result of `inspect_import_files`.
pub const IMPORT_INSPECT_VERSION: u16 = 1;
/// The kind is told from the header row and at most this many data rows.
pub const IMPORT_INSPECT_ROWS: usize = 64;
/// At most this much of a file is read.
pub const IMPORT_INSPECT_HEAD_BYTES: usize = 256 * 1024;

const REASON_DAILY: &str = "a date with no time of day, with open, high, low and close";
const REASON_MINUTE_BARS: &str = "a time of day, with open, high, low and close";
const REASON_TICKS: &str = "a time of day, a price and a size";
const REASON_MIDNIGHT: &str = "daily rows with a midnight time";
const REASON_NO_ROWS: &str = "the file has no data rows";
const REASON_NO_READER: &str = "no reader can read the file";
const REASON_UNREADABLE: &str = "the file cannot be read";

/// What a file holds.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ImportFileKind {
    /// One row per symbol and day.
    DailyBars,
    /// One row per 1-minute bar.
    MinuteBars,
    /// One row per trade.
    Ticks,
}

impl ImportFileKind {
    fn label(self) -> &'static str {
        match self {
            Self::DailyBars => "daily bars",
            Self::MinuteBars => "1-minute bars",
            Self::Ticks => "ticks",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportFileColumn {
    /// What the column is read as: `symbol`, `date`, `price`, and so on.
    pub field: String,
    /// The column's name in the file, or `Column 3` when the file has no
    /// header row.
    pub header: String,
}

/// What one reader said about a file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportReaderVerdict {
    pub kind: ImportFileKind,
    /// True when the header row and every row read fit this reader.
    pub fits: bool,
    /// One sentence: what the reader found, or why the file does not fit it.
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportFileInspection {
    pub file_path: String,
    /// Null when the file could not be opened.
    pub file_size_bytes: Option<u64>,
    /// Null when the kind is not decided: no reader fits, two fit, or the
    /// rows look like daily rows stamped with midnight.
    pub kind: Option<ImportFileKind>,
    /// Why, in a few words.
    pub reason: String,
    /// The columns of the decided kind. Empty when the kind is not decided.
    pub columns: Vec<ImportFileColumn>,
    /// How many data rows were read, at most `rowLimit`.
    pub rows_read: u32,
    /// The three readers, in the order daily bars, 1-minute bars, ticks.
    /// Empty when the file could not be read at all.
    pub readers: Vec<ImportReaderVerdict>,
    /// Why the file could not be read at all.
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportInspectInput {
    pub version: u16,
    pub file_paths: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportInspectResult {
    pub version: u16,
    pub row_limit: u32,
    /// One entry per path of the input, in the same order.
    pub files: Vec<ImportFileInspection>,
}

// ---------------------------------------------------------------------------
// The start of a file
// ---------------------------------------------------------------------------

/// The first bytes of a file, cut back to whole lines when the file is longer.
fn read_head(path: &Path) -> Result<(u64, Vec<u8>), String> {
    let cannot_open = |error: std::io::Error| format!("Cannot open the file: {error}");
    let file = File::open(path).map_err(cannot_open)?;
    let file_size_bytes = file.metadata().map_err(cannot_open)?.len();
    let mut head = Vec::new();
    file.take(IMPORT_INSPECT_HEAD_BYTES as u64)
        .read_to_end(&mut head)
        .map_err(|error| format!("Cannot read the file: {error}"))?;
    if (head.len() as u64) < file_size_bytes {
        match head.iter().rposition(|&byte| byte == b'\n') {
            Some(last_line_end) => head.truncate(last_line_end + 1),
            None => {
                return Err(format!(
                    "The first line of the file is longer than {} KB.",
                    IMPORT_INSPECT_HEAD_BYTES / 1024
                ))
            }
        }
    }
    Ok((file_size_bytes, head))
}

// ---------------------------------------------------------------------------
// The file as the daily import reads it
// ---------------------------------------------------------------------------

struct DailyView {
    /// The header row, or `Column 1`, `Column 2` and so on.
    headers: Vec<String>,
    has_header: bool,
    map: HeaderMap,
    rows: Vec<Vec<String>>,
}

fn daily_view(head: &[u8]) -> Result<DailyView, String> {
    let lines = first_non_empty_lines(head, IMPORT_INSPECT_ROWS + 1)
        .map_err(|error| format!("The file is not plain text: {error}"))?;
    let first_line = lines.first().cloned().unwrap_or_default();
    let delimiter = detect_delimiter(&first_line);
    // The daily import trims every field unless it is told not to.
    let mut rows: Vec<Vec<String>> = lines
        .iter()
        .map(|line| {
            split_delimited_line(line, delimiter)
                .into_iter()
                .map(|field| field.trim().to_string())
                .collect()
        })
        .collect();
    let has_header = rows.first().is_some_and(|row| detect_header(row));
    let (headers, map) = if has_header {
        let headers = rows.remove(0);
        let map = build_header_map(&headers);
        (headers, map)
    } else {
        let width = rows.first().map_or(0, Vec::len);
        let headers = (1..=width).map(|index| format!("Column {index}")).collect();
        (headers, default_header_map())
    };
    rows.truncate(IMPORT_INSPECT_ROWS);
    Ok(DailyView {
        headers,
        has_header,
        map,
        rows,
    })
}

/// The fields a daily row needs that the header row does not name. The daily
/// import reads a field it finds no name for from a fixed column, so a file
/// with a header row that leaves one out is read from the wrong column.
///
/// Whether a name was found is asked of `build_header_map` itself, so the
/// names it knows are listed nowhere else: a field that was named moves when
/// an empty column is put in front of the header row, and a field that was
/// not named stays on its fixed column.
fn daily_fields_not_named(headers: &[String]) -> Vec<&'static str> {
    let fixed = default_header_map();
    let found = build_header_map(headers);
    let mut shifted_headers = Vec::with_capacity(headers.len() + 1);
    shifted_headers.push(String::new());
    shifted_headers.extend(headers.iter().cloned());
    let shifted = build_header_map(&shifted_headers);
    [
        ("symbol", fixed.symbol, found.symbol, shifted.symbol),
        ("date", fixed.date, found.date, shifted.date),
        ("open", fixed.open, found.open, shifted.open),
        ("high", fixed.high, found.high, shifted.high),
        ("low", fixed.low, found.low, shifted.low),
        ("close", fixed.close, found.close, shifted.close),
    ]
    .into_iter()
    .filter(|(_, fixed, found, shifted)| found == fixed && shifted == fixed)
    .map(|(field, _, _, _)| field)
    .collect()
}

fn daily_columns(view: &DailyView) -> Vec<ImportFileColumn> {
    let map = view.map;
    [
        ("symbol", Some(map.symbol)),
        ("date", Some(map.date)),
        ("open", Some(map.open)),
        ("high", Some(map.high)),
        ("low", Some(map.low)),
        ("close", Some(map.close)),
        ("volume", Some(map.volume)),
        ("open interest", map.open_interest),
    ]
    .into_iter()
    .filter_map(|(field, index)| {
        let header = view.headers.get(index?)?;
        Some(ImportFileColumn {
            field: field.to_string(),
            header: header.clone(),
        })
    })
    .collect()
}

// ---------------------------------------------------------------------------
// The file as the tick and 1-minute bar imports read it
// ---------------------------------------------------------------------------

/// What the time values of the rows read are.
#[derive(Debug, Default)]
struct TimeValues {
    /// Rows whose time is a date and a time of day.
    with_time_of_day: usize,
    /// True while every such row has the time of day 00:00:00.
    all_midnight: bool,
    /// True when two such rows share a symbol and a date.
    symbol_day_repeats: bool,
    /// The first row whose time is a date alone: its line, and the text.
    date_only: Option<(u64, String)>,
    /// The first row whose time cannot be read: the reader's own words.
    unreadable: Option<String>,
}

struct IntradayView {
    headers: Vec<String>,
    /// The header of the column that holds the time of day.
    time_header: Option<String>,
    /// Why the file has no usable time columns, when it names them wrongly.
    time_columns_error: Option<String>,
    rows: usize,
    times: TimeValues,
}

fn intraday_view(head: &[u8]) -> Result<IntradayView, String> {
    let mut reader = csv::ReaderBuilder::new()
        .has_headers(true)
        .flexible(true)
        .from_reader(head);
    let headers: Vec<String> = reader
        .byte_headers()
        .map_err(|error| format!("Cannot read the file's header row: {error}"))?
        .iter()
        .map(|field| String::from_utf8_lossy(field).into_owned())
        .collect();
    let normalized = normalize_headers(&headers);
    let (time_columns, time_columns_error) = match find_time_columns(&normalized) {
        Ok(columns) => (columns, None),
        Err(error) => (None, Some(error)),
    };
    let symbol_column = find_symbol_column(&normalized).ok().flatten();
    let time_header = time_columns.map(|columns| match columns {
        FileTimeColumns::Timestamp(index) | FileTimeColumns::DateAndTime(_, index) => {
            headers[index].trim().to_string()
        }
    });

    let mut times = TimeValues {
        all_midnight: true,
        ..TimeValues::default()
    };
    let mut seen: HashSet<(String, i64)> = HashSet::new();
    let mut rows = 0;
    let mut record = csv::ByteRecord::new();
    while rows < IMPORT_INSPECT_ROWS {
        match reader.read_byte_record(&mut record) {
            Ok(true) => {}
            Ok(false) | Err(_) => break,
        }
        rows += 1;
        let Some(columns) = time_columns else {
            continue;
        };
        let line = record_line(&record);
        // The clock of the file is enough here: a time zone moves every row
        // by the same amount, and only the time of day on that clock is asked.
        let (text, read) = match columns {
            FileTimeColumns::Timestamp(index) => match record_field(&record, index, "time") {
                Ok(text) => (text.to_string(), parse_timestamp_us(text, 0)),
                Err(error) => (String::new(), Err(error)),
            },
            FileTimeColumns::DateAndTime(date_index, time_index) => {
                let date = record_field(&record, date_index, "date");
                let time = record_field(&record, time_index, "time of day");
                match (date, time) {
                    (Ok(date), Ok(time)) => {
                        (format!("{date} {time}"), parse_file_time_us(date, time, 0))
                    }
                    (Err(error), _) | (_, Err(error)) => (String::new(), Err(error)),
                }
            }
        };
        match read {
            Ok(time_us) => {
                times.with_time_of_day += 1;
                times.all_midnight &= time_us.rem_euclid(MICROS_PER_DAY) == 0;
                let symbol = symbol_column
                    .and_then(|index| record_field(&record, index, "symbol").ok())
                    .unwrap_or("")
                    .to_uppercase();
                if !seen.insert((symbol, time_us.div_euclid(MICROS_PER_DAY))) {
                    times.symbol_day_repeats = true;
                }
            }
            Err(error) => {
                let is_date = matches!(columns, FileTimeColumns::Timestamp(..))
                    && normalize_date(text.clone(), DateFormat::Auto).is_ok();
                if is_date {
                    times.date_only.get_or_insert((line, text));
                } else {
                    times
                        .unreadable
                        .get_or_insert(format!("Line {line}: {error}"));
                }
            }
        }
    }
    Ok(IntradayView {
        headers,
        time_header,
        time_columns_error,
        rows,
        times,
    })
}

// ---------------------------------------------------------------------------
// What each reader says
// ---------------------------------------------------------------------------

fn sentence(reason: &str) -> String {
    let mut text = String::with_capacity(reason.len() + 1);
    let mut letters = reason.chars();
    if let Some(first) = letters.next() {
        text.extend(first.to_uppercase());
    }
    text.push_str(letters.as_str());
    text.push('.');
    text
}

fn verdict(kind: ImportFileKind, result: Result<&str, String>) -> ImportReaderVerdict {
    match result {
        Ok(reason) => ImportReaderVerdict {
            kind,
            fits: true,
            message: sentence(reason),
        },
        Err(message) => ImportReaderVerdict {
            kind,
            fits: false,
            message,
        },
    }
}

/// True when the rows are daily rows that carry the time 00:00:00: every row
/// read is on midnight, and no symbol has two rows on one date.
fn looks_like_midnight_daily(times: &TimeValues) -> bool {
    times.with_time_of_day > 0
        && times.all_midnight
        && !times.symbol_day_repeats
        && times.date_only.is_none()
        && times.unreadable.is_none()
}

fn daily_verdict(
    daily: &Result<DailyView, String>,
    intraday: &Result<IntradayView, String>,
) -> Result<&'static str, String> {
    let view = daily.as_ref().map_err(Clone::clone)?;
    if view.rows.is_empty() {
        return Err("The file has no data rows.".to_string());
    }
    if view.has_header {
        let not_named = daily_fields_not_named(&view.headers);
        if !not_named.is_empty() {
            return Err(format!(
                "The header row names no column for: {}. A daily file names its symbol, date, open, high, low and close columns.",
                not_named.join(", ")
            ));
        }
    }
    if let Ok(intraday) = intraday {
        if intraday.times.with_time_of_day > 0 {
            let column = intraday.time_header.as_deref().unwrap_or("time");
            return Err(if looks_like_midnight_daily(&intraday.times) {
                format!(
                    "The column {column:?} holds a date and the time 00:00:00. The daily import reads a date with no time of day."
                )
            } else {
                format!(
                    "The file has a time of day in the column {column:?}. A daily file has a date with no time of day."
                )
            });
        }
    }
    for (index, row) in view.rows.iter().enumerate() {
        parse_row(row, view.map, "", DateFormat::Auto)
            .map_err(|error| format!("Data row {}: {error}.", index + 1))?;
    }
    Ok(REASON_DAILY)
}

/// What the tick or the 1-minute bar reader says: its own word on the header
/// row, then whether every row read has a time of day.
fn intraday_verdict(
    intraday: &Result<IntradayView, String>,
    header_fit: impl Fn(&[String]) -> Result<(), String>,
    reason: &'static str,
) -> Result<&'static str, String> {
    let view = intraday.as_ref().map_err(Clone::clone)?;
    header_fit(&view.headers)?;
    if let Some(error) = &view.time_columns_error {
        return Err(error.clone());
    }
    if view.rows == 0 {
        return Err("The file has no data rows.".to_string());
    }
    if let Some((line, text)) = &view.times.date_only {
        return Err(format!(
            "Line {line}: the time {text:?} is a date with no time of day."
        ));
    }
    if let Some(error) = &view.times.unreadable {
        return Err(error.clone());
    }
    Ok(reason)
}

fn used_columns(used: &[(String, String)]) -> Vec<ImportFileColumn> {
    used.iter()
        .map(|(field, header)| ImportFileColumn {
            field: field.clone(),
            header: header.clone(),
        })
        .collect()
}

// ---------------------------------------------------------------------------
// The kind of a file
// ---------------------------------------------------------------------------

/// Tells the kind of a file from its first bytes. `head` ends on a whole line
/// unless it is the whole file.
fn inspect_head(file_path: &str, file_size_bytes: u64, head: &[u8]) -> ImportFileInspection {
    let daily = daily_view(head);
    let intraday = intraday_view(head);

    let daily_result = daily_verdict(&daily, &intraday);
    let mut bars_result = intraday_verdict(
        &intraday,
        |headers| detect_bar_columns(headers, true).map(|_| ()),
        REASON_MINUTE_BARS,
    );
    let ticks_result = intraday_verdict(
        &intraday,
        |headers| detect_columns(headers, true).map(|_| ()),
        REASON_TICKS,
    );
    let midnight = bars_result.is_ok()
        && intraday
            .as_ref()
            .is_ok_and(|view| looks_like_midnight_daily(&view.times));
    if midnight {
        bars_result = Err(
            "Every row read has the time 00:00:00, one row for each symbol and date. These look like daily rows, not 1-minute bars."
                .to_string(),
        );
    }

    let readers = vec![
        verdict(ImportFileKind::DailyBars, daily_result),
        verdict(ImportFileKind::MinuteBars, bars_result),
        verdict(ImportFileKind::Ticks, ticks_result),
    ];
    let fitting: Vec<ImportFileKind> = readers
        .iter()
        .filter(|reader| reader.fits)
        .map(|reader| reader.kind)
        .collect();
    let daily_rows = daily.as_ref().map_or(0, |view| view.rows.len());
    let intraday_rows = intraday.as_ref().map_or(0, |view| view.rows);

    let (kind, reason, columns, rows_read) = match fitting.as_slice() {
        [ImportFileKind::DailyBars] => (
            Some(ImportFileKind::DailyBars),
            REASON_DAILY.to_string(),
            daily.as_ref().map(daily_columns).unwrap_or_default(),
            daily_rows,
        ),
        [kind @ (ImportFileKind::MinuteBars | ImportFileKind::Ticks)] => {
            let headers = intraday.as_ref().map_or(&[][..], |view| &view.headers[..]);
            let (reason, used) = match kind {
                ImportFileKind::MinuteBars => (
                    REASON_MINUTE_BARS,
                    detect_bar_columns(headers, true).map(|columns| columns.used),
                ),
                _ => (
                    REASON_TICKS,
                    detect_columns(headers, true).map(|columns| columns.used),
                ),
            };
            (
                Some(*kind),
                reason.to_string(),
                used_columns(&used.unwrap_or_default()),
                intraday_rows,
            )
        }
        [] => {
            let reason = if midnight {
                REASON_MIDNIGHT
            } else if daily_rows == 0 && intraday_rows == 0 {
                REASON_NO_ROWS
            } else {
                REASON_NO_READER
            };
            (
                None,
                reason.to_string(),
                Vec::new(),
                daily_rows.max(intraday_rows),
            )
        }
        several => (
            None,
            format!(
                "the file can be read as {}",
                several
                    .iter()
                    .map(|kind| kind.label())
                    .collect::<Vec<_>>()
                    .join(" and as ")
            ),
            Vec::new(),
            daily_rows.max(intraday_rows),
        ),
    };

    ImportFileInspection {
        file_path: file_path.to_string(),
        file_size_bytes: Some(file_size_bytes),
        kind,
        reason,
        columns,
        rows_read: rows_read as u32,
        readers,
        error: None,
    }
}

/// Tells the kind of one file. A file that cannot be opened or read is an
/// entry with `error`, not a failure of the whole call.
pub fn inspect_import_file(file_path: &str) -> ImportFileInspection {
    let unreadable = |file_size_bytes: Option<u64>, error: String| ImportFileInspection {
        file_path: file_path.to_string(),
        file_size_bytes,
        kind: None,
        reason: REASON_UNREADABLE.to_string(),
        columns: Vec::new(),
        rows_read: 0,
        readers: Vec::new(),
        error: Some(error),
    };
    if file_path.trim().is_empty() {
        return unreadable(None, "No file was named.".to_string());
    }
    let path = Path::new(file_path);
    match read_head(path) {
        Ok((file_size_bytes, head)) => inspect_head(file_path, file_size_bytes, &head),
        Err(error) => unreadable(
            std::fs::metadata(path).ok().map(|metadata| metadata.len()),
            error,
        ),
    }
}

/// Tells the kind of every picked file. Nothing is written anywhere.
pub fn inspect_import_files(input: &ImportInspectInput) -> Result<ImportInspectResult, String> {
    if input.version != IMPORT_INSPECT_VERSION {
        return Err(format!(
            "Unsupported import inspection version {}; this build reads version {IMPORT_INSPECT_VERSION}.",
            input.version
        ));
    }
    Ok(ImportInspectResult {
        version: IMPORT_INSPECT_VERSION,
        row_limit: IMPORT_INSPECT_ROWS as u32,
        files: input
            .file_paths
            .iter()
            .map(|file_path| inspect_import_file(file_path))
            .collect(),
    })
}

#[cfg(test)]
#[path = "import_kind_tests.rs"]
mod tests;
