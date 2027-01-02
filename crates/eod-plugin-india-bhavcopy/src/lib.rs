//! Tier 1 India Bhavcopy backend plugin crate (`host_api_v1`).
//!
//! Phase 2-A1 scaffolded the plugin crate, manifest, `PreImportHook`, pure exchange
//! calendar provider, and official watchlist URL allowlist validation.
//! Phase 2-A2 extracted pure, Tauri-free Bhavcopy ZIP, BSE JSON archive, CSV/index alias,
//! URL template, and pure calendar helpers into this crate for Core delegation.
//! Phase 2-A3 completes Phase 2-A extraction with pure Bhavcopy DTOs/templates/settings,
//! candidate builders, official holiday parsers, activity-report classification, NIFTY
//! history validation/parsing, official watchlist exchange rules, and plugin IPC actions.

pub mod activity_pure;
pub mod activity_report;
pub mod batch_plan;
pub mod batch_results;
pub mod batch_run;
pub mod batch_types;
pub mod bse_browser_fallback;
pub mod bse_price_history;
pub mod calendar_pure;
pub mod calendar_store;
pub mod config;
pub mod coverage;
pub mod csv_helpers;
pub mod daily_csv;
pub mod daily_download;
pub mod daily_import;
pub mod download_log;
pub mod helpers;
pub mod holiday_parsers;
pub mod holiday_store;
pub mod import_recovery;
pub mod index_fallback;
pub mod json_archive;
pub mod manifest;
mod migration;
pub mod nifty_history_pure;
pub mod nifty_history_review;
pub mod pre_import;
pub mod run_host;
pub mod security_admission;
pub mod settings_store;
pub mod single_download;
pub mod stored_dates;
pub mod transport;
pub mod url_templates;
pub mod zip_extract;

use calendar_pure::parse_trade_date;
use config::{
    default_settings, default_templates, generate_bse_candidates, generate_bse_index_candidates,
    generate_nse_candidates, generate_nse_index_candidates, validate_url_overrides,
    BhavcopySettings,
};
use eod_plugin_sdk::v1::{
    EodBackendPlugin, ExchangeCalendarProvider, HostContext, NormalizedBarBatch, PluginDbTx,
    PluginError, PluginManifestV1, PluginResult, PreImportContext, PreImportHook,
    ValidatedWatchlistUrlV1, HOST_API_VERSION_V1,
};
use helpers::{validate_official_watchlist_url, IndiaExchangeCalendarProvider};
use holiday_parsers::{parse_official_holiday_csv, validate_holiday_source_url};
use manifest::{build_manifest, PLUGIN_ID, PLUGIN_VERSION, SUPPORTED_EXCHANGES};
use pre_import::IndiaPreImportHook;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::sync::Arc;

