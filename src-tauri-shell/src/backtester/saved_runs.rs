//! Saved backtest runs in `<database>/backtests/backtest_runs.sqlite` (Phase B6).
//!
//! - Created only on the first explicit Save command, never during a backtest run (Rule 12).
//! - Never placed in `cache/`, which may be deleted at any time.
//! - Unlike the disposable pattern scan cache, a damaged or newer-schema file is NEVER emptied
//!   or modified: every command inspects existing files read-only first, returns a clear error,
//!   and leaves the file byte-for-byte untouched.
//! - Saves at most `MAX_SAVED_TRADES` (200,000, decision E9) trades per run inside a single
//!   SQLite transaction; figures keep all trades and `saved_trades_cut` records any truncation.

use super::analytics::AnalyticsBuilder;
use super::contract::{
    codes, BacktestAnalyticsV1, BacktestComparisonV1, BacktestCompleteEventV1, BacktestErrorV1,
    BacktestRequestV1, CompareDeltasV1, CompareRunSideV1, OpenedSavedBacktestRunV1,
    SavedBacktestRunSummaryV1, SavedRunDeletedV1, SavedSymbolPageRequestV1,
    SavedTradePageRequestV1, SortDirectionV1, SymbolPageV1, SymbolResultV1, TradeFilterV1,
    TradePageV1, TradeRowV1, TradeSortByV1, TradeV1, CONTRACT_VERSION,
};
use super::job::{
    error, filter_and_page_symbols, filter_and_page_trades, KeptRun, KeptSymbolResult,
    MAX_PAGE_SIZE,
};
use crate::database::intraday_format::MICROS_PER_DAY;
use crate::database::open_read_only_connection_for_folder;
use crate::database::storage_paths::backtests_runs_path;
use chrono::{SecondsFormat, Utc};
use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// Decision E9: maximum trades persisted for a saved run. Figures still count all trades.
pub const MAX_SAVED_TRADES: usize = 200_000;
pub const SAVED_RUNS_SCHEMA_VERSION: u32 = 1;
const META_SCHEMA_VERSION: &str = "schema_version";
const REQUIRED_TABLES: &[&str] = &["meta", "runs", "run_symbols", "run_trades"];

static ID_COUNTER: AtomicU64 = AtomicU64::new(1);

fn next_saved_run_id() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let seq = ID_COUNTER.fetch_add(1, Ordering::Relaxed);
    format!("saved-{nanos}-{seq}")
}

/// Refuses requests whose `expected_database_path` does not match the active database folder.
pub(crate) fn verify_database_path(active: &Path, expected: &str) -> Result<(), BacktestErrorV1> {
    if expected.trim().is_empty() {
        return Err(error(
            codes::DATABASE_CHANGED,
            "The saved runs request has no database context.",
        ));
    }
    let active_canon = active.canonicalize().map_err(|err| {
        error(
            codes::DATABASE_UNAVAILABLE,
            format!("The active database folder cannot be checked: {err}"),
        )
    })?;
    let expected_canon = Path::new(expected).canonicalize().map_err(|err| {
        error(
            codes::DATABASE_CHANGED,
            format!("The expected database folder cannot be checked: {err}"),
        )
    })?;
    if active_canon != expected_canon {
        return Err(error(
            codes::DATABASE_CHANGED,
            "The active database has changed. Re-open the Backtester to use its saved runs.",
        ));
    }
    Ok(())
}

pub(super) fn runs_file_path(folder: &Path) -> Result<PathBuf, BacktestErrorV1> {
    backtests_runs_path(folder).map_err(|err| error(codes::FAILED, err))
}

fn damaged(detail: impl std::fmt::Display) -> BacktestErrorV1 {
    error(
        codes::SAVED_RUNS_DAMAGED,
        format!(
            "The saved runs file backtest_runs.sqlite is damaged and was left untouched: {detail}"
        ),
    )
}

fn newer_version(found: u32) -> BacktestErrorV1 {
    error(
        codes::SAVED_RUNS_NEWER,
        format!(
            "The saved runs file was created by a newer version of the application (schema {found}, \
             this build supports {SAVED_RUNS_SCHEMA_VERSION}) and was left untouched."
        ),
    )
}

/// Inspects an existing `backtest_runs.sqlite` strictly read-only so damaged or newer-schema
/// files are NEVER altered by a single byte (including SQLite journal header bytes).
pub(super) fn open_verified_read_only(path: &Path) -> Result<Connection, BacktestErrorV1> {
    let conn = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(damaged)?;
    conn.busy_timeout(Duration::from_secs(5)).map_err(damaged)?;
    let check: String = conn
        .query_row("PRAGMA quick_check(1)", [], |row| row.get(0))
        .map_err(damaged)?;
    if !check.eq_ignore_ascii_case("ok") {
        return Err(damaged(check));
    }
    for table in REQUIRED_TABLES {
        let exists: Option<i64> = conn
            .query_row(
                "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1",
                params![table],
                |row| row.get(0),
            )
            .optional()
            .map_err(damaged)?;
        if exists.is_none() {
            return Err(damaged(format!("missing table `{table}`")));
        }
    }
    let version_text: Option<String> = conn
        .query_row(
            "SELECT value FROM meta WHERE key = ?1",
            params![META_SCHEMA_VERSION],
            |row| row.get(0),
        )
        .optional()
        .map_err(damaged)?;
    let Some(version_text) = version_text else {
        return Err(damaged("missing schema_version in meta"));
    };
    let version: u32 = version_text
        .trim()
        .parse()
        .map_err(|_| damaged(format!("invalid schema_version `{version_text}`")))?;
    if version == 0 {
        return Err(damaged("schema_version is 0"));
    }
    if version > SAVED_RUNS_SCHEMA_VERSION {
        return Err(newer_version(version));
    }
    Ok(conn)
}

