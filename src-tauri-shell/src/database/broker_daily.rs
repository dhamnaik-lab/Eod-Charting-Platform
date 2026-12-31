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

use eod_broker_host::AskedPeriod;
use rusqlite::{params, Connection, OptionalExtension};

use super::intraday_bar_refresh::{with_refresh_lock, BarRefreshReport, BarStore};
use super::intraday_daily_build::{
    decode_daily_file, encode_daily_file, DailyBarClock, DailyRecord,
};
use super::intraday_format::{crc32, days_from_civil, MICROS_PER_DAY};
use super::intraday_store::{replace_file, write_synced_file, INTRADAY_ROOT_DIR};
use super::intraday_tick_csv::TICK_CSV_PRICE_SCALE;
use super::storage_paths;

pub const BROKER_DAILY_DIR: &str = "broker_daily";
pub(crate) const MANUAL_EDITOR_BROKER_ID: &str = "manual_editor";
pub(crate) const MANUAL_EDITOR_BROKER_NAME: &str = "Manual Quote Editor";

/// Which bars were asked for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BrokerBars {
    Seconds,
    Minutes,
    Days,
}

impl BrokerBars {
    fn text(self) -> &'static str {
        match self {
            Self::Seconds => "1s",
            Self::Minutes => "1m",
            Self::Days => "1d",
        }
    }
}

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

fn failed(error: rusqlite::Error) -> String {
    format!("Cannot use the list of what the broker was asked for: {error}")
}

fn has_table(connection: &Connection) -> Result<bool, String> {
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

/// What a broker was asked for already.
pub fn asked_period(
    connection: &Connection,
    broker: &str,
    exchange: &str,
    symbol: &str,
    bars: BrokerBars,
) -> Result<Option<AskedPeriod>, String> {
    if !has_table(connection)? {
        return Ok(None);
    }
    connection
        .query_row(
            "SELECT from_us, to_us FROM intraday_broker_history
             WHERE broker = ?1 AND exchange = ?2 AND symbol = ?3 AND bars = ?4",
            params![broker, exchange, symbol, bars.text()],
            |row| {
                Ok(AskedPeriod {
                    from_us: row.get(0)?,
                    to_us: row.get(1)?,
                })
            },
        )
        .optional()
        .map_err(failed)
}

/// Notes the whole period that a broker was asked for, after what it gave is
/// stored.
pub fn note_asked(
    connection: &Connection,
    owner: &DaysOwner,
    exchange: &str,
    symbol: &str,
    bars: BrokerBars,
    period: AskedPeriod,
) -> Result<(), String> {
    connection
        .execute_batch(
            "CREATE TABLE IF NOT EXISTS intraday_broker_history (
               broker TEXT NOT NULL,
               exchange TEXT NOT NULL,
               symbol TEXT NOT NULL,
               bars TEXT NOT NULL,
               from_us INTEGER NOT NULL,
               to_us INTEGER NOT NULL,
               broker_name TEXT NOT NULL,
               adjusted INTEGER NOT NULL,
               PRIMARY KEY (exchange, symbol, bars, broker)
             ) WITHOUT ROWID;",
        )
        .map_err(failed)?;
    let transaction = connection.unchecked_transaction().map_err(failed)?;
    if bars == BrokerBars::Days {
        // The days of one broker only.
        transaction
            .execute(
                "DELETE FROM intraday_broker_history
                 WHERE exchange = ?1 AND symbol = ?2 AND bars = '1d' AND broker <> ?3",
                params![exchange, symbol, owner.broker],
            )
            .map_err(failed)?;
    }
    transaction
        .execute(
            "INSERT OR REPLACE INTO intraday_broker_history
               (broker, exchange, symbol, bars, from_us, to_us, broker_name, adjusted)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                owner.broker,
                exchange,
                symbol,
                bars.text(),
                period.from_us,
                period.to_us,
                owner.name,
                owner.adjusted
            ],
        )
        .map_err(failed)?;
    transaction.commit().map_err(failed)
}

