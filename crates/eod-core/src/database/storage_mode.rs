#[cfg(test)]
use super::settings::read_setting_value;
use super::settings::write_setting_value;
use super::AppResult;
pub use eod_feed_kit::storage_mode::{
    get_price_storage_mode, PriceStorageMode, PRICE_STORAGE_MODE_KEY,
};
use rusqlite::Connection;

pub fn set_price_storage_mode(connection: &Connection, mode: PriceStorageMode) -> AppResult<()> {
    write_setting_value(connection, PRICE_STORAGE_MODE_KEY, mode.as_str())
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::Connection;

    fn setup_test_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute(
            "CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT DEFAULT (datetime('now')))",
            [],
        ).unwrap();
        conn
    }

    #[test]
    fn test_default_mode() {
        let conn = setup_test_db();
        assert_eq!(
            get_price_storage_mode(&conn).unwrap(),
            PriceStorageMode::Hybrid
        );
    }

    #[test]
    fn wave8a_unreadable_mode_is_an_error_not_hybrid() {
        let conn = Connection::open_in_memory().unwrap();
        // A settings table that cannot answer the query is a read failure.
        conn.execute("CREATE TABLE settings (key TEXT PRIMARY KEY)", [])
            .unwrap();
        let error = get_price_storage_mode(&conn).unwrap_err();
        assert!(
            error.starts_with("Unable to read the price storage mode setting:"),
            "{error}"
        );
    }

    #[test]
    fn wave8a_missing_settings_table_means_absent_hybrid() {
        let conn = Connection::open_in_memory().unwrap();
        assert_eq!(
            get_price_storage_mode(&conn).unwrap(),
            PriceStorageMode::Hybrid
        );
    }

    #[test]
    fn test_invalid_mode_returns_hybrid() {
        let conn = setup_test_db();
        write_setting_value(&conn, PRICE_STORAGE_MODE_KEY, "invalid").unwrap();
        assert_eq!(
            get_price_storage_mode(&conn).unwrap(),
            PriceStorageMode::Hybrid
        );
    }

    #[test]
    fn test_hybrid_mode() {
        let conn = setup_test_db();
        set_price_storage_mode(&conn, PriceStorageMode::Hybrid).unwrap();
        assert_eq!(
            get_price_storage_mode(&conn).unwrap(),
            PriceStorageMode::Hybrid
        );
        assert_eq!(
            read_setting_value(&conn, PRICE_STORAGE_MODE_KEY)
                .unwrap()
                .unwrap(),
            "hybrid"
        );
    }

    #[test]
    fn test_binary_mode() {
        let conn = setup_test_db();
        set_price_storage_mode(&conn, PriceStorageMode::Binary).unwrap();
        assert_eq!(
            get_price_storage_mode(&conn).unwrap(),
            PriceStorageMode::Binary
        );
        assert_eq!(
            read_setting_value(&conn, PRICE_STORAGE_MODE_KEY)
                .unwrap()
                .unwrap(),
            "binary"
        );
    }
}
