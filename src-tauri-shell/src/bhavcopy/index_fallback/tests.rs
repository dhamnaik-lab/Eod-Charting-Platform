use super::*;
use crate::bhavcopy::*;
use crate::database::{set_price_storage_mode, PriceStorageMode};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::Path;

fn config() -> BatchDownloadConfig {
    BatchDownloadConfig {
        mode: DownloadMode::Range,
        exchanges: ExchangeSelection {
            nse: false,
            bse: false,
            nse_index: true,
            bse_index: false,
        },
        start_date: "2011-01-03".into(),
        end_date: "2011-01-07".into(),
        workers: 2,
        excluded_series: vec![],
        nse_equity_url_override: None,
        nse_index_url_override: None,
        bse_equity_url_override: None,
        bse_index_url_override: None,
        force_redownload: false,
    }
}
fn parsed(name: &str, date: &str, close: f64) -> ParsedBhavcopyFile {
    parse_bhavcopy_csv(&format!("INDEX_NAME,INDEX_DATE,OPEN_INDEX_VALUE,HIGH_INDEX_VALUE,LOW_INDEX_VALUE,CLOSING_INDEX_VALUE,VOLUME\n{name},{date},100,110,90,{close},0\n"), "NSE_INDEX", date, &[]).unwrap()
}

#[test]
fn additive_binary_alias_conflict_and_rerun_preserve_existing_bytes() {
    let temp = tempfile::tempdir().unwrap();
    let db = temp.path().join("fixture.db");
    let conn = open_prepared_fixture_connection(&db).unwrap();
    set_price_storage_mode(&conn, PriceStorageMode::Binary).unwrap();
    drop(conn);
    let alias = parsed("NIFTY 50", "2011-01-03", 105.0).rows[0].binary_record;
    let path = temp.path().join("eod_data/NSE_INDEX/CNXNIFTY.eod");
    BinaryEodFile::write_all(&path, "CNXNIFTY", "NSE_INDEX", DEFAULT_SCALE, &mut [alias]).unwrap();
    let before = fs::read(&path).unwrap();
    let mut files = vec![
        parsed("NIFTY 50", "2011-01-03", 106.0),
        parsed("NIFTY 50", "2011-01-04", 105.0),
    ];
    let outcomes = guard_additive(&db, &mut files).unwrap();
    assert_eq!(outcomes["2011-01-03"].conflicts, 1);
    assert!(files[0].rows.is_empty());
    let (_, timing) = insert_parsed_bhavcopy_files(&db, &files).unwrap();
    assert_eq!(timing.binary_errors, 0);
    assert_eq!(fs::read(&path).unwrap(), before);
    let canonical = temp.path().join("eod_data/NSE_INDEX/NIFTY.eod");
    let inserted = fs::read(&canonical).unwrap();
    let mut rerun = vec![
        parsed("NIFTY 50", "2011-01-03", 105.0),
        parsed("NIFTY 50", "2011-01-04", 105.0),
    ];
    let outcomes = guard_additive(&db, &mut rerun).unwrap();
    assert_eq!(outcomes.values().map(|o| o.identical).sum::<usize>(), 2);
    assert!(rerun.iter().all(|f| f.rows.is_empty()));
    assert_eq!(fs::read(&canonical).unwrap(), inserted);
}

