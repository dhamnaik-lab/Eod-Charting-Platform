//! Cross-module NS-01/NS-02 tests: reader + executor + read-only database gateway.
//!
//! These tests only ever touch synthetic, disposable databases and `.eod` files created
//! by the test itself under the OS temp directory. No production database is opened and
//! no source `.eod` file is mutated.

use super::ast::{
    BinaryOpV1, EvaluationV1, ExprV1, OhlcvFieldV1, PriceBasisV1, RuleV1, UniverseSourceV1,
    UniverseV1,
};
use super::reader::NativeBar;
use super::scan::{execute_scan, ScanCounts, ScanDataSource, ScanExecutionOptions, ScanTarget};
use crate::database::binary_eod::{BinaryEodFile, EodRecord};
use rusqlite::Connection;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;

struct TempDir {
    path: PathBuf,
}

impl TempDir {
    fn new(tag: &str) -> Self {
        let mut path = std::env::temp_dir();
        path.push(format!(
            "native_scan_ns01_{}_{}",
            tag,
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&path).expect("create temp dir");
        Self { path }
    }

    fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.path);
    }
}

fn record(date: u32, close: i64) -> EodRecord {
    EodRecord {
        date,
        flags: 1,
        open: close - 10,
        high: close + 20,
        low: close - 20,
        close,
        prev_close: close - 5,
        volume: 5_000,
        oi: 0,
    }
}

/// Creates the minimal accepted database schema plus a `Full` storage-mode setting.
fn seed_database(folder: &Path, storage_mode: &str) -> Connection {
    let connection = Connection::open(folder.join("market-data.sqlite3")).expect("open database");
    connection
        .execute_batch(
            "CREATE TABLE instruments (
               symbol TEXT NOT NULL,
               exchange TEXT NOT NULL DEFAULT 'NSE',
               bse_security_code TEXT,
               isin TEXT,
               name TEXT,
               series TEXT,
               sector TEXT,
               industry TEXT,
               is_active INTEGER NOT NULL DEFAULT 1,
               lifecycle_status TEXT NOT NULL DEFAULT 'CURRENT',
               PRIMARY KEY (symbol, exchange)
             );
             CREATE TABLE eod_prices (
               symbol TEXT NOT NULL,
               exchange TEXT NOT NULL DEFAULT 'NSE',
               date TEXT NOT NULL,
               open REAL NOT NULL,
               high REAL NOT NULL,
               low REAL NOT NULL,
               close REAL NOT NULL,
               prev_close REAL,
               volume INTEGER NOT NULL DEFAULT 0,
               open_interest INTEGER NOT NULL DEFAULT 0,
               PRIMARY KEY (symbol, exchange, date)
             );
             CREATE TABLE settings (
               key TEXT PRIMARY KEY,
               value TEXT NOT NULL,
               updated_at TEXT NOT NULL DEFAULT (datetime('now'))
             );
             CREATE TABLE corporate_actions (
               id INTEGER PRIMARY KEY, symbol TEXT, exchange TEXT, isin TEXT,
               effective_date TEXT, action_type TEXT, factor REAL DEFAULT 1,
               adjust_volume INTEGER DEFAULT 0, ratio_num REAL, ratio_den REAL,
               old_face_value REAL, new_face_value REAL, cash_amount REAL, source TEXT
             );
             CREATE TABLE instrument_identity_history (
               id INTEGER PRIMARY KEY AUTOINCREMENT,
               exchange TEXT NOT NULL DEFAULT 'NSE',
               isin TEXT,
               current_symbol TEXT,
               current_name TEXT,
               old_symbol TEXT,
               old_name TEXT,
               new_symbol TEXT,
               new_name TEXT,
               effective_date TEXT NOT NULL,
               change_type TEXT NOT NULL,
               source TEXT,
               source_ref TEXT,
               created_at TEXT NOT NULL DEFAULT (datetime('now')),
               updated_at TEXT NOT NULL DEFAULT (datetime('now'))
             );
",
        )
        .expect("schema");
    connection
        .execute(
            "INSERT INTO settings (key, value) VALUES ('price_storage_mode', ?1)",
            [storage_mode],
        )
        .expect("storage mode");
    connection
}

fn universe() -> UniverseV1 {
    UniverseV1 {
        source: UniverseSourceV1::ExplicitTargets,
        targets: vec![("NSE".to_string(), "INFY".to_string())],
    }
}

fn request(basis: PriceBasisV1) -> super::ast::NativeScanRequestV1 {
    super::ast::NativeScanRequestV1 {
        schema_version: 1,
        requested_run_id: "ns01-integration".to_string(),
        universe: universe(),
        evaluation: EvaluationV1 {
            as_of_date: None,
            lookback_bars: None,
            evaluate_history: false,
            price_basis: basis,
            include_dividend_adjustments: false,
            include_rights_adjustments: false,
        },
        rules: vec![RuleV1 {
            id: "close_positive".to_string(),
            expression: ExprV1::Binary {
                op: BinaryOpV1::Gt,
                left: Box::new(ExprV1::Field {
                    field: OhlcvFieldV1::Close,
                    lookback: 0,
                }),
                right: Box::new(ExprV1::Number { value: 0.0 }),
            },
        }],
    }
}

struct StaticSource {
    bars: Vec<NativeBar>,
    identity: String,
}

impl ScanDataSource for StaticSource {
    fn database_identity(&self) -> &str {
        &self.identity
    }

    fn load_bars(
        &self,
        _target: &ScanTarget,
        _as_of_date: Option<&str>,
        window: usize,
        _price_basis: PriceBasisV1,
        _include_dividend_adjustments: bool,
        _include_rights_adjustments: bool,
    ) -> Result<Vec<NativeBar>, String> {
        let start = self.bars.len().saturating_sub(window);
        Ok(self.bars[start..].to_vec())
    }
}

#[test]
fn ns01_database_gateway_reads_binary_rows_with_accepted_semantics() {
    let temp = TempDir::new("gateway_raw");
    let connection = seed_database(temp.path(), "binary");
    connection
        .execute(
            "INSERT INTO instruments (symbol, exchange, series) VALUES ('INFY', 'NSE', 'EQ')",
            [],
        )
        .expect("instrument");

    // Raw `.eod` file is the canonical binary store; no SQLite price rows exist.
    let mut records: Vec<EodRecord> = (1..=5)
        .map(|day| record(20240100 + day, 1_500_000 + day as i64 * 10_000))
        .collect();
    // The canonical storage layout is `<root>/eod_data/<exchange>/<symbol>.eod`
    // (storage_paths::eod_path), not `<root>/<exchange>/...`. The old fixture wrote to the
    // latter, so the gateway never found the file and the test could only ever fail -- it
    // was previously masked by the missing `sector` column error.
    BinaryEodFile::write_all(
        temp.path().join("eod_data").join("NSE").join("INFY.eod"),
        "INFY",
        "NSE",
        10000,
        &mut records,
    )
    .expect("write fixture .eod");

    let bars = crate::database::read_scan_bars_for_folder(
        temp.path(),
        &connection,
        "INFY",
        "NSE",
        None,
        3,
        false,
        false,
        false,
    )
    .expect("read scan bars");

    assert_eq!(bars.len(), 3);
    assert_eq!(bars[0].date, 20240103);
    assert_eq!(bars[2].date, 20240105);
    assert!((bars[2].close - 1_550_000.0 / 10000.0).abs() < 1e-9);
    assert!(bars[2].close > bars[0].close);
}

#[test]
fn ns01_database_gateway_honours_as_of_date_and_hybrid_sqlite_fallback() {
    let temp = TempDir::new("gateway_hybrid");
    let connection = seed_database(temp.path(), "hybrid");
    connection
        .execute_batch(
            "INSERT INTO instruments (symbol, exchange, series) VALUES ('HYBRID', 'NSE', 'EQ');
             INSERT INTO eod_prices (symbol, exchange, date, open, high, low, close, prev_close, volume)
             VALUES
               ('HYBRID','NSE','2024-01-01', 100, 105, 99, 101, 100, 1000),
               ('HYBRID','NSE','2024-01-02', 101, 106, 100, 102, 101, 1100),
               ('HYBRID','NSE','2024-01-03', 102, 107, 101, 103, 102, 1200);",
        )
        .expect("hybrid rows");

    let bars = crate::database::read_scan_bars_for_folder(
        temp.path(),
        &connection,
        "HYBRID",
        "NSE",
        Some("2024-01-02"),
        10,
        false,
        false,
        false,
    )
    .expect("hybrid read");

    assert_eq!(bars.len(), 2, "as-of must cut the window inclusively");
    assert_eq!(bars[1].date, 20240102);
    assert!((bars[1].close - 102.0).abs() < 1e-9);
}

#[test]
fn ns01_database_gateway_reports_unresolvable_identity_instead_of_an_empty_series() {
    let temp = TempDir::new("gateway_missing");
    let connection = seed_database(temp.path(), "binary");
    let error = crate::database::read_scan_bars_for_folder(
        temp.path(),
        &connection,
        "MISSING",
        "NSE",
        None,
        10,
        false,
        false,
        false,
    )
    .expect_err("missing identity must be an explicit error");
    assert!(
        error.contains("no resolvable instrument identity"),
        "unexpected: {error}"
    );
}

#[test]
fn ns01_database_gateway_adjusted_mode_reuses_the_approved_projection() {
    let temp = TempDir::new("gateway_adjusted");
    let connection = seed_database(temp.path(), "hybrid");
    connection
        .execute_batch(
            "INSERT INTO instruments (symbol, exchange, series) VALUES ('SPLIT', 'NSE', 'EQ');
             INSERT INTO eod_prices (symbol, exchange, date, open, high, low, close, prev_close, volume)
             VALUES
               ('SPLIT','NSE','2024-01-01', 1000, 1000, 1000, 1000, 1000, 100),
               ('SPLIT','NSE','2024-01-02', 1000, 1000, 1000, 1000, 1000, 100),
               ('SPLIT','NSE','2024-01-03', 500, 500, 500, 500, 1000, 100);
             INSERT INTO corporate_actions
               (id, symbol, exchange, effective_date, action_type, factor, adjust_volume, source)
             VALUES (1, 'SPLIT', 'NSE', '2024-01-03', 'SPLIT', 2.0, 1, 'TEST');",
        )
        .expect("split fixture");

    let raw = crate::database::read_scan_bars_for_folder(
        temp.path(),
        &connection,
        "SPLIT",
        "NSE",
        None,
        10,
        false,
        false,
        false,
    )
    .expect("raw read");
    let adjusted = crate::database::read_scan_bars_for_folder(
        temp.path(),
        &connection,
        "SPLIT",
        "NSE",
        None,
        10,
        true,
        false,
        false,
    )
    .expect("adjusted read");

    assert!(
        (raw[0].close - 1000.0).abs() < 1e-9,
        "raw mode must stay raw"
    );
    assert!(
        (adjusted[0].close - 500.0).abs() < 1e-9,
        "pre-ex-date rows are divided by the factor"
    );
    assert!((adjusted[2].close - 500.0).abs() < 1e-9);
    // Volume is multiplied when the approved action says so.
    assert!((adjusted[0].volume - 200.0).abs() < 1e-9);
    // Previous close is recomputed rather than left on the pre-adjustment basis.
    assert!((adjusted[1].prev_close.unwrap() - 500.0).abs() < 1e-9);
}

