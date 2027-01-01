//! Writes the daily bars that a plugin hands over, for any market.
//!
//! A plugin that knows an exchange checks its bars through a `DailyBarHook`. Bars
//! of every other exchange follow the rules below. Both end in the same journaled
//! write, so an interrupted write can be finished or taken back.

use super::bar_batch_ingestion::{
    insert_bar_files, open_database_connection, parsed_files_from_recovery_session,
    prepare_recovery_session, BarBatchFile, RecoveryRequest,
};
use super::binary_eod::{open_validated, validate_identity, BinaryEodFile, BinaryWriteDurability};
use super::database_use::CanonicalAccess;
use super::eod_write_journal::{
    check_recovery_sqlite_binding, checkpoint_buffered_append_newest_files, handle_from_loaded,
    load_pending_sessions, publish_recovery_binary_state, refused_rollback_retry_check,
    remove_checkpointed_session, restore_buffered_binary_baselines, update_session_state,
    LoadedRecoverySession, RecoveryBinaryBaselineKind, RecoverySessionState,
};
use super::storage_paths::{eod_path, eod_write_path};
use super::{get_price_storage_mode, AppResult, PriceStorageMode};
use crate::plugin_host::database_hooks::DailyBarHook;
use rusqlite::{params, OptionalExtension};
use std::collections::{BTreeMap, HashSet};
use std::path::Path;

/// Recorded in the journal. Such a session carries no download log and no evidence.
pub(crate) const NORMALIZED_FEED_MODE: &str = "NormalizedFeed";

/// What a feed batch changed in the price store.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct FeedWrite {
    pub(crate) session_id: String,
    pub(crate) inserted: usize,
    pub(crate) replaced: usize,
}

