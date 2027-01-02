//! ISINs of the past as evidence for corporate actions: strict inserts for the maintenance,
//! and the imports that waited for an ISIN.
use super::{normalize_exchange, normalize_optional_text, normalize_symbol, AppResult};
use eod_core::plugin_host::database_hooks::IsinEvidence;
use rusqlite::{params, Connection};

#[derive(Clone, Debug, PartialEq, Eq)]
#[cfg_attr(not(any(test, feature = "maintenance-cli")), allow(dead_code))]
pub(crate) enum StrictHistoricalIsinInsertOutcome {
    Inserted(i64),
    MatchingV192Row(i64),
    ExistingExternalMatch(i64),
    Conflict {
        existing_id: i64,
        existing_isin: String,
    },
}

#[cfg_attr(not(any(test, feature = "maintenance-cli")), allow(dead_code))]
pub(crate) fn insert_historical_isin_evidence_strict_no_promotion(
    connection: &Connection,
    exchange: &str,
    symbol: &str,
    isin: &str,
    effective_date: &str,
    source: &str,
    source_ref: Option<&str>,
    note: &str,
) -> AppResult<StrictHistoricalIsinInsertOutcome> {
    let normalized_exchange = normalize_exchange(exchange)?;
    let normalized_symbol = normalize_symbol(symbol)?;
    let normalized_isin = normalize_optional_text(Some(isin))
        .ok_or_else(|| "Strict historical ISIN evidence requires an ISIN.".to_string())?;
    let normalized_effective_date = super::normalize_trade_date(effective_date)?;
    let normalized_source = normalize_optional_text(Some(source))
        .ok_or_else(|| "Strict historical ISIN evidence requires a source.".to_string())?;
    let normalized_source_ref = normalize_optional_text(source_ref);
    let normalized_note = normalize_optional_text(Some(note))
        .ok_or_else(|| "Strict historical ISIN evidence requires a provenance note.".to_string())?;

    let mut statement = connection
        .prepare(
            "
              SELECT id, isin, note
              FROM instrument_isin_history
              WHERE exchange = ?
                AND symbol = ?
                AND COALESCE(effective_date, '') = ?
              ORDER BY id ASC
            ",
        )
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map(
            params![
                normalized_exchange.as_str(),
                normalized_symbol.as_str(),
                normalized_effective_date.as_str()
            ],
            |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, Option<String>>(2)?,
                ))
            },
        )
        .map_err(|error| error.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| error.to_string())?;

    if rows.len() > 1 {
        return Err(format!(
            "Strict historical ISIN insert found {} exact exchange/symbol/date rows; manual investigation is required.",
            rows.len()
        ));
    }
    if let Some((existing_id, existing_isin, existing_note)) = rows.into_iter().next() {
        if existing_isin == normalized_isin {
            if existing_note
                .as_deref()
                .map(|value| value.starts_with("V1.9.2 controlled historical-ISIN bootstrap;"))
                .unwrap_or(false)
            {
                return Ok(StrictHistoricalIsinInsertOutcome::MatchingV192Row(
                    existing_id,
                ));
            }
            return Ok(StrictHistoricalIsinInsertOutcome::ExistingExternalMatch(
                existing_id,
            ));
        }
        return Ok(StrictHistoricalIsinInsertOutcome::Conflict {
            existing_id,
            existing_isin,
        });
    }

    connection
        .execute(
            "
              INSERT INTO instrument_isin_history (
                exchange,
                symbol,
                isin,
                effective_date,
                source,
                source_ref,
                note,
                created_at,
                updated_at
              )
              VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
            ",
            params![
                normalized_exchange,
                normalized_symbol,
                normalized_isin,
                normalized_effective_date,
                normalized_source,
                normalized_source_ref,
                normalized_note,
            ],
        )
        .map_err(|error| error.to_string())?;

    Ok(StrictHistoricalIsinInsertOutcome::Inserted(
        connection.last_insert_rowid(),
    ))
}

#[derive(Clone, Debug, PartialEq, Eq)]
#[cfg_attr(not(any(test, feature = "maintenance-cli")), allow(dead_code))]
pub(crate) enum V113B1StrictHistoricalIsinInsertOutcome {
    Inserted(i64),
    MatchingAuthorizedRow(i64),
    ExistingExternalMatch(i64),
    Conflict {
        existing_id: i64,
        existing_isin: String,
    },
}

