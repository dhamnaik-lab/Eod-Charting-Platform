//! The commands for the names and codes of BSE. The plugin does the work.
use super::*;
use crate::feed_host::AppFeedHost;
use eod_plugin_india_ca::database::bse_identity_imports::apply_reporting::{
    apply_reviewed, progress,
};
use eod_plugin_india_ca::database::official_source_urls::load_official_source_urls;
use tauri::AppHandle;

pub mod apply_reporting;
#[cfg(all(test, windows))]
mod browser_proof;
pub mod name_history;
pub use apply_reporting::list_bse_identity_apply_history;
pub use eod_plugin_india_ca::database::bse_identity_imports::*;
pub use name_history::{
    apply_bse_name_history, get_bse_name_history_report, list_bse_name_history_runs,
    preview_bse_name_history, refresh_bse_name_history,
};

#[tauri::command]
pub async fn download_bse_current_universe_master(
    app: AppHandle,
) -> AppResult<BseCurrentUniverseMasterDownloadResult> {
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let folder_path = resolve_active_database_folder(&app_handle)?.ok_or_else(|| {
            "Open a database before downloading the BSE current master.".to_string()
        })?;
        let connection = open_connection_for_folder(&folder_path, false)?;
        let urls = load_official_source_urls(Some(&connection))?;
        master_transport::download(&AppFeedHost(app_handle), &folder_path, &urls)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn preview_bse_current_universe_sync(
    app: AppHandle,
    input: BseCurrentUniverseSyncInput,
) -> AppResult<BseCurrentUniverseSyncResult> {
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let folder_path = resolve_active_database_folder(&app_handle)?.ok_or_else(|| {
            "Open a database before previewing the BSE current-symbol sync.".to_string()
        })?;
        let connection = open_connection_for_folder(&folder_path, false)?;
        preview_bse_current_universe_sync_internal(&connection, &input)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn apply_bse_current_universe_sync(
    app: AppHandle,
    input: BseCurrentUniverseApplyInput,
    operation_id: Option<String>,
) -> AppResult<BseCurrentUniverseSyncResult> {
    tauri::async_runtime::spawn_blocking(move || {
        let folder = resolve_active_database_folder(&app)?
            .ok_or("Open a database before applying BSE changes.")?;
        apply_reporting::check_database_path(&folder, &input.expected_database_path)?;
        let permit = super::try_acquire_corporate_action_manual_operation()?;
        let connection = open_connection_for_folder(&folder, false)?;
        let report = |progress: super::IdentityApplyProgress| {
            if let Some(id) = &operation_id {
                let _ = app.emit(
                    "identity:apply-progress",
                    serde_json::json!({
                        "operationId": id, "databasePath": folder, "progress": progress
                    }),
                );
            }
        };
        let action = "apply reviewed identity";
        let scope = &input.expected_plan_sha256;
        let grant = crate::plugin_host::issue_explicit_approval_grant(scope, action)
            .map_err(|error| error.to_string())?;
        let ledger = super::adjustment_ledger_host::AdjustmentLedgerHost::new(
            &folder,
            &connection,
            &permit,
            scope,
            action,
        );
        let mut result = ledger.execute(&grant, || apply_reviewed(&connection, &input, &report))?;
        report(progress("refreshing", 0, 0));
        let refresh = (|| -> AppResult<()> {
            invalidate_cached_db_stats(&app, &folder)?;
            let snapshot = get_app_snapshot_internal(
                &app,
                Some(&SnapshotOptions {
                    include_stats: Some(false),
                    include_watchlists: Some(false),
                }),
            )?;
            emit_database_changed(&app, &snapshot)
        })();
        if let Err(error) = refresh {
            result.refresh_warning = Some(error);
        }
        Ok(result)
    })
    .await
    .map_err(|error| error.to_string())?
}