/// Opens an existing `backtest_runs.sqlite` for writing ONLY AFTER verifying it read-only,
/// or creates a brand-new database file inside `<folder>/backtests/` on the first Save.
fn open_for_write(path: &Path, create_if_missing: bool) -> Result<Connection, BacktestErrorV1> {
    if path.exists() {
        // Strictly validate read-only first so damaged/newer files are never touched byte-for-byte.
        let ro = open_verified_read_only(path)?;
        drop(ro);
        let conn = Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
        .map_err(|err| error(codes::FAILED, format!("Cannot open saved runs file: {err}")))?;
        conn.busy_timeout(Duration::from_secs(5)).map_err(|err| {
            error(
                codes::FAILED,
                format!("Cannot configure saved runs file: {err}"),
            )
        })?;
        conn.execute_batch("PRAGMA foreign_keys = ON;")
            .map_err(|err| error(codes::FAILED, format!("Cannot enable foreign keys: {err}")))?;
        return Ok(conn);
    }
    if !create_if_missing {
        return Err(error(
            codes::SAVED_RUN_NOT_FOUND,
            "This saved run does not exist.",
        ));
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|err| {
            error(
                codes::FAILED,
                format!("Cannot create backtests folder: {err}"),
            )
        })?;
    }
    let conn = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_WRITE
            | OpenFlags::SQLITE_OPEN_CREATE
            | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|err| {
        error(
            codes::FAILED,
            format!("Cannot create saved runs file: {err}"),
        )
    })?;
    conn.busy_timeout(Duration::from_secs(5)).map_err(|err| {
        error(
            codes::FAILED,
            format!("Cannot configure saved runs file: {err}"),
        )
    })?;
    initialize_schema(&conn)?;
    Ok(conn)
}

fn initialize_schema(conn: &Connection) -> Result<(), BacktestErrorV1> {
    conn.execute_batch(
        "PRAGMA foreign_keys = ON;
         CREATE TABLE IF NOT EXISTS meta (
             key TEXT PRIMARY KEY,
             value TEXT NOT NULL
         );
         CREATE TABLE IF NOT EXISTS runs (
             id TEXT PRIMARY KEY,
             name TEXT NOT NULL,
             note TEXT NOT NULL DEFAULT '',
             saved_at_utc TEXT NOT NULL,
             scope_text TEXT NOT NULL,
             engine_version INTEGER NOT NULL,
             last_price_date INTEGER,
             request_json TEXT NOT NULL,
             complete_json TEXT NOT NULL,
             saved_trades_count INTEGER NOT NULL,
             saved_trades_cut INTEGER NOT NULL
         );
         CREATE TABLE IF NOT EXISTS run_symbols (
             run_id TEXT NOT NULL,
             place INTEGER NOT NULL,
             exchange TEXT NOT NULL,
             symbol TEXT NOT NULL,
             calculated INTEGER NOT NULL DEFAULT 0,
             result_json TEXT NOT NULL,
             PRIMARY KEY (run_id, place),
             FOREIGN KEY (run_id) REFERENCES runs(id) ON DELETE CASCADE
         );
         CREATE TABLE IF NOT EXISTS run_trades (
             run_id TEXT NOT NULL,
             place INTEGER NOT NULL,
             exchange TEXT NOT NULL,
             symbol TEXT NOT NULL,
             built_bars INTEGER NOT NULL DEFAULT 0,
             trade_json TEXT NOT NULL,
             PRIMARY KEY (run_id, place),
             FOREIGN KEY (run_id) REFERENCES runs(id) ON DELETE CASCADE
         );
         CREATE INDEX IF NOT EXISTS idx_run_trades_run_symbol
             ON run_trades(run_id, exchange, symbol, place);",
    )
    .map_err(|err| {
        error(
            codes::FAILED,
            format!("Cannot initialize saved runs schema: {err}"),
        )
    })?;
    conn.execute(
        "INSERT OR IGNORE INTO meta (key, value) VALUES (?1, ?2)",
        params![META_SCHEMA_VERSION, SAVED_RUNS_SCHEMA_VERSION.to_string()],
    )
    .map_err(|err| {
        error(
            codes::FAILED,
            format!("Cannot write saved runs schema version: {err}"),
        )
    })?;
    Ok(())
}

/// Saves a completed (non-cancelled) `KeptRun` inside one SQLite transaction.
pub fn save_run_to_folder(
    folder: &Path,
    kept: &KeptRun,
    name: &str,
    note: Option<&str>,
    scope_text: &str,
) -> Result<SavedBacktestRunSummaryV1, BacktestErrorV1> {
    save_run_to_folder_with_hook(
        folder,
        kept,
        name,
        note,
        scope_text,
        MAX_SAVED_TRADES,
        |_| Ok(()),
    )
}

