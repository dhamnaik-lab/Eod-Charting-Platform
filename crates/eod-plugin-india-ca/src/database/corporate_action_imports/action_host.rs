//! What the app does for the fetches of the official actions.
use super::bse_browser::Scope;
use eod_feed_kit::host::FeedHost;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;

/// The app, as the fetches of the official actions see it. It shows their progress in the
/// window of the Corporate Actions.
pub trait ActionHost: FeedHost {
    /// The same app, as every other feed sees it.
    fn as_feed(&self) -> &dyn FeedHost;

    /// Gets one window of dated BSE actions through the browser of the app, with a profile of
    /// its own.
    fn collect_bse_actions(
        &self,
        scope: &Scope,
        cancelled: Arc<AtomicBool>,
    ) -> Result<Vec<u8>, String>;
}
