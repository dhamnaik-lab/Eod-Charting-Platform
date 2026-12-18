// The desktop commands of the intraday CSV import (IEOD-01, import dialog).
//
// Thin wrappers, like `get_intraday_history_raw`: they find the active
// database, open a connection of their own and call `intraday_import_api.rs`,
// which holds everything they decide. An import can run for minutes, so it
// does not hold the connection the charts read with.

use serde::Serialize;
use tauri::{AppHandle, Emitter};

use super::connection_registry::{open_connection_for_folder, resolve_active_database_folder};
use super::intraday_import_api::{
    preview_intraday_csv as read_intraday_csv_preview, run_intraday_csv_import,
    IntradayCsvImportInput, IntradayCsvImportResult, IntradayCsvPreviewInput,
    IntradayCsvPreviewResult, INTRADAY_IMPORT_PROGRESS_EVENT, INTRADAY_IMPORT_SLOT,
};
use super::AppResult;

const NO_DATABASE: &str = "Open a database before importing intraday data.";

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CancelIntradayCsvImportResult {
    /// False when no intraday import was running.
    pub cancelled: bool,
}

/// Reads the first rows of a tick or 1-minute bar CSV file as they would be
/// stored. Nothing is written.
#[tauri::command]
pub async fn preview_intraday_csv(
    app: AppHandle,
    input: IntradayCsvPreviewInput,
) -> AppResult<IntradayCsvPreviewResult> {
    tauri::async_runtime::spawn_blocking(move || {
        let folder_path =
            resolve_active_database_folder(&app)?.ok_or_else(|| NO_DATABASE.to_string())?;
        // `false`: a preview never creates a database.
        let connection = open_connection_for_folder(&folder_path, false)?;
        read_intraday_csv_preview(&connection, &input)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Imports one tick or 1-minute bar CSV file into the active database. One
/// import runs at a time. Progress is sent as `intraday-import:progress`.
#[tauri::command]
pub async fn import_intraday_csv(
    app: AppHandle,
    input: IntradayCsvImportInput,
) -> AppResult<IntradayCsvImportResult> {
    tauri::async_runtime::spawn_blocking(move || {
        let ticket = INTRADAY_IMPORT_SLOT.begin()?;
        let folder_path =
            resolve_active_database_folder(&app)?.ok_or_else(|| NO_DATABASE.to_string())?;
        // `false`: an import never creates a database.
        let connection = open_connection_for_folder(&folder_path, false)?;
        run_intraday_csv_import(
            &folder_path,
            &connection,
            &input,
            ticket.cancel_flag(),
            &mut |progress| {
                let _ = app.emit(INTRADAY_IMPORT_PROGRESS_EVENT, *progress);
            },
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Asks the running intraday import to stop. It stops while it reads or
/// prepares, and the store is then unchanged; once it saves, it runs to its end.
#[tauri::command]
pub fn cancel_intraday_csv_import() -> AppResult<CancelIntradayCsvImportResult> {
    Ok(CancelIntradayCsvImportResult {
        cancelled: INTRADAY_IMPORT_SLOT.cancel(),
    })
}
