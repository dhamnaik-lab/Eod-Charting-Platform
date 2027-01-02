//! Tier 1 India Corporate Actions & Identity backend plugin crate (`host_api_v1`).
//!
//! Phase 3-A1 scaffolds the plugin crate, static manifest, and `status`/`health`
//! command dispatch without pulling Tauri, UI, or new external crate dependencies.
//! Phase 3-A2a adds pure NSE index alias resolution, BSE 6-digit security-code
//! conflict validation, official-source URL provenance validation, and read-only
//! IPC actions.
//!
//! `database` has the work on an open database: names and ISINs, the
//! official sources, and the actions from their download to their approval.
//! It uses the core (`eod-core`), but no window. The commands of the windows are in the app.

pub mod bse_code;
pub mod bse_identity_parsing;
pub mod corporate_action_history;
pub mod corporate_action_parsing;
pub mod corporate_action_proof;
pub mod database;
pub mod dividend_eligibility;
pub mod duplicate_date_repair;
pub mod event_date_identity;
pub mod event_price_window;
pub mod identity_evidence_resolver;
pub mod import_decision;
pub mod index_aliases;
pub mod informational_closure;
pub mod manifest;
pub mod market_rules;
pub mod migration;
pub mod mixed_history;
pub mod nse_identity_parsing;
pub mod official_source_candidate_review;
pub mod official_source_candidate_validation;
pub mod official_source_discovery;
pub mod official_source_health;
pub mod official_source_urls;
pub mod official_source_version_history;
pub mod rights_approval;
pub mod rights_demerger;
pub mod split_bonus_terms;
mod symbol_resolution;
pub mod validation_dependencies;

#[cfg(test)]
use eod_core::plugin_host;
use eod_core::runtime;
use eod_plugin_sdk::v1::{
    EodBackendPlugin, HostContext, PluginError, PluginManifestV1, PluginResult, HOST_API_VERSION_V1,
};
use manifest::{build_manifest, PLUGIN_ID, PLUGIN_VERSION, SUPPORTED_EXCHANGES};
use serde_json::{json, Value};

/// Backend plugin implementation for India Corporate Actions and NSE/BSE identity workflows.
pub struct IndiaCaPlugin {
    manifest: PluginManifestV1,
}

/// The download helpers of the feed kit, under one name.
mod http_transport {
    pub use eod_feed_kit::http::*;
    pub use eod_feed_kit::official_india::*;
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

    fn migrate_database(&self, tx: &dyn eod_plugin_sdk::v1::PluginDbTx) -> PluginResult<()> {
        migration::migrate_database(tx)
    }

    fn symbol_resolver(&self) -> Option<&dyn eod_plugin_sdk::v1::SymbolResolutionProvider> {
        Some(self)
    }

    fn market_rules(&self) -> &[eod_plugin_sdk::v1::MarketRulesV1] {
        market_rules::MARKET_RULES
    }

