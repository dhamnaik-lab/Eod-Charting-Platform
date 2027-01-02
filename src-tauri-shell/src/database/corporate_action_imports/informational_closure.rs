//! The commands for notices that need no action.
use super::*;
use tauri::AppHandle;

pub use eod_plugin_india_ca::database::corporate_action_imports::informational_closure::*;

#[tauri::command]
pub async fn sync_corporate_action_informational_closures(
    app: AppHandle,
    input: CorporateActionInformationalClosureInput,
) -> AppResult<CorporateActionInformationalClosureResult> {
    tauri::async_runtime::spawn_blocking(move || {
        let folder = resolve_active_database_folder(&app)?
            .ok_or_else(|| "Open a database before closing informational notices.".to_string())?;
        verify_import_lookup_database(&folder, &input.expected_database_path)?;
        super::super::connection_registry::with_connection_for_folder(
            &app,
            &folder,
            false,
            |connection| run_connection_transaction(connection, sync_informational_closures),
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn reopen_corporate_action_informational_closure(
    app: AppHandle,
    input: CorporateActionInformationalReopenInput,
) -> AppResult<CorporateActionImportRow> {
    if input.import_id <= 0 {
        return Err("Reopen requires a valid import ID.".to_string());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let folder = resolve_active_database_folder(&app)?
            .ok_or_else(|| "Open a database before reopening a closed notice.".to_string())?;
        verify_import_lookup_database(&folder, &input.expected_database_path)?;
        super::super::connection_registry::with_connection_for_folder(
            &app,
            &folder,
            false,
            |connection| {
                run_connection_transaction(connection, |connection| {
                    reopen_informational_closure(connection, input.import_id)
                })
            },
        )
    })
    .await
    .map_err(|error| error.to_string())?
}
