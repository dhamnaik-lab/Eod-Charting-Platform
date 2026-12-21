//! Resilience rules for the derived adjusted store (CA-03).
//!
//! Everything here is about the derived `<db>/eod_adjusted/` mirror and its
//! bookkeeping rows. Nothing here reads or writes raw `<db>/eod_data/`
//! quotations, corporate-action ledger rows or approval receipts.
use std::path::{Path, PathBuf};

use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::super::eod_data::read_time_mapping;
use super::super::AppResult;

pub(super) const LAST_SYNC_ISSUES_KEY: &str = "adjusted_eod_last_sync_issues_v1";
pub(super) const PENDING_REFRESH_KEY: &str = "adjusted_eod_pending_refresh_v1";
/// Stored lists are bounded so one bad run cannot grow the settings row.
pub(super) const MAX_STORED_ISSUES: usize = 200;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum FailureClass {
    /// The whole run is unsafe to continue: disk, writer ownership or database.
    SharedInfrastructure,
    /// This instrument needs an owner review before it can be adjusted.
    Blocked,
    /// This instrument failed for a reason of its own; others may continue.
    Instrument,
}

/// Classify one error message. Unknown messages are instrument failures, so
/// one bad instrument never stops the rest of the run.
pub(super) fn classify(error: &str) -> FailureClass {
    let text = error.to_ascii_lowercase();
    const SHARED: [&str; 17] = [
        "no space left",
        "not enough space",
        "os error 28",
        "os error 112",
        "os error 39",
        "database or disk is full",
        "disk i/o error",
        "readonly database",
        "read-only database",
        "database is locked",
        "writer ownership",
        "unable to lock database use",
        "price store coordination",
        "canonical price store",
        "pending canonical mutations",
        "incorrect database",
        "adjusted eod store folder is unavailable",
    ];
    if SHARED.iter().any(|needle| text.contains(needle)) {
        return FailureClass::SharedInfrastructure;
    }
    const BLOCKED: [&str; 6] = [
        "conflict",
        "ambiguous",
        "mixed histor",
        "needs review",
        "disputed",
        "quarantine",
    ];
    if BLOCKED.iter().any(|needle| text.contains(needle)) {
        return FailureClass::Blocked;
    }
    FailureClass::Instrument
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AdjustedEodInstrumentIssue {
    pub exchange: String,
    pub symbol: String,
    /// `BLOCKED` or `FAILED`.
    pub state: String,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AdjustedEodLastSyncIssues {
    pub recorded_at_utc: String,
    pub mode: String,
    pub stopped_early: bool,
    pub stop_reason: Option<String>,
    pub blocked_count: u32,
    pub failed_count: u32,
    pub not_processed_count: u32,
    pub issues: Vec<AdjustedEodInstrumentIssue>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AdjustedEodPendingRefresh {
    pub exchange: String,
    pub symbol: String,
    pub reason: String,
    pub recorded_at_utc: String,
}

/// Checks that hold for the whole run, verified before the first write and
/// again before each instrument.
pub(super) struct SharedGuard {
    root: PathBuf,
    database_file: Option<PathBuf>,
}

impl SharedGuard {
    /// Refuses a connection that is not the database stored in `folder`.
    pub(super) fn begin(folder: &Path, root: &Path, connection: &Connection) -> AppResult<Self> {
        let main_file: Option<String> = connection
            .query_row(
                "SELECT file FROM pragma_database_list WHERE name = 'main'",
                [],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| error.to_string())?
            .flatten();
        // The expected file comes from the same manifest-aware resolver that
        // opens the database. The check applies only when both paths can be
        // resolved, so an unusual path never blocks a correct database.
        let expected = super::super::connection_registry::load_database_file_info(folder)
            .ok()
            .and_then(|(_, file)| std::fs::canonicalize(file).ok());
        let database_file = match main_file.filter(|file: &String| !file.is_empty()) {
            // An in-memory connection has no file to compare.
            None => None,
            Some(file) => {
                let actual = std::fs::canonicalize(&file).ok();
                if let (Some(actual), Some(expected)) = (&actual, &expected) {
                    if actual != expected {
                        return Err(
                            "Incorrect database: the open connection does not belong to the database folder being synchronized. Nothing was written."
                                .to_string(),
                        );
                    }
                }
                actual
            }
        };
        Ok(Self {
            root: root.to_path_buf(),
            database_file,
        })
    }

    pub(super) fn check(&self) -> AppResult<()> {
        if !self.root.is_dir() {
            return Err("Adjusted EOD store folder is unavailable.".to_string());
        }
        if let Some(file) = &self.database_file {
            if !file.is_file() {
                return Err(
                    "Incorrect database: the database file is no longer at its original location."
                        .to_string(),
                );
            }
        }
        failpoint::shared()
    }
}

/// Version of the reviewed read-time routing for one instrument, or `None`
/// when no mapping is stored. `None` keeps every existing fingerprint as it was.
pub(super) fn routing_version(
    connection: &Connection,
    exchange: &str,
    symbol: &str,
) -> Option<String> {
    let raw: String = connection
        .query_row(
            "SELECT value FROM settings WHERE key = ?",
            [read_time_mapping::key(exchange, symbol)],
            |row| row.get(0),
        )
        .ok()?;
    Some(format!("{:x}", Sha256::digest(raw.as_bytes())))
}

/// Fold the routing version into a fingerprint. Without a mapping the
/// fingerprint is returned unchanged.
pub(super) fn with_routing(fingerprint: String, routing: Option<&str>) -> String {
    match routing {
        None => fingerprint,
        Some(version) => {
            let mut hasher = Sha256::new();
            hasher.update(b"ca03-routing-v1");
            hasher.update([0]);
            hasher.update(fingerprint.as_bytes());
            hasher.update([0]);
            hasher.update(version.as_bytes());
            format!("{:x}", hasher.finalize())
        }
    }
}

fn read_json<T: for<'de> Deserialize<'de>>(connection: &Connection, key: &str) -> Option<T> {
    let raw: String = connection
        .query_row("SELECT value FROM settings WHERE key = ?", [key], |row| {
            row.get(0)
        })
        .ok()?;
    serde_json::from_str(&raw).ok()
}

fn write_json<T: Serialize>(connection: &Connection, key: &str, value: &T) -> AppResult<()> {
    let raw = serde_json::to_string(value).map_err(|error| error.to_string())?;
    connection
        .execute(
            "INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)",
            rusqlite::params![key, raw],
        )
        .map_err(|error| error.to_string())?;
    Ok(())
}

pub(super) fn load_last_sync_issues(connection: &Connection) -> Option<AdjustedEodLastSyncIssues> {
    read_json(connection, LAST_SYNC_ISSUES_KEY)
}

pub(super) fn store_last_sync_issues(
    connection: &Connection,
    issues: &AdjustedEodLastSyncIssues,
) -> AppResult<()> {
    let mut bounded = issues.clone();
    bounded.issues.truncate(MAX_STORED_ISSUES);
    write_json(connection, LAST_SYNC_ISSUES_KEY, &bounded)
}

pub(super) fn load_pending_refresh(connection: &Connection) -> Vec<AdjustedEodPendingRefresh> {
    read_json(connection, PENDING_REFRESH_KEY).unwrap_or_default()
}

/// Record or clear one pending refresh. Clearing an absent entry writes nothing.
pub(super) fn set_pending_refresh(
    connection: &Connection,
    exchange: &str,
    symbol: &str,
    failure: Option<&str>,
) -> AppResult<()> {
    let mut pending = load_pending_refresh(connection);
    let before = pending.clone();
    pending.retain(|item| !(item.exchange == exchange && item.symbol == symbol));
    if let Some(reason) = failure {
        pending.push(AdjustedEodPendingRefresh {
            exchange: exchange.to_string(),
            symbol: symbol.to_string(),
            reason: reason.to_string(),
            recorded_at_utc: now_utc(connection),
        });
        pending.sort_by(|left, right| {
            left.exchange
                .cmp(&right.exchange)
                .then(left.symbol.cmp(&right.symbol))
        });
        if pending.len() > MAX_STORED_ISSUES {
            pending.truncate(MAX_STORED_ISSUES);
        }
    }
    let unchanged = pending.len() == before.len()
        && pending.iter().zip(before.iter()).all(|(left, right)| {
            left.exchange == right.exchange
                && left.symbol == right.symbol
                && left.reason == right.reason
        });
    if unchanged {
        return Ok(());
    }
    write_json(connection, PENDING_REFRESH_KEY, &pending)
}

pub(super) fn now_utc(connection: &Connection) -> String {
    connection
        .query_row("SELECT strftime('%Y-%m-%dT%H:%M:%SZ','now')", [], |row| {
            row.get(0)
        })
        .unwrap_or_default()
}

/// Test-only failure injection. In a normal build both hooks do nothing.
pub(super) mod failpoint {
    use super::AppResult;

    #[cfg(test)]
    thread_local! {
        static WRITE: std::cell::RefCell<Option<Box<dyn Fn(&str, &str) -> Option<String>>>> =
            const { std::cell::RefCell::new(None) };
        static SHARED: std::cell::RefCell<Option<Box<dyn Fn() -> Option<String>>>> =
            const { std::cell::RefCell::new(None) };
    }

    #[cfg(test)]
    pub(crate) fn set_write(hook: Option<Box<dyn Fn(&str, &str) -> Option<String>>>) {
        WRITE.with(|cell| *cell.borrow_mut() = hook);
    }

    #[cfg(test)]
    pub(crate) fn set_shared(hook: Option<Box<dyn Fn() -> Option<String>>>) {
        SHARED.with(|cell| *cell.borrow_mut() = hook);
    }

    #[cfg(test)]
    pub(in super::super) fn before_write(exchange: &str, symbol: &str) -> AppResult<()> {
        match WRITE.with(|cell| {
            cell.borrow()
                .as_ref()
                .and_then(|hook| hook(exchange, symbol))
        }) {
            Some(error) => Err(error),
            None => Ok(()),
        }
    }

    #[cfg(not(test))]
    #[inline]
    pub(in super::super) fn before_write(_exchange: &str, _symbol: &str) -> AppResult<()> {
        Ok(())
    }

    #[cfg(test)]
    pub(super) fn shared() -> AppResult<()> {
        match SHARED.with(|cell| cell.borrow().as_ref().and_then(|hook| hook())) {
            Some(error) => Err(error),
            None => Ok(()),
        }
    }

    #[cfg(not(test))]
    #[inline]
    pub(super) fn shared() -> AppResult<()> {
        Ok(())
    }
}
