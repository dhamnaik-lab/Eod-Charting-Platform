//! Production BSE fetch routing, bounded windows, cancellation and retained source bytes.
use super::{
    action_host::ActionHost, bse_action_fetch_client, bse_browser::Scope,
    emit_corporate_action_progress, fetch_bse_action_bytes_with_cancel,
    fetch_bse_action_text_with_cancel, AppResult, FetchCoverageRange, BSE_ACTIONS_PAGE_URL,
};
use reqwest::blocking::Client;
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::Write,
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
};

static ACTIVE_FETCH: Mutex<Option<Arc<AtomicBool>>> = Mutex::new(None);

pub struct FetchGuard(pub Arc<AtomicBool>);

impl FetchGuard {
    pub fn start() -> AppResult<Self> {
        let mut active = ACTIVE_FETCH.lock().map_err(|e| e.to_string())?;
        if active.is_some() {
            return Err(
                "An official fetch is already running. Cancel it or wait for it to finish.".into(),
            );
        }
        let cancelled = Arc::new(AtomicBool::new(false));
        *active = Some(cancelled.clone());
        Ok(Self(cancelled))
    }
}

impl Drop for FetchGuard {
    fn drop(&mut self) {
        if let Ok(mut active) = ACTIVE_FETCH.lock() {
            if active
                .as_ref()
                .is_some_and(|flag| Arc::ptr_eq(flag, &self.0))
            {
                *active = None;
            }
        }
    }
}

pub fn cancel() -> bool {
    if let Ok(active) = ACTIVE_FETCH.lock() {
        if let Some(flag) = active.as_ref() {
            flag.store(true, Ordering::SeqCst);
            return true;
        }
    }
    false
}

pub fn check_cancel(flag: &AtomicBool) -> AppResult<()> {
    if flag.load(Ordering::SeqCst) {
        Err("Official fetch cancelled. Completed windows and imported rows are saved. Use Fetch Official (without Force Re-fetch) to resume.".into())
    } else {
        Ok(())
    }
}

pub fn bounded_ranges(ranges: Vec<FetchCoverageRange>) -> AppResult<Vec<FetchCoverageRange>> {
    let mut bounded = Vec::new();
    for range in ranges {
        let mut from = chrono::NaiveDate::parse_from_str(&range.from_date, "%Y-%m-%d")
            .map_err(|e| e.to_string())?;
        let to = chrono::NaiveDate::parse_from_str(&range.to_date, "%Y-%m-%d")
            .map_err(|e| e.to_string())?;
        if from > to {
            return Err("From date cannot be after to date.".into());
        }
        loop {
            let end = from
                .checked_add_signed(chrono::Duration::days(6))
                .unwrap_or(to)
                .min(to);
            bounded.push(FetchCoverageRange {
                from_date: from.to_string(),
                to_date: end.to_string(),
            });
            if bounded.len() > 20000 {
                return Err("BSE fetch exceeds the bounded window limit.".into());
            }
            if end == to {
                break;
            }
            from = end.succ_opt().ok_or("BSE date window overflow.")?;
        }
    }
    Ok(bounded)
}

pub fn commit_window(
    connection: &rusqlite::Connection,
    range: &FetchCoverageRange,
    row_errors: u32,
    cancelled: &AtomicBool,
    errors: &mut Vec<String>,
) -> AppResult<u32> {
    check_cancel(cancelled)?;
    if !super::record_fetch_coverage_if_complete(
        connection,
        "BSE",
        "BSE_API",
        &range.from_date,
        &range.to_date,
        row_errors,
        errors,
    )? {
        return Err(format!("BSE {} to {} had {} row error(s); coverage was not marked complete. Completed earlier windows remain saved. Retry Fetch Official to resume.", range.from_date, range.to_date, row_errors));
    }
    super::inclusive_day_count(&range.from_date, &range.to_date)
}

pub struct BseSession {
    client: Client,
    warmed: bool,
    pub browser_only: bool,
    cancelled: Arc<AtomicBool>,
}

