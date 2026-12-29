// Tests of the spike filter setting, the rebuild of bars and the delete of a
// symbol's intraday data (`intraday_maintenance.rs`).

use super::*;
use crate::database::intraday_daily_build::DailyBarClock;
use crate::database::intraday_history::{
    read_intraday_history_with, IntradayHistoryInput, IntradayHistoryLimits, IntradayHistoryPage,
};
use crate::database::intraday_range::parse_price_step;
use crate::database::intraday_tick_csv::TickCsvOptions;
use crate::database::intraday_tick_import::{import_tick_csv, TickImportRequest};
use crate::database::price_store_operation_lock::test_price_store_scope;
use std::collections::BTreeMap;
use std::path::PathBuf;

/// The hand-made spike case of the phase I4 tests. With the 1% filter the
/// trade at 150 (00:00:40) and the lone trade at 200 (00:03:00) are left out
/// of bar prices; with the filter off every trade counts.
const ABC_TICKS: &str = "symbol,price,size,timestamp\n\
ABC,100,1,2026-10-01 00:00:05\n\
ABC,101,0.5,2026-10-01 00:00:30\n\
ABC,150,2,2026-10-01 00:00:40\n\
ABC,100.5,1,2026-10-01 00:00:50\n\
ABC,100.6,1,2026-10-01 00:02:10\n\
ABC,200,3,2026-10-01 00:03:00\n\
ABC,100.7,1,2026-10-01 00:04:00.5\n\
ABC,110,1,2026-10-01 23:59:59.999999\n\
ABC,110.5,2,2026-10-02 00:00:00\n";

const DEF_TICKS: &str = "symbol,price,size,timestamp\n\
DEF,20,1,2026-10-01 10:00:00\n\
DEF,21,1,2026-10-01 10:00:30\n";

const PRICE: i64 = 100_000_000;

struct TestDatabase {
    // The connection closes before the folder is removed.
    connection: Connection,
    folder: tempfile::TempDir,
    sources: tempfile::TempDir,
}

fn test_database() -> TestDatabase {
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
    fn root(&self) -> &Path {
        self.folder.path()
    }

    fn import(&self, name: &str, text: &str) {
        let path: PathBuf = self.sources.path().join(name);
        fs::write(&path, text).unwrap();
        let request = TickImportRequest {
            csv_path: path,
            exchange: "xch".to_string(),
            options: TickCsvOptions {
                symbol: None,
                file_utc_offset_minutes: 0,
                size_decimals: 3,
            },
        };
        import_tick_csv(
            self.root(),
            &self.connection,
            &request,
            &AtomicBool::new(false),
            &mut |_| {},
        )
        .unwrap();
    }

    /// The 1-minute bars of ABC as a chart reads them.
    fn minute_bars(&self) -> IntradayHistoryPage {
        read_intraday_history_with(
            self.root(),
            &self.connection,
            &IntradayHistoryInput {
                version: 1,
                symbol: "abc".to_string(),
                exchange: "xch".to_string(),
                time_frame: "1m".to_string(),
                from_us: 0,
                to_us: 4_000_000_000_000_000,
                limit: 4_096,
                before: None,
                renko: None,
            },
            &DailyBarClock::neutral(0),
            read_spike_filter(&self.connection).unwrap(),
            IntradayHistoryLimits::CONTRACT,
        )
        .unwrap()
    }

    fn rows_of(&self, symbol: &str) -> i64 {
        self.connection
            .query_row(
                "SELECT COUNT(*) FROM intraday_partition_state WHERE symbol = ?",
                params![symbol],
                |row| row.get(0),
            )
            .unwrap()
    }
}

fn abc_database() -> TestDatabase {
    let database = test_database();
    database.import("abc.csv", ABC_TICKS);
    database
}

const NOTHING: IntradayMaintenanceInput = IntradayMaintenanceInput { version: 1 };

fn save_filter(database: &TestDatabase, setting: &str) -> Result<IntradayBarRebuildResult, String> {
    save_intraday_spike_filter(
        database.root(),
        &database.connection,
        &SaveIntradaySpikeFilterInput {
            version: 1,
            setting: setting.to_string(),
        },
        0,
    )
}

fn names(symbol: &str) -> IntradayStoredDataInput {
    IntradayStoredDataInput {
        version: 1,
        exchange: "xch".to_string(),
        symbol: symbol.to_string(),
    }
}

fn delete(
    database: &TestDatabase,
    symbol: &str,
    typed: &str,
) -> Result<DeleteIntradayDataResult, String> {
    delete_intraday_data(
        database.root(),
        &database.connection,
        &DeleteIntradayDataInput {
            version: 1,
            exchange: "xch".to_string(),
            symbol: symbol.to_string(),
            confirm_symbol: typed.to_string(),
        },
    )
}

