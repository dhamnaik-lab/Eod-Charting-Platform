use rusqlite::Connection;
use std::collections::BTreeSet;
use std::fs;
use std::path::Path;

use super::{storage_paths, AppResult};

const MAX_EXCHANGE_ID_BYTES: usize = 16;

pub fn validate_exchange_identifier(raw: &str) -> AppResult<String> {
    let normalized = raw.trim().to_ascii_uppercase().replace('-', "_");
    if normalized.is_empty()
        || normalized.len() > MAX_EXCHANGE_ID_BYTES
        || normalized == "ALL"
        || !normalized
            .bytes()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'_')
    {
        return Err(format!("Unsupported exchange identifier: {raw}"));
    }
    storage_paths::validate_component(&normalized)
        .map_err(|_| format!("Unsupported exchange identifier: {raw}"))?;
    Ok(normalized)
}

pub fn is_reparse_or_symlink(metadata: &fs::Metadata) -> bool {
    if metadata.file_type().is_symlink() {
        return true;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
        if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return true;
        }
    }
    false
}

pub fn discover_database_exchanges(
    connection: Option<&Connection>,
    folder_path: Option<&Path>,
) -> AppResult<Vec<String>> {
    let mut found = BTreeSet::<String>::new();
    if let Some(conn) = connection {
        for table in [
            "instruments",
            "eod_prices",
            "intraday_partition_state",
            "market_symbols",
        ] {
            let exists: bool = conn
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1)",
                    [table],
                    |row| row.get::<_, i64>(0).map(|v| v != 0),
                )
                .map_err(|error| error.to_string())?;
            if !exists {
                continue;
            }
            let sql = format!(
                "SELECT DISTINCT exchange FROM {table} WHERE exchange IS NOT NULL AND TRIM(exchange) <> ''"
            );
            let mut stmt = conn.prepare(&sql).map_err(|error| error.to_string())?;
            let rows = stmt
                .query_map([], |row| row.get::<_, String>(0))
                .map_err(|error| error.to_string())?;
            for row in rows {
                let raw = row.map_err(|error| error.to_string())?;
                if let Ok(exchange) = validate_exchange_identifier(&raw) {
                    found.insert(exchange);
                }
            }
        }
    }
    if let Some(folder) = folder_path {
        let store_roots: [&[&str]; 5] = [
            &["eod_data"],
            &["intraday", "ticks"],
            &["intraday", "bars_1m"],
            &["intraday", "bars_1s"],
            &["intraday", "broker_daily"],
        ];
        for parts in store_roots {
            let store_root = storage_paths::directory(folder, parts)?;
            match fs::read_dir(&store_root) {
                Ok(entries) => {
                    for entry in entries {
                        let entry = entry.map_err(|error| error.to_string())?;
                        let meta = fs::symlink_metadata(entry.path())
                            .map_err(|error| error.to_string())?;
                        if !meta.is_dir() || is_reparse_or_symlink(&meta) {
                            continue;
                        }
                        let Some(name) = entry.file_name().to_str().map(str::to_owned) else {
                            continue;
                        };
                        if let Ok(exchange) = validate_exchange_identifier(&name) {
                            found.insert(exchange);
                        }
                    }
                }
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(error) => return Err(format!("Cannot list {}: {error}", store_root.display())),
            }
        }
    }
    Ok(found.into_iter().collect())
}
