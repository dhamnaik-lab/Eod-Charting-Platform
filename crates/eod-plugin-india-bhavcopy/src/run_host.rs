//! The app, as a run of a download sees it.
use crate::config::DownloadResult;
use eod_feed_kit::host::{FeedHost, PriceStore};
use std::any::Any;
use std::path::Path;

pub trait RunHost: FeedHost {
    fn store(&self) -> &dyn PriceStore;

    /// Shows the result of one file in the window.
    fn show_result(&self, result: &DownloadResult);

    /// Whether the app still has this database open.
    fn has_open(&self, database: &Path) -> Result<bool, String>;

    /// Keeps every other work on the prices out until the answer is dropped. An error when
    /// such work runs now.
    fn hold_prices(&self) -> Result<Box<dyn Any>, String>;

    /// Tells the charts about new prices, and brings the adjusted prices up to date.
    fn prices_changed(&self) -> Result<(), String>;

    /// Runs `import_recovery::checkpoint_in_background` after the download.
    fn checkpoint_later(&self);
}
