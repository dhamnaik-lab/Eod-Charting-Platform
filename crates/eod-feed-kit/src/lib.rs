//! What a plugin with a daily price feed shares with the app, for any market.
//!
//! The app and the plugins both depend on this crate, and it depends on neither. So the
//! code of a feed can stand in its plugin and still use the helpers of the app.

pub mod bars;
pub mod batch;
pub mod host;
pub mod http;
pub mod official_india;
pub mod price_file;
pub mod price_import;
pub mod storage_mode;
#[doc(hidden)]
pub mod testing;
