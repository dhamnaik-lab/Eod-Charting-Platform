//! Disposable per-database Market Movers summary cache.
//!
//! Stored at `<db>/cache/market_movers_cache.sqlite`. Never touches `eod_data/`,
//! `eod_adjusted/`, `intraday/daily_built/`, or the core database. Deleting it
//! loses nothing except speed.
//!
//! Follows the exact security and corruption-recovery pattern of
//! `pattern_scan_cache.rs`:
//! - Rejects symlinks and Windows reparse points via `storage_paths`.
//! - Stores `schema_version` and canonical `database_identity`, so a copied
//!   database folder starts empty.
//! - Validates entries against a live composite `database_revision`.
//! - Keeps at most `MAX_CACHED_SNAPSHOTS` entries with LRU eviction.
//! - Any corruption or SQLite error deletes and recreates the sidecar as a miss.

use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::time::{Duration, UNIX_EPOCH};

use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use sha2::{Digest, Sha256};

use super::eod_binary_state::BinaryStateIndex;
use super::storage_paths;
use super::{AppResult, DbStats};

const CACHE_DIRECTORY: &str = "cache";
const CACHE_FILE: &str = "market_movers_cache.sqlite";
const CACHE_SCHEMA_VERSION: &str = "2";
const META_SCHEMA_VERSION: &str = "schema_version";
const META_DATABASE_IDENTITY: &str = "database_identity";
const RECOVERY_ROOT: &str = "bhavcopy_recovery";
const RECOVERY_SESSIONS: &str = "sessions";

/// Maximum cached `(basis, as_of_date)` snapshots retained per database.
pub const MAX_CACHED_SNAPSHOTS: usize = 8;

/// Computes the deterministic cache key for `(basis, as_of_date)`.
pub(crate) fn compute_cache_key(basis: &str, as_of_date: Option<&str>) -> String {
    let mut hasher = Sha256::new();
    hasher.update(basis.trim().to_ascii_lowercase().as_bytes());
    hasher.update(b"|");
    hasher.update(as_of_date.unwrap_or("LATEST").trim().as_bytes());
    format!("{:x}", hasher.finalize())
}

/// Computes the canonical folder identity string used to isolate copied folders.
pub(crate) fn database_identity(folder: &Path) -> AppResult<String> {
    let canonical = folder.canonicalize().map_err(|error| error.to_string())?;
    Ok(canonical.to_string_lossy().to_string())
}

/// Computes the live composite `database_revision` SHA-256 covering:
/// - canonical `database_identity` + main SQLite file size/mtime
/// - `db_stats` (`date_to`, `symbol_count`, `bar_count`)
/// - `corporate_actions` rows/factors/dates (canonical adjusted basis depends on approved CAs)
/// - `adjusted_eod_sync_state` aggregate
/// - `eod_binary_state` sidecar signature + `bhavcopy_recovery/sessions` manifest state
/// - `read_time_date_map_v1:%` settings rows
/// - `intraday_partition_state` aggregate (when table exists)
pub(crate) fn compute_database_revision(
    folder: &Path,
    db_file: &Path,
    connection: &Connection,
    db_stats: &DbStats,
) -> AppResult<String> {
    let mut hasher = Sha256::new();
    hasher.update(b"market-movers-rev-v1\0");

    let identity = database_identity(folder)?;
    hash_str(&mut hasher, &identity);

    if let Ok(meta) = fs::metadata(db_file) {
        hasher.update(meta.len().to_le_bytes());
        hasher.update(modified_nanos(&meta).to_le_bytes());
    } else {
        hasher.update(b"no-db-file\0");
    }

    hash_str(&mut hasher, db_stats.date_to.as_deref().unwrap_or(""));
    hasher.update(db_stats.symbol_count.to_le_bytes());
    hasher.update(db_stats.bar_count.to_le_bytes());

    hash_corporate_actions(&mut hasher, connection);
    hash_adjusted_sync_state(&mut hasher, connection);
    hash_binary_state_sidecar(&mut hasher, folder);
    hash_recovery_journal_sessions(&mut hasher, folder);
    hash_read_time_mappings(&mut hasher, connection);
    hash_intraday_partition_state(&mut hasher, connection);

    Ok(format!("{:x}", hasher.finalize()))
}