/// CA-01 HOLD, fail-closed: the native gateway must surface the accepted projection's
/// ambiguity as an explicit error for that target, never an adjusted parity claim and
/// never a silently unadjusted series.
#[test]
fn ca01_adjusted_gateway_fails_closed_on_ambiguous_corporate_actions() {
    let temp = TempDir::new("gateway_ca01_ambiguous");
    let connection = seed_database(temp.path(), "hybrid");
    connection
        .execute_batch(
            "INSERT INTO instruments (symbol, exchange, series) VALUES ('AMBIG', 'NSE', 'EQ');
             INSERT INTO eod_prices (symbol, exchange, date, open, high, low, close, prev_close, volume)
             VALUES
               ('AMBIG','NSE','2024-01-01', 1000, 1000, 1000, 1000, 1000, 100),
               ('AMBIG','NSE','2024-01-02', 1000, 1000, 1000, 1000, 1000, 100);
             -- An approved dividend with no cash amount per share cannot be projected.
             INSERT INTO corporate_actions
               (id, symbol, exchange, effective_date, action_type, factor, adjust_volume, source)
             VALUES (1, 'AMBIG', 'NSE', '2024-01-03', 'DIVIDEND', 1.0, 0, 'TEST');",
        )
        .expect("ambiguous fixture");

    let error = crate::database::read_scan_bars_for_folder(
        temp.path(),
        &connection,
        "AMBIG",
        "NSE",
        None,
        10,
        true,
        true,
        false,
    )
    .expect_err("an unprojectable dividend must fail closed");
    assert!(
        error.contains("cash amount"),
        "the error must name the ambiguity: {error}"
    );

    // Raw reads stay available and untouched: HOLD only blocks the adjusted claim.
    let raw = crate::database::read_scan_bars_for_folder(
        temp.path(),
        &connection,
        "AMBIG",
        "NSE",
        None,
        10,
        false,
        false,
        false,
    )
    .expect("raw read must still work");
    assert_eq!(raw.len(), 2);
    assert!((raw[0].close - 1000.0).abs() < 1e-9);
}

/// CA-01 HOLD: a LEGACY_MUTATED action is never applied, so a database holding one cannot
/// silently produce a different adjusted series than an approved database.
#[test]
fn ca01_legacy_mutated_actions_are_never_applied() {
    let temp = TempDir::new("gateway_ca01_legacy");
    let connection = seed_database(temp.path(), "hybrid");
    connection
        .execute_batch(
            "INSERT INTO instruments (symbol, exchange, series) VALUES ('LEGACY', 'NSE', 'EQ');
             INSERT INTO eod_prices (symbol, exchange, date, open, high, low, close, prev_close, volume)
             VALUES
               ('LEGACY','NSE','2024-01-01', 1000, 1000, 1000, 1000, 1000, 100),
               ('LEGACY','NSE','2024-01-02', 500, 500, 500, 500, 1000, 100);
             INSERT INTO corporate_actions
               (id, symbol, exchange, effective_date, action_type, factor, adjust_volume, source)
             VALUES (1, 'LEGACY', 'NSE', '2024-01-02', 'SPLIT', 2.0, 1, 'LEGACY_MUTATED');",
        )
        .expect("legacy fixture");

    let adjusted = crate::database::read_scan_bars_for_folder(
        temp.path(),
        &connection,
        "LEGACY",
        "NSE",
        None,
        10,
        true,
        false,
        false,
    )
    .expect("legacy read");
    assert!(
        (adjusted[0].close - 1000.0).abs() < 1e-9,
        "LEGACY_MUTATED rows must never be applied"
    );
}

#[test]
fn ns01_executor_and_reader_agree_on_window_and_counts() {
    let temp = TempDir::new("executor_reader");
    let connection = seed_database(temp.path(), "hybrid");
    connection
        .execute_batch(
            "INSERT INTO instruments (symbol, exchange, series) VALUES ('AGREE', 'NSE', 'EQ');
             INSERT INTO eod_prices (symbol, exchange, date, open, high, low, close, prev_close, volume)
             VALUES
               ('AGREE','NSE','2024-01-01', 10, 11, 9, 10, 10, 10),
               ('AGREE','NSE','2024-01-02', 11, 12, 10, 11, 10, 10),
               ('AGREE','NSE','2024-01-03', 12, 13, 11, 12, 11, 10);",
        )
        .expect("bars");

    let bars: Vec<NativeBar> = crate::database::read_scan_bars_for_folder(
        temp.path(),
        &connection,
        "AGREE",
        "NSE",
        None,
        100,
        false,
        false,
        false,
    )
    .expect("read")
    .into_iter()
    .map(|bar| NativeBar {
        date: bar.date,
        open: bar.open,
        high: bar.high,
        low: bar.low,
        close: bar.close,
        prev_close: bar.prev_close,
        volume: bar.volume,
        open_interest: bar.open_interest,
    })
    .collect();

    let source = StaticSource {
        bars,
        identity: "synthetic-ns01".to_string(),
    };
    let report = execute_scan(
        &source,
        &request(PriceBasisV1::Raw),
        &[ScanTarget {
            exchange: "NSE".to_string(),
            symbol: "AGREE".to_string(),
        }],
        &AtomicBool::new(false),
        ScanExecutionOptions::default(),
        |_| {},
    );

    assert_eq!(
        report.counts,
        ScanCounts {
            targets: 1,
            matched: 1,
            no_match: 0,
            skipped: 0,
            failed: 0,
        }
    );
    assert_eq!(report.matches[0].date, "2024-01-03");
    assert_eq!(report.matches[0].rule_id, "close_positive");
    assert_eq!(report.outcomes[0].bars, 3);
    assert!(report.diagnostics.is_empty());
}

// ---------------------------------------------------------------------------
// Item 2 — connection ownership: workers must read in parallel
// ---------------------------------------------------------------------------

use super::database_source::ReadOnlyDatabaseSource;
use std::sync::{Arc, Barrier};

/// A worker must be able to read while another worker is inside its read.
///
/// This is the regression for `with_connection()` holding the registry Mutex for the
/// whole database read, which serialized every worker no matter how many were
/// configured. The probe counts concurrent read sections; the previous implementation
/// could never report more than 1 because the registry guard spanned the read.
#[test]
fn p1_08_workers_read_concurrently_without_a_global_connection_lock() {
    let temp = TempDir::new("gateway_concurrency");
    let connection = seed_database(temp.path(), "hybrid");
    connection
        .execute_batch(
            "INSERT INTO instruments (symbol, exchange, series) VALUES ('PARA', 'NSE', 'EQ');
             INSERT INTO eod_prices (symbol, exchange, date, open, high, low, close, prev_close, volume)
             VALUES ('PARA','NSE','2024-01-01', 100, 105, 99, 101, 100, 1000);",
        )
        .expect("concurrency fixture");
    drop(connection);

    // 40ms per read section: overlaps are then observed deterministically instead of
    // depending on how fast a one-row fixture happens to be.
    let source =
        Arc::new(ReadOnlyDatabaseSource::open(temp.path().to_path_buf()).expect("open source"));
    source.test_probe.reset(40);
    let barrier = Arc::new(Barrier::new(4));

    let mut handles = Vec::new();
    for _ in 0..4 {
        let source = Arc::clone(&source);
        let barrier = Arc::clone(&barrier);
        handles.push(std::thread::spawn(move || {
            // All four connections exist before any read begins, so the reads are
            // genuinely simultaneous rather than incidentally staggered.
            barrier.wait();
            let target = ScanTarget {
                exchange: "NSE".to_string(),
                symbol: "PARA".to_string(),
            };
            source
                .load_bars(&target, None, 5, PriceBasisV1::Raw, false, false)
                .expect("concurrent read")
        }));
    }
    for handle in handles {
        let bars = handle.join().expect("worker thread");
        assert_eq!(bars.len(), 1);
        assert!((bars[0].close - 101.0).abs() < 1e-9);
    }

    let peak = source.test_probe.peak();
    assert!(
        peak > 1,
        "workers were serialized behind the connection registry; peak concurrent reads = {peak}"
    );
}

/// Reconfiguring one source's probe must not alter another source's counters.
#[test]
fn p1_08_test_probe_counters_are_isolated_per_source() {
    use super::database_source::test_probe::Probe;

    let first = Probe::default();
    let second = Probe::default();
    first.reset(0);
    second.reset(0);
    first.enter();
    assert_eq!(first.peak(), 1);
    assert_eq!(second.peak(), 0);
    second.enter();
    first.leave();
    first.reset(0);
    assert_eq!(first.peak(), 0);
    assert_eq!(
        second.peak(),
        1,
        "resetting another probe must not erase this peak"
    );
    second.leave();
}

/// Each thread must get its own connection handle, never a shared one.
#[test]
fn p1_08_each_worker_owns_a_distinct_connection() {
    let temp = TempDir::new("gateway_distinct");
    let connection = seed_database(temp.path(), "hybrid");
    connection
        .execute_batch(
            "INSERT INTO instruments (symbol, exchange, series) VALUES ('OWN', 'NSE', 'EQ');
             INSERT INTO eod_prices (symbol, exchange, date, open, high, low, close, prev_close, volume)
             VALUES ('OWN','NSE','2024-01-01', 10, 11, 9, 10, 10, 100);",
        )
        .expect("fixture");
    drop(connection);

    let source = Arc::new(ReadOnlyDatabaseSource::open(temp.path().to_path_buf()).expect("open"));
    let mut handles = Vec::new();
    for _ in 0..3 {
        let source = Arc::clone(&source);
        handles.push(std::thread::spawn(move || {
            source
                .connection_for_current_thread()
                .expect("thread connection")
        }));
    }
    let handles: Vec<_> = handles
        .into_iter()
        .map(|handle| handle.join().expect("worker"))
        .collect();
    for left in 0..handles.len() {
        for right in (left + 1)..handles.len() {
            assert!(
                !Arc::ptr_eq(&handles[left], &handles[right]),
                "two workers shared one connection handle"
            );
        }
    }
}

/// The same thread must reuse one handle rather than opening a connection per target.
#[test]
fn p1_08_a_worker_reuses_its_connection_across_targets() {
    let temp = TempDir::new("gateway_reuse");
    let connection = seed_database(temp.path(), "hybrid");
    connection
        .execute_batch(
            "INSERT INTO instruments (symbol, exchange, series) VALUES ('REUSE', 'NSE', 'EQ');",
        )
        .expect("fixture");
    drop(connection);

    let source = ReadOnlyDatabaseSource::open(temp.path().to_path_buf()).expect("open");
    let first = source.connection_for_current_thread().expect("first");
    let second = source.connection_for_current_thread().expect("second");
    assert!(
        Arc::ptr_eq(&first, &second),
        "the worker reopened its connection instead of reusing it"
    );
}

// ---------------------------------------------------------------------------
// Item 3 — bounded reads must equal the full-history read
// ---------------------------------------------------------------------------

/// Builds a long, strictly ascending daily history for symbol `LONG` over the `connection`
/// supplied by the caller (the fixture writes through SQLite, so the folder path is not
/// needed here).
fn seed_long_history(connection: &Connection, days: usize) {
    let mut batch = String::from(
        "INSERT INTO instruments (symbol, exchange, series) VALUES ('LONG', 'NSE', 'EQ');",
    );
    // 28-day months keep the walk valid and strictly ascending for any `days` up to 336
    // (12 months). Tests here ask for at most 280.
    assert!(days <= 336, "the 28-day-month walk only covers 12 months");
    for index in 0..days {
        let day = index + 1;
        let month = ((day - 1) / 28) + 1;
        let date_of_month = ((day - 1) % 28) + 1;
        batch.push_str(&format!(
            "INSERT INTO eod_prices (symbol, exchange, date, open, high, low, close, prev_close, volume)
             VALUES ('LONG','NSE','2023-{month:02}-{date_of_month:02}', 100, 105, 95, {close}, 100, 1000);",
            close = 100 + (index % 7)
        ));
    }
    connection.execute_batch(&batch).expect("long history");
}

#[test]
fn p3_bounded_read_matches_the_full_history_read_for_a_raw_window() {
    let temp = TempDir::new("gateway_bounded_raw");
    let connection = seed_database(temp.path(), "hybrid");
    seed_long_history(&connection, 280);

    // A large window forces the bounded path, and the result must equal a read whose
    // window covers everything.
    let bounded = crate::database::read_scan_bars_for_folder(
        temp.path(),
        &connection,
        "LONG",
        "NSE",
        None,
        60,
        false,
        false,
        false,
    )
    .expect("bounded read");
    let full = crate::database::read_scan_bars_for_folder(
        temp.path(),
        &connection,
        "LONG",
        "NSE",
        None,
        280,
        false,
        false,
        false,
    )
    .expect("full read");

    assert_eq!(bounded.len(), 60);
    assert_eq!(full.len(), 280);
    // The bounded tail must be exactly the tail of the full read.
    let expected = &full[full.len() - bounded.len()..];
    for (left, right) in bounded.iter().zip(expected.iter()) {
        assert_eq!(
            left.date, right.date,
            "bounded read changed the window dates"
        );
        assert!((left.close - right.close).abs() < 1e-9);
        assert_eq!(left.prev_close.is_some(), right.prev_close.is_some());
        if let (Some(a), Some(b)) = (left.prev_close, right.prev_close) {
            assert!((a - b).abs() < 1e-9, "prev_close drifted for {}", left.date);
        }
    }
}

