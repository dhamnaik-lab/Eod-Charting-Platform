//! Gets one daily file: each official address in turn, and the browser for a BSE file that
//! none of them gave. Only a file that reads as the asked day counts.
use crate::batch_types::{
    DownloadTask, StagedDownload, StagedDownloadContent, StagedDownloadOutcome,
};
use crate::config::{
    failed_download_result, skipped_download_result, Candidate, DownloadOutcome, DownloadResult,
};
use crate::daily_csv::parse_download_csv;
use crate::json_archive::normalize_bse_index_archive_json;
use crate::transport::{
    bhavcopy_referer_for_exchange, fetch_candidate_content_bytes, is_bse_exchange,
};
use crate::zip_extract::extract_first_csv_from_zip;
use crate::{bse_browser_fallback, coverage, index_fallback};
use eod_feed_kit::batch::BatchStop;
use eod_feed_kit::host::FeedHost;
use reqwest::blocking::Client;
use std::path::Path;
use std::sync::Arc;

type AppResult<T> = Result<T, String>;

pub fn stage_download_task(
    host: &dyn FeedHost,
    client: &Client,
    database_file_path: &Path,
    task: &DownloadTask,
    browser: &bse_browser_fallback::BrowserFallback,
    worker_stop: Arc<std::sync::atomic::AtomicBool>,
    stop: &BatchStop,
) -> AppResult<StagedDownloadOutcome> {
    if stop.is_requested() {
        return Ok(StagedDownloadOutcome::Cancelled);
    }
    // The planner's evidence decision is authoritative. Physical presence of
    // one bar must never cancel a scheduled gap/retry/forced repair.
    if task.exchange == "NSE_INDEX" {
        return stage_single_download_with_evidence(client, task, stop, Some(database_file_path));
    }

    if stop.is_requested() {
        return Ok(StagedDownloadOutcome::Cancelled);
    }

    let normal = stage_single_download_with_evidence(client, task, stop, Some(database_file_path));
    if bse_browser_fallback::should_recover(task, &normal) {
        if stop.is_requested() {
            return Ok(StagedDownloadOutcome::Cancelled);
        }
        let recovered = browser.recover(host, task, worker_stop, stop);
        if stop.is_requested() {
            return Ok(StagedDownloadOutcome::Cancelled);
        }
        match recovered {
            Ok(Some(staged)) => return Ok(StagedDownloadOutcome::Ready(staged)),
            Ok(None) => {}
            Err(error) => {
                let primary = match &normal {
                    Err(error) => error.as_str(),
                    Ok(StagedDownloadOutcome::Result(result)) => result.message.as_str(),
                    _ => "Official source unavailable",
                };
                return Ok(StagedDownloadOutcome::Result(
                    failed_download_result(
                        &task.exchange,
                        &task.trade_date,
                        format!("{primary}; automatic BSE browser fallback: {error}"),
                    )
                    .with_outcome(DownloadOutcome::SourceError),
                ));
            }
        }
    }
    normal
}

pub fn candidate_scan_should_skip(
    candidate_count: usize,
    absent_count: usize,
    has_error: bool,
) -> bool {
    !has_error && candidate_count > 0 && absent_count == candidate_count
}

/// Decode and validate a candidate before any storage mutation. Only an
/// explicit empty archive response may return None; malformed content is rejected.
pub fn decode_candidate_csv(
    candidate: &Candidate,
    bytes: Vec<u8>,
    exchange: &str,
    trade_date: &str,
) -> AppResult<Option<String>> {
    decode_candidate_csv_with_evidence(candidate, bytes, exchange, trade_date, None)
}

