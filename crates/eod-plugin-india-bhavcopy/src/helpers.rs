//! Pure India exchange calendar, index-symbol normalization, and official watchlist URL helpers.

use crate::manifest::SUPPORTED_EXCHANGES;
use chrono::{Datelike, NaiveDate, Weekday};
use eod_plugin_sdk::v1::{ExchangeCalendarProvider, PluginError, PluginResult, TradingDayStatus};
use serde::{Deserialize, Serialize};

/// Validated official Indian index/exchange watchlist source URL and required Referer header.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ValidatedOfficialWatchlistUrl {
    pub url: String,
    pub host: String,
    pub referer: &'static str,
}

/// Pure weekend/weekday calendar provider for Indian exchanges.
///
/// Database-backed exchange holiday snapshots and special trading sessions migrate
/// in subsequent Phase 2-A slices.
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

        let date = NaiveDate::parse_from_str(trade_date.trim(), "%Y-%m-%d").map_err(|_| {
            PluginError::invalid_input(format!(
                "Invalid trade_date '{}' (expected YYYY-MM-DD).",
                trade_date.trim()
            ))
        })?;

        match date.weekday() {
            Weekday::Sat | Weekday::Sun => Ok(TradingDayStatus::Weekend),
            _ => Ok(TradingDayStatus::TradingDay),
        }
    }
}

/// Normalize Indian index name aliases to canonical chart symbols.
pub fn map_index_symbol(raw_name: &str) -> String {
    let cleaned = raw_name
        .trim()
        .to_ascii_uppercase()
        .replace(['-', '_'], " ");
    let collapsed = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    match collapsed.as_str() {
        "NIFTY" | "NIFTY 50" | "NIFTY50" | "CNX NIFTY" | "S&P CNX NIFTY" | "NSE NIFTY" => {
            "NIFTY".to_string()
        }
        "NIFTY BANK" | "BANK NIFTY" | "CNX BANK" | "BANKNIFTY" => "BANKNIFTY".to_string(),
        "NIFTY FIN SERVICE" | "NIFTY FINANCIAL SERVICES" | "FINNIFTY" => "FINNIFTY".to_string(),
        "NIFTY MIDCAP SELECT" | "MIDCPNIFTY" => "MIDCPNIFTY".to_string(),
        "SENSEX" | "BSE SENSEX" | "S&P BSE SENSEX" => "SENSEX".to_string(),
        _ => collapsed,
    }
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
            if port.is_empty() || !port.chars().all(|ch| ch.is_ascii_digit()) {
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
