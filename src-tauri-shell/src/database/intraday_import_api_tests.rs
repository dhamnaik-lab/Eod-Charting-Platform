// Tests of the desktop contract of the intraday CSV import (IEOD-01, import
// dialog). The stores themselves are tested with the two imports; here the
// tests are about what the dialog sends and what it is shown.

use super::*;
use crate::database::price_store_operation_lock::test_price_store_scope;
use serde_json::{json, Value};
use std::collections::BTreeSet;
use std::fs;

const TICKS: &str = include_str!("fixtures/intraday_ticks_btcusd_cut.csv");
const BARS: &str = include_str!("fixtures/intraday_bars_banknifty_cut.csv");
// 1 October 2026 00:00:00 UTC in microseconds.
const OCT_1: i64 = 1_790_812_800_000_000;
// 30 September 2024 15:25:00 at +05:30, in UTC microseconds.
const BANKNIFTY_FIRST: i64 = 1_727_690_100_000_000;

const FIVE_MINUTE_BARS: &str = "ticker,timestamp,open,high,low,close\n\
     ABC,2026-10-01 00:00:00,1,1,1,1\n\
     ABC,2026-10-01 00:05:00,1,1,1,1\n\
     ABC,2026-10-01 00:20:00,1,1,1,1\n";

struct TestDatabase {
    // The connection closes before the folder is removed.
    connection: Connection,
    folder: tempfile::TempDir,
    sources: tempfile::TempDir,
}

fn database() -> TestDatabase {
    let folder = tempfile::tempdir().unwrap();
    let connection = Connection::open(folder.path().join("market-data.sqlite3")).unwrap();
    connection
        .execute_batch(
            "CREATE TABLE settings (
               key TEXT PRIMARY KEY,
               value TEXT NOT NULL,
               updated_at TEXT NOT NULL DEFAULT (datetime('now'))
             );",
        )
        .unwrap();
    TestDatabase {
        connection,
        folder,
        sources: tempfile::tempdir().unwrap(),
    }
}

impl TestDatabase {
    fn source(&self, name: &str, text: &str) -> String {
        let path = self.sources.path().join(name);
        fs::write(&path, text).unwrap();
        path.to_string_lossy().into_owned()
    }

    /// Every file under the intraday folder, by its path from that folder.
    fn stored_files(&self) -> BTreeSet<String> {
        fn walk(directory: &Path, prefix: &str, files: &mut BTreeSet<String>) {
            for entry in fs::read_dir(directory).unwrap() {
                let entry = entry.unwrap();
                let name = format!("{prefix}{}", entry.file_name().to_string_lossy());
                if entry.file_type().unwrap().is_dir() {
                    walk(&entry.path(), &format!("{name}/"), files);
                } else {
                    files.insert(name);
                }
            }
        }
        let mut files = BTreeSet::new();
        let intraday = self.folder.path().join("intraday");
        if intraday.exists() {
            walk(&intraday, "", &mut files);
        }
        files
    }

    fn preview(&self, input: Value) -> Result<IntradayCsvPreviewResult, String> {
        let input: IntradayCsvPreviewInput = serde_json::from_value(input).unwrap();
        preview_intraday_csv(&self.connection, &input)
    }

    fn import(&self, input: Value) -> Result<IntradayCsvImportResult, String> {
        self.import_watched(input, &AtomicBool::new(false), &mut |_| {})
    }

    fn import_watched(
        &self,
        input: Value,
        cancel: &AtomicBool,
        progress: &mut dyn FnMut(&IntradayCsvImportProgress),
    ) -> Result<IntradayCsvImportResult, String> {
        let input: IntradayCsvImportInput = serde_json::from_value(input).unwrap();
        run_intraday_csv_import(
            self.folder.path(),
            &self.connection,
            &input,
            cancel,
            progress,
        )
    }
}

fn headers(text: &str) -> Vec<String> {
    text.split(',').map(str::to_string).collect()
}

