//! Frozen official NSE/BSE source URL defaults, override deserialization, and pure
//! host-boundary provenance validation (std-only, zero HTTP/URL crate dependencies).

use serde::{Deserialize, Serialize};

pub const OFFICIAL_SOURCE_URLS_SETTING_KEY: &str = "officialSourceUrls.v1";

pub const DEFAULT_NSE_SECURITIES_AVAILABLE_PAGE_URL: &str =
    "https://www.nseindia.com/static/market-data/securities-available-for-trading";
pub const DEFAULT_NSE_EQUITY_MASTER_URL: &str =
    "https://nsearchives.nseindia.com/content/equities/EQUITY_L.csv";
pub const DEFAULT_NSE_SME_MASTER_URL: &str =
    "https://nsearchives.nseindia.com/emerge/corporates/content/SME_EQUITY_L.csv";
pub const DEFAULT_NSE_SYMBOL_CHANGE_URL: &str =
    "https://nsearchives.nseindia.com/content/equities/symbolchange.csv";
pub const DEFAULT_NSE_COMPANY_NAME_CHANGE_URL: &str =
    "https://nsearchives.nseindia.com/content/equities/namechange.csv";
pub const DEFAULT_NSE_DELISTED_PAGE_URL: &str =
    "https://www.nseindia.com/static/list/list-of-companies-proposed-to-be-delisted";
pub const DEFAULT_NSE_DELISTED_WORKBOOK_URL: &str =
    "https://nsearchives.nseindia.com/web/sites/default/files/inline-files/List%20of%20delisted%20Companies.xlsx";
pub const DEFAULT_BSE_LIST_SCRIPS_URL_PREFIX: &str =
    "https://api.bseindia.com/BseIndiaAPI/api/LitsOfScripCSVDownload/w?Group=&Scripcode=&segment=Equity&status=";
pub const DEFAULT_BSE_LIST_SCRIPS_REFERER: &str =
    "https://www.bseindia.com/corporates/List_Scrips.html";

pub const NSE_OFFICIAL_SOURCE_HOSTS: &[&str] = &[
    "nseindia.com",
    "www.nseindia.com",
    "nsearchives.nseindia.com",
    "archives.nseindia.com",
];
pub const BSE_OFFICIAL_SOURCE_HOSTS: &[&str] =
    &["bseindia.com", "www.bseindia.com", "api.bseindia.com"];
pub const OFFICIAL_SOURCE_PROVENANCE_REJECTED: &str = "OFFICIAL_SOURCE_PROVENANCE_REJECTED";

pub fn validate_nse_official_source_url(value: &str) -> Result<(), String> {
    validate_official_source_url("NSE", value, NSE_OFFICIAL_SOURCE_HOSTS)
}

pub fn validate_bse_official_source_url(value: &str) -> Result<(), String> {
    validate_official_source_url("BSE", value, BSE_OFFICIAL_SOURCE_HOSTS)
}

