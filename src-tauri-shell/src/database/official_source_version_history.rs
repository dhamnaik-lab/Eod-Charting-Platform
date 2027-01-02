//! The commands for the saved addresses of the official sources.
use super::*;
use tauri::AppHandle;

pub use eod_plugin_india_ca::database::official_source_version_history::*;

#[tauri::command]
pub async fn get_official_source_configuration_authority(
    app: AppHandle,
) -> AppResult<OfficialSourceConfigurationAuthority> {
    crate::ui_thread::run_off_main_thread(move || {
        get_official_source_configuration_authority_blocking(app)
    })
    .await
}

pub(crate) fn get_official_source_configuration_authority_blocking(
    app: AppHandle,
) -> AppResult<OfficialSourceConfigurationAuthority> {
    with_active_connection(&app, read_official_source_configuration_authority)?
        .ok_or_else(|| "Open a database before reading official source authority.".to_string())
}

#[tauri::command]
pub async fn save_official_source_urls_reviewed(
    app: AppHandle,
    input: SaveOfficialSourceUrlsReviewedInput,
) -> AppResult<SaveOfficialSourceUrlsReviewedResult> {
    crate::ui_thread::run_off_main_thread_write(move || {
        save_official_source_urls_reviewed_blocking(app, input)
    })
    .await
}

pub(crate) fn save_official_source_urls_reviewed_blocking(
    app: AppHandle,
    input: SaveOfficialSourceUrlsReviewedInput,
) -> AppResult<SaveOfficialSourceUrlsReviewedResult> {
    with_active_connection(&app, |connection| {
        save_official_source_urls_reviewed_internal(connection, &input, false)
    })?
    .ok_or_else(|| "Open a database before changing source URLs.".to_string())
}
