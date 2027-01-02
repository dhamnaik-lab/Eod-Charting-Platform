//! The price files: the commands of the windows. The rest is in the core crate.
use super::storage_paths::eod_path;
use super::{resolve_active_database_folder, with_active_connection, AppResult};
pub use eod_core::database::binary_eod::*;
use rusqlite::params;
use tauri::AppHandle;

/// Inspects the binary EOD cache status for a specific symbol.
#[tauri::command]
pub async fn get_binary_eod_status(
    app: AppHandle,
    symbol: String,
    exchange: String,
) -> AppResult<BinaryEodStatus> {
    crate::ui_thread::run_off_main_thread(move || {
        get_binary_eod_status_blocking(app, symbol, exchange)
    })
    .await
}

pub(crate) fn get_binary_eod_status_blocking(
    app: AppHandle,
    symbol: String,
    exchange: String,
) -> AppResult<BinaryEodStatus> {
    let folder_path = resolve_active_database_folder(&app)?
        .ok_or_else(|| "Open a database before checking status.".to_string())?;

    let bin_path = eod_path(&folder_path, &exchange, &symbol)?;
    Ok(BinaryEodFile::get_status(bin_path, &symbol, &exchange))
}

#[tauri::command]
pub async fn validate_binary_parity(
    app: AppHandle,
    scope: String,
    symbol: Option<String>,
    exchange: Option<String>,
    quick_check: bool,
) -> AppResult<ValidationReport> {
    let start_time = std::time::Instant::now();
    tauri::async_runtime::spawn_blocking(move || {
        let folder_path = resolve_active_database_folder(&app)?
            .ok_or_else(|| "Open a database before validating parity.".to_string())?;

        let mut report = ValidationReport {
            success: true,
            symbols_processed: 0,
            issues_found: 0,
            issues: Vec::new(),
            duration_ms: 0,
        };

        with_active_connection(&app, |conn| {
            let pairs: Vec<(String, String)> = match scope.to_lowercase().as_str() {
                "symbol" => {
                    let s = symbol.clone().ok_or("Symbol required for scope=symbol")?;
                    let e = exchange
                        .clone()
                        .ok_or("Exchange required for scope=symbol")?;
                    vec![(s, e)]
                }
                "exchange" => {
                    let e = exchange
                        .clone()
                        .ok_or("Exchange required for scope=exchange")?;
                    let mut stmt = conn
                        .prepare("SELECT DISTINCT symbol FROM eod_prices WHERE exchange = ?")
                        .map_err(|e| e.to_string())?;
                    let rows = stmt
                        .query_map(params![e], |row| row.get::<_, String>(0))
                        .map_err(|e| e.to_string())?;

                    let mut p = Vec::new();
                    for r in rows {
                        p.push((r.map_err(|e| e.to_string())?, e.clone()));
                    }
                    p
                }
                _ => {
                    let mut stmt = conn
                        .prepare("SELECT DISTINCT symbol, exchange FROM eod_prices")
                        .map_err(|e| e.to_string())?;
                    let rows = stmt
                        .query_map([], |row| {
                            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
                        })
                        .map_err(|e| e.to_string())?;

                    let mut p = Vec::new();
                    for r in rows {
                        p.push(r.map_err(|e| e.to_string())?);
                    }
                    p
                }
            };

            report.symbols_processed = pairs.len() as u32;

            for (symbol, exchange) in pairs {
                if let Some(issue) =
                    validate_symbol_parity(conn, &folder_path, &symbol, &exchange, quick_check)
                {
                    report.success = false;
                    report.issues_found += 1;
                    report.issues.push(issue);
                }
            }
            Ok(())
        })?;

        report.duration_ms = start_time.elapsed().as_millis();
        Ok(report)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Migration command to move price data from SQLite to Binary EOD files.
#[tauri::command]
pub async fn migrate_to_binary_eod(app: AppHandle) -> AppResult<MigrationReport> {
    tauri::async_runtime::spawn_blocking(move || {
        let folder_path = resolve_active_database_folder(&app)?
            .ok_or_else(|| "Open a database before migrating.".to_string())?;
        migrate_database_to_binary(&folder_path)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    // IEOD-01 phase I4: the daily file built from 1-minute bars is written by
    // `intraday_daily_build`, which has its own copy of this layout. This test
    // reads such a file with this module's reader, so the two cannot drift.
    #[test]
    fn ieod_i4_a_daily_file_built_from_minute_bars_is_read_by_this_reader() {
        use crate::database::intraday_daily_build::{encode_daily_file, DailyRecord};

        let fixture = tempfile::tempdir().unwrap();
        let path = fixture.path().join("ABC.eod");
        let built = [
            DailyRecord {
                date: 20261001,
                open: 10_000_000_000,
                high: 11_000_000_000,
                low: 9_950_000_000,
                close: 10_900_000_000,
                prev_close: 0,
                volume: 8,
                open_interest: 12,
            },
            DailyRecord {
                date: 20261002,
                open: 11_050_000_000,
                high: 11_050_000_000,
                low: 11_050_000_000,
                close: 11_050_000_000,
                prev_close: 10_900_000_000,
                volume: u64::MAX,
                open_interest: 0,
            },
        ];
        let bytes = encode_daily_file("ABC", "XCH", 100_000_000, &built).unwrap();
        assert_eq!(bytes.len(), HEADER_SIZE + 2 * RECORD_SIZE);
        fs::write(&path, &bytes).unwrap();

        let validated = open_validated(&path).unwrap();
        assert_eq!(validated.record_count, 2);
        validate_identity(&validated, "ABC", "XCH").unwrap();
        let binary = BinaryEodFile::open(&path).unwrap();
        assert_eq!(
            binary.header,
            EodHeader {
                version: CURRENT_VERSION,
                record_count: 2,
                price_scale: 100_000_000,
                symbol: "ABC".to_string(),
                exchange: "XCH".to_string(),
            }
        );
        let expected: Vec<EodRecord> = built
            .iter()
            .map(|record| EodRecord {
                date: record.date,
                flags: 0,
                open: record.open,
                high: record.high,
                low: record.low,
                close: record.close,
                prev_close: record.prev_close,
                volume: record.volume,
                oi: record.open_interest,
            })
            .collect();
        assert_eq!(binary.read_all().unwrap(), expected);
        assert_eq!(binary.read_latest(1).unwrap(), expected[1..]);
    }
}
