#[cfg(not(feature = "plugin-india-bhavcopy"))]
use crate::bhavcopy::types::AppResult;

#[cfg(feature = "plugin-india-bhavcopy")]
pub use eod_plugin_india_bhavcopy::zip_extract::{
    extract_first_csv_from_zip, MAX_BHAVCOPY_ZIP_ENTRY_BYTES,
};

#[cfg(not(feature = "plugin-india-bhavcopy"))]
pub const MAX_BHAVCOPY_ZIP_ENTRY_BYTES: u64 = 128 * 1024 * 1024;

#[cfg(not(feature = "plugin-india-bhavcopy"))]
pub fn extract_first_csv_from_zip(_buffer: &[u8]) -> AppResult<Option<Vec<u8>>> {
    Err("India Bhavcopy plugin is disabled in this build.".to_string())
}