fn preview_input(path: &str, kind: &str, offset: i16, size_decimals: u32) -> Value {
    json!({
        "version": 1,
        "kind": kind,
        "filePath": path,
        "fileUtcOffsetMinutes": offset,
        "sizeDecimals": size_decimals,
    })
}

fn tick_input(path: &str, exchange: &str) -> Value {
    json!({
        "version": 1,
        "kind": "ticks",
        "filePath": path,
        "exchange": exchange,
        "fileUtcOffsetMinutes": 0,
        "sizeDecimals": 1,
    })
}

fn bar_input(path: &str, exchange: &str, offset: i16) -> Value {
    json!({
        "version": 1,
        "kind": "bars",
        "filePath": path,
        "exchange": exchange,
        "fileUtcOffsetMinutes": offset,
        "sizeDecimals": 0,
        "sameTime": "replace",
    })
}

#[test]
fn the_kind_of_a_file_is_told_from_its_header_row() {
    assert_eq!(
        detect_intraday_csv_kind(&headers("product_symbol,price,size,timestamp,buyer_role")),
        Ok(IntradayCsvKind::Ticks)
    );
    assert_eq!(
        detect_intraday_csv_kind(&headers(
            "Ticker,Date,Time,Open,High,Low,Close,Volume,OpenInterest"
        )),
        Ok(IntradayCsvKind::Bars)
    );
    // No symbol column: the kind is still known, the symbol is typed.
    assert_eq!(
        detect_intraday_csv_kind(&headers("price,quantity,date,time")),
        Ok(IntradayCsvKind::Ticks)
    );
    assert_eq!(
        detect_intraday_csv_kind(&headers("timestamp,open,high,low,close")),
        Ok(IntradayCsvKind::Bars)
    );
    assert_eq!(
        detect_intraday_csv_kind(&headers("timestamp,price,volume,open,high,low,close")),
        Err(
            "The file can be read as ticks and as 1-minute bars. Choose the data type.".to_string()
        )
    );
    let neither = detect_intraday_csv_kind(&headers("when,what")).unwrap_err();
    assert!(
        neither.starts_with("The file is neither ticks nor 1-minute bars. As ticks: "),
        "{neither}"
    );
    assert!(neither.contains("a price column"), "{neither}");
    assert!(neither.contains("As 1-minute bars: "), "{neither}");
    assert!(neither.contains("an open column"), "{neither}");
}

#[test]
fn scaled_numbers_are_written_as_exact_decimal_text() {
    assert_eq!(format_scaled(false, 0, 8), "0");
    assert_eq!(format_scaled(true, 0, 8), "0");
    assert_eq!(format_scaled(false, 8_357_650_000_000, 8), "83576.5");
    assert_eq!(format_scaled(false, 1, 8), "0.00000001");
    assert_eq!(format_scaled(true, 150_000_000, 8), "-1.5");
    assert_eq!(format_scaled(false, 42, 0), "42");
    assert_eq!(format_scaled(false, 100, 1), "10");
    assert_eq!(format_scaled(false, 1_005, 3), "1.005");
    // Larger than a number of the renderer holds exactly.
    assert_eq!(format_scaled(false, u64::MAX, 9), "18446744073.709551615");
    assert_eq!(format_scaled(false, u64::MAX, 0), "18446744073709551615");
}