/// Every file under a folder with its bytes, by path relative to the folder.
fn tree(root: &Path) -> BTreeMap<String, Vec<u8>> {
    fn walk(root: &Path, folder: &Path, files: &mut BTreeMap<String, Vec<u8>>) {
        let Ok(entries) = fs::read_dir(folder) else {
            return;
        };
        for entry in entries {
            let path = entry.unwrap().path();
            if path.is_dir() {
                walk(root, &path, files);
            } else {
                let name = path
                    .strip_prefix(root)
                    .unwrap()
                    .to_string_lossy()
                    .replace('\\', "/");
                files.insert(name, fs::read(&path).unwrap());
            }
        }
    }
    let mut files = BTreeMap::new();
    walk(root, root, &mut files);
    files
}

fn intraday_files(database: &TestDatabase) -> BTreeMap<String, Vec<u8>> {
    tree(&database.root().join("intraday"))
}

#[test]
fn a_new_database_uses_one_percent_and_says_that_none_is_stored() {
    let _scope = test_price_store_scope();
    let database = abc_database();
    assert_eq!(
        get_intraday_spike_filter(&database.connection, &NOTHING),
        Ok(IntradaySpikeFilterResult {
            version: 1,
            setting: "100bp".to_string(),
            stored: false,
            default_setting: "100bp".to_string(),
            max_basis_points: 10_000,
        })
    );
    // With 1% the trade at 150 is left out of the first minute: high 101.
    let page = database.minute_bars();
    assert_eq!(page.bars[0].high, 101 * PRICE);
    assert_eq!(page.metadata.bar_months_not_current, 0);
}

#[test]
fn saving_the_spike_filter_builds_the_bars_again_and_keeps_every_tick() {
    let _scope = test_price_store_scope();
    let database = abc_database();
    let ticks_before: BTreeMap<String, Vec<u8>> = intraday_files(&database)
        .into_iter()
        .filter(|(name, _)| name.starts_with("ticks/"))
        .collect();

    // Off: every trade counts, so the first minute reaches 150 and the
    // fourth minute holds the lone trade at 200.
    let off = save_filter(&database, "off").unwrap();
    assert_eq!(off.setting, "off");
    assert_eq!(off.pending, None);
    assert_eq!(
        (off.symbols, off.bar_files_checked, off.bar_files_rebuilt),
        (1, 1, 1)
    );
    assert_eq!(off.trades_left_out, 0);
    let page = database.minute_bars();
    assert_eq!(page.bars[0].high, 150 * PRICE);
    assert_eq!(page.bars.len(), 6);
    assert_eq!(page.metadata.bar_months_not_current, 0);
    let read = get_intraday_spike_filter(&database.connection, &NOTHING).unwrap();
    assert_eq!((read.setting.as_str(), read.stored), ("off", true));

    // Back to 1%: the two trades are left out again, and the minute of the
    // lone trade has no bar.
    let one_percent = save_filter(&database, " 100bp ").unwrap();
    assert_eq!(one_percent.setting, "100bp");
    assert_eq!(one_percent.bar_files_rebuilt, 1);
    assert_eq!(one_percent.trades_left_out, 2);
    let page = database.minute_bars();
    assert_eq!(page.bars[0].high, 101 * PRICE);
    assert_eq!(page.bars.len(), 5);

    // Saving the same setting again finds every file in line.
    let again = save_filter(&database, "100bp").unwrap();
    assert_eq!((again.bar_files_checked, again.bar_files_rebuilt), (1, 0));

    // No setting ever changes a tick file.
    let ticks_after: BTreeMap<String, Vec<u8>> = intraday_files(&database)
        .into_iter()
        .filter(|(name, _)| name.starts_with("ticks/"))
        .collect();
    assert_eq!(ticks_after, ticks_before);
    assert_eq!(ticks_after.len(), 2);
}

#[test]
fn a_setting_that_cannot_be_read_is_refused_and_nothing_changes() {
    let _scope = test_price_store_scope();
    let database = abc_database();
    let before = intraday_files(&database);
    for wrong in ["", "1%", "0bp", "10001bp", "OFF", "100", "1.5bp", "-5bp"] {
        assert!(save_filter(&database, wrong).is_err(), "{wrong:?}");
    }
    assert_eq!(intraday_files(&database), before);
    let read = get_intraday_spike_filter(&database.connection, &NOTHING).unwrap();
    assert_eq!((read.setting.as_str(), read.stored), ("100bp", false));
    // Requests of another version are refused.
    let other = IntradayMaintenanceInput { version: 2 };
    let unsupported = "Unsupported intraday maintenance version.";
    assert_eq!(
        get_intraday_spike_filter(&database.connection, &other).unwrap_err(),
        unsupported
    );
    assert_eq!(
        rebuild_intraday_bars(database.root(), &database.connection, &other, 0).unwrap_err(),
        unsupported
    );
    assert!(serde_json::from_str::<SaveIntradaySpikeFilterInput>(
        r#"{"version":1,"setting":"off","extra":true}"#
    )
    .is_err());
}