#[test]
fn p3_bounded_read_preserves_adjusted_semantics() {
    let temp = TempDir::new("gateway_bounded_adjusted");
    let connection = seed_database(temp.path(), "hybrid");
    seed_long_history(&connection, 280);
    connection
        .execute_batch(
            "INSERT INTO corporate_actions
               (id, symbol, exchange, effective_date, action_type, factor, adjust_volume, source)
             VALUES (1, 'LONG', 'NSE', '2023-12-01', 'SPLIT', 2.0, 1, 'TEST');",
        )
        .expect("split action");

    // 2023-12-01 is strictly after the last generated row (2023-10-28 for a 280-day
    // 28-day-month walk), so every window row is genuinely rescaled by 2.0.
    // This is what makes the comparison meaningful: a bounded read that lost the
    // adjustment dependency would return the unscaled prices and fail here.
    let bounded = crate::database::read_scan_bars_for_folder(
        temp.path(),
        &connection,
        "LONG",
        "NSE",
        None,
        40,
        true,
        false,
        false,
    )
    .expect("bounded adjusted read");
    let full = crate::database::read_scan_bars_for_folder(
        temp.path(),
        &connection,
        "LONG",
        "NSE",
        None,
        280,
        true,
        false,
        false,
    )
    .expect("full adjusted read");

    assert_eq!(bounded.len(), 40);
    let expected = &full[full.len() - 40..];
    for (left, right) in bounded.iter().zip(expected.iter()) {
        assert_eq!(left.date, right.date);
        assert!(
            (left.close - right.close).abs() < 1e-9,
            "adjustment drifted at {}: {} vs {}",
            left.date,
            left.close,
            right.close
        );
    }

    // Guard against a vacuous comparison: the rescale must actually be observable.
    let raw = crate::database::read_scan_bars_for_folder(
        temp.path(),
        &connection,
        "LONG",
        "NSE",
        None,
        40,
        false,
        false,
        false,
    )
    .expect("raw read");
    assert!(
        bounded
            .iter()
            .zip(raw.iter())
            .all(|(adjusted_bar, raw_bar)| (adjusted_bar.close - raw_bar.close / 2.0).abs() < 1e-9),
        "the fixture did not exercise a real adjustment"
    );
}

/// A split effective *after* every window row must rescale that window, even when the
/// split is far outside the bounded slice.
///
/// `apply_corporate_adjustments` divides rows whose date precedes the effective date by
/// the action's recorded factor. The factor comes from the corporate-action row, not from
/// the price slice, so bounding must not lose it.
#[test]
fn p3_bounded_read_applies_a_split_newer_than_the_window() {
    let temp = TempDir::new("gateway_bounded_future_split");
    let connection = seed_database(temp.path(), "hybrid");
    seed_long_history(&connection, 120);
    // The generated history ends at 2023-05-08, so this split is after every row and all
    // of them must be divided by 2.0.
    connection
        .execute_batch(
            "INSERT INTO corporate_actions
               (id, symbol, exchange, effective_date, action_type, factor, adjust_volume, source)
             VALUES (1, 'LONG', 'NSE', '2023-10-01', 'SPLIT', 2.0, 1, 'TEST');",
        )
        .expect("split action");

    let adjusted = crate::database::read_scan_bars_for_folder(
        temp.path(),
        &connection,
        "LONG",
        "NSE",
        None,
        10,
        true,
        false,
        false,
    )
    .expect("adjusted read");
    let raw = crate::database::read_scan_bars_for_folder(
        temp.path(),
        &connection,
        "LONG",
        "NSE",
        None,
        10,
        false,
        false,
        false,
    )
    .expect("raw read");

    assert_eq!(adjusted.len(), 10);
    for (adjusted_bar, raw_bar) in adjusted.iter().zip(raw.iter()) {
        assert_eq!(adjusted_bar.date, raw_bar.date);
        assert!(
            (adjusted_bar.close - raw_bar.close / 2.0).abs() < 1e-9,
            "split newer than the window was not applied at {}: adjusted={} raw={}",
            adjusted_bar.date,
            adjusted_bar.close,
            raw_bar.close
        );
    }
}

/// A split effective *before* every window row must leave those rows untouched: their
/// traded prices are already post-split. Bounding must not invent a rescale.
#[test]
fn p3_bounded_read_ignores_a_split_older_than_the_window() {
    let temp = TempDir::new("gateway_bounded_past_split");
    let connection = seed_database(temp.path(), "hybrid");
    seed_long_history(&connection, 120);
    // 2023-01-15 (index 14); every in-window row is later than this.
    connection
        .execute_batch(
            "INSERT INTO corporate_actions
               (id, symbol, exchange, effective_date, action_type, factor, adjust_volume, source)
             VALUES (1, 'LONG', 'NSE', '2023-01-15', 'SPLIT', 2.0, 1, 'TEST');",
        )
        .expect("split action");

    let adjusted = crate::database::read_scan_bars_for_folder(
        temp.path(),
        &connection,
        "LONG",
        "NSE",
        None,
        10,
        true,
        false,
        false,
    )
    .expect("adjusted read");
    let raw = crate::database::read_scan_bars_for_folder(
        temp.path(),
        &connection,
        "LONG",
        "NSE",
        None,
        10,
        false,
        false,
        false,
    )
    .expect("raw read");

    for (adjusted_bar, raw_bar) in adjusted.iter().zip(raw.iter()) {
        assert_eq!(adjusted_bar.date, raw_bar.date);
        assert!(
            (adjusted_bar.close - raw_bar.close).abs() < 1e-9,
            "a split older than every window row must not rescale them at {}",
            adjusted_bar.date
        );
    }
}

/// The binary `.eod` path must be bounded by `read_range_bounded` and still agree with a
/// full read of the same file.
#[test]
fn p3_bounded_binary_read_matches_a_full_read() {
    let temp = TempDir::new("gateway_bounded_binary");
    let connection = seed_database(temp.path(), "binary");
    connection
        .execute(
            "INSERT INTO instruments (symbol, exchange, series) VALUES ('BOUND', 'NSE', 'EQ')",
            [],
        )
        .expect("instrument");

    let mut records: Vec<EodRecord> = (1..=240)
        .map(|day| record(20240100 + day, 1_500_000 + day as i64 * 1_000))
        .collect();
    BinaryEodFile::write_all(
        temp.path().join("eod_data").join("NSE").join("BOUND.eod"),
        "BOUND",
        "NSE",
        10000,
        &mut records,
    )
    .expect("write fixture");

    let bounded = crate::database::read_scan_bars_for_folder(
        temp.path(),
        &connection,
        "BOUND",
        "NSE",
        None,
        30,
        false,
        false,
        false,
    )
    .expect("bounded read");
    let full = crate::database::read_scan_bars_for_folder(
        temp.path(),
        &connection,
        "BOUND",
        "NSE",
        None,
        240,
        false,
        false,
        false,
    )
    .expect("full read");

    assert_eq!(bounded.len(), 30);
    assert_eq!(full.len(), 240);
    let expected = &full[full.len() - 30..];
    for (left, right) in bounded.iter().zip(expected.iter()) {
        assert_eq!(left.date, right.date, "bounded binary window differs");
        assert!((left.close - right.close).abs() < 1e-9);
        if let (Some(a), Some(b)) = (left.prev_close, right.prev_close) {
            assert!((a - b).abs() < 1e-9, "prev_close drifted at {}", left.date);
        }
    }
}

/// `read_range_bounded` must never return more than `limit` records and must return the
/// newest ones, for every limit including larger-than-the-file.
#[test]
fn p3_read_range_bounded_returns_the_newest_n_records() {
    let temp = TempDir::new("binary_bounded_primitive");
    let mut records: Vec<EodRecord> = (1..=50)
        .map(|day| record(20240100 + day, 1_000_000 + day as i64))
        .collect();
    let path = temp.path().join("BOUNDED.eod");
    BinaryEodFile::write_all(&path, "BOUNDED", "NSE", 100, &mut records).expect("write");
    let file = BinaryEodFile::open(&path).expect("open");

    for limit in [1usize, 5, 49, 50, 51, 10_000] {
        let bounded = file
            .read_range_bounded(0, 99_999_999, limit)
            .expect("bounded");
        assert!(
            bounded.len() <= limit.min(50),
            "limit {limit} returned {} records",
            bounded.len()
        );
        // Always a strict suffix of the file.
        let expected_start = 50 - bounded.len();
        for (offset, bar) in bounded.iter().enumerate() {
            assert_eq!(
                bar.date,
                20240101 + (expected_start + offset) as u32,
                "limit {limit} did not return a suffix"
            );
        }
    }

    // A date range still filters.
    let ranged = file
        .read_range_bounded(20240110, 20240120, 100)
        .expect("ranged");
    assert_eq!(ranged.first().map(|r| r.date), Some(20240110));
    assert_eq!(ranged.last().map(|r| r.date), Some(20240120));
}

/// An empty/absent history must stay a bounded, non-panicking read.
#[test]
fn p3_bounded_read_handles_an_empty_history() {
    let temp = TempDir::new("gateway_bounded_empty");
    let connection = seed_database(temp.path(), "hybrid");
    connection
        .execute_batch(
            "INSERT INTO instruments (symbol, exchange, series) VALUES ('EMPTY', 'NSE', 'EQ');",
        )
        .expect("fixture");
    let bars = crate::database::read_scan_bars_for_folder(
        temp.path(),
        &connection,
        "EMPTY",
        "NSE",
        None,
        25,
        true,
        true,
        true,
    )
    .expect("empty history must not error");
    assert!(bars.is_empty());
}

// ---------------------------------------------------------------------------
// Item 4 — canonical identity / revision safeguards fail closed
// ---------------------------------------------------------------------------

/// An unresolvable identity must fail closed even when corporate actions exist for the
/// requested symbol: no rule, and no adjustment, may resurrect an unidentifiable target.
#[test]
fn p4_adjusted_read_fails_closed_without_a_resolvable_identity() {
    let temp = TempDir::new("gateway_ca_identity");
    let connection = seed_database(temp.path(), "hybrid");
    connection
        .execute_batch(
            "INSERT INTO corporate_actions
               (id, symbol, exchange, effective_date, action_type, factor, adjust_volume, source)
             VALUES (1, 'GHOST', 'NSE', '2024-01-02', 'SPLIT', 2.0, 1, 'TEST');",
        )
        .expect("fixture");
    for adjusted in [true, false] {
        let error = crate::database::read_scan_bars_for_folder(
            temp.path(),
            &connection,
            "GHOST",
            "NSE",
            None,
            10,
            adjusted,
            false,
            false,
        )
        .expect_err("an unresolvable identity must fail closed in every mode");
        assert!(
            error.contains("no resolvable instrument identity"),
            "adjusted={adjusted} unexpected error: {error}"
        );
    }
}