/// Internal save entry point with configurable trade limit and optional mid-transaction hook
/// for testing atomic rollback on mid-save failures.
pub(crate) fn save_run_to_folder_with_hook(
    folder: &Path,
    kept: &KeptRun,
    name: &str,
    note: Option<&str>,
    scope_text: &str,
    max_saved_trades: usize,
    mut after_symbols_hook: impl FnMut(&rusqlite::Transaction<'_>) -> Result<(), String>,
) -> Result<SavedBacktestRunSummaryV1, BacktestErrorV1> {
    if kept.cancelled {
        return Err(error(
            codes::REFUSED,
            "A cancelled backtest cannot be saved.",
        ));
    }
    let trimmed_name = name.trim();
    if trimmed_name.is_empty() {
        return Err(error(codes::REFUSED, "Give the saved run a name."));
    }
    let trimmed_note = note.unwrap_or("").trim().to_string();
    let trimmed_scope = scope_text.trim().to_string();
    let path = runs_file_path(folder)?;
    let mut conn = open_for_write(&path, true)?;

    let saved_id = next_saved_run_id();
    let saved_at_utc = Utc::now().to_rfc3339_opts(SecondsFormat::Secs, true);
    let last_price_date = kept
        .symbol_results
        .iter()
        .filter_map(|entry| entry.result.last_date)
        .max();

    let total_available: usize = kept.symbols.iter().map(|s| s.trades.len()).sum();
    let saved_trades_count = total_available.min(max_saved_trades);
    let saved_trades_cut =
        kept.complete.trade_count > saved_trades_count || kept.complete.trades_cut;

    let mut stored_complete = kept.complete.clone();
    stored_complete.kept_trades = saved_trades_count;
    stored_complete.trades_cut = saved_trades_cut;

    let request_json = serde_json::to_string(&kept.request)
        .map_err(|err| error(codes::FAILED, format!("Cannot serialize request: {err}")))?;
    let complete_json = serde_json::to_string(&stored_complete)
        .map_err(|err| error(codes::FAILED, format!("Cannot serialize run result: {err}")))?;

    let tx = conn.transaction().map_err(|err| {
        error(
            codes::FAILED,
            format!("Cannot start save transaction: {err}"),
        )
    })?;

    tx.execute(
        "INSERT INTO runs (
             id, name, note, saved_at_utc, scope_text, engine_version, last_price_date,
             request_json, complete_json, saved_trades_count, saved_trades_cut
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
        params![
            saved_id,
            trimmed_name,
            trimmed_note,
            saved_at_utc,
            trimmed_scope,
            i64::from(CONTRACT_VERSION),
            last_price_date.map(i64::from),
            request_json,
            complete_json,
            saved_trades_count as i64,
            i64::from(saved_trades_cut),
        ],
    )
    .map_err(|err| error(codes::FAILED, format!("Cannot insert saved run: {err}")))?;

    {
        let mut sym_stmt = tx
            .prepare(
                "INSERT INTO run_symbols (run_id, place, exchange, symbol, calculated, result_json)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            )
            .map_err(|err| {
                error(
                    codes::FAILED,
                    format!("Cannot prepare symbol insert: {err}"),
                )
            })?;
        for entry in &kept.symbol_results {
            let result_json = serde_json::to_string(&entry.result)
                .map_err(|err| error(codes::FAILED, format!("Cannot serialize symbol: {err}")))?;
            sym_stmt
                .execute(params![
                    saved_id,
                    entry.index as i64,
                    entry.result.exchange,
                    entry.result.symbol,
                    i64::from(entry.calculated),
                    result_json,
                ])
                .map_err(|err| error(codes::FAILED, format!("Cannot insert symbol row: {err}")))?;
        }
    }

    after_symbols_hook(&tx).map_err(|msg| error(codes::FAILED, msg))?;

    {
        let mut trade_stmt = tx
            .prepare(
                "INSERT INTO run_trades (run_id, place, exchange, symbol, built_bars, trade_json)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            )
            .map_err(|err| error(codes::FAILED, format!("Cannot prepare trade insert: {err}")))?;
        let mut place = 0_usize;
        'outer: for sym in &kept.symbols {
            for trade in &sym.trades {
                if place >= max_saved_trades {
                    break 'outer;
                }
                let trade_json = serde_json::to_string(trade).map_err(|err| {
                    error(codes::FAILED, format!("Cannot serialize trade: {err}"))
                })?;
                trade_stmt
                    .execute(params![
                        saved_id,
                        place as i64,
                        sym.target.exchange,
                        sym.target.symbol,
                        i64::from(sym.built_bars),
                        trade_json,
                    ])
                    .map_err(|err| {
                        error(codes::FAILED, format!("Cannot insert trade row: {err}"))
                    })?;
                place += 1;
            }
        }
    }

    tx.commit()
        .map_err(|err| error(codes::FAILED, format!("Cannot commit saved run: {err}")))?;

    Ok(summary_from_complete(
        saved_id,
        trimmed_name.to_string(),
        trimmed_note,
        saved_at_utc,
        trimmed_scope,
        CONTRACT_VERSION,
        last_price_date,
        &stored_complete,
        saved_trades_count,
        saved_trades_cut,
    ))
}

#[allow(clippy::too_many_arguments)]
fn summary_from_complete(
    id: String,
    name: String,
    note: String,
    saved_at_utc: String,
    scope_text: String,
    engine_version: u32,
    last_price_date: Option<u32>,
    complete: &BacktestCompleteEventV1,
    saved_trades_count: usize,
    saved_trades_cut: bool,
) -> SavedBacktestRunSummaryV1 {
    SavedBacktestRunSummaryV1 {
        id,
        name,
        note,
        saved_at_utc,
        scope_text,
        engine_version,
        last_price_date,
        price_label: complete.price_label.clone(),
        time_frame: complete.time_frame.clone(),
        trade_count: complete.trade_count,
        saved_trades_count,
        saved_trades_cut,
        closed_trades: complete.figures.closed_trades,
        total_profit: complete.figures.total_profit,
    }
}

/// Lists saved runs in `<folder>/backtests/backtest_runs.sqlite`, newest first.
/// Never creates the file if absent.
pub fn list_saved_runs_in_folder(
    folder: &Path,
) -> Result<Vec<SavedBacktestRunSummaryV1>, BacktestErrorV1> {
    let path = runs_file_path(folder)?;
    if !path.exists() {
        return Ok(Vec::new());
    }
    let conn = open_verified_read_only(&path)?;
    let mut stmt = conn
        .prepare(
            "SELECT id, name, note, saved_at_utc, scope_text, engine_version, last_price_date,
                    complete_json, saved_trades_count, saved_trades_cut
             FROM runs
             ORDER BY saved_at_utc DESC, rowid DESC",
        )
        .map_err(damaged)?;
    let rows = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, i64>(5)?,
                row.get::<_, Option<i64>>(6)?,
                row.get::<_, String>(7)?,
                row.get::<_, i64>(8)?,
                row.get::<_, i64>(9)?,
            ))
        })
        .map_err(damaged)?;
    let mut list = Vec::new();
    for row in rows {
        let (
            id,
            name,
            note,
            saved_at_utc,
            scope_text,
            engine_version,
            last_price_date,
            complete_json,
            saved_trades_count,
            saved_trades_cut,
        ) = row.map_err(damaged)?;
        let complete: BacktestCompleteEventV1 =
            serde_json::from_str(&complete_json).map_err(damaged)?;
        list.push(summary_from_complete(
            id,
            name,
            note,
            saved_at_utc,
            scope_text,
            engine_version as u32,
            last_price_date.map(|v| v as u32),
            &complete,
            saved_trades_count as usize,
            saved_trades_cut != 0,
        ));
    }
    Ok(list)
}

