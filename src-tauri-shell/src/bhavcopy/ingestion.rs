use crate::bhavcopy_recovery::{
    check_recovery_sqlite_binding, checkpoint_buffered_append_newest_files, handle_from_loaded,
    load_pending_sessions, publish_recovery_binary_state, refused_rollback_retry_check,
    remove_checkpointed_session, restore_buffered_binary_baselines, update_session_state,
    RecoveryBinaryBaseline, RecoveryBinaryBaselineKind, RecoverySessionHandle,
    RecoverySessionState, MAX_BUFFERED_CHECKPOINT_WORKERS,
};
use crate::database::bar_batch_ingestion::{
    insert_bar_files, prepare_recovery_session, BarBatchTiming as BhavcopyInsertTiming,
    BaselineFastPathStats as BhavcopyBaselineFastPathStats, RecoveryRequest,
    StateShadowStats as BhavcopyStateShadowStats,
};
pub(crate) use crate::database::bar_batch_ingestion::{
    open_database_connection, parsed_files_from_recovery_session,
};
// The names that the tests of this module know.
#[cfg(test)]
pub(crate) use crate::database::bar_batch_ingestion::{
    binary_worker_count as bhavcopy_binary_worker_count,
    build_append_newest_fast_hints as build_bhavcopy_append_newest_fast_hints,
    capture_recovery_binary_baselines, classify_recovery_state_shadow, fill_missing_prev_close,
    sort_binary_records as sort_bhavcopy_binary_records, BarBatchRecord as BhavcopyBinaryRecord,
    PhysicalRecoveryPreState, StateShadowComparison as BhavcopyStateShadowComparison,
    MAX_BINARY_WRITE_WORKERS as MAX_BHAVCOPY_BINARY_WORKERS,
};
use crate::database::binary_eod::{
    date_to_u32, BinaryEodFile, BinaryWriteDurability, HEADER_SIZE, RECORD_SIZE,
};
#[cfg(test)]
use crate::database::binary_eod::{EodRecord, DEFAULT_SCALE};
use crate::database::database_use::CanonicalAccess;
use crate::database::{get_price_storage_mode, PriceStorageMode};
use crate::runtime::log_runtime_event;
use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, OnceLock};
#[cfg(test)]
use std::{sync::Arc, thread};
use std::time::Instant;
use tauri::{AppHandle, Emitter};

use crate::bhavcopy::calendar::failed_download_result;
use crate::bhavcopy::parsers::{parse_bhavcopy_csv, parse_download_csv, ParsedBhavcopyFile};
use crate::bhavcopy::transport::normalize_exchange_key;
use crate::bhavcopy::types::*;

const NORMALIZED_FEED_MODE: &str = "NormalizedFeed";

pub fn emit_progress(app: &AppHandle, progress: u32, message: String) {
    let _ = app.emit("bhavcopy:progress", ProgressPayload { progress, message });
}

pub fn emit_download_result(app: &AppHandle, result: &DownloadResult) {
    let _ = app.emit("bhavcopy:result", result.clone());
}

// Coverage proofs are checked in bounded windows, never accepted because a cap is exceeded.
#[cfg(test)]
pub(crate) const MAX_BHAVCOPY_PREFILTER_WORKERS: usize = 4;
pub(crate) static BHAVCOPY_CHECKPOINT_LIFECYCLE_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

pub(crate) fn format_us_as_ms(value_us: u128) -> String {
    format!("{}.{:03}", value_us / 1_000, value_us % 1_000)
}

pub(crate) fn import_staged_download(
    database_file_path: &Path,
    staged: StagedDownload,
    excluded_series: &[String],
    write_lock: &Mutex<()>,
) -> AppResult<DownloadResult> {
    match staged.content {
        StagedDownloadContent::Csv(csv_content) => {
            let parsed = {
                let _write_guard = lock_bhavcopy_write(write_lock)?;
                parse_and_insert(
                    database_file_path,
                    &csv_content,
                    &staged.task.exchange,
                    &staged.task.trade_date,
                    excluded_series,
                )?
            };
            if parsed.rows_inserted == 0 {
                if let Some(debug) = parsed.debug {
                    return Ok(DownloadResult {
                        outcome: DownloadOutcome::ImportError,
                        diagnostic: false,
                        follow_up_warning: None,
                        success: false,
                        trade_date: staged.task.trade_date,
                        exchange: staged.task.exchange,
                        rows_inserted: 0,
                        max_volume: 0,
                        message: debug,
                    });
                }
            }
            // Repair re-imports replace existing rows instead of inserting new
            // ones: report that work truthfully instead of "Imported 0 records".
            let written = parsed.rows_inserted + parsed.rows_replaced;
            let summary = if written == 0 {
                format!(
                    "Imported staged 0 records ({} parsed rows)",
                    parsed.rows_inserted
                )
            } else if parsed.rows_inserted == 0 {
                format!(
                    "Replaced {} existing records (repair re-import)",
                    parsed.rows_replaced
                )
            } else if parsed.rows_replaced == 0 {
                format!("Imported staged {} records", parsed.rows_inserted)
            } else {
                format!(
                    "Imported {} new / {} replaced records",
                    parsed.rows_inserted, parsed.rows_replaced
                )
            };
            let result = DownloadResult {
                outcome: if parsed.admission.conflicted == 0 {
                    DownloadOutcome::Imported
                } else {
                    DownloadOutcome::PartialCoverage
                },
                diagnostic: false,
                follow_up_warning: None,
                success: parsed.admission.conflicted == 0,
                trade_date: staged.task.trade_date,
                exchange: staged.task.exchange,
                rows_inserted: written,
                max_volume: parsed.max_volume,
                message: parsed.admission.describe_result(summary),
            };
            if should_write_download_log(&result) {
                let _write_guard = lock_bhavcopy_write(write_lock)?;
                let connection = super::batch_runtime::open_staging_connection(database_file_path)?;
                upsert_batch_download_log_entry(&connection, &result)?;
            }
            Ok(result)
        }
    }
}

pub(crate) fn prepare_bhavcopy_recovery_session(
    database_file_path: &Path,
    config: &BatchDownloadConfig,
    parsed_files: &[ParsedBhavcopyFile],
) -> AppResult<(
    RecoverySessionHandle,
    BhavcopyStateShadowStats,
    BhavcopyBaselineFastPathStats,
)> {
    let selected_exchanges = [
        (config.exchanges.nse, "NSE"),
        (config.exchanges.bse, "BSE"),
        (config.exchanges.nse_index, "NSE_INDEX"),
        (config.exchanges.bse_index, "BSE_INDEX"),
    ]
    .into_iter()
    .filter(|(selected, _)| *selected)
    .map(|(_, exchange)| exchange.to_string())
    .collect();
    prepare_recovery_session(
        database_file_path,
        parsed_files,
        RecoveryRequest {
            mode: format!("{:?}", config.mode),
            requested_start_date: config.start_date.clone(),
            requested_end_date: config.end_date.clone(),
            selected_exchanges,
            excluded_series: config.excluded_series.clone(),
            download_workers: config.workers,
        },
    )
}

/// The journal of an import without batch settings.
fn prepare_unconfigured_session(
    database_file_path: &Path,
    parsed_files: &[ParsedBhavcopyFile],
    mode: &str,
) -> AppResult<(
    RecoverySessionHandle,
    BhavcopyStateShadowStats,
    BhavcopyBaselineFastPathStats,
)> {
    prepare_recovery_session(
        database_file_path,
        parsed_files,
        RecoveryRequest::from_files(mode, parsed_files)?,
    )
}

pub(crate) fn lock_bhavcopy_checkpoint_lifecycle() -> AppResult<MutexGuard<'static, ()>> {
    BHAVCOPY_CHECKPOINT_LIFECYCLE_LOCK
        .get_or_init(|| Mutex::new(()))
        .lock()
        .map_err(|_| "Bhavcopy checkpoint lifecycle lock was poisoned.".to_string())
}

/// AUD-H-03: true while recovery or a (background) checkpoint is running.
pub fn bhavcopy_checkpoint_in_progress() -> bool {
    matches!(
        BHAVCOPY_CHECKPOINT_LIFECYCLE_LOCK
            .get_or_init(|| Mutex::new(()))
            .try_lock(),
        Err(std::sync::TryLockError::WouldBlock)
    )
}

fn activate_coverage_after_checkpoint(app: &AppHandle, database: &Path, session: &str) {
    if let Err(error) = super::coverage::checkpoint_receipts(database, session) {
        log_runtime_event(
            app,
            "WARN",
            "bhavcopy-coverage-publication-warning",
            Some(&error),
        );
        emit_progress(app,100,format!("Coverage proof publication failed; prices retained, dates remain unverified: {error}"));
    }
}

pub(crate) fn can_resume_buffered_checkpoint(state: &RecoverySessionState) -> bool {
    matches!(
        state,
        RecoverySessionState::Applied | RecoverySessionState::Checkpointing
    )
}

pub(crate) fn spawn_background_bhavcopy_checkpoint(
    app_handle: AppHandle,
    database_file_path: crate::database::database_use::DatabasePath,
) {
    tauri::async_runtime::spawn_blocking(move || {
        if let Err(error) =
            checkpoint_pending_buffered_sessions_background(&app_handle, &database_file_path)
        {
            log_runtime_event(
                &app_handle,
                "WARN",
                "bhavcopy-background-checkpoint-error",
                Some(&error),
            );
            emit_progress(
                &app_handle,
                100,
                format!("Background checkpoint error: {error}"),
            );
        }
    });
}

pub(crate) fn checkpoint_pending_buffered_sessions_background(
    app_handle: &AppHandle,
    database_file_path: &Path,
) -> AppResult<usize> {
    let _checkpoint_lifecycle_guard = lock_bhavcopy_checkpoint_lifecycle()?;
    let database_folder = database_file_path
        .parent()
        .ok_or_else(|| "Active database file has no parent folder.".to_string())?;
    let _canonical = CanonicalAccess::lock_bhavcopy_recovery(database_file_path)?;
    let sessions = load_pending_sessions(database_folder)?;
    let mut completed_sessions = 0_usize;

    for session in sessions {
        let has_buffered_append_baselines = session
            .manifest
            .binary_baselines
            .iter()
            .any(|baseline| baseline.kind == RecoveryBinaryBaselineKind::AppendNewest);
        if !can_resume_buffered_checkpoint(&session.manifest.state)
            || !has_buffered_append_baselines
        {
            continue;
        }

        check_recovery_sqlite_binding(&session, database_file_path)?;
        super::security_admission::require_replay_safe(
            database_file_path,
            &parsed_files_from_recovery_session(&session)?,
        )?;
        let mut handle = handle_from_loaded(&session);
        let resumed_from_state = format!("{:?}", session.manifest.state);
        let buffered_append_files = session
            .manifest
            .binary_baselines
            .iter()
            .filter(|baseline| baseline.kind == RecoveryBinaryBaselineKind::AppendNewest)
            .count();
        update_session_state(&mut handle, RecoverySessionState::Checkpointing, None)?;
        let checkpoint_started = Instant::now();
        log_runtime_event(
            app_handle,
            "INFO",
            "bhavcopy-background-checkpoint-start",
            Some(&format!(
                "sessionId={} resumeState={} files={} rows={} workers={}",
                handle.manifest.session_id,
                resumed_from_state,
                buffered_append_files,
                handle.manifest.journal_row_count,
                MAX_BUFFERED_CHECKPOINT_WORKERS
            )),
        );
        emit_progress(
            app_handle,
            100,
            format!(
                "Background checkpoint started for Bhavcopy session {} ({} APPEND_NEWEST files; up to {} workers)",
                handle.manifest.session_id,
                buffered_append_files,
                MAX_BUFFERED_CHECKPOINT_WORKERS
            ),
        );

        match checkpoint_buffered_append_newest_files(
            database_folder,
            &session.manifest.binary_baselines,
            &session.rows,
        ) {
            Ok(checkpoint) => {
                update_session_state(&mut handle, RecoverySessionState::Checkpointed, None)?;
                activate_coverage_after_checkpoint(
                    app_handle,
                    database_file_path,
                    &handle.manifest.session_id,
                );
                let elapsed_ms = checkpoint_started.elapsed().as_millis();
                log_runtime_event(
                    app_handle,
                    "INFO",
                    "bhavcopy-background-checkpoint-complete",
                    Some(&format!(
                        "sessionId={} files={} rows={} workers={} elapsedMs={} verificationUs={} syncUs={} publicationUs={} syncP50Us={} syncP95Us={} syncMaxUs={}",
                        handle.manifest.session_id,
                        checkpoint.files,
                        handle.manifest.journal_row_count,
                        checkpoint.workers,
                        elapsed_ms,
                        checkpoint.verification_us,
                        checkpoint.sync_us,
                        checkpoint.publication_us,
                        checkpoint.sync_p50_us,
                        checkpoint.sync_p95_us,
                        checkpoint.sync_max_us
                    )),
                );
                remove_checkpointed_session(&handle)?;
                emit_progress(
                    app_handle,
                    100,
                    format!(
                        "Background checkpoint complete for Bhavcopy session {} ({} APPEND_NEWEST files; {} ms; verify/sync/publish {} / {} / {} us; sync p50/p95/max {} / {} / {} us; workers {})",
                        handle.manifest.session_id,
                        checkpoint.files,
                        elapsed_ms,
                        checkpoint.verification_us,
                        checkpoint.sync_us,
                        checkpoint.publication_us,
                        checkpoint.sync_p50_us,
                        checkpoint.sync_p95_us,
                        checkpoint.sync_max_us,
                        checkpoint.workers
                    ),
                );
                completed_sessions += 1;
            }
            Err(error) => {
                log_runtime_event(
                    app_handle,
                    "WARN",
                    "bhavcopy-background-checkpoint-deferred",
                    Some(&format!(
                        "sessionId={} reason={}",
                        handle.manifest.session_id, error
                    )),
                );
                emit_progress(
                    app_handle,
                    100,
                    format!(
                        "Background checkpoint deferred for Bhavcopy session {}; the durable journal remains available for foreground recovery",
                        handle.manifest.session_id
                    ),
                );
                // Keep CHECKPOINTING persisted. The next foreground operation can
                // safely resume verification, or fall back to full journal replay.
            }
        }
    }

    Ok(completed_sessions)
}

