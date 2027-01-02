//! What the windows of the Corporate Actions ask, and what they get.
use super::CorporateActionResult;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CorporateActionCsvImportInput {
    pub file_path: String,
    pub exchange: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CorporateActionOfficialFetchInput {
    pub exchange: String,
    pub from_date: String,
    pub to_date: String,
    pub force_refresh: Option<bool>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoricalCapitalActionBackfillInput {
    pub exchange: String,
    pub symbol: String,
    pub from_date: String,
    pub to_date: String,
    pub bse_scrip_code: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoricalCapitalActionBackfillBatchSymbolInput {
    pub symbol: String,
    pub bse_scrip_code: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoricalCapitalActionBackfillBatchInput {
    pub exchange: String,
    pub from_date: String,
    pub to_date: String,
    pub symbols: Vec<HistoricalCapitalActionBackfillBatchSymbolInput>,
    pub stop_on_error: Option<bool>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoricalCapitalActionSparseCandidateInput {
    pub exchange: Option<String>,
    pub limit: Option<u32>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoricalCapitalActionAliasCandidateInput {
    pub exchange: Option<String>,
    pub limit: Option<u32>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoricalCapitalActionMajorLiquidCandidateInput {
    pub exchange: Option<String>,
    pub limit: Option<u32>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CorporateActionImportListInput {
    pub review_status: Option<String>,
    pub action_types: Option<Vec<String>>,
    pub search_query: Option<String>,
    pub exclude_approved: Option<bool>,
    pub limit: Option<u32>,
    pub offset: Option<u32>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CorporateActionImportLookupInput {
    pub import_ids: Vec<i64>,
    pub expected_database_path: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CorporateActionImportApprovalInput {
    pub import_id: i64,
    pub expected_database_path: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CorporateActionImportBulkApprovalInput {
    pub import_ids: Vec<i64>,
    pub expected_database_path: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CorporateActionAutoApprovalInput {
    pub import_ids: Vec<i64>,
    pub expected_database_path: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CorporateActionDividendPreparedScopeEvaluationInput {
    pub import_ids: Vec<i64>,
    pub expected_database_path: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CorporateActionDividendWriteStageInput {
    pub import_ids: Vec<i64>,
    pub expected_database_path: String,
    pub expected_policy_version: String,
    pub expected_scope_version: String,
    pub expected_write_stage_version: String,
    pub expected_scope_fingerprint: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CorporateActionImportBulkRecheckInput {
    pub import_ids: Vec<i64>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CorporateActionImportResolutionHintsInput {
    pub import_ids: Vec<i64>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CorporateActionImportResolutionSuggestionsInput {
    pub import_id: i64,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CorporateActionImportResolveInput {
    pub import_id: i64,
    pub symbol: Option<String>,
    pub exchange: Option<String>,
    pub reason: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CorporateActionImportExceptionalApprovalInput {
    pub import_id: i64,
    pub reason: String,
    pub expected_database_path: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CorporateActionImportQuickResolveInput {
    pub import_id: i64,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CorporateActionEventIdentityListInput {
    pub import_ids: Vec<i64>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CorporateActionEventIdentity {
    pub import_id: i64,
    pub exchange: String,
    pub raw_symbol: Option<String>,
    pub raw_isin: Option<String>,
    pub event_symbol: Option<String>,
    pub event_isin: Option<String>,
    pub resolved: bool,
    pub resolution_type: Option<String>,
    pub resolution_authority: Option<String>,
    pub chain_id: Option<String>,
    pub transition_old_symbol: Option<String>,
    pub transition_new_symbol: Option<String>,
    pub transition_effective_date: Option<String>,
    pub raw_identity_source_ref: Option<String>,
    pub raw_identity_source_sha256: Option<String>,
    pub raw_identity_source_line_number: Option<i64>,
    pub resolution_fingerprint: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CorporateActionEventIdentityListResult {
    pub requested: u32,
    pub identities: Vec<CorporateActionEventIdentity>,
    pub existing_dividends: Vec<CorporateActionExistingDividend>,
    pub message: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CorporateActionExistingDividend {
    pub import_id: i64,
    pub corporate_action_id: i64,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CorporateActionRepairPreviewInput {
    pub import_ids: Vec<i64>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CorporateActionRepairSourceIdentity {
    pub exchange: String,
    pub source: String,
    pub source_file: Option<String>,
    pub symbol: Option<String>,
    pub isin: Option<String>,
    pub bse_scrip_code: Option<String>,
    pub company_name: Option<String>,
    pub ex_date: Option<String>,
    pub record_date: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CorporateActionRepairImportValues {
    pub import_id: i64,
    pub dedupe_key: String,
    pub purpose_raw: String,
    pub action_type: String,
    pub ratio_num: Option<f64>,
    pub ratio_den: Option<f64>,
    pub old_face_value: Option<f64>,
    pub new_face_value: Option<f64>,
    pub cash_amount: Option<f64>,
    pub factor: Option<f64>,
    pub price_factor: Option<f64>,
    pub parse_status: String,
    pub review_status: String,
    pub message: Option<String>,
    pub approved_corporate_action_id: Option<i64>,
    pub imported_at: String,
    pub approved_at: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CorporateActionRepairCanonicalValues {
    pub id: i64,
    pub symbol: String,
    pub exchange: String,
    pub isin: Option<String>,
    pub effective_date: String,
    pub record_date: Option<String>,
    pub action_type: String,
    pub factor: f64,
    pub ratio_num: Option<f64>,
    pub ratio_den: Option<f64>,
    pub old_face_value: Option<f64>,
    pub new_face_value: Option<f64>,
    pub cash_amount: Option<f64>,
    pub adjust_volume: bool,
    pub note: Option<String>,
    pub source: Option<String>,
    pub source_ref: Option<String>,
    pub applied_at: String,
    pub created_at: Option<String>,
    pub updated_at: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CorporateActionRepairEvidenceRecord {
    pub id: i64,
    pub source_code: String,
    pub source_locator: Option<String>,
    pub captured_at: String,
    pub symbol_seen: Option<String>,
    pub isin_seen: Option<String>,
    pub company_name_seen: Option<String>,
    pub action_type_seen: Option<String>,
    pub event_date_seen: Option<String>,
    pub factor_seen: Option<f64>,
    pub raw_reference: Option<String>,
    pub note: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CorporateActionRepairProposalRow {
    pub action_type: String,
    pub disposition: String,
    pub current_canonical_id: Option<i64>,
    pub factor: Option<f64>,
    pub factor_derivation: Option<String>,
    pub ratio_num: Option<f64>,
    pub ratio_den: Option<f64>,
    pub old_face_value: Option<f64>,
    pub new_face_value: Option<f64>,
    pub cash_amount: Option<f64>,
    pub confidence: String,
    pub manual_review_required: bool,
    pub blocking_reasons: Vec<String>,
    pub message: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CorporateActionRepairPreviewRow {
    pub import_id: i64,
    pub row_fingerprint: String,
    pub evidence_grade: String,
    pub source_identity: CorporateActionRepairSourceIdentity,
    pub current_import: CorporateActionRepairImportValues,
    pub current_canonical: Option<CorporateActionRepairCanonicalValues>,
    pub current_same_date_canonical_actions: Vec<CorporateActionRepairCanonicalValues>,
    pub evidence: Vec<CorporateActionRepairEvidenceRecord>,
    pub proposed_outcomes: Vec<CorporateActionRepairProposalRow>,
    pub confidence: String,
    pub manual_review_required: bool,
    pub repair_blocked: bool,
    pub blocking_reasons: Vec<String>,
    pub previewable: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CorporateActionRepairPreviewResult {
    pub requested: u32,
    pub unique_requested: u32,
    pub missing_import_ids: Vec<i64>,
    pub previewable: u32,
    pub blocked: u32,
    pub database_query_only: bool,
    pub fingerprint_version: String,
    pub fingerprint_fields: Vec<String>,
    pub rows: Vec<CorporateActionRepairPreviewRow>,
    pub message: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CorporateActionImportResolutionHint {
    pub import_id: i64,
    pub status: String,
    pub quick_resolvable: bool,
    pub active_suggestion_count: u32,
    pub total_suggestion_count: u32,
    pub top_suggestion_symbol: Option<String>,
    pub top_suggestion_exchange: Option<String>,
    pub recommended_isin_exception: bool,
    pub recommendation_reason: Option<String>,
    pub message: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CorporateActionImportResolutionHintsResult {
    pub requested: u32,
    pub hints: Vec<CorporateActionImportResolutionHint>,
    pub message: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CorporateActionImportResolutionSuggestion {
    pub symbol: String,
    pub exchange: String,
    pub name: Option<String>,
    pub series: Option<String>,
    pub isin: Option<String>,
    pub is_active: bool,
    pub has_event_date_isin_evidence: bool,
    pub reason: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CorporateActionImportResolutionSuggestionsResult {
    pub import_record: CorporateActionImportRow,
    pub suggestions: Vec<CorporateActionImportResolutionSuggestion>,
    pub message: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CorporateActionImportResolveResult {
    pub import_record: CorporateActionImportRow,
    pub message: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CorporateActionImportBulkRecheckError {
    pub import_id: i64,
    pub message: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CorporateActionImportBulkRecheckResult {
    pub requested: u32,
    pub rechecked: u32,
    pub reviewable: u32,
    pub still_unresolved: u32,
    pub failed: u32,
    pub results: Vec<CorporateActionImportResolveResult>,
    pub errors: Vec<CorporateActionImportBulkRecheckError>,
    pub message: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CorporateActionScanInput {
    pub scope: Option<String>,
    pub import_ids: Option<Vec<i64>>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CorporateActionScanListInput {
    pub scan_run_id: Option<i64>,
    pub import_ids: Option<Vec<i64>>,
    pub search_query: Option<String>,
    pub limit: Option<u32>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CorporateActionImportRow {
    /// Fresh verified target only; raw identity and its activity remain unchanged.
    pub verified_adjustment_target: Option<String>,
    /// Presentation metadata only; no financial authority or persisted status.
    pub instrument_is_active: Option<bool>,
    pub id: i64,
    pub exchange: String,
    pub source: String,
    pub source_file: Option<String>,
    pub symbol: Option<String>,
    pub isin: Option<String>,
    pub bse_scrip_code: Option<String>,
    pub company_name: Option<String>,
    pub purpose_raw: String,
    pub ex_date: Option<String>,
    pub record_date: Option<String>,
    pub action_type: String,
    pub ratio_num: Option<f64>,
    pub ratio_den: Option<f64>,
    pub old_face_value: Option<f64>,
    pub new_face_value: Option<f64>,
    pub cash_amount: Option<f64>,
    pub factor: Option<f64>,
    pub price_factor: Option<f64>,
    pub parse_status: String,
    pub review_status: String,
    pub message: Option<String>,
    pub approved_corporate_action_id: Option<i64>,
    pub imported_at: String,
    pub approved_at: Option<String>,
    pub evidence_count: u32,
    pub evidence_sources: Vec<String>,
    pub latest_evidence_captured_at: Option<String>,
    pub latest_evidence_source_locator: Option<String>,
    pub latest_evidence_note: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CorporateActionCsvImportResult {
    pub rows_read: u32,
    pub rows_inserted: u32,
    pub rows_duplicate: u32,
    pub rows_error: u32,
    pub rows_unresolved: u32,
    pub rows_parsed: u32,
    pub rows_unsupported: u32,
    pub imports: Vec<CorporateActionImportRow>,
    pub errors: Vec<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CorporateActionOfficialFetchResult {
    pub exchange: String,
    pub source: String,
    pub from_date: String,
    pub to_date: String,
    pub requested_days: u32,
    pub cached_days: u32,
    pub fetched_days: u32,
    pub fetched_ranges: u32,
    pub rows_read: u32,
    pub rows_inserted: u32,
    pub rows_duplicate: u32,
    pub rows_error: u32,
    pub rows_unresolved: u32,
    pub rows_parsed: u32,
    pub rows_unsupported: u32,
    pub imports: Vec<CorporateActionImportRow>,
    pub errors: Vec<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoricalCapitalActionBackfillSourceAttempt {
    pub source: String,
    pub requested_symbol: Option<String>,
    pub source_locator: Option<String>,
    pub rows_read: u32,
    pub rows_inserted: u32,
    pub rows_duplicate: u32,
    pub rows_evidence_attached: u32,
    pub rows_error: u32,
    pub earliest_ex_date: Option<String>,
    pub latest_ex_date: Option<String>,
    pub message: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoricalCapitalActionBackfillResult {
    pub exchange: String,
    pub requested_symbol: String,
    pub canonical_symbol: Option<String>,
    pub from_date: String,
    pub to_date: String,
    pub searched_symbols: Vec<String>,
    pub bse_scrip_code: Option<String>,
    pub rows_read: u32,
    pub rows_inserted: u32,
    pub rows_duplicate: u32,
    pub rows_evidence_attached: u32,
    pub rows_error: u32,
    pub rows_unresolved: u32,
    pub rows_parsed: u32,
    pub rows_unsupported: u32,
    pub parse_status_counts: HashMap<String, u32>,
    pub review_status_counts: HashMap<String, u32>,
    pub imports: Vec<CorporateActionImportRow>,
    pub source_attempts: Vec<HistoricalCapitalActionBackfillSourceAttempt>,
    pub warnings: Vec<String>,
    pub errors: Vec<String>,
    pub message: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoricalCapitalActionBackfillBatchSymbolResult {
    pub run_symbol_id: Option<i64>,
    pub symbol: String,
    pub status: String,
    pub bse_scrip_code: Option<String>,
    pub result: Option<HistoricalCapitalActionBackfillResult>,
    pub error: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoricalCapitalActionBackfillBatchResult {
    pub run_id: Option<i64>,
    pub exchange: String,
    pub from_date: String,
    pub to_date: String,
    pub requested_symbols: Vec<String>,
    pub total_symbols: u32,
    pub completed_symbols: u32,
    pub failed_symbols: u32,
    pub stopped_on_error: bool,
    pub rows_read: u32,
    pub rows_inserted: u32,
    pub rows_duplicate: u32,
    pub rows_evidence_attached: u32,
    pub rows_error: u32,
    pub rows_unresolved: u32,
    pub rows_parsed: u32,
    pub rows_unsupported: u32,
    pub parse_status_counts: HashMap<String, u32>,
    pub review_status_counts: HashMap<String, u32>,
    pub symbol_results: Vec<HistoricalCapitalActionBackfillBatchSymbolResult>,
    pub errors: Vec<String>,
    pub message: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoricalCapitalActionBackfillRunListInput {
    pub status: Option<String>,
    pub search_query: Option<String>,
    pub limit: Option<u32>,
    pub offset: Option<u32>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoricalCapitalActionBackfillRunSymbolRow {
    pub id: i64,
    pub run_id: i64,
    pub symbol: String,
    pub canonical_symbol: Option<String>,
    pub bse_scrip_code: Option<String>,
    pub status: String,
    pub rows_read: u32,
    pub rows_inserted: u32,
    pub rows_duplicate: u32,
    pub rows_evidence_attached: u32,
    pub rows_error: u32,
    pub rows_unresolved: u32,
    pub rows_parsed: u32,
    pub rows_unsupported: u32,
    pub parse_status_counts: HashMap<String, u32>,
    pub review_status_counts: HashMap<String, u32>,
    pub warning_count: u32,
    pub error_message: Option<String>,
    pub started_at: String,
    pub completed_at: Option<String>,
    pub message: Option<String>,
    pub outcomes: Vec<HistoricalCapitalActionBackfillRunOutcomeRow>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoricalCapitalActionBackfillRunOutcomeRow {
    pub id: i64,
    pub run_symbol_id: i64,
    pub source: String,
    pub requested_symbol: Option<String>,
    pub source_locator: Option<String>,
    pub outcome: String,
    pub import_id: Option<i64>,
    pub evidence_id: Option<i64>,
    pub action_type: Option<String>,
    pub parse_status: Option<String>,
    pub review_status: Option<String>,
    pub message: Option<String>,
    pub evidence_symbol_seen: Option<String>,
    pub evidence_isin_seen: Option<String>,
    pub evidence_company_name_seen: Option<String>,
    pub evidence_raw_reference: Option<String>,
    pub evidence_note: Option<String>,
    pub created_at: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoricalCapitalActionBackfillRunRow {
    pub id: i64,
    pub exchange: String,
    pub from_date: String,
    pub to_date: String,
    pub requested_symbols: Vec<String>,
    pub stop_on_error: bool,
    pub status: String,
    pub total_symbols: u32,
    pub completed_symbols: u32,
    pub failed_symbols: u32,
    pub rows_read: u32,
    pub rows_inserted: u32,
    pub rows_duplicate: u32,
    pub rows_evidence_attached: u32,
    pub rows_error: u32,
    pub rows_unresolved: u32,
    pub rows_parsed: u32,
    pub rows_unsupported: u32,
    pub parse_status_counts: HashMap<String, u32>,
    pub review_status_counts: HashMap<String, u32>,
    pub started_at: String,
    pub completed_at: Option<String>,
    pub message: Option<String>,
    pub symbols: Vec<HistoricalCapitalActionBackfillRunSymbolRow>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoricalCapitalActionBackfillRunListResult {
    pub runs: Vec<HistoricalCapitalActionBackfillRunRow>,
    pub total: u32,
    pub offset: u32,
    pub limit: u32,
    pub has_more: bool,
    pub message: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoricalCapitalActionSparseCandidate {
    pub symbol: String,
    pub exchange: String,
    pub name: Option<String>,
    pub series: Option<String>,
    pub isin: Option<String>,
    pub first_price_date: Option<String>,
    pub approved_capital_actions: u32,
    pub imported_capital_actions: u32,
    pub unresolved_import_rows: u32,
    pub first_known_capital_action_date: Option<String>,
    pub last_known_capital_action_date: Option<String>,
    pub reason: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoricalCapitalActionSparseCandidateResult {
    pub candidates: Vec<HistoricalCapitalActionSparseCandidate>,
    pub message: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoricalCapitalActionAliasCandidate {
    pub symbol: String,
    pub exchange: String,
    pub name: Option<String>,
    pub series: Option<String>,
    pub isin: Option<String>,
    pub old_symbols: Vec<String>,
    pub alias_count: u32,
    pub earliest_alias_date: Option<String>,
    pub latest_alias_date: Option<String>,
    pub first_price_date: Option<String>,
    pub reason: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoricalCapitalActionAliasCandidateResult {
    pub candidates: Vec<HistoricalCapitalActionAliasCandidate>,
    pub message: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoricalCapitalActionMajorLiquidCandidate {
    pub symbol: String,
    pub exchange: String,
    pub name: Option<String>,
    pub series: Option<String>,
    pub isin: Option<String>,
    pub first_price_date: Option<String>,
    pub last_price_date: Option<String>,
    pub bar_count: u32,
    pub recent_bar_count: u32,
    pub average_recent_turnover: f64,
    pub reason: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoricalCapitalActionMajorLiquidCandidateResult {
    pub candidates: Vec<HistoricalCapitalActionMajorLiquidCandidate>,
    pub message: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CorporateActionImportApprovalResult {
    pub import_record: CorporateActionImportRow,
    pub approved_record: Option<CorporateActionResult>,
    pub message: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CorporateActionImportBulkApprovalError {
    pub import_id: i64,
    pub message: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CorporateActionImportBulkApprovalResult {
    pub requested: u32,
    pub approved: u32,
    pub linked_existing: u32,
    pub already_approved: u32,
    pub failed: u32,
    pub results: Vec<CorporateActionImportApprovalResult>,
    pub errors: Vec<CorporateActionImportBulkApprovalError>,
    pub message: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CorporateActionAutoApprovalDisposition {
    pub import_id: i64,
    pub disposition: String,
    pub reason: String,
    pub import_record: Option<CorporateActionImportRow>,
    pub approved_record: Option<CorporateActionResult>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CorporateActionAutoApprovalResult {
    pub requested: u32,
    pub eligible: u32,
    pub auto_approved: u32,
    pub linked_existing: u32,
    pub already_approved: u32,
    pub skipped: u32,
    pub failed: u32,
    pub dispositions: Vec<CorporateActionAutoApprovalDisposition>,
    pub policy_version: String,
    pub message: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CorporateActionDividendPreparedScopeEvaluationEvidence {
    pub identity_proof: String,
    pub official_evidence_id: i64,
    pub evidence_captured_at: String,
    pub source_locator: Option<String>,
    pub cash_amount: f64,
    pub previous_trade_date: String,
    pub previous_close: f64,
    pub computed_factor: f64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CorporateActionDividendPreparedScopeEvaluationDisposition {
    pub import_id: i64,
    pub disposition: String,
    pub reason: String,
    pub current_action_type: Option<String>,
    pub current_parse_status: Option<String>,
    pub current_review_status: Option<String>,
    pub evidence: Option<CorporateActionDividendPreparedScopeEvaluationEvidence>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CorporateActionDividendPreparedScopeEvaluationResult {
    pub requested: u32,
    pub reused_count: u32,
    pub eligible: u32,
    pub ineligible: u32,
    pub already_approved: u32,
    pub stale_scope: u32,
    pub missing: u32,
    pub failed: u32,
    pub dispositions: Vec<CorporateActionDividendPreparedScopeEvaluationDisposition>,
    pub policy_version: String,
    pub scope_version: String,
    pub scope_fingerprint: String,
    pub complete: bool,
    pub message: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CorporateActionDividendWriteStageDisposition {
    pub import_id: i64,
    pub disposition: String,
    pub reason: String,
    pub corporate_action_id: Option<i64>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CorporateActionDividendWriteStageResult {
    pub requested: u32,
    pub revalidated_eligible: u32,
    pub auto_approved: u32,
    pub ineligible: u32,
    pub already_approved: u32,
    pub stale_scope: u32,
    pub missing: u32,
    pub failed: u32,
    pub dispositions: Vec<CorporateActionDividendWriteStageDisposition>,
    pub policy_version: String,
    pub scope_version: String,
    pub write_stage_version: String,
    pub scope_fingerprint: String,
    pub complete: bool,
    pub message: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CorporateActionScanRun {
    pub id: i64,
    pub scope: String,
    pub action_types: String,
    pub started_at: String,
    pub completed_at: Option<String>,
    pub status: String,
    pub message: Option<String>,
    pub total_results: i64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CorporateActionScanResultRow {
    pub id: i64,
    pub scan_run_id: i64,
    pub corporate_action_import_id: Option<i64>,
    pub corporate_action_id: Option<i64>,
    pub symbol: Option<String>,
    pub exchange: String,
    pub scan_status: String,
    pub prev_trade_date: Option<String>,
    pub ex_trade_date: Option<String>,
    pub prev_close: Option<f64>,
    pub ex_open: Option<f64>,
    pub ex_close: Option<f64>,
    pub expected_factor: Option<f64>,
    pub actual_open_factor: Option<f64>,
    pub actual_close_factor: Option<f64>,
    pub confidence: Option<f64>,
    pub message: Option<String>,
    pub scanned_at: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CorporateActionScanResult {
    pub scan_run: Option<CorporateActionScanRun>,
    pub results: Vec<CorporateActionScanResultRow>,
}
