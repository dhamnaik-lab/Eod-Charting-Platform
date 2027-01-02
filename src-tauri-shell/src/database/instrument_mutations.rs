//! The commands that merge two symbols or apply a corporate action. The core does the work,
//! and this module passes that on.
use tauri::AppHandle;

use super::database_use::CanonicalAccess;
use super::{
    emit_database_changed, get_app_snapshot_internal, resolve_active_database_folder,
    run_connection_transaction, try_acquire_corporate_action_manual_operation, AppResult,
    CorporateActionInputPayload, CorporateActionResult, MergeSymbolsInput, MergeSymbolsResult,
    SnapshotOptions,
};

pub use eod_core::database::instrument_mutations::*;

#[tauri::command]
pub async fn merge_symbols(
    app: AppHandle,
    input: MergeSymbolsInput,
) -> AppResult<MergeSymbolsResult> {
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let folder_path = resolve_active_database_folder(&app_handle)?
            .ok_or_else(|| "Open a database before merging symbols.".to_string())?;

        // 1. Open a temporary connection to perform the merge outside the global lock
        let connection =
            super::connection_registry::open_connection_for_folder(&folder_path, false)?;

        // 2. Perform the heavy merge (SQLite + Binary EOD)
        let (result, binary_failure) = merge_symbols_reporting(&connection, &input, &folder_path)?;
        super::adjusted_eod::try_refresh_adjusted_eod_for_symbols(
            &folder_path,
            &connection,
            &[
                (input.source_exchange.clone(), input.source_symbol.clone()),
                (result.target_exchange.clone(), result.target_symbol.clone()),
            ],
        );

        // 3. Invalidate the stats cache since we just modified data
        super::connection_registry::invalidate_cached_db_stats(&app_handle, &folder_path)?;

        // 4. Generate snapshot and emit (snapshot handles its own internal locks)
        let snapshot = get_app_snapshot_internal(
            &app_handle,
            Some(&SnapshotOptions {
                include_stats: Some(false),
                include_watchlists: Some(false),
            }),
        )?;
        emit_database_changed(&app_handle, &snapshot)?;

        // AUD-A-06: report a failed price-file merge after the refresh.
        match binary_failure {
            Some(message) => Err(message),
            None => Ok::<MergeSymbolsResult, String>(result),
        }
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn apply_corporate_action(
    app: AppHandle,
    input: CorporateActionInputPayload,
) -> AppResult<CorporateActionResult> {
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        // AUD-B-03 (Wave 6a): a manual save derives factors from local closes.
        let _price_store_operation_permit = try_acquire_corporate_action_manual_operation()?;
        let folder_path = resolve_active_database_folder(&app_handle)?.ok_or_else(|| {
            "Open a database before saving corporate actions or identity history.".to_string()
        })?;

        // 1. Open a temporary connection to perform the mutation outside the global lock
        let connection =
            super::connection_registry::open_connection_for_folder(&folder_path, false)?;

        // 2. Perform the heavy SQLite work
        let result = {
            let action_type = normalize_corporate_action_type(&input.action_type)?;
            let _canonical = if is_price_adjustment_type(&action_type) {
                None
            } else {
                Some(CanonicalAccess::lock_writer_for_database(&folder_path)?)
            };
            run_connection_transaction(&connection, |connection| {
                apply_corporate_action_internal(connection, &input, Some(&folder_path))
            })?
        };
        super::adjusted_eod::try_refresh_adjusted_eod_for_symbols(
            &folder_path,
            &connection,
            &[(result.exchange.clone(), result.current_symbol.clone())],
        );

        // 3. Invalidate the stats cache since we just modified data
        super::connection_registry::invalidate_cached_db_stats(&app_handle, &folder_path)?;

        // 4. Generate snapshot and emit
        let snapshot = get_app_snapshot_internal(
            &app_handle,
            Some(&SnapshotOptions {
                include_stats: Some(false),
                include_watchlists: Some(false),
            }),
        )?;
        emit_database_changed(&app_handle, &snapshot)?;

        Ok::<CorporateActionResult, String>(result)
    })
    .await
    .map_err(|error| error.to_string())?
}
