//! The plugin's search for stored dates, run on price files of the app's own writer.
use crate::database::binary_eod::{
    BinaryEodFile, EodRecord, DEFAULT_SCALE, HEADER_SIZE, RECORD_SIZE,
};
use eod_plugin_india_bhavcopy::stored_dates::*;
use rusqlite::{Connection, OpenFlags};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Instant;

#[test]
fn bhavperf01_calendar_cache_drops_stale_file_membership() {
    let fixture = tempfile::tempdir().unwrap();
    let folder = fixture.path().join("eod_data/NSE");
    fs::create_dir_all(&folder).unwrap();
    let path = folder.join("AAA.eod");
    let record = |date| EodRecord {
        date,
        flags: 0,
        open: 100,
        high: 100,
        low: 100,
        close: 100,
        prev_close: 100,
        volume: 1,
        oi: 0,
    };
    let mut records = vec![record(20260805), record(20260807)];
    BinaryEodFile::write_all(&path, "AAA", "NSE", DEFAULT_SCALE, &mut records).unwrap();
    let dates = [20260805, 20260806, 20260807];
    let mut cache = HashMap::new();
    assert_eq!(
        calendar_file_presence(fixture.path(), "NSE", "AAA", &dates, 0, &mut cache, true),
        Some(true)
    );
    assert_eq!(
        calendar_file_presence(fixture.path(), "NSE", "AAA", &dates, 1, &mut cache, true),
        Some(false)
    );
    // Change length deterministically, even on a filesystem with coarse mtime.
    let mut records = vec![record(20260805), record(20260806), record(20260807)];
    BinaryEodFile::write_all(&path, "AAA", "NSE", DEFAULT_SCALE, &mut records).unwrap();
    assert_eq!(
        calendar_file_presence(fixture.path(), "NSE", "AAA", &dates, 1, &mut cache, true),
        Some(true)
    );
    fs::remove_file(&path).unwrap();
    assert_eq!(
        calendar_file_presence(fixture.path(), "NSE", "AAA", &dates, 1, &mut cache, true),
        None
    );
}

fn bhavperf02_test_record(date: u32) -> EodRecord {
    EodRecord {
        date,
        flags: 0,
        open: 100,
        high: 100,
        low: 100,
        close: 100,
        prev_close: 100,
        volume: 1,
        oi: 0,
    }
}

#[test]
fn bhavperf02_buffered_search_matches_legacy_on_gaps_and_bad_order() {
    let fixture = tempfile::tempdir().unwrap();
    let path = fixture.path().join("AAA.eod");
    let mut records =
        [20251201, 20251202, 20251205, 20251208, 20251231].map(bhavperf02_test_record);
    BinaryEodFile::write_all(&path, "AAA", "NSE", DEFAULT_SCALE, &mut records).unwrap();
    let dates = [
        20251130, 20251201, 20251203, 20251205, 20251207, 20251208, 20251231, 20260101,
    ];
    let compare = || {
        let (binary, mut handle) = BinaryEodFile::open_with_read_handle(&path).unwrap();
        let count = binary.header.record_count as usize;
        assert!(read_calendar_buffer(&mut handle, count).is_some());
        let old = calendar_file_presence_results(&mut handle, count, &dates, false);
        let new = calendar_file_presence_results(&mut handle, count, &dates, true);
        assert_eq!(old, new);
        new
    };
    assert_eq!(
        compare(),
        vec![
            Some(false),
            Some(true),
            Some(false),
            Some(true),
            Some(false),
            Some(true),
            Some(true),
            Some(false)
        ]
    );
    // Unsorted/duplicate dates must not change the established search outcome.
    let mut bytes = fs::read(&path).unwrap();
    bytes[HEADER_SIZE + RECORD_SIZE..HEADER_SIZE + RECORD_SIZE + 4]
        .copy_from_slice(&20251231_u32.to_le_bytes());
    bytes[HEADER_SIZE + 2 * RECORD_SIZE..HEADER_SIZE + 2 * RECORD_SIZE + 4]
        .copy_from_slice(&20251201_u32.to_le_bytes());
    fs::write(&path, bytes).unwrap();
    compare();
}

#[test]
fn bhavperf02_oversize_and_short_read_preserve_fallback() {
    let fixture = tempfile::tempdir().unwrap();
    let path = fixture.path().join("AAA.eod");
    let mut records = [20251201, 20251205, 20251208].map(bhavperf02_test_record);
    BinaryEodFile::write_all(&path, "AAA", "NSE", DEFAULT_SCALE, &mut records).unwrap();
    let (_, mut handle) = BinaryEodFile::open_with_read_handle(&path).unwrap();
    assert!(read_calendar_buffer(&mut handle, usize::MAX).is_none());
    assert!(
        read_calendar_buffer(&mut handle, MAX_CALENDAR_BUFFER_BYTES / RECORD_SIZE + 1).is_none()
    );
    drop(handle);
    // Keep the final date bytes readable but truncate the final full record.
    fs::OpenOptions::new()
        .write(true)
        .open(&path)
        .unwrap()
        .set_len((HEADER_SIZE + 2 * RECORD_SIZE + 4) as u64)
        .unwrap();
    let (_, mut handle) = BinaryEodFile::open_with_read_handle(&path).unwrap();
    assert!(read_calendar_buffer(&mut handle, 3).is_none());
    let dates = [20251201, 20251203, 20251208];
    let expected = calendar_file_presence_results(&mut handle, 3, &dates, false);
    assert_eq!(expected, vec![Some(true), Some(false), None]);
    assert_eq!(
        calendar_file_presence_results(&mut handle, 3, &dates, true),
        expected
    );
}

