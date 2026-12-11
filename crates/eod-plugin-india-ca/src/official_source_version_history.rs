use crate::official_source_urls::OfficialSourceUrls;

pub const ER4_LEDGER_CORRUPT: &str = "ER4_LEDGER_CORRUPT";

pub fn url_for_config_field<'a>(
    urls: &'a OfficialSourceUrls,
    field: &str,
) -> Result<&'a str, String> {
    match field {
        "nseSecuritiesAvailablePageUrl" => Ok(&urls.nse_securities_available_page_url),
        "nseEquityMasterUrl" => Ok(&urls.nse_equity_master_url),
        "nseSmeMasterUrl" => Ok(&urls.nse_sme_master_url),
        "nseSymbolChangeUrl" => Ok(&urls.nse_symbol_change_url),
        "nseCompanyNameChangeUrl" => Ok(&urls.nse_company_name_change_url),
        "nseDelistedPageUrl" => Ok(&urls.nse_delisted_page_url),
        "nseDelistedWorkbookUrl" => Ok(&urls.nse_delisted_workbook_url),
        "bseListScripsUrlPrefix" => Ok(&urls.bse_list_scrips_url_prefix),
        "bseListScripsReferer" => Ok(&urls.bse_list_scrips_referer),
        _ => Err(format!(
            "{ER4_LEDGER_CORRUPT}: unknown config field '{field}'."
        )),
    }
}

pub fn set_url_for_config_field(
    urls: &mut OfficialSourceUrls,
    field: &str,
    value: String,
) -> Result<(), String> {
    match field {
        "nseSecuritiesAvailablePageUrl" => urls.nse_securities_available_page_url = value,
        "nseEquityMasterUrl" => urls.nse_equity_master_url = value,
        "nseSmeMasterUrl" => urls.nse_sme_master_url = value,
        "nseSymbolChangeUrl" => urls.nse_symbol_change_url = value,
        "nseCompanyNameChangeUrl" => urls.nse_company_name_change_url = value,
        "nseDelistedPageUrl" => urls.nse_delisted_page_url = value,
        "nseDelistedWorkbookUrl" => urls.nse_delisted_workbook_url = value,
        "bseListScripsUrlPrefix" => urls.bse_list_scrips_url_prefix = value,
        "bseListScripsReferer" => urls.bse_list_scrips_referer = value,
        _ => {
            return Err(format!(
                "{ER4_LEDGER_CORRUPT}: unknown config field '{field}'."
            ))
        }
    }
    Ok(())
}

pub fn normalize_manual_urls(mut urls: OfficialSourceUrls) -> OfficialSourceUrls {
    let defaults = OfficialSourceUrls::defaults();
    let normalize = |value: &mut String, fallback: &str| {
        let trimmed = value.trim();
        if trimmed.is_empty() {
            *value = fallback.to_string();
        } else if trimmed.len() != value.len() {
            *value = trimmed.to_string();
        }
    };
    normalize(
        &mut urls.nse_securities_available_page_url,
        &defaults.nse_securities_available_page_url,
    );
    normalize(
        &mut urls.nse_equity_master_url,
        &defaults.nse_equity_master_url,
    );
    normalize(&mut urls.nse_sme_master_url, &defaults.nse_sme_master_url);
    normalize(
        &mut urls.nse_symbol_change_url,
        &defaults.nse_symbol_change_url,
    );
    normalize(
        &mut urls.nse_company_name_change_url,
        &defaults.nse_company_name_change_url,
    );
    normalize(
        &mut urls.nse_delisted_page_url,
        &defaults.nse_delisted_page_url,
    );
    normalize(
        &mut urls.nse_delisted_workbook_url,
        &defaults.nse_delisted_workbook_url,
    );
    normalize(
        &mut urls.bse_list_scrips_url_prefix,
        &defaults.bse_list_scrips_url_prefix,
    );
    normalize(
        &mut urls.bse_list_scrips_referer,
        &defaults.bse_list_scrips_referer,
    );
    urls
}
