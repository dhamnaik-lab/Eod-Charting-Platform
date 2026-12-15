//! ACP-10: disposable per-database EOD pattern scan cache.
//!
//! The cache is a sidecar SQLite file at `<db>/cache/pattern_scan_cache.sqlite`. It never
//! touches `eod_data/`, `eod_adjusted/` or the core database, and deleting it loses nothing
//! but speed.
//!
//! A cached row is only ever returned when all of these match:
//! - the database folder (the file lives inside it, and its stored identity must equal the
//!   canonical folder path, so a copied folder starts empty),
//! - the price basis key and the ruleset hash supplied by the renderer,
//! - the current data-state fingerprint of the symbol, recomputed on every lookup.
//!
//! Any doubt (unreadable cache, schema or identity mismatch, unresolved instrument, changed
//! fingerprint) is a miss, so the failure direction is always "rescan", never "stale hit".

use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::time::Duration;

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use tauri::AppHandle;

use super::adjusted_eod::compute_scan_cache_fingerprints;
use super::storage_paths;
use super::{open_read_only_connection_for_folder, resolve_active_database_folder, AppResult};

const CACHE_DIRECTORY: &str = "cache";
const CACHE_FILE: &str = "pattern_scan_cache.sqlite";
const CACHE_SCHEMA_VERSION: &str = "1";
const META_SCHEMA_VERSION: &str = "schema_version";
const META_DATABASE_IDENTITY: &str = "database_identity";

