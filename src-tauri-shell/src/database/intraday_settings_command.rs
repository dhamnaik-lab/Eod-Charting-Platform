// The desktop commands of the Intraday settings dialog (IEOD-01, phase I6),
// of a symbol's price step for range bars (phase I8), and of the spike
// filter, the rebuild of bars and the delete of a symbol's intraday data
// (`intraday_maintenance.rs`).
//
// Thin wrappers, like the commands of the intraday import: they find the
// active database, open a connection of their own and call
// `intraday_settings_store.rs`, `intraday_range.rs` or
// `intraday_maintenance.rs`, which hold everything they decide.

use tauri::AppHandle;

use super::connection_registry::{open_connection_for_folder, resolve_active_database_folder};
use super::data_source::hours_changed;
use super::intraday_maintenance::{
    delete_intraday_data as delete_stored_data, get_intraday_spike_filter as read_spike_filter,
    read_intraday_stored_data, rebuild_intraday_bars as rebuild_bars,
    save_intraday_spike_filter as store_spike_filter, DeleteIntradayDataInput,
    DeleteIntradayDataResult, IntradayBarRebuildResult, IntradayMaintenanceInput,
    IntradaySpikeFilterResult, IntradayStoredData, IntradayStoredDataInput,
    SaveIntradaySpikeFilterInput,
};
use super::intraday_range::{
    get_intraday_price_step as read_price_step, save_intraday_price_step as store_price_step,
    IntradayPriceStepInput, IntradayPriceStepResult, SaveIntradayPriceStepInput,
};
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
        let saved = store_settings(
            &folder_path,
            &connection,
            &input,
            crate::runtime::pc_utc_offset_minutes(),
        );
        // Also after an error: the settings can be stored, and only the daily
        // files not be in line with them yet.
        let told = hours_changed(&app, &folder_path, &connection);
        let saved = saved?;
        told?;
        Ok(saved)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Reads one symbol's price step for range bars and the step its newest
/// stored day of trades suggests. Nothing is written.
#[tauri::command]
pub async fn get_intraday_price_step(
    app: AppHandle,
    input: IntradayPriceStepInput,
) -> AppResult<IntradayPriceStepResult> {
    tauri::async_runtime::spawn_blocking(move || {
        let folder_path =
            resolve_active_database_folder(&app)?.ok_or_else(|| NO_DATABASE.to_string())?;
        // `false`: a read never creates a database.
        let connection = open_connection_for_folder(&folder_path, false)?;
        read_price_step(&folder_path, &connection, &input)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Stores or removes one symbol's price step. No tick file and no bar file
/// changes: range bars are built when a chart reads them.
#[tauri::command]
pub async fn save_intraday_price_step(
    app: AppHandle,
    input: SaveIntradayPriceStepInput,
) -> AppResult<IntradayPriceStepResult> {
    tauri::async_runtime::spawn_blocking(move || {
        let folder_path =
            resolve_active_database_folder(&app)?.ok_or_else(|| NO_DATABASE.to_string())?;
        // `false`: saving a price step never creates a database.
        let connection = open_connection_for_folder(&folder_path, false)?;
        store_price_step(&folder_path, &connection, &input)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Reads the spike filter of the database. Nothing is written.
#[tauri::command]
pub async fn get_intraday_spike_filter(
    app: AppHandle,
    input: IntradayMaintenanceInput,
) -> AppResult<IntradaySpikeFilterResult> {
    tauri::async_runtime::spawn_blocking(move || {
        let folder_path =
            resolve_active_database_folder(&app)?.ok_or_else(|| NO_DATABASE.to_string())?;
        // `false`: a read never creates a database.
        let connection = open_connection_for_folder(&folder_path, false)?;
        read_spike_filter(&connection, &input)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Stores the spike filter and builds the 1-minute bars again where they
/// were built with another setting. No tick file changes.
#[tauri::command]
pub async fn save_intraday_spike_filter(
    app: AppHandle,
    input: SaveIntradaySpikeFilterInput,
) -> AppResult<IntradayBarRebuildResult> {
    tauri::async_runtime::spawn_blocking(move || {
        let folder_path =
            resolve_active_database_folder(&app)?.ok_or_else(|| NO_DATABASE.to_string())?;
        // `false`: saving a setting never creates a database.
        let connection = open_connection_for_folder(&folder_path, false)?;
        store_spike_filter(
            &folder_path,
            &connection,
            &input,
            crate::runtime::pc_utc_offset_minutes(),
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Brings every 1-minute bar file and built daily file in line with the
/// ticks and the settings. No tick file changes.
#[tauri::command]
pub async fn rebuild_intraday_bars(
    app: AppHandle,
    input: IntradayMaintenanceInput,
) -> AppResult<IntradayBarRebuildResult> {
    tauri::async_runtime::spawn_blocking(move || {
        let folder_path =
            resolve_active_database_folder(&app)?.ok_or_else(|| NO_DATABASE.to_string())?;
        // `false`: a rebuild never creates a database.
        let connection = open_connection_for_folder(&folder_path, false)?;
        rebuild_bars(
            &folder_path,
            &connection,
            &input,
            crate::runtime::pc_utc_offset_minutes(),
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Reads what intraday data one symbol has stored. Nothing is written.
#[tauri::command]
pub async fn get_intraday_stored_data(
    app: AppHandle,
    input: IntradayStoredDataInput,
) -> AppResult<IntradayStoredData> {
    tauri::async_runtime::spawn_blocking(move || {
        let folder_path =
            resolve_active_database_folder(&app)?.ok_or_else(|| NO_DATABASE.to_string())?;
        // `false`: a read never creates a database.
        let connection = open_connection_for_folder(&folder_path, false)?;
        read_intraday_stored_data(&folder_path, &connection, &input)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Deletes the intraday data of one symbol, after the symbol was typed
/// again. The daily files in `eod_data/` are not touched.
#[tauri::command]
pub async fn delete_intraday_data(
    app: AppHandle,
    input: DeleteIntradayDataInput,
) -> AppResult<DeleteIntradayDataResult> {
    tauri::async_runtime::spawn_blocking(move || {
        let folder_path =
            resolve_active_database_folder(&app)?.ok_or_else(|| NO_DATABASE.to_string())?;
        // `false`: a delete never creates a database.
        let connection = open_connection_for_folder(&folder_path, false)?;
        delete_stored_data(&folder_path, &connection, &input)
    })
    .await
    .map_err(|error| error.to_string())?
}
