use crate::official_source_discovery::NseDiscoveryContract;

pub fn validate_trigger_category(value: &str) -> Result<(), String> {
    match value {
        "PROVENANCE_FAILURE"
        | "TRANSPORT_FAILURE"
        | "HTTP_FAILURE"
        | "FORMAT_OR_SCHEMA_FAILURE"
        | "POPULATION_FAILURE"
        | "SEMANTIC_FAILURE" => Ok(()),
        _ => Err(format!(
            "ER3B_TRIGGER_NOT_ELIGIBLE: trigger category '{value}' cannot start recovery."
        )),
    }
}

fn is_xlsx_contract(contract: NseDiscoveryContract) -> bool {
    matches!(contract, NseDiscoveryContract::DelistedCompaniesWorkbook)
}

pub fn accept_header(contract: NseDiscoveryContract) -> &'static str {
    if is_xlsx_contract(contract) {
        return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/octet-stream,*/*";
    }
    "text/csv,application/csv,text/plain,application/octet-stream,*/*"
}

pub fn normalize_content_type(value: Option<&str>) -> Option<String> {
    value
        .map(|raw| {
            raw.split(';')
                .next()
                .unwrap_or_default()
                .trim()
                .to_ascii_lowercase()
        })
        .filter(|value| !value.is_empty())
}

pub fn content_type_compatible(contract: NseDiscoveryContract, content_type: &str) -> bool {
    if is_xlsx_contract(contract) {
        return matches!(
            content_type,
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                | "application/octet-stream"
        );
    }
    matches!(
        content_type,
        "text/csv" | "application/csv" | "text/plain" | "application/octet-stream"
    )
}