impl BseSession {
    pub fn new(cancelled: Arc<AtomicBool>) -> AppResult<Self> {
        Ok(Self {
            client: bse_action_fetch_client()?,
            warmed: false,
            browser_only: false,
            cancelled,
        })
    }

    pub fn fetch(&mut self, host: &dyn ActionHost, scope: &Scope) -> AppResult<Vec<u8>> {
        check_cancel(&self.cancelled)?;
        let (bytes, transport) = if scope.is_identity_master() {
            crate::database::bse_identity_imports::fetch_active_mapping(
                host.as_feed(),
                &scope.url,
                self.cancelled.clone(),
            )?
        } else {
            self.fetch_actions(host, scope)?
        };
        check_cancel(&self.cancelled)?;
        let capture_dir = host.data_folder()?.join("official-source-captures/bse");
        retain_capture(&capture_dir, scope, &bytes, transport)?;
        Ok(bytes)
    }

    fn fetch_actions(
        &mut self,
        host: &dyn ActionHost,
        scope: &Scope,
    ) -> AppResult<(Vec<u8>, &'static str)> {
        let client = &self.client;
        let warmed = &mut self.warmed;
        let cancelled = &self.cancelled;
        route(
            &mut self.browser_only,
            || {
                if !*warmed {
                    fetch_bse_action_text_with_cancel(
                        client,
                        BSE_ACTIONS_PAGE_URL,
                        false,
                        Some(cancelled),
                    )?;
                    *warmed = true;
                }
                let bytes =
                    fetch_bse_action_bytes_with_cancel(client, &scope.url, true, Some(cancelled))?;
                scope.validate(200, &bytes)?;
                Ok(bytes)
            },
            || {
                check_cancel(cancelled)?;
                emit_corporate_action_progress(host, 10, format!(
                    "BSE direct access unavailable. Collecting official rows through the app browser for {} to {}...",
                    scope.from, scope.to
                ));
                host.collect_bse_actions(scope, cancelled.clone())
            },
        )
    }
}

fn route(
    browser_only: &mut bool,
    direct: impl FnOnce() -> AppResult<Vec<u8>>,
    browser: impl FnOnce() -> AppResult<Vec<u8>>,
) -> AppResult<(Vec<u8>, &'static str)> {
    if *browser_only {
        return browser().map(|body| (body, "webview2"));
    }
    match direct() {
        Ok(body) => Ok((body, "http")),
        Err(direct_error) => {
            *browser_only = true;
            browser().map(|body| (body, "webview2")).map_err(|error| format!(
                "BSE automatic collection failed. Direct request: {direct_error}. App browser: {error}. Completed windows remain saved; retry Fetch Official to resume."
            ))
        }
    }
}