#[test]
fn additive_long_headers_keep_full_filename_ownership_and_prefixes_separate() {
    let temp = tempfile::tempdir().unwrap();
    let db = temp.path().join("fixture.db");
    let conn = open_prepared_fixture_connection(&db).unwrap();
    set_price_storage_mode(&conn, PriceStorageMode::Binary).unwrap();
    let names = [
        "NIFTY500LARGEMIDSMALLEQUALCAPWEIGHTED",
        "NIFTY500LARGEMIDSMALLEQUALCAPWEIGHTEDOTHER",
    ];
    assert_eq!(&names[0][..32], &names[1][..32]);
    for (name, close) in names.iter().zip([105.0, 106.0]) {
        conn.execute(
            "INSERT INTO instruments(symbol,exchange) VALUES (?1,'NSE_INDEX')",
            [name],
        )
        .unwrap();
        let record = parsed(name, "2026-10-26", close).rows[0].binary_record;
        BinaryEodFile::write_all(
            temp.path().join(format!("eod_data/NSE_INDEX/{name}.eod")),
            name,
            "NSE_INDEX",
            DEFAULT_SCALE,
            &mut [record],
        )
        .unwrap();
    }
    let symbols = names.iter().map(|s| s.to_string()).collect();
    let existing = existing_rows(&db, &symbols, "2026-10-26", "2026-10-26").unwrap();
    assert_ne!(
        existing[&(names[0].into(), "2026-10-26".into())],
        existing[&(names[1].into(), "2026-10-26".into())]
    );
    let path = temp
        .path()
        .join(format!("eod_data/NSE_INDEX/{}.eod", names[0]));
    let before = fs::read(&path).unwrap();
    let mut files = vec![
        parsed(names[0], "2026-10-26", 105.0),
        parsed(names[1], "2026-10-26", 105.0),
        parsed(names[0], "2026-10-27", 105.0),
    ];
    let out = guard_additive(&db, &mut files).unwrap();
    assert_eq!(out["2026-10-26"].identical, 1);
    assert_eq!(out["2026-10-26"].conflicts, 1);
    assert_eq!(out["2026-10-27"].inserted_candidates, 1);
    assert_eq!(fs::read(&path).unwrap(), before);
    conn.execute("DELETE FROM instruments WHERE symbol=?1", [names[0]])
        .unwrap();
    assert!(existing_rows(&db, &symbols, "2026-10-26", "2026-10-26")
        .unwrap_err()
        .contains("identity/scale mismatch"));
    conn.execute(
        "INSERT INTO instruments(symbol,exchange) VALUES (?1,'NSE')",
        [names[0]],
    )
    .unwrap();
    assert!(existing_rows(&db, &symbols, "2026-10-26", "2026-10-26").is_err());
}

#[test]
fn additive_headers_reject_real_symbol_exchange_and_zero_scale_mismatches() {
    let temp = tempfile::tempdir().unwrap();
    let db = temp.path().join("fixture.db");
    let conn = open_prepared_fixture_connection(&db).unwrap();
    set_price_storage_mode(&conn, PriceStorageMode::Binary).unwrap();
    let long = "NIFTY500LARGEMIDSMALLEQUALCAPWEIGHTED";
    conn.execute(
        "INSERT INTO instruments(symbol,exchange) VALUES (?1,'NSE_INDEX')",
        [long],
    )
    .unwrap();
    for name in ["NIFTY", long] {
        let path = temp.path().join(format!("eod_data/NSE_INDEX/{name}.eod"));
        let symbols = BTreeSet::from([name.to_string()]);
        for (header, exchange, scale) in [
            ("WRONG", "NSE_INDEX", DEFAULT_SCALE),
            (name, "NSE", DEFAULT_SCALE),
            (name, "NSE_INDEX", 0),
        ] {
            let record = parsed(name, "2026-10-26", 105.0).rows[0].binary_record;
            BinaryEodFile::write_all(&path, header, exchange, scale, &mut [record]).unwrap();
            assert!(existing_rows(&db, &symbols, "2026-10-26", "2026-10-26").is_err());
        }
    }
    assert!(existing_rows(
        &db,
        &BTreeSet::from(["../NIFTY".into()]),
        "2026-10-26",
        "2026-10-26"
    )
    .is_err());
}

#[test]
fn captured_daily_archive_long_names_reach_guard_and_additive_writer() {
    let csv = include_str!("fixtures/nse-indices-20261103.csv");
    assert_eq!(
        format!("{:x}", Sha256::digest(csv.as_bytes())),
        "510b52ed9562b6d1d071ae81719c0af07d8a698ea8bd4bd61254ed0ec688425c"
    );
    let temp = tempfile::tempdir().unwrap();
    let db = temp.path().join("fixture.db");
    let conn = open_prepared_fixture_connection(&db).unwrap();
    set_price_storage_mode(&conn, PriceStorageMode::Binary).unwrap();
    let report = parse_bhavcopy_csv(csv, "NSE_INDEX", "2026-11-03", &[]).unwrap();
    // 167 archive rows; 29 lack complete OHLC and remain excluded.
    assert_eq!(csv.lines().count() - 1, 167);
    assert_eq!(report.rows.len(), 138);
    let long: Vec<_> = report.rows.iter().filter(|r| r.symbol.len() > 32).collect();
    assert_eq!(long.len(), 11);
    for row in long {
        conn.execute(
            "INSERT INTO instruments(symbol,exchange) VALUES (?1,'NSE_INDEX')",
            [&row.symbol],
        )
        .unwrap();
        let mut old = row.binary_record;
        old.date = 20261102;
        BinaryEodFile::write_all(
            temp.path()
                .join(format!("eod_data/NSE_INDEX/{}.eod", row.symbol)),
            &row.symbol,
            "NSE_INDEX",
            DEFAULT_SCALE,
            &mut [old],
        )
        .unwrap();
    }
    let mut files = vec![report];
    assert_eq!(
        guard_additive(&db, &mut files).unwrap()["2026-11-03"].inserted_candidates,
        138
    );
    let (result, timing) = insert_parsed_bhavcopy_files(&db, &files).unwrap();
    assert_eq!(result[0].rows_inserted, 138);
    assert_eq!(timing.binary_changed_dates, 0);
    assert_eq!(timing.binary_errors, 0);
    let mut rerun = vec![parse_bhavcopy_csv(csv, "NSE_INDEX", "2026-11-03", &[]).unwrap()];
    assert_eq!(
        guard_additive(&db, &mut rerun).unwrap()["2026-11-03"].identical,
        138
    );
    assert!(rerun[0].rows.is_empty());
}

