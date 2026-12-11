//! Static `host_api_v1` manifest declarations for the India Corporate Actions & Identity plugin.

use eod_plugin_sdk::v1::{MenuContributionV1, MenuParentV1, PluginManifestV1, HOST_API_VERSION_V1};

pub const PLUGIN_ID: &str = "india-ca";
pub const PLUGIN_NAME: &str = "India Corporate Actions & Identity";
pub const PLUGIN_VERSION: &str = "0.1.0";

pub const SUPPORTED_EXCHANGES: &[&str] = &["NSE", "BSE", "NSE_INDEX", "BSE_INDEX"];

pub const MANAGED_DB_DIRS: &[&str] = &[];

pub const PROTECTED_SETTINGS: &[&str] = &["india_ca.official_sources", "india_ca.identity_sources"];

pub const MUTATING_ACTIONS: &[&str] = &[
    "approve_corporate_action_batch",
    "revoke_corporate_action_adjustment",
    "apply_nse_identity_batch",
    "apply_bse_identity_batch",
    "repair_duplicate_dates",
];

/// Build the canonical `PluginManifestV1` for `india-ca`.
pub fn build_manifest() -> PluginManifestV1 {
    PluginManifestV1 {
        id: PLUGIN_ID,
        name: PLUGIN_NAME,
        version: PLUGIN_VERSION,
        host_api: HOST_API_VERSION_V1,
        menus: vec![MenuContributionV1::new(
            MenuParentV1::Database,
            "open_corporate_action",
            "Corporate Actions / Identity",
            "menu:openCorporateAction",
        )],
        managed_db_dirs: MANAGED_DB_DIRS.to_vec(),
        protected_settings: PROTECTED_SETTINGS.to_vec(),
        mutating_actions: MUTATING_ACTIONS.to_vec(),
    }
}