/// Write `files` under the caller's price-store permit and canonical writer
/// lease. Returns `None` when no row is left to write.
pub(crate) fn write_feed_files(
    database: &Path,
    files: Vec<BarBatchFile>,
    replace_existing: bool,
    hooks: &[DailyBarHook],
) -> AppResult<Option<FeedWrite>> {
    let folder = database.parent().ok_or("Missing database folder")?;
    require_matching_files(folder, &files)?;
    let mut files = admit_files(database, files, replace_existing, hooks)?;
    files.retain(|file| !file.rows.is_empty());
    if files.is_empty() {
        return Ok(None);
    }
    if replace_existing {
        keep_stored_trades(database, &mut files)?;
    }

    let request = RecoveryRequest::from_files(NORMALIZED_FEED_MODE, &files)?;
    let (mut recovery, _, _) = prepare_recovery_session(database, &files, request)?;
    let loaded = load_pending_sessions(folder)?
        .into_iter()
        .find(|session| session.manifest.session_id == recovery.manifest.session_id)
        .ok_or("The prepared normalized feed recovery session could not be read.")?;
    update_session_state(&mut recovery, RecoverySessionState::Applying, None)?;
    let (_, timing) = insert_bar_files(
        database,
        &files,
        &every_row(&files),
        BinaryWriteDurability::RecoveryJournalBuffered,
        Some(&recovery.manifest.binary_baselines),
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
    Ok(Some(FeedWrite {
        session_id: recovery.manifest.session_id,
        inserted: timing.binary_inserted_dates,
        replaced: timing.binary_changed_dates,
    }))
}

fn every_row(files: &[BarBatchFile]) -> Vec<Vec<bool>> {
    files
        .iter()
        .map(|file| vec![true; file.rows.len()])
        .collect()
}

/// An existing price file must hold the symbol and the exchange in its name.
fn require_matching_files(folder: &Path, files: &[BarBatchFile]) -> AppResult<()> {
    let mut checked = HashSet::new();
    for file in files {
        for row in &file.rows {
            if checked.insert((&file.exchange, &row.symbol)) {
                let path = eod_write_path(folder, &file.exchange, &row.symbol)?;
                if path.try_exists().map_err(|error| error.to_string())? {
                    validate_identity(&open_validated(&path)?, &row.symbol, &file.exchange)?;
                }
            }
        }
    }
    Ok(())
}

/// The plugin that owns an exchange decides about its bars, whoever sent them.
fn admit_files(
    database: &Path,
    files: Vec<BarBatchFile>,
    replace_existing: bool,
    hooks: &[DailyBarHook],
) -> AppResult<Vec<BarBatchFile>> {
    let mut admitted = Vec::with_capacity(files.len());
    let mut others = files;
    for hook in hooks {
        let (mut owned, rest): (Vec<_>, Vec<_>) = others
            .into_iter()
            .partition(|file| (hook.owns_exchange)(&file.exchange));
        others = rest;
        if !owned.is_empty() {
            (hook.admit)(database, &mut owned, replace_existing)?;
            admitted.append(&mut owned);
        }
    }
    if !replace_existing {
        drop_stored_dates(database, &mut others)?;
    }
    admitted.append(&mut others);
    Ok(admitted)
}

/// Drop each bar whose date the price file or, in Hybrid mode, the database
/// already holds. The stored bar stays as it is, also when the new one differs.
fn drop_stored_dates(database: &Path, files: &mut [BarBatchFile]) -> AppResult<()> {
    let folder = database.parent().ok_or("Missing database folder")?;
    let connection = open_database_connection(database)?;
    let hybrid = get_price_storage_mode(&connection)? == PriceStorageMode::Hybrid;
    let mut stored_row = connection
        .prepare("SELECT 1 FROM eod_prices WHERE exchange = ? AND symbol = ? AND date = ?")
        .map_err(|error| error.to_string())?;
    let mut series = BTreeMap::<(String, String), Vec<(usize, usize)>>::new();
    for (file_index, file) in files.iter().enumerate() {
        for (row_index, row) in file.rows.iter().enumerate() {
            series
                .entry((file.exchange.clone(), row.symbol.clone()))
                .or_default()
                .push((file_index, row_index));
        }
    }

    let mut dropped = HashSet::<(usize, usize)>::new();
    for ((exchange, symbol), mut positions) in series {
        positions.sort_by_key(|&(file, row)| files[file].rows[row].binary_record.date);
        let stored_dates = stored_file_dates(&eod_path(folder, &exchange, &symbol)?)?;
        let mut previous_close = 0;
        for (file_index, row_index) in positions {
            let row = &mut files[file_index].rows[row_index];
            // The writer fills a missing previous close from the bar before it.
            // Do that here, while the bars that get dropped are still present.
            if row.binary_record.prev_close == 0 {
                row.binary_record.prev_close = previous_close;
            }
            previous_close = row.binary_record.close;
            let stored = stored_dates.contains(&row.binary_record.date)
                || hybrid
                    && stored_row
                        .exists(params![exchange, symbol, row.trade_date])
                        .map_err(|error| error.to_string())?;
            if stored {
                dropped.insert((file_index, row_index));
            }
        }
    }
    for (file_index, file) in files.iter_mut().enumerate() {
        let mut row_index = 0;
        file.rows.retain(|_| {
            let keep = !dropped.contains(&(file_index, row_index));
            row_index += 1;
            keep
        });
        file.max_volume = file
            .rows
            .iter()
            .map(|row| row.volume.max(0) as u64)
            .max()
            .unwrap_or(0);
    }
    Ok(())
}

/// Reads the file from start to end, which also proves that its dates are in order.
fn stored_file_dates(path: &Path) -> AppResult<HashSet<u32>> {
    let mut dates = HashSet::new();
    if path.try_exists().map_err(|error| error.to_string())? {
        let mut records = BinaryEodFile::open(path)?.forward_records()?;
        while let Some(record) = records.next_record()? {
            dates.insert(record.date);
        }
    }
    Ok(dates)
}

/// The normalized contract has no trade count. Carry forward any existing
/// Hybrid value through both the write and a journal replay.
fn keep_stored_trades(database: &Path, files: &mut [BarBatchFile]) -> AppResult<()> {
    let connection = open_database_connection(database)?;
    let mut trades = connection
        .prepare("SELECT trades FROM eod_prices WHERE exchange = ? AND symbol = ? AND date = ?")
        .map_err(|error| error.to_string())?;
    for file in files {
        for row in &mut file.rows {
            row.trades = trades
                .query_row(params![file.exchange, row.symbol, row.trade_date], |row| {
                    row.get(0)
                })
                .optional()
                .map_err(|error| error.to_string())?
                .flatten();
        }
    }
    Ok(())
}

/// Finish the feed sessions that an interrupted write left behind, oldest first.
/// For a build where no plugin owns the recovery. Sessions of another kind need
/// the plugin that wrote them, so they stop the write and stay as they are.
pub(crate) fn recover_feed_sessions(database: &Path) -> AppResult<()> {
    let folder = database.parent().ok_or("Missing database folder")?;
    let _canonical = CanonicalAccess::lock_journal_recovery(database)?;
    for session in load_pending_sessions(folder)? {
        check_recovery_sqlite_binding(&session, database)?;
        let id = &session.manifest.session_id;
        if session.manifest.mode != NORMALIZED_FEED_MODE {
            return Err(format!(
                "Recovery session {id} belongs to an import of a plugin that this build does not contain. Nothing was written."
            ));
        }
        if session.manifest.state == RecoverySessionState::RecoveryError {
            refused_rollback_retry_check(folder, &session).map_err(|reason| {
                format!("Recovery session {id} requires operator review: {reason}")
            })?;
        }
        finish_or_replay(database, folder, &session)?;
    }
    Ok(())
}

fn finish_or_replay(
    database: &Path,
    folder: &Path,
    session: &LoadedRecoverySession,
) -> AppResult<()> {
    let baselines = &session.manifest.binary_baselines;
    let mut handle = handle_from_loaded(session);
    if matches!(
        session.manifest.state,
        RecoverySessionState::Applied | RecoverySessionState::Checkpointing
    ) {
        // Every price is written. Only the durability barrier and the state
        // index can be missing.
        update_session_state(&mut handle, RecoverySessionState::Checkpointing, None)?;
        match checkpoint_buffered_append_newest_files(folder, baselines, &session.rows) {
            Ok(_) => {
                update_session_state(&mut handle, RecoverySessionState::Checkpointed, None)?;
                return remove_checkpointed_session(&handle);
            }
            // Without a deferred append there is nothing to replay. The next
            // write retries the state index.
            Err(error)
                if !baselines
                    .iter()
                    .any(|baseline| baseline.kind == RecoveryBinaryBaselineKind::AppendNewest) =>
            {
                return Err(error);
            }
            Err(error) => crate::runtime::log_data_path_event("WARN", &error),
        }
    }

    update_session_state(&mut handle, RecoverySessionState::Applying, None)?;
    if let Err(error) = replay(database, folder, session) {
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
    remove_checkpointed_session(&handle)
}

/// Take back unfinished appends, then write the journal again, file by file synced.
fn replay(database: &Path, folder: &Path, session: &LoadedRecoverySession) -> AppResult<()> {
    let baselines = &session.manifest.binary_baselines;
    let files = parsed_files_from_recovery_session(session)?;
    restore_buffered_binary_baselines(folder, baselines, &session.rows)?;
    let (_, timing) = insert_bar_files(
        database,
        &files,
        &every_row(&files),
        BinaryWriteDurability::Immediate,
        None,
    )?;
    if timing.binary_errors > 0 {
        return Err(format!(
            "Recovery session {} reported {} binary symbol errors.",
            session.manifest.session_id, timing.binary_errors
        ));
    }
    publish_recovery_binary_state(folder, baselines)?;
    Ok(())
}

#[cfg(test)]
mod tests;
