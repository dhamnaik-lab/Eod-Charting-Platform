//! A proof run of the official BSE fetch with the real browser of the app.
use super::bse_browser::{self, ActionFeedHost};
use super::*;
use eod_feed_kit::host::{BrowserRequest, FeedHost};
use eod_plugin_india_ca::database::corporate_action_imports::action_host::ActionHost;
use eod_plugin_india_ca::database::corporate_action_imports::bse_browser::Scope;
use eod_plugin_india_ca::database::corporate_action_imports::bse_fetch::{
    cancel, BseSession, FetchGuard,
};
use std::fs;
use std::path::PathBuf;
use std::sync::{atomic::AtomicBool, Arc};
use tauri::Manager;

/// The app with a browser profile and a data folder that only this run uses.
struct ProofHost {
    app: AppHandle,
    feed: ActionFeedHost,
    profile: PathBuf,
    data_folder: PathBuf,
}

impl FeedHost for ProofHost {
    fn progress(&self, percent: u32, message: String) {
        self.feed.progress(percent, message);
    }

    fn log(&self, level: &str, event: &str, detail: Option<&str>) {
        self.feed.log(level, event, detail);
    }

    fn data_folder(&self) -> Result<PathBuf, String> {
        Ok(self.data_folder.clone())
    }

    fn collect_in_browser(
        &self,
        request: Arc<dyn BrowserRequest>,
        cancelled: Arc<AtomicBool>,
    ) -> Result<Vec<u8>, String> {
        self.feed.collect_in_browser(request, cancelled)
    }
}

impl ActionHost for ProofHost {
    fn as_feed(&self) -> &dyn FeedHost {
        self
    }

    fn collect_bse_actions(
        &self,
        scope: &Scope,
        cancelled: Arc<AtomicBool>,
    ) -> Result<Vec<u8>, String> {
        bse_browser::collect(
            self.app.clone(),
            scope.clone(),
            self.profile.clone(),
            cancelled,
        )
    }
}