fn hash_str(hasher: &mut Sha256, value: &str) {
    hasher.update((value.len() as u64).to_le_bytes());
    hasher.update(value.as_bytes());
    hasher.update([0]);
}

fn modified_nanos(meta: &fs::Metadata) -> i128 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_nanos() as i128)
        .unwrap_or(0)
}

fn hash_corporate_actions(hasher: &mut Sha256, connection: &Connection) {
    hasher.update(b"|ca|");
    // Hash all relevant columns ordered by id so edits, additions, or revocations
    // immediately invalidate adjusted-basis snapshots even when row count is unchanged.
    let result = connection.prepare(
        "SELECT id, effective_date, action_type, factor, adjust_volume, COALESCE(source, '')
         FROM corporate_actions
         ORDER BY id ASC",
    );
    let Ok(mut stmt) = result else {
        hasher.update(b"missing");
        return;
    };
    let Ok(rows) = stmt.query_map([], |row| {
        Ok((
            row.get::<_, i64>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, f64>(3)?,
            row.get::<_, i64>(4)?,
            row.get::<_, String>(5)?,
        ))
    }) else {
        hasher.update(b"err");
        return;
    };
    let mut count = 0u64;
    for row in rows.flatten() {
        count += 1;
        hasher.update(row.0.to_le_bytes());
        hash_str(hasher, &row.1);
        hash_str(hasher, &row.2);
        hasher.update(row.3.to_bits().to_le_bytes());
        hasher.update(row.4.to_le_bytes());
        hash_str(hasher, &row.5);
    }
    hasher.update(count.to_le_bytes());
}

fn hash_adjusted_sync_state(hasher: &mut Sha256, connection: &Connection) {
    hasher.update(b"|adj|");
    let row = connection.query_row(
        "SELECT COUNT(*), COALESCE(MAX(synced_at_utc), ''), COALESCE(SUM(bar_count), 0), COALESCE(SUM(file_size), 0)
         FROM adjusted_eod_sync_state",
        [],
        |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i64>(2)?,
                row.get::<_, i64>(3)?,
            ))
        },
    );
    match row {
        Ok((count, max_ts, sum_bars, sum_size)) => {
            hasher.update(count.to_le_bytes());
            hash_str(hasher, &max_ts);
            hasher.update(sum_bars.to_le_bytes());
            hasher.update(sum_size.to_le_bytes());
        }
        Err(_) => hasher.update(b"missing"),
    }
}

fn hash_binary_state_sidecar(hasher: &mut Sha256, folder: &Path) {
    hasher.update(b"|binstate|");
    let path = BinaryStateIndex::sidecar_path_for(folder);
    let Ok(meta) = fs::metadata(&path) else {
        hasher.update(b"none");
        return;
    };
    hasher.update(meta.len().to_le_bytes());
    hasher.update(modified_nanos(&meta).to_le_bytes());
    let Ok(conn) = Connection::open_with_flags(
        &path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    ) else {
        hasher.update(b"unreadable");
        return;
    };
    let _ = conn.busy_timeout(Duration::from_secs(2));
    if let Ok((schema_ver, gen)) = conn.query_row(
        "SELECT schema_version, index_generation FROM eod_binary_state_meta WHERE id = 1",
        [],
        |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?)),
    ) {
        hasher.update(schema_ver.to_le_bytes());
        hasher.update(gen.to_le_bytes());
    }
    if let Ok((count, max_updated, max_mtime, sum_len, sum_records, max_gen)) = conn.query_row(
        "SELECT COUNT(*),
                COALESCE(MAX(updated_at), ''),
                COALESCE(MAX(file_mtime_ns), 0),
                COALESCE(SUM(file_length), 0),
                COALESCE(SUM(record_count), 0),
                COALESCE(MAX(state_generation), 0)
         FROM eod_binary_state",
        [],
        |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i64>(2)?,
                row.get::<_, i64>(3)?,
                row.get::<_, i64>(4)?,
                row.get::<_, i64>(5)?,
            ))
        },
    ) {
        hasher.update(count.to_le_bytes());
        hash_str(hasher, &max_updated);
        hasher.update(max_mtime.to_le_bytes());
        hasher.update(sum_len.to_le_bytes());
        hasher.update(sum_records.to_le_bytes());
        hasher.update(max_gen.to_le_bytes());
    }
}

