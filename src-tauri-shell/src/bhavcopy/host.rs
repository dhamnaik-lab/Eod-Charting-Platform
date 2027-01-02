//! The app, as the Bhavcopy plugin sees it.
use super::types::{AppResult, DownloadResult, ProgressPayload};
use crate::browser_collector::collect_official;
use crate::database::database_use::DatabasePath;
use crate::database::price_store::CorePriceStore;
use crate::database::{
    emit_database_changed, explain_price_store_busy, get_active_database_file_path,
    get_app_snapshot_internal, invalidate_cached_db_stats, try_acquire_price_store_operation,
    PriceStoreOperationKind, SnapshotOptions,
};
use crate::runtime::log_runtime_event;
use eod_feed_kit::host::{BrowserRequest, FeedHost, PriceStore};
use eod_plugin_india_bhavcopy::import_recovery;
use eod_plugin_india_bhavcopy::run_host::RunHost;
use std::any::Any;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use std::time::Instant;
use tauri::{AppHandle, Emitter, Manager};

fn emit_progress(app: &AppHandle, progress: u32, message: String) {
    let _ = app.emit("bhavcopy:progress", ProgressPayload { progress, message });
}

pub(crate) struct AppFeedHost(pub(crate) AppHandle);

impl FeedHost for AppFeedHost {
    fn progress(&self, percent: u32, message: String) {
        emit_progress(&self.0, percent, message);
    }

    fn log(&self, level: &str, event: &str, detail: Option<&str>) {
        log_runtime_event(&self.0, level, event, detail);
    }

    fn data_folder(&self) -> Result<PathBuf, String> {
        self.0.path().app_data_dir().map_err(|e| e.to_string())
    }

    fn collect_in_browser(
        &self,
        request: Arc<dyn BrowserRequest>,
        cancelled: Arc<AtomicBool>,
    ) -> Result<Vec<u8>, String> {
        collect_official(self.0.clone(), request, cancelled)
    }
}

/// Finishes earlier imports before prices are written, whoever writes them.
pub(crate) fn recover_pending(app: &AppHandle, database: &Path) -> AppResult<()> {
    import_recovery::recover_pending(&AppFeedHost(app.clone()), &CorePriceStore, database)
}

/// One run of a download. It keeps the database in use until the run is over.
pub(crate) struct AppRunHost {
    app: AppFeedHost,
    database: DatabasePath,
}

impl AppRunHost {
    pub(crate) fn new(app: AppHandle, database: DatabasePath) -> Self {
        Self {
            app: AppFeedHost(app),
            database,
        }
    }

    pub(crate) fn database(&self) -> &Path {
        &self.database
    }
}

impl FeedHost for AppRunHost {
    fn progress(&self, percent: u32, message: String) {
        self.app.progress(percent, message);
    }

    fn log(&self, level: &str, event: &str, detail: Option<&str>) {
        self.app.log(level, event, detail);
    }

    fn data_folder(&self) -> Result<PathBuf, String> {
        self.app.data_folder()
    }

    fn collect_in_browser(
        &self,
        request: Arc<dyn BrowserRequest>,
        cancelled: Arc<AtomicBool>,
    ) -> Result<Vec<u8>, String> {
        self.app.collect_in_browser(request, cancelled)
    }
}

impl RunHost for AppRunHost {
    fn store(&self) -> &dyn PriceStore {
        &CorePriceStore
    }

    fn show_result(&self, result: &DownloadResult) {
        let _ = self.app.0.emit("bhavcopy:result", result.clone());
    }

    fn has_open(&self, database: &Path) -> AppResult<bool> {
        Ok(get_active_database_file_path(&self.app.0)?.as_deref() == Some(database))
    }

    fn hold_prices(&self) -> AppResult<Box<dyn Any>> {
        let permit =
            try_acquire_price_store_operation(PriceStoreOperationKind::BatchIngestionWrite)
                .map_err(explain_price_store_busy)?;
        Ok(Box::new(permit))
    }

    fn prices_changed(&self) -> AppResult<()> {
        refresh_after_import(&self.app.0, &self.database)
    }

    fn checkpoint_later(&self) {
        let app = self.app.0.clone();
        let database = self.database.clone();
        tauri::async_runtime::spawn_blocking(move || {
            import_recovery::checkpoint_in_background(
                &AppFeedHost(app),
                &CorePriceStore,
                &database,
            );
        });
    }
}

/// Refresh the adjusted store without holding up the update's result.
///
/// The caller still holds the price-store permit, so the work starts only after
/// charts were told about the new prices and the update has returned.
fn spawn_adjusted_refresh_after_update(app: AppHandle, database_file_path: DatabasePath) {
    tauri::async_runtime::spawn_blocking(move || {
        let Some(folder_path) = database_file_path.parent() else {
            return;
        };
        let result = crate::database::adjusted_eod::run_adjusted_refresh_after_update(
            folder_path,
            &mut |event| {
                let _ = app.emit("adjusted-eod:refresh", event);
            },
        );
        match result {
            None => {}
            Some(Ok(report)) => log_runtime_event(
                &app,
                if report.stopped_early { "WARN" } else { "INFO" },
                "adjusted-refresh-complete",
                Some(&format!(
                    "written={} upToDate={} blocked={} failed={} notProcessed={} stoppedEarly={} elapsedMs={}",
                    report.symbols_written,
                    report.symbols_up_to_date,
                    report.symbols_blocked,
                    report.symbols_failed,
                    report.symbols_not_processed,
                    report.stopped_early,
                    report.duration_ms
                )),
            ),
            Some(Err(error)) => {
                log_runtime_event(&app, "WARN", "adjusted-refresh-failed", Some(&error))
            }
        }
    });
}

fn refresh_after_import(app: &AppHandle, database_file_path: &DatabasePath) -> AppResult<()> {
    // First, so a failed chart refresh below cannot leave the store unrefreshed.
    spawn_adjusted_refresh_after_update(app.clone(), database_file_path.clone());
    let started = Instant::now();
    if let Some(folder_path) = database_file_path.parent() {
        invalidate_cached_db_stats(app, folder_path)
            .map_err(|error| format!("statistics invalidation: {error}"))?;
    }
    let invalidate_ms = started.elapsed().as_millis();
    let started = Instant::now();
    let snapshot = get_app_snapshot_internal(
        app,
        Some(&SnapshotOptions {
            include_stats: Some(false),
            include_watchlists: Some(false),
        }),
    )
    .map_err(|error| format!("snapshot retrieval: {error}"))?;
    let snapshot_ms = started.elapsed().as_millis();
    let started = Instant::now();
    emit_database_changed(app, &snapshot)
        .map_err(|error| format!("database change notification: {error}"))?;
    emit_progress(app, 99, format!("Bhavcopy refresh timings: invalidate stats {invalidate_ms} ms; snapshot {snapshot_ms} ms; emit change {} ms", started.elapsed().as_millis()));
    Ok(())
}
