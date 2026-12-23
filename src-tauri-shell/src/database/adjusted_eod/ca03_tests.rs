//! CA-03 regression tests. Every instrument, price and failure here is a
//! FIXTURE. Failures are injected through the test-only failpoints; none of
//! this establishes real ownership, production correctness or Windows acceptance.
use std::cell::Cell;
use std::collections::BTreeMap;
use std::rc::Rc;

use super::resilience::{self, failpoint, FailureClass};
use super::tests::{insert_action, insert_instrument, setup_db, write_raw_eod};
use super::*;
use crate::database::price_store_operation_lock::test_price_store_scope;

struct Failpoints;
impl Drop for Failpoints {
    fn drop(&mut self) {
        failpoint::set_write(None);
        failpoint::set_shared(None);
    }
}

fn fail_write(symbol: &'static str, error: &'static str) -> Failpoints {
    failpoint::set_write(Some(Box::new(move |_, candidate| {
        (candidate == symbol).then(|| error.to_string())
    })));
    Failpoints
}

fn three_instruments(folder: &Path) -> Connection {
    let connection = setup_db(folder);
    for (symbol, close) in [("AAA", 100.0), ("TIL", 50.0), ("ZZZ", 20.0)] {
        insert_instrument(&connection, "NSE", symbol, 1);
        write_raw_eod(
            folder,
            "NSE",
            symbol,
            &[(20240101, close, 1_000), (20240102, close + 1.0, 1_100)],
        );
    }
    connection
}

/// SHA-256 of every raw quotation file, by relative path.
fn raw_hashes(folder: &Path) -> BTreeMap<String, String> {
    let mut hashes = BTreeMap::new();
    let root = folder.join("eod_data");
    for exchange in fs::read_dir(&root).unwrap() {
        let exchange = exchange.unwrap();
        for file in fs::read_dir(exchange.path()).unwrap() {
            let file = file.unwrap();
            let bytes = fs::read(file.path()).unwrap();
            hashes.insert(
                format!(
                    "{}/{}",
                    exchange.file_name().to_string_lossy(),
                    file.file_name().to_string_lossy()
                ),
                format!("{:x}", Sha256::digest(&bytes)),
            );
        }
    }
    assert!(!hashes.is_empty());
    hashes
}

fn adjusted_exists(folder: &Path, symbol: &str) -> bool {
    adjusted_eod_path(folder, "NSE", symbol).unwrap().is_file()
}

fn modified(folder: &Path, symbol: &str) -> std::time::SystemTime {
    fs::metadata(adjusted_eod_path(folder, "NSE", symbol).unwrap())
        .unwrap()
        .modified()
        .unwrap()
}

fn settings_rows(connection: &Connection) -> Vec<(String, String)> {
    let mut statement = connection
        .prepare("SELECT key, value FROM settings ORDER BY key")
        .unwrap();
    let rows = statement
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .unwrap()
        .collect::<Result<Vec<_>, _>>()
        .unwrap();
    rows
}

fn coverage_state(folder: &Path, connection: &Connection, symbol: &str) -> String {
    adjusted_eod_coverage_for_folder(folder, connection, "NSE", symbol)
        .unwrap()
        .state
}

#[test]
fn failure_classes_separate_shared_faults_from_single_instruments() {
    for shared in [
        "No space left on device (os error 28)",
        "There is not enough space on the disk. (os error 112)",
        "database or disk is full",
        "Writer ownership was lost",
        "Incorrect database: wrong folder",
        "Too many pending canonical mutations. Review recovery before applying another change.",
    ] {
        assert_eq!(
            resilience::classify(shared),
            FailureClass::SharedInfrastructure,
            "{shared}"
        );
    }
    for blocked in [
        "Conflicting quotations on 2024-01-02 need review",
        "Ambiguous identity for TIL",
    ] {
        assert_eq!(resilience::classify(blocked), FailureClass::Blocked);
    }
    assert_eq!(
        resilience::classify("unexpected end of file"),
        FailureClass::Instrument
    );
}

