use rusqlite::{params, OptionalExtension};
use tauri::AppHandle;

use crate::bhavcopy::ingestion::open_database_connection;
use crate::bhavcopy::types::*;
use crate::database::get_active_database_file_path;

pub use eod_plugin_india_bhavcopy::config::{
    default_settings, merge_settings_with_defaults, normalize_batch_config,
    normalize_excluded_series, normalize_settings, validate_url_overrides, SETTINGS_KEY,
};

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
    let stored = connection
        .query_row(
            "
              SELECT value
              FROM settings
              WHERE key = ?
            ",
            params![SETTINGS_KEY],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(|error| error.to_string())?;

    Ok(stored
        .as_deref()
        .and_then(|raw| serde_json::from_str::<StoredBhavcopySettings>(raw).ok())
        .map(merge_settings_with_defaults)
        .unwrap_or_else(default_settings))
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
    let normalized = normalize_settings(settings);
    validate_url_overrides(&normalized)?;
    let raw = serde_json::to_string(&normalized).map_err(|error| error.to_string())?;
    connection
        .execute(
            "
              INSERT INTO settings (key, value, updated_at)
              VALUES (?, ?, datetime('now'))
              ON CONFLICT(key) DO UPDATE SET
                value = excluded.value,
                updated_at = excluded.updated_at
            ",
            params![SETTINGS_KEY, raw],
        )
        .map_err(|error| error.to_string())?;

    Ok(OperationResult { success: true })
}
