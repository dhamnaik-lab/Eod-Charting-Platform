//! Saved settings of the Bhavcopy window, on an open database connection.

use crate::config::{
    default_settings, merge_settings_with_defaults, normalize_settings, validate_url_overrides,
    BhavcopySettings, StoredBhavcopySettings, SETTINGS_KEY,
};
use rusqlite::{params, Connection, OptionalExtension};

pub fn load_settings(connection: &Connection) -> Result<BhavcopySettings, String> {
    let stored = connection
        .query_row(
            "
              SELECT value
              FROM settings
              WHERE key = ?
            ",
            params![SETTINGS_KEY],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(|error| error.to_string())?;

    Ok(stored
        .as_deref()
        .and_then(|raw| serde_json::from_str::<StoredBhavcopySettings>(raw).ok())
        .map(merge_settings_with_defaults)
        .unwrap_or_else(default_settings))
}

pub fn save_settings(connection: &Connection, settings: BhavcopySettings) -> Result<(), String> {
    let normalized = normalize_settings(settings);
    validate_url_overrides(&normalized)?;
    let raw = serde_json::to_string(&normalized).map_err(|error| error.to_string())?;
    connection
        .execute(
            "
              INSERT INTO settings (key, value, updated_at)
              VALUES (?, ?, datetime('now'))
              ON CONFLICT(key) DO UPDATE SET
                value = excluded.value,
                updated_at = excluded.updated_at
            ",
            params![SETTINGS_KEY, raw],
        )
        .map_err(|error| error.to_string())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saved_settings_come_back_and_damaged_ones_fall_back_to_the_defaults() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(
            "CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT);",
        )
        .unwrap();
        let defaults = serde_json::to_value(default_settings()).unwrap();
        let loaded = |db: &Connection| serde_json::to_value(load_settings(db).unwrap()).unwrap();
        assert_eq!(loaded(&db), defaults);

        let mut settings = default_settings();
        settings.workers = 99;
        save_settings(&db, settings).unwrap();
        // More workers than the window offers are cut to the largest number.
        assert_eq!(load_settings(&db).unwrap().workers, 10);

        db.execute("UPDATE settings SET value = 'not json'", [])
            .unwrap();
        assert_eq!(loaded(&db), defaults);
    }
}
