//! CA-04 read-only dividend evaluation.
//!
//! Collects the inputs the India dividend rules need for one dividend notice
//! and returns their evaluation. Query-only: nothing is written, fetched,
//! approved or changed, and B1 deferral is not affected.
use super::*;
use eod_plugin_india_ca::dividend_eligibility::{
    bind_database, evaluate as evaluate_rules, Evaluation, Exchange, FaceValueEvidence, Input, Peer,
};
use eod_plugin_india_ca::event_date_identity::{
    sha256_hex, Determination, SecurityClass, Status as IdentityStatus,
};
use eod_plugin_india_ca::event_price_window::{Resolution, Status as PriceStatus};

/// Days on each side of the ex-date in which a face-value change makes the
/// face value on the ex-date uncertain.
const FACE_VALUE_WINDOW_DAYS: i64 = 45;
const MAX_PEERS: usize = 50;

fn table_exists(c: &Connection, name: &str) -> bool {
    c.query_row(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",
        [name],
        |_| Ok(()),
    )
    .is_ok()
}

fn has_column(c: &Connection, table: &str, column: &str) -> bool {
    c.prepare(&format!(
        "SELECT 1 FROM pragma_table_info('{table}') WHERE name=?"
    ))
    .and_then(|mut s| s.exists([column]))
    .unwrap_or(false)
}

fn database_id(c: &Connection) -> String {
    if !table_exists(c, "corporate_action_history_metadata") {
        return String::new();
    }
    c.query_row(
        "SELECT database_instance_id FROM corporate_action_history_metadata
         WHERE singleton_id=1 AND trim(database_instance_id)<>''",
        [],
        |r| r.get::<_, String>(0),
    )
    .unwrap_or_default()
}

/// Other dividend notices for the same security and ex-date.
fn peers(c: &Connection, row: &CorporateActionImportRow) -> Vec<Peer> {
    let (Some(symbol), Some(ex_date)) = (row.symbol.as_deref(), row.ex_date.as_deref()) else {
        return Vec::new();
    };
    let Ok(mut statement) = c.prepare(
        "SELECT id, purpose_raw, cash_amount, approved_corporate_action_id IS NOT NULL
         FROM corporate_action_imports
         WHERE exchange=?1 AND symbol=?2 AND ex_date=?3 AND action_type='DIVIDEND' AND id<>?4
         ORDER BY id LIMIT ?5",
    ) else {
        return Vec::new();
    };
    statement
        .query_map(
            params![row.exchange, symbol, ex_date, row.id, MAX_PEERS as i64],
            |r| {
                Ok(Peer {
                    import_id: r.get(0)?,
                    purpose_raw: r.get(1)?,
                    cash_amount: r.get(2)?,
                    approved: r.get(3)?,
                })
            },
        )
        .map(|rows| rows.flatten().collect())
        .unwrap_or_default()
}

/// A dividend adjustment already saved for this security on the ex-date.
fn ledger_dividend(c: &Connection, row: &CorporateActionImportRow) -> Option<Option<f64>> {
    let (symbol, ex_date) = (row.symbol.as_deref()?, row.ex_date.as_deref()?);
    if !table_exists(c, "corporate_actions") {
        return None;
    }
    let cash = if has_column(c, "corporate_actions", "cash_amount") {
        "cash_amount"
    } else {
        "NULL"
    };
    c.query_row(
        &format!(
            "SELECT {cash} FROM corporate_actions
             WHERE exchange=?1 AND symbol=?2 AND effective_date=?3 AND action_type='DIVIDEND'
             ORDER BY id LIMIT 1"
        ),
        params![row.exchange, symbol, ex_date],
        |r| r.get::<_, Option<f64>>(0),
    )
    .optional()
    .ok()
    .flatten()
}

