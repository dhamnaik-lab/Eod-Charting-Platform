use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};

pub const ER4_REVIEW_SCHEMA_VERSION: u32 = 1;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Er4SourceRegistryEntry {
    pub source_key: &'static str,
    pub exchange: &'static str,
    pub source_id: Option<&'static str>,
    pub source_role: Option<&'static str>,
    pub config_field: &'static str,
    pub candidate_promotion_eligible: bool,
}

pub const ER4_SOURCE_REGISTRY: [Er4SourceRegistryEntry; 9] = [
    Er4SourceRegistryEntry {
        source_key: "NSE_SECURITIES_AVAILABLE_PAGE",
        exchange: "NSE",
        source_id: None,
        source_role: None,
        config_field: "nseSecuritiesAvailablePageUrl",
        candidate_promotion_eligible: false,
    },
    Er4SourceRegistryEntry {
        source_key: "NSE_CURRENT_EQUITY_MASTER",
        exchange: "NSE",
        source_id: Some("NSE_CURRENT_EQUITY_MASTER"),
        source_role: Some("CURRENT_IDENTITY_MASTER"),
        config_field: "nseEquityMasterUrl",
        candidate_promotion_eligible: true,
    },
    Er4SourceRegistryEntry {
        source_key: "NSE_CURRENT_SME_MASTER",
        exchange: "NSE",
        source_id: Some("NSE_CURRENT_SME_MASTER"),
        source_role: Some("CURRENT_IDENTITY_MASTER_SME"),
        config_field: "nseSmeMasterUrl",
        candidate_promotion_eligible: true,
    },
    Er4SourceRegistryEntry {
        source_key: "NSE_SYMBOL_CHANGE_HISTORY",
        exchange: "NSE",
        source_id: Some("NSE_SYMBOL_CHANGE_HISTORY"),
        source_role: Some("HISTORICAL_SYMBOL_CONTINUITY"),
        config_field: "nseSymbolChangeUrl",
        candidate_promotion_eligible: true,
    },
    Er4SourceRegistryEntry {
        source_key: "NSE_COMPANY_NAME_CHANGE_HISTORY",
        exchange: "NSE",
        source_id: Some("NSE_COMPANY_NAME_CHANGE_HISTORY"),
        source_role: Some("HISTORICAL_NAME_CONTINUITY"),
        config_field: "nseCompanyNameChangeUrl",
        candidate_promotion_eligible: true,
    },
    Er4SourceRegistryEntry {
        source_key: "NSE_DELISTED_PAGE",
        exchange: "NSE",
        source_id: None,
        source_role: None,
        config_field: "nseDelistedPageUrl",
        candidate_promotion_eligible: false,
    },
    Er4SourceRegistryEntry {
        source_key: "NSE_DELISTED_COMPANIES_WORKBOOK",
        exchange: "NSE",
        source_id: Some("NSE_DELISTED_COMPANIES_WORKBOOK"),
        source_role: Some("DELISTED_LIFECYCLE_EVIDENCE"),
        config_field: "nseDelistedWorkbookUrl",
        candidate_promotion_eligible: true,
    },
    Er4SourceRegistryEntry {
        source_key: "BSE_LIST_SCRIPS_URL_PREFIX",
        exchange: "BSE",
        source_id: None,
        source_role: None,
        config_field: "bseListScripsUrlPrefix",
        candidate_promotion_eligible: false,
    },
    Er4SourceRegistryEntry {
        source_key: "BSE_LIST_SCRIPS_REFERER",
        exchange: "BSE",
        source_id: None,
        source_role: None,
        config_field: "bseListScripsReferer",
        candidate_promotion_eligible: false,
    },
];

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Er4CurrentSourceAuthority {
    pub source_key: String,
    pub exchange: String,
    pub source_id: Option<String>,
    pub source_role: Option<String>,
    pub config_field: String,
    pub candidate_promotion_eligible: bool,
    pub current_version_id: i64,
    pub revision: i64,
    pub current_url: String,
}

#[allow(dead_code)]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Er4ConfigurationAuthority {
    pub schema_version: u32,
    pub configuration_fingerprint: String,
    pub sources: Vec<Er4CurrentSourceAuthority>,
}

pub struct Er4ValidationProjection<'a> {
    pub source_key: &'a str,
    pub source_id: &'a str,
    pub source_role: &'a str,
    pub current_url: &'a str,
    pub candidate_url: &'a str,
    pub candidate_final_url: Option<&'a str>,
    pub candidate_content_sha256: Option<&'a str>,
    pub classification: &'a str,
    pub discovery_reason: &'a str,
    pub http_status: Option<u16>,
    pub content_type: Option<&'a str>,
    pub response_bytes: Option<u64>,
    pub parser_status: &'a str,
    pub schema_status: &'a str,
    pub population_status: &'a str,
    pub population_count: Option<u32>,
    pub freshness_status: &'a str,
    pub validation_reason: &'a str,
}

