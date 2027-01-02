//! The command for the history of BSE identity updates.
use super::*;
use tauri::AppHandle;

pub use eod_plugin_india_ca::database::bse_identity_imports::apply_reporting::*;

#[tauri::command]
pub async fn list_bse_identity_apply_history(app: AppHandle) -> AppResult<Vec<serde_json::Value>> {
    tauri::async_runtime::spawn_blocking(move || {
        let folder = super::super::peek_active_database_folder_read_only(&app)?
            .ok_or("Open a database to read BSE apply history.")?;
        let connection = super::super::open_read_only_connection_for_folder(&folder)?;
        read_history(&connection)
    })
    .await
    .map_err(|error| error.to_string())?
}
