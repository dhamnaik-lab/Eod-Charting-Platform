use super::*;
use crate::database::bar_batch_ingestion::BarBatchRow;
use crate::database::binary_eod::{date_to_u32, EodRecord, DEFAULT_SCALE};
use crate::database::connection_registry::load_database_file_info;
use crate::database::data_feed_host::CoreDataFeedHost;
use crate::database::eod_write_journal::has_pending_sessions;
use crate::database::price_store_operation_lock::test_price_store_scope;
use crate::database::{prepare_database_connection, set_price_storage_mode};
use crate::plugin_host::BackendPluginRegistry;
use eod_plugin_sdk::v1::{DataFeedHostV1, IngestReceipt, NormalizedBar, NormalizedBarBatch};
use rusqlite::Connection;
use std::fs;
use std::path::PathBuf;

const PLUGIN: &str = "us-daily-feed";

fn fixture(mode: PriceStorageMode) -> (tempfile::TempDir, PathBuf) {
    let fixtures = Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .join("tmp/fixtures/core-feed");
    fs::create_dir_all(&fixtures).unwrap();
    let temp = tempfile::tempdir_in(fixtures).unwrap();
    let (_, database) = load_database_file_info(temp.path()).unwrap();
    let connection = Connection::open(&database).unwrap();
    prepare_database_connection(&connection).unwrap();
    set_price_storage_mode(&connection, mode).unwrap();
    (temp, database)
}

fn bar(date: &str, close: f64) -> NormalizedBar {
    NormalizedBar {
        exchange: "NASDAQ".into(),
        symbol: "AAPL".into(),
        date: date.into(),
        open: close - 1.0,
        high: close + 1.0,
        low: close - 2.0,
        close,
        prev_close: None,
        volume: 1_000,
        open_interest: 0,
        series: None,
        isin: None,
        instrument_name: Some("Apple Inc.".into()),
    }
}

fn ingest(
    folder: &Path,
    registry: &BackendPluginRegistry,
    bars: Vec<NormalizedBar>,
    replace_existing: bool,
) -> IngestReceipt {
    CoreDataFeedHost::with_registry(None, folder, PLUGIN, registry)
        .ingest_bars(NormalizedBarBatch {
            source_plugin_id: PLUGIN.into(),
            batch_label: "test".into(),
            bars,
            replace_existing,
        })
        .unwrap()
}

fn counts(receipt: &IngestReceipt) -> (usize, usize, usize) {
    (
        receipt.rows_inserted,
        receipt.rows_replaced,
        receipt.rows_skipped,
    )
}

/// Date, close and previous close of each stored bar, in whole units.
fn stored(folder: &Path) -> Vec<(u32, i64, i64)> {
    let scale = i64::from(DEFAULT_SCALE);
    BinaryEodFile::open(folder.join("eod_data/NASDAQ/AAPL.eod"))
        .unwrap()
        .read_all()
        .unwrap()
        .iter()
        .map(|record| (record.date, record.close / scale, record.prev_close / scale))
        .collect()
}

fn sql_rows(database: &Path) -> i64 {
    Connection::open(database)
        .unwrap()
        .query_row("SELECT count(*) FROM eod_prices", [], |row| row.get(0))
        .unwrap()
}

/// Every build: no plugin with rules, and the plugins that this build contains.
fn registries() -> [BackendPluginRegistry; 2] {
    let built_in = BackendPluginRegistry::new();
    crate::india_plugins::register_builtin_plugins_into(&built_in).unwrap();
    [BackendPluginRegistry::new(), built_in]
}

#[test]
fn a_market_without_rules_gets_its_daily_bars_through_the_core() {
    let _scope = test_price_store_scope();
    for registry in registries() {
        let (temp, database) = fixture(PriceStorageMode::Hybrid);
        let folder = temp.path();

        let first = ingest(
            folder,
            &registry,
            vec![bar("2026-01-05", 100.0), bar("2026-01-06", 110.0)],
            false,
        );
        assert!(first.session_id.is_some());
        assert_eq!(counts(&first), (2, 0, 0));
        assert_eq!(stored(folder), [(20260105, 100, 0), (20260106, 110, 100)]);

        // Stored dates keep their bars. The new bar still takes its previous
        // close from the bar before it in the batch.
        let missing = ingest(
            folder,
            &registry,
            vec![bar("2026-01-06", 500.0), bar("2026-01-07", 120.0)],
            false,
        );
        assert_eq!(counts(&missing), (1, 0, 1));
        assert_eq!(
            stored(folder),
            [
                (20260105, 100, 0),
                (20260106, 110, 100),
                (20260107, 120, 500)
            ]
        );

        let nothing = ingest(folder, &registry, vec![bar("2026-01-05", 7.0)], false);
        assert!(nothing.session_id.is_none());
        assert_eq!(counts(&nothing), (0, 0, 1));

        let repair = ingest(
            folder,
            &registry,
            vec![bar("2026-01-02", 90.0), bar("2026-01-05", 101.0)],
            true,
        );
        assert_eq!(counts(&repair), (1, 1, 0));
        assert_eq!(
            stored(folder)[..2],
            [(20260102, 90, 0), (20260105, 101, 90)]
        );
        assert_eq!(sql_rows(&database), 4);
        assert!(!has_pending_sessions(folder).unwrap());
    }
}

