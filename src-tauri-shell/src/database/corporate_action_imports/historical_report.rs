//! The command for the report over the whole history.
use super::*;
use eod_plugin_india_ca::database::corporate_action_imports::reconciliation_preflight::{
    expected_context_path, open_validated_read_only, validate_database_path,
};
use tauri::AppHandle;

pub use eod_plugin_india_ca::database::corporate_action_imports::historical_report::*;

pub(super) async fn preview(app: AppHandle, expected: String) -> AppResult<HistoricalReport> {
    tauri::async_runtime::spawn_blocking(move || {
        use crate::database::peek_active_database_folder_read_only as active;
        let folder =
            active(&app)?.ok_or("Open the database before running historical reconciliation.")?;
        let context = expected_context_path(&folder, &expected).map_err(|(_, message)| message)?;
        let db = validate_database_path(&folder)?;
        // The details of this build, as the window of the app shows them too.
        let build =
            serde_json::from_str(include_str!("../../../gen/build-info.json")).unwrap_or_default();
        let result = report(&open_validated_read_only(&db)?, &folder, context, build)?;
        if active(&app)?.as_ref() != Some(&folder) || validate_database_path(&folder)? != db {
            return Err("Database changed. Run historical reconciliation again.".into());
        }
        Ok(result)
    })
    .await
    .map_err(|e| e.to_string())?
}
