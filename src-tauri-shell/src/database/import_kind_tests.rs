// Tests of the detection of a file's kind (one import screen, phase N1).
//
// Every case states the exact kind and the exact reason. The two fixtures are
// the cuts of the owner's files that the intraday tests already use: BTCUSD
// trades and BANKNIFTY 1-minute bars.

use std::fs;
use std::path::Path;

use tempfile::tempdir;

use super::*;

const TICKS: &str = include_str!("fixtures/intraday_ticks_btcusd_cut.csv");
const MINUTE_BARS: &str = include_str!("fixtures/intraday_bars_banknifty_cut.csv");

const DAILY: ImportFileKind = ImportFileKind::DailyBars;
const BARS: ImportFileKind = ImportFileKind::MinuteBars;

fn inspect_bytes(bytes: &[u8]) -> ImportFileInspection {
    let folder = tempdir().unwrap();
    let path = folder.path().join("picked.csv");
    fs::write(&path, bytes).unwrap();
    inspect_import_file(path.to_str().unwrap())
}

fn inspect(text: &str) -> ImportFileInspection {
    inspect_bytes(text.as_bytes())
}

/// The three readers as `(fits, message)`, in the order daily bars, 1-minute
/// bars, ticks.
fn readers(inspection: &ImportFileInspection) -> Vec<(bool, &str)> {
    assert_eq!(
        inspection
            .readers
            .iter()
            .map(|reader| reader.kind)
            .collect::<Vec<_>>(),
        [DAILY, BARS, ImportFileKind::Ticks]
    );
    inspection
        .readers
        .iter()
        .map(|reader| (reader.fits, reader.message.as_str()))
        .collect()
}

fn columns(inspection: &ImportFileInspection) -> Vec<(&str, &str)> {
    inspection
        .columns
        .iter()
        .map(|column| (column.field.as_str(), column.header.as_str()))
        .collect()
}

fn assert_kind(inspection: &ImportFileInspection, kind: Option<ImportFileKind>, reason: &str) {
    assert_eq!(
        (inspection.kind, inspection.reason.as_str()),
        (kind, reason),
        "{inspection:#?}"
    );
    assert_eq!(inspection.error, None);
    let fitting = inspection.readers.iter().filter(|reader| reader.fits);
    match kind {
        Some(kind) => assert_eq!(
            fitting.map(|reader| reader.kind).collect::<Vec<_>>(),
            [kind]
        ),
        None => assert!(inspection.columns.is_empty()),
    }
}

const DAILY_REASON: &str = "a date with no time of day, with open, high, low and close";
const BARS_REASON: &str = "a time of day, with open, high, low and close";
const TICKS_REASON: &str = "a time of day, a price and a size";
const NO_READER: &str = "no reader can read the file";

// ---------------------------------------------------------------------------
// The owner's files
// ---------------------------------------------------------------------------

#[test]
fn the_btcusd_cut_is_ticks() {
    let inspection = inspect(TICKS);
    assert_kind(&inspection, Some(ImportFileKind::Ticks), TICKS_REASON);
    assert_eq!(inspection.rows_read, 64);
    assert_eq!(inspection.file_size_bytes, Some(TICKS.len() as u64));
    assert_eq!(
        columns(&inspection),
        [
            ("symbol", "product_symbol"),
            ("price", "price"),
            ("size", "size"),
            ("time", "timestamp"),
            ("side", "buyer_role"),
        ]
    );
    assert_eq!(
        readers(&inspection),
        [
            (
                false,
                "The header row names no column for: symbol, open, high, low, close. A daily file names its symbol, date, open, high, low and close columns."
            ),
            (
                false,
                "The file cannot be read as 1-minute bars. It needs an open column; a high column; a low column; a close column."
            ),
            (true, "A time of day, a price and a size."),
        ]
    );
}