#[test]
#[ignore = "Explicit live production BSE route with isolated in-memory storage and retained captures"]
fn bse_fetch_production_live() {
    let outputs = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../outputs");
    let evidence = tempfile::Builder::new()
        .prefix("bse-production-fetch-")
        .tempdir_in(outputs)
        .unwrap()
        .keep();
    let captures = evidence.join("official-source-captures/bse");
    let profile = tempfile::Builder::new()
        .prefix("eod-bse-proof-profile-")
        .tempdir()
        .unwrap();
    let profile_path = profile.path().to_path_buf();
    let data_folder = evidence.clone();
    let mut context = tauri::generate_context!();
    context.config_mut().app.windows.clear();
    let app = tauri::Builder::default()
        .any_thread()
        .build(context)
        .unwrap();
    let handle = app.handle().clone();
    let host = ProofHost {
        app: handle.clone(),
        feed: ActionFeedHost::new(&handle),
        profile: profile_path,
        data_folder,
    };
    let worker = std::thread::spawn(move || {
        let result = (|| -> AppResult<serde_json::Value> {
            let connection = rusqlite::Connection::open_in_memory().map_err(|e| e.to_string())?;
            let database_folder = tempfile::tempdir().map_err(|e| e.to_string())?;
            crate::database::prepare_database_connection(&connection)?;
            // Match the normal user workflow: missing instrument codes are
            // collected by Fetch itself, before its CA date windows.
            connection
                .execute(
                    "INSERT INTO instruments(symbol,exchange,isin,name)
                VALUES('GPTHEALTH','BSE','INE486R01017','GPT Healthcare Ltd')",
                    [],
                )
                .map_err(|e| e.to_string())?;
            let run = |from: &str, to: &str| -> AppResult<CorporateActionOfficialFetchResult> {
                let guard = FetchGuard::start()?;
                let session = BseSession::new(guard.0.clone())?;
                fetch_official_corporate_actions_with_session(
                    &host,
                    &connection,
                    database_folder.path(),
                    &CorporateActionOfficialFetchInput {
                        exchange: "BSE".into(),
                        from_date: from.into(),
                        to_date: to.into(),
                        force_refresh: Some(false),
                    },
                    guard.0.clone(),
                    Some(session),
                )
            };
            let recent = run("2026-10-15", "2026-10-24")?;
            let mapped_code: Option<String> = connection.query_row("SELECT bse_security_code FROM instruments WHERE exchange='BSE' AND symbol='GPTHEALTH'",[],|r|r.get(0)).map_err(|e|e.to_string())?;
            if mapped_code.as_deref() != Some("544131") {
                return Err(format!(
                    "Official identity mapping failed: {mapped_code:?}; {:?}",
                    recent.errors
                ));
            }
            let identity_mappings = 1;
            if recent.fetched_ranges != 2 || recent.fetched_days != 10 || recent.rows_read == 0 {
                return Err("Recent-window coverage/rows did not match the request.".into());
            }
            let capture_count = fs::read_dir(&captures).map_err(|e| e.to_string())?.count();
            let cached = run("2026-10-15", "2026-10-24")?;
            if cached.fetched_days != 0
                || cached.cached_days != 10
                || fs::read_dir(&captures).map_err(|e| e.to_string())?.count() != capture_count
            {
                return Err("Cached retry downloaded data again.".into());
            }
            let historical = run("2016-03-01", "2016-03-07")?;
            let early = run("1990-01-01", "1990-01-07")?;
            let weekend = run("2026-10-25", "2026-10-25")?;
            if weekend.rows_read != 0 || weekend.fetched_days != 1 {
                return Err("Empty-period coverage was not handled correctly.".into());
            }
            let guard = FetchGuard::start()?;
            let mut session = BseSession::new(guard.0.clone())?;
            session.browser_only = true;
            let stop = std::thread::spawn(|| {
                std::thread::sleep(std::time::Duration::from_millis(30));
                cancel()
            });
            let interrupted = fetch_official_corporate_actions_with_session(
                &host,
                &connection,
                database_folder.path(),
                &CorporateActionOfficialFetchInput {
                    exchange: "BSE".into(),
                    from_date: "2026-10-08".into(),
                    to_date: "2026-10-08".into(),
                    force_refresh: Some(false),
                },
                guard.0.clone(),
                Some(session),
            );
            let stop_sent = stop.join().map_err(|_| "Cancellation worker failed.")?;
            if !stop_sent
                || !interrupted
                    .as_ref()
                    .is_err_and(|error| error.to_lowercase().contains("cancelled"))
            {
                return Err(format!("Native cancellation check failed: request_sent={stop_sent}, result={interrupted:?}, window_remaining={}", handle.get_webview_window("bse-source-collector").is_some()));
            }
            let covered: i64 = connection.query_row("SELECT COUNT(*) FROM corporate_action_fetch_coverage WHERE from_date = '2026-10-08'", [], |row| row.get(0)).map_err(|e| e.to_string())?;
            let canonical: i64 = connection
                .query_row("SELECT COUNT(*) FROM corporate_actions", [], |row| {
                    row.get(0)
                })
                .map_err(|e| e.to_string())?;
            let approved: i64 = connection
                .query_row(
                    "SELECT COUNT(*) FROM corporate_action_imports WHERE approved_at IS NOT NULL",
                    [],
                    |row| row.get(0),
                )
                .map_err(|e| e.to_string())?;
            if covered != 0
                || canonical != 0
                || approved != 0
                || handle.get_webview_window("bse-source-collector").is_some()
            {
                return Err("Cancellation, approval isolation or browser cleanup failed.".into());
            }
            Ok(
                serde_json::json!({ "recentRows": recent.rows_read, "recentWindows": recent.fetched_ranges, "cachedDays": cached.cached_days,
                "historicalRows": historical.rows_read, "earlyRows": early.rows_read, "weekendRows": weekend.rows_read,
                "cancelledWindowCovered": covered, "approvedRows": approved, "canonicalActions": canonical, "database": "isolated in-memory", "browserClosed": true,
                "identityMappings": identity_mappings, "identityCode": mapped_code }),
            )
        })();
        handle.exit(0);
        result
    });
    app.run_return(|_, event| {
        // This test has no main window. Keep its event loop alive between
        // collector windows until the worker explicitly calls exit(0).
        if let tauri::RunEvent::ExitRequested {
            code: None, api, ..
        } = event
        {
            api.prevent_exit();
        }
    });
    let result = worker.join().unwrap();
    let cleanup = bse_browser::close_profile(profile);
    let manifest = serde_json::json!({ "result": result, "profileCleanup": cleanup });
    fs::write(
        evidence.join("manifest.json"),
        serde_json::to_vec_pretty(&manifest).unwrap(),
    )
    .unwrap();
    println!(
        "BSE production-route evidence: {}\n{manifest}",
        evidence.display()
    );
    result.unwrap();
    cleanup.unwrap();
}
