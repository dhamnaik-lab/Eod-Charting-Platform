//! CA-06 tests on a generated dataset. Every instrument, price and notice is
//! a FIXTURE written into a temporary folder. Timings printed here are from
//! the machine that ran the test and say nothing about production hardware.
use super::*;
use crate::database::binary_eod::{EodRecord, DEFAULT_SCALE};
use crate::database::prepare_database_connection;
use crate::database::storage_paths::eod_write_path;
use std::time::Instant;

fn write_bars(folder: &Path, symbol: &str, bars: &[(u32, f64)]) {
    let path = eod_write_path(folder, "NSE", symbol).unwrap();
    let mut records: Vec<EodRecord> = bars
        .iter()
        .enumerate()
        .map(|(index, (date, close))| {
            let scaled = (close * DEFAULT_SCALE as f64).round() as i64;
            EodRecord {
                date: *date,
                flags: 0,
                open: scaled,
                high: scaled,
                low: scaled,
                close: scaled,
                prev_close: if index == 0 {
                    0
                } else {
                    (bars[index - 1].1 * DEFAULT_SCALE as f64).round() as i64
                },
                volume: 1_000,
                oi: 0,
            }
        })
        .collect();
    BinaryEodFile::write_all(path, symbol, "NSE", DEFAULT_SCALE, &mut records).unwrap();
}

/// Bars for June 2026 with a 1:2 price step on 15 June.
fn split_bars(extra_day: bool) -> Vec<(u32, f64)> {
    let mut bars: Vec<(u32, f64)> = (1..=12).map(|day| (20260600 + day, 100.0)).collect();
    bars.extend((15..=19).map(|day| (20260600 + day, 50.0)));
    if extra_day {
        bars.push((20260622, 50.0));
    }
    bars
}

fn database(folder: &Path, instruments: usize) -> Connection {
    let connection = Connection::open(folder.join(crate::database::DATABASE_FILE_NAME)).unwrap();
    prepare_database_connection(&connection).unwrap();
    connection
        .execute_batch(
            "CREATE TABLE IF NOT EXISTS corporate_action_history_metadata(
               singleton_id INTEGER PRIMARY KEY, database_instance_id TEXT);
             INSERT OR IGNORE INTO corporate_action_history_metadata(singleton_id, database_instance_id)
               VALUES (1, 'fixture-db');
             UPDATE corporate_action_history_metadata SET database_instance_id='fixture-db'
               WHERE singleton_id=1 AND trim(COALESCE(database_instance_id,''))='';",
        )
        .unwrap();
    for index in 0..instruments {
        let symbol = format!("FIX{index:04}");
        connection
            .execute(
                "INSERT INTO instruments (symbol, exchange, name, isin, is_active)
                 VALUES (?1, 'NSE', ?1, ?2, 1)",
                params![symbol, format!("INE{index:06}01")],
            )
            .unwrap();
        write_bars(folder, &symbol, &split_bars(false));
        connection
            .execute(
                "INSERT INTO corporate_action_imports
                   (dedupe_key, exchange, source, symbol, isin, company_name, purpose_raw, ex_date,
                    action_type, factor, parse_status, review_status, imported_at)
                 VALUES (?1, 'NSE', 'NSE_API', ?2, ?3, ?2, 'Face Value Split From Rs 10 To Rs 5',
                         '2026-06-15', 'SPLIT', 2.0, 'PARSED', 'PENDING', '2026-06-01 00:00:00')",
                params![
                    format!("fixture-{index}"),
                    symbol,
                    format!("INE{index:06}01")
                ],
            )
            .unwrap();
    }
    connection
}

fn import_ids(connection: &Connection) -> Vec<i64> {
    let mut statement = connection
        .prepare("SELECT id FROM corporate_action_imports ORDER BY id")
        .unwrap();
    let ids = statement
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<Result<Vec<i64>, _>>()
        .unwrap();
    ids
}