/// Face value in force on the ex-date, taken only from a saved face-value
/// change with an official source. The database holds no other dated face
/// value, so without such a row the face value is unknown.
fn face_value(c: &Connection, row: &CorporateActionImportRow) -> Option<FaceValueEvidence> {
    let (symbol, ex_date) = (row.symbol.as_deref()?, row.ex_date.as_deref()?);
    if !table_exists(c, "corporate_actions")
        || !has_column(c, "corporate_actions", "new_face_value")
        || !has_column(c, "corporate_actions", "source")
    {
        return None;
    }
    let (value, source): (f64, Option<String>) = c
        .query_row(
            "SELECT new_face_value, source FROM corporate_actions
             WHERE exchange=?1 AND symbol=?2 AND effective_date<=?3
               AND new_face_value IS NOT NULL AND new_face_value>0
             ORDER BY effective_date DESC, id DESC LIMIT 1",
            params![row.exchange, symbol, ex_date],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .ok()
        .flatten()?;
    let near: bool = c
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM corporate_actions
             WHERE exchange=?1 AND symbol=?2 AND new_face_value IS NOT NULL
               AND abs(julianday(effective_date)-julianday(?3))<=?4)",
            params![row.exchange, symbol, ex_date, FACE_VALUE_WINDOW_DAYS],
            |r| r.get(0),
        )
        .unwrap_or(true);
    let pending_change: bool = c
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM corporate_action_imports
             WHERE exchange=?1 AND symbol=?2 AND action_type='SPLIT'
               AND approved_corporate_action_id IS NULL AND ex_date IS NOT NULL
               AND abs(julianday(ex_date)-julianday(?3))<=?4)",
            params![row.exchange, symbol, ex_date, FACE_VALUE_WINDOW_DAYS],
            |r| r.get(0),
        )
        .unwrap_or(true);
    Some(FaceValueEvidence {
        value,
        official: matches!(source.as_deref(), Some(s) if s != "LEGACY_MUTATED" && s != "MANUAL"),
        change_near_ex_date: near || pending_change,
    })
}

