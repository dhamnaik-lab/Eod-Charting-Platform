//! What a batch of daily files hands from one step to the next.
use crate::calendar_pure::format_source_category_label;
use crate::config::{Candidate, DownloadResult};
use std::collections::HashSet;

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

pub fn summarize_source_categories(tasks: &[DownloadTask]) -> String {
    let mut seen = HashSet::<&'static str>::new();
    let mut categories = Vec::<&'static str>::new();
    for task in tasks {
        let label = format_source_category_label(&task.exchange);
        if seen.insert(label) {
            categories.push(label);
        }
    }
    categories.join(", ")
}