/// Forgets what was asked for a symbol whose intraday data was deleted.
pub(super) fn delete_broker_history(
    connection: &Connection,
    exchange: &str,
    symbol: &str,
) -> Result<(), String> {
    if has_table(connection)? {
        connection
            .execute(
                "DELETE FROM intraday_broker_history WHERE exchange = ?1 AND symbol = ?2",
                params![exchange, symbol],
            )
            .map_err(failed)?;
    }
    Ok(())
}

/// The stored days with newer ones after them. `came` begins some days before
/// the last stored one. `None` when these days are not the stored ones: then
/// the broker has adjusted its past, and all of it has to be loaded again.
pub fn joined_days(stored: &[DailyRecord], came: &[DailyRecord]) -> Option<Vec<DailyRecord>> {
    let (first, last) = (came.first()?.date, stored.last()?.date);
    let prices = |day: &DailyRecord| (day.date, day.open, day.high, day.low, day.close);
    let known = stored.iter().filter(|day| day.date >= first).map(prices);
    let again = came.iter().filter(|day| day.date <= last).map(prices);
    // The last stored day has to be among them.
    if !came.iter().any(|day| day.date == last) || !known.eq(again) {
        return None;
    }
    let newer = came.iter().filter(|day| day.date > last);
    Some(stored.iter().chain(newer).copied().collect())
}

/// Stores the daily bars of a broker as a whole, in place of those that are
/// there, notes the period that was asked for, and builds the symbol's built
/// daily file again. Without a bar, the stored ones stay.
///
/// The caller must not hold the price-store operation lock.
pub fn store_broker_days(
    database_folder: &Path,
    connection: &Connection,
    owner: &DaysOwner,
    (exchange, symbol): (&str, &str),
    days: &[DailyRecord],
    period: AskedPeriod,
    clock: &DailyBarClock,
) -> Result<BarRefreshReport, String> {
    with_refresh_lock(database_folder, connection, |store| {
        let path = broker_daily_path(database_folder, exchange, symbol)?;
        if days.is_empty() {
            // Those of another broker would get the wrong name.
            let there = broker_days_owner(database_folder, connection, exchange, symbol)?;
            if there.is_some_and(|there| there.broker != owner.broker) {
                fs::remove_file(&path)
                    .map_err(|error| format!("Cannot remove {}: {error}", path.display()))?;
            }
        } else {
            let bytes = encode_daily_file(symbol, exchange, TICK_CSV_PRICE_SCALE, days)?;
            let staged_file = store.staged_file("eod")?;
            write_synced_file(&staged_file, &bytes)?;
            if let Some(directory) = path.parent() {
                fs::create_dir_all(directory)
                    .map_err(|error| format!("Cannot create {}: {error}", directory.display()))?;
            }
            replace_file(&staged_file, &path)?;
        }
        note_asked(
            connection,
            owner,
            exchange,
            symbol,
            BrokerBars::Days,
            period,
        )?;
        let mut report = BarRefreshReport::default();
        store.refresh_daily(exchange, symbol, clock, &mut report)?;
        Ok(report)
    })
}

fn day_us_from_yyyymmdd(date: u32) -> Result<i64, String> {
    let year = i64::from(date / 10_000);
    let month = i64::from((date / 100) % 100);
    let day = i64::from(date % 100);
    if !(1..=9999).contains(&year) || !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return Err(format!("Invalid broker daily date {date}."));
    }
    Ok(days_from_civil(year, month, day) * MICROS_PER_DAY)
}

/// Reads the broker daily file for the Quote Editor even if its
/// `intraday_broker_history` owner row is missing.
pub(crate) fn read_broker_days_for_editor(
    database_folder: &Path,
    connection: &Connection,
    exchange: &str,
    symbol: &str,
) -> Result<Option<(Option<DaysOwner>, u32, Vec<DailyRecord>)>, String> {
    let path = broker_daily_path(database_folder, exchange, symbol)?;
    let bytes = match fs::read(&path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(format!("Cannot read {}: {error}", path.display())),
    };
    let (stored_symbol, stored_exchange, price_scale, records) = decode_daily_file(&bytes)
        .map_err(|error| {
            format!(
                "The broker daily file {} is damaged. {error}",
                path.display()
            )
        })?;
    if stored_symbol != symbol || stored_exchange != exchange {
        return Err(format!(
            "The broker daily file {} belongs to {stored_exchange}:{stored_symbol}, not {exchange}:{symbol}.",
            path.display()
        ));
    }
    let owner = broker_days_owner(database_folder, connection, exchange, symbol)?;
    Ok(Some((owner, price_scale, records)))
}