/// V1.13B-1 additive strict historical-ISIN writer.
///
/// This intentionally does not call the ordinary upsert path and therefore has
/// no Corporate Action promotion side effect. An existing row is idempotent
/// only when the exact authorized source/source_ref/note provenance matches.
#[cfg_attr(not(any(test, feature = "maintenance-cli")), allow(dead_code))]
pub(crate) fn insert_historical_isin_evidence_v113b1_strict_no_promotion(
    connection: &Connection,
    exchange: &str,
    symbol: &str,
    isin: &str,
    effective_date: &str,
    source: &str,
    source_ref: Option<&str>,
    note: &str,
) -> AppResult<V113B1StrictHistoricalIsinInsertOutcome> {
    let normalized_exchange = normalize_exchange(exchange)?;
    let normalized_symbol = normalize_symbol(symbol)?;
    let normalized_isin = normalize_optional_text(Some(isin))
        .ok_or_else(|| "V1.13B-1 historical ISIN evidence requires an ISIN.".to_string())?;
    let normalized_effective_date = super::normalize_trade_date(effective_date)?;
    let normalized_source = normalize_optional_text(Some(source))
        .ok_or_else(|| "V1.13B-1 historical ISIN evidence requires a source.".to_string())?;
    let normalized_source_ref = normalize_optional_text(source_ref);
    let normalized_note = normalize_optional_text(Some(note)).ok_or_else(|| {
        "V1.13B-1 historical ISIN evidence requires a provenance note.".to_string()
    })?;

    let mut statement = connection
        .prepare(
            "
              SELECT id, isin, source, source_ref, note
              FROM instrument_isin_history
              WHERE exchange = ?
                AND symbol = ?
                AND COALESCE(effective_date, '') = ?
              ORDER BY id ASC
            ",
        )
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map(
            params![
                normalized_exchange.as_str(),
                normalized_symbol.as_str(),
                normalized_effective_date.as_str()
            ],
            |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, Option<String>>(2)?,
                    row.get::<_, Option<String>>(3)?,
                    row.get::<_, Option<String>>(4)?,
                ))
            },
        )
        .map_err(|error| error.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| error.to_string())?;

    if rows.len() > 1 {
        return Err(format!(
            "V1.13B-1 strict historical ISIN insert found {} exact exchange/symbol/date rows; manual investigation is required.",
            rows.len()
        ));
    }

    if let Some((existing_id, existing_isin, existing_source, existing_source_ref, existing_note)) =
        rows.into_iter().next()
    {
        if existing_isin == normalized_isin {
            let provenance_matches = normalize_optional_text(existing_source.as_deref())
                == Some(normalized_source.clone())
                && normalize_optional_text(existing_source_ref.as_deref()) == normalized_source_ref
                && normalize_optional_text(existing_note.as_deref())
                    == Some(normalized_note.clone());
            if provenance_matches {
                return Ok(
                    V113B1StrictHistoricalIsinInsertOutcome::MatchingAuthorizedRow(existing_id),
                );
            }
            return Ok(V113B1StrictHistoricalIsinInsertOutcome::ExistingExternalMatch(existing_id));
        }
        return Ok(V113B1StrictHistoricalIsinInsertOutcome::Conflict {
            existing_id,
            existing_isin,
        });
    }

    connection
        .execute(
            "
              INSERT INTO instrument_isin_history (
                exchange,
                symbol,
                isin,
                effective_date,
                source,
                source_ref,
                note,
                created_at,
                updated_at
              )
              VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
            ",
            params![
                normalized_exchange,
                normalized_symbol,
                normalized_isin,
                normalized_effective_date,
                normalized_source,
                normalized_source_ref,
                normalized_note,
            ],
        )
        .map_err(|error| error.to_string())?;

    Ok(V113B1StrictHistoricalIsinInsertOutcome::Inserted(
        connection.last_insert_rowid(),
    ))
}