#[test]
fn a_tick_preview_shows_the_first_rows_as_they_will_be_stored() {
    let database = database();
    let path = database.source("ticks.csv", TICKS);
    let preview = database
        .preview(preview_input(&path, "auto", 0, 1))
        .unwrap();
    assert_eq!(preview.version, 1);
    assert_eq!(preview.kind, IntradayCsvKind::Ticks);
    assert_eq!(preview.file_size_bytes, TICKS.len() as u64);
    assert_eq!(
        preview.columns,
        [
            ("symbol", "product_symbol"),
            ("price", "price"),
            ("size", "size"),
            ("time", "timestamp"),
            ("side", "buyer_role"),
        ]
        .map(|(field, header)| IntradayCsvColumn {
            field: field.to_string(),
            header: header.to_string(),
        })
    );
    assert_eq!(preview.value_fields, ["price", "size", "side"]);
    assert_eq!(preview.row_limit, 100);
    assert_eq!(preview.rows.len(), 85);
    assert_eq!(preview.rows_readable + preview.rows_rejected, 85);
    assert_eq!(preview.size_decimals, 1);
    // Every size of the fixture ends in `.0`: no decimal of a size is needed.
    assert_eq!(preview.size_decimals_seen, Some(0));
    assert_eq!(preview.file_time_zone, "+00:00");
    assert_eq!(preview.market_time_zone, None);
    // BTCUSD,83576.5,10.0,2026-10-01 00:00:00.225703,maker
    assert_eq!(
        preview.rows[0],
        IntradayCsvPreviewRow {
            line: 2,
            error: None,
            symbol: Some("BTCUSD".to_string()),
            time_us: Some(OCT_1 + 225_703),
            // The buyer was the maker, so the taker sold.
            values: vec!["83576.5".to_string(), "10".to_string(), "sell".to_string()],
        }
    );
    // Nothing was written.
    assert!(database.stored_files().is_empty());
    assert!(!database.folder.path().join("intraday").exists());
}

#[test]
fn a_file_time_zone_moves_the_stored_time_and_not_the_text_of_the_values() {
    let database = database();
    let path = database.source("ticks.csv", TICKS);
    let preview = database
        .preview(preview_input(&path, "ticks", 330, 1))
        .unwrap();
    assert_eq!(preview.file_time_zone, "+05:30");
    assert_eq!(
        preview.rows[0].time_us,
        Some(OCT_1 + 225_703 - 330 * 60 * 1_000_000)
    );
    assert_eq!(preview.rows[0].values[0], "83576.5");
}

#[test]
fn a_bar_preview_shows_the_first_rows_as_they_will_be_stored() {
    let database = database();
    let path = database.source("bars.csv", BARS);
    let preview = database
        .preview(preview_input(&path, "auto", 330, 0))
        .unwrap();
    assert_eq!(preview.kind, IntradayCsvKind::Bars);
    assert_eq!(
        preview.value_fields,
        ["open", "high", "low", "close", "volume", "openInterest"]
    );
    assert_eq!(preview.rows.len(), 19);
    assert_eq!(preview.rows_rejected, 0);
    assert_eq!(preview.rows_readable, 19);
    assert_eq!(preview.size_decimals_seen, None);
    assert_eq!(preview.file_time_zone, "+05:30");
    // BANKNIFTY,2024-09-30,15:25:00,52982.90,52990.60,52969.20,52969.20,0,0
    assert_eq!(
        preview.rows[0],
        IntradayCsvPreviewRow {
            line: 2,
            error: None,
            symbol: Some("BANKNIFTY".to_string()),
            time_us: Some(BANKNIFTY_FIRST),
            values: ["52982.9", "52990.6", "52969.2", "52969.2", "0", "0"]
                .map(str::to_string)
                .to_vec(),
        }
    );
    assert!(database.stored_files().is_empty());
}