pub(crate) fn recover_pending_bhavcopy_sessions(
    app_handle: &AppHandle,
    database_file_path: &Path,
) -> AppResult<()> {
    let _checkpoint_lifecycle_guard = lock_bhavcopy_checkpoint_lifecycle()?;
    let database_folder = database_file_path
        .parent()
        .ok_or_else(|| "Active database file has no parent folder.".to_string())?;
    let _canonical = CanonicalAccess::lock_bhavcopy_recovery(database_file_path)?;
    let sessions = load_pending_sessions(database_folder)?;
    if sessions.is_empty() {
        return Ok(());
    }

    emit_progress(
        app_handle,
        0,
        format!(
            "Recovering {} pending Bhavcopy import session(s) before download...",
            sessions.len()
        ),
    );

    for session in sessions {
        check_recovery_sqlite_binding(&session, database_file_path)?;
        if session.manifest.state == RecoverySessionState::RecoveryError {
            if let Err(reason) = refused_rollback_retry_check(database_folder, &session) {
                log_runtime_event(
                    app_handle,
                    "WARN",
                    "bhavcopy-recovery-review-required",
                    Some(&format!(
                        "sessionId={} reason={}",
                        session.manifest.session_id, reason
                    )),
                );
                return Err(format!(
                    "Bhavcopy recovery session {} requires operator review.",
                    session.manifest.session_id
                ));
            }
            log_runtime_event(
                app_handle,
                "INFO",
                "bhavcopy-recovery-error-retry",
                Some(&format!(
                    "sessionId={} rows={}",
                    session.manifest.session_id, session.manifest.journal_row_count
                )),
            );
            emit_progress(
                app_handle,
                0,
                format!(
                    "Retrying Bhavcopy recovery session {}: its rollback now passes the read-only check.",
                    session.manifest.session_id
                ),
            );
        }

        super::security_admission::require_replay_safe(
            database_file_path,
            &parsed_files_from_recovery_session(&session)?,
        )?;
        let mut handle = handle_from_loaded(&session);
        let has_buffered_append_baselines = session
            .manifest
            .binary_baselines
            .iter()
            .any(|baseline| baseline.kind == RecoveryBinaryBaselineKind::AppendNewest);

        if can_resume_buffered_checkpoint(&session.manifest.state) && has_buffered_append_baselines
        {
            let resumed_from_state = format!("{:?}", session.manifest.state);
            let buffered_append_files = session
                .manifest
                .binary_baselines
                .iter()
                .filter(|baseline| baseline.kind == RecoveryBinaryBaselineKind::AppendNewest)
                .count();
            update_session_state(&mut handle, RecoverySessionState::Checkpointing, None)?;
            log_runtime_event(
                app_handle,
                "INFO",
                "bhavcopy-deferred-checkpoint-start",
                Some(&format!(
                    "sessionId={} resumeState={} files={} rows={} workers={}",
                    handle.manifest.session_id,
                    resumed_from_state,
                    buffered_append_files,
                    handle.manifest.journal_row_count,
                    MAX_BUFFERED_CHECKPOINT_WORKERS
                )),
            );
            emit_progress(
                app_handle,
                0,
                format!(
                    "Checkpointing prior buffered Bhavcopy session {} ({} APPEND_NEWEST files; resume state {})",
                    handle.manifest.session_id, buffered_append_files, resumed_from_state
                ),
            );
            let checkpoint_started = Instant::now();
            match checkpoint_buffered_append_newest_files(
                database_folder,
                &session.manifest.binary_baselines,
                &session.rows,
            ) {
                Ok(checkpoint) => {
                    update_session_state(&mut handle, RecoverySessionState::Checkpointed, None)?;
                    activate_coverage_after_checkpoint(
                        app_handle,
                        database_file_path,
                        &handle.manifest.session_id,
                    );
                    let elapsed_ms = checkpoint_started.elapsed().as_millis();
                    log_runtime_event(
                        app_handle,
                        "INFO",
                        "bhavcopy-deferred-checkpoint-complete",
                        Some(&format!(
                            "sessionId={} files={} rows={} workers={} elapsedMs={} verificationUs={} syncUs={} publicationUs={} syncP50Us={} syncP95Us={} syncMaxUs={}",
                            handle.manifest.session_id,
                            checkpoint.files,
                            handle.manifest.journal_row_count,
                            checkpoint.workers,
                            elapsed_ms,
                            checkpoint.verification_us,
                            checkpoint.sync_us,
                            checkpoint.publication_us,
                            checkpoint.sync_p50_us,
                            checkpoint.sync_p95_us,
                            checkpoint.sync_max_us
                        )),
                    );
                    emit_progress(
                        app_handle,
                        0,
                        format!(
                            "Checkpointed prior buffered Bhavcopy session {} ({} APPEND_NEWEST files; {} ms; verify/sync/publish {} / {} / {} us; sync p50/p95/max {} / {} / {} us; workers {})",
                            handle.manifest.session_id,
                            checkpoint.files,
                            elapsed_ms,
                            checkpoint.verification_us,
                            checkpoint.sync_us,
                            checkpoint.publication_us,
                            checkpoint.sync_p50_us,
                            checkpoint.sync_p95_us,
                            checkpoint.sync_max_us,
                            checkpoint.workers
                        ),
                    );
                    remove_checkpointed_session(&handle)?;
                    continue;
                }
                Err(checkpoint_error) => {
                    log_runtime_event(
                        app_handle,
                        "WARN",
                        "bhavcopy-deferred-checkpoint-replay",
                        Some(&format!(
                            "sessionId={} reason={}",
                            handle.manifest.session_id, checkpoint_error
                        )),
                    );
                    emit_progress(
                        app_handle,
                        0,
                        format!(
                            "Buffered Bhavcopy checkpoint verification failed for {}; replaying durable recovery journal",
                            handle.manifest.session_id
                        ),
                    );
                }
            }
        }

        if can_resume_buffered_checkpoint(&session.manifest.state) && !has_buffered_append_baselines
        {
            update_session_state(&mut handle, RecoverySessionState::Checkpointing, None)?;
            match publish_recovery_binary_state(database_folder, &session.manifest.binary_baselines)
            {
                Ok(published_rows) => {
                    update_session_state(&mut handle, RecoverySessionState::Checkpointed, None)?;
                    activate_coverage_after_checkpoint(
                        app_handle,
                        database_file_path,
                        &handle.manifest.session_id,
                    );
                    log_runtime_event(
                        app_handle,
                        "INFO",
                        "bhavcopy-state-publication-resume-complete",
                        Some(&format!(
                            "sessionId={} publishedRows={}",
                            handle.manifest.session_id, published_rows
                        )),
                    );
                    remove_checkpointed_session(&handle)?;
                    continue;
                }
                Err(error) => {
                    log_runtime_event(
                        app_handle,
                        "WARN",
                        "bhavcopy-state-publication-resume-deferred",
                        Some(&format!(
                            "sessionId={} reason={}",
                            handle.manifest.session_id, error
                        )),
                    );
                    // Keep CHECKPOINTING persisted. The canonical writes were
                    // already durable; the next foreground operation can retry
                    // only the derived state publication without replaying data.
                    return Err(error);
                }
            }
        }

        update_session_state(&mut handle, RecoverySessionState::Applying, None)?;
        let mut parsed_files = parsed_files_from_recovery_session(&session)?;
        let recovery_result = (|| -> AppResult<()> {
            super::security_admission::require_replay_safe(database_file_path, &parsed_files)?;
            restore_buffered_binary_baselines(
                database_folder,
                &session.manifest.binary_baselines,
                &session.rows,
            )?;
            let outcomes =
                super::index_fallback::guard_additive(database_file_path, &mut parsed_files)?;
            if outcomes.values().any(|o| o.conflicts > 0 || o.invalid > 0) {
                return Err("NSE index recovery conflict: existing quotations preserved; operator review required.".into());
            }
            let (parsed_results, timing) = insert_parsed_bhavcopy_files_with_durability(
                database_file_path,
                &parsed_files,
                BinaryWriteDurability::Immediate,
            )?;
            if timing.binary_errors > 0 {
                return Err(format!(
                    "Recovery session {} reported {} binary symbol errors.",
                    handle.manifest.session_id, timing.binary_errors
                ));
            }

            if session.manifest.mode != NORMALIZED_FEED_MODE {
                let connection = open_database_connection(database_file_path)?;
                for (parsed, parsed_result) in parsed_files.iter().zip(parsed_results) {
                    let journal_row_count = session
                        .manifest
                        .jobs
                        .iter()
                        .find(|job| {
                            job.exchange == parsed.exchange && job.trade_date == parsed.trade_date
                        })
                        .map(|job| job.row_count)
                        .unwrap_or(parsed.rows.len());
                    let log_result = DownloadResult {
                        outcome: DownloadOutcome::Imported,
                        diagnostic: false,
                        follow_up_warning: None,
                        success: true,
                        trade_date: parsed.trade_date.clone(),
                        exchange: parsed.exchange.clone(),
                        rows_inserted: journal_row_count,
                        max_volume: parsed_result.max_volume,
                        message: format!(
                            "Recovered Bhavcopy session {}; canonical rows {}",
                            handle.manifest.session_id,
                            parsed.rows.len()
                        ),
                    };
                    upsert_download_log_entry(&connection, &log_result)?;
                }
            }

            // Immediate recovery writes are already durable. Publish their exact
            // canonical state before the recovery session can become CHECKPOINTED.
            publish_recovery_binary_state(database_folder, &session.manifest.binary_baselines)?;
            Ok(())
        })();

        match recovery_result {
            Ok(()) => {
                update_session_state(&mut handle, RecoverySessionState::Applied, None)?;
                update_session_state(&mut handle, RecoverySessionState::Checkpointing, None)?;
                update_session_state(&mut handle, RecoverySessionState::Checkpointed, None)?;
                activate_coverage_after_checkpoint(
                    app_handle,
                    database_file_path,
                    &handle.manifest.session_id,
                );
                log_runtime_event(
                    app_handle,
                    "INFO",
                    "bhavcopy-recovery-complete",
                    Some(&format!(
                        "sessionId={} rows={}",
                        handle.manifest.session_id, handle.manifest.journal_row_count
                    )),
                );
                emit_progress(
                    app_handle,
                    0,
                    format!(
                        "Recovered Bhavcopy session {} ({} rows)",
                        handle.manifest.session_id, handle.manifest.journal_row_count
                    ),
                );
                remove_checkpointed_session(&handle)?;
            }
            Err(error) => {
                let _ = update_session_state(
                    &mut handle,
                    RecoverySessionState::RecoveryError,
                    Some(error.clone()),
                );
                return Err(error);
            }
        }
    }

    Ok(())
}

