//! Feature-gated registration of built-in Tier 1 India backend plugins.

use crate::plugin_host::{global_registry, BackendPluginRegistry};
use std::sync::Once;

static BUILTIN_PLUGINS_REGISTERED: Once = Once::new();

/// Register all compiled-in backend plugins into `registry` (idempotent).
pub fn register_builtin_plugins_into(registry: &BackendPluginRegistry) -> Result<(), String> {
    #[cfg(feature = "plugin-india-bhavcopy")]
    {
        use eod_plugin_india_bhavcopy::manifest::PLUGIN_ID;
        use eod_plugin_india_bhavcopy::IndiaBhavcopyPlugin;
        use std::sync::Arc;

        let already_registered = registry
            .manifests()
            .iter()
            .any(|manifest| manifest.id == PLUGIN_ID);
        if !already_registered {
            registry
                .register_plugin(Arc::new(IndiaBhavcopyPlugin::new()))
                .map_err(|error| error.to_string())?;
        }
    }
    #[cfg(not(feature = "plugin-india-bhavcopy"))]
    {
        let _ = registry;
    }
    Ok(())
}

/// Idempotently register all compiled-in backend plugins into the process-wide host registry.
pub fn register_builtin_plugins() {
    BUILTIN_PLUGINS_REGISTERED.call_once(|| {
        if let Err(error) = register_builtin_plugins_into(global_registry()) {
            crate::runtime::log_data_path_event(
                "WARN",
                &format!("Failed to register built-in backend plugins: {error}"),
            );
        }
    });
}

#[cfg(feature = "plugin-india-bhavcopy")]
mod legacy_feed_commands;

