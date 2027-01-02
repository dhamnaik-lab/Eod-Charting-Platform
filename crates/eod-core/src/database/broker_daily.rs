// The daily bars of a broker, and what a broker was asked for.
//
// Plan: docs/plans/2026-12-28_IST_BROKER_BACKFILL_PLAN.md.
//
// - The days of a broker live in a folder of their own,
//   <db>/intraday/broker_daily/<EXCHANGE>/<SYMBOL>.eod, in the `EOD1` format of
//   the daily store. Nothing here ever writes into `eod_data/` or
//   `eod_adjusted/`. `intraday_daily_build.rs` puts them before the days built
//   from 1-minute bars, for a symbol that has no daily file of its own.
// - They belong to one broker. Those of another one replace them as a whole.
// - A broker's days can be adjusted for splits and bonuses. After a new one, its
//   older days are other ones. `joined_days` finds that, and everything is
//   loaded again.
// - `intraday_broker_history` says which period each broker was asked for, so
//   that a holiday is not asked for again.
// - No market is named here.

use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use rusqlite::{params, Connection, OptionalExtension};

use super::intraday_daily_build::{decode_daily_file, DailyRecord};
use super::intraday_format::crc32;
use super::intraday_store::INTRADAY_ROOT_DIR;
use super::storage_paths;

pub const BROKER_DAILY_DIR: &str = "broker_daily";

/// Whose daily bars these are.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DaysOwner {
    /// The id of the broker's plugin.
    pub broker: String,
    /// Its name for the user.
    pub name: String,
    /// Adjusted for splits and bonuses.
    pub adjusted: bool,
}

/// The stored daily bars of a broker.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BrokerDays {
    pub owner: DaysOwner,
    pub price_scale: u32,
    pub crc32: u32,
    /// In the order of their dates, and never empty.
    pub records: Vec<DailyRecord>,
}

/// The path of a symbol's daily bars from a broker. Nothing is created.
pub fn broker_daily_path(
    database_folder: &Path,
    exchange: &str,
    symbol: &str,
) -> Result<PathBuf, String> {
    let directory = storage_paths::directory(
        database_folder,
        &[INTRADAY_ROOT_DIR, BROKER_DAILY_DIR, exchange],
    )?;
    storage_paths::eod_file(&directory, symbol)
}

pub fn failed(error: rusqlite::Error) -> String {
    format!("Cannot use the list of what the broker was asked for: {error}")
}

pub fn has_table(connection: &Connection) -> Result<bool, String> {
    connection
        .query_row(
            "SELECT EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'intraday_broker_history')",
            [],
            |row| row.get(0),
        )
        .map_err(failed)
}

/// Whose days are stored, without reading them.
pub fn broker_days_owner(
    database_folder: &Path,
    connection: &Connection,
    exchange: &str,
    symbol: &str,
) -> Result<Option<DaysOwner>, String> {
    if !broker_daily_path(database_folder, exchange, symbol)?.is_file() || !has_table(connection)? {
        return Ok(None);
    }
    connection
        .query_row(
            "SELECT broker, broker_name, adjusted FROM intraday_broker_history
             WHERE exchange = ?1 AND symbol = ?2 AND bars = '1d'",
            params![exchange, symbol],
            |row| {
                Ok(DaysOwner {
                    broker: row.get(0)?,
                    name: row.get(1)?,
                    adjusted: row.get(2)?,
                })
            },
        )
        .optional()
        .map_err(failed)
}

/// The stored daily bars of a broker. A file that cannot be read counts as
/// none: it is loaded again, and never keeps live prices from being saved.
pub fn read_broker_days(
    database_folder: &Path,
    connection: &Connection,
    exchange: &str,
    symbol: &str,
) -> Result<Option<BrokerDays>, String> {
    let Some(owner) = broker_days_owner(database_folder, connection, exchange, symbol)? else {
        return Ok(None);
    };
    let path = broker_daily_path(database_folder, exchange, symbol)?;
    let bytes = match fs::read(&path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(format!("Cannot read {}: {error}", path.display())),
    };
    Ok(match decode_daily_file(&bytes) {
        Ok((stored_symbol, stored_exchange, price_scale, records))
            if stored_symbol == symbol && stored_exchange == exchange && !records.is_empty() =>
        {
            Some(BrokerDays {
                owner,
                price_scale,
                crc32: crc32(&bytes),
                records,
            })
        }
        _ => {
            crate::runtime::log_data_path_event(
                "WARN",
                &format!("broker-daily-file-not-used: {}", path.display()),
            );
            None
        }
    })
}