pub(super) fn import_staged_csv_downloads(
    app_handle: &AppHandle,
    database_file_path: &Path,
    staged_downloads: Vec<StagedDownload>,
    config: &BatchDownloadConfig,
    write_lock: &Mutex<()>,
    stop: &super::BatchStop,
) -> AppResult<(Vec<DownloadResult>, bool)> {
    let parse_started = Instant::now();
    let mut parsed_files = Vec::<ParsedBhavcopyFile>::new();
    let mut results = Vec::<DownloadResult>::new();
    let mut parsed_rows = 0_usize;
    let mut sources = BTreeMap::<(String, String), super::coverage::SourceEvidence>::new();

    for staged in staged_downloads {
        if stop.is_requested() {
            break;
        }
        let StagedDownloadContent::Csv(csv_content) = staged.content;
        match parse_download_csv(&csv_content, &staged.task.exchange, &staged.task.trade_date) {
            Ok((parsed, rejected)) => {
                let job = (staged.task.exchange.clone(), staged.task.trade_date.clone());
                sources.entry(job.clone()).or_default().note(
                    &csv_content,
                    !staged.task.candidates.is_empty(),
                    &rejected,
                );
                if !rejected.is_empty() {
                    let evidence=serde_json::to_vec_pretty(&serde_json::json!({"schema":"bhavcopy-index-quarantine-v1","exchange":job.0,"date":job.1,"decodedArchiveSha256":super::coverage::digest(csv_content.as_bytes()),"rows":rejected})).map_err(|e|e.to_string())?;
                    super::index_fallback::save_evidence(
                        database_file_path,
                        "quarantine",
                        &evidence,
                    )?;
                }
                if let Some(debug) = parsed.debug.as_ref() {
                    sources.entry(job).or_default().held += 1;
                    results.push(DownloadResult {
                        outcome: DownloadOutcome::ImportError,
                        diagnostic: false,
                        follow_up_warning: None,
                        success: false,
                        trade_date: staged.task.trade_date,
                        exchange: staged.task.exchange,
                        rows_inserted: 0,
                        max_volume: 0,
                        message: debug.clone(),
                    });
                } else {
                    parsed_rows += parsed.rows.len();
                    parsed_files.push(parsed);
                }
            }
            Err(error) => {
                sources
                    .entry((staged.task.exchange.clone(), staged.task.trade_date.clone()))
                    .or_default()
                    .held += 1;
                results.push(
                    failed_download_result(&staged.task.exchange, &staged.task.trade_date, error)
                        .with_outcome(DownloadOutcome::ImportError),
                );
            }
        }
    }

    let parse_ms = parse_started.elapsed().as_millis();
    if stop.is_requested() {
        return Ok((results, false));
    }

    // Admission and baseline capture must see the same store the workers mutate.
    let _canonical = if parsed_files.is_empty() {
        None
    } else {
        Some(CanonicalAccess::lock_bhavcopy_apply(database_file_path)?)
    };
    let security_admission = super::security_admission::admit(database_file_path, &parsed_files)?;
    let mut security_reports = HashMap::<_, super::security_admission::AdmissionReport>::new();
    for (file, report) in parsed_files.iter().zip(&security_admission.reports) {
        let combined = security_reports
            .entry((file.exchange.clone(), file.trade_date.clone()))
            .or_default();
        combined.separated += report.separated;
        combined.market_rows += report.market_rows;
        combined.conflicted += report.conflicted;
        combined.duplicates += report.duplicates;
        combined.invalid += report.invalid;
        if report.evidence.is_some() {
            combined.evidence = report.evidence.clone();
        }
    }
    parsed_files = super::security_admission::filter_files(&parsed_files, &security_admission);
    // Capture canonical source members before removing exact existing bars.
    let mut receipts =
        super::coverage::prepare_receipts(database_file_path, &parsed_files, &sources)?;
    for (job, report) in &security_reports {
        if let Some(receipt) = receipts.get_mut(job) {
            receipt.hold(report.conflicted, &[]);
        }
    }
    let gap_outcomes = if config.force_redownload {
        BTreeMap::new()
    } else {
        super::coverage::guard_missing_only(database_file_path, &mut parsed_files)?
    };
    for (job, outcome) in &gap_outcomes {
        if let Some(receipt) = receipts.get_mut(job) {
            receipt.hold(outcome.held, &outcome.details);
        }
    }
    let index_outcomes =
        super::index_fallback::guard_additive(database_file_path, &mut parsed_files)?;
    for (date, outcome) in &index_outcomes {
        if let Some(receipt) = receipts.get_mut(&("NSE_INDEX".to_string(), date.clone())) {
            receipt.hold(outcome.conflicts + outcome.invalid, &outcome.details);
        }
    }
    if !index_outcomes.is_empty() {
        let evidence = serde_json::to_vec_pretty(&serde_json::json!({
            "createdAt": chrono::Utc::now().to_rfc3339(),
            "status": "PRE_WRITE_ADDITIVE_CHECK", "outcomes": index_outcomes,
        }))
        .map_err(|e| e.to_string())?;
        super::index_fallback::save_evidence(database_file_path, "additive-check", &evidence)?;
        // Consolidate archive and fallback rows for the same date into one job.
        let mut combined = Vec::<ParsedBhavcopyFile>::new();
        for parsed in parsed_files {
            if parsed.exchange == "NSE_INDEX" {
                if let Some(existing) = combined
                    .iter_mut()
                    .find(|f| f.exchange == parsed.exchange && f.trade_date == parsed.trade_date)
                {
                    existing.max_volume = existing.max_volume.max(parsed.max_volume);
                    existing.rows.extend(parsed.rows);
                    continue;
                }
            }
            combined.push(parsed);
        }
        parsed_files = combined;
    }
    if stop.is_requested() {
        return Ok((results, false));
    }
    let prior_result_count = results.len();
    parsed_files.retain(|file| {
        if !file.rows.is_empty() {
            return true;
        }
        let job = (file.exchange.clone(), file.trade_date.clone());
        let mut message = "No new admitted quotations; existing records preserved".to_string();
        if let Some(report) = security_reports.get(&job) {
            message = report.describe_result(message);
        }
        if let Some(outcome) = gap_outcomes.get(&job) {
            message.push_str(&format!(
                "; {} exact/duplicate existing, {} held",
                outcome.exact, outcome.held
            ));
        }
        if let Some(outcome) = index_outcomes
            .get(&file.trade_date)
            .filter(|_| file.exchange == "NSE_INDEX")
        {
            message.push_str(&format!(
                "; NSE index identical {}, conflicting {}, invalid {}",
                outcome.identical, outcome.conflicts, outcome.invalid
            ));
        }
        // Final status is computed from the checked source receipt after all writes.
        results.push(DownloadResult {
            outcome: DownloadOutcome::PartialCoverage,
            diagnostic: false,
            follow_up_warning: None,
            success: false,
            trade_date: file.trade_date.clone(),
            exchange: file.exchange.clone(),
            rows_inserted: 0,
            max_volume: 0,
            message,
        });
        false
    });

    // After journal preparation begins, finish the entire symbol-batched
    // import and its recovery transitions before observing another stop.
    // True only when admission and additive filtering leave no files to pass
    // into journal preparation / the quotation writer. Zero inserted rows alone
    // cannot prove this: an existing quotation might have been replaced.
    if stop.is_requested() {
        results.truncate(prior_result_count);
        return Ok((results, false));
    }
    let no_quotation_write_path = parsed_files.is_empty();
    if !parsed_files.is_empty() && !stop.is_requested() {
        // The final admission pass was previously performed inside the writer.
        // Run it before preparing the journal, then reuse its exact masks for
        // the write so a later re-admission cannot change the journal row set.
        let write_admission = super::security_admission::admit(database_file_path, &parsed_files)?;
        let journal_files =
            super::security_admission::filter_files(&parsed_files, &write_admission);
        let (mut recovery_session, state_shadow_stats, baseline_fast_path_stats) =
            prepare_bhavcopy_recovery_session(database_file_path, config, &journal_files)?;
        emit_progress(
            app_handle,
            71,
            format!(
                "Bhavcopy recovery journal prepared: session {} / {} rows",
                recovery_session.manifest.session_id, recovery_session.manifest.journal_row_count
            ),
        );
        log_runtime_event(
            app_handle,
            "INFO",
            "bhavcopy-recovery-prepared",
            Some(&format!(
                "sessionId={} rows={} sha256={}",
                recovery_session.manifest.session_id,
                recovery_session.manifest.journal_row_count,
                recovery_session.manifest.journal_sha256
            )),
        );
        let fast_path_summary = baseline_fast_path_stats.summary();
        emit_progress(
            app_handle,
            71,
            format!("Bhavcopy EOD baseline fast path: {fast_path_summary}"),
        );
        log_runtime_event(
            app_handle,
            if baseline_fast_path_stats.state_mismatch > 0
                || baseline_fast_path_stats.metadata_mismatch > 0
            {
                "WARN"
            } else {
                "INFO"
            },
            "bhavcopy-eod-baseline-fast-path",
            Some(&format!(
                "{}; fallbackSamples=[{}]; indexError={}",
                fast_path_summary,
                baseline_fast_path_stats.fallback_samples.join(" | "),
                baseline_fast_path_stats
                    .index_error
                    .as_deref()
                    .unwrap_or("none")
            )),
        );

        if baseline_fast_path_stats.fallback > 0 || state_shadow_stats.mismatched > 0 {
            let shadow_summary = state_shadow_stats.summary();
            log_runtime_event(
                app_handle,
                if state_shadow_stats.mismatched > 0 {
                    "WARN"
                } else {
                    "INFO"
                },
                "bhavcopy-eod-state-shadow-fallback",
                Some(&format!(
                    "{}; mismatchSamples=[{}]; indexError={}",
                    shadow_summary,
                    state_shadow_stats.mismatch_samples.join(" | "),
                    state_shadow_stats.index_error.as_deref().unwrap_or("none")
                )),
            );
        }
        update_session_state(&mut recovery_session, RecoverySessionState::Applying, None)?;

        let mut deferred_append_syncs = 0_usize;
        let protected_import = (|| -> AppResult<()> {
            let _write_guard = lock_bhavcopy_write(write_lock)?;
            let (parsed_results, insert_timing) = insert_admitted_bhavcopy_files(
                database_file_path,
                &parsed_files,
                BinaryWriteDurability::RecoveryJournalBuffered,
                Some(&recovery_session.manifest.binary_baselines),
                write_admission,
            )?;
            deferred_append_syncs = insert_timing.binary_diagnostics.deferred_sync_calls;
            if insert_timing.binary_errors > 0 {
                return Err(format!(
                    "Bhavcopy binary import reported {} symbol write errors; recovery journal retained.",
                    insert_timing.binary_errors
                ));
            }
            let staged_timing_message = format!(
            "parse {} jobs / {} rows in {} ms; metadata upsert {} ms; commit {} ms; binary filter {} ms; binary write {} ms; symbols {}",
            insert_timing.parsed_jobs,
            insert_timing.parsed_rows,
            parse_ms,
            insert_timing.metadata_upsert_ms,
            insert_timing.transaction_commit_ms,
            insert_timing.binary_filter_ms,
            insert_timing.binary_write_ms,
            insert_timing.binary_symbols
        );
            emit_progress(
                app_handle,
                75,
                format!("Bhavcopy staged CSV timings: {staged_timing_message}"),
            );
            if insert_timing.duplicate_symbol_date_rows > 0 {
                let duplicate_message = format!(
                    "duplicate symbol/date rows {}; samples [{}]",
                    insert_timing.duplicate_symbol_date_rows,
                    insert_timing.duplicate_symbol_date_samples.join(", ")
                );
                emit_progress(
                    app_handle,
                    75,
                    format!("Bhavcopy row parity audit: {duplicate_message}"),
                );
                log_runtime_event(
                    app_handle,
                    "INFO",
                    "bhavcopy-row-parity-audit",
                    Some(&duplicate_message),
                );
            }
            log_runtime_event(
                app_handle,
                "INFO",
                "bhavcopy-stage-timing",
                Some(&staged_timing_message),
            );

            let binary_stats_message = format!(
            "workers {}; inserted dates {}; changed dates {}; unchanged dates {}; inserted symbols {}; changed symbols {}; unchanged symbols {}; errors {}",
            insert_timing.binary_workers,
            insert_timing.binary_inserted_dates,
            insert_timing.binary_changed_dates,
            insert_timing.binary_unchanged_dates,
            insert_timing.binary_inserted_symbols,
            insert_timing.binary_changed_symbols,
            insert_timing.binary_unchanged_symbols,
            insert_timing.binary_errors
        );
            emit_progress(
                app_handle,
                76,
                format!("Bhavcopy binary write stats: {binary_stats_message}"),
            );
            log_runtime_event(
                app_handle,
                "INFO",
                "bhavcopy-binary-write-stats",
                Some(&binary_stats_message),
            );

            let diagnostics = &insert_timing.binary_diagnostics;
            let binary_paths_message = format!(
            "new file {}; append newest {}; rewrite tail {}; update existing {}; insert historical {}; no-op {}",
            diagnostics.new_files,
            diagnostics.append_newest,
            diagnostics.rewrite_tail,
            diagnostics.update_existing,
            diagnostics.insert_historical,
            diagnostics.no_op
        );
            emit_progress(
                app_handle,
                77,
                format!("Bhavcopy binary write paths: {binary_paths_message}"),
            );
            log_runtime_event(
                app_handle,
                "INFO",
                "bhavcopy-binary-write-paths",
                Some(&binary_paths_message),
            );

            let append_hint_stats = &insert_timing.append_newest_fast_hint_stats;
            let append_fast_fallback =
                append_hint_stats.fallback + diagnostics.append_newest_fast_fallback;
            let append_fast_message = format!(
                "index available={}; bootstrap complete={}; healthy={}; generation={}; indexed rows={}; candidates={}; hinted={}; trusted={}; fast={}; fallback={}; missing rows={}; state mismatch={}; index untrusted={}; metadata changed={}; not newest={}; header classification reads={}; last-date classification reads={}",
                append_hint_stats.index_available,
                append_hint_stats.bootstrap_complete,
                append_hint_stats.index_healthy,
                append_hint_stats.index_generation,
                append_hint_stats.indexed_rows,
                append_hint_stats.candidates,
                append_hint_stats.hinted,
                diagnostics.append_newest_fast_trusted,
                diagnostics.append_newest_fast_fast,
                append_fast_fallback,
                append_hint_stats.missing_rows,
                append_hint_stats.state_mismatch + diagnostics.append_newest_fast_state_mismatch,
                append_hint_stats.index_untrusted,
                diagnostics.append_newest_fast_metadata_changed,
                diagnostics.append_newest_fast_not_newest,
                diagnostics.header_classification_reads,
                diagnostics.last_date_classification_reads
            );
            emit_progress(
                app_handle,
                77,
                format!("Bhavcopy APPEND_NEWEST fast classification: {append_fast_message}"),
            );
            log_runtime_event(
                app_handle,
                if append_fast_fallback > 0 {
                    "WARN"
                } else {
                    "INFO"
                },
                "bhavcopy-append-newest-fast-classification",
                Some(&format!(
                    "{}; fallbackSamples=[{}]; indexError={}",
                    append_fast_message,
                    append_hint_stats.fallback_samples.join(" | "),
                    append_hint_stats.index_error.as_deref().unwrap_or("none")
                )),
            );

            let binary_detail_message = format!(
            "exists {} ms; open {} ms; header read {} ms; last-date read {} ms; sort {} ms; lookup {} ms; tail read {} ms; new-file write {} ms; seek {} ms; data write {} ms; byte shift {} ms; set-len {} ms; header write {} ms; flush {} ms / {} calls; sync_data {} ms / {} calls; deferred APPEND_NEWEST sync {} calls; parallel-summed symbol elapsed {} ms; p50 symbol {} ms; p95 symbol {} ms; max symbol {} ms",
            format_us_as_ms(diagnostics.exists_us),
            format_us_as_ms(diagnostics.open_us),
            format_us_as_ms(diagnostics.header_read_us),
            format_us_as_ms(diagnostics.last_date_read_us),
            format_us_as_ms(diagnostics.sort_us),
            format_us_as_ms(diagnostics.lookup_us),
            format_us_as_ms(diagnostics.tail_read_us),
            format_us_as_ms(diagnostics.new_file_write_us),
            format_us_as_ms(diagnostics.seek_us),
            format_us_as_ms(diagnostics.data_write_us),
            format_us_as_ms(diagnostics.byte_shift_us),
            format_us_as_ms(diagnostics.set_len_us),
            format_us_as_ms(diagnostics.header_write_us),
            format_us_as_ms(diagnostics.flush_us),
            diagnostics.flush_calls,
            format_us_as_ms(diagnostics.sync_data_us),
            diagnostics.sync_data_calls,
            diagnostics.deferred_sync_calls,
            format_us_as_ms(diagnostics.measured_total_us),
            format_us_as_ms(diagnostics.p50_symbol_us),
            format_us_as_ms(diagnostics.p95_symbol_us),
            format_us_as_ms(diagnostics.max_symbol_us)
        );
            emit_progress(
                app_handle,
                78,
                format!("Bhavcopy binary write detail: {binary_detail_message}"),
            );
            log_runtime_event(
                app_handle,
                "INFO",
                "bhavcopy-binary-write-detail",
                Some(&binary_detail_message),
            );

            let connection = open_database_connection(database_file_path)?;
            let log_write_started = Instant::now();
            for (parsed, parsed_result) in journal_files.iter().zip(parsed_results) {
                let records_written = parsed_result.rows_inserted + parsed_result.rows_replaced;
                let mut message = if records_written == 0 && !parsed.rows.is_empty() {
                    format!(
                        "Already present; 0 new rows ({} parsed rows)",
                        parsed.rows.len()
                    )
                } else if parsed_result.rows_inserted == 0 {
                    format!(
                        "Replaced {} existing records (repair re-import)",
                        parsed_result.rows_replaced
                    )
                } else if parsed_result.rows_replaced == 0 {
                    format!(
                        "Imported symbol-batched staged {} records",
                        parsed_result.rows_inserted
                    )
                } else {
                    format!(
                        "Imported {} new / {} replaced records",
                        parsed_result.rows_inserted, parsed_result.rows_replaced
                    )
                };
                let security_report =
                    security_reports.get(&(parsed.exchange.clone(), parsed.trade_date.clone()));
                let mut success = security_report.is_none_or(|report| report.conflicted == 0);
                if let Some(report) = security_report {
                    message = report.describe_result(message);
                }
                if let Some(outcome) =
                    gap_outcomes.get(&(parsed.exchange.clone(), parsed.trade_date.clone()))
                {
                    message.push_str(&format!(
                        "; {} exact/duplicate existing, {} held",
                        outcome.exact, outcome.held
                    ));
                }
                if let Some(outcome) = index_outcomes
                    .get(&parsed.trade_date)
                    .filter(|_| parsed.exchange == "NSE_INDEX")
                {
                    success = outcome.conflicts == 0 && outcome.invalid == 0;
                    message = format!("NSE index subset: inserted {}, identical existing {}, conflicting existing {}, invalid {}; other indices/dates may remain unresolved. {}",
                        parsed_result.rows_inserted, outcome.identical, outcome.conflicts, outcome.invalid, outcome.details.join("; "));
                }
                let result = DownloadResult {
                    outcome: if !success || parsed.exchange == "NSE_INDEX" {
                        DownloadOutcome::PartialCoverage
                    } else {
                        DownloadOutcome::Imported
                    },
                    diagnostic: false,
                    follow_up_warning: None,
                    success,
                    trade_date: parsed.trade_date.clone(),
                    exchange: parsed.exchange.clone(),
                    rows_inserted: records_written,
                    max_volume: parsed_result.max_volume,
                    message,
                };
                results.push(result);
            }
            let log_entries_written = finalize_coverage_receipts(
                app_handle,
                database_file_path,
                &connection,
                &mut receipts,
                Some(&recovery_session.manifest.session_id),
                &mut results,
            )?;
            let download_log_write_ms = log_write_started.elapsed().as_millis();
            emit_progress(
                app_handle,
                79,
                format!(
                    "Bhavcopy staged CSV log writes: {} entries in {} ms",
                    log_entries_written, download_log_write_ms
                ),
            );
            Ok(())
        })();

        match protected_import {
            Ok(()) => {
                update_session_state(&mut recovery_session, RecoverySessionState::Applied, None)?;
                if deferred_append_syncs > 0 {
                    log_runtime_event(
                        app_handle,
                        "INFO",
                        "bhavcopy-deferred-checkpoint-retained",
                        Some(&format!(
                            "sessionId={} rows={} deferredAppendSyncs={}",
                            recovery_session.manifest.session_id,
                            recovery_session.manifest.journal_row_count,
                            deferred_append_syncs
                        )),
                    );
                    emit_progress(
                        app_handle,
                        80,
                        format!(
                            "Bhavcopy import applied; durable recovery journal retained for {} deferred APPEND_NEWEST file checkpoint(s)",
                            deferred_append_syncs
                        ),
                    );
                } else {
                    update_session_state(
                        &mut recovery_session,
                        RecoverySessionState::Checkpointing,
                        None,
                    )?;
                    let database_folder = database_file_path
                        .parent()
                        .ok_or_else(|| "Active database file has no parent folder.".to_string())?;
                    // All writes in a no-deferred session crossed their immediate
                    // durability barrier during apply. Publish the affected state
                    // before CHECKPOINTED so a publication failure retains the
                    // durable recovery journal for a safe retry.
                    publish_recovery_binary_state(
                        database_folder,
                        &recovery_session.manifest.binary_baselines,
                    )?;
                    update_session_state(
                        &mut recovery_session,
                        RecoverySessionState::Checkpointed,
                        None,
                    )?;
                    activate_coverage_after_checkpoint(
                        app_handle,
                        database_file_path,
                        &recovery_session.manifest.session_id,
                    );
                    log_runtime_event(
                        app_handle,
                        "INFO",
                        "bhavcopy-recovery-checkpointed",
                        Some(&format!(
                            "sessionId={} rows={}",
                            recovery_session.manifest.session_id,
                            recovery_session.manifest.journal_row_count
                        )),
                    );
                    remove_checkpointed_session(&recovery_session)?;
                    emit_progress(
                        app_handle,
                        80,
                        "Bhavcopy immediate checkpoint complete".to_string(),
                    );
                }
            }
            Err(error) => {
                let _ = update_session_state(
                    &mut recovery_session,
                    RecoverySessionState::Failed,
                    Some(error.clone()),
                );
                return Err(error);
            }
        }
    } else if !results.is_empty() && !stop.is_requested() {
        let _write_guard = lock_bhavcopy_write(write_lock)?;
        let connection = open_database_connection(database_file_path)?;
        let log_write_started = Instant::now();
        let log_entries_written = finalize_coverage_receipts(
            app_handle,
            database_file_path,
            &connection,
            &mut receipts,
            None,
            &mut results,
        )?;
        let download_log_write_ms = log_write_started.elapsed().as_millis();
        emit_progress(
            app_handle,
            79,
            format!(
                "Bhavcopy staged CSV parse: 0 imported jobs, {} parsed rows in {} ms; log writes {} entries in {} ms",
                parsed_rows,
                parse_ms,
                log_entries_written,
                download_log_write_ms
            ),
        );
    }
    if !index_outcomes.is_empty() {
        let evidence = serde_json::to_vec_pretty(&serde_json::json!({
            "createdAt": chrono::Utc::now().to_rfc3339(), "status": "IMPORT_COMPLETED",
            "results": results.iter().filter(|r| r.exchange == "NSE_INDEX").collect::<Vec<_>>(),
        }))
        .map_err(|e| e.to_string())?;
        super::index_fallback::save_evidence(database_file_path, "import-result", &evidence)?;
    }

    Ok((results, no_quotation_write_path))
}

