//! AUD-B-07: revoke an approved corporate action.
//!
//! An approval stores one `corporate_actions` row (the factor) and links one or
//! more imports to it. Adjusted prices are computed from that row when data is
//! read; raw `.eod` files never change. Revoke is the reverse, in one
//! transaction: save a full copy of the row, return every linked import to
//! review with an `APPROVAL_REVOKED` decision, clear scan-result links, then
//! delete the row. Auto-approval refuses an import with that decision, so only
//! an explicit Approve (which re-runs every check) can approve it again.

use rusqlite::{params, types::ValueRef, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Number, Value};
use std::cell::RefCell;
use tauri::AppHandle;

use super::super::adjustment_ledger_host::{AdjustmentLedgerHost, ReviewedRevocation};
use super::{
    emit_database_changed, get_app_snapshot_internal, invalidate_cached_db_stats, now_iso,
    open_connection_for_folder, open_read_only_connection_for_folder,
    resolve_reviewed_corporate_action_database, try_acquire_corporate_action_manual_operation,
    AppResult, SnapshotOptions,
};

pub(super) const APPROVAL_REVOKED_DECISION: &str = "APPROVAL_REVOKED";
pub(super) const REVOKE_CONFIRM_TEXT: &str = "REVOKE";
const MAX_REASON_CHARS: usize = 500;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CorporateActionRevocationPreviewInput {
    pub corporate_action_id: i64,
    pub expected_database_path: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CorporateActionRevocationPreview {
    pub corporate_action_id: i64,
    pub symbol: String,
    pub exchange: String,
    pub action_type: String,
    pub effective_date: String,
    pub factor: f64,
    pub source: Option<String>,
    pub linked_import_ids: Vec<i64>,
    pub scan_result_links: i64,
    /// Every column of the row, as stored. Revoke refuses if it changed.
    pub row_json: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CorporateActionRevocationInput {
    pub corporate_action_id: i64,
    pub expected_database_path: String,
    pub expected_row_json: String,
    pub expected_linked_import_ids: Vec<i64>,
    pub reason: String,
    pub confirmation: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CorporateActionRevocationResult {
    pub revocation_id: i64,
    pub corporate_action_id: i64,
    pub revoked_import_ids: Vec<i64>,
    pub scan_results_unlinked: i64,
    pub message: String,
}

/// What the user confirmed, for the Core's ledger host. Keeps the full result, of
/// which the host needs only the id.
struct ConfirmedRevocation<'a> {
    input: &'a CorporateActionRevocationInput,
    result: RefCell<Option<CorporateActionRevocationResult>>,
}

impl ReviewedRevocation for ConfirmedRevocation<'_> {
    fn corporate_action_id(&self) -> i64 {
        self.input.corporate_action_id
    }

    fn reason(&self) -> &str {
        &self.input.reason
    }

    fn revoke(&self, connection: &Connection) -> AppResult<i64> {
        let result = revoke_approval_in_transaction(connection, self.input)?;
        let revocation_id = result.revocation_id;
        self.result.replace(Some(result));
        Ok(revocation_id)
    }
}

#[tauri::command]
pub async fn preview_corporate_action_revocation(
    app: AppHandle,
    input: CorporateActionRevocationPreviewInput,
) -> AppResult<CorporateActionRevocationPreview> {
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let folder_path =
            resolve_reviewed_corporate_action_database(&app_handle, &input.expected_database_path)?;
        let connection = open_read_only_connection_for_folder(&folder_path)?;
        read_revocation_preview(&connection, input.corporate_action_id)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn revoke_corporate_action_approval(
    app: AppHandle,
    input: CorporateActionRevocationInput,
) -> AppResult<CorporateActionRevocationResult> {
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        // Same permit as an approve: never change factors while prices are written.
        let _price_store_operation_permit = try_acquire_corporate_action_manual_operation()?;
        let folder_path =
            resolve_reviewed_corporate_action_database(&app_handle, &input.expected_database_path)?;
        let connection = open_connection_for_folder(&folder_path, false)?;
        let scope = input.corporate_action_id.to_string();
        let action = "revoke reviewed adjustment";
        let grant = crate::plugin_host::issue_explicit_approval_grant(&scope, action)
            .map_err(|error| error.to_string())?;
        let confirmed = ConfirmedRevocation {
            input: &input,
            result: RefCell::new(None),
        };
        let ledger = AdjustmentLedgerHost::new(
            &folder_path,
            &connection,
            &_price_store_operation_permit,
            &scope,
            action,
        )
        .with_revocation(&confirmed);
        let revocation_id = ledger.revoke_reviewed(&grant)?;
        let result = confirmed
            .result
            .take()
            .ok_or("The revocation returned no result.")?;
        if let Ok((exchange, symbol)) = connection.query_row(
            "SELECT exchange, symbol FROM corporate_action_revocations WHERE id = ?",
            params![revocation_id],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
        ) {
            super::super::adjusted_eod::try_refresh_adjusted_eod_for_symbols(
                &folder_path,
                &connection,
                &[(exchange, symbol)],
            );
        }
        invalidate_cached_db_stats(&app_handle, &folder_path)?;
        let snapshot = get_app_snapshot_internal(
            &app_handle,
            Some(&SnapshotOptions {
                include_stats: Some(false),
                include_watchlists: Some(false),
            }),
        )?;
        emit_database_changed(&app_handle, &snapshot)?;
        Ok::<CorporateActionRevocationResult, String>(result)
    })
    .await
    .map_err(|error| error.to_string())?
}

