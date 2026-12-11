//! Tier 1 India Bhavcopy backend plugin crate (`host_api_v1`).
//!
//! Phase 2-A1 scaffolded the plugin crate, manifest, `PreImportHook`, pure exchange
//! calendar provider, and official watchlist URL allowlist validation.
//! Phase 2-A2 extracts pure, Tauri-free Bhavcopy ZIP, BSE JSON archive, CSV/index alias,
//! URL template, and pure calendar helpers into this crate for Core delegation.

pub mod calendar_pure;
pub mod csv_helpers;
pub mod helpers;
pub mod json_archive;
pub mod manifest;
pub mod pre_import;
pub mod url_templates;
pub mod zip_extract;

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
    use crate::calendar_pure::{
        calendar_date_key, format_exchange_log_label, format_source_category_label,
        full_history_start_for_exchange, generate_calendar_days, parse_trade_date,
        special_trading_day_name, update_end_trade_date_for, validate_holiday_date,
        NSE_FULL_HISTORY_START,
    };
    use crate::csv_helpers::{
        build_csv_header_index, is_missing_index_value, normalize_index_key,
        normalize_trade_date_value, parse_decimal, validate_index_ohlc,
    };
    use crate::helpers::map_index_symbol;
    use crate::json_archive::normalize_bse_index_archive_json;
    use crate::manifest::{MANAGED_DB_DIRS, MUTATING_ACTIONS, PROTECTED_SETTINGS};
    use crate::pre_import::{NIFTY_REVIEW_REQUIRED_REASON, NSE_SERIES_REJECTION_REASON};
    use crate::url_templates::{
        apply_template, bhavcopy_referer_for_exchange, build_bse_index_archive_url,
        normalize_bse_api_filename, parse_bse_api_filename, validated_bse_filename_url,
    };
    use crate::zip_extract::extract_first_csv_from_zip;
    use chrono::NaiveDate;
    use eod_plugin_sdk::v1::{PreImportDecision, TradingDayStatus};
    use std::io::{Cursor, Write};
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

    #[test]
    fn p2a2_extracted_zip_and_bse_json_archive_helpers_work_offline() {
        let mut cursor = Cursor::new(Vec::new());
        {
            let mut writer = zip::ZipWriter::new(&mut cursor);
            let options = zip::write::FileOptions::default()
                .compression_method(zip::CompressionMethod::Stored);
            writer.start_file("readme.md", options).unwrap();
            writer.write_all(b"ignore").unwrap();
            writer.start_file("cm2026.csv", options).unwrap();
            writer.write_all(b"SYMBOL,CLOSE\nSBIN,820\n").unwrap();
            writer.finish().unwrap();
        }
        let extracted = extract_first_csv_from_zip(cursor.get_ref())
            .unwrap()
            .expect("should extract first csv");
        assert_eq!(extracted, b"SYMBOL,CLOSE\nSBIN,820\n");
        assert!(extract_first_csv_from_zip(b"not-a-zip").unwrap().is_none());

        let bse_json = json!({
            "Table": [{
                "I_name": "S&P BSE SENSEX",
                "date": "2026-12-11T00:00:00",
                "I_open": 81000,
                "I_high": 81500,
                "I_low": 80900,
                "I_close": 81400,
                "Prev_Close": 80950,
                "Volume": "1.25"
            }]
        })
        .to_string();
        let normalized_csv = normalize_bse_index_archive_json(bse_json.as_bytes(), "2026-12-11")
            .unwrap()
            .expect("should emit normalized CSV");
        let expected_row =
            "S&P BSE SENSEX,2026-12-11,81000,81500,80900,81400,80950,12500000";
        assert!(normalized_csv.contains("INDEX_NAME,INDEX_DATE"));
        assert!(normalized_csv.contains(expected_row));
        let empty = normalize_bse_index_archive_json(br#"{"Table":[]}"#, "2026-12-11").unwrap();
        assert!(empty.is_none());
        assert!(
            normalize_bse_index_archive_json(bse_json.as_bytes(), "2026-12-10").is_err(),
            "date mismatch must fail closed"
        );
    }

    #[test]
    fn p2a2_extracted_url_templates_csv_and_calendar_helpers_preserve_contracts() {
        let date = NaiveDate::from_ymd_opt(2026, 7, 8).unwrap();
        let template = "https://archives.nseindia.com/{year}/{MMM}/cm{day}{MMM}{year}_{date_key}_{ddmmyyyy}_{ddmmyy}_{yyyymmdd}.csv";
        let expected_url = "https://archives.nseindia.com/2026/JUL/cm08JUL2026_20260708_08072026_080726_2026-07-08.csv";
        assert_eq!(apply_template(template, date), expected_url);
        let expected_bse_archive = "https://api.bseindia.com/BseIndiaAPI/api/IndexArchDailyAllPar/w?fmdt=08/07/2026&index=All&period=D&todt=08/07/2026";
        assert_eq!(build_bse_index_archive_url(date), expected_bse_archive);
        assert_eq!(
            bhavcopy_referer_for_exchange("BSE_INDEX"),
            "https://www.bseindia.com/bsedata/Index_Bhavcopy/"
        );
        assert_eq!(
            normalize_bse_api_filename("dsIndexSum", "foo_08072026.csv"),
            "IndexSummary_08072026.csv"
        );

        let parsed_name = parse_bse_api_filename(
            br#"{"dsedcudiff":[{"filename":"BhavCopy_BSE_CM_0_0_0_20260708_F_0000.CSV"}]}"#,
            "dsedcudiff",
        )
        .unwrap();
        assert_eq!(
            parsed_name.as_deref(),
            Some("BhavCopy_BSE_CM_0_0_0_20260708_F_0000.CSV")
        );
        let (download_url, zipped) = validated_bse_filename_url(
            "https://www.bseindia.com/download/BhavCopy/Equity/",
            "dsedcudiff",
            "BhavCopy_BSE_CM_0_0_0_20260708_F_0000.CSV",
            "2026-07-08",
        )
        .unwrap();
        assert!(!zipped);
        assert!(download_url.ends_with("BhavCopy_BSE_CM_0_0_0_20260708_F_0000.CSV"));
        assert!(validated_bse_filename_url(
            "https://www.bseindia.com/download/BhavCopy/Equity/",
            "dsedcudiff",
            "../evil_20260708.csv",
            "2026-07-08",
        )
        .is_err());

        assert_eq!(
            build_csv_header_index(&["\u{FEFF}Open Index Value".to_string()]),
            vec!["OPEN_INDEX_VALUE".to_string()]
        );
        assert_eq!(
            normalize_trade_date_value("13-Jul-20").as_deref(),
            Some("2020-07-13")
        );
        assert_eq!(normalize_index_key("S&P CNX 500"), "SPCNX500");
        assert_eq!(map_index_symbol("S&P CNX 500"), "NIFTY500");
        assert_eq!(map_index_symbol("LIX 15"), "NIFTY100LIQUID15");
        assert_eq!(map_index_symbol("NIFTY SMLCAP 100"), "SMALLCAP100");
        assert!(is_missing_index_value("N/A"));
        assert_eq!(parse_decimal("1,234.50"), 1234.5);
        assert!(validate_index_ohlc([100.0, 110.0, 95.0, 105.0]).is_ok());
        assert!(validate_index_ohlc([100.0, 90.0, 95.0, 105.0]).is_err());

        assert_eq!(calendar_date_key("2026-11-08 archive"), "2026-11-08");
        assert_eq!(
            special_trading_day_name("NSE", "2026-11-08"),
            Some("Muhurat Trading")
        );
        let plugin = IndiaBhavcopyPlugin::new();
        assert_eq!(
            plugin
                .calendar_provider()
                .unwrap()
                .classify_date("NSE", "2026-11-08")
                .unwrap(),
            TradingDayStatus::TradingDay
        );
        assert!(validate_holiday_date("2026-11-24").is_ok());
        assert!(validate_holiday_date("2026-02-30").is_err());
        assert_eq!(
            parse_trade_date("2026-07-08").unwrap(),
            NaiveDate::from_ymd_opt(2026, 7, 8).unwrap()
        );
        assert_eq!(
            generate_calendar_days("2026-07-08", "2026-07-10").unwrap(),
            vec!["2026-07-08", "2026-07-09", "2026-07-10"]
        );
        assert_eq!(update_end_trade_date_for(date, 17), "2026-07-07");
        assert_eq!(update_end_trade_date_for(date, 18), "2026-07-08");
        assert_eq!(
            full_history_start_for_exchange("NSE"),
            NSE_FULL_HISTORY_START
        );
        assert_eq!(format_exchange_log_label("NSE_INDEX"), "NSE Index");
        assert_eq!(format_source_category_label("NSE_INDEX"), "NSE Indices");
    }
}
