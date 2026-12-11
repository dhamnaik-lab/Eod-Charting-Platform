use chrono::DateTime;
use serde::Deserialize;
use serde_json::Value;
use std::collections::{HashMap, HashSet};

pub const DIVIDEND_VALIDATION_OPERATION: &str = "DIVIDEND_VALIDATION";
const MAX_REPORT_ITEMS: usize = 50_000;
const MAX_SCOPE_JSON_BYTES: usize = 1_000_000;
const MAX_ITEM_JSON_BYTES: usize = 64_000;
const MAX_TEXT_BYTES: usize = 64_000;

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CorporateActionValidationReportItemInput {
    pub import_id: i64,
    pub result_code: String,
    pub reason_snapshot: String,
    pub current_action_type: Option<String>,
    pub current_parse_status: Option<String>,
    pub current_review_status: Option<String>,
    pub stored_approval_state: Option<String>,
    pub evidence: Option<Value>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CorporateActionValidationReportSaveInput {
    pub expected_database_path: String,
    pub operation_kind: String,
    pub requested_scope: Value,
    pub started_at_utc: String,
    pub completed_at_utc: Option<String>,
    pub outcome: String,
    pub requested_count: u32,
    pub checked_count: u32,
    pub eligible_count: u32,
    pub ineligible_count: u32,
    pub already_approved_count: u32,
    pub stale_count: u32,
    pub missing_count: u32,
    pub failed_count: u32,
    pub reused_count: u32,
    pub error_message: Option<String>,
    pub policy_version: String,
    pub scope_version: String,
    pub scope_fingerprint: String,
    pub items: Vec<CorporateActionValidationReportItemInput>,
}

fn parse_utc_instant(label: &str, value: &str) -> Result<DateTime<chrono::FixedOffset>, String> {
    let parsed = DateTime::parse_from_rfc3339(value)
        .map_err(|_| format!("{label} must be an RFC3339 UTC instant."))?;
    if parsed.offset().local_minus_utc() != 0 {
        return Err(format!("{label} must use UTC, not a local offset."));
    }
    Ok(parsed)
}

fn validate_short_text(label: &str, value: &str) -> Result<(), String> {
    if value.trim().is_empty() || value.len() > 512 {
        return Err(format!("{label} must contain between 1 and 512 bytes."));
    }
    Ok(())
}

pub fn validate_report_input(
    input: &CorporateActionValidationReportSaveInput,
) -> Result<String, String> {
    if input.operation_kind != DIVIDEND_VALIDATION_OPERATION {
        return Err("This persistence slice accepts Dividend validation reports only.".to_string());
    }
    if !matches!(
        input.outcome.as_str(),
        "COMPLETED" | "INCOMPLETE" | "FAILED" | "CANCELLED"
    ) {
        return Err("Unknown Corporate Actions activity outcome.".to_string());
    }
    validate_short_text("Policy version", &input.policy_version)?;
    validate_short_text("Scope version", &input.scope_version)?;
    validate_short_text("Scope fingerprint", &input.scope_fingerprint)?;
    let started = parse_utc_instant("startedAtUtc", &input.started_at_utc)?;
    if let Some(completed_at) = input.completed_at_utc.as_deref() {
        let completed = parse_utc_instant("completedAtUtc", completed_at)?;
        if completed < started {
            return Err("completedAtUtc cannot precede startedAtUtc.".to_string());
        }
    } else if input.outcome == "COMPLETED" {
        return Err("A completed report requires completedAtUtc.".to_string());
    }
    if input.items.len() > MAX_REPORT_ITEMS {
        return Err(format!(
            "A report may contain at most {MAX_REPORT_ITEMS} items."
        ));
    }
    if input.checked_count as usize != input.items.len() {
        return Err("checkedCount must equal the number of saved report items.".to_string());
    }
    if input.checked_count > input.requested_count {
        return Err("checkedCount cannot exceed requestedCount.".to_string());
    }
    if input.reused_count > input.checked_count {
        return Err("reusedCount cannot exceed compatibility-checked results.".to_string());
    }
    let disposition_total = input.eligible_count
        + input.ineligible_count
        + input.already_approved_count
        + input.stale_count
        + input.missing_count
        + input.failed_count;
    if disposition_total != input.checked_count {
        return Err("Disposition counts must reconcile exactly to checkedCount.".to_string());
    }
    if input.outcome == "COMPLETED"
        && (input.checked_count != input.requested_count || input.failed_count != 0)
    {
        return Err(
            "A completed report must check every requested item without failures.".to_string(),
        );
    }
    if input
        .error_message
        .as_ref()
        .is_some_and(|value| value.len() > MAX_TEXT_BYTES)
    {
        return Err("The report error message is too large.".to_string());
    }
    let scope_json =
        serde_json::to_string(&input.requested_scope).map_err(|error| error.to_string())?;
    if scope_json.len() > MAX_SCOPE_JSON_BYTES {
        return Err("The requested scope snapshot is too large.".to_string());
    }

    let scope = input
        .requested_scope
        .as_object()
        .ok_or_else(|| "The requested scope snapshot must be a JSON object.".to_string())?;
    if scope.get("actionType").and_then(Value::as_str) != Some("DIVIDEND") {
        return Err("The requested scope must identify the Dividend policy.".to_string());
    }
    let requested_import_ids = scope
        .get("importIds")
        .and_then(Value::as_array)
        .ok_or_else(|| "The requested scope must include importIds.".to_string())?;
    if requested_import_ids.len() != input.requested_count as usize {
        return Err("The requested scope importIds must reconcile to requestedCount.".to_string());
    }
    let mut requested_ids = HashSet::with_capacity(requested_import_ids.len());
    for value in requested_import_ids {
        let id = value
            .as_i64()
            .ok_or_else(|| "Requested scope importIds must be integer values.".to_string())?;
        if id <= 0 || id > 9_007_199_254_740_991_i64 || !requested_ids.insert(id) {
            return Err(
                "Requested scope importIds must be unique positive JavaScript-safe integers."
                    .to_string(),
            );
        }
    }

    let mut seen = HashSet::with_capacity(input.items.len());
    let mut counts: HashMap<&str, u32> = HashMap::new();
    for item in &input.items {
        if item.import_id <= 0
            || item.import_id > 9_007_199_254_740_991_i64
            || !seen.insert(item.import_id)
        {
            return Err(
                "Report item IDs must be unique positive JavaScript-safe integers.".to_string(),
            );
        }
        if !requested_ids.contains(&item.import_id) {
            return Err(format!(
                "Report item {} is outside the requested scope.",
                item.import_id
            ));
        }
        if !matches!(
            item.result_code.as_str(),
            "ELIGIBLE" | "INELIGIBLE" | "ALREADY_APPROVED" | "STALE_SCOPE" | "MISSING" | "FAILED"
        ) {
            return Err(format!(
                "Unknown report disposition for import {}.",
                item.import_id
            ));
        }
        if item.reason_snapshot.trim().is_empty() || item.reason_snapshot.len() > MAX_TEXT_BYTES {
            return Err(format!(
                "Report reason for import {} is empty or too large.",
                item.import_id
            ));
        }
        if let Some(evidence) = &item.evidence {
            let serialized = serde_json::to_string(evidence).map_err(|error| error.to_string())?;
            if serialized.len() > MAX_ITEM_JSON_BYTES {
                return Err(format!(
                    "Report evidence for import {} is too large.",
                    item.import_id
                ));
            }
        }
        *counts.entry(item.result_code.as_str()).or_default() += 1;
    }
    for (code, expected) in [
        ("ELIGIBLE", input.eligible_count),
        ("INELIGIBLE", input.ineligible_count),
        ("ALREADY_APPROVED", input.already_approved_count),
        ("STALE_SCOPE", input.stale_count),
        ("MISSING", input.missing_count),
        ("FAILED", input.failed_count),
    ] {
        if counts.get(code).copied().unwrap_or(0) != expected {
            return Err(format!(
                "{code} item count does not match its aggregate count."
            ));
        }
    }
    Ok(scope_json)
}
