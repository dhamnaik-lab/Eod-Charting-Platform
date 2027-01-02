//! A proof run of the BSE browser recovery with the real browser of the app.
#[cfg(windows)]
#[test]
#[ignore = "Explicit isolated native official-source fallback proof, no database setup or access"]
fn native_daily_source_fallback_proof() {
    use super::{parse_bhavcopy_csv, DownloadTask, StagedDownloadContent};
    use crate::feed_host::AppFeedHost;
    use eod_plugin_india_bhavcopy::bse_browser_fallback::{browser_response, BrowserFallback};
    use serde_json::Value;
    use sha2::{Digest, Sha256};
    use std::sync::{atomic::AtomicBool, Arc};
    use std::{fs, path::PathBuf, time::Duration};
    let profile = tempfile::Builder::new()
        .prefix("eod-bse-daily-proof-")
        .tempdir()
        .unwrap();
    let outputs = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../outputs");
    let evidence = tempfile::Builder::new()
        .prefix("bse-daily-browser-proof-")
        .tempdir_in(outputs)
        .unwrap()
        .keep();
    let mut context = tauri::generate_context!();
    context.config_mut().app.windows.clear();
    let app = tauri::Builder::default()
        .any_thread()
        .build(context)
        .unwrap();
    let handle = app.handle().clone();
    let saved = evidence.clone();
    let data = profile.path().to_path_buf();
    let worker = std::thread::spawn(move || {
        let result = (|| -> Result<Value, String> {
            let fallback = BrowserFallback::default();
            let host = AppFeedHost(handle.clone());
            let mut captures = Vec::new();
            for exchange in ["BSE", "BSE_INDEX"] {
                let task = DownloadTask {
                    exchange: exchange.into(),
                    trade_date: "2026-10-23".into(),
                    candidates: Vec::new(),
                };
                let stop = Arc::new(AtomicBool::new(false));
                let staged = fallback
                    .recover_with(&host, &task, stop.clone(), |scope| {
                        let bytes = crate::browser_collector::collect_proof(
                            handle.clone(),
                            scope.clone(),
                            data.clone(),
                            stop.clone(),
                        );
                        if let Ok(bytes) = &bytes {
                            fs::write(
                                saved.join(format!("{exchange}-{}.source", captures.len())),
                                bytes,
                            )
                            .map_err(|e| e.to_string())?;
                        }
                        browser_response(bytes)
                    })?
                    .ok_or("Expected the known available official source.")?;
                let StagedDownloadContent::Csv(csv) = staged.content;
                let parsed = parse_bhavcopy_csv(&csv, exchange, &task.trade_date, &[])?;
                if parsed.rows.is_empty() || parsed.debug.is_some() {
                    return Err(format!(
                        "No admitted official {exchange} source rows: {:?}",
                        parsed.debug
                    ));
                }
                fs::write(saved.join(format!("{exchange}.csv")), &csv)
                    .map_err(|e| e.to_string())?;
                captures.push(serde_json::json!({"exchange":exchange,"date":task.trade_date,"rows":parsed.rows.len(),"sha256":format!("{:x}",Sha256::digest(csv.as_bytes()))}));
            }
            Ok(
                serde_json::json!({"captures":captures,"databaseOpened":false,"databaseImport":false}),
            )
        })();
        handle.exit(0);
        result
    });
    app.run_return(|_, event| {
        if let tauri::RunEvent::ExitRequested {
            code: None, api, ..
        } = event
        {
            api.prevent_exit();
        }
    });
    let result = worker.join().unwrap();
    fs::write(
        evidence.join("proof.json"),
        serde_json::to_vec_pretty(
            &serde_json::json!({"result":result,"databaseOpened":false,"databaseImport":false}),
        )
        .unwrap(),
    )
    .unwrap();
    println!(
        "Daily source browser proof: {}\n{result:?}",
        evidence.display()
    );
    let profile_path = profile.path().canonicalize().unwrap();
    assert_eq!(
        profile_path.parent(),
        Some(std::env::temp_dir().canonicalize().unwrap().as_path())
    );
    assert!(profile_path
        .file_name()
        .unwrap()
        .to_string_lossy()
        .starts_with("eod-bse-daily-proof-"));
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
        "Temporary browser profile cleanup incomplete"
    );
    result.unwrap();
}
