//! The command for the history of NSE identity updates.
use super::*;
use tauri::AppHandle;

pub use eod_plugin_india_ca::database::nse_identity_imports::apply_reporting::*;

#[tauri::command]
pub async fn list_nse_identity_apply_history(app: AppHandle) -> AppResult<Vec<serde_json::Value>> {
    tauri::async_runtime::spawn_blocking(move || {
        let folder =
            super::super::connection_registry::peek_active_database_folder_read_only(&app)?
                .ok_or("Open a database to read identity apply history.")?;
        let connection = super::super::open_read_only_connection_for_folder(&folder)?;
        read_history(&connection)
    })
    .await
    .map_err(|e| e.to_string())?
}