fn finalize_coverage_receipts(
    app: &AppHandle,
    database: &Path,
    connection: &Connection,
    receipts: &mut BTreeMap<(String, String), super::coverage::Receipt>,
    session: Option<&str>,
    results: &mut [DownloadResult],
) -> AppResult<usize> {
    let verify_started = Instant::now();
    if let Some(root) = database.parent() {
        super::coverage::check_receipts(connection, root, receipts);
    }
    let verification_ms = verify_started.elapsed().as_millis();
    let save_started = Instant::now();
    let save_error = super::coverage::save_receipts(connection, receipts, session).err();
    let receipt_save_ms = save_started.elapsed().as_millis();
    if let Some(error) = save_error.as_ref() {
        log_runtime_event(
            app,
            "WARN",
            "bhavcopy-coverage-receipt-warning",
            Some(error),
        );
        emit_progress(app,79,format!("Coverage receipt could not be saved; prices retained, future verification required: {error}"));
    }
    let log_started = Instant::now();
    let mut count = 0;
    for result in results {
        if result.diagnostic {
            continue;
        }
        let key = (result.exchange.clone(), result.trade_date.clone());
        if let Some(receipt) = receipts.get(&key).filter(|_| {
            !matches!(
                result.outcome,
                DownloadOutcome::ImportError
                    | DownloadOutcome::SourceError
                    | DownloadOutcome::SourceRejected
                    | DownloadOutcome::Cancelled
            )
        }) {
            result
                .message
                .push_str(&format!("; {}", receipt.describe()));
            if receipt.is_complete_scope() {
                result.outcome = if result.rows_inserted > 0 {
                    DownloadOutcome::Imported
                } else {
                    DownloadOutcome::AlreadyPresent
                };
                result.success = true;
            } else {
                result.outcome = DownloadOutcome::PartialCoverage;
                result.success = false;
            }
            if let Some(error) = save_error.as_ref() {
                super::append_follow_up_warning(
                    result,
                    format!("Coverage receipt not saved: {error}"),
                );
            }
            let log_result = DownloadResult {
                rows_inserted: receipt.count(),
                max_volume: receipt.max_volume(),
                ..result.clone()
            };
            if should_write_download_log(&log_result) {
                upsert_batch_download_log_entry(connection, &log_result)?;
                count += 1;
            }
        } else if should_write_download_log(result) {
            upsert_batch_download_log_entry(connection, result)?;
            count += 1;
        }
    }
    emit_progress(app, 79, format!("Bhavcopy coverage timings: physical verification {verification_ms} ms; receipt save {receipt_save_ms} ms; outcome/log writes {} ms; receipts {}", log_started.elapsed().as_millis(), receipts.len()));
    Ok(count)
}

