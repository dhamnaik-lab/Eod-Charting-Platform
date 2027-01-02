//! The command for the official terms of rights issues and demergers.
use super::*;
use tauri::AppHandle;

pub use eod_plugin_india_ca::database::corporate_action_imports::rights_demerger::*;

/// Read-only preview of a notice against a supplied official terms file (CA-05C).
#[tauri::command]
pub async fn preview_corporate_action_official_terms(
    app: AppHandle,
    input: OfficialTermsPreviewInput,
) -> AppResult<OfficialTermsPreview> {
    let folder = resolve_active_database_folder(&app)?
        .ok_or_else(|| "Open a database before previewing official terms.".to_string())?;
    verify_import_lookup_database(&folder, &input.expected_database_path)?;
    let captures = event_date_identity::captures_folder(&AppFeedHost(app.clone()));
    tauri::async_runtime::spawn_blocking(move || {
        let (text, sha) = read_terms_file(&input.terms_file)?;
        let connection = open_read_only_connection_for_folder(&folder)?;
        let rows = read_import_rows_by_ids(&connection, &[input.import_id])?;
        let row = rows
            .into_iter()
            .next()
            .ok_or_else(|| "The notice was not found in this database.".to_string())?;
        let chain = event_date_identity::load_chain_source(&connection).unwrap_or(None);
        let masters = event_date_identity::load_master_captures(captures);
        let (identity, evidence) = event_date_identity::evaluate_with_evidence(
            &connection,
            &event_date_identity::Subject::of(&row),
            chain.as_ref(),
            &masters,
        )?;
        let price = event_price_window::evaluate(&connection, &folder, &row, &identity, &evidence);
        let lists = FaceValueLists::load(Some(&folder));
        let facts = rights_facts(&connection, Some(&folder), &row, &lists);
        preview_with_terms(
            &connection,
            &row,
            &identity,
            Some(&price),
            &text,
            sha,
            facts,
        )
    })
    .await
    .map_err(|error| error.to_string())?
}