#[test]
fn the_banknifty_cut_is_minute_bars() {
    let inspection = inspect(MINUTE_BARS);
    assert_kind(&inspection, Some(BARS), BARS_REASON);
    assert_eq!(inspection.rows_read, 19);
    assert_eq!(
        columns(&inspection),
        [
            ("symbol", "ticker"),
            ("date", "date"),
            ("time of day", "time"),
            ("open", "open"),
            ("high", "high"),
            ("low", "low"),
            ("close", "close"),
            ("volume", "volume"),
            ("open interest", "openinterest"),
        ]
    );
    assert_eq!(
        readers(&inspection),
        [
            (
                false,
                "The file has a time of day in the column \"Time\". A daily file has a date with no time of day."
            ),
            (true, "A time of day, with open, high, low and close."),
            (
                false,
                "The file cannot be read as ticks. It needs a price column."
            ),
        ]
    );
}

// ---------------------------------------------------------------------------
// Daily files
// ---------------------------------------------------------------------------

fn daily_file(header: &str, dates: [&str; 3]) -> String {
    format!(
        "{header}\nAAA,{},10,12,9,11,1000\nAAA,{},11,13,10,12,1100\nBBB,{},20,22,19,21,2000\n",
        dates[0], dates[1], dates[2]
    )
}

#[test]
fn a_daily_file_is_daily_bars_in_every_date_format_the_daily_import_reads() {
    for dates in [
        ["20261001", "20261002", "20261001"],
        ["2026-10-01", "2026-10-02", "2026-10-01"],
        ["2026/10/01", "2026/10/02", "2026/10/01"],
        ["01-10-2026", "02-10-2026", "01-10-2026"],
        ["01/10/2026", "02/10/2026", "01/10/2026"],
        ["01-Oct-2026", "02-Oct-2026", "01-Oct-2026"],
    ] {
        let inspection = inspect(&daily_file("Symbol,Date,Open,High,Low,Close,Volume", dates));
        assert_kind(&inspection, Some(DAILY), DAILY_REASON);
        assert_eq!(inspection.rows_read, 3);
        assert_eq!(
            columns(&inspection),
            [
                ("symbol", "Symbol"),
                ("date", "Date"),
                ("open", "Open"),
                ("high", "High"),
                ("low", "Low"),
                ("close", "Close"),
                ("volume", "Volume"),
            ]
        );
        assert_eq!(
            readers(&inspection),
            [
                (
                    true,
                    "A date with no time of day, with open, high, low and close."
                ),
                (
                    false,
                    "The file cannot be read as 1-minute bars. It needs a timestamp column, or a date column and a time column."
                ),
                (
                    false,
                    "The file cannot be read as ticks. It needs a price column; a timestamp column, or a date column and a time column."
                ),
            ],
            "{dates:?}"
        );
    }
}

#[test]
fn a_daily_file_is_told_with_tabs_semicolons_other_column_names_and_an_open_interest() {
    let tabs = "Ticker\tDt\tO\tH\tL\tC\tVol\tOI\nAAA\t2026-10-01\t10\t12\t9\t11\t1000\t5\n";
    let inspection = inspect(tabs);
    assert_kind(&inspection, Some(DAILY), DAILY_REASON);
    assert_eq!(
        columns(&inspection),
        [
            ("symbol", "Ticker"),
            ("date", "Dt"),
            ("open", "O"),
            ("high", "H"),
            ("low", "L"),
            ("close", "C"),
            ("volume", "Vol"),
            ("open interest", "OI"),
        ]
    );

    let semicolons = "Date;Symbol;Close;Open;High;Low;Volume\n01/10/2026;AAA;11;10;12;9;1,000\n";
    let inspection = inspect(semicolons);
    assert_kind(&inspection, Some(DAILY), DAILY_REASON);
    assert_eq!(
        columns(&inspection)[..2],
        [("symbol", "Symbol"), ("date", "Date")]
    );

    // A byte-order mark and Windows line ends change nothing.
    let marked =
        "\u{feff}Symbol,Date,Open,High,Low,Close,Volume\r\nAAA,2026-10-01,10,12,9,11,1000\r\n";
    assert_kind(&inspect(marked), Some(DAILY), DAILY_REASON);
}

