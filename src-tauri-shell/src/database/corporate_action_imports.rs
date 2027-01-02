//! The commands of the Corporate Actions. The plugin does the work.
use super::*;
use crate::feed_host::AppFeedHost;
use bse_browser::ActionFeedHost;
use eod_core::database::adjustment_ledger_host::AdjustmentLedgerHost;
use eod_plugin_india_ca::database::corporate_action_imports::import_decision::receipt::{
    self, ApprovalRequest,
};
use std::collections::HashMap;
use tauri::{AppHandle, Emitter};

pub mod approval_revocation;
#[cfg(all(test, windows))]
mod browser_proof;
pub mod bse_browser;
pub mod classification_refresh;
pub mod historical_report;
pub mod informational_closure;
pub mod mixed_history;
pub mod reconciliation_preflight;
pub mod rights_completion;
pub mod rights_demerger;
pub mod validation_plan;

pub use approval_revocation::{
    preview_corporate_action_revocation, revoke_corporate_action_approval,
};
pub use classification_refresh::refresh_corporate_action_import_classifications;
pub use eod_plugin_india_ca::database::corporate_action_imports::*;
pub use informational_closure::{
    reopen_corporate_action_informational_closure, sync_corporate_action_informational_closures,
};

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct CorporateActionProgressPayload {
    progress: u32,
    message: String,
}