#[test]
fn a_preview_marks_the_rows_that_would_be_rejected() {
    let database = database();
    let path = database.source(
        "mixed.csv",
        "price,size,timestamp\n\
         10.5,2,2026-10-01 00:00:00\n\
         abc,2,2026-10-01 00:00:01\n\
         11,3.25,2026-10-01 00:00:02\n",
    );
    // No symbol column and no symbol name: the file cannot be read yet.
    let refused = database
        .preview(preview_input(&path, "auto", 0, 2))
        .unwrap_err();
    assert!(refused.contains("or a symbol name"), "{refused}");

    let mut input = preview_input(&path, "auto", 0, 2);
    input["symbol"] = json!("abc");
    let preview = database.preview(input).unwrap();
    assert_eq!(preview.kind, IntradayCsvKind::Ticks);
    assert_eq!(preview.rows_readable, 2);
    assert_eq!(preview.rows_rejected, 1);
    assert_eq!(preview.size_decimals_seen, Some(2));
    assert_eq!(preview.rows[0].symbol.as_deref(), Some("ABC"));
    assert_eq!(preview.rows[0].values, ["10.5", "2", ""]);
    assert_eq!(preview.rows[1].line, 3);
    assert!(preview.rows[1].error.is_some());
    assert_eq!(preview.rows[1].symbol, None);
    assert_eq!(preview.rows[1].time_us, None);
    assert!(preview.rows[1].values.is_empty());
    assert_eq!(preview.rows[2].values, ["11", "3.25", ""]);
}

#[test]
fn a_preview_reads_at_most_its_row_limit() {
    let database = database();
    let mut text = String::from("symbol,price,size,timestamp\n");
    for second in 0..150 {
        text.push_str(&format!(
            "ABC,1,1,2026-10-01 00:{:02}:{:02}\n",
            second / 60,
            second % 60
        ));
    }
    let path = database.source("long.csv", &text);
    let preview = database
        .preview(preview_input(&path, "auto", 0, 0))
        .unwrap();
    assert_eq!(preview.rows.len(), 100);
    assert_eq!(preview.rows.last().unwrap().line, 101);
}

#[test]
fn a_preview_refuses_what_it_cannot_read() {
    let database = database();
    let path = database.source("ticks.csv", TICKS);
    assert_eq!(
        database.preview(preview_input(&path, "auto", 0, 0).tap_version(2)),
        Err("Unsupported intraday import version 2; this build reads version 1.".to_string())
    );
    assert_eq!(
        database.preview(preview_input("  ", "auto", 0, 0)),
        Err("Choose a CSV file first.".to_string())
    );
    // A time zone that is not in steps of 15 minutes.
    let zone = database
        .preview(preview_input(&path, "auto", 20, 0))
        .unwrap_err();
    assert!(
        zone.starts_with("The file's time zone is not valid."),
        "{zone}"
    );
    let decimals = database.preview(preview_input(&path, "auto", 0, 10));
    assert!(decimals.is_err());
    // Ticks read as bars: the column rules of the bar import answer.
    let as_bars = database
        .preview(preview_input(&path, "bars", 0, 0))
        .unwrap_err();
    assert!(
        as_bars.starts_with("The file cannot be read as 1-minute bars."),
        "{as_bars}"
    );
    let missing = database
        .preview(preview_input(
            &database.sources.path().join("none.csv").to_string_lossy(),
            "auto",
            0,
            0,
        ))
        .unwrap_err();
    assert!(missing.starts_with("Cannot open the file "), "{missing}");
}

trait TapVersion {
    fn tap_version(self, version: u16) -> Self;
}

impl TapVersion for Value {
    fn tap_version(mut self, version: u16) -> Self {
        self["version"] = json!(version);
        self
    }
}

#[test]
fn a_database_without_a_settings_table_has_no_market_time_zone() {
    let folder = tempfile::tempdir().unwrap();
    let connection = Connection::open(folder.path().join("empty.sqlite3")).unwrap();
    assert_eq!(read_market_time_zone(&connection), Ok(None));
}

