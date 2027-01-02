//! Single values in the table `settings` of a database.
use super::AppResult;
pub use eod_feed_kit::storage_mode::read_setting_value;
use rusqlite::{params, Connection};

pub fn write_setting_value(connection: &Connection, key: &str, value: &str) -> AppResult<()> {
    connection
        .execute(
            "
              INSERT INTO settings (key, value, updated_at)
              VALUES (?, ?, datetime('now'))
              ON CONFLICT(key) DO UPDATE SET
                value = excluded.value,
                updated_at = excluded.updated_at
            ",
            params![key, value],
        )
        .map_err(|error| error.to_string())?;
    Ok(())
}
