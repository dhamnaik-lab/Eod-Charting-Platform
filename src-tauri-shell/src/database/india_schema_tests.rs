//! The schema of a database with the tables of the plugins that the app is built with.
use super::prepare_database_connection;
use eod_core::database::bootstrap::{
    read_schema_user_version, run_plugin_migrations_with_registry, CORE_SCHEMA_USER_VERSION,
};
use eod_core::database::settings::read_setting_value;
use eod_core::plugin_host::BackendPluginRegistry;
use rusqlite::{params, Connection};
#[cfg(feature = "plugin-india-bhavcopy")]
use std::sync::Arc;

#[cfg(feature = "plugin-india-ca")]
#[test]
fn p3b_reopening_preserves_review_receipts_and_official_source_versions() {
    let conn = Connection::open_in_memory().unwrap();
    prepare_database_connection(&conn).unwrap();
    conn.execute_batch(
        "INSERT INTO bse_name_history_apply_runs VALUES ('kept', '2026-12-11', 1, '{}');",
    )
    .unwrap();
    let count = |table| {
        conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
            row.get::<_, usize>(0)
        })
        .unwrap()
    };
    let versions_before = count("official_source_url_versions");
    assert!(versions_before > 0);
    prepare_database_connection(&conn).unwrap();
    assert_eq!(count("bse_name_history_apply_runs"), 1);
    assert_eq!(count("official_source_url_versions"), versions_before);
}

#[cfg(feature = "plugin-india-bhavcopy")]
#[test]
fn p2b_plugin_migrates_legacy_download_log_and_preserves_edited_2026_seed() {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(
        "CREATE TABLE download_log (
            trade_date TEXT NOT NULL, exchange TEXT NOT NULL, status TEXT NOT NULL,
            rows_inserted INTEGER NOT NULL DEFAULT 0, downloaded_at TEXT,
            PRIMARY KEY (trade_date, exchange)
        );
        INSERT INTO download_log (trade_date, exchange, status, rows_inserted)
        VALUES ('2026-01-02', 'NSE', 'OK', 7);",
    )
    .unwrap();
    let registry = BackendPluginRegistry::new();
    registry
        .register_plugin(Arc::new(
            eod_plugin_india_bhavcopy::IndiaBhavcopyPlugin::new(),
        ))
        .unwrap();
    run_plugin_migrations_with_registry(&conn, &registry).unwrap();
    let seeds = || {
        conn.prepare("SELECT exchange, document_index, parser, expected_rows FROM holiday_source_registry WHERE year=2026 ORDER BY exchange, document_index")
            .unwrap()
            .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?, row.get::<_, String>(2)?, row.get::<_, i64>(3)?)))
            .unwrap().collect::<Result<Vec<_>, _>>().unwrap()
    };
    let expected = vec![
        ("BSE".into(), 0, "BSE_NOTICE_HTML".into(), 19),
        ("BSE".into(), 1, "BSE_AMENDMENT_2026".into(), 1),
        ("NSE".into(), 0, "NSE_JSON".into(), 20),
    ];
    assert_eq!(seeds(), expected);
    conn.execute(
        "UPDATE holiday_source_registry SET operator_note='Edited' WHERE exchange='NSE'",
        [],
    )
    .unwrap();
    conn.execute("UPDATE download_log SET note='Legacy', max_volume=9", [])
        .unwrap();
    run_plugin_migrations_with_registry(&conn, &registry).unwrap();
    assert_eq!(seeds(), expected);
    let operator_note: String = conn
        .query_row(
            "SELECT operator_note FROM holiday_source_registry WHERE exchange='NSE'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(operator_note, "Edited");
    let legacy: (i64, Option<String>, i64) = conn
        .query_row(
            "SELECT rows_inserted, note, max_volume FROM download_log",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    assert_eq!(legacy, (7, Some("Legacy".into()), 9));
}

#[cfg(feature = "plugin-india-ca")]
#[test]
fn wave4b3_existing_india_database_keeps_its_rows_and_the_unique_bse_code() {
    let conn = Connection::open_in_memory().unwrap();
    // A database that an older build made: the Core created the index itself.
    conn.execute_batch(
        "CREATE TABLE instruments (
            symbol TEXT NOT NULL, exchange TEXT NOT NULL, bse_security_code TEXT,
            isin TEXT, name TEXT, series TEXT, series_as_of_date TEXT, sector TEXT,
            industry TEXT, is_active INTEGER NOT NULL DEFAULT 1,
            lifecycle_status TEXT NOT NULL DEFAULT 'CURRENT',
            updated_at TEXT NOT NULL DEFAULT (datetime('now')),
            PRIMARY KEY (symbol, exchange)
         );
         CREATE UNIQUE INDEX idx_instruments_bse_security_code
           ON instruments(bse_security_code)
           WHERE exchange = 'BSE' AND bse_security_code IS NOT NULL
             AND TRIM(bse_security_code) <> '';
         INSERT INTO instruments (symbol, exchange, bse_security_code)
         VALUES ('RELIANCE', 'BSE', '500325'), ('TCS', 'BSE', ''), ('INFY', 'BSE', NULL);",
    )
    .unwrap();
    for _ in 0..2 {
        prepare_database_connection(&conn).unwrap();
        let codes: Vec<(String, Option<String>)> = conn
            .prepare("SELECT symbol, bse_security_code FROM instruments ORDER BY symbol")
            .unwrap()
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert_eq!(
            codes,
            vec![
                ("INFY".into(), None),
                ("RELIANCE".into(), Some("500325".into())),
                ("TCS".into(), Some(String::new())),
            ]
        );
        assert!(bse_code_index_exists(&conn));
    }

    let add = |symbol: &str, exchange: &str, code: &str| {
        conn.execute(
            "INSERT INTO instruments (symbol, exchange, bse_security_code) VALUES (?, ?, ?)",
            params![symbol, exchange, code],
        )
    };
    assert!(add("RELIANCE#", "BSE", "500325").is_err());
    // Blank codes and other exchanges stay outside the rule, as before.
    add("WIPRO", "BSE", "").unwrap();
    add("AAPL", "NASDAQ", "500325").unwrap();
}

