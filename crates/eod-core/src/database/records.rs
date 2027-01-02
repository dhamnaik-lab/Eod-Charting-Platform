//! Rows, results and inputs that the parts of the core share with each other and the app.
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuoteRow {
    pub symbol: String,
    pub exchange: String,
    pub date: String,
    pub open: f64,
    pub high: f64,
    pub low: f64,
    pub close: f64,
    pub prev_close: Option<f64>,
    pub volume: i64,
    pub open_interest: i64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteQuoteResult {
    pub success: bool,
    pub deleted: i64,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuoteListInput {
    pub symbol: String,
    pub exchange: String,
    pub limit: Option<u32>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuoteDateListInput {
    pub exchange: String,
    pub date: String,
    pub limit: Option<u32>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuoteInputPayload {
    pub symbol: String,
    pub exchange: String,
    pub date: String,
    pub open: f64,
    pub high: f64,
    pub low: f64,
    pub close: f64,
    pub volume: f64,
    pub open_interest: Option<f64>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteQuoteInput {
    pub symbol: String,
    pub exchange: String,
    pub date: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteQuoteRangeInput {
    pub symbol: String,
    pub exchange: String,
    pub from_date: String,
    pub to_date: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteQuoteDateInput {
    pub exchange: String,
    pub date: String,
    pub to_date: Option<String>,
    pub symbols: Option<Vec<String>>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstrumentSummary {
    pub symbol: String,
    pub exchange: String,
    pub name: Option<String>,
    pub series: Option<String>,
    pub isin: Option<String>,
    pub is_active: bool,
    pub lifecycle_status: Option<String>,
    pub last_price_date: Option<String>,
    pub exchange_latest_price_date: Option<String>,
    pub resolved_from_alias: Option<bool>,
    pub matched_symbol: Option<String>,
    pub matched_name: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EodRow {
    pub date: String,
    pub open: f64,
    pub high: f64,
    pub low: f64,
    pub close: f64,
    pub prev_close: Option<f64>,
    pub volume: i64,
    pub open_interest: i64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChartEventRecord {
    pub id: String,
    pub effective_date: String,
    #[serde(rename = "type")]
    pub event_type: String,
    pub label: String,
    pub description: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EodDataResult {
    pub requested_symbol: String,
    pub requested_exchange: String,
    pub adjusted: bool,
    pub include_dividend_adjustments: bool,
    pub include_rights_adjustments: bool,
    pub instrument: Option<InstrumentSummary>,
    pub bars: Vec<EodRow>,
    pub events: Vec<ChartEventRecord>,
    /// Present when the bars are built from intraday data. They are not adjusted.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub built_daily: Option<BuiltDaily>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub history_page: Option<EodHistoryPage>,
}

/// Daily bars built from intraday data, in place of a daily file.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BuiltDaily {
    /// The last day, when it was imported before its trading was over.
    pub unfinished_date: Option<String>,
    /// Whose days come before those from the intraday data. Missing for none.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub broker_days: Option<BrokerDaysInfo>,
}

/// The daily bars of a broker.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrokerDaysInfo {
    pub broker_name: String,
    /// Adjusted for splits and bonuses.
    pub adjusted: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EodHistoryPage {
    pub version: u16,
    pub next_before: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MergeSymbolsResult {
    pub merged_rows: i64,
    pub merged_watchlist_items: i64,
    pub target_symbol: String,
    pub target_exchange: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CorporateActionResult {
    pub stored_record_id: i64,
    pub action_type: String,
    pub exchange: String,
    pub effective_date: String,
    pub current_symbol: String,
    pub current_name: Option<String>,
    pub factor: Option<f64>,
    pub affected_rows: i64,
    pub message: String,
}

#[derive(Clone, Debug)]
pub struct InstrumentRecord {
    pub symbol: String,
    pub exchange: String,
    pub isin: Option<String>,
    pub name: Option<String>,
    pub series: Option<String>,
    pub is_active: bool,
    pub lifecycle_status: Option<String>,
    pub last_price_date: Option<String>,
    pub exchange_latest_price_date: Option<String>,
    pub sector: Option<String>,
    pub industry: Option<String>,
}

#[derive(Clone, Debug)]
pub struct IdentityHistoryRow {
    pub id: i64,
    pub exchange: String,
    pub isin: Option<String>,
    pub current_symbol: Option<String>,
    pub current_name: Option<String>,
    pub old_symbol: Option<String>,
    pub old_name: Option<String>,
    pub new_symbol: Option<String>,
    pub new_name: Option<String>,
    pub effective_date: String,
    pub change_type: String,
}

#[derive(Clone, Debug)]
pub struct CorporateActionRow {
    pub id: i64,
    pub effective_date: String,
    pub action_type: String,
    pub factor: f64,
    pub adjust_volume: i64,
    pub ratio_num: Option<f64>,
    pub ratio_den: Option<f64>,
    pub old_face_value: Option<f64>,
    pub new_face_value: Option<f64>,
    pub cash_amount: Option<f64>,
    pub source: Option<String>,
}

#[derive(Clone, Debug)]
pub struct SymbolTransition {
    pub effective_date: String,
    pub old_symbol: Option<String>,
    pub new_symbol: Option<String>,
}

#[derive(Clone, Debug)]
pub struct ResolvedInstrumentContext {
    pub requested_symbol: String,
    pub exchange: String,
    pub current_symbol: String,
    pub current_name: Option<String>,
    pub isin: Option<String>,
    pub current_instrument: Option<InstrumentRecord>,
    pub related_symbols: Vec<String>,
    pub identity_history: Vec<IdentityHistoryRow>,
    pub symbol_transitions: Vec<SymbolTransition>,
    pub corporate_actions: Vec<CorporateActionRow>,
    pub resolved_from_alias: bool,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EodDataInputPayload {
    pub symbol: String,
    pub exchange: String,
    pub from: Option<String>,
    pub to: Option<String>,
    pub adjusted: Option<bool>,
    pub include_dividend_adjustments: Option<bool>,
    pub include_rights_adjustments: Option<bool>,
    pub resolve_identity: Option<bool>,
    pub history_page: Option<EodHistoryPageInput>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EodHistoryPageInput {
    pub version: u16,
    pub limit: usize,
    pub before: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MergeSymbolsInput {
    pub source_symbol: String,
    pub source_exchange: String,
    pub target_symbol: String,
    pub target_exchange: String,
    pub target_name: Option<String>,
    pub overwrite_duplicates: Option<bool>,
    pub delete_source_after_merge: Option<bool>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CorporateActionInputPayload {
    pub action_type: String,
    pub exchange: String,
    pub effective_date: String,
    pub symbol: Option<String>,
    pub isin: Option<String>,
    pub record_date: Option<String>,
    pub ratio_num: Option<f64>,
    pub ratio_den: Option<f64>,
    pub old_face_value: Option<f64>,
    pub new_face_value: Option<f64>,
    pub cash_amount: Option<f64>,
    pub adjust_volume: Option<bool>,
    pub old_symbol: Option<String>,
    pub old_name: Option<String>,
    pub new_symbol: Option<String>,
    pub new_name: Option<String>,
    pub current_symbol: Option<String>,
    pub current_name: Option<String>,
    pub note: Option<String>,
    pub source: Option<String>,
    pub source_ref: Option<String>,
}
