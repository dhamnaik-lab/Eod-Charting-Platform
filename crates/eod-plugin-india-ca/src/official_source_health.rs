use serde::Serialize;

const PASS: &str = "PASS";
const FAIL: &str = "FAIL";
const NOT_EVALUATED: &str = "NOT_EVALUATED";

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OfficialSourceHealthReport {
    pub assessed_at_utc: String,
    pub results: Vec<OfficialSourceHealthResult>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OfficialSourceHealthResult {
    pub source_id: String,
    pub exchange: String,
    pub role: String,
    pub request_url: String,
    pub final_url: Option<String>,
    pub provenance_status: String,
    pub transport_status: String,
    pub http_status: Option<u16>,
    pub content_bytes: Option<u64>,
    pub content_sha256: Option<String>,
    pub format_status: String,
    pub population_status: String,
    pub population_count: Option<u32>,
    pub freshness_status: String,
    pub drift_class: Option<String>,
    pub reason: String,
    pub diagnostic: Option<String>,
}

pub fn er1_health_result_is_healthy(result: &OfficialSourceHealthResult) -> bool {
    result.provenance_status == PASS
        && result.transport_status == PASS
        && result.format_status == PASS
        && result.population_status != FAIL
        && result.population_status != NOT_EVALUATED
        && result.freshness_status != FAIL
        && result.freshness_status != NOT_EVALUATED
}