/// A dividend whose recorded factor cannot support a projection must fail closed rather
/// than being silently skipped or applied with a guessed factor.
#[test]
fn p4_adjusted_read_fails_closed_on_invalid_dividend_factor() {
    let temp = TempDir::new("gateway_ca_factor");
    let connection = seed_database(temp.path(), "hybrid");
    connection
        .execute_batch(
            "INSERT INTO instruments (symbol, exchange, series) VALUES ('BADF', 'NSE', 'EQ');
             INSERT INTO eod_prices (symbol, exchange, date, open, high, low, close, prev_close, volume)
             VALUES
               ('BADF','NSE','2024-01-01', 100, 101, 99, 100, 100, 10),
               ('BADF','NSE','2024-01-02', 100, 101, 99, 100, 100, 10);
             INSERT INTO corporate_actions
               (id, symbol, exchange, effective_date, action_type, factor, adjust_volume, cash_amount, source)
             VALUES (1, 'BADF', 'NSE', '2024-01-03', 'DIVIDEND', 1.0, 0, 5.0, 'TEST');",
        )
        .expect("fixture");
    let error = crate::database::read_scan_bars_for_folder(
        temp.path(),
        &connection,
        "BADF",
        "NSE",
        None,
        10,
        true,
        true,
        false,
    )
    .expect_err("an invalid dividend factor must fail closed");
    assert!(
        error.contains("factor"),
        "the error must name the invalid factor: {error}"
    );
}

/// A dividend with no cash amount must fail closed rather than dropping the action.
#[test]
fn p4_adjusted_read_fails_closed_on_a_dividend_without_cash() {
    let temp = TempDir::new("gateway_ca_cash");
    let connection = seed_database(temp.path(), "hybrid");
    connection
        .execute_batch(
            "INSERT INTO instruments (symbol, exchange, series) VALUES ('NOCASH', 'NSE', 'EQ');
             INSERT INTO eod_prices (symbol, exchange, date, open, high, low, close, prev_close, volume)
             VALUES
               ('NOCASH','NSE','2024-01-01', 100, 101, 99, 100, 100, 10),
               ('NOCASH','NSE','2024-01-02', 100, 101, 99, 100, 100, 10);
             INSERT INTO corporate_actions
               (id, symbol, exchange, effective_date, action_type, factor, adjust_volume, source)
             VALUES (1, 'NOCASH', 'NSE', '2024-01-03', 'DIVIDEND', 1.05, 0, 'TEST');",
        )
        .expect("fixture");
    let error = crate::database::read_scan_bars_for_folder(
        temp.path(),
        &connection,
        "NOCASH",
        "NSE",
        None,
        10,
        true,
        true,
        false,
    )
    .expect_err("a dividend without a cash amount must fail closed");
    assert!(
        error.contains("cash amount"),
        "the error must name the missing cash amount: {error}"
    );
}

/// The same ambiguity must not be reachable as a *bounded* read either: item 3 must not
/// have introduced a path that skips the fail-closed check.
#[test]
fn p4_bounded_adjusted_read_still_fails_closed_on_ambiguity() {
    let temp = TempDir::new("gateway_ca_bounded");
    let connection = seed_database(temp.path(), "hybrid");
    connection
        .execute_batch(
            "INSERT INTO instruments (symbol, exchange, series) VALUES ('AMBB', 'NSE', 'EQ');
             INSERT INTO eod_prices (symbol, exchange, date, open, high, low, close, prev_close, volume)
             VALUES
               ('AMBB','NSE','2024-01-01', 100, 101, 99, 100, 100, 10),
               ('AMBB','NSE','2024-01-02', 100, 101, 99, 100, 100, 10);
             INSERT INTO corporate_actions
               (id, symbol, exchange, effective_date, action_type, factor, adjust_volume, source)
             VALUES (1, 'AMBB', 'NSE', '2024-01-03', 'DIVIDEND', 1.0, 0, 'TEST');",
        )
        .expect("fixture");
    for window in [1usize, 2, 10, 500] {
        let error = crate::database::read_scan_bars_for_folder(
            temp.path(),
            &connection,
            "AMBB",
            "NSE",
            None,
            window,
            true,
            true,
            false,
        )
        .expect_err("bounded adjusted reads must fail closed too");
        assert!(
            error.contains("cash amount"),
            "window={window} lost the fail-closed channel: {error}"
        );
    }
}

/// Raw reads must stay available when the adjusted claim is blocked (CA-01 HOLD only
/// blocks the adjusted projection).
#[test]
fn p4_raw_read_stays_available_when_adjusted_is_blocked() {
    let temp = TempDir::new("gateway_ca_hold_raw");
    let connection = seed_database(temp.path(), "hybrid");
    connection
        .execute_batch(
            "INSERT INTO instruments (symbol, exchange, series) VALUES ('HOLD', 'NSE', 'EQ');
             INSERT INTO eod_prices (symbol, exchange, date, open, high, low, close, prev_close, volume)
             VALUES
               ('HOLD','NSE','2024-01-01', 100, 101, 99, 100, 100, 10),
               ('HOLD','NSE','2024-01-02', 100, 101, 99, 100, 100, 10);
             INSERT INTO corporate_actions
               (id, symbol, exchange, effective_date, action_type, factor, adjust_volume, source)
             VALUES (1, 'HOLD', 'NSE', '2024-01-03', 'DIVIDEND', 1.0, 0, 'TEST');",
        )
        .expect("fixture");
    let raw = crate::database::read_scan_bars_for_folder(
        temp.path(),
        &connection,
        "HOLD",
        "NSE",
        None,
        10,
        false,
        false,
        false,
    )
    .expect("raw read must survive a blocked adjusted claim");
    assert_eq!(raw.len(), 2);
}

#[test]
fn ca01_native_source_reads_duplicate_bse_settlement_actions_as_the_chart_does() {
    use super::database_source::ReadOnlyDatabaseSource;

    // One issuer/ISIN can have both normal and T+0 action rows. The chart projection cannot
    // prove which records describe the same event, so it applies both. This test does not
    // approve that; it pins that a scan never has a basis of its own: the calculated prices
    // are those of the chart's projection, and other bases are refused.
    for (case, second_type, second_factor) in [
        ("duplicate_split", "SPLIT", 2.0),
        ("conflicting_split", "SPLIT", 3.0),
        ("split_bonus", "BONUS", 2.0),
    ] {
        let temp = TempDir::new(case);
        let connection = seed_database(temp.path(), "hybrid");
        connection
            .execute_batch(
                "INSERT INTO instruments (symbol, exchange, isin, series)
                 VALUES ('TCS','BSE','SHARED-ISIN','EQ'),
                        ('TCS#','BSE','SHARED-ISIN','EQ');
                 INSERT INTO eod_prices
                    (symbol, exchange, date, open, high, low, close, prev_close, volume)
                 VALUES ('TCS#','BSE','2024-01-01',120,121,119,120,120,50),
                        ('TCS#','BSE','2024-01-02',120,121,119,120,120,50);
                 INSERT INTO corporate_actions
                    (id, symbol, exchange, isin, effective_date, action_type, factor, adjust_volume, source)
                 VALUES (1,'TCS','BSE','SHARED-ISIN','2024-01-03','SPLIT',2.0,1,'TEST');",
            )
            .expect("synthetic BSE settlement fixture");
        connection
            .execute(
                "INSERT INTO corporate_actions
                    (id, symbol, exchange, isin, effective_date, action_type, factor, adjust_volume, source)
                 VALUES (2,'TCS#','BSE','SHARED-ISIN','2024-01-03',?1,?2,1,'TEST')",
                rusqlite::params![second_type, second_factor],
            )
            .expect("second issuer action");
        drop(connection);

        let source =
            ReadOnlyDatabaseSource::open(temp.path().to_path_buf()).expect("read-only source");
        let target = ScanTarget {
            exchange: "BSE".to_string(),
            symbol: "TCS#".to_string(),
        };
        let raw = source
            .load_bars(&target, None, 10, PriceBasisV1::Raw, false, false)
            .expect("raw native prices must remain available");
        assert_eq!(raw.len(), 2, "{case}");

        let non_canonical_err = source
            .load_bars(&target, None, 10, PriceBasisV1::Adjusted, false, false)
            .expect_err("non-canonical adjusted native prices must fail closed");
        assert!(
            non_canonical_err.contains("Non-canonical adjusted"),
            "{case}: {non_canonical_err}"
        );

        let calculated = source
            .load_bars(&target, None, 10, PriceBasisV1::Adjusted, false, true)
            .expect("canonical adjusted prices");
        assert_eq!(source.calculated_targets(), std::slice::from_ref(&target));
        let connection = Connection::open(temp.path().join("market-data.sqlite3")).unwrap();
        let chart = crate::database::read_scan_bars_for_folder(
            temp.path(),
            &connection,
            "TCS#",
            "BSE",
            None,
            10,
            true,
            false,
            true,
        )
        .expect("chart projection");
        let closes = |bars: &[NativeBar]| bars.iter().map(|bar| bar.close).collect::<Vec<_>>();
        assert_eq!(
            closes(&calculated),
            chart.iter().map(|bar| bar.close).collect::<Vec<_>>(),
            "{case}"
        );
    }
}

fn nsr3_double_bottom_pattern_bars(symbol: &str, count: usize) -> Vec<NativeBar> {
    let mut bars = Vec::with_capacity(count);
    let base_start = count.saturating_sub(26);
    for i in 0..count {
        let day = 1 + (i % 28);
        let month = 1 + (i / 28);
        let date = 20250000 + (month as u32) * 100 + (day as u32);
        let rel = i.saturating_sub(base_start);
        let (open, high, low, close, volume) = if i < base_start || rel < 4 {
            (110.0, 112.0, 108.0, 110.0, 100_000.0)
        } else {
            let closes = [
                104.0, 96.0, 90.0, 96.0, 104.0, 109.0, 106.0, 99.0, 91.0, 97.0, 104.0, 108.0,
                110.0, 112.0, 114.0, 113.0, 112.0, 114.0, 115.0, 116.0, 115.0, 117.0,
            ];
            let idx = rel - 4;
            let c = if idx < closes.len() {
                closes[idx]
            } else if i % 40 == count - 1 {
                118.0
            } else {
                115.0 + ((i % 3) as f64)
            };
            (c - 0.5, c + 1.5, c - 1.5, c, 150_000.0 + (i as f64) * 500.0)
        };
        let _ = symbol;
        bars.push(NativeBar {
            date,
            open,
            high,
            low,
            close,
            prev_close: None,
            volume,
            open_interest: 0.0,
        });
    }
    bars
}

