//! Read-only IPC projection. Do not change the import used by grants or fingerprints.
use super::*;
use eod_plugin_india_ca::import_decision::{assess, Assessment, Facts};
use serde::Serialize;
use sha2::{Digest, Sha256};
pub(super) mod receipt;

#[derive(Serialize)]
pub struct ReviewedImport {
    #[serde(flatten)]
    record: CorporateActionImportRow,
    decision: Option<ImportDecision>,
    /// CA-02A identity verification. Separate from the stored decision, price
    /// availability and eligibility; absent on list and report reads.
    #[serde(rename = "eventDateIdentity", skip_serializing_if = "Option::is_none")]
    event_date_identity: Option<eod_plugin_india_ca::event_date_identity::Determination>,
    /// CA-02B price-window resolution for the verified identity. Read-only.
    #[serde(rename = "eventPriceWindow", skip_serializing_if = "Option::is_none")]
    event_price_window: Option<eod_plugin_india_ca::event_price_window::Resolution>,
    /// CA-04: read-only dividend evaluation. Review only; grants no eligibility.
    #[serde(rename = "dividendEvaluation", skip_serializing_if = "Option::is_none")]
    dividend_evaluation: Option<eod_plugin_india_ca::dividend_eligibility::Evaluation>,
    /// CA-05: rights terms verification with the theoretical ex-rights calculation.
    #[serde(rename = "rightsVerification", skip_serializing_if = "Option::is_none")]
    rights_verification: Option<eod_plugin_india_ca::rights_demerger::RightsVerification>,
    /// CA-05: demerger evidence verification. A saved factor is shown, never changed.
    #[serde(
        rename = "demergerVerification",
        skip_serializing_if = "Option::is_none"
    )]
    demerger_verification: Option<eod_plugin_india_ca::rights_demerger::DemergerVerification>,
    /// Rights self-service: may this open notice be approved, and why not.
    /// Exact-ID reads only. Approval asks the same question again.
    #[serde(rename = "rightsApproval", skip_serializing_if = "Option::is_none")]
    rights_approval: Option<eod_plugin_india_ca::rights_approval::RightsApproval>,
    /// Terms the owner saved on this notice. Exact-ID reads only.
    #[serde(rename = "rightsSavedTerms", skip_serializing_if = "Option::is_none")]
    rights_saved_terms: Option<rights_completion::SavedTerms>,
    /// The owner set this notice aside: no official proof available.
    #[serde(rename = "rightsSetAside", skip_serializing_if = "Option::is_none")]
    rights_set_aside: Option<eod_plugin_india_ca::rights_approval::SetAside>,
}