#[test]
fn one_blocked_til_does_not_stop_other_eligible_instruments() {
    let dir = tempfile::tempdir().unwrap();
    let folder = dir.path();
    let connection = three_instruments(folder);
    let raw_before = raw_hashes(folder);

    let guard = fail_write("TIL", "Conflicting quotations for TIL need review");
    let report = sync_adjusted_eod_for_folder(folder, &connection, false).unwrap();
    assert_eq!(report.symbols_inspected, 3);
    assert_eq!(report.symbols_written, 2);
    assert_eq!(report.symbols_up_to_date, 0);
    assert_eq!(report.symbols_blocked, 1);
    assert_eq!(report.symbols_failed, 0);
    assert_eq!(report.symbols_missing, 1);
    assert_eq!(report.symbols_stale, 0);
    assert_eq!(report.symbols_not_processed, 0);
    assert!(!report.stopped_early);
    assert!(!report.orphan_removal_suppressed);
    assert_eq!(report.issues.len(), 1);
    assert_eq!(report.issues[0].symbol, "TIL");
    assert_eq!(report.issues[0].state, "BLOCKED");
    assert!(adjusted_exists(folder, "AAA") && adjusted_exists(folder, "ZZZ"));
    assert!(!adjusted_exists(folder, "TIL"));

    let status = get_adjusted_eod_status_for_folder(folder, &connection).unwrap();
    assert_eq!(status.synced_count, 2);
    assert_eq!(status.missing_count, 1);
    assert_eq!(status.last_sync_issues.unwrap().blocked_count, 1);
    assert_eq!(coverage_state(folder, &connection, "TIL"), "BLOCKED");
    assert_eq!(coverage_state(folder, &connection, "AAA"), "FRESH");

    // Once the instrument is no longer blocked only TIL is written.
    drop(guard);
    let report = sync_adjusted_eod_for_folder(folder, &connection, false).unwrap();
    assert_eq!(report.symbols_written, 1);
    assert_eq!(report.symbols_up_to_date, 2);
    assert_eq!(report.symbols_blocked, 0);
    let status = get_adjusted_eod_status_for_folder(folder, &connection).unwrap();
    assert!(status.last_sync_issues.unwrap().issues.is_empty());
    assert_eq!(coverage_state(folder, &connection, "TIL"), "FRESH");
    assert_eq!(
        raw_before,
        raw_hashes(folder),
        "raw quotations are untouched"
    );
}

#[test]
fn low_disk_stops_the_run_keeps_leftovers_and_a_later_run_recovers() {
    let dir = tempfile::tempdir().unwrap();
    let folder = dir.path();
    let connection = three_instruments(folder);
    let raw_before = raw_hashes(folder);
    // A leftover adjusted file for an instrument that no longer exists.
    let orphan = adjusted_eod_write_path(folder, "NSE", "GONE").unwrap();
    fs::create_dir_all(orphan.parent().unwrap()).unwrap();
    fs::write(&orphan, b"leftover").unwrap();

    let guard = fail_write("TIL", "No space left on device (os error 28)");
    let report = sync_adjusted_eod_for_folder(folder, &connection, false).unwrap();
    assert!(report.stopped_early);
    assert!(report
        .stop_reason
        .as_deref()
        .unwrap()
        .contains("No space left"));
    assert_eq!(
        report.symbols_written, 1,
        "AAA was finished before the fault"
    );
    assert_eq!(
        report.symbols_not_processed, 2,
        "TIL and ZZZ were not completed"
    );
    assert!(report.orphan_removal_suppressed);
    assert_eq!(report.orphans_removed, 0);
    assert!(
        orphan.is_file(),
        "nothing is removed after an incomplete run"
    );
    assert!(adjusted_exists(folder, "AAA"));
    assert!(!adjusted_exists(folder, "TIL") && !adjusted_exists(folder, "ZZZ"));
    assert_eq!(coverage_state(folder, &connection, "AAA"), "FRESH");
    let recorded = get_adjusted_eod_status_for_folder(folder, &connection)
        .unwrap()
        .last_sync_issues
        .unwrap();
    assert!(recorded.stopped_early);
    assert_eq!(recorded.not_processed_count, 2);

    // Interrupted sync: the next run finishes the rest and repeats nothing.
    drop(guard);
    let aaa_written_at = modified(folder, "AAA");
    let report = sync_adjusted_eod_for_folder(folder, &connection, false).unwrap();
    assert!(!report.stopped_early);
    assert_eq!(report.symbols_up_to_date, 1);
    assert_eq!(report.symbols_written, 2);
    assert_eq!(report.orphans_removed, 1);
    assert!(!orphan.exists());
    assert_eq!(aaa_written_at, modified(folder, "AAA"));
    assert_eq!(raw_before, raw_hashes(folder));
}