/// Opens a saved run and checks (read-only) whether the database now holds newer prices.
pub fn open_saved_run_in_folder(
    folder: &Path,
    saved_run_id: &str,
) -> Result<OpenedSavedBacktestRunV1, BacktestErrorV1> {
    let path = runs_file_path(folder)?;
    if !path.exists() {
        return Err(error(
            codes::SAVED_RUN_NOT_FOUND,
            "This saved run does not exist.",
        ));
    }
    let conn = open_verified_read_only(&path)?;
    let row = conn
        .query_row(
            "SELECT id, name, note, saved_at_utc, scope_text, engine_version, last_price_date,
                    request_json, complete_json, saved_trades_count, saved_trades_cut
             FROM runs
             WHERE id = ?1",
            params![saved_run_id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, i64>(5)?,
                    row.get::<_, Option<i64>>(6)?,
                    row.get::<_, String>(7)?,
                    row.get::<_, String>(8)?,
                    row.get::<_, i64>(9)?,
                    row.get::<_, i64>(10)?,
                ))
            },
        )
        .optional()
        .map_err(damaged)?;
    let Some((
        id,
        name,
        note,
        saved_at_utc,
        scope_text,
        engine_version,
        last_price_date,
        request_json,
        complete_json,
        saved_trades_count,
        saved_trades_cut,
    )) = row
    else {
        return Err(error(
            codes::SAVED_RUN_NOT_FOUND,
            "This saved run does not exist.",
        ));
    };
    let request: BacktestRequestV1 = serde_json::from_str(&request_json).map_err(damaged)?;
    let mut complete: BacktestCompleteEventV1 =
        serde_json::from_str(&complete_json).map_err(damaged)?;
    complete.kept_trades = saved_trades_count as usize;
    complete.trades_cut = saved_trades_cut != 0;
    let last_price_date = last_price_date.map(|v| v as u32);
    let summary = summary_from_complete(
        id,
        name,
        note,
        saved_at_utc,
        scope_text,
        engine_version as u32,
        last_price_date,
        &complete,
        saved_trades_count as usize,
        saved_trades_cut != 0,
    );

    let database_latest_price_date =
        read_main_db_latest_price_date(folder, complete.time_frame.is_some());
    let database_has_newer_prices = match (last_price_date, database_latest_price_date) {
        (Some(saved_last), Some(db_last)) => db_last > saved_last,
        _ => false,
    };

    Ok(OpenedSavedBacktestRunV1 {
        summary,
        request,
        complete,
        database_has_newer_prices,
        database_latest_price_date,
    })
}