pub fn decode_candidate_csv_with_evidence(
    candidate: &Candidate,
    bytes: Vec<u8>,
    exchange: &str,
    trade_date: &str,
    evidence_database: Option<&Path>,
) -> AppResult<Option<String>> {
    let csv = if candidate.bse_index_archive_json {
        let Some(csv) = normalize_bse_index_archive_json(&bytes, trade_date)? else {
            return Ok(None);
        };
        csv
    } else {
        let bytes = if candidate.zipped || bytes.starts_with(b"PK\x03\x04") {
            extract_first_csv_from_zip(&bytes)?
                .ok_or_else(|| "ZIP did not contain readable CSV/TXT data.".to_string())?
        } else {
            bytes
        };
        String::from_utf8_lossy(&bytes).into_owned()
    };
    let (parsed, rejected) = parse_download_csv(&csv, exchange, trade_date)?;
    if let Some(database) = evidence_database {
        if !rejected.is_empty() {
            let evidence = serde_json::to_vec_pretty(&serde_json::json!({"schema":"bhavcopy-index-quarantine-v1","exchange":exchange,"date":trade_date,"decodedArchiveSha256":coverage::digest(csv.as_bytes()),"rows":&rejected})).map_err(|e|e.to_string())?;
            index_fallback::save_evidence(database, "quarantine", &evidence)?;
        }
    }
    if let Some(debug) = parsed.debug {
        return Err(debug);
    }
    if parsed.rows.is_empty() {
        return Err(format!(
            "Candidate CSV contains no usable rows; {} held/unsupported index rows",
            rejected.len()
        ));
    }
    Ok(Some(csv))
}

pub fn stage_single_download_with_evidence(
    client: &Client,
    task: &DownloadTask,
    stop: &BatchStop,
    evidence_database: Option<&Path>,
) -> AppResult<StagedDownloadOutcome> {
    let mut last_hard_error: Option<String> = None;
    let mut primary_hard_error: Option<String> = None;
    let mut last_rejection: Option<String> = None;
    let mut not_found_count = 0_usize;
    let referer = bhavcopy_referer_for_exchange(&task.exchange);

    for (candidate_idx, candidate) in task.candidates.iter().enumerate() {
        if stop.is_requested() {
            return Ok(StagedDownloadOutcome::Cancelled);
        }
        match fetch_candidate_content_bytes(client, candidate, referer, 3, &task.trade_date) {
            Ok(Some(bytes)) => {
                let csv_content = match decode_candidate_csv_with_evidence(
                    candidate,
                    bytes,
                    &task.exchange,
                    &task.trade_date,
                    evidence_database,
                ) {
                    Ok(Some(csv)) => csv,
                    Ok(None) => {
                        not_found_count += 1;
                        continue;
                    }
                    Err(error) => {
                        last_rejection = Some(format!("Candidate rejected: {error}"));
                        continue;
                    }
                };
                return Ok(StagedDownloadOutcome::Ready(StagedDownload {
                    task: task.clone(),
                    content: StagedDownloadContent::Csv(csv_content),
                }));
            }
            Ok(None) => {
                not_found_count += 1;
            }
            Err(error) => {
                if candidate_idx == 0 {
                    primary_hard_error = Some(error.clone());
                }
                last_hard_error = Some(error);
            }
        }
    }

    if candidate_scan_should_skip(
        task.candidates.len(),
        not_found_count,
        last_hard_error.is_some() || last_rejection.is_some(),
    ) {
        let message = if is_bse_exchange(&task.exchange) {
            format!(
                "No downloadable BSE source found after trying {} candidates (all reported absence)",
                task.candidates.len()
            )
        } else {
            "No data available for this date (all candidates reported absence)".to_string()
        };
        return Ok(StagedDownloadOutcome::Result(
            skipped_download_result(&task.exchange, &task.trade_date, message)
                .with_outcome(DownloadOutcome::ConfirmedAbsent),
        ));
    }

    Ok(StagedDownloadOutcome::Result(DownloadResult {
        outcome: if last_hard_error.is_some() || last_rejection.is_none() {
            DownloadOutcome::SourceError
        } else {
            DownloadOutcome::SourceRejected
        },
        diagnostic: false,
        follow_up_warning: None,
        success: false,
        trade_date: task.trade_date.clone(),
        exchange: task.exchange.clone(),
        rows_inserted: 0,
        max_volume: 0,
        message: primary_hard_error
            .or(last_hard_error)
            .or(last_rejection)
            .unwrap_or_else(|| "Download failed".to_string()),
    }))
}