// Explicit opt-in: this retained fixture is created once by the pinned snapshot
// script. No original database path or active-profile lookup is used here.
#[test]
#[ignore = "writes only the pinned retained production copy; run explicitly once"]
fn isolated_production_daily_archive_additive_proof() {
    let evidence =
        Path::new(r"E:\TA Projects\EOD Charting Platform\tmp\fixtures\2026-11-04-nse-index-daily");
    let root = evidence.join("production-copy");
    let db = root.join("market-data.sqlite3");
    assert!(db.is_file());
    assert!(
        !evidence.join("ingestion-result.json").exists(),
        "Proof already completed; preserve evidence"
    );
    let csv = fs::read(evidence.join("daily-response.csv")).unwrap();
    assert_eq!(
        format!("{:x}", Sha256::digest(&csv)),
        "510b52ed9562b6d1d071ae81719c0af07d8a698ea8bd4bd61254ed0ec688425c"
    );
    let parsed = parse_bhavcopy_csv(
        std::str::from_utf8(&csv).unwrap(),
        "NSE_INDEX",
        "2026-11-03",
        &[],
    )
    .unwrap();
    assert!(parsed.debug.is_none());
    assert_eq!(parsed.rows.len(), 138);
    let long_names: Vec<_> = parsed
        .rows
        .iter()
        .filter(|r| r.symbol.len() > 32)
        .map(|r| r.symbol.clone())
        .collect();
    assert!(long_names.contains(&"NIFTY500LARGEMIDSMALLEQUALCAPWEIGHTED".to_string()));
    let mut baseline = BTreeMap::new();
    for entry in fs::read_dir(root.join("eod_data/NSE_INDEX")).unwrap() {
        let path = entry.unwrap().path();
        if path.extension().is_some_and(|e| e == "eod") {
            let bytes = fs::read(&path).unwrap();
            baseline.insert(path, bytes);
        }
    }
    let mut files = vec![parsed];
    let outcomes = guard_additive(&db, &mut files).unwrap();
    assert_eq!(outcomes["2026-11-03"].conflicts, 0);
    assert_eq!(outcomes["2026-11-03"].invalid, 0);
    assert_eq!(outcomes["2026-11-03"].inserted_candidates, 138);
    let (results, timing) = insert_parsed_bhavcopy_files(&db, &files).unwrap();
    assert_eq!(results.iter().map(|r| r.rows_inserted).sum::<usize>(), 138);
    assert_eq!(timing.binary_errors, 0);
    assert_eq!(timing.binary_changed_dates, 0);
    // Every original record byte, including aliases not in this report, survives.
    let mut after = BTreeMap::new();
    for (path, bytes) in &baseline {
        let current = fs::read(path).unwrap();
        assert_eq!(
            &current[128..bytes.len()],
            &bytes[128..],
            "{}",
            path.display()
        );
        after.insert(path.clone(), current);
    }
    let rerun = parse_bhavcopy_csv(
        std::str::from_utf8(&csv).unwrap(),
        "NSE_INDEX",
        "2026-11-03",
        &[],
    )
    .unwrap();
    let mut conflict = parse_bhavcopy_csv(
        std::str::from_utf8(&csv).unwrap(),
        "NSE_INDEX",
        "2026-11-03",
        &[],
    )
    .unwrap();
    let target = conflict
        .rows
        .iter_mut()
        .find(|r| r.symbol == "NIFTY500LARGEMIDSMALLEQUALCAPWEIGHTED")
        .unwrap();
    target.close -= 1.0;
    let conflict_out = guard_additive(&db, &mut [conflict]).unwrap();
    assert_eq!(conflict_out["2026-11-03"].conflicts, 1);
    let mut rerun = vec![rerun];
    let rerun_out = guard_additive(&db, &mut rerun).unwrap();
    assert_eq!(rerun_out["2026-11-03"].identical, 138);
    assert!(rerun[0].rows.is_empty());
    for (path, bytes) in after {
        assert_eq!(fs::read(path).unwrap(), bytes);
    }
    let receipt = serde_json::json!({"scope": "real CSV parser -> additive guard -> immediate binary writer; desktop command/events/profile/recovery orchestration not invoked", "database": db, "archive_rows": 167, "incomplete_ohlc_excluded": 29, "parsed_rows": 138, "long_names": long_names, "outcomes": outcomes, "inserted": 138, "binary_changed_dates": timing.binary_changed_dates, "binary_errors": timing.binary_errors, "original_files_preserved": baseline.len(), "rerun": rerun_out, "conflict_probe": conflict_out});
    fs::write(
        evidence.join("ingestion-result.json"),
        serde_json::to_vec_pretty(&receipt).unwrap(),
    )
    .unwrap();
    println!("{}", receipt);
}