pub(super) fn ensure_revocation_schema(connection: &Connection) -> AppResult<()> {
    connection
        .execute_batch(
            "CREATE TABLE IF NOT EXISTS corporate_action_revocations (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              corporate_action_id INTEGER NOT NULL,
              symbol TEXT NOT NULL,
              exchange TEXT NOT NULL,
              action_type TEXT NOT NULL,
              effective_date TEXT NOT NULL,
              factor REAL NOT NULL,
              row_json TEXT NOT NULL,
              linked_import_ids TEXT NOT NULL,
              reason TEXT NOT NULL,
              revoked_at TEXT NOT NULL DEFAULT (datetime('now'))
            );",
        )
        .map_err(|error| error.to_string())
}

/// Read-only. Fails when the row does not exist.
pub(super) fn read_revocation_preview(
    connection: &Connection,
    corporate_action_id: i64,
) -> AppResult<CorporateActionRevocationPreview> {
    let core = connection
        .query_row(
            "SELECT symbol, exchange, action_type, effective_date, factor, source
             FROM corporate_actions WHERE id = ?",
            params![corporate_action_id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, f64>(4)?,
                    row.get::<_, Option<String>>(5)?,
                ))
            },
        )
        .optional()
        .map_err(|error| error.to_string())?;
    let Some((symbol, exchange, action_type, effective_date, factor, source)) = core else {
        return Err(
            "The approved corporate action was not found. Refresh the list and try again."
                .to_string(),
        );
    };
    let linked_import_ids = read_linked_import_ids(connection, corporate_action_id)?;
    let scan_result_links = connection
        .query_row(
            "SELECT COUNT(*) FROM corporate_action_scan_results WHERE corporate_action_id = ?",
            params![corporate_action_id],
            |row| row.get::<_, i64>(0),
        )
        .map_err(|error| error.to_string())?;
    Ok(CorporateActionRevocationPreview {
        corporate_action_id,
        symbol,
        exchange,
        action_type,
        effective_date,
        factor,
        source,
        linked_import_ids,
        scan_result_links,
        row_json: read_row_json(connection, corporate_action_id)?,
    })
}