#[test]
fn a_daily_file_with_no_header_row_is_read_from_the_fixed_columns() {
    let inspection = inspect("AAA,2026-10-01,10,12,9,11,1000\nAAA,2026-10-02,11,13,10,12,1100\n");
    assert_kind(&inspection, Some(DAILY), DAILY_REASON);
    assert_eq!(inspection.rows_read, 2);
    assert_eq!(
        columns(&inspection),
        [
            ("symbol", "Column 1"),
            ("date", "Column 2"),
            ("open", "Column 3"),
            ("high", "Column 4"),
            ("low", "Column 5"),
            ("close", "Column 6"),
            ("volume", "Column 7"),
        ]
    );
}

#[test]
fn a_column_called_timestamp_that_holds_dates_is_daily() {
    let inspection = inspect(&daily_file(
        "Symbol,Timestamp,Open,High,Low,Close,Volume",
        ["2026-10-01", "2026-10-02", "2026-10-01"],
    ));
    assert_kind(&inspection, Some(DAILY), DAILY_REASON);
    assert_eq!(
        readers(&inspection)[1..],
        [
            (
                false,
                "Line 2: the time \"2026-10-01\" is a date with no time of day."
            ),
            (
                false,
                "The file cannot be read as ticks. It needs a price column."
            ),
        ]
    );
}

#[test]
fn a_daily_file_whose_header_row_leaves_a_needed_column_out_is_not_decided() {
    // The daily import would read the first column, the dates, as the symbol.
    let inspection = inspect("Date,Open,High,Low,Close,Volume\n2026-10-01,10,12,9,11,1000\n");
    assert_kind(&inspection, None, NO_READER);
    assert_eq!(inspection.rows_read, 1);
    assert_eq!(
        readers(&inspection)[0],
        (
            false,
            "The header row names no column for: symbol. A daily file names its symbol, date, open, high, low and close columns."
        )
    );
}

#[test]
fn a_file_with_no_time_column_is_not_decided() {
    let inspection = inspect("Symbol,Open,High,Low,Close,Volume\nAAA,10,12,9,11,1000\n");
    assert_kind(&inspection, None, NO_READER);
    assert_eq!(
        readers(&inspection),
        [
            (
                false,
                "The header row names no column for: date. A daily file names its symbol, date, open, high, low and close columns."
            ),
            (
                false,
                "The file cannot be read as 1-minute bars. It needs a timestamp column, or a date column and a time column."
            ),
            (
                false,
                "The file cannot be read as ticks. It needs a price column; a timestamp column, or a date column and a time column."
            ),
        ]
    );
}

#[test]
fn a_daily_row_that_cannot_be_read_leaves_the_file_not_decided() {
    let text = "Symbol,Date,Open,High,Low,Close,Volume\nAAA,2026-10-01,10,12,9,11,1000\nAAA,2026-10-02,11,13,10,n/a,1100\n";
    let inspection = inspect(text);
    assert_kind(&inspection, None, NO_READER);
    assert_eq!(
        readers(&inspection)[0],
        (false, "Data row 2: Invalid close value: n/a.")
    );
}

// ---------------------------------------------------------------------------
// Daily rows stamped with midnight
// ---------------------------------------------------------------------------