#[test]
fn nsr3_chart_patterns_operational_workers_cancellation_limits_and_ca01_hold() {
    use super::ast::{parse_native_scan_request_v1, MAX_RULES, SUPPORTED_PATTERN_IDS};
    use super::database_source::ReadOnlyDatabaseSource;
    use super::patterns::NATIVE_PATTERN_IDS;
    use super::scan::TargetStatus;

    assert_eq!(SUPPORTED_PATTERN_IDS.len(), 105);
    assert_eq!(NATIVE_PATTERN_IDS.len(), 105);
    assert_eq!(MAX_RULES, 120);
    assert_eq!(super::custom_signals::MAX_CUSTOM_SIGNAL_RULES, 32);

    // All 98 pattern rules and up to 120 total rules validate cleanly; 121 rules reject cleanly.
    let valid_rules_54: Vec<serde_json::Value> = SUPPORTED_PATTERN_IDS
        .iter()
        .map(|id| serde_json::json!({ "id": id, "expression": { "kind": "pattern", "id": id } }))
        .collect();
    let req_54 = parse_native_scan_request_v1(&serde_json::json!({
        "schemaVersion": 1,
        "requestedRunId": "nsr3-limit-98",
        "universe": { "source": "activeNseEq" },
        "evaluation": { "evaluateHistory": false, "priceBasis": "raw" },
        "rules": valid_rules_54
    }));
    assert!(req_54.is_ok(), "all 98 pattern rules must validate cleanly");

    let valid_rules_72: Vec<serde_json::Value> = (0..MAX_RULES)
        .map(|index| {
            serde_json::json!({
                "id": format!("rule_{index}"),
                "expression": { "kind": "number", "value": 1 }
            })
        })
        .collect();
    let req_72 = parse_native_scan_request_v1(&serde_json::json!({
        "schemaVersion": 1,
        "requestedRunId": "wp07a2-limit-120",
        "universe": { "source": "activeNseEq" },
        "evaluation": { "evaluateHistory": false, "priceBasis": "raw" },
        "rules": valid_rules_72
    }));
    assert!(req_72.is_ok(), "120 rules must validate cleanly");

    let over_limit_rules_73: Vec<serde_json::Value> = (0..=MAX_RULES)
        .map(|index| {
            serde_json::json!({
                "id": format!("rule_{index}"),
                "expression": { "kind": "number", "value": 1 }
            })
        })
        .collect();
    let issues_73 = parse_native_scan_request_v1(&serde_json::json!({
        "schemaVersion": 1,
        "requestedRunId": "wp07a2-limit-121",
        "universe": { "source": "activeNseEq" },
        "evaluation": { "evaluateHistory": false, "priceBasis": "raw" },
        "rules": over_limit_rules_73
    }))
    .expect_err("121 rules must exceed maxRules=120");
    assert!(
        issues_73.iter().any(
            |issue| issue.code == "missing-rules" && issue.message.contains("1 to 120 entries")
        ),
        "expected missing-rules (1 to 120 entries) issue, got {issues_73:?}"
    );

    // Seed read-only hybrid SQLite database with 5 targets across NSE & BSE + corporate action
    // that triggers CA-01 HOLD on Adjusted basis while keeping Raw reads clean.
    let temp = TempDir::new("nsr3_operational");
    let conn = seed_database(temp.path(), "hybrid");
    let targets = vec![
        ScanTarget {
            exchange: "NSE".to_string(),
            symbol: "ALP".to_string(),
        },
        ScanTarget {
            exchange: "NSE".to_string(),
            symbol: "BET".to_string(),
        },
        ScanTarget {
            exchange: "NSE".to_string(),
            symbol: "GAM".to_string(),
        },
        ScanTarget {
            exchange: "NSE".to_string(),
            symbol: "DEL".to_string(),
        },
        ScanTarget {
            exchange: "BSE".to_string(),
            symbol: "500180".to_string(),
        },
    ];
    for target in &targets {
        let isin = if target.symbol == "ALP" {
            Some("SHARED-ALP-ISIN")
        } else {
            None
        };
        conn.execute(
            "INSERT INTO instruments (symbol, exchange, isin, series, is_active) VALUES (?1, ?2, ?3, 'EQ', 1)",
            rusqlite::params![target.symbol, target.exchange, isin],
        )
        .expect("insert instrument");
        for bar in nsr3_double_bottom_pattern_bars(&target.symbol, 40) {
            let y = bar.date / 10_000;
            let m = (bar.date / 100) % 100;
            let d = bar.date % 100;
            let iso = format!("{y:04}-{m:02}-{d:02}");
            conn.execute(
                "INSERT INTO eod_prices (symbol, exchange, date, open, high, low, close, volume)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                rusqlite::params![
                    target.symbol,
                    target.exchange,
                    iso,
                    bar.open,
                    bar.high,
                    bar.low,
                    bar.close,
                    bar.volume
                ],
            )
            .expect("insert bar");
        }
    }
    conn.execute_batch(
        "INSERT INTO instruments (symbol, exchange, isin, series, is_active)
         VALUES ('ALP#', 'BSE', 'SHARED-ALP-ISIN', 'EQ', 1);
         INSERT INTO corporate_actions (id, symbol, exchange, isin, effective_date, action_type, factor, adjust_volume, source)
         VALUES (1, 'ALP', 'NSE', 'SHARED-ALP-ISIN', '2025-03-01', 'SPLIT', 2.0, 1, 'TEST'),
                (2, 'ALP#', 'BSE', 'SHARED-ALP-ISIN', '2025-03-01', 'SPLIT', 2.0, 1, 'TEST');",
    )
    .expect("insert CA-01 HOLD split fixture");
    drop(conn);

    let source = ReadOnlyDatabaseSource::open(temp.path().to_path_buf()).expect("open db");
    let raw_request = parse_native_scan_request_v1(&serde_json::json!({
        "schemaVersion": 1,
        "requestedRunId": "nsr3-op-raw",
        "universe": { "source": "activeNseEq" },
        "evaluation": { "evaluateHistory": true, "priceBasis": "raw" },
        "rules": [
            { "id": "chart_island_reversal_top", "expression": { "kind": "pattern", "id": "chart_island_reversal_top" } },
            { "id": "chart_double_bottom", "expression": { "kind": "pattern", "id": "chart_double_bottom" } },
            { "id": "chart_rising_channel", "expression": { "kind": "pattern", "id": "chart_rising_channel" } },
            { "id": "chart_head_shoulders", "expression": { "kind": "pattern", "id": "chart_head_shoulders" } },
            { "id": "chart_common_gap", "expression": { "kind": "pattern", "id": "chart_common_gap" } }
        ]
    }))
    .expect("valid raw batch");

    let report_w1 = execute_scan(
        &source,
        &raw_request,
        &targets,
        &AtomicBool::new(false),
        ScanExecutionOptions::default().with_worker_count(1),
        |_| {},
    );
    let report_w4 = execute_scan(
        &source,
        &raw_request,
        &targets,
        &AtomicBool::new(false),
        ScanExecutionOptions::default().with_worker_count(4),
        |_| {},
    );

    assert!(!report_w1.cancelled);
    assert!(!report_w4.cancelled);
    assert_eq!(report_w1.workers_used, 1);
    assert_eq!(report_w4.workers_used, 4);
    assert_eq!(report_w1.counts.targets, 5);
    assert_eq!(report_w1.counts.failed, 0);
    assert!(report_w1.counts.matched >= 1);
    assert_eq!(report_w1.matches, report_w4.matches);
    assert_eq!(report_w1.counts, report_w4.counts);
    let actual_target_keys: Vec<String> =
        report_w1.outcomes.iter().map(|o| o.target.key()).collect();
    let expected_target_keys: Vec<String> = targets.iter().map(ScanTarget::key).collect();
    assert_eq!(actual_target_keys, expected_target_keys);
    assert_eq!(report_w1.outcomes.len(), report_w4.outcomes.len());
    assert!(report_w1.matches.windows(2).all(|pair| {
        pair[0].date > pair[1].date
            || (pair[0].date == pair[1].date
                && (
                    pair[0].exchange.as_str(),
                    pair[0].symbol.as_str(),
                    pair[0].rule_id.as_str(),
                ) <= (
                    pair[1].exchange.as_str(),
                    pair[1].symbol.as_str(),
                    pair[1].rule_id.as_str(),
                ))
    }));

    // Cancellation stops cleanly without partial matches.
    let cancelled = execute_scan(
        &source,
        &raw_request,
        &targets,
        &AtomicBool::new(true),
        ScanExecutionOptions::default().with_worker_count(4),
        |_| {},
    );
    assert!(cancelled.cancelled);
    assert!(cancelled.matches.is_empty());
    assert_eq!(cancelled.counts.matched, 0);

    // Adjusted pricing stays fail-closed when non-canonical or when eod_adjusted/ is not initialized.
    let non_canonical_adjusted = parse_native_scan_request_v1(&serde_json::json!({
        "schemaVersion": 1,
        "requestedRunId": "nsr3-op-adjusted-non-canonical",
        "universe": {
            "source": "explicitTargets",
            "targets": [{ "exchange": "NSE", "symbol": "ALP" }]
        },
        "evaluation": { "evaluateHistory": false, "priceBasis": "adjusted" },
        "rules": [
            { "id": "chart_head_shoulders", "expression": { "kind": "pattern", "id": "chart_head_shoulders" } }
        ]
    }))
    .expect("AST parses before IPC basis gate; executor source still rejects non-canonical");
    let non_canonical_report = execute_scan(
        &source,
        &non_canonical_adjusted,
        &targets[..1],
        &AtomicBool::new(false),
        ScanExecutionOptions::default(),
        |_| {},
    );
    assert_eq!(non_canonical_report.outcomes.len(), 1);
    assert_eq!(non_canonical_report.outcomes[0].status, TargetStatus::Error);
    assert!(
        non_canonical_report.outcomes[0]
            .message
            .as_deref()
            .is_some_and(|msg| msg.contains("Non-canonical adjusted")),
        "expected non-canonical adjusted error, got {:?}",
        non_canonical_report.outcomes[0].message
    );

    let canonical_uninit_adjusted = parse_native_scan_request_v1(&serde_json::json!({
        "schemaVersion": 1,
        "requestedRunId": "nsr3-op-adjusted-uninit",
        "universe": {
            "source": "explicitTargets",
            "targets": [{ "exchange": "NSE", "symbol": "ALP" }]
        },
        "evaluation": {
            "evaluateHistory": false,
            "priceBasis": "adjusted",
            "includeDividendAdjustments": false,
            "includeRightsAdjustments": true
        },
        "rules": [
            { "id": "chart_head_shoulders", "expression": { "kind": "pattern", "id": "chart_head_shoulders" } }
        ]
    }))
    .expect("canonical adjusted request parses cleanly");
    let adj_report = execute_scan(
        &source,
        &canonical_uninit_adjusted,
        &targets[..1],
        &AtomicBool::new(false),
        ScanExecutionOptions::default(),
        |_| {},
    );
    assert_eq!(adj_report.outcomes.len(), 1);
    // Without an adjusted store the prices are calculated from the raw ones.
    assert_ne!(adj_report.outcomes[0].status, TargetStatus::Error);
    assert_eq!(adj_report.calculated_targets, targets[..1]);
}

struct InMemoryBenchmarkSource {
    identity: String,
    data: std::collections::BTreeMap<String, Vec<NativeBar>>,
}

impl ScanDataSource for InMemoryBenchmarkSource {
    fn database_identity(&self) -> &str {
        &self.identity
    }

    fn load_bars(
        &self,
        target: &ScanTarget,
        as_of_date: Option<&str>,
        window: usize,
        _price_basis: PriceBasisV1,
        _include_dividend_adjustments: bool,
        _include_rights_adjustments: bool,
    ) -> Result<Vec<NativeBar>, String> {
        let mut bars = self.data.get(&target.key()).cloned().unwrap_or_default();
        if let Some(as_of) = as_of_date {
            let limit = super::reader::parse_scan_date(as_of)?;
            bars.retain(|bar| bar.date <= limit);
        }
        let start = bars.len().saturating_sub(window);
        Ok(bars[start..].to_vec())
    }
}

#[test]
fn nsr3_native_chart_patterns_multi_symbol_benchmark() {
    use super::ast::parse_native_scan_request_v1;
    use std::time::Instant;

    let symbol_count = 20usize;
    let bar_count = 300usize;
    let mut data = std::collections::BTreeMap::new();
    let mut targets = Vec::with_capacity(symbol_count);
    for idx in 0..symbol_count {
        let symbol = format!("BENCH{:02}", idx + 1);
        let bars = nsr3_double_bottom_pattern_bars(&symbol, bar_count);
        let target = ScanTarget {
            exchange: "NSE".to_string(),
            symbol,
        };
        data.insert(target.key(), bars);
        targets.push(target);
    }
    let source = InMemoryBenchmarkSource {
        identity: "nsr3-benchmark#1".to_string(),
        data,
    };

    let rule_ids = [
        "chart_island_reversal_top",
        "chart_double_bottom",
        "chart_triple_top",
        "chart_rising_wedge_top",
        "chart_rising_channel",
        "chart_coil_volatility_squeeze",
        "chart_cup_handle",
        "chart_head_shoulders",
        "chart_rounding_bottom",
        "chart_common_gap",
    ];
    let rules_json: Vec<serde_json::Value> = rule_ids
        .iter()
        .map(|id| serde_json::json!({ "id": id, "expression": { "kind": "pattern", "id": id } }))
        .collect();

    let latest_req = parse_native_scan_request_v1(&serde_json::json!({
        "schemaVersion": 1,
        "requestedRunId": "nsr3-bench-latest",
        "universe": { "source": "activeNseEq" },
        "evaluation": { "evaluateHistory": false, "priceBasis": "raw" },
        "rules": rules_json.clone()
    }))
    .unwrap();
    let t_latest = Instant::now();
    let latest_report = execute_scan(
        &source,
        &latest_req,
        &targets,
        &AtomicBool::new(false),
        ScanExecutionOptions::default().with_worker_count(4),
        |_| {},
    );
    let latest_ms = t_latest.elapsed().as_secs_f64() * 1000.0;

    let hist_req = parse_native_scan_request_v1(&serde_json::json!({
        "schemaVersion": 1,
        "requestedRunId": "nsr3-bench-hist",
        "universe": { "source": "activeNseEq" },
        "evaluation": { "evaluateHistory": true, "priceBasis": "raw" },
        "rules": rules_json
    }))
    .unwrap();
    let t_hist = Instant::now();
    let hist_report = execute_scan(
        &source,
        &hist_req,
        &targets,
        &AtomicBool::new(false),
        ScanExecutionOptions::default().with_worker_count(4),
        |_| {},
    );
    let hist_ms = t_hist.elapsed().as_secs_f64() * 1000.0;

    eprintln!(
        "NSR3_RUST_BENCHMARK symbols={} bars={} rules={} latest_ms={:.2} latest_matches={} historical_ms={:.2} historical_matches={}",
        symbol_count,
        bar_count,
        rule_ids.len(),
        latest_ms,
        latest_report.matches.len(),
        hist_ms,
        hist_report.matches.len()
    );

    assert_eq!(latest_report.counts.targets, symbol_count);
    assert_eq!(latest_report.counts.failed, 0);
    assert_eq!(hist_report.counts.targets, symbol_count);
    assert_eq!(hist_report.counts.failed, 0);
    assert!(!hist_report.matches.is_empty());
}

