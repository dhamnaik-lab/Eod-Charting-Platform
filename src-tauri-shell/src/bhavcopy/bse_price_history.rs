//! Commands of the windows for the security-wise history of BSE. The download is in the
//! plugin crate. It never imports anything and never changes a price database.
use crate::bhavcopy::host::AppFeedHost;
use crate::database::get_active_database_file_path;
use eod_plugin_india_bhavcopy::bse_price_history::{
    cancel_history_download, BseHistoryDownloadInput, BseHistoryDownloadSummary, HistoryDownload,
};
use rusqlite::{Connection, OpenFlags};
use tauri::AppHandle;

#[tauri::command]
pub fn cancel_bse_price_history_download() -> bool {
    cancel_history_download()
}

#[tauri::command]
pub async fn download_bse_price_history(
    app: AppHandle,
    input: BseHistoryDownloadInput,
) -> Result<BseHistoryDownloadSummary, String> {
    let download = HistoryDownload::start(input)?;
    tauri::async_runtime::spawn_blocking(move || {
        download.run(&AppFeedHost(app.clone()), || {
            let path = get_active_database_file_path(&app)?
                .ok_or("Open a database to use its known BSE codes.")?;
            Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
                .map_err(|error| error.to_string())
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(all(test, windows))]
mod tests {
    use crate::browser_collector::collect_proof;
    use chrono::NaiveDate;
    use eod_plugin_india_bhavcopy::bse_price_history::{save_capture, windows, write_json, Scope};
    use serde_json::Value;
    use std::fs;
    use std::path::PathBuf;
    use std::sync::{atomic::AtomicBool, Arc};
    use std::time::Duration;

    #[test]
    #[ignore = "Explicit official-source WebView2 proof; no application setup or database access"]
    fn native_history_source_proof() {
        let profile = tempfile::Builder::new()
            .prefix("eod-history-proof-")
            .tempdir()
            .unwrap();
        let outputs = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../outputs");
        let evidence = tempfile::Builder::new()
            .prefix("bse-history-native-")
            .tempdir_in(outputs)
            .unwrap()
            .keep();
        let mut context = tauri::generate_context!();
        context.config_mut().app.windows.clear();
        // Deliberately no normal app setup, commands, plugins, or database initialization.
        let app = tauri::Builder::default()
            .any_thread()
            .build(context)
            .unwrap();
        let handle = app.handle().clone();
        let profile_path = profile.path().to_path_buf();
        let saved = evidence.clone();
        let worker = std::thread::spawn(move || {
            let result = (|| -> Result<Value, String> {
                let mut captures = Vec::new();
                let mut ranges = windows(
                    NaiveDate::from_ymd_opt(1995, 1, 1).unwrap(),
                    NaiveDate::from_ymd_opt(1995, 1, 31).unwrap(),
                );
                ranges.extend(windows(
                    NaiveDate::from_ymd_opt(2005, 1, 1).unwrap(),
                    NaiveDate::from_ymd_opt(2005, 12, 31).unwrap(),
                ));
                for (from, to) in ranges {
                    let scope = Scope::new("500325", from, to)?;
                    let bytes = collect_proof(
                        handle.clone(),
                        scope.clone(),
                        profile_path.clone(),
                        Arc::new(AtomicBool::new(false)),
                    )?;
                    let count = scope.validate(200, &bytes)?;
                    let (rows, held, missing) = save_capture(&saved, &scope, &bytes)?;
                    if count == 0 || rows == 0 {
                        return Err("Expected an available source window.".into());
                    }
                    captures.push(serde_json::json!({"from":from.to_string(),"to":to.to_string(),"sourceRows":count,"reviewRows":rows,"heldRows":held,"missingVolumeRows":missing}));
                }
                // A Full History run begins before many securities had prices.
                // Verify a code-bound empty response rather than inferring a
                // listing date or treating a missing archive as a holiday.
                let empty = Scope::new(
                    "532540",
                    NaiveDate::from_ymd_opt(1995, 1, 1).unwrap(),
                    NaiveDate::from_ymd_opt(1995, 1, 31).unwrap(),
                )?;
                let bytes = collect_proof(
                    handle.clone(),
                    empty.clone(),
                    profile_path.clone(),
                    Arc::new(AtomicBool::new(false)),
                )?;
                let count = empty.validate(200, &bytes)?;
                let exported = save_capture(&saved, &empty, &bytes)?;
                if count != 0 || exported != (0, 0, 0) {
                    return Err("Expected a valid empty security-history window.".into());
                }
                captures.push(serde_json::json!({"code":empty.code,"from":empty.from,"to":empty.to,"sourceRows":count,"expectedEmpty":true}));
                Ok(
                    serde_json::json!({"captures":captures,"databaseOpened":false,"databaseImport":false}),
                )
            })();
            handle.exit(0);
            result
        });
        app.run_return(|_, event| {
            // Each capture destroys its temporary window. Keep this isolated app
            // alive between windows until the worker explicitly requests exit.
            if let tauri::RunEvent::ExitRequested {
                code: None, api, ..
            } = event
            {
                api.prevent_exit();
            }
        });
        let result = worker.join().unwrap();
        write_json(
            &evidence.join("proof.json"),
            &serde_json::json!({"result":result,"databaseOpened":false,"databaseImport":false}),
        )
        .unwrap();
        println!("BSE native history evidence: {}", evidence.display());
        let profile_path = profile.path().canonicalize().unwrap();
        assert_eq!(
            profile_path.parent(),
            Some(std::env::temp_dir().canonicalize().unwrap().as_path())
        );
        let mut cleanup = profile.close();
        for _ in 0..20 {
            if cleanup.is_ok() || !profile_path.exists() {
                break;
            }
            std::thread::sleep(Duration::from_millis(250));
            cleanup = fs::remove_dir_all(&profile_path);
        }
        assert!(
            !profile_path.exists(),
            "Temporary WebView profile cleanup incomplete"
        );
        println!("Native history result: {result:?}");
        result.unwrap();
    }
}