fn scan(connection: &Connection, folder: &Path, ids: &[i64]) {
    for batch in ids.chunks(500) {
        run_corporate_action_scan_internal(
            connection,
            folder,
            Some(&CorporateActionScanInput {
                scope: Some("official_imports".into()),
                import_ids: Some(batch.to_vec()),
            }),
        )
        .unwrap();
    }
}

/// The decision each import currently has, without ids or timestamps.
fn decisions(connection: &Connection, ids: &[i64]) -> Vec<String> {
    let mut all = Vec::new();
    for batch in ids.chunks(500) {
        let mut rows = list_latest_completed_official_scan_results(connection, batch)
            .unwrap()
            .results;
        rows.sort_by_key(|row| row.corporate_action_import_id);
        all.extend(rows.into_iter().map(|row| {
            format!(
                "{:?}|{:?}|{}|{}|{:?}|{:?}|{:?}|{:?}|{:?}|{:?}|{:?}|{:?}|{:?}|{:?}",
                row.corporate_action_import_id,
                row.symbol,
                row.exchange,
                row.scan_status,
                row.prev_trade_date,
                row.ex_trade_date,
                row.prev_close,
                row.ex_open,
                row.ex_close,
                row.expected_factor,
                row.actual_open_factor,
                row.actual_close_factor,
                row.confidence,
                row.message
            )
        }));
    }
    let mut rows = Vec::new();
    for batch in ids.chunks(100) {
        rows.extend(read_import_rows_by_ids(connection, batch).unwrap());
    }
    all.extend(rows.into_iter().map(|row| {
        format!(
            "{}|{}|{}|{:?}|{:?}",
            row.id,
            row.review_status,
            row.parse_status,
            row.factor,
            row.approved_corporate_action_id
        )
    }));
    all
}

fn reasons(plan: &ValidationPlan) -> Vec<(i64, Vec<Reason>)> {
    plan.recompute
        .iter()
        .map(|item| (item.import_id, item.reasons.clone()))
        .collect()
}

/// Scan what the plan says, record it, and return the plan.
fn incremental_pass(connection: &Connection, folder: &Path, ids: &[i64]) -> ValidationPlan {
    let planned = plan(connection, folder, ids, false).unwrap();
    let todo: Vec<i64> = planned
        .recompute
        .iter()
        .map(|item| item.import_id)
        .collect();
    if !todo.is_empty() {
        scan(connection, folder, &todo);
        record(connection, folder, &todo).unwrap();
    }
    planned
}

