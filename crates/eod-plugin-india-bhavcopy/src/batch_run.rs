//! The run of a batch: recovery, plan, downloads in several workers, import, and the report.
use crate::activity_report;
use crate::batch_plan::{
    build_batch_plan, compare_download_task, partition_tasks_into_date_windows,
    BHAVCOPY_BATCH_WINDOW_DAYS,
};
use crate::batch_results::{
    can_report_no_new_quotation_writes, compare_download_results, finalize_planned_jobs,
    no_data_annotation_line,
};
use crate::batch_types::{
    summarize_source_categories, BatchPlan, StagedDownload, StagedDownloadOutcome,
};
use crate::bse_browser_fallback::BrowserFallback;
use crate::config::{
    failed_download_result, is_calendar_skip_result, normalize_batch_config, BatchDownloadConfig,
    DownloadOutcome, DownloadResult,
};
use crate::daily_download::stage_download_task;
use crate::daily_import::{import_staged_csv_downloads, lock_bhavcopy_write};
use crate::download_log::{
    record_latest_attempts, should_write_download_log, upsert_batch_download_log_entry,
};
use crate::import_recovery::{checkpoint_pending, recover_pending};
use crate::index_fallback;
use crate::run_host::RunHost;
use crate::transport::{create_http_client, warm_session, BSE_BASE_URL, NSE_BASE_URL};
use eod_feed_kit::batch::{self as batch_runtime, BatchStop};
use std::collections::{HashSet, VecDeque};
use std::path::Path;
use std::sync::{mpsc, Arc, Mutex};
use std::time::Instant;

type AppResult<T> = Result<T, String>;

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackedBhavcopyBatchResult {
    pub cancelled: bool,
    pub results: Vec<DownloadResult>,
    pub activity: activity_report::ActivityReport,
    pub no_new_quotation_writes: bool,
}

// Preserve the original returned outcomes for coverage, legacy callers and diagnostics.
// Prefiltered dates are carried separately for display only.
pub struct BatchRunReport {
    pub results: Vec<DownloadResult>,
    pub prefiltered: Vec<DownloadResult>,
    pub clock: activity_report::ActivityClock,
    pub no_new_quotation_writes: bool,
}

