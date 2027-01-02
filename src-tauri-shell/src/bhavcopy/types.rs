use serde::Serialize;

pub type AppResult<T> = Result<T, String>;

pub use eod_plugin_india_bhavcopy::batch_types::{
    BatchPlan, DownloadTask, ImportedTradeDates, StagedDownload, StagedDownloadContent,
    StagedDownloadOutcome,
};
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