pub(crate) fn lock_bhavcopy_write(write_lock: &Mutex<()>) -> AppResult<MutexGuard<'_, ()>> {
    write_lock
        .lock()
        .map_err(|_| "Bhavcopy import writer lock was poisoned.".to_string())
}

/// Persist normalized feed rows under the caller's price-store and canonical writer leases.
/// A feed batch carries no archive coverage evidence and does not set download status.
pub(crate) fn ingest_normalized_bhavcopy_files(
    database: &Path,
    files: &mut [ParsedBhavcopyFile],
    replace_existing: bool,
) -> AppResult<Option<(String, usize, usize)>> {
    use crate::database::binary_eod::{open_validated, validate_identity};
    use crate::database::storage_paths::eod_write_path;

    let folder = database.parent().ok_or("Missing database folder")?;
    let mut validated = HashSet::new();
    for file in files.iter() {
        for row in &file.rows {
            if validated.insert((&file.exchange, &row.symbol)) {
                let path = eod_write_path(folder, &file.exchange, &row.symbol)?;
                if path.try_exists().map_err(|error| error.to_string())? {
                    validate_identity(&open_validated(&path)?, &row.symbol, &file.exchange)?;
                }
            }
        }
    }
    // NSE index aliases always retain their established additive policy.
    super::index_fallback::guard_additive(database, files)?;
    if !replace_existing {
        super::coverage::guard_missing_only(database, files)?;
    }
    let admission = super::security_admission::admit(database, files)?;
    if replace_existing {
        let connection = open_database_connection(database)?;
        let mut trades = connection
            .prepare("SELECT trades FROM eod_prices WHERE exchange = ? AND symbol = ? AND date = ?")
            .map_err(|error| error.to_string())?;
        // The normalized contract has no trade count. Carry forward any
        // existing Hybrid value through both the write and journal replay.
        for (file, mask) in files.iter_mut().zip(&admission.masks) {
            for (row, keep) in file.rows.iter_mut().zip(mask) {
                if *keep {
                    row.trades = trades
                        .query_row(params![file.exchange, row.symbol, row.trade_date], |row| {
                            row.get(0)
                        })
                        .optional()
                        .map_err(|error| error.to_string())?
                        .flatten();
                }
            }
        }
    }
    let journal = super::security_admission::filter_files(files, &admission)
        .into_iter()
        .filter(|file| !file.rows.is_empty())
        .collect::<Vec<_>>();
    if journal.is_empty() {
        return Ok(None);
    }

    let (mut recovery, _, _) =
        prepare_unconfigured_session(database, &journal, NORMALIZED_FEED_MODE)?;
    let loaded = load_pending_sessions(folder)?
        .into_iter()
        .find(|session| session.manifest.session_id == recovery.manifest.session_id)
        .ok_or("The prepared normalized feed recovery session could not be read.")?;
    update_session_state(&mut recovery, RecoverySessionState::Applying, None)?;
    let (_, timing) = insert_admitted_bhavcopy_files(
        database,
        files,
        BinaryWriteDurability::RecoveryJournalBuffered,
        Some(&recovery.manifest.binary_baselines),
        admission,
    )?;
    if timing.binary_errors > 0 {
        return Err(format!(
            "Binary store write failed for {} symbol file(s); recovery session {} was retained.",
            timing.binary_errors, recovery.manifest.session_id
        ));
    }

    update_session_state(&mut recovery, RecoverySessionState::Applied, None)?;
    update_session_state(&mut recovery, RecoverySessionState::Checkpointing, None)?;
    checkpoint_buffered_append_newest_files(
        folder,
        &recovery.manifest.binary_baselines,
        &loaded.rows,
    )?;
    update_session_state(&mut recovery, RecoverySessionState::Checkpointed, None)?;
    remove_checkpointed_session(&recovery)?;
    Ok(Some((
        recovery.manifest.session_id,
        timing.binary_inserted_dates,
        timing.binary_changed_dates,
    )))
}

pub(crate) fn parse_and_insert(
    database_file_path: &Path,
    csv_content: &str,
    exchange: &str,
    trade_date: &str,
    excluded_series: &[String],
) -> AppResult<ParseInsertResult> {
    let parsed = parse_bhavcopy_csv(csv_content, exchange, trade_date, excluded_series)?;
    if let Some(debug) = parsed.debug.clone() {
        return Ok(ParseInsertResult {
            admission: Default::default(),
            rows_inserted: 0,
            binary_errors: 0,
            rows_replaced: 0,
            max_volume: 0,
            debug: Some(debug),
        });
    }

    let database_folder = database_file_path
        .parent()
        .ok_or_else(|| "Active database file has no parent folder.".to_string())?;
    let _canonical = CanonicalAccess::lock_bhavcopy_apply(database_file_path)?;
    let parsed_files = [parsed];
    let admission = super::security_admission::admit(database_file_path, &parsed_files)?;
    let journal_files = super::security_admission::filter_files(&parsed_files, &admission);
    let recovery = if journal_files[0].rows.is_empty() {
        None
    } else {
        let (mut recovery, _, _) =
            prepare_unconfigured_session(database_file_path, &journal_files, "Single")?;
        update_session_state(&mut recovery, RecoverySessionState::Applying, None)?;
        Some(recovery)
    };
    let (mut results, timing) = insert_admitted_bhavcopy_files(
        database_file_path,
        &parsed_files,
        BinaryWriteDurability::Immediate,
        None,
        admission,
    )?;
    let mut result = results.remove(0);
    result.binary_errors = timing.binary_errors;
    if timing.binary_errors > 0 {
        // The metadata/price rows may be partially committed; never report this
        // as a success. Recovery evidence stays in the journal and the log.
        return Err(format!(
            "Binary store write failed for {} symbol file(s); the import is incomplete and must be retried after checking the binary journal",
            timing.binary_errors
        ));
    }
    if let Some(mut recovery) = recovery {
        update_session_state(&mut recovery, RecoverySessionState::Applied, None)?;
        update_session_state(&mut recovery, RecoverySessionState::Checkpointing, None)?;
        publish_recovery_binary_state(database_folder, &recovery.manifest.binary_baselines)?;
        update_session_state(&mut recovery, RecoverySessionState::Checkpointed, None)?;
        remove_checkpointed_session(&recovery)?;
    }
    Ok(result)
}

/// Normal single-date download is additive. The existing parse_and_insert
/// helper retains explicit repair semantics for its other accepted callers.
pub(super) fn parse_and_insert_normal_download(
    database: &Path,
    csv: &str,
    exchange: &str,
    date: &str,
    excluded_series: &[String],
) -> AppResult<(ParseInsertResult, String, bool)> {
    if exchange != "NSE" {
        return Err("Normal single-date import is NSE-only".into());
    }
    let parsed = parse_bhavcopy_csv(csv, exchange, date, excluded_series)?;
    if let Some(debug) = parsed.debug.clone() {
        return Ok((
            ParseInsertResult {
                admission: Default::default(),
                rows_inserted: 0,
                binary_errors: 0,
                rows_replaced: 0,
                max_volume: 0,
                debug: Some(debug),
            },
            "Source rejected".into(),
            false,
        ));
    }
    let root = database.parent().ok_or("Missing database folder")?;
    let _canonical = CanonicalAccess::lock_bhavcopy_apply(database)?;
    let files = [parsed];
    let admitted = super::security_admission::admit(database, &files)?;
    let report = admitted.reports[0].clone();
    let mut files = super::security_admission::filter_files(&files, &admitted);
    let key = (exchange.to_string(), date.to_string());
    let mut source = super::coverage::SourceEvidence::default();
    source.note(csv, true, &[]);
    let mut receipts = super::coverage::prepare_receipts(
        database,
        &files,
        &BTreeMap::from([(key.clone(), source)]),
    )?;
    receipts
        .get_mut(&key)
        .expect("single receipt")
        .hold(report.conflicted, &[]);
    let gaps = super::coverage::guard_missing_only(database, &mut files)?;
    if let Some(gap) = gaps.get(&key) {
        receipts
            .get_mut(&key)
            .expect("single receipt")
            .hold(gap.held, &gap.details);
    }
    let mut result = ParseInsertResult {
        admission: report.clone(),
        rows_inserted: 0,
        binary_errors: 0,
        rows_replaced: 0,
        max_volume: 0,
        debug: None,
    };
    let mut session = None;
    if !files[0].rows.is_empty() {
        let write_admission = super::security_admission::admit(database, &files)?;
        let journal = super::security_admission::filter_files(&files, &write_admission);
        let (mut recovery, _, _) = prepare_unconfigured_session(database, &journal, "Single")?;
        update_session_state(&mut recovery, RecoverySessionState::Applying, None)?;
        let (mut results, timing) = insert_admitted_bhavcopy_files(
            database,
            &files,
            BinaryWriteDurability::Immediate,
            None,
            write_admission,
        )?;
        if timing.binary_errors > 0 {
            return Err(format!(
                "Binary store write failed for {} symbols; recovery journal retained",
                timing.binary_errors
            ));
        }
        result = results.remove(0);
        result.admission = report;
        update_session_state(&mut recovery, RecoverySessionState::Applied, None)?;
        update_session_state(&mut recovery, RecoverySessionState::Checkpointing, None)?;
        publish_recovery_binary_state(root, &recovery.manifest.binary_baselines)?;
        update_session_state(&mut recovery, RecoverySessionState::Checkpointed, None)?;
        session = Some(recovery);
    }
    let connection = open_database_connection(database)?;
    super::coverage::check_receipts(&connection, root, &mut receipts);
    let saved = super::coverage::save_receipts(&connection, &receipts, None);
    let receipt = &receipts[&key];
    let complete = receipt.is_complete_scope();
    let mut message = receipt.describe();
    if let Err(error) = saved {
        message.push_str(&format!("; coverage receipt not saved: {error}"));
    }
    result.max_volume = receipt.max_volume();
    let log = DownloadResult {
        outcome: if complete {
            DownloadOutcome::Imported
        } else {
            DownloadOutcome::PartialCoverage
        },
        diagnostic: false,
        follow_up_warning: None,
        success: complete,
        trade_date: date.into(),
        exchange: exchange.into(),
        rows_inserted: receipt.count(),
        max_volume: result.max_volume,
        message: message.clone(),
    };
    if should_write_download_log(&log) {
        if let Err(error) = upsert_batch_download_log_entry(&connection, &log) {
            message.push_str(&format!("; download log not updated: {error}"));
        }
    }
    if let Some(recovery) = session {
        remove_checkpointed_session(&recovery)?;
    }
    Ok((result, message, complete))
}

#[cfg(test)]
pub(crate) fn insert_parsed_bhavcopy_files(
    database_file_path: &Path,
    parsed_files: &[ParsedBhavcopyFile],
) -> AppResult<(Vec<ParseInsertResult>, BhavcopyInsertTiming)> {
    insert_parsed_bhavcopy_files_with_durability(
        database_file_path,
        parsed_files,
        BinaryWriteDurability::Immediate,
    )
}

pub(crate) fn insert_parsed_bhavcopy_files_with_durability(
    database_file_path: &Path,
    parsed_files: &[ParsedBhavcopyFile],
    append_durability: BinaryWriteDurability,
) -> AppResult<(Vec<ParseInsertResult>, BhavcopyInsertTiming)> {
    insert_parsed_bhavcopy_files_with_durability_and_recovery_baselines(
        database_file_path,
        parsed_files,
        append_durability,
        None,
    )
}

pub(crate) fn insert_parsed_bhavcopy_files_with_durability_and_recovery_baselines(
    database_file_path: &Path,
    parsed_files: &[ParsedBhavcopyFile],
    append_durability: BinaryWriteDurability,
    recovery_baselines: Option<&[RecoveryBinaryBaseline]>,
) -> AppResult<(Vec<ParseInsertResult>, BhavcopyInsertTiming)> {
    let admission = super::security_admission::admit(database_file_path, parsed_files)?;
    insert_admitted_bhavcopy_files(
        database_file_path,
        parsed_files,
        append_durability,
        recovery_baselines,
        admission,
    )
}

fn insert_admitted_bhavcopy_files(
    database_file_path: &Path,
    parsed_files: &[ParsedBhavcopyFile],
    append_durability: BinaryWriteDurability,
    recovery_baselines: Option<&[RecoveryBinaryBaseline]>,
    admission: super::security_admission::Admission,
) -> AppResult<(Vec<ParseInsertResult>, BhavcopyInsertTiming)> {
    let (files, timing) = insert_bar_files(
        database_file_path,
        parsed_files,
        &admission.masks,
        append_durability,
        recovery_baselines,
    )?;
    let results = files
        .into_iter()
        .zip(admission.reports)
        .map(|(file, admission)| ParseInsertResult {
            admission,
            rows_inserted: file.rows_inserted,
            binary_errors: 0,
            rows_replaced: file.rows_replaced,
            max_volume: file.max_volume,
            debug: None,
        })
        .collect();
    Ok((results, timing))
}