/// Reads the newest price date in `market-data.sqlite3` strictly read-only. Never fails open.
fn read_main_db_latest_price_date(folder: &Path, is_intraday: bool) -> Option<u32> {
    let conn = open_read_only_connection_for_folder(folder).ok()?;
    if is_intraday {
        let max_us: Option<i64> = conn
            .query_row(
                "SELECT MAX(last_time_us) FROM intraday_partition_state",
                [],
                |row| row.get(0),
            )
            .optional()
            .ok()?
            .flatten();
        let us = max_us?;
        let days = us.div_euclid(MICROS_PER_DAY);
        let date = chrono::NaiveDate::from_ymd_opt(1970, 1, 1)?
            .checked_add_signed(chrono::Duration::days(days))?;
        return date.format("%Y%m%d").to_string().parse().ok();
    }
    let sync_max: Option<String> = conn
        .query_row(
            "SELECT MAX(last_trade_date) FROM adjusted_eod_sync_state
             WHERE last_trade_date IS NOT NULL AND TRIM(last_trade_date) <> ''",
            [],
            |row| row.get(0),
        )
        .optional()
        .ok()?
        .flatten();
    let raw_max: Option<String> = conn
        .query_row(
            "SELECT MAX(date) FROM eod_prices WHERE date IS NOT NULL AND TRIM(date) <> ''",
            [],
            |row| row.get(0),
        )
        .optional()
        .ok()?
        .flatten();
    let parse_iso = |text: String| -> Option<u32> {
        let digits: String = text.chars().filter(char::is_ascii_digit).collect();
        (digits.len() == 8).then(|| digits.parse().ok()).flatten()
    };
    [sync_max.and_then(parse_iso), raw_max.and_then(parse_iso)]
        .into_iter()
        .flatten()
        .max()
}

pub fn rename_saved_run_in_folder(
    folder: &Path,
    saved_run_id: &str,
    new_name: &str,
) -> Result<SavedBacktestRunSummaryV1, BacktestErrorV1> {
    let trimmed = new_name.trim();
    if trimmed.is_empty() {
        return Err(error(codes::REFUSED, "Give the saved run a name."));
    }
    let path = runs_file_path(folder)?;
    let mut conn = open_for_write(&path, false)?;
    let tx = conn.transaction().map_err(|err| {
        error(
            codes::FAILED,
            format!("Cannot start rename transaction: {err}"),
        )
    })?;
    let changed = tx
        .execute(
            "UPDATE runs SET name = ?1 WHERE id = ?2",
            params![trimmed, saved_run_id],
        )
        .map_err(|err| error(codes::FAILED, format!("Cannot rename saved run: {err}")))?;
    if changed == 0 {
        return Err(error(
            codes::SAVED_RUN_NOT_FOUND,
            "This saved run does not exist.",
        ));
    }
    tx.commit()
        .map_err(|err| error(codes::FAILED, format!("Cannot commit rename: {err}")))?;
    drop(conn);
    Ok(open_saved_run_in_folder(folder, saved_run_id)?.summary)
}

pub fn delete_saved_run_in_folder(
    folder: &Path,
    saved_run_id: &str,
) -> Result<SavedRunDeletedV1, BacktestErrorV1> {
    let path = runs_file_path(folder)?;
    if !path.exists() {
        return Ok(SavedRunDeletedV1 {
            saved_run_id: saved_run_id.to_string(),
            deleted: false,
        });
    }
    let mut conn = open_for_write(&path, false)?;
    let tx = conn.transaction().map_err(|err| {
        error(
            codes::FAILED,
            format!("Cannot start delete transaction: {err}"),
        )
    })?;
    let removed = tx
        .execute("DELETE FROM runs WHERE id = ?1", params![saved_run_id])
        .map_err(|err| error(codes::FAILED, format!("Cannot delete saved run: {err}")))?;
    tx.commit()
        .map_err(|err| error(codes::FAILED, format!("Cannot commit delete: {err}")))?;
    Ok(SavedRunDeletedV1 {
        saved_run_id: saved_run_id.to_string(),
        deleted: removed > 0,
    })
}

pub fn page_saved_symbols_in_folder(
    folder: &Path,
    request: &SavedSymbolPageRequestV1,
) -> Result<SymbolPageV1, BacktestErrorV1> {
    let path = runs_file_path(folder)?;
    if !path.exists() {
        return Err(error(
            codes::SAVED_RUN_NOT_FOUND,
            "This saved run does not exist.",
        ));
    }
    let conn = open_verified_read_only(&path)?;
    let exists: Option<i64> = conn
        .query_row(
            "SELECT 1 FROM runs WHERE id = ?1",
            params![request.saved_run_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(damaged)?;
    if exists.is_none() {
        return Err(error(
            codes::SAVED_RUN_NOT_FOUND,
            "This saved run does not exist.",
        ));
    }
    let mut stmt = conn
        .prepare(
            "SELECT place, calculated, result_json
             FROM run_symbols
             WHERE run_id = ?1
             ORDER BY place ASC",
        )
        .map_err(damaged)?;
    let rows = stmt
        .query_map(params![request.saved_run_id], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, String>(2)?,
            ))
        })
        .map_err(damaged)?;
    let mut symbols = Vec::new();
    for row in rows {
        let (place, calculated, result_json) = row.map_err(damaged)?;
        let result: SymbolResultV1 = serde_json::from_str(&result_json).map_err(damaged)?;
        symbols.push(KeptSymbolResult {
            index: place as usize,
            calculated: calculated != 0,
            result,
        });
    }
    Ok(filter_and_page_symbols(
        &request.saved_run_id,
        &symbols,
        request.filter.unwrap_or_default(),
        request.sort_by.unwrap_or_default(),
        request.direction.unwrap_or_default(),
        request.offset,
        request.limit,
        false,
    ))
}