/// Runs when the core has saved the ISIN that a symbol had from a date on: an import that
/// waited for that ISIN goes back to the review.
pub(crate) fn promote_matching_pending_isin_mismatch_imports(
    connection: &Connection,
    evidence: &IsinEvidence<'_>,
) -> AppResult<()> {
    connection
        .execute(
            "
              UPDATE corporate_action_imports
              SET review_status = 'PENDING',
                  message = 'Exact symbol matched, and the same official ISIN was already confirmed for this event date in the database.'
              WHERE review_status = 'PENDING_ISIN_MISMATCH'
                AND exchange = ?
                AND symbol = ?
                AND isin = ?
                AND COALESCE(ex_date, '') = COALESCE(?, '')
            ",
            params![
                evidence.exchange,
                evidence.symbol,
                evidence.isin,
                evidence.effective_date
            ],
        )
        .map_err(|error| error.to_string())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::super::instrument_mutations::*;
    use super::super::prepare_database_connection;
    use super::*;

    #[test]
    fn p4b8a_scan_and_official_history_keep_original_provenance() {
        let c = Connection::open_in_memory().unwrap();
        prepare_database_connection(&c).unwrap();
        for (first, second) in [
            ("VERIFIED_PRICE_SCAN", "NSE_API"),
            ("NSE_API", "VERIFIED_PRICE_SCAN"),
        ] {
            for (source, note) in [(first, "original"), (second, "later")] {
                upsert_instrument_isin_history_evidence(
                    &c,
                    "NSE",
                    first,
                    "INE849A09999",
                    Some("2026-06-04"),
                    Some(source),
                    Some(source),
                    Some(note),
                )
                .unwrap();
            }
            let stored: (String, String, String) = c
                .query_row(
                    "SELECT source,source_ref,note FROM instrument_isin_history WHERE symbol=?",
                    [first],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .unwrap();
            assert_eq!(stored, (first.into(), first.into(), "original".into()));
        }
    }

    #[test]
    fn upsert_instrument_isin_history_evidence_promotes_matching_pending_mismatch_rows() {
        let connection = Connection::open_in_memory().unwrap();
        prepare_database_connection(&connection).unwrap();

        connection
            .execute(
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
                    "trent-live-mismatch",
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
                    "stale mismatch"
                ],
            )
            .unwrap();

        upsert_instrument_isin_history_evidence(
            &connection,
            "NSE",
            "TRENT",
            "INE849A09999",
            Some("2026-06-04"),
            Some("NSE_API"),
            Some("https://example.test/trent"),
            Some("live evidence"),
        )
        .unwrap();

        let (review_status, message): (String, Option<String>) = connection
            .query_row(
                "
                  SELECT review_status, message
                  FROM corporate_action_imports
                  WHERE dedupe_key = 'trent-live-mismatch'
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
    }

    #[test]
    fn upsert_instrument_isin_history_evidence_leaves_other_mismatch_rows_unchanged() {
        let connection = Connection::open_in_memory().unwrap();
        prepare_database_connection(&connection).unwrap();

        connection
            .execute(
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
                    "trent-still-live-mismatch",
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

        upsert_instrument_isin_history_evidence(
            &connection,
            "NSE",
            "TRENT",
            "INE849A09999",
            Some("2026-06-05"),
            Some("NSE_API"),
            None,
            Some("different-date evidence"),
        )
        .unwrap();

        let review_status: String = connection
            .query_row(
                "
                  SELECT review_status
                  FROM corporate_action_imports
                  WHERE dedupe_key = 'trent-still-live-mismatch'
                ",
                [],
                |row| row.get(0),
            )
            .unwrap();

        assert_eq!(review_status, "PENDING_ISIN_MISMATCH");
    }

    #[test]
    fn phase1_v192_strict_insert_adds_exact_history_without_promoting_imports() {
        let connection = Connection::open_in_memory().unwrap();
        prepare_database_connection(&connection).unwrap();
        connection.execute(
            "INSERT INTO corporate_action_imports (dedupe_key,exchange,source,symbol,isin,company_name,purpose_raw,ex_date,action_type,parse_status,review_status) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
            params!["v192-pending","NSE","NSE_API","ABC","INE000A01010","ABC LIMITED","Split 10 to 5","2020-01-15","SPLIT","PARSED","PENDING_ISIN_MISMATCH"],
        ).unwrap();

        let outcome = insert_historical_isin_evidence_strict_no_promotion(
            &connection,
            "NSE",
            "ABC",
            "INE000A01010",
            "2020-01-15",
            "NSE_API",
            Some("https://www.nseindia.com/api/corporates-corporateActions"),
            "V1.9.2 controlled historical-ISIN bootstrap; importIds=1; evidenceIds=1; candidateFingerprints=abc; planFingerprint=def",
        ).unwrap();
        assert!(matches!(
            outcome,
            StrictHistoricalIsinInsertOutcome::Inserted(_)
        ));
        let status: String = connection.query_row(
            "SELECT review_status FROM corporate_action_imports WHERE dedupe_key='v192-pending'",
            [],
            |row| row.get(0),
        ).unwrap();
        assert_eq!(status, "PENDING_ISIN_MISMATCH");
    }

    #[test]
    fn phase1_v192_strict_insert_rejects_conflicting_exact_date_isin() {
        let connection = Connection::open_in_memory().unwrap();
        prepare_database_connection(&connection).unwrap();
        connection.execute(
            "INSERT INTO instrument_isin_history (exchange,symbol,isin,effective_date,source,note,created_at,updated_at) VALUES ('NSE','ABC','INE999Z01010','2020-01-15','TEST','external',datetime('now'),datetime('now'))",
            [],
        ).unwrap();
        let outcome = insert_historical_isin_evidence_strict_no_promotion(
            &connection,"NSE","ABC","INE000A01010","2020-01-15","NSE_API",None,
            "V1.9.2 controlled historical-ISIN bootstrap; importIds=1; evidenceIds=1; candidateFingerprints=abc; planFingerprint=def",
        ).unwrap();
        assert_eq!(
            outcome,
            StrictHistoricalIsinInsertOutcome::Conflict {
                existing_id: 1,
                existing_isin: "INE999Z01010".to_string()
            }
        );
    }

    #[test]
    fn phase1_v192_strict_insert_does_not_modify_unrelated_pending_isin_mismatch() {
        let connection = Connection::open_in_memory().unwrap();
        prepare_database_connection(&connection).unwrap();
        connection.execute(
            "INSERT INTO corporate_action_imports (dedupe_key,exchange,source,symbol,isin,company_name,purpose_raw,ex_date,action_type,parse_status,review_status) VALUES ('unrelated','NSE','NSE_API','ABC','INE000A01010','ABC LIMITED','Split','2020-01-15','SPLIT','PARSED','PENDING_ISIN_MISMATCH')",
            [],
        ).unwrap();
        let _ = insert_historical_isin_evidence_strict_no_promotion(
            &connection,"NSE","ABC","INE000A01010","2020-01-15","NSE_API",None,
            "V1.9.2 controlled historical-ISIN bootstrap; importIds=99; evidenceIds=99; candidateFingerprints=abc; planFingerprint=def",
        ).unwrap();
        let status: String = connection
            .query_row(
                "SELECT review_status FROM corporate_action_imports WHERE dedupe_key='unrelated'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(status, "PENDING_ISIN_MISMATCH");
    }

    #[test]
    fn phase1_v192_strict_insert_recognizes_matching_v192_provenance() {
        let connection = Connection::open_in_memory().unwrap();
        prepare_database_connection(&connection).unwrap();
        connection.execute(
            "INSERT INTO instrument_isin_history (exchange,symbol,isin,effective_date,source,note,created_at,updated_at) VALUES ('NSE','ABC','INE000A01010','2020-01-15','NSE_API','V1.9.2 controlled historical-ISIN bootstrap; importIds=1; evidenceIds=1; candidateFingerprints=abc; planFingerprint=def',datetime('now'),datetime('now'))",
            [],
        ).unwrap();
        let outcome = insert_historical_isin_evidence_strict_no_promotion(
            &connection,"NSE","ABC","INE000A01010","2020-01-15","NSE_API",None,
            "V1.9.2 controlled historical-ISIN bootstrap; importIds=1; evidenceIds=1; candidateFingerprints=abc; planFingerprint=def",
        ).unwrap();
        assert_eq!(
            outcome,
            StrictHistoricalIsinInsertOutcome::MatchingV192Row(1)
        );
    }

    #[test]
    fn v113b1_strict_insert_recognizes_matching_authorized_provenance() {
        let connection = Connection::open_in_memory().unwrap();
        prepare_database_connection(&connection).unwrap();
        connection.execute(
            "INSERT INTO instrument_isin_history (exchange,symbol,isin,effective_date,source,source_ref,note,created_at,updated_at)
             VALUES ('NSE','TITAN','INE280A01010','2011-06-23','V1.12.1_EXTERNAL_EVIDENCE','V112-EVID-0001',
             'V1.13 controlled identity repair; importIds=12841; evidence=V112-EVID-0001',datetime('now'),datetime('now'))",
            [],
        ).unwrap();

        let outcome = insert_historical_isin_evidence_v113b1_strict_no_promotion(
            &connection,
            "NSE",
            "TITAN",
            "INE280A01010",
            "2011-06-23",
            "V1.12.1_EXTERNAL_EVIDENCE",
            Some("V112-EVID-0001"),
            "V1.13 controlled identity repair; importIds=12841; evidence=V112-EVID-0001",
        )
        .unwrap();

        assert_eq!(
            outcome,
            V113B1StrictHistoricalIsinInsertOutcome::MatchingAuthorizedRow(1)
        );
        let count: i64 = connection.query_row(
            "SELECT COUNT(*) FROM instrument_isin_history WHERE exchange='NSE' AND symbol='TITAN' AND effective_date='2011-06-23'",
            [],
            |row| row.get(0),
        ).unwrap();
        assert_eq!(count, 1);
    }

    #[test]
    fn v113b1_strict_insert_does_not_adopt_unbound_matching_row() {
        let connection = Connection::open_in_memory().unwrap();
        prepare_database_connection(&connection).unwrap();
        connection.execute(
            "INSERT INTO instrument_isin_history (exchange,symbol,isin,effective_date,source,source_ref,note,created_at,updated_at)
             VALUES ('NSE','TITAN','INE280A01010','2011-06-23','OTHER_SOURCE','OTHER-REF','external',datetime('now'),datetime('now'))",
            [],
        ).unwrap();

        let outcome = insert_historical_isin_evidence_v113b1_strict_no_promotion(
            &connection,
            "NSE",
            "TITAN",
            "INE280A01010",
            "2011-06-23",
            "V1.12.1_EXTERNAL_EVIDENCE",
            Some("V112-EVID-0001"),
            "V1.13 controlled identity repair; importIds=12841; evidence=V112-EVID-0001",
        )
        .unwrap();

        assert_eq!(
            outcome,
            V113B1StrictHistoricalIsinInsertOutcome::ExistingExternalMatch(1)
        );
    }

    #[test]
    fn v113b1_strict_insert_rejects_conflicting_exact_date_isin() {
        let connection = Connection::open_in_memory().unwrap();
        prepare_database_connection(&connection).unwrap();
        connection.execute(
            "INSERT INTO instrument_isin_history (exchange,symbol,isin,effective_date,source,note,created_at,updated_at)
             VALUES ('NSE','TITAN','INE999Z01010','2011-06-23','TEST','external',datetime('now'),datetime('now'))",
            [],
        ).unwrap();

        let outcome = insert_historical_isin_evidence_v113b1_strict_no_promotion(
            &connection,
            "NSE",
            "TITAN",
            "INE280A01010",
            "2011-06-23",
            "V1.12.1_EXTERNAL_EVIDENCE",
            Some("V112-EVID-0001"),
            "V1.13 controlled identity repair; importIds=12841; evidence=V112-EVID-0001",
        )
        .unwrap();

        assert_eq!(
            outcome,
            V113B1StrictHistoricalIsinInsertOutcome::Conflict {
                existing_id: 1,
                existing_isin: "INE999Z01010".to_string()
            }
        );
    }

    #[test]
    fn v113b1_strict_insert_adds_exact_history_without_promoting_imports() {
        let connection = Connection::open_in_memory().unwrap();
        prepare_database_connection(&connection).unwrap();
        connection.execute(
            "INSERT INTO corporate_action_imports
             (dedupe_key,exchange,source,symbol,isin,company_name,purpose_raw,ex_date,action_type,parse_status,review_status)
             VALUES ('v113b1-pending','NSE','NSE_API','TITAN','INE280A01010','Titan Company Limited','Bonus','2011-06-23','BONUS','PARSED','UNRESOLVED')",
            [],
        ).unwrap();

        let outcome = insert_historical_isin_evidence_v113b1_strict_no_promotion(
            &connection,
            "NSE",
            "TITAN",
            "INE280A01010",
            "2011-06-23",
            "V1.12.1_EXTERNAL_EVIDENCE",
            Some("V112-EVID-0001"),
            "V1.13 controlled identity repair; importIds=12841; evidence=V112-EVID-0001",
        )
        .unwrap();

        assert!(matches!(
            outcome,
            V113B1StrictHistoricalIsinInsertOutcome::Inserted(_)
        ));
        let status: String = connection.query_row(
            "SELECT review_status FROM corporate_action_imports WHERE dedupe_key='v113b1-pending'",
            [],
            |row| row.get(0),
        ).unwrap();
        assert_eq!(status, "UNRESOLVED");
    }
}