#[cfg(test)]
pub(crate) fn open_prepared_fixture_connection(database_file_path: &Path) -> AppResult<Connection> {
    let connection = Connection::open(database_file_path).map_err(|error| error.to_string())?;
    crate::database::prepare_database_connection(&connection)?;
    #[cfg(not(feature = "plugin-india-bhavcopy"))]
    connection
        .execute_batch(include_str!(
            "../../../crates/eod-plugin-india-bhavcopy/src/coverage_schema.sql"
        ))
        .map_err(|error| error.to_string())?;
    Ok(connection)
}

pub(crate) fn storage_mode_has_imported_rows_for_date(
    connection: &Connection,
    trade_date: &str,
    exchange: &str,
) -> AppResult<bool> {
    match get_price_storage_mode(connection)? {
        PriceStorageMode::Binary => {
            binary_store_has_imported_rows_for_date(connection, trade_date, exchange)
        }
        PriceStorageMode::Hybrid => has_imported_rows_for_date(connection, trade_date, exchange),
    }
}

/// Binary-mode coverage question: does the binary store itself hold rows for
/// this exchange/date? Answered from the `eod_binary_state` sidecar index
/// (first/last bounds select candidates; actual records prove membership),
/// never from `download_log`, whose 2018-2024 gap must not
/// gate coverage. `download_log` stays authoritative only for notes/status.
/// Physical presence only, not complete coverage. Missing/unavailable storage
/// evidence is false, not a metadata-only success.
pub(crate) fn binary_store_has_imported_rows_for_date(
    connection: &Connection,
    trade_date: &str,
    exchange: &str,
) -> AppResult<bool> {
    let Some(database_folder) = connection_database_folder(connection)? else {
        return Ok(false);
    };
    match binary_index_covers_date(&database_folder, exchange, trade_date) {
        Ok(covered) => Ok(covered),
        Err(_) => Ok(false),
    }
}

const CALENDAR_PRESENCE_SQL: &str = "
              SELECT symbol
              FROM eod_binary_state
              WHERE exchange = ?
                AND record_count > 0
                AND first_date IS NOT NULL
                AND last_date IS NOT NULL
                AND first_date <= ?
                AND last_date >= ?
            ";

fn binary_index_covers_date(
    database_folder: &Path,
    exchange: &str,
    trade_date: &str,
) -> AppResult<bool> {
    let sidecar_path = database_folder.join("eod_binary_state.sqlite");
    if !sidecar_path.is_file() {
        return Err(format!(
            "EOD binary state sidecar not found: {}",
            sidecar_path.display()
        ));
    }
    let index = Connection::open_with_flags(&sidecar_path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|error| error.to_string())?;
    let date = date_to_u32(trade_date);
    let mut statement = index
        .prepare_cached(CALENDAR_PRESENCE_SQL)
        .map_err(|error| error.to_string())?;
    let symbols = statement
        .query_map(params![exchange, date, date], |row| row.get::<_, String>(0))
        .map_err(|error| error.to_string())?;
    for symbol in symbols {
        let symbol = symbol.map_err(|error| error.to_string())?;
        if symbol.contains(['/', '\\']) || symbol == "." || symbol == ".." {
            return Ok(false);
        }
        let path = database_folder
            .join("eod_data")
            .join(exchange)
            .join(format!("{symbol}.eod"));
        // A stale index or a missing/corrupt file cannot justify skipping a download.
        let Ok((binary, mut handle)) = BinaryEodFile::open_with_read_handle(&path) else {
            return Ok(false);
        };
        if binary.header.symbol != symbol || binary.header.exchange != exchange {
            return Ok(false);
        }
        match binary_file_contained_dates_from(
            &mut handle,
            binary.header.record_count as usize,
            &[date],
        ) {
            Ok(dates) if dates.contains(&date) => return Ok(true),
            Ok(_) => {}
            Err(_) => return Ok(false),
        }
    }
    Ok(false)
}

// Bounded planning-only memo of physical presence (NOT coverage receipts).
// Reuse the original per-date sidecar candidate order and exact binary search;
// a candidate error still terminates that date's probe as false. The cache
// never survives this calendar window and never authorizes skipping a receipt.
struct CalendarFilePresence {
    stamp: (u64, std::time::SystemTime),
    found: Vec<Option<bool>>,
}

fn calendar_file_stamp(path: &Path) -> std::io::Result<(u64, std::time::SystemTime)> {
    let metadata = fs::metadata(path)?;
    Ok((metadata.len(), metadata.modified()?))
}

// A single bounded, temporary read per candidate file. Preserve the old exact
// per-date search (including its handling of malformed ordering) by running it
// against a Cursor, not by substituting first/last bounds for physical proof.
const MAX_CALENDAR_BUFFER_BYTES: usize = 1024 * 1024;

fn read_calendar_buffer(handle: &mut fs::File, count: usize) -> Option<Vec<u8>> {
    let bytes = count.checked_mul(RECORD_SIZE)?.checked_add(HEADER_SIZE)?;
    if bytes > MAX_CALENDAR_BUFFER_BYTES {
        return None;
    }
    let mut buffer = vec![0_u8; bytes];
    handle.seek(SeekFrom::Start(0)).ok()?;
    handle.read_exact(&mut buffer).ok()?;
    Some(buffer)
}

fn calendar_presence_results<R: Read + Seek>(
    reader: &mut R,
    count: usize,
    dates: &[u32],
) -> Vec<Option<bool>> {
    dates
        .iter()
        .map(|&date| {
            binary_file_contained_dates_from(reader, count, &[date])
                .ok()
                .map(|v| v.contains(&date))
        })
        .collect()
}

fn calendar_file_presence_results(
    handle: &mut fs::File,
    count: usize,
    dates: &[u32],
    buffered: bool,
) -> Vec<Option<bool>> {
    if buffered {
        if let Some(buffer) = read_calendar_buffer(handle, count) {
            return calendar_presence_results(&mut std::io::Cursor::new(buffer), count, dates);
        }
    }
    // An oversized, short, or unreadable whole-file buffer is not an absence
    // claim. Fall back to the original independent per-date physical searches.
    calendar_presence_results(handle, count, dates)
}

fn calendar_file_presence(
    folder: &Path,
    exchange: &str,
    symbol: &str,
    dates: &[u32],
    position: usize,
    cache: &mut HashMap<String, CalendarFilePresence>,
    buffered: bool,
) -> Option<bool> {
    if symbol.contains(['/', '\\']) || symbol == "." || symbol == ".." {
        return None;
    }
    let path = folder
        .join("eod_data")
        .join(exchange)
        .join(format!("{symbol}.eod"));
    let stamp = calendar_file_stamp(&path).ok();
    if let Some(previous) = cache.get(symbol) {
        if stamp == Some(previous.stamp) {
            return previous.found[position];
        }
    }
    cache.remove(symbol);
    let (binary, mut handle) = BinaryEodFile::open_with_read_handle(&path).ok()?;
    if binary.header.symbol != symbol || binary.header.exchange != exchange {
        return None;
    }
    let count = binary.header.record_count as usize;
    let handle_stamp = handle
        .metadata()
        .ok()
        .and_then(|metadata| Some((metadata.len(), metadata.modified().ok()?)));
    if stamp.is_none() || stamp != handle_stamp {
        // Do not cache a file whose identity could not be bound to the handle.
        return binary_file_contained_dates_from(&mut handle, count, &[dates[position]])
            .ok()
            .map(|v| v.contains(&dates[position]));
    }
    let found = calendar_file_presence_results(&mut handle, count, dates, buffered);
    let result = found[position];
    if calendar_file_stamp(&path).ok() == stamp {
        cache.insert(
            symbol.to_string(),
            CalendarFilePresence {
                stamp: stamp?,
                found,
            },
        );
        return result;
    }
    // A changing file cannot authorize a cached answer. Retry the original
    // physical test for this one date on a fresh handle.
    let (binary, mut handle) = BinaryEodFile::open_with_read_handle(&path).ok()?;
    if binary.header.symbol != symbol || binary.header.exchange != exchange {
        return None;
    }
    binary_file_contained_dates_from(
        &mut handle,
        binary.header.record_count as usize,
        &[dates[position]],
    )
    .ok()
    .map(|v| v.contains(&dates[position]))
}

pub(super) fn calendar_contradiction_dates(
    connection: &Connection,
    exchange: &str,
    dates: &[String],
) -> AppResult<HashSet<String>> {
    let mut covered = HashSet::new();
    if dates.is_empty() {
        return Ok(covered);
    }
    if dates.len() == 1
        || dates.len() > 31
        || get_price_storage_mode(connection)? != PriceStorageMode::Binary
    {
        for date in dates {
            if storage_mode_has_imported_rows_for_date(connection, date, exchange)? {
                covered.insert(date.clone());
            }
        }
        return Ok(covered);
    }
    let Some(folder) = connection_database_folder(connection)? else {
        return Ok(covered);
    };
    let sidecar = folder.join("eod_binary_state.sqlite");
    let Ok(index) = Connection::open_with_flags(&sidecar, OpenFlags::SQLITE_OPEN_READ_ONLY) else {
        return Ok(covered);
    };
    covered = calendar_contradiction_dates_in_index(&folder, &index, exchange, dates, true);
    if get_price_storage_mode(connection)? != PriceStorageMode::Binary {
        return Err("Storage mode changed during calendar presence planning".into());
    }
    Ok(covered)
}

// The same candidate order, stamp guards, early termination and query are used
// for both strategies. The unbuffered strategy is retained for fallback and
// a controlled read-only A/B benchmark of the previous implementation.
fn calendar_contradiction_dates_in_index(
    folder: &Path,
    index: &Connection,
    exchange: &str,
    dates: &[String],
    buffered: bool,
) -> HashSet<String> {
    let mut covered = HashSet::new();
    let Ok(mut statement) = index.prepare_cached(CALENDAR_PRESENCE_SQL) else {
        return covered;
    };
    let numbers = dates
        .iter()
        .map(|date| date_to_u32(date))
        .collect::<Vec<_>>();
    let mut cache = HashMap::<String, CalendarFilePresence>::new();
    for (position, date) in dates.iter().enumerate() {
        let number = numbers[position];
        let Ok(symbols) = statement.query_map(params![exchange, number, number], |row| {
            row.get::<_, String>(0)
        }) else {
            continue;
        };
        for symbol in symbols {
            let Ok(symbol) = symbol else {
                break;
            };
            match calendar_file_presence(
                folder, exchange, &symbol, &numbers, position, &mut cache, buffered,
            ) {
                Some(true) => {
                    covered.insert(date.clone());
                    break;
                }
                Some(false) => {}
                None => break,
            }
        }
    }
    covered
}

pub(crate) fn storage_mode_get_latest_imported_trade_date(
    connection: &Connection,
    exchange: &str,
) -> AppResult<Option<String>> {
    match get_price_storage_mode(connection)? {
        PriceStorageMode::Binary => metadata_get_latest_imported_trade_date(connection, exchange),
        PriceStorageMode::Hybrid => get_latest_imported_trade_date(connection, exchange),
    }
}

pub(crate) fn storage_mode_load_imported_trade_dates(
    connection: &Connection,
    exchange: &str,
    start_date: &str,
    end_date: &str,
) -> AppResult<ImportedTradeDates> {
    let started = Instant::now();
    // Legacy success/row counts are diagnostics only. They cannot prove the
    // source's admitted member set, regardless of how many bars exist.
    let legacy = metadata_load_imported_trade_dates(connection, exchange, start_date, end_date)?;
    let metadata_ms = started.elapsed().as_millis();
    let mut verified = super::coverage::verified_dates(connection, exchange, start_date, end_date)?;
    verified.metadata_lookup_ms = metadata_ms;
    verified.stale_zero_volume_dates = legacy.stale_zero_volume_dates;
    verified.metadata_only_dates = verified
        .metadata_only_dates
        .max(legacy.dates.difference(&verified.dates).count());
    Ok(verified)
}

#[cfg(test)]
pub(crate) fn storage_mode_has_stale_zero_volume_rows_for_date(
    connection: &Connection,
    trade_date: &str,
    exchange: &str,
) -> AppResult<bool> {
    match get_price_storage_mode(connection)? {
        PriceStorageMode::Binary => {
            metadata_has_stale_zero_volume_rows_for_date(connection, trade_date, exchange)
        }
        PriceStorageMode::Hybrid => {
            has_stale_zero_volume_rows_for_date(connection, trade_date, exchange)
        }
    }
}

