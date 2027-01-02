//! The readers of the official files, under the names that the app knows.
#[cfg(test)]
pub use eod_feed_kit::bars::find_duplicate_symbol_date_rows;
pub use eod_feed_kit::bars::{
    BarBatchFile as ParsedBhavcopyFile, BarBatchRow as ParsedBhavcopyRow,
};
pub use eod_plugin_india_bhavcopy::csv_helpers::{
    build_csv_header_index, get_csv_value, is_missing_index_value, map_index_symbol,
    normalize_csv_header, normalize_index_key, normalize_trade_date_value, parse_decimal,
    validate_index_ohlc,
};
pub use eod_plugin_india_bhavcopy::daily_csv::{
    parse_bhavcopy_csv, parse_download_csv, IndexRejectedRow,
};
pub use eod_plugin_india_bhavcopy::json_archive::{
    json_scalar_to_string, normalize_bse_index_archive_json, BSE_INDEX_VOLUME_CRORE_UNITS,
};
pub use eod_plugin_india_bhavcopy::zip_extract::{
    extract_first_csv_from_zip, MAX_BHAVCOPY_ZIP_ENTRY_BYTES,
};