#[test]
fn journal_replay_rechecks_changed_alias_before_insertion() {
    let temp = tempfile::tempdir().unwrap();
    let db = temp.path().join("fixture.db");
    let conn = open_prepared_fixture_connection(&db).unwrap();
    set_price_storage_mode(&conn, PriceStorageMode::Binary).unwrap();
    drop(conn);
    let mut files = vec![parsed("NIFTY 50", "2011-01-03", 105.0)];
    guard_additive(&db, &mut files).unwrap();
    let (session, _, _) = prepare_bhavcopy_recovery_session(&db, &config(), &files).unwrap();
    let pending = crate::database::eod_write_journal::load_pending_sessions(temp.path()).unwrap();
    assert_eq!(pending.len(), 1);
    let mut replay = parsed_files_from_recovery_session(&pending[0]).unwrap();
    assert_eq!(
        replay[0].rows[0].binary_record,
        files[0].rows[0].binary_record
    );
    let conflict = parsed("NIFTY 50", "2011-01-03", 106.0).rows[0].binary_record;
    let path = temp.path().join("eod_data/NSE_INDEX/CNXNIFTY.eod");
    BinaryEodFile::write_all(
        &path,
        "CNXNIFTY",
        "NSE_INDEX",
        DEFAULT_SCALE,
        &mut [conflict],
    )
    .unwrap();
    assert_eq!(
        guard_additive(&db, &mut replay).unwrap()["2011-01-03"].conflicts,
        1
    );
    assert!(!session.manifest.session_id.is_empty());
}

#[test]
fn partial_log_does_not_certify_day_but_preserves_forward_update_window() {
    let temp = tempfile::tempdir().unwrap();
    let db = temp.path().join("fixture.db");
    let conn = open_prepared_fixture_connection(&db).unwrap();
    upsert_download_log_entry(
        &conn,
        &DownloadResult {
            outcome: DownloadOutcome::PartialCoverage,
            diagnostic: false,
            follow_up_warning: None,
            success: true,
            trade_date: "2011-01-03".into(),
            exchange: "NSE_INDEX".into(),
            rows_inserted: 1,
            max_volume: 0,
            message: "subset only".into(),
        },
    )
    .unwrap();
    let status: String = conn
        .query_row("SELECT status FROM download_log", [], |r| r.get(0))
        .unwrap();
    assert_eq!(status, "partial");
    assert!(
        metadata_load_imported_trade_dates(&conn, "NSE_INDEX", "2011-01-03", "2011-01-07")
            .unwrap()
            .dates
            .is_empty()
    );
    assert_eq!(
        metadata_get_latest_imported_trade_date(&conn, "NSE_INDEX")
            .unwrap()
            .as_deref(),
        Some("2011-01-03")
    );
    let plan = build_batch_plan(&conn, &config()).unwrap();
    assert!(plan.tasks.iter().any(|t| t.trade_date == "2011-01-03"));
}

