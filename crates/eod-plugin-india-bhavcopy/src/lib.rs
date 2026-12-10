//! Tier 1 India Bhavcopy backend plugin crate (`host_api_v1`).
//!
//! Phase 2-A1 scaffolds the plugin crate, manifest, `PreImportHook`, pure exchange
//! calendar helper, and official watchlist URL allowlist validation without moving
//! legacy Tauri Bhavcopy modules yet.

pub mod helpers;
pub mod manifest;
pub mod pre_import;

use eod_plugin_sdk::v1::{
    EodBackendPlugin, ExchangeCalendarProvider, HostContext, PluginError, PluginManifestV1,
    PluginResult, PreImportContext, PreImportHook, HOST_API_VERSION_V1,
};
use helpers::{validate_official_watchlist_url, IndiaExchangeCalendarProvider};
use manifest::{build_manifest, PLUGIN_ID, PLUGIN_VERSION, SUPPORTED_EXCHANGES};
use pre_import::IndiaPreImportHook;
use serde::Deserialize;
use serde_json::{json, Value};

/// Backend plugin implementation for India Bhavcopy and NSE/BSE feed guards.
pub struct IndiaBhavcopyPlugin {
    manifest: PluginManifestV1,
    pre_import: IndiaPreImportHook,
    calendar: IndiaExchangeCalendarProvider,
}

impl Default for IndiaBhavcopyPlugin {
    fn default() -> Self {
        Self::new()
    }
}

