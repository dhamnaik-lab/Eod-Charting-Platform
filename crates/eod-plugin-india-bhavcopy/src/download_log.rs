//! What the database remembers about earlier downloads: one line for each exchange and
//! date in `download_log`, and the latest attempt in `bhavcopy_download_attempts`.
use crate::batch_types::ImportedTradeDates;
use crate::config::{DownloadOutcome, DownloadResult};
use crate::transport::normalize_exchange_key;
use eod_feed_kit::batch::retry_busy;
use eod_feed_kit::storage_mode::{get_price_storage_mode, PriceStorageMode};
use rusqlite::{params, Connection, OptionalExtension};
use std::path::PathBuf;

type AppResult<T> = Result<T, String>;

pub fn storage_mode_get_latest_imported_trade_date(
    connection: &Connection,
    exchange: &str,
) -> AppResult<Option<String>> {
    match get_price_storage_mode(connection)? {
        PriceStorageMode::Binary => metadata_get_latest_imported_trade_date(connection, exchange),
        PriceStorageMode::Hybrid => get_latest_imported_trade_date(connection, exchange),
    }
}

pub fn connection_database_folder(connection: &Connection) -> AppResult<Option<PathBuf>> {
    let database_path = connection
        .query_row(
            "SELECT file FROM pragma_database_list WHERE name = 'main'",
            [],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(|error| error.to_string())?;
    Ok(database_path.and_then(|path| {
        if path.is_empty() {
            None
        } else {
            PathBuf::from(path)
                .parent()
                .map(|parent| parent.to_path_buf())
        }
    }))
}

pub fn has_imported_rows_for_date(
    connection: &Connection,
    trade_date: &str,
    exchange: &str,
) -> AppResult<bool> {
    Ok(connection
        .query_row(
            "
              SELECT 1
              FROM eod_prices
              WHERE date = ?
                AND exchange = ?
              LIMIT 1
            ",
            params![trade_date, exchange],
            |row| row.get::<_, i64>(0),
        )
        .optional()
        .map_err(|error| error.to_string())?
        .is_some())
}

pub fn get_latest_imported_trade_date(
    connection: &Connection,
    exchange: &str,
) -> AppResult<Option<String>> {
    connection
        .query_row(
            "
              SELECT MAX(date)
              FROM eod_prices
              WHERE exchange = ?
            ",
            params![exchange],
            |row| row.get::<_, Option<String>>(0),
        )
        .map_err(|error| error.to_string())
}

/// Latest terminal attempts are separate from historical coverage evidence.
/// Never write decorated archive/request diagnostics or pre-planning skips.
pub fn record_latest_attempts(
    connection: &Connection,
    results: &[DownloadResult],
) -> AppResult<()> {
    retry_busy(|| {
        let transaction = connection.unchecked_transaction()?;
        for result in results {
            if result.diagnostic
                || matches!(
                    result.outcome,
                    DownloadOutcome::CalendarSkip
                        | DownloadOutcome::Cancelled
                        | DownloadOutcome::ReportingWarning
                )
            {
                continue;
            }
            transaction.execute(
                "INSERT INTO bhavcopy_download_attempts (trade_date, exchange, outcome, rows_written, message)
                 VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(trade_date, exchange) DO UPDATE SET
                    outcome=excluded.outcome, rows_written=excluded.rows_written,
                    message=excluded.message, attempted_at=datetime('now')",
                params![&result.trade_date, &result.exchange, result.outcome.as_str(), result.rows_inserted as i64, &result.message],
            )?;
        }
        transaction.commit()
    })
}

pub fn should_write_download_log(result: &DownloadResult) -> bool {
    !(result.success && result.rows_inserted == 0)
}

pub fn upsert_download_log_entry(
    connection: &Connection,
    result: &DownloadResult,
) -> AppResult<()> {
    retry_busy(|| upsert_download_log_entry_once(connection, result, false))
}

pub fn upsert_batch_download_log_entry(
    connection: &Connection,
    result: &DownloadResult,
) -> AppResult<()> {
    retry_busy(|| upsert_download_log_entry_once(connection, result, true))
}

fn upsert_download_log_entry_once(
    connection: &Connection,
    result: &DownloadResult,
    preserve_success: bool,
) -> rusqlite::Result<()> {
    if result.success || (result.exchange == "NSE_INDEX" && result.rows_inserted > 0) {
        connection
            .execute(
                "
                  INSERT INTO download_log (trade_date, exchange, rows_inserted, max_volume, status, note)
                  VALUES (?, ?, ?, ?, CASE WHEN ? = 'NSE_INDEX' THEN 'partial' ELSE 'ok' END, ?)
                  ON CONFLICT(trade_date, exchange) DO UPDATE SET
                    rows_inserted = excluded.rows_inserted,
                    max_volume = excluded.max_volume,
                    downloaded_at = datetime('now'),
                    status = excluded.status,
                    note = excluded.note
                  WHERE NOT ? OR excluded.status = 'ok' OR download_log.status <> 'ok'
                ",
                params![
                    &result.trade_date,
                    &result.exchange,
                    result.rows_inserted as i64,
                    result.max_volume as i64,
                    &result.exchange,
                    if result.exchange == "NSE_INDEX" { Some(result.message.as_str()) } else { None },
                    preserve_success,
                ],
            )?;
    } else {
        // Download-log contract: a date that imported rows must never be
        // persisted as rows_inserted=0 / max_volume=0 / status='error'.
        // 'partial' marks "imported with a held-back subset" (real counts kept,
        // e.g. admission conflicts blocked only part of the file); 'error' with
        // zero counts is reserved for genuine row loss where nothing imported.
        let subset_held_back = result.rows_inserted > 0;
        connection
            .execute(
                "
                  INSERT INTO download_log (trade_date, exchange, rows_inserted, max_volume, status, note)
                  VALUES (?, ?, ?, ?, ?, ?)
                  ON CONFLICT(trade_date, exchange) DO UPDATE SET
                    rows_inserted = CASE WHEN download_log.exchange = 'NSE_INDEX' AND download_log.rows_inserted > 0
                      AND download_log.status IN ('ok', 'partial') THEN download_log.rows_inserted ELSE excluded.rows_inserted END,
                    max_volume = CASE WHEN download_log.exchange = 'NSE_INDEX' AND download_log.rows_inserted > 0
                      AND download_log.status IN ('ok', 'partial') THEN download_log.max_volume ELSE excluded.max_volume END,
                    downloaded_at = datetime('now'),
                    status = CASE WHEN download_log.exchange = 'NSE_INDEX' AND download_log.rows_inserted > 0
                      AND download_log.status IN ('ok', 'partial') THEN 'partial' ELSE excluded.status END,
                    note = excluded.note
                  WHERE NOT ? OR download_log.status <> 'ok'
                ",
                params![
                    &result.trade_date,
                    &result.exchange,
                    result.rows_inserted as i64,
                    result.max_volume as i64,
                    if subset_held_back { "partial" } else { "error" },
                    &result.message,
                    preserve_success,
                ],
            )?;
    }

    Ok(())
}

pub fn metadata_get_latest_imported_trade_date(
    connection: &Connection,
    exchange: &str,
) -> AppResult<Option<String>> {
    connection
        .query_row(
            "
              SELECT MAX(trade_date)
              FROM download_log
              WHERE exchange = ?
                AND (status = 'ok' OR (exchange = 'NSE_INDEX' AND status = 'partial'))
                AND rows_inserted > 0
            ",
            params![exchange],
            |row| row.get::<_, Option<String>>(0),
        )
        .map_err(|error| error.to_string())
}

pub fn metadata_load_imported_trade_dates(
    connection: &Connection,
    exchange: &str,
    start_date: &str,
    end_date: &str,
) -> AppResult<ImportedTradeDates> {
    let mut statement = connection
        .prepare(
            "
              SELECT trade_date, max_volume
              FROM download_log
              WHERE exchange = ?
                AND trade_date >= ?
                AND trade_date <= ?
                AND status = 'ok'
            ",
        )
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map(params![exchange, start_date, end_date], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
        })
        .map_err(|error| error.to_string())?;

    let mut imported_dates = ImportedTradeDates::default();
    let normalized_exchange = normalize_exchange_key(exchange);
    let is_stale_aware = normalized_exchange == "NSE" || normalized_exchange == "NSEINDEX";

    for row in rows {
        let (trade_date, max_vol) = row.map_err(|error| error.to_string())?;
        if is_stale_aware && max_vol == 0 {
            imported_dates.stale_zero_volume_dates += 1;
        } else {
            imported_dates.dates.insert(trade_date);
        }
    }

    Ok(imported_dates)
}