pub(crate) fn connection_database_folder(connection: &Connection) -> AppResult<Option<PathBuf>> {
    let database_path = connection
        .query_row(
            "SELECT file FROM pragma_database_list WHERE name = 'main'",
            [],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(|error| error.to_string())?;
    Ok(database_path.and_then(|path| {
        if path.is_empty() {
            None
        } else {
            PathBuf::from(path)
                .parent()
                .map(|parent| parent.to_path_buf())
        }
    }))
}

#[cfg(test)]
pub(crate) fn count_binary_files_containing_dates(
    binary_folder: &Path,
    mut target_dates: Vec<u32>,
) -> AppResult<(HashMap<u32, usize>, usize)> {
    target_dates.sort_unstable();
    target_dates.dedup();
    let mut counts = target_dates
        .iter()
        .copied()
        .map(|date| (date, 0_usize))
        .collect::<HashMap<_, _>>();
    if target_dates.is_empty() {
        return Ok((counts, 0));
    }

    let binary_paths = fs::read_dir(binary_folder)
        .map_err(|error| error.to_string())?
        .map(|entry| entry.map_err(|error| error.to_string()))
        .collect::<AppResult<Vec<_>>>()?
        .into_iter()
        .map(|entry| entry.path())
        .filter(|path| {
            path.extension()
                .and_then(|value| value.to_str())
                .is_some_and(|extension| extension.eq_ignore_ascii_case("eod"))
        })
        .collect::<Vec<_>>();

    let binary_files_scanned = binary_paths.len();
    if binary_paths.is_empty() {
        return Ok((counts, 0));
    }

    let worker_count = bhavcopy_prefilter_worker_count(binary_paths.len());
    let chunk_size = (binary_paths.len() + worker_count - 1) / worker_count;
    let target_dates = Arc::new(target_dates);
    let mut worker_handles = Vec::with_capacity(worker_count);

    for chunk in binary_paths.chunks(chunk_size) {
        let worker_paths = chunk.to_vec();
        let worker_target_dates = Arc::clone(&target_dates);
        worker_handles.push(thread::spawn(move || -> AppResult<HashMap<u32, usize>> {
            let mut worker_counts = worker_target_dates
                .iter()
                .copied()
                .map(|date| (date, 0_usize))
                .collect::<HashMap<_, _>>();

            for path in worker_paths {
                for date in binary_file_contained_dates(&path, worker_target_dates.as_slice())? {
                    if let Some(count) = worker_counts.get_mut(&date) {
                        *count += 1;
                    }
                }
            }

            Ok(worker_counts)
        }));
    }

    let mut first_error = None::<String>;
    for handle in worker_handles {
        match handle.join() {
            Ok(Ok(worker_counts)) => {
                for (date, worker_count) in worker_counts {
                    if let Some(count) = counts.get_mut(&date) {
                        *count += worker_count;
                    }
                }
            }
            Ok(Err(error)) => {
                if first_error.is_none() {
                    first_error = Some(error);
                }
            }
            Err(_) => {
                if first_error.is_none() {
                    first_error =
                        Some("Bhavcopy binary prefilter worker thread panicked.".to_string());
                }
            }
        }
    }

    if let Some(error) = first_error {
        return Err(error);
    }

    Ok((counts, binary_files_scanned))
}

#[cfg(test)]
pub(crate) fn bhavcopy_prefilter_worker_count(file_count: usize) -> usize {
    if file_count == 0 {
        0
    } else {
        file_count.min(MAX_BHAVCOPY_PREFILTER_WORKERS)
    }
}

#[cfg(test)]
pub(crate) fn binary_file_contained_dates(
    path: &Path,
    target_dates: &[u32],
) -> AppResult<Vec<u32>> {
    let mut file = fs::File::open(path).map_err(|error| error.to_string())?;
    let mut header = [0_u8; HEADER_SIZE];
    file.read_exact(&mut header)
        .map_err(|error| error.to_string())?;
    let record_count = u32::from_le_bytes(header[8..12].try_into().unwrap()) as usize;
    binary_file_contained_dates_from(&mut file, record_count, target_dates)
}

fn binary_file_contained_dates_from<R: Read + Seek>(
    file: &mut R,
    record_count: usize,
    target_dates: &[u32],
) -> AppResult<Vec<u32>> {
    if record_count == 0 {
        return Ok(Vec::new());
    }

    let first_date = read_binary_date_at(file, 0)?;
    let last_date = read_binary_date_at(file, record_count - 1)?;
    let target_first = target_dates[0];
    let target_last = target_dates[target_dates.len() - 1];
    if target_last < first_date || target_first > last_date {
        return Ok(Vec::new());
    }

    let overlap_first = target_first.max(first_date);
    let overlap_last = target_last.min(last_date);
    let start_index =
        binary_file_lower_bound_date_with_open_file(file, record_count, overlap_first)?;
    let end_index = binary_file_upper_bound_date_with_open_file(file, record_count, overlap_last)?;
    if start_index >= end_index {
        return Ok(Vec::new());
    }

    let record_window = end_index - start_index;
    let byte_count = record_window
        .checked_mul(RECORD_SIZE)
        .ok_or_else(|| "Bhavcopy binary prefilter byte-window overflow.".to_string())?;
    file.seek(SeekFrom::Start(
        (HEADER_SIZE + start_index * RECORD_SIZE) as u64,
    ))
    .map_err(|error| error.to_string())?;
    let mut buffer = vec![0_u8; byte_count];
    file.read_exact(&mut buffer)
        .map_err(|error| error.to_string())?;

    let mut found = Vec::<u32>::new();
    for record in buffer.as_chunks::<RECORD_SIZE>().0 {
        let date = u32::from_le_bytes(record[0..4].try_into().unwrap());
        if target_dates.binary_search(&date).is_ok() && found.last().copied() != Some(date) {
            found.push(date);
        }
    }

    Ok(found)
}

pub(crate) fn binary_file_lower_bound_date_with_open_file<R: Read + Seek>(
    file: &mut R,
    record_count: usize,
    target_date: u32,
) -> AppResult<usize> {
    let mut low = 0_usize;
    let mut high = record_count;
    while low < high {
        let mid = low + (high - low) / 2;
        let date = read_binary_date_at(file, mid)?;
        if date < target_date {
            low = mid + 1;
        } else {
            high = mid;
        }
    }
    Ok(low)
}

pub(crate) fn binary_file_upper_bound_date_with_open_file<R: Read + Seek>(
    file: &mut R,
    record_count: usize,
    target_date: u32,
) -> AppResult<usize> {
    let mut low = 0_usize;
    let mut high = record_count;
    while low < high {
        let mid = low + (high - low) / 2;
        let date = read_binary_date_at(file, mid)?;
        if date <= target_date {
            low = mid + 1;
        } else {
            high = mid;
        }
    }
    Ok(low)
}

pub(crate) fn read_binary_date_at<R: Read + Seek>(file: &mut R, index: usize) -> AppResult<u32> {
    file.seek(SeekFrom::Start((HEADER_SIZE + index * RECORD_SIZE) as u64))
        .map_err(|error| error.to_string())?;
    let mut buffer = [0_u8; 4];
    file.read_exact(&mut buffer)
        .map_err(|error| error.to_string())?;
    Ok(u32::from_le_bytes(buffer))
}
pub(crate) fn has_imported_rows_for_date(
    connection: &Connection,
    trade_date: &str,
    exchange: &str,
) -> AppResult<bool> {
    Ok(connection
        .query_row(
            "
              SELECT 1
              FROM eod_prices
              WHERE date = ?
                AND exchange = ?
              LIMIT 1
            ",
            params![trade_date, exchange],
            |row| row.get::<_, i64>(0),
        )
        .optional()
        .map_err(|error| error.to_string())?
        .is_some())
}

pub(crate) fn get_latest_imported_trade_date(
    connection: &Connection,
    exchange: &str,
) -> AppResult<Option<String>> {
    connection
        .query_row(
            "
              SELECT MAX(date)
              FROM eod_prices
              WHERE exchange = ?
            ",
            params![exchange],
            |row| row.get::<_, Option<String>>(0),
        )
        .map_err(|error| error.to_string())
}

#[cfg(test)]
pub(crate) fn has_stale_zero_volume_rows_for_date(
    connection: &Connection,
    trade_date: &str,
    exchange: &str,
) -> AppResult<bool> {
    let normalized_exchange = normalize_exchange_key(exchange);
    if normalized_exchange != "NSE" && normalized_exchange != "NSEINDEX" {
        return Ok(false);
    }

    let (row_count, max_volume) = connection
        .query_row(
            "
              SELECT COUNT(*), COALESCE(MAX(volume), 0)
              FROM eod_prices
              WHERE date = ?
                AND exchange = ?
            ",
            params![trade_date, exchange],
            |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?)),
        )
        .map_err(|error| error.to_string())?;

    Ok(row_count > 0 && max_volume == 0)
}

/// Latest terminal attempts are separate from historical coverage evidence.
/// Never write decorated archive/request diagnostics or pre-planning skips.
pub(super) fn record_latest_attempts(
    connection: &Connection,
    results: &[DownloadResult],
) -> AppResult<()> {
    super::batch_runtime::retry_busy(|| {
        let transaction = connection.unchecked_transaction()?;
        for result in results {
            if result.diagnostic
                || matches!(
                    result.outcome,
                    DownloadOutcome::CalendarSkip
                        | DownloadOutcome::Cancelled
                        | DownloadOutcome::ReportingWarning
                )
            {
                continue;
            }
            transaction.execute(
                "INSERT INTO bhavcopy_download_attempts (trade_date, exchange, outcome, rows_written, message)
                 VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(trade_date, exchange) DO UPDATE SET
                    outcome=excluded.outcome, rows_written=excluded.rows_written,
                    message=excluded.message, attempted_at=datetime('now')",
                params![&result.trade_date, &result.exchange, result.outcome.as_str(), result.rows_inserted as i64, &result.message],
            )?;
        }
        transaction.commit()
    })
}

pub(crate) fn should_write_download_log(result: &DownloadResult) -> bool {
    !(result.success && result.rows_inserted == 0)
}

pub(crate) fn upsert_download_log_entry(
    connection: &Connection,
    result: &DownloadResult,
) -> AppResult<()> {
    super::batch_runtime::retry_busy(|| upsert_download_log_entry_once(connection, result, false))
}

pub(super) fn upsert_batch_download_log_entry(
    connection: &Connection,
    result: &DownloadResult,
) -> AppResult<()> {
    super::batch_runtime::retry_busy(|| upsert_download_log_entry_once(connection, result, true))
}

fn upsert_download_log_entry_once(
    connection: &Connection,
    result: &DownloadResult,
    preserve_success: bool,
) -> rusqlite::Result<()> {
    if result.success || (result.exchange == "NSE_INDEX" && result.rows_inserted > 0) {
        connection
            .execute(
                "
                  INSERT INTO download_log (trade_date, exchange, rows_inserted, max_volume, status, note)
                  VALUES (?, ?, ?, ?, CASE WHEN ? = 'NSE_INDEX' THEN 'partial' ELSE 'ok' END, ?)
                  ON CONFLICT(trade_date, exchange) DO UPDATE SET
                    rows_inserted = excluded.rows_inserted,
                    max_volume = excluded.max_volume,
                    downloaded_at = datetime('now'),
                    status = excluded.status,
                    note = excluded.note
                  WHERE NOT ? OR excluded.status = 'ok' OR download_log.status <> 'ok'
                ",
                params![
                    &result.trade_date,
                    &result.exchange,
                    result.rows_inserted as i64,
                    result.max_volume as i64,
                    &result.exchange,
                    if result.exchange == "NSE_INDEX" { Some(result.message.as_str()) } else { None },
                    preserve_success,
                ],
            )?;
    } else {
        // Download-log contract: a date that imported rows must never be
        // persisted as rows_inserted=0 / max_volume=0 / status='error'.
        // 'partial' marks "imported with a held-back subset" (real counts kept,
        // e.g. admission conflicts blocked only part of the file); 'error' with
        // zero counts is reserved for genuine row loss where nothing imported.
        let subset_held_back = result.rows_inserted > 0;
        connection
            .execute(
                "
                  INSERT INTO download_log (trade_date, exchange, rows_inserted, max_volume, status, note)
                  VALUES (?, ?, ?, ?, ?, ?)
                  ON CONFLICT(trade_date, exchange) DO UPDATE SET
                    rows_inserted = CASE WHEN download_log.exchange = 'NSE_INDEX' AND download_log.rows_inserted > 0
                      AND download_log.status IN ('ok', 'partial') THEN download_log.rows_inserted ELSE excluded.rows_inserted END,
                    max_volume = CASE WHEN download_log.exchange = 'NSE_INDEX' AND download_log.rows_inserted > 0
                      AND download_log.status IN ('ok', 'partial') THEN download_log.max_volume ELSE excluded.max_volume END,
                    downloaded_at = datetime('now'),
                    status = CASE WHEN download_log.exchange = 'NSE_INDEX' AND download_log.rows_inserted > 0
                      AND download_log.status IN ('ok', 'partial') THEN 'partial' ELSE excluded.status END,
                    note = excluded.note
                  WHERE NOT ? OR download_log.status <> 'ok'
                ",
                params![
                    &result.trade_date,
                    &result.exchange,
                    result.rows_inserted as i64,
                    result.max_volume as i64,
                    if subset_held_back { "partial" } else { "error" },
                    &result.message,
                    preserve_success,
                ],
            )?;
    }

    Ok(())
}

