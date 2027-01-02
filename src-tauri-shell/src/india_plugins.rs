//! Feature-gated registration of built-in Tier 1 India backend plugins.

#[cfg(any(feature = "plugin-india-bhavcopy", feature = "plugin-india-ca"))]
use crate::plugin_host::database_hooks::DatabaseHooks;
#[cfg(feature = "plugin-india-bhavcopy")]
use crate::plugin_host::database_hooks::{DailyBarHook, SavedCalendarHook};
use crate::plugin_host::{global_registry, BackendPluginRegistry};
use std::sync::Once;

static BUILTIN_PLUGINS_REGISTERED: Once = Once::new();

/// Register all compiled-in backend plugins into `registry` (idempotent).
pub fn register_builtin_plugins_into(registry: &BackendPluginRegistry) -> Result<(), String> {
    #[cfg(feature = "plugin-india-bhavcopy")]
    {
        use eod_plugin_india_bhavcopy::manifest::PLUGIN_ID;
        use eod_plugin_india_bhavcopy::{daily_import, IndiaBhavcopyPlugin};
        use std::sync::Arc;

        let already_registered = registry
            .manifests()
            .iter()
            .any(|manifest| manifest.id == PLUGIN_ID);
        if !already_registered {
            let plugin = IndiaBhavcopyPlugin::new().with_background_work_probe(Arc::new(
                crate::database::eod_write_journal::checkpoint_in_progress,
            ));
            registry
                .register_plugin(Arc::new(plugin))
                .map_err(|error| error.to_string())?;
            registry
                .register_database_hooks(
                    PLUGIN_ID,
                    DatabaseHooks {
                        calendar: Some(SavedCalendarHook {
                            is_present: crate::bhavcopy::calendar::has_saved_calendar,
                            holiday_name: crate::bhavcopy::calendar::get_exchange_holiday_name,
                        }),
                        daily_bars: Some(DailyBarHook {
                            owns_exchange: daily_import::owns_feed_exchange,
                            admit: daily_import::admit_feed_files,
                            recover: crate::bhavcopy::host::recover_pending,
                        }),
                        ..DatabaseHooks::default()
                    },
                )
                .map_err(|error| error.to_string())?;
        }
    }
    #[cfg(feature = "plugin-india-ca")]
    {
        use eod_plugin_india_ca::manifest::PLUGIN_ID;
        use eod_plugin_india_ca::IndiaCaPlugin;
        use std::sync::Arc;

        let already_registered = registry
            .manifests()
            .iter()
            .any(|manifest| manifest.id == PLUGIN_ID);
        if !already_registered {
            registry
                .register_plugin(Arc::new(IndiaCaPlugin::new()))
                .map_err(|error| error.to_string())?;
            registry
                .register_database_hooks(
                    PLUGIN_ID,
                    DatabaseHooks {
                        after_migrations: Some(
                            crate::database::corporate_action_imports::startup_backfills::run_all,
                        ),
                        after_isin_evidence: Some(
                            crate::database::corporate_action_isin_evidence::promote_matching_pending_isin_mismatch_imports,
                        ),
                        ..DatabaseHooks::default()
                    },
                )
                .map_err(|error| error.to_string())?;
        }
    }
    #[cfg(not(any(feature = "plugin-india-bhavcopy", feature = "plugin-india-ca")))]
    {
        let _ = registry;
    }
    Ok(())
}

/// Idempotently register all compiled-in backend plugins into the process-wide host registry.
pub fn register_builtin_plugins() {
    crate::plugin_host::set_built_in_plugins(register_builtin_plugins);
    BUILTIN_PLUGINS_REGISTERED.call_once(|| {
        if let Err(error) = register_builtin_plugins_into(global_registry()) {
            crate::runtime::log_data_path_event(
                "WARN",
                &format!("Failed to register built-in backend plugins: {error}"),
            );
        }
    });
}

#[cfg(feature = "plugin-india-ca")]
mod legacy_ca_commands;
#[cfg(feature = "plugin-india-bhavcopy")]
mod legacy_feed_commands;