fn retain_capture(folder: &Path, scope: &Scope, bytes: &[u8], transport: &str) -> AppResult<()> {
    scope.validate(200, bytes)?;
    fs::create_dir_all(folder).map_err(|e| e.to_string())?;
    let hash = format!("{:x}", Sha256::digest(bytes));
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|e| e.to_string())?
        .as_nanos();
    let stem = format!("{}_{}_{}_{}", scope.from, scope.to, stamp, &hash[..16]);
    let extension = if scope.is_identity_master() {
        "csv"
    } else {
        "json"
    };
    let body_path = folder.join(format!("{stem}.{extension}"));
    let manifest_path = folder.join(format!("{stem}.manifest.json"));
    let manifest = serde_json::json!({
        "source": if scope.is_identity_master() { "BSE_IDENTITY_MASTER" } else { "BSE_API" }, "transport": transport, "url": scope.url,
        "fromDate": scope.from, "toDate": scope.to, "httpStatus": 200,
        "sha256": hash, "bytes": bytes.len(), "rows": scope.validate(200, bytes)?,
        "capturedAt": chrono::Utc::now().to_rfc3339(),
    });
    for (path, payload) in [
        (body_path, bytes.to_vec()),
        (
            manifest_path,
            serde_json::to_vec_pretty(&manifest).map_err(|e| e.to_string())?,
        ),
    ] {
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
            .map_err(|e| format!("Cannot retain BSE source capture: {e}"))?;
        file.write_all(&payload)
            .and_then(|_| file.sync_data())
            .map_err(|e| format!("Cannot retain BSE source capture: {e}"))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bse_fetch_windows_preserve_leap_days_and_gaps() {
        let windows = bounded_ranges(vec![
            FetchCoverageRange {
                from_date: "2024-02-26".into(),
                to_date: "2024-03-05".into(),
            },
            FetchCoverageRange {
                from_date: "2024-03-09".into(),
                to_date: "2024-03-09".into(),
            },
        ])
        .unwrap();
        assert_eq!(
            windows
                .iter()
                .map(|w| (w.from_date.as_str(), w.to_date.as_str()))
                .collect::<Vec<_>>(),
            vec![
                ("2024-02-26", "2024-03-03"),
                ("2024-03-04", "2024-03-05"),
                ("2024-03-09", "2024-03-09")
            ]
        );
    }
    #[test]
    fn bse_fetch_routes_to_browser_once_and_keeps_refusals_as_errors() {
        let mut browser_only = false;
        assert_eq!(
            route(
                &mut browser_only,
                || Err("403".into()),
                || Ok(b"[]".to_vec())
            )
            .unwrap()
            .1,
            "webview2"
        );
        assert!(browser_only);
        assert!(route(
            &mut browser_only,
            || panic!("must not retry direct access"),
            || Err("403".into())
        )
        .is_err());
        let mut direct_mode = false;
        assert_eq!(
            route(
                &mut direct_mode,
                || Ok(b"[]".to_vec()),
                || panic!("unnecessary browser")
            )
            .unwrap()
            .1,
            "http"
        );
    }
    #[test]
    fn bse_fetch_guard_serializes_fetch_and_cancels_without_affecting_next_run() {
        let guard = FetchGuard::start().unwrap();
        assert!(FetchGuard::start().is_err());
        assert!(cancel());
        assert!(check_cancel(&guard.0).is_err());
        drop(guard);
        let next = FetchGuard::start().unwrap();
        assert!(check_cancel(&next.0).is_ok());
    }
    #[test]
    fn bse_fetch_retains_valid_empty_capture_but_rejects_truncated_json() {
        let folder = tempfile::tempdir().unwrap();
        let scope = Scope::new("2026-10-24", "2026-10-24").unwrap();
        retain_capture(folder.path(), &scope, b"[]", "webview2").unwrap();
        assert_eq!(fs::read_dir(folder.path()).unwrap().count(), 2);
        assert!(retain_capture(folder.path(), &scope, b"[{", "webview2").is_err());
        assert_eq!(fs::read_dir(folder.path()).unwrap().count(), 2);
    }

    #[test]
    fn bse_fetch_coverage_resumes_after_row_failure_or_cancellation() {
        let connection = rusqlite::Connection::open_in_memory().unwrap();
        crate::database::prepare_database_connection(&connection).unwrap();
        let ranges = bounded_ranges(vec![FetchCoverageRange {
            from_date: "2026-10-01".into(),
            to_date: "2026-10-16".into(),
        }])
        .unwrap();
        let cancelled = AtomicBool::new(false);
        let mut errors = Vec::new();
        assert_eq!(
            commit_window(&connection, &ranges[0], 0, &cancelled, &mut errors).unwrap(),
            7
        );
        assert!(commit_window(&connection, &ranges[1], 1, &cancelled, &mut errors).is_err());
        cancelled.store(true, Ordering::SeqCst);
        assert!(commit_window(&connection, &ranges[2], 0, &cancelled, &mut errors).is_err());
        let missing = super::super::load_missing_fetch_ranges(
            &connection,
            "BSE",
            "BSE_API",
            "2026-10-01",
            "2026-10-16",
        )
        .unwrap();
        assert_eq!(missing.len(), 1);
        assert_eq!(missing[0].from_date, "2026-10-08");
        assert_eq!(missing[0].to_date, "2026-10-16");
    }
}
