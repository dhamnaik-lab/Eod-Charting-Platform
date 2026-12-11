use reqwest::redirect::Policy;
use rusqlite::Connection;

use super::settings::read_setting_value;

#[allow(unused_imports)]
pub use eod_plugin_india_ca::official_source_urls::{
    validate_bse_official_source_url, validate_nse_official_source_url, OfficialSourceUrls,
    DEFAULT_BSE_LIST_SCRIPS_REFERER, DEFAULT_BSE_LIST_SCRIPS_URL_PREFIX,
    DEFAULT_NSE_COMPANY_NAME_CHANGE_URL, DEFAULT_NSE_DELISTED_PAGE_URL,
    DEFAULT_NSE_DELISTED_WORKBOOK_URL, DEFAULT_NSE_EQUITY_MASTER_URL,
    DEFAULT_NSE_SECURITIES_AVAILABLE_PAGE_URL, DEFAULT_NSE_SME_MASTER_URL,
    DEFAULT_NSE_SYMBOL_CHANGE_URL, OFFICIAL_SOURCE_URLS_SETTING_KEY,
};

pub fn nse_official_redirect_policy() -> Policy {
    official_source_redirect_policy(validate_nse_official_source_url)
}

pub fn bse_official_redirect_policy() -> Policy {
    official_source_redirect_policy(validate_bse_official_source_url)
}

fn official_source_redirect_policy(validator: fn(&str) -> Result<(), String>) -> Policy {
    Policy::custom(move |attempt| {
        if attempt.previous().len() > 10 {
            return attempt.error(
                "OFFICIAL_SOURCE_PROVENANCE_REJECTED: official-source redirect chain exceeded 10 hops.",
            );
        }

        match validator(attempt.url().as_str()) {
            Ok(()) => attempt.follow(),
            Err(error) => attempt.error(std::io::Error::new(
                std::io::ErrorKind::PermissionDenied,
                error,
            )),
        }
    })
}

pub(crate) fn load_legacy_official_source_urls(
    connection: Option<&Connection>,
) -> OfficialSourceUrls {
    let mut urls = OfficialSourceUrls::defaults();
    let Some(connection) = connection else {
        return urls;
    };
    let Ok(Some(raw)) = read_setting_value(connection, OFFICIAL_SOURCE_URLS_SETTING_KEY) else {
        return urls;
    };
    let _ = urls.apply_overrides_json(&raw);
    urls
}

pub fn load_official_source_urls(
    connection: Option<&Connection>,
) -> Result<OfficialSourceUrls, String> {
    let Some(connection) = connection else {
        return Ok(OfficialSourceUrls::defaults());
    };

    if let Some(urls) =
        super::official_source_version_history::try_load_official_source_urls_from_ledger(
            connection,
        )?
    {
        return Ok(urls);
    }

    Ok(load_legacy_official_source_urls(Some(connection)))
}

#[cfg(test)]
mod runtime_provenance_tests {
    use super::*;

    #[test]
    fn official_source_runtime_provenance_accepts_frozen_nse_hosts() {
        for url in [
            "https://nseindia.com/source.csv",
            "https://www.nseindia.com/source.csv",
            "https://nsearchives.nseindia.com/source.csv",
            "https://archives.nseindia.com/source.csv",
        ] {
            assert!(
                validate_nse_official_source_url(url).is_ok(),
                "frozen NSE official host should be accepted: {url}"
            );
        }
    }

    #[test]
    fn official_source_runtime_provenance_rejects_non_https_and_nse_lookalikes() {
        for url in [
            "http://www.nseindia.com/source.csv",
            "https://nseindia.com.evil.example/source.csv",
            "https://sub.nseindia.com/source.csv",
            "https://evil.example/source.csv",
            "not-a-url",
        ] {
            let error = validate_nse_official_source_url(url)
                .expect_err("non-official NSE runtime source must fail closed");
            assert!(
                error.contains("OFFICIAL_SOURCE_PROVENANCE_REJECTED"),
                "NSE rejection must be explicit: {error}"
            );
        }
    }

    #[test]
    fn official_source_runtime_provenance_accepts_frozen_bse_hosts() {
        for url in [
            "https://bseindia.com/source.csv",
            "https://www.bseindia.com/source.csv",
            "https://api.bseindia.com/source.csv",
        ] {
            assert!(
                validate_bse_official_source_url(url).is_ok(),
                "frozen BSE official host should be accepted: {url}"
            );
        }
    }

    #[test]
    fn official_source_runtime_provenance_rejects_non_https_and_bse_lookalikes() {
        for url in [
            "http://www.bseindia.com/source.csv",
            "https://bseindia.com.evil.example/source.csv",
            "https://sub.bseindia.com/source.csv",
            "https://evil.example/source.csv",
            "not-a-url",
        ] {
            let error = validate_bse_official_source_url(url)
                .expect_err("non-official BSE runtime source must fail closed");
            assert!(
                error.contains("OFFICIAL_SOURCE_PROVENANCE_REJECTED"),
                "BSE rejection must be explicit: {error}"
            );
        }
    }

    #[test]
    fn official_source_runtime_provenance_does_not_rewrite_saved_override() {
        let mut urls = OfficialSourceUrls::defaults();
        let configured = "https://example.invalid/custom.csv".to_string();
        let raw = serde_json::json!({ "nseEquityMasterUrl": configured }).to_string();

        urls.apply_overrides_json(&raw)
            .expect("override payload should deserialize");

        assert_eq!(
            urls.nse_equity_master_url, configured,
            "F5 runtime enforcement must not redesign or rewrite saved override settings"
        );
    }
}

#[cfg(test)]
mod f2_official_namechange_acquisition_tests {
    use super::*;

    #[test]
    fn f2_official_namechange_default_url_is_frozen() {
        assert_eq!(
            DEFAULT_NSE_COMPANY_NAME_CHANGE_URL,
            "https://nsearchives.nseindia.com/content/equities/namechange.csv"
        );

        let urls = OfficialSourceUrls::defaults();
        assert_eq!(
            urls.nse_company_name_change_url,
            DEFAULT_NSE_COMPANY_NAME_CHANGE_URL
        );
    }

    #[test]
    fn f2_official_namechange_override_is_supported_without_rewriting() {
        let mut urls = OfficialSourceUrls::defaults();
        let configured =
            "https://nsearchives.nseindia.com/content/equities/namechange-custom.csv".to_string();
        let raw = serde_json::json!({
            "nseCompanyNameChangeUrl": configured.clone()
        })
        .to_string();

        urls.apply_overrides_json(&raw)
            .expect("F2 namechange override should deserialize");

        assert_eq!(urls.nse_company_name_change_url, configured);
    }
}
