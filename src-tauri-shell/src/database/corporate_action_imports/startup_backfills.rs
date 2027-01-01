//! One-time repairs of older databases, run each time a database is opened.
//!
//! Each one saves a marker when it is done and does nothing after that. They need the
//! tables of this plugin, so `india_plugins` has the Core run them after the migrations.

use rusqlite::Connection;

use super::super::settings::{read_setting_value, write_setting_value};
use super::{
    build_import_evidence_raw_reference, ensure_import_evidence, now_iso,
    upsert_instrument_isin_history_evidence, AppResult,
};

const INSTRUMENT_ISIN_HISTORY_BACKFILL_SETTING_KEY: &str =
    "migration.instrument_isin_history_backfill_v1";
const PENDING_ISIN_MISMATCH_RECHECK_SETTING_KEY: &str =
    "migration.pending_isin_mismatch_recheck_v1";
const CORPORATE_ACTION_IMPORT_EVIDENCE_BACKFILL_SETTING_KEY: &str =
    "migration.corporate_action_import_evidence_backfill_v1";

pub(crate) fn run_all(connection: &Connection) -> AppResult<()> {
    run_corporate_action_import_evidence_backfill_once(connection)?;
    run_instrument_isin_history_backfill_once(connection)?;
    run_pending_isin_mismatch_recheck_once(connection)
}

fn run_corporate_action_import_evidence_backfill_once(connection: &Connection) -> AppResult<()> {
    if read_setting_value(
        connection,
        CORPORATE_ACTION_IMPORT_EVIDENCE_BACKFILL_SETTING_KEY,
    )?
    .is_some()
    {
        return Ok(());
    }

    let import_rows = {
        let mut statement = connection
            .prepare(
                "
                  SELECT
                    id,
                    source,
                    source_file,
                    symbol,
                    isin,
                    bse_scrip_code,
                    company_name,
                    purpose_raw,
                    ex_date,
                    record_date,
                    action_type,
                    factor,
                    imported_at
                  FROM corporate_action_imports
                ",
            )
            .map_err(|error| error.to_string())?;
        let rows = statement
            .query_map([], |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, Option<String>>(2)?,
                    row.get::<_, Option<String>>(3)?,
                    row.get::<_, Option<String>>(4)?,
                    row.get::<_, Option<String>>(5)?,
                    row.get::<_, Option<String>>(6)?,
                    row.get::<_, String>(7)?,
                    row.get::<_, Option<String>>(8)?,
                    row.get::<_, Option<String>>(9)?,
                    row.get::<_, String>(10)?,
                    row.get::<_, Option<f64>>(11)?,
                    row.get::<_, String>(12)?,
                ))
            })
            .map_err(|error| error.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|error| error.to_string())?
    };

    for (
        import_id,
        source,
        source_file,
        symbol,
        isin,
        bse_scrip_code,
        company_name,
        purpose_raw,
        ex_date,
        record_date,
        action_type,
        factor,
        imported_at,
    ) in import_rows
    {
        let raw_reference = build_import_evidence_raw_reference(
            symbol.as_deref(),
            isin.as_deref(),
            bse_scrip_code.as_deref(),
            company_name.as_deref(),
            purpose_raw.as_str(),
            ex_date.as_deref(),
            record_date.as_deref(),
        );
        ensure_import_evidence(
            connection,
            import_id,
            source.as_str(),
            source_file.as_deref(),
            Some(imported_at.as_str()),
            symbol.as_deref(),
            isin.as_deref(),
            company_name.as_deref(),
            Some(action_type.as_str()),
            ex_date.as_deref(),
            factor,
            raw_reference.as_deref(),
            Some(
                "Backfilled from an existing corporate_action_imports row. Older builds did not retain full raw source payloads separately.",
            ),
        )?;
    }

    write_setting_value(
        connection,
        CORPORATE_ACTION_IMPORT_EVIDENCE_BACKFILL_SETTING_KEY,
        &now_iso(),
    )?;
    Ok(())
}