#[test]
fn lost_writer_ownership_stops_before_the_next_instrument() {
    let dir = tempfile::tempdir().unwrap();
    let folder = dir.path();
    let connection = three_instruments(folder);
    let calls = Rc::new(Cell::new(0_u32));
    let counter = Rc::clone(&calls);
    // Call 1 is the preflight, call 2 precedes AAA, call 3 precedes TIL.
    failpoint::set_shared(Some(Box::new(move || {
        counter.set(counter.get() + 1);
        (counter.get() >= 3).then(|| "Writer ownership was lost".to_string())
    })));
    let _guard = Failpoints;

    let report = sync_adjusted_eod_for_folder(folder, &connection, false).unwrap();
    assert!(report.stopped_early);
    assert_eq!(
        report.stop_reason.as_deref(),
        Some("Writer ownership was lost")
    );
    assert_eq!(report.symbols_written, 1);
    assert_eq!(report.symbols_not_processed, 2);
    assert!(report.orphan_removal_suppressed);
    assert!(adjusted_exists(folder, "AAA"));
    assert!(!adjusted_exists(folder, "TIL") && !adjusted_exists(folder, "ZZZ"));
}

#[test]
fn incorrect_database_is_refused_before_anything_is_written() {
    let dir = tempfile::tempdir().unwrap();
    let folder = dir.path();
    let _right = three_instruments(folder);
    let other = tempfile::tempdir().unwrap();
    let wrong = setup_db(other.path());

    let error = sync_adjusted_eod_for_folder(folder, &wrong, false).unwrap_err();
    assert!(error.contains("Incorrect database"), "{error}");
    assert!(!folder.join("eod_adjusted").exists());
    assert!(!other.path().join("eod_adjusted").exists());
}

#[test]
fn repeated_unchanged_sync_writes_zero_files_and_no_rows() {
    let dir = tempfile::tempdir().unwrap();
    let folder = dir.path();
    let connection = three_instruments(folder);
    let first = sync_adjusted_eod_for_folder(folder, &connection, false).unwrap();
    assert_eq!(first.symbols_written, 3);
    let times: Vec<_> = ["AAA", "TIL", "ZZZ"]
        .iter()
        .map(|symbol| modified(folder, symbol))
        .collect();
    let settings = settings_rows(&connection);
    let changes: i64 = connection
        .query_row("SELECT total_changes()", [], |row| row.get(0))
        .unwrap();

    for _ in 0..2 {
        let again = sync_adjusted_eod_for_folder(folder, &connection, false).unwrap();
        assert_eq!(again.symbols_written, 0);
        assert_eq!(again.records_written, 0);
        assert_eq!(again.symbols_up_to_date, 3);
        assert_eq!(again.orphans_removed, 0);
    }
    let after: Vec<_> = ["AAA", "TIL", "ZZZ"]
        .iter()
        .map(|symbol| modified(folder, symbol))
        .collect();
    assert_eq!(times, after);
    assert_eq!(settings, settings_rows(&connection));
    assert_eq!(
        changes,
        connection
            .query_row("SELECT total_changes()", [], |row| row.get::<_, i64>(0))
            .unwrap(),
        "an unchanged sync writes no database row"
    );
}