#[test]
fn daily_rows_with_a_midnight_time_are_not_decided() {
    for text in [
        "Symbol,Timestamp,Open,High,Low,Close,Volume\nAAA,2026-10-01 00:00:00,10,12,9,11,1000\nAAA,2026-10-02 00:00:00,11,13,10,12,1100\nBBB,2026-10-01 00:00:00,20,22,19,21,2000\n",
        "Symbol,Date,Time,Open,High,Low,Close,Volume\nAAA,2026-10-01,00:00:00,10,12,9,11,1000\nAAA,2026-10-02,00:00:00,11,13,10,12,1100\nBBB,2026-10-01,00:00:00,20,22,19,21,2000\n",
        // One row alone cannot be told from a daily row either.
        "Symbol,Timestamp,Open,High,Low,Close,Volume\nAAA,2026-10-01T00:00:00,10,12,9,11,1000\n",
    ] {
        let inspection = inspect(text);
        assert_kind(&inspection, None, "daily rows with a midnight time");
        let said = readers(&inspection);
        assert!(
            said[0].1.ends_with(
                "holds a date and the time 00:00:00. The daily import reads a date with no time of day."
            ),
            "{said:?}"
        );
        assert_eq!(
            said[1],
            (
                false,
                "Every row read has the time 00:00:00, one row for each symbol and date. These look like daily rows, not 1-minute bars."
            )
        );
    }
}

#[test]
fn minute_bars_that_start_at_midnight_are_minute_bars() {
    let text = "Symbol,Timestamp,Open,High,Low,Close,Volume\nBTCUSD,2026-10-01 00:00:00,10,12,9,11,1\nBTCUSD,2026-10-01 00:01:00,11,13,10,12,1\n";
    assert_kind(&inspect(text), Some(BARS), BARS_REASON);

    // Two rows of one symbol on one date are not daily rows, whatever the time.
    let repeated = "Symbol,Timestamp,Open,High,Low,Close,Volume\nBTCUSD,2026-10-01 00:00:00,10,12,9,11,1\nBTCUSD,2026-10-01 00:00:00,11,13,10,12,1\n";
    assert_kind(&inspect(repeated), Some(BARS), BARS_REASON);
}

// ---------------------------------------------------------------------------
// Intraday files
// ---------------------------------------------------------------------------

#[test]
fn a_time_column_before_the_date_column_does_not_make_an_intraday_file_daily() {
    // The daily reader alone would take the date column and store one row a
    // day from this file.
    let text = "Ticker,Time,Date,Open,High,Low,Close,Volume\nAAA,09:15:00,2026-10-01,10,12,9,11,1000\nAAA,09:16:00,2026-10-01,11,13,10,12,1100\n";
    let inspection = inspect(text);
    assert_kind(&inspection, Some(BARS), BARS_REASON);
    assert_eq!(
        readers(&inspection)[0],
        (
            false,
            "The file has a time of day in the column \"Time\". A daily file has a date with no time of day."
        )
    );

    // With a close column only the daily reader knows, no reader fits.
    let last = text.replace("Close", "Last");
    let inspection = inspect(&last);
    assert_kind(&inspection, None, NO_READER);
    assert_eq!(
        readers(&inspection)[1],
        (
            false,
            "The file cannot be read as 1-minute bars. It needs a close column."
        )
    );
}

#[test]
fn ticks_are_told_with_a_date_and_a_time_column_and_with_a_t_in_the_timestamp() {
    let two_columns = "symbol,date,time,price,quantity\nAAA,2026-10-01,09:15:00.250000,10.5,3\n";
    let inspection = inspect(two_columns);
    assert_kind(&inspection, Some(ImportFileKind::Ticks), TICKS_REASON);
    assert_eq!(
        columns(&inspection),
        [
            ("symbol", "symbol"),
            ("price", "price"),
            ("size", "quantity"),
            ("date", "date"),
            ("time of day", "time"),
        ]
    );

    let with_t = "price,size,timestamp\n10.5,3,2026-10-01T09:15:00\n";
    assert_kind(&inspect(with_t), Some(ImportFileKind::Ticks), TICKS_REASON);
}

#[test]
fn a_file_that_fits_ticks_and_minute_bars_is_not_decided() {
    let text = "symbol,timestamp,price,size,open,high,low,close\nAAA,2026-10-01 09:15:00,11,3,10,12,9,11\n";
    let inspection = inspect(text);
    assert_kind(
        &inspection,
        None,
        "the file can be read as 1-minute bars and as ticks",
    );
    assert_eq!(inspection.rows_read, 1);
    let said = readers(&inspection);
    assert_eq!((said[1].0, said[2].0), (true, true));
}

