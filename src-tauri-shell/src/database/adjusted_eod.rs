//! Derived per-symbol adjusted `.eod` mirror (`<db>/eod_adjusted/`).
//!
//! Raw `<db>/eod_data/` remains the immutable source of truth for Bhavcopy,
//! Manual Import, Quote Editor, and recovery. Each file in `eod_adjusted/`
//! materializes an `AdjustedBasisPolicy` (defaulting to the canonical Option A
//! basis: `Split + Bonus + Demerger + Rights`) using `eod_data` so external
//! research tools, default-Adjusted charts, and native scanning can read
//! pre-adjusted bars directly while preserving fail-closed staleness checks.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::fs;
use std::io::ErrorKind;
use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, Instant, UNIX_EPOCH};

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::AppHandle;

use super::binary_eod::{date_to_u32, u32_to_date, BinaryEodFile, EodRecord, DEFAULT_SCALE};
use super::database_use::CanonicalAccess;
use super::eod_data::daily_source::{describe_built_daily, reads_built_daily};
use super::eod_data::{
    canonical_member_symbols, load_canonical_adjusted_price_rows, resolve_instrument_context,
};
use super::intraday_daily_build::daily_built_path;
use super::storage_paths::{
    adjusted_eod_directory, adjusted_eod_path, adjusted_eod_root, adjusted_eod_write_path, eod_path,
};
use super::{
    explain_price_store_busy, get_price_storage_mode, lock_recovering_poison,
    open_connection_for_folder, open_read_only_connection_for_folder,
    resolve_active_database_folder, try_acquire_price_store_operation,
    wait_for_price_store_operation, AppResult, CorporateActionRow, PriceRow, PriceStorageMode,
    PriceStoreOperationKind, ResolvedInstrumentContext,
};

mod resilience;
use resilience::FailureClass;
pub use resilience::{
    AdjustedEodInstrumentIssue, AdjustedEodLastSyncIssues, AdjustedEodPendingRefresh,
};

/// An adjusted file and its bookkeeping row change together. Without this, two
/// refreshes of one instrument could pair one's file with the other's row, and
/// an out-of-date file would pass as fresh.
static ADJUSTED_PAIR_LOCK: Mutex<()> = Mutex::new(());

pub const CANONICAL_ADJUSTED_BASIS_KEY: &str = "split_bonus_demerger_rights_v1";
pub const CANONICAL_ADJUSTED_BASIS_LABEL: &str = "Split + Bonus + Demerger + Rights";
pub const CANONICAL_INCLUDE_DIVIDENDS: bool = false;
pub const CANONICAL_INCLUDE_RIGHTS: bool = true;

/// Market-agnostic adjustment basis policy governing `<db>/eod_adjusted/`
/// materialization, corporate-action fingerprinting, and staleness checks.
pub trait AdjustedBasisPolicy: Send + Sync {
    fn basis_key(&self) -> &str;
    fn basis_label(&self) -> &str;
    fn include_dividends(&self) -> bool;
    fn include_rights(&self) -> bool;

    fn includes_action_type(&self, action_type: &str) -> bool {
        match action_type {
            "SPLIT" | "BONUS" | "DEMERGER" => true,
            "RIGHTS" => self.include_rights(),
            "DIVIDEND" => self.include_dividends(),
            _ => false,
        }
    }

    fn includes_action_source(&self, source: Option<&str>) -> bool {
        source != Some("LEGACY_MUTATED")
    }
}

/// Default Core Option A basis (`Split + Bonus + Demerger + Rights`, excluding dividends).
#[derive(Debug, Clone, Copy, Default)]
pub struct CanonicalOptionABasisPolicy;

impl AdjustedBasisPolicy for CanonicalOptionABasisPolicy {
    fn basis_key(&self) -> &str {
        CANONICAL_ADJUSTED_BASIS_KEY
    }

    fn basis_label(&self) -> &str {
        CANONICAL_ADJUSTED_BASIS_LABEL
    }

    fn include_dividends(&self) -> bool {
        CANONICAL_INCLUDE_DIVIDENDS
    }

    fn include_rights(&self) -> bool {
        CANONICAL_INCLUDE_RIGHTS
    }
}

static DEFAULT_ADJUSTED_BASIS_POLICY: CanonicalOptionABasisPolicy = CanonicalOptionABasisPolicy;

pub fn default_adjusted_basis_policy() -> &'static dyn AdjustedBasisPolicy {
    &DEFAULT_ADJUSTED_BASIS_POLICY
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdjustedEodStatus {
    pub basis_key: String,
    pub basis_label: String,
    pub store_exists: bool,
    pub output_folder: String,
    pub total_instruments: u32,
    pub synced_count: u32,
    pub stale_count: u32,
    pub missing_count: u32,
    pub orphan_count: u32,
    pub total_bytes: u64,
    pub last_synced_at_utc: Option<String>,
    /// CA-03: instruments the last synchronization could not complete.
    pub last_sync_issues: Option<AdjustedEodLastSyncIssues>,
    /// CA-03: targeted refreshes that failed and still wait for a retry.
    pub pending_refresh: Vec<AdjustedEodPendingRefresh>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdjustedEodSyncReport {
    pub basis_key: String,
    pub basis_label: String,
    pub mode: String,
    pub output_folder: String,
    pub symbols_inspected: u32,
    pub symbols_written: u32,
    pub symbols_up_to_date: u32,
    pub symbols_skipped_empty: u32,
    pub orphans_removed: u32,
    pub records_written: u64,
    pub total_bytes: u64,
    pub duration_ms: u128,
    pub errors: Vec<String>,
    /// CA-03: instruments that need an owner review before adjustment.
    pub symbols_blocked: u32,
    /// CA-03: instruments that failed for a reason of their own.
    pub symbols_failed: u32,
    /// CA-03: instruments left with an out-of-date adjusted file after this run.
    pub symbols_stale: u32,
    /// CA-03: instruments left without an adjusted file after this run.
    pub symbols_missing: u32,
    /// CA-03: instruments not reached because the run stopped early.
    pub symbols_not_processed: u32,
    pub stopped_early: bool,
    pub stop_reason: Option<String>,
    pub orphan_removal_suppressed: bool,
    pub issues: Vec<AdjustedEodInstrumentIssue>,
}

/// Result of a targeted refresh. It never touches approvals.
#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AdjustedEodRefreshReport {
    pub requested: u32,
    pub written: u32,
    pub fresh: u32,
    pub skipped_empty: u32,
    pub removed: u32,
    pub blocked: u32,
    pub failed: u32,
    pub stopped_early: bool,
    pub stop_reason: Option<String>,
    pub issues: Vec<AdjustedEodInstrumentIssue>,
    pub pending_refresh: Vec<AdjustedEodPendingRefresh>,
}

/// What a chart or scan may say about one instrument's adjusted coverage.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdjustedEodCoverage {
    pub exchange: String,
    pub symbol: String,
    pub basis_key: String,
    pub basis_label: String,
    pub includes_dividends: bool,
    /// `FRESH`, `STALE`, `MISSING`, `BLOCKED`, `FAILED`, `PENDING_REFRESH`,
    /// `NOT_INITIALIZED` or `UNKNOWN_INSTRUMENT`.
    pub state: String,
    pub reason: Option<String>,
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdjustedEodTarget {
    pub exchange: String,
    pub symbol: String,
}

#[derive(Debug, Clone, Default)]
pub(crate) struct RawSqliteStats {
    pub(crate) count: i64,
    pub(crate) min_date: String,
    pub(crate) max_date: String,
    pub(crate) sum_open: f64,
    pub(crate) sum_high: f64,
    pub(crate) sum_low: f64,
    pub(crate) sum_close: f64,
    pub(crate) sum_volume: f64,
}