#[test]
fn incremental_and_full_checks_reach_identical_decisions_and_lose_no_invalidation() {
    let dir = tempfile::tempdir().unwrap();
    let folder = dir.path();
    let connection = database(folder, 8);
    let ids = import_ids(&connection);
    assert_eq!(ids.len(), 8);

    // Cold: nothing is known, everything is checked.
    let cold = incremental_pass(&connection, folder, &ids);
    assert_eq!((cold.reused, cold.recomputed, cold.failed), (0, 8, 0));
    assert!(reasons(&cold)
        .iter()
        .all(|(_, reasons)| reasons == &vec![Reason::NoCheckpoint]));

    // Warm, unchanged: nothing is checked again and nothing is written.
    let changes: i64 = connection
        .query_row("SELECT total_changes()", [], |row| row.get(0))
        .unwrap();
    let warm = plan(&connection, folder, &ids, false).unwrap();
    assert_eq!((warm.reused, warm.recomputed, warm.blocked), (8, 0, 0));
    assert_eq!(
        changes,
        connection
            .query_row("SELECT total_changes()", [], |row| row.get::<_, i64>(0))
            .unwrap(),
        "planning is read-only"
    );

    let symbol_of = |id: i64| -> String {
        connection
            .query_row(
                "SELECT symbol FROM corporate_action_imports WHERE id=?",
                [id],
                |row| row.get(0),
            )
            .unwrap()
    };

    // 1. One new quotation for one instrument.
    write_bars(folder, &symbol_of(ids[0]), &split_bars(true));
    // 2. A late source revision for another.
    connection
        .execute(
            "INSERT INTO corporate_action_import_evidence (import_id, source_code, captured_at)
             VALUES (?, 'NSE_API', '2026-06-20 00:00:00')",
            [ids[1]],
        )
        .unwrap();
    // 3. A renamed symbol.
    connection
        .execute(
            "INSERT INTO instrument_identity_history
               (exchange, old_symbol, new_symbol, effective_date, change_type, source)
             VALUES ('NSE', ?, 'FIXRENAMED', '2026-07-01', 'SYMBOL_CHANGE', 'FIXTURE')",
            [symbol_of(ids[2])],
        )
        .unwrap();
    // 4. A paired event on the same day.
    connection
        .execute(
            "INSERT INTO corporate_action_imports
               (dedupe_key, exchange, source, symbol, purpose_raw, ex_date, action_type,
                parse_status, review_status, imported_at)
             VALUES ('fixture-pair', 'NSE', 'NSE_API', ?, 'Annual General Meeting', '2026-06-15',
                     'OTHER', 'NEEDS_REVIEW', 'PENDING', '2026-06-01 00:00:00')",
            [symbol_of(ids[3])],
        )
        .unwrap();
    // 5. A saved and then revoked action in the ledger.
    connection
        .execute(
            "INSERT INTO corporate_actions (symbol, exchange, effective_date, action_type, factor)
             VALUES (?, 'NSE', '2026-06-15', 'BONUS', 3.0)",
            [symbol_of(ids[4])],
        )
        .unwrap();
    // 6. Changed terms.
    connection
        .execute(
            "UPDATE corporate_action_imports SET factor=5.0,
               purpose_raw='Face Value Split From Rs 10 To Rs 2' WHERE id=?",
            [ids[5]],
        )
        .unwrap();

    let planned = plan(&connection, folder, &ids, false).unwrap();
    assert_eq!(
        reasons(&planned),
        vec![
            (ids[0], vec![Reason::PriceWindowChanged]),
            (ids[1], vec![Reason::SourceRevised]),
            (ids[2], vec![Reason::IdentityChanged]),
            (ids[3], vec![Reason::ComponentSetChanged]),
            (ids[4], vec![Reason::LedgerChanged]),
            (ids[5], vec![Reason::TermsChanged]),
        ],
        "each change invalidates exactly its own import, with its reason"
    );
    assert_eq!(planned.reuse, vec![ids[6], ids[7]]);

    // Incremental: only the six changed imports are checked again.
    let incremental = incremental_pass(&connection, folder, &ids);
    assert_eq!((incremental.reused, incremental.recomputed), (2, 6));
    let after_incremental = decisions(&connection, &ids);

    // Full recheck on the same data: every decision is identical.
    let full = plan(&connection, folder, &ids, true).unwrap();
    assert_eq!((full.reused, full.recomputed), (0, 8));
    assert!(reasons(&full)
        .iter()
        .all(|(_, reasons)| reasons == &vec![Reason::FullRecheckRequested]));
    scan(&connection, folder, &ids);
    assert_eq!(after_incremental, decisions(&connection, &ids));

    // The full scan replaced the stored results, so old checkpoints no longer
    // match until they are recorded again.
    let stale = plan(&connection, folder, &ids, false).unwrap();
    assert_eq!(stale.reused, 0);
    assert!(reasons(&stale)
        .iter()
        .all(|(_, reasons)| reasons == &vec![Reason::StoredResultMissing]));
    record(&connection, folder, &ids).unwrap();
    assert_eq!(plan(&connection, folder, &ids, false).unwrap().reused, 8);
}

