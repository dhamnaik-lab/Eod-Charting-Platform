//! Adjusted price files with the symbol rules of the India plugins.
use super::*;
use crate::database::binary_eod::{BinaryEodFile, EodRecord, DEFAULT_SCALE};
use crate::database::prepare_database_connection;
use crate::database::storage_paths::{adjusted_eod_write_path, eod_write_path};
use rusqlite::{params, Connection};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

fn setup_db(folder: &Path) -> Connection {
    let db_file = folder.join(crate::database::DATABASE_FILE_NAME);
    let connection = Connection::open(&db_file).unwrap();
    prepare_database_connection(&connection).unwrap();
    connection
}

fn insert_instrument(connection: &Connection, exchange: &str, symbol: &str, is_active: i64) {
    connection
        .execute(
            "INSERT INTO instruments (symbol, exchange, name, is_active) VALUES (?, ?, ?, ?)",
            params![symbol, exchange, symbol, is_active],
        )
        .unwrap();
}

fn write_raw_eod(folder: &Path, exchange: &str, symbol: &str, bars: &[(u32, f64, u64)]) {
    let path = eod_write_path(folder, exchange, symbol).unwrap();
    let mut records: Vec<EodRecord> = bars
        .iter()
        .enumerate()
        .map(|(idx, &(date, close, volume))| {
            let scaled = (close * DEFAULT_SCALE as f64).round() as i64;
            let prev_close = if idx == 0 {
                0
            } else {
                (bars[idx - 1].1 * DEFAULT_SCALE as f64).round() as i64
            };
            EodRecord {
                date,
                flags: 0,
                open: scaled,
                high: (close * 1.02 * DEFAULT_SCALE as f64).round() as i64,
                low: (close * 0.98 * DEFAULT_SCALE as f64).round() as i64,
                close: scaled,
                prev_close,
                volume,
                oi: 0,
            }
        })
        .collect();
    BinaryEodFile::write_all(path, symbol, exchange, DEFAULT_SCALE, &mut records).unwrap();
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