#[test]
fn restart_after_a_crash_between_file_and_bookkeeping_recovers_one_instrument() {
    let dir = tempfile::tempdir().unwrap();
    let folder = dir.path();
    let connection = three_instruments(folder);
    sync_adjusted_eod_for_folder(folder, &connection, false).unwrap();
    // Crash model: the file was replaced but its bookkeeping row was not
    // saved, and a temporary file was left behind.
    delete_sync_state_row(&connection, "NSE", "TIL").unwrap();
    let stray = adjusted_eod_path(folder, "NSE", "TIL")
        .unwrap()
        .with_extension("tmp");
    fs::write(&stray, b"partial").unwrap();

    assert_eq!(coverage_state(folder, &connection, "TIL"), "STALE");
    let context = resolve_instrument_context(&connection, "TIL", "NSE")
        .unwrap()
        .unwrap();
    assert!(
        try_read_fresh_adjusted_price_rows(
            folder,
            &connection,
            &context,
            "1900-01-01",
            "2100-12-31",
            None
        )
        .unwrap()
        .is_none(),
        "a file without matching bookkeeping is never served"
    );

    let report = sync_adjusted_eod_for_folder(folder, &connection, false).unwrap();
    assert_eq!(report.symbols_written, 1);
    assert_eq!(report.symbols_up_to_date, 2);
    assert!(
        !stray.exists(),
        "the temporary file is replaced by the write"
    );
    assert_eq!(coverage_state(folder, &connection, "TIL"), "FRESH");
}

#[test]
fn approval_stands_when_refresh_fails_and_retry_repeats_no_approval() {
    let dir = tempfile::tempdir().unwrap();
    let folder = dir.path();
    let connection = three_instruments(folder);
    sync_adjusted_eod_for_folder(folder, &connection, false).unwrap();
    let raw_before = raw_hashes(folder);

    // FIXTURE ledger row standing in for an action the owner approved.
    let action_id = insert_action(&connection, "NSE", "TIL", "2024-01-02", "SPLIT", 2.0, 1);
    let ledger = |connection: &Connection| -> Vec<(i64, String, f64)> {
        let mut statement = connection
            .prepare("SELECT id, action_type, factor FROM corporate_actions ORDER BY id")
            .unwrap();
        let rows = statement
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        rows
    };
    let approved = ledger(&connection);
    assert_eq!(approved, vec![(action_id, "SPLIT".to_string(), 2.0)]);
    let stale_written_at = modified(folder, "TIL");

    let guard = fail_write("TIL", "simulated write failure");
    let targets = vec![("NSE".to_string(), "TIL".to_string())];
    let report = refresh_adjusted_eod_for_symbols(folder, &connection, &targets).unwrap();
    assert_eq!(report.requested, 1);
    assert_eq!(report.failed, 1);
    assert_eq!(report.written, 0);
    assert_eq!(report.pending_refresh.len(), 1);
    assert_eq!(ledger(&connection), approved, "the approval is not undone");
    assert_eq!(
        coverage_state(folder, &connection, "TIL"),
        "PENDING_REFRESH"
    );
    assert_eq!(stale_written_at, modified(folder, "TIL"));
    let context = resolve_instrument_context(&connection, "TIL", "NSE")
        .unwrap()
        .unwrap();
    assert!(
        try_read_fresh_adjusted_price_rows(
            folder,
            &connection,
            &context,
            "1900-01-01",
            "2100-12-31",
            None
        )
        .unwrap()
        .is_none(),
        "the out-of-date adjusted file is never served"
    );

    // Retry with no targets: only the recorded pending refresh is retried.
    drop(guard);
    let report = retry_adjusted_eod_refresh_for_folder(folder, &connection, None).unwrap();
    assert_eq!(report.requested, 1);
    assert_eq!(report.written, 1);
    assert_eq!(report.failed, 0);
    assert!(report.pending_refresh.is_empty());
    assert_eq!(ledger(&connection), approved, "no approval was repeated");
    assert_eq!(coverage_state(folder, &connection, "TIL"), "FRESH");

    // Idempotent: nothing is pending, nothing is written.
    let written_at = modified(folder, "TIL");
    let report = retry_adjusted_eod_refresh_for_folder(folder, &connection, None).unwrap();
    assert_eq!(report.requested, 0);
    assert_eq!(report.written, 0);
    let report = refresh_adjusted_eod_for_symbols(folder, &connection, &targets).unwrap();
    assert_eq!((report.fresh, report.written), (1, 0));
    assert_eq!(written_at, modified(folder, "TIL"));
    assert_eq!(raw_before, raw_hashes(folder));
}

