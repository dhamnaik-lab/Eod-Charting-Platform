// Tests of joining the live log with the tick store (scanner roadmap, phase 9).
//
// Every expected store here is made by the CSV import from the same rows: the
// log must give the same day files, byte for byte.

use super::*;
use crate::database::intraday_tick_csv::TickCsvOptions;
use crate::database::intraday_tick_import::{import_tick_csv, TickImportRequest};
use crate::database::live_tick_log::{live_log_directory, LiveLogWriter};
use crate::database::price_store_operation_lock::test_price_store_scope;
use eod_plugin_sdk::live_feed::{
    LiveFeedKindV1, LiveSequenceScopeV1, LiveSideV1, LiveSymbolV1, LiveTradeV1,
};
use std::collections::BTreeMap;
use std::sync::atomic::AtomicBool;

/// 1 October 2026 00:00:00 UTC in microseconds.
pub(crate) const OCT_1: i64 = 1_790_812_800_000_000;
pub(crate) const SECOND: i64 = 1_000_000;

pub(crate) struct TestDatabase {
    // The connection closes before the folder is removed.
    pub connection: Connection,
    pub folder: tempfile::TempDir,
}

pub(crate) fn database() -> TestDatabase {
    let folder = tempfile::tempdir().unwrap();
    TestDatabase {
        connection: open(folder.path()),
        folder,
    }
}

pub(crate) fn open(folder: &Path) -> Connection {
    let connection = Connection::open(folder.join("market-data.sqlite3")).unwrap();
    connection
        .execute_batch(
            "CREATE TABLE IF NOT EXISTS settings (
               key TEXT PRIMARY KEY,
               value TEXT NOT NULL,
               updated_at TEXT NOT NULL DEFAULT (datetime('now'))
             );",
        )
        .unwrap();
    connection
}

impl TestDatabase {
    pub fn root(&self) -> &Path {
        self.folder.path()
    }
}

pub(crate) fn feed(symbols: &[(&str, &str)]) -> LiveFeedInfoV1 {
    LiveFeedInfoV1 {
        feed_id: "test".to_string(),
        name: "Test feed".to_string(),
        kind: LiveFeedKindV1::Live,
        symbols: symbols
            .iter()
            .map(|(exchange, symbol)| LiveSymbolV1 {
                exchange: exchange.to_string(),
                symbol: symbol.to_string(),
            })
            .collect(),
        utc_offset_minutes: 330,
        time_precision_us: 1,
        size_decimals: 0,
        sequence: LiveSequenceScopeV1::None,
        heartbeat_ms: 1_000,
    }
}

pub(crate) fn trade(symbol_index: u32, time_us: i64, cents: i64, size: u64) -> LiveTradeV1 {
    LiveTradeV1 {
        symbol_index,
        time_us,
        price: cents * 1_000_000,
        size,
        side: if size.is_multiple_of(2) {
            LiveSideV1::Buy
        } else {
            LiveSideV1::Sell
        },
        sequence: None,
    }
}

/// Made-up trades of two symbols over two UTC days: many in one microsecond,
/// some of them equal, some late.
pub(crate) fn many_trades(count: usize) -> Vec<LiveTradeV1> {
    let mut seed = 0x2545_F491_4F6C_DD1Du64;
    let mut random = move |below: u64| {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        seed % below
    };
    // The first day ends in the middle.
    let mut clock = OCT_1 + 86_400 * SECOND - count as i64 / 4 * SECOND;
    (0..count)
        .map(|_| {
            clock += random(3) as i64 * SECOND / 2;
            let late = if random(10) == 0 { 20 * SECOND } else { 0 };
            trade(
                random(2) as u32,
                clock - late,
                10_000 + random(4) as i64,
                1 + random(3),
            )
        })
        .collect()
}

