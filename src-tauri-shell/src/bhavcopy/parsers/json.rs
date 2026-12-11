#[cfg(not(feature = "plugin-india-bhavcopy"))]
use crate::bhavcopy::types::AppResult;

#[cfg(feature = "plugin-india-bhavcopy")]
pub use eod_plugin_india_bhavcopy::json_archive::{
    json_scalar_to_string, normalize_bse_index_archive_json, BSE_INDEX_VOLUME_CRORE_UNITS,
};

#[cfg(not(feature = "plugin-india-bhavcopy"))]
pub const BSE_INDEX_VOLUME_CRORE_UNITS: f64 = 10_000_000.0;

#[cfg(not(feature = "plugin-india-bhavcopy"))]
pub fn normalize_bse_index_archive_json(
    _buffer: &[u8],
    _trade_date: &str,
) -> AppResult<Option<String>> {
    Err("India Bhavcopy plugin is disabled in this build.".to_string())
}

#[cfg(not(feature = "plugin-india-bhavcopy"))]
pub fn json_scalar_to_string(value: Option<&serde_json::Value>) -> String {
    match value {
        Some(serde_json::Value::String(value)) => value.trim().to_string(),
        Some(serde_json::Value::Number(value)) => value.to_string(),
        Some(serde_json::Value::Bool(value)) => value.to_string(),
        _ => String::new(),
    }
}