    fn setting_write_refusal(&self, key: &str) -> Option<&'static str> {
        (key == official_source_urls::OFFICIAL_SOURCE_URLS_SETTING_KEY)
            .then_some("OFFICIAL_SOURCE_URLS_REQUIRES_REVIEWED_SAVE")
    }

    fn handle_command(
        &self,
        ctx: &HostContext<'_>,
        action: &str,
        payload: Value,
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
            "resolve_nse_index_alias" => {
                let symbol = payload
                    .get("symbol")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
                    .ok_or_else(|| {
                        PluginError::invalid_input(
                            "resolve_nse_index_alias requires a non-empty string 'symbol'",
                        )
                    })?;
                match index_aliases::nse_index_alias_family(symbol) {
                    Some(family) => Ok(json!({
                        "matched": true,
                        "canonical": family.canonical,
                        "symbols": family.symbols,
                    })),
                    None => Ok(json!({
                        "matched": false,
                        "canonical": Value::Null,
                        "symbols": Vec::<&str>::new(),
                    })),
                }
            }
            "get_default_official_source_urls" => {
                Ok(json!(official_source_urls::OfficialSourceUrls::defaults()))
            }
            "validate_official_source_url" => {
                let exchange_raw = payload
                    .get("exchange")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
                    .ok_or_else(|| {
                        PluginError::invalid_input(
                            "validate_official_source_url requires a non-empty string 'exchange' ('NSE' or 'BSE')",
                        )
                    })?;
                let url = payload
                    .get("url")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
                    .ok_or_else(|| {
                        PluginError::invalid_input(
                            "validate_official_source_url requires a non-empty string 'url'",
                        )
                    })?;
                let normalized_exchange = exchange_raw.to_ascii_uppercase();
                let validation = match normalized_exchange.as_str() {
                    "NSE" => official_source_urls::validate_nse_official_source_url(url),
                    "BSE" => official_source_urls::validate_bse_official_source_url(url),
                    _ => {
                        return Err(PluginError::invalid_input(format!(
                            "Unsupported exchange '{exchange_raw}' for validate_official_source_url; expected 'NSE' or 'BSE'"
                        )));
                    }
                };
                match validation {
                    Ok(()) => Ok(json!({
                        "valid": true,
                        "exchange": normalized_exchange,
                        "url": url,
                    })),
                    Err(err) => Err(PluginError::invalid_input(err)),
                }
            }
            _ => Err(PluginError::unsupported_action(self.manifest.id, action)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bse_code::{is_security_code, validate_bse_code_bar_conflicts, BseCodeBarSnapshot};
    use crate::index_aliases::{nse_index_alias_family, NSE_INDEX_FAMILIES};
    use crate::manifest::{MANAGED_DB_DIRS, MUTATING_ACTIONS, PLUGIN_NAME, PROTECTED_SETTINGS};
    use crate::official_source_urls::{
        validate_bse_official_source_url, validate_nse_official_source_url, OfficialSourceUrls,
        DEFAULT_BSE_LIST_SCRIPS_REFERER, DEFAULT_BSE_LIST_SCRIPS_URL_PREFIX,
        DEFAULT_NSE_COMPANY_NAME_CHANGE_URL, DEFAULT_NSE_DELISTED_PAGE_URL,
        DEFAULT_NSE_DELISTED_WORKBOOK_URL, DEFAULT_NSE_EQUITY_MASTER_URL,
        DEFAULT_NSE_SECURITIES_AVAILABLE_PAGE_URL, DEFAULT_NSE_SME_MASTER_URL,
        DEFAULT_NSE_SYMBOL_CHANGE_URL, OFFICIAL_SOURCE_PROVENANCE_REJECTED,
        OFFICIAL_SOURCE_URLS_SETTING_KEY,
    };
    use std::collections::HashSet;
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
        assert_eq!(manifest.menus.len(), 1);
        assert_eq!(manifest.menus[0].command_event, "menu:openCorporateAction");
        assert_eq!(manifest.managed_db_dirs, MANAGED_DB_DIRS);
        assert_eq!(manifest.protected_settings, PROTECTED_SETTINGS);
        assert_eq!(manifest.mutating_actions, MUTATING_ACTIONS);
    }

    #[test]
    fn p3a1_status_health_and_unknown_action_dispatch_work_offline() {
        let plugin = IndiaCaPlugin::new();
        assert!(!plugin.has_active_background_work());
        assert!(!plugin.has_pending_recovery(Path::new(".")).unwrap());
        assert_eq!(
            plugin.symbol_resolver().unwrap().supported_exchanges(),
            SUPPORTED_EXCHANGES
        );
        assert!(plugin.pre_import_hook().is_none());
        assert!(plugin.calendar_provider().is_none());
        assert_eq!(
            plugin.setting_write_refusal(OFFICIAL_SOURCE_URLS_SETTING_KEY),
            Some("OFFICIAL_SOURCE_URLS_REQUIRES_REVIEWED_SAVE")
        );
        assert!(plugin.setting_write_refusal("unrelated.setting").is_none());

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

    #[test]
    fn p3a2a_index_aliases_cover_all_42_families_uniquely_and_reject_unrelated() {
        assert_eq!(NSE_INDEX_FAMILIES.len(), 42);
        let mut seen = HashSet::new();
        for family in NSE_INDEX_FAMILIES {
            assert!(family.symbols.contains(&family.canonical));
            for symbol in family.symbols {
                assert!(seen.insert(symbol), "ambiguous alias: {symbol}");
                assert_eq!(
                    nse_index_alias_family(symbol).unwrap().canonical,
                    family.canonical
                );
            }
        }
        for (alias, canonical) in [
            ("SPCNXNIFTY", "NIFTY"),
            ("CNXBANK", "BANKNIFTY"),
            ("SPCNX500", "NIFTY500"),
            ("CNXSMALLCAP", "SMALLCAP100"),
            ("CNXFINANCE", "FINNIFTY"),
            ("NV20", "NIFTY50VALUE20"),
            ("CNXDEFTY", "NIFTY50USD"),
            ("NSEQUALITY30", "NIFTYQUALITY30"),
        ] {
            assert_eq!(nse_index_alias_family(alias).unwrap().canonical, canonical);
        }
        for unrelated in [
            "NIFTY50TR",
            "NIFTY50PR1XINVERSE",
            "CNXUNKNOWN",
            "NIFTYBEES",
            "SENSEX",
            "",
        ] {
            assert!(nse_index_alias_family(unrelated).is_none());
        }
    }

    #[test]
    fn p3a2a_bse_security_code_validation_and_conflict_checks() {
        for valid in ["513252", "000001", "999999"] {
            assert!(is_security_code(valid), "expected valid code: {valid}");
        }
        for invalid in ["51325", "5132520", "51325A", "JAYUSH", "JAYUSH#", ""] {
            assert!(
                !is_security_code(invalid),
                "expected invalid code: {invalid}"
            );
        }

        let code_bar = BseCodeBarSnapshot {
            symbol: "513252",
            open: 100.0,
            high: 110.0,
            low: 90.0,
            close: 105.0,
            volume: 10,
            open_interest: 0,
        };
        let matching_named_bar = BseCodeBarSnapshot {
            symbol: "JAYUSH",
            ..code_bar
        };
        assert!(validate_bse_code_bar_conflicts(
            "BSE",
            "JAYUSH",
            "2023-12-05",
            &[code_bar, matching_named_bar],
        )
        .is_ok());

        let conflicting_named_bar = BseCodeBarSnapshot {
            symbol: "JAYUSH",
            close: 106.0,
            ..code_bar
        };
        let err = validate_bse_code_bar_conflicts(
            "BSE",
            "JAYUSH",
            "2023-12-05",
            &[code_bar, conflicting_named_bar],
        )
        .unwrap_err();
        assert_eq!(
            err,
            "Conflicting BSE security-code bars for JAYUSH on 2023-12-05; stored prices preserved. Review source history before charting."
        );

        assert!(validate_bse_code_bar_conflicts(
            "NSE",
            "JAYUSH",
            "2023-12-05",
            &[code_bar, conflicting_named_bar],
        )
        .is_ok());
        assert!(validate_bse_code_bar_conflicts(
            "BSE",
            "513252",
            "2023-12-05",
            &[code_bar, conflicting_named_bar],
        )
        .is_ok());
        assert!(validate_bse_code_bar_conflicts(
            "BSE",
            "JAYUSH",
            "2023-12-05",
            &[matching_named_bar, conflicting_named_bar],
        )
        .is_ok());
    }

    #[test]
    fn p3a2a_official_source_urls_defaults_overrides_and_provenance_validation() {
        assert_eq!(OFFICIAL_SOURCE_URLS_SETTING_KEY, "officialSourceUrls.v1");
        let defaults = OfficialSourceUrls::defaults();
        assert_eq!(
            defaults.nse_securities_available_page_url,
            DEFAULT_NSE_SECURITIES_AVAILABLE_PAGE_URL
        );
        assert_eq!(
            defaults.nse_equity_master_url,
            DEFAULT_NSE_EQUITY_MASTER_URL
        );
        assert_eq!(defaults.nse_sme_master_url, DEFAULT_NSE_SME_MASTER_URL);
        assert_eq!(
            defaults.nse_symbol_change_url,
            DEFAULT_NSE_SYMBOL_CHANGE_URL
        );
        assert_eq!(
            defaults.nse_company_name_change_url,
            DEFAULT_NSE_COMPANY_NAME_CHANGE_URL
        );
        assert_eq!(
            defaults.nse_delisted_page_url,
            DEFAULT_NSE_DELISTED_PAGE_URL
        );
        assert_eq!(
            defaults.nse_delisted_workbook_url,
            DEFAULT_NSE_DELISTED_WORKBOOK_URL
        );
        assert_eq!(
            defaults.bse_list_scrips_url_prefix,
            DEFAULT_BSE_LIST_SCRIPS_URL_PREFIX
        );
        assert_eq!(
            defaults.bse_list_scrips_referer,
            DEFAULT_BSE_LIST_SCRIPS_REFERER
        );

        for nse_default in [
            DEFAULT_NSE_SECURITIES_AVAILABLE_PAGE_URL,
            DEFAULT_NSE_EQUITY_MASTER_URL,
            DEFAULT_NSE_SME_MASTER_URL,
            DEFAULT_NSE_SYMBOL_CHANGE_URL,
            DEFAULT_NSE_COMPANY_NAME_CHANGE_URL,
            DEFAULT_NSE_DELISTED_PAGE_URL,
            DEFAULT_NSE_DELISTED_WORKBOOK_URL,
            "https://NSEINDIA.COM:443/source.csv",
            "https://archives.nseindia.com/source.csv",
        ] {
            assert!(
                validate_nse_official_source_url(nse_default).is_ok(),
                "expected NSE URL to pass: {nse_default}"
            );
        }

        for bse_default in [
            DEFAULT_BSE_LIST_SCRIPS_URL_PREFIX,
            DEFAULT_BSE_LIST_SCRIPS_REFERER,
            "https://bseindia.com/source.csv",
            "https://API.BSEINDIA.COM:443/source.csv",
        ] {
            assert!(
                validate_bse_official_source_url(bse_default).is_ok(),
                "expected BSE URL to pass: {bse_default}"
            );
        }

        for rejected_nse in [
            "http://www.nseindia.com/source.csv",
            "https://nseindia.com.evil.example/source.csv",
            "https://sub.nseindia.com/source.csv",
            "https://evil.example/source.csv",
            "https://www.bseindia.com/source.csv",
            "https://www.nseindia.com@evil.example/source.csv",
            "https://user:pass@www.nseindia.com/source.csv",
            "https://www.nseindia.com:abc/source.csv",
            "https://www.nseindia.com:99999/source.csv",
            "https://www.nseindia.com:0/source.csv",
            "https://www.nseindia.com:/source.csv",
            "https:///source.csv",
            "https://:443/source.csv",
            "not-a-url",
            "",
        ] {
            let err = validate_nse_official_source_url(rejected_nse)
                .expect_err("non-official NSE URL must be rejected");
            assert!(
                err.starts_with(OFFICIAL_SOURCE_PROVENANCE_REJECTED),
                "unexpected NSE error for {rejected_nse}: {err}"
            );
        }

        for rejected_bse in [
            "http://www.bseindia.com/source.csv",
            "https://bseindia.com.evil.example/source.csv",
            "https://sub.bseindia.com/source.csv",
            "https://evil.example/source.csv",
            "https://www.nseindia.com/source.csv",
            "https://www.bseindia.com@evil.example/source.csv",
            "https://www.bseindia.com:bad/source.csv",
            "https:///source.csv",
            "not-a-url",
            "",
        ] {
            let err = validate_bse_official_source_url(rejected_bse)
                .expect_err("non-official BSE URL must be rejected");
            assert!(
                err.starts_with(OFFICIAL_SOURCE_PROVENANCE_REJECTED),
                "unexpected BSE error for {rejected_bse}: {err}"
            );
        }

        let mut overridden = OfficialSourceUrls::defaults();
        let raw = json!({
            "nseEquityMasterUrl": "  https://example.invalid/custom.csv  ",
            "nseSmeMasterUrl": "   "
        })
        .to_string();
        overridden.apply_overrides_json(&raw).unwrap();
        assert_eq!(
            overridden.nse_equity_master_url,
            "https://example.invalid/custom.csv"
        );
        assert_eq!(overridden.nse_sme_master_url, DEFAULT_NSE_SME_MASTER_URL);
        assert!(overridden.apply_overrides_json("{invalid").is_err());
    }

    #[test]
    fn p3a2a_ipc_read_only_actions_dispatch_offline() {
        let plugin = IndiaCaPlugin::new();
        let ctx = HostContext::new();

        let matched = plugin
            .handle_command(
                &ctx,
                "resolve_nse_index_alias",
                json!({ "symbol": "CNXNIFTY" }),
            )
            .unwrap();
        assert_eq!(matched["matched"], true);
        assert_eq!(matched["canonical"], "NIFTY");
        assert_eq!(
            matched["symbols"],
            json!(["NIFTY", "NIFTY50", "CNXNIFTY", "SPCNXNIFTY"])
        );

        let unmatched = plugin
            .handle_command(
                &ctx,
                "resolve_nse_index_alias",
                json!({ "symbol": "SENSEX" }),
            )
            .unwrap();
        assert_eq!(unmatched["matched"], false);
        assert!(unmatched["canonical"].is_null());
        assert_eq!(unmatched["symbols"], json!([]));

        let missing_symbol = plugin
            .handle_command(&ctx, "resolve_nse_index_alias", json!({}))
            .unwrap_err();
        assert!(missing_symbol.code.contains("INVALID_INPUT"));

        let urls = plugin
            .handle_command(&ctx, "get_default_official_source_urls", Value::Null)
            .unwrap();
        assert_eq!(urls["nseEquityMasterUrl"], DEFAULT_NSE_EQUITY_MASTER_URL);
        assert_eq!(
            urls["nseCompanyNameChangeUrl"],
            DEFAULT_NSE_COMPANY_NAME_CHANGE_URL
        );
        assert_eq!(
            urls["bseListScripsReferer"],
            DEFAULT_BSE_LIST_SCRIPS_REFERER
        );

        let valid_nse = plugin
            .handle_command(
                &ctx,
                "validate_official_source_url",
                json!({
                    "exchange": "nse",
                    "url": DEFAULT_NSE_EQUITY_MASTER_URL,
                }),
            )
            .unwrap();
        assert_eq!(valid_nse["valid"], true);
        assert_eq!(valid_nse["exchange"], "NSE");
        assert_eq!(valid_nse["url"], DEFAULT_NSE_EQUITY_MASTER_URL);

        let valid_bse = plugin
            .handle_command(
                &ctx,
                "validate_official_source_url",
                json!({
                    "exchange": "BSE",
                    "url": DEFAULT_BSE_LIST_SCRIPS_REFERER,
                }),
            )
            .unwrap();
        assert_eq!(valid_bse["valid"], true);
        assert_eq!(valid_bse["exchange"], "BSE");

        let rejected = plugin
            .handle_command(
                &ctx,
                "validate_official_source_url",
                json!({
                    "exchange": "NSE",
                    "url": "https://nseindia.com.evil.example/EQUITY_L.csv",
                }),
            )
            .unwrap_err();
        assert!(rejected.code.contains("INVALID_INPUT"));
        assert!(rejected
            .to_string()
            .contains(OFFICIAL_SOURCE_PROVENANCE_REJECTED));

        let bad_exchange = plugin
            .handle_command(
                &ctx,
                "validate_official_source_url",
                json!({
                    "exchange": "MCX",
                    "url": DEFAULT_NSE_EQUITY_MASTER_URL,
                }),
            )
            .unwrap_err();
        assert!(bad_exchange.code.contains("INVALID_INPUT"));
    }
}
