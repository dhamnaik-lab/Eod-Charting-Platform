//! The commands of the Bhavcopy window. A command names the open database and runs off the
//! main thread; the work is in the plugin crate `eod-plugin-india-bhavcopy`.
use crate::database::get_active_database_file_path;
use eod_feed_kit::batch::{BatchCancellation, BatchStop, BatchStopReply};
use eod_plugin_india_bhavcopy::batch_run::{finish_batch, run_batch, TrackedBhavcopyBatchResult};
use eod_plugin_india_bhavcopy::run_host::RunHost;
use eod_plugin_india_bhavcopy::single_download::download_one_date;
use host::AppRunHost;
use std::sync::Arc;
use tauri::{ipc::Channel, AppHandle};

pub mod bse_price_history;
pub mod calendar;
pub mod holiday_sync;
pub(crate) mod host;
pub mod settings;
pub mod types;
pub use calendar::*;
pub use holiday_sync::*;
pub use settings::*;
pub use types::*;

static TRACKED_BATCH: std::sync::LazyLock<BatchCancellation> =
    std::sync::LazyLock::new(BatchCancellation::default);

fn run_host(app: &AppHandle) -> AppResult<AppRunHost> {
    let database = get_active_database_file_path(app)?
        .ok_or_else(|| "Open a database before downloading bhavcopy data.".to_string())?;
    Ok(AppRunHost::new(app.clone(), database))
}

#[tauri::command]
pub async fn download_bhavcopy(app: AppHandle, date: Option<String>) -> AppResult<DownloadResult> {
    let host = run_host(&app)?;
    tauri::async_runtime::spawn_blocking(move || download_one_date(&host, host.database(), date))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn cancel_bhavcopy_batch(run_id: String) -> BatchStopReply {
    TRACKED_BATCH.request(&run_id)
}

#[tauri::command]
pub async fn run_tracked_bhavcopy_batch(
    app: AppHandle,
    config: BatchDownloadConfig,
    run_id: String,
    started: Channel<()>,
) -> AppResult<TrackedBhavcopyBatchResult> {
    let host = Arc::new(run_host(&app)?);
    let run = TRACKED_BATCH.start(run_id)?;
    started.send(()).map_err(|error| error.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        let app: Arc<dyn RunHost> = host.clone();
        let results = run_batch(&app, host.database(), config, &run.stop);
        let cancelled = run.finish();
        finish_batch(&*app, host.database(), results, cancelled)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn download_bhavcopy_batch(
    app: AppHandle,
    config: BatchDownloadConfig,
) -> AppResult<Vec<DownloadResult>> {
    let host = Arc::new(run_host(&app)?);
    tauri::async_runtime::spawn_blocking(move || {
        let app: Arc<dyn RunHost> = host.clone();
        let results = run_batch(&app, host.database(), config, &BatchStop::default());
        Ok(finish_batch(&*app, host.database(), results, false)?.results)
    })
    .await
    .map_err(|error| error.to_string())?
}

// The tests here run the plugin with the price store of the app.
#[cfg(all(test, windows))]
mod browser_proof;
#[cfg(test)]
mod coverage;
#[cfg(test)]
mod import_tests;
#[cfg(test)]
mod index_fallback;
#[cfg(test)]
pub(crate) mod security_admission;
#[cfg(test)]
mod stored_dates_tests;
#[cfg(test)]
pub(crate) mod test_support;
#[cfg(test)]
mod tests;
#[cfg(test)]
pub(crate) use test_support::*;