#[derive(Debug, Clone)]
pub(crate) struct SyncStateRow {
    pub(crate) basis_key: String,
    pub(crate) raw_fingerprint: String,
    pub(crate) ca_fingerprint: String,
    pub(crate) bar_count: i64,
    pub(crate) file_size: u64,
    #[allow(dead_code)]
    pub(crate) synced_at_utc: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SymbolSyncOutcome {
    UpToDate,
    Written { records: u64 },
    SkippedEmpty,
}

#[tauri::command]
pub async fn get_adjusted_eod_status(app: AppHandle) -> AppResult<AdjustedEodStatus> {
    crate::ui_thread::run_off_main_thread(move || get_adjusted_eod_status_blocking(app)).await
}

pub(crate) fn get_adjusted_eod_status_blocking(app: AppHandle) -> AppResult<AdjustedEodStatus> {
    let folder_path = resolve_active_database_folder(&app)?
        .ok_or_else(|| "Open a database before inspecting Adjusted EOD storage.".to_string())?;
    let connection = open_read_only_connection_for_folder(&folder_path)?;
    get_adjusted_eod_status_for_folder(&folder_path, &connection)
}

#[tauri::command]
pub async fn sync_adjusted_eod_store(app: AppHandle) -> AppResult<AdjustedEodSyncReport> {
    crate::ui_thread::run_off_main_thread_write(move || sync_adjusted_eod_store_blocking(app)).await
}

pub(crate) fn sync_adjusted_eod_store_blocking(app: AppHandle) -> AppResult<AdjustedEodSyncReport> {
    let folder_path = resolve_active_database_folder(&app)?
        .ok_or_else(|| "Open a database before syncing Adjusted EOD storage.".to_string())?;
    let _permit = try_acquire_price_store_operation(PriceStoreOperationKind::AdjustedStoreSync)
        .map_err(explain_price_store_busy)?;
    let connection = open_connection_for_folder(&folder_path, false)?;
    sync_adjusted_eod_for_folder(&folder_path, &connection, false)
}

#[tauri::command]
pub async fn rebuild_adjusted_eod_store(app: AppHandle) -> AppResult<AdjustedEodSyncReport> {
    crate::ui_thread::run_off_main_thread_write(move || rebuild_adjusted_eod_store_blocking(app))
        .await
}

pub(crate) fn rebuild_adjusted_eod_store_blocking(
    app: AppHandle,
) -> AppResult<AdjustedEodSyncReport> {
    let folder_path = resolve_active_database_folder(&app)?
        .ok_or_else(|| "Open a database before rebuilding Adjusted EOD storage.".to_string())?;
    let _permit = try_acquire_price_store_operation(PriceStoreOperationKind::AdjustedStoreSync)
        .map_err(explain_price_store_busy)?;
    let connection = open_connection_for_folder(&folder_path, false)?;
    sync_adjusted_eod_for_folder(&folder_path, &connection, true)
}

/// Retry targeted refreshes (CA-03B). With no targets it retries every
/// recorded pending refresh. It reads no approval and writes none.
#[tauri::command]
pub async fn retry_adjusted_eod_refresh(
    app: AppHandle,
    targets: Option<Vec<AdjustedEodTarget>>,
) -> AppResult<AdjustedEodRefreshReport> {
    crate::ui_thread::run_off_main_thread_write(move || {
        let folder_path = resolve_active_database_folder(&app)?
            .ok_or_else(|| "Open a database before refreshing Adjusted EOD storage.".to_string())?;
        let _permit = try_acquire_price_store_operation(PriceStoreOperationKind::AdjustedStoreSync)
            .map_err(explain_price_store_busy)?;
        let connection = open_connection_for_folder(&folder_path, false)?;
        retry_adjusted_eod_refresh_for_folder(&folder_path, &connection, targets)
    })
    .await
}

pub(crate) fn retry_adjusted_eod_refresh_for_folder(
    folder: &Path,
    connection: &Connection,
    targets: Option<Vec<AdjustedEodTarget>>,
) -> AppResult<AdjustedEodRefreshReport> {
    if !adjusted_eod_store_initialized(folder) {
        return Err(
            "Adjusted EOD store is not initialized. Sync Adjusted EOD in Database Tools first."
                .to_string(),
        );
    }
    let _canonical = CanonicalAccess::lock_writer_for_database(folder)?;
    let targets: Vec<(String, String)> = match targets.filter(|list| !list.is_empty()) {
        Some(list) => list
            .into_iter()
            .map(|target| (target.exchange, target.symbol))
            .collect(),
        None => resilience::load_pending_refresh(connection)
            .into_iter()
            .map(|item| (item.exchange, item.symbol))
            .collect(),
    };
    refresh_adjusted_eod_for_symbols(folder, connection, &targets)
}

/// Read-only adjusted coverage for one instrument (CA-03C).
#[tauri::command]
pub async fn get_adjusted_eod_coverage(
    app: AppHandle,
    exchange: String,
    symbol: String,
) -> AppResult<AdjustedEodCoverage> {
    crate::ui_thread::run_off_main_thread(move || {
        let folder_path = resolve_active_database_folder(&app)?
            .ok_or_else(|| "Open a database before inspecting Adjusted EOD storage.".to_string())?;
        let connection = open_read_only_connection_for_folder(&folder_path)?;
        adjusted_eod_coverage_for_folder(&folder_path, &connection, &exchange, &symbol)
    })
    .await
}

pub(crate) fn adjusted_eod_coverage_for_folder(
    folder: &Path,
    connection: &Connection,
    exchange: &str,
    symbol: &str,
) -> AppResult<AdjustedEodCoverage> {
    let policy = default_adjusted_basis_policy();
    let exchange = exchange.trim().to_ascii_uppercase();
    let symbol = symbol.trim().to_ascii_uppercase();
    let coverage = |exchange: String, symbol: String, state: &str, reason: Option<String>| {
        AdjustedEodCoverage {
            exchange,
            symbol,
            basis_key: policy.basis_key().to_string(),
            basis_label: policy.basis_label().to_string(),
            includes_dividends: policy.include_dividends(),
            state: state.to_string(),
            reason,
        }
    };
    if !adjusted_eod_store_initialized(folder) {
        return Ok(coverage(exchange, symbol, "NOT_INITIALIZED", None));
    }
    let context = match resolve_instrument_context(connection, &symbol, &exchange) {
        Ok(Some(context)) => context,
        Ok(None) => return Ok(coverage(exchange, symbol, "UNKNOWN_INSTRUMENT", None)),
        Err(error) if resilience::classify(&error) == FailureClass::Blocked => {
            return Ok(coverage(exchange, symbol, "BLOCKED", Some(error)));
        }
        Err(error) => return Err(error),
    };
    let (exchange, symbol) = (context.exchange.clone(), context.current_symbol.clone());
    let path = adjusted_eod_path(folder, &exchange, &symbol)?;
    let file_len = regular_file_len(&path)?;
    let fresh = match file_len {
        Some(len) => {
            verify_fresh_adjusted_context_with_policy(folder, connection, &context, len, policy)?
                .is_some()
        }
        None => false,
    };
    if fresh {
        return Ok(coverage(exchange, symbol, "FRESH", None));
    }
    if let Some(issue) = resilience::load_last_sync_issues(connection)
        .into_iter()
        .flat_map(|record| record.issues)
        .find(|issue| issue.exchange == exchange && issue.symbol == symbol)
    {
        return Ok(coverage(exchange, symbol, &issue.state, Some(issue.reason)));
    }
    if let Some(pending) = resilience::load_pending_refresh(connection)
        .into_iter()
        .find(|item| item.exchange == exchange && item.symbol == symbol)
    {
        return Ok(coverage(
            exchange,
            symbol,
            "PENDING_REFRESH",
            Some(pending.reason),
        ));
    }
    let state = if file_len.is_some() {
        "STALE"
    } else {
        "MISSING"
    };
    Ok(coverage(exchange, symbol, state, None))
}

pub(crate) fn adjusted_eod_store_initialized(folder: &Path) -> bool {
    adjusted_eod_root(folder)
        .map(|root| root.is_dir())
        .unwrap_or(false)
}

fn verify_fresh_adjusted_context_with_policy(
    folder: &Path,
    connection: &Connection,
    context: &ResolvedInstrumentContext,
    file_len: u64,
    policy: &dyn AdjustedBasisPolicy,
) -> AppResult<Option<SyncStateRow>> {
    let Some(state) = load_sync_state_row(connection, &context.exchange, &context.current_symbol)?
    else {
        return Ok(None);
    };
    if state.basis_key != policy.basis_key() || state.file_size != file_len || state.bar_count < 0 {
        return Ok(None);
    }
    let storage_mode = get_price_storage_mode(connection)?;
    let raw_fp = compute_raw_fingerprint_single(folder, connection, storage_mode, context)?;
    let ca_fp = ca_fingerprint(connection, context, policy);
    if state.raw_fingerprint == raw_fp && state.ca_fingerprint == ca_fp {
        Ok(Some(state))
    } else {
        Ok(None)
    }
}

#[allow(dead_code)]
pub(crate) fn is_symbol_adjusted_eod_fresh(
    folder: &Path,
    connection: &Connection,
    exchange: &str,
    symbol: &str,
) -> AppResult<bool> {
    is_symbol_adjusted_eod_fresh_with_policy(
        folder,
        connection,
        exchange,
        symbol,
        default_adjusted_basis_policy(),
    )
}

#[allow(dead_code)]
pub(crate) fn is_symbol_adjusted_eod_fresh_with_policy(
    folder: &Path,
    connection: &Connection,
    exchange: &str,
    symbol: &str,
    policy: &dyn AdjustedBasisPolicy,
) -> AppResult<bool> {
    let Some(context) = resolve_instrument_context(connection, symbol, exchange)? else {
        return Ok(false);
    };
    let path = adjusted_eod_path(folder, &context.exchange, &context.current_symbol)?;
    let Some(file_len) = regular_file_len(&path)? else {
        return Ok(false);
    };
    Ok(
        verify_fresh_adjusted_context_with_policy(folder, connection, &context, file_len, policy)?
            .is_some(),
    )
}

pub(super) fn try_read_fresh_adjusted_price_rows(
    folder: &Path,
    connection: &Connection,
    context: &ResolvedInstrumentContext,
    from: &str,
    to: &str,
    limit: Option<usize>,
) -> AppResult<Option<Vec<PriceRow>>> {
    try_read_fresh_adjusted_price_rows_with_policy(
        folder,
        connection,
        context,
        from,
        to,
        limit,
        default_adjusted_basis_policy(),
    )
}

pub(super) fn try_read_fresh_adjusted_price_rows_with_policy(
    folder: &Path,
    connection: &Connection,
    context: &ResolvedInstrumentContext,
    from: &str,
    to: &str,
    limit: Option<usize>,
    policy: &dyn AdjustedBasisPolicy,
) -> AppResult<Option<Vec<PriceRow>>> {
    let path = adjusted_eod_path(folder, &context.exchange, &context.current_symbol)?;
    let file_len = match regular_file_len(&path) {
        Ok(Some(len)) => len,
        Ok(None) => return Ok(None),
        Err(error) => {
            crate::runtime::log_data_path_event(
                "WARN",
                &format!(
                    "adjusted-eod inspect failed for {}:{}: {error}",
                    context.exchange, context.current_symbol
                ),
            );
            return Ok(None);
        }
    };
    let Some(state) =
        verify_fresh_adjusted_context_with_policy(folder, connection, context, file_len, policy)?
    else {
        return Ok(None);
    };

    let bin_file = match BinaryEodFile::open(&path) {
        Ok(file) => file,
        Err(error) => {
            crate::runtime::log_data_path_event(
                "WARN",
                &format!(
                    "adjusted-eod open failed for {}:{}: {error}",
                    context.exchange, context.current_symbol
                ),
            );
            return Ok(None);
        }
    };

    // The header keeps only the first 32 bytes of a symbol. The full name is already checked:
    // it names the file, and the state row read above belongs to this instrument.
    let symbol_bytes = context.current_symbol.as_bytes();
    let header_symbol = String::from_utf8_lossy(&symbol_bytes[..symbol_bytes.len().min(32)]);
    if bin_file.header.price_scale == 0
        || bin_file.header.exchange != context.exchange
        || bin_file.header.symbol.as_str() != &*header_symbol
        || i64::from(bin_file.header.record_count) != state.bar_count
    {
        crate::runtime::log_data_path_event(
            "WARN",
            &format!(
                "adjusted-eod header mismatch for {}:{}",
                context.exchange, context.current_symbol
            ),
        );
        return Ok(None);
    }

    let from_u32 = date_to_u32(from);
    let to_u32 = date_to_u32(to);
    let records = match limit {
        Some(max_rows) => bin_file.read_range_bounded(from_u32, to_u32, max_rows.max(1)),
        None => bin_file.read_range(from_u32, to_u32),
    };
    let records = match records {
        Ok(records) => records,
        Err(error) => {
            crate::runtime::log_data_path_event(
                "WARN",
                &format!(
                    "adjusted-eod read failed for {}:{}: {error}",
                    context.exchange, context.current_symbol
                ),
            );
            return Ok(None);
        }
    };

    Ok(Some(eod_records_to_price_rows(
        &context.current_symbol,
        records,
        bin_file.header.price_scale,
    )))
}

fn eod_records_to_price_rows(symbol: &str, records: Vec<EodRecord>, scale: u32) -> Vec<PriceRow> {
    let scale = scale as f64;
    records
        .into_iter()
        .map(|record| PriceRow {
            symbol: symbol.to_string(),
            date: u32_to_date(record.date),
            open: record.open as f64 / scale,
            high: record.high as f64 / scale,
            low: record.low as f64 / scale,
            close: record.close as f64 / scale,
            prev_close: Some(record.prev_close as f64 / scale),
            volume: record.volume as i64,
            open_interest: record.oi as i64,
        })
        .collect()
}

/// The rows a refresh would write for this instrument now, as they would be read back,
/// oldest first. Nothing is written and no adjusted file is read, so this serves an
/// instrument whose adjusted file is missing, out of date or damaged.
pub(super) fn calculate_adjusted_price_rows(
    folder: &Path,
    connection: &Connection,
    context: &ResolvedInstrumentContext,
) -> AppResult<Vec<PriceRow>> {
    let policy = default_adjusted_basis_policy();
    let rows = load_canonical_adjusted_price_rows(
        folder,
        connection,
        context,
        policy.include_dividends(),
        policy.include_rights(),
    )?;
    Ok(eod_records_to_price_rows(
        &context.current_symbol,
        price_rows_to_eod_records(&rows),
        DEFAULT_SCALE,
    ))
}

/// Tests only: a scan checks each instrument when it reads it.
#[cfg(test)]
pub(crate) fn verify_targets_adjusted_eod_fresh(
    folder: &Path,
    connection: &Connection,
    targets: &[(String, String)],
) -> AppResult<()> {
    verify_targets_adjusted_eod_fresh_with_policy(
        folder,
        connection,
        targets,
        default_adjusted_basis_policy(),
    )
}

#[cfg(test)]
pub(crate) fn verify_targets_adjusted_eod_fresh_with_policy(
    folder: &Path,
    connection: &Connection,
    targets: &[(String, String)],
    policy: &dyn AdjustedBasisPolicy,
) -> AppResult<()> {
    let basis_key = policy.basis_key();
    if !adjusted_eod_store_initialized(folder) {
        return Err(format!(
            "Adjusted EOD store is not initialized ({basis_key}). Sync Adjusted EOD in Database Tools or fall back to TypeScript."
        ));
    }

    let storage_mode = get_price_storage_mode(connection)?;
    let sqlite_stats = load_all_raw_sqlite_stats(connection)?;
    let sync_states = load_all_sync_state_rows(connection)?;

    let mut seen_inputs = HashSet::with_capacity(targets.len());
    let mut verified_canonicals = HashSet::with_capacity(targets.len());

    for (raw_exchange, raw_symbol) in targets {
        let exchange = raw_exchange.trim().to_ascii_uppercase();
        let symbol = raw_symbol.trim().to_ascii_uppercase();
        if exchange.is_empty()
            || symbol.is_empty()
            || !seen_inputs.insert((exchange.clone(), symbol.clone()))
        {
            continue;
        }
        let Some(context) = resolve_instrument_context(connection, &symbol, &exchange)? else {
            continue;
        };
        let canonical_key = (context.exchange.clone(), context.current_symbol.clone());
        if !verified_canonicals.insert(canonical_key.clone()) {
            continue;
        }
        // Built daily bars are read as they are, so the adjusted file does not matter.
        if reads_built_daily(folder, connection, &context)? {
            continue;
        }

        let path = adjusted_eod_path(folder, &context.exchange, &context.current_symbol)?;
        let file_len = regular_file_len(&path)?;
        let state = sync_states.get(&canonical_key);

        match (file_len, state) {
            (Some(len), Some(row)) => {
                let raw_fp = compute_raw_fingerprint_with_stats(
                    folder,
                    storage_mode,
                    &context,
                    sqlite_stats.get(&key_for_exchange(&context.exchange)),
                )?;
                let ca_fp = ca_fingerprint(connection, &context, policy);
                if row.basis_key == basis_key
                    && row.file_size == len
                    && row.bar_count >= 0
                    && row.raw_fingerprint == raw_fp
                    && row.ca_fingerprint == ca_fp
                {
                    continue;
                }
                return Err(format!(
                    "Adjusted EOD store is stale for {}:{} ({basis_key}). Sync Adjusted EOD in Database Tools or fall back to TypeScript.",
                    context.exchange, context.current_symbol
                ));
            }
            (None, None) => {
                let raw_sample = super::eod_data::load_unified_price_rows_bounded(
                    folder,
                    connection,
                    &context,
                    "1900-01-01",
                    "2100-12-31",
                    1,
                )?;
                if raw_sample.is_empty() {
                    continue;
                }
                return Err(format!(
                    "Adjusted EOD file is missing for {}:{} ({basis_key}). Sync Adjusted EOD in Database Tools or fall back to TypeScript.",
                    context.exchange, context.current_symbol
                ));
            }
            (None, Some(_)) | (Some(_), None) => {
                return Err(format!(
                    "Adjusted EOD store is out of sync for {}:{} ({basis_key}). Sync Adjusted EOD in Database Tools or fall back to TypeScript.",
                    context.exchange, context.current_symbol
                ));
            }
        }
    }

    Ok(())
}

pub(crate) fn get_adjusted_eod_status_for_folder(
    folder: &Path,
    connection: &Connection,
) -> AppResult<AdjustedEodStatus> {
    get_adjusted_eod_status_for_folder_with_policy(
        folder,
        connection,
        default_adjusted_basis_policy(),
    )
}

pub(crate) fn get_adjusted_eod_status_for_folder_with_policy(
    folder: &Path,
    connection: &Connection,
    policy: &dyn AdjustedBasisPolicy,
) -> AppResult<AdjustedEodStatus> {
    let root = adjusted_eod_root(folder)?;
    let store_exists = root.is_dir();
    let storage_mode = get_price_storage_mode(connection)?;
    let ActiveInstruments { contexts, blocked } = load_canonical_active_contexts(connection)?;
    let sqlite_stats = load_all_raw_sqlite_stats(connection)?;
    let sync_states = load_all_sync_state_rows(connection)?;

    let mut synced_count = 0_u32;
    let mut stale_count = 0_u32;
    let mut missing_count = 0_u32;
    let mut active_keys = HashSet::with_capacity(contexts.len());

    for context in &contexts {
        let key = (context.exchange.clone(), context.current_symbol.clone());
        active_keys.insert(key.clone());

        let path = adjusted_eod_path(folder, &context.exchange, &context.current_symbol)?;
        let file_len = regular_file_len(&path)?;
        let state = sync_states.get(&key);

        match (file_len, state) {
            (None, _) => {
                missing_count += 1;
            }
            (Some(_), None) => {
                stale_count += 1;
            }
            (Some(len), Some(row)) => {
                let raw_fp = compute_raw_fingerprint_with_stats(
                    folder,
                    storage_mode,
                    context,
                    sqlite_stats.get(&key_for_exchange(&context.exchange)),
                )?;
                let ca_fp = ca_fingerprint(connection, context, policy);
                if row.basis_key == policy.basis_key()
                    && row.file_size == len
                    && row.raw_fingerprint == raw_fp
                    && row.ca_fingerprint == ca_fp
                {
                    synced_count += 1;
                } else {
                    stale_count += 1;
                }
            }
        }
    }

    // A blocked instrument has no usable identity, so nothing it left behind
    // can be called fresh or an orphan.
    for issue in &blocked {
        if has_adjusted_file(folder, &issue.exchange, &issue.symbol) {
            stale_count += 1;
        } else {
            missing_count += 1;
        }
        active_keys.insert((issue.exchange.clone(), issue.symbol.clone()));
    }

    let (disk_files, total_bytes) = scan_adjusted_eod_disk_files(&root)?;
    let orphan_count = disk_files
        .into_iter()
        .filter(|(exchange, symbol, _)| !active_keys.contains(&(exchange.clone(), symbol.clone())))
        .count() as u32;
    let last_synced_at_utc = sync_states
        .values()
        .map(|row| row.synced_at_utc.as_str())
        .max()
        .map(|value| value.to_string());

    Ok(AdjustedEodStatus {
        basis_key: policy.basis_key().to_string(),
        basis_label: policy.basis_label().to_string(),
        store_exists,
        output_folder: root.to_string_lossy().to_string(),
        total_instruments: (contexts.len() + blocked.len()) as u32,
        synced_count,
        stale_count,
        missing_count,
        orphan_count,
        total_bytes,
        last_synced_at_utc,
        last_sync_issues: resilience::load_last_sync_issues(connection),
        pending_refresh: resilience::load_pending_refresh(connection),
    })
}

pub(crate) fn sync_adjusted_eod_for_folder(
    folder: &Path,
    connection: &Connection,
    full_rebuild: bool,
) -> AppResult<AdjustedEodSyncReport> {
    sync_adjusted_eod_for_folder_with_policy(
        folder,
        connection,
        full_rebuild,
        default_adjusted_basis_policy(),
    )
}

pub(crate) fn sync_adjusted_eod_for_folder_with_policy(
    folder: &Path,
    connection: &Connection,
    full_rebuild: bool,
    policy: &dyn AdjustedBasisPolicy,
) -> AppResult<AdjustedEodSyncReport> {
    let _canonical = CanonicalAccess::lock_writer_for_database(folder)?;
    sync_adjusted_eod_for_folder_unlocked_with_policy(
        folder,
        connection,
        full_rebuild,
        policy,
        &mut |_, _| {},
    )
}

fn try_sync_adjusted_eod_after_commit_with_connection(folder: &Path, connection: &Connection) {
    if !adjusted_eod_store_initialized(folder) {
        return;
    }
    if let Err(error) = sync_adjusted_eod_for_folder_unlocked_with_policy(
        folder,
        connection,
        false,
        default_adjusted_basis_policy(),
        &mut |_, _| {},
    ) {
        crate::runtime::log_data_path_event(
            "WARN",
            &format!("adjusted-eod post-commit incremental sync failed: {error}"),
        );
    }
}

/// Refresh the adjusted files after a Manual Import, its undo, or a deletion of quotes by date.
///
/// Only the instruments whose prices changed are refreshed. The whole store is
/// checked, which takes more than a minute on a full database, only when they
/// are not known.
pub(crate) fn try_refresh_adjusted_eod_after_price_change(
    folder: &Path,
    changed: &[(String, String)],
) {
    if !adjusted_eod_store_initialized(folder) {
        return;
    }
    match open_connection_for_folder(folder, false) {
        Ok(connection) => try_refresh_adjusted_eod_after_price_change_with_connection(
            folder,
            &connection,
            changed,
        ),
        Err(error) => crate::runtime::log_data_path_event(
            "WARN",
            &format!("adjusted-eod post-commit open failed: {error}"),
        ),
    }
}

pub(crate) fn try_refresh_adjusted_eod_after_price_change_with_connection(
    folder: &Path,
    connection: &Connection,
    changed: &[(String, String)],
) {
    if changed.is_empty() {
        try_sync_adjusted_eod_after_commit_with_connection(folder, connection);
    } else {
        try_refresh_adjusted_eod_for_symbols(folder, connection, changed);
    }
}

/// Progress of the refresh that follows a daily quotation update.
/// `state` is `running`, `complete` or `failed`.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AdjustedEodRefreshEvent {
    pub state: &'static str,
    pub processed: u32,
    pub total: u32,
    pub message: String,
}