#[test]
fn routing_version_is_part_of_freshness_and_absent_mapping_changes_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let folder = dir.path();
    let connection = three_instruments(folder);
    sync_adjusted_eod_for_folder(folder, &connection, false).unwrap();
    let policy = default_adjusted_basis_policy();
    let context = resolve_instrument_context(&connection, "TIL", "NSE")
        .unwrap()
        .unwrap();
    let stored = load_sync_state_row(&connection, "NSE", "TIL")
        .unwrap()
        .unwrap();
    assert_eq!(
        stored.ca_fingerprint,
        compute_ca_fingerprint_with_policy(&context.corporate_actions, policy),
        "without a mapping the earlier fingerprint is kept"
    );

    // Any stored routing row for the instrument is a new routing version.
    let key = crate::database::eod_data::read_time_mapping::key("NSE", "TIL");
    connection
        .execute(
            "INSERT INTO settings (key, value) VALUES (?, ?)",
            params![key, "{\"fixture\":1}"],
        )
        .unwrap();
    assert_eq!(coverage_state(folder, &connection, "TIL"), "STALE");
    assert_eq!(coverage_state(folder, &connection, "AAA"), "FRESH");
    let report = sync_adjusted_eod_for_folder(folder, &connection, false).unwrap();
    assert_eq!(report.symbols_written, 1);
    assert_eq!(report.symbols_up_to_date, 2);
    assert_eq!(coverage_state(folder, &connection, "TIL"), "FRESH");

    connection
        .execute(
            "UPDATE settings SET value = ? WHERE key = ?",
            params!["{\"fixture\":2}", key],
        )
        .unwrap();
    assert_eq!(coverage_state(folder, &connection, "TIL"), "STALE");
    connection
        .execute("DELETE FROM settings WHERE key = ?", params![key])
        .unwrap();
    assert_eq!(coverage_state(folder, &connection, "TIL"), "STALE");
    let report = sync_adjusted_eod_for_folder(folder, &connection, false).unwrap();
    assert_eq!(report.symbols_written, 1);
    assert_eq!(coverage_state(folder, &connection, "TIL"), "FRESH");
}

#[test]
fn empty_instrument_list_with_files_on_disk_removes_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let folder = dir.path();
    let connection = three_instruments(folder);
    sync_adjusted_eod_for_folder(folder, &connection, false).unwrap();
    // An instrument list that is unexpectedly empty is not trusted.
    connection
        .execute("UPDATE instruments SET is_active = 0", [])
        .unwrap();
    let report = sync_adjusted_eod_for_folder(folder, &connection, false).unwrap();
    assert_eq!(report.symbols_inspected, 0);
    assert!(report.orphan_removal_suppressed);
    assert_eq!(report.orphans_removed, 0);
    assert!(adjusted_exists(folder, "AAA") && adjusted_exists(folder, "ZZZ"));
}