#[test]
fn an_intraday_row_whose_time_cannot_be_read_leaves_the_file_not_decided() {
    let dates_only = "symbol,price,size,timestamp\nAAA,10.5,3,2026-10-01\n";
    let inspection = inspect(dates_only);
    assert_kind(&inspection, None, NO_READER);
    assert_eq!(
        readers(&inspection)[2],
        (
            false,
            "Line 2: the time \"2026-10-01\" is a date with no time of day."
        )
    );

    let broken = "symbol,price,size,timestamp\nAAA,10.5,3,2026-10-01 09:15:00\nAAA,10.5,3,soon\n";
    let inspection = inspect(broken);
    assert_kind(&inspection, None, NO_READER);
    assert_eq!(
        readers(&inspection)[2],
        (
            false,
            "Line 3: The time \"soon \" cannot be read. Expected YYYY-MM-DD HH:MM:SS with up to six decimals."
        )
    );

    let both = "symbol,price,size,timestamp,date\nAAA,10.5,3,2026-10-01 09:15:00,2026-10-01\n";
    assert_eq!(
        readers(&inspect(both))[2],
        (
            false,
            "The file has a timestamp column and also a date or time column. Keep one of the two."
        )
    );
}

// ---------------------------------------------------------------------------
// Files with nothing to read
// ---------------------------------------------------------------------------

#[test]
fn a_file_with_no_data_rows_is_not_decided() {
    for text in ["", "\n\n", "Symbol,Date,Open,High,Low,Close,Volume\n"] {
        let inspection = inspect(text);
        assert_kind(&inspection, None, "the file has no data rows");
        assert_eq!(inspection.rows_read, 0);
        assert_eq!(
            readers(&inspection)[0],
            (false, "The file has no data rows.")
        );
    }
    let header_only = inspect("product_symbol,price,size,timestamp\n");
    assert_eq!(
        readers(&header_only)[2],
        (false, "The file has no data rows.")
    );
}

#[test]
fn a_file_that_is_not_text_is_not_decided() {
    let mut bytes = b"Symbol,Date,Open,High,Low,Close,Volume\n".to_vec();
    bytes.extend([0xff, 0xfe, 0x00, 0x9f, b'\n']);
    let inspection = inspect_bytes(&bytes);
    assert_kind(&inspection, None, NO_READER);
    let said = readers(&inspection);
    assert!(
        said[0].1.starts_with("The file is not plain text: "),
        "{said:?}"
    );
}

#[test]
fn a_file_that_cannot_be_opened_is_an_entry_with_an_error() {
    let folder = tempdir().unwrap();
    let missing = folder.path().join("missing.csv");
    let inspection = inspect_import_file(missing.to_str().unwrap());
    assert_eq!(inspection.kind, None);
    assert_eq!(inspection.reason, "the file cannot be read");
    assert_eq!(inspection.file_size_bytes, None);
    assert!(inspection.readers.is_empty() && inspection.columns.is_empty());
    let error = inspection.error.unwrap();
    assert!(error.starts_with("Cannot open the file: "), "{error}");

    let unnamed = inspect_import_file("  ");
    assert_eq!(unnamed.error.as_deref(), Some("No file was named."));
}

// ---------------------------------------------------------------------------
// Only the start of a file is read
// ---------------------------------------------------------------------------

