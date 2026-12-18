//! Audit evidence for a deliberate UI confirmation, never a reusable approval grant.
use super::*;
use serde::Deserialize;

#[derive(Deserialize)]
pub struct ApprovalRequest<T> {
    #[serde(flatten)]
    pub input: T,
    // Older callers supply no evidence. They must never acquire invented user attribution.
    pub confirmation: Option<Confirmation>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Confirmation {
    confirmed_at: String,
    items: Vec<ReviewedItem>,
    mode: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ReviewedItem {
    import_id: i64,
    fingerprint: String,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Stored {
    pub(super) id: String,
    pub(super) route: String,
    pub(super) confirmed_at: String,
    pub(super) effect: String,
    database_id: String,
    batch_ids: Vec<i64>,
    import_id: i64,
    action_id: i64,
    approved_at: String,
    event_key: String,
    component_id: String,
    policy_version: String,
    evidence_id: Option<i64>,
    scan_id: Option<i64>,
    review_fingerprint: String,
}

impl Stored {
    pub(super) fn matches(&self, db: &str, row: &CorporateActionImportRow) -> bool {
        self.database_id == db
            && self.import_id == row.id
            && row.review_status == "APPROVED"
            && row.approved_corporate_action_id == Some(self.action_id)
            && row.approved_at.as_deref() == Some(self.approved_at.as_str())
            && self.batch_ids.contains(&row.id)
            && self.component_id == format!("{}:{}", row.id, row.action_type)
            && matches!(self.effect.as_str(), "CREATED" | "LINKED_EXISTING")
    }
}

#[derive(Clone, Copy)]
pub(in crate::database::corporate_action_imports) struct Reviewed<'a> {
    confirmation: &'a Confirmation,
    route: &'static str,
}

pub(in crate::database::corporate_action_imports) fn bind<'a>(
    confirmation: Option<&'a Confirmation>,
    ids: &[i64],
    command: &'static str,
) -> AppResult<Option<Reviewed<'a>>> {
    let Some(c) = confirmation else {
        return Ok(None);
    };
    let route = match (command, c.mode.as_str()) {
        ("ordinary", "selected") => "Selected Ready",
        ("ordinary", "all-ready") => "All Ready",
        ("single", "direct") => "Single approval",
        ("isin", "direct") => "ISIN exception",
        ("price", "direct") => "Price exception",
        ("recommended", "direct") => "Recommended ISIN exception",
        _ => return Err("The confirmation does not match the approval route.".into()),
    };
    if ids.is_empty()
        || ids.len() > 100
        || ids.iter().collect::<HashSet<_>>().len() != ids.len()
        || c.items.iter().map(|i| i.import_id).ne(ids.iter().copied())
        || chrono::DateTime::parse_from_rfc3339(&c.confirmed_at).is_err()
    {
        return Err("The confirmation does not match the reviewed imports. Review again.".into());
    }
    Ok(Some(Reviewed {
        confirmation: c,
        route,
    }))
}

/// Called inside the existing transaction and, for bulk approval, the item's
/// savepoint. Any failure propagates through the same rollback as the write.
pub(in crate::database::corporate_action_imports) fn apply(
    db: &Connection,
    reviewed: Option<Reviewed<'_>>,
    id: i64,
    write: impl FnOnce() -> AppResult<CorporateActionImportApprovalResult>,
) -> AppResult<CorporateActionImportApprovalResult> {
    let Some(reviewed) = reviewed else {
        return write();
    };
    if db.is_autocommit() {
        return Err("Approval evidence requires the ledger transaction.".into());
    }
    let row = get_import_row(db, id)?;
    if row.approved_corporate_action_id.is_some() {
        // Preserve the existing idempotent result without claiming this click created it.
        return write();
    }
    let c = reviewed.confirmation;
    let d = project(db, vec![row])?
        .pop()
        .and_then(|item| item.decision)
        .ok_or("Missing review evidence. Load & Validate again.")?;
    if !c
        .items
        .iter()
        .any(|i| i.import_id == id && i.fingerprint == d.review_fingerprint)
    {
        return Err("The database or reviewed evidence changed. Load & Validate again.".into());
    }
    let result = write()?;
    let linked = &result.import_record;
    let action_id = linked
        .approved_corporate_action_id
        .ok_or("Missing approval link.")?;
    if linked.id != id
        || linked.review_status != "APPROVED"
        || result
            .approved_record
            .as_ref()
            .is_some_and(|r| r.stored_record_id != action_id)
    {
        return Err("The committed adjustment does not match the confirmed import.".into());
    }
    let receipt = Stored {
        id: db
            .query_row("SELECT lower(hex(randomblob(16)))", [], |r| r.get(0))
            .map_err(|e| e.to_string())?,
        database_id: d.database_id,
        route: reviewed.route.into(),
        confirmed_at: c.confirmed_at.clone(),
        batch_ids: c.items.iter().map(|i| i.import_id).collect(),
        import_id: id,
        action_id,
        approved_at: linked
            .approved_at
            .clone()
            .ok_or("Missing approval timestamp.")?,
        effect: if result.approved_record.is_some() {
            "CREATED"
        } else {
            "LINKED_EXISTING"
        }
        .into(),
        event_key: d.event_key,
        component_id: d.component_id,
        policy_version: d.assessment.policy_version.into(),
        evidence_id: d.evidence_id,
        scan_id: d.scan_id,
        review_fingerprint: d.review_fingerprint,
    };
    record_corporate_action_import_decision(
        db,
        linked,
        linked,
        "EXPLICIT_APPROVAL_V1",
        &serde_json::to_string(&receipt).map_err(|e| e.to_string())?,
    )?;
    if db.changes() != 1 {
        return Err("The confirmation receipt could not be recorded.".into());
    }
    Ok(result)
}