const REFRESH_EVENT_INTERVAL: Duration = Duration::from_millis(500);

/// The incremental sync after a daily quotation update, run in the background.
///
/// It waits until the update releases the price-store permit, then holds the
/// permit itself, so no other price writer overlaps it. Until an instrument is
/// reached its adjusted file fails the freshness check, and charts and scans
/// do not use it. Closing midway keeps every finished file; the next sync does
/// the rest. Returns `None` when there is no adjusted store.
pub(crate) fn run_adjusted_refresh_after_update(
    folder: &Path,
    emit: &mut dyn FnMut(AdjustedEodRefreshEvent),
) -> Option<AppResult<AdjustedEodSyncReport>> {
    if !adjusted_eod_store_initialized(folder) {
        return None;
    }
    let _permit = wait_for_price_store_operation(PriceStoreOperationKind::AdjustedStoreSync);
    emit(AdjustedEodRefreshEvent {
        state: "running",
        processed: 0,
        total: 0,
        message: "Refreshing adjusted prices in the background.".to_string(),
    });
    let (mut last_processed, mut last_total) = (0_u32, 0_u32);
    // A panic must still end in a final event, or the window would wait forever.
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let connection = open_connection_for_folder(folder, false)?;
        let mut last_event = Instant::now();
        sync_adjusted_eod_for_folder_unlocked_with_policy(
            folder,
            &connection,
            false,
            default_adjusted_basis_policy(),
            &mut |processed, total| {
                last_processed = processed;
                last_total = total;
                if last_event.elapsed() >= REFRESH_EVENT_INTERVAL {
                    last_event = Instant::now();
                    emit(AdjustedEodRefreshEvent {
                        state: "running",
                        processed,
                        total,
                        message: format!("Refreshing adjusted prices: {processed} of {total}."),
                    });
                }
            },
        )
    }))
    .unwrap_or_else(|_| Err("the refresh stopped unexpectedly".to_string()));

    let failure = match &result {
        Ok(report) => report.stop_reason.clone(),
        Err(error) => Some(error.clone()),
    };
    let (state, message) = match (&result, failure) {
        (Ok(report), None) => {
            let mut message = format!(
                "Adjusted prices refreshed: {} updated, {} already current.",
                report.symbols_written, report.symbols_up_to_date
            );
            let left = report.symbols_blocked + report.symbols_failed;
            if left > 0 {
                message.push_str(&format!(
                    " {left} could not be refreshed; see Adjusted EOD Store in Database Tools."
                ));
            }
            ("complete", message)
        }
        (_, failure) => (
            "failed",
            format!(
                "Adjusted prices are not fully refreshed: {}. Out-of-date adjusted files are not used. Sync Adjusted EOD in Database Tools to finish.",
                failure.unwrap_or_default().trim_end_matches('.')
            ),
        ),
    };
    emit(AdjustedEodRefreshEvent {
        state,
        processed: last_processed,
        total: last_total,
        message,
    });
    Some(result)
}

pub(crate) fn try_refresh_adjusted_eod_for_symbols(
    folder: &Path,
    connection: &Connection,
    targets: &[(String, String)],
) {
    if !adjusted_eod_store_initialized(folder) || targets.is_empty() {
        return;
    }
    match refresh_adjusted_eod_for_symbols(folder, connection, targets) {
        Ok(report) => {
            for issue in &report.issues {
                crate::runtime::log_data_path_event(
                    "WARN",
                    &format!(
                        "adjusted-eod refresh {} for {}:{}: {}",
                        issue.state.to_ascii_lowercase(),
                        issue.exchange,
                        issue.symbol,
                        issue.reason
                    ),
                );
            }
            if let Some(reason) = &report.stop_reason {
                crate::runtime::log_data_path_event(
                    "WARN",
                    &format!("adjusted-eod refresh stopped early: {reason}"),
                );
            }
        }
        Err(error) => {
            crate::runtime::log_data_path_event(
                "WARN",
                &format!("adjusted-eod refresh failed: {error}"),
            );
        }
    }
}