#[test]
fn untrusted_or_foreign_checkpoints_are_never_reused() {
    let dir = tempfile::tempdir().unwrap();
    let folder = dir.path();
    let connection = database(folder, 3);
    let ids = import_ids(&connection);
    incremental_pass(&connection, folder, &ids);
    assert_eq!(plan(&connection, folder, &ids, false).unwrap().reused, 3);

    // An unknown import id is counted, not fatal.
    let mut with_unknown = ids.clone();
    with_unknown.push(999_999);
    let planned = plan(&connection, folder, &with_unknown, false).unwrap();
    assert_eq!((planned.reused, planned.failed), (3, 1));

    let original: String = connection
        .query_row(
            "SELECT database_instance_id FROM corporate_action_history_metadata WHERE singleton_id=1",
            [],
            |row| row.get(0),
        )
        .unwrap();
    // Checkpoints recorded for another database are ignored.
    connection
        .execute(
            "UPDATE corporate_action_history_metadata SET database_instance_id='another-db'",
            [],
        )
        .unwrap();
    let planned = plan(&connection, folder, &ids, false).unwrap();
    assert_eq!(planned.reused, 0);

    // Without a database identity nothing is reused and nothing is recorded.
    connection
        .execute(
            "UPDATE corporate_action_history_metadata SET database_instance_id=''",
            [],
        )
        .unwrap();
    let planned = plan(&connection, folder, &ids, false).unwrap();
    assert_eq!((planned.reused, planned.blocked), (0, 3));
    assert_eq!(record(&connection, folder, &ids).unwrap().recorded, 0);

    // A damaged checkpoint row is the same as no checkpoint.
    connection
        .execute(
            "UPDATE corporate_action_history_metadata SET database_instance_id=?",
            [&original],
        )
        .unwrap();
    assert_eq!(plan(&connection, folder, &ids, false).unwrap().reused, 3);
    connection
        .execute(
            "UPDATE settings SET value='{not json' WHERE key=?",
            [CHECKPOINTS_KEY],
        )
        .unwrap();
    assert_eq!(plan(&connection, folder, &ids, false).unwrap().reused, 0);

    assert!(plan(&connection, folder, &[], false).is_err());
    assert!(plan(&connection, folder, &[1, 1], false).is_err());
}

/// Cold and warm preparation on a generated dataset. The printed line is the
/// measurement; the assertions only require that the warm pass repeats no check.
#[test]
fn generated_dataset_benchmark_cold_then_warm() {
    // Kept small by default so the suite stays quick. Set
    // CA06_BENCH_INSTRUMENTS for a larger measured run.
    let instruments: usize = std::env::var("CA06_BENCH_INSTRUMENTS")
        .ok()
        .and_then(|value| value.parse().ok())
        .filter(|count| (10..=5000).contains(count))
        .unwrap_or(60);
    let dir = tempfile::tempdir().unwrap();
    let folder = dir.path();
    let connection = database(folder, instruments);
    let ids = import_ids(&connection);

    let started = Instant::now();
    let cold = incremental_pass(&connection, folder, &ids);
    let cold_seconds = started.elapsed().as_secs_f64();
    assert_eq!((cold.reused, cold.recomputed), (0, instruments));

    let started = Instant::now();
    let warm = incremental_pass(&connection, folder, &ids);
    // A warm pass still loads the stored results it reuses.
    let reused_rows = decisions(&connection, &warm.reuse).len();
    let warm_seconds = started.elapsed().as_secs_f64();
    assert_eq!(
        (warm.reused, warm.recomputed, warm.blocked, warm.failed),
        (instruments, 0, 0, 0)
    );
    assert_eq!(reused_rows, instruments * 2);

    // One new quotation: exactly one import is checked again.
    let symbol: String = connection
        .query_row(
            "SELECT symbol FROM corporate_action_imports WHERE id=?",
            [ids[7]],
            |row| row.get(0),
        )
        .unwrap();
    write_bars(folder, &symbol, &split_bars(true));
    let started = Instant::now();
    let one = incremental_pass(&connection, folder, &ids);
    let one_seconds = started.elapsed().as_secs_f64();
    assert_eq!((one.reused, one.recomputed), (instruments - 1, 1));

    println!(
        "CA06_BENCH instruments={instruments} cold_seconds={cold_seconds:.3} cold_recomputed={} \
         warm_seconds={warm_seconds:.3} warm_reused={} warm_recomputed={} \
         one_change_seconds={one_seconds:.3} one_change_recomputed={} blocked={} failed={}",
        cold.recomputed, warm.reused, warm.recomputed, one.recomputed, warm.blocked, warm.failed
    );
}