#[test]
fn bhavperf02_index_candidate_order_and_errors_are_equivalent() {
    let fixture = tempfile::tempdir().unwrap();
    let folder = fixture.path().join("eod_data/NSE");
    fs::create_dir_all(&folder).unwrap();
    let index = Connection::open_in_memory().unwrap();
    index.execute_batch("CREATE TABLE eod_binary_state(exchange TEXT,symbol TEXT,record_count INTEGER,first_date INTEGER,last_date INTEGER); INSERT INTO eod_binary_state VALUES ('NSE','AAA',2,20251201,20251208),('NSE','BBB',2,20251201,20251208)").unwrap();
    let mut a = [20251201, 20251208].map(bhavperf02_test_record);
    let mut b = [20251206, 20251207].map(bhavperf02_test_record);
    BinaryEodFile::write_all(folder.join("AAA.eod"), "AAA", "NSE", DEFAULT_SCALE, &mut a).unwrap();
    BinaryEodFile::write_all(folder.join("BBB.eod"), "BBB", "NSE", DEFAULT_SCALE, &mut b).unwrap();
    let dates = ["2025-12-01", "2025-12-06", "2025-12-07", "2025-12-08"].map(str::to_string);
    let compare = || {
        let old =
            calendar_contradiction_dates_in_index(fixture.path(), &index, "NSE", &dates, false);
        let new =
            calendar_contradiction_dates_in_index(fixture.path(), &index, "NSE", &dates, true);
        assert_eq!(old, new);
        new
    };
    assert_eq!(compare().len(), 4);
    fs::remove_file(folder.join("AAA.eod")).unwrap();
    compare();
    BinaryEodFile::write_all(
        folder.join("AAA.eod"),
        "WRONG",
        "NSE",
        DEFAULT_SCALE,
        &mut a,
    )
    .unwrap();
    compare();
}

// Explicit operator-only read-only benchmark. Ordinary test runs never access
// New Database. The runner supplies an exact copied sidecar under project tmp.
#[test]
#[ignore = "operator-only read-only New Database calendar A/B benchmark"]
fn bhavperf02_calendar_read_only_benchmark() {
    let root = Path::new(r"E:\TA Projects\EOD Charting Platform");
    let folder = root.join("New Database");
    let sidecar = PathBuf::from(
        std::env::var_os("EOD_BHAVPERF02_BENCHMARK_SIDECAR")
            .expect("Explicit benchmark sidecar required"),
    );
    assert!(sidecar
        .canonicalize()
        .unwrap()
        .starts_with(root.join("tmp").canonicalize().unwrap()));
    assert_eq!(sidecar.file_name().unwrap(), "eod_binary_state.sqlite");
    assert_eq!(
        folder.canonicalize().unwrap(),
        root.canonicalize().unwrap().join("New Database")
    );
    let index = Connection::open_with_flags(sidecar, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
    let windows = [
        (
            "December2025",
            vec![
                "2025-12-06",
                "2025-12-07",
                "2025-12-13",
                "2025-12-14",
                "2025-12-20",
                "2025-12-21",
                "2025-12-27",
                "2025-12-28",
            ],
        ),
        (
            "November2026",
            vec![
                "2026-11-01",
                "2026-11-07",
                "2026-11-14",
                "2026-11-15",
                "2026-11-21",
                "2026-11-22",
            ],
        ),
    ];
    for (window, dates) in windows {
        let dates = dates.into_iter().map(str::to_string).collect::<Vec<_>>();
        for round in 0..2 {
            let mut totals = [0_u128; 2];
            for exchange in ["NSE", "BSE", "NSE_INDEX", "BSE_INDEX"] {
                let mut answers = [HashSet::new(), HashSet::new()];
                for buffered in [round == 1, round == 0] {
                    let started = Instant::now();
                    let result = calendar_contradiction_dates_in_index(
                        &folder, &index, exchange, &dates, buffered,
                    );
                    let ms = started.elapsed().as_millis();
                    let position = buffered as usize;
                    totals[position] += ms;
                    let mut sorted = result.iter().cloned().collect::<Vec<_>>();
                    sorted.sort();
                    println!("BHAVPERF02_BENCH window={window} round={} exchange={exchange} buffered={buffered} ms={ms} dates={:?}",round+1,sorted);
                    answers[position] = result;
                }
                assert_eq!(
                    answers[0], answers[1],
                    "Calendar decisions changed for {window} {exchange}"
                );
            }
            println!("BHAVPERF02_TOTAL window={window} round={} legacy_ms={} buffered_ms={} equivalent=true",round+1,totals[0],totals[1]);
        }
    }
}
