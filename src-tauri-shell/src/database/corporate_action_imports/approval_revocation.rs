//! The commands that take an approved action back.
use super::*;
use eod_core::database::adjustment_ledger_host::AdjustmentLedgerHost;
use rusqlite::params;
use std::cell::RefCell;
use tauri::AppHandle;

pub use eod_plugin_india_ca::database::corporate_action_imports::approval_revocation::*;

#[tauri::command]
pub async fn preview_corporate_action_revocation(
    app: AppHandle,
    input: CorporateActionRevocationPreviewInput,
) -> AppResult<CorporateActionRevocationPreview> {
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let folder_path =
            resolve_reviewed_corporate_action_database(&app_handle, &input.expected_database_path)?;
        let connection = open_read_only_connection_for_folder(&folder_path)?;
        read_revocation_preview(&connection, input.corporate_action_id)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn revoke_corporate_action_approval(
    app: AppHandle,
    input: CorporateActionRevocationInput,
) -> AppResult<CorporateActionRevocationResult> {
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        // Same permit as an approve: never change factors while prices are written.
        let _price_store_operation_permit = try_acquire_corporate_action_manual_operation()?;
        let folder_path =
            resolve_reviewed_corporate_action_database(&app_handle, &input.expected_database_path)?;
        let connection = open_connection_for_folder(&folder_path, false)?;
        let scope = input.corporate_action_id.to_string();
        let action = "revoke reviewed adjustment";
        let grant = crate::plugin_host::issue_explicit_approval_grant(&scope, action)
            .map_err(|error| error.to_string())?;
        let confirmed = ConfirmedRevocation {
            input: &input,
            result: RefCell::new(None),
        };
        let ledger = AdjustmentLedgerHost::new(
            &folder_path,
            &connection,
            &_price_store_operation_permit,
            &scope,
            action,
        )
        .with_revocation(&confirmed);
        let revocation_id = ledger.revoke_reviewed(&grant)?;
        let result = confirmed
            .result
            .take()
            .ok_or("The revocation returned no result.")?;
        if let Ok((exchange, symbol)) = connection.query_row(
            "SELECT exchange, symbol FROM corporate_action_revocations WHERE id = ?",
            params![revocation_id],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
        ) {
            super::super::adjusted_eod::try_refresh_adjusted_eod_for_symbols(
                &folder_path,
                &connection,
                &[(exchange, symbol)],
            );
        }
        invalidate_cached_db_stats(&app_handle, &folder_path)?;
        let snapshot = get_app_snapshot_internal(
            &app_handle,
            Some(&SnapshotOptions {
                include_stats: Some(false),
                include_watchlists: Some(false),
            }),
        )?;
        emit_database_changed(&app_handle, &snapshot)?;
        Ok::<CorporateActionRevocationResult, String>(result)
    })
    .await
    .map_err(|error| error.to_string())?
}