/// Refresh the adjusted files for the named instruments only (CA-03B).
///
/// A failure is recorded as a pending refresh so it can be retried later
/// without repeating any approval. Running it again with nothing changed
/// writes no file.
pub(crate) fn refresh_adjusted_eod_for_symbols(
    folder: &Path,
    connection: &Connection,
    targets: &[(String, String)],
) -> AppResult<AdjustedEodRefreshReport> {
    let mut report = AdjustedEodRefreshReport::default();
    if !adjusted_eod_store_initialized(folder) {
        return Ok(report);
    }
    let policy = default_adjusted_basis_policy();
    let root = adjusted_eod_root(folder)?;
    let guard = resilience::SharedGuard::begin(folder, &root, connection)?;
    let storage_mode = get_price_storage_mode(connection)?;

    let mut seen_inputs = HashSet::new();
    let mut refreshed_canonicals = HashSet::new();
    for (raw_exchange, raw_symbol) in targets {
        let exchange = raw_exchange.trim().to_ascii_uppercase();
        let symbol = raw_symbol.trim().to_ascii_uppercase();
        if exchange.is_empty()
            || symbol.is_empty()
            || !seen_inputs.insert((exchange.clone(), symbol.clone()))
        {
            continue;
        }
        report.requested += 1;
        if let Err(error) = guard.check() {
            report.stopped_early = true;
            report.stop_reason = Some(error);
            break;
        }
        let context = match resolve_instrument_context(connection, &symbol, &exchange) {
            Ok(Some(context)) => context,
            Ok(None) => {
                match remove_adjusted_symbol_and_state(folder, connection, &exchange, &symbol) {
                    Ok(()) => {
                        report.removed += 1;
                        let _ =
                            resilience::set_pending_refresh(connection, &exchange, &symbol, None);
                    }
                    Err(error) => {
                        record_refresh_failure(connection, &mut report, &exchange, &symbol, error);
                        if report.stopped_early {
                            break;
                        }
                    }
                }
                continue;
            }
            Err(error) => {
                record_refresh_failure(connection, &mut report, &exchange, &symbol, error);
                if report.stopped_early {
                    break;
                }
                continue;
            }
        };
        let canonical_key = (context.exchange.clone(), context.current_symbol.clone());
        if !refreshed_canonicals.insert(canonical_key) {
            continue;
        }
        match sync_symbol_with_context_single_with_policy(
            folder,
            connection,
            storage_mode,
            &context,
            false,
            policy,
        ) {
            Ok(outcome) => {
                match outcome {
                    SymbolSyncOutcome::UpToDate => report.fresh += 1,
                    SymbolSyncOutcome::Written { .. } => report.written += 1,
                    SymbolSyncOutcome::SkippedEmpty => report.skipped_empty += 1,
                }
                let _ = resilience::set_pending_refresh(
                    connection,
                    &context.exchange,
                    &context.current_symbol,
                    None,
                );
                if symbol != context.current_symbol {
                    let _ = resilience::set_pending_refresh(connection, &exchange, &symbol, None);
                }
            }
            Err(error) => {
                record_refresh_failure(
                    connection,
                    &mut report,
                    &context.exchange,
                    &context.current_symbol,
                    error,
                );
                if report.stopped_early {
                    break;
                }
                // Predecessor files are left alone while the successor is uncertain.
                continue;
            }
        }
        for member in canonical_member_symbols(&context) {
            if member != context.current_symbol {
                if let Err(error) =
                    remove_adjusted_symbol_and_state(folder, connection, &context.exchange, &member)
                {
                    crate::runtime::log_data_path_event(
                        "WARN",
                        &format!(
                            "adjusted-eod predecessor cleanup failed for {}:{}: {error}",
                            context.exchange, member
                        ),
                    );
                }
            }
        }
    }
    report.pending_refresh = resilience::load_pending_refresh(connection);
    Ok(report)
}

fn record_refresh_failure(
    connection: &Connection,
    report: &mut AdjustedEodRefreshReport,
    exchange: &str,
    symbol: &str,
    error: String,
) {
    let class = resilience::classify(&error);
    let state = match class {
        FailureClass::Blocked => {
            report.blocked += 1;
            "BLOCKED"
        }
        _ => {
            report.failed += 1;
            "FAILED"
        }
    };
    // Best effort: when the database itself is failing this write may fail too.
    let _ = resilience::set_pending_refresh(connection, exchange, symbol, Some(&error));
    if class == FailureClass::SharedInfrastructure {
        report.stopped_early = true;
        report.stop_reason = Some(error.clone());
    }
    report.issues.push(AdjustedEodInstrumentIssue {
        exchange: exchange.to_string(),
        symbol: symbol.to_string(),
        state: state.to_string(),
        reason: error,
    });
}

fn sync_adjusted_eod_for_folder_unlocked_with_policy(
    folder: &Path,
    connection: &Connection,
    full_rebuild: bool,
    policy: &dyn AdjustedBasisPolicy,
    on_progress: &mut dyn FnMut(u32, u32),
) -> AppResult<AdjustedEodSyncReport> {
    let started = Instant::now();
    let root = adjusted_eod_root(folder)?;
    // CA-03A: refuse the wrong database before anything is created or written.
    let preflight = resilience::SharedGuard::begin(folder, folder, connection)?;
    preflight.check()?;
    fs::create_dir_all(&root).map_err(|error| error.to_string())?;
    let guard = resilience::SharedGuard::begin(folder, &root, connection)?;

    let storage_mode = get_price_storage_mode(connection)?;
    let ActiveInstruments { contexts, blocked } = load_canonical_active_contexts(connection)?;
    let sqlite_stats = load_all_raw_sqlite_stats(connection)?;
    let sync_states = load_all_sync_state_rows(connection)?;

    let mut symbols_written = 0_u32;
    let mut symbols_up_to_date = 0_u32;
    let mut symbols_skipped_empty = 0_u32;
    let mut symbols_blocked = 0_u32;
    let mut symbols_failed = 0_u32;
    let mut symbols_stale = 0_u32;
    let mut symbols_missing = 0_u32;
    let mut symbols_processed = 0_u32;
    let mut records_written = 0_u64;
    let mut errors = Vec::new();
    let mut issues = Vec::new();
    let mut stop_reason: Option<String> = None;
    let mut kept_keys = HashSet::with_capacity(contexts.len());

    // Reported like any other blocked instrument. Files it already has are kept.
    for issue in blocked {
        errors.push(format!(
            "{}:{}: {}",
            issue.exchange, issue.symbol, issue.reason
        ));
        symbols_blocked += 1;
        if has_adjusted_file(folder, &issue.exchange, &issue.symbol) {
            symbols_stale += 1;
        } else {
            symbols_missing += 1;
        }
        kept_keys.insert((issue.exchange.clone(), issue.symbol.clone()));
        issues.push(issue);
    }
    let symbols_unresolved = symbols_blocked;

    for context in &contexts {
        if let Err(error) = guard.check() {
            errors.push(format!("stopped: {error}"));
            stop_reason = Some(error);
            break;
        }
        let key = (context.exchange.clone(), context.current_symbol.clone());
        match sync_symbol_with_preloaded_with_policy(
            folder,
            connection,
            storage_mode,
            context,
            sqlite_stats.get(&key_for_exchange(&context.exchange)),
            sync_states.get(&key),
            full_rebuild,
            policy,
        ) {
            Ok(SymbolSyncOutcome::UpToDate) => {
                symbols_up_to_date += 1;
                kept_keys.insert(key);
            }
            Ok(SymbolSyncOutcome::Written { records }) => {
                symbols_written += 1;
                records_written += records;
                kept_keys.insert(key);
            }
            Ok(SymbolSyncOutcome::SkippedEmpty) => {
                symbols_skipped_empty += 1;
            }
            Err(error) => {
                let class = resilience::classify(&error);
                errors.push(format!(
                    "{}:{}: {error}",
                    context.exchange, context.current_symbol
                ));
                let has_file =
                    has_adjusted_file(folder, &context.exchange, &context.current_symbol);
                if has_file {
                    kept_keys.insert(key);
                }
                if class == FailureClass::SharedInfrastructure {
                    // The same fault would hit every later instrument.
                    stop_reason = Some(error);
                    break;
                }
                if has_file {
                    symbols_stale += 1;
                } else {
                    symbols_missing += 1;
                }
                let state = if class == FailureClass::Blocked {
                    symbols_blocked += 1;
                    "BLOCKED"
                } else {
                    symbols_failed += 1;
                    "FAILED"
                };
                issues.push(AdjustedEodInstrumentIssue {
                    exchange: context.exchange.clone(),
                    symbol: context.current_symbol.clone(),
                    state: state.to_string(),
                    reason: error,
                });
            }
        }
        symbols_processed += 1;
        on_progress(symbols_processed, contexts.len() as u32);
    }

    let stopped_early = stop_reason.is_some();
    let symbols_not_processed = contexts.len() as u32 - symbols_processed;
    // CA-03B: orphan removal is only safe when the instrument list is trusted
    // and every instrument was reached. An empty list with files on disk, or a
    // run that stopped early, leaves every file and bookkeeping row in place.
    let (disk_files, _) = scan_adjusted_eod_disk_files(&root)?;
    let orphan_removal_suppressed = stopped_early
        || (contexts.is_empty() && !(disk_files.is_empty() && sync_states.is_empty()));

    let mut orphans_removed = 0_u32;
    if !orphan_removal_suppressed {
        for (exchange, symbol, path) in disk_files {
            if !kept_keys.contains(&(exchange.clone(), symbol.clone())) {
                match fs::remove_file(&path) {
                    Ok(()) => {
                        orphans_removed += 1;
                    }
                    Err(error) if error.kind() == ErrorKind::NotFound => {}
                    Err(error) => {
                        errors.push(format!("remove orphan {exchange}:{symbol}: {error}"));
                    }
                }
            }
        }

        for (exchange, symbol) in sync_states.keys() {
            if !kept_keys.contains(&(exchange.clone(), symbol.clone())) {
                if let Err(error) = delete_sync_state_row(connection, exchange, symbol) {
                    errors.push(format!("prune sync row {exchange}:{symbol}: {error}"));
                }
            }
        }
    }

    let (_, total_bytes) = scan_adjusted_eod_disk_files(&root)?;
    let mode = if full_rebuild {
        "rebuild".to_string()
    } else {
        "incremental".to_string()
    };

    // Remember what was left incomplete so status, charts and scans can say so.
    // A clean run with a clean earlier record writes nothing.
    let earlier = resilience::load_last_sync_issues(connection);
    let clean = !stopped_early && issues.is_empty();
    let earlier_clean = earlier
        .as_ref()
        .map(|record| !record.stopped_early && record.issues.is_empty())
        .unwrap_or(true);
    if !(clean && earlier_clean) {
        let record = AdjustedEodLastSyncIssues {
            recorded_at_utc: resilience::now_utc(connection),
            mode: mode.clone(),
            stopped_early,
            stop_reason: stop_reason.clone(),
            blocked_count: symbols_blocked,
            failed_count: symbols_failed,
            not_processed_count: symbols_not_processed,
            issues: issues.clone(),
        };
        if let Err(error) = resilience::store_last_sync_issues(connection, &record) {
            errors.push(format!("record sync issues: {error}"));
        }
    }

    Ok(AdjustedEodSyncReport {
        basis_key: policy.basis_key().to_string(),
        basis_label: policy.basis_label().to_string(),
        mode,
        output_folder: root.to_string_lossy().to_string(),
        symbols_inspected: contexts.len() as u32 + symbols_unresolved,
        symbols_written,
        symbols_up_to_date,
        symbols_skipped_empty,
        orphans_removed,
        records_written,
        total_bytes,
        duration_ms: started.elapsed().as_millis(),
        errors,
        symbols_blocked,
        symbols_failed,
        symbols_stale,
        symbols_missing,
        symbols_not_processed,
        stopped_early,
        stop_reason,
        orphan_removal_suppressed,
        issues,
    })
}

fn sync_symbol_with_context_single_with_policy(
    folder: &Path,
    connection: &Connection,
    storage_mode: PriceStorageMode,
    context: &ResolvedInstrumentContext,
    force: bool,
    policy: &dyn AdjustedBasisPolicy,
) -> AppResult<SymbolSyncOutcome> {
    let raw_fp = compute_raw_fingerprint_single(folder, connection, storage_mode, context)?;
    let ca_fp = ca_fingerprint(connection, context, policy);
    let existing = load_sync_state_row(connection, &context.exchange, &context.current_symbol)?;
    sync_symbol_inner_with_policy(
        folder,
        connection,
        context,
        raw_fp,
        ca_fp,
        existing.as_ref(),
        force,
        policy,
    )
}

#[allow(clippy::too_many_arguments)]
fn sync_symbol_with_preloaded_with_policy(
    folder: &Path,
    connection: &Connection,
    storage_mode: PriceStorageMode,
    context: &ResolvedInstrumentContext,
    exchange_stats: Option<&HashMap<String, RawSqliteStats>>,
    existing: Option<&SyncStateRow>,
    force: bool,
    policy: &dyn AdjustedBasisPolicy,
) -> AppResult<SymbolSyncOutcome> {
    let raw_fp = compute_raw_fingerprint_with_stats(folder, storage_mode, context, exchange_stats)?;
    let ca_fp = ca_fingerprint(connection, context, policy);
    sync_symbol_inner_with_policy(
        folder, connection, context, raw_fp, ca_fp, existing, force, policy,
    )
}