#[cfg(test)]
pub(crate) fn metadata_has_imported_rows_for_date(
    connection: &Connection,
    trade_date: &str,
    exchange: &str,
) -> AppResult<bool> {
    Ok(connection
        .query_row(
            "
              SELECT 1
              FROM download_log
              WHERE trade_date = ?
                AND exchange = ?
                AND status = 'ok'
                AND rows_inserted > 0
              LIMIT 1
            ",
            params![trade_date, exchange],
            |row| row.get::<_, i64>(0),
        )
        .optional()
        .map_err(|error| error.to_string())?
        .is_some())
}

pub(crate) fn metadata_get_latest_imported_trade_date(
    connection: &Connection,
    exchange: &str,
) -> AppResult<Option<String>> {
    connection
        .query_row(
            "
              SELECT MAX(trade_date)
              FROM download_log
              WHERE exchange = ?
                AND (status = 'ok' OR (exchange = 'NSE_INDEX' AND status = 'partial'))
                AND rows_inserted > 0
            ",
            params![exchange],
            |row| row.get::<_, Option<String>>(0),
        )
        .map_err(|error| error.to_string())
}

pub(crate) fn metadata_load_imported_trade_dates(
    connection: &Connection,
    exchange: &str,
    start_date: &str,
    end_date: &str,
) -> AppResult<ImportedTradeDates> {
    let mut statement = connection
        .prepare(
            "
              SELECT trade_date, max_volume
              FROM download_log
              WHERE exchange = ?
                AND trade_date >= ?
                AND trade_date <= ?
                AND status = 'ok'
            ",
        )
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map(params![exchange, start_date, end_date], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
        })
        .map_err(|error| error.to_string())?;

    let mut imported_dates = ImportedTradeDates::default();
    let normalized_exchange = normalize_exchange_key(exchange);
    let is_stale_aware = normalized_exchange == "NSE" || normalized_exchange == "NSEINDEX";

    for row in rows {
        let (trade_date, max_vol) = row.map_err(|error| error.to_string())?;
        if is_stale_aware && max_vol == 0 {
            imported_dates.stale_zero_volume_dates += 1;
        } else {
            imported_dates.dates.insert(trade_date);
        }
    }

    Ok(imported_dates)
}

#[cfg(test)]
pub(crate) fn metadata_has_stale_zero_volume_rows_for_date(
    connection: &Connection,
    trade_date: &str,
    exchange: &str,
) -> AppResult<bool> {
    let normalized_exchange = normalize_exchange_key(exchange);
    if normalized_exchange != "NSE" && normalized_exchange != "NSEINDEX" {
        return Ok(false);
    }

    Ok(connection
        .query_row(
            "
              SELECT 1
              FROM download_log
              WHERE trade_date = ?
                AND exchange = ?
                AND status = 'ok'
                AND rows_inserted > 0
                AND max_volume = 0
              LIMIT 1
            ",
            params![trade_date, exchange],
            |row| row.get::<_, i64>(0),
        )
        .optional()
        .map_err(|error| error.to_string())?
        .is_some())
}

#[cfg(test)]
#[test]
fn bhavperf01_calendar_cache_drops_stale_file_membership() {
    let fixture = tempfile::tempdir().unwrap();
    let folder = fixture.path().join("eod_data/NSE");
    fs::create_dir_all(&folder).unwrap();
    let path = folder.join("AAA.eod");
    let record = |date| EodRecord {
        date,
        flags: 0,
        open: 100,
        high: 100,
        low: 100,
        close: 100,
        prev_close: 100,
        volume: 1,
        oi: 0,
    };
    let mut records = vec![record(20260805), record(20260807)];
    BinaryEodFile::write_all(&path, "AAA", "NSE", DEFAULT_SCALE, &mut records).unwrap();
    let dates = [20260805, 20260806, 20260807];
    let mut cache = HashMap::new();
    assert_eq!(
        calendar_file_presence(fixture.path(), "NSE", "AAA", &dates, 0, &mut cache, true),
        Some(true)
    );
    assert_eq!(
        calendar_file_presence(fixture.path(), "NSE", "AAA", &dates, 1, &mut cache, true),
        Some(false)
    );
    // Change length deterministically, even on a filesystem with coarse mtime.
    let mut records = vec![record(20260805), record(20260806), record(20260807)];
    BinaryEodFile::write_all(&path, "AAA", "NSE", DEFAULT_SCALE, &mut records).unwrap();
    assert_eq!(
        calendar_file_presence(fixture.path(), "NSE", "AAA", &dates, 1, &mut cache, true),
        Some(true)
    );
    fs::remove_file(&path).unwrap();
    assert_eq!(
        calendar_file_presence(fixture.path(), "NSE", "AAA", &dates, 1, &mut cache, true),
        None
    );
}

#[cfg(test)]
fn bhavperf02_test_record(date: u32) -> EodRecord {
    EodRecord {
        date,
        flags: 0,
        open: 100,
        high: 100,
        low: 100,
        close: 100,
        prev_close: 100,
        volume: 1,
        oi: 0,
    }
}

#[cfg(test)]
#[test]
fn bhavperf02_buffered_search_matches_legacy_on_gaps_and_bad_order() {
    let fixture = tempfile::tempdir().unwrap();
    let path = fixture.path().join("AAA.eod");
    let mut records =
        [20251201, 20251202, 20251205, 20251208, 20251231].map(bhavperf02_test_record);
    BinaryEodFile::write_all(&path, "AAA", "NSE", DEFAULT_SCALE, &mut records).unwrap();
    let dates = [
        20251130, 20251201, 20251203, 20251205, 20251207, 20251208, 20251231, 20260101,
    ];
    let compare = || {
        let (binary, mut handle) = BinaryEodFile::open_with_read_handle(&path).unwrap();
        let count = binary.header.record_count as usize;
        assert!(read_calendar_buffer(&mut handle, count).is_some());
        let old = calendar_file_presence_results(&mut handle, count, &dates, false);
        let new = calendar_file_presence_results(&mut handle, count, &dates, true);
        assert_eq!(old, new);
        new
    };
    assert_eq!(
        compare(),
        vec![
            Some(false),
            Some(true),
            Some(false),
            Some(true),
            Some(false),
            Some(true),
            Some(true),
            Some(false)
        ]
    );
    // Unsorted/duplicate dates must not change the established search outcome.
    let mut bytes = fs::read(&path).unwrap();
    bytes[HEADER_SIZE + RECORD_SIZE..HEADER_SIZE + RECORD_SIZE + 4]
        .copy_from_slice(&20251231_u32.to_le_bytes());
    bytes[HEADER_SIZE + 2 * RECORD_SIZE..HEADER_SIZE + 2 * RECORD_SIZE + 4]
        .copy_from_slice(&20251201_u32.to_le_bytes());
    fs::write(&path, bytes).unwrap();
    compare();
}

#[cfg(test)]
#[test]
fn bhavperf02_oversize_and_short_read_preserve_fallback() {
    let fixture = tempfile::tempdir().unwrap();
    let path = fixture.path().join("AAA.eod");
    let mut records = [20251201, 20251205, 20251208].map(bhavperf02_test_record);
    BinaryEodFile::write_all(&path, "AAA", "NSE", DEFAULT_SCALE, &mut records).unwrap();
    let (_, mut handle) = BinaryEodFile::open_with_read_handle(&path).unwrap();
    assert!(read_calendar_buffer(&mut handle, usize::MAX).is_none());
    assert!(
        read_calendar_buffer(&mut handle, MAX_CALENDAR_BUFFER_BYTES / RECORD_SIZE + 1).is_none()
    );
    drop(handle);
    // Keep the final date bytes readable but truncate the final full record.
    fs::OpenOptions::new()
        .write(true)
        .open(&path)
        .unwrap()
        .set_len((HEADER_SIZE + 2 * RECORD_SIZE + 4) as u64)
        .unwrap();
    let (_, mut handle) = BinaryEodFile::open_with_read_handle(&path).unwrap();
    assert!(read_calendar_buffer(&mut handle, 3).is_none());
    let dates = [20251201, 20251203, 20251208];
    let expected = calendar_file_presence_results(&mut handle, 3, &dates, false);
    assert_eq!(expected, vec![Some(true), Some(false), None]);
    assert_eq!(
        calendar_file_presence_results(&mut handle, 3, &dates, true),
        expected
    );
}

#[cfg(test)]
#[test]
fn bhavperf02_index_candidate_order_and_errors_are_equivalent() {
    let fixture = tempfile::tempdir().unwrap();
    let folder = fixture.path().join("eod_data/NSE");
    fs::create_dir_all(&folder).unwrap();
    let index = Connection::open_in_memory().unwrap();
    index.execute_batch("CREATE TABLE eod_binary_state(exchange TEXT,symbol TEXT,record_count INTEGER,first_date INTEGER,last_date INTEGER); INSERT INTO eod_binary_state VALUES ('NSE','AAA',2,20251201,20251208),('NSE','BBB',2,20251201,20251208)").unwrap();
    let mut a = [20251201, 20251208].map(bhavperf02_test_record);
    let mut b = [20251206, 20251207].map(bhavperf02_test_record);
    BinaryEodFile::write_all(folder.join("AAA.eod"), "AAA", "NSE", DEFAULT_SCALE, &mut a).unwrap();
    BinaryEodFile::write_all(folder.join("BBB.eod"), "BBB", "NSE", DEFAULT_SCALE, &mut b).unwrap();
    let dates = ["2025-12-01", "2025-12-06", "2025-12-07", "2025-12-08"].map(str::to_string);
    let compare = || {
        let old =
            calendar_contradiction_dates_in_index(fixture.path(), &index, "NSE", &dates, false);
        let new =
            calendar_contradiction_dates_in_index(fixture.path(), &index, "NSE", &dates, true);
        assert_eq!(old, new);
        new
    };
    assert_eq!(compare().len(), 4);
    fs::remove_file(folder.join("AAA.eod")).unwrap();
    compare();
    BinaryEodFile::write_all(
        folder.join("AAA.eod"),
        "WRONG",
        "NSE",
        DEFAULT_SCALE,
        &mut a,
    )
    .unwrap();
    compare();
}

// Explicit operator-only read-only benchmark. Ordinary test runs never access
// New Database. The runner supplies an exact copied sidecar under project tmp.
#[cfg(test)]
#[test]
#[ignore = "operator-only read-only New Database calendar A/B benchmark"]
fn bhavperf02_calendar_read_only_benchmark() {
    let root = Path::new(r"E:\TA Projects\EOD Charting Platform");
    let folder = root.join("New Database");
    let sidecar = PathBuf::from(
        std::env::var_os("EOD_BHAVPERF02_BENCHMARK_SIDECAR")
            .expect("Explicit benchmark sidecar required"),
    );
    assert!(sidecar
        .canonicalize()
        .unwrap()
        .starts_with(root.join("tmp").canonicalize().unwrap()));
    assert_eq!(sidecar.file_name().unwrap(), "eod_binary_state.sqlite");
    assert_eq!(
        folder.canonicalize().unwrap(),
        root.canonicalize().unwrap().join("New Database")
    );
    let index = Connection::open_with_flags(sidecar, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
    let windows = [
        (
            "December2025",
            vec![
                "2025-12-06",
                "2025-12-07",
                "2025-12-13",
                "2025-12-14",
                "2025-12-20",
                "2025-12-21",
                "2025-12-27",
                "2025-12-28",
            ],
        ),
        (
            "November2026",
            vec![
                "2026-11-01",
                "2026-11-07",
                "2026-11-14",
                "2026-11-15",
                "2026-11-21",
                "2026-11-22",
            ],
        ),
    ];
    for (window, dates) in windows {
        let dates = dates.into_iter().map(str::to_string).collect::<Vec<_>>();
        for round in 0..2 {
            let mut totals = [0_u128; 2];
            for exchange in ["NSE", "BSE", "NSE_INDEX", "BSE_INDEX"] {
                let mut answers = [HashSet::new(), HashSet::new()];
                for buffered in [round == 1, round == 0] {
                    let started = Instant::now();
                    let result = calendar_contradiction_dates_in_index(
                        &folder, &index, exchange, &dates, buffered,
                    );
                    let ms = started.elapsed().as_millis();
                    let position = buffered as usize;
                    totals[position] += ms;
                    let mut sorted = result.iter().cloned().collect::<Vec<_>>();
                    sorted.sort();
                    println!("BHAVPERF02_BENCH window={window} round={} exchange={exchange} buffered={buffered} ms={ms} dates={:?}",round+1,sorted);
                    answers[position] = result;
                }
                assert_eq!(
                    answers[0], answers[1],
                    "Calendar decisions changed for {window} {exchange}"
                );
            }
            println!("BHAVPERF02_TOTAL window={window} round={} legacy_ms={} buffered_ms={} equivalent=true",round+1,totals[0],totals[1]);
        }
    }
}