fn hash_recovery_journal_sessions(hasher: &mut Sha256, folder: &Path) {
    hasher.update(b"|journal|");
    let sessions_dir = folder.join(RECOVERY_ROOT).join(RECOVERY_SESSIONS);
    let Ok(entries) = fs::read_dir(&sessions_dir) else {
        hasher.update(b"none");
        return;
    };
    let mut items: Vec<(String, u64, i128)> = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        let manifest_path = entry.path().join("manifest.json");
        let (len, mtime) = fs::metadata(&manifest_path)
            .map(|m| (m.len(), modified_nanos(&m)))
            .unwrap_or((0, 0));
        items.push((name, len, mtime));
    }
    items.sort();
    hasher.update((items.len() as u64).to_le_bytes());
    for (name, len, mtime) in items {
        hash_str(hasher, &name);
        hasher.update(len.to_le_bytes());
        hasher.update(mtime.to_le_bytes());
    }
}

fn hash_read_time_mappings(hasher: &mut Sha256, connection: &Connection) {
    hasher.update(b"|rtm|");
    let Ok(mut stmt) = connection.prepare(
        "SELECT key, value FROM settings WHERE key LIKE 'read_time_date_map_v1:%' ORDER BY key ASC",
    ) else {
        hasher.update(b"missing");
        return;
    };
    let Ok(rows) = stmt.query_map([], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
    }) else {
        hasher.update(b"err");
        return;
    };
    let mut count = 0u64;
    for row in rows.flatten() {
        count += 1;
        hash_str(hasher, &row.0);
        hash_str(hasher, &row.1);
    }
    hasher.update(count.to_le_bytes());
}

fn hash_intraday_partition_state(hasher: &mut Sha256, connection: &Connection) {
    hasher.update(b"|intraday|");
    let row = connection.query_row(
        "SELECT COUNT(*),
                COALESCE(MAX(updated_at), ''),
                COALESCE(SUM(record_count), 0),
                COALESCE(SUM(crc32), 0),
                COALESCE(MAX(last_time_us), 0)
         FROM intraday_partition_state",
        [],
        |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i64>(2)?,
                row.get::<_, i64>(3)?,
                row.get::<_, i64>(4)?,
            ))
        },
    );
    match row {
        Ok((count, max_updated, sum_records, sum_crc, max_last_us)) => {
            hasher.update(count.to_le_bytes());
            hash_str(hasher, &max_updated);
            hasher.update(sum_records.to_le_bytes());
            hasher.update(sum_crc.to_le_bytes());
            hasher.update(max_last_us.to_le_bytes());
        }
        Err(_) => hasher.update(b"missing"),
    }
}

fn cache_file_path(folder: &Path) -> AppResult<PathBuf> {
    let directory = storage_paths::directory(folder, &[CACHE_DIRECTORY])?;
    fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    // Re-check after creation so a link planted at the cache directory is refused.
    let directory = storage_paths::directory(folder, &[CACHE_DIRECTORY])?;
    storage_paths::file(&directory, CACHE_FILE)
}

fn existing_cache_file_path(folder: &Path) -> AppResult<Option<PathBuf>> {
    let directory = storage_paths::directory(folder, &[CACHE_DIRECTORY])?;
    if !directory.is_dir() {
        return Ok(None);
    }
    let path = storage_paths::file(&directory, CACHE_FILE)?;
    Ok(path.is_file().then_some(path))
}

fn remove_cache_files(path: &Path) -> AppResult<()> {
    for suffix in ["", "-journal", "-wal", "-shm"] {
        let mut name = path.as_os_str().to_os_string();
        name.push(suffix);
        match fs::remove_file(PathBuf::from(name)) {
            Ok(()) => {}
            Err(error) if error.kind() == ErrorKind::NotFound => {}
            Err(error) => return Err(error.to_string()),
        }
    }
    Ok(())
}

