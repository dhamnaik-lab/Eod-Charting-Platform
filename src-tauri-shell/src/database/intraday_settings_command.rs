// The desktop commands of the Intraday settings dialog (IEOD-01, phase I6).
//
// Thin wrappers, like the commands of the intraday import: they find the
// active database, open a connection of their own and call
// `intraday_settings_store.rs`, which holds everything they decide.

use tauri::AppHandle;

use super::connection_registry::{open_connection_for_folder, resolve_active_database_folder};
use super::intraday_settings_store::{
    get_intraday_settings as read_settings, save_intraday_settings as store_settings,
    IntradaySettingsInput, IntradaySettingsResult, SaveIntradaySettingsInput,
    SaveIntradaySettingsResult,
};
use super::AppResult;

const NO_DATABASE: &str = "Open a database before changing Intraday settings.";

/// Reads the Intraday settings of the database or of one exchange name.
/// Nothing is written.
#[tauri::command]
pub async fn get_intraday_settings(
    app: AppHandle,
    input: IntradaySettingsInput,
) -> AppResult<IntradaySettingsResult> {
    tauri::async_runtime::spawn_blocking(move || {
        let folder_path =
            resolve_active_database_folder(&app)?.ok_or_else(|| NO_DATABASE.to_string())?;
        // `false`: a read never creates a database.
        let connection = open_connection_for_folder(&folder_path, false)?;
        read_settings(&connection, &input, crate::runtime::pc_utc_offset_minutes())
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Stores the Intraday settings and brings the daily files built from
/// intraday data in line with them.
#[tauri::command]
pub async fn save_intraday_settings(
    app: AppHandle,
    input: SaveIntradaySettingsInput,
) -> AppResult<SaveIntradaySettingsResult> {
    tauri::async_runtime::spawn_blocking(move || {
        let folder_path =
            resolve_active_database_folder(&app)?.ok_or_else(|| NO_DATABASE.to_string())?;
        // `false`: saving settings never creates a database.
        let connection = open_connection_for_folder(&folder_path, false)?;
        store_settings(
            &folder_path,
            &connection,
            &input,
            crate::runtime::pc_utc_offset_minutes(),
        )
    })
    .await
    .map_err(|error| error.to_string())?
}
