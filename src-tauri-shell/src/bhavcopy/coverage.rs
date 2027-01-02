//! The coverage proof of the Bhavcopy plugin, with the price store of the app.
use super::parsers::ParsedBhavcopyFile;
use super::types::{AppResult, ImportedTradeDates};
use crate::database::price_store::CorePriceStore;
use eod_plugin_india_bhavcopy::coverage;
pub(super) use eod_plugin_india_bhavcopy::coverage::{
    check_receipts, digest, guard_missing_only, now_timestamp, retry_window_start, save_receipts,
    update_retries, Receipt, RetryPlan, SourceEvidence,
};
#[cfg(test)]
pub(super) use eod_plugin_india_bhavcopy::coverage::{RETRY_CAP, RETRY_COOLDOWN_SECS};
use rusqlite::Connection;
use std::collections::BTreeMap;
use std::path::Path;

pub(super) fn prepare_receipts(
    database: &Path,
    files: &[ParsedBhavcopyFile],
    source: &BTreeMap<(String, String), SourceEvidence>,
) -> AppResult<BTreeMap<(String, String), Receipt>> {
    coverage::prepare_receipts(&CorePriceStore, database, files, source)
}

pub(super) fn checkpoint_receipts(database: &Path, session: &str) -> AppResult<()> {
    coverage::checkpoint_receipts(&CorePriceStore, database, session)
}

pub(super) fn verified_dates(
    connection: &Connection,
    exchange: &str,
    from: &str,
    to: &str,
) -> AppResult<ImportedTradeDates> {
    coverage::verified_dates(&CorePriceStore, connection, exchange, from, to)
}

#[cfg(test)]
mod tests;