/// Imports the trades as a CSV file, in the order they are given.
pub(crate) fn import(target: &TestDatabase, feed: &LiveFeedInfoV1, trades: &[LiveTradeV1]) {
    let sources = tempfile::tempdir().unwrap();
    for exchange in feed
        .symbols
        .iter()
        .map(|named| named.exchange.as_str())
        .collect::<BTreeSet<_>>()
    {
        let mut text = "symbol,price,size,timestamp,side\n".to_string();
        for trade in trades {
            let named = &feed.symbols[trade.symbol_index as usize];
            if named.exchange != exchange {
                continue;
            }
            let local_us = trade.time_us + i64::from(feed.utc_offset_minutes) * 60 * SECOND;
            let time = chrono::DateTime::from_timestamp_micros(local_us).unwrap();
            text.push_str(&format!(
                "{},{}.{:08},{},{},{}\n",
                named.symbol,
                trade.price / 100_000_000,
                trade.price % 100_000_000,
                trade.size,
                time.format("%Y-%m-%d %H:%M:%S%.6f"),
                match trade.side {
                    LiveSideV1::Buy => "buy",
                    LiveSideV1::Sell => "sell",
                    LiveSideV1::Unknown => "",
                }
            ));
        }
        let csv_path = sources.path().join("trades.csv");
        fs::write(&csv_path, text).unwrap();
        let report = import_tick_csv(
            target.root(),
            &target.connection,
            &TickImportRequest {
                csv_path,
                exchange: exchange.to_string(),
                options: TickCsvOptions {
                    symbol: None,
                    file_utc_offset_minutes: feed.utc_offset_minutes,
                    size_decimals: feed.size_decimals,
                },
            },
            &AtomicBool::new(false),
            &mut |_| {},
        )
        .unwrap();
        assert_eq!(report.rows_rejected, 0, "{:?}", report.rejected);
    }
}

/// Every file of the tick store and the 1-minute bars with its bytes.
pub(crate) fn stored_files(root: &Path) -> BTreeMap<PathBuf, Vec<u8>> {
    fn walk(root: &Path, folder: &Path, files: &mut BTreeMap<PathBuf, Vec<u8>>) {
        for entry in fs::read_dir(folder).into_iter().flatten() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                walk(root, &path, files);
            } else {
                let name = path.strip_prefix(root).unwrap().to_path_buf();
                files.insert(name, fs::read(&path).unwrap());
            }
        }
    }
    let mut files = BTreeMap::new();
    for store in ["ticks", "bars_1m"] {
        walk(root, &root.join("intraday").join(store), &mut files);
    }
    files
}

/// The rows of the partition table, without the time they were written.
pub(crate) fn partition_rows(connection: &Connection) -> Vec<String> {
    connection
        .prepare(
            "SELECT exchange || '|' || symbol || '|' || store || '|' || partition_name || '|' ||
                    record_count || '|' || first_time_us || '|' || last_time_us || '|' || crc32
             FROM intraday_partition_state ORDER BY 1",
        )
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap()
}

/// What an import of the trades would store.
pub(crate) fn imported(feed: &LiveFeedInfoV1, trades: &[LiveTradeV1]) -> TestDatabase {
    let expected = database();
    import(&expected, feed, trades);
    expected
}

pub(crate) fn assert_same_store(actual: &TestDatabase, expected: &TestDatabase) {
    let (actual_files, expected_files) =
        (stored_files(actual.root()), stored_files(expected.root()));
    assert!(!expected_files.is_empty());
    assert_eq!(
        actual_files.keys().collect::<Vec<_>>(),
        expected_files.keys().collect::<Vec<_>>()
    );
    for (name, bytes) in &expected_files {
        assert!(actual_files[name] == *bytes, "{} differs", name.display());
    }
    assert_eq!(
        partition_rows(&actual.connection),
        partition_rows(&expected.connection)
    );
}

fn new_log(target: &TestDatabase, part: u32, feed: &LiveFeedInfoV1) -> LiveLogWriter {
    let directory = live_log_directory(target.root()).unwrap();
    fs::create_dir_all(&directory).unwrap();
    LiveLogWriter::create(&directory, 7, part, feed, &[]).unwrap()
}

