use rusqlite::Connection;
use std::collections::BTreeSet;
use std::fs;
use std::path::Path;
use tauri::AppHandle;

use super::{
    open_read_only_connection_for_folder, resolve_active_database_folder, storage_paths, AppResult,
};

const MAX_EXCHANGE_ID_BYTES: usize = 16;

pub(crate) fn validate_exchange_identifier(raw: &str) -> AppResult<String> {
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

pub(super) fn is_reparse_or_symlink(metadata: &fs::Metadata) -> bool {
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

pub(crate) fn discover_database_exchanges(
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

#[tauri::command]
pub async fn list_exchanges(app: AppHandle) -> AppResult<Vec<String>> {
    tauri::async_runtime::spawn_blocking(move || {
        let Some(folder_path) = resolve_active_database_folder(&app)? else {
            return Ok(Vec::new());
        };
        let connection = open_read_only_connection_for_folder(&folder_path)?;
        discover_database_exchanges(Some(&connection), Some(&folder_path))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(feature = "plugin-india-ca")]
    use crate::database::binary_eod::BinaryEodFile;
    #[cfg(feature = "plugin-india-ca")]
    use crate::database::binary_eod::{
        CURRENT_VERSION, DEFAULT_SCALE, HEADER_SIZE, MAGIC, RECORD_SIZE,
    };
    use crate::database::bootstrap::prepare_database_connection;
    #[cfg(feature = "plugin-india-ca")]
    use crate::database::duplicate_date_repair::{
        apply_in_folder, preview_in_folder, ApplyDuplicateDateRepairInput,
    };
    #[cfg(feature = "plugin-india-ca")]
    use crate::database::symbol_search::list_instrument_summaries_with_series_values;

    #[cfg(feature = "plugin-india-ca")]
    fn write_dup_eod(path: &Path, exchange: &str, symbol: &str) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let mut buf = vec![0u8; HEADER_SIZE + 3 * RECORD_SIZE];
        buf[0..4].copy_from_slice(MAGIC);
        buf[4..6].copy_from_slice(&CURRENT_VERSION.to_le_bytes());
        buf[6..8].copy_from_slice(&(RECORD_SIZE as u16).to_le_bytes());
        buf[8..12].copy_from_slice(&3u32.to_le_bytes());
        buf[12..16].copy_from_slice(&DEFAULT_SCALE.to_le_bytes());
        buf[16..16 + symbol.len()].copy_from_slice(symbol.as_bytes());
        buf[48..48 + exchange.len()].copy_from_slice(exchange.as_bytes());
        let rows: [(u32, i64, i64, u64); 3] = [
            (20240515, 1000000, 0, 500),
            (20240516, 1020000, 1000000, 900),
            (20240516, 1050000, 990000, 100),
        ];
        for (idx, (d, c, p, v)) in rows.iter().enumerate() {
            let o = HEADER_SIZE + idx * RECORD_SIZE;
            buf[o..o + 4].copy_from_slice(&d.to_le_bytes());
            buf[o + 8..o + 16].copy_from_slice(&c.to_le_bytes());
            buf[o + 16..o + 24].copy_from_slice(&c.to_le_bytes());
            buf[o + 24..o + 32].copy_from_slice(&c.to_le_bytes());
            buf[o + 32..o + 40].copy_from_slice(&c.to_le_bytes());
            buf[o + 40..o + 48].copy_from_slice(&p.to_le_bytes());
            buf[o + 48..o + 56].copy_from_slice(&v.to_le_bytes());
        }
        fs::write(path, buf).unwrap();
    }

    #[test]
    fn validates_and_discovers_multi_market_exchanges() {
        assert_eq!(validate_exchange_identifier("nasdaq").unwrap(), "NASDAQ");
        assert_eq!(
            validate_exchange_identifier("nse-index").unwrap(),
            "NSE_INDEX"
        );
        for bad in ["", "ALL", "../BAD", "CON", "TOO_LONG_EXCHANGE_ID"] {
            assert!(validate_exchange_identifier(bad).is_err(), "{bad:?}");
        }
        let conn = Connection::open_in_memory().unwrap();
        prepare_database_connection(&conn).unwrap();
        conn.execute(
            "INSERT INTO instruments (symbol, exchange, name, series) VALUES ('BTCUSD', 'CRYPTO', 'Bitcoin', 'SPOT')",
            [],
        )
        .unwrap();
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir_all(dir.path().join("eod_data").join("NASDAQ")).unwrap();
        fs::write(dir.path().join("eod_data").join("stray.txt"), b"x").unwrap();
        let found = discover_database_exchanges(Some(&conn), Some(dir.path())).unwrap();
        assert_eq!(found, vec!["CRYPTO".to_string(), "NASDAQ".to_string()]);
    }

    #[test]
    fn discovers_intraday_and_added_symbol_exchanges() {
        let conn = Connection::open_in_memory().unwrap();
        prepare_database_connection(&conn).unwrap();
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS intraday_partition_state (
               exchange TEXT NOT NULL,
               symbol TEXT NOT NULL
             );
             INSERT INTO intraday_partition_state (exchange, symbol) VALUES ('BINANCE', 'ETHUSD');
             CREATE TABLE IF NOT EXISTS market_symbols (
               exchange TEXT NOT NULL,
               symbol TEXT NOT NULL
             );
             INSERT INTO market_symbols (exchange, symbol) VALUES ('CBOE', 'SPX');",
        )
        .unwrap();
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir_all(dir.path().join("intraday").join("ticks").join("FXCM")).unwrap();
        fs::create_dir_all(dir.path().join("intraday").join("bars_1m").join("NYSE")).unwrap();
        fs::create_dir_all(dir.path().join("intraday").join("bars_1s").join("LSE")).unwrap();
        fs::create_dir_all(dir.path().join("intraday").join("broker_daily").join("TSX")).unwrap();
        fs::write(
            dir.path().join("intraday").join("ticks").join("stray.txt"),
            b"x",
        )
        .unwrap();
        let found = discover_database_exchanges(Some(&conn), Some(dir.path())).unwrap();
        assert_eq!(
            found,
            vec![
                "BINANCE".to_string(),
                "CBOE".to_string(),
                "FXCM".to_string(),
                "LSE".to_string(),
                "NYSE".to_string(),
                "TSX".to_string(),
            ]
        );
    }

    #[cfg(feature = "plugin-india-ca")]
    #[test]
    fn multi_market_search_and_duplicate_repair_work_on_nasdaq() {
        let conn = Connection::open_in_memory().unwrap();
        prepare_database_connection(&conn).unwrap();
        conn.execute(
            "INSERT INTO instruments (symbol, exchange, name, series) VALUES ('AAPL', 'NASDAQ', 'Apple', 'COMMON')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO instruments (symbol, exchange, name, series) VALUES ('BABA', 'NASDAQ', 'Alibaba', 'ADR')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO instruments (symbol, exchange, name, series) VALUES ('NDX', 'NASDAQ_INDEX', 'Nasdaq 100', NULL)",
            [],
        )
        .unwrap();
        let all_nasdaq = list_instrument_summaries_with_series_values(
            &conn,
            None,
            Some("NASDAQ"),
            Some(50),
            None,
            None,
            false,
        )
        .unwrap();
        assert_eq!(all_nasdaq.len(), 3);
        let adr = vec!["adr".to_string()];
        let only_adr = list_instrument_summaries_with_series_values(
            &conn,
            None,
            Some("all"),
            Some(50),
            None,
            Some(&adr),
            false,
        )
        .unwrap();
        assert_eq!(only_adr.len(), 1);
        assert_eq!(only_adr[0].symbol, "BABA");

        let dir = tempfile::tempdir().unwrap();
        let aapl = dir.path().join("eod_data").join("NASDAQ").join("AAPL.eod");
        write_dup_eod(&aapl, "NASDAQ", "AAPL");
        let prev = preview_in_folder(dir.path()).unwrap();
        assert_eq!(prev.files.len(), 1);
        assert_eq!(prev.total_removed_rows, 1);
        let applied = apply_in_folder(
            dir.path(),
            &ApplyDuplicateDateRepairInput {
                expected_files: 1,
                expected_removed_rows: 1,
            },
        )
        .unwrap();
        assert_eq!(applied.files_written, 1);
        assert_eq!(
            BinaryEodFile::open(&aapl)
                .unwrap()
                .read_all()
                .unwrap()
                .len(),
            2
        );
    }
}