pub fn run_batch(
    host: &Arc<dyn RunHost>,
    database_file_path: &Path,
    config: BatchDownloadConfig,
    stop: &BatchStop,
) -> AppResult<BatchRunReport> {
    let started_at = Instant::now();
    let clock = activity_report::ActivityClock::now();
    if stop.is_requested() {
        return Ok(BatchRunReport {
            results: Vec::new(),
            prefiltered: Vec::new(),
            clock,
            no_new_quotation_writes: false,
        });
    }
    let normalized_config = normalize_batch_config(config)?;
    let _price_store_operation_permit = host.hold_prices()?;
    if stop.is_requested() {
        return Ok(BatchRunReport {
            results: Vec::new(),
            prefiltered: Vec::new(),
            clock,
            no_new_quotation_writes: false,
        });
    }
    recover_pending(&**host, host.store(), database_file_path)?;
    if stop.is_requested() {
        return Ok(BatchRunReport {
            results: Vec::new(),
            prefiltered: Vec::new(),
            clock,
            no_new_quotation_writes: false,
        });
    }
    let connection = host.store().open_database(database_file_path)?;
    let BatchPlan {
        info_messages,
        calendar_skip_results,
        prefiltered_results,
        tasks,
    } = build_batch_plan(host.store(), &connection, &normalized_config)?;
    host.log(
        "INFO",
        "bhavcopy-write-start",
        Some(&format!(
            "kind=batch mode={:?} fromDate={} toDate={} jobs={} calendarSkips={} workers={}",
            normalized_config.mode,
            normalized_config.start_date,
            normalized_config.end_date,
            tasks.len(),
            calendar_skip_results.len(),
            normalized_config.workers
        )),
    );

    let active_trading_days = tasks
        .iter()
        .map(|task| task.trade_date.as_str())
        .collect::<HashSet<_>>()
        .len();
    let source_categories = summarize_source_categories(&tasks);
    for message in info_messages {
        host.progress(0, message);
    }
    host.progress(0,
        if calendar_skip_results.is_empty() {
            format!("Found {active_trading_days} eligible download dates")
        } else {
            format!(
                "Found {active_trading_days} eligible download dates ({} calendar-skipped exchange/date pairs)",
                calendar_skip_results.len()
            )
        },
    );
    if !source_categories.is_empty() {
        host.progress(0, format!("Source categories: {source_categories}"));
    }
    host.progress(0, format!("Download jobs: {}", tasks.len()));
    for result in &calendar_skip_results {
        host.show_result(result);
    }

    if stop.is_requested() {
        return Ok(BatchRunReport {
            results: calendar_skip_results,
            prefiltered: prefiltered_results,
            clock,
            no_new_quotation_writes: false,
        });
    }
    if tasks.is_empty() {
        let imported_rows = calendar_skip_results
            .iter()
            .map(|result| result.rows_inserted)
            .sum::<usize>();
        host.log("INFO",
            "bhavcopy-write-complete",
            Some(&format!(
                "kind=batch mode={:?} fromDate={} toDate={} jobs=0 calendarSkips={} rowsInserted={} elapsedMs={}",
                normalized_config.mode,
                normalized_config.start_date,
                normalized_config.end_date,
                calendar_skip_results.len(),
                imported_rows,
                started_at.elapsed().as_millis()
            )),
        );
        return Ok(BatchRunReport {
            results: calendar_skip_results,
            prefiltered: prefiltered_results,
            clock,
            no_new_quotation_writes: true,
        });
    }

    let client = create_http_client()?;
    stop.run_if_active(|| warm_session(&client, NSE_BASE_URL));
    stop.run_if_active(|| warm_session(&client, BSE_BASE_URL));
    host.progress(
        0,
        if calendar_skip_results.is_empty() {
            format!("Starting {} download jobs...", tasks.len())
        } else {
            format!(
                "Starting {} download jobs after logging {} non-trading calendar days...",
                tasks.len(),
                calendar_skip_results.len()
            )
        },
    );

    let workers = normalized_config.workers.clamp(1, 10) as usize;
    let mut results = Vec::<DownloadResult>::new();
    let mut completed = 0_usize;
    let total_tasks = tasks.len();
    let planned_jobs = tasks
        .iter()
        .map(|task| (task.exchange.clone(), task.trade_date.clone()))
        .collect::<HashSet<_>>();
    let mut staged_jobs = HashSet::new();
    let write_lock = Arc::new(Mutex::new(()));
    let browser_fallback = Arc::new(BrowserFallback::default());
    let task_windows = partition_tasks_into_date_windows(tasks, BHAVCOPY_BATCH_WINDOW_DAYS);
    let window_count = task_windows.len();
    let mut all_csv_no_write = true;

    for (window_index, window_tasks) in task_windows.into_iter().enumerate() {
        if stop.is_requested() {
            break;
        }
        if window_count > 1 {
            let first_date = window_tasks
                .first()
                .map(|task| task.trade_date.as_str())
                .unwrap_or("");
            let last_date = window_tasks
                .last()
                .map(|task| task.trade_date.as_str())
                .unwrap_or("");
            host.progress(
                ((completed as f64 / total_tasks.max(1) as f64) * 95.0)
                    .round()
                    .clamp(0.0, 95.0) as u32,
                format!(
                    "Window {}/{window_count}: {first_date} to {last_date} ({} jobs)...",
                    window_index + 1,
                    window_tasks.len()
                ),
            );
        }

        let window_total = window_tasks.len();
        let mut window_completed = 0_usize;
        let mut staged_downloads = Vec::<StagedDownload>::new();
        let index_dates = window_tasks
            .iter()
            .filter(|task| task.exchange == "NSE_INDEX")
            .map(|task| task.trade_date.clone())
            .collect();
        let task_queue = Arc::new(Mutex::new(VecDeque::from(window_tasks)));
        let (result_tx, result_rx) = mpsc::channel::<StagedDownloadOutcome>();
        let mut download_workers = batch_runtime::DownloadWorkers::default();

        for _ in 0..workers {
            if stop.is_requested() {
                break;
            }
            let user_stop = stop.clone();
            let host = host.clone();
            let browser_fallback = browser_fallback.clone();
            let client = client.clone();
            let database_file_path = database_file_path.to_path_buf();
            let task_queue = Arc::clone(&task_queue);
            let result_tx = result_tx.clone();
            download_workers.spawn(move |stop| loop {
                if stop.load(std::sync::atomic::Ordering::SeqCst) {
                    return;
                }
                let Some(task) = user_stop.next_task(&task_queue) else {
                    return;
                };
                if stop.load(std::sync::atomic::Ordering::SeqCst) {
                    return;
                }
                let result = match std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    stage_download_task(
                        &*host,
                        &client,
                        &database_file_path,
                        &task,
                        &browser_fallback,
                        stop.clone(),
                        &user_stop,
                    )
                })) {
                    Ok(Ok(result)) => result,
                    Ok(Err(error)) => StagedDownloadOutcome::Result(failed_download_result(
                        &task.exchange,
                        &task.trade_date,
                        error,
                    )),
                    Err(_) => StagedDownloadOutcome::Result(failed_download_result(
                        &task.exchange,
                        &task.trade_date,
                        "Bhavcopy download worker thread panicked.",
                    )),
                };
                if stop.load(std::sync::atomic::Ordering::SeqCst) || result_tx.send(result).is_err()
                {
                    return;
                }
            });
        }
        drop(result_tx);

        for outcome in result_rx {
            if matches!(outcome, StagedDownloadOutcome::Cancelled) {
                continue;
            }
            completed += 1;
            window_completed += 1;
            let progress = ((completed as f64 / total_tasks as f64) * 60.0)
                .round()
                .clamp(0.0, 60.0) as u32;
            browser_fallback.set_progress(progress);
            match outcome {
                StagedDownloadOutcome::Cancelled => unreachable!("cancelled staging was skipped"),
                StagedDownloadOutcome::Ready(staged) => {
                    host.progress(
                        progress,
                        format!(
                            "Staged {completed}/{total_tasks}: [{}] {}",
                            staged.task.exchange, staged.task.trade_date
                        ),
                    );
                    staged_jobs
                        .insert((staged.task.exchange.clone(), staged.task.trade_date.clone()));
                    staged_downloads.push(staged);
                }
                StagedDownloadOutcome::Result(mut result) => {
                    if result.exchange == "NSE_INDEX" {
                        // Keep archive diagnostics distinct from the date's import result.
                        result.trade_date = format!("{} archive", result.trade_date);
                        result.diagnostic = true;
                    }
                    if should_write_download_log(&result) {
                        let _write_guard = lock_bhavcopy_write(&write_lock)?;
                        upsert_batch_download_log_entry(&connection, &result)?;
                    }
                    host.progress(
                        progress,
                        format!(
                            "{completed}/{total_tasks}: [{}] {}",
                            result.exchange, result.trade_date
                        ),
                    );
                    host.show_result(&result);
                    results.push(result);
                }
            }
        }
        download_workers.finish()?;
        if window_completed != window_total && !stop.is_requested() {
            return Err(format!(
                "Bhavcopy staging stopped early: {completed}/{total_tasks} jobs returned; all workers stopped."
            ));
        }

        if !host.has_open(database_file_path)? {
            return Err(
                "Active database changed during download; staged prices were not imported.".into(),
            );
        }
        if !stop.is_requested() {
            let prior_result_count = results.len();
            let fallback = index_fallback::stage_fallback(
                &**host,
                &client,
                database_file_path,
                &index_dates,
                &mut staged_downloads,
                &mut results,
                stop.flag(),
            );
            match fallback {
                Err(error) if stop.is_requested() && error == "Index fallback cancelled" => {}
                outcome => outcome?,
            }
            if stop.is_requested()
                && results.len() > prior_result_count
                && results.last().is_some_and(|result| {
                    result.message == "Historical source failure: Index fallback cancelled"
                })
            {
                results.pop();
            }
        }
        if !host.has_open(database_file_path)? {
            return Err(
                "Active database changed during download; staged prices were not imported.".into(),
            );
        }

        staged_jobs.extend(
            staged_downloads
                .iter()
                .map(|staged| (staged.task.exchange.clone(), staged.task.trade_date.clone())),
        );
        staged_downloads.sort_by(|left, right| compare_download_task(&left.task, &right.task));
        let staged_total = staged_downloads.len();
        if staged_total > 0 && !stop.is_requested() {
            host.progress(
                60,
                format!("Importing staged download jobs: {staged_total}"),
            );
        }

        let mut window_imported_rows = 0_usize;
        let mut window_csv_no_write = staged_downloads.is_empty();
        if !staged_downloads.is_empty() && !stop.is_requested() {
            host.progress(
                70,
                format!(
                    "Importing staged CSV jobs by symbol: {}",
                    staged_downloads.len()
                ),
            );
            let csv_results = match std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                import_staged_csv_downloads(
                    &**host,
                    host.store(),
                    database_file_path,
                    staged_downloads,
                    &normalized_config,
                    &write_lock,
                    stop,
                )
            })) {
                Ok(Ok((results, no_write))) => {
                    window_csv_no_write = no_write;
                    results
                }
                Ok(Err(error)) => vec![failed_download_result("BHAVCOPY", "staged-csv", error)
                    .with_outcome(DownloadOutcome::ImportError)],
                Err(_) => vec![failed_download_result(
                    "BHAVCOPY",
                    "staged-csv",
                    "Bhavcopy staged CSV import worker thread panicked.",
                )
                .with_outcome(DownloadOutcome::ImportError)],
            };
            for mut result in csv_results {
                if result.exchange == "BHAVCOPY" {
                    result.diagnostic = true;
                }
                window_imported_rows += result.rows_inserted;
                host.show_result(&result);
                results.push(result);
            }
        }
        all_csv_no_write &= window_csv_no_write;

        // Between consecutive windows of a multi-window run, checkpoint the
        // completed window before the next window touches any `.eod` file so
        // every baseline matches verified disk state and completed windows are
        // durable even if a later window stops.
        if window_count > 1
            && window_index + 1 < window_count
            && window_imported_rows > 0
            && !stop.is_requested()
        {
            checkpoint_pending(&**host, host.store(), database_file_path)?;
        }
    }
    finalize_planned_jobs(
        &planned_jobs,
        &staged_jobs,
        &mut results,
        stop.is_requested(),
    );
    let mut combined_results = calendar_skip_results;
    combined_results.extend(results);
    combined_results.sort_by(compare_download_results);
    let completed_download_jobs = combined_results
        .iter()
        .filter(|result| {
            !result.diagnostic
                && !is_calendar_skip_result(result)
                && result.outcome != DownloadOutcome::Cancelled
        })
        .count();
    let non_trading_calendar_days = combined_results
        .iter()
        .filter(|result| is_calendar_skip_result(result))
        .count();
    let imported_rows: usize = combined_results
        .iter()
        .map(|result| result.rows_inserted)
        .sum();
    if imported_rows > 0 {
        // Keep checkpointing applied imports even if Stop was requested
        // or chart refresh fails.
        host.checkpoint_later();
    }

    let attempt_report = record_latest_attempts(&connection, &combined_results);
    if let Err(error) = attempt_report {
        push_reporting_warning(
            &**host,
            &mut combined_results,
            "attempt-log",
            format!("Latest-attempt records could not be saved: {error}"),
        );
    }
    if imported_rows > 0 {
        if let Err(error) = host.prices_changed() {
            push_reporting_warning(
                &**host,
                &mut combined_results,
                "chart-refresh",
                format!("Prices retained; chart refresh failed: {error}"),
            );
        }
    }

    host.log("INFO",
        "bhavcopy-write-complete",
        Some(&format!(
            "kind=batch mode={:?} fromDate={} toDate={} jobs={} calendarSkips={} rowsInserted={} elapsedMs={}",
            normalized_config.mode,
            normalized_config.start_date,
            normalized_config.end_date,
            completed_download_jobs,
            non_trading_calendar_days,
            imported_rows,
            started_at.elapsed().as_millis()
        )),
    );
    let no_new_quotation_writes = can_report_no_new_quotation_writes(
        all_csv_no_write,
        stop.is_requested(),
        &combined_results,
    );
    Ok(BatchRunReport {
        results: combined_results,
        prefiltered: prefiltered_results,
        clock,
        no_new_quotation_writes,
    })
}

