// The desktop commands of the live feed (scanner roadmap, phase 9).
//
// One feed runs at a time: a replay or a broker, never both. It belongs to
// the database that was open when it was started, and holds that database in
// use until it ends. Nothing here is called when the app starts: a feed runs
// only after the user started it.

use std::path::Path;
use std::sync::{Arc, Mutex, PoisonError};

use chrono::Datelike;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

use eod_plugin_sdk::live_feed::LiveFeedV1;

use super::connection_registry::{open_connection_for_folder, resolve_active_database_folder};
use super::database_use::DatabasePath;
use super::intraday_format::days_from_civil;
use super::intraday_store::INTRADAY_MARKET_TIME_ZONE_KEY;
use super::intraday_tick_csv::{normalize_name, validate_exchange, validate_symbol};
use super::intraday_time::parse_utc_offset;
use super::live_feed_replay::{ReplayFeed, ReplayRequest, ReplaySpeed};
use super::live_feed_session::{
    run_live_feed, LiveFeedLimits, LiveFeedSession, LiveFeedStatus, LIVE_FEED_VERSION,
};
use super::live_tick_join::save_waiting_live_logs;
use super::live_tick_log::live_log_files;
use super::settings::read_setting_value;
use super::AppResult;

/// Sent while a feed runs, at most four times a second, and once at its end.
pub const LIVE_FEED_STATUS_EVENT: &str = "live-feed:status";

pub(super) const NO_DATABASE: &str = "Open a database before starting a feed.";
pub(super) const FEED_RUNNING: &str = "A feed is running. Stop it before starting another.";

/// The feed that runs, or the last one that ran.
static LIVE_FEED: Mutex<Option<Arc<LiveFeedSession>>> = Mutex::new(None);

pub(super) fn current() -> Option<Arc<LiveFeedSession>> {
    LIVE_FEED
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .clone()
}

/// Whether a feed runs now, whichever it is.
pub(super) fn is_running() -> bool {
    current().is_some_and(|session| session.is_running())
}

/// Runs a feed on a thread of its own, as the one feed of the app. When
/// another feed runs, this one is refused and dropped.
pub(super) fn start_feed(
    app: AppHandle,
    folder: DatabasePath,
    connection: Connection,
    mut feed: Box<dyn LiveFeedV1>,
) -> Result<(), String> {
    let session = Arc::new(LiveFeedSession::new());
    {
        let mut slot = LIVE_FEED.lock().unwrap_or_else(PoisonError::into_inner);
        if slot.as_ref().is_some_and(|running| running.is_running()) {
            return Err(FEED_RUNNING.to_string());
        }
        session.begin();
        *slot = Some(Arc::clone(&session));
    }
    let running = Arc::clone(&session);
    let spawned = std::thread::Builder::new()
        .name("live-feed".to_string())
        .spawn(move || {
            // `folder` keeps the database in use until the feed has ended.
            let result = run_live_feed(
                &folder,
                connection,
                feed.as_mut(),
                &running,
                &LiveFeedLimits::default(),
                &|status| {
                    let _ = app.emit(LIVE_FEED_STATUS_EVENT, status);
                },
            );
            if let Err(error) = result {
                crate::runtime::log_data_path_event("WARN", &format!("live-feed: {error}"));
            }
        });
    if let Err(error) = spawned {
        let error = format!("The feed could not be started: {error}");
        session.fail(error.clone());
        return Err(error);
    }
    Ok(())
}

fn check_version(version: u32) -> Result<(), String> {
    if version == LIVE_FEED_VERSION {
        Ok(())
    } else {
        Err("Unsupported live feed version.".to_string())
    }
}

/// A request that names nothing but its version.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LiveFeedInput {
    pub version: u32,
}

/// What to replay.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StartLiveReplayInput {
    pub version: u32,
    pub exchange: String,
    pub symbols: Vec<String>,
    /// The UTC day, as `YYYYMMDD`.
    pub day: String,
    pub speed: ReplaySpeed,
    /// The exchange name the replayed ticks are stored under.
    pub save_as_exchange: String,
}

/// The feed and what waits in the log of the open database.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveFeedOverview {
    pub version: u32,
    pub running: bool,
    pub feed: Option<LiveFeedStatus>,
    /// Log files no feed is writing to: the app was closed or stopped on them.
    pub waiting_logs: u64,
    pub waiting_log_bytes: u64,
}

/// What saving the waiting ticks did.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveWaitingTicksResult {
    pub version: u32,
    pub logs_saved: u64,
    pub trades_read: u64,
    pub trades_stored: u64,
    pub damaged_logs: u64,
}

