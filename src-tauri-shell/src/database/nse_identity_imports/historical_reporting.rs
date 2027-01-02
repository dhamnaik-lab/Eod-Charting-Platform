//! The commands for the reports of past NSE identity updates.
use super::*;
use tauri::AppHandle;

pub use eod_plugin_india_ca::database::nse_identity_imports::historical_reporting::*;

#[tauri::command]
pub async fn list_nse_historical_identity_apply_history(
    app: AppHandle,
) -> AppResult<serde_json::Value> {
    tauri::async_runtime::spawn_blocking(move || {
        let folder =
            super::super::connection_registry::peek_active_database_folder_read_only(&app)?
                .ok_or("Open a database to read historical apply history.")?;
        let connection = super::super::open_read_only_connection_for_folder(&folder)?;
        read_history(&connection)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn get_nse_historical_identity_apply_report(
    app: AppHandle,
    run_id: String,
) -> AppResult<serde_json::Value> {
    tauri::async_runtime::spawn_blocking(move || {
        let folder =
            super::super::connection_registry::peek_active_database_folder_read_only(&app)?
                .ok_or("Open a database to read the saved report.")?;
        let connection = super::super::open_read_only_connection_for_folder(&folder)?;
        read_report(&connection, &run_id)
    })
    .await
    .map_err(|e| e.to_string())?
}
