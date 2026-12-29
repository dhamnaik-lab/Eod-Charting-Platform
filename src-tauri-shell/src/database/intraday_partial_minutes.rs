// The minutes of which a live feed saw only a part: the one in which a symbol
// got its first price after Connect, and the last one before the feed ended or
// broke off.
//
// Plan: docs/plans/2026-12-28_IST_BROKER_BACKFILL_PLAN.md, rule 6.
//
// A bar built from such ticks is only a part of the real one. So a bar that
// was imported or came from the broker is used for such a minute, and not the
// one from ticks. Without a row here, a bar built from ticks always counts. A
// row stays, because the bars of a month are built again from its ticks later.

use std::collections::BTreeSet;

use rusqlite::{params, Connection};

use super::intraday_format::MICROS_PER_MINUTE;

fn has_table(connection: &Connection) -> Result<bool, String> {
    connection
        .query_row(
            "SELECT EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'intraday_partial_minutes')",
            [],
            |row| row.get(0),
        )
        .map_err(failed)
}

fn failed(error: rusqlite::Error) -> String {
    format!("Cannot use the list of minutes that the feed saw a part of: {error}")
}

/// Notes the minute of each time, as `(exchange, symbol, time)`. Noting one
/// again changes nothing.
pub(super) fn note_partial_minutes(
    connection: &Connection,
    times: &[(&str, &str, i64)],
) -> Result<(), String> {
    if times.is_empty() {
        return Ok(());
    }
    connection
        .execute_batch(
            "CREATE TABLE IF NOT EXISTS intraday_partial_minutes (
               exchange TEXT NOT NULL,
               symbol TEXT NOT NULL,
               start_us INTEGER NOT NULL,
               PRIMARY KEY (exchange, symbol, start_us)
             ) WITHOUT ROWID;",
        )
        .map_err(failed)?;
    let transaction = connection.unchecked_transaction().map_err(failed)?;
    {
        let mut insert = transaction
            .prepare(
                "INSERT OR IGNORE INTO intraday_partial_minutes (exchange, symbol, start_us)
                 VALUES (?1, ?2, ?3)",
            )
            .map_err(failed)?;
        for (exchange, symbol, time_us) in times {
            let start_us = time_us.div_euclid(MICROS_PER_MINUTE) * MICROS_PER_MINUTE;
            insert
                .execute(params![exchange, symbol, start_us])
                .map_err(failed)?;
        }
    }
    transaction.commit().map_err(failed)
}

/// The starts of these minutes between two times, the end not included.
pub(super) fn partial_minutes(
    connection: &Connection,
    exchange: &str,
    symbol: &str,
    start_us: i64,
    end_us: i64,
) -> Result<BTreeSet<i64>, String> {
    if !has_table(connection)? {
        return Ok(BTreeSet::new());
    }
    connection
        .prepare_cached(
            "SELECT start_us FROM intraday_partial_minutes
             WHERE exchange = ?1 AND symbol = ?2 AND start_us >= ?3 AND start_us < ?4",
        )
        .and_then(|mut select| {
            select
                .query_map(params![exchange, symbol, start_us, end_us], |row| {
                    row.get(0)
                })?
                .collect()
        })
        .map_err(failed)
}

/// Forgets those of a symbol whose intraday data was deleted.
pub(super) fn delete_partial_minutes(
    connection: &Connection,
    exchange: &str,
    symbol: &str,
) -> Result<(), String> {
    if has_table(connection)? {
        connection
            .execute(
                "DELETE FROM intraday_partial_minutes WHERE exchange = ?1 AND symbol = ?2",
                params![exchange, symbol],
            )
            .map_err(failed)?;
    }
    Ok(())
}
