//! What the windows for the names and ISINs of NSE and BSE ask, and what they get.
use super::{nse_identity_imports, AppResult};
use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NseHistoricalIdentityPreviewInput {
    pub archive_root_path: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NseHistoricalIdentityApplyInput {
    pub archive_root_path: Option<String>,
    pub expected_plan_sha256: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NseHistoricalIdentityPreviewRow {
    pub disposition: String,
    pub change_type: String,
    pub effective_date: Option<String>,
    pub old_symbol: Option<String>,
    pub new_symbol: Option<String>,
    pub current_symbol: Option<String>,
    pub old_name: Option<String>,
    pub new_name: Option<String>,
    pub source_file: String,
    pub detail: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NseCurrentUniverseSyncInput {
    pub archive_root_path: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NseCurrentUniverseApplyInput {
    pub archive_root_path: Option<String>,
    pub expected_plan_sha256: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NseDelistedWorkbookDownloadResult {
    pub file_path: String,
    pub source_url: String,
    pub symbols_read: u32,
    pub bytes_written: u64,
    pub message: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NseCurrentUniverseMasterDownloadResult {
    pub equity_file_path: String,
    pub sme_file_path: String,
    pub symbol_change_file_path: String,
    pub company_name_change_file_path: String,
    pub equity_rows_read: u32,
    pub sme_rows_read: u32,
    pub symbol_change_rows_read: u32,
    pub company_name_change_rows_read: u32,
    pub bytes_written: u64,
    pub message: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BseCurrentUniverseSyncInput {
    pub master_file_path: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BseCurrentUniverseApplyInput {
    pub master_file_path: String,
    pub expected_plan_sha256: String,
    pub expected_database_path: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IdentityApplyProgress {
    pub stage: &'static str,
    pub processed: usize,
    pub total: usize,
    pub percent: Option<u32>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NseHistoricalIdentityResult {
    pub run_id: Option<String>,
    pub completed_at: Option<String>,
    pub refresh_warning: Option<String>,
    pub category_evidence: Option<
        std::collections::BTreeMap<
            String,
            nse_identity_imports::historical_categories::CategoryEvidence,
        >,
    >,
    pub archive_root_path: String,
    pub applied: bool,
    pub can_apply: bool,
    pub plan_sha256: String,
    pub securities_available_sha256: String,
    pub symbol_changes_sha256: String,
    pub company_name_changes_sha256: String,
    pub master_rows_read: u32,
    pub master_rows_planned: u32,
    pub current_equity_symbols: u32,
    pub symbol_change_rows_read: u32,
    pub name_change_rows_read: u32,
    pub new_symbol_changes: u32,
    pub new_name_changes: u32,
    pub new_combined_changes: u32,
    pub duplicate_rows: u32,
    pub skipped_rows: u32,
    pub error_rows: u32,
    pub current_universe_plan_sha256: Option<String>,
    pub active_sync_activate_count: u32,
    pub active_sync_update_count: u32,
    pub active_sync_deactivate_count: u32,
    pub active_sync_unchanged_count: u32,
    pub history_rows: Vec<NseHistoricalIdentityPreviewRow>,
    pub current_universe_preview_rows: Vec<NseCurrentUniverseSyncPreviewRow>,
    pub errors: Vec<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NseCurrentUniverseSyncPreviewRow {
    pub action: String,
    pub symbol: String,
    pub company_name: Option<String>,
    pub series: Option<String>,
    pub isin: Option<String>,
    pub current_status: String,
    pub proposed_status: String,
    pub matched_symbol: Option<String>,
    pub reason: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NseCurrentUniverseSyncResult {
    pub run_id: Option<String>,
    pub completed_at: Option<String>,
    pub refresh_warning: Option<String>,
    pub archive_root_path: String,
    pub applied: bool,
    pub master_rows_read: u32,
    pub current_universe_symbols: u32,
    pub matched_by_symbol: u32,
    pub matched_by_isin: u32,
    pub matched_by_identity: u32,
    pub new_symbols: u32,
    pub activate_count: u32,
    pub update_count: u32,
    pub deactivate_count: u32,
    pub unchanged_active: u32,
    pub identity_history_rows: u32,
    pub official_delisted_symbols: u32,
    pub preview_rows: Vec<NseCurrentUniverseSyncPreviewRow>,
    pub plan_sha256: String,
    pub message: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BseCurrentUniverseSyncPreviewRow {
    pub action: String,
    pub symbol: String,
    pub security_code: Option<String>,
    pub company_name: Option<String>,
    pub series: Option<String>,
    pub isin: Option<String>,
    pub current_status: String,
    pub proposed_status: String,
    pub reason: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BseCurrentUniverseSyncResult {
    pub run_id: Option<String>,
    pub completed_at: Option<String>,
    pub refresh_warning: Option<String>,
    pub plan_sha256: String,
    pub master_sha256: String,
    pub new_symbols: u32,
    pub master_file_path: String,
    pub applied: bool,
    pub master_rows_read: u32,
    pub current_universe_symbols: u32,
    pub activate_count: u32,
    pub update_count: u32,
    pub deactivate_count: u32,
    pub unchanged_active: u32,
    pub preview_rows: Vec<BseCurrentUniverseSyncPreviewRow>,
    pub message: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BseCurrentUniverseMasterDownloadResult {
    pub file_path: String,
    pub source_url: String,
    pub rows_read: u32,
    pub message: String,
}

pub fn check_identity_reviewed_database_path(folder: &Path, expected: &str) -> AppResult<()> {
    let expected = std::fs::canonicalize(expected).map_err(|_| {
        "IDENTITY_REVIEWED_DATABASE_STALE: Preview the active database again.".to_string()
    })?;
    let actual = std::fs::canonicalize(folder).map_err(|error| error.to_string())?;
    if actual != expected {
        return Err(
            "IDENTITY_REVIEWED_DATABASE_STALE: Active database changed; preview again.".into(),
        );
    }
    Ok(())
}