#[allow(clippy::too_many_arguments)]
fn sync_symbol_inner_with_policy(
    folder: &Path,
    connection: &Connection,
    context: &ResolvedInstrumentContext,
    raw_fp: String,
    ca_fp: String,
    existing: Option<&SyncStateRow>,
    force: bool,
    policy: &dyn AdjustedBasisPolicy,
) -> AppResult<SymbolSyncOutcome> {
    let target_path = adjusted_eod_write_path(folder, &context.exchange, &context.current_symbol)?;
    if !force {
        if let (Some(state), Some(file_len)) = (existing, regular_file_len(&target_path)?) {
            if state.basis_key == policy.basis_key()
                && state.file_size == file_len
                && state.raw_fingerprint == raw_fp
                && state.ca_fingerprint == ca_fp
            {
                return Ok(SymbolSyncOutcome::UpToDate);
            }
        }
    }

    let rows = load_canonical_adjusted_price_rows(
        folder,
        connection,
        context,
        policy.include_dividends(),
        policy.include_rights(),
    )?;
    if rows.is_empty() {
        remove_adjusted_symbol_and_state(
            folder,
            connection,
            &context.exchange,
            &context.current_symbol,
        )?;
        return Ok(SymbolSyncOutcome::SkippedEmpty);
    }

    let exchange_dir = adjusted_eod_directory(folder, &context.exchange)?;
    fs::create_dir_all(&exchange_dir).map_err(|error| error.to_string())?;

    resilience::failpoint::before_write(&context.exchange, &context.current_symbol)?;
    let last_trade_date = rows.last().map(|row| row.date.clone());
    let mut records = price_rows_to_eod_records(&rows);
    let _pair = lock_recovering_poison(&ADJUSTED_PAIR_LOCK, "adjusted-eod-pair-lock");
    let written_file = BinaryEodFile::write_all(
        &target_path,
        &context.current_symbol,
        &context.exchange,
        DEFAULT_SCALE,
        &mut records,
    )?;
    let written_count = written_file.header.record_count as i64;
    let file_size = regular_file_len(&target_path)?.unwrap_or(0);

    upsert_sync_state_row_with_policy(
        connection,
        &context.exchange,
        &context.current_symbol,
        policy.basis_key(),
        &raw_fp,
        &ca_fp,
        written_count,
        last_trade_date.as_deref(),
        file_size,
    )?;

    Ok(SymbolSyncOutcome::Written {
        records: written_count as u64,
    })
}

fn price_rows_to_eod_records(rows: &[PriceRow]) -> Vec<EodRecord> {
    let scale = DEFAULT_SCALE as f64;
    rows.iter()
        .map(|row| EodRecord {
            date: date_to_u32(&row.date),
            flags: 0,
            open: (row.open * scale).round() as i64,
            high: (row.high * scale).round() as i64,
            low: (row.low * scale).round() as i64,
            close: (row.close * scale).round() as i64,
            prev_close: (row.prev_close.unwrap_or(0.0) * scale).round() as i64,
            volume: row.volume.max(0) as u64,
            oi: row.open_interest.max(0) as u64,
        })
        .collect()
}

struct ActiveInstruments {
    contexts: Vec<ResolvedInstrumentContext>,
    /// Active instruments whose identity needs review before they can be read.
    blocked: Vec<AdjustedEodInstrumentIssue>,
}

fn has_adjusted_file(folder: &Path, exchange: &str, symbol: &str) -> bool {
    adjusted_eod_path(folder, exchange, symbol)
        .ok()
        .and_then(|path| regular_file_len(&path).ok().flatten())
        .is_some()
}

/// Every active instrument, resolved once. An identity that needs review
/// blocks only its own instrument; any other error stops the read, because it
/// would affect every instrument.
fn load_canonical_active_contexts(connection: &Connection) -> AppResult<ActiveInstruments> {
    let mut stmt = connection
        .prepare(
            "SELECT DISTINCT exchange, symbol
             FROM instruments
             WHERE COALESCE(is_active, 1) = 1
             ORDER BY exchange ASC, symbol ASC",
        )
        .map_err(|error| error.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|error| error.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| error.to_string())?;

    let mut seen = BTreeSet::new();
    let mut contexts = Vec::new();
    let mut blocked = Vec::new();
    for (exchange, symbol) in rows {
        match resolve_instrument_context(connection, &symbol, &exchange) {
            Ok(Some(context)) => {
                let key = (context.exchange.clone(), context.current_symbol.clone());
                if seen.insert(key) {
                    contexts.push(context);
                }
            }
            Ok(None) => {}
            Err(error) if resilience::classify(&error) == FailureClass::Blocked => {
                blocked.push(AdjustedEodInstrumentIssue {
                    exchange,
                    symbol,
                    state: "BLOCKED".to_string(),
                    reason: error,
                });
            }
            Err(error) => return Err(error),
        }
    }
    Ok(ActiveInstruments { contexts, blocked })
}

pub(crate) fn key_for_exchange(exchange: &str) -> String {
    exchange.trim().to_ascii_uppercase()
}

pub(crate) fn load_all_raw_sqlite_stats(
    connection: &Connection,
) -> AppResult<HashMap<String, HashMap<String, RawSqliteStats>>> {
    let mut stmt = connection
        .prepare(
            "SELECT
               exchange,
               symbol,
               COUNT(*),
               COALESCE(MIN(date), ''),
               COALESCE(MAX(date), ''),
               COALESCE(TOTAL(open), 0.0),
               COALESCE(TOTAL(high), 0.0),
               COALESCE(TOTAL(low), 0.0),
               COALESCE(TOTAL(close), 0.0),
               COALESCE(TOTAL(volume), 0.0)
             FROM eod_prices
             GROUP BY exchange, symbol",
        )
        .map_err(|error| error.to_string())?;
    let mut out: HashMap<String, HashMap<String, RawSqliteStats>> = HashMap::new();
    let rows = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                RawSqliteStats {
                    count: row.get(2)?,
                    min_date: row.get(3)?,
                    max_date: row.get(4)?,
                    sum_open: row.get(5)?,
                    sum_high: row.get(6)?,
                    sum_low: row.get(7)?,
                    sum_close: row.get(8)?,
                    sum_volume: row.get(9)?,
                },
            ))
        })
        .map_err(|error| error.to_string())?;
    for row in rows {
        let (exchange, symbol, stats) = row.map_err(|error| error.to_string())?;
        out.entry(key_for_exchange(&exchange))
            .or_default()
            .insert(symbol.trim().to_ascii_uppercase(), stats);
    }
    Ok(out)
}

fn load_single_raw_sqlite_stats(
    connection: &Connection,
    exchange: &str,
    symbol: &str,
) -> AppResult<RawSqliteStats> {
    connection
        .query_row(
            "SELECT
               COUNT(*),
               COALESCE(MIN(date), ''),
               COALESCE(MAX(date), ''),
               COALESCE(TOTAL(open), 0.0),
               COALESCE(TOTAL(high), 0.0),
               COALESCE(TOTAL(low), 0.0),
               COALESCE(TOTAL(close), 0.0),
               COALESCE(TOTAL(volume), 0.0)
             FROM eod_prices
             WHERE exchange = ? AND symbol = ?",
            params![exchange, symbol],
            |row| {
                Ok(RawSqliteStats {
                    count: row.get(0)?,
                    min_date: row.get(1)?,
                    max_date: row.get(2)?,
                    sum_open: row.get(3)?,
                    sum_high: row.get(4)?,
                    sum_low: row.get(5)?,
                    sum_close: row.get(6)?,
                    sum_volume: row.get(7)?,
                })
            },
        )
        .map_err(|error| error.to_string())
}

fn compute_raw_fingerprint_single(
    folder: &Path,
    connection: &Connection,
    storage_mode: PriceStorageMode,
    context: &ResolvedInstrumentContext,
) -> AppResult<String> {
    let members = canonical_member_symbols(context);
    let mut member_stats = HashMap::with_capacity(members.len());
    for member in &members {
        let stats = load_single_raw_sqlite_stats(connection, &context.exchange, member)?;
        member_stats.insert(member.trim().to_ascii_uppercase(), stats);
    }
    compute_raw_fingerprint_with_stats(folder, storage_mode, context, Some(&member_stats))
}

pub(super) fn compute_raw_fingerprint_with_stats(
    folder: &Path,
    storage_mode: PriceStorageMode,
    context: &ResolvedInstrumentContext,
    exchange_stats: Option<&HashMap<String, RawSqliteStats>>,
) -> AppResult<String> {
    let mut hasher = Sha256::new();
    let mode_tag = storage_mode.as_str();
    hasher.update(mode_tag.as_bytes());
    hasher.update([0]);
    hasher.update(context.exchange.as_bytes());
    hasher.update([0]);
    hasher.update(context.current_symbol.as_bytes());

    let default_stats = RawSqliteStats::default();
    for member in canonical_member_symbols(context) {
        hasher.update([1]);
        hasher.update(member.as_bytes());
        hasher.update([0]);

        let raw_bin_path = eod_path(folder, &context.exchange, &member)?;
        match regular_file_meta(&raw_bin_path)? {
            Some((len, mtime_ns)) => {
                hasher.update(b"file");
                hasher.update(len.to_le_bytes());
                hasher.update(mtime_ns.to_le_bytes());
            }
            None => {
                hasher.update(b"nofile");
            }
        }

        let stats = exchange_stats
            .and_then(|map| map.get(&member.trim().to_ascii_uppercase()))
            .unwrap_or(&default_stats);
        hasher.update(stats.count.to_le_bytes());
        hasher.update(stats.min_date.as_bytes());
        hasher.update([0]);
        hasher.update(stats.max_date.as_bytes());
        hasher.update([0]);
        hasher.update(stats.sum_open.to_bits().to_le_bytes());
        hasher.update(stats.sum_high.to_bits().to_le_bytes());
        hasher.update(stats.sum_low.to_bits().to_le_bytes());
        hasher.update(stats.sum_close.to_bits().to_le_bytes());
        hasher.update(stats.sum_volume.to_bits().to_le_bytes());
    }

    Ok(format!("{:x}", hasher.finalize()))
}

/// ACP-10: data-state fingerprint per scan target for the pattern scan cache.
///
/// `None` means the target does not resolve to an instrument, so it must not be cached.
/// The raw part is the same fingerprint the adjusted mirror relies on (`.eod` size and
/// modified time per member plus the SQLite row statistics). For a symbol that is scanned on
/// its built daily file, that file and its unfinished day count too. With
/// `include_corporate_actions` the hash also covers every corporate-action row rather than
/// one basis policy, so any corporate-action change invalidates adjusted-basis entries
/// whichever dividend or rights flags the scan used.
pub(crate) fn compute_scan_cache_fingerprints(
    folder: &Path,
    connection: &Connection,
    targets: &[(String, String)],
    include_corporate_actions: bool,
) -> AppResult<Vec<Option<String>>> {
    let storage_mode = get_price_storage_mode(connection)?;
    let sqlite_stats = load_all_raw_sqlite_stats(connection)?;
    let mut fingerprints = Vec::with_capacity(targets.len());
    for (raw_exchange, raw_symbol) in targets {
        let exchange = raw_exchange.trim().to_ascii_uppercase();
        let symbol = raw_symbol.trim().to_ascii_uppercase();
        if exchange.is_empty() || symbol.is_empty() {
            fingerprints.push(None);
            continue;
        }
        let Some(context) = resolve_instrument_context(connection, &symbol, &exchange)? else {
            fingerprints.push(None);
            continue;
        };
        let raw_fp = compute_raw_fingerprint_with_stats(
            folder,
            storage_mode,
            &context,
            sqlite_stats.get(&key_for_exchange(&context.exchange)),
        )?;
        let mut hasher = Sha256::new();
        // v2: an entry made before SCN-4 may hold matches of the other daily bars.
        hasher.update(b"acp10-scan-cache-v2");
        hasher.update([0]);
        hasher.update(raw_fp.as_bytes());
        if reads_built_daily(folder, connection, &context)? {
            let path = daily_built_path(folder, &context.exchange, &context.current_symbol)?;
            let (len, mtime_ns) = regular_file_meta(&path)?.unwrap_or_default();
            let built = describe_built_daily(
                folder,
                connection,
                &context.exchange,
                &context.current_symbol,
            )?;
            hasher.update(b"built");
            hasher.update(len.to_le_bytes());
            hasher.update(mtime_ns.to_le_bytes());
            hasher.update(built.unfinished_date.unwrap_or_default().as_bytes());
            hasher.update([0]);
        }
        if let Some(routing) =
            resilience::routing_version(connection, &context.exchange, &context.current_symbol)
        {
            hasher.update(b"ca03-routing-v1");
            hasher.update(routing.as_bytes());
        }
        if include_corporate_actions {
            let mut actions: Vec<(&str, &str, i64, u64, i64, Option<u64>, Option<&str>)> = context
                .corporate_actions
                .iter()
                .map(|action| {
                    (
                        action.effective_date.as_str(),
                        action.action_type.as_str(),
                        action.id,
                        action.factor.to_bits(),
                        action.adjust_volume,
                        action.cash_amount.map(f64::to_bits),
                        action.source.as_deref(),
                    )
                })
                .collect();
            actions.sort_unstable();
            for (effective_date, action_type, id, factor_bits, adjust_volume, cash_bits, source) in
                actions
            {
                hasher.update([1]);
                hasher.update(effective_date.as_bytes());
                hasher.update([0]);
                hasher.update(action_type.as_bytes());
                hasher.update([0]);
                hasher.update(id.to_le_bytes());
                hasher.update(factor_bits.to_le_bytes());
                hasher.update(adjust_volume.to_le_bytes());
                hasher.update(cash_bits.unwrap_or(u64::MAX).to_le_bytes());
                hasher.update(source.unwrap_or("").as_bytes());
                hasher.update([0]);
            }
        }
        fingerprints.push(Some(format!("{:x}", hasher.finalize())));
    }
    Ok(fingerprints)
}

