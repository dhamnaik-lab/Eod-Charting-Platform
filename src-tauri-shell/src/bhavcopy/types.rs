use serde::Serialize;
use std::collections::HashSet;

pub type AppResult<T> = Result<T, String>;

pub use eod_plugin_india_bhavcopy::config::{
    BatchDownloadConfig, BhavcopyDefaultTemplates, BhavcopySettings, Candidate, DownloadMode,
    DownloadOutcome, DownloadResult, ExchangeSelection, MarketHoliday, NseIndexHistoryResponse,
    NseIndexHistoryRow, NseIndexHistoryTask, SpecialTradingSession, StoredBhavcopySettings,
};

#[derive(Clone, Debug, Serialize)]
pub struct OperationResult {
    pub success: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProgressPayload {
    pub progress: u32,
    pub message: String,
}

#[derive(Clone, Debug)]
pub struct DownloadTask {
    pub exchange: String,
    pub trade_date: String,
    pub candidates: Vec<Candidate>,
}

pub struct StagedDownload {
    pub task: DownloadTask,
    pub content: StagedDownloadContent,
}

pub enum StagedDownloadContent {
    Csv(String),
}

pub enum StagedDownloadOutcome {
    Cancelled,
    Ready(StagedDownload),
    Result(DownloadResult),
}

pub struct BatchPlan {
    pub info_messages: Vec<String>,
    pub calendar_skip_results: Vec<DownloadResult>,
    pub prefiltered_results: Vec<DownloadResult>,
    pub tasks: Vec<DownloadTask>,
}

#[derive(Default)]
pub struct ImportedTradeDates {
    pub dates: HashSet<String>,
    pub stale_zero_volume_dates: usize,
    pub metadata_only_dates: usize,
    pub metadata_lookup_ms: u128,
    pub binary_reconcile_ms: u128,
    pub binary_reconcile_files_scanned: usize,
    pub binary_reconcile_target_dates: usize,
}

pub struct ParseInsertResult {
    pub(crate) admission: super::security_admission::AdmissionReport,
    pub rows_inserted: usize,
    /// Binary-store write failures reported by the writer. Non-zero means the
    /// import is not trustworthy and must not be reported as a success.
    pub binary_errors: usize,
    /// Records written over an existing date (binary store). A repair re-import
    /// produces replacements, not inserts, and must still report real work
    /// (see the download_log contract).
    pub rows_replaced: usize,
    pub max_volume: u64,
    pub debug: Option<String>,
}