fn run_instrument_isin_history_backfill_once(connection: &Connection) -> AppResult<()> {
    if read_setting_value(connection, INSTRUMENT_ISIN_HISTORY_BACKFILL_SETTING_KEY)?.is_some() {
        return Ok(());
    }

    let approved_import_rows = {
        let mut statement = connection
            .prepare(
                "
                  SELECT exchange, symbol, isin, ex_date, source, source_file
                  FROM corporate_action_imports
                  WHERE review_status = 'APPROVED'
                    AND symbol IS NOT NULL
                    AND TRIM(symbol) != ''
                    AND isin IS NOT NULL
                    AND TRIM(isin) != ''
                    AND ex_date IS NOT NULL
                    AND TRIM(ex_date) != ''
                ",
            )
            .map_err(|error| error.to_string())?;
        let rows = statement
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, Option<String>>(4)?,
                    row.get::<_, Option<String>>(5)?,
                ))
            })
            .map_err(|error| error.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|error| error.to_string())?
    };

    for (exchange, symbol, isin, effective_date, source, source_ref) in approved_import_rows {
        upsert_instrument_isin_history_evidence(
            connection,
            &exchange,
            &symbol,
            &isin,
            Some(effective_date.as_str()),
            source.as_deref(),
            source_ref.as_deref(),
            Some("Backfilled from existing approved official import evidence."),
        )?;
    }

    let approved_action_rows = {
        let mut statement = connection
            .prepare(
                "
                  SELECT exchange, symbol, isin, effective_date, source, source_ref
                  FROM corporate_actions
                  WHERE symbol IS NOT NULL
                    AND TRIM(symbol) != ''
                    AND isin IS NOT NULL
                    AND TRIM(isin) != ''
                    AND effective_date IS NOT NULL
                    AND TRIM(effective_date) != ''
                ",
            )
            .map_err(|error| error.to_string())?;
        let rows = statement
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, Option<String>>(4)?,
                    row.get::<_, Option<String>>(5)?,
                ))
            })
            .map_err(|error| error.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|error| error.to_string())?
    };

    for (exchange, symbol, isin, effective_date, source, source_ref) in approved_action_rows {
        upsert_instrument_isin_history_evidence(
            connection,
            &exchange,
            &symbol,
            &isin,
            Some(effective_date.as_str()),
            source.as_deref(),
            source_ref.as_deref(),
            Some("Backfilled from existing approved canonical corporate action."),
        )?;
    }

    write_setting_value(
        connection,
        INSTRUMENT_ISIN_HISTORY_BACKFILL_SETTING_KEY,
        &now_iso(),
    )?;
    Ok(())
}

