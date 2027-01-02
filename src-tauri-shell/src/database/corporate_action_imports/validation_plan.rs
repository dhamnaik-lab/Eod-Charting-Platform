//! The commands for the plan of a check and its steps.
use super::*;
use tauri::AppHandle;

pub use eod_plugin_india_ca::database::corporate_action_imports::validation_plan::*;

#[tauri::command]
pub async fn plan_corporate_action_validation(
    app: AppHandle,
    input: ValidationPlanInput,
) -> AppResult<ValidationPlan> {
    let folder = resolve_active_database_folder(&app)?
        .ok_or_else(|| "Open a database before planning validation.".to_string())?;
    verify_import_lookup_database(&folder, &input.expected_database_path)?;
    tauri::async_runtime::spawn_blocking(move || {
        let connection = open_read_only_connection_for_folder(&folder)?;
        plan(&connection, &folder, &input.import_ids, input.full_recheck)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn record_corporate_action_validation_checkpoints(
    app: AppHandle,
    input: ValidationPlanInput,
) -> AppResult<ValidationCheckpointResult> {
    tauri::async_runtime::spawn_blocking(move || {
        let folder = resolve_active_database_folder(&app)?
            .ok_or_else(|| "Open a database before recording validation.".to_string())?;
        verify_import_lookup_database(&folder, &input.expected_database_path)?;
        super::super::connection_registry::with_connection_for_folder(
            &app,
            &folder,
            false,
            |connection| {
                run_connection_transaction(connection, |c| record(c, &folder, &input.import_ids))
            },
        )
    })
    .await
    .map_err(|error| error.to_string())?
}