/// Keep the existing invocation names for the bundled frontend. Lean builds
/// dispatch only the Core command handler.
pub fn with_legacy_plugin_commands(
    core: impl Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool + Send + Sync + 'static,
) -> impl Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool + Send + Sync + 'static {
    move |request| {
        #[cfg(feature = "plugin-india-bhavcopy")]
        if legacy_feed_commands::owns(request.message.command()) {
            return legacy_feed_commands::invoke(request);
        }
        #[cfg(feature = "plugin-india-ca")]
        if legacy_ca_commands::owns(request.message.command()) {
            return legacy_ca_commands::invoke(request);
        }
        core(request)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::plugin_host::{dispatch_plugin_command_with_registry, PluginCommandInput};
    use eod_plugin_sdk::v1::{PreImportContext, PreImportDecision};
    #[cfg(any(feature = "plugin-india-bhavcopy", feature = "plugin-india-ca"))]
    use serde_json::json;
    use serde_json::Value;

    /// Each of the two crates has its own table, so that neither needs the other.
    #[cfg(all(feature = "plugin-india-bhavcopy", feature = "plugin-india-ca"))]
    #[test]
    fn both_india_plugins_know_the_same_names_of_an_index() {
        use eod_plugin_india_bhavcopy::csv_helpers::NSE_INDEX_FAMILIES;
        let registry = BackendPluginRegistry::new();
        register_builtin_plugins_into(&registry).unwrap();
        let plugin = registry.symbol_resolution_plugin("NSE_INDEX").unwrap();
        let names = |exchange, symbol| {
            plugin
                .symbol_resolver()
                .unwrap()
                .resolve_index_alias_family(exchange, symbol)
        };
        let mut seen = std::collections::HashSet::new();
        for family in NSE_INDEX_FAMILIES {
            assert!(family.symbols.contains(&family.canonical));
            for symbol in family.symbols {
                assert!(seen.insert(symbol), "ambiguous alias: {symbol}");
                let known = names("NSE_INDEX", symbol).unwrap();
                assert_eq!(known.canonical, family.canonical);
                assert_eq!(known.symbols, family.symbols);
            }
        }
        let theirs = eod_plugin_india_ca::index_aliases::NSE_INDEX_FAMILIES;
        assert_eq!(theirs.len(), NSE_INDEX_FAMILIES.len());
        for unrelated in ["NIFTY50TR", "NIFTY50PR1XINVERSE", "CNXUNKNOWN", "NIFTYBEES"] {
            assert!(names("NSE_INDEX", unrelated).is_none(), "{unrelated}");
        }
        assert!(names("NSE_INDEX", "SENSEX").is_none());
        assert!(names("US_INDEX", "NIFTY50").is_none());
        assert!(names("CRYPTO_INDEX", "NIFTY50").is_none());
    }

    #[cfg(feature = "plugin-india-bhavcopy")]
    #[test]
    fn p2a1_default_feature_registers_india_bhavcopy_and_exposes_capabilities_and_hooks() {
        let registry = BackendPluginRegistry::new();
        register_builtin_plugins_into(&registry).unwrap();
        // Second call must remain idempotent.
        register_builtin_plugins_into(&registry).unwrap();

        let caps = registry.runtime_capabilities("debug", "system");
        let expected_plugins = 1 + usize::from(cfg!(feature = "plugin-india-ca"));
        assert_eq!(caps.plugins.len(), expected_plugins);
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
                ..Default::default()
            })
            .unwrap();
        assert!(matches!(series_decision, PreImportDecision::Reject { .. }));

        let nifty_decision = registry
            .evaluate_pre_import(&PreImportContext {
                exchange: "NSE_INDEX".to_string(),
                source_file: Some("nifty.csv".to_string()),
                headers: vec!["Symbol".to_string(), "Date".to_string()],
                sample_symbols: vec!["CNX Nifty".to_string()],
                ..Default::default()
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

    #[cfg(feature = "plugin-india-bhavcopy")]
    #[test]
    fn wave4b2_builtin_india_plugin_wires_checkpoint_probe_and_watchlist_url_validator() {
        let registry = BackendPluginRegistry::new();
        register_builtin_plugins_into(&registry).unwrap();

        let guard = crate::database::eod_write_journal::lock_checkpoint_lifecycle();
        assert!(registry.has_active_background_work());
        drop(guard);
        assert!(!registry.has_active_background_work());

        let validated = registry
            .validate_watchlist_source_url(
                "https://www.niftyindices.com/IndexConstituent/ind_nifty50list.csv",
            )
            .unwrap();
        assert_eq!(
            validated.url,
            "https://www.niftyindices.com/IndexConstituent/ind_nifty50list.csv"
        );
        assert_eq!(validated.referer, "https://www.niftyindices.com/");
    }

    #[cfg(not(feature = "plugin-india-bhavcopy"))]
    #[test]
    fn p2a1_without_india_feature_registry_stays_lean_and_excludes_india_bhavcopy() {
        let registry = BackendPluginRegistry::new();
        register_builtin_plugins_into(&registry).unwrap();

        let caps = registry.runtime_capabilities("debug", "system");
        assert!(!caps
            .plugins
            .iter()
            .any(|manifest| manifest.id == "india-bhavcopy"));
        if !cfg!(feature = "plugin-india-ca") {
            assert!(caps.plugins.is_empty());
            assert!(registry.managed_db_dirs().is_empty());
        }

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
                ..Default::default()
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

        let url_err = registry
            .validate_watchlist_source_url(
                "https://www.niftyindices.com/IndexConstituent/ind_nifty50list.csv",
            )
            .unwrap_err();
        assert!(url_err
            .message
            .contains("No registered backend plugin supports official watchlist sources"));
    }

    #[cfg(feature = "plugin-india-ca")]
    #[test]
    fn p3a1_default_feature_registers_india_ca_idempotently_and_dispatches_status() {
        let registry = BackendPluginRegistry::new();
        register_builtin_plugins_into(&registry).unwrap();
        // Second call must remain idempotent.
        register_builtin_plugins_into(&registry).unwrap();

        let caps = registry.runtime_capabilities("debug", "system");
        let expected_plugins = 1 + usize::from(cfg!(feature = "plugin-india-bhavcopy"));
        assert_eq!(caps.plugins.len(), expected_plugins);
        assert!(caps
            .plugins
            .iter()
            .any(|manifest| manifest.id == "india-ca"));
        assert!(caps.degraded_plugins.is_empty());

        let status = dispatch_plugin_command_with_registry(
            &registry,
            None,
            PluginCommandInput {
                plugin_id: "india-ca".to_string(),
                action: "status".to_string(),
                payload: Value::Null,
            },
        )
        .unwrap();
        assert_eq!(status["pluginId"], "india-ca");
        assert_eq!(status["version"], "0.1.0");
        assert_eq!(status["hostApi"], "1.0");
        assert_eq!(status["ready"], true);
        assert_eq!(
            status["supportedExchanges"],
            json!(["NSE", "BSE", "NSE_INDEX", "BSE_INDEX"])
        );

        let health = dispatch_plugin_command_with_registry(
            &registry,
            None,
            PluginCommandInput {
                plugin_id: "india-ca".to_string(),
                action: "health".to_string(),
                payload: Value::Null,
            },
        )
        .unwrap();
        assert_eq!(health["pluginId"], "india-ca");
        assert_eq!(health["ready"], true);

        let err = dispatch_plugin_command_with_registry(
            &registry,
            None,
            PluginCommandInput {
                plugin_id: "india-ca".to_string(),
                action: "unknown_action".to_string(),
                payload: Value::Null,
            },
        )
        .unwrap_err();
        assert!(err.starts_with("PLUGIN_UNSUPPORTED_ACTION:"));

        #[cfg(feature = "plugin-india-bhavcopy")]
        {
            assert!(caps
                .plugins
                .iter()
                .any(|manifest| manifest.id == "india-bhavcopy"));
            let bhavcopy_status = dispatch_plugin_command_with_registry(
                &registry,
                None,
                PluginCommandInput {
                    plugin_id: "india-bhavcopy".to_string(),
                    action: "status".to_string(),
                    payload: Value::Null,
                },
            )
            .unwrap();
            assert_eq!(bhavcopy_status["pluginId"], "india-bhavcopy");
            assert_eq!(bhavcopy_status["ready"], true);
        }
    }

    #[cfg(feature = "plugin-india-ca")]
    #[test]
    fn p3a1_global_registration_is_idempotent_and_reports_india_ca() {
        register_builtin_plugins();
        register_builtin_plugins();

        let caps = global_registry().runtime_capabilities("debug", "system");
        assert!(
            caps.plugins
                .iter()
                .any(|manifest| manifest.id == "india-ca"),
            "global registry must expose india-ca when plugin-india-ca feature is enabled"
        );
    }

    #[cfg(not(feature = "plugin-india-ca"))]
    #[test]
    fn p3a1_without_india_ca_feature_registry_stays_lean_and_excludes_india_ca() {
        let registry = BackendPluginRegistry::new();
        register_builtin_plugins_into(&registry).unwrap();

        let caps = registry.runtime_capabilities("debug", "system");
        assert!(!caps
            .plugins
            .iter()
            .any(|manifest| manifest.id == "india-ca"));
        if !cfg!(feature = "plugin-india-bhavcopy") {
            assert!(caps.plugins.is_empty());
        }

        let err = dispatch_plugin_command_with_registry(
            &registry,
            None,
            PluginCommandInput {
                plugin_id: "india-ca".to_string(),
                action: "status".to_string(),
                payload: Value::Null,
            },
        )
        .unwrap_err();
        assert!(err.starts_with("PLUGIN_NOT_FOUND:"));
    }

    #[cfg(feature = "plugin-india-ca")]
    #[test]
    fn p3a2a_plugin_ipc_dispatches_index_alias_and_official_source_url_actions() {
        let registry = BackendPluginRegistry::new();
        register_builtin_plugins_into(&registry).unwrap();

        let alias = dispatch_plugin_command_with_registry(
            &registry,
            None,
            PluginCommandInput {
                plugin_id: "india-ca".to_string(),
                action: "resolve_nse_index_alias".to_string(),
                payload: json!({ "symbol": "CNXNIFTY" }),
            },
        )
        .unwrap();
        assert_eq!(alias["matched"], true);
        assert_eq!(alias["canonical"], "NIFTY");
        assert_eq!(
            alias["symbols"],
            json!(["NIFTY", "NIFTY50", "CNXNIFTY", "SPCNXNIFTY"])
        );

        let unmatched = dispatch_plugin_command_with_registry(
            &registry,
            None,
            PluginCommandInput {
                plugin_id: "india-ca".to_string(),
                action: "resolve_nse_index_alias".to_string(),
                payload: json!({ "symbol": "SENSEX" }),
            },
        )
        .unwrap();
        assert_eq!(unmatched["matched"], false);
        assert!(unmatched["canonical"].is_null());
        assert_eq!(unmatched["symbols"], json!([]));

        let defaults = dispatch_plugin_command_with_registry(
            &registry,
            None,
            PluginCommandInput {
                plugin_id: "india-ca".to_string(),
                action: "get_default_official_source_urls".to_string(),
                payload: Value::Null,
            },
        )
        .unwrap();
        assert_eq!(
            defaults["nseEquityMasterUrl"],
            "https://nsearchives.nseindia.com/content/equities/EQUITY_L.csv"
        );
        assert_eq!(
            defaults["nseCompanyNameChangeUrl"],
            "https://nsearchives.nseindia.com/content/equities/namechange.csv"
        );
        assert_eq!(
            defaults["bseListScripsReferer"],
            "https://www.bseindia.com/corporates/List_Scrips.html"
        );

        let valid_nse = dispatch_plugin_command_with_registry(
            &registry,
            None,
            PluginCommandInput {
                plugin_id: "india-ca".to_string(),
                action: "validate_official_source_url".to_string(),
                payload: json!({
                    "exchange": "NSE",
                    "url": "https://nsearchives.nseindia.com/content/equities/EQUITY_L.csv",
                }),
            },
        )
        .unwrap();
        assert_eq!(valid_nse["valid"], true);
        assert_eq!(valid_nse["exchange"], "NSE");

        let valid_bse = dispatch_plugin_command_with_registry(
            &registry,
            None,
            PluginCommandInput {
                plugin_id: "india-ca".to_string(),
                action: "validate_official_source_url".to_string(),
                payload: json!({
                    "exchange": "BSE",
                    "url": "https://api.bseindia.com/BseIndiaAPI/api/LitsOfScripCSVDownload/w?status=Active",
                }),
            },
        )
        .unwrap();
        assert_eq!(valid_bse["valid"], true);
        assert_eq!(valid_bse["exchange"], "BSE");

        let rejected = dispatch_plugin_command_with_registry(
            &registry,
            None,
            PluginCommandInput {
                plugin_id: "india-ca".to_string(),
                action: "validate_official_source_url".to_string(),
                payload: json!({
                    "exchange": "NSE",
                    "url": "https://nseindia.com.evil.example/EQUITY_L.csv",
                }),
            },
        )
        .unwrap_err();
        assert!(rejected.contains("OFFICIAL_SOURCE_PROVENANCE_REJECTED"));
    }

    #[cfg(not(feature = "plugin-india-ca"))]
    #[test]
    fn p3a2a_without_india_ca_feature_pure_ca_commands_return_plugin_not_found() {
        let registry = BackendPluginRegistry::new();
        register_builtin_plugins_into(&registry).unwrap();

        for action in [
            "resolve_nse_index_alias",
            "get_default_official_source_urls",
            "validate_official_source_url",
        ] {
            let err = dispatch_plugin_command_with_registry(
                &registry,
                None,
                PluginCommandInput {
                    plugin_id: "india-ca".to_string(),
                    action: action.to_string(),
                    payload: Value::Null,
                },
            )
            .unwrap_err();
            assert!(
                err.starts_with("PLUGIN_NOT_FOUND:"),
                "expected PLUGIN_NOT_FOUND for {action}, got: {err}"
            );
        }
    }
}