#[test]
fn p4b_reopen_preserves_the_exchange_policy() {
    let conn = Connection::open_in_memory().unwrap();
    prepare_database_connection(&conn).unwrap();
    let default_setting = || {
        conn.query_row(
            "SELECT (SELECT value FROM settings WHERE key='default_exchange')",
            [],
            |row| row.get::<_, Option<String>>(0),
        )
        .unwrap()
    };
    assert_eq!(default_setting().as_deref(), None);
    for table in [
        "instruments",
        "eod_prices",
        "watchlist_items",
        "corporate_actions",
        "instrument_identity_history",
        "instrument_isin_history",
    ] {
        let default: Option<String> = conn.query_row(
            "SELECT dflt_value FROM pragma_table_info(?1) WHERE name='exchange' AND [notnull]=1",
            [table], |row| row.get(0),
        ).unwrap();
        assert_eq!(default.as_deref(), None, "{table}");
    }
    assert!(conn
        .execute("INSERT INTO instruments(symbol) VALUES('AAPL')", [])
        .is_err());
    conn.execute(
        "INSERT OR REPLACE INTO settings(key,value) VALUES('default_exchange','NASDAQ')",
        [],
    )
    .unwrap();
    prepare_database_connection(&conn).unwrap();
    assert_eq!(default_setting().as_deref(), Some("NASDAQ"));
}

#[test]
fn p2b_fresh_schema_contains_only_compiled_plugin_tables_and_indexes() {
    let conn = Connection::open_in_memory().unwrap();
    for _ in 0..2 {
        prepare_database_connection(&conn).unwrap();
        for (kind, name) in [
            ("table", "download_log"),
            ("table", "bhavcopy_download_attempts"),
            ("table", "bhavcopy_coverage_v1"),
            ("table", "market_holidays"),
            ("table", "official_exchange_holiday_snapshots"),
            ("table", "official_exchange_holidays"),
            ("table", "holiday_source_registry"),
            ("table", "special_trading_sessions"),
            ("index", "idx_market_holidays_date"),
            ("index", "idx_official_exchange_holiday_date"),
            ("index", "idx_special_trading_sessions_date"),
        ] {
            let present: bool = conn
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = ? AND name = ?)",
                    params![kind, name],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(present, cfg!(feature = "plugin-india-bhavcopy"), "{name}");
        }
    }
    assert_eq!(
        read_schema_user_version(&conn).unwrap(),
        CORE_SCHEMA_USER_VERSION
    );
}

