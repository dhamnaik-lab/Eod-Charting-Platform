//! The commands for the adjusted price files. The core makes and checks them, and this module
//! passes that on.
use tauri::AppHandle;

use super::{
    explain_price_store_busy, open_connection_for_folder, open_read_only_connection_for_folder,
    resolve_active_database_folder, try_acquire_price_store_operation, AppResult,
    PriceStoreOperationKind,
};

pub use eod_core::database::adjusted_eod::*;

#[cfg(all(test, feature = "plugin-india-ca"))]
mod india_tests;

#[tauri::command]
pub async fn get_adjusted_eod_status(app: AppHandle) -> AppResult<AdjustedEodStatus> {
    crate::ui_thread::run_off_main_thread(move || get_adjusted_eod_status_blocking(app)).await
}

pub(crate) fn get_adjusted_eod_status_blocking(app: AppHandle) -> AppResult<AdjustedEodStatus> {
    let folder_path = resolve_active_database_folder(&app)?
        .ok_or_else(|| "Open a database before inspecting Adjusted EOD storage.".to_string())?;
    let connection = open_read_only_connection_for_folder(&folder_path)?;
    get_adjusted_eod_status_for_folder(&folder_path, &connection)
}

#[tauri::command]
pub async fn sync_adjusted_eod_store(app: AppHandle) -> AppResult<AdjustedEodSyncReport> {
    crate::ui_thread::run_off_main_thread_write(move || sync_adjusted_eod_store_blocking(app)).await
}

pub(crate) fn sync_adjusted_eod_store_blocking(app: AppHandle) -> AppResult<AdjustedEodSyncReport> {
    let folder_path = resolve_active_database_folder(&app)?
        .ok_or_else(|| "Open a database before syncing Adjusted EOD storage.".to_string())?;
    let _permit = try_acquire_price_store_operation(PriceStoreOperationKind::AdjustedStoreSync)
        .map_err(explain_price_store_busy)?;
    let connection = open_connection_for_folder(&folder_path, false)?;
    sync_adjusted_eod_for_folder(&folder_path, &connection, false)
}

#[tauri::command]
pub async fn rebuild_adjusted_eod_store(app: AppHandle) -> AppResult<AdjustedEodSyncReport> {
    crate::ui_thread::run_off_main_thread_write(move || rebuild_adjusted_eod_store_blocking(app))
        .await
}

pub(crate) fn rebuild_adjusted_eod_store_blocking(
    app: AppHandle,
) -> AppResult<AdjustedEodSyncReport> {
    let folder_path = resolve_active_database_folder(&app)?
        .ok_or_else(|| "Open a database before rebuilding Adjusted EOD storage.".to_string())?;
    let _permit = try_acquire_price_store_operation(PriceStoreOperationKind::AdjustedStoreSync)
        .map_err(explain_price_store_busy)?;
    let connection = open_connection_for_folder(&folder_path, false)?;
    sync_adjusted_eod_for_folder(&folder_path, &connection, true)
}

/// Retry targeted refreshes (CA-03B). With no targets it retries every
/// recorded pending refresh. It reads no approval and writes none.
#[tauri::command]
pub async fn retry_adjusted_eod_refresh(
    app: AppHandle,
    targets: Option<Vec<AdjustedEodTarget>>,
) -> AppResult<AdjustedEodRefreshReport> {
    crate::ui_thread::run_off_main_thread_write(move || {
        let folder_path = resolve_active_database_folder(&app)?
            .ok_or_else(|| "Open a database before refreshing Adjusted EOD storage.".to_string())?;
        let _permit = try_acquire_price_store_operation(PriceStoreOperationKind::AdjustedStoreSync)
            .map_err(explain_price_store_busy)?;
        let connection = open_connection_for_folder(&folder_path, false)?;
        retry_adjusted_eod_refresh_for_folder(&folder_path, &connection, targets)
    })
    .await
}

/// Read-only adjusted coverage for one instrument (CA-03C).
#[tauri::command]
pub async fn get_adjusted_eod_coverage(
    app: AppHandle,
    exchange: String,
    symbol: String,
) -> AppResult<AdjustedEodCoverage> {
    crate::ui_thread::run_off_main_thread(move || {
        let folder_path = resolve_active_database_folder(&app)?
            .ok_or_else(|| "Open a database before inspecting Adjusted EOD storage.".to_string())?;
        let connection = open_read_only_connection_for_folder(&folder_path)?;
        adjusted_eod_coverage_for_folder(&folder_path, &connection, &exchange, &symbol)
    })
    .await
}
