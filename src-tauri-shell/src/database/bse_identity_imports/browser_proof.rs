//! Proof runs of the official BSE downloads with the real browser of the app.
use crate::database::AppResult;
use eod_plugin_india_ca::database::bse_identity_imports::master_transport::{
    client, direct, fetch, save_bundle,
};
use eod_plugin_india_ca::database::bse_identity_imports::name_history::NameScope;
use eod_plugin_india_ca::database::official_source_urls::OfficialSourceUrls;
use sha2::{Digest, Sha256};
use std::sync::{atomic::AtomicBool, Arc};
use std::{fs, path::PathBuf};

#[test]
#[ignore = "Explicit native BSE lifecycle transport proof; isolated source/profile output, no database access"]
fn native_bse_identity_lifecycle_transport_proof() {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .join("docs/changes/2026-10-30-bse-identity-403")
        .join(format!(
            "native-proof-{}",
            chrono::Utc::now().timestamp_nanos_opt().unwrap()
        ));
    let profile = root.join("browser-profile");
    fs::create_dir_all(&profile).unwrap();
    let mut context = tauri::generate_context!();
    context.config_mut().app.windows.clear();
    let app = tauri::Builder::default()
        .any_thread()
        .build(context)
        .unwrap();
    let handle = app.handle().clone();
    let evidence = root.clone();
    let worker = std::thread::spawn(move || {
        let result = (|| -> AppResult<serde_json::Value> {
            let client = client()?;
            let mut transports = Vec::new();
            let urls = OfficialSourceUrls::defaults();
            let saved = save_bundle(&evidence, &urls, &mut |status, lifecycle, url| {
                let fetched = fetch(
                    status,
                    lifecycle,
                    url,
                    &mut || direct(&client, url, &urls.bse_list_scrips_referer),
                    &mut |scope| {
                        crate::browser_collector::collect_proof(
                            handle.clone(),
                            scope,
                            profile.clone(),
                            Arc::new(AtomicBool::new(false)),
                        )
                    },
                )?;
                fs::write(evidence.join(format!("{status}.source.csv")), &fetched.0)
                    .map_err(|e| e.to_string())?;
                transports.push(serde_json::json!({"status":status,"browserRecovery":fetched.1,"bytes":fetched.0.len(),"sha256":format!("{:x}",Sha256::digest(&fetched.0))}));
                Ok(fetched)
            })?;
            Ok(
                serde_json::json!({"sources":transports,"result":saved,"databaseOpened":false,"databaseApplied":false}),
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
        root.join("proof.json"),
        serde_json::to_vec_pretty(
            &serde_json::json!({"result":result,"databaseOpened":false,"databaseApplied":false}),
        )
        .unwrap(),
    )
    .unwrap();
    println!("BSE identity native proof: {}\n{result:?}", root.display());
    result.unwrap();
}

#[test]
#[ignore = "Explicit official BSE name source discovery; isolated profile and evidence, no database"]
fn native_bse_name_source_proof() {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .join("docs/changes/2026-10-30-bse-name-history")
        .join(format!(
            "native-proof-{}",
            chrono::Utc::now().timestamp_nanos_opt().unwrap()
        ));
    let profile = root.join("browser-profile");
    fs::create_dir_all(&profile).unwrap();
    let mut context = tauri::generate_context!();
    context.config_mut().app.windows.clear();
    let app = tauri::Builder::default()
        .any_thread()
        .build(context)
        .unwrap();
    let handle = app.handle().clone();
    let evidence = root.clone();
    let worker = std::thread::spawn(move || {
        let result = crate::browser_collector::collect_proof(
            handle.clone(),
            NameScope,
            profile,
            Arc::new(AtomicBool::new(false)),
        );
        if let Ok(bytes) = &result {
            fs::write(evidence.join("official-name-history.json"), bytes).unwrap();
        }
        handle.exit(0);
        result.map(|b| b.len())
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
        root.join("proof.json"),
        serde_json::to_vec_pretty(
            &serde_json::json!({"result":result,"databaseOpened":false,"databaseApplied":false}),
        )
        .unwrap(),
    )
    .unwrap();
    println!("{}: {result:?}", root.display());
    result.unwrap();
}
