//! The command that lists the symbols whose days were built from minute prices.
use tauri::AppHandle;

use super::{resolve_active_database_folder, AppResult};
use crate::database::open_read_only_connection_for_folder;

pub use eod_core::database::eod_data::daily_source::*;

/// The targets of a scan that are read from built daily bars, so the window can say so.
/// Names come back as they were asked for.
#[tauri::command]
pub async fn list_built_daily_symbols(
    app: AppHandle,
    input: ListBuiltDailySymbolsInput,
) -> AppResult<Vec<BuiltDailySymbol>> {
    tauri::async_runtime::spawn_blocking(move || {
        let folder = resolve_active_database_folder(&app)?
            .ok_or_else(|| "No active database".to_string())?;
        let connection = open_read_only_connection_for_folder(&folder)?;
        built_daily_symbols(&folder, &connection, &input.targets)
    })
    .await
    .map_err(|error| error.to_string())?
}
