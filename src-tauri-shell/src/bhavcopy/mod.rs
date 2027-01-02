#[cfg(test)]
pub use crate::bhavcopy_recovery::{
    RecoveryBinaryBaseline, RecoveryBinaryBaselineKind, RecoverySessionState,
    MAX_BUFFERED_CHECKPOINT_WORKERS,
};
pub use crate::database::binary_eod::*;
#[cfg(test)]
pub use crate::database::eod_binary_state::*;
use crate::database::price_store::CorePriceStore;
#[cfg(test)]
use crate::database::PriceStorageMode;
use crate::database::{
    configure_database_connection, emit_database_changed, explain_price_store_busy,
    get_active_database_file_path, get_app_snapshot_internal, invalidate_cached_db_stats,
    try_acquire_price_store_operation, PriceStoreOperationKind, SnapshotOptions,
};
use crate::runtime::log_runtime_event;
#[cfg(test)]
use chrono::NaiveDate;
pub use chrono::{Datelike, Local};
use eod_feed_kit::batch::{self as batch_runtime, BatchCancellation, BatchStop};
use eod_plugin_india_bhavcopy::batch_plan::{
    compare_download_task, partition_tasks_into_date_windows,
};
pub use eod_plugin_india_bhavcopy::batch_plan::{
    resolve_exchange_date_window, BHAVCOPY_BATCH_WINDOW_DAYS,
};
use eod_plugin_india_bhavcopy::batch_results::{
    append_follow_up_warning, can_report_no_new_quotation_writes, compare_download_results,
    finalize_planned_jobs, no_data_annotation_line,
};
use eod_plugin_india_bhavcopy::daily_download::{
    candidate_scan_should_skip, decode_candidate_csv, stage_download_task,
};
#[cfg(test)]
use eod_plugin_india_bhavcopy::daily_download::{
    decode_candidate_csv_with_evidence, stage_single_download_with_evidence,
};
use eod_plugin_india_bhavcopy::{activity_report, batch_plan, bse_browser_fallback};
use reqwest::blocking::Client;
pub use rusqlite::params;
use rusqlite::Connection;
use std::collections::{HashSet, VecDeque};
#[cfg(test)]
use std::fs;
use std::path::Path;
use std::sync::{mpsc, Arc, Mutex};
use std::time::Instant;
use tauri::{ipc::Channel, AppHandle, Emitter};

pub mod types;
pub use eod_plugin_india_bhavcopy::transport::{self, *};
pub use types::AppResult;
pub use types::*;
pub mod calendar;
pub use calendar::*;
pub mod holiday_sync;
pub use eod_plugin_india_bhavcopy::config::{
    build_nse_index_history_url, generate_bse_candidates, generate_bse_index_candidates,
    generate_nse_candidates, generate_nse_index_candidates, override_candidate,
};
pub use eod_plugin_india_bhavcopy::url_templates::{
    apply_template, build_bse_index_archive_url, short_month_name, EXCHANGE_UDIFF_START,
};
pub use holiday_sync::*;
pub mod parsers;
pub use parsers::*;
pub mod ingestion;
pub(crate) mod security_admission;
pub use ingestion::*;
pub mod settings;
pub use settings::*;
pub mod bse_price_history;
pub use bse_price_history::{cancel_bse_price_history_download, download_bse_price_history};
#[cfg(all(test, windows))]
mod browser_proof;
mod coverage;
mod host;
mod index_fallback;