/// Atomically writes or removes the symbol's `broker_daily` file while preserving
/// any existing `bars = '1d'` owner row (or assigning `MANUAL_EDITOR_BROKER_ID`
/// when none exists), then refreshes `daily_built/`.
///
/// The caller must hold the refresh lock (`with_refresh_lock`).
pub(crate) fn save_broker_days_locked(
    store: &BarStore<'_>,
    database_folder: &Path,
    connection: &Connection,
    (exchange, symbol): (&str, &str),
    days: &[DailyRecord],
    price_scale: u32,
    clock: &DailyBarClock,
) -> Result<BarRefreshReport, String> {
    let path = broker_daily_path(database_folder, exchange, symbol)?;
    if days.is_empty() {
        match fs::remove_file(&path) {
            Ok(()) => {}
            Err(error) if error.kind() == ErrorKind::NotFound => {}
            Err(error) => return Err(format!("Cannot remove {}: {error}", path.display())),
        }
        let exchange_dir = storage_paths::directory(
            database_folder,
            &[INTRADAY_ROOT_DIR, BROKER_DAILY_DIR, exchange],
        )?;
        let _ = fs::remove_dir(&exchange_dir);
        let root_dir =
            storage_paths::directory(database_folder, &[INTRADAY_ROOT_DIR, BROKER_DAILY_DIR])?;
        let _ = fs::remove_dir(&root_dir);
        if has_table(connection)? {
            connection
                .execute(
                    "DELETE FROM intraday_broker_history
                     WHERE exchange = ?1 AND symbol = ?2 AND bars = '1d'",
                    params![exchange, symbol],
                )
                .map_err(failed)?;
        }
    } else {
        let first_us = day_us_from_yyyymmdd(days[0].date)?;
        let last_us = day_us_from_yyyymmdd(days[days.len() - 1].date)?
            .checked_add(MICROS_PER_DAY)
            .ok_or_else(|| "Broker daily date range overflows.".to_string())?;
        let existing_owner = broker_days_owner(database_folder, connection, exchange, symbol)?;
        let (owner, period) = match existing_owner {
            Some(owner) => {
                let period = match asked_period(
                    connection,
                    &owner.broker,
                    exchange,
                    symbol,
                    BrokerBars::Days,
                )? {
                    Some(existing_period) => AskedPeriod {
                        from_us: existing_period.from_us.min(first_us),
                        to_us: existing_period.to_us.max(last_us),
                    },
                    None => AskedPeriod {
                        from_us: first_us,
                        to_us: last_us,
                    },
                };
                (owner, period)
            }
            None => (
                DaysOwner {
                    broker: MANUAL_EDITOR_BROKER_ID.to_string(),
                    name: MANUAL_EDITOR_BROKER_NAME.to_string(),
                    adjusted: false,
                },
                AskedPeriod {
                    from_us: first_us,
                    to_us: last_us,
                },
            ),
        };
        let bytes = encode_daily_file(symbol, exchange, price_scale, days)?;
        let staged_file = store.staged_file("eod")?;
        write_synced_file(&staged_file, &bytes)?;
        if let Some(directory) = path.parent() {
            fs::create_dir_all(directory)
                .map_err(|error| format!("Cannot create {}: {error}", directory.display()))?;
        }
        replace_file(&staged_file, &path)?;
        note_asked(
            connection,
            &owner,
            exchange,
            symbol,
            BrokerBars::Days,
            period,
        )?;
    }
    let mut report = BarRefreshReport::default();
    store.refresh_daily(exchange, symbol, clock, &mut report)?;
    Ok(report)
}

#[cfg(test)]
#[path = "broker_daily_tests.rs"]
mod tests;
