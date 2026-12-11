//! Pure Bhavcopy DTOs, default URL templates, settings normalization, and candidate builders.

use crate::calendar_pure::{parse_trade_date, weekday_name};
use crate::url_templates::{
    apply_template, build_bse_index_archive_url, EXCHANGE_UDIFF_START, NSE_INDEX_HISTORY_API_URL,
};
use chrono::{NaiveDate, Weekday};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

pub const SETTINGS_KEY: &str = "bhavcopy_settings";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DownloadOutcome {
    Imported,
    AlreadyPresent,
    PartialCoverage,
    ConfirmedAbsent,
    SourceAcquired,
    SourceRejected,
    SourceError,
    ImportError,
    WorkerError,
    CalendarSkip,
    Cancelled,
    ReportingWarning,
}

impl DownloadOutcome {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Imported => "imported",
            Self::AlreadyPresent => "alreadyPresent",
            Self::PartialCoverage => "partialCoverage",
            Self::ConfirmedAbsent => "confirmedAbsent",
            Self::SourceAcquired => "sourceAcquired",
            Self::SourceRejected => "sourceRejected",
            Self::SourceError => "sourceError",
            Self::ImportError => "importError",
            Self::WorkerError => "workerError",
            Self::CalendarSkip => "calendarSkip",
            Self::Cancelled => "cancelled",
            Self::ReportingWarning => "reportingWarning",
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadResult {
    pub outcome: DownloadOutcome,
    pub diagnostic: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub follow_up_warning: Option<String>,
    pub success: bool,
    pub trade_date: String,
    pub exchange: String,
    pub rows_inserted: usize,
    pub max_volume: u64,
    pub message: String,
}

impl DownloadResult {
    pub fn with_outcome(mut self, outcome: DownloadOutcome) -> Self {
        self.outcome = outcome;
        self
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExchangeSelection {
    pub nse: bool,
    pub bse: bool,
    pub nse_index: bool,
    pub bse_index: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum DownloadMode {
    Range,
    Update,
    FullHistory,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BhavcopySettings {
    pub exchanges: ExchangeSelection,
    pub workers: u32,
    pub excluded_series: Vec<String>,
    pub nse_equity_url_override: Option<String>,
    pub nse_index_url_override: Option<String>,
    pub bse_equity_url_override: Option<String>,
    pub bse_index_url_override: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredBhavcopySettings {
    pub exchanges: Option<ExchangeSelection>,
    pub workers: Option<u32>,
    pub excluded_series: Option<Vec<String>>,
    pub nse_equity_url_override: Option<String>,
    pub nse_index_url_override: Option<String>,
    pub bse_equity_url_override: Option<String>,
    pub bse_index_url_override: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchDownloadConfig {
    pub mode: DownloadMode,
    pub exchanges: ExchangeSelection,
    pub start_date: String,
    pub end_date: String,
    pub workers: u32,
    pub excluded_series: Vec<String>,
    pub nse_equity_url_override: Option<String>,
    pub nse_index_url_override: Option<String>,
    pub bse_equity_url_override: Option<String>,
    pub bse_index_url_override: Option<String>,
    #[serde(default)]
    pub force_redownload: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BhavcopyDefaultTemplates {
    pub nse_equity: Vec<String>,
    pub nse_index: Vec<String>,
    pub bse_equity: Vec<String>,
    pub bse_index: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MarketHoliday {
    pub id: i64,
    pub date: String,
    pub name: String,
    pub source: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpecialTradingSession {
    pub id: i64,
    pub exchange: String,
    pub date: String,
    pub name: String,
    pub source: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Candidate {
    pub url: String,
    pub zipped: bool,
    pub bse_download_base: Option<&'static str>,
    pub bse_response_key: Option<&'static str>,
    pub bse_index_archive_json: bool,
}

impl Candidate {
    pub fn direct(url: String, zipped: bool) -> Self {
        Self {
            url,
            zipped,
            bse_download_base: None,
            bse_response_key: None,
            bse_index_archive_json: false,
        }
    }

    pub fn bse_api(url: String, download_base: &'static str, response_key: &'static str) -> Self {
        Self {
            url,
            zipped: false,
            bse_download_base: Some(download_base),
            bse_response_key: Some(response_key),
            bse_index_archive_json: false,
        }
    }

    pub fn bse_index_archive(url: String) -> Self {
        Self {
            url,
            zipped: false,
            bse_download_base: None,
            bse_response_key: None,
            bse_index_archive_json: true,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NseIndexHistoryTask {
    pub index_type: String,
    pub symbol: String,
    pub from_date: String,
    pub to_date: String,
}

#[derive(Debug, Deserialize)]
pub struct NseIndexHistoryResponse {
    pub data: Option<Vec<NseIndexHistoryRow>>,
    pub error: Option<bool>,
    #[serde(rename = "showMessage")]
    pub show_message: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct NseIndexHistoryRow {
    #[serde(rename = "EOD_INDEX_NAME")]
    pub index_name: Option<String>,
    #[serde(rename = "EOD_OPEN_INDEX_VAL")]
    pub open: Option<f64>,
    #[serde(rename = "EOD_HIGH_INDEX_VAL")]
    pub high: Option<f64>,
    #[serde(rename = "EOD_LOW_INDEX_VAL")]
    pub low: Option<f64>,
    #[serde(rename = "EOD_CLOSE_INDEX_VAL")]
    pub close: Option<f64>,
    #[serde(rename = "HIT_TRADED_QTY")]
    pub traded_qty: Option<f64>,
    #[serde(rename = "EOD_TIMESTAMP")]
    pub timestamp: Option<String>,
}

pub fn default_templates() -> BhavcopyDefaultTemplates {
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

pub fn normalize_batch_config(config: BatchDownloadConfig) -> Result<BatchDownloadConfig, String> {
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

pub fn normalize_excluded_series(values: Vec<String>) -> Vec<String> {
    let mut seen = HashSet::<String>::new();
    values
        .into_iter()
        .map(|value| value.trim().to_uppercase())
        .filter(|value| !value.is_empty())
        .filter(|value| seen.insert(value.clone()))
        .collect()
}

pub fn selected_exchanges(exchanges: &ExchangeSelection) -> Vec<String> {
    let mut selected = Vec::<String>::new();
    if exchanges.nse {
        selected.push("NSE".to_string());
    }
    if exchanges.bse {
        selected.push("BSE".to_string());
    }
    if exchanges.nse_index {
        selected.push("NSE_INDEX".to_string());
    }
    if exchanges.bse_index {
        selected.push("BSE_INDEX".to_string());
    }
    selected
}

pub fn skipped_download_result(
    exchange: &str,
    trade_date: &str,
    message: impl Into<String>,
) -> DownloadResult {
    DownloadResult {
        outcome: DownloadOutcome::CalendarSkip,
        diagnostic: false,
        follow_up_warning: None,
        success: true,
        trade_date: trade_date.to_string(),
        exchange: exchange.to_string(),
        rows_inserted: 0,
        max_volume: 0,
        message: message.into(),
    }
}

pub fn failed_download_result(
    exchange: &str,
    trade_date: &str,
    message: impl Into<String>,
) -> DownloadResult {
    DownloadResult {
        outcome: DownloadOutcome::WorkerError,
        diagnostic: false,
        follow_up_warning: None,
        success: false,
        trade_date: trade_date.to_string(),
        exchange: exchange.to_string(),
        rows_inserted: 0,
        max_volume: 0,
        message: message.into(),
    }
}

pub fn create_weekend_skip_result(
    exchange: &str,
    trade_date: &str,
    weekday: Weekday,
) -> DownloadResult {
    skipped_download_result(
        exchange,
        trade_date,
        format!("Weekend ({})", weekday_name(weekday)),
    )
}

pub fn is_calendar_skip_result(result: &DownloadResult) -> bool {
    result.outcome == DownloadOutcome::CalendarSkip
}

/// PHASE-1 guard: stored evidence outranks the calendar.
pub fn is_calendar_skip_contradicted(skip_result: &DownloadResult, has_stored_bars: bool) -> bool {
    has_stored_bars && is_calendar_skip_result(skip_result)
}

/// Pure HTTPS + official NSE/BSE host allowlist check (mirrors `http_transport`).
pub fn is_approved_official_india_url_text(url: &str) -> bool {
    let trimmed = url.trim();
    if trimmed.is_empty() || trimmed.chars().any(char::is_whitespace) {
        return false;
    }
    let Some((scheme, remainder)) = trimmed.split_once("://") else {
        return false;
    };
    if !scheme.eq_ignore_ascii_case("https") {
        return false;
    }
    let authority = remainder.split(['/', '?', '#']).next().unwrap_or_default();
    if authority.is_empty() || authority.contains('@') {
        return false;
    }
    let host_part = match authority.split_once(':') {
        Some((host, port)) => {
            if port.is_empty() || !port.chars().all(|ch| ch.is_ascii_digit()) {
                return false;
            }
            host
        }
        None => authority,
    };
    if host_part.is_empty()
        || host_part.contains("..")
        || !host_part
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.'))
    {
        return false;
    }
    let host = host_part.to_ascii_lowercase();
    ["nseindia.com", "bseindia.com"]
        .iter()
        .any(|domain| host == *domain || host.ends_with(&format!(".{domain}")))
}

/// AUD-C-06: a URL override becomes a candidate only when the expanded URL is
/// https on an official nseindia.com or bseindia.com host.
pub fn override_candidate(template: &str, date: NaiveDate) -> Option<Candidate> {
    let url = apply_template(template, date);
    if !is_approved_official_india_url_text(&url) {
        return None;
    }
    let zipped = url.to_lowercase().ends_with(".zip");
    Some(Candidate::direct(url, zipped))
}

/// AUD-C-06: saved URL overrides must expand to https URLs on nseindia.com or bseindia.com.
pub fn validate_url_overrides(settings: &BhavcopySettings) -> Result<(), String> {
    let sample_date = NaiveDate::from_ymd_opt(2024, 1, 2).expect("valid sample date");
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

pub fn generate_nse_candidates(date: NaiveDate, url_override: Option<&String>) -> Vec<Candidate> {
    let mut candidates = Vec::new();

    if let Some(candidate) = url_override.and_then(|template| override_candidate(template, date)) {
        candidates.push(candidate);
    }

    let udiff_start = NaiveDate::parse_from_str(EXCHANGE_UDIFF_START, "%Y-%m-%d")
        .expect("valid exchange UDiFF start date");
    let new_path = Candidate::direct(
        apply_template(
            "https://nsearchives.nseindia.com/content/cm/BhavCopy_NSE_CM_0_0_0_{date_key}_F_0000.csv.zip",
            date,
        ),
        true,
    );
    let sec_full_path = Candidate::direct(
        apply_template(
            "https://nsearchives.nseindia.com/products/content/sec_bhavdata_full_{ddmmyyyy}.csv",
            date,
        ),
        false,
    );
    let legacy_primary = Candidate::direct(
        apply_template(
            "https://archives.nseindia.com/content/historical/EQUITIES/{year}/{MMM}/cm{day}{MMM}{year}bhav.csv.zip",
            date,
        ),
        true,
    );
    let legacy_secondary = Candidate::direct(
        apply_template(
            "https://nsearchives.nseindia.com/content/historical/EQUITIES/{year}/{MMM}/cm{day}{MMM}{year}bhav.csv.zip",
            date,
        ),
        true,
    );

    if date >= udiff_start {
        candidates.extend([new_path, sec_full_path, legacy_primary, legacy_secondary]);
    } else {
        candidates.extend([legacy_primary, legacy_secondary, new_path, sec_full_path]);
    }

    candidates
}

pub fn generate_nse_index_candidates(
    date: NaiveDate,
    url_override: Option<&String>,
) -> Vec<Candidate> {
    let mut candidates = Vec::new();

    if let Some(candidate) = url_override.and_then(|template| override_candidate(template, date)) {
        candidates.push(candidate);
    }

    candidates.extend(vec![
        Candidate::direct(
            apply_template(
                "https://nsearchives.nseindia.com/content/indices/ind_close_all_{ddmmyyyy}.csv",
                date,
            ),
            false,
        ),
        Candidate::direct(
            "https://www.nseindia.com/archives/nseidx/bhav.csv".to_string(),
            false,
        ),
    ]);

    candidates
}

pub fn generate_bse_candidates(date: NaiveDate, url_override: Option<&String>) -> Vec<Candidate> {
    let mut candidates = Vec::new();

    if let Some(candidate) = url_override.and_then(|template| override_candidate(template, date)) {
        candidates.push(candidate);
    }

    let udiff_start = NaiveDate::parse_from_str(EXCHANGE_UDIFF_START, "%Y-%m-%d")
        .expect("valid exchange UDiFF start date");
    let modern_direct = Candidate::direct(
        apply_template(
            "https://www.bseindia.com/download/BhavCopy/Equity/BhavCopy_BSE_CM_0_0_0_{date_key}_F_0000.CSV",
            date,
        ),
        false,
    );
    let legacy_archive = Candidate::direct(
        apply_template(
            "https://www.bseindia.com/download/BhavCopy/Equity/EQ{ddmmyy}_CSV.ZIP",
            date,
        ),
        true,
    );
    let live_api = Candidate::bse_api(
        apply_template(
            "https://api.bseindia.com/BseIndiaAPI/api/GetBhavcopydata/w?flag=1&segment=equity&date={date_key}",
            date,
        ),
        "https://www.bseindia.com/download/BhavCopy/Equity/",
        "dsedcudiff",
    );
    let legacy_api = Candidate::direct(
        apply_template(
            "https://api.bseindia.com/BseIndiaAPI/api/EquityBhavcopy/ws/getEquityBhavcopy?date={ddmmyyyy}",
            date,
        ),
        false,
    );
    let legacy_direct = Candidate::direct(
        apply_template(
            "https://www.bseindia.com/download/BhavCopy/Equity_Bhavcopy_{ddmmyyyy}.csv",
            date,
        ),
        false,
    );

    if date >= udiff_start {
        candidates.extend([
            modern_direct,
            legacy_archive,
            live_api,
            legacy_api,
            legacy_direct,
        ]);
    } else {
        candidates.extend([
            legacy_archive,
            modern_direct,
            live_api,
            legacy_api,
            legacy_direct,
        ]);
    }

    candidates
}

pub fn generate_bse_index_candidates(
    date: NaiveDate,
    url_override: Option<&String>,
) -> Vec<Candidate> {
    let mut candidates = Vec::new();

    if let Some(candidate) = url_override.and_then(|template| override_candidate(template, date)) {
        candidates.push(candidate);
    }

    candidates.extend(vec![
        Candidate::direct(
            apply_template(
                "https://www.bseindia.com/bsedata/Index_Bhavcopy/IndexSummary_{ddmmyyyy}.csv",
                date,
            ),
            false,
        ),
        Candidate::bse_index_archive(build_bse_index_archive_url(date)),
        Candidate::bse_api(
            apply_template(
                "https://api.bseindia.com/BseIndiaAPI/api/GetBhavcopydata/w?flag=1&segment=IndexSum&date={date_key}",
                date,
            ),
            "https://www.bseindia.com/bsedata/Index_Bhavcopy/",
            "dsIndexSum",
        ),
        Candidate::direct(
            apply_template(
                "https://www.bseindia.com/download/BhavCopy/Index_Bhavcopy_{ddmmyyyy}.csv",
                date,
            ),
            false,
        ),
    ]);

    candidates
}

fn form_urlencode(value: &str) -> String {
    let mut encoded = String::with_capacity(value.len());
    for byte in value.bytes() {
        match byte {
            b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'*' => {
                encoded.push(byte as char);
            }
            b' ' => encoded.push('+'),
            other => {
                encoded.push_str(&format!("%{other:02X}"));
            }
        }
    }
    encoded
}

pub fn build_nse_index_history_url(history_task: &NseIndexHistoryTask) -> Result<String, String> {
    let from_date = parse_trade_date(&history_task.from_date)?
        .format("%d-%m-%Y")
        .to_string();
    let to_date = parse_trade_date(&history_task.to_date)?
        .format("%d-%m-%Y")
        .to_string();
    Ok(format!(
        "{NSE_INDEX_HISTORY_API_URL}?indexType={}&from={}&to={}&csv=true",
        form_urlencode(&history_task.index_type),
        form_urlencode(&from_date),
        form_urlencode(&to_date),
    ))
}