#[test]
fn requests_refuse_fields_and_values_they_do_not_know() {
    let good = preview_input("a.csv", "auto", 0, 0);
    assert!(serde_json::from_value::<IntradayCsvPreviewInput>(good.clone()).is_ok());
    let mut extra = good.clone();
    extra["exchange"] = json!("XCH");
    assert!(serde_json::from_value::<IntradayCsvPreviewInput>(extra).is_err());
    let mut kind = good.clone();
    kind["kind"] = json!("daily");
    assert!(serde_json::from_value::<IntradayCsvPreviewInput>(kind).is_err());
    let mut offset = good;
    offset["fileUtcOffsetMinutes"] = json!(330.5);
    assert!(serde_json::from_value::<IntradayCsvPreviewInput>(offset).is_err());

    let good = bar_input("a.csv", "XCH", 0);
    assert!(serde_json::from_value::<IntradayCsvImportInput>(good.clone()).is_ok());
    // An import is never told to work the kind out.
    let mut auto = good.clone();
    auto["kind"] = json!("auto");
    assert!(serde_json::from_value::<IntradayCsvImportInput>(auto).is_err());
    let mut policy = good.clone();
    policy["sameTime"] = json!("merge");
    assert!(serde_json::from_value::<IntradayCsvImportInput>(policy).is_err());
    let mut extra = good;
    extra["overwrite"] = json!(true);
    assert!(serde_json::from_value::<IntradayCsvImportInput>(extra).is_err());
}

#[test]
fn a_tick_import_reports_what_the_tick_import_did() {
    let _scope = test_price_store_scope();
    let database = database();
    let path = database.source("ticks.csv", TICKS);
    let mut phases = Vec::new();
    let result = database
        .import_watched(
            tick_input(&path, "crypto"),
            &AtomicBool::new(false),
            &mut |update| {
                assert_eq!(update.kind, IntradayCsvKind::Ticks);
                if phases.last() != Some(&update.phase) {
                    phases.push(update.phase);
                }
            },
        )
        .unwrap();
    assert_eq!(
        phases,
        [
            IntradayCsvImportPhase::Reading,
            IntradayCsvImportPhase::Preparing,
            IntradayCsvImportPhase::Publishing,
            IntradayCsvImportPhase::BuildingBars,
        ]
    );
    assert_eq!(result.version, 1);
    assert_eq!(result.status, IntradayCsvImportStatus::Imported);
    assert_eq!(result.message, None);
    let report = result.report.unwrap();
    assert_eq!(report.kind, IntradayCsvKind::Ticks);
    assert_eq!(report.exchange, "CRYPTO");
    assert_eq!(report.rows_read, 85);
    assert_eq!(report.rows_stored, 85);
    assert_eq!(report.rows_duplicate, 0);
    assert_eq!(report.rows_rejected, 0);
    assert_eq!(report.rows_replaced, None);
    assert_eq!(report.rows_skipped, None);
    assert_eq!(report.rows_covered_by_ticks, None);
    assert_eq!(report.rows_repeated_in_file, None);
    assert_eq!(report.rejected_list_limit, 200);
    assert_eq!(report.first_time_us, Some(OCT_1 + 225_703));
    assert_eq!(report.partitions_written, 5);
    assert_eq!(report.market_time_zone_set.as_deref(), Some("+00:00"));
    assert_eq!(report.symbols.len(), 1);
    assert_eq!(report.symbols[0].symbol, "BTCUSD");
    assert_eq!(report.symbols[0].rows_stored, 85);
    assert_eq!(report.symbols[0].rows_replaced, None);
    // The 143449.0 bad tick of the fixture is left out of the bars.
    assert_eq!(report.bars.trades_left_out, 1);
    assert!(report.bars.bars_built > 0);
    assert!(report.bars.daily_files_built > 0);
    let files = database.stored_files();
    assert!(
        files.contains("ticks/CRYPTO/BTCUSD/2026/20261001.tkt"),
        "{files:?}"
    );

    // The preview now shows the market time zone the import set.
    let preview = database
        .preview(preview_input(&path, "auto", 0, 1))
        .unwrap();
    assert_eq!(preview.market_time_zone.as_deref(), Some("+00:00"));

    // The same file again stores nothing new.
    let again = database.import(tick_input(&path, "CRYPTO")).unwrap();
    let again = again.report.unwrap();
    assert_eq!(again.rows_stored, 0);
    assert_eq!(again.rows_duplicate, 85);
    assert_eq!(again.market_time_zone_set, None);
    assert_eq!(database.stored_files(), files);
}