/// Corporate-action fingerprint plus the reviewed read-time routing version
/// (CA-03). With no stored mapping this equals the earlier fingerprint.
fn ca_fingerprint(
    connection: &Connection,
    context: &ResolvedInstrumentContext,
    policy: &dyn AdjustedBasisPolicy,
) -> String {
    resilience::with_routing(
        compute_ca_fingerprint_with_policy(&context.corporate_actions, policy),
        resilience::routing_version(connection, &context.exchange, &context.current_symbol)
            .as_deref(),
    )
}

pub(crate) fn with_routing_version(fingerprint: String, routing: Option<&str>) -> String {
    resilience::with_routing(fingerprint, routing)
}

pub(super) fn compute_ca_fingerprint_with_policy(
    actions: &[CorporateActionRow],
    policy: &dyn AdjustedBasisPolicy,
) -> String {
    let mut canonical_actions: Vec<(&str, &str, i64, u64, i64)> = actions
        .iter()
        .filter(|action| {
            policy.includes_action_source(action.source.as_deref())
                && policy.includes_action_type(action.action_type.as_str())
        })
        .map(|action| {
            (
                action.effective_date.as_str(),
                action.action_type.as_str(),
                action.id,
                action.factor.to_bits(),
                action.adjust_volume,
            )
        })
        .collect();
    canonical_actions.sort_unstable();

    let mut hasher = Sha256::new();
    hasher.update(policy.basis_key().as_bytes());
    for (effective_date, action_type, id, factor_bits, adjust_volume) in canonical_actions {
        hasher.update([1]);
        hasher.update(effective_date.as_bytes());
        hasher.update([0]);
        hasher.update(action_type.as_bytes());
        hasher.update([0]);
        hasher.update(id.to_le_bytes());
        hasher.update(factor_bits.to_le_bytes());
        hasher.update(adjust_volume.to_le_bytes());
    }
    format!("{:x}", hasher.finalize())
}

pub(crate) fn regular_file_len(path: &Path) -> AppResult<Option<u64>> {
    Ok(regular_file_meta(path)?.map(|(len, _)| len))
}

fn regular_file_meta(path: &Path) -> AppResult<Option<(u64, i128)>> {
    let metadata = match fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
        Err(error) => {
            return Err(format!(
                "Cannot inspect storage file {}: {error}",
                path.display()
            ))
        }
    };
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
        if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err(format!(
                "Storage file is a reparse point: {}",
                path.display()
            ));
        }
    }
    if metadata.file_type().is_symlink() || !metadata.is_file() {
        return Err(format!("Unexpected storage file type: {}", path.display()));
    }
    let mtime_ns = metadata
        .modified()
        .ok()
        .and_then(|modified| modified.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_nanos() as i128)
        .unwrap_or(0);
    Ok(Some((metadata.len(), mtime_ns)))
}

fn load_sync_state_row(
    connection: &Connection,
    exchange: &str,
    symbol: &str,
) -> AppResult<Option<SyncStateRow>> {
    connection
        .query_row(
            "SELECT basis_key, raw_fingerprint, ca_fingerprint, bar_count, file_size, synced_at_utc
             FROM adjusted_eod_sync_state
             WHERE exchange = ? AND symbol = ?",
            params![exchange, symbol],
            |row| {
                Ok(SyncStateRow {
                    basis_key: row.get(0)?,
                    raw_fingerprint: row.get(1)?,
                    ca_fingerprint: row.get(2)?,
                    bar_count: row.get(3)?,
                    file_size: row.get::<_, i64>(4)?.max(0) as u64,
                    synced_at_utc: row.get(5)?,
                })
            },
        )
        .optional()
        .map_err(|error| error.to_string())
}

pub(crate) fn load_all_sync_state_rows(
    connection: &Connection,
) -> AppResult<HashMap<(String, String), SyncStateRow>> {
    let mut stmt = connection
        .prepare(
            "SELECT exchange, symbol, basis_key, raw_fingerprint, ca_fingerprint, bar_count, file_size, synced_at_utc
             FROM adjusted_eod_sync_state",
        )
        .map_err(|error| error.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                SyncStateRow {
                    basis_key: row.get(2)?,
                    raw_fingerprint: row.get(3)?,
                    ca_fingerprint: row.get(4)?,
                    bar_count: row.get(5)?,
                    file_size: row.get::<_, i64>(6)?.max(0) as u64,
                    synced_at_utc: row.get(7)?,
                },
            ))
        })
        .map_err(|error| error.to_string())?;
    let mut map = HashMap::new();
    for row in rows {
        let (exchange, symbol, state) = row.map_err(|error| error.to_string())?;
        map.insert((exchange, symbol), state);
    }
    Ok(map)
}

#[allow(clippy::too_many_arguments)]
fn upsert_sync_state_row_with_policy(
    connection: &Connection,
    exchange: &str,
    symbol: &str,
    basis_key: &str,
    raw_fingerprint: &str,
    ca_fingerprint: &str,
    bar_count: i64,
    last_trade_date: Option<&str>,
    file_size: u64,
) -> AppResult<()> {
    connection
        .execute(
            "INSERT INTO adjusted_eod_sync_state (
               exchange, symbol, basis_key, raw_fingerprint, ca_fingerprint,
               bar_count, last_trade_date, file_size, synced_at_utc
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
             ON CONFLICT(exchange, symbol) DO UPDATE SET
               basis_key = excluded.basis_key,
               raw_fingerprint = excluded.raw_fingerprint,
               ca_fingerprint = excluded.ca_fingerprint,
               bar_count = excluded.bar_count,
               last_trade_date = excluded.last_trade_date,
               file_size = excluded.file_size,
               synced_at_utc = excluded.synced_at_utc",
            params![
                exchange,
                symbol,
                basis_key,
                raw_fingerprint,
                ca_fingerprint,
                bar_count,
                last_trade_date,
                file_size as i64,
            ],
        )
        .map_err(|error| error.to_string())?;
    Ok(())
}

fn delete_sync_state_row(connection: &Connection, exchange: &str, symbol: &str) -> AppResult<()> {
    connection
        .execute(
            "DELETE FROM adjusted_eod_sync_state WHERE exchange = ? AND symbol = ?",
            params![exchange, symbol],
        )
        .map_err(|error| error.to_string())?;
    Ok(())
}

fn remove_adjusted_symbol_and_state(
    folder: &Path,
    connection: &Connection,
    exchange: &str,
    symbol: &str,
) -> AppResult<()> {
    let path = adjusted_eod_path(folder, exchange, symbol)?;
    let _pair = lock_recovering_poison(&ADJUSTED_PAIR_LOCK, "adjusted-eod-pair-lock");
    match fs::remove_file(&path) {
        Ok(()) => {}
        Err(error) if error.kind() == ErrorKind::NotFound => {}
        Err(error) => return Err(error.to_string()),
    }
    delete_sync_state_row(connection, exchange, symbol)
}

fn scan_adjusted_eod_disk_files(
    root: &Path,
) -> AppResult<(Vec<(String, String, std::path::PathBuf)>, u64)> {
    let mut files = Vec::new();
    let mut total_bytes = 0_u64;
    if !root.exists() {
        return Ok((files, 0));
    }
    let exchanges = fs::read_dir(root).map_err(|error| error.to_string())?;
    for ex_entry in exchanges {
        let ex_entry = ex_entry.map_err(|error| error.to_string())?;
        let ex_type = ex_entry.file_type().map_err(|error| error.to_string())?;
        if !ex_type.is_dir() || ex_type.is_symlink() {
            continue;
        }
        let exchange = ex_entry.file_name().to_string_lossy().to_string();
        let sym_entries = fs::read_dir(ex_entry.path()).map_err(|error| error.to_string())?;
        for sym_entry in sym_entries {
            let sym_entry = sym_entry.map_err(|error| error.to_string())?;
            let sym_type = sym_entry.file_type().map_err(|error| error.to_string())?;
            if !sym_type.is_file() || sym_type.is_symlink() {
                continue;
            }
            let file_name = sym_entry.file_name().to_string_lossy().to_string();
            let Some(symbol) = file_name.strip_suffix(".eod") else {
                continue;
            };
            let len = sym_entry
                .metadata()
                .map_err(|error| error.to_string())?
                .len();
            total_bytes += len;
            files.push((exchange.clone(), symbol.to_string(), sym_entry.path()));
        }
    }
    files.sort_by(|left, right| left.0.cmp(&right.0).then(left.1.cmp(&right.1)));
    Ok((files, total_bytes))
}

