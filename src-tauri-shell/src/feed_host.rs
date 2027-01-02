//! The app, as a plugin with a price feed sees it.
use crate::browser_collector::collect_official;
use crate::runtime::log_runtime_event;
use eod_feed_kit::host::{BrowserRequest, FeedHost};
use serde::Serialize;
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager};

#[derive(Clone, Serialize)]
struct ProgressPayload {
    progress: u32,
    message: String,
}

pub(crate) struct AppFeedHost(pub(crate) AppHandle);

impl FeedHost for AppFeedHost {
    fn progress(&self, percent: u32, message: String) {
        let _ = self.0.emit(
            "bhavcopy:progress",
            ProgressPayload {
                progress: percent,
                message,
            },
        );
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