#[test]
fn a_bar_import_reports_what_the_bar_import_did() {
    let _scope = test_price_store_scope();
    let database = database();
    let path = database.source("bars.csv", BARS);
    let mut kinds = BTreeSet::new();
    let result = database
        .import_watched(
            bar_input(&path, "nse", 330),
            &AtomicBool::new(false),
            &mut |update| {
                kinds.insert(format!("{:?}", update.kind));
            },
        )
        .unwrap();
    assert_eq!(kinds.into_iter().collect::<Vec<_>>(), ["Bars"]);
    assert_eq!(result.status, IntradayCsvImportStatus::Imported);
    let report = result.report.unwrap();
    assert_eq!(report.kind, IntradayCsvKind::Bars);
    assert_eq!(report.exchange, "NSE");
    assert_eq!(report.rows_read, 19);
    assert_eq!(report.rows_stored, 19);
    assert_eq!(report.rows_replaced, Some(0));
    assert_eq!(report.rows_skipped, Some(0));
    assert_eq!(report.rows_covered_by_ticks, Some(0));
    assert_eq!(report.rows_repeated_in_file, Some(0));
    assert_eq!(report.first_time_us, Some(BANKNIFTY_FIRST));
    assert_eq!(report.market_time_zone_set.as_deref(), Some("+05:30"));
    assert_eq!(report.symbols[0].symbol, "BANKNIFTY");
    assert_eq!(report.symbols[0].rows_replaced, Some(0));
    assert!(report.partitions_written > 0);
    let files = database.stored_files();
    assert!(
        files
            .iter()
            .any(|name| name.starts_with("bars_1m/NSE/BANKNIFTY/")),
        "{files:?}"
    );
}

#[test]
fn a_file_of_another_bar_size_asks_for_a_confirmation_and_stores_nothing() {
    let _scope = test_price_store_scope();
    let database = database();
    let path = database.source("five.csv", FIVE_MINUTE_BARS);
    let result = database.import(bar_input(&path, "XCH", 0)).unwrap();
    assert_eq!(
        result.status,
        IntradayCsvImportStatus::NeedsSparseMinutesConfirmation
    );
    assert_eq!(result.report, None);
    assert_eq!(
        result.message.as_deref(),
        Some("No two bars of a symbol in the file are one minute apart: every gap between them is a multiple of 5 minutes, so the file looks like 5-minute bars. This import takes 1-minute bars only. Nothing was imported.")
    );
    assert!(database.stored_files().is_empty());

    // Told that it is 1-minute data with gaps, the same file is imported.
    let mut confirmed = bar_input(&path, "XCH", 0);
    confirmed["sparseMinutesConfirmed"] = json!(true);
    let result = database.import(confirmed).unwrap();
    assert_eq!(result.status, IntradayCsvImportStatus::Imported);
    assert_eq!(result.report.unwrap().rows_stored, 3);
    assert!(!database.stored_files().is_empty());
}

#[test]
fn an_import_refuses_a_request_that_does_not_fit_its_kind() {
    let _scope = test_price_store_scope();
    let database = database();
    let ticks = database.source("ticks.csv", TICKS);
    let bars = database.source("bars.csv", BARS);

    let mut no_policy = bar_input(&bars, "NSE", 330);
    no_policy.as_object_mut().unwrap().remove("sameTime");
    assert_eq!(
        database.import(no_policy),
        Err("Choose whether a different bar for the same minute replaces the stored bar or is skipped.".to_string())
    );
    let mut policy_on_ticks = tick_input(&ticks, "CRYPTO");
    policy_on_ticks["sameTime"] = json!("skip");
    assert_eq!(
        database.import(policy_on_ticks),
        Err("sameTime and sparseMinutesConfirmed are for 1-minute bars only.".to_string())
    );
    let mut sparse_on_ticks = tick_input(&ticks, "CRYPTO");
    sparse_on_ticks["sparseMinutesConfirmed"] = json!(false);
    assert!(database.import(sparse_on_ticks).is_err());
    assert_eq!(
        database.import(tick_input(&ticks, "CRYPTO").tap_version(0)),
        Err("Unsupported intraday import version 0; this build reads version 1.".to_string())
    );
    assert_eq!(
        database.import(tick_input("", "CRYPTO")),
        Err("Choose a CSV file first.".to_string())
    );
    // The exchange name is checked by the import itself.
    assert!(database.import(tick_input(&ticks, "")).is_err());
    // Another error of the bar import stays an error.
    let as_bars = database.import(bar_input(&ticks, "CRYPTO", 0)).unwrap_err();
    assert!(
        as_bars.starts_with("The file cannot be read as 1-minute bars."),
        "{as_bars}"
    );
    assert!(database.stored_files().is_empty());
}