/// The caller owns the transaction. Any error leaves the database unchanged.
pub(super) fn revoke_approval_in_transaction(
    connection: &Connection,
    input: &CorporateActionRevocationInput,
) -> AppResult<CorporateActionRevocationResult> {
    if input.confirmation.trim() != REVOKE_CONFIRM_TEXT {
        return Err(format!("Type {REVOKE_CONFIRM_TEXT} to confirm the revoke."));
    }
    let reason = input.reason.trim();
    if reason.is_empty() {
        return Err("Enter a reason for the revoke.".to_string());
    }
    if reason.chars().count() > MAX_REASON_CHARS {
        return Err(format!(
            "The reason must be at most {MAX_REASON_CHARS} characters."
        ));
    }
    ensure_revocation_schema(connection)?;

    let current = read_revocation_preview(connection, input.corporate_action_id)?;
    let mut expected_ids = input.expected_linked_import_ids.clone();
    expected_ids.sort_unstable();
    expected_ids.dedup();
    if current.row_json != input.expected_row_json || current.linked_import_ids != expected_ids {
        return Err(
            "The approved action changed after the preview. Preview it again before revoking."
                .to_string(),
        );
    }

    let linked_json =
        serde_json::to_string(&current.linked_import_ids).map_err(|error| error.to_string())?;
    connection
        .execute(
            "INSERT INTO corporate_action_revocations (
               corporate_action_id, symbol, exchange, action_type, effective_date, factor,
               row_json, linked_import_ids, reason
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            params![
                current.corporate_action_id,
                current.symbol,
                current.exchange,
                current.action_type,
                current.effective_date,
                current.factor,
                current.row_json,
                linked_json,
                reason
            ],
        )
        .map_err(|error| error.to_string())?;
    let revocation_id = connection.last_insert_rowid();

    let revoked_at = now_iso();
    let import_message = format!(
        "Approval revoked {revoked_at} (revocation #{revocation_id}). Review again before approving."
    );
    for import_id in &current.linked_import_ids {
        let (symbol, exchange, isin) = connection
            .query_row(
                "SELECT symbol, exchange, isin FROM corporate_action_imports WHERE id = ?",
                params![import_id],
                |row| {
                    Ok((
                        row.get::<_, Option<String>>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, Option<String>>(2)?,
                    ))
                },
            )
            .map_err(|error| error.to_string())?;
        connection
            .execute(
                "INSERT INTO corporate_action_import_decisions (
                   import_id, decision_type, previous_symbol, previous_exchange, previous_isin,
                   reason
                 ) VALUES (?, ?, ?, ?, ?, ?)",
                params![
                    import_id,
                    APPROVAL_REVOKED_DECISION,
                    symbol,
                    exchange,
                    isin,
                    format!("Revocation #{revocation_id}: {reason}")
                ],
            )
            .map_err(|error| error.to_string())?;
        let changed = connection
            .execute(
                "UPDATE corporate_action_imports
                 SET review_status = 'NEEDS_REVIEW',
                     approved_corporate_action_id = NULL,
                     approved_at = NULL,
                     message = ?
                 WHERE id = ? AND approved_corporate_action_id = ?",
                params![import_message, import_id, current.corporate_action_id],
            )
            .map_err(|error| error.to_string())?;
        if changed != 1 {
            return Err(format!(
                "Import #{import_id} is no longer linked to this action. Preview it again."
            ));
        }
    }

    let scan_results_unlinked = connection
        .execute(
            "UPDATE corporate_action_scan_results SET corporate_action_id = NULL
             WHERE corporate_action_id = ?",
            params![current.corporate_action_id],
        )
        .map_err(|error| error.to_string())? as i64;

    let deleted = connection
        .execute(
            "DELETE FROM corporate_actions WHERE id = ?",
            params![current.corporate_action_id],
        )
        .map_err(|error| error.to_string())?;
    if deleted != 1 {
        return Err("The approved corporate action could not be removed.".to_string());
    }
    // Nothing may still point at the removed row.
    let remaining = connection
        .query_row(
            "SELECT
               (SELECT COUNT(*) FROM corporate_action_imports WHERE approved_corporate_action_id = ?1)
             + (SELECT COUNT(*) FROM corporate_action_scan_results WHERE corporate_action_id = ?1)",
            params![current.corporate_action_id],
            |row| row.get::<_, i64>(0),
        )
        .map_err(|error| error.to_string())?;
    if remaining != 0 {
        return Err("Links to the revoked action remain; nothing was changed.".to_string());
    }

    let count = current.linked_import_ids.len();
    Ok(CorporateActionRevocationResult {
        revocation_id,
        corporate_action_id: current.corporate_action_id,
        revoked_import_ids: current.linked_import_ids,
        scan_results_unlinked,
        message: format!(
            "Revoked {} {} on {} ({}). {} import{} returned to review. Raw prices were not changed.",
            current.exchange,
            current.symbol,
            current.effective_date,
            current.action_type,
            count,
            if count == 1 { "" } else { "s" }
        ),
    })
}