#[cfg(test)]
mod ca03_tests;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::bootstrap::prepare_database_connection;
    use crate::database::storage_paths::eod_write_path;

    struct TotalReturnPolicy;

    impl AdjustedBasisPolicy for TotalReturnPolicy {
        fn basis_key(&self) -> &str {
            "split_bonus_dividend_v1"
        }

        fn basis_label(&self) -> &str {
            "Split + Bonus + Demerger + Dividend"
        }

        fn include_dividends(&self) -> bool {
            true
        }

        fn include_rights(&self) -> bool {
            false
        }
    }

    pub(super) fn setup_db(folder: &Path) -> Connection {
        let db_file = folder.join(crate::database::DATABASE_FILE_NAME);
        let connection = Connection::open(&db_file).unwrap();
        prepare_database_connection(&connection).unwrap();
        connection
    }

    pub(super) fn insert_instrument(
        connection: &Connection,
        exchange: &str,
        symbol: &str,
        is_active: i64,
    ) {
        connection
            .execute(
                "INSERT INTO instruments (symbol, exchange, name, is_active) VALUES (?, ?, ?, ?)",
                params![symbol, exchange, symbol, is_active],
            )
            .unwrap();
    }

    pub(super) fn write_raw_eod(
        folder: &Path,
        exchange: &str,
        symbol: &str,
        bars: &[(u32, f64, u64)],
    ) {
        let path = eod_write_path(folder, exchange, symbol).unwrap();
        let mut records: Vec<EodRecord> = bars
            .iter()
            .enumerate()
            .map(|(idx, &(date, close, volume))| {
                let scaled = (close * DEFAULT_SCALE as f64).round() as i64;
                let prev_close = if idx == 0 {
                    0
                } else {
                    (bars[idx - 1].1 * DEFAULT_SCALE as f64).round() as i64
                };
                EodRecord {
                    date,
                    flags: 0,
                    open: scaled,
                    high: (close * 1.02 * DEFAULT_SCALE as f64).round() as i64,
                    low: (close * 0.98 * DEFAULT_SCALE as f64).round() as i64,
                    close: scaled,
                    prev_close,
                    volume,
                    oi: 0,
                }
            })
            .collect();
        BinaryEodFile::write_all(path, symbol, exchange, DEFAULT_SCALE, &mut records).unwrap();
    }

    pub(super) fn insert_action(
        connection: &Connection,
        exchange: &str,
        symbol: &str,
        effective_date: &str,
        action_type: &str,
        factor: f64,
        adjust_volume: i64,
    ) -> i64 {
        connection
            .execute(
                "INSERT INTO corporate_actions (symbol, exchange, effective_date, action_type, factor, adjust_volume, cash_amount, source)
                 VALUES (?, ?, ?, ?, ?, ?, ?, 'OFFICIAL')",
                params![
                    symbol,
                    exchange,
                    effective_date,
                    action_type,
                    factor,
                    adjust_volume,
                    if action_type == "DIVIDEND" { Some(10.0) } else { None::<f64> },
                ],
            )
            .unwrap();
        connection.last_insert_rowid()
    }

    /// ACP-10: the scan-cache fingerprint must move whenever the bars or (for adjusted
    /// bases) the corporate actions of a symbol change, and only for that symbol.
    #[test]
    fn acp10_scan_cache_fingerprint_tracks_bars_and_corporate_actions_per_symbol() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path();
        let connection = setup_db(folder);
        insert_instrument(&connection, "NSE", "AAA", 1);
        insert_instrument(&connection, "NSE", "BBB", 1);
        write_raw_eod(folder, "NSE", "AAA", &[(20240101, 100.0, 1_000)]);
        write_raw_eod(folder, "NSE", "BBB", &[(20240101, 50.0, 2_000)]);
        let targets = vec![
            ("nse".to_string(), " aaa ".to_string()),
            ("NSE".to_string(), "BBB".to_string()),
            ("NSE".to_string(), "MISSING".to_string()),
            ("NSE".to_string(), "".to_string()),
        ];
        let read = |include_actions: bool| {
            compute_scan_cache_fingerprints(folder, &connection, &targets, include_actions).unwrap()
        };

        let raw_before = read(false);
        assert_eq!(raw_before.len(), 4);
        assert!(raw_before[0].is_some() && raw_before[1].is_some());
        assert_ne!(raw_before[0], raw_before[1]);
        assert_eq!(raw_before[2], None, "an unknown symbol is never cacheable");
        assert_eq!(raw_before[3], None, "an empty symbol is never cacheable");
        assert_eq!(raw_before, read(false), "unchanged data is stable");

        // A new bar for AAA changes only AAA.
        write_raw_eod(
            folder,
            "NSE",
            "AAA",
            &[(20240101, 100.0, 1_000), (20240102, 101.0, 1_100)],
        );
        let raw_after = read(false);
        assert_ne!(raw_after[0], raw_before[0]);
        assert_eq!(raw_after[1], raw_before[1]);

        // A corporate action changes the adjusted fingerprint but not the raw one.
        let adjusted_before = read(true);
        insert_action(&connection, "NSE", "BBB", "2024-01-02", "DIVIDEND", 1.0, 0);
        let adjusted_after = read(true);
        assert_ne!(adjusted_after[1], adjusted_before[1]);
        assert_eq!(adjusted_after[0], adjusted_before[0]);
        assert_eq!(read(false)[1], raw_after[1]);
    }

    /// The file header has room for 32 bytes of the symbol; some NSE index names are longer.
    #[test]
    fn adjusted_rows_are_read_for_a_symbol_longer_than_the_file_header() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path();
        let connection = setup_db(folder);
        let long = "NIFTYTOTALMARKETMOMENTUMQUALITY50";
        assert_eq!(long.len(), 33);
        insert_instrument(&connection, "NSE_INDEX", long, 1);
        let bars = [(20240101, 100.0, 0), (20240102, 101.0, 0)];
        write_raw_eod(folder, "NSE_INDEX", long, &bars);
        sync_adjusted_eod_for_folder(folder, &connection, false).unwrap();
        let context = resolve_instrument_context(&connection, long, "NSE_INDEX")
            .unwrap()
            .unwrap();
        let read = || {
            try_read_fresh_adjusted_price_rows(
                folder,
                &connection,
                &context,
                "1900-01-01",
                "2100-12-31",
                None,
            )
            .unwrap()
        };
        let closes: Vec<_> = read().expect("fresh").iter().map(|row| row.close).collect();
        assert_eq!(closes, [100.0, 101.0]);

        // Another symbol in the header is still refused.
        let path = adjusted_eod_path(folder, "NSE_INDEX", long).unwrap();
        let mut bytes = fs::read(&path).unwrap();
        bytes[16] = b'X';
        fs::write(&path, bytes).unwrap();
        assert!(read().is_none());
    }

    #[test]
    fn p1b_custom_adjusted_basis_policy_controls_fingerprints_dividends_and_staleness() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path();
        let connection = setup_db(folder);

        insert_instrument(&connection, "NASDAQ", "AAPL", 1);
        write_raw_eod(
            folder,
            "NASDAQ",
            "AAPL",
            &[(20240101, 200.0, 100), (20240102, 190.0, 120)],
        );
        insert_action(
            &connection,
            "NASDAQ",
            "AAPL",
            "2024-01-02",
            "DIVIDEND",
            1.05,
            0,
        );

        let policy = TotalReturnPolicy;
        let report =
            sync_adjusted_eod_for_folder_with_policy(folder, &connection, false, &policy).unwrap();
        assert_eq!(report.basis_key, "split_bonus_dividend_v1");
        assert_eq!(report.symbols_written, 1);

        assert!(is_symbol_adjusted_eod_fresh_with_policy(
            folder,
            &connection,
            "NASDAQ",
            "AAPL",
            &policy
        )
        .unwrap());
        // Cross-policy inspection must fail closed as stale (basis mismatch).
        assert!(!is_symbol_adjusted_eod_fresh(folder, &connection, "NASDAQ", "AAPL").unwrap());

        let context = resolve_instrument_context(&connection, "AAPL", "NASDAQ")
            .unwrap()
            .unwrap();
        let fast_rows = try_read_fresh_adjusted_price_rows_with_policy(
            folder,
            &connection,
            &context,
            "1900-01-01",
            "2100-12-31",
            None,
            &policy,
        )
        .unwrap()
        .expect("fresh under TotalReturnPolicy");
        let expected =
            load_canonical_adjusted_price_rows(folder, &connection, &context, true, false).unwrap();
        assert_eq!(fast_rows.len(), expected.len());
        assert_eq!(fast_rows[0].close, expected[0].close);

        assert!(try_read_fresh_adjusted_price_rows(
            folder,
            &connection,
            &context,
            "1900-01-01",
            "2100-12-31",
            None,
        )
        .unwrap()
        .is_none());
    }

    #[test]
    fn adjusted_eod_matches_eod_data_1_to_1_across_split_bonus_demerger_rights_and_excludes_dividend(
    ) {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path();
        let connection = setup_db(folder);

        insert_instrument(&connection, "NSE", "ALPHA", 1);
        write_raw_eod(
            folder,
            "NSE",
            "ALPHA",
            &[
                (20240101, 1000.0, 100),
                (20240102, 1000.0, 100),
                (20240103, 500.0, 200),
                (20240104, 250.0, 400),
                (20240105, 220.0, 400),
                (20240106, 200.0, 420),
            ],
        );

        // Split (2:1), Bonus (2:1), Demerger (factor 1.25), Rights (1.1), plus Dividend (excluded from canonical).
        insert_action(&connection, "NSE", "ALPHA", "2024-01-03", "SPLIT", 2.0, 1);
        insert_action(&connection, "NSE", "ALPHA", "2024-01-04", "BONUS", 2.0, 1);
        insert_action(
            &connection,
            "NSE",
            "ALPHA",
            "2024-01-05",
            "DEMERGER",
            1.25,
            0,
        );
        insert_action(&connection, "NSE", "ALPHA", "2024-01-06", "RIGHTS", 1.1, 0);
        insert_action(
            &connection,
            "NSE",
            "ALPHA",
            "2024-01-06",
            "DIVIDEND",
            1.05,
            0,
        );

        let raw_path = eod_path(folder, "NSE", "ALPHA").unwrap();
        let raw_bytes_before = fs::read(&raw_path).unwrap();

        let report = sync_adjusted_eod_for_folder(folder, &connection, false).unwrap();
        assert_eq!(report.symbols_written, 1);
        assert_eq!(report.errors, Vec::<String>::new());
        assert_eq!(fs::read(&raw_path).unwrap(), raw_bytes_before);

        assert!(is_symbol_adjusted_eod_fresh(folder, &connection, "NSE", "ALPHA").unwrap());

        let adj_path = adjusted_eod_path(folder, "NSE", "ALPHA").unwrap();
        let adj_records = BinaryEodFile::open(&adj_path).unwrap().read_all().unwrap();
        let context = resolve_instrument_context(&connection, "ALPHA", "NSE")
            .unwrap()
            .unwrap();
        let expected_canonical =
            load_canonical_adjusted_price_rows(folder, &connection, &context, false, true).unwrap();
        let with_dividends =
            load_canonical_adjusted_price_rows(folder, &connection, &context, true, true).unwrap();

        assert_eq!(adj_records.len(), expected_canonical.len());
        for (bin, row) in adj_records.iter().zip(expected_canonical.iter()) {
            assert_eq!(bin.date, date_to_u32(&row.date));
            assert_eq!(bin.open, (row.open * DEFAULT_SCALE as f64).round() as i64);
            assert_eq!(bin.high, (row.high * DEFAULT_SCALE as f64).round() as i64);
            assert_eq!(bin.low, (row.low * DEFAULT_SCALE as f64).round() as i64);
            assert_eq!(bin.close, (row.close * DEFAULT_SCALE as f64).round() as i64);
            assert_eq!(bin.volume, row.volume as u64);
        }
        assert_ne!(
            adj_records[0].close,
            (with_dividends[0].close * DEFAULT_SCALE as f64).round() as i64,
            "Dividends must stay excluded from canonical Option A eod_adjusted store"
        );
    }

    #[test]
    fn adjusted_eod_detects_staleness_and_incremental_sync_updates_only_stale_symbol() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path();
        let connection = setup_db(folder);

        insert_instrument(&connection, "NSE", "AAA", 1);
        insert_instrument(&connection, "NSE", "BBB", 1);
        write_raw_eod(
            folder,
            "NSE",
            "AAA",
            &[(20240101, 100.0, 10), (20240102, 100.0, 10)],
        );
        write_raw_eod(
            folder,
            "NSE",
            "BBB",
            &[(20240101, 200.0, 20), (20240102, 200.0, 20)],
        );

        let first = sync_adjusted_eod_for_folder(folder, &connection, false).unwrap();
        assert_eq!(first.symbols_written, 2);

        // Mutate BBB by adding a Split, leaving AAA untouched.
        let split_id = insert_action(&connection, "NSE", "BBB", "2024-01-02", "SPLIT", 2.0, 1);
        assert!(is_symbol_adjusted_eod_fresh(folder, &connection, "NSE", "AAA").unwrap());
        assert!(!is_symbol_adjusted_eod_fresh(folder, &connection, "NSE", "BBB").unwrap());

        let status = get_adjusted_eod_status_for_folder(folder, &connection).unwrap();
        assert_eq!(status.synced_count, 1);
        assert_eq!(status.stale_count, 1);
        assert_eq!(status.missing_count, 0);

        let incremental = sync_adjusted_eod_for_folder(folder, &connection, false).unwrap();
        assert_eq!(incremental.symbols_written, 1);
        assert_eq!(incremental.symbols_up_to_date, 1);
        assert!(is_symbol_adjusted_eod_fresh(folder, &connection, "NSE", "BBB").unwrap());

        // Simulate revocation of Split on BBB + raw append on AAA.
        connection
            .execute(
                "DELETE FROM corporate_actions WHERE id = ?",
                params![split_id],
            )
            .unwrap();
        write_raw_eod(
            folder,
            "NSE",
            "AAA",
            &[
                (20240101, 100.0, 10),
                (20240102, 100.0, 10),
                (20240103, 105.0, 15),
            ],
        );
        assert!(!is_symbol_adjusted_eod_fresh(folder, &connection, "NSE", "AAA").unwrap());
        assert!(!is_symbol_adjusted_eod_fresh(folder, &connection, "NSE", "BBB").unwrap());

        let after_revoke = sync_adjusted_eod_for_folder(folder, &connection, false).unwrap();
        assert_eq!(after_revoke.symbols_written, 2);
        let bbb_records = BinaryEodFile::open(adjusted_eod_path(folder, "NSE", "BBB").unwrap())
            .unwrap()
            .read_all()
            .unwrap();
        assert_eq!(
            bbb_records[0].close,
            (200.0 * DEFAULT_SCALE as f64).round() as i64
        );
    }

    #[test]
    fn adjusted_eod_merges_rename_lineage_and_prunes_orphans() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path();
        let connection = setup_db(folder);

        insert_instrument(&connection, "NSE", "OLDCO", 1);
        write_raw_eod(folder, "NSE", "OLDCO", &[(20240101, 100.0, 10)]);
        sync_adjusted_eod_for_folder(folder, &connection, false).unwrap();
        assert!(adjusted_eod_path(folder, "NSE", "OLDCO").unwrap().is_file());

        // Rename OLDCO -> NEWCO while OLDCO raw bars stay under OLDCO.eod.
        connection
            .execute(
                "UPDATE instruments SET is_active = 0 WHERE exchange = 'NSE' AND symbol = 'OLDCO'",
                [],
            )
            .unwrap();
        insert_instrument(&connection, "NSE", "NEWCO", 1);
        write_raw_eod(folder, "NSE", "NEWCO", &[(20240102, 110.0, 20)]);
        connection
            .execute(
                "INSERT INTO instrument_identity_history
                   (exchange, current_symbol, old_symbol, new_symbol, effective_date, change_type)
                 VALUES ('NSE', 'NEWCO', 'OLDCO', 'NEWCO', '2024-01-02', 'SYMBOL_CHANGE')",
                [],
            )
            .unwrap();

        let status_before = get_adjusted_eod_status_for_folder(folder, &connection).unwrap();
        assert_eq!(status_before.orphan_count, 1);
        assert_eq!(status_before.missing_count, 1);

        let report = sync_adjusted_eod_for_folder(folder, &connection, false).unwrap();
        assert_eq!(report.orphans_removed, 1);
        assert_eq!(report.symbols_written, 1);
        assert!(!adjusted_eod_path(folder, "NSE", "OLDCO").unwrap().exists());
        let merged = BinaryEodFile::open(adjusted_eod_path(folder, "NSE", "NEWCO").unwrap())
            .unwrap()
            .read_all()
            .unwrap();
        assert_eq!(merged.len(), 2);
        assert_eq!(merged[0].date, 20240101);
        assert_eq!(merged[1].date, 20240102);
    }

    #[test]
    fn post_commit_refresh_is_noop_when_uninitialized_and_refreshes_when_initialized() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path();
        let connection = setup_db(folder);
        insert_instrument(&connection, "NSE", "SYM1", 1);
        write_raw_eod(folder, "NSE", "SYM1", &[(20240101, 100.0, 10)]);

        // Uninitialized store stays untouched.
        try_refresh_adjusted_eod_for_symbols(
            folder,
            &connection,
            &[("NSE".to_string(), "SYM1".to_string())],
        );
        assert!(!adjusted_eod_store_initialized(folder));

        // Initialize store, then mutate via raw + split and call post-commit refresh.
        sync_adjusted_eod_for_folder(folder, &connection, false).unwrap();
        insert_action(&connection, "NSE", "SYM1", "2024-01-02", "SPLIT", 2.0, 1);
        write_raw_eod(
            folder,
            "NSE",
            "SYM1",
            &[(20240101, 100.0, 10), (20240102, 55.0, 20)],
        );
        assert!(!is_symbol_adjusted_eod_fresh(folder, &connection, "NSE", "SYM1").unwrap());

        try_refresh_adjusted_eod_for_symbols(
            folder,
            &connection,
            &[("NSE".to_string(), "SYM1".to_string())],
        );
        assert!(is_symbol_adjusted_eod_fresh(folder, &connection, "NSE", "SYM1").unwrap());
    }

    #[test]
    fn deleting_a_date_refreshes_only_the_instruments_that_lost_a_quote() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path();
        let connection = setup_db(folder);
        let two_days = [(20240101, 100.0, 10), (20240102, 101.0, 11)];
        for (symbol, bars) in [
            ("BOTHA", &two_days[..]),
            ("BOTHB", &two_days[..]),
            ("EARLY", &two_days[..1]),
            ("ONLY", &two_days[1..]),
        ] {
            insert_instrument(&connection, "NSE", symbol, 1);
            write_raw_eod(folder, "NSE", symbol, bars);
        }
        sync_adjusted_eod_for_folder(folder, &connection, false).unwrap();
        let fresh = |symbol: &str| {
            is_symbol_adjusted_eod_fresh(folder, &connection, "NSE", symbol).unwrap()
        };
        let adjusted = |symbol: &str| adjusted_eod_path(folder, "NSE", symbol).unwrap();
        // EARLY is out of date from before, and holds no quote of the deleted date.
        write_raw_eod(
            folder,
            "NSE",
            "EARLY",
            &[(20231229, 99.0, 9), (20240101, 100.0, 10)],
        );
        assert!(fresh("BOTHA") && !fresh("EARLY"));

        let scope = crate::database::quotes::delete_quote_date_scope_internal(
            &connection,
            &crate::database::DeleteQuoteDateInput {
                exchange: "NSE".to_string(),
                date: "2024-01-02".to_string(),
                to_date: None,
                symbols: None,
            },
            Some(folder),
            None,
        )
        .unwrap();
        assert_eq!(scope.result.deleted, 3);
        let named =
            ["BOTHA", "BOTHB", "ONLY"].map(|symbol| ("NSE".to_string(), symbol.to_string()));
        assert_eq!(scope.changed_instruments, named);
        assert!(!fresh("BOTHA") && !fresh("BOTHB"));

        try_refresh_adjusted_eod_after_price_change_with_connection(
            folder,
            &connection,
            &scope.changed_instruments,
        );
        for symbol in ["BOTHA", "BOTHB"] {
            assert!(fresh(symbol));
            let left = BinaryEodFile::open(adjusted(symbol))
                .unwrap()
                .read_all()
                .unwrap();
            assert_eq!(left.len(), 1);
            assert_eq!(left[0].date, 20240101);
        }
        // An instrument without a quote left has no adjusted file.
        assert!(!adjusted("ONLY").exists());
        assert!(!fresh("EARLY") && adjusted("EARLY").exists());
    }

    #[test]
    fn sync_refuses_while_another_writer_holds_canonical_lock() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path();
        let connection = setup_db(folder);
        insert_instrument(&connection, "NSE", "LOCKED", 1);
        write_raw_eod(folder, "NSE", "LOCKED", &[(20240101, 100.0, 10)]);

        let held = CanonicalAccess::lock_writer_for_database(folder).unwrap();
        let err = sync_adjusted_eod_for_folder(folder, &connection, false).unwrap_err();
        assert_eq!(err, "CANONICAL_PRICE_STORE_BUSY");
        drop(held);

        let ok = sync_adjusted_eod_for_folder(folder, &connection, false).unwrap();
        assert_eq!(ok.symbols_written, 1);
    }

    #[test]
    fn fast_path_reader_returns_exact_rows_and_fails_closed_when_missing_stale_or_corrupt() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path();
        let connection = setup_db(folder);

        insert_instrument(&connection, "NSE", "FAST", 1);
        write_raw_eod(
            folder,
            "NSE",
            "FAST",
            &[
                (20240101, 200.0, 100),
                (20240102, 220.0, 110),
                (20240103, 120.0, 220),
                (20240104, 130.0, 240),
            ],
        );
        insert_action(&connection, "NSE", "FAST", "2024-01-03", "SPLIT", 2.0, 1);

        let context = resolve_instrument_context(&connection, "FAST", "NSE")
            .unwrap()
            .unwrap();
        assert!(try_read_fresh_adjusted_price_rows(
            folder,
            &connection,
            &context,
            "1900-01-01",
            "2100-12-31",
            None,
        )
        .unwrap()
        .is_none());

        sync_adjusted_eod_for_folder(folder, &connection, false).unwrap();

        let full = try_read_fresh_adjusted_price_rows(
            folder,
            &connection,
            &context,
            "1900-01-01",
            "2100-12-31",
            None,
        )
        .unwrap()
        .expect("fresh adjusted file should return rows");
        let expected =
            load_canonical_adjusted_price_rows(folder, &connection, &context, false, true).unwrap();
        assert_eq!(full.len(), expected.len());
        for (fast_row, expected_row) in full.iter().zip(expected.iter()) {
            assert_eq!(fast_row.date, expected_row.date);
            assert_eq!(fast_row.open, expected_row.open);
            assert_eq!(fast_row.high, expected_row.high);
            assert_eq!(fast_row.low, expected_row.low);
            assert_eq!(fast_row.close, expected_row.close);
            assert_eq!(fast_row.volume, expected_row.volume);
        }

        let bounded = try_read_fresh_adjusted_price_rows(
            folder,
            &connection,
            &context,
            "1900-01-01",
            "2024-01-03",
            Some(2),
        )
        .unwrap()
        .expect("bounded read should succeed");
        assert_eq!(
            bounded
                .iter()
                .map(|row| row.date.as_str())
                .collect::<Vec<_>>(),
            vec!["2024-01-02", "2024-01-03"]
        );
        assert_eq!(bounded[0].close, 110.0);
        assert_eq!(bounded[1].close, 120.0);

        // Same-size corrupt header must fail closed without erroring.
        let adj_path = adjusted_eod_path(folder, "NSE", "FAST").unwrap();
        let original_bytes = fs::read(&adj_path).unwrap();
        let mut corrupt_bytes = original_bytes.clone();
        corrupt_bytes[0..4].copy_from_slice(b"BAD!");
        fs::write(&adj_path, &corrupt_bytes).unwrap();
        assert!(try_read_fresh_adjusted_price_rows(
            folder,
            &connection,
            &context,
            "1900-01-01",
            "2100-12-31",
            None,
        )
        .unwrap()
        .is_none());

        // Restore valid bytes, then invalidate via a new corporate action.
        fs::write(&adj_path, &original_bytes).unwrap();
        insert_action(&connection, "NSE", "FAST", "2024-01-04", "BONUS", 2.0, 1);
        let stale_context = resolve_instrument_context(&connection, "FAST", "NSE")
            .unwrap()
            .unwrap();
        assert!(try_read_fresh_adjusted_price_rows(
            folder,
            &connection,
            &stale_context,
            "1900-01-01",
            "2100-12-31",
            None,
        )
        .unwrap()
        .is_none());
    }

    #[test]
    fn verify_targets_adjusted_eod_fresh_handles_empty_synced_and_stale_targets() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path();
        let connection = setup_db(folder);

        insert_instrument(&connection, "NSE", "SYNCED", 1);
        insert_instrument(&connection, "NSE", "EMPTY0", 1);
        write_raw_eod(
            folder,
            "NSE",
            "SYNCED",
            &[(20240101, 200.0, 100), (20240102, 210.0, 110)],
        );

        let targets = vec![
            ("NSE".to_string(), "SYNCED".to_string()),
            ("NSE".to_string(), "EMPTY0".to_string()),
        ];

        // Uninitialized eod_adjusted/ must fail closed.
        let uninit = verify_targets_adjusted_eod_fresh(folder, &connection, &targets).unwrap_err();
        assert!(uninit.contains("not initialized"));

        // Syncing skips EMPTY0 cleanly; batch preflight still succeeds when SYNCED is fresh and EMPTY0 has 0 bars.
        sync_adjusted_eod_for_folder(folder, &connection, false).unwrap();
        verify_targets_adjusted_eod_fresh(folder, &connection, &targets).unwrap();

        // Adding a corporate action without resyncing makes SYNCED stale -> fail closed.
        insert_action(&connection, "NSE", "SYNCED", "2024-01-02", "SPLIT", 2.0, 1);
        let stale_ca =
            verify_targets_adjusted_eod_fresh(folder, &connection, &targets).unwrap_err();
        assert!(stale_ca.contains("stale"));

        // Re-sync, then mutate raw .eod without resyncing -> fail closed.
        sync_adjusted_eod_for_folder(folder, &connection, false).unwrap();
        verify_targets_adjusted_eod_fresh(folder, &connection, &targets).unwrap();
        write_raw_eod(
            folder,
            "NSE",
            "SYNCED",
            &[
                (20240101, 200.0, 100),
                (20240102, 210.0, 110),
                (20240103, 220.0, 120),
            ],
        );
        let stale_raw =
            verify_targets_adjusted_eod_fresh(folder, &connection, &targets).unwrap_err();
        assert!(stale_raw.contains("stale"));
    }
}