#[test]
fn a_log_joined_again_and_again_while_it_grows_gives_the_store_of_one_import() {
    let _scope = test_price_store_scope();
    let feed = feed(&[("X", "ABC"), ("Y", "XYZ")]);
    let trades = many_trades(6_000);
    let live = database();
    let mut log = new_log(&live, 0, &feed);
    let mut joined = 0;
    let mut read = 0;
    let mut stored = 0;
    // 37 trades at a time, so groups of equal trades are often cut in two.
    for (index, some) in trades.chunks(37).enumerate() {
        log.trades(1, some).unwrap();
        if index % 9 == 0 {
            let length = log.length();
            let report = join_live_log(
                live.root(),
                &live.connection,
                log.path(),
                joined,
                Some(length),
                false,
            )
            .unwrap();
            joined = length;
            read += report.trades_read;
            stored += report.trades_stored;
        }
    }
    let report = join_live_log(
        live.root(),
        &live.connection,
        log.path(),
        joined,
        None,
        false,
    )
    .unwrap();
    read += report.trades_read;
    stored += report.trades_stored;
    assert_eq!((read, stored), (6_000, 6_000));
    assert_same_store(&live, &imported(&feed, &trades));

    // Joined once more from its start, as after a kill: nothing changes.
    let report = join_live_log(live.root(), &live.connection, log.path(), 0, None, false).unwrap();
    assert_eq!((report.trades_read, report.trades_stored), (6_000, 0));
    assert_eq!(report.day_files_written, 0);
}

#[test]
fn a_log_cut_short_by_a_kill_gives_every_trade_before_the_cut() {
    let _scope = test_price_store_scope();
    let feed = feed(&[("X", "ABC"), ("X", "XYZ")]);
    let trades = many_trades(500);
    let live = database();
    let mut log = new_log(&live, 0, &feed);
    for some in trades.chunks(100) {
        log.trades(1, some).unwrap();
    }
    let path = log.path().to_path_buf();
    drop(log);
    // The kill came while the last hundred trades were being written.
    let bytes = fs::read(&path).unwrap();
    fs::write(&path, &bytes[..bytes.len() - 1_234]).unwrap();
    let report = save_waiting_live_logs(live.root(), &live.connection).unwrap();
    assert_eq!(
        report,
        WaitingLogsReport {
            logs_saved: 1,
            trades_read: 400,
            trades_stored: 400,
            damaged_logs: 0
        }
    );
    assert_same_store(&live, &imported(&feed, &trades[..400]));
    assert!(live_log_files(live.root()).unwrap().is_empty());
}

#[test]
fn a_damaged_log_gives_what_can_be_read_and_is_kept() {
    let _scope = test_price_store_scope();
    let feed = feed(&[("X", "ABC"), ("X", "XYZ")]);
    let trades = many_trades(20_000);
    let live = database();
    let mut log = new_log(&live, 0, &feed);
    let mut middle = 0;
    for (index, some) in trades.chunks(4_000).enumerate() {
        if index == 2 {
            middle = log.length() as usize;
        }
        log.trades(1, some).unwrap();
    }
    let path = log.path().to_path_buf();
    drop(log);
    let mut bytes = fs::read(&path).unwrap();
    bytes[middle + 500] ^= 1;
    fs::write(&path, &bytes).unwrap();
    let report = save_waiting_live_logs(live.root(), &live.connection).unwrap();
    assert_eq!((report.trades_stored, report.damaged_logs), (8_000, 1));
    assert_same_store(&live, &imported(&feed, &trades[..8_000]));
    let kept = path.with_extension("tlg.damaged");
    assert_eq!(fs::read(kept).unwrap(), bytes);
    assert!(live_log_files(live.root()).unwrap().is_empty());
}