#[test]
fn a_date_stored_in_one_place_only_counts_as_stored() {
    let _scope = test_price_store_scope();
    let registry = BackendPluginRegistry::new();

    // Binary mode: the price file is the only store.
    let (temp, database) = fixture(PriceStorageMode::Binary);
    ingest(
        temp.path(),
        &registry,
        vec![bar("2026-01-05", 100.0)],
        false,
    );
    let again = ingest(
        temp.path(),
        &registry,
        vec![bar("2026-01-05", 200.0)],
        false,
    );
    assert_eq!(counts(&again), (0, 0, 1));
    assert_eq!(stored(temp.path()), [(20260105, 100, 0)]);
    assert_eq!(sql_rows(&database), 0);

    // Hybrid mode: a bar that only the database holds is left for a repair.
    let (temp, database) = fixture(PriceStorageMode::Hybrid);
    Connection::open(&database)
        .unwrap()
        .execute_batch(
            "INSERT INTO instruments (symbol, exchange) VALUES ('AAPL', 'NASDAQ');
             INSERT INTO eod_prices (symbol, exchange, date, open, high, low, close, volume)
             VALUES ('AAPL', 'NASDAQ', '2026-01-05', 1, 1, 1, 1, 1);",
        )
        .unwrap();
    let kept = ingest(
        temp.path(),
        &registry,
        vec![bar("2026-01-05", 100.0)],
        false,
    );
    assert_eq!(counts(&kept), (0, 0, 1));
    assert!(!temp.path().join("eod_data/NASDAQ/AAPL.eod").exists());
}

fn bar_file(date: &str, close: f64) -> BarBatchFile {
    let scaled = |price: f64| (price * f64::from(DEFAULT_SCALE)).round() as i64;
    let bar = bar(date, close);
    BarBatchFile {
        exchange: bar.exchange,
        trade_date: bar.date.clone(),
        max_volume: bar.volume as u64,
        debug: None,
        rows: vec![BarBatchRow {
            symbol: bar.symbol,
            instrument_name: String::new(),
            series: String::new(),
            isin: String::new(),
            trade_date: bar.date.clone(),
            open: bar.open,
            high: bar.high,
            low: bar.low,
            close: bar.close,
            prev_close: None,
            volume: bar.volume,
            oi: 0,
            trades: None,
            binary_record: EodRecord {
                date: date_to_u32(&bar.date),
                flags: 0,
                open: scaled(bar.open),
                high: scaled(bar.high),
                low: scaled(bar.low),
                close: scaled(bar.close),
                prev_close: 0,
                volume: bar.volume as u64,
                oi: 0,
            },
        }],
    }
}

/// Leave the journal as a crash would: in `state`, with or without the prices.
fn interrupt(database: &Path, mode: &str, state: RecoverySessionState, prices_written: bool) {
    let files = [bar_file("2026-01-06", 110.0)];
    let request = RecoveryRequest::from_files(mode, &files).unwrap();
    let (mut session, _, _) = prepare_recovery_session(database, &files, request).unwrap();
    if prices_written {
        insert_bar_files(
            database,
            &files,
            &every_row(&files),
            BinaryWriteDurability::RecoveryJournalBuffered,
            Some(&session.manifest.binary_baselines),
        )
        .unwrap();
    }
    update_session_state(&mut session, state, None).unwrap();
}

#[test]
fn an_interrupted_feed_write_is_finished_before_the_next_one() {
    let _scope = test_price_store_scope();
    let registry = BackendPluginRegistry::new();
    let cases = [
        (RecoverySessionState::Prepared, false),
        (RecoverySessionState::Applying, false),
        (RecoverySessionState::Applying, true),
        (RecoverySessionState::Applied, true),
        (RecoverySessionState::Checkpointing, true),
    ];
    // With an existing price file the write appends, without one it makes the file.
    for file_exists in [true, false] {
        for (state, prices_written) in &cases {
            let (temp, database) = fixture(PriceStorageMode::Hybrid);
            let folder = temp.path();
            let mut expected = vec![(20260106, 110, 0), (20260107, 120, 0)];
            if file_exists {
                ingest(folder, &registry, vec![bar("2026-01-05", 100.0)], false);
                expected.insert(0, (20260105, 100, 0));
            }
            interrupt(
                &database,
                NORMALIZED_FEED_MODE,
                state.clone(),
                *prices_written,
            );
            assert!(has_pending_sessions(folder).unwrap());

            ingest(folder, &registry, vec![bar("2026-01-07", 120.0)], false);
            let case = format!("{state:?}, file: {file_exists}, prices: {prices_written}");
            assert_eq!(stored(folder), expected, "{case}");
            assert_eq!(sql_rows(&database), expected.len() as i64, "{case}");
            assert!(!has_pending_sessions(folder).unwrap(), "{case}");
        }
    }
}

#[test]
fn a_session_of_a_missing_plugin_stops_the_write_and_stays() {
    let (temp, database) = fixture(PriceStorageMode::Hybrid);
    interrupt(&database, "Single", RecoverySessionState::Applying, false);
    let error = recover_feed_sessions(&database).unwrap_err();
    assert!(error.contains("this build does not contain"), "{error}");
    assert!(has_pending_sessions(temp.path()).unwrap());
    assert!(!temp.path().join("eod_data").exists());
}
