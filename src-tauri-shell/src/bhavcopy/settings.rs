use rusqlite::{params, OptionalExtension};
#[cfg(not(feature = "plugin-india-bhavcopy"))]
use std::collections::HashSet;
use tauri::AppHandle;

#[cfg(not(feature = "plugin-india-bhavcopy"))]
use crate::bhavcopy::calendar::parse_trade_date;
use crate::bhavcopy::ingestion::open_database_connection;
#[cfg(not(feature = "plugin-india-bhavcopy"))]
use crate::bhavcopy::sources::override_candidate;
use crate::bhavcopy::types::*;
use crate::database::get_active_database_file_path;

#[cfg(feature = "plugin-india-bhavcopy")]
pub use eod_plugin_india_bhavcopy::config::{
    default_settings, merge_settings_with_defaults, normalize_batch_config,
    normalize_excluded_series, normalize_settings, validate_url_overrides, SETTINGS_KEY,
};

#[cfg(not(feature = "plugin-india-bhavcopy"))]
pub const SETTINGS_KEY: &str = "bhavcopy_settings";

#[tauri::command]
pub fn get_bhavcopy_default_templates() -> BhavcopyDefaultTemplates {
    #[cfg(feature = "plugin-india-bhavcopy")]
    {
        eod_plugin_india_bhavcopy::config::default_templates()
    }
    #[cfg(not(feature = "plugin-india-bhavcopy"))]
    {
        BhavcopyDefaultTemplates {
            nse_equity: vec![
                "https://nsearchives.nseindia.com/products/content/sec_bhavdata_full_{ddmmyyyy}.csv"
                    .to_string(),
                "https://nsearchives.nseindia.com/content/cm/BhavCopy_NSE_CM_0_0_0_{date_key}_F_0000.csv.zip"
                    .to_string(),
                "https://archives.nseindia.com/content/historical/EQUITIES/{year}/{MMM}/cm{day}{MMM}{year}bhav.csv.zip"
                    .to_string(),
                "https://nsearchives.nseindia.com/content/historical/EQUITIES/{year}/{MMM}/cm{day}{MMM}{year}bhav.csv.zip"
                    .to_string(),
            ],
            nse_index: vec![
                "https://nsearchives.nseindia.com/content/indices/ind_close_all_{ddmmyyyy}.csv"
                    .to_string(),
                "https://www.nseindia.com/archives/nseidx/bhav.csv".to_string(),
            ],
            bse_equity: vec![
                "https://www.bseindia.com/download/BhavCopy/Equity/BhavCopy_BSE_CM_0_0_0_{date_key}_F_0000.CSV"
                    .to_string(),
                "https://api.bseindia.com/BseIndiaAPI/api/GetBhavcopydata/w?flag=1&segment=equity&date={date_key}"
                    .to_string(),
                "https://www.bseindia.com/download/BhavCopy/Equity/EQ{ddmmyy}_CSV.ZIP".to_string(),
            ],
            bse_index: vec![
                "https://www.bseindia.com/bsedata/Index_Bhavcopy/IndexSummary_{ddmmyyyy}.csv"
                    .to_string(),
                "https://api.bseindia.com/BseIndiaAPI/api/GetBhavcopydata/w?flag=1&segment=IndexSum&date={date_key}"
                    .to_string(),
            ],
        }
    }
}

#[tauri::command]
pub async fn get_bhavcopy_settings(app: AppHandle) -> AppResult<BhavcopySettings> {
    crate::ui_thread::run_off_main_thread(move || get_bhavcopy_settings_blocking(app)).await
}