impl ReviewedImport {
    pub(super) fn into_report_row(
        self,
    ) -> AppResult<(CorporateActionImportRow, serde_json::Value)> {
        let decision = self.decision.ok_or("Stored import decision unavailable.")?;
        Ok((
            self.record,
            serde_json::to_value(decision).map_err(|e| e.to_string())?,
        ))
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ImportDecision {
    database_id: String,
    review_fingerprint: String,
    event_key: String,
    source_import_id: i64,
    component_id: String,
    ledger_action_id: Option<i64>,
    evidence_id: Option<i64>,
    scan_id: Option<i64>,
    scan_status: Option<String>,
    closes_observed: bool,
    indicative_share_factor: Option<f64>,
    indicative_price_factor: Option<f64>,
    // No historical inference from timestamps, links, grant issuance or local reports.
    actor: Option<String>,
    approval_route: Option<String>,
    confirmation_receipt_id: Option<String>,
    confirmed_at: Option<String>,
    approval_effect: Option<String>,
    #[serde(flatten)]
    assessment: Assessment,
}

#[derive(Default)]
struct Observation {
    receipt: Option<receipt::Stored>,
    ledger_present: bool,
    evidence_id: Option<i64>,
    scan_id: Option<i64>,
    status: Option<String>,
    previous: Option<f64>,
    ex: Option<f64>,
}

fn positive(value: Option<f64>) -> Option<f64> {
    value.filter(|v| v.is_finite() && *v > 0.0)
}

fn decision(database_id: &str, r: &CorporateActionImportRow, obs: Observation) -> ImportDecision {
    // Source event, never a deduplication key. Only an explicit compound notice
    // can share a key. Distinct same-date cash components keep their own IDs.
    let shares = matches!(r.action_type.as_str(), "SPLIT" | "BONUS");
    let combined = shares
        && r.symbol.is_some()
        && r.isin.is_some()
        && r.ex_date.is_some()
        && split_bonus_preparation::components(&r.purpose_raw).is_some();
    let key = if combined {
        serde_json::json!([
            database_id,
            r.exchange,
            r.symbol,
            r.isin,
            r.ex_date,
            r.record_date,
            r.source,
            r.source_file,
            r.purpose_raw
        ])
    } else {
        serde_json::json!([database_id, r.exchange, r.id])
    };
    let closes_observed = positive(obs.previous).is_some() && positive(obs.ex).is_some();
    let assessment = assess(Facts {
        family: &r.action_type,
        purpose: &r.purpose_raw,
        status: &r.review_status,
        parsed: r.parse_status == "PARSED",
        linked: r.approved_corporate_action_id.is_some(),
        ledger_present: obs.ledger_present,
        identified: r.symbol.as_deref().is_some_and(|s| !s.trim().is_empty()),
        inactive: r.instrument_is_active == Some(false) && r.verified_adjustment_target.is_none(),
        dated: r.ex_date.is_some(),
        has_terms: [
            r.ratio_num,
            r.ratio_den,
            r.cash_amount,
            r.old_face_value,
            r.new_face_value,
            r.factor,
            r.price_factor,
        ]
        .iter()
        .any(Option::is_some),
        rights_terms: [r.ratio_num, r.ratio_den, r.cash_amount]
            .into_iter()
            .all(|v| positive(v).is_some()),
        nse_dividend: r.exchange == "NSE"
            && r.source == "NSE_API"
            && r.parse_status == "PARSED"
            && r.review_status == "PENDING",
        scan_status: obs.status.as_deref(),
        closes_observed,
    });
    let share_factor = if shares { positive(r.factor) } else { None };
    let receipt = obs
        .receipt
        .filter(|entry| obs.ledger_present && entry.matches(database_id, r));
    // The client echoes this digest from the reviewed row. It grants no authority.
    let review_fingerprint = format!(
        "{:x}",
        Sha256::digest(
            serde_json::json!([
                database_id,
                assessment.policy_version,
                r,
                obs.evidence_id,
                obs.scan_id,
                obs.status,
                obs.previous,
                obs.ex
            ])
            .to_string()
        )
    );
    ImportDecision {
        review_fingerprint,
        database_id: database_id.into(),
        event_key: format!("source-v1:{:x}", Sha256::digest(key.to_string())),
        source_import_id: r.id,
        component_id: format!("{}:{}", r.id, r.action_type),
        ledger_action_id: r.approved_corporate_action_id,
        evidence_id: obs.evidence_id,
        scan_id: obs.scan_id,
        scan_status: obs.status,
        closes_observed,
        indicative_share_factor: share_factor,
        indicative_price_factor: if shares {
            positive(share_factor.map(f64::recip))
        } else {
            positive(r.price_factor)
        },
        actor: None,
        approval_route: receipt.as_ref().map(|entry| entry.route.clone()),
        confirmation_receipt_id: receipt.as_ref().map(|entry| entry.id.clone()),
        confirmed_at: receipt.as_ref().map(|entry| entry.confirmed_at.clone()),
        approval_effect: receipt.map(|entry| entry.effect),
        assessment,
    }
}

pub(super) fn snapshot(
    connection: &Connection,
    read: impl FnOnce(&Connection) -> AppResult<Vec<CorporateActionImportRow>>,
) -> AppResult<Vec<ReviewedImport>> {
    let tx = connection
        .unchecked_transaction()
        .map_err(|e| e.to_string())?;
    let rows = read(&tx)?;
    let projected = project(&tx, rows)?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(projected)
}

/// Exact-ID read with event-date identity in the same read snapshot. A failed
/// identity read leaves the field absent and never blocks the reviewed rows.
pub(super) fn snapshot_with_identity(
    connection: &Connection,
    folder: Option<&Path>,
    captures: Option<&Path>,
    read: impl FnOnce(&Connection) -> AppResult<Vec<CorporateActionImportRow>>,
) -> AppResult<Vec<ReviewedImport>> {
    let tx = connection
        .unchecked_transaction()
        .map_err(|e| e.to_string())?;
    let rows = read(&tx)?;
    let mut projected = project(&tx, rows)?;
    let chain = event_date_identity::load_chain_source(&tx).unwrap_or(None);
    let masters = event_date_identity::load_master_captures(captures);
    let face_values = projected
        .iter()
        .any(|entry| entry.record.action_type == "RIGHTS")
        .then(|| rights_demerger::FaceValueLists::load(folder))
        .unwrap_or_default();
    for entry in &mut projected {
        let Ok((identity, evidence)) = event_date_identity::evaluate_with_evidence(
            &tx,
            &event_date_identity::Subject::of(&entry.record),
            chain.as_ref(),
            &masters,
        ) else {
            continue;
        };
        entry.event_price_window = folder.map(|folder| {
            event_price_window::evaluate(&tx, folder, &entry.record, &identity, &evidence)
        });
        entry.dividend_evaluation = dividend_evaluation::evaluate(
            &tx,
            &entry.record,
            &identity,
            entry.event_price_window.as_ref(),
        );
        if entry.record.action_type == "RIGHTS" {
            // Unreadable owner terms leave both fields absent: never Ready.
            if let Ok((judged, saved)) = judge_rights(
                &tx,
                folder,
                &entry.record,
                &identity,
                entry.event_price_window.as_ref(),
                chain.as_ref(),
                &face_values,
            ) {
                entry.rights_verification = Some(judged.verification);
                entry.rights_approval = entry
                    .record
                    .approved_corporate_action_id
                    .is_none()
                    .then_some(judged.approval);
                entry.rights_saved_terms = saved;
            }
        }
        entry.demerger_verification = rights_demerger::evaluate_demerger(
            &tx,
            &entry.record,
            &identity,
            entry.event_price_window.as_ref(),
            None,
        );
        entry.event_date_identity = Some(identity);
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(projected)
}

fn judge_rights(
    tx: &Connection,
    folder: Option<&Path>,
    row: &CorporateActionImportRow,
    identity: &eod_plugin_india_ca::event_date_identity::Determination,
    price: Option<&eod_plugin_india_ca::event_price_window::Resolution>,
    chain: Option<&event_date_identity::ChainSource>,
    lists: &rights_demerger::FaceValueLists,
) -> AppResult<(
    rights_approval::Judged,
    Option<rights_completion::SavedTerms>,
)> {
    let owner = rights_completion::owner_state(tx, row.id)?;
    let records = rights_approval::records(tx, folder, row, identity, price, chain, lists)?;
    let judged = rights_approval::judge(row, &records, &owner)?;
    Ok((judged, owner.current().cloned()))
}

/// The digest that identifies the reviewed state of one row.
pub(super) fn review_fingerprint(
    c: &Connection,
    row: &CorporateActionImportRow,
) -> AppResult<Option<String>> {
    Ok(project(c, vec![row.clone()])?
        .pop()
        .and_then(|item| item.decision)
        .map(|decision| decision.review_fingerprint))
}

pub(super) fn project(
    tx: &Connection,
    rows: Vec<CorporateActionImportRow>,
) -> AppResult<Vec<ReviewedImport>> {
    // Older read-only snapshots may predate activity history. Never initialize
    // metadata, substitute the active path or invent a database identity here.
    let available: bool = tx
        .query_row(
            "SELECT COUNT(*)=4 FROM sqlite_master WHERE type='table' AND name IN
             ('corporate_action_history_metadata','corporate_action_scan_results','corporate_actions','corporate_action_import_decisions')",
            [],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    let database_id: Option<String> = if available {
        tx.query_row(
            "SELECT database_instance_id FROM corporate_action_history_metadata
            WHERE singleton_id=1 AND trim(database_instance_id)<>''",
            [],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?
    } else {
        None
    };
    let mut observations = HashMap::new();
    if database_id.is_some() {
        for page in rows.chunks(500) {
            let sql = format!("SELECT i.id,
                (SELECT id FROM corporate_action_import_evidence WHERE import_id=i.id
                 ORDER BY captured_at DESC,id DESC LIMIT 1),
                s.id,s.scan_status,s.prev_close,s.ex_close,
                EXISTS(SELECT 1 FROM corporate_actions WHERE id=i.approved_corporate_action_id),
                CASE WHEN i.approved_corporate_action_id IS NOT NULL THEN
                  (SELECT CASE WHEN decision_type='EXPLICIT_APPROVAL_V1' THEN reason END
                   FROM corporate_action_import_decisions WHERE import_id=i.id
                   AND decision_type IN ('EXPLICIT_APPROVAL_V1','APPROVAL_REVOKED')
                   ORDER BY id DESC LIMIT 1) END
                FROM corporate_action_imports i LEFT JOIN corporate_action_scan_results s
                ON s.id=(SELECT id FROM corporate_action_scan_results
                         WHERE corporate_action_import_id=i.id ORDER BY scanned_at DESC,id DESC LIMIT 1)
                WHERE i.id IN ({})", super::super::question_marks(page.len()));
            let mut stmt = tx.prepare_cached(&sql).map_err(|e| e.to_string())?;
            let results = stmt
                .query_map(params_from_iter(page.iter().map(|r| r.id)), |r| {
                    Ok((
                        r.get::<_, i64>(0)?,
                        Observation {
                            evidence_id: r.get(1)?,
                            scan_id: r.get(2)?,
                            status: r.get(3)?,
                            previous: r.get(4)?,
                            ex: r.get(5)?,
                            ledger_present: r.get(6)?,
                            receipt: r
                                .get::<_, Option<String>>(7)?
                                .and_then(|s| serde_json::from_str(&s).ok()),
                        },
                    ))
                })
                .map_err(|e| e.to_string())?;
            for result in results {
                let (id, obs) = result.map_err(|e| e.to_string())?;
                observations.insert(id, obs);
            }
        }
    }
    let rights: Vec<i64> = rows
        .iter()
        .filter(|row| row.action_type == "RIGHTS")
        .map(|row| row.id)
        .collect();
    let mut set_aside = if database_id.is_some() {
        rights_completion::set_aside_notices(tx, &rights)?
    } else {
        HashMap::new()
    };
    Ok(rows
        .into_iter()
        .map(|record| {
            let rights_set_aside = set_aside
                .remove(&record.id)
                .filter(|_| record.approved_corporate_action_id.is_none());
            let decision = database_id
                .as_deref()
                .zip(observations.remove(&record.id))
                .map(|(db, obs)| decision(db, &record, obs));
            ReviewedImport {
                record,
                decision,
                event_date_identity: None,
                event_price_window: None,
                dividend_evaluation: None,
                rights_verification: None,
                demerger_verification: None,
                rights_approval: None,
                rights_saved_terms: None,
                rights_set_aside,
            }
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> Connection {
        fixture_with_extra_rows(0)
    }

    fn fixture_with_extra_rows(extra: i64) -> Connection {
        let c = Connection::open_in_memory().unwrap();
        super::super::tests::create_nse_resolution_tables(&c);
        c.execute_batch("
          CREATE TABLE corporate_action_history_metadata(singleton_id INTEGER,database_instance_id TEXT);
          INSERT INTO corporate_action_history_metadata VALUES(1,'db-A');
          CREATE TABLE corporate_actions(id INTEGER PRIMARY KEY);
          INSERT INTO corporate_actions VALUES(42);
          CREATE TABLE corporate_action_scan_results(id INTEGER PRIMARY KEY, corporate_action_import_id INTEGER,
              scan_status TEXT,prev_close REAL,ex_close REAL,scanned_at TEXT);
          INSERT INTO corporate_action_imports(id,dedupe_key,source,purpose_raw,action_type,review_status,approved_corporate_action_id) VALUES
            (1,'a','NSE','Dividend','DIVIDEND','PENDING_ISIN_MISMATCH',NULL),
            (2,'b','NSE','Dividend','DIVIDEND','APPROVED',42),
            (3,'c','NSE','Dividend','DIVIDEND','APPROVED',42),
            (4,'d','NSE','Rights','RIGHTS','PENDING',NULL),
            (5,'e','NSE','Demerger','DEMERGER','PENDING',NULL),
            (6,'f','NSE','Split','SPLIT','PENDING',NULL),
            (7,'g','NSE','Bonus','BONUS','PENDING',NULL),
            (8,'h','NSE','AGM','OTHER','PENDING',NULL),
            (9,'i','NSE','Split','SPLIT','APPROVED',NULL),
            (10,'j','NSE','Split','SPLIT','APPROVED',99);
          UPDATE corporate_action_imports SET symbol='ABC',isin='INE000000001',ex_date='2026-04-01',parse_status='PARSED';
          UPDATE corporate_action_imports SET purpose_raw='Bonus 1:1/Face Value Split From Rs 10 To Rs 2',
            factor=CASE id WHEN 6 THEN 5 ELSE 2 END WHERE id IN (6,7);
          INSERT INTO corporate_action_import_evidence(id,import_id,source_code,captured_at)
            VALUES(11,1,'NSE','2026-04-01'),(12,1,'NSE','2026-04-01');
          INSERT INTO corporate_action_scan_results VALUES
            (21,1,'NO_PRICE_DATA',NULL,NULL,'2026-04-02'),(22,1,'MATCHED',50,47,'2026-04-02'),
            (23,6,'MATCHED',50,5,'2026-04-02'),(24,7,'REVIEW',50,NULL,'2026-04-02');
          ").unwrap();
        for id in 11..11 + extra {
            c.execute(
                "INSERT INTO corporate_action_imports(id,dedupe_key,source,purpose_raw)
                       VALUES (?1,?1,'NSE','AGM')",
                [id],
            )
            .unwrap();
        }
        c.pragma_update(None, "query_only", true).unwrap();
        c
    }

    fn exact(c: &Connection, ids: &[i64]) -> Value {
        serde_json::to_value(snapshot(c, |tx| read_import_rows_by_ids(tx, ids)).unwrap()).unwrap()
    }

    fn request(c: &Connection) -> receipt::ApprovalRequest<CorporateActionImportBulkApprovalInput> {
        let row = &exact(c, &[6])[0];
        serde_json::from_value(serde_json::json!({
            "expectedDatabasePath":"fixture", "importIds":[6],
            "confirmation":{"confirmedAt":"2026-12-18T06:00:00.000Z", "mode":"selected",
                "items":[{"importId":6,"fingerprint":row["decision"]["reviewFingerprint"]}]}
        }))
        .unwrap()
    }

    // Simulate only the result and link in the in-memory schema. No financial writer.
    fn simulated_link(
        c: &Connection,
        created: bool,
    ) -> AppResult<CorporateActionImportApprovalResult> {
        mark_import_approved(c, 6, 42)?;
        Ok(CorporateActionImportApprovalResult {
            import_record: get_import_row(c, 6)?,
            approved_record: created.then(|| crate::database::CorporateActionResult {
                stored_record_id: 42,
                action_type: "SPLIT".into(),
                exchange: "NSE".into(),
                effective_date: "2026-04-01".into(),
                current_symbol: "ABC".into(),
                current_name: None,
                factor: Some(5.0),
                affected_rows: 0,
                message: String::new(),
            }),
            message: String::new(),
        })
    }

    #[test]
    fn ca02a_identity_rides_only_on_exact_reads_and_leaves_the_decision_unchanged() {
        // The fixture is query-only: any write by the identity reader would fail.
        let c = fixture();
        let plain = exact(&c, &[1, 6]);
        let with_identity = serde_json::to_value(
            snapshot_with_identity(&c, None, None, |tx| read_import_rows_by_ids(tx, &[1, 6]))
                .unwrap(),
        )
        .unwrap();
        for (before, after) in plain
            .as_array()
            .unwrap()
            .iter()
            .zip(with_identity.as_array().unwrap())
        {
            assert!(before.get("eventDateIdentity").is_none());
            let identity = &after["eventDateIdentity"];
            // Fixture evidence is not official, so nothing is verified.
            assert_eq!(identity["status"], "MISSING_EVIDENCE");
            assert_eq!(identity["ruleVersion"], "CA_EVENT_DATE_IDENTITY_V2");
            assert_eq!(identity["financialEligibility"], "NOT_ASSESSED");
            assert_eq!(identity["priceAvailability"], "NOT_ASSESSED");
            assert!(before.get("dividendEvaluation").is_none());
            let mut stripped = after.clone();
            stripped
                .as_object_mut()
                .unwrap()
                .remove("eventDateIdentity");
            // CA-04 adds a review-only evaluation to dividend notices on the
            // exact-ID read. It is never eligible and leaves the decision as is.
            if let Some(dividend) = stripped
                .as_object_mut()
                .unwrap()
                .remove("dividendEvaluation")
            {
                assert_eq!(after["actionType"], "DIVIDEND");
                assert_eq!(dividend["eligibleNow"], false);
                assert_eq!(dividend["routeEnabled"], false);
                assert_eq!(dividend["policyKey"], "B1_DIVIDEND_DEFERRAL");
            }
            assert_eq!(&stripped, before);
        }
        assert_eq!(
            with_identity,
            serde_json::to_value(
                snapshot_with_identity(&c, None, None, |tx| read_import_rows_by_ids(tx, &[1, 6]))
                    .unwrap()
            )
            .unwrap()
        );
    }

    #[test]
    fn receipts_bind_each_effect_without_backfilling_or_surviving_revocation() {
        for created in [true, false] {
            let c = fixture();
            c.pragma_update(None, "query_only", false).unwrap();
            let request = request(&c);
            let reviewed = receipt::bind(
                request.confirmation.as_ref(),
                &request.input.import_ids,
                "ordinary",
            )
            .unwrap();
            run_connection_transaction(&c, |tx| {
                receipt::apply(tx, reviewed, 6, || simulated_link(tx, created))
            })
            .unwrap();
            let rows = exact(&c, &[6, 2]);
            let d = &rows[0]["decision"];
            assert_eq!(d["approvalRoute"], "Selected Ready");
            assert_eq!(d["confirmedAt"], "2026-12-18T06:00:00.000Z");
            assert_eq!(
                d["approvalEffect"],
                if created {
                    "CREATED"
                } else {
                    "LINKED_EXISTING"
                }
            );
            assert_eq!(d["confirmationReceiptId"].as_str().unwrap().len(), 32);
            assert!(d["actor"].is_null());
            assert!(rows[1]["decision"]["confirmationReceiptId"].is_null());
            run_connection_transaction(&c, |tx| {
                receipt::apply(tx, reviewed, 6, || {
                    Ok(CorporateActionImportApprovalResult {
                        import_record: get_import_row(tx, 6)?,
                        approved_record: None,
                        message: String::new(),
                    })
                })
            })
            .unwrap();
            assert_eq!(
                c.query_row(
                    "SELECT COUNT(*) FROM corporate_action_import_decisions",
                    [],
                    |r| r.get::<_, i64>(0)
                )
                .unwrap(),
                1
            );
            // Even reuse of the same link and timestamp must not expose a revoked receipt.
            c.execute("INSERT INTO corporate_action_import_decisions(import_id,decision_type,reason) VALUES(6,'APPROVAL_REVOKED','fixture')",[]).unwrap();
            assert!(exact(&c, &[6])[0]["decision"]["confirmationReceiptId"].is_null());
        }
    }

    #[test]
    fn confirmation_is_exact_and_stale_evidence_never_invokes_writer() {
        let c = fixture();
        c.pragma_update(None, "query_only", false).unwrap();
        let req = request(&c);
        let confirmation = req.confirmation.as_ref();
        assert!(receipt::bind(confirmation, &[7], "ordinary").is_err());
        assert!(receipt::bind(confirmation, &[6, 6], "ordinary").is_err());
        assert!(receipt::bind(confirmation, &[6], "price").is_err());
        assert!(receipt::bind(None, &[6], "ordinary").unwrap().is_none());
        let reviewed = receipt::bind(confirmation, &[6], "ordinary").unwrap();
        c.execute(
            "UPDATE corporate_action_scan_results SET prev_close=51 WHERE id=23",
            [],
        )
        .unwrap();
        let err = run_connection_transaction(&c, |tx| {
            receipt::apply(tx, reviewed, 6, || panic!("stale confirmation"))
        })
        .unwrap_err();
        assert!(err.contains("evidence changed"));
        assert!(c.is_autocommit());
    }

    #[test]
    fn receipt_failure_rolls_back_link_and_item_savepoint() {
        let c = fixture();
        c.pragma_update(None, "query_only", false).unwrap();
        c.execute_batch(
            "CREATE TRIGGER refuse_receipt BEFORE INSERT ON corporate_action_import_decisions
            BEGIN SELECT RAISE(ABORT,'receipt refused'); END;",
        )
        .unwrap();
        let req = request(&c);
        let reviewed = receipt::bind(req.confirmation.as_ref(), &[6], "ordinary").unwrap();
        run_connection_transaction(&c, |tx| {
            tx.execute_batch("SAVEPOINT test_item").unwrap();
            let err = receipt::apply(tx, reviewed, 6, || simulated_link(tx, false)).unwrap_err();
            assert!(err.contains("receipt refused"));
            tx.execute_batch("ROLLBACK TO test_item; RELEASE test_item")
                .unwrap();
            Ok(())
        })
        .unwrap();
        let row = &exact(&c, &[6])[0];
        assert!(row["approvedCorporateActionId"].is_null());
        assert!(row["decision"]["confirmationReceiptId"].is_null());
    }

    #[test]
    fn read_only_consistent_with_list_and_stable_across_order() {
        let c = fixture();
        let before = c.total_changes();
        let list = snapshot(&c, |tx| list_import_rows(tx, None)).unwrap();
        assert_eq!(list.len(), 10);
        let ids = list.iter().map(|r| r.record.id).collect::<Vec<_>>();
        assert_eq!(serde_json::to_value(list).unwrap(), exact(&c, &ids));
        let row = &exact(&c, &[1])[0];
        assert_eq!(row, &exact(&c, &[2, 1])[1]);
        assert_eq!(row["reviewStatus"], "PENDING_ISIN_MISMATCH");
        let d = &row["decision"];
        assert_eq!(d["databaseId"], "db-A");
        assert_eq!(d["primaryReason"], "B1_DEFERRED");
        assert_eq!(d["secondaryBlockers"][0], "ISIN_MISMATCH");
        assert_eq!(d["evidenceId"], 12);
        assert_eq!(d["scanId"], 22);
        assert_eq!(d["closesObserved"], true);
        assert_eq!(d["financialEligibility"], "NOT_ASSESSED");
        assert_eq!(before, c.total_changes());
    }

    #[test]
    fn source_keys_keep_distinct_cash_and_group_explicit_components() {
        let c = fixture();
        let rows = exact(&c, &[2, 3, 6, 7]);
        let d = |i: usize| &rows[i]["decision"];
        assert_ne!(d(0)["eventKey"], d(1)["eventKey"]);
        for i in 0..2 {
            assert_eq!(d(i)["ledgerActionId"], 42);
            assert_eq!(d(i)["outcome"], "LINKED");
            for key in ["actor", "approvalRoute", "confirmationReceiptId"] {
                assert_eq!(d(i).get(key), Some(&Value::Null));
            }
        }
        assert_eq!(d(2)["eventKey"], d(3)["eventKey"]);
        assert_ne!(d(2)["componentId"], d(3)["componentId"]);
        assert_eq!(d(2)["indicativePriceFactor"], 0.2);
        assert_eq!(d(2)["outcome"], "RECHECK");
        assert_eq!(d(3)["primaryReason"], "PRICE_WINDOW");
        assert_eq!(d(3)["secondaryBlockers"][0], "SCAN_REVIEW");
        let r = get_import_row(&c, 6).unwrap();
        assert_ne!(
            decision("db-B", &r, Observation::default()).event_key,
            d(2)["eventKey"].as_str().unwrap()
        );
    }

    #[test]
    fn holds_have_guidance_and_missing_links_are_not_approvals() {
        let c = fixture();
        let rows = exact(&c, &[4, 5, 8, 9, 10]);
        for (i, reason) in [
            "RIGHTS_TERMS",
            "SCHEME_BASIS",
            "NOTICE_ONLY",
            "LINK_STATUS_CONFLICT",
            "MISSING_LEDGER_ACTION",
        ]
        .iter()
        .enumerate()
        {
            let d = &rows[i]["decision"];
            assert_eq!(d["primaryReason"], *reason);
            for field in ["owner", "nextAction", "retryTrigger"] {
                assert!(!d[field].as_str().unwrap().is_empty());
            }
        }
    }

    #[test]
    fn observations_stay_with_their_import_across_query_chunks() {
        let c = fixture_with_extra_rows(500);
        let input = CorporateActionImportListInput {
            review_status: None,
            action_types: None,
            search_query: None,
            exclude_approved: None,
            limit: Some(510),
            offset: None,
        };
        let rows = snapshot(&c, |tx| list_import_rows(tx, Some(&input))).unwrap();
        assert_eq!(rows.len(), 510);
        for row in rows {
            let expected = match row.record.id {
                1 => Some(22),
                6 => Some(23),
                7 => Some(24),
                _ => None,
            };
            assert_eq!(row.decision.unwrap().scan_id, expected);
        }
    }

    #[test]
    fn legacy_read_has_no_invented_database_or_decision() {
        let c = Connection::open_in_memory().unwrap();
        super::super::tests::create_nse_resolution_tables(&c);
        c.execute("INSERT INTO corporate_action_imports(id,dedupe_key,source,purpose_raw) VALUES (1,'a','NSE','AGM')",[]).unwrap();
        c.pragma_update(None, "query_only", true).unwrap();
        let rows = exact(&c, &[1]);
        assert_eq!(rows[0]["id"], 1);
        assert_eq!(rows[0].get("decision"), Some(&Value::Null));
    }
}
