//! Tier 1 India Corporate Actions & Identity backend plugin crate (`host_api_v1`).
//!
//! Phase 3-A1 scaffolds the plugin crate, static manifest, and `status`/`health`
//! command dispatch without pulling Tauri, UI, or new external crate dependencies.

pub mod manifest;

use eod_plugin_sdk::v1::{
    EodBackendPlugin, HostContext, PluginError, PluginManifestV1, PluginResult, HOST_API_VERSION_V1,
};
use manifest::{build_manifest, PLUGIN_ID, PLUGIN_VERSION, SUPPORTED_EXCHANGES};
use serde_json::{json, Value};

/// Backend plugin implementation for India Corporate Actions and NSE/BSE identity workflows.
pub struct IndiaCaPlugin {
    manifest: PluginManifestV1,
}

impl Default for IndiaCaPlugin {
    fn default() -> Self {
        Self::new()
    }
}

impl IndiaCaPlugin {
    pub fn new() -> Self {
        Self {
            manifest: build_manifest(),
        }
    }
}

impl EodBackendPlugin for IndiaCaPlugin {
    fn manifest(&self) -> &PluginManifestV1 {
        &self.manifest
    }

    fn handle_command(
        &self,
        ctx: &HostContext<'_>,
        action: &str,
        _payload: Value,
    ) -> PluginResult<Value> {
        match action {
            "status" | "health" => Ok(json!({
                "pluginId": PLUGIN_ID,
                "version": PLUGIN_VERSION,
                "hostApi": HOST_API_VERSION_V1,
                "ready": true,
                "supportedExchanges": SUPPORTED_EXCHANGES,
                "managedDbDirs": self.manifest.managed_db_dirs,
                "hasActiveDatabase": ctx.database_folder().is_some(),
            })),
            _ => Err(PluginError::unsupported_action(self.manifest.id, action)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::manifest::{MANAGED_DB_DIRS, MUTATING_ACTIONS, PLUGIN_NAME, PROTECTED_SETTINGS};
    use std::path::Path;

    #[test]
    fn p3a1_manifest_passes_sdk_validation_and_declares_india_ca_metadata() {
        let plugin = IndiaCaPlugin::new();
        let manifest = plugin.manifest();
        assert!(manifest.validate().is_ok());
        assert_eq!(manifest.id, PLUGIN_ID);
        assert_eq!(manifest.name, PLUGIN_NAME);
        assert_eq!(manifest.version, PLUGIN_VERSION);
        assert_eq!(manifest.host_api, HOST_API_VERSION_V1);
        assert!(manifest.menus.is_empty());
        assert_eq!(manifest.managed_db_dirs, MANAGED_DB_DIRS);
        assert_eq!(manifest.protected_settings, PROTECTED_SETTINGS);
        assert_eq!(manifest.mutating_actions, MUTATING_ACTIONS);
    }

    #[test]
    fn p3a1_status_health_and_unknown_action_dispatch_work_offline() {
        let plugin = IndiaCaPlugin::new();
        assert!(!plugin.has_active_background_work());
        assert!(!plugin.has_pending_recovery(Path::new(".")).unwrap());
        assert!(plugin.symbol_resolver().is_none());
        assert!(plugin.pre_import_hook().is_none());
        assert!(plugin.calendar_provider().is_none());

        let ctx_without_db = HostContext::new();
        let status = plugin
            .handle_command(&ctx_without_db, "status", Value::Null)
            .unwrap();
        assert_eq!(status["pluginId"], PLUGIN_ID);
        assert_eq!(status["version"], PLUGIN_VERSION);
        assert_eq!(status["hostApi"], HOST_API_VERSION_V1);
        assert_eq!(status["ready"], true);
        assert_eq!(status["supportedExchanges"], json!(SUPPORTED_EXCHANGES));
        assert_eq!(status["hasActiveDatabase"], false);

        let ctx_with_db = HostContext::new().with_database_folder(Path::new("sample-db"));
        let health = plugin
            .handle_command(&ctx_with_db, "health", Value::Null)
            .unwrap();
        assert_eq!(health["pluginId"], PLUGIN_ID);
        assert_eq!(health["version"], PLUGIN_VERSION);
        assert_eq!(health["hostApi"], HOST_API_VERSION_V1);
        assert_eq!(health["ready"], true);
        assert_eq!(health["supportedExchanges"], json!(SUPPORTED_EXCHANGES));
        assert_eq!(health["hasActiveDatabase"], true);

        let err = plugin
            .handle_command(&ctx_with_db, "unknown_action", Value::Null)
            .unwrap_err();
        assert_eq!(err.code, "PLUGIN_UNSUPPORTED_ACTION");
    }
}