#[test]
fn canonical_basis_is_split_bonus_demerger_rights_without_dividends() {
    let policy = default_adjusted_basis_policy();
    assert_eq!(policy.basis_key(), "split_bonus_demerger_rights_v1");
    for included in ["SPLIT", "BONUS", "DEMERGER", "RIGHTS"] {
        assert!(policy.includes_action_type(included), "{included}");
    }
    assert!(!policy.includes_action_type("DIVIDEND"));
    assert!(!policy.include_dividends());

    // A dividend row changes neither the canonical fingerprint nor the file.
    let dir = tempfile::tempdir().unwrap();
    let folder = dir.path();
    let connection = three_instruments(folder);
    sync_adjusted_eod_for_folder(folder, &connection, false).unwrap();
    insert_action(&connection, "NSE", "AAA", "2024-01-02", "DIVIDEND", 1.05, 0);
    let report = sync_adjusted_eod_for_folder(folder, &connection, false).unwrap();
    assert_eq!(report.symbols_written, 0);
    assert_eq!(coverage_state(folder, &connection, "AAA"), "FRESH");
}

/// The real TIL shape: one BSE code whose numeric row carries the partly paid
/// ISIN. The identity error is raised while the instrument list is read.
#[test]
fn an_identity_conflict_in_the_instrument_list_blocks_only_that_instrument() {
    let dir = tempfile::tempdir().unwrap();
    let folder = dir.path();
    let connection = setup_db(folder);
    let bars = [(20240101, 50.0, 1_000), (20240102, 51.0, 1_100)];
    for (exchange, symbol) in [
        ("BSE", "505196"),
        ("BSE", "TIL"),
        ("BSE", "ZEE"),
        ("NSE", "AAA"),
    ] {
        insert_instrument(&connection, exchange, symbol, 1);
        write_raw_eod(folder, exchange, symbol, &bars);
    }
    connection
        .execute_batch(
            "UPDATE instruments SET isin='INE806C01018', bse_security_code='505196' WHERE symbol='TIL';
             UPDATE instruments SET isin='IN9806C01016' WHERE symbol='505196';",
        )
        .unwrap();
    let raw_before = raw_hashes(folder);
    // An older adjusted file of the blocked instrument is kept, never pruned.
    let kept = adjusted_eod_write_path(folder, "BSE", "TIL").unwrap();
    fs::create_dir_all(kept.parent().unwrap()).unwrap();
    fs::write(&kept, b"older").unwrap();

    let status = get_adjusted_eod_status_for_folder(folder, &connection).unwrap();
    assert_eq!(status.total_instruments, 4);
    assert_eq!(status.synced_count, 0);
    assert_eq!(status.stale_count, 1);
    assert_eq!(status.missing_count, 3);
    assert_eq!(status.orphan_count, 0);

    let report = sync_adjusted_eod_for_folder(folder, &connection, false).unwrap();
    assert_eq!(report.symbols_inspected, 4);
    assert_eq!(report.symbols_written, 3);
    assert_eq!(report.symbols_blocked, 1);
    assert_eq!(report.symbols_stale, 1);
    assert_eq!(report.symbols_missing, 0);
    assert_eq!(report.symbols_not_processed, 0);
    assert_eq!(report.orphans_removed, 0);
    assert!(!report.stopped_early && !report.orphan_removal_suppressed);
    assert_eq!(report.issues.len(), 1);
    for issue in &report.issues {
        assert_eq!(
            (issue.exchange.as_str(), issue.state.as_str()),
            ("BSE", "BLOCKED")
        );
        assert!(issue
            .reason
            .contains("Conflicting BSE security-code ISIN for 505196"));
    }
    assert!(kept.is_file());
    let blocked = adjusted_eod_coverage_for_folder(folder, &connection, "BSE", "TIL").unwrap();
    assert_eq!(blocked.state, "BLOCKED");
    assert!(blocked.reason.unwrap().contains("505196"));

    // Repeating it writes nothing, and the healthy instruments stay fresh.
    let again = sync_adjusted_eod_for_folder(folder, &connection, false).unwrap();
    assert_eq!((again.symbols_written, again.symbols_up_to_date), (0, 3));
    assert_eq!(again.symbols_blocked, 1);

    // Once the identity is settled the instrument is written like any other.
    connection
        .execute("UPDATE instruments SET isin=NULL WHERE symbol='505196'", [])
        .unwrap();
    let settled = sync_adjusted_eod_for_folder(folder, &connection, false).unwrap();
    assert_eq!(settled.symbols_blocked, 0);
    assert!(settled.symbols_written >= 1);
    assert_eq!(raw_before, raw_hashes(folder));
}

