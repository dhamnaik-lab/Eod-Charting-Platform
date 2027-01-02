//! The commands of the reviewed NIFTY backfill.
//!
//! The review is in the plugin crate, `nifty_history_review`. The Manual Import
//! of the app writes the approved rows, with its journal and Undo.
use crate::database::{
    get_active_database_file_path, lock_recovering_poison, try_acquire_price_store_operation,
    PriceStoreOperationKind,
};
use crate::imports::{
    import_csv_internal_reviewed_nifty, notify_import_result, ImportOptionsInput, ImportResult,
    MANUAL_IMPORT_MUTATION_LOCK,
};
use chrono::Local;
use eod_plugin_india_bhavcopy::nifty_history_pure::{
    NiftyHistoryApplyInput, NiftyHistoryInput, NiftyHistoryPreview,
};
use eod_plugin_india_bhavcopy::nifty_history_review::{
    approve_rows, keep_receipt, preview_history, remembered_review, ApprovedRows, Review,
};
use tauri::AppHandle;

type Result<T> = std::result::Result<T, String>;

#[tauri::command]
pub async fn preview_nifty_history(
    app: AppHandle,
    input: NiftyHistoryInput,
) -> Result<NiftyHistoryPreview> {
    let database = get_active_database_file_path(&app)?
        .ok_or("Open a database before reviewing historical data")?;
    tauri::async_runtime::spawn_blocking(move || {
        let today = Local::now().date_naive().to_string();
        preview_history(&database, &input, &today)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn apply_internal(review: &Review) -> Result<ImportResult> {
    let path = match approve_rows(review)? {
        ApprovedRows::File(path) => path,
        ApprovedRows::NothingNew { rows } => {
            return Ok(ImportResult {
                success: true,
                rows_read: rows,
                rows_inserted: 0,
                rows_skipped: rows,
                rows_error: 0,
                symbol_count: 1,
                date_range: None,
                sample_symbols: vec![],
                errors: vec![],
                duration_ms: 0,
                binary_diagnostics: None,
                recovery_session: None,
                changed_instruments: vec![],
            });
        }
    };
    let options = ImportOptionsInput {
        file_paths: vec![path.to_string_lossy().into()],
        exchange: Some("NSE_INDEX".into()),
        has_header: Some(true),
        date_format: Some("YYYY-MM-DD".into()),
        delimiter: Some(",".into()),
        on_duplicate: Some("skip".into()),
        trim_whitespace: Some(true),
        allow_exchange_mismatch: Some(false),
    };
    // Reuses the durable journal, worker cap, synchronous binary writes and Undo.
    let mut result = import_csv_internal_reviewed_nifty(&review.database, &options, |_, _| {})?;
    let receipt = serde_json::to_vec_pretty(&result).map_err(|e| e.to_string())?;
    if let Err(error) = keep_receipt(review, &receipt) {
        // Do not hide an applied write from database-change/cache notifications.
        result.success = false;
        result.errors.push(format!("Historical receipt failed: {error}. Manual Import recovery journal remains authoritative."));
    }
    Ok(result)
}

#[tauri::command]
pub async fn apply_nifty_history(
    app: AppHandle,
    input: NiftyHistoryApplyInput,
) -> Result<ImportResult> {
    if !input.approved {
        return Err("Explicit approval of the historical preview is required".into());
    }
    let active = get_active_database_file_path(&app)?.ok_or("Open a database before importing")?;
    let review = remembered_review(&input.token)?;
    if review.database.as_path() != active.as_ref() {
        return Err("Database changed since preview; review again".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let _active = active;
        let _permit = try_acquire_price_store_operation(PriceStoreOperationKind::ManualImport)?;
        let _lock =
            lock_recovering_poison(&MANUAL_IMPORT_MUTATION_LOCK, "manual-import-mutation-lock");
        if get_active_database_file_path(&app)?.as_deref() != Some(review.database.as_path()) {
            return Err("Database changed; review again".into());
        }
        let result = apply_internal(&review)?;
        notify_import_result(&app, &review.database, &result)?;
        Ok(result)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
pub(crate) mod tests;