pub(crate) fn get_bhavcopy_settings_blocking(app: AppHandle) -> AppResult<BhavcopySettings> {
    let Some(database_file_path) = get_active_database_file_path(&app)? else {
        return Ok(default_settings());
    };
    let connection = open_database_connection(&database_file_path)?;
    let stored = connection
        .query_row(
            "
              SELECT value
              FROM settings
              WHERE key = ?
            ",
            params![SETTINGS_KEY],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(|error| error.to_string())?;

    Ok(stored
        .as_deref()
        .and_then(|raw| serde_json::from_str::<StoredBhavcopySettings>(raw).ok())
        .map(merge_settings_with_defaults)
        .unwrap_or_else(default_settings))
}

#[tauri::command]
pub async fn save_bhavcopy_settings(
    app: AppHandle,
    settings: BhavcopySettings,
) -> AppResult<OperationResult> {
    crate::ui_thread::run_off_main_thread_write(move || {
        save_bhavcopy_settings_blocking(app, settings)
    })
    .await
}

pub(crate) fn save_bhavcopy_settings_blocking(
    app: AppHandle,
    settings: BhavcopySettings,
) -> AppResult<OperationResult> {
    let Some(database_file_path) = get_active_database_file_path(&app)? else {
        return Ok(OperationResult { success: true });
    };
    let connection = open_database_connection(&database_file_path)?;
    let normalized = normalize_settings(settings);
    validate_url_overrides(&normalized)?;
    let raw = serde_json::to_string(&normalized).map_err(|error| error.to_string())?;
    connection
        .execute(
            "
              INSERT INTO settings (key, value, updated_at)
              VALUES (?, ?, datetime('now'))
              ON CONFLICT(key) DO UPDATE SET
                value = excluded.value,
                updated_at = excluded.updated_at
            ",
            params![SETTINGS_KEY, raw],
        )
        .map_err(|error| error.to_string())?;

    Ok(OperationResult { success: true })
}

#[cfg(not(feature = "plugin-india-bhavcopy"))]
pub fn validate_url_overrides(settings: &BhavcopySettings) -> AppResult<()> {
    let sample_date = chrono::NaiveDate::from_ymd_opt(2024, 1, 2).expect("valid sample date");
    for (label, value) in [
        ("NSE equity", &settings.nse_equity_url_override),
        ("NSE index", &settings.nse_index_url_override),
        ("BSE equity", &settings.bse_equity_url_override),
        ("BSE index", &settings.bse_index_url_override),
    ] {
        if let Some(template) = value {
            if override_candidate(template, sample_date).is_none() {
                return Err(format!(
                    "The {label} URL override must be an https address on nseindia.com or bseindia.com."
                ));
            }
        }
    }
    Ok(())
}

#[cfg(not(feature = "plugin-india-bhavcopy"))]
pub fn default_settings() -> BhavcopySettings {
    BhavcopySettings {
        exchanges: ExchangeSelection {
            nse: true,
            bse: false,
            nse_index: false,
            bse_index: false,
        },
        workers: 2,
        excluded_series: Vec::new(),
        nse_equity_url_override: None,
        nse_index_url_override: None,
        bse_equity_url_override: None,
        bse_index_url_override: None,
    }
}

#[cfg(not(feature = "plugin-india-bhavcopy"))]
pub fn merge_settings_with_defaults(stored: StoredBhavcopySettings) -> BhavcopySettings {
    let defaults = default_settings();
    BhavcopySettings {
        exchanges: stored.exchanges.unwrap_or(defaults.exchanges),
        workers: stored.workers.unwrap_or(defaults.workers),
        excluded_series: normalize_excluded_series(
            stored.excluded_series.unwrap_or(defaults.excluded_series),
        ),
        nse_equity_url_override: stored.nse_equity_url_override,
        nse_index_url_override: stored.nse_index_url_override,
        bse_equity_url_override: stored.bse_equity_url_override,
        bse_index_url_override: stored.bse_index_url_override,
    }
}

#[cfg(not(feature = "plugin-india-bhavcopy"))]
pub fn normalize_settings(settings: BhavcopySettings) -> BhavcopySettings {
    BhavcopySettings {
        exchanges: settings.exchanges,
        workers: settings.workers.clamp(1, 10),
        excluded_series: normalize_excluded_series(settings.excluded_series),
        nse_equity_url_override: settings
            .nse_equity_url_override
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty()),
        nse_index_url_override: settings
            .nse_index_url_override
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty()),
        bse_equity_url_override: settings
            .bse_equity_url_override
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty()),
        bse_index_url_override: settings
            .bse_index_url_override
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty()),
    }
}

#[cfg(not(feature = "plugin-india-bhavcopy"))]
pub fn normalize_batch_config(config: BatchDownloadConfig) -> AppResult<BatchDownloadConfig> {
    if matches!(config.mode, DownloadMode::Range) {
        parse_trade_date(&config.start_date)?;
        parse_trade_date(&config.end_date)?;
        if config.start_date > config.end_date {
            return Err("Start date must be on or before end date.".to_string());
        }
    }
    if config.force_redownload && !matches!(config.mode, DownloadMode::Range) {
        return Err(
            "Repair re-download is only available in Date Range mode: other modes skip dates that are already imported."
                .to_string(),
        );
    }
    Ok(BatchDownloadConfig {
        mode: config.mode,
        exchanges: config.exchanges,
        start_date: config.start_date,
        end_date: config.end_date,
        workers: config.workers.clamp(1, 10),
        excluded_series: normalize_excluded_series(config.excluded_series),
        force_redownload: config.force_redownload,
        nse_equity_url_override: config
            .nse_equity_url_override
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty()),
        nse_index_url_override: config
            .nse_index_url_override
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty()),
        bse_equity_url_override: config
            .bse_equity_url_override
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty()),
        bse_index_url_override: config
            .bse_index_url_override
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty()),
    })
}

#[cfg(not(feature = "plugin-india-bhavcopy"))]
pub fn normalize_excluded_series(values: Vec<String>) -> Vec<String> {
    let mut seen = HashSet::<String>::new();
    values
        .into_iter()
        .map(|value| value.trim().to_uppercase())
        .filter(|value| !value.is_empty())
        .filter(|value| seen.insert(value.clone()))
        .collect()
}