#[test]
fn hybrid_checks_binary_only_alias_history_and_preserves_progress_after_conflicts() {
    let temp = tempfile::tempdir().unwrap();
    let db = temp.path().join("fixture.db");
    let conn = open_prepared_fixture_connection(&db).unwrap();
    set_price_storage_mode(&conn, PriceStorageMode::Hybrid).unwrap();
    let mut old = [parsed("NIFTY 50", "2011-01-03", 105.0).rows[0].binary_record];
    let path = temp.path().join("eod_data/NSE_INDEX/CNXNIFTY.eod");
    BinaryEodFile::write_all(&path, "CNXNIFTY", "NSE_INDEX", DEFAULT_SCALE, &mut old).unwrap();
    let before = fs::read(&path).unwrap();
    let mut candidate = vec![parsed("NIFTY 50", "2011-01-03", 106.0)];
    assert_eq!(
        guard_additive(&db, &mut candidate).unwrap()["2011-01-03"].conflicts,
        1
    );
    assert!(candidate[0].rows.is_empty());
    assert_eq!(fs::read(&path).unwrap(), before);
    {
        let result = DownloadResult {
            outcome: DownloadOutcome::PartialCoverage,
            diagnostic: false,
            follow_up_warning: None,
            success: true,
            trade_date: "2011-01-03".into(),
            exchange: "NSE_INDEX".into(),
            rows_inserted: 1,
            max_volume: 0,
            message: "subset".into(),
        };
        upsert_download_log_entry(&conn, &result).unwrap();
        upsert_download_log_entry(
            &conn,
            &DownloadResult {
                success: false,
                rows_inserted: 0,
                message: "conflict held".into(),
                ..result
            },
        )
        .unwrap();
        assert_eq!(
            metadata_get_latest_imported_trade_date(&conn, "NSE_INDEX")
                .unwrap()
                .as_deref(),
            Some("2011-01-03")
        );
        let status: String = conn
            .query_row("SELECT status FROM download_log", [], |r| r.get(0))
            .unwrap();
        assert_eq!(status, "partial");
    }
}

#[test]
fn invalid_stored_smallcap_alias_holds_only_its_quotation() {
    let temp = tempfile::tempdir().unwrap();
    let db = temp.path().join("fixture.db");
    let conn = open_prepared_fixture_connection(&db).unwrap();
    set_price_storage_mode(&conn, PriceStorageMode::Binary).unwrap();
    drop(conn);
    let path = temp.path().join("eod_data/NSE_INDEX/CNXSMALLCAP.eod");
    let mut row = parsed("NIFTY SMALLCAP 100", "2015-08-20", 105.0).rows[0].binary_record;
    row.close = row.low - 1;
    BinaryEodFile::write_all(&path, "CNXSMALLCAP", "NSE_INDEX", DEFAULT_SCALE, &mut [row]).unwrap();
    let before = fs::read(&path).unwrap();
    let mut incoming = [
        parsed("NIFTY SMALLCAP 100", "2015-08-20", 105.0),
        parsed("NIFTY SMALLCAP 100", "2015-08-21", 105.0),
    ];
    let outcomes = guard_additive(&db, &mut incoming).unwrap();
    assert_eq!(outcomes["2015-08-20"].conflicts, 1);
    assert!(outcomes["2015-08-20"].details[0].contains("invalid existing quotation preserved"));
    assert!(incoming[0].rows.is_empty());
    assert_eq!(incoming[1].rows.len(), 1);
    assert_eq!(fs::read(&path).unwrap(), before);
}

#[test]
fn bse_2011_evidenced_holiday_is_readable_but_never_blocks_a_download() {
    let temp = tempfile::tempdir().unwrap();
    let db = temp.path().join("fixture.db");
    let conn = open_prepared_fixture_connection(&db).unwrap();
    for exchange in ["BSE", "BSE_INDEX"] {
        // The evidenced BSE notice date is a weekday holiday. It must no longer
        // suppress the download; it is kept so a no-data result can be explained.
        assert!(
            create_calendar_skip_result(&conn, exchange, "2011-01-26", chrono::Weekday::Wed)
                .is_none()
        );
        let holiday =
            super::super::calendar::get_exchange_holiday_name(&conn, exchange, "2011-01-26")
                .unwrap()
                .unwrap_or_default();
        assert!(holiday.contains("20101122-22"), "{exchange}: {holiday}");
        assert!(
            create_calendar_skip_result(&conn, exchange, "2011-01-25", chrono::Weekday::Tue)
                .is_none()
        );
        assert!(
            create_calendar_skip_result(&conn, exchange, "2024-03-02", chrono::Weekday::Sat)
                .is_none()
        );
    }
    assert_eq!(
        update_end_trade_date_for(parse_trade_date("2026-11-03").unwrap(), 17),
        "2026-11-02"
    );
    assert_eq!(
        update_end_trade_date_for(parse_trade_date("2026-11-03").unwrap(), 18),
        "2026-11-03"
    );
}
