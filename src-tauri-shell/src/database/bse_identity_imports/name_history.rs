//! The commands for the former names of BSE companies.
use super::*;
use rusqlite::OptionalExtension;
use tauri::AppHandle;

pub use eod_plugin_india_ca::database::bse_identity_imports::name_history::*;

#[tauri::command]
pub async fn refresh_bse_name_history(app: AppHandle) -> AppResult<NameSource> {
    tauri::async_runtime::spawn_blocking(move || {
        let folder = super::super::peek_active_database_folder_read_only(&app)?
            .ok_or("Open a database first.")?;
        let bytes = fetch_source(&crate::feed_host::AppFeedHost(app.clone()))?;
        save_source(&folder, &bytes)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn preview_bse_name_history(app: AppHandle, input: NameInput) -> AppResult<NameResult> {
    tauri::async_runtime::spawn_blocking(move || {
        let folder = super::super::peek_active_database_folder_read_only(&app)?
            .ok_or("Open a database first.")?;
        let connection = super::super::open_read_only_connection_for_folder(&folder)?;
        connection
            .execute_batch("BEGIN")
            .map_err(|e| e.to_string())?;
        plan(&connection, &folder, &input)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn apply_bse_name_history(
    app: AppHandle,
    input: NameApplyInput,
    operation_id: Option<String>,
) -> AppResult<NameResult> {
    tauri::async_runtime::spawn_blocking(move || {
        let folder = resolve_active_database_folder(&app)?.ok_or("Open a database first.")?;
        super::super::check_identity_reviewed_database_path(
            &folder,
            &input.expected_database_path,
        )?;
        let permit = super::super::try_acquire_corporate_action_manual_operation()?;
        let connection = open_connection_for_folder(&folder, false)?;
        let report = |progress| {
            if let Some(id) = &operation_id {
                let _ = app.emit(
                    "identity:apply-progress",
                    serde_json::json!({"operationId":id,"databasePath":folder,"progress":progress}),
                );
            }
        };
        let action = "apply reviewed identity";
        let scope = &input.expected_plan_sha256;
        let grant = crate::plugin_host::issue_explicit_approval_grant(scope, action)
            .map_err(|error| error.to_string())?;
        let ledger = super::super::adjustment_ledger_host::AdjustmentLedgerHost::new(
            &folder,
            &connection,
            &permit,
            scope,
            action,
        );
        let mut result = ledger.execute(&grant, || apply(&connection, &folder, &input, &report))?;
        // History search metadata changed; instrument identity and price files did not.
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
        if let Err(e) = refresh {
            result.warning = Some(format!("Saved; view notification needs retry: {e}"));
        }
        Ok(result)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn list_bse_name_history_runs(app: AppHandle) -> AppResult<Vec<NameRun>> {
    tauri::async_runtime::spawn_blocking(move || {
        let folder = super::super::peek_active_database_folder_read_only(&app)?
            .ok_or("Open a database first.")?;
        list_runs(&super::super::open_read_only_connection_for_folder(
            &folder,
        )?)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn get_bse_name_history_report(app: AppHandle, run_id: String) -> AppResult<NameResult> {
    tauri::async_runtime::spawn_blocking(move || {
        let folder = super::super::peek_active_database_folder_read_only(&app)?
            .ok_or("Open a database first.")?;
        let connection = super::super::open_read_only_connection_for_folder(&folder)?;
        if !table_exists(&connection, "bse_name_history_apply_runs")? {
            return Err("BSE name-history report not found.".into());
        }
        let json = connection
            .query_row(
                "SELECT result_json FROM bse_name_history_apply_runs WHERE run_id=?",
                [run_id],
                |r| r.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .ok_or("BSE name-history report not found.")?;
        serde_json::from_str(&json).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}