pub fn page_saved_trades_in_folder(
    folder: &Path,
    request: &SavedTradePageRequestV1,
) -> Result<TradePageV1, BacktestErrorV1> {
    let path = runs_file_path(folder)?;
    if !path.exists() {
        return Err(error(
            codes::SAVED_RUN_NOT_FOUND,
            "This saved run does not exist.",
        ));
    }
    let conn = open_verified_read_only(&path)?;
    let run_meta: Option<(String, i64)> = conn
        .query_row(
            "SELECT complete_json, saved_trades_cut FROM runs WHERE id = ?1",
            params![request.saved_run_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(damaged)?;
    let Some((complete_json, saved_trades_cut)) = run_meta else {
        return Err(error(
            codes::SAVED_RUN_NOT_FOUND,
            "This saved run does not exist.",
        ));
    };
    let complete: BacktestCompleteEventV1 =
        serde_json::from_str(&complete_json).map_err(damaged)?;
    let filter = request.filter.clone().unwrap_or_default();
    let sort_by = request.sort_by.unwrap_or_default();
    let direction = request.direction.unwrap_or_default();
    let use_fast_sql = matches!(filter, TradeFilterV1::All)
        && sort_by == TradeSortByV1::Chronological
        && direction == SortDirectionV1::Asc;

    if !use_fast_sql {
        let rows: Vec<(String, String, i64, String)> = match &request.target {
            Some(target) => {
                let mut stmt = conn
                    .prepare(
                        "SELECT exchange, symbol, built_bars, trade_json
                         FROM run_trades
                         WHERE run_id = ?1 AND exchange = ?2 AND symbol = ?3
                         ORDER BY place ASC",
                    )
                    .map_err(damaged)?;
                let mapped = stmt
                    .query_map(
                        params![request.saved_run_id, target.exchange, target.symbol],
                        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
                    )
                    .map_err(damaged)?
                    .collect::<Result<Vec<_>, _>>()
                    .map_err(damaged)?;
                mapped
            }
            None => {
                let mut stmt = conn
                    .prepare(
                        "SELECT exchange, symbol, built_bars, trade_json
                         FROM run_trades
                         WHERE run_id = ?1
                         ORDER BY place ASC",
                    )
                    .map_err(damaged)?;
                let mapped = stmt
                    .query_map(params![request.saved_run_id], |row| {
                        Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
                    })
                    .map_err(damaged)?
                    .collect::<Result<Vec<_>, _>>()
                    .map_err(damaged)?;
                mapped
            }
        };
        let mut trade_rows = Vec::with_capacity(rows.len());
        for (exchange, symbol, built_bars, trade_json) in rows {
            let trade: TradeV1 = serde_json::from_str(&trade_json).map_err(damaged)?;
            trade_rows.push(TradeRowV1 {
                exchange,
                symbol,
                built_bars: built_bars != 0,
                trade,
            });
        }
        return Ok(filter_and_page_trades(
            &request.saved_run_id,
            &complete.price_label,
            trade_rows,
            &filter,
            sort_by,
            direction,
            request.offset,
            request.limit,
            saved_trades_cut != 0,
            false,
        ));
    }

    let limit = request.limit.clamp(1, MAX_PAGE_SIZE);

    let (total, rows): (usize, Vec<(String, String, i64, String)>) = match &request.target {
        Some(target) => {
            let total: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM run_trades
                     WHERE run_id = ?1 AND exchange = ?2 AND symbol = ?3",
                    params![request.saved_run_id, target.exchange, target.symbol],
                    |row| row.get(0),
                )
                .map_err(damaged)?;
            let mut stmt = conn
                .prepare(
                    "SELECT exchange, symbol, built_bars, trade_json
                     FROM run_trades
                     WHERE run_id = ?1 AND exchange = ?2 AND symbol = ?3
                     ORDER BY place ASC
                     LIMIT ?4 OFFSET ?5",
                )
                .map_err(damaged)?;
            let mapped = stmt
                .query_map(
                    params![
                        request.saved_run_id,
                        target.exchange,
                        target.symbol,
                        limit as i64,
                        request.offset as i64
                    ],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
                )
                .map_err(damaged)?
                .collect::<Result<Vec<_>, _>>()
                .map_err(damaged)?;
            (total as usize, mapped)
        }
        None => {
            let total: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM run_trades WHERE run_id = ?1",
                    params![request.saved_run_id],
                    |row| row.get(0),
                )
                .map_err(damaged)?;
            let mut stmt = conn
                .prepare(
                    "SELECT exchange, symbol, built_bars, trade_json
                     FROM run_trades
                     WHERE run_id = ?1
                     ORDER BY place ASC
                     LIMIT ?2 OFFSET ?3",
                )
                .map_err(damaged)?;
            let mapped = stmt
                .query_map(
                    params![request.saved_run_id, limit as i64, request.offset as i64],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
                )
                .map_err(damaged)?
                .collect::<Result<Vec<_>, _>>()
                .map_err(damaged)?;
            (total as usize, mapped)
        }
    };

    let mut trades = Vec::with_capacity(rows.len());
    for (exchange, symbol, built_bars, trade_json) in rows {
        let trade: TradeV1 = serde_json::from_str(&trade_json).map_err(damaged)?;
        trades.push(TradeRowV1 {
            exchange,
            symbol,
            built_bars: built_bars != 0,
            trade,
        });
    }

    Ok(TradePageV1 {
        run_id: request.saved_run_id.clone(),
        price_label: complete.price_label,
        total,
        offset: request.offset,
        trades,
        trades_cut: saved_trades_cut != 0,
        cancelled: false,
    })
}