#[test]
fn wp07b_full_69_builtin_rules_single_pass_across_nse_series_and_bse_codes() {
    use super::ast::{parse_native_scan_request_v1, SUPPORTED_PATTERN_IDS};
    use super::database_source::ReadOnlyDatabaseSource;
    use serde_json::{json, Value};

    let field = |name: &str, lookback: usize| json!({ "kind": "field", "field": name, "lookback": lookback });
    let num = |value: f64| json!({ "kind": "number", "value": value });
    let bin = |op: &str, left: Value, right: Value| json!({ "kind": "binary", "op": op, "left": left, "right": right });
    let range = |lb: usize| bin("sub", field("high", lb), field("low", lb));
    let mut nr7 = bin("lt", range(0), range(1));
    for lb in 2..=6 {
        nr7 = bin("and", nr7, bin("lt", range(0), range(lb)));
    }
    let valid_daily = || {
        bin(
            "and",
            bin("gt", field("close", 0), num(0.0)),
            bin("gt", field("close", 1), num(0.0)),
        )
    };
    let pct_change = || {
        bin(
            "mul",
            bin(
                "div",
                bin("sub", field("close", 0), field("close", 1)),
                field("close", 1),
            ),
            num(100.0),
        )
    };
    let vol_sma_20 =
        || json!({ "kind": "indicator", "name": "sma", "period": 20, "input": field("volume", 1) });

    let mut rules_json: Vec<Value> = SUPPORTED_PATTERN_IDS
        .iter()
        .map(|id| json!({ "id": id, "expression": { "kind": "pattern", "id": id } }))
        .collect();
    rules_json.extend([
        json!({ "id": "prev_day_high_break", "expression": bin("gt", field("close", 0), field("high", 1)) }),
        json!({ "id": "prev_day_low_break", "expression": bin("lt", field("close", 0), field("low", 1)) }),
        json!({ "id": "inside_bar", "expression": bin("and", bin("lt", field("high", 0), field("high", 1)), bin("gt", field("low", 0), field("low", 1))) }),
        json!({ "id": "outside_bar", "expression": bin("and", bin("gt", field("high", 0), field("high", 1)), bin("lt", field("low", 0), field("low", 1))) }),
        json!({ "id": "close_near_high", "expression": bin("and", bin("gt", range(0), num(0.0)), bin("gte", field("close", 0), bin("sub", field("high", 0), bin("mul", range(0), num(0.1))))) }),
        json!({ "id": "close_near_low", "expression": bin("and", bin("gt", range(0), num(0.0)), bin("lte", field("close", 0), bin("add", field("low", 0), bin("mul", range(0), num(0.1))))) }),
        json!({ "id": "gap_up", "expression": bin("gt", field("open", 0), field("high", 1)) }),
        json!({ "id": "gap_down", "expression": bin("lt", field("open", 0), field("low", 1)) }),
        json!({ "id": "nr7", "expression": nr7 }),
        json!({ "id": "wide_range_candle", "expression": bin("gt", range(0), bin("mul", num(1.5), json!({ "kind": "indicator", "name": "sma", "period": 14, "input": range(1) }))) }),
        json!({ "id": "top_gainers", "expression": bin("and", valid_daily(), bin("and", bin("gte", field("volume", 0), num(0.0)), bin("gt", pct_change(), num(0.0)))) }),
        json!({ "id": "top_losers", "expression": bin("and", valid_daily(), bin("and", bin("gte", field("volume", 0), num(0.0)), bin("lt", pct_change(), num(0.0)))) }),
        json!({ "id": "volume_surge", "expression": bin("and", valid_daily(), bin("and", bin("gt", vol_sma_20(), num(0.0)), bin("gte", bin("div", field("volume", 0), vol_sma_20()), num(1.5)))) }),
        json!({ "id": "high_52w", "expression": bin("and", bin("gte", field("high", 0), field("high", 19)), bin("gte", field("close", 0), num(1.0))) }),
        json!({ "id": "low_52w", "expression": bin("and", bin("lte", field("low", 0), field("low", 19)), bin("gte", field("close", 0), num(1.0))) }),
    ]);
    assert_eq!(
        rules_json.len(),
        120,
        "61 chart + 44 candlestick + 10 core + 5 daily market"
    );

    let temp = TempDir::new("wp07b_69_rules");
    let conn = seed_database(temp.path(), "hybrid");
    let instruments: [(&str, &str, Option<&str>, Option<&str>); 5] = [
        ("NSE", "RELIANCE", Some("EQ"), None),
        ("NSE", "TRADEBE", Some("BE"), None),
        ("NSE", "SMECORP", Some("SM"), None),
        ("BSE", "500325", None, Some("500325")),
        ("BSE", "500209", None, Some("500209")),
    ];
    for (exchange, symbol, series, bse_code) in instruments {
        conn.execute(
            "INSERT INTO instruments (symbol, exchange, series, bse_security_code, name, is_active, lifecycle_status)
             VALUES (?1, ?2, ?3, ?4, ?5, 1, 'CURRENT')",
            rusqlite::params![symbol, exchange, series, bse_code, format!("{symbol} Ltd")],
        )
        .expect("insert instrument");
        for i in 0..40usize {
            let day_idx = i as u32;
            let month = 1 + (day_idx / 28);
            let day = 1 + (day_idx % 28);
            let iso = format!("2025-{month:02}-{day:02}");
            let base = 100.0 + (i as f64) * 1.5;
            let (open, high, low, close, volume) = if i == 39 {
                if exchange == "BSE" && symbol == "500209" {
                    // Gap-down loser on BSE numeric code
                    (
                        base - 12.0,
                        base - 10.0,
                        base - 20.0,
                        base - 19.5,
                        450_000i64,
                    )
                } else {
                    // Gap-up + volume surge + close near high + new 52w high
                    (
                        base + 12.0,
                        base + 22.0,
                        base + 11.0,
                        base + 21.5,
                        500_000i64,
                    )
                }
            } else {
                (base, base + 2.0, base - 2.0, base + 0.5, 100_000i64)
            };
            conn.execute(
                "INSERT INTO eod_prices (symbol, exchange, date, open, high, low, close, volume)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                rusqlite::params![symbol, exchange, iso, open, high, low, close, volume],
            )
            .expect("insert eod bar");
        }
    }

    let targets: Vec<ScanTarget> = instruments
        .iter()
        .map(|(exchange, symbol, _, _)| ScanTarget {
            exchange: (*exchange).to_string(),
            symbol: (*symbol).to_string(),
        })
        .collect();
    let targets_json: Vec<Value> = targets
        .iter()
        .map(|t| json!({ "exchange": t.exchange, "symbol": t.symbol }))
        .collect();
    let req = parse_native_scan_request_v1(&json!({
        "schemaVersion": 1,
        "requestedRunId": "wp07b-69-rules-nse-bse",
        "universe": { "source": "explicitTargets", "targets": targets_json },
        "evaluation": { "evaluateHistory": false, "lookbackBars": 250, "priceBasis": "raw" },
        "rules": rules_json
    }))
    .expect("all 69 built-in rules must validate cleanly");

    let source = ReadOnlyDatabaseSource::open(temp.path().to_path_buf()).expect("open source");
    let single = execute_scan(
        &source,
        &req,
        &targets,
        &AtomicBool::new(false),
        ScanExecutionOptions::default().with_worker_count(1),
        |_| {},
    );
    let parallel = execute_scan(
        &source,
        &req,
        &targets,
        &AtomicBool::new(false),
        ScanExecutionOptions::default().with_worker_count(4),
        |_| {},
    );

    assert_eq!(single.counts.targets, 5);
    assert_eq!(single.counts.failed, 0);
    assert_eq!(single.counts.skipped, 0);
    assert_eq!(
        single.matches, parallel.matches,
        "1-worker and 4-worker results must match"
    );

    // Verify NSE EQ/BE/SM and BSE numeric codes all preserved verbatim with core + daily-market matches.
    for (exchange, symbol, _, _) in instruments {
        let hit_rules: std::collections::BTreeSet<&str> = single
            .matches
            .iter()
            .filter(|m| m.exchange == exchange && m.symbol == symbol)
            .map(|m| m.rule_id.as_str())
            .collect();
        assert!(
            hit_rules.contains("volume_surge"),
            "{exchange}:{symbol} should match volume_surge"
        );
        if exchange == "BSE" && symbol == "500209" {
            assert!(
                hit_rules.contains("gap_down"),
                "BSE:500209 should match gap_down"
            );
            assert!(
                hit_rules.contains("top_losers"),
                "BSE:500209 should match top_losers"
            );
        } else {
            assert!(
                hit_rules.contains("gap_up"),
                "{exchange}:{symbol} should match gap_up"
            );
            assert!(
                hit_rules.contains("top_gainers"),
                "{exchange}:{symbol} should match top_gainers"
            );
            assert!(
                hit_rules.contains("high_52w"),
                "{exchange}:{symbol} should match high_52w"
            );
        }
    }
}

fn seed_phase3_full_database(folder: &Path) -> Connection {
    let db_path = folder.join("market-data.sqlite3");
    let conn = Connection::open(&db_path).expect("open phase3 db");
    crate::database::prepare_database_connection(&conn).expect("bootstrap schema");
    conn.execute(
        "INSERT OR REPLACE INTO settings (key, value) VALUES ('price_storage_mode', 'hybrid')",
        [],
    )
    .expect("set hybrid mode");
    conn
}