#[test]
fn a_busy_price_store_leaves_the_log_as_it_is() {
    use crate::database::price_store_operation_lock::{
        try_acquire_price_store_operation, PriceStoreOperationKind,
        PRICE_STORE_OPERATION_BUSY_REASON,
    };
    let _scope = test_price_store_scope();
    let feed = feed(&[("X", "ABC"), ("X", "XYZ")]);
    let trades = many_trades(50);
    let live = database();
    let mut log = new_log(&live, 0, &feed);
    let import =
        try_acquire_price_store_operation(PriceStoreOperationKind::IntradayImport).unwrap();
    // The log takes trades while the import holds the store.
    log.trades(1, &trades).unwrap();
    log.sync().unwrap();
    let error = save_waiting_live_logs(live.root(), &live.connection).unwrap_err();
    assert!(error.starts_with(PRICE_STORE_OPERATION_BUSY_REASON));
    assert_eq!(live_log_files(live.root()).unwrap().len(), 1);
    drop(import);
    let report = save_waiting_live_logs(live.root(), &live.connection).unwrap();
    assert_eq!(report.trades_stored, 50);
}

#[test]
fn a_gap_is_open_until_a_backfill_fills_it() {
    let _scope = test_price_store_scope();
    let feed = feed(&[("X", "ABC"), ("X", "XYZ")]);
    let live = database();
    let mut log = new_log(&live, 0, &feed);
    let (lost, back) = (OCT_1 + 60 * SECOND, OCT_1 + 90 * SECOND);
    let open = |from: i64, to: i64| {
        has_open_gap(
            &live.connection,
            "X",
            "XYZ",
            OCT_1 + from * SECOND,
            OCT_1 + to * SECOND,
        )
        .unwrap()
    };
    // No feed ever ran in this database.
    assert!(!open(0, 1_000));
    let join = |log: &LiveLogWriter, from| {
        join_live_log(live.root(), &live.connection, log.path(), from, None, false).unwrap()
    };

    log.trades(1, &[trade(0, lost, 100, 1)]).unwrap();
    log.gap(GapEvent::Started { start_us: lost }).unwrap();
    assert!(join(&log, 0).gaps_changed);
    // The end is not known yet: every later minute may miss trades.
    assert!(!open(0, 60));
    assert!(open(60, 120) && open(500, 560));

    let from = log.length();
    log.gap(GapEvent::Ended { end_us: back }).unwrap();
    assert!(join(&log, from).gaps_changed);
    assert!(open(60, 120) && !open(120, 180));

    // Joined again from the start, as after a kill: the same gap.
    assert!(!join(&log, 0).gaps_changed);
    assert!(open(60, 120) && !open(120, 180));

    let from = log.length();
    log.gap(GapEvent::Filled {
        start_us: lost,
        end_us: back,
    })
    .unwrap();
    assert!(join(&log, from).gaps_changed);
    assert!(!open(60, 120));
}

#[test]
fn data_of_a_symbol_is_not_deleted_while_its_ticks_wait_in_the_log() {
    use crate::database::intraday_maintenance::{delete_intraday_data, DeleteIntradayDataInput};
    let _scope = test_price_store_scope();
    let feed = feed(&[("X", "ABC"), ("X", "XYZ")]);
    let live = database();
    let mut log = new_log(&live, 0, &feed);
    log.trades(1, &many_trades(50)).unwrap();
    log.gap(GapEvent::Started { start_us: OCT_1 }).unwrap();
    drop(log);
    let delete = |symbol: &str| {
        delete_intraday_data(
            live.root(),
            &live.connection,
            &DeleteIntradayDataInput {
                version: 1,
                exchange: "X".to_string(),
                symbol: symbol.to_string(),
                confirm_symbol: symbol.to_string(),
            },
        )
    };
    let error = delete("ABC").unwrap_err();
    assert!(
        error.contains("live log still holds ticks of ABC"),
        "{error}"
    );
    // Another symbol is not held back.
    assert!(delete("OTHER").is_ok());
    save_waiting_live_logs(live.root(), &live.connection).unwrap();
    assert!(has_open_gap(&live.connection, "X", "ABC", OCT_1, OCT_1 + 1).unwrap());
    assert!(delete("ABC").unwrap().tick_files_removed > 0);
    assert!(!has_open_gap(&live.connection, "X", "ABC", OCT_1, OCT_1 + 1).unwrap());
    assert!(has_open_gap(&live.connection, "X", "XYZ", OCT_1, OCT_1 + 1).unwrap());
}