#[test]
fn a_rebuild_brings_stale_bars_in_line() {
    let _scope = test_price_store_scope();
    let database = abc_database();
    // The setting changes without a rebuild, as when a save could not get
    // the price store: a chart reads the stored bars and reports the month.
    write_spike_filter(&database.connection, SpikeFilter::Off).unwrap();
    let stale = database.minute_bars();
    assert_eq!(stale.metadata.bar_months_not_current, 1);
    assert_eq!(stale.bars[0].high, 101 * PRICE);

    let rebuilt =
        rebuild_intraday_bars(database.root(), &database.connection, &NOTHING, 0).unwrap();
    assert_eq!(rebuilt.setting, "off");
    assert_eq!(
        (rebuilt.bar_files_checked, rebuilt.bar_files_rebuilt),
        (1, 1)
    );
    assert_eq!(rebuilt.pending, None);
    let current = database.minute_bars();
    assert_eq!(current.metadata.bar_months_not_current, 0);
    assert_eq!(current.bars[0].high, 150 * PRICE);

    // A second rebuild has nothing to do.
    let again = rebuild_intraday_bars(database.root(), &database.connection, &NOTHING, 0).unwrap();
    assert_eq!((again.bar_files_checked, again.bar_files_rebuilt), (1, 0));
}

#[test]
fn a_setting_is_stored_even_when_the_price_store_is_busy() {
    let _scope = test_price_store_scope();
    let database = abc_database();
    let busy = try_acquire_price_store_operation(PriceStoreOperationKind::IntradayImport).unwrap();
    let saved = save_filter(&database, "off").unwrap();
    assert_eq!(saved.setting, "off");
    assert!(
        saved
            .pending
            .as_deref()
            .is_some_and(|reason| reason.contains("Try again when it finishes")),
        "{:?}",
        saved.pending
    );
    assert_eq!(saved.bar_files_rebuilt, 0);
    // A delete is refused outright while another write runs.
    let refusal = delete(&database, "abc", "abc").unwrap_err();
    assert!(refusal.contains("Try again when it finishes"), "{refusal}");
    assert_eq!(database.rows_of("ABC"), 4);
    drop(busy);
    // The bars are stale until the rebuild that the chart offers.
    assert_eq!(database.minute_bars().metadata.bar_months_not_current, 1);
    rebuild_intraday_bars(database.root(), &database.connection, &NOTHING, 0).unwrap();
    assert_eq!(database.minute_bars().metadata.bar_months_not_current, 0);
}

#[test]
fn the_stored_data_of_a_symbol_is_counted_from_its_files() {
    let _scope = test_price_store_scope();
    let database = abc_database();
    let stored =
        read_intraday_stored_data(database.root(), &database.connection, &names(" abc ")).unwrap();
    assert_eq!(
        stored,
        IntradayStoredData {
            version: 1,
            exchange: "XCH".to_string(),
            symbol: "ABC".to_string(),
            tick_days: 2,
            first_tick_day: Some("20261001".to_string()),
            last_tick_day: Some("20261002".to_string()),
            bar_months: 1,
            first_bar_month: Some("202610".to_string()),
            last_bar_month: Some("202610".to_string()),
            has_built_daily_file: true,
            has_price_step: false,
        }
    );
    write_price_step(
        &database.connection,
        "XCH",
        "ABC",
        Some(parse_price_step("0.5").unwrap()),
    )
    .unwrap();
    assert!(
        read_intraday_stored_data(database.root(), &database.connection, &names("abc"))
            .unwrap()
            .has_price_step
    );
    // A symbol without intraday data has nothing, and that is no error.
    let nothing =
        read_intraday_stored_data(database.root(), &database.connection, &names("zzz")).unwrap();
    assert_eq!((nothing.tick_days, nothing.bar_months), (0, 0));
    assert_eq!(
        (&nothing.first_tick_day, &nothing.last_bar_month),
        (&None, &None)
    );
    assert!(!nothing.has_built_daily_file && !nothing.has_price_step);
    assert!(
        read_intraday_stored_data(database.root(), &database.connection, &names("../abc")).is_err()
    );
    assert_eq!(
        serde_json::to_string(&nothing).unwrap(),
        r#"{"version":1,"exchange":"XCH","symbol":"ZZZ","tickDays":0,"firstTickDay":null,"lastTickDay":null,"barMonths":0,"firstBarMonth":null,"lastBarMonth":null,"hasBuiltDailyFile":false,"hasPriceStep":false}"#
    );
}

