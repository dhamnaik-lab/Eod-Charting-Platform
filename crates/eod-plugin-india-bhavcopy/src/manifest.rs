//! Static `host_api_v1` manifest declarations for the India Bhavcopy plugin.

use eod_plugin_sdk::v1::{MenuContributionV1, MenuParentV1, PluginManifestV1, HOST_API_VERSION_V1};

pub const PLUGIN_ID: &str = "india-bhavcopy";
pub const PLUGIN_NAME: &str = "India Bhavcopy & Exchange Feeds";
pub const PLUGIN_VERSION: &str = "0.1.0";

pub const MANAGED_DB_DIRS: &[&str] = &[
    "bhavcopy_recovery",
    "bhavcopy_admission",
    "bhavcopy_index_evidence",
    "historical_index_review",
];

pub const PROTECTED_SETTINGS: &[&str] = &["bhavcopy.settings", "bhavcopy.holiday_sources"];

pub const MUTATING_ACTIONS: &[&str] = &[
    "ingest_normalized_bars",
    "download_bhavcopy",
    "download_bhavcopy_batch",
    "run_tracked_bhavcopy_batch",
    "download_bse_price_history",
    "apply_nifty_history",
];

pub const SUPPORTED_EXCHANGES: &[&str] = &["NSE", "BSE", "NSE_INDEX", "BSE_INDEX"];

/// Build the canonical `PluginManifestV1` for `india-bhavcopy`.
pub fn build_manifest() -> PluginManifestV1 {
    PluginManifestV1 {
        id: PLUGIN_ID,
        name: PLUGIN_NAME,
        version: PLUGIN_VERSION,
        host_api: HOST_API_VERSION_V1,
        menus: vec![
            MenuContributionV1::new(
                MenuParentV1::File,
                "india_bhavcopy_download",
                "Download Bhavcopy",
                "menu:openBhavcopyWindow",
            ),
            MenuContributionV1::new(
                MenuParentV1::Watchlist,
                "india_bhavcopy_watchlists",
                "Import Watchlist Groups",
                "menu:openOfficialWatchlistImport",
            ),
        ],
        managed_db_dirs: MANAGED_DB_DIRS.to_vec(),
        protected_settings: PROTECTED_SETTINGS.to_vec(),
        mutating_actions: MUTATING_ACTIONS.to_vec(),
    }
}
