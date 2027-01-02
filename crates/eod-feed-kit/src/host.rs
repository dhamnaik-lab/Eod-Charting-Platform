//! What the app does for a plugin that downloads.
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;

/// One file that only a browser gets from an official page. The app opens the page, lets
/// through what `permits_resource` allows, and keeps the one answer that `matches`.
pub trait BrowserRequest: Send + Sync + 'static {
    fn validate_download(&self, _bytes: &[u8]) -> Result<usize, String> {
        Err("This source does not allow native downloads.".into())
    }
    fn download_body_capture(&self) -> bool {
        false
    }
    fn page_url(&self) -> &'static str;
    fn request_url(&self) -> &str;
    fn matches(&self, raw: &str) -> bool;
    fn permits_resource(&self, raw: &str) -> bool;
    fn validate(&self, status: i32, bytes: &[u8]) -> Result<usize, String>;
}

impl<T: BrowserRequest + ?Sized> BrowserRequest for Arc<T> {
    fn validate_download(&self, bytes: &[u8]) -> Result<usize, String> {
        (**self).validate_download(bytes)
    }
    fn download_body_capture(&self) -> bool {
        (**self).download_body_capture()
    }
    fn page_url(&self) -> &'static str {
        (**self).page_url()
    }
    fn request_url(&self) -> &str {
        (**self).request_url()
    }
    fn matches(&self, raw: &str) -> bool {
        (**self).matches(raw)
    }
    fn permits_resource(&self, raw: &str) -> bool {
        (**self).permits_resource(raw)
    }
    fn validate(&self, status: i32, bytes: &[u8]) -> Result<usize, String> {
        (**self).validate(status, bytes)
    }
}

/// The app, as a feed sees it.
pub trait FeedHost: Send + Sync {
    /// Shows a line in the window of the feed, with the progress in percent.
    fn progress(&self, percent: u32, message: String);

    /// The folder of the app for data of its own, outside of every database.
    fn data_folder(&self) -> Result<PathBuf, String>;

    /// Gets one file through the browser of the app.
    fn collect_in_browser(
        &self,
        request: Arc<dyn BrowserRequest>,
        cancelled: Arc<AtomicBool>,
    ) -> Result<Vec<u8>, String>;
}