fn read_linked_import_ids(
    connection: &Connection,
    corporate_action_id: i64,
) -> AppResult<Vec<i64>> {
    let mut statement = connection
        .prepare(
            "SELECT id FROM corporate_action_imports
             WHERE approved_corporate_action_id = ? ORDER BY id",
        )
        .map_err(|error| error.to_string())?;
    let ids = statement
        .query_map(params![corporate_action_id], |row| row.get::<_, i64>(0))
        .map_err(|error| error.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| error.to_string())?;
    Ok(ids)
}

/// Every column of the row, so the revocation record can rebuild it exactly.
fn read_row_json(connection: &Connection, corporate_action_id: i64) -> AppResult<String> {
    let mut statement = connection
        .prepare("SELECT * FROM corporate_actions WHERE id = ?")
        .map_err(|error| error.to_string())?;
    let names: Vec<String> = statement.column_names().map(str::to_string).collect();
    let object = statement
        .query_row(params![corporate_action_id], |row| {
            let mut object = Map::new();
            for (index, name) in names.iter().enumerate() {
                let value = match row.get_ref(index)? {
                    ValueRef::Null => Value::Null,
                    ValueRef::Integer(value) => Value::from(value),
                    ValueRef::Real(value) => Number::from_f64(value)
                        .map(Value::Number)
                        .unwrap_or_else(|| Value::String(value.to_string())),
                    ValueRef::Text(bytes) => Value::String(String::from_utf8_lossy(bytes).into()),
                    ValueRef::Blob(bytes) => {
                        Value::String(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
                    }
                };
                object.insert(name.clone(), value);
            }
            Ok(object)
        })
        .map_err(|error| error.to_string())?;
    serde_json::to_string(&Value::Object(object)).map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::run_connection_transaction;

    fn fixture() -> Connection {
        let connection = Connection::open_in_memory().unwrap();
        crate::database::prepare_database_connection(&connection).unwrap();
        connection
            .execute_batch(
                "INSERT INTO corporate_actions(id,symbol,exchange,isin,effective_date,action_type,factor,source)
                   VALUES (10,'TEST','NSE','INETEST01001','2024-09-11','SPLIT',5.0,'NSE_API'),
                          (11,'OTHER','NSE','INEOTHR01001','2024-09-12','BONUS',2.0,'NSE_API');
                 INSERT INTO corporate_action_imports
                   (id,dedupe_key,exchange,source,symbol,isin,purpose_raw,ex_date,action_type,factor,
                    parse_status,review_status,approved_corporate_action_id,approved_at)
                   VALUES (1,'k1','NSE','NSE_API','TEST','INETEST01001','Split 10 to 2','2024-09-11','SPLIT',5.0,
                           'PARSED','APPROVED',10,'2026-01-01'),
                          (2,'k2','NSE','BSE_API','TEST','INETEST01001','Split 10 to 2','2024-09-11','SPLIT',5.0,
                           'PARSED','APPROVED',10,'2026-01-02'),
                          (3,'k3','NSE','NSE_API','OTHER','INEOTHR01001','Bonus 1:1','2024-09-12','BONUS',2.0,
                           'PARSED','APPROVED',11,'2026-01-03');
                 INSERT INTO scan_runs(id,scope,action_types) VALUES (7,'ALL','SPLIT,BONUS');
                 INSERT INTO corporate_action_scan_results(scan_run_id,corporate_action_import_id,corporate_action_id,symbol,scan_status)
                   VALUES (7,1,10,'TEST','MATCHED'),(7,3,11,'OTHER','MATCHED');",
            )
            .unwrap();
        connection
    }

    fn input_for(connection: &Connection, id: i64) -> CorporateActionRevocationInput {
        let preview = read_revocation_preview(connection, id).unwrap();
        CorporateActionRevocationInput {
            corporate_action_id: id,
            expected_database_path: "unused-in-core".to_string(),
            expected_row_json: preview.row_json,
            expected_linked_import_ids: preview.linked_import_ids,
            reason: "Wrong factor".to_string(),
            confirmation: "REVOKE".to_string(),
        }
    }

    fn revoke(
        connection: &Connection,
        input: &CorporateActionRevocationInput,
    ) -> AppResult<CorporateActionRevocationResult> {
        run_connection_transaction(connection, |c| revoke_approval_in_transaction(c, input))
    }

    fn count(connection: &Connection, sql: &str) -> i64 {
        connection.query_row(sql, [], |row| row.get(0)).unwrap()
    }

    #[test]
    fn preview_reads_the_row_and_its_links_without_writing() {
        let connection = fixture();
        let before = count(&connection, "SELECT total_changes()");
        let preview = read_revocation_preview(&connection, 10).unwrap();
        assert_eq!(count(&connection, "SELECT total_changes()"), before);
        assert_eq!(preview.symbol, "TEST");
        assert_eq!(preview.action_type, "SPLIT");
        assert_eq!(preview.factor, 5.0);
        assert_eq!(preview.linked_import_ids, vec![1, 2]);
        assert_eq!(preview.scan_result_links, 1);
        let row: Value = serde_json::from_str(&preview.row_json).unwrap();
        assert_eq!(row["id"], 10);
        assert_eq!(row["isin"], "INETEST01001");
        assert!(read_revocation_preview(&connection, 999).is_err());
    }

    #[test]
    fn revoke_returns_every_linked_import_to_review_and_keeps_a_full_copy() {
        let connection = fixture();
        let input = input_for(&connection, 10);
        let preview_json = input.expected_row_json.clone();
        let result = revoke(&connection, &input).unwrap();
        assert_eq!(result.revoked_import_ids, vec![1, 2]);
        assert_eq!(result.scan_results_unlinked, 1);
        assert_eq!(
            count(
                &connection,
                "SELECT COUNT(*) FROM corporate_actions WHERE id=10"
            ),
            0
        );
        assert_eq!(
            count(
                &connection,
                "SELECT COUNT(*) FROM corporate_actions WHERE id=11"
            ),
            1
        );
        assert_eq!(
            count(
                &connection,
                "SELECT COUNT(*) FROM corporate_action_imports
               WHERE id IN (1,2) AND review_status='NEEDS_REVIEW'
                 AND approved_corporate_action_id IS NULL AND approved_at IS NULL"
            ),
            2
        );
        assert_eq!(
            count(
                &connection,
                "SELECT COUNT(*) FROM corporate_action_imports
               WHERE id=3 AND review_status='APPROVED' AND approved_corporate_action_id=11"
            ),
            1
        );
        assert_eq!(
            count(
                &connection,
                "SELECT COUNT(*) FROM corporate_action_import_decisions
               WHERE decision_type='APPROVAL_REVOKED' AND import_id IN (1,2)"
            ),
            2
        );
        assert_eq!(
            count(&connection, "SELECT COUNT(*) FROM corporate_action_scan_results WHERE corporate_action_id IS NULL"),
            1
        );
        let (row_json, linked, reason): (String, String, String) = connection
            .query_row(
                "SELECT row_json, linked_import_ids, reason FROM corporate_action_revocations WHERE id=?",
                [result.revocation_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(row_json, preview_json);
        assert_eq!(linked, "[1,2]");
        assert_eq!(reason, "Wrong factor");
        let violations: Vec<String> = connection
            .prepare("PRAGMA foreign_key_check")
            .unwrap()
            .query_map([], |row| row.get::<_, String>(0))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        assert!(violations.is_empty(), "{violations:?}");
    }

    #[test]
    fn revoke_refuses_without_the_typed_word_or_a_reason() {
        let connection = fixture();
        for (confirmation, reason) in [("revoke", "x"), ("", "x"), ("REVOKE", "  ")] {
            let mut input = input_for(&connection, 10);
            input.confirmation = confirmation.to_string();
            input.reason = reason.to_string();
            assert!(revoke(&connection, &input).is_err());
        }
        let mut long = input_for(&connection, 10);
        long.reason = "x".repeat(MAX_REASON_CHARS + 1);
        assert!(revoke(&connection, &long).is_err());
        assert_eq!(
            count(&connection, "SELECT COUNT(*) FROM corporate_actions"),
            2
        );
    }

    #[test]
    fn revoke_refuses_a_stale_preview_and_changes_nothing() {
        let connection = fixture();
        let input = input_for(&connection, 10);
        connection
            .execute("UPDATE corporate_actions SET factor=4.0 WHERE id=10", [])
            .unwrap();
        assert!(revoke(&connection, &input)
            .unwrap_err()
            .contains("changed after the preview"));

        let connection = fixture();
        let input = input_for(&connection, 10);
        connection
            .execute("UPDATE corporate_action_imports SET approved_corporate_action_id=NULL, review_status='PENDING' WHERE id=2", [])
            .unwrap();
        assert!(revoke(&connection, &input).is_err());
        assert_eq!(
            count(
                &connection,
                "SELECT COUNT(*) FROM corporate_actions WHERE id=10"
            ),
            1
        );
        assert_eq!(
            count(
                &connection,
                "SELECT COUNT(*) FROM corporate_action_revocations"
            ),
            0
        );
        assert_eq!(
            count(&connection, "SELECT COUNT(*) FROM corporate_action_import_decisions WHERE decision_type='APPROVAL_REVOKED'"),
            0
        );
    }

    #[test]
    fn revoke_refuses_an_unknown_action() {
        let connection = fixture();
        let mut input = input_for(&connection, 10);
        input.corporate_action_id = 999;
        assert!(revoke(&connection, &input)
            .unwrap_err()
            .contains("not found"));
    }

    #[test]
    fn a_failure_after_the_first_write_rolls_everything_back() {
        let connection = fixture();
        let input = input_for(&connection, 10);
        connection
            .execute_batch(
                "CREATE TEMP TRIGGER b07_fail_delete BEFORE DELETE ON corporate_actions
                 BEGIN SELECT RAISE(ABORT,'injected delete failure'); END;",
            )
            .unwrap();
        assert!(revoke(&connection, &input)
            .unwrap_err()
            .contains("injected"));
        assert_eq!(
            count(
                &connection,
                "SELECT COUNT(*) FROM corporate_actions WHERE id=10"
            ),
            1
        );
        assert_eq!(
            count(
                &connection,
                "SELECT COUNT(*) FROM corporate_action_revocations"
            ),
            0
        );
        assert_eq!(
            count(&connection, "SELECT COUNT(*) FROM corporate_action_imports WHERE approved_corporate_action_id=10"),
            2
        );
        assert_eq!(
            count(
                &connection,
                "SELECT COUNT(*) FROM corporate_action_scan_results WHERE corporate_action_id=10"
            ),
            1
        );
    }

    #[test]
    fn revoke_works_for_an_action_with_no_linked_import() {
        let connection = fixture();
        connection
            .execute_batch(
                "INSERT INTO corporate_actions(id,symbol,exchange,effective_date,action_type,factor,source)
                 VALUES (12,'MANUALCO','NSE','2020-01-01','SPLIT',2.0,'MANUAL');",
            )
            .unwrap();
        let input = input_for(&connection, 12);
        assert!(input.expected_linked_import_ids.is_empty());
        let result = revoke(&connection, &input).unwrap();
        assert!(result.revoked_import_ids.is_empty());
        assert_eq!(
            count(
                &connection,
                "SELECT COUNT(*) FROM corporate_actions WHERE id=12"
            ),
            0
        );
    }

    #[test]
    fn auto_approval_refuses_a_revoked_import() {
        let source = include_str!("auto_approval.rs").replace("\r\n", "\n");
        let start = source.find("fn has_forbidden_decision(").unwrap();
        let body = &source[start..start + 700];
        assert!(body.contains("'APPROVAL_REVOKED'"));
        assert_eq!(APPROVAL_REVOKED_DECISION, "APPROVAL_REVOKED");
    }
}