#[test]
fn a_cancelled_import_stores_nothing_and_says_so() {
    let _scope = test_price_store_scope();
    let database = database();
    let ticks = database.source("ticks.csv", TICKS);
    let bars = database.source("bars.csv", BARS);
    let cancel = AtomicBool::new(true);

    let result = database
        .import_watched(tick_input(&ticks, "CRYPTO"), &cancel, &mut |_| {})
        .unwrap();
    assert_eq!(result.status, IntradayCsvImportStatus::Cancelled);
    let report = result.report.unwrap();
    assert_eq!(report.rows_stored, 0);
    assert_eq!(report.market_time_zone_set, None);

    let result = database
        .import_watched(bar_input(&bars, "NSE", 330), &cancel, &mut |_| {})
        .unwrap();
    assert_eq!(result.status, IntradayCsvImportStatus::Cancelled);
    assert_eq!(result.report.unwrap().rows_stored, 0);

    assert!(database.stored_files().is_empty());
    assert_eq!(read_market_time_zone(&database.connection), Ok(None));
}

#[test]
fn the_results_use_the_field_names_the_dialog_reads() {
    let _scope = test_price_store_scope();
    let database = database();
    let path = database.source("ticks.csv", TICKS);

    let preview = serde_json::to_value(
        database
            .preview(preview_input(&path, "auto", 0, 1))
            .unwrap(),
    )
    .unwrap();
    let keys =
        |value: &Value| -> Vec<String> { value.as_object().unwrap().keys().cloned().collect() };
    assert_eq!(
        keys(&preview),
        [
            "columns",
            "fileSizeBytes",
            "fileTimeZone",
            "kind",
            "marketTimeZone",
            "rowLimit",
            "rows",
            "rowsReadable",
            "rowsRejected",
            "sizeDecimals",
            "sizeDecimalsSeen",
            "valueFields",
            "version",
        ]
    );
    assert_eq!(preview["kind"], "ticks");
    assert_eq!(preview["marketTimeZone"], Value::Null);
    assert_eq!(
        preview["rows"][0],
        json!({
            "line": 2,
            "error": null,
            "symbol": "BTCUSD",
            "timeUs": OCT_1 + 225_703,
            "values": ["83576.5", "10", "sell"],
        })
    );
    assert_eq!(
        preview["columns"][0],
        json!({"field": "symbol", "header": "product_symbol"})
    );

    let result =
        serde_json::to_value(database.import(tick_input(&path, "CRYPTO")).unwrap()).unwrap();
    assert_eq!(keys(&result), ["message", "report", "status", "version"]);
    assert_eq!(result["status"], "imported");
    assert_eq!(
        keys(&result["report"]),
        [
            "bars",
            "exchange",
            "firstTimeUs",
            "kind",
            "lastTimeUs",
            "marketTimeZoneSet",
            "partitionsUnchanged",
            "partitionsWritten",
            "rejected",
            "rejectedListLimit",
            "rowsCoveredByTicks",
            "rowsDuplicate",
            "rowsOutOfOrder",
            "rowsRead",
            "rowsRejected",
            "rowsRepeatedInFile",
            "rowsReplaced",
            "rowsSkipped",
            "rowsStored",
            "symbols",
        ]
    );
    assert_eq!(
        keys(&result["report"]["bars"]),
        [
            "barFilesChecked",
            "barFilesRebuilt",
            "barFilesRemoved",
            "barFilesWritten",
            "barsBuilt",
            "cancelled",
            "dailyFilesBuilt",
            "dailyFilesRemoved",
            "importedBarsReplacedByTicks",
            "minutesWithoutBar",
            "symbols",
            "tradesLeftOut",
        ]
    );
    assert_eq!(
        keys(&result["report"]["symbols"][0]),
        [
            "firstTimeUs",
            "lastTimeUs",
            "rowsCoveredByTicks",
            "rowsDuplicate",
            "rowsReplaced",
            "rowsSkipped",
            "rowsStored",
            "symbol",
        ]
    );

    let five = database.source("five.csv", FIVE_MINUTE_BARS);
    let refused =
        serde_json::to_value(database.import(bar_input(&five, "XCH", 0)).unwrap()).unwrap();
    assert_eq!(refused["status"], "needsSparseMinutesConfirmation");
    assert_eq!(refused["report"], Value::Null);

    let progress = serde_json::to_value(IntradayCsvImportProgress {
        kind: IntradayCsvKind::Bars,
        phase: IntradayCsvImportPhase::BuildingBars,
        rows_read: 1,
        bytes_read: 2,
        bytes_total: 3,
        partitions_done: 4,
        partitions_total: 5,
    })
    .unwrap();
    assert_eq!(
        progress,
        json!({
            "kind": "bars",
            "phase": "buildingBars",
            "rowsRead": 1,
            "bytesRead": 2,
            "bytesTotal": 3,
            "partitionsDone": 4,
            "partitionsTotal": 5,
        })
    );
    assert_eq!(
        serde_json::to_value(IntradayCsvImportStatus::Cancelled).unwrap(),
        "cancelled"
    );
}