#[test]
fn a_long_file_is_told_from_its_start() {
    let mut text = String::from("product_symbol,price,size,timestamp,buyer_role\n");
    let mut second = 0;
    while text.len() <= IMPORT_INSPECT_HEAD_BYTES * 2 {
        text.push_str(&format!(
            "BTCUSD,83576.5,10.0,2026-10-01 {:02}:{:02}:{:02}.225703,maker\n",
            second / 3600,
            second / 60 % 60,
            second % 60
        ));
        second += 1;
    }
    // The last line of the file is one the readers would refuse.
    text.push_str("not,a,row\n");
    let inspection = inspect(&text);
    assert_kind(&inspection, Some(ImportFileKind::Ticks), TICKS_REASON);
    assert_eq!(inspection.rows_read, IMPORT_INSPECT_ROWS as u32);
    assert_eq!(inspection.file_size_bytes, Some(text.len() as u64));
}

#[test]
fn a_row_cut_off_at_the_read_limit_is_not_read() {
    // One long row follows the header row and ends after the limit: the part
    // of it that was read is left out, so the file has no row to judge.
    let mut text =
        String::from("Symbol,Date,Open,High,Low,Close,Volume\nAAA,2026-10-01,10,12,9,11,");
    text.push_str(&"1".repeat(IMPORT_INSPECT_HEAD_BYTES));
    text.push('\n');
    let inspection = inspect(&text);
    assert_kind(&inspection, None, "the file has no data rows");

    let one_line = "x".repeat(IMPORT_INSPECT_HEAD_BYTES + 10);
    let inspection = inspect(&one_line);
    assert_eq!(inspection.reason, "the file cannot be read");
    assert_eq!(
        inspection.error.as_deref(),
        Some("The first line of the file is longer than 256 KB.")
    );
    assert_eq!(inspection.file_size_bytes, Some(one_line.len() as u64));
}

// ---------------------------------------------------------------------------
// Nothing is written
// ---------------------------------------------------------------------------

fn folder_listing(folder: &Path) -> Vec<(String, Vec<u8>)> {
    let mut entries: Vec<(String, Vec<u8>)> = fs::read_dir(folder)
        .unwrap()
        .map(|entry| {
            let entry = entry.unwrap();
            (
                entry.file_name().to_string_lossy().into_owned(),
                fs::read(entry.path()).unwrap(),
            )
        })
        .collect();
    entries.sort();
    entries
}

fn set_read_only(path: &Path, read_only: bool) {
    let mut permissions = fs::metadata(path).unwrap().permissions();
    permissions.set_readonly(read_only);
    fs::set_permissions(path, permissions).unwrap();
}

#[test]
fn inspecting_files_writes_nothing_and_reads_files_that_cannot_be_written() {
    let folder = tempdir().unwrap();
    let daily = daily_file(
        "Symbol,Date,Open,High,Low,Close,Volume",
        ["2026-10-01", "2026-10-02", "2026-10-01"],
    );
    let mut paths = Vec::new();
    for (name, text) in [
        ("ticks.csv", TICKS),
        ("bars.csv", MINUTE_BARS),
        ("daily.csv", daily.as_str()),
        ("other.txt", "nothing to read here\n"),
    ] {
        let path = folder.path().join(name);
        fs::write(&path, text).unwrap();
        set_read_only(&path, true);
        paths.push(path.to_string_lossy().into_owned());
    }
    paths.push(
        folder
            .path()
            .join("missing.csv")
            .to_string_lossy()
            .into_owned(),
    );
    let before = folder_listing(folder.path());

    let result = inspect_import_files(&ImportInspectInput {
        version: IMPORT_INSPECT_VERSION,
        file_paths: paths.clone(),
    })
    .unwrap();

    assert_eq!(folder_listing(folder.path()), before);
    assert_eq!(result.version, IMPORT_INSPECT_VERSION);
    assert_eq!(result.row_limit, 64);
    assert_eq!(
        result
            .files
            .iter()
            .map(|file| (file.file_path.clone(), file.kind))
            .collect::<Vec<_>>(),
        paths
            .into_iter()
            .zip([
                Some(ImportFileKind::Ticks),
                Some(BARS),
                Some(DAILY),
                None,
                None
            ])
            .collect::<Vec<_>>()
    );
    assert_eq!(result.files[3].reason, NO_READER);
    assert!(result.files[4].error.is_some());

    // Let the folder be removed on every system.
    for (name, _) in before {
        set_read_only(&folder.path().join(name), false);
    }
}

