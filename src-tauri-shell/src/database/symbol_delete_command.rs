// The commands behind "Delete Symbol from Database..." of the side panel. The
// rules are in `symbol_delete.rs`.

use serde::Deserialize;
use tauri::AppHandle;

use super::broker_backfill_command::is_loading_into;
use super::connection_registry::open_connection_for_folder;
use super::data_source::seen_folder;
use super::live_feed_command::is_running;
use super::symbol_delete::{
    delete_symbol, read_symbol_delete, DeleteSymbolInput, SymbolDeletePreview,
};
use super::AppResult;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SymbolDeletePreviewInput {
    /// The database that the user saw.
    database_path: String,
    exchange: String,
    symbol: String,
}

/// Prices that come in would bring the symbol back, a part of them.
fn busy(database_path: &str) -> Option<String> {
    (is_running() || is_loading_into(database_path)).then(|| {
        "Prices are coming in. Choose Disconnect in Database Settings first, or stop the feed."
            .to_string()
    })
}

/// What a delete of the symbol would remove. Nothing is changed.
#[tauri::command]
pub async fn get_symbol_delete_preview(
    app: AppHandle,
    input: SymbolDeletePreviewInput,
) -> AppResult<SymbolDeletePreview> {
    crate::ui_thread::run_off_main_thread(move || {
        let folder = seen_folder(&app, &input.database_path)?;
        let connection = open_connection_for_folder(&folder, false)?;
        let busy = busy(&input.database_path);
        read_symbol_delete(&folder, &connection, &input.exchange, &input.symbol, busy)
    })
    .await
}

/// Deletes a symbol with its intraday prices, after it was typed again.
#[tauri::command]
pub async fn delete_database_symbol(app: AppHandle, input: DeleteSymbolInput) -> AppResult<()> {
    crate::ui_thread::run_off_main_thread_write(move || {
        let folder = seen_folder(&app, &input.database_path)?;
        let connection = open_connection_for_folder(&folder, false)?;
        let busy = busy(&input.database_path);
        delete_symbol(&folder, &connection, &input, busy)
    })
    .await
}