#[derive(Clone, Copy)]
pub struct Er4ReviewFingerprintInput<'a> {
    pub source_key: &'a str,
    pub source_id: &'a str,
    pub source_role: &'a str,
    pub base_version_id: i64,
    pub base_revision: i64,
    pub current_url: &'a str,
    pub candidate_url: &'a str,
    pub candidate_final_url: Option<&'a str>,
    pub candidate_content_sha256: Option<&'a str>,
    pub classification: &'a str,
    pub validation_report_sha256: &'a str,
}

pub fn sha256_upper_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    format!("{:X}", hasher.finalize())
}

pub fn serialize_compact_array(values: Vec<Value>) -> Result<Vec<u8>, String> {
    serde_json::to_vec(&Value::Array(values))
        .map_err(|error| format!("ER4_CANONICAL_SERIALIZATION_FAILED: {error}"))
}

pub fn compute_er4_configuration_fingerprint(
    sources: &[Er4CurrentSourceAuthority],
) -> Result<String, String> {
    if sources.len() != ER4_SOURCE_REGISTRY.len() {
        return Err("ER4_CONFIGURATION_AUTHORITY_INVALID".to_string());
    }

    let mut by_key: BTreeMap<&str, &Er4CurrentSourceAuthority> = BTreeMap::new();
    for source in sources {
        if !ER4_SOURCE_REGISTRY
            .iter()
            .any(|entry| entry.source_key == source.source_key.as_str())
        {
            return Err("ER4_CONFIGURATION_AUTHORITY_INVALID".to_string());
        }
        if by_key.insert(source.source_key.as_str(), source).is_some() {
            return Err("ER4_CONFIGURATION_AUTHORITY_INVALID".to_string());
        }
    }

    let actual_keys = by_key.keys().copied().collect::<BTreeSet<_>>();
    let expected_keys = ER4_SOURCE_REGISTRY
        .iter()
        .map(|entry| entry.source_key)
        .collect::<BTreeSet<_>>();
    if actual_keys != expected_keys {
        return Err("ER4_CONFIGURATION_AUTHORITY_INVALID".to_string());
    }

    let mut ordered_rows = Vec::with_capacity(ER4_SOURCE_REGISTRY.len());
    for entry in ER4_SOURCE_REGISTRY {
        let source = by_key
            .get(entry.source_key)
            .copied()
            .ok_or_else(|| "ER4_CONFIGURATION_AUTHORITY_INVALID".to_string())?;
        ordered_rows.push(json!([
            source.source_key,
            source.current_version_id,
            source.revision,
            source.current_url
        ]));
    }

    let bytes = serialize_compact_array(vec![json!("ER4_CONFIG_V1"), Value::Array(ordered_rows)])?;
    Ok(sha256_upper_hex(&bytes))
}

pub fn er4_validation_report_value(input: &Er4ValidationProjection<'_>) -> Value {
    Value::Array(vec![
        json!("ER4_VALIDATION_V1"),
        json!(input.source_key),
        json!(input.source_id),
        json!(input.source_role),
        json!(input.current_url),
        json!(input.candidate_url),
        json!(input.candidate_final_url),
        json!(input.candidate_content_sha256),
        json!(input.classification),
        json!(input.discovery_reason),
        json!(input.http_status),
        json!(input.content_type),
        json!(input.response_bytes),
        json!(input.parser_status),
        json!(input.schema_status),
        json!(input.population_status),
        json!(input.population_count),
        json!(input.freshness_status),
        json!(input.validation_reason),
    ])
}

pub fn compute_er4_validation_report_sha256(
    input: &Er4ValidationProjection<'_>,
) -> Result<String, String> {
    let bytes = serde_json::to_vec(&er4_validation_report_value(input))
        .map_err(|error| format!("ER4_CANONICAL_SERIALIZATION_FAILED: {error}"))?;
    Ok(sha256_upper_hex(&bytes))
}

pub fn compute_er4_review_fingerprint(
    input: &Er4ReviewFingerprintInput<'_>,
) -> Result<String, String> {
    let bytes = serialize_compact_array(vec![
        json!("ER4_REVIEW_V1"),
        json!(input.source_key),
        json!(input.source_id),
        json!(input.source_role),
        json!(input.base_version_id),
        json!(input.base_revision),
        json!(input.current_url),
        json!(input.candidate_url),
        json!(input.candidate_final_url),
        json!(input.candidate_content_sha256),
        json!(input.classification),
        json!(input.validation_report_sha256),
    ])?;
    Ok(sha256_upper_hex(&bytes))
}

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OfficialSourceCandidateReviewPlan {
    pub schema_version: u32,
    pub source_key: String,
    pub exchange: String,
    pub source_id: String,
    pub source_role: String,
    pub base_version_id: i64,
    pub base_revision: i64,
    pub current_url: String,
    pub candidate_url: String,
    pub candidate_final_url: Option<String>,
    pub candidate_content_sha256: Option<String>,
    pub classification: String,
    pub discovery_reason: String,
    pub http_status: Option<u16>,
    pub content_type: Option<String>,
    pub response_bytes: Option<u64>,
    pub parser_status: String,
    pub schema_status: String,
    pub population_status: String,
    pub population_count: Option<u32>,
    pub freshness_status: String,
    pub validation_reason: String,
    pub validation_report_sha256: String,
    pub review_fingerprint: String,
    pub promotable: bool,
}