#[tauri::command]
pub async fn import_corporate_actions_csv(
    app: AppHandle,
    input: CorporateActionCsvImportInput,
) -> AppResult<CorporateActionCsvImportResult> {
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let folder_path = resolve_active_database_folder(&app_handle)?.ok_or_else(|| {
            "Open a database before importing corporate action CSV files.".to_string()
        })?;
        let connection = open_connection_for_folder(&folder_path, false)?;

        let result = import_corporate_actions_csv_internal(&connection, &input)?;
        invalidate_cached_db_stats(&app_handle, &folder_path)?;
        let snapshot = get_app_snapshot_internal(
            &app_handle,
            Some(&SnapshotOptions {
                include_stats: Some(false),
                include_watchlists: Some(false),
            }),
        )?;
        emit_database_changed(&app_handle, &snapshot)?;
        Ok::<CorporateActionCsvImportResult, String>(result)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn read_corporate_action_fetch_coverage(
    app: AppHandle,
    input: CorporateActionFetchCoverageInput,
) -> AppResult<Vec<CorporateActionFetchCoverage>> {
    let folder_path = resolve_active_database_folder(&app)?.ok_or_else(|| {
        "Open a database before checking corporate action fetch coverage.".to_string()
    })?;
    verify_import_lookup_database(&folder_path, &input.expected_database_path)?;
    tauri::async_runtime::spawn_blocking(move || {
        let connection = open_read_only_connection_for_folder(&folder_path)?;
        connection
            .execute_batch("BEGIN DEFERRED")
            .map_err(|error| error.to_string())?;
        read_fetch_coverage(&connection, &input)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn fetch_official_corporate_actions(
    app: AppHandle,
    input: CorporateActionOfficialFetchInput,
) -> AppResult<CorporateActionOfficialFetchResult> {
    let fetch_guard = bse_fetch::FetchGuard::start()?;
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _fetch_guard = fetch_guard;
        emit_corporate_action_progress(
            &app_handle,
            0,
            format!(
                "Starting official {} corporate action fetch...",
                input.exchange.trim().to_uppercase()
            ),
        );
        let folder_path = resolve_active_database_folder(&app_handle)?.ok_or_else(|| {
            "Open a database before fetching official corporate actions.".to_string()
        })?;
        let connection = open_connection_for_folder(&folder_path, false)?;

        let result = fetch_official_corporate_actions_internal(
            &ActionFeedHost::new(&app_handle),
            &connection,
            &folder_path,
            &input,
            _fetch_guard.0.clone(),
        )?;
        emit_corporate_action_progress(
            &app_handle,
            FETCH_PROGRESS_DONE,
            format!(
                "Fetched {} official {} corporate action row(s).",
                result.rows_read, result.exchange
            ),
        );
        invalidate_cached_db_stats(&app_handle, &folder_path)?;
        let snapshot = get_app_snapshot_internal(
            &app_handle,
            Some(&SnapshotOptions {
                include_stats: Some(false),
                include_watchlists: Some(false),
            }),
        )?;
        emit_database_changed(&app_handle, &snapshot)?;
        Ok::<CorporateActionOfficialFetchResult, String>(result)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn backfill_historical_capital_actions_for_symbol(
    app: AppHandle,
    input: HistoricalCapitalActionBackfillInput,
) -> AppResult<HistoricalCapitalActionBackfillResult> {
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        emit_corporate_action_progress(
            &app_handle,
            0,
            format!(
                "Starting historical capital-action backfill pilot for {}:{}...",
                input.exchange.trim().to_uppercase(),
                input.symbol.trim().to_uppercase()
            ),
        );
        let folder_path = resolve_active_database_folder(&app_handle)?.ok_or_else(|| {
            "Open a database before running historical capital-action backfill.".to_string()
        })?;
        let connection = open_connection_for_folder(&folder_path, false)?;

        let result = backfill_historical_capital_actions_for_symbol_internal(
            &ActionFeedHost::new(&app_handle),
            &connection,
            &input,
            None,
        )?;
        emit_corporate_action_progress(&app_handle, FETCH_PROGRESS_DONE, result.message.clone());
        invalidate_cached_db_stats(&app_handle, &folder_path)?;
        let snapshot = get_app_snapshot_internal(
            &app_handle,
            Some(&SnapshotOptions {
                include_stats: Some(false),
                include_watchlists: Some(false),
            }),
        )?;
        emit_database_changed(&app_handle, &snapshot)?;
        Ok::<HistoricalCapitalActionBackfillResult, String>(result)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn backfill_historical_capital_actions_batch(
    app: AppHandle,
    input: HistoricalCapitalActionBackfillBatchInput,
) -> AppResult<HistoricalCapitalActionBackfillBatchResult> {
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let requests = prepare_historical_backfill_batch_requests(&input)?;
        let exchange = requests
            .first()
            .map(|request| request.exchange.clone())
            .unwrap_or_else(|| "NSE".to_string());
        let from_date = requests
            .first()
            .map(|request| request.from_date.clone())
            .unwrap_or_else(|| input.from_date.clone());
        let to_date = requests
            .first()
            .map(|request| request.to_date.clone())
            .unwrap_or_else(|| input.to_date.clone());
        let requested_symbols = requests
            .iter()
            .map(|request| request.symbol.clone())
            .collect::<Vec<_>>();
        let stop_on_error = input.stop_on_error.unwrap_or(false);

        emit_corporate_action_progress(
            &app_handle,
            0,
            format!(
                "Starting historical capital-action batch backfill for {} symbol(s)...",
                requests.len()
            ),
        );
        let folder_path = resolve_active_database_folder(&app_handle)?.ok_or_else(|| {
            "Open a database before running historical capital-action batch backfill.".to_string()
        })?;
        let connection = open_connection_for_folder(&folder_path, false)?;
        let run_id = create_historical_backfill_run(
            &connection,
            &exchange,
            &from_date,
            &to_date,
            &requested_symbols,
            stop_on_error,
        )?;

        let mut result = HistoricalCapitalActionBackfillBatchResult {
            run_id: Some(run_id),
            exchange,
            from_date,
            to_date,
            requested_symbols,
            total_symbols: requests.len() as u32,
            completed_symbols: 0,
            failed_symbols: 0,
            stopped_on_error: false,
            rows_read: 0,
            rows_inserted: 0,
            rows_duplicate: 0,
            rows_evidence_attached: 0,
            rows_error: 0,
            rows_unresolved: 0,
            rows_parsed: 0,
            rows_unsupported: 0,
            parse_status_counts: HashMap::new(),
            review_status_counts: HashMap::new(),
            symbol_results: Vec::new(),
            errors: Vec::new(),
            message: String::new(),
        };

        for (index, request) in requests.into_iter().enumerate() {
            let progress = 5 + (((index as u32) * 90) / result.total_symbols.max(1));
            emit_corporate_action_progress(
                &app_handle,
                progress,
                format!(
                    "Historical batch: running {} of {} ({})...",
                    index + 1,
                    result.total_symbols,
                    request.symbol
                ),
            );

            let symbol = request.symbol.clone();
            let bse_scrip_code = request.bse_scrip_code.clone();
            let run_symbol_id =
                create_historical_backfill_run_symbol(&connection, run_id, &request)?;
            match backfill_historical_capital_actions_for_symbol_internal(
            &ActionFeedHost::new(&app_handle),
                &connection,
                &request,
                Some(run_symbol_id),
            ) {
                Ok(symbol_result) => {
                    result.completed_symbols += 1;
                    result.rows_read += symbol_result.rows_read;
                    result.rows_inserted += symbol_result.rows_inserted;
                    result.rows_duplicate += symbol_result.rows_duplicate;
                    result.rows_evidence_attached += symbol_result.rows_evidence_attached;
                    result.rows_error += symbol_result.rows_error;
                    result.rows_unresolved += symbol_result.rows_unresolved;
                    result.rows_parsed += symbol_result.rows_parsed;
                    result.rows_unsupported += symbol_result.rows_unsupported;
                    merge_status_counts(
                        &mut result.parse_status_counts,
                        &symbol_result.parse_status_counts,
                    );
                    merge_status_counts(
                        &mut result.review_status_counts,
                        &symbol_result.review_status_counts,
                    );
                    complete_historical_backfill_run_symbol(
                        &connection,
                        run_symbol_id,
                        &symbol_result,
                    )?;
                    result
                        .symbol_results
                        .push(HistoricalCapitalActionBackfillBatchSymbolResult {
                            run_symbol_id: Some(run_symbol_id),
                            symbol,
                            status: "COMPLETED".to_string(),
                            bse_scrip_code,
                            result: Some(symbol_result),
                            error: None,
                        });
                }
                Err(error) => {
                    result.failed_symbols += 1;
                    result.errors.push(format!("{}: {}", symbol, error));
                    fail_historical_backfill_run_symbol(&connection, run_symbol_id, &error)?;
                    result
                        .symbol_results
                        .push(HistoricalCapitalActionBackfillBatchSymbolResult {
                            run_symbol_id: Some(run_symbol_id),
                            symbol,
                            status: "FAILED".to_string(),
                            bse_scrip_code,
                            result: None,
                            error: Some(error),
                        });
                    if stop_on_error {
                        result.stopped_on_error = true;
                        break;
                    }
                }
            }
        }

        result.message = format!(
            "Historical capital-action batch checked {} of {} symbol(s), stored {} new review row(s), attached evidence to {} existing row(s), skipped {} exact duplicates, and recorded {} failed symbol(s).",
            result.completed_symbols + result.failed_symbols,
            result.total_symbols,
            result.rows_inserted,
            result.rows_evidence_attached,
            result.rows_duplicate,
            result.failed_symbols
        );
        complete_historical_backfill_run(&connection, run_id, &result)?;
        emit_corporate_action_progress(&app_handle, FETCH_PROGRESS_DONE, result.message.clone());
        invalidate_cached_db_stats(&app_handle, &folder_path)?;
        let snapshot = get_app_snapshot_internal(
            &app_handle,
            Some(&SnapshotOptions {
                include_stats: Some(false),
                include_watchlists: Some(false),
            }),
        )?;
        emit_database_changed(&app_handle, &snapshot)?;
        Ok::<HistoricalCapitalActionBackfillBatchResult, String>(result)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn list_corporate_action_imports(
    app: AppHandle,
    input: Option<CorporateActionImportListInput>,
) -> AppResult<Vec<ReviewedImport>> {
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        // Pagination shares the initialized active connection; do not rerun
        // schema/identity preparation for every page.
        super::with_active_connection(&app_handle, |connection| {
            import_decision::snapshot(connection, |c| list_import_rows(c, input.as_ref()))
        })?
        .ok_or_else(|| "Open a database before listing corporate action imports.".to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Read only the caller-reviewed IDs using the existing query-only connection owner.
#[tauri::command]
pub async fn get_corporate_action_imports_by_ids(
    app: AppHandle,
    input: CorporateActionImportLookupInput,
) -> AppResult<Vec<ReviewedImport>> {
    validate_exact_import_lookup_ids(&input.import_ids)?;
    // Resolve/bind the active folder before dispatch. Never open the caller's path directly.
    let folder_path = resolve_active_database_folder(&app)?.ok_or_else(|| {
        "Open a database before reading reviewed corporate action imports.".to_string()
    })?;
    verify_import_lookup_database(&folder_path, &input.expected_database_path)?;
    // CA-02B: retained BSE master captures live beside the app data, not the database.
    let captures = event_date_identity::captures_folder(&AppFeedHost(app.clone()));
    tauri::async_runtime::spawn_blocking(move || {
        let connection = open_read_only_connection_for_folder(&folder_path)?;
        // CA-02A/02B: exact reads also carry read-only identity and price-window results.
        import_decision::snapshot_with_identity(&connection, Some(&folder_path), captures, |c| {
            read_import_rows_by_ids(c, &input.import_ids)
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn list_corporate_action_event_identities(
    app: AppHandle,
    input: CorporateActionEventIdentityListInput,
) -> AppResult<CorporateActionEventIdentityListResult> {
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let folder_path = resolve_active_database_folder(&app_handle)?.ok_or_else(|| {
            "Open a database before listing Corporate Action event identities.".to_string()
        })?;
        let connection = open_read_only_connection_for_folder(&folder_path)?;
        connection
            .execute_batch("BEGIN DEFERRED")
            .map_err(|error| error.to_string())?;
        let mut result =
            event_identity_resolution::list_effective_event_identities(&connection, &input)?;
        for id in event_identity_resolution::validate_event_identity_import_ids(&input.import_ids)?
        {
            if let Some(corporate_action_id) =
                auto_approval::verified_existing_dividend(&connection, &folder_path, id)?
            {
                result
                    .existing_dividends
                    .push(super::CorporateActionExistingDividend {
                        import_id: id,
                        corporate_action_id,
                    });
            }
        }
        connection
            .execute_batch("COMMIT")
            .map_err(|error| error.to_string())?;
        Ok(result)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn preview_corporate_action_repairs(
    app: AppHandle,
    input: CorporateActionRepairPreviewInput,
) -> AppResult<CorporateActionRepairPreviewResult> {
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let folder_path = resolve_active_database_folder(&app_handle)?.ok_or_else(|| {
            "Open a database before previewing corporate action repairs.".to_string()
        })?;
        let connection = open_read_only_connection_for_folder(&folder_path)?;
        preview_corporate_action_repairs_internal(&connection, &input)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn list_corporate_action_import_resolution_hints(
    app: AppHandle,
    input: CorporateActionImportResolutionHintsInput,
) -> AppResult<CorporateActionImportResolutionHintsResult> {
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        super::with_active_connection(&app_handle, |connection| {
            list_corporate_action_import_resolution_hints_internal(connection, &input)
        })?
        .ok_or_else(|| {
            "Open a database before reviewing official import quick-resolve hints.".to_string()
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn list_corporate_action_import_resolution_suggestions(
    app: AppHandle,
    input: CorporateActionImportResolutionSuggestionsInput,
) -> AppResult<CorporateActionImportResolutionSuggestionsResult> {
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let folder_path = resolve_active_database_folder(&app_handle)?.ok_or_else(|| {
            "Open a database before reviewing official import resolution suggestions.".to_string()
        })?;
        let connection = open_connection_for_folder(&folder_path, true)?;
        list_corporate_action_import_resolution_suggestions_internal(&connection, &input)
    })
    .await
    .map_err(|error| error.to_string())?
}

fn resolve_reviewed_corporate_action_database(
    app: &AppHandle,
    expected_database_path: &str,
) -> AppResult<super::database_use::DatabasePath> {
    let folder_path = resolve_active_database_folder(app)?
        .ok_or_else(|| "Open a database before approving corporate action imports.".to_string())?;
    verify_import_lookup_database(&folder_path, expected_database_path)?;
    // The rights check at approval reads the same captures as the review.
    event_date_identity::captures_folder(&AppFeedHost(app.clone()));
    Ok(folder_path)
}

#[tauri::command]
pub async fn approve_corporate_action_import(
    app: AppHandle,
    input: ApprovalRequest<CorporateActionImportApprovalInput>,
) -> AppResult<CorporateActionImportApprovalResult> {
    let ApprovalRequest {
        input,
        confirmation,
    } = input;
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let reviewed = receipt::bind(confirmation.as_ref(), &[input.import_id], "single")?;
        let _price_store_operation_permit = try_acquire_corporate_action_manual_operation()?;
        let folder_path =
            resolve_reviewed_corporate_action_database(&app_handle, &input.expected_database_path)?;
        let connection = open_connection_for_folder(&folder_path, false)?;

        let scope = input.import_id.to_string();
        let action = "approve corporate actions";
        let grant = crate::plugin_host::issue_explicit_approval_grant(&scope, action)
            .map_err(|error| error.to_string())?;
        let ledger = AdjustmentLedgerHost::new(
            &folder_path,
            &connection,
            &_price_store_operation_permit,
            &scope,
            action,
        );
        let result = ledger.execute(&grant, || {
            approve_corporate_action_import_holding_permit(
                &connection,
                &folder_path,
                &input,
                true,
                reviewed,
            )
        })?;
        refresh_adjusted_eod_for_approval_result(&folder_path, &connection, &result);
        invalidate_cached_db_stats(&app_handle, &folder_path)?;
        let snapshot = get_app_snapshot_internal(
            &app_handle,
            Some(&SnapshotOptions {
                include_stats: Some(false),
                include_watchlists: Some(false),
            }),
        )?;
        emit_database_changed(&app_handle, &snapshot)?;
        Ok::<CorporateActionImportApprovalResult, String>(result)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn approve_corporate_action_import_with_isin_mismatch(
    app: AppHandle,
    input: ApprovalRequest<CorporateActionImportExceptionalApprovalInput>,
) -> AppResult<CorporateActionImportApprovalResult> {
    let ApprovalRequest {
        input,
        confirmation,
    } = input;
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let reviewed = receipt::bind(confirmation.as_ref(), &[input.import_id], "isin")?;
        let _price_store_operation_permit = try_acquire_corporate_action_manual_operation()?;
        let folder_path =
            resolve_reviewed_corporate_action_database(&app_handle, &input.expected_database_path)?;
        let connection = open_connection_for_folder(&folder_path, false)?;
        let scope = input.import_id.to_string();
        let action = "approve corporate action ISIN exception";
        let grant = crate::plugin_host::issue_explicit_approval_grant(&scope, action)
            .map_err(|error| error.to_string())?;
        let ledger = AdjustmentLedgerHost::new(
            &folder_path,
            &connection,
            &_price_store_operation_permit,
            &scope,
            action,
        );
        let result = ledger.execute(&grant, || {
            run_connection_transaction(&connection, |connection| {
                receipt::apply(connection, reviewed, input.import_id, || {
                    approve_corporate_action_import_with_isin_mismatch_internal(
                        connection,
                        &folder_path,
                        &input,
                    )
                })
            })
        })?;
        refresh_adjusted_eod_for_approval_result(&folder_path, &connection, &result);
        invalidate_cached_db_stats(&app_handle, &folder_path)?;
        let snapshot = get_app_snapshot_internal(
            &app_handle,
            Some(&SnapshotOptions {
                include_stats: Some(false),
                include_watchlists: Some(false),
            }),
        )?;
        emit_database_changed(&app_handle, &snapshot)?;
        Ok::<CorporateActionImportApprovalResult, String>(result)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn approve_corporate_action_import_with_price_validation_exception(
    app: AppHandle,
    input: ApprovalRequest<CorporateActionImportExceptionalApprovalInput>,
) -> AppResult<CorporateActionImportApprovalResult> {
    let ApprovalRequest {
        input,
        confirmation,
    } = input;
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let reviewed = receipt::bind(confirmation.as_ref(), &[input.import_id], "price")?;
        let _price_store_operation_permit = try_acquire_corporate_action_manual_operation()?;
        let folder_path =
            resolve_reviewed_corporate_action_database(&app_handle, &input.expected_database_path)?;
        let connection = open_connection_for_folder(&folder_path, false)?;
        let scope = input.import_id.to_string();
        let action = "approve corporate action price exception";
        let grant = crate::plugin_host::issue_explicit_approval_grant(&scope, action)
            .map_err(|error| error.to_string())?;
        let ledger = AdjustmentLedgerHost::new(
            &folder_path,
            &connection,
            &_price_store_operation_permit,
            &scope,
            action,
        );
        let result = ledger.execute(&grant, || {
            run_connection_transaction(&connection, |connection| {
                receipt::apply(connection, reviewed, input.import_id, || {
                    approve_corporate_action_import_with_price_validation_exception_internal(
                        connection,
                        &folder_path,
                        &input,
                    )
                })
            })
        })?;
        refresh_adjusted_eod_for_approval_result(&folder_path, &connection, &result);
        invalidate_cached_db_stats(&app_handle, &folder_path)?;
        let snapshot = get_app_snapshot_internal(
            &app_handle,
            Some(&SnapshotOptions {
                include_stats: Some(false),
                include_watchlists: Some(false),
            }),
        )?;
        emit_database_changed(&app_handle, &snapshot)?;
        Ok::<CorporateActionImportApprovalResult, String>(result)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn approve_corporate_action_imports(
    app: AppHandle,
    input: ApprovalRequest<CorporateActionImportBulkApprovalInput>,
) -> AppResult<CorporateActionImportBulkApprovalResult> {
    let ApprovalRequest {
        input,
        confirmation,
    } = input;
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let reviewed = receipt::bind(confirmation.as_ref(), &input.import_ids, "ordinary")?;
        let _price_store_operation_permit = try_acquire_corporate_action_manual_operation()?;
        let folder_path =
            resolve_reviewed_corporate_action_database(&app_handle, &input.expected_database_path)?;
        let connection = open_connection_for_folder(&folder_path, false)?;

        let scope = format!("{:?}", input.import_ids);
        let action = "approve corporate actions";
        let grant = crate::plugin_host::issue_explicit_approval_grant(&scope, action)
            .map_err(|error| error.to_string())?;
        let ledger = AdjustmentLedgerHost::new(
            &folder_path,
            &connection,
            &_price_store_operation_permit,
            &scope,
            action,
        );
        let result = ledger.execute(&grant, || {
            approve_corporate_action_imports_holding_permit(
                &connection,
                &folder_path,
                &input,
                true,
                reviewed,
            )
        })?;
        refresh_adjusted_eod_for_bulk_approval_result(&folder_path, &connection, &result);
        invalidate_cached_db_stats(&app_handle, &folder_path)?;
        let snapshot = get_app_snapshot_internal(
            &app_handle,
            Some(&SnapshotOptions {
                include_stats: Some(false),
                include_watchlists: Some(false),
            }),
        )?;
        emit_database_changed(&app_handle, &snapshot)?;
        Ok::<CorporateActionImportBulkApprovalResult, String>(result)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Diagnostic checkpoint owner; the underlying policy evaluator remains read-only.
#[tauri::command]
pub async fn evaluate_simple_cash_dividend_prepared_scope(
    app: AppHandle,
    input: CorporateActionDividendPreparedScopeEvaluationInput,
) -> AppResult<CorporateActionDividendPreparedScopeEvaluationResult> {
    validate_exact_import_lookup_ids(&input.import_ids)?;
    let folder_path = resolve_active_database_folder(&app)?.ok_or_else(|| {
        "Open a database before evaluating the Dividend prepared scope.".to_string()
    })?;
    verify_import_lookup_database(&folder_path, &input.expected_database_path)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _price_store_operation_permit =
            try_acquire_price_store_operation(PriceStoreOperationKind::CorporateActionAutomatic)?;
        let mut connection = dividend_validation_cache::open_connection(&folder_path)?;
        let internal_input = auto_approval::SimpleCashDividendPreparedScopeInput {
            import_ids: input.import_ids,
            expected_database_path: input.expected_database_path,
        };
        let result =
            dividend_validation_cache::evaluate(&mut connection, &folder_path, &internal_input)?;
        Ok::<CorporateActionDividendPreparedScopeEvaluationResult, String>(
            map_simple_cash_dividend_prepared_scope_result(result),
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

#[allow(dead_code)]
async fn execute_simple_cash_dividend_write_stage_transaction_owner(
    app: AppHandle,
    input: auto_approval::SimpleCashDividendWriteStageInput,
    grant: eod_plugin_sdk::v1::ExplicitApprovalGrant,
) -> AppResult<auto_approval::SimpleCashDividendWriteStageResult> {
    validate_exact_import_lookup_ids(&input.import_ids)?;
    let folder_path = resolve_active_database_folder(&app)?.ok_or_else(|| {
        "Open a database before running the Dividend write-stage transaction owner.".to_string()
    })?;
    validate_simple_cash_dividend_write_stage_transaction_owner(&folder_path, &input)?;
    let folder_for_write = folder_path.clone();
    let committed_result = tauri::async_runtime::spawn_blocking(move || {
        execute_simple_cash_dividend_write_stage_transaction_owner_for_folder(
            &folder_for_write,
            &input,
            &grant,
        )
    })
    .await
    .map_err(|error| error.to_string())??;
    // Only the private owner publishes post-commit cache and chart notifications.
    // The public Tauri command remains a typed transport, with no write ownership.
    if committed_result.auto_approved > 0 {
        invalidate_cached_db_stats(&app, &folder_path)?;
        let snapshot = get_app_snapshot_internal(
            &app,
            Some(&SnapshotOptions {
                include_stats: Some(false),
                include_watchlists: Some(false),
            }),
        )?;
        emit_database_changed(&app, &snapshot)?;
    }
    Ok(committed_result)
}

// AUD-B-01 (Wave 6a): the automatic Split/Bonus approval command was retired.
// Approval writes happen only through an explicit Approve command below or the
// confirmed Dividend write stage.

#[tauri::command]
pub async fn approve_recommended_corporate_action_isin_mismatches(
    app: AppHandle,
    input: ApprovalRequest<CorporateActionImportBulkApprovalInput>,
) -> AppResult<CorporateActionImportBulkApprovalResult> {
    let ApprovalRequest {
        input,
        confirmation,
    } = input;
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let reviewed = receipt::bind(confirmation.as_ref(), &input.import_ids, "recommended")?;
        let _price_store_operation_permit = try_acquire_corporate_action_manual_operation()?;
        let folder_path =
            resolve_reviewed_corporate_action_database(&app_handle, &input.expected_database_path)?;
        let connection = open_connection_for_folder(&folder_path, false)?;
        let scope = format!("{:?}", input.import_ids);
        let action = "approve recommended ISIN exceptions";
        let grant = crate::plugin_host::issue_explicit_approval_grant(&scope, action)
            .map_err(|error| error.to_string())?;
        let ledger = AdjustmentLedgerHost::new(
            &folder_path,
            &connection,
            &_price_store_operation_permit,
            &scope,
            action,
        );
        let result = ledger.execute(&grant, || {
            approve_recommended_corporate_action_isin_mismatches_internal(
                &connection,
                &folder_path,
                &input,
                reviewed,
            )
        })?;
        refresh_adjusted_eod_for_bulk_approval_result(&folder_path, &connection, &result);
        invalidate_cached_db_stats(&app_handle, &folder_path)?;
        let snapshot = get_app_snapshot_internal(
            &app_handle,
            Some(&SnapshotOptions {
                include_stats: Some(false),
                include_watchlists: Some(false),
            }),
        )?;
        emit_database_changed(&app_handle, &snapshot)?;
        Ok::<CorporateActionImportBulkApprovalResult, String>(result)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Typed transport only. The private P4B owner is the sole write/transaction authority.
#[tauri::command]
pub async fn execute_simple_cash_dividend_write_stage(
    app: AppHandle,
    input: CorporateActionDividendWriteStageInput,
) -> AppResult<CorporateActionDividendWriteStageResult> {
    let private_input = auto_approval::SimpleCashDividendWriteStageInput {
        import_ids: input.import_ids,
        expected_database_path: input.expected_database_path,
        expected_policy_version: input.expected_policy_version,
        expected_scope_version: input.expected_scope_version,
        expected_write_stage_version: input.expected_write_stage_version,
        expected_scope_fingerprint: input.expected_scope_fingerprint,
    };
    let grant = crate::plugin_host::issue_explicit_approval_grant(
        &private_input.expected_scope_fingerprint,
        "execute confirmed dividend write stage",
    )
    .map_err(|error| error.to_string())?;
    let committed_result =
        execute_simple_cash_dividend_write_stage_transaction_owner(app, private_input, grant)
            .await?;
    Ok(map_simple_cash_dividend_write_stage_result(
        committed_result,
    ))
}

#[tauri::command]
pub async fn resolve_corporate_action_import(
    app: AppHandle,
    input: CorporateActionImportResolveInput,
) -> AppResult<CorporateActionImportResolveResult> {
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let folder_path = resolve_active_database_folder(&app_handle)?.ok_or_else(|| {
            "Open a database before resolving corporate action imports.".to_string()
        })?;
        let connection = open_connection_for_folder(&folder_path, false)?;
        run_connection_transaction(&connection, |connection| {
            resolve_corporate_action_import_internal(connection, &input)
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn quick_resolve_corporate_action_import(
    app: AppHandle,
    input: CorporateActionImportQuickResolveInput,
) -> AppResult<CorporateActionImportResolveResult> {
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        // Load can resolve thousands of rows. Reuse the initialized connection
        // instead of rerunning schema preparation for every individual row.
        super::with_active_connection(&app_handle, |connection| {
            run_connection_transaction(connection, |connection| {
                quick_resolve_corporate_action_import_internal(connection, &input)
            })
        })
        .and_then(|result| {
            result.ok_or_else(|| {
                "Open a database before quick-resolving corporate action imports.".to_string()
            })
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn recheck_corporate_action_imports(
    app: AppHandle,
    input: CorporateActionImportBulkRecheckInput,
) -> AppResult<CorporateActionImportBulkRecheckResult> {
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let folder_path = resolve_active_database_folder(&app_handle)?.ok_or_else(|| {
            "Open a database before rechecking corporate action imports.".to_string()
        })?;
        let connection = open_connection_for_folder(&folder_path, false)?;
        run_connection_transaction(&connection, |connection| {
            recheck_corporate_action_imports_internal(connection, &input)
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn run_corporate_action_scan(
    app: AppHandle,
    input: Option<CorporateActionScanInput>,
) -> AppResult<CorporateActionScanResult> {
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let folder_path = resolve_active_database_folder(&app_handle)?
            .ok_or_else(|| "Open a database before scanning corporate actions.".to_string())?;
        let connection = open_connection_for_folder(&folder_path, false)?;
        let result = run_corporate_action_scan_internal(&connection, &folder_path, input.as_ref())?;
        invalidate_cached_db_stats(&app_handle, &folder_path)?;
        Ok::<CorporateActionScanResult, String>(result)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn list_corporate_action_scan_results(
    app: AppHandle,
    input: Option<CorporateActionScanListInput>,
) -> AppResult<CorporateActionScanResult> {
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let folder_path = resolve_active_database_folder(&app_handle)?.ok_or_else(|| {
            "Open a database before listing corporate action scan results.".to_string()
        })?;
        let connection = open_connection_for_folder(&folder_path, true)?;
        list_scan_results(&connection, input.as_ref())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn list_historical_capital_action_backfill_runs(
    app: AppHandle,
    input: Option<HistoricalCapitalActionBackfillRunListInput>,
) -> AppResult<HistoricalCapitalActionBackfillRunListResult> {
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let folder_path = resolve_active_database_folder(&app_handle)?.ok_or_else(|| {
            "Open a database before listing historical backfill runs.".to_string()
        })?;
        let connection = open_connection_for_folder(&folder_path, true)?;
        list_historical_backfill_runs(&connection, input.as_ref())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn list_historical_capital_action_sparse_candidates(
    app: AppHandle,
    input: Option<HistoricalCapitalActionSparseCandidateInput>,
) -> AppResult<HistoricalCapitalActionSparseCandidateResult> {
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let folder_path = resolve_active_database_folder(&app_handle)?.ok_or_else(|| {
            "Open a database before listing sparse historical capital-action candidates."
                .to_string()
        })?;
        let connection = open_connection_for_folder(&folder_path, true)?;
        list_historical_sparse_candidates(&connection, input.as_ref())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn list_historical_capital_action_alias_candidates(
    app: AppHandle,
    input: Option<HistoricalCapitalActionAliasCandidateInput>,
) -> AppResult<HistoricalCapitalActionAliasCandidateResult> {
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let folder_path = resolve_active_database_folder(&app_handle)?.ok_or_else(|| {
            "Open a database before listing old-alias historical capital-action candidates."
                .to_string()
        })?;
        let connection = open_connection_for_folder(&folder_path, true)?;
        list_historical_alias_candidates(&connection, input.as_ref())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn list_historical_capital_action_major_liquid_candidates(
    app: AppHandle,
    input: Option<HistoricalCapitalActionMajorLiquidCandidateInput>,
) -> AppResult<HistoricalCapitalActionMajorLiquidCandidateResult> {
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let folder_path = resolve_active_database_folder(&app_handle)?.ok_or_else(|| {
            "Open a database before listing major liquid historical capital-action candidates."
                .to_string()
        })?;
        let connection = open_connection_for_folder(&folder_path, true)?;
        list_historical_major_liquid_candidates(&connection, input.as_ref())
    })
    .await
    .map_err(|error| error.to_string())?
}

fn emit_corporate_action_progress(app: &AppHandle, progress: u32, message: impl Into<String>) {
    let _ = app.emit(
        "corporate-actions:progress",
        CorporateActionProgressPayload {
            progress,
            message: message.into(),
        },
    );
}

#[tauri::command]
pub fn cancel_official_corporate_action_fetch() -> bool {
    bse_fetch::cancel()
}

// R1-A command wrapper only: the dedicated coordinator owns its read transaction.
#[tauri::command]
pub async fn preview_split_bonus_reconciliation(
    app: AppHandle,
    input: CorporateActionReconciliationPreflightInput,
) -> AppResult<CorporateActionReconciliationPreflightResult> {
    reconciliation_preflight::preview_split_bonus_reconciliation_internal(app, input).await
}

#[tauri::command]
pub async fn preview_corporate_action_history(
    app: AppHandle,
    expected_database_path: String,
) -> AppResult<historical_report::HistoricalReport> {
    historical_report::preview(app, expected_database_path).await
}