/// One newer bar for AAA, as a daily update would add.
fn append_newer_bar(folder: &Path) {
    write_raw_eod(
        folder,
        "NSE",
        "AAA",
        &[
            (20240101, 100.0, 1_000),
            (20240102, 101.0, 1_100),
            (20240103, 102.0, 1_200),
        ],
    );
}

fn served_rows(folder: &Path, connection: &Connection, symbol: &str) -> Option<usize> {
    let context = resolve_instrument_context(connection, symbol, "NSE")
        .unwrap()
        .unwrap();
    try_read_fresh_adjusted_price_rows(
        folder,
        connection,
        &context,
        "1900-01-01",
        "2100-12-31",
        None,
    )
    .unwrap()
    .map(|rows| rows.len())
}

#[test]
fn refresh_after_update_waits_for_the_update_and_reports_start_and_end() {
    let _test_scope = test_price_store_scope();
    let dir = tempfile::tempdir().unwrap();
    let folder = dir.path();
    let connection = three_instruments(folder);
    sync_adjusted_eod_for_folder(folder, &connection, false).unwrap();

    let update =
        try_acquire_price_store_operation(PriceStoreOperationKind::BatchIngestionWrite).unwrap();
    append_newer_bar(folder);
    let raw_before = raw_hashes(folder);
    let (sender, events) = std::sync::mpsc::channel();
    let background = {
        let folder = folder.to_path_buf();
        std::thread::spawn(move || {
            run_adjusted_refresh_after_update(&folder, &mut |event| sender.send(event).unwrap())
        })
    };
    // The update still holds the permit: nothing starts, and the changed
    // instrument reads as stale instead of being served.
    assert!(events.recv_timeout(Duration::from_millis(100)).is_err());
    assert_eq!(coverage_state(folder, &connection, "AAA"), "STALE");
    assert_eq!(served_rows(folder, &connection, "AAA"), None);
    assert_eq!(served_rows(folder, &connection, "ZZZ"), Some(2));

    drop(update);
    let report = background.join().unwrap().unwrap().unwrap();
    assert_eq!((report.symbols_written, report.symbols_up_to_date), (1, 2));
    let events: Vec<AdjustedEodRefreshEvent> = events.iter().collect();
    let (first, last) = (events.first().unwrap(), events.last().unwrap());
    assert_eq!((first.state, first.total), ("running", 0));
    assert_eq!(
        (last.state, last.processed, last.total),
        ("complete", 3, 3),
        "{last:?}"
    );
    assert!(last.message.contains("1 updated, 2 already current"));
    assert_eq!(served_rows(folder, &connection, "AAA"), Some(3));
    assert_eq!(raw_before, raw_hashes(folder));
}

#[test]
fn refresh_after_update_reports_failure_and_the_next_sync_finishes_it() {
    let _test_scope = test_price_store_scope();
    let dir = tempfile::tempdir().unwrap();
    let folder = dir.path();
    let connection = three_instruments(folder);

    // No adjusted store: nothing is created and nothing is reported.
    let mut events = Vec::new();
    assert!(run_adjusted_refresh_after_update(folder, &mut |event| events.push(event)).is_none());
    assert!(events.is_empty() && !adjusted_eod_store_initialized(folder));

    sync_adjusted_eod_for_folder(folder, &connection, false).unwrap();
    append_newer_bar(folder);
    let guard = fail_write("AAA", "No space left on device (os error 28)");
    let report = run_adjusted_refresh_after_update(folder, &mut |event| events.push(event))
        .unwrap()
        .unwrap();
    assert!(report.stopped_early);
    let last = events.last().unwrap();
    assert_eq!(last.state, "failed");
    assert!(last.message.contains("No space left on device"));
    assert_eq!(served_rows(folder, &connection, "AAA"), None);

    drop(guard);
    let report = sync_adjusted_eod_for_folder(folder, &connection, false).unwrap();
    assert_eq!(report.symbols_written, 1);
    assert_eq!(served_rows(folder, &connection, "AAA"), Some(3));
}