#[tauri::command]
pub async fn download_bhavcopy(app: AppHandle, date: Option<String>) -> AppResult<DownloadResult> {
    let database_file_path = get_active_database_file_path(&app)?
        .ok_or_else(|| "Open a database before downloading bhavcopy data.".to_string())?;
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let started_at = Instant::now();
        let _price_store_operation_permit =
            try_acquire_price_store_operation(PriceStoreOperationKind::BatchIngestionWrite)
                .map_err(explain_price_store_busy)?;
        recover_pending_bhavcopy_sessions(&app_handle, &database_file_path)?;
        let trade_date =
            date.unwrap_or_else(|| Local::now().date_naive().format("%Y-%m-%d").to_string());
        let parsed_date = parse_trade_date(&trade_date)?;
        log_runtime_event(
            &app_handle,
            "INFO",
            "bhavcopy-write-start",
            Some(&format!(
                "kind=single exchange=NSE date={trade_date}"
            )),
        );
        let holiday_connection = Connection::open(&database_file_path).map_err(|e| e.to_string())?;
        configure_database_connection(&holiday_connection)?;
        if let Some(result) = create_calendar_skip_result(&holiday_connection, "NSE", &trade_date, parsed_date.weekday())
        {
            log_runtime_event(
                &app_handle,
                "INFO",
                "bhavcopy-write-complete",
                Some(&format!(
                    "kind=single exchange=NSE date={} rowsInserted={} status=calendar-skip elapsedMs={}",
                    result.trade_date,
                    result.rows_inserted,
                    started_at.elapsed().as_millis()
                )),
            );
            emit_download_result(&app_handle, &result);
            return Ok(result);
        }

        let client = create_http_client()?;
        warm_session(&client, NSE_BASE_URL);

        let settings = get_bhavcopy_settings_blocking(app_handle.clone())
            .unwrap_or_else(|_| default_settings());

        let task = DownloadTask {
            exchange: "NSE".to_string(),
            trade_date: trade_date.clone(),
            candidates: generate_nse_candidates(
                parsed_date,
                settings.nse_equity_url_override.as_ref(),
            ),
        };
        let write_lock = Mutex::new(());
        let mut result = process_download_task(
            &client,
            &database_file_path,
            &task,
            &[],
            &write_lock,
        )?;

        if result.rows_inserted > 0 {
            if let Err(error) = refresh_after_import(&app_handle, &database_file_path) {
                append_follow_up_warning(&mut result, format!("Prices retained; chart refresh failed: {error}"));
            }
        }
        if let Some(warning) = &result.follow_up_warning {
            log_runtime_event(&app_handle, "WARN", "bhavcopy-follow-up-warning", Some(warning));
        }

        log_runtime_event(
            &app_handle,
            "INFO",
            "bhavcopy-write-complete",
            Some(&format!(
                "kind=single exchange={} date={} rowsInserted={} success={} elapsedMs={}",
                result.exchange,
                result.trade_date,
                result.rows_inserted,
                result.success,
                started_at.elapsed().as_millis()
            )),
        );
        emit_download_result(&app_handle, &result);
        Ok(result)
    })
    .await
    .map_err(|error| error.to_string())?
}

static TRACKED_BATCH: std::sync::LazyLock<BatchCancellation> =
    std::sync::LazyLock::new(BatchCancellation::default);

pub use eod_feed_kit::batch::BatchStopReply;

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackedBhavcopyBatchResult {
    cancelled: bool,
    results: Vec<DownloadResult>,
    activity: activity_report::ActivityReport,
    no_new_quotation_writes: bool,
}

// Preserve the original returned outcomes for coverage, legacy callers and diagnostics.
// Prefiltered dates are carried separately for display only.
struct BatchRunReport {
    results: Vec<DownloadResult>,
    prefiltered: Vec<DownloadResult>,
    clock: activity_report::ActivityClock,
    no_new_quotation_writes: bool,
}

#[tauri::command]
pub fn cancel_bhavcopy_batch(run_id: String) -> BatchStopReply {
    TRACKED_BATCH.request(&run_id)
}

