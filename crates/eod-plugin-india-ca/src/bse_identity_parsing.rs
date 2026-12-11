use csv::StringRecord;
use serde::Serialize;
use std::collections::HashMap;
use std::io::Read;

const BSE_SOURCE_CONTRACT_REJECTED: &str = "BSE_SOURCE_CONTRACT_REJECTED";

#[derive(Clone, Debug, Serialize)]
pub struct BseMasterRow {
    pub symbol: String,
    pub security_code: Option<String>,
    pub name: Option<String>,
    pub series: Option<String>,
    pub isin: Option<String>,
    pub lifecycle_status: String,
}

pub fn load_bse_master_rows_from_reader<R: Read>(
    reader: &mut csv::Reader<R>,
    source_label: &str,
    normalize_symbol: impl Fn(&str) -> Result<String, String>,
) -> Result<Vec<BseMasterRow>, String> {
    let headers = reader.headers().map_err(|error| error.to_string())?.clone();
    let header_map = build_header_map(&headers);
    validate_bse_source_contract_headers(&header_map, source_label)?;
    let mut rows_by_symbol = HashMap::<String, BseMasterRow>::new();

    for record in reader.records() {
        let record = record.map_err(|error| error.to_string())?;
        let status = pick_field(
            &header_map,
            &record,
            &["lifecyclestatus", "status", "listingstatus", "scripstatus"],
        );
        let lifecycle_status = classify_bse_lifecycle_status(status.as_deref());
        let symbol = normalize_symbol(
            &pick_field(
                &header_map,
                &record,
                &[
                    "securityid",
                    "scripid",
                    "securitysymbol",
                    "symbol",
                    "scripname",
                ],
            )
            .ok_or_else(|| format!("Missing BSE Security Id/Scrip Id in {source_label}"))?,
        )?;
        let row = BseMasterRow {
            symbol: symbol.clone(),
            security_code: pick_field(&header_map, &record, &["securitycode", "scripcode", "code"]),
            name: pick_field(
                &header_map,
                &record,
                &[
                    "securityname",
                    "issuername",
                    "nameofcompany",
                    "companyname",
                    "name",
                ],
            ),
            series: pick_field(
                &header_map,
                &record,
                &["group", "groupname", "groupcode", "series"],
            )
            .map(|value| value.to_ascii_uppercase()),
            isin: pick_field(&header_map, &record, &["isin", "isinno", "isinnumber"]),
            lifecycle_status,
        };
        let should_replace = rows_by_symbol
            .get(&symbol)
            .map(|existing| {
                lifecycle_rank(&row.lifecycle_status) < lifecycle_rank(&existing.lifecycle_status)
            })
            .unwrap_or(true);
        if should_replace {
            rows_by_symbol.insert(symbol, row);
        }
    }

    let mut rows = rows_by_symbol.into_values().collect::<Vec<_>>();
    rows.sort_by(|left, right| left.symbol.cmp(&right.symbol));
    Ok(rows)
}

fn validate_bse_source_contract_headers(
    header_map: &HashMap<String, usize>,
    source_label: &str,
) -> Result<(), String> {
    let required_groups: [(&str, &[&str]); 5] = [
        (
            "Security Id/Scrip Id",
            &[
                "securityid",
                "scripid",
                "securitysymbol",
                "symbol",
                "scripname",
            ],
        ),
        ("Security Code", &["securitycode", "scripcode", "code"]),
        (
            "Security Name",
            &[
                "securityname",
                "issuername",
                "nameofcompany",
                "companyname",
                "name",
            ],
        ),
        ("Group", &["group", "groupname", "groupcode", "series"]),
        ("ISIN", &["isin", "isinno", "isinnumber"]),
    ];

    for (semantic_field, aliases) in required_groups {
        let present = aliases
            .iter()
            .any(|alias| header_map.contains_key(&normalize_header(alias)));

        if !present {
            return Err(format!(
                "{BSE_SOURCE_CONTRACT_REJECTED}: BSE source '{source_label}' is missing required {semantic_field} header."
            ));
        }
    }

    Ok(())
}

fn build_header_map(headers: &StringRecord) -> HashMap<String, usize> {
    headers
        .iter()
        .enumerate()
        .map(|(index, value)| (normalize_header(value), index))
        .collect()
}

fn pick_field(
    header_map: &HashMap<String, usize>,
    record: &StringRecord,
    aliases: &[&str],
) -> Option<String> {
    aliases.iter().find_map(|alias| {
        let index = header_map.get(&normalize_header(alias))?;
        record
            .get(*index)
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string)
    })
}

fn normalize_header(value: &str) -> String {
    value
        .to_ascii_lowercase()
        .chars()
        .filter(|ch| ch.is_ascii_alphanumeric())
        .collect()
}

fn lifecycle_rank(status: &str) -> u8 {
    match status {
        "CURRENT" => 0,
        "DELISTED" => 1,
        "SUSPENDED" => 2,
        _ => 3,
    }
}

pub fn classify_bse_lifecycle_status(value: Option<&str>) -> String {
    let Some(value) = value else {
        return "CURRENT".to_string();
    };
    let normalized = value.trim().to_ascii_uppercase();
    if normalized == "DELISTED" || normalized == "DE-LISTED" {
        return "DELISTED".to_string();
    }
    if normalized == "SUSPENDED" {
        return "SUSPENDED".to_string();
    }
    if normalized.is_empty()
        || normalized == "A"
        || normalized == "ACTIVE"
        || normalized == "CURRENT"
        || normalized == "LISTED"
        || normalized == "EQUITY"
    {
        return "CURRENT".to_string();
    }
    "UNKNOWN_INACTIVE".to_string()
}