#[test]
fn a_late_write_from_an_older_view_is_stale_not_served() {
    let dir = tempfile::tempdir().unwrap();
    let folder = dir.path();
    let connection = three_instruments(folder);
    sync_adjusted_eod_for_folder(folder, &connection, false).unwrap();
    let older = resolve_instrument_context(&connection, "AAA", "NSE")
        .unwrap()
        .unwrap();

    insert_action(&connection, "NSE", "AAA", "2024-01-02", "SPLIT", 2.0, 1);
    let targets = [("NSE".to_string(), "AAA".to_string())];
    refresh_adjusted_eod_for_symbols(folder, &connection, &targets).unwrap();
    assert_eq!(served_rows(folder, &connection, "AAA"), Some(2));

    // A long sync that read the instrument before the split finishes last.
    let mode = get_price_storage_mode(&connection).unwrap();
    sync_symbol_with_context_single_with_policy(
        folder,
        &connection,
        mode,
        &older,
        true,
        default_adjusted_basis_policy(),
    )
    .unwrap();
    assert_eq!(coverage_state(folder, &connection, "AAA"), "STALE");
    assert_eq!(served_rows(folder, &connection, "AAA"), None);
}

/// Times the refresh of one daily update on a COPY of a real database:
/// 8,518 stale instruments, the number the update of 23 December 2026 rewrote.
/// It writes to the copy, so it refuses a folder without the marker file.
#[test]
#[ignore = "timing on a marked disposable copy; set EOD_ADJUSTED_TIMING_COPY"]
fn daily_refresh_timing_on_marked_copy() {
    const STALE: usize = 8_518;
    let folder = std::path::PathBuf::from(
        std::env::var("EOD_ADJUSTED_TIMING_COPY").expect("EOD_ADJUSTED_TIMING_COPY"),
    );
    assert!(
        folder.join("DISPOSABLE_ADJUSTED_TIMING_COPY").is_file(),
        "not a marked copy: {}",
        folder.display()
    );
    let _test_scope = test_price_store_scope();
    let connection = open_connection_for_folder(&folder, false).unwrap();
    let marked = connection
        .execute(
            "UPDATE adjusted_eod_sync_state SET raw_fingerprint = 'timing'
             WHERE (exchange, symbol) IN (
               SELECT exchange, symbol FROM adjusted_eod_sync_state
               ORDER BY symbol, exchange LIMIT ?)",
            [STALE as i64],
        )
        .unwrap();
    assert_eq!(marked, STALE);
    drop(connection);

    // As in the update: it starts the refresh, releases the permit and returns.
    let update =
        try_acquire_price_store_operation(PriceStoreOperationKind::BatchIngestionWrite).unwrap();
    let started = Instant::now();
    let background = {
        let folder = folder.clone();
        std::thread::spawn(move || {
            let mut events = 0_u32;
            let result = run_adjusted_refresh_after_update(&folder, &mut |_| events += 1);
            (result, events)
        })
    };
    drop(update);
    let update_waits = started.elapsed();
    let (result, events) = background.join().unwrap();
    let refresh_took = started.elapsed();
    let report = result.unwrap().unwrap();
    println!(
        "TIMING update waits now {} ms; before this change it waited for the whole refresh: {} ms; written {}, up to date {}, blocked {}, failed {}, events {}",
        update_waits.as_millis(),
        refresh_took.as_millis(),
        report.symbols_written,
        report.symbols_up_to_date,
        report.symbols_blocked,
        report.symbols_failed,
        events
    );
    assert!(report.symbols_written as usize >= STALE && !report.stopped_early);
}
