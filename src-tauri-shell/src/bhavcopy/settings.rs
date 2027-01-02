use tauri::AppHandle;

use crate::bhavcopy::types::*;
use crate::database::bar_batch_ingestion::open_database_connection;
use crate::database::get_active_database_file_path;

pub use eod_plugin_india_bhavcopy::config::{
    default_settings, merge_settings_with_defaults, normalize_batch_config,
    normalize_excluded_series, normalize_settings, validate_url_overrides, SETTINGS_KEY,
};

use eod_plugin_india_bhavcopy::settings_store::{load_settings, save_settings};

#[tauri::command]
pub fn get_bhavcopy_default_templates() -> BhavcopyDefaultTemplates {
    eod_plugin_india_bhavcopy::config::default_templates()
}

#[tauri::command]
pub async fn get_bhavcopy_settings(app: AppHandle) -> AppResult<BhavcopySettings> {
    crate::ui_thread::run_off_main_thread(move || get_bhavcopy_settings_blocking(app)).await
}

pub(crate) fn get_bhavcopy_settings_blocking(app: AppHandle) -> AppResult<BhavcopySettings> {
    let Some(database_file_path) = get_active_database_file_path(&app)? else {
        return Ok(default_settings());
    };
    let connection = open_database_connection(&database_file_path)?;
    load_settings(&connection)
}

#[tauri::command]
pub async fn save_bhavcopy_settings(
    app: AppHandle,
    settings: BhavcopySettings,
) -> AppResult<OperationResult> {
    crate::ui_thread::run_off_main_thread_write(move || {
        save_bhavcopy_settings_blocking(app, settings)
    })
    .await
}

pub(crate) fn save_bhavcopy_settings_blocking(
    app: AppHandle,
    settings: BhavcopySettings,
) -> AppResult<OperationResult> {
    let Some(database_file_path) = get_active_database_file_path(&app)? else {
        return Ok(OperationResult { success: true });
    };
    let connection = open_database_connection(&database_file_path)?;
    save_settings(&connection, settings)?;

    Ok(OperationResult { success: true })
}
