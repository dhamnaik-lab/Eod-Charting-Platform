//! Pure India exchange calendar, index-symbol normalization, and official watchlist URL helpers.

use crate::calendar_pure::special_trading_day_name;
pub use crate::csv_helpers::map_index_symbol;
use crate::manifest::SUPPORTED_EXCHANGES;
use chrono::{Datelike, NaiveDate, Weekday};
use eod_plugin_sdk::v1::{
    ExchangeCalendarProvider, PluginError, PluginResult, ReadOnlyDb, TradingDayStatus,
};
use serde::{Deserialize, Serialize};

/// Validated official Indian index/exchange watchlist source URL and required Referer header.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ValidatedOfficialWatchlistUrl {
    pub url: String,
    pub host: String,
    pub referer: &'static str,
}

/// Pure weekend/weekday and special-session calendar provider for Indian exchanges.
///
/// Database-backed exchange holiday snapshots migrate in Phase 2-B.
#[derive(Clone, Copy, Debug, Default)]
pub struct IndiaExchangeCalendarProvider;

impl ExchangeCalendarProvider for IndiaExchangeCalendarProvider {
    fn supported_exchanges(&self) -> &[&str] {
        SUPPORTED_EXCHANGES
    }

    fn classify_date(&self, exchange: &str, trade_date: &str) -> PluginResult<TradingDayStatus> {
        let normalized_exchange = exchange.trim().to_ascii_uppercase();
        if !SUPPORTED_EXCHANGES
            .iter()
            .any(|candidate| candidate.eq_ignore_ascii_case(&normalized_exchange))
        {
            return Err(PluginError::invalid_input(format!(
                "Exchange '{}' is not supported by india-bhavcopy.",
                exchange.trim()
            )));
        }

        let trimmed_date = trade_date.trim();
        let date = NaiveDate::parse_from_str(trimmed_date, "%Y-%m-%d").map_err(|_| {
            PluginError::invalid_input(format!(
                "Invalid trade_date '{trimmed_date}' (expected YYYY-MM-DD)."
            ))
        })?;

        if special_trading_day_name(&normalized_exchange, trimmed_date).is_some() {
            return Ok(TradingDayStatus::TradingDay);
        }

        match date.weekday() {
            Weekday::Sat | Weekday::Sun => Ok(TradingDayStatus::Weekend),
            _ => Ok(TradingDayStatus::TradingDay),
        }
    }

    fn recent_session_cutoff(
        &self,
        db: &dyn ReadOnlyDb,
        exchange: &str,
        latest: &str,
        sessions: u32,
    ) -> PluginResult<Option<String>> {
        let normalized = exchange.trim().to_ascii_uppercase();
        if !SUPPORTED_EXCHANGES
            .iter()
            .any(|candidate| candidate.eq_ignore_ascii_case(&normalized))
        {
            return Ok(None);
        }
        db.lookup_exchange_session_date(
            "bhavcopy_coverage_v1",
            &normalized,
            latest,
            sessions.saturating_sub(1),
        )
    }
}

/// Official Indian watchlist constituent feeds are scoped to NSE and BSE cash equities.
pub const OFFICIAL_WATCHLIST_EXCHANGES: &[&str] = &["NSE", "BSE"];

pub fn is_supported_official_watchlist_exchange(exchange: &str) -> bool {
    OFFICIAL_WATCHLIST_EXCHANGES.contains(&exchange)
}

/// Validate that an official Indian watchlist URL uses HTTPS and an allowlisted exchange host.
///
/// Preserves the exact error message prefixes expected by `fetch_official_watchlist_source`.
pub fn validate_official_watchlist_url(
    raw_url: &str,
) -> Result<ValidatedOfficialWatchlistUrl, String> {
    let trimmed = raw_url.trim();
    if trimmed.is_empty() || trimmed.chars().any(char::is_whitespace) {
        return Err(format!(
            "Unsupported official watchlist source host: {raw_url}"
        ));
    }

    let Some((scheme, remainder)) = trimmed.split_once("://") else {
        return Err(format!(
            "Official watchlist source must use HTTPS: {raw_url}"
        ));
    };
    if !scheme.eq_ignore_ascii_case("https") {
        return Err(format!(
            "Official watchlist source must use HTTPS: {raw_url}"
        ));
    }

    let authority = remainder.split(['/', '?', '#']).next().unwrap_or_default();
    if authority.is_empty() || authority.contains('@') {
        return Err(format!(
            "Unsupported official watchlist source host: {raw_url}"
        ));
    }

    let host_part = match authority.split_once(':') {
        Some((host, port)) => {
            if port != "443" {
                return Err(format!(
                    "Unsupported official watchlist source host: {raw_url}"
                ));
            }
            host
        }
        None => authority,
    };

    let hostname = host_part.trim_end_matches('.').to_ascii_lowercase();
    let referer = match hostname.as_str() {
        "www.niftyindices.com" | "niftyindices.com" => "https://www.niftyindices.com/",
        "www.bseindia.com" | "bseindia.com" => "https://www.bseindia.com/",
        "www.bseindices.com" | "bseindices.com" => "https://www.bseindices.com/",
        _ => {
            return Err(format!(
                "Unsupported official watchlist source host: {raw_url}"
            ))
        }
    };

    Ok(ValidatedOfficialWatchlistUrl {
        url: trimmed.to_string(),
        host: hostname,
        referer,
    })
}
