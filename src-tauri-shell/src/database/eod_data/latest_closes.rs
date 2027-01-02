//! The command for the newest closes of many symbols.
use tauri::AppHandle;

use super::{resolve_active_database_folder, with_connection_for_folder, AppResult};
use crate::database::symbol_search::newest_dates_by_exchange;

pub use eod_core::database::eod_data::latest_closes::*;

#[tauri::command]
pub async fn get_latest_closes(
    app: AppHandle,
    input: LatestClosesInput,
) -> AppResult<LatestClosesResult> {
    check_input(&input)?;
    tauri::async_runtime::spawn_blocking(move || {
        let folder = resolve_active_database_folder(&app)?
            .ok_or_else(|| "No active database".to_string())?;
        let mut rows = Vec::with_capacity(input.symbols.len());
        for item in &input.symbols {
            // The connection is let go after each symbol, so a chart that opens meanwhile does not wait for the list.
            rows.push(with_connection_for_folder(
                &app,
                &folder,
                false,
                |connection| Ok(read_row(&folder, connection, &input, item)),
            )?);
        }
        let newest = known_newest_dates(&folder, input.data_revision, || {
            newest_dates_by_exchange(&folder)
        });
        let newest = raised_by_rows(&folder, input.data_revision, newest, &rows);
        Ok(LatestClosesResult {
            rows,
            newest_dates: newest_dates_of(&input.symbols, &newest),
        })
    })
    .await
    .map_err(|error| error.to_string())?
}