fn push_reporting_warning(
    host: &dyn RunHost,
    results: &mut Vec<DownloadResult>,
    scope: &str,
    warning: String,
) {
    host.log("WARN", "bhavcopy-follow-up-warning", Some(&warning));
    let result = DownloadResult {
        outcome: DownloadOutcome::ReportingWarning,
        diagnostic: true,
        follow_up_warning: None,
        success: true,
        exchange: "BHAVCOPY".into(),
        trade_date: scope.into(),
        rows_inserted: 0,
        max_volume: 0,
        message: warning,
    };
    host.show_result(&result);
    results.push(result);
}

pub fn finish_batch(
    host: &dyn RunHost,
    database_file_path: &Path,
    results: AppResult<BatchRunReport>,
    cancelled: bool,
) -> AppResult<TrackedBhavcopyBatchResult> {
    let BatchRunReport {
        results,
        prefiltered,
        clock,
        no_new_quotation_writes,
    } = results?;
    if !cancelled {
        let calendar_skips = results
            .iter()
            .filter(|result| is_calendar_skip_result(result))
            .count();
        let jobs = results
            .iter()
            .filter(|result| {
                !result.diagnostic
                    && !is_calendar_skip_result(result)
                    && result.outcome != DownloadOutcome::Cancelled
            })
            .count();
        let rows: usize = results.iter().map(|result| result.rows_inserted).sum();
        host.progress(100, format!(
            "Completed download jobs: {jobs}; non-trading calendar days: {calendar_skips}; imported rows: {rows}"
        ));
        if let Some(line) = no_data_annotation_line(database_file_path, &results) {
            host.progress(100, line);
        }
    }
    let activity =
        activity_report::build_report(database_file_path, &results, &prefiltered, &clock);
    Ok(TrackedBhavcopyBatchResult {
        cancelled,
        results,
        activity,
        no_new_quotation_writes: no_new_quotation_writes && !cancelled,
    })
}
