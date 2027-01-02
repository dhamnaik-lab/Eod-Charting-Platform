//! The preview that compares splits and bonuses with the prices.
use super::*;
use std::fs;
use tauri::AppHandle;

pub use eod_plugin_india_ca::database::corporate_action_imports::reconciliation_preflight::*;

pub(super) async fn preview_split_bonus_reconciliation_internal(
    app: AppHandle,
    input: CorporateActionReconciliationPreflightInput,
) -> AppResult<CorporateActionReconciliationPreflightResult> {
    tauri::async_runtime::spawn_blocking(move || {
        if let Err(e)=validate_request(&input){return Ok(rejected(&input,"REQUEST_INVALID",&e));}
        let folder=match peek_active_database_folder_read_only(&app){Ok(Some(p))=>p,Ok(None)=>return Ok(rejected(&input,"DATABASE_CONTEXT_UNAVAILABLE","No initialized cached active database exists. No registry or connection was initialized.")),Err(e)=>return Ok(rejected(&input,"DATABASE_CONTEXT_UNAVAILABLE",&e))};
        // Never interpret expectedDatabasePath as authority to open another database.
        let canonical_text=match expected_context_path(&folder,&input.expected_database_path) {
            Ok(text)=>text,Err((code,message))=>return Ok(rejected(&input,code,&message)),
        };
        let db=match validate_database_path(&folder){Ok(p)=>p,Err(e)=>return Ok(rejected(&input,"DATABASE_PATH_REJECTED",&e))};
        let file_identity=match fs::metadata(&db){Ok(m)=>format!("{}|{}|{:?}",db.to_string_lossy(),m.len(),m.created().ok()),Err(e)=>return Ok(rejected(&input,"DATABASE_PATH_REJECTED",&e.to_string()))};
        let c=match open_validated_read_only(&db){Ok(c)=>c,Err(e)=>return Ok(rejected(&input,"DATABASE_PATH_REJECTED",&e))};
        let r=preflight_with_connection(&c,&input,&canonical_text,&file_identity,&build_identity(env!("CARGO_PKG_VERSION")));
        if peek_active_database_folder_read_only(&app)?.as_ref()!=Some(&folder){return Ok(rejected(&input,"DATABASE_CHANGED","Active database changed while preview was running. Discarded result."));}
        if validate_database_path(&folder).ok().as_ref()!=Some(&db){return Ok(rejected(&input,"DATABASE_PATH_REJECTED","Database path changed during preview. Discarded result."));}
        Ok(r)
    }).await.map_err(|e|e.to_string())?
}
