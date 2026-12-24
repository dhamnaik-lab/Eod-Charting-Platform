// The desktop commands of the intraday scan and of the live scan (scanner
// roadmap, phases 7 and 10).
//
// A thin wrapper: it finds the active database and calls `intraday_scan.rs`,
// which holds everything a scan decides. A scan reads with connections of its
// own, so charts stay responsive while it runs.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter};

use super::connection_registry::{
    open_read_only_connection_for_folder, resolve_active_database_folder,
};
use super::intraday_scan::{
    check_intraday_scan_input, run_intraday_scan as scan_stored_bars, IntradayScanInput,
    IntradayScanReport, ScanClock, DEFAULT_INTRADAY_SCAN_WORKERS,
};
use super::live_feed_command::current as current_feed;
use super::live_scan::run_live_scan;
use super::AppResult;

/// Sent while a scan runs, at most ten times a second, and once at its end.
pub const INTRADAY_SCAN_PROGRESS_EVENT: &str = "intraday-scan:progress";

/// Sent after every pass of a live scan, see `LiveScanUpdate`.
pub const LIVE_SCAN_UPDATE_EVENT: &str = "live-scan:update";
/// Sent once when a live scan has ended, with the error that ended it, if any.
pub const LIVE_SCAN_END_EVENT: &str = "live-scan:end";
/// How often a live scan looks whether the feed has saved new ticks.
const LOOK_EVERY: Duration = Duration::from_millis(500);

/// Room for one running scan, with its stop sign.
struct Slot {
    running: Mutex<Option<Arc<AtomicBool>>>,
}

static STORED_SCAN: Slot = Slot::new();
static LIVE_SCAN: Slot = Slot::new();

/// A running scan's place in its slot. Dropping it frees the slot.
struct Ticket {
    slot: &'static Slot,
    stop: Arc<AtomicBool>,
}

impl Slot {
    const fn new() -> Slot {
        Slot {
            running: Mutex::new(None),
        }
    }

    fn begin(&'static self, taken: &str) -> Result<Ticket, String> {
        let mut running = self.running.lock().unwrap_or_else(PoisonError::into_inner);
        if running.is_some() {
            return Err(taken.to_string());
        }
        let stop = Arc::new(AtomicBool::new(false));
        *running = Some(Arc::clone(&stop));
        Ok(Ticket { slot: self, stop })
    }

    /// Asks the running scan to stop. False when none was running.
    fn stop(&self) -> bool {
        let running = self.running.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(stop) = running.as_ref() {
            stop.store(true, Ordering::Release);
        }
        running.is_some()
    }
}

impl Drop for Ticket {
    fn drop(&mut self) {
        *self
            .slot
            .running
            .lock()
            .unwrap_or_else(PoisonError::into_inner) = None;
    }
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StopIntradayScanResult {
    /// False when no such scan was running.
    pub stopped: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveScanEnd {
    pub error: Option<String>,
}

/// Scans the stored 1-minute bars of the active database, grouped to 5 or 15
/// minutes. Nothing is written. Progress is sent as `intraday-scan:progress`.
#[tauri::command]
pub async fn run_intraday_scan(
    app: AppHandle,
    input: IntradayScanInput,
) -> AppResult<IntradayScanReport> {
    tauri::async_runtime::spawn_blocking(move || {
        let ticket =
            STORED_SCAN.begin("Another intraday scan is running. Wait for it, or cancel it.")?;
        let folder_path = resolve_active_database_folder(&app)?
            .ok_or_else(|| "Open a database before scanning.".to_string())?;
        scan_stored_bars(
            &folder_path,
            &|| open_read_only_connection_for_folder(&folder_path),
            &input,
            ScanClock::Wall(chrono::Utc::now().timestamp_micros()),
            DEFAULT_INTRADAY_SCAN_WORKERS,
            &ticket.stop,
            &mut |progress| {
                let _ = app.emit(INTRADAY_SCAN_PROGRESS_EVENT, progress);
            },
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Asks the running intraday scan to stop. Its report then holds what was done.
#[tauri::command]
pub fn cancel_intraday_scan() -> AppResult<StopIntradayScanResult> {
    Ok(StopIntradayScanResult {
        stopped: STORED_SCAN.stop(),
    })
}

/// Scans the symbols of the running live feed each time it has saved its
/// ticks, until the feed ends or the scan is stopped. The results come as
/// `live-scan:update`.
#[tauri::command]
pub async fn start_live_scan(app: AppHandle, input: IntradayScanInput) -> AppResult<()> {
    tauri::async_runtime::spawn_blocking(move || {
        check_intraday_scan_input(&input)?;
        let session = current_feed()
            .filter(|session| session.is_running())
            .ok_or("Start a live feed or a replay first.")?;
        let folder_path = resolve_active_database_folder(&app)?
            .ok_or_else(|| "Open a database before scanning.".to_string())?;
        // A feed goes on when another database is opened.
        if !session.saves_into(&folder_path) {
            return Err("The running feed saves into another database.".to_string());
        }
        let ticket = LIVE_SCAN.begin("A live scan is running. Stop it before starting another.")?;
        std::thread::Builder::new()
            .name("live-scan".to_string())
            .spawn(move || {
                let result = run_live_scan(
                    &folder_path,
                    &|| open_read_only_connection_for_folder(&folder_path),
                    &session,
                    &input,
                    DEFAULT_INTRADAY_SCAN_WORKERS,
                    LOOK_EVERY,
                    &ticket.stop,
                    &mut |update| {
                        let _ = app.emit(LIVE_SCAN_UPDATE_EVENT, update);
                    },
                );
                drop(ticket);
                let error = result.err();
                if let Some(error) = &error {
                    crate::runtime::log_data_path_event("WARN", &format!("live-scan: {error}"));
                }
                let _ = app.emit(LIVE_SCAN_END_EVENT, LiveScanEnd { error });
            })
            .map(|_| ())
            .map_err(|error| format!("The live scan could not be started: {error}"))
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Asks the live scan to stop. The feed goes on.
#[tauri::command]
pub fn stop_live_scan() -> AppResult<StopIntradayScanResult> {
    Ok(StopIntradayScanResult {
        stopped: LIVE_SCAN.stop(),
    })
}
