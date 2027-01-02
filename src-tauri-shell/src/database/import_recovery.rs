//! Finishes the imports of a plugin that were interrupted, and the checkpoints that wait.
//!
//! The states of the journal, the locks and the writes are here, for any market. The plugin
//! decides about its bars and words the messages, through `ImportRecovery`.

use super::bar_batch_ingestion::{insert_bar_files, parsed_files_from_recovery_session};
use super::binary_eod::BinaryWriteDurability;
use super::database_use::CanonicalAccess;
use super::eod_write_journal::{
    check_recovery_sqlite_binding, checkpoint_buffered_append_newest_files, handle_from_loaded,
    load_pending_sessions, lock_checkpoint_lifecycle, publish_recovery_binary_state,
    refused_rollback_retry_check, remove_checkpointed_session, restore_buffered_binary_baselines,
    update_session_state, LoadedRecoverySession, RecoveryBinaryBaselineKind, RecoverySessionHandle,
    RecoverySessionState, MAX_BUFFERED_CHECKPOINT_WORKERS,
};
use super::normalized_feed_writer::NORMALIZED_FEED_MODE;
use super::AppResult;
use eod_feed_kit::price_import::{ImportRecovery, RecoveryStep, ReplayedFile};
use std::path::Path;
use std::time::Instant;

/// Every price of such an import is written. Only its checkpoint can be missing.
pub(crate) fn can_resume_buffered_checkpoint(state: &RecoverySessionState) -> bool {
    matches!(
        state,
        RecoverySessionState::Applied | RecoverySessionState::Checkpointing
    )
}

/// Price files whose new bars were not synced to the disk yet.
fn buffered_files(session: &LoadedRecoverySession) -> usize {
    session
        .manifest
        .binary_baselines
        .iter()
        .filter(|baseline| baseline.kind == RecoveryBinaryBaselineKind::AppendNewest)
        .count()
}

fn folder_of(database: &Path) -> AppResult<&Path> {
    database
        .parent()
        .ok_or_else(|| "Active database file has no parent folder.".to_string())
}

/// Finish every pending import, oldest first. An error stops before the next one.
pub(crate) fn recover_imports(database: &Path, feed: &dyn ImportRecovery) -> AppResult<()> {
    let _checkpoint_lifecycle_guard = lock_checkpoint_lifecycle();
    let folder = folder_of(database)?;
    let _canonical = CanonicalAccess::lock_journal_recovery(database)?;
    let sessions = load_pending_sessions(folder)?;
    if sessions.is_empty() {
        return Ok(());
    }
    feed.step(RecoveryStep::Found {
        sessions: sessions.len(),
    });
    for session in sessions {
        recover_import(database, folder, &session, feed)?;
    }
    Ok(())
}

/// Sync the files of every import whose prices are all written. The others stay as they
/// are, for the recovery before the next import.
pub(crate) fn checkpoint_imports(database: &Path, feed: &dyn ImportRecovery) -> AppResult<usize> {
    let _checkpoint_lifecycle_guard = lock_checkpoint_lifecycle();
    let folder = folder_of(database)?;
    let _canonical = CanonicalAccess::lock_journal_recovery(database)?;
    let mut completed = 0_usize;
    for session in load_pending_sessions(folder)? {
        let buffered = buffered_files(&session);
        if !can_resume_buffered_checkpoint(&session.manifest.state) || buffered == 0 {
            continue;
        }
        check_recovery_sqlite_binding(&session, database)?;
        feed.check(&parsed_files_from_recovery_session(&session)?)?;
        let mut handle = handle_from_loaded(&session);
        // After a failure CHECKPOINTING stays on the disk. The next recovery resumes the
        // verification, or falls back to a full replay of the journal.
        if resume_checkpoint(folder, &session, &mut handle, buffered, feed)? {
            completed += 1;
        }
    }
    Ok(completed)
}

fn recover_import(
    database: &Path,
    folder: &Path,
    session: &LoadedRecoverySession,
    feed: &dyn ImportRecovery,
) -> AppResult<()> {
    check_recovery_sqlite_binding(session, database)?;
    let id = session.manifest.session_id.as_str();
    let rows = session.manifest.journal_row_count;
    if session.manifest.state == RecoverySessionState::RecoveryError {
        refused_rollback_retry_check(folder, session)
            .map_err(|reason| feed.refused(id, &reason))?;
        feed.step(RecoveryStep::RetryAfterError { session: id, rows });
    }

    feed.check(&parsed_files_from_recovery_session(session)?)?;
    let mut handle = handle_from_loaded(session);
    if can_resume_buffered_checkpoint(&session.manifest.state) {
        let buffered = buffered_files(session);
        if buffered == 0 {
            return publish_state(folder, session, &mut handle, feed);
        }
        if resume_checkpoint(folder, session, &mut handle, buffered, feed)? {
            return Ok(());
        }
    }

    update_session_state(&mut handle, RecoverySessionState::Applying, None)?;
    if let Err(error) = replay(database, folder, session, feed) {
        let _ = update_session_state(
            &mut handle,
            RecoverySessionState::RecoveryError,
            Some(error.clone()),
        );
        return Err(error);
    }
    update_session_state(&mut handle, RecoverySessionState::Applied, None)?;
    update_session_state(&mut handle, RecoverySessionState::Checkpointing, None)?;
    update_session_state(&mut handle, RecoverySessionState::Checkpointed, None)?;
    feed.checkpointed(id);
    feed.step(RecoveryStep::Replayed { session: id, rows });
    remove_checkpointed_session(&handle)
}