#[test]
fn progress_is_sent_at_a_new_phase_and_otherwise_only_now_and_then() {
    let mut gate = ProgressGate::new();
    let start = Instant::now();
    let reading = IntradayCsvImportPhase::Reading;
    assert!(gate.admits(reading, start));
    assert!(!gate.admits(reading, start));
    assert!(!gate.admits(reading, start + Duration::from_millis(99)));
    assert!(gate.admits(reading, start + Duration::from_millis(100)));
    assert!(!gate.admits(reading, start + Duration::from_millis(150)));
    // A new phase is always sent.
    assert!(gate.admits(
        IntradayCsvImportPhase::Preparing,
        start + Duration::from_millis(151)
    ));
    assert!(!gate.admits(
        IntradayCsvImportPhase::Preparing,
        start + Duration::from_millis(152)
    ));
    // A clock that steps back does not stop the progress for good.
    assert!(!gate.admits(IntradayCsvImportPhase::Preparing, start));
    assert!(gate.admits(
        IntradayCsvImportPhase::Preparing,
        start + Duration::from_millis(251)
    ));
}

#[test]
fn one_import_holds_the_slot_and_cancel_reaches_it() {
    let slot = IntradayImportSlot::new();
    assert!(!slot.cancel());
    let ticket = slot.begin().unwrap();
    assert!(!ticket.cancel_flag().load(Ordering::Acquire));
    assert_eq!(
        slot.begin().map(|_| ()),
        Err("Another intraday import is running. Wait for it to finish, or cancel it.".to_string())
    );
    assert!(slot.cancel());
    assert!(ticket.cancel_flag().load(Ordering::Acquire));
    drop(ticket);
    // The slot is free again, and the next import starts not cancelled.
    assert!(!slot.cancel());
    let next = slot.begin().unwrap();
    assert!(!next.cancel_flag().load(Ordering::Acquire));
}
