//! The command that classifies the imported notices anew.
use super::*;
use rusqlite::OptionalExtension;
use tauri::AppHandle;

pub use eod_plugin_india_ca::database::corporate_action_imports::classification_refresh::*;

#[tauri::command]
pub async fn refresh_corporate_action_import_classifications(
    app: AppHandle,
    input: CorporateActionImportLookupInput,
) -> AppResult<Vec<CorporateActionImportRow>> {
    validate_exact_import_lookup_ids(&input.import_ids)?;
    tauri::async_runtime::spawn_blocking(move || {
        let folder = resolve_active_database_folder(&app)?.ok_or_else(|| {
            "Open a database before refreshing import classifications.".to_string()
        })?;
        verify_import_lookup_database(&folder, &input.expected_database_path)?;
        // Pin the reviewed folder for the whole transaction, including a concurrent
        // active-database switch. Reuse the owner used by matching and queue reads.
        super::super::connection_registry::with_connection_for_folder(
            &app,
            &folder,
            false,
            |connection| {
                run_connection_transaction(connection, |connection| {
                    if let Ok(Some((url, raw_csv, source_hash))) = connection
                        .query_row(
                            "SELECT source_url, raw_csv, source_hash FROM corporate_action_symbol_chain_sources ORDER BY id DESC LIMIT 1",
                            [],
                            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)),
                        )
                        .optional()
                    {
                        if url == "https://nsearchives.nseindia.com/content/equities/symbolchange.csv"
                            && !raw_csv.is_empty()
                            && source_hash == format!("{:x}", <sha2::Sha256 as sha2::Digest>::digest(raw_csv.as_bytes()))
                        {
                            let _ = dated_symbol_chain::retain_source(connection, &url, raw_csv.as_bytes());
                        }
                    }
                    refresh_classifications(connection, &input.import_ids)
                })
            },
        )
    })
    .await
    .map_err(|error| error.to_string())?
}
