//! The command that checks the official sources.
use super::*;
use eod_plugin_india_ca::database::official_source_urls::load_official_source_urls;
use tauri::AppHandle;

pub use eod_plugin_india_ca::database::official_source_health::*;

#[tauri::command]
pub async fn assess_identity_official_source_health(
    app: AppHandle,
) -> AppResult<OfficialSourceHealthReport> {
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let folder_path = resolve_active_database_folder(&app_handle)?
            .ok_or_else(|| "Open a database before checking Official Source Health.".to_string())?;
        let connection = open_read_only_connection_for_folder(&folder_path)?;
        let urls = load_official_source_urls(Some(&connection))?;
        assess_official_source_health_with_diagnostics(
            &urls,
            Some(&folder_path.join("reference-data")),
        )
    })
    .await
    .map_err(|error| error.to_string())?
}
