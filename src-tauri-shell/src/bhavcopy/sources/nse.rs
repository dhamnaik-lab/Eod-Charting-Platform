#[cfg(not(feature = "plugin-india-bhavcopy"))]
use chrono::NaiveDate;
#[cfg(not(feature = "plugin-india-bhavcopy"))]
use reqwest::Url;

#[cfg(not(feature = "plugin-india-bhavcopy"))]
use super::{apply_template, override_candidate, EXCHANGE_UDIFF_START};
#[cfg(not(feature = "plugin-india-bhavcopy"))]
use crate::bhavcopy::calendar::parse_trade_date;
#[cfg(not(feature = "plugin-india-bhavcopy"))]
use crate::bhavcopy::transport::NSE_INDEX_HISTORY_API_URL;
#[cfg(not(feature = "plugin-india-bhavcopy"))]
use crate::bhavcopy::types::{AppResult, Candidate, NseIndexHistoryTask};

#[cfg(feature = "plugin-india-bhavcopy")]
pub use eod_plugin_india_bhavcopy::config::{
    build_nse_index_history_url, generate_nse_candidates, generate_nse_index_candidates,
};

#[cfg(not(feature = "plugin-india-bhavcopy"))]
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

#[cfg(not(feature = "plugin-india-bhavcopy"))]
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

#[cfg(not(feature = "plugin-india-bhavcopy"))]
pub fn build_nse_index_history_url(history_task: &NseIndexHistoryTask) -> AppResult<String> {
    let from_date = parse_trade_date(&history_task.from_date)?
        .format("%d-%m-%Y")
        .to_string();
    let to_date = parse_trade_date(&history_task.to_date)?
        .format("%d-%m-%Y")
        .to_string();
    let mut url = Url::parse(NSE_INDEX_HISTORY_API_URL).map_err(|error| error.to_string())?;
    url.query_pairs_mut()
        .append_pair("indexType", &history_task.index_type)
        .append_pair("from", &from_date)
        .append_pair("to", &to_date)
        .append_pair("csv", "true");
    Ok(url.to_string())
}
