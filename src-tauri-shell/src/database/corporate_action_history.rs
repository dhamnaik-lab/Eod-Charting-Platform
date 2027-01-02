//! The commands for the kept reports of the Corporate Actions checks.
use super::*;
use eod_plugin_india_ca::corporate_action_history::CorporateActionValidationReportSaveInput;
use tauri::AppHandle;

pub use eod_plugin_india_ca::database::corporate_action_history::*;

#[tauri::command]
pub async fn save_corporate_action_validation_report(
    app: AppHandle,
    input: CorporateActionValidationReportSaveInput,
) -> AppResult<CorporateActionValidationReportSaveResult> {
    let folder_path = resolve_active_database_folder(&app)?
        .ok_or_else(|| "Open a database before saving Corporate Actions history.".to_string())?;
    verify_database_path(&folder_path, &input.expected_database_path)?;
    tauri::async_runtime::spawn_blocking(move || {
        let connection = open_connection_for_folder(&folder_path, false)?;
        persist_validation_report_in_connection(&connection, &input, env!("CARGO_PKG_VERSION"))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn list_corporate_action_activity_runs(
    app: AppHandle,
    input: Option<CorporateActionActivityRunListInput>,
) -> AppResult<CorporateActionActivityRunListResult> {
    let folder_path = resolve_active_database_folder(&app)?
        .ok_or_else(|| "Open a database before reading Corporate Actions history.".to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        let connection = open_read_only_connection_for_folder(&folder_path)?;
        list_activity_runs_in_connection(&connection, input.as_ref())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn list_corporate_action_validation_report_items(
    app: AppHandle,
    input: CorporateActionValidationReportItemListInput,
) -> AppResult<CorporateActionValidationReportItemListResult> {
    let folder_path = resolve_active_database_folder(&app)?
        .ok_or_else(|| "Open a database before reading Corporate Actions history.".to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        let connection = open_read_only_connection_for_folder(&folder_path)?;
        list_report_items_in_connection(&connection, &input)
    })
    .await
    .map_err(|error| error.to_string())?
}
