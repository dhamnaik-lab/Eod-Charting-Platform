//! Where the daily prices of a database are: in the price files only, or in SQLite too.
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
#[derive(Default)]
pub enum PriceStorageMode {
    #[default]
    Hybrid,
    Binary,
}

impl From<&str> for PriceStorageMode {
    fn from(s: &str) -> Self {
        match s.to_lowercase().as_str() {
            "binary" => Self::Binary,
            "hybrid" => Self::Hybrid,
            _ => Self::Hybrid,
        }
    }
}

impl PriceStorageMode {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Hybrid => "hybrid",
            Self::Binary => "binary",
        }
    }
}

pub const PRICE_STORAGE_MODE_KEY: &str = "price_storage_mode";

/// AUD-A-16: a failed read is an error, never a silent Hybrid. Hybrid is the
/// default only when the setting is absent: no row, or no `settings` table at
/// all (a database that never stored a mode).
pub fn get_price_storage_mode(connection: &Connection) -> Result<PriceStorageMode, String> {
    match read_setting_value(connection, PRICE_STORAGE_MODE_KEY) {
        Ok(value) => Ok(value
            .map(|s| PriceStorageMode::from(s.as_str()))
            .unwrap_or_default()),
        Err(error) => match settings_table_exists(connection) {
            Ok(false) => Ok(PriceStorageMode::default()),
            _ => Err(format!(
                "Unable to read the price storage mode setting: {error}"
            )),
        },
    }
}

fn settings_table_exists(connection: &Connection) -> rusqlite::Result<bool> {
    connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'settings')",
        [],
        |row| row.get::<_, bool>(0),
    )
}

/// The text of one setting of the database, or `None` when it was never saved.
pub fn read_setting_value(connection: &Connection, key: &str) -> Result<Option<String>, String> {
    connection
        .query_row(
            "
              SELECT value
              FROM settings
              WHERE key = ?
            ",
            params![key],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(|error| error.to_string())
}