#[tauri::command]
pub async fn run_tracked_bhavcopy_batch(
    app: AppHandle,
    config: BatchDownloadConfig,
    run_id: String,
    started: Channel<()>,
) -> AppResult<TrackedBhavcopyBatchResult> {
    let database_file_path = get_active_database_file_path(&app)?
        .ok_or_else(|| "Open a database before downloading bhavcopy data.".to_string())?;
    let run = TRACKED_BATCH.start(run_id)?;
    started.send(()).map_err(|error| error.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        let results =
            run_bhavcopy_batch(app.clone(), database_file_path.clone(), config, &run.stop);
        let cancelled = run.finish();
        finish_batch_progress(&app, &database_file_path, results, cancelled)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn download_bhavcopy_batch(
    app: AppHandle,
    config: BatchDownloadConfig,
) -> AppResult<Vec<DownloadResult>> {
    let database_file_path = get_active_database_file_path(&app)?
        .ok_or_else(|| "Open a database before downloading bhavcopy data.".to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        let results = run_bhavcopy_batch(
            app.clone(),
            database_file_path.clone(),
            config,
            &BatchStop::default(),
        );
        Ok(finish_batch_progress(&app, &database_file_path, results, false)?.results)
    })
    .await
    .map_err(|error| error.to_string())?
}

fn run_bhavcopy_batch(
    app_handle: AppHandle,
    database_file_path: crate::database::database_use::DatabasePath,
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
    let _price_store_operation_permit =
        try_acquire_price_store_operation(PriceStoreOperationKind::BatchIngestionWrite)
            .map_err(explain_price_store_busy)?;
    if stop.is_requested() {
        return Ok(BatchRunReport {
            results: Vec::new(),
            prefiltered: Vec::new(),
            clock,
            no_new_quotation_writes: false,
        });
    }
    recover_pending_bhavcopy_sessions(&app_handle, &database_file_path)?;
    if stop.is_requested() {
        return Ok(BatchRunReport {
            results: Vec::new(),
            prefiltered: Vec::new(),
            clock,
            no_new_quotation_writes: false,
        });
    }
    let connection = open_database_connection(&database_file_path)?;
    let BatchPlan {
        info_messages,
        calendar_skip_results,
        prefiltered_results,
        tasks,
    } = build_batch_plan(&connection, &normalized_config)?;
    log_runtime_event(
        &app_handle,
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
        emit_progress(&app_handle, 0, message);
    }
    emit_progress(
        &app_handle,
        0,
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
        emit_progress(
            &app_handle,
            0,
            format!("Source categories: {source_categories}"),
        );
    }
    emit_progress(&app_handle, 0, format!("Download jobs: {}", tasks.len()));
    for result in &calendar_skip_results {
        emit_download_result(&app_handle, result);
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
        log_runtime_event(
            &app_handle,
            "INFO",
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
    emit_progress(
        &app_handle,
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
    let browser_fallback = Arc::new(bse_browser_fallback::BrowserFallback::default());
    let task_windows = partition_tasks_into_date_windows(tasks, BHAVCOPY_BATCH_WINDOW_DAYS);
    let window_count = task_windows.len();
    let mut all_csv_no_write = true;
    let mut other_total = 0_usize;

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
            emit_progress(
                &app_handle,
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
            let host = host::AppFeedHost(app_handle.clone());
            let browser_fallback = browser_fallback.clone();
            let client = client.clone();
            let database_file_path = database_file_path.clone();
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
                        &host,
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
                    emit_progress(
                        &app_handle,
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
                    emit_progress(
                        &app_handle,
                        progress,
                        format!(
                            "{completed}/{total_tasks}: [{}] {}",
                            result.exchange, result.trade_date
                        ),
                    );
                    emit_download_result(&app_handle, &result);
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

        if get_active_database_file_path(&app_handle)?.as_ref() != Some(&database_file_path) {
            return Err(
                "Active database changed during download; staged prices were not imported.".into(),
            );
        }
        if !stop.is_requested() {
            let prior_result_count = results.len();
            let fallback = index_fallback::stage_fallback(
                &host::AppFeedHost(app_handle.clone()),
                &client,
                &database_file_path,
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
        if get_active_database_file_path(&app_handle)?.as_ref() != Some(&database_file_path) {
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
            emit_progress(
                &app_handle,
                60,
                format!("Importing staged download jobs: {staged_total}"),
            );
        }

        let mut staged_csv_downloads = Vec::new();
        let mut staged_other_downloads = Vec::new();
        for staged in staged_downloads {
            if matches!(&staged.content, StagedDownloadContent::Csv(_)) {
                staged_csv_downloads.push(staged);
            } else {
                staged_other_downloads.push(staged);
            }
        }

        let mut window_imported_rows = 0_usize;
        let mut window_csv_no_write = staged_csv_downloads.is_empty();
        if !staged_csv_downloads.is_empty() && !stop.is_requested() {
            emit_progress(
                &app_handle,
                70,
                format!(
                    "Importing staged CSV jobs by symbol: {}",
                    staged_csv_downloads.len()
                ),
            );
            let csv_results = match std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                import_staged_csv_downloads(
                    &app_handle,
                    &database_file_path,
                    staged_csv_downloads,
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
                emit_download_result(&app_handle, &result);
                results.push(result);
            }
        }
        all_csv_no_write &= window_csv_no_write;

        let window_other_total = staged_other_downloads.len();
        other_total += window_other_total;
        for (index, staged) in staged_other_downloads.into_iter().enumerate() {
            if stop.is_requested() {
                break;
            }
            let import_number = index + 1;
            let progress = 80
                + ((import_number as f64 / window_other_total.max(1) as f64) * 19.0)
                    .round()
                    .clamp(0.0, 19.0) as u32;
            emit_progress(
                &app_handle,
                progress.min(99),
                format!(
                    "Importing staged fallback job {import_number}/{window_other_total}: [{}] {}",
                    staged.task.exchange, staged.task.trade_date
                ),
            );
            let exchange = staged.task.exchange.clone();
            let trade_date = staged.task.trade_date.clone();
            let Some(import) = stop.run_if_active(|| {
                std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    import_staged_download(
                        &database_file_path,
                        staged,
                        &normalized_config.excluded_series,
                        &write_lock,
                    )
                }))
            }) else {
                break;
            };
            let result = match import {
                Ok(Ok(result)) => result,
                Ok(Err(error)) => failed_download_result(&exchange, &trade_date, error)
                    .with_outcome(DownloadOutcome::ImportError),
                Err(_) => failed_download_result(
                    &exchange,
                    &trade_date,
                    "Bhavcopy import worker thread panicked.",
                )
                .with_outcome(DownloadOutcome::ImportError),
            };
            if !result.success && should_write_download_log(&result) {
                let _write_guard = lock_bhavcopy_write(&write_lock)?;
                upsert_batch_download_log_entry(&connection, &result)?;
            }
            window_imported_rows += result.rows_inserted;
            emit_download_result(&app_handle, &result);
            results.push(result);
        }

        // Between consecutive windows of a multi-window run, checkpoint the
        // completed window before the next window touches any `.eod` file so
        // every baseline matches verified disk state and completed windows are
        // durable even if a later window stops.
        if window_count > 1
            && window_index + 1 < window_count
            && window_imported_rows > 0
            && !stop.is_requested()
        {
            checkpoint_pending_buffered_sessions_background(&app_handle, &database_file_path)?;
        }
    }
    let csv_no_write = all_csv_no_write;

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
        spawn_background_bhavcopy_checkpoint(app_handle.clone(), database_file_path.clone());
    }

    let attempt_report = record_latest_attempts(&connection, &combined_results);
    if let Err(error) = attempt_report {
        push_reporting_warning(
            &app_handle,
            &mut combined_results,
            "attempt-log",
            format!("Latest-attempt records could not be saved: {error}"),
        );
    }
    if imported_rows > 0 {
        if let Err(error) = refresh_after_import(&app_handle, &database_file_path) {
            push_reporting_warning(
                &app_handle,
                &mut combined_results,
                "chart-refresh",
                format!("Prices retained; chart refresh failed: {error}"),
            );
        }
    }

    log_runtime_event(
        &app_handle,
        "INFO",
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
        csv_no_write,
        other_total,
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
    app: &AppHandle,
    results: &mut Vec<DownloadResult>,
    scope: &str,
    warning: String,
) {
    log_runtime_event(app, "WARN", "bhavcopy-follow-up-warning", Some(&warning));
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
    emit_download_result(app, &result);
    results.push(result);
}

/// Refresh the adjusted store without holding up the update's result.
///
/// The caller still holds the price-store permit, so the work starts only after
/// charts were told about the new prices and the update has returned.
fn spawn_adjusted_refresh_after_update(
    app: AppHandle,
    database_file_path: crate::database::database_use::DatabasePath,
) {
    tauri::async_runtime::spawn_blocking(move || {
        let Some(folder_path) = database_file_path.parent() else {
            return;
        };
        let result = crate::database::adjusted_eod::run_adjusted_refresh_after_update(
            folder_path,
            &mut |event| {
                let _ = app.emit("adjusted-eod:refresh", event);
            },
        );
        match result {
            None => {}
            Some(Ok(report)) => log_runtime_event(
                &app,
                if report.stopped_early { "WARN" } else { "INFO" },
                "adjusted-refresh-complete",
                Some(&format!(
                    "written={} upToDate={} blocked={} failed={} notProcessed={} stoppedEarly={} elapsedMs={}",
                    report.symbols_written,
                    report.symbols_up_to_date,
                    report.symbols_blocked,
                    report.symbols_failed,
                    report.symbols_not_processed,
                    report.stopped_early,
                    report.duration_ms
                )),
            ),
            Some(Err(error)) => {
                log_runtime_event(&app, "WARN", "adjusted-refresh-failed", Some(&error))
            }
        }
    });
}

fn refresh_after_import(
    app: &AppHandle,
    database_file_path: &crate::database::database_use::DatabasePath,
) -> AppResult<()> {
    // First, so a failed chart refresh below cannot leave the store unrefreshed.
    spawn_adjusted_refresh_after_update(app.clone(), database_file_path.clone());
    let started = Instant::now();
    if let Some(folder_path) = database_file_path.parent() {
        invalidate_cached_db_stats(app, folder_path)
            .map_err(|error| format!("statistics invalidation: {error}"))?;
    }
    let invalidate_ms = started.elapsed().as_millis();
    let started = Instant::now();
    let snapshot = get_app_snapshot_internal(
        app,
        Some(&SnapshotOptions {
            include_stats: Some(false),
            include_watchlists: Some(false),
        }),
    )
    .map_err(|error| format!("snapshot retrieval: {error}"))?;
    let snapshot_ms = started.elapsed().as_millis();
    let started = Instant::now();
    emit_database_changed(app, &snapshot)
        .map_err(|error| format!("database change notification: {error}"))?;
    emit_progress(app, 99, format!("Bhavcopy refresh timings: invalidate stats {invalidate_ms} ms; snapshot {snapshot_ms} ms; emit change {} ms", started.elapsed().as_millis()));
    Ok(())
}

fn finish_batch_progress(
    app: &AppHandle,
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
        emit_progress(app, 100, format!(
            "Completed download jobs: {jobs}; non-trading calendar days: {calendar_skips}; imported rows: {rows}"
        ));
        if let Some(line) = no_data_annotation_line(database_file_path, &results) {
            emit_progress(app, 100, line);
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

fn process_download_task(
    client: &Client,
    database_file_path: &Path,
    task: &DownloadTask,
    excluded_series: &[String],
    write_lock: &Mutex<()>,
) -> AppResult<DownloadResult> {
    let connection = open_database_connection(database_file_path)?;
    if coverage::verified_dates(
        &connection,
        &task.exchange,
        &task.trade_date,
        &task.trade_date,
    )?
    .dates
    .contains(&task.trade_date)
    {
        return Ok(DownloadResult {
            outcome: DownloadOutcome::AlreadyPresent,
            diagnostic: false,
            follow_up_warning: None,
            success: true,
            trade_date: task.trade_date.clone(),
            exchange: task.exchange.clone(),
            rows_inserted: 0,
            max_volume: 0,
            message:
                "Already imported (checkpointed source OHLC scope verified against current records)"
                    .to_string(),
        });
    }
    let mut result = download_single(
        client,
        database_file_path,
        &task.exchange,
        &task.trade_date,
        &task.candidates,
        excluded_series,
        write_lock,
    )
    .unwrap_or_else(|error| {
        failed_download_result(&task.exchange, &task.trade_date, error)
            .with_outcome(DownloadOutcome::ImportError)
    });

    let report = (|| -> AppResult<()> {
        let _write_guard = lock_bhavcopy_write(write_lock)?;
        // The normal single importer already records the verified source
        // member count. Do not replace it with this attempt's number of writes.
        if !matches!(
            result.outcome,
            DownloadOutcome::Imported
                | DownloadOutcome::AlreadyPresent
                | DownloadOutcome::PartialCoverage
        ) && should_write_download_log(&result)
        {
            upsert_batch_download_log_entry(&connection, &result)?;
        }
        record_latest_attempts(&connection, std::slice::from_ref(&result))
    })();
    if let Err(error) = report {
        append_follow_up_warning(
            &mut result,
            format!("Download metadata update failed: {error}"),
        );
    }
    Ok(result)
}

fn download_single(
    client: &Client,
    database_file_path: &Path,
    exchange: &str,
    trade_date: &str,
    candidates: &[Candidate],
    excluded_series: &[String],
    write_lock: &Mutex<()>,
) -> AppResult<DownloadResult> {
    let mut last_hard_error: Option<String> = None;
    let mut primary_hard_error: Option<String> = None;
    let mut last_rejection: Option<String> = None;
    let mut not_found_count = 0_usize;
    let referer = bhavcopy_referer_for_exchange(exchange);

    for (candidate_idx, candidate) in candidates.iter().enumerate() {
        match fetch_candidate_content_bytes(client, candidate, referer, 3, trade_date) {
            Ok(Some(bytes)) => {
                let csv_content = match decode_candidate_csv(candidate, bytes, exchange, trade_date)
                {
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
                let parsed = {
                    let _write_guard = lock_bhavcopy_write(write_lock)?;
                    parse_and_insert_normal_download(
                        database_file_path,
                        &csv_content,
                        exchange,
                        trade_date,
                        excluded_series,
                    )?
                };
                let (parsed, coverage_message, coverage_complete) = parsed;
                if let Some(debug) = parsed.debug {
                    return Ok(failed_download_result(exchange, trade_date, debug)
                        .with_outcome(DownloadOutcome::ImportError));
                }
                let written = parsed.rows_inserted + parsed.rows_replaced;
                return Ok(DownloadResult {
                    outcome: if parsed.admission.conflicted == 0 && coverage_complete {
                        if written == 0 {
                            DownloadOutcome::AlreadyPresent
                        } else {
                            DownloadOutcome::Imported
                        }
                    } else {
                        DownloadOutcome::PartialCoverage
                    },
                    diagnostic: false,
                    follow_up_warning: None,
                    success: parsed.admission.conflicted == 0 && coverage_complete,
                    trade_date: trade_date.to_string(),
                    exchange: exchange.to_string(),
                    rows_inserted: written,
                    max_volume: parsed.max_volume,
                    message: parsed.admission.describe_result(format!(
                        "Downloaded {written} missing records; {coverage_message}"
                    )),
                });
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
        candidates.len(),
        not_found_count,
        last_hard_error.is_some() || last_rejection.is_some(),
    ) {
        let message = if is_bse_exchange(exchange) {
            format!(
                "No downloadable BSE source found after trying {} candidates (all reported absence)",
                candidates.len()
            )
        } else {
            "No data available for this date (all candidates reported absence)".to_string()
        };
        return Ok(skipped_download_result(exchange, trade_date, message)
            .with_outcome(DownloadOutcome::ConfirmedAbsent));
    }

    Ok(DownloadResult {
        outcome: if last_hard_error.is_some() || last_rejection.is_none() {
            DownloadOutcome::SourceError
        } else {
            DownloadOutcome::SourceRejected
        },
        diagnostic: false,
        follow_up_warning: None,
        success: false,
        trade_date: trade_date.to_string(),
        exchange: exchange.to_string(),
        rows_inserted: 0,
        max_volume: 0,
        message: primary_hard_error
            .or(last_hard_error)
            .or(last_rejection)
            .unwrap_or_else(|| "Download failed".to_string()),
    })
}

fn build_batch_plan(connection: &Connection, config: &BatchDownloadConfig) -> AppResult<BatchPlan> {
    batch_plan::build_batch_plan(&CorePriceStore, connection, config)
}

#[cfg(test)]
fn stage_single_download(
    client: &Client,
    task: &DownloadTask,
    stop: &BatchStop,
) -> AppResult<StagedDownloadOutcome> {
    stage_single_download_with_evidence(client, task, stop, None)
}

#[cfg(test)]
mod stored_dates_tests;
#[cfg(test)]
mod tests;
