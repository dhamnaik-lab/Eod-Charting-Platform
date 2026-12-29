// The desktop command of the bounded intraday read (IEOD-01, phase I5).
//
// A thin wrapper, like `get_eod_data_raw`: it finds the active database, reads
// one page with `read_intraday_history` and sends it as raw bytes. The read
// itself and everything it decides live in `intraday_history.rs`.

use std::sync::{Arc, Mutex, PoisonError, Weak};

use serde::Deserialize;
use tauri::AppHandle;

use super::connection_registry::{resolve_active_database_folder, with_connection_for_folder};
use super::data_source::seen_folder;
use super::intraday_bar_refresh::read_spike_filter;
use super::intraday_history::{
    encode_intraday_history_page, read_intraday_history, IntradayHistoryInput,
};
use super::intraday_settings_store::stored_daily_bar_clock;
use super::intraday_symbols::{read_intraday_coverage, IntradayCoverage, IntradayCoverageInput};
use super::intraday_tick_csv::normalize_name;
use super::intraday_time::TimeFrame;
use super::live_chart_bars::LiveCharts;
use super::live_feed_command::current;
use super::live_feed_session::LiveFeedSession;
use super::AppResult;

/// Version 1 of the intraday history read: one symbol, one time frame, one
/// range of time, one page. The response layout is described at
/// `encode_intraday_history_page`.
#[tauri::command]
pub async fn get_intraday_history_raw(
    app: AppHandle,
    input: IntradayHistoryInput,
) -> AppResult<tauri::ipc::Response> {
    tauri::async_runtime::spawn_blocking(move || {
        let folder_path = resolve_active_database_folder(&app)?
            .ok_or_else(|| "No active database".to_string())?;
        // `false`: a read never creates a database.
        let page = with_connection_for_folder(&app, &folder_path, false, |connection| {
            read_intraday_history(&folder_path, connection, &input)
        })?;
        encode_intraday_history_page(&page).map(tauri::ipc::Response::new)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// IEOD-01 I6: what intraday data one symbol has, for the time frame menu.
/// It looks at the stored files and writes nothing.
#[tauri::command]
pub async fn get_intraday_coverage(
    app: AppHandle,
    input: IntradayCoverageInput,
) -> AppResult<IntradayCoverage> {
    tauri::async_runtime::spawn_blocking(move || {
        let folder_path = resolve_active_database_folder(&app)?
            .ok_or_else(|| "No active database".to_string())?;
        read_intraday_coverage(&folder_path, &input)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// The charts of the feed that runs, or of the last one.
static LIVE_CHARTS: Mutex<(Weak<LiveFeedSession>, Option<LiveCharts>)> =
    Mutex::new((Weak::new(), None));

/// A chart on screen that follows the running feed.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LiveChartBarsInput {
    /// The database that the user saw.
    database_path: String,
    exchange: String,
    symbol: String,
    time_frame: String,
}

/// The newest bars of a chart with every price of the running feed, in the form
/// of a page of history. Empty when the feed has none for it. Writes nothing.
#[tauri::command]
pub async fn get_live_chart_bars_raw(
    app: AppHandle,
    input: LiveChartBarsInput,
) -> AppResult<tauri::ipc::Response> {
    tauri::async_runtime::spawn_blocking(move || {
        let folder = seen_folder(&app, &input.database_path)?;
        let running =
            |session: &Arc<LiveFeedSession>| session.is_running() && session.saves_into(&folder);
        let Some(session) = current().filter(running) else {
            return Ok(tauri::ipc::Response::new(Vec::new()));
        };
        let exchange = normalize_name(&input.exchange);
        let symbol = normalize_name(&input.symbol);
        let time_frame = TimeFrame::parse(&input.time_frame)?.normalized();
        let page = with_connection_for_folder(&app, &folder, false, |connection| {
            let offset = crate::runtime::pc_utc_offset_minutes();
            let clock = stored_daily_bar_clock(connection, &exchange, offset)?;
            let filter = read_spike_filter(connection)?;
            let mut charts = LIVE_CHARTS.lock().unwrap_or_else(PoisonError::into_inner);
            if !Weak::ptr_eq(&charts.0, &Arc::downgrade(&session)) {
                *charts = (Arc::downgrade(&session), None);
            }
            let charts = charts.1.get_or_insert_with(LiveCharts::default);
            let chart = (exchange.as_str(), symbol.as_str(), time_frame);
            charts.read(&session, &folder, connection, chart, clock, filter)
        })?;
        let bytes = page.map(|page| encode_intraday_history_page(&page));
        Ok(tauri::ipc::Response::new(
            bytes.transpose()?.unwrap_or_default(),
        ))
    })
    .await
    .map_err(|error| error.to_string())?
}