// ---------------------------------------------------------------------------
// The command's input and result
// ---------------------------------------------------------------------------

#[test]
fn another_version_is_refused() {
    let error = inspect_import_files(&ImportInspectInput {
        version: IMPORT_INSPECT_VERSION + 1,
        file_paths: Vec::new(),
    })
    .unwrap_err();
    assert_eq!(
        error,
        "Unsupported import inspection version 2; this build reads version 1."
    );
}

#[test]
fn the_input_and_the_result_use_the_bridge_names() {
    let input: ImportInspectInput =
        serde_json::from_str(r#"{"version":1,"filePaths":["a.csv"]}"#).unwrap();
    assert_eq!(input.file_paths, ["a.csv"]);

    let folder = tempdir().unwrap();
    let path = folder.path().join("ticks.csv");
    fs::write(&path, "price,size,timestamp\n10.5,3,2026-10-01 09:15:00\n").unwrap();
    let result = inspect_import_files(&ImportInspectInput {
        version: IMPORT_INSPECT_VERSION,
        file_paths: vec![path.to_string_lossy().into_owned()],
    })
    .unwrap();
    let json = serde_json::to_value(&result).unwrap();
    assert_eq!(json["rowLimit"], 64);
    let file = &json["files"][0];
    assert_eq!(file["filePath"], path.to_string_lossy().as_ref());
    assert_eq!(file["fileSizeBytes"], 48);
    assert_eq!(file["kind"], "ticks");
    assert_eq!(file["reason"], TICKS_REASON);
    assert_eq!(file["rowsRead"], 1);
    assert_eq!(file["error"], serde_json::Value::Null);
    assert_eq!(
        file["columns"][0],
        serde_json::json!({"field": "price", "header": "price"})
    );
    assert_eq!(
        file["readers"]
            .as_array()
            .unwrap()
            .iter()
            .map(|reader| (reader["kind"].as_str().unwrap(), reader["fits"] == true))
            .collect::<Vec<_>>(),
        [("dailyBars", false), ("minuteBars", false), ("ticks", true)]
    );
}

// ---------------------------------------------------------------------------
// Which daily fields a header row names
// ---------------------------------------------------------------------------

fn not_named(headers: &[&str]) -> Vec<&'static str> {
    let headers: Vec<String> = headers.iter().map(|header| header.to_string()).collect();
    daily_fields_not_named(&headers)
}

#[test]
fn a_named_daily_field_is_told_from_one_read_from_its_fixed_column() {
    const ALL: [&str; 6] = ["symbol", "date", "open", "high", "low", "close"];
    // Every field named on the column it would be read from anyway.
    assert!(not_named(&["Symbol", "Date", "Open", "High", "Low", "Close"]).is_empty());
    // Every field named somewhere else.
    assert!(not_named(&["Close", "Low", "High", "Open", "Date", "Symbol"]).is_empty());
    assert!(not_named(&["x", "Scrip", "TradDt", "OpenPrice", "h", "l", "LTP"]).is_empty());
    // No field named.
    assert_eq!(
        not_named(&["alpha", "beta", "gamma", "delta", "epsilon", "zeta", "eta"]),
        ALL
    );
    assert_eq!(not_named(&[]), ALL);
    // One field left out, the others on or off their fixed columns.
    assert_eq!(
        not_named(&["Date", "Open", "High", "Low", "Close"]),
        ["symbol"]
    );
    assert_eq!(
        not_named(&["Symbol", "x", "Open", "High", "Low", "Close"]),
        ["date"]
    );
    assert_eq!(
        not_named(&["Symbol", "Date", "Open", "High", "Low"]),
        ["close"]
    );
    // A field named twice is named.
    assert!(not_named(&["Symbol", "Date", "Open", "High", "Low", "Close", "Date"]).is_empty());
}