fn try_open_cache(path: &Path, identity: &str) -> rusqlite::Result<Connection> {
    let connection = Connection::open(path)?;
    connection.busy_timeout(Duration::from_secs(5))?;
    connection.execute_batch(
        "CREATE TABLE IF NOT EXISTS cache_meta (
           key   TEXT PRIMARY KEY,
           value TEXT NOT NULL
         ) WITHOUT ROWID;
         CREATE TABLE IF NOT EXISTS market_movers_entries (
           cache_key         TEXT PRIMARY KEY,
           database_revision TEXT NOT NULL,
           payload_json      TEXT NOT NULL,
           use_sequence      INTEGER NOT NULL,
           stored_at_utc     TEXT NOT NULL DEFAULT (datetime('now'))
         ) WITHOUT ROWID;",
    )?;
    let read_meta = |key: &str| -> rusqlite::Result<Option<String>> {
        connection
            .query_row(
                "SELECT value FROM cache_meta WHERE key = ?1",
                [key],
                |row| row.get(0),
            )
            .optional()
    };
    let schema_matches = read_meta(META_SCHEMA_VERSION)?.as_deref() == Some(CACHE_SCHEMA_VERSION);
    let identity_matches = read_meta(META_DATABASE_IDENTITY)?.as_deref() == Some(identity);
    if !schema_matches || !identity_matches {
        // Copied folder or older layout: nothing stored here can be trusted.
        connection.execute_batch("DELETE FROM market_movers_entries;")?;
        connection.execute(
            "INSERT INTO cache_meta (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![META_SCHEMA_VERSION, CACHE_SCHEMA_VERSION],
        )?;
        connection.execute(
            "INSERT INTO cache_meta (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![META_DATABASE_IDENTITY, identity],
        )?;
    }
    Ok(connection)
}

fn open_cache(folder: &Path) -> AppResult<Connection> {
    let path = cache_file_path(folder)?;
    let identity = database_identity(folder)?;
    match try_open_cache(&path, &identity) {
        Ok(connection) => Ok(connection),
        Err(_) => {
            remove_cache_files(&path)?;
            try_open_cache(&path, &identity).map_err(|error| error.to_string())
        }
    }
}