impl IndiaBhavcopyPlugin {
    pub fn new() -> Self {
        Self {
            manifest: build_manifest(),
            pre_import: IndiaPreImportHook,
            calendar: IndiaExchangeCalendarProvider,
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ValidateWatchlistUrlPayload {
    url: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ClassifyTradingDatePayload {
    exchange: String,
    trade_date: String,
}

impl EodBackendPlugin for IndiaBhavcopyPlugin {
    fn manifest(&self) -> &PluginManifestV1 {
        &self.manifest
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
            "validate_official_watchlist_url" => {
                let input: ValidateWatchlistUrlPayload =
                    serde_json::from_value(payload).map_err(|error| {
                        PluginError::invalid_input(format!(
                            "Invalid validate_official_watchlist_url payload: {error}"
                        ))
                    })?;
                let validated = validate_official_watchlist_url(&input.url)
                    .map_err(PluginError::invalid_input)?;
                serde_json::to_value(validated)
                    .map_err(|error| PluginError::internal(error.to_string()))
            }
            "classify_trading_date" => {
                let input: ClassifyTradingDatePayload =
                    serde_json::from_value(payload).map_err(|error| {
                        PluginError::invalid_input(format!(
                            "Invalid classify_trading_date payload: {error}"
                        ))
                    })?;
                let status = self
                    .calendar
                    .classify_date(&input.exchange, &input.trade_date)?;
                Ok(json!({
                    "exchange": input.exchange.trim().to_ascii_uppercase(),
                    "tradeDate": input.trade_date.trim(),
                    "status": status,
                }))
            }
            "evaluate_pre_import" => {
                let import_ctx: PreImportContext =
                    serde_json::from_value(payload).map_err(|error| {
                        PluginError::invalid_input(format!(
                            "Invalid evaluate_pre_import payload: {error}"
                        ))
                    })?;
                let decision = self.pre_import.evaluate_import(&import_ctx)?;
                serde_json::to_value(decision)
                    .map_err(|error| PluginError::internal(error.to_string()))
            }
            _ => Err(PluginError::unsupported_action(self.manifest.id, action)),
        }
    }

    fn pre_import_hook(&self) -> Option<&dyn PreImportHook> {
        Some(&self.pre_import)
    }

    fn calendar_provider(&self) -> Option<&dyn ExchangeCalendarProvider> {
        Some(&self.calendar)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::helpers::map_index_symbol;
    use crate::manifest::{MANAGED_DB_DIRS, MUTATING_ACTIONS, PROTECTED_SETTINGS};
    use crate::pre_import::{NIFTY_REVIEW_REQUIRED_REASON, NSE_SERIES_REJECTION_REASON};
    use eod_plugin_sdk::v1::{PreImportDecision, TradingDayStatus};
    use std::path::Path;

    #[test]
    fn p2a1_manifest_passes_sdk_validation_and_declares_india_metadata() {
        let plugin = IndiaBhavcopyPlugin::new();
        let manifest = plugin.manifest();
        assert!(manifest.validate().is_ok());
        assert_eq!(manifest.id, PLUGIN_ID);
        assert_eq!(manifest.host_api, HOST_API_VERSION_V1);
        assert_eq!(manifest.managed_db_dirs, MANAGED_DB_DIRS);
        assert_eq!(manifest.protected_settings, PROTECTED_SETTINGS);
        assert_eq!(manifest.mutating_actions, MUTATING_ACTIONS);
    }

    #[test]
    fn p2a1_pre_import_hook_rejects_nse_series_and_gates_nifty_index_review() {
        let plugin = IndiaBhavcopyPlugin::new();
        let hook = plugin
            .pre_import_hook()
            .expect("india-bhavcopy must expose PreImportHook");

        let nse_series_ctx = PreImportContext {
            exchange: "NSE".to_string(),
            source_file: Some("cm_bhav.csv".to_string()),
            headers: vec![
                "TradDt".to_string(),
                "TckrSymb".to_string(),
                "SctySrs".to_string(),
                "ClsPric".to_string(),
            ],
            sample_symbols: vec!["SBIN".to_string()],
        };
        assert_eq!(
            hook.evaluate_import(&nse_series_ctx).unwrap(),
            PreImportDecision::Reject {
                reason: NSE_SERIES_REJECTION_REASON.to_string(),
            }
        );

        let nifty_ctx = PreImportContext {
            exchange: " NSE_INDEX ".to_string(),
            source_file: Some("nifty.csv".to_string()),
            headers: vec![
                "Symbol".to_string(),
                "Date".to_string(),
                "Close".to_string(),
            ],
            sample_symbols: vec!["CNX Nifty".to_string()],
        };
        assert_eq!(
            hook.evaluate_import(&nifty_ctx).unwrap(),
            PreImportDecision::RequireReview {
                reason: NIFTY_REVIEW_REQUIRED_REASON.to_string(),
            }
        );

        let banknifty_ctx = PreImportContext {
            exchange: "NSE_INDEX".to_string(),
            source_file: Some("banknifty.csv".to_string()),
            headers: vec![
                "Symbol".to_string(),
                "Date".to_string(),
                "Close".to_string(),
            ],
            sample_symbols: vec!["NIFTY BANK".to_string()],
        };
        assert_eq!(
            hook.evaluate_import(&banknifty_ctx).unwrap(),
            PreImportDecision::Allow
        );

        let nasdaq_ctx = PreImportContext {
            exchange: "NASDAQ".to_string(),
            source_file: Some("aapl.csv".to_string()),
            headers: vec![
                "Symbol".to_string(),
                "Series".to_string(),
                "Date".to_string(),
                "Close".to_string(),
            ],
            sample_symbols: vec!["AAPL".to_string()],
        };
        assert_eq!(
            hook.evaluate_import(&nasdaq_ctx).unwrap(),
            PreImportDecision::Allow
        );
    }

    #[test]
    fn p2a1_official_watchlist_url_validator_enforces_https_and_host_allowlist() {
        let nifty = validate_official_watchlist_url(
            "https://www.niftyindices.com/IndexConstituent/ind_nifty50list.csv",
        )
        .unwrap();
        assert_eq!(nifty.host, "www.niftyindices.com");
        assert_eq!(nifty.referer, "https://www.niftyindices.com/");

        let bse =
            validate_official_watchlist_url("https://bseindices.com/indices/sensex.csv").unwrap();
        assert_eq!(bse.host, "bseindices.com");
        assert_eq!(bse.referer, "https://www.bseindices.com/");

        let http_err = validate_official_watchlist_url(
            "http://www.niftyindices.com/IndexConstituent/ind_nifty50list.csv",
        )
        .unwrap_err();
        assert!(http_err.starts_with("Official watchlist source must use HTTPS:"));

        let host_err =
            validate_official_watchlist_url("https://evil.example.com/list.csv").unwrap_err();
        assert!(host_err.starts_with("Unsupported official watchlist source host:"));

        let userinfo_err = validate_official_watchlist_url(
            "https://www.niftyindices.com@evil.example.com/list.csv",
        )
        .unwrap_err();
        assert!(userinfo_err.starts_with("Unsupported official watchlist source host:"));
    }

    #[test]
    fn p2a1_calendar_provider_and_command_dispatch_work_offline() {
        let plugin = IndiaBhavcopyPlugin::new();
        let calendar = plugin
            .calendar_provider()
            .expect("india-bhavcopy must expose ExchangeCalendarProvider");
        assert_eq!(
            calendar.classify_date("NSE", "2026-12-11").unwrap(),
            TradingDayStatus::TradingDay
        );
        assert_eq!(
            calendar.classify_date("BSE", "2026-12-12").unwrap(),
            TradingDayStatus::Weekend
        );
        assert!(calendar.classify_date("NASDAQ", "2026-12-11").is_err());
        assert!(calendar.classify_date("NSE", "11-12-2026").is_err());

        assert_eq!(map_index_symbol("S&P CNX Nifty"), "NIFTY");
        assert_eq!(map_index_symbol("NIFTY BANK"), "BANKNIFTY");

        let ctx = HostContext::new().with_database_folder(Path::new("sample-db"));
        let status = plugin.handle_command(&ctx, "status", Value::Null).unwrap();
        assert_eq!(status["pluginId"], PLUGIN_ID);
        assert_eq!(status["ready"], true);
        assert_eq!(status["hasActiveDatabase"], true);

        let validated = plugin
            .handle_command(
                &ctx,
                "validate_official_watchlist_url",
                json!({ "url": "https://www.bseindia.com/download/list.csv" }),
            )
            .unwrap();
        assert_eq!(validated["host"], "www.bseindia.com");
        assert_eq!(validated["referer"], "https://www.bseindia.com/");

        let classified = plugin
            .handle_command(
                &ctx,
                "classify_trading_date",
                json!({ "exchange": "NSE", "tradeDate": "2026-12-13" }),
            )
            .unwrap();
        assert_eq!(classified["status"], "weekend");

        let err = plugin
            .handle_command(&ctx, "unknown_action", Value::Null)
            .unwrap_err();
        assert_eq!(err.code, "PLUGIN_UNSUPPORTED_ACTION");
    }
}