#[test]
fn a_delete_needs_the_symbol_typed_again() {
    let _scope = test_price_store_scope();
    let database = abc_database();
    let before = tree(database.root());
    for typed in ["", "AB", "ABCD", "DEF", "yes"] {
        let refusal = delete(&database, "abc", typed).unwrap_err();
        assert_eq!(
            refusal,
            "Type ABC to delete its intraday data. Nothing was deleted."
        );
    }
    assert!(delete(&database, "../abc", "../abc").is_err());
    assert_eq!(
        tree(database.root()).keys().collect::<Vec<_>>(),
        before.keys().collect::<Vec<_>>()
    );
    assert_eq!(intraday_files(&database).len(), 4);
    assert!(serde_json::from_str::<DeleteIntradayDataInput>(
        r#"{"version":1,"exchange":"xch","symbol":"abc"}"#
    )
    .is_err());
}

#[test]
fn a_delete_removes_one_symbol_and_nothing_else() {
    let _scope = test_price_store_scope();
    let database = abc_database();
    database.import("def.csv", DEF_TICKS);
    write_price_step(&database.connection, "XCH", "ABC", Some(50_000_000)).unwrap();
    write_price_step(&database.connection, "XCH", "DEF", Some(100_000_000)).unwrap();
    // A daily file of the same symbol, as Manual Import would store it, and
    // a file in the symbol's tick folder that this app did not write.
    let eod = database.root().join("eod_data").join("XCH");
    fs::create_dir_all(&eod).unwrap();
    fs::write(eod.join("ABC.eod"), b"daily").unwrap();
    let foreign = database
        .root()
        .join("intraday/ticks/XCH/ABC/2026/notes.txt");
    fs::write(&foreign, b"mine").unwrap();
    let others_before: BTreeMap<String, Vec<u8>> = intraday_files(&database)
        .into_iter()
        .filter(|(name, _)| name.contains("/DEF"))
        .collect();
    assert_eq!(others_before.len(), 3); // one tick day, one bar month, one built daily file
    assert_eq!((database.rows_of("ABC"), database.rows_of("DEF")), (4, 3));

    let deleted = delete(&database, "abc", " abc ").unwrap();
    assert_eq!(
        deleted,
        DeleteIntradayDataResult {
            version: 1,
            exchange: "XCH".to_string(),
            symbol: "ABC".to_string(),
            tick_files_removed: 2,
            bar_files_removed: 1,
            built_daily_file_removed: true,
            price_step_removed: true,
        }
    );
    // Only the file this app did not write is left of ABC, in its folder.
    let left: Vec<String> = intraday_files(&database)
        .into_keys()
        .filter(|name| !name.contains("/DEF"))
        .collect();
    assert_eq!(left, vec!["ticks/XCH/ABC/2026/notes.txt".to_string()]);
    assert!(!database.root().join("intraday/bars_1m/XCH/ABC").exists());
    // The other symbol, its rows and its price step are as they were.
    let others_after: BTreeMap<String, Vec<u8>> = intraday_files(&database)
        .into_iter()
        .filter(|(name, _)| name.contains("/DEF"))
        .collect();
    assert_eq!(others_after, others_before);
    assert_eq!((database.rows_of("ABC"), database.rows_of("DEF")), (0, 3));
    assert_eq!(
        read_price_step(&database.connection, "XCH", "ABC"),
        Ok(None)
    );
    assert_eq!(
        read_price_step(&database.connection, "XCH", "DEF"),
        Ok(Some(100_000_000))
    );
    // The daily file in `eod_data/` is not intraday data.
    assert_eq!(fs::read(eod.join("ABC.eod")).unwrap(), b"daily");
    let stored =
        read_intraday_stored_data(database.root(), &database.connection, &names("abc")).unwrap();
    assert_eq!((stored.tick_days, stored.bar_months), (0, 0));
    assert!(!stored.has_built_daily_file && !stored.has_price_step);

    // Running it again finds nothing left to remove.
    let again = delete(&database, "ABC", "ABC").unwrap();
    assert_eq!((again.tick_files_removed, again.bar_files_removed), (0, 0));
    assert!(!again.built_daily_file_removed && !again.price_step_removed);
}

#[test]
fn deleting_the_last_symbol_leaves_no_intraday_folder() {
    let _scope = test_price_store_scope();
    let database = abc_database();
    assert!(database.root().join("intraday").is_dir());
    delete(&database, "abc", "abc").unwrap();
    assert!(!database.root().join("intraday").exists());
    assert_eq!(database.rows_of("ABC"), 0);
    // The symbol can be imported again from nothing.
    database.import("abc.csv", ABC_TICKS);
    assert_eq!(database.minute_bars().bars.len(), 5);
    assert_eq!(database.rows_of("ABC"), 4);
}