fn evict_old_entries(connection: &Connection) -> rusqlite::Result<usize> {
    let stale: Vec<String> = {
        let mut statement = connection.prepare(
            "SELECT cache_key FROM market_movers_entries
             ORDER BY use_sequence DESC LIMIT -1 OFFSET ?1",
        )?;
        let rows = statement.query_map([MAX_CACHED_SNAPSHOTS as i64], |row| row.get(0))?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    for key in &stale {
        connection.execute(
            "DELETE FROM market_movers_entries WHERE cache_key = ?1",
            [key],
        )?;
    }
    Ok(stale.len())
}

/// Looks up a cached summary payload matching `cache_key` and `expected_revision`.
/// Fails closed to `None` on any corruption or SQLite error, silently recreating
/// the sidecar when damaged.
pub(crate) fn lookup(folder: &Path, cache_key: &str, expected_revision: &str) -> Option<String> {
    let path = existing_cache_file_path(folder).ok()??;
    let identity = database_identity(folder).ok()?;
    let connection = match try_open_cache(&path, &identity) {
        Ok(conn) => conn,
        Err(_) => {
            let _ = remove_cache_files(&path);
            let _ = try_open_cache(&path, &identity);
            return None;
        }
    };
    let cached: Option<(String, String)> = match connection
        .query_row(
            "SELECT database_revision, payload_json
             FROM market_movers_entries
             WHERE cache_key = ?1",
            [cache_key],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
    {
        Ok(value) => value,
        Err(_) => {
            drop(connection);
            let _ = remove_cache_files(&path);
            let _ = try_open_cache(&path, &identity);
            return None;
        }
    };
    let (stored_revision, payload_json) = cached?;
    if stored_revision != expected_revision {
        return None;
    }
    let _ = connection.execute(
        "UPDATE market_movers_entries
         SET use_sequence = (SELECT COALESCE(MAX(use_sequence), 0) + 1 FROM market_movers_entries)
         WHERE cache_key = ?1",
        [cache_key],
    );
    Some(payload_json)
}

/// Stores a serialized summary payload and evicts least-recently-used entries
/// beyond `MAX_CACHED_SNAPSHOTS`. Recreates the sidecar once if damaged.
pub(crate) fn store(folder: &Path, cache_key: &str, database_revision: &str, payload_json: &str) {
    let write_once = |conn: &Connection| -> rusqlite::Result<()> {
        conn.execute(
            "INSERT INTO market_movers_entries (cache_key, database_revision, payload_json, use_sequence, stored_at_utc)
             VALUES (?1, ?2, ?3, (SELECT COALESCE(MAX(use_sequence), 0) + 1 FROM market_movers_entries), datetime('now'))
             ON CONFLICT(cache_key) DO UPDATE SET
               database_revision = excluded.database_revision,
               payload_json = excluded.payload_json,
               use_sequence = excluded.use_sequence,
               stored_at_utc = excluded.stored_at_utc",
            params![cache_key, database_revision, payload_json],
        )?;
        let _ = evict_old_entries(conn)?;
        Ok(())
    };
    let Ok(connection) = open_cache(folder) else {
        return;
    };
    if write_once(&connection).is_err() {
        drop(connection);
        if let Ok(path) = cache_file_path(folder) {
            let _ = remove_cache_files(&path);
        }
        if let Ok(fresh) = open_cache(folder) {
            let _ = write_once(&fresh);
        }
    }
}

/// Deletes the Market Movers sidecar cache files for `folder`.
pub(crate) fn clear_for_folder(folder: &Path) -> AppResult<()> {
    if let Some(path) = existing_cache_file_path(folder)? {
        remove_cache_files(&path)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    fn setup_db(folder: &Path) -> (PathBuf, Connection, DbStats) {
        let db_file = folder.join("market-data.sqlite3");
        let conn = Connection::open(&db_file).unwrap();
        conn.execute_batch(
            "CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
             CREATE TABLE corporate_actions (
               id INTEGER PRIMARY KEY AUTOINCREMENT,
               symbol TEXT NOT NULL,
               exchange TEXT NOT NULL,
               effective_date TEXT NOT NULL,
               action_type TEXT NOT NULL,
               factor REAL NOT NULL,
               adjust_volume INTEGER NOT NULL DEFAULT 1,
               source TEXT
             );
             CREATE TABLE adjusted_eod_sync_state (
               exchange TEXT NOT NULL,
               symbol TEXT NOT NULL,
               basis_key TEXT NOT NULL,
               raw_fingerprint TEXT NOT NULL,
               ca_fingerprint TEXT NOT NULL,
               bar_count INTEGER NOT NULL,
               file_size INTEGER NOT NULL DEFAULT 0,
               synced_at_utc TEXT NOT NULL DEFAULT (datetime('now')),
               PRIMARY KEY (exchange, symbol)
             );
             CREATE TABLE intraday_partition_state (
               exchange TEXT NOT NULL,
               symbol TEXT NOT NULL,
               store TEXT NOT NULL,
               partition_name TEXT NOT NULL,
               record_count INTEGER NOT NULL,
               first_time_us INTEGER NOT NULL,
               last_time_us INTEGER NOT NULL,
               crc32 INTEGER NOT NULL,
               updated_at TEXT NOT NULL DEFAULT (datetime('now')),
               PRIMARY KEY (exchange, symbol, store, partition_name)
             );",
        )
        .unwrap();
        let stats = DbStats {
            db_name: "test".to_string(),
            db_size_mb: 0.1,
            symbol_count: 10,
            bar_count: 100,
            date_from: Some("2026-01-01".to_string()),
            date_to: Some("2026-01-10".to_string()),
        };
        (db_file, conn, stats)
    }

    #[test]
    fn cache_hit_miss_and_clear() {
        let dir = tempdir().unwrap();
        let (db_file, conn, stats) = setup_db(dir.path());
        let key = compute_cache_key("adjusted", None);
        let rev = compute_database_revision(dir.path(), &db_file, &conn, &stats).unwrap();

        assert_eq!(lookup(dir.path(), &key, &rev), None);
        store(dir.path(), &key, &rev, "{\"ok\":true}");
        assert_eq!(
            lookup(dir.path(), &key, &rev).as_deref(),
            Some("{\"ok\":true}")
        );
        assert_eq!(lookup(dir.path(), &key, "different-rev"), None);

        clear_for_folder(dir.path()).unwrap();
        assert_eq!(lookup(dir.path(), &key, &rev), None);
    }

    #[test]
    fn revision_changes_on_ca_journal_mapping_binary_state_and_intraday() {
        let dir = tempdir().unwrap();
        let (db_file, conn, stats) = setup_db(dir.path());
        let r0 = compute_database_revision(dir.path(), &db_file, &conn, &stats).unwrap();

        // Corporate action insertion invalidates revision.
        conn.execute(
            "INSERT INTO corporate_actions (symbol, exchange, effective_date, action_type, factor, adjust_volume, source)
             VALUES ('ABC', 'NASDAQ', '2026-01-05', 'SPLIT', 2.0, 1, 'OFFICIAL')",
            [],
        )
        .unwrap();
        let r1 = compute_database_revision(dir.path(), &db_file, &conn, &stats).unwrap();
        assert_ne!(r0, r1);

        // In-place factor update (same row count & MAX(id)) invalidates revision.
        conn.execute("UPDATE corporate_actions SET factor = 3.0", [])
            .unwrap();
        let r2 = compute_database_revision(dir.path(), &db_file, &conn, &stats).unwrap();
        assert_ne!(r1, r2);

        // Read-time mapping change invalidates revision.
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('read_time_date_map_v1:NASDAQ:ABC', '{}')",
            [],
        )
        .unwrap();
        let r3 = compute_database_revision(dir.path(), &db_file, &conn, &stats).unwrap();
        assert_ne!(r2, r3);

        // Adjusted sync state change invalidates revision.
        conn.execute(
            "INSERT INTO adjusted_eod_sync_state (exchange, symbol, basis_key, raw_fingerprint, ca_fingerprint, bar_count, file_size, synced_at_utc)
             VALUES ('NASDAQ', 'ABC', 'b', 'r', 'c', 10, 768, '2026-01-10T00:00:00Z')",
            [],
        )
        .unwrap();
        let r4 = compute_database_revision(dir.path(), &db_file, &conn, &stats).unwrap();
        assert_ne!(r3, r4);

        // Recovery journal session invalidates revision.
        let session_dir = dir
            .path()
            .join(RECOVERY_ROOT)
            .join(RECOVERY_SESSIONS)
            .join("sess-1");
        fs::create_dir_all(&session_dir).unwrap();
        fs::write(session_dir.join("manifest.json"), "{}").unwrap();
        let r5 = compute_database_revision(dir.path(), &db_file, &conn, &stats).unwrap();
        assert_ne!(r4, r5);

        // Intraday partition state invalidates revision.
        conn.execute(
            "INSERT INTO intraday_partition_state (exchange, symbol, store, partition_name, record_count, first_time_us, last_time_us, crc32)
             VALUES ('NASDAQ', 'ABC', 'daily_built', 'daily', 5, 1, 5, 123)",
            [],
        )
        .unwrap();
        let r6 = compute_database_revision(dir.path(), &db_file, &conn, &stats).unwrap();
        assert_ne!(r5, r6);

        // Binary state sidecar change invalidates revision.
        let bin_sidecar = BinaryStateIndex::sidecar_path_for(dir.path());
        if let Some(parent) = bin_sidecar.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        let bconn = Connection::open(&bin_sidecar).unwrap();
        bconn
            .execute_batch(
                "CREATE TABLE eod_binary_state_meta (id INTEGER PRIMARY KEY, schema_version INTEGER NOT NULL, index_generation INTEGER NOT NULL);
                 INSERT INTO eod_binary_state_meta VALUES (1, 1, 7);
                 CREATE TABLE eod_binary_state (exchange TEXT, symbol TEXT, updated_at TEXT, file_mtime_ns INTEGER, file_length INTEGER, record_count INTEGER, state_generation INTEGER);
                 INSERT INTO eod_binary_state VALUES ('NASDAQ', 'ABC', '2026-01-10', 100, 768, 10, 1);",
            )
            .unwrap();
        drop(bconn);
        let r7 = compute_database_revision(dir.path(), &db_file, &conn, &stats).unwrap();
        assert_ne!(r6, r7);
    }

    #[test]
    fn copied_folder_starts_empty() {
        let src = tempdir().unwrap();
        let dst = tempdir().unwrap();
        store(src.path(), "k1", "rev1", "{\"a\":1}");
        assert_eq!(
            lookup(src.path(), "k1", "rev1").as_deref(),
            Some("{\"a\":1}")
        );

        let dst_cache_dir = dst.path().join(CACHE_DIRECTORY);
        fs::create_dir_all(&dst_cache_dir).unwrap();
        fs::copy(
            src.path().join(CACHE_DIRECTORY).join(CACHE_FILE),
            dst_cache_dir.join(CACHE_FILE),
        )
        .unwrap();

        assert_eq!(lookup(dst.path(), "k1", "rev1"), None);
    }

    #[test]
    fn corrupt_cache_file_recovers_as_miss() {
        let dir = tempdir().unwrap();
        let cache_dir = dir.path().join(CACHE_DIRECTORY);
        fs::create_dir_all(&cache_dir).unwrap();
        fs::write(cache_dir.join(CACHE_FILE), b"not-a-sqlite-database").unwrap();

        assert_eq!(lookup(dir.path(), "k1", "rev1"), None);
        store(dir.path(), "k1", "rev1", "{\"recovered\":true}");
        assert_eq!(
            lookup(dir.path(), "k1", "rev1").as_deref(),
            Some("{\"recovered\":true}")
        );
    }

    #[test]
    fn lru_eviction_keeps_max_snapshots() {
        let dir = tempdir().unwrap();
        for i in 0..(MAX_CACHED_SNAPSHOTS + 3) {
            store(
                dir.path(),
                &format!("k{i}"),
                "rev",
                &format!("{{\"i\":{i}}}"),
            );
        }
        // Touch k3 so it survives when k11 is added? Wait: k0, k1, k2 were already evicted.
        assert_eq!(lookup(dir.path(), "k0", "rev"), None);
        assert_eq!(lookup(dir.path(), "k1", "rev"), None);
        assert_eq!(lookup(dir.path(), "k2", "rev"), None);
        assert!(lookup(dir.path(), "k3", "rev").is_some());
        // Touch k3 (makes it MRU), then insert k99 -> k4 should be evicted, k3 survives.
        store(dir.path(), "k99", "rev", "{\"i\":99}");
        assert!(lookup(dir.path(), "k3", "rev").is_some());
        assert_eq!(lookup(dir.path(), "k4", "rev"), None);
    }

    #[test]
    fn old_schema_version_rebuilds_cleanly() {
        let dir = tempdir().unwrap();
        let cache_dir = dir.path().join(CACHE_DIRECTORY);
        fs::create_dir_all(&cache_dir).unwrap();
        let cache_path = cache_dir.join(CACHE_FILE);
        let identity = database_identity(dir.path()).unwrap();
        let conn = Connection::open(&cache_path).unwrap();
        conn.execute_batch(
            "CREATE TABLE cache_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
             CREATE TABLE market_movers_entries (
               cache_key TEXT PRIMARY KEY,
               database_revision TEXT NOT NULL,
               payload_json TEXT NOT NULL,
               use_sequence INTEGER NOT NULL,
               stored_at_utc TEXT NOT NULL
             );",
        )
        .unwrap();
        conn.execute(
            "INSERT INTO cache_meta (key, value) VALUES (?1, '1'), (?2, ?3)",
            params![META_SCHEMA_VERSION, META_DATABASE_IDENTITY, identity],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO market_movers_entries (cache_key, database_revision, payload_json, use_sequence, stored_at_utc)
             VALUES ('k1', 'rev1', '{\"old\":true}', 1, datetime('now'))",
            [],
        )
        .unwrap();
        drop(conn);

        assert_eq!(lookup(dir.path(), "k1", "rev1"), None);
        store(dir.path(), "k1", "rev1", "{\"new\":true}");
        assert_eq!(
            lookup(dir.path(), "k1", "rev1").as_deref(),
            Some("{\"new\":true}")
        );

        let verify = Connection::open(&cache_path).unwrap();
        let version: String = verify
            .query_row(
                "SELECT value FROM cache_meta WHERE key = ?1",
                [META_SCHEMA_VERSION],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(version, CACHE_SCHEMA_VERSION);
    }
}