#[test]
fn phase3_canonical_adjusted_native_scan_runs_across_workers_and_matches_eod_adjusted() {
    use super::ast::{parse_native_custom_signal_envelope, parse_native_scan_request_v1};
    use super::bar_alerts::BarAlertBatch;
    use super::custom_signals::CustomSignalBatch;
    use super::database_source::ReadOnlyDatabaseSource;
    use super::scan::execute_scan_with_signals_and_alerts;
    use serde_json::{json, Value};

    let temp = TempDir::new("phase3_canonical_adjusted");
    let conn = seed_phase3_full_database(temp.path());

    // Seed 55 trading days for NSE:ADJ55 (2:1 SPLIT + ignored DIVIDEND on day 54)
    // and BSE:500325 (RIGHTS 1.25 on day 54) so adjusted closes smoothly rise while raw shows a cliff.
    conn.execute_batch(
        "INSERT INTO instruments (symbol, exchange, series, name, is_active, lifecycle_status)
         VALUES ('ADJ55', 'NSE', 'EQ', 'Adjusted FiftyFive', 1, 'CURRENT'),
                ('500325', 'BSE', NULL, 'BSE Rights Co', 1, 'CURRENT');
         INSERT INTO corporate_actions
           (id, symbol, exchange, effective_date, action_type, factor, adjust_volume, cash_amount, source)
         VALUES
           (1, 'ADJ55', 'NSE', '2025-03-20', 'SPLIT', 2.0, 1, NULL, 'NSE_API'),
           (2, 'ADJ55', 'NSE', '2025-03-20', 'DIVIDEND', 1.25, 0, 20.0, 'NSE_API'),
           (3, '500325', 'BSE', '2025-03-20', 'RIGHTS', 1.25, 0, NULL, 'BSE_API');",
    )
    .expect("insert instruments and actions");

    let start = chrono::NaiveDate::from_ymd_opt(2025, 1, 25).unwrap();
    let mut dates = Vec::with_capacity(55);
    let mut d = start;
    while dates.len() < 55 {
        dates.push(d.format("%Y-%m-%d").to_string());
        d = d.succ_opt().unwrap();
    }
    assert_eq!(dates[54], "2025-03-20");

    for (idx, iso) in dates.iter().enumerate() {
        // NSE:ADJ55 — pre-split bars 0..=53: steadily declining slightly so EMA20 <= SMA50 at bar 53
        // (adjusted close ~100 -> 96), then bar 54 jumps to 112 (above adjusted EMA20 & SMA50, gap up,
        // and clean white marubozu). Raw sees 192 -> 112 (gap down / no golden cross).
        let (open, high, low, close, volume) = if idx < 54 {
            let adj_c = 100.0 - (idx as f64) * 0.1;
            (
                adj_c * 2.0,
                adj_c * 2.0 + 1.0,
                adj_c * 2.0 - 1.0,
                adj_c * 2.0,
                100_000_i64,
            )
        } else {
            (116.0, 122.0, 116.0, 122.0, 350_000_i64)
        };
        conn.execute(
            "INSERT INTO eod_prices (symbol, exchange, date, open, high, low, close, volume)
             VALUES ('ADJ55', 'NSE', ?1, ?2, ?3, ?4, ?5, ?6)",
            rusqlite::params![iso, open, high, low, close, volume],
        )
        .expect("insert NSE bar");

        // BSE:500325 — pre-rights bars 0..=53 at close 125.0 (adjusted 100.0), bar 54 jumps to 108.0.
        let (b_open, b_high, b_low, b_close, b_vol) = if idx < 54 {
            (125.0, 126.0, 124.0, 125.0, 80_000_i64)
        } else {
            (106.0, 108.0, 106.0, 108.0, 120_000_i64)
        };
        conn.execute(
            "INSERT INTO eod_prices (symbol, exchange, date, open, high, low, close, volume)
             VALUES ('500325', 'BSE', ?1, ?2, ?3, ?4, ?5, ?6)",
            rusqlite::params![iso, b_open, b_high, b_low, b_close, b_vol],
        )
        .expect("insert BSE bar");
    }

    crate::database::adjusted_eod::sync_adjusted_eod_for_folder(temp.path(), &conn, false)
        .expect("sync eod_adjusted");

    let target_pairs = vec![
        ("NSE".to_string(), "ADJ55".to_string()),
        ("BSE".to_string(), "500325".to_string()),
    ];
    crate::database::adjusted_eod::verify_targets_adjusted_eod_fresh(
        temp.path(),
        &conn,
        &target_pairs,
    )
    .expect("fresh preflight must succeed");
    drop(conn);

    let targets = vec![
        ScanTarget {
            exchange: "NSE".to_string(),
            symbol: "ADJ55".to_string(),
        },
        ScanTarget {
            exchange: "BSE".to_string(),
            symbol: "500325".to_string(),
        },
    ];
    let field = |name: &str, lookback: usize| json!({ "kind": "field", "field": name, "lookback": lookback });
    let bin = |op: &str, left: Value, right: Value| json!({ "kind": "binary", "op": op, "left": left, "right": right });
    let source = ReadOnlyDatabaseSource::open(temp.path().to_path_buf()).expect("open db");

    // 1. Core + Candlestick pattern scan in canonical Option A adjusted mode across 1 & 4 workers.
    let adj_req = parse_native_scan_request_v1(&json!({
        "schemaVersion": 1,
        "requestedRunId": "phase3-adj-core-candle",
        "universe": {
            "source": "explicitTargets",
            "targets": [
                { "exchange": "NSE", "symbol": "ADJ55" },
                { "exchange": "BSE", "symbol": "500325" }
            ]
        },
        "evaluation": {
            "evaluateHistory": false,
            "lookbackBars": 250,
            "priceBasis": "adjusted",
            "includeDividendAdjustments": false,
            "includeRightsAdjustments": true
        },
        "rules": [
            { "id": "gap_up", "expression": bin("gt", field("open", 0), field("high", 1)) },
            { "id": "gap_down", "expression": bin("lt", field("open", 0), field("low", 1)) },
            { "id": "candle_marubozu_white_bullish", "expression": { "kind": "pattern", "id": "candle_marubozu_white_bullish" } }
        ]
    }))
    .expect("valid canonical adjusted request");

    let bar_alerts: BarAlertBatch = serde_json::from_value(json!({
        "evaluatorVersion": 1,
        "rules": [{
            "id": "alert-ema5-cross",
            "scope": "any-scanned-symbol",
            "exchange": null,
            "symbol": null,
            "condition": {
                "kind": "indicator",
                "left": "price.close",
                "right": "ema.5",
                "operator": "crosses_above",
                "value": null
            }
        }]
    }))
    .expect("bar alerts");

    let r_w1 = execute_scan_with_signals_and_alerts(
        &source,
        &adj_req,
        &targets,
        &AtomicBool::new(false),
        ScanExecutionOptions::default().with_worker_count(1),
        None,
        Some(&bar_alerts),
        |_| {},
    );
    let r_w4 = execute_scan_with_signals_and_alerts(
        &source,
        &adj_req,
        &targets,
        &AtomicBool::new(false),
        ScanExecutionOptions::default().with_worker_count(4),
        None,
        Some(&bar_alerts),
        |_| {},
    );
    assert_eq!(r_w1.counts.failed, 0);
    assert_eq!(r_w1.matches, r_w4.matches);
    assert_eq!(r_w1.bar_alert_hits, r_w4.bar_alert_hits);
    assert!(r_w1
        .matches
        .iter()
        .any(|m| m.symbol == "ADJ55" && m.rule_id == "gap_up"));
    assert!(r_w1
        .matches
        .iter()
        .any(|m| m.symbol == "500325" && m.rule_id == "gap_up"));
    assert!(r_w1
        .matches
        .iter()
        .any(|m| m.symbol == "ADJ55" && m.rule_id == "candle_marubozu_white_bullish"));
    assert!(!r_w1.matches.iter().any(|m| m.rule_id == "gap_down"));
    assert_eq!(r_w1.bar_alert_hits.len(), 2);

    // Raw mode on the exact same bars sees gap_down (split/rights cliffs) and NO price.close crosses_above ema.5.
    let mut raw_req = adj_req.clone();
    raw_req.evaluation.price_basis = PriceBasisV1::Raw;
    raw_req.evaluation.include_dividend_adjustments = false;
    raw_req.evaluation.include_rights_adjustments = false;
    let raw_report = execute_scan_with_signals_and_alerts(
        &source,
        &raw_req,
        &targets,
        &AtomicBool::new(false),
        ScanExecutionOptions::default(),
        None,
        Some(&bar_alerts),
        |_| {},
    );
    assert!(raw_report.matches.iter().any(|m| m.rule_id == "gap_down"));
    assert!(!raw_report.matches.iter().any(|m| m.rule_id == "gap_up"));
    assert!(raw_report.bar_alert_hits.is_empty());

    // 2. Preset signal (Golden Cross) on canonical Option A adjusted mode.
    let preset_req = parse_native_scan_request_v1(&json!({
        "schemaVersion": 1,
        "requestedRunId": "phase3-adj-preset",
        "universe": {
            "source": "explicitTargets",
            "targets": [{ "exchange": "NSE", "symbol": "ADJ55" }]
        },
        "evaluation": {
            "evaluateHistory": false,
            "lookbackBars": 55,
            "priceBasis": "adjusted",
            "includeDividendAdjustments": false,
            "includeRightsAdjustments": true
        },
        "rules": [{
            "id": "signal_golden_cross",
            "expression": {
                "kind": "crossover",
                "left": { "kind": "indicator", "name": "ema", "period": 20, "input": field("close", 0) },
                "right": { "kind": "indicator", "name": "sma", "period": 50, "input": field("close", 0) }
            }
        }]
    }))
    .expect("preset adjusted req");
    let preset_report = execute_scan(
        &source,
        &preset_req,
        &targets[..1],
        &AtomicBool::new(false),
        ScanExecutionOptions::default(),
        |_| {},
    );
    assert_eq!(preset_report.counts.failed, 0);
    assert_eq!(preset_report.matches.len(), 1);
    assert_eq!(preset_report.matches[0].rule_id, "signal_golden_cross");

    // 3. Custom signal batch on canonical Option A adjusted mode.
    let custom_env = parse_native_custom_signal_envelope(&json!({
        "schemaVersion": 1,
        "requestedRunId": "phase3-adj-custom",
        "universe": {
            "source": "explicitTargets",
            "targets": [{ "exchange": "NSE", "symbol": "ADJ55" }]
        },
        "evaluation": {
            "evaluateHistory": false,
            "lookbackBars": 55,
            "priceBasis": "adjusted",
            "includeDividendAdjustments": false,
            "includeRightsAdjustments": true
        },
        "customSignals": {
            "evaluatorVersion": 1,
            "databaseIdentity": "phase3#1",
            "rules": [{
                "id": "sig1",
                "label": "Golden Signal",
                "conditionType": "crosses_above",
                "seriesA": { "kind": "indicator", "plot": "ema20" },
                "seriesB": { "kind": "indicator", "plot": "sma50" }
            }]
        }
    }))
    .expect("custom envelope");
    let custom_batch: CustomSignalBatch = serde_json::from_value(json!({
        "evaluatorVersion": 1,
        "databaseIdentity": "phase3#1",
        "rules": [{
            "id": "sig1",
            "label": "Golden Signal",
            "conditionType": "crosses_above",
            "seriesA": { "kind": "indicator", "plot": "ema20" },
            "seriesB": { "kind": "indicator", "plot": "sma50" }
        }]
    }))
    .expect("custom batch");
    let custom_report = execute_scan_with_signals_and_alerts(
        &source,
        &custom_env,
        &targets[..1],
        &AtomicBool::new(false),
        ScanExecutionOptions::default(),
        Some(&custom_batch),
        None,
        |_| {},
    );
    assert_eq!(custom_report.counts.failed, 0);
    assert_eq!(custom_report.matches.len(), 1);
    assert_eq!(
        custom_report.matches[0]
            .values
            .as_ref()
            .and_then(|v| v.get("rule_id")),
        Some(&crate::scanner_contract::ScannerScalarValueV1::Text(
            "sig1".to_string()
        ))
    );
}