/// Keep the existing invocation names for the bundled frontend. Lean builds
/// dispatch only the Core command handler.
pub fn with_legacy_feed_commands(
    core: impl Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool + Send + Sync + 'static,
) -> impl Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool + Send + Sync + 'static {
    move |request| {
        #[cfg(feature = "plugin-india-bhavcopy")]
        if legacy_feed_commands::owns(request.message.command()) {
            return legacy_feed_commands::invoke(request);
        }
        core(request)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::plugin_host::{dispatch_plugin_command_with_registry, PluginCommandInput};
    use eod_plugin_sdk::v1::{PreImportContext, PreImportDecision};
    #[cfg(feature = "plugin-india-bhavcopy")]
    use serde_json::json;
    use serde_json::Value;

    #[cfg(feature = "plugin-india-bhavcopy")]
    #[test]
    fn p2a1_default_feature_registers_india_bhavcopy_and_exposes_capabilities_and_hooks() {
        let registry = BackendPluginRegistry::new();
        register_builtin_plugins_into(&registry).unwrap();
        // Second call must remain idempotent.
        register_builtin_plugins_into(&registry).unwrap();

        let caps = registry.runtime_capabilities("debug", "system");
        assert_eq!(caps.plugins.len(), 1);
        assert_eq!(caps.plugins[0].id, "india-bhavcopy");
        assert!(caps.degraded_plugins.is_empty());

        let dirs = registry.managed_db_dirs();
        for required_dir in [
            "bhavcopy_recovery",
            "bhavcopy_admission",
            "bhavcopy_index_evidence",
            "historical_index_review",
        ] {
            assert!(
                dirs.contains(&required_dir),
                "missing managed_db_dir '{required_dir}'"
            );
        }

        let status = dispatch_plugin_command_with_registry(
            &registry,
            None,
            PluginCommandInput {
                plugin_id: "india-bhavcopy".to_string(),
                action: "status".to_string(),
                payload: Value::Null,
            },
        )
        .unwrap();
        assert_eq!(status["pluginId"], "india-bhavcopy");
        assert_eq!(status["ready"], true);

        let watchlist = dispatch_plugin_command_with_registry(
            &registry,
            None,
            PluginCommandInput {
                plugin_id: "india-bhavcopy".to_string(),
                action: "validate_official_watchlist_url".to_string(),
                payload: json!({
                    "url": "https://www.niftyindices.com/IndexConstituent/ind_nifty50list.csv"
                }),
            },
        )
        .unwrap();
        assert_eq!(watchlist["host"], "www.niftyindices.com");

        let series_decision = registry
            .evaluate_pre_import(&PreImportContext {
                exchange: "NSE".to_string(),
                source_file: Some("cm.csv".to_string()),
                headers: vec!["SYMBOL".to_string(), "SERIES".to_string()],
                sample_symbols: vec!["SBIN".to_string()],
            })
            .unwrap();
        assert!(matches!(series_decision, PreImportDecision::Reject { .. }));

        let nifty_decision = registry
            .evaluate_pre_import(&PreImportContext {
                exchange: "NSE_INDEX".to_string(),
                source_file: Some("nifty.csv".to_string()),
                headers: vec!["Symbol".to_string(), "Date".to_string()],
                sample_symbols: vec!["CNX Nifty".to_string()],
            })
            .unwrap();
        assert!(matches!(
            nifty_decision,
            PreImportDecision::RequireReview { .. }
        ));
    }

    #[cfg(feature = "plugin-india-bhavcopy")]
    #[test]
    fn p2a1_global_registration_is_idempotent_and_reports_india_bhavcopy() {
        register_builtin_plugins();
        register_builtin_plugins();

        let caps = global_registry().runtime_capabilities("debug", "system");
        assert!(
            caps.plugins
                .iter()
                .any(|manifest| manifest.id == "india-bhavcopy"),
            "global registry must expose india-bhavcopy when plugin-india-bhavcopy feature is enabled"
        );
    }

    #[cfg(feature = "plugin-india-bhavcopy")]
    #[test]
    fn p2a3_plugin_ipc_dispatches_templates_candidates_and_holiday_validation() {
        let registry = BackendPluginRegistry::new();
        register_builtin_plugins_into(&registry).unwrap();

        let templates = dispatch_plugin_command_with_registry(
            &registry,
            None,
            PluginCommandInput {
                plugin_id: "india-bhavcopy".to_string(),
                action: "get_default_templates".to_string(),
                payload: Value::Null,
            },
        )
        .unwrap();
        assert_eq!(templates["nseEquity"].as_array().unwrap().len(), 4);

        let candidates = dispatch_plugin_command_with_registry(
            &registry,
            None,
            PluginCommandInput {
                plugin_id: "india-bhavcopy".to_string(),
                action: "generate_candidates".to_string(),
                payload: json!({
                    "exchange": "BSE",
                    "tradeDate": "2026-07-08"
                }),
            },
        )
        .unwrap();
        assert_eq!(candidates["exchange"], "BSE");
        assert_eq!(candidates["candidates"].as_array().unwrap().len(), 5);

        let holiday_url = dispatch_plugin_command_with_registry(
            &registry,
            None,
            PluginCommandInput {
                plugin_id: "india-bhavcopy".to_string(),
                action: "validate_holiday_source_url".to_string(),
                payload: json!({
                    "url": "https://www.nseindia.com/api/holiday-master?type=trading"
                }),
            },
        )
        .unwrap();
        assert_eq!(holiday_url["valid"], true);
    }

    #[cfg(not(feature = "plugin-india-bhavcopy"))]
    #[test]
    fn p2a1_without_india_feature_registry_stays_lean_and_excludes_india_bhavcopy() {
        let registry = BackendPluginRegistry::new();
        register_builtin_plugins_into(&registry).unwrap();

        let caps = registry.runtime_capabilities("debug", "system");
        assert!(caps.plugins.is_empty());
        assert!(registry.managed_db_dirs().is_empty());

        let err = dispatch_plugin_command_with_registry(
            &registry,
            None,
            PluginCommandInput {
                plugin_id: "india-bhavcopy".to_string(),
                action: "status".to_string(),
                payload: Value::Null,
            },
        )
        .unwrap_err();
        assert!(err.starts_with("PLUGIN_NOT_FOUND:"));

        let decision = registry
            .evaluate_pre_import(&PreImportContext {
                exchange: "NSE".to_string(),
                source_file: Some("cm.csv".to_string()),
                headers: vec!["SYMBOL".to_string(), "SERIES".to_string()],
                sample_symbols: vec!["SBIN".to_string()],
            })
            .unwrap();
        assert_eq!(decision, PreImportDecision::Allow);
    }

    #[cfg(not(feature = "plugin-india-bhavcopy"))]
    #[test]
    fn p2a3_without_india_feature_pure_bhavcopy_commands_return_plugin_not_found() {
        let registry = BackendPluginRegistry::new();
        register_builtin_plugins_into(&registry).unwrap();
        let err = dispatch_plugin_command_with_registry(
            &registry,
            None,
            PluginCommandInput {
                plugin_id: "india-bhavcopy".to_string(),
                action: "get_default_templates".to_string(),
                payload: Value::Null,
            },
        )
        .unwrap_err();
        assert!(err.starts_with("PLUGIN_NOT_FOUND:"));
    }
}
