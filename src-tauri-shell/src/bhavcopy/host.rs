//! The app, as the Bhavcopy plugin sees it.
use crate::browser_collector::collect_official;
use eod_feed_kit::host::{BrowserRequest, FeedHost};
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use tauri::{AppHandle, Manager};

pub(crate) struct AppFeedHost(pub(crate) AppHandle);

impl FeedHost for AppFeedHost {
    fn progress(&self, percent: u32, message: String) {
        super::emit_progress(&self.0, percent, message);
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