/// Backend plugin implementation for India Bhavcopy and NSE/BSE feed guards.
pub struct IndiaBhavcopyPlugin {
    manifest: PluginManifestV1,
    pre_import: IndiaPreImportHook,
    calendar: IndiaExchangeCalendarProvider,
    background_work_probe: Option<Arc<dyn Fn() -> bool + Send + Sync>>,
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
            background_work_probe: None,
        }
    }

    pub fn with_background_work_probe(
        mut self,
        probe: Arc<dyn Fn() -> bool + Send + Sync>,
    ) -> Self {
        self.background_work_probe = Some(probe);
        self
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ValidateUrlPayload {
    url: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ClassifyTradingDatePayload {
    exchange: String,
    trade_date: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GenerateCandidatesPayload {
    exchange: String,
    trade_date: String,
    #[serde(default)]
    url_override: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ParseOfficialHolidayCsvPayload {
    csv_text: String,
}

impl EodBackendPlugin for IndiaBhavcopyPlugin {
    fn manifest(&self) -> &PluginManifestV1 {
        &self.manifest
    }

    fn migrate_database(&self, tx: &dyn PluginDbTx) -> PluginResult<()> {
        migration::migrate_database(tx)
    }

    fn handle_command(
        &self,
        ctx: &HostContext<'_>,
        action: &str,
        payload: Value,
    ) -> PluginResult<Value> {
        match action {
            "ingest_normalized_bars" => {
                let host = ctx.data_feed().ok_or_else(|| {
                    PluginError::new(
                        "PLUGIN_DATABASE_REQUIRED",
                        "Open a database to ingest bars.",
                    )
                })?;
                let batch: NormalizedBarBatch = serde_json::from_value(payload)
                    .map_err(|error| PluginError::invalid_input(error.to_string()))?;
                for bar in &batch.bars {
                    let exchange = bar.exchange.trim().to_ascii_uppercase();
                    if !SUPPORTED_EXCHANGES.contains(&exchange.as_str()) {
                        return Err(PluginError::invalid_input(format!(
                            "Unsupported India Bhavcopy exchange: {}",
                            bar.exchange
                        )));
                    }
                }
                if batch.bars.iter().any(|bar| {
                    bar.exchange.trim().eq_ignore_ascii_case("NSE_INDEX")
                        && helpers::map_index_symbol(&bar.symbol) == "NIFTY"
                }) {
                    return Err(PluginError::new(
                        "PLUGIN_REVIEW_REQUIRED",
                        pre_import::NIFTY_REVIEW_REQUIRED_REASON,
                    ));
                }
                let receipt = host.ingest_bars(batch)?;
                let payload = serde_json::to_value(receipt)
                    .map_err(|error| PluginError::internal(error.to_string()))?;
                host.emit_plugin_event(PLUGIN_ID, "bars_ingested", payload.clone());
                Ok(payload)
            }
            "status" | "health" => Ok(json!({
                "pluginId": PLUGIN_ID,
                "version": PLUGIN_VERSION,
                "hostApi": HOST_API_VERSION_V1,
                "ready": true,
                "supportedExchanges": SUPPORTED_EXCHANGES,
                "managedDbDirs": self.manifest.managed_db_dirs,
                "hasActiveDatabase": ctx.database_folder().is_some(),
            })),
            "get_default_templates" => serde_json::to_value(default_templates())
                .map_err(|error| PluginError::internal(error.to_string())),
            "get_default_settings" => serde_json::to_value(default_settings())
                .map_err(|error| PluginError::internal(error.to_string())),
            "validate_url_overrides" => {
                let settings: BhavcopySettings =
                    serde_json::from_value(payload).map_err(|error| {
                        PluginError::invalid_input(format!(
                            "Invalid validate_url_overrides payload: {error}"
                        ))
                    })?;
                validate_url_overrides(&settings).map_err(PluginError::invalid_input)?;
                Ok(json!({ "valid": true }))
            }
            "validate_official_watchlist_url" => {
                let input: ValidateUrlPayload =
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
            "validate_holiday_source_url" => {
                let input: ValidateUrlPayload =
                    serde_json::from_value(payload).map_err(|error| {
                        PluginError::invalid_input(format!(
                            "Invalid validate_holiday_source_url payload: {error}"
                        ))
                    })?;
                let trimmed = input.url.trim();
                validate_holiday_source_url(trimmed).map_err(PluginError::invalid_input)?;
                Ok(json!({ "valid": true, "url": trimmed }))
            }
            "generate_candidates" => {
                let input: GenerateCandidatesPayload =
                    serde_json::from_value(payload).map_err(|error| {
                        PluginError::invalid_input(format!(
                            "Invalid generate_candidates payload: {error}"
                        ))
                    })?;
                let exchange = input.exchange.trim().to_ascii_uppercase();
                let trade_date = input.trade_date.trim();
                let date = parse_trade_date(trade_date).map_err(PluginError::invalid_input)?;
                let url_override = input.url_override.as_ref();
                let candidates = match exchange.as_str() {
                    "NSE" => generate_nse_candidates(date, url_override),
                    "NSE_INDEX" => generate_nse_index_candidates(date, url_override),
                    "BSE" => generate_bse_candidates(date, url_override),
                    "BSE_INDEX" => generate_bse_index_candidates(date, url_override),
                    _ => {
                        return Err(PluginError::invalid_input(format!(
                            "Unsupported exchange '{exchange}' for candidate generation."
                        )))
                    }
                };
                Ok(json!({
                    "exchange": exchange,
                    "tradeDate": trade_date,
                    "candidates": candidates,
                }))
            }
            "parse_official_holiday_csv" => {
                let input: ParseOfficialHolidayCsvPayload = serde_json::from_value(payload)
                    .map_err(|error| {
                        PluginError::invalid_input(format!(
                            "Invalid parse_official_holiday_csv payload: {error}"
                        ))
                    })?;
                let rows = parse_official_holiday_csv(&input.csv_text)
                    .map_err(PluginError::invalid_input)?;
                let mut counts: BTreeMap<(String, i32), usize> = BTreeMap::new();
                for row in &rows {
                    *counts.entry((row.exchange.clone(), row.year)).or_insert(0) += 1;
                }
                let groups: Vec<Value> = counts
                    .into_iter()
                    .map(|((exchange, year), count)| {
                        json!({
                            "exchange": exchange,
                            "year": year,
                            "rows": count,
                        })
                    })
                    .collect();
                Ok(json!({
                    "totalRows": rows.len(),
                    "groups": groups,
                }))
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

    fn has_active_background_work(&self) -> bool {
        self.background_work_probe
            .as_ref()
            .is_some_and(|probe| probe())
    }

    fn pre_import_hook(&self) -> Option<&dyn PreImportHook> {
        Some(&self.pre_import)
    }

    fn calendar_provider(&self) -> Option<&dyn ExchangeCalendarProvider> {
        Some(&self.calendar)
    }

    fn validate_watchlist_source_url(
        &self,
        raw_url: &str,
    ) -> Option<PluginResult<ValidatedWatchlistUrlV1>> {
        Some(
            validate_official_watchlist_url(raw_url)
                .map(|validated| ValidatedWatchlistUrlV1 {
                    url: validated.url,
                    referer: validated.referer.to_string(),
                })
                .map_err(PluginError::invalid_input),
        )
    }

    fn fail_closed_import_exchanges(&self) -> &[&str] {
        SUPPORTED_EXCHANGES
    }

    fn official_watchlist_exchanges(&self) -> &[&str] {
        helpers::OFFICIAL_WATCHLIST_EXCHANGES
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::activity_pure::{classify, ActivityClock, ActivityStatus};
    use crate::calendar_pure::{
        calendar_date_key, format_exchange_log_label, format_source_category_label,
        full_history_start_for_exchange, generate_calendar_days, parse_trade_date,
        special_trading_day_name, update_end_trade_date_for, validate_holiday_date,
        NSE_FULL_HISTORY_START,
    };
    use crate::config::{
        build_nse_index_history_url, failed_download_result, is_approved_official_india_url_text,
        normalize_batch_config, normalize_settings, skipped_download_result, BatchDownloadConfig,
        DownloadMode, DownloadOutcome, ExchangeSelection, NseIndexHistoryTask,
    };
    use crate::csv_helpers::{
        build_csv_header_index, is_missing_index_value, normalize_index_key,
        normalize_trade_date_value, parse_decimal, validate_index_ohlc,
    };
    use crate::helpers::{is_supported_official_watchlist_exchange, map_index_symbol};
    use crate::holiday_parsers::{
        parse_nse_cash_market, parser_for_exchange, validate_bse_2026_amendment,
    };
    use crate::json_archive::normalize_bse_index_archive_json;
    use crate::manifest::{MANAGED_DB_DIRS, MUTATING_ACTIONS, PROTECTED_SETTINGS};
    use crate::nifty_history_pure::{
        historical_date, parse_local, parse_official, validate_window, verify_rows,
        NiftyHistoryInput,
    };
    use crate::pre_import::{NIFTY_REVIEW_REQUIRED_REASON, NSE_SERIES_REJECTION_REASON};
    use crate::url_templates::{
        apply_template, bhavcopy_referer_for_exchange, build_bse_index_archive_url,
        normalize_bse_api_filename, parse_bse_api_filename, validated_bse_filename_url,
    };
    use crate::zip_extract::extract_first_csv_from_zip;
    use chrono::{Datelike, NaiveDate};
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
            ..Default::default()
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
            ..Default::default()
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
            ..Default::default()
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
            ..Default::default()
        };
        assert_eq!(
            hook.evaluate_import(&nasdaq_ctx).unwrap(),
            PreImportDecision::Allow
        );
    }

    #[test]
    fn f10_pre_import_hook_guards_india_source_folder_mismatches_and_mixed_batches() {
        let plugin = IndiaBhavcopyPlugin::new();
        let hook = plugin
            .pre_import_hook()
            .expect("india-bhavcopy must expose PreImportHook");

        let bse_for_nse = PreImportContext {
            exchange: "NSE".to_string(),
            source_file: Some(r"E:\TA Projects\EOD Downloader\output\BSE\EQ\20231115.csv".into()),
            batch_source_files: vec![
                r"E:\TA Projects\EOD Downloader\output\BSE\EQ\20231115.csv".into(),
                r"E:\TA Projects\EOD Downloader\output\BSE\EQ\20231116.csv".into(),
            ],
            ..Default::default()
        };
        assert_eq!(
            hook.evaluate_import(&bse_for_nse).unwrap(),
            PreImportDecision::Reject {
                reason: "Manual Import exchange mismatch: selected files appear to come from BSE, but target Exchange is NSE. Confirm the mismatch in the import dialog before continuing.".to_string(),
            }
        );

        let mixed = PreImportContext {
            exchange: "NSE".to_string(),
            batch_source_files: vec![
                r"E:\data\BSE\EQ\one.csv".into(),
                r"E:\data\NSE\EQ\two.csv".into(),
            ],
            ..Default::default()
        };
        assert_eq!(
            hook.evaluate_import(&mixed).unwrap(),
            PreImportDecision::Reject {
                reason: "Manual Import exchange mismatch: selected files appear to come from MIXED, but target Exchange is NSE. Confirm the mismatch in the import dialog before continuing.".to_string(),
            }
        );

        let allowed_override = PreImportContext {
            allow_exchange_mismatch: true,
            ..bse_for_nse.clone()
        };
        assert_eq!(
            hook.evaluate_import(&allowed_override).unwrap(),
            PreImportDecision::Allow
        );

        let other_target = PreImportContext {
            exchange: "OTHER".to_string(),
            ..bse_for_nse
        };
        assert_eq!(
            hook.evaluate_import(&other_target).unwrap(),
            PreImportDecision::Allow
        );

        let crypto_ctx = PreImportContext {
            exchange: "CRYPTO".to_string(),
            source_file: Some(r"E:\data\CRYPTO\BTCUSD.csv".into()),
            batch_source_files: vec![r"E:\data\CRYPTO\BTCUSD.csv".into()],
            ..Default::default()
        };
        assert_eq!(
            hook.evaluate_import(&crypto_ctx).unwrap(),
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
            let options = zip::write::SimpleFileOptions::default()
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
        let expected_row = "S&P BSE SENSEX,2026-12-11,81000,81500,80900,81400,80950,12500000";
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
    fn f02_zip_extract_rejects_unsafe_traversal_entry_paths() {
        let mut cursor = Cursor::new(Vec::new());
        {
            let mut writer = zip::ZipWriter::new(&mut cursor);
            let options = zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Stored);
            writer.start_file("../escape.csv", options).unwrap();
            writer.write_all(b"SYMBOL,CLOSE\nSBIN,820\n").unwrap();
            writer.finish().unwrap();
        }
        let err = extract_first_csv_from_zip(cursor.get_ref()).unwrap_err();
        assert!(err.contains("unsafe entry path"), "{err}");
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

    #[test]
    fn p2a3_config_candidates_and_watchlist_exchange_rules_work_offline() {
        assert!(is_supported_official_watchlist_exchange("NSE"));
        assert!(is_supported_official_watchlist_exchange("BSE"));
        assert!(!is_supported_official_watchlist_exchange("NASDAQ"));

        assert!(is_approved_official_india_url_text(
            "https://nsearchives.nseindia.com/content/a.csv"
        ));
        assert!(!is_approved_official_india_url_text(
            "http://nsearchives.nseindia.com/content/a.csv"
        ));
        assert!(!is_approved_official_india_url_text(
            "https://nseindia.com.evil.example/a.csv"
        ));

        let mut settings = default_settings();
        settings.workers = 99;
        settings.excluded_series = vec![" eq ".into(), "EQ".into(), "".into(), "be".into()];
        let normalized = normalize_settings(settings);
        assert_eq!(normalized.workers, 10);
        assert_eq!(normalized.excluded_series, vec!["EQ", "BE"]);
        assert!(validate_url_overrides(&normalized).is_ok());

        let invalid_batch = BatchDownloadConfig {
            mode: DownloadMode::Update,
            exchanges: ExchangeSelection {
                nse: true,
                bse: false,
                nse_index: false,
                bse_index: false,
            },
            start_date: "2026-01-01".into(),
            end_date: "2026-01-02".into(),
            workers: 2,
            excluded_series: Vec::new(),
            nse_equity_url_override: None,
            nse_index_url_override: None,
            bse_equity_url_override: None,
            bse_index_url_override: None,
            force_redownload: true,
        };
        assert!(normalize_batch_config(invalid_batch).is_err());

        let pre_udiff = NaiveDate::from_ymd_opt(2024, 7, 5).unwrap();
        let post_udiff = NaiveDate::from_ymd_opt(2024, 7, 8).unwrap();
        assert!(generate_nse_candidates(pre_udiff, None)[0]
            .url
            .contains("archives.nseindia.com/content/historical/EQUITIES"));
        assert!(generate_nse_candidates(post_udiff, None)[0]
            .url
            .contains("BhavCopy_NSE_CM_0_0_0_20240708"));
        assert!(generate_bse_candidates(pre_udiff, None)[0]
            .url
            .contains("EQ050724_CSV.ZIP"));
        assert!(generate_bse_candidates(post_udiff, None)[0]
            .url
            .contains("BhavCopy_BSE_CM_0_0_0_20240708"));

        let hist_url = build_nse_index_history_url(&NseIndexHistoryTask {
            index_type: "NIFTY 50".into(),
            symbol: "NIFTY".into(),
            from_date: "2024-01-01".into(),
            to_date: "2024-12-31".into(),
        })
        .unwrap();
        assert_eq!(
            hist_url,
            "https://www.nseindia.com/api/historicalOR/indicesHistory?indexType=NIFTY+50&from=01-01-2024&to=31-12-2024&csv=true"
        );
    }

    #[test]
    fn p2a3_holiday_activity_and_nifty_history_pure_modules_and_commands_work() {
        assert_eq!(parser_for_exchange("NSE").unwrap(), "NSE_JSON");
        assert_eq!(parser_for_exchange("BSE").unwrap(), "BSE_NOTICE_HTML");
        assert!(validate_holiday_source_url(
            "https://www.nseindia.com/api/holiday-master?type=trading"
        )
        .is_ok());
        assert!(validate_holiday_source_url("https://evil.example.com/h").is_err());

        let nse_rows: Vec<_> = (1..=14)
            .map(|day| {
                let d = NaiveDate::from_ymd_opt(2026, 6, day).unwrap();
                json!({
                    "tradingDate": d.format("%d-%b-%Y").to_string(),
                    "weekDay": crate::calendar_pure::weekday_name(d.weekday()),
                    "description": format!("Fixture {day}")
                })
            })
            .collect();
        let nse_bytes = serde_json::to_vec(&json!({ "CM": nse_rows })).unwrap();
        assert_eq!(parse_nse_cash_market(&nse_bytes, 2026).unwrap().len(), 14);
        assert_eq!(
            validate_bse_2026_amendment(
                b"Notice No. 20260112-8 Trading Holiday on account of Municipal Corporation Elections in Maharashtra 2026 January 15, 2026 Equity Segment"
            )
            .unwrap()
            .date,
            "2026-01-15"
        );

        let clock = ActivityClock {
            today: "2026-11-25".into(),
            before_cutoff: true,
        };
        let absent = skipped_download_result("NSE", "2026-11-24", "No data available")
            .with_outcome(DownloadOutcome::ConfirmedAbsent);
        assert_eq!(
            classify(&absent, &clock, Some("Holiday"), None, false).status,
            ActivityStatus::Holiday
        );
        let source_err = failed_download_result("NSE", "2026-11-24", "HTTP 403")
            .with_outcome(DownloadOutcome::SourceError);
        assert_eq!(
            classify(&source_err, &clock, Some("Holiday"), None, false).status,
            ActivityStatus::Failed
        );

        assert_eq!(historical_date("03 Jul 1990").unwrap(), "1990-07-03");
        let mut local_rows = parse_local(
            b"Index Name,Date,Open,High,Low,Close\nCNX Nifty,02 Jan 2024,100,110,90,105\n",
            "2026-11-02",
        )
        .unwrap();
        let official_bytes = serde_json::to_vec(&json!({
            "data": [{
                "EOD_INDEX_NAME": "NIFTY 50",
                "EOD_TIMESTAMP": "02-JAN-2024",
                "EOD_OPEN_INDEX_VAL": 100.0,
                "EOD_HIGH_INDEX_VAL": 110.0,
                "EOD_LOW_INDEX_VAL": 90.0,
                "EOD_CLOSE_INDEX_VAL": 105.0,
                "HIT_TRADED_QTY": 1000
            }]
        }))
        .unwrap();
        let official_rows =
            parse_official(&official_bytes, "2024-01-01", "2024-12-31", "2026-11-02").unwrap();
        let verified = verify_rows(&mut local_rows, &official_rows);
        assert_eq!(verified.len(), 1);
        assert_eq!(local_rows[0].status, "READY");
        assert!(validate_window(
            &NiftyHistoryInput {
                file_path: None,
                from_date: "2024-01-01".into(),
                to_date: "2024-12-31".into(),
                verify_official: true,
            },
            "2026-11-02",
        )
        .is_ok());

        let plugin = IndiaBhavcopyPlugin::new();
        let ctx = HostContext::new();
        let templates = plugin
            .handle_command(&ctx, "get_default_templates", Value::Null)
            .unwrap();
        assert_eq!(templates["nseEquity"].as_array().unwrap().len(), 4);

        let defaults = plugin
            .handle_command(&ctx, "get_default_settings", Value::Null)
            .unwrap();
        assert_eq!(defaults["workers"], 2);

        let valid_overrides = plugin
            .handle_command(&ctx, "validate_url_overrides", defaults)
            .unwrap();
        assert_eq!(valid_overrides["valid"], true);

        let holiday_ok = plugin
            .handle_command(
                &ctx,
                "validate_holiday_source_url",
                json!({ "url": "https://www.nseindia.com/api/holiday-master?type=trading" }),
            )
            .unwrap();
        assert_eq!(holiday_ok["valid"], true);

        let generated = plugin
            .handle_command(
                &ctx,
                "generate_candidates",
                json!({ "exchange": "NSE", "tradeDate": "2026-07-08" }),
            )
            .unwrap();
        assert_eq!(generated["candidates"].as_array().unwrap().len(), 4);

        let mut csv_text = String::from("exchange,year,date,name\n");
        for day in 1..=12 {
            csv_text.push_str(&format!("NSE,2027,2027-01-{day:02},Holiday {day}\n"));
        }
        let parsed_csv = plugin
            .handle_command(
                &ctx,
                "parse_official_holiday_csv",
                json!({ "csvText": csv_text }),
            )
            .unwrap();
        assert_eq!(parsed_csv["totalRows"], 12);
        assert_eq!(parsed_csv["groups"][0]["exchange"], "NSE");
    }

    #[test]
    fn wave4b2_host_lifecycle_watchlist_url_and_fail_closed_exchanges() {
        use std::sync::atomic::{AtomicBool, Ordering};

        let bare = IndiaBhavcopyPlugin::new();
        assert!(!bare.has_active_background_work());
        assert_eq!(bare.fail_closed_import_exchanges(), SUPPORTED_EXCHANGES);

        let busy = Arc::new(AtomicBool::new(false));
        let busy_flag = Arc::clone(&busy);
        let probed = IndiaBhavcopyPlugin::new()
            .with_background_work_probe(Arc::new(move || busy_flag.load(Ordering::SeqCst)));
        assert!(!probed.has_active_background_work());
        busy.store(true, Ordering::SeqCst);
        assert!(probed.has_active_background_work());
        busy.store(false, Ordering::SeqCst);
        assert!(!probed.has_active_background_work());

        let nifty = probed
            .validate_watchlist_source_url(
                "https://www.niftyindices.com/IndexConstituent/ind_nifty50list.csv",
            )
            .expect("plugin handles watchlist url validation")
            .unwrap();
        assert_eq!(
            nifty.url,
            "https://www.niftyindices.com/IndexConstituent/ind_nifty50list.csv"
        );
        assert_eq!(nifty.referer, "https://www.niftyindices.com/");

        let bse = probed
            .validate_watchlist_source_url("https://bseindices.com/indices/sensex.csv")
            .unwrap()
            .unwrap();
        assert_eq!(bse.referer, "https://www.bseindices.com/");

        let http_err = probed
            .validate_watchlist_source_url("http://www.niftyindices.com/list.csv")
            .unwrap()
            .unwrap_err();
        assert!(http_err
            .message
            .starts_with("Official watchlist source must use HTTPS:"));

        let host_err = probed
            .validate_watchlist_source_url("https://evil.example.com/list.csv")
            .unwrap()
            .unwrap_err();
        assert!(host_err
            .message
            .starts_with("Unsupported official watchlist source host:"));
    }
}
