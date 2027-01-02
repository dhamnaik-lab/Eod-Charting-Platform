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
