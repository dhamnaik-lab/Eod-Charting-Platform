//! The commands that repair dates stored twice.
use super::*;
use tauri::AppHandle;

pub use eod_plugin_india_ca::database::duplicate_date_repair::*;

#[tauri::command]
pub async fn preview_legacy_duplicate_date_repair(
    app: AppHandle,
) -> AppResult<DuplicateDateRepairReport> {
    tauri::async_runtime::spawn_blocking(move || {
        let folder = resolve_active_database_folder(&app)?
            .ok_or_else(|| "Open a database before checking duplicate dates.".to_string())?;
        preview_in_folder(&folder)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn apply_legacy_duplicate_date_repair(
    app: AppHandle,
    input: ApplyDuplicateDateRepairInput,
) -> AppResult<DuplicateDateRepairReport> {
    tauri::async_runtime::spawn_blocking(move || {
        let folder = resolve_active_database_folder(&app)?
            .ok_or_else(|| "Open a database before repairing duplicate dates.".to_string())?;
        let _permit =
            try_acquire_price_store_operation(PriceStoreOperationKind::LegacyDuplicateRepair)?;
        let report = apply_in_folder(&folder, &input)?;
        invalidate_cached_db_stats(&app, &folder)?;
        let snapshot = get_app_snapshot_internal(
            &app,
            Some(&SnapshotOptions {
                include_stats: Some(false),
                include_watchlists: Some(false),
            }),
        )?;
        emit_database_changed(&app, &snapshot)?;
        Ok(report)
    })
    .await
    .map_err(|error| error.to_string())?
}
