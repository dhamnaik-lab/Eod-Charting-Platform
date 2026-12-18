// The desktop command of the bounded intraday read (IEOD-01, phase I5).
//
// A thin wrapper, like `get_eod_data_raw`: it finds the active database, reads
// one page with `read_intraday_history` and sends it as raw bytes. The read
// itself and everything it decides live in `intraday_history.rs`.

use tauri::AppHandle;

use super::connection_registry::{resolve_active_database_folder, with_connection_for_folder};
use super::intraday_history::{
    encode_intraday_history_page, read_intraday_history, IntradayHistoryInput,
};
use super::AppResult;

/// Version 1 of the intraday history read: one symbol, one time frame, one
/// range of time, one page. The response layout is described at
/// `encode_intraday_history_page`.
#[tauri::command]
pub async fn get_intraday_history_raw(
    app: AppHandle,
    input: IntradayHistoryInput,
) -> AppResult<tauri::ipc::Response> {
    tauri::async_runtime::spawn_blocking(move || {
        let folder_path = resolve_active_database_folder(&app)?
            .ok_or_else(|| "No active database".to_string())?;
        // `false`: a read never creates a database.
        let page = with_connection_for_folder(&app, &folder_path, false, |connection| {
            read_intraday_history(&folder_path, connection, &input)
        })?;
        encode_intraday_history_page(&page).map(tauri::ipc::Response::new)
    })
    .await
    .map_err(|error| error.to_string())?
}