/// One database with a current target, one per reason why an adjusted file is not used, one
/// without bars and one that cannot be read.
#[test]
fn out_of_date_adjusted_files_are_calculated_and_one_unreadable_target_does_not_stop_the_scan() {
    use super::database_source::ReadOnlyDatabaseSource;
    use super::scan::{ScanReport, TargetStatus};
    use crate::database::adjusted_eod::sync_adjusted_eod_for_folder;
    use crate::database::storage_paths::{adjusted_eod_path, eod_write_path};

    let temp = TempDir::new("adjusted_out_of_date");
    let folder = temp.path();
    let conn = seed_phase3_full_database(folder);
    let names = [
        "ACTION", "BROKEN", "CURRENT", "DAMAGED", "EMPTY", "MISSING", "NEWBAR",
    ];
    for name in names {
        conn.execute(
            "INSERT INTO instruments (symbol, exchange, series, is_active) VALUES (?1, 'NSE', 'EQ', 1)",
            [name],
        )
        .unwrap();
        if name == "EMPTY" {
            continue;
        }
        for (date, close) in [
            ("2025-01-01", 200.0),
            ("2025-01-02", 210.0),
            ("2025-01-03", 105.0),
        ] {
            conn.execute(
                "INSERT INTO eod_prices (symbol, exchange, date, open, high, low, close, volume)
                 VALUES (?1, 'NSE', ?2, ?3, ?3, ?3, ?3, 1000)",
                rusqlite::params![name, date, close],
            )
            .unwrap();
        }
    }
    let targets: Vec<ScanTarget> = names
        .iter()
        .map(|name| ScanTarget {
            exchange: "NSE".to_string(),
            symbol: name.to_string(),
        })
        .collect();
    let mut req = request(PriceBasisV1::Adjusted);
    req.evaluation.include_rights_adjustments = true;
    let scan = |workers: usize| -> ScanReport {
        let source = ReadOnlyDatabaseSource::open(folder.to_path_buf()).expect("open");
        let mut report = execute_scan(
            &source,
            &req,
            &targets,
            &AtomicBool::new(false),
            ScanExecutionOptions::default().with_worker_count(workers),
            |_| {},
        );
        report.duration_ms = 0;
        report.workers_used = 0;
        report.step_times = Default::default();
        report
    };
    let calculated = |report: &ScanReport| -> Vec<String> {
        report
            .calculated_targets
            .iter()
            .map(|target| target.symbol.clone())
            .collect()
    };
    // Without an adjusted store every target with bars is calculated and scanned.
    let without_store = scan(2);
    assert_eq!(without_store.counts.matched, 6);
    assert_eq!(calculated(&without_store).len(), 6);

    sync_adjusted_eod_for_folder(folder, &conn, false).expect("sync");
    let all_current = scan(2);
    assert!(all_current.calculated_targets.is_empty());
    assert_eq!(all_current.matches, without_store.matches);

    conn.execute_batch(
        "INSERT INTO corporate_actions (id, symbol, exchange, effective_date, action_type, factor, adjust_volume, source)
         VALUES (1, 'ACTION', 'NSE', '2025-01-03', 'SPLIT', 2.0, 1, 'TEST');
         INSERT INTO eod_prices (symbol, exchange, date, open, high, low, close, volume)
         VALUES ('NEWBAR', 'NSE', '2025-01-06', 111.5, 111.5, 111.5, 111.5, 1000);",
    )
    .unwrap();
    let damaged = adjusted_eod_path(folder, "NSE", "DAMAGED").unwrap();
    let mut bytes = std::fs::read(&damaged).unwrap();
    bytes[0..4].copy_from_slice(b"BAD!");
    std::fs::write(&damaged, &bytes).unwrap();
    std::fs::remove_file(adjusted_eod_path(folder, "NSE", "MISSING").unwrap()).unwrap();
    let broken = eod_write_path(folder, "NSE", "BROKEN").unwrap();
    std::fs::create_dir_all(broken.parent().unwrap()).unwrap();
    std::fs::write(&broken, b"not a price file").unwrap();

    let mixed = scan(1);
    assert_eq!(mixed, scan(2));
    assert_eq!(mixed, scan(4));
    assert_eq!(
        calculated(&mixed),
        ["ACTION", "DAMAGED", "MISSING", "NEWBAR"]
    );
    for outcome in &mixed.outcomes {
        let expected = match outcome.target.symbol.as_str() {
            "BROKEN" => TargetStatus::Error,
            "EMPTY" => TargetStatus::Skipped,
            _ => TargetStatus::Match,
        };
        assert_eq!(outcome.status, expected, "{}", outcome.target.key());
    }
    assert_eq!((mixed.counts.failed, mixed.counts.skipped), (1, 1));
    let error = mixed
        .diagnostics
        .iter()
        .find(|diagnostic| diagnostic.code == "target-error")
        .expect("the unreadable target is named");
    assert!(error.message.starts_with("NSE:BROKEN: "));
    let new_bar = mixed.matches.iter().find(|item| item.symbol == "NEWBAR");
    assert_eq!(new_bar.unwrap().date, "2025-01-06");

    // The calculated prices are those of the next refresh.
    let source = ReadOnlyDatabaseSource::open(folder.to_path_buf()).expect("open");
    let action = &targets[0];
    let load = || {
        source
            .load_bars(action, None, 10, PriceBasisV1::Adjusted, false, true)
            .unwrap()
    };
    let before = load();
    assert_eq!(before[0].close, 100.0);
    std::fs::remove_file(&broken).unwrap();
    sync_adjusted_eod_for_folder(folder, &conn, false).expect("sync again");
    assert_eq!(before, load());
    let refreshed = scan(2);
    // A sync sees no change in a damaged file of the same size, so it stays calculated.
    assert_eq!(calculated(&refreshed), ["DAMAGED"]);
    let without_broken = |report: &ScanReport| {
        let mut matches = report.matches.clone();
        matches.retain(|item| item.symbol != "BROKEN");
        matches
    };
    assert_eq!(without_broken(&refreshed), without_broken(&mixed));

    // Dividends on or rights off is another basis and is still refused.
    for (div, rights) in [(true, true), (false, false), (true, false)] {
        let mut req = request(PriceBasisV1::Adjusted);
        req.evaluation.include_dividend_adjustments = div;
        req.evaluation.include_rights_adjustments = rights;
        let report = execute_scan(
            &source,
            &req,
            std::slice::from_ref(action),
            &AtomicBool::new(false),
            ScanExecutionOptions::default(),
            |_| {},
        );
        assert_eq!(report.outcomes[0].status, TargetStatus::Error);
    }
}

#[test]
fn phase3_adjusted_preflight_and_scan_skip_empty_zero_bar_targets() {
    use super::database_source::ReadOnlyDatabaseSource;
    use super::scan::TargetStatus;

    let temp = TempDir::new("phase3_empty_target");
    let conn = seed_phase3_full_database(temp.path());
    conn.execute_batch(
        "INSERT INTO instruments (symbol, exchange, series, is_active)
         VALUES ('HASDATA', 'NSE', 'EQ', 1),
                ('EMPTY0', 'NSE', 'EQ', 1);
         INSERT INTO eod_prices (symbol, exchange, date, open, high, low, close, volume)
         VALUES
           ('HASDATA', 'NSE', '2025-01-01', 100.0, 101.0, 99.0, 100.0, 1000),
           ('HASDATA', 'NSE', '2025-01-02', 101.0, 102.0, 100.0, 101.0, 1000);",
    )
    .expect("seed HASDATA and EMPTY0");

    crate::database::adjusted_eod::sync_adjusted_eod_for_folder(temp.path(), &conn, false)
        .expect("sync");
    let pairs = vec![
        ("NSE".to_string(), "HASDATA".to_string()),
        ("NSE".to_string(), "EMPTY0".to_string()),
    ];
    crate::database::adjusted_eod::verify_targets_adjusted_eod_fresh(temp.path(), &conn, &pairs)
        .expect("0-bar EMPTY0 must be skippable in preflight");
    drop(conn);

    let source = ReadOnlyDatabaseSource::open(temp.path().to_path_buf()).expect("open");
    let targets = vec![
        ScanTarget {
            exchange: "NSE".to_string(),
            symbol: "HASDATA".to_string(),
        },
        ScanTarget {
            exchange: "NSE".to_string(),
            symbol: "EMPTY0".to_string(),
        },
    ];
    let mut req = request(PriceBasisV1::Adjusted);
    req.universe.targets = pairs;
    req.evaluation.include_dividend_adjustments = false;
    req.evaluation.include_rights_adjustments = true;

    let report = execute_scan(
        &source,
        &req,
        &targets,
        &AtomicBool::new(false),
        ScanExecutionOptions::default(),
        |_| {},
    );
    assert_eq!(report.counts.targets, 2);
    assert_eq!(report.counts.failed, 0);
    assert_eq!(report.counts.matched, 1);
    assert_eq!(report.counts.skipped, 1);
    assert_eq!(report.outcomes[0].status, TargetStatus::Match);
    assert_eq!(report.outcomes[1].status, TargetStatus::Skipped);
}

/// Times 1, 2 and 4 workers on a COPY of a real database, and prices that are calculated
/// against stored ones. It changes bookkeeping rows of the copy and puts them back, so it
/// refuses a folder without the marker file.
#[test]
#[ignore = "timing on a marked disposable copy; set EOD_SCAN_TIMING_COPY"]
fn scan_worker_timing_on_marked_copy() {
    use super::ast::{parse_native_scan_request_v1, SUPPORTED_PATTERN_IDS};
    use super::database_source::ReadOnlyDatabaseSource;
    use super::scan::ScanMatchRecord;

    let folder =
        PathBuf::from(std::env::var("EOD_SCAN_TIMING_COPY").expect("EOD_SCAN_TIMING_COPY"));
    assert!(
        folder.join("DISPOSABLE_SCAN_TIMING_COPY").is_file(),
        "not a marked copy: {}",
        folder.display()
    );
    let group_size: usize = std::env::var("EOD_SCAN_TIMING_TARGETS")
        .ok()
        .and_then(|value| value.parse().ok())
        .unwrap_or(200);
    let connection = Connection::open(folder.join("market-data.sqlite3")).unwrap();
    let restore = "UPDATE adjusted_eod_sync_state SET raw_fingerprint = substr(raw_fingerprint, 8)
                   WHERE raw_fingerprint LIKE 'timing:%'";
    connection.execute(restore, []).unwrap();

    // The chart patterns of the Daily Scan, on its look-back and price basis.
    let rules: Vec<serde_json::Value> = SUPPORTED_PATTERN_IDS
        .iter()
        .filter(|id| !id.starts_with("candle_"))
        .map(|id| serde_json::json!({ "id": id, "expression": { "kind": "pattern", "id": id } }))
        .collect();
    let req = parse_native_scan_request_v1(&serde_json::json!({
        "schemaVersion": 1,
        "requestedRunId": "worker-timing",
        "universe": { "source": "activeNseEq" },
        "evaluation": {
            "evaluateHistory": false, "lookbackBars": 800, "priceBasis": "adjusted",
            "includeDividendAdjustments": false, "includeRightsAdjustments": true
        },
        "rules": rules
    }))
    .expect("request");
    let all = super::job::resolve_targets(&connection, &req.universe).expect("targets");
    // Three groups spread over the whole list, so each first read finds files not read before.
    let step = (all.len() / (group_size * 3)).max(1);
    let group = |offset: usize| -> Vec<ScanTarget> {
        all.iter()
            .skip(offset)
            .step_by(step * 3)
            .take(group_size)
            .cloned()
            .collect()
    };
    println!(
        "TIMING {} targets, {} per group, {} rules",
        all.len(),
        group(0).len(),
        req.rules.len()
    );

    let run = |label: &str, targets: &[ScanTarget], workers: usize| -> Vec<ScanMatchRecord> {
        let source = ReadOnlyDatabaseSource::open(folder.clone()).expect("open");
        let mut notified = 0;
        let report = execute_scan(
            &source,
            &req,
            targets,
            &AtomicBool::new(false),
            ScanExecutionOptions::default().with_worker_count(workers),
            |progress| notified = progress.completed,
        );
        assert_eq!(notified, targets.len());
        println!(
            "TIMING {label}: workers {} wall {} ms; read {} rules {} ms (sum); matches {} failed {} calculated {}",
            report.workers_used,
            report.duration_ms,
            report.step_times.read_us / 1000,
            report.step_times.rules_us / 1000,
            report.matches.len(),
            report.counts.failed,
            report.calculated_targets.len()
        );
        report.matches
    };
    run("first read", &group(0), 1);
    run("first read", &group(step), 2);
    run("first read", &group(step * 2), 4);
    let targets = group(0);
    let expected = run("read again", &targets, 4);
    for workers in [2, 1, 1, 2, 4] {
        assert_eq!(expected, run("read again", &targets, workers));
    }
    connection
        .execute(
            "UPDATE adjusted_eod_sync_state SET raw_fingerprint = 'timing:' || raw_fingerprint",
            [],
        )
        .unwrap();
    for workers in [2, 4] {
        assert_eq!(expected, run("calculated", &targets, workers));
    }
    connection.execute(restore, []).unwrap();
    // Optional, as "4" or "2,4": the whole list, as one Daily Scan without cache reads it.
    for workers in std::env::var("EOD_SCAN_TIMING_WHOLE")
        .unwrap_or_default()
        .split(',')
        .filter_map(|value| value.trim().parse().ok())
    {
        run("whole list", &all, workers);
    }
}