/// Evaluate one dividend notice. Any other action type has no evaluation.
pub(super) fn evaluate(
    c: &Connection,
    row: &CorporateActionImportRow,
    identity: &Determination,
    price: Option<&Resolution>,
) -> Option<Evaluation> {
    if row.action_type != "DIVIDEND" {
        return None;
    }
    let exchange = match row.exchange.as_str() {
        "NSE" => Exchange::Nse,
        "BSE" => Exchange::Bse,
        _ => return None,
    };
    let verified = identity.status == IdentityStatus::Verified;
    let resolved = identity.resolved.as_ref();
    let class = resolved
        .and_then(|i| i.security_class)
        .or(identity.claimed.security_class);
    let price_verified = price.is_some_and(|p| p.status == PriceStatus::VerifiedPriceRoute);
    let source_revision = sha256_hex(
        format!(
            "{}\u{0}{}\u{0}{}\u{0}{}\u{0}{}\u{0}{}",
            row.source,
            row.source_file.as_deref().unwrap_or(""),
            row.purpose_raw,
            row.evidence_count,
            row.latest_evidence_captured_at.as_deref().unwrap_or(""),
            row.latest_evidence_source_locator.as_deref().unwrap_or(""),
        )
        .as_bytes(),
    );
    let input = Input {
        exchange,
        import_id: row.id,
        purpose_raw: row.purpose_raw.clone(),
        parse_status: row.parse_status.clone(),
        parsed_cash_amount: row.cash_amount,
        ex_date: row.ex_date.clone(),
        record_date: row.record_date.clone(),
        ordinary_equity: class.map(|c| c == SecurityClass::OrdinaryEquity),
        identity_verified: verified,
        identity_fingerprint: identity.input_fingerprint.clone(),
        official_bse_code_verified: verified
            && resolved.is_some_and(|i| i.official_code.as_deref().is_some_and(|c| !c.is_empty())),
        official_source: row.evidence_count > 0 && !row.evidence_sources.is_empty(),
        source_revision,
        price_route_verified: price_verified,
        price_route_fingerprint: price
            .map(|p| p.route_fingerprint.clone())
            .unwrap_or_default(),
        previous_close: price
            .filter(|_| price_verified)
            .and_then(|p| p.previous.as_ref())
            .map(|bar| bar.close),
        face_value: face_value(c, row),
        approved_action_id: row.approved_corporate_action_id,
        ledger_dividend_amount: ledger_dividend(c, row),
        peers: peers(c, row),
    };
    Some(bind_database(evaluate_rules(&input), &database_id(c)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use eod_plugin_india_ca::dividend_eligibility::{DividendClass, Label};
    use eod_plugin_india_ca::event_date_identity::{determine, Claim, Input as IdentityInput};

    fn row(id: i64, exchange: &str, purpose: &str, cash: Option<f64>) -> CorporateActionImportRow {
        CorporateActionImportRow {
            verified_adjustment_target: None,
            instrument_is_active: Some(true),
            id,
            exchange: exchange.into(),
            source: "NSE_API".into(),
            source_file: None,
            symbol: Some("FIXDIV".into()),
            isin: Some("INE000A01011".into()),
            bse_scrip_code: None,
            company_name: Some("FIXTURE DIVIDEND LIMITED".into()),
            purpose_raw: purpose.into(),
            ex_date: Some("2026-08-10".into()),
            record_date: Some("2026-08-10".into()),
            action_type: "DIVIDEND".into(),
            ratio_num: None,
            ratio_den: None,
            old_face_value: None,
            new_face_value: None,
            cash_amount: cash,
            factor: None,
            price_factor: None,
            parse_status: "PARSED".into(),
            review_status: "PENDING".into(),
            message: None,
            approved_corporate_action_id: None,
            imported_at: "2026-08-01 00:00:00".into(),
            approved_at: None,
            evidence_count: 1,
            evidence_sources: vec!["NSE_API".into()],
            latest_evidence_captured_at: Some("2026-08-01 00:00:00".into()),
            latest_evidence_source_locator: None,
            latest_evidence_note: None,
        }
    }

    fn unverified_identity(row: &CorporateActionImportRow) -> Determination {
        determine(&IdentityInput {
            claim: Claim {
                exchange: row.exchange.clone(),
                official_code: None,
                symbol: row.symbol.clone(),
                isin: row.isin.clone(),
                security_class: None,
                settlement_series: None,
                effective_date: row.ex_date.clone(),
            },
            observations: Vec::new(),
            transitions: Vec::new(),
        })
    }

    fn fixture_database() -> Connection {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE corporate_action_imports(
               id INTEGER PRIMARY KEY, exchange TEXT, symbol TEXT, ex_date TEXT, action_type TEXT,
               purpose_raw TEXT, cash_amount REAL, approved_corporate_action_id INTEGER);
             CREATE TABLE corporate_actions(
               id INTEGER PRIMARY KEY, exchange TEXT, symbol TEXT, effective_date TEXT,
               action_type TEXT, factor REAL, cash_amount REAL, new_face_value REAL, source TEXT);",
        )
        .unwrap();
        c
    }

    fn snapshot(c: &Connection) -> (i64, i64, i64) {
        (
            c.query_row("SELECT COUNT(*) FROM corporate_action_imports", [], |r| {
                r.get(0)
            })
            .unwrap(),
            c.query_row("SELECT COUNT(*) FROM corporate_actions", [], |r| r.get(0))
                .unwrap(),
            c.query_row("SELECT total_changes()", [], |r| r.get(0))
                .unwrap(),
        )
    }

    /// FIXTURE database. Every row is invented.
    #[test]
    fn evaluation_reads_peers_ledger_and_face_value_and_writes_nothing() {
        let c = fixture_database();
        c.execute_batch(
            "INSERT INTO corporate_action_imports VALUES
               (10,'NSE','FIXDIV','2026-08-10','DIVIDEND','Interim Dividend - Rs 3 Per Share',3.0,NULL),
               (11,'NSE','FIXDIV','2026-08-10','DIVIDEND','Special Dividend - Rs 2 Per Share',2.0,NULL),
               (12,'NSE','FIXDIV','2026-08-10','DIVIDEND','Interim Dividend - Rs 3 Per Share',3.0,NULL),
               (13,'NSE','OTHER','2026-08-10','DIVIDEND','Interim Dividend - Rs 9 Per Share',9.0,NULL),
               (14,'BSE','FIXDIV','2026-08-10','DIVIDEND','Interim Dividend - Rs 3 Per Share',3.0,NULL);
             INSERT INTO corporate_actions VALUES
               (1,'NSE','FIXDIV','2020-01-01','SPLIT',5.0,NULL,2.0,'OFFICIAL');",
        )
        .unwrap();
        let before = snapshot(&c);

        let first = row(10, "NSE", "Interim Dividend - Rs 3 Per Share", Some(3.0));
        let identity = unverified_identity(&first);
        let e = evaluate(&c, &first, &identity, None).unwrap();
        assert_eq!(e.class, DividendClass::Interim);
        assert_eq!(
            e.same_day_payment_ids,
            vec![11],
            "the special dividend is a separate payment"
        );
        assert_eq!(e.repeated_notice_of, None, "import 10 is the earliest copy");
        assert_eq!(
            e.label,
            Label::NeedsEvidence,
            "identity and price are not verified"
        );
        assert!(!e.eligible_now && !e.route_enabled);

        let repeat = row(12, "NSE", "Interim Dividend - Rs 3 Per Share", Some(3.0));
        let e = evaluate(&c, &repeat, &identity, None).unwrap();
        assert_eq!(e.label, Label::RepeatedNotice);
        assert_eq!(e.repeated_notice_of, Some(10));

        // Percentage: the face value comes from the saved official split.
        let percentage = row(15, "NSE", "Dividend - 50%", None);
        let e = evaluate(&c, &percentage, &identity, None).unwrap();
        assert_eq!(e.class, DividendClass::Percentage);
        assert_eq!(e.per_share_cash, Some(1.0));

        // A saved dividend adjustment on the ex-date is reported first.
        c.execute(
            "INSERT INTO corporate_actions VALUES
               (2,'NSE','FIXDIV','2026-08-10','DIVIDEND',1.01,3.0,NULL,'OFFICIAL')",
            [],
        )
        .unwrap();
        let e = evaluate(&c, &first, &identity, None).unwrap();
        assert_eq!(e.label, Label::PreviouslyRepresented);

        // Only the one fixture insert above changed the database.
        let after = snapshot(&c);
        assert_eq!(after.0, before.0);
        assert_eq!(after.1, before.1 + 1);
        assert_eq!(after.2, before.2 + 1);

        // Other action types and exchanges have no dividend evaluation.
        let mut split = row(16, "NSE", "Split", None);
        split.action_type = "SPLIT".into();
        assert!(evaluate(&c, &split, &identity, None).is_none());
    }

    #[test]
    fn a_face_value_change_near_the_ex_date_blocks_a_percentage_dividend() {
        let c = fixture_database();
        c.execute_batch(
            "INSERT INTO corporate_actions VALUES
               (1,'NSE','FIXDIV','2026-07-20','SPLIT',5.0,NULL,2.0,'OFFICIAL');",
        )
        .unwrap();
        let percentage = row(15, "NSE", "Dividend - 50%", None);
        let identity = unverified_identity(&percentage);
        let e = evaluate(&c, &percentage, &identity, None).unwrap();
        assert_eq!(e.per_share_cash, None);
        assert!(e
            .checks
            .iter()
            .any(|check| check.code == "POSITIVE_PER_SHARE_CASH"
                && check.detail.contains("face-value change")));

        // A face value from a non-official ledger row is not used.
        let c = fixture_database();
        c.execute_batch(
            "INSERT INTO corporate_actions VALUES
               (1,'NSE','FIXDIV','2020-01-01','SPLIT',5.0,NULL,2.0,'LEGACY_MUTATED');",
        )
        .unwrap();
        assert_eq!(
            evaluate(&c, &percentage, &identity, None)
                .unwrap()
                .per_share_cash,
            None
        );

        // An older read-only database without these tables still evaluates.
        let empty = Connection::open_in_memory().unwrap();
        let e = evaluate(&empty, &percentage, &identity, None).unwrap();
        assert_eq!(e.label, Label::NeedsEvidence);
        assert_eq!(e.basis.database_id, "");
    }
}
