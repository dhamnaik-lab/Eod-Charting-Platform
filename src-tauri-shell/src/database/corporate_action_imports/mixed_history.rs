//! The commands for a symbol with the history of two companies.
use super::*;
use tauri::AppHandle;

pub use eod_plugin_india_ca::database::corporate_action_imports::mixed_history::*;

#[tauri::command]
pub async fn preview_corporate_action_mixed_history(
    app: AppHandle,
    input: MixedHistoryInput,
) -> AppResult<MixedHistoryResult> {
    let folder = resolve_active_database_folder(&app)?
        .ok_or_else(|| "Open a database before reviewing mixed price files.".to_string())?;
    verify_import_lookup_database(&folder, &input.expected_database_path)?;
    tauri::async_runtime::spawn_blocking(move || {
        let connection = open_read_only_connection_for_folder(&folder)?;
        review_instrument(&connection, &folder, &input)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn apply_corporate_action_mixed_history_map(
    app: AppHandle,
    input: MixedHistoryApplyInput,
) -> AppResult<MixedHistoryResult> {
    tauri::async_runtime::spawn_blocking(move || {
        let folder = resolve_active_database_folder(&app)?
            .ok_or_else(|| "Open a database before saving a reviewed mapping.".to_string())?;
        verify_import_lookup_database(&folder, &input.scope.expected_database_path)?;
        let _writer =
            crate::database::database_use::CanonicalAccess::lock_writer_for_database(&folder)?;
        super::super::connection_registry::with_connection_for_folder(
            &app,
            &folder,
            false,
            |connection| {
                run_connection_transaction(connection, |c| apply_reviewed_map(c, &folder, &input))
            },
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn remove_corporate_action_mixed_history_map(
    app: AppHandle,
    input: MixedHistoryInput,
) -> AppResult<MixedHistoryResult> {
    tauri::async_runtime::spawn_blocking(move || {
        let folder = resolve_active_database_folder(&app)?
            .ok_or_else(|| "Open a database before removing a mapping.".to_string())?;
        verify_import_lookup_database(&folder, &input.expected_database_path)?;
        let _writer =
            crate::database::database_use::CanonicalAccess::lock_writer_for_database(&folder)?;
        super::super::connection_registry::with_connection_for_folder(
            &app,
            &folder,
            false,
            |connection| run_connection_transaction(connection, |c| remove_map(c, &folder, &input)),
        )
    })
    .await
    .map_err(|error| error.to_string())?
}