fn day_number(day: &str) -> Result<i64, String> {
    let wrong = || format!("{day:?} is no day. Write it as YYYYMMDD, such as 20261001.");
    if day.len() != 8 || !day.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err(wrong());
    }
    let date = chrono::NaiveDate::parse_from_str(day, "%Y%m%d").map_err(|_| wrong())?;
    Ok(days_from_civil(
        i64::from(date.year()),
        i64::from(date.month()),
        i64::from(date.day()),
    ))
}

/// Checks a replay request and brings its names into the form they are
/// stored in.
pub(crate) fn replay_request(
    connection: &Connection,
    input: &StartLiveReplayInput,
    pc_utc_offset_minutes: i16,
) -> Result<ReplayRequest, String> {
    check_version(input.version)?;
    let exchange = normalize_name(&input.exchange);
    validate_exchange(&exchange)?;
    let save_as_exchange = normalize_name(&input.save_as_exchange);
    validate_exchange(&save_as_exchange)?;
    let mut symbols: Vec<String> = Vec::with_capacity(input.symbols.len());
    for symbol in &input.symbols {
        let symbol = normalize_name(symbol);
        validate_symbol(&symbol)?;
        if !symbols.contains(&symbol) {
            symbols.push(symbol);
        }
    }
    Ok(ReplayRequest {
        exchange,
        symbols,
        day_number: day_number(input.day.trim())?,
        speed: input.speed,
        save_as_exchange,
        utc_offset_minutes: match read_setting_value(connection, INTRADAY_MARKET_TIME_ZONE_KEY)? {
            Some(text) => parse_utc_offset(&text)?,
            None => pc_utc_offset_minutes,
        },
    })
}

fn waiting_logs(database_folder: &Path) -> Result<(u64, u64), String> {
    let mut bytes = 0;
    let files = live_log_files(database_folder)?;
    for path in &files {
        // A log may be joined and removed while this counts.
        bytes += std::fs::metadata(path).map_or(0, |metadata| metadata.len());
    }
    Ok((files.len() as u64, bytes))
}

pub(super) fn overview(database_folder: Option<&Path>) -> Result<LiveFeedOverview, String> {
    let session = current();
    let running = session.as_ref().is_some_and(|session| session.is_running());
    let (waiting_logs, waiting_log_bytes) = match database_folder {
        Some(folder) if !running => waiting_logs(folder)?,
        _ => (0, 0),
    };
    Ok(LiveFeedOverview {
        version: LIVE_FEED_VERSION,
        running,
        feed: session.map(|session| session.status()),
        waiting_logs,
        waiting_log_bytes,
    })
}

/// Starts to replay one stored day of ticks through the live feed.
#[tauri::command]
pub async fn start_live_replay(
    app: AppHandle,
    input: StartLiveReplayInput,
) -> AppResult<LiveFeedOverview> {
    tauri::async_runtime::spawn_blocking(move || {
        check_version(input.version)?;
        let folder =
            resolve_active_database_folder(&app)?.ok_or_else(|| NO_DATABASE.to_string())?;
        let connection = open_connection_for_folder(&folder, false)?;
        let request = replay_request(&connection, &input, crate::runtime::pc_utc_offset_minutes())?;
        let feed = ReplayFeed::open(&folder, &request)?;
        start_feed(app, folder, connection, Box::new(feed))?;
        overview(None)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Asks the running feed to stop. It answers at once; the status event says
/// when the feed has stopped and its last ticks are saved.
#[tauri::command]
pub fn stop_live_feed(input: LiveFeedInput) -> AppResult<LiveFeedOverview> {
    check_version(input.version)?;
    if let Some(session) = current() {
        session.stop();
    }
    overview(None)
}

/// How the feed stands and whether ticks wait in the log. Nothing is written.
#[tauri::command]
pub async fn get_live_feed(app: AppHandle, input: LiveFeedInput) -> AppResult<LiveFeedOverview> {
    tauri::async_runtime::spawn_blocking(move || {
        check_version(input.version)?;
        let folder = resolve_active_database_folder(&app)?;
        overview(folder.as_deref())
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Saves the ticks a feed left in the log when the app was closed or stopped.
#[tauri::command]
pub async fn save_waiting_live_ticks(
    app: AppHandle,
    input: LiveFeedInput,
) -> AppResult<SaveWaitingTicksResult> {
    tauri::async_runtime::spawn_blocking(move || {
        check_version(input.version)?;
        let folder =
            resolve_active_database_folder(&app)?.ok_or_else(|| NO_DATABASE.to_string())?;
        let connection = open_connection_for_folder(&folder, false)?;
        let report = save_waiting_live_logs(&folder, &connection)?;
        Ok(SaveWaitingTicksResult {
            version: LIVE_FEED_VERSION,
            logs_saved: report.logs_saved,
            trades_read: report.trades_read,
            trades_stored: report.trades_stored,
            damaged_logs: report.damaged_logs,
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
#[path = "live_feed_command_tests.rs"]
mod tests;