#[test]
fn p3b_fresh_schema_contains_india_ca_tables_only_when_compiled() {
    let conn = Connection::open_in_memory().unwrap();
    for _ in 0..2 {
        prepare_database_connection(&conn).unwrap();
        for name in [
            "corporate_actions",
            "corporate_action_revocations",
            "instrument_identity_history",
            "adjusted_eod_sync_state",
        ] {
            assert!(
                schema_table_exists(&conn, name),
                "missing Core table {name}"
            );
        }
        for name in [
            "corporate_action_imports",
            "corporate_action_import_evidence",
            "corporate_action_split_bonus_chain_proofs",
            "corporate_action_import_decisions",
            "corporate_action_import_closures",
            "corporate_action_symbol_chain_sources",
            "corporate_action_symbol_chain_proofs",
            "corporate_action_event_identity_resolutions",
            "corporate_action_fetch_coverage",
            "historical_capital_action_backfill_runs",
            "historical_capital_action_backfill_run_symbols",
            "historical_capital_action_backfill_run_outcomes",
            "scan_runs",
            "corporate_action_scan_results",
            "corporate_action_history_metadata",
            "corporate_action_dividend_validation_checkpoints",
            "corporate_action_dividend_validation_current",
            "corporate_action_activity_runs",
            "corporate_action_validation_report_items",
            "official_source_url_versions",
            "official_source_url_current",
            "official_source_review_events",
            "identity_apply_runs",
            "historical_identity_apply_runs",
            "historical_identity_apply_run_rows",
            "bse_identity_apply_runs",
            "bse_name_history_keys",
            "bse_name_history_apply_runs",
        ] {
            assert_eq!(
                schema_table_exists(&conn, name),
                cfg!(feature = "plugin-india-ca"),
                "{name}"
            );
        }
        assert_eq!(
            read_setting_value(&conn, "officialSourceUrls.v1")
                .unwrap()
                .is_some(),
            cfg!(feature = "plugin-india-ca")
        );
    }
}

fn schema_table_exists(conn: &Connection, name: &str) -> bool {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?)",
        [name],
        |row| row.get(0),
    )
    .unwrap()
}

fn bse_code_index_exists(conn: &Connection) -> bool {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = ?)",
        ["idx_instruments_bse_security_code"],
        |row| row.get(0),
    )
    .unwrap()
}

#[test]
fn wave4b3_bse_code_index_comes_only_from_a_compiled_india_ca_plugin() {
    let conn = Connection::open_in_memory().unwrap();
    for _ in 0..2 {
        prepare_database_connection(&conn).unwrap();
        assert_eq!(
            bse_code_index_exists(&conn),
            cfg!(feature = "plugin-india-ca")
        );
    }
    // The Core schema alone must not create it.
    conn.execute_batch("DROP INDEX IF EXISTS idx_instruments_bse_security_code")
        .unwrap();
    run_plugin_migrations_with_registry(&conn, &BackendPluginRegistry::new()).unwrap();
    assert!(!bse_code_index_exists(&conn));
}

#[test]
fn phase6a_bootstrap_creates_backfill_provenance_schema() {
    let conn = Connection::open_in_memory().unwrap();
    prepare_database_connection(&conn).unwrap();

    for table in [
        "historical_capital_action_backfill_runs",
        "historical_capital_action_backfill_run_symbols",
    ] {
        let mut statement = conn
            .prepare(&format!("PRAGMA table_info({table})"))
            .unwrap();
        let columns = statement
            .query_map([], |row| row.get::<_, String>(1))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        let compiled = cfg!(feature = "plugin-india-ca");
        assert_eq!(
            columns.contains(&"parse_status_counts".to_string()),
            compiled
        );
        assert_eq!(
            columns.contains(&"review_status_counts".to_string()),
            compiled
        );
    }

    let outcome_table_exists: i64 = conn
        .query_row(
            "
              SELECT COUNT(*)
              FROM sqlite_master
              WHERE type = 'table'
                AND name = 'historical_capital_action_backfill_run_outcomes'
            ",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(
        outcome_table_exists,
        i64::from(cfg!(feature = "plugin-india-ca"))
    );
}
