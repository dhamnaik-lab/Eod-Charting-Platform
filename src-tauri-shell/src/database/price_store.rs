//! The price store, as the plugins with a daily feed see it.
use super::bar_batch_ingestion::open_database_connection;
use super::database_use::CanonicalAccess;
use super::AppResult;
use eod_feed_kit::host::PriceStore;
use rusqlite::Connection;
use std::path::Path;

pub(crate) struct CorePriceStore;

impl PriceStore for CorePriceStore {
    fn open_database(&self, database: &Path) -> AppResult<Connection> {
        open_database_connection(database)
    }

    fn database_key(&self, database: &Path) -> AppResult<String> {
        CanonicalAccess::sqlite_key_for_file(database)
    }
}
