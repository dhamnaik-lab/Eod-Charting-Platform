//! The commands for the terms of a rights issue.
use super::*;
use rusqlite::Connection;
use std::path::Path;
use tauri::AppHandle;

pub use eod_plugin_india_ca::database::corporate_action_imports::rights_completion::*;

// ------------------------------------------------------------ commands --

/// One owner action: the price-store permit, the reviewed database, one
/// transaction, then the notice as it now stands.
fn write_and_read_back(
    app: &AppHandle,
    expected_database_path: &str,
    import_id: i64,
    write: impl FnOnce(&Connection, &Path) -> AppResult<()>,
) -> AppResult<ReviewedImport> {
    let _price_store_operation_permit = try_acquire_corporate_action_manual_operation()?;
    let folder = resolve_reviewed_corporate_action_database(app, expected_database_path)?;
    let connection = open_connection_for_folder(&folder, false)?;
    run_connection_transaction(&connection, |c| write(c, &folder))?;
    import_decision::snapshot_with_identity(
        &connection,
        Some(&folder),
        event_date_identity::captures_folder(&AppFeedHost(app.clone())),
        |c| read_import_rows_by_ids(c, &[import_id]),
    )?
    .pop()
    .ok_or_else(|| "The notice could not be read back.".to_string())
}

/// Read-only: check the entries and show the result before saving.
#[tauri::command]
pub async fn preview_corporate_action_rights_terms(
    app: AppHandle,
    input: RightsTermsInput,
) -> AppResult<RightsTermsPreview> {
    tauri::async_runtime::spawn_blocking(move || {
        let folder =
            resolve_reviewed_corporate_action_database(&app, &input.expected_database_path)?;
        let connection = open_read_only_connection_for_folder(&folder)?;
        let row = get_import_row(&connection, input.import_id)?;
        let state = owner_state(&connection, row.id)?;
        Ok(prepare(&connection, &folder, &row, &state, &input)?.0)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Save the owner's terms on the notice. Never approves.
#[tauri::command]
pub async fn save_corporate_action_rights_terms(
    app: AppHandle,
    input: RightsTermsInput,
) -> AppResult<ReviewedImport> {
    tauri::async_runtime::spawn_blocking(move || {
        write_and_read_back(
            &app,
            &input.expected_database_path,
            input.import_id,
            |c, folder| save_terms(c, folder, &input),
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Put back the terms from before the last save.
#[tauri::command]
pub async fn undo_corporate_action_rights_terms(
    app: AppHandle,
    input: RightsTermsUndoInput,
) -> AppResult<ReviewedImport> {
    tauri::async_runtime::spawn_blocking(move || {
        write_and_read_back(
            &app,
            &input.expected_database_path,
            input.import_id,
            |c, _| undo_terms(c, input.import_id, input.evidence_id),
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

/// "No official proof available", or reopen such a notice.
#[tauri::command]
pub async fn set_corporate_action_rights_aside(
    app: AppHandle,
    input: RightsSetAsideInput,
) -> AppResult<ReviewedImport> {
    tauri::async_runtime::spawn_blocking(move || {
        write_and_read_back(
            &app,
            &input.expected_database_path,
            input.import_id,
            |c, _| set_notice_aside(c, input.import_id, input.set_aside, input.reason.as_deref()),
        )
    })
    .await
    .map_err(|error| error.to_string())?
}
