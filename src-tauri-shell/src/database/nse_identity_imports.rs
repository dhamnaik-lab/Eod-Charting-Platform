//! The commands for the names and ISINs of NSE. The plugin does the work.
use super::*;
use eod_plugin_india_ca::database::nse_identity_imports::apply_reporting::apply_reviewed;
use eod_plugin_india_ca::database::nse_identity_imports::historical_reporting::progress;
use eod_plugin_india_ca::database::official_source_urls::load_official_source_urls;
use tauri::AppHandle;

pub mod apply_reporting;
pub mod historical_reporting;
pub use apply_reporting::list_nse_identity_apply_history;
pub use eod_plugin_india_ca::database::nse_identity_imports::*;
pub use historical_reporting::{
    get_nse_historical_identity_apply_report, list_nse_historical_identity_apply_history,
};

/// The tests of the app stay off the network, as the plugin's own tests do.
#[cfg(test)]
pub(crate) fn download_ca_symbol_change_source(
    _connection: &rusqlite::Connection,
) -> AppResult<(String, Vec<u8>)> {
    Err("NSE current master CSV download is not available in tests.".to_string())
}

#[tauri::command]
pub async fn preview_nse_historical_identity_archive(
    app: AppHandle,
    input: NseHistoricalIdentityPreviewInput,
) -> AppResult<NseHistoricalIdentityResult> {
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let folder_path = resolve_active_database_folder(&app_handle)?.ok_or_else(|| {
            "Open a database before previewing NSE historical identity.".to_string()
        })?;
        let connection = open_connection_for_folder(&folder_path, false)?;
        let managed_root = resolve_managed_nse_identity_root(&folder_path);
        let archive_root =
            resolve_nse_historical_identity_archive_root(&input, Some(&managed_root))?;
        let resolved_input = NseHistoricalIdentityPreviewInput {
            archive_root_path: Some(archive_root.display().to_string()),
        };
        preview_nse_historical_identity_archive_internal(&connection, &resolved_input)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn apply_nse_historical_identity_archive(
    app: AppHandle,
    input: NseHistoricalIdentityApplyInput,
    operation_id: Option<String>,
    expected_database_path: Option<String>,
) -> AppResult<NseHistoricalIdentityResult> {
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let folder_path = resolve_active_database_folder(&app_handle)?.ok_or_else(|| {
            "Open a database before applying NSE historical identity.".to_string()
        })?;
        super::check_identity_reviewed_database_path(
            &folder_path,
            expected_database_path.as_deref().unwrap_or(""),
        )?;
        let permit = super::try_acquire_corporate_action_manual_operation()?;
        let connection = open_connection_for_folder(&folder_path, false)?;
        let managed_root = resolve_managed_nse_identity_root(&folder_path);
        let archive_root = resolve_nse_historical_identity_archive_root(
            &NseHistoricalIdentityPreviewInput {
                archive_root_path: input.archive_root_path.clone(),
            },
            Some(&managed_root),
        )?;
        let resolved_input = NseHistoricalIdentityApplyInput {
            archive_root_path: Some(archive_root.display().to_string()),
            expected_plan_sha256: input.expected_plan_sha256.clone(),
        };
        let report = |progress: apply_reporting::IdentityApplyProgress| {
            if let Some(id) = &operation_id { let _ = app_handle.emit("identity:historical-progress", serde_json::json!({"operationId":id,"databasePath":folder_path,"progress":progress})); }
        };
        let action = "apply reviewed identity";
        let scope = &input.expected_plan_sha256;
        let grant = crate::plugin_host::issue_explicit_approval_grant(scope, action)
            .map_err(|error| error.to_string())?;
        let ledger = super::adjustment_ledger_host::AdjustmentLedgerHost::new(
            &folder_path, &connection, &permit, scope, action,
        );
        let mut result = ledger.execute(&grant, || {
            apply_nse_historical_identity_archive_with_progress(&connection, &resolved_input, &report)
        })?;
        report(progress("refreshing",0,0));
        let refresh = (|| -> AppResult<()> {
        invalidate_cached_db_stats(&app_handle, &folder_path)?;
        let snapshot = get_app_snapshot_internal(
            &app_handle,
            Some(&SnapshotOptions {
                include_stats: Some(false),
                include_watchlists: Some(false),
            }),
        )?;
        emit_database_changed(&app_handle, &snapshot)?;
        Ok(())
        })();
        if let Err(error) = refresh { result.refresh_warning = Some(error); }
        Ok::<NseHistoricalIdentityResult, String>(result)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn preview_nse_current_universe_sync(
    app: AppHandle,
    input: NseCurrentUniverseSyncInput,
) -> AppResult<NseCurrentUniverseSyncResult> {
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let folder_path = resolve_active_database_folder(&app_handle)?.ok_or_else(|| {
            "Open a database before previewing the NSE current-symbol sync.".to_string()
        })?;
        let connection = open_connection_for_folder(&folder_path, false)?;
        let managed_root = resolve_managed_nse_identity_root(&folder_path);
        preview_nse_current_universe_sync_internal(&connection, &input, Some(&managed_root))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn apply_nse_current_universe_sync(
    app: AppHandle,
    input: NseCurrentUniverseApplyInput,
    operation_id: Option<String>,
    expected_database_path: Option<String>,
) -> AppResult<NseCurrentUniverseSyncResult> {
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let folder_path = resolve_active_database_folder(&app_handle)?.ok_or_else(|| {
            "Open a database before applying the NSE current-symbol sync.".to_string()
        })?;
        super::check_identity_reviewed_database_path(
            &folder_path,
            expected_database_path.as_deref().unwrap_or(""),
        )?;
        let permit = super::try_acquire_corporate_action_manual_operation()?;
        let connection = open_connection_for_folder(&folder_path, false)?;

        let managed_root = resolve_managed_nse_identity_root(&folder_path);
        let report = |progress: apply_reporting::IdentityApplyProgress| {
            if let Some(id) = &operation_id {
                let _ = app_handle.emit(
                    "identity:apply-progress",
                    serde_json::json!({
                        "operationId": id, "databasePath": folder_path, "progress": progress
                    }),
                );
            }
        };
        let action = "apply reviewed identity";
        let scope = &input.expected_plan_sha256;
        let grant = crate::plugin_host::issue_explicit_approval_grant(scope, action)
            .map_err(|error| error.to_string())?;
        let ledger = super::adjustment_ledger_host::AdjustmentLedgerHost::new(
            &folder_path,
            &connection,
            &permit,
            scope,
            action,
        );
        let mut result = ledger.execute(&grant, || {
            apply_reviewed(&connection, &input, Some(&managed_root), &report)
        })?;
        report(apply_reporting::IdentityApplyProgress {
            stage: "refreshing",
            processed: 0,
            total: 0,
            percent: Some(100),
        });
        // A refresh error after commit must not be reported as a failed apply.
        let refresh = (|| -> AppResult<()> {
            invalidate_cached_db_stats(&app_handle, &folder_path)?;
            let snapshot = get_app_snapshot_internal(
                &app_handle,
                Some(&SnapshotOptions {
                    include_stats: Some(false),
                    include_watchlists: Some(false),
                }),
            )?;
            emit_database_changed(&app_handle, &snapshot)?;
            Ok(())
        })();
        if let Err(error) = refresh {
            result.refresh_warning = Some(error);
        }
        Ok::<NseCurrentUniverseSyncResult, String>(result)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn download_nse_delisted_workbook(
    app: AppHandle,
) -> AppResult<NseDelistedWorkbookDownloadResult> {
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let folder_path = resolve_active_database_folder(&app_handle)?.ok_or_else(|| {
            "Open a database before downloading the NSE delisted workbook.".to_string()
        })?;
        let connection = open_connection_for_folder(&folder_path, false)?;
        let urls = load_official_source_urls(Some(&connection))?;
        let managed_root = resolve_managed_nse_identity_root(&folder_path);
        download_nse_delisted_workbook_internal(&managed_root, &urls)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn download_nse_current_universe_master(
    app: AppHandle,
) -> AppResult<NseCurrentUniverseMasterDownloadResult> {
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let folder_path = resolve_active_database_folder(&app_handle)?.ok_or_else(|| {
            "Open a database before downloading the NSE current master.".to_string()
        })?;
        let connection = open_connection_for_folder(&folder_path, false)?;
        let urls = load_official_source_urls(Some(&connection))?;
        let managed_root = resolve_managed_nse_identity_root(&folder_path);
        download_nse_current_universe_master_internal(&managed_root, &urls)
    })
    .await
    .map_err(|error| error.to_string())?
}