/// Largest target list one lookup or store call may carry.
pub const MAX_TARGETS_PER_CALL: usize = 20_000;
/// Largest serialized result list stored for one symbol; larger lists are simply not cached.
pub const MAX_RESULTS_JSON_BYTES: usize = 256 * 1024;
/// Most recently used `(basis, ruleset)` pairs kept per database.
pub const MAX_RULESETS: usize = 6;
const MAX_KEY_LENGTH: usize = 128;
const FINGERPRINT_HEX_LENGTH: usize = 64;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PatternScanCacheTarget {
    pub exchange: String,
    pub symbol: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PatternScanCacheLookupInput {
    pub expected_database_path: String,
    pub basis_key: String,
    pub ruleset_hash: String,
    /// `true` for adjusted price bases, so corporate-action changes invalidate entries.
    pub include_corporate_actions: bool,
    pub targets: Vec<PatternScanCacheTarget>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PatternScanCacheLookupEntry {
    pub exchange: String,
    pub symbol: String,
    /// Current data-state fingerprint; `None` when the target cannot be cached.
    pub fingerprint: Option<String>,
    /// Cached result list as JSON, present only on a hit.
    pub results_json: Option<String>,
    pub last_bar_date: Option<String>,
    pub stored_at_utc: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PatternScanCacheLookupOutput {
    pub entries: Vec<PatternScanCacheLookupEntry>,
    pub hits: usize,
    pub misses: usize,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PatternScanCacheStoreEntry {
    pub exchange: String,
    pub symbol: String,
    /// The fingerprint returned by the lookup made before the bars were read.
    pub fingerprint: String,
    pub results_json: String,
    pub last_bar_date: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PatternScanCacheStoreInput {
    pub expected_database_path: String,
    pub basis_key: String,
    pub ruleset_hash: String,
    pub entries: Vec<PatternScanCacheStoreEntry>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PatternScanCacheStoreOutput {
    pub stored: usize,
    /// Entries dropped because their result list exceeded `MAX_RESULTS_JSON_BYTES`.
    pub skipped_oversized: usize,
    pub rulesets_evicted: usize,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PatternScanCacheClearInput {
    pub expected_database_path: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PatternScanCacheClearOutput {
    pub removed: usize,
}

#[tauri::command]
pub async fn pattern_scan_cache_lookup(
    app: AppHandle,
    input: PatternScanCacheLookupInput,
) -> AppResult<PatternScanCacheLookupOutput> {
    crate::ui_thread::run_off_main_thread(move || pattern_scan_cache_lookup_blocking(app, input))
        .await
}

fn pattern_scan_cache_lookup_blocking(
    app: AppHandle,
    input: PatternScanCacheLookupInput,
) -> AppResult<PatternScanCacheLookupOutput> {
    validate_scope(&input.basis_key, &input.ruleset_hash)?;
    validate_target_count(input.targets.len())?;
    let folder = resolve_guarded_folder(&app, &input.expected_database_path)?;
    let connection = open_read_only_connection_for_folder(&folder)?;
    let targets: Vec<(String, String)> = input
        .targets
        .iter()
        .map(|target| (target.exchange.clone(), target.symbol.clone()))
        .collect();
    // Fingerprints are read before any cached row, and before the renderer reads bars.
    let fingerprints = compute_scan_cache_fingerprints(
        &folder,
        &connection,
        &targets,
        input.include_corporate_actions,
    )?;
    lookup_with_fingerprints(&folder, &input, &fingerprints)
}

#[tauri::command]
pub async fn pattern_scan_cache_store(
    app: AppHandle,
    input: PatternScanCacheStoreInput,
) -> AppResult<PatternScanCacheStoreOutput> {
    crate::ui_thread::run_off_main_thread(move || {
        let folder = resolve_guarded_folder(&app, &input.expected_database_path)?;
        store_for_folder(&folder, &input)
    })
    .await
}

#[tauri::command]
pub async fn pattern_scan_cache_clear(
    app: AppHandle,
    input: PatternScanCacheClearInput,
) -> AppResult<PatternScanCacheClearOutput> {
    crate::ui_thread::run_off_main_thread(move || {
        let folder = resolve_guarded_folder(&app, &input.expected_database_path)?;
        clear_for_folder(&folder)
    })
    .await
}

/// Resolves the active database folder and refuses to continue if the renderer's view of
/// the active database is different (a database switch during a scan).
fn resolve_guarded_folder(app: &AppHandle, expected_database_path: &str) -> AppResult<PathBuf> {
    let folder = resolve_active_database_folder(app)?
        .ok_or_else(|| "Open a database before using the pattern scan cache.".to_string())?;
    verify_database_path(&folder, expected_database_path)?;
    Ok(folder.to_path_buf())
}

fn verify_database_path(active: &Path, expected: &str) -> AppResult<()> {
    if expected.trim().is_empty() {
        return Err("The pattern scan cache request has no database context.".to_string());
    }
    let active = active.canonicalize().map_err(|error| error.to_string())?;
    let expected = Path::new(expected)
        .canonicalize()
        .map_err(|error| error.to_string())?;
    if active != expected {
        return Err(
            "The active database changed; the pattern scan cache request was ignored.".to_string(),
        );
    }
    Ok(())
}

fn is_key_text(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= MAX_KEY_LENGTH
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'.' | b':' | b'-'))
}

fn validate_scope(basis_key: &str, ruleset_hash: &str) -> AppResult<()> {
    if !is_key_text(basis_key) {
        return Err("Pattern scan cache basis key is invalid.".to_string());
    }
    if !is_key_text(ruleset_hash) {
        return Err("Pattern scan cache ruleset hash is invalid.".to_string());
    }
    Ok(())
}

fn validate_target_count(count: usize) -> AppResult<()> {
    if count > MAX_TARGETS_PER_CALL {
        return Err(format!(
            "Pattern scan cache requests are limited to {MAX_TARGETS_PER_CALL} targets."
        ));
    }
    Ok(())
}

fn is_fingerprint(value: &str) -> bool {
    value.len() == FINGERPRINT_HEX_LENGTH
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn normalize_key(value: &str) -> String {
    value.trim().to_ascii_uppercase()
}

fn cache_file_path(folder: &Path) -> AppResult<PathBuf> {
    let directory = storage_paths::directory(folder, &[CACHE_DIRECTORY])?;
    fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    // Re-check after creation so a link planted at the cache directory is refused.
    let directory = storage_paths::directory(folder, &[CACHE_DIRECTORY])?;
    storage_paths::file(&directory, CACHE_FILE)
}

fn database_identity(folder: &Path) -> AppResult<String> {
    let canonical = folder.canonicalize().map_err(|error| error.to_string())?;
    Ok(canonical.to_string_lossy().to_string())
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
         CREATE TABLE IF NOT EXISTS pattern_scan_entries (
           basis_key     TEXT NOT NULL,
           ruleset_hash  TEXT NOT NULL,
           exchange      TEXT NOT NULL,
           symbol        TEXT NOT NULL,
           fingerprint   TEXT NOT NULL,
           last_bar_date TEXT,
           results_json  TEXT NOT NULL,
           stored_at_utc TEXT NOT NULL DEFAULT (datetime('now')),
           PRIMARY KEY (basis_key, ruleset_hash, exchange, symbol)
         ) WITHOUT ROWID;
         CREATE TABLE IF NOT EXISTS pattern_scan_rulesets (
           basis_key    TEXT NOT NULL,
           ruleset_hash TEXT NOT NULL,
           use_sequence INTEGER NOT NULL,
           PRIMARY KEY (basis_key, ruleset_hash)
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
        // A copied folder or an older layout: nothing in it can be trusted.
        connection.execute_batch(
            "DELETE FROM pattern_scan_entries; DELETE FROM pattern_scan_rulesets;",
        )?;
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

/// Opens the sidecar, recreating it once if it is unreadable or corrupt.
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

fn touch_ruleset(
    connection: &Connection,
    basis_key: &str,
    ruleset_hash: &str,
) -> rusqlite::Result<()> {
    connection.execute(
        "INSERT INTO pattern_scan_rulesets (basis_key, ruleset_hash, use_sequence)
         VALUES (?1, ?2, (SELECT COALESCE(MAX(use_sequence), 0) + 1 FROM pattern_scan_rulesets))
         ON CONFLICT(basis_key, ruleset_hash) DO UPDATE SET use_sequence = excluded.use_sequence",
        params![basis_key, ruleset_hash],
    )?;
    Ok(())
}

fn evict_old_rulesets(connection: &Connection) -> rusqlite::Result<usize> {
    let stale: Vec<(String, String)> = {
        let mut statement = connection.prepare(
            "SELECT basis_key, ruleset_hash FROM pattern_scan_rulesets
             ORDER BY use_sequence DESC LIMIT -1 OFFSET ?1",
        )?;
        let rows = statement.query_map([MAX_RULESETS as i64], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    for (basis_key, ruleset_hash) in &stale {
        connection.execute(
            "DELETE FROM pattern_scan_entries WHERE basis_key = ?1 AND ruleset_hash = ?2",
            params![basis_key, ruleset_hash],
        )?;
        connection.execute(
            "DELETE FROM pattern_scan_rulesets WHERE basis_key = ?1 AND ruleset_hash = ?2",
            params![basis_key, ruleset_hash],
        )?;
    }
    Ok(stale.len())
}

/// Pairs each target with its current fingerprint and returns the cached list only when the
/// stored fingerprint is identical. `fingerprints` must be in the same order as the targets.
fn lookup_with_fingerprints(
    folder: &Path,
    input: &PatternScanCacheLookupInput,
    fingerprints: &[Option<String>],
) -> AppResult<PatternScanCacheLookupOutput> {
    validate_scope(&input.basis_key, &input.ruleset_hash)?;
    validate_target_count(input.targets.len())?;
    if fingerprints.len() != input.targets.len() {
        return Err("Pattern scan cache fingerprint count does not match the targets.".to_string());
    }
    let connection = open_cache(folder)?;
    touch_ruleset(&connection, &input.basis_key, &input.ruleset_hash)
        .map_err(|error| error.to_string())?;
    let mut statement = connection
        .prepare(
            "SELECT fingerprint, results_json, last_bar_date, stored_at_utc
             FROM pattern_scan_entries
             WHERE basis_key = ?1 AND ruleset_hash = ?2 AND exchange = ?3 AND symbol = ?4",
        )
        .map_err(|error| error.to_string())?;

    let mut entries = Vec::with_capacity(input.targets.len());
    let mut hits = 0usize;
    for (target, fingerprint) in input.targets.iter().zip(fingerprints) {
        let mut entry = PatternScanCacheLookupEntry {
            exchange: target.exchange.clone(),
            symbol: target.symbol.clone(),
            fingerprint: fingerprint.clone(),
            results_json: None,
            last_bar_date: None,
            stored_at_utc: None,
        };
        if let Some(current) = fingerprint {
            let cached: Option<(String, String, Option<String>, String)> = statement
                .query_row(
                    params![
                        input.basis_key,
                        input.ruleset_hash,
                        normalize_key(&target.exchange),
                        normalize_key(&target.symbol)
                    ],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
                )
                .optional()
                .map_err(|error| error.to_string())?;
            if let Some((stored_fingerprint, results_json, last_bar_date, stored_at_utc)) = cached {
                if &stored_fingerprint == current {
                    entry.results_json = Some(results_json);
                    entry.last_bar_date = last_bar_date;
                    entry.stored_at_utc = Some(stored_at_utc);
                    hits += 1;
                }
            }
        }
        entries.push(entry);
    }
    let misses = entries.len() - hits;
    Ok(PatternScanCacheLookupOutput {
        entries,
        hits,
        misses,
    })
}

fn store_for_folder(
    folder: &Path,
    input: &PatternScanCacheStoreInput,
) -> AppResult<PatternScanCacheStoreOutput> {
    validate_scope(&input.basis_key, &input.ruleset_hash)?;
    validate_target_count(input.entries.len())?;
    for entry in &input.entries {
        if normalize_key(&entry.exchange).is_empty() || normalize_key(&entry.symbol).is_empty() {
            return Err("Pattern scan cache entries need an exchange and a symbol.".to_string());
        }
        if !is_fingerprint(&entry.fingerprint) {
            return Err("Pattern scan cache entry has an invalid fingerprint.".to_string());
        }
        if entry.results_json.len() <= MAX_RESULTS_JSON_BYTES {
            let parsed: serde_json::Value = serde_json::from_str(&entry.results_json)
                .map_err(|_| "Pattern scan cache results must be valid JSON.".to_string())?;
            if !parsed.is_array() {
                return Err("Pattern scan cache results must be a JSON array.".to_string());
            }
        }
    }

    let mut connection = open_cache(folder)?;
    let transaction = connection
        .transaction()
        .map_err(|error| error.to_string())?;
    let mut stored = 0usize;
    let mut skipped_oversized = 0usize;
    {
        let mut upsert = transaction
            .prepare(
                "INSERT INTO pattern_scan_entries
                   (basis_key, ruleset_hash, exchange, symbol, fingerprint, last_bar_date,
                    results_json, stored_at_utc)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, datetime('now'))
                 ON CONFLICT(basis_key, ruleset_hash, exchange, symbol) DO UPDATE SET
                   fingerprint = excluded.fingerprint,
                   last_bar_date = excluded.last_bar_date,
                   results_json = excluded.results_json,
                   stored_at_utc = excluded.stored_at_utc",
            )
            .map_err(|error| error.to_string())?;
        let mut remove = transaction
            .prepare(
                "DELETE FROM pattern_scan_entries
                 WHERE basis_key = ?1 AND ruleset_hash = ?2 AND exchange = ?3 AND symbol = ?4",
            )
            .map_err(|error| error.to_string())?;
        for entry in &input.entries {
            let exchange = normalize_key(&entry.exchange);
            let symbol = normalize_key(&entry.symbol);
            if entry.results_json.len() > MAX_RESULTS_JSON_BYTES {
                // Never leave an older list behind for a symbol we could not store.
                remove
                    .execute(params![
                        input.basis_key,
                        input.ruleset_hash,
                        exchange,
                        symbol
                    ])
                    .map_err(|error| error.to_string())?;
                skipped_oversized += 1;
                continue;
            }
            upsert
                .execute(params![
                    input.basis_key,
                    input.ruleset_hash,
                    exchange,
                    symbol,
                    entry.fingerprint,
                    entry.last_bar_date,
                    entry.results_json
                ])
                .map_err(|error| error.to_string())?;
            stored += 1;
        }
    }
    touch_ruleset(&transaction, &input.basis_key, &input.ruleset_hash)
        .map_err(|error| error.to_string())?;
    let rulesets_evicted = evict_old_rulesets(&transaction).map_err(|error| error.to_string())?;
    transaction.commit().map_err(|error| error.to_string())?;
    Ok(PatternScanCacheStoreOutput {
        stored,
        skipped_oversized,
        rulesets_evicted,
    })
}

fn clear_for_folder(folder: &Path) -> AppResult<PatternScanCacheClearOutput> {
    let connection = open_cache(folder)?;
    let removed = connection
        .execute("DELETE FROM pattern_scan_entries", [])
        .map_err(|error| error.to_string())?;
    connection
        .execute("DELETE FROM pattern_scan_rulesets", [])
        .map_err(|error| error.to_string())?;
    Ok(PatternScanCacheClearOutput { removed })
}

#[cfg(test)]
mod tests {
    use super::*;

    const FP_A: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const FP_B: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

    fn target(exchange: &str, symbol: &str) -> PatternScanCacheTarget {
        PatternScanCacheTarget {
            exchange: exchange.to_string(),
            symbol: symbol.to_string(),
        }
    }

    fn lookup_input(
        basis_key: &str,
        ruleset_hash: &str,
        targets: Vec<PatternScanCacheTarget>,
    ) -> PatternScanCacheLookupInput {
        PatternScanCacheLookupInput {
            expected_database_path: String::new(),
            basis_key: basis_key.to_string(),
            ruleset_hash: ruleset_hash.to_string(),
            include_corporate_actions: false,
            targets,
        }
    }

    fn store_input(
        basis_key: &str,
        ruleset_hash: &str,
        entries: Vec<(&str, &str, &str, &str)>,
    ) -> PatternScanCacheStoreInput {
        PatternScanCacheStoreInput {
            expected_database_path: String::new(),
            basis_key: basis_key.to_string(),
            ruleset_hash: ruleset_hash.to_string(),
            entries: entries
                .into_iter()
                .map(
                    |(exchange, symbol, fingerprint, results_json)| PatternScanCacheStoreEntry {
                        exchange: exchange.to_string(),
                        symbol: symbol.to_string(),
                        fingerprint: fingerprint.to_string(),
                        results_json: results_json.to_string(),
                        last_bar_date: Some("2026-12-15".to_string()),
                    },
                )
                .collect(),
        }
    }

    fn lookup_one(
        folder: &Path,
        basis_key: &str,
        ruleset_hash: &str,
        symbol: &str,
        fingerprint: Option<&str>,
    ) -> PatternScanCacheLookupEntry {
        let input = lookup_input(basis_key, ruleset_hash, vec![target("NSE", symbol)]);
        lookup_with_fingerprints(folder, &input, &[fingerprint.map(str::to_string)])
            .unwrap()
            .entries
            .remove(0)
    }

    #[test]
    fn acp10_hit_requires_matching_basis_ruleset_and_fingerprint() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path();
        let stored = store_for_folder(
            folder,
            &store_input(
                "raw",
                "rules-1",
                vec![
                    ("NSE", "INFY", FP_A, r#"[{"scannerId":"chart_flat_base"}]"#),
                    ("NSE", "M&M", FP_A, "[]"),
                ],
            ),
        )
        .unwrap();
        assert_eq!(stored.stored, 2);
        assert_eq!(stored.skipped_oversized, 0);

        let hit = lookup_one(folder, "raw", "rules-1", "infy", Some(FP_A));
        assert_eq!(
            hit.results_json.as_deref(),
            Some(r#"[{"scannerId":"chart_flat_base"}]"#)
        );
        assert_eq!(hit.last_bar_date.as_deref(), Some("2026-12-15"));
        assert_eq!(hit.symbol, "infy", "the caller's spelling is echoed back");

        // A cached "no match" is still a hit, so unchanged symbols are not rescanned.
        let empty = lookup_one(folder, "raw", "rules-1", "M&M", Some(FP_A));
        assert_eq!(empty.results_json.as_deref(), Some("[]"));

        // Changed data, another basis, another ruleset or an unresolved symbol never hit.
        assert!(lookup_one(folder, "raw", "rules-1", "INFY", Some(FP_B))
            .results_json
            .is_none());
        assert!(
            lookup_one(folder, "adjusted", "rules-1", "INFY", Some(FP_A))
                .results_json
                .is_none()
        );
        assert!(lookup_one(folder, "raw", "rules-2", "INFY", Some(FP_A))
            .results_json
            .is_none());
        let unresolved = lookup_one(folder, "raw", "rules-1", "INFY", None);
        assert!(unresolved.results_json.is_none());
        assert!(unresolved.fingerprint.is_none());
    }

    #[test]
    fn acp10_lookup_counts_hits_and_misses_in_target_order() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path();
        store_for_folder(
            folder,
            &store_input("raw", "rules-1", vec![("NSE", "TCS", FP_A, "[]")]),
        )
        .unwrap();
        let input = lookup_input(
            "raw",
            "rules-1",
            vec![
                target("NSE", "WIPRO"),
                target("NSE", "TCS"),
                target("BSE", "TCS"),
            ],
        );
        let output = lookup_with_fingerprints(
            folder,
            &input,
            &[
                Some(FP_A.to_string()),
                Some(FP_A.to_string()),
                Some(FP_A.to_string()),
            ],
        )
        .unwrap();
        assert_eq!(output.hits, 1);
        assert_eq!(output.misses, 2);
        let symbols: Vec<(&str, bool)> = output
            .entries
            .iter()
            .map(|entry| (entry.symbol.as_str(), entry.results_json.is_some()))
            .collect();
        assert_eq!(
            symbols,
            vec![("WIPRO", false), ("TCS", true), ("TCS", false)]
        );
    }

    #[test]
    fn acp10_restore_replaces_the_previous_fingerprint_and_results() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path();
        store_for_folder(
            folder,
            &store_input("raw", "rules-1", vec![("NSE", "INFY", FP_A, "[1]")]),
        )
        .unwrap();
        store_for_folder(
            folder,
            &store_input("raw", "rules-1", vec![("NSE", "INFY", FP_B, "[2]")]),
        )
        .unwrap();
        assert!(lookup_one(folder, "raw", "rules-1", "INFY", Some(FP_A))
            .results_json
            .is_none());
        assert_eq!(
            lookup_one(folder, "raw", "rules-1", "INFY", Some(FP_B))
                .results_json
                .as_deref(),
            Some("[2]")
        );
    }

    #[test]
    fn acp10_copied_folder_starts_empty() {
        let source = tempfile::tempdir().unwrap();
        store_for_folder(
            source.path(),
            &store_input("raw", "rules-1", vec![("NSE", "INFY", FP_A, "[1]")]),
        )
        .unwrap();

        let copy = tempfile::tempdir().unwrap();
        fs::create_dir_all(copy.path().join(CACHE_DIRECTORY)).unwrap();
        fs::copy(
            source.path().join(CACHE_DIRECTORY).join(CACHE_FILE),
            copy.path().join(CACHE_DIRECTORY).join(CACHE_FILE),
        )
        .unwrap();

        assert!(
            lookup_one(copy.path(), "raw", "rules-1", "INFY", Some(FP_A))
                .results_json
                .is_none(),
            "a cache copied from another database folder must not be trusted"
        );
        assert!(
            lookup_one(source.path(), "raw", "rules-1", "INFY", Some(FP_A))
                .results_json
                .is_some(),
            "the original database keeps its cache"
        );
    }

    #[test]
    fn acp10_corrupt_cache_file_is_recreated_instead_of_failing_the_scan() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path();
        fs::create_dir_all(folder.join(CACHE_DIRECTORY)).unwrap();
        fs::write(
            folder.join(CACHE_DIRECTORY).join(CACHE_FILE),
            b"this is not a sqlite database, it is long enough to be read as a header",
        )
        .unwrap();
        assert!(lookup_one(folder, "raw", "rules-1", "INFY", Some(FP_A))
            .results_json
            .is_none());
        store_for_folder(
            folder,
            &store_input("raw", "rules-1", vec![("NSE", "INFY", FP_A, "[1]")]),
        )
        .unwrap();
        assert!(lookup_one(folder, "raw", "rules-1", "INFY", Some(FP_A))
            .results_json
            .is_some());
    }

    #[test]
    fn acp10_keeps_only_the_most_recent_rulesets() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path();
        let mut evicted = 0usize;
        for index in 0..MAX_RULESETS + 2 {
            evicted += store_for_folder(
                folder,
                &store_input(
                    "raw",
                    &format!("rules-{index}"),
                    vec![("NSE", "INFY", FP_A, "[1]")],
                ),
            )
            .unwrap()
            .rulesets_evicted;
        }
        assert_eq!(evicted, 2);
        let connection = open_cache(folder).unwrap();
        let remaining: i64 = connection
            .query_row("SELECT COUNT(*) FROM pattern_scan_entries", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(remaining as usize, MAX_RULESETS);
        let oldest: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM pattern_scan_entries WHERE ruleset_hash IN ('rules-0', 'rules-1')",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(oldest, 0, "the two oldest rulesets are evicted first");
    }

    #[test]
    fn acp10_oversized_results_are_skipped_and_never_leave_a_stale_row() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path();
        store_for_folder(
            folder,
            &store_input("raw", "rules-1", vec![("NSE", "INFY", FP_A, "[1]")]),
        )
        .unwrap();
        let oversized = format!("[\"{}\"]", "x".repeat(MAX_RESULTS_JSON_BYTES));
        let output = store_for_folder(
            folder,
            &store_input("raw", "rules-1", vec![("NSE", "INFY", FP_A, &oversized)]),
        )
        .unwrap();
        assert_eq!(output.stored, 0);
        assert_eq!(output.skipped_oversized, 1);
        assert!(lookup_one(folder, "raw", "rules-1", "INFY", Some(FP_A))
            .results_json
            .is_none());
    }

    #[test]
    fn acp10_rejects_malformed_requests_without_writing() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path();
        for (basis_key, ruleset_hash, fingerprint, results_json) in [
            ("raw basis", "rules-1", FP_A, "[]"),
            ("raw", "rules/1", FP_A, "[]"),
            ("raw", "", FP_A, "[]"),
            ("raw", "rules-1", "not-a-fingerprint", "[]"),
            ("raw", "rules-1", FP_A, "{}"),
            ("raw", "rules-1", FP_A, "not json"),
        ] {
            assert!(
                store_for_folder(
                    folder,
                    &store_input(
                        basis_key,
                        ruleset_hash,
                        vec![("NSE", "INFY", fingerprint, results_json)]
                    ),
                )
                .is_err(),
                "{basis_key:?} {ruleset_hash:?} {fingerprint:?} {results_json:?} must be rejected"
            );
        }
        assert!(store_for_folder(
            folder,
            &store_input("raw", "rules-1", vec![("NSE", "  ", FP_A, "[]")]),
        )
        .is_err());
        let input = lookup_input("raw", "rules-1", vec![target("NSE", "INFY")]);
        assert!(lookup_with_fingerprints(folder, &input, &[]).is_err());
        assert!(lookup_one(folder, "raw", "rules-1", "INFY", Some(FP_A))
            .results_json
            .is_none());
    }

    #[test]
    fn acp10_clear_removes_every_entry() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path();
        store_for_folder(
            folder,
            &store_input(
                "raw",
                "rules-1",
                vec![("NSE", "INFY", FP_A, "[1]"), ("NSE", "TCS", FP_A, "[]")],
            ),
        )
        .unwrap();
        assert_eq!(clear_for_folder(folder).unwrap().removed, 2);
        assert!(lookup_one(folder, "raw", "rules-1", "INFY", Some(FP_A))
            .results_json
            .is_none());
        assert_eq!(clear_for_folder(folder).unwrap().removed, 0);
    }

    #[test]
    fn acp10_database_path_guard_rejects_a_different_or_missing_database() {
        let active = tempfile::tempdir().unwrap();
        let other = tempfile::tempdir().unwrap();
        assert!(verify_database_path(active.path(), &active.path().to_string_lossy()).is_ok());
        assert!(verify_database_path(active.path(), &other.path().to_string_lossy()).is_err());
        assert!(verify_database_path(active.path(), "   ").is_err());
    }
}
