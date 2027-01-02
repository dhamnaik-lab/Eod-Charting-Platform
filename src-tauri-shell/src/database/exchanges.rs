use super::{open_read_only_connection_for_folder, resolve_active_database_folder, AppResult};
pub(crate) use eod_core::database::exchanges::*;
use tauri::AppHandle;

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
    #[cfg(feature = "plugin-india-ca")]
    use crate::database::duplicate_date_repair::{
        apply_in_folder, preview_in_folder, ApplyDuplicateDateRepairInput,
    };
    use crate::database::prepare_database_connection;
    #[cfg(feature = "plugin-india-ca")]
    use crate::database::symbol_search::list_instrument_summaries_with_series_values;
    use rusqlite::Connection;
    use std::fs;
    #[cfg(feature = "plugin-india-ca")]
    use std::path::Path;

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