fn validate_official_source_url(
    exchange: &str,
    value: &str,
    allowed_hosts: &[&str],
) -> Result<(), String> {
    if value.is_empty() || value.bytes().any(|b| b.is_ascii_control()) {
        return Err(format!(
            "{OFFICIAL_SOURCE_PROVENANCE_REJECTED}: {exchange} official source URL is invalid."
        ));
    }

    let Some((scheme, rest)) = value.split_once("://") else {
        return Err(format!(
            "{OFFICIAL_SOURCE_PROVENANCE_REJECTED}: {exchange} official source URL is invalid: missing scheme."
        ));
    };

    if !scheme.eq_ignore_ascii_case("https") {
        return Err(format!(
            "{OFFICIAL_SOURCE_PROVENANCE_REJECTED}: {exchange} official source URL must use HTTPS."
        ));
    }

    let authority_end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let authority = &rest[..authority_end];

    if authority.is_empty() {
        return Err(format!(
            "{OFFICIAL_SOURCE_PROVENANCE_REJECTED}: {exchange} official source URL has no host."
        ));
    }

    if authority.contains('@') {
        return Err(format!(
            "{OFFICIAL_SOURCE_PROVENANCE_REJECTED}: {exchange} official source URL must not contain userinfo."
        ));
    }

    let has_invalid_authority_char = authority
        .bytes()
        .any(|b| b == b'\\' || b.is_ascii_whitespace());
    if has_invalid_authority_char {
        return Err(format!(
            "{OFFICIAL_SOURCE_PROVENANCE_REJECTED}: {exchange} official source URL authority is invalid."
        ));
    }

    let host = if let Some((host_part, port_part)) = authority.split_once(':') {
        let valid_port = !port_part.is_empty()
            && port_part.bytes().all(|b| b.is_ascii_digit())
            && matches!(port_part.parse::<u16>(), Ok(1..=65535));
        if !valid_port {
            return Err(format!(
                "{OFFICIAL_SOURCE_PROVENANCE_REJECTED}: {exchange} official source URL has an invalid port."
            ));
        }
        host_part
    } else {
        authority
    };

    if host.is_empty() {
        return Err(format!(
            "{OFFICIAL_SOURCE_PROVENANCE_REJECTED}: {exchange} official source URL has no host."
        ));
    }

    if !allowed_hosts
        .iter()
        .any(|allowed| host.eq_ignore_ascii_case(allowed))
    {
        return Err(format!(
            "{OFFICIAL_SOURCE_PROVENANCE_REJECTED}: {exchange} host '{host}' is outside the approved official host boundary."
        ));
    }

    Ok(())
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OfficialSourceUrls {
    pub nse_securities_available_page_url: String,
    pub nse_equity_master_url: String,
    pub nse_sme_master_url: String,
    pub nse_symbol_change_url: String,
    pub nse_company_name_change_url: String,
    pub nse_delisted_page_url: String,
    pub nse_delisted_workbook_url: String,
    pub bse_list_scrips_url_prefix: String,
    pub bse_list_scrips_referer: String,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct OfficialSourceUrlOverrides {
    nse_securities_available_page_url: Option<String>,
    nse_equity_master_url: Option<String>,
    nse_sme_master_url: Option<String>,
    nse_symbol_change_url: Option<String>,
    nse_company_name_change_url: Option<String>,
    nse_delisted_page_url: Option<String>,
    nse_delisted_workbook_url: Option<String>,
    bse_list_scrips_url_prefix: Option<String>,
    bse_list_scrips_referer: Option<String>,
}

impl OfficialSourceUrls {
    pub fn defaults() -> Self {
        Self {
            nse_securities_available_page_url: DEFAULT_NSE_SECURITIES_AVAILABLE_PAGE_URL
                .to_string(),
            nse_equity_master_url: DEFAULT_NSE_EQUITY_MASTER_URL.to_string(),
            nse_sme_master_url: DEFAULT_NSE_SME_MASTER_URL.to_string(),
            nse_symbol_change_url: DEFAULT_NSE_SYMBOL_CHANGE_URL.to_string(),
            nse_company_name_change_url: DEFAULT_NSE_COMPANY_NAME_CHANGE_URL.to_string(),
            nse_delisted_page_url: DEFAULT_NSE_DELISTED_PAGE_URL.to_string(),
            nse_delisted_workbook_url: DEFAULT_NSE_DELISTED_WORKBOOK_URL.to_string(),
            bse_list_scrips_url_prefix: DEFAULT_BSE_LIST_SCRIPS_URL_PREFIX.to_string(),
            bse_list_scrips_referer: DEFAULT_BSE_LIST_SCRIPS_REFERER.to_string(),
        }
    }

    pub fn apply_overrides_json(&mut self, raw: &str) -> Result<(), serde_json::Error> {
        let overrides = serde_json::from_str::<OfficialSourceUrlOverrides>(raw)?;
        self.apply(overrides);
        Ok(())
    }

    fn apply(&mut self, overrides: OfficialSourceUrlOverrides) {
        apply_url(
            &mut self.nse_securities_available_page_url,
            overrides.nse_securities_available_page_url,
        );
        apply_url(
            &mut self.nse_equity_master_url,
            overrides.nse_equity_master_url,
        );
        apply_url(&mut self.nse_sme_master_url, overrides.nse_sme_master_url);
        apply_url(
            &mut self.nse_symbol_change_url,
            overrides.nse_symbol_change_url,
        );
        apply_url(
            &mut self.nse_company_name_change_url,
            overrides.nse_company_name_change_url,
        );
        apply_url(
            &mut self.nse_delisted_page_url,
            overrides.nse_delisted_page_url,
        );
        apply_url(
            &mut self.nse_delisted_workbook_url,
            overrides.nse_delisted_workbook_url,
        );
        apply_url(
            &mut self.bse_list_scrips_url_prefix,
            overrides.bse_list_scrips_url_prefix,
        );
        apply_url(
            &mut self.bse_list_scrips_referer,
            overrides.bse_list_scrips_referer,
        );
    }
}

fn apply_url(target: &mut String, override_value: Option<String>) {
    let Some(value) = override_value else {
        return;
    };
    let trimmed = value.trim();
    if !trimmed.is_empty() {
        *target = trimmed.to_string();
    }
}