fn run_pending_isin_mismatch_recheck_once(connection: &Connection) -> AppResult<()> {
    if read_setting_value(connection, PENDING_ISIN_MISMATCH_RECHECK_SETTING_KEY)?.is_some() {
        return Ok(());
    }

    connection
        .execute(
            "
              UPDATE corporate_action_imports
              SET review_status = 'PENDING',
                  message = 'Exact symbol matched, and the same official ISIN was already confirmed for this event date in the database.'
              WHERE review_status = 'PENDING_ISIN_MISMATCH'
                AND symbol IS NOT NULL
                AND TRIM(symbol) != ''
                AND isin IS NOT NULL
                AND TRIM(isin) != ''
                AND ex_date IS NOT NULL
                AND TRIM(ex_date) != ''
                AND EXISTS (
                  SELECT 1
                  FROM instrument_isin_history history
                  WHERE history.exchange = corporate_action_imports.exchange
                    AND history.symbol = corporate_action_imports.symbol
                    AND history.isin = corporate_action_imports.isin
                    AND COALESCE(history.effective_date, '') = COALESCE(corporate_action_imports.ex_date, '')
                )
            ",
            [],
        )
        .map_err(|error| error.to_string())?;

    write_setting_value(
        connection,
        PENDING_ISIN_MISMATCH_RECHECK_SETTING_KEY,
        &now_iso(),
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::prepare_database_connection;
    use rusqlite::params;

    #[test]
    fn opening_a_database_runs_every_repair_once() {
        let conn = Connection::open_in_memory().unwrap();
        let markers = || {
            [
                CORPORATE_ACTION_IMPORT_EVIDENCE_BACKFILL_SETTING_KEY,
                INSTRUMENT_ISIN_HISTORY_BACKFILL_SETTING_KEY,
                PENDING_ISIN_MISMATCH_RECHECK_SETTING_KEY,
            ]
            .map(|key| read_setting_value(&conn, key).unwrap())
        };
        prepare_database_connection(&conn).unwrap();
        let first = markers();
        assert!(first.iter().all(Option::is_some), "{first:?}");
        prepare_database_connection(&conn).unwrap();
        assert_eq!(markers(), first);
    }

    #[test]
    fn corporate_action_import_evidence_backfill_seeds_existing_import_rows() {
        let conn = Connection::open_in_memory().unwrap();
        prepare_database_connection(&conn).unwrap();

        conn.execute(
            "
              INSERT INTO corporate_action_imports (
                dedupe_key,
                exchange,
                source,
                source_file,
                symbol,
                isin,
                company_name,
                purpose_raw,
                ex_date,
                record_date,
                action_type,
                factor,
                parse_status,
                review_status,
                imported_at
              )
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ",
            params![
                "trent-evidence-backfill",
                "NSE",
                "NSE_API",
                "https://www.nseindia.com/api/corporates-corporateActions",
                "TRENT",
                "INE849A01020",
                "TRENT LIMITED",
                "Bonus 1:2",
                "2026-06-04",
                "2026-06-01",
                "BONUS",
                1.5_f64,
                "PARSED",
                "PENDING",
                "2026-06-12 01:00:00"
            ],
        )
        .unwrap();

        conn.execute("DELETE FROM corporate_action_import_evidence", [])
            .unwrap();
        conn.execute(
            "DELETE FROM settings WHERE key = ?",
            params![CORPORATE_ACTION_IMPORT_EVIDENCE_BACKFILL_SETTING_KEY],
        )
        .unwrap();

        run_corporate_action_import_evidence_backfill_once(&conn).unwrap();

        let evidence_row = conn
            .query_row(
                "
                  SELECT source_code, source_locator, symbol_seen, isin_seen, action_type_seen, event_date_seen, factor_seen, note
                  FROM corporate_action_import_evidence
                  WHERE import_id = 1
                ",
                [],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, Option<String>>(1)?,
                        row.get::<_, Option<String>>(2)?,
                        row.get::<_, Option<String>>(3)?,
                        row.get::<_, Option<String>>(4)?,
                        row.get::<_, Option<String>>(5)?,
                        row.get::<_, Option<f64>>(6)?,
                        row.get::<_, Option<String>>(7)?,
                    ))
                },
            )
            .unwrap();

        assert_eq!(evidence_row.0, "NSE_API");
        assert_eq!(
            evidence_row.1.as_deref(),
            Some("https://www.nseindia.com/api/corporates-corporateActions")
        );
        assert_eq!(evidence_row.2.as_deref(), Some("TRENT"));
        assert_eq!(evidence_row.3.as_deref(), Some("INE849A01020"));
        assert_eq!(evidence_row.4.as_deref(), Some("BONUS"));
        assert_eq!(evidence_row.5.as_deref(), Some("2026-06-04"));
        assert_eq!(evidence_row.6, Some(1.5_f64));
        assert!(evidence_row
            .7
            .as_deref()
            .unwrap_or_default()
            .contains("Backfilled from an existing corporate_action_imports row"));

        run_corporate_action_import_evidence_backfill_once(&conn).unwrap();
        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM corporate_action_import_evidence",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(count, 1);
    }

    #[test]
    fn instrument_isin_history_backfill_seeds_approved_import_and_canonical_action_evidence() {
        let conn = Connection::open_in_memory().unwrap();
        prepare_database_connection(&conn).unwrap();

        conn.execute(
            "
              INSERT INTO corporate_actions (
                symbol, exchange, isin, effective_date, action_type, factor, source, source_ref
              )
              VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ",
            params![
                "TRENT",
                "NSE",
                "INE849A01020",
                "2026-06-04",
                "BONUS",
                1.5_f64,
                "NSE_API",
                "canonical-row"
            ],
        )
        .unwrap();
        let approved_action_id = conn.last_insert_rowid();

        conn.execute(
            "
              INSERT INTO corporate_action_imports (
                dedupe_key,
                exchange,
                source,
                source_file,
                symbol,
                isin,
                company_name,
                purpose_raw,
                ex_date,
                action_type,
                parse_status,
                review_status,
                approved_corporate_action_id,
                approved_at
              )
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
            ",
            params![
                "trent-approved-import",
                "NSE",
                "NSE_API",
                "https://example.test/nse-import",
                "TRENT",
                "INE849A09999",
                "TRENT LIMITED",
                "Bonus 1:2",
                "2026-06-04",
                "BONUS",
                "PARSED",
                "APPROVED",
                approved_action_id
            ],
        )
        .unwrap();

        conn.execute("DELETE FROM instrument_isin_history", [])
            .unwrap();
        conn.execute(
            "DELETE FROM settings WHERE key = ?",
            params![INSTRUMENT_ISIN_HISTORY_BACKFILL_SETTING_KEY],
        )
        .unwrap();

        run_instrument_isin_history_backfill_once(&conn).unwrap();

        let isins = {
            let mut statement = conn
                .prepare(
                    "
                      SELECT isin
                      FROM instrument_isin_history
                      WHERE exchange = 'NSE'
                        AND symbol = 'TRENT'
                        AND effective_date = '2026-06-04'
                      ORDER BY isin
                    ",
                )
                .unwrap();
            statement
                .query_map([], |row| row.get::<_, String>(0))
                .unwrap()
                .collect::<Result<Vec<_>, _>>()
                .unwrap()
        };
        assert_eq!(
            isins,
            vec!["INE849A01020".to_string(), "INE849A09999".to_string()]
        );

        let marker = read_setting_value(&conn, INSTRUMENT_ISIN_HISTORY_BACKFILL_SETTING_KEY)
            .unwrap()
            .unwrap();
        assert!(!marker.trim().is_empty());

        run_instrument_isin_history_backfill_once(&conn).unwrap();
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM instrument_isin_history", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(count, 2);
    }

    #[test]
    fn instrument_isin_history_backfill_skips_unapproved_or_isinless_rows() {
        let conn = Connection::open_in_memory().unwrap();
        prepare_database_connection(&conn).unwrap();

        conn.execute(
            "
              INSERT INTO corporate_action_imports (
                dedupe_key,
                exchange,
                source,
                symbol,
                isin,
                company_name,
                purpose_raw,
                ex_date,
                action_type,
                parse_status,
                review_status
              )
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ",
            params![
                "pending-no-backfill",
                "NSE",
                "NSE_API",
                "TEST1",
                "INE000TEST1",
                "TEST ONE",
                "Bonus 1:1",
                "2026-06-05",
                "BONUS",
                "PARSED",
                "PENDING"
            ],
        )
        .unwrap();
        conn.execute(
            "
              INSERT INTO corporate_action_imports (
                dedupe_key,
                exchange,
                source,
                symbol,
                company_name,
                purpose_raw,
                ex_date,
                action_type,
                parse_status,
                review_status
              )
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ",
            params![
                "approved-no-isin",
                "NSE",
                "NSE_API",
                "TEST2",
                "TEST TWO",
                "Split Rs 10/- To Rs 5/-",
                "2026-06-06",
                "SPLIT",
                "PARSED",
                "APPROVED"
            ],
        )
        .unwrap();
        conn.execute(
            "
              INSERT INTO corporate_actions (
                symbol, exchange, effective_date, action_type, factor, source
              )
              VALUES (?, ?, ?, ?, ?, ?)
            ",
            params!["TEST3", "NSE", "2026-06-07", "BONUS", 2.0_f64, "MANUAL"],
        )
        .unwrap();

        conn.execute("DELETE FROM instrument_isin_history", [])
            .unwrap();
        conn.execute(
            "DELETE FROM settings WHERE key = ?",
            params![INSTRUMENT_ISIN_HISTORY_BACKFILL_SETTING_KEY],
        )
        .unwrap();

        run_instrument_isin_history_backfill_once(&conn).unwrap();

        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM instrument_isin_history", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(count, 0);
    }

    #[test]
    fn pending_isin_mismatch_recheck_promotes_rows_with_matching_evidence() {
        let conn = Connection::open_in_memory().unwrap();
        prepare_database_connection(&conn).unwrap();

        conn.execute(
            "
              INSERT INTO instrument_isin_history (
                exchange, symbol, isin, effective_date, source, note
              )
              VALUES (?, ?, ?, ?, ?, ?)
            ",
            params![
                "NSE",
                "TRENT",
                "INE849A09999",
                "2026-06-04",
                "NSE_API",
                "seed evidence"
            ],
        )
        .unwrap();
        conn.execute(
            "
              INSERT INTO corporate_action_imports (
                dedupe_key,
                exchange,
                source,
                symbol,
                isin,
                company_name,
                purpose_raw,
                ex_date,
                action_type,
                parse_status,
                review_status,
                message
              )
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ",
            params![
                "trent-pending-mismatch",
                "NSE",
                "NSE_API",
                "TRENT",
                "INE849A09999",
                "TRENT LIMITED",
                "Bonus 1:2",
                "2026-06-04",
                "BONUS",
                "PARSED",
                "PENDING_ISIN_MISMATCH",
                "old mismatch message"
            ],
        )
        .unwrap();

        conn.execute(
            "DELETE FROM settings WHERE key = ?",
            params![PENDING_ISIN_MISMATCH_RECHECK_SETTING_KEY],
        )
        .unwrap();

        run_pending_isin_mismatch_recheck_once(&conn).unwrap();

        let (review_status, message): (String, Option<String>) = conn
            .query_row(
                "
                  SELECT review_status, message
                  FROM corporate_action_imports
                  WHERE dedupe_key = 'trent-pending-mismatch'
                ",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(review_status, "PENDING");
        assert_eq!(
            message.as_deref(),
            Some(
                "Exact symbol matched, and the same official ISIN was already confirmed for this event date in the database."
            )
        );

        let marker = read_setting_value(&conn, PENDING_ISIN_MISMATCH_RECHECK_SETTING_KEY)
            .unwrap()
            .unwrap();
        assert!(!marker.trim().is_empty());
    }

    #[test]
    fn pending_isin_mismatch_recheck_skips_rows_without_matching_evidence() {
        let conn = Connection::open_in_memory().unwrap();
        prepare_database_connection(&conn).unwrap();

        conn.execute(
            "
              INSERT INTO corporate_action_imports (
                dedupe_key,
                exchange,
                source,
                symbol,
                isin,
                company_name,
                purpose_raw,
                ex_date,
                action_type,
                parse_status,
                review_status
              )
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ",
            params![
                "trent-still-mismatch",
                "NSE",
                "NSE_API",
                "TRENT",
                "INE849A09999",
                "TRENT LIMITED",
                "Bonus 1:2",
                "2026-06-04",
                "BONUS",
                "PARSED",
                "PENDING_ISIN_MISMATCH"
            ],
        )
        .unwrap();

        conn.execute(
            "DELETE FROM settings WHERE key = ?",
            params![PENDING_ISIN_MISMATCH_RECHECK_SETTING_KEY],
        )
        .unwrap();

        run_pending_isin_mismatch_recheck_once(&conn).unwrap();

        let review_status: String = conn
            .query_row(
                "
                  SELECT review_status
                  FROM corporate_action_imports
                  WHERE dedupe_key = 'trent-still-mismatch'
                ",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(review_status, "PENDING_ISIN_MISMATCH");
    }
}
