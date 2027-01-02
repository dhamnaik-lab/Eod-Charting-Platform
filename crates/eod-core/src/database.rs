//! The database of TickAnvil: its schema, its price files and its locks.
pub mod adjusted_eod;
pub mod adjustment_ledger_host;
pub mod binary_eod;
pub mod bootstrap;
pub mod broker_daily;
pub mod database_deletion;
pub mod database_folder;
pub mod database_use;
pub mod eod_binary_state;
pub mod eod_data;
pub mod eod_write_journal;
pub mod exchanges;
pub mod instrument_mutations;
pub mod intraday_bar_store;
pub mod intraday_daily_build;
pub mod intraday_format;
pub mod intraday_settings_store;
pub mod intraday_store;
pub mod intraday_time;
pub mod price_store_operation_lock;
pub mod quotes;
pub mod records;
pub mod rename_chain;
pub mod settings;
pub mod storage_mode;
pub mod storage_paths;
pub mod text_values;

pub use self::database_folder::open_read_only_connection_for_folder;
pub use self::records::*;
pub use self::storage_mode::{get_price_storage_mode, set_price_storage_mode, PriceStorageMode};
pub use self::text_values::*;
#[cfg(test)]
pub(crate) use self::{
    bootstrap::prepare_database_connection, eod_data::resolve_instrument_context,
};
pub use eod_plugin_sdk::v1::PriceRow;

use chrono::Utc;
use rusqlite::Connection;
use serde::Serialize;
use std::path::Path;

pub const DATABASE_FILE_NAME: &str = "market-data.sqlite3";
pub const DATABASE_MANIFEST_FILE: &str = "database.json";
const LEGACY_DATA_MIGRATIONS_SETTING_KEY: &str = "migration.legacy_data_v1";

pub type AppResult<T> = Result<T, String>;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DbStats {
    pub db_name: String,
    pub db_size_mb: f64,
    pub symbol_count: i64,
    pub bar_count: i64,
    pub date_from: Option<String>,
    pub date_to: Option<String>,
}

pub fn run_connection_transaction<T, F>(connection: &Connection, callback: F) -> AppResult<T>
where
    F: FnOnce(&Connection) -> AppResult<T>,
{
    connection
        .execute_batch("BEGIN IMMEDIATE TRANSACTION")
        .map_err(|error| error.to_string())?;

    match callback(connection) {
        Ok(value) => {
            connection
                .execute_batch("COMMIT")
                .map_err(|error| error.to_string())?;
            Ok(value)
        }
        Err(error) => {
            let _ = connection.execute_batch("ROLLBACK");
            Err(error)
        }
    }
}

pub fn path_to_string(path: &Path) -> String {
    path.to_string_lossy().to_string()
}

pub fn now_iso() -> String {
    Utc::now().to_rfc3339()
}