/// Verify and sync the files of an import. `false` when that failed: then the journal has
/// to be replayed.
fn resume_checkpoint(
    folder: &Path,
    session: &LoadedRecoverySession,
    handle: &mut RecoverySessionHandle,
    buffered: usize,
    feed: &dyn ImportRecovery,
) -> AppResult<bool> {
    let id = session.manifest.session_id.as_str();
    let rows = session.manifest.journal_row_count;
    update_session_state(handle, RecoverySessionState::Checkpointing, None)?;
    let started = Instant::now();
    feed.step(RecoveryStep::CheckpointStarted {
        session: id,
        resumed_from: &format!("{:?}", session.manifest.state),
        files: buffered,
        rows,
        workers: MAX_BUFFERED_CHECKPOINT_WORKERS,
    });
    match checkpoint_buffered_append_newest_files(
        folder,
        &session.manifest.binary_baselines,
        &session.rows,
    ) {
        Ok(telemetry) => {
            update_session_state(handle, RecoverySessionState::Checkpointed, None)?;
            feed.checkpointed(id);
            feed.step(RecoveryStep::CheckpointDone {
                session: id,
                rows,
                elapsed_ms: started.elapsed().as_millis(),
                telemetry: &telemetry,
            });
            remove_checkpointed_session(handle)?;
            Ok(true)
        }
        Err(error) => {
            feed.step(RecoveryStep::CheckpointFailed {
                session: id,
                error: &error,
            });
            Ok(false)
        }
    }
}

/// Every price is on the disk already, so only the index of the files is published. After a
/// failure CHECKPOINTING stays, and the next recovery tries just this again.
fn publish_state(
    folder: &Path,
    session: &LoadedRecoverySession,
    handle: &mut RecoverySessionHandle,
    feed: &dyn ImportRecovery,
) -> AppResult<()> {
    let id = session.manifest.session_id.as_str();
    update_session_state(handle, RecoverySessionState::Checkpointing, None)?;
    match publish_recovery_binary_state(folder, &session.manifest.binary_baselines) {
        Ok(rows) => {
            update_session_state(handle, RecoverySessionState::Checkpointed, None)?;
            feed.checkpointed(id);
            feed.step(RecoveryStep::StatePublished { session: id, rows });
            remove_checkpointed_session(handle)
        }
        Err(error) => {
            feed.step(RecoveryStep::StateNotPublished {
                session: id,
                error: &error,
            });
            Err(error)
        }
    }
}

/// Take back unfinished appends, then write the journal again, each file synced.
fn replay(
    database: &Path,
    folder: &Path,
    session: &LoadedRecoverySession,
    feed: &dyn ImportRecovery,
) -> AppResult<()> {
    let id = session.manifest.session_id.as_str();
    let mut files = parsed_files_from_recovery_session(session)?;
    feed.check(&files)?;
    restore_buffered_binary_baselines(folder, &session.manifest.binary_baselines, &session.rows)?;
    let masks = feed.admit(&mut files)?;
    let (written, timing) = insert_bar_files(
        database,
        &files,
        &masks,
        BinaryWriteDurability::Immediate,
        None,
    )?;
    if timing.binary_errors > 0 {
        return Err(format!(
            "Recovery session {id} reported {} binary symbol errors.",
            timing.binary_errors
        ));
    }
    if session.manifest.mode != NORMALIZED_FEED_MODE {
        let replayed = files
            .iter()
            .zip(written)
            .map(|(file, written)| ReplayedFile {
                exchange: file.exchange.clone(),
                trade_date: file.trade_date.clone(),
                journal_rows: session
                    .manifest
                    .jobs
                    .iter()
                    .find(|job| job.exchange == file.exchange && job.trade_date == file.trade_date)
                    .map_or(file.rows.len(), |job| job.row_count),
                rows: file.rows.len(),
                max_volume: written.max_volume,
            })
            .collect::<Vec<_>>();
        feed.replayed(id, &replayed)?;
    }
    // These writes are synced already. Publish their exact state before the session can
    // become CHECKPOINTED.
    publish_recovery_binary_state(folder, &session.manifest.binary_baselines)?;
    Ok(())
}