/// Streams saved trades read-only from `run_trades` into [`AnalyticsBuilder`].
/// Legacy `schema_version = 1` runs lacking `maePct`/`mfePct` work cleanly with empty MAE/MFE.
pub fn get_saved_analytics_in_folder(
    folder: &Path,
    saved_run_id: &str,
) -> Result<BacktestAnalyticsV1, BacktestErrorV1> {
    let path = runs_file_path(folder)?;
    if !path.exists() {
        return Err(error(
            codes::SAVED_RUN_NOT_FOUND,
            "This saved run does not exist.",
        ));
    }
    let conn = open_verified_read_only(&path)?;
    let run_meta: Option<(String, i64)> = conn
        .query_row(
            "SELECT complete_json, saved_trades_cut FROM runs WHERE id = ?1",
            params![saved_run_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(damaged)?;
    let Some((complete_json, saved_trades_cut)) = run_meta else {
        return Err(error(
            codes::SAVED_RUN_NOT_FOUND,
            "This saved run does not exist.",
        ));
    };
    let complete: BacktestCompleteEventV1 =
        serde_json::from_str(&complete_json).map_err(damaged)?;
    let expected_mae_mfe: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM run_trades
             WHERE run_id = ?1
               AND json_extract(trade_json, '$.returnPct') IS NOT NULL
               AND json_extract(trade_json, '$.profit') IS NOT NULL
               AND json_extract(trade_json, '$.maePct') IS NOT NULL
               AND json_extract(trade_json, '$.mfePct') IS NOT NULL",
            params![saved_run_id],
            |row| row.get(0),
        )
        .map_err(damaged)?;
    let mut builder = AnalyticsBuilder::new(
        saved_run_id.to_string(),
        complete.time_frame.is_some(),
        expected_mae_mfe.max(0) as usize,
        saved_trades_cut != 0,
        false,
    );
    let mut stmt = conn
        .prepare(
            "SELECT exchange, symbol, trade_json
             FROM run_trades
             WHERE run_id = ?1
             ORDER BY place ASC",
        )
        .map_err(damaged)?;
    let rows = stmt
        .query_map(params![saved_run_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        })
        .map_err(damaged)?;
    for row in rows {
        let (exchange, symbol, trade_json) = row.map_err(damaged)?;
        let trade: TradeV1 = serde_json::from_str(&trade_json).map_err(damaged)?;
        builder.push(&exchange, &symbol, &trade);
    }
    Ok(builder.finish())
}

// --- A/B Comparison (Phase V2) -----------------------------------------------------------

/// Pure helper comparing two run sides (`B - A`) and emitting explicit compatibility warnings.
pub(crate) fn compare_runs(
    side_a: (
        String,
        bool,
        String,
        BacktestRequestV1,
        BacktestCompleteEventV1,
        BacktestAnalyticsV1,
    ),
    side_b: (
        String,
        bool,
        String,
        BacktestRequestV1,
        BacktestCompleteEventV1,
        BacktestAnalyticsV1,
    ),
) -> BacktestComparisonV1 {
    let (label_a, saved_a, scope_a, req_a, complete_a, analytics_a) = side_a;
    let (label_b, saved_b, scope_b, req_b, complete_b, analytics_b) = side_b;
    let mut warnings = Vec::new();
    let scope_diff =
        req_a.universe != req_b.universe || req_a.targets != req_b.targets || scope_a != scope_b;
    if scope_diff {
        warnings.push(format!(
            "Different symbol scopes: Run A is \"{scope_a}\", Run B is \"{scope_b}\"."
        ));
    }
    if complete_a.price_label != complete_b.price_label {
        warnings.push(format!(
            "Different price bases: Run A uses \"{}\", Run B uses \"{}\".",
            complete_a.price_label, complete_b.price_label
        ));
    }
    if req_a.from_date != req_b.from_date || req_a.to_date != req_b.to_date {
        warnings.push(format!(
            "Different date ranges: Run A ({:?} to {:?}) vs Run B ({:?} to {:?}).",
            req_a.from_date, req_a.to_date, req_b.from_date, req_b.to_date
        ));
    }
    if req_a.time_frame != req_b.time_frame || req_a.square_off_minute != req_b.square_off_minute {
        warnings.push(format!(
            "Different timeframes/square-off: Run A ({:?}, {:?}) vs Run B ({:?}, {:?}).",
            req_a.time_frame, req_a.square_off_minute, req_b.time_frame, req_b.square_off_minute
        ));
    }
    let div_a = req_a.rules.include_dividends.unwrap_or(false);
    let div_b = req_b.rules.include_dividends.unwrap_or(false);
    if div_a != div_b {
        warnings.push(format!(
            "Different dividend settings: Run A has dividends {}, Run B has dividends {}.",
            if div_a { "ON" } else { "OFF" },
            if div_b { "ON" } else { "OFF" }
        ));
    }
    if (req_a.rules.trade_amount - req_b.rules.trade_amount).abs() > 1e-9
        || (req_a.rules.cost_pct_per_side - req_b.rules.cost_pct_per_side).abs() > 1e-12
    {
        warnings.push(format!(
            "Different sizing/costs: Run A ({:.2} a trade, {:.4}%/side) vs Run B ({:.2} a trade, {:.4}%/side).",
            req_a.rules.trade_amount,
            req_a.rules.cost_pct_per_side,
            req_b.rules.trade_amount,
            req_b.rules.cost_pct_per_side
        ));
    }
    if complete_a.trades_cut || complete_b.trades_cut {
        warnings.push(
            "At least one run truncated its kept trade list; overlaid curves reflect kept trades only."
                .to_string(),
        );
    }
    if complete_a.cancelled || complete_b.cancelled {
        warnings.push(
            "At least one run was cancelled; results are partial and not directly comparable."
                .to_string(),
        );
    }
    let opt_diff = |a: Option<f64>, b: Option<f64>| match (a, b) {
        (Some(x), Some(y)) => Some(y - x),
        _ => None,
    };
    let (ra, rb) = (complete_a.figures.rates, complete_b.figures.rates);
    let deltas = CompareDeltasV1 {
        closed_trades_delta: complete_b.figures.closed_trades as i64
            - complete_a.figures.closed_trades as i64,
        total_profit_delta: complete_b.figures.total_profit - complete_a.figures.total_profit,
        win_rate_pct_delta: match (ra, rb) {
            (Some(a), Some(b)) => Some(b.win_rate_pct - a.win_rate_pct),
            _ => None,
        },
        expectancy_pct_delta: match (ra, rb) {
            (Some(a), Some(b)) => Some(b.expectancy_pct - a.expectancy_pct),
            _ => None,
        },
        largest_fall_delta: match (ra, rb) {
            (Some(a), Some(b)) => Some(b.largest_fall - a.largest_fall),
            _ => None,
        },
        profit_factor_delta: match (ra, rb) {
            (Some(a), Some(b)) => opt_diff(a.profit_factor, b.profit_factor),
            _ => None,
        },
        payoff_ratio_delta: match (ra, rb) {
            (Some(a), Some(b)) => opt_diff(a.payoff_ratio, b.payoff_ratio),
            _ => None,
        },
        median_return_pct_delta: match (ra, rb) {
            (Some(a), Some(b)) => opt_diff(a.median_return_pct, b.median_return_pct),
            _ => None,
        },
        sqn_delta: match (ra, rb) {
            (Some(a), Some(b)) => opt_diff(a.sqn, b.sqn),
            _ => None,
        },
    };
    let make_side = |label: String,
                     is_saved: bool,
                     scope_text: String,
                     req: BacktestRequestV1,
                     complete: BacktestCompleteEventV1,
                     analytics: BacktestAnalyticsV1| CompareRunSideV1 {
        label,
        run_id: complete.run_id,
        is_saved,
        scope_text,
        price_label: complete.price_label,
        time_frame: complete.time_frame,
        square_off_minute: complete.square_off_minute,
        from_date: req.from_date,
        to_date: req.to_date,
        include_dividends: req.rules.include_dividends.unwrap_or(false),
        trade_count: complete.trade_count,
        kept_trades: complete.kept_trades,
        trades_cut: complete.trades_cut,
        figures: complete.figures,
        analytics,
    };
    BacktestComparisonV1 {
        run_a: make_side(label_a, saved_a, scope_a, req_a, complete_a, analytics_a),
        run_b: make_side(label_b, saved_b, scope_b, req_b, complete_b, analytics_b),
        deltas,
        compatibility_warnings: warnings,
    }
}

/// Loads a saved run (strictly read-only) for A/B comparison.
pub(super) fn load_saved_run_for_compare(
    folder: &Path,
    saved_run_id: &str,
) -> Result<
    (
        String,
        bool,
        String,
        BacktestRequestV1,
        BacktestCompleteEventV1,
        BacktestAnalyticsV1,
    ),
    BacktestErrorV1,
> {
    let opened = open_saved_run_in_folder(folder, saved_run_id)?;
    let analytics = get_saved_analytics_in_folder(folder, saved_run_id)?;
    let mut complete = opened.complete;
    complete.run_id = opened.summary.id;
    Ok((
        opened.summary.name,
        true,
        opened.summary.scope_text,
        opened.request,
        complete,
        analytics,
    ))
}

/// Compares two saved runs read-only without touching `market-data.sqlite3` or `backtest_runs.sqlite`.
pub fn compare_saved_runs_in_folder(
    folder: &Path,
    run_id_a: &str,
    run_id_b: &str,
) -> Result<BacktestComparisonV1, BacktestErrorV1> {
    let side_a = load_saved_run_for_compare(folder, run_id_a)?;
    let side_b = load_saved_run_for_compare(folder, run_id_b)?;
    Ok(compare_runs(side_a, side_b))
}
