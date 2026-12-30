//! Decoupled, data-only, market-agnostic Rust Market Movers engine.
//!
//! Replaces the legacy N+1 SQLite -> full OHLCV JSON IPC -> JS Web Worker
//! pipeline with:
//! 1. Single-connection bulk SQLite preload (zero N+1 queries, zero SQLite in worker threads).
//! 2. Upfront modal-date estimation and stale-date pruning before touching `.eod` files.
//! 3. Bounded parallel tail reader via `std::thread::scope` (capped at `2..=8` workers).
//! 4. Read priority parity with Core charts/scanners: `daily_source` built-daily ->
//!    fresh canonical `eod_adjusted/` fast path -> raw `.eod` + `Hybrid` SQLite fallback.
//! 5. Zero Corporate Actions warning coupling and zero hardcoded exchange/series rules.
//! 6. Disposable sidecar cache via `market_movers_cache`.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Instant;

use chrono::{Duration, NaiveDate};
use eod_plugin_sdk::v1::{PluginResult, ReadOnlyDb};
use rusqlite::{params, Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

use super::adjusted_eod::{
    adjusted_eod_store_initialized, compute_ca_fingerprint_with_policy,
    compute_raw_fingerprint_with_stats, default_adjusted_basis_policy, key_for_exchange,
    load_all_raw_sqlite_stats, load_all_sync_state_rows, regular_file_len, with_routing_version,
    RawSqliteStats, SyncStateRow, CANONICAL_ADJUSTED_BASIS_KEY, CANONICAL_INCLUDE_DIVIDENDS,
    CANONICAL_INCLUDE_RIGHTS,
};
use super::binary_eod::{date_to_u32, u32_to_date, BinaryEodFile};
use super::eod_binary_state::BinaryStateIndex;
use super::eod_data::daily_source::describe_built_daily;
use super::eod_data::read_time_mapping::{self, ReadTimeMappingsBundle};
use super::eod_data::{
    apply_corporate_adjustments, canonical_member_symbols, eod_record_to_price_row,
    guard_previous_close, plugin_context, provider_plugin, read_built_daily_rows,
    recompute_prev_close, same_chart_settlement, select_preferred_price_row, validate_merged_rows,
    validate_provider_file_identity, SCAN_PADDING_BARS,
};
use super::intraday_daily_build::INTRADAY_DAILY_BUILT_DIR;
use super::intraday_settings_store::read_intraday_settings;
use super::intraday_store::INTRADAY_ROOT_DIR;
use super::intraday_time::DailyChartsRead;
use super::market_movers_cache;
use super::storage_paths::{adjusted_eod_path, eod_path};
use super::{
    get_active_database_file_path, get_price_storage_mode, load_db_stats,
    open_read_only_connection_for_folder, resolve_active_database_folder, AppResult,
    CorporateActionRow, IdentityHistoryRow, InstrumentRecord, PriceRow, PriceStorageMode,
    ResolvedInstrumentContext, SymbolTransition,
};

const FIRST_DATE: &str = "1900-01-01";
const LAST_DATE: &str = "2100-12-31";
const MAX_UNIVERSE_SIZE: usize = 50_000;
const REQUIRED_BARS_FOR_20D: usize = 21;
const LOOKBACK_52W_CALENDAR_DAYS: i64 = 365;
const MAX_BARS_FOR_52W: usize = 366;
const MIN_BARS_FOR_52W: usize = 120;
const EPSILON_52W: f64 = 1e-9;
const FETCH_LIMIT_BARS: usize = MAX_BARS_FOR_52W + SCAN_PADDING_BARS; // 374
const CHUNK_SIZE: usize = 32;
const PROGRESS_EMIT_INTERVAL: usize = 100;
const MAX_FAILURE_DETAILS: usize = 100;
const LOW_COVERAGE_WARNING_PERCENT: f64 = 60.0;

static NEXT_FALLBACK_REQUEST_ID: AtomicU64 = AtomicU64::new(1);
static ACTIVE_SUMMARY_CANCELLATIONS: OnceLock<Mutex<HashMap<String, Arc<AtomicBool>>>> =
    OnceLock::new();

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum MarketMoversBasis {
    #[default]
    Adjusted,
    Raw,
}

impl MarketMoversBasis {
    fn as_str(self) -> &'static str {
        match self {
            Self::Adjusted => "adjusted",
            Self::Raw => "raw",
        }
    }
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MarketMoversSummaryInput {
    pub request_id: Option<String>,
    pub expected_database_path: Option<String>,
    pub as_of_date: Option<String>,
    #[serde(default)]
    pub basis: MarketMoversBasis,
    pub force_refresh: Option<bool>,
    pub cache_only: Option<bool>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CancelMarketMoversSummaryInput {
    pub request_id: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CancelMarketMoversSummaryResult {
    pub cancelled: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MarketMoverSummaryRow {
    pub symbol: String,
    pub exchange: String,
    pub name: Option<String>,
    pub series: Option<String>,
    pub is_index: bool,
    pub trading_date: String,
    pub close: f64,
    pub previous_close: f64,
    pub absolute_change: f64,
    pub change_percent: f64,
    pub volume: i64,
    pub turnover: f64,
    pub average_volume_20: Option<f64>,
    pub volume_ratio_20: Option<f64>,
    pub change_5d_percent: Option<f64>,
    pub change_20d_percent: Option<f64>,
    #[serde(default)]
    pub high_52w: Option<f64>,
    #[serde(default)]
    pub low_52w: Option<f64>,
    #[serde(default)]
    pub is_52w_high: bool,
    #[serde(default)]
    pub is_52w_low: bool,
    pub is_built_daily: bool,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MarketMoversBreadth {
    pub advances: usize,
    pub declines: usize,
    pub unchanged: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MarketMoversSummaryResult {
    pub request_id: String,
    pub cache_hit: bool,
    pub duration_ms: u64,
    pub database_identity: String,
    pub database_revision: String,
    pub basis: MarketMoversBasis,
    pub as_of_date: Option<String>,
    pub latest_database_date: Option<String>,
    pub common_date_symbol_count: usize,
    pub common_date_coverage_percent: f64,
    pub coverage_warning: Option<String>,
    pub incomplete_universe_warning: Option<String>,
    pub target_symbol_count: usize,
    pub fetched_symbol_count: usize,
    pub failed_symbol_count: usize,
    pub insufficient_history_count: usize,
    pub stale_symbol_count: usize,
    pub invalid_metrics_count: usize,
    pub breadth: MarketMoversBreadth,
    pub rows: Vec<MarketMoverSummaryRow>,
    pub fetch_failure_messages: Vec<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MarketMoversProgressEvent {
    pub request_id: String,
    pub processed_symbol_count: usize,
    pub target_symbol_count: usize,
    pub fetched_symbol_count: usize,
    pub failed_symbol_count: usize,
    pub current_symbol: Option<String>,
    pub current_exchange: Option<String>,
    pub cancelled: bool,
}

#[derive(Clone, Debug)]
struct InstrumentRowMeta {
    record: InstrumentRecord,
    bse_security_code: Option<String>,
}

#[derive(Clone, Debug)]
struct CanonicalTarget {
    context: ResolvedInstrumentContext,
    series: Option<String>,
    is_index: bool,
    known_last_price_date: Option<String>,
    has_built_daily: bool,
    built_daily_only: bool,
    always_intraday: bool,
    unfinished_built_date: Option<String>,
}

#[derive(Debug)]
struct TargetReadOutcome {
    bars: Vec<PriceRow>,
    is_built_daily: bool,
    needs_sql_fallback: bool,
    error: Option<String>,
}

#[tauri::command]
pub async fn get_market_movers_summary(
    app: AppHandle,
    input: MarketMoversSummaryInput,
) -> AppResult<MarketMoversSummaryResult> {
    let request_id = normalize_request_id(input.request_id.as_deref());
    let cancellation = register_scan(&request_id)?;
    let task_request_id = request_id.clone();
    let task_cancellation = Arc::clone(&cancellation);
    let task_app = app.clone();

    let task_result = tauri::async_runtime::spawn_blocking(move || {
        let folder = resolve_active_database_folder(&task_app)?
            .ok_or_else(|| "No active database".to_string())?;
        if let Some(expected) = input.expected_database_path.as_deref() {
            verify_database_path(&folder, expected)?;
        }
        let db_file = get_active_database_file_path(&task_app)?
            .ok_or_else(|| "No active database file".to_string())?;
        let app_for_progress = task_app.clone();
        let req_for_progress = task_request_id.clone();
        compute_market_movers_summary_for_folder(
            &folder,
            &db_file,
            &input,
            &task_request_id,
            task_cancellation.as_ref(),
            |event| {
                let _ = app_for_progress.emit(
                    "market-movers:progress",
                    MarketMoversProgressEvent {
                        request_id: req_for_progress.clone(),
                        ..event
                    },
                );
            },
        )
    })
    .await;

    unregister_scan(&request_id, &cancellation)?;
    task_result.map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn cancel_market_movers_summary(
    input: CancelMarketMoversSummaryInput,
) -> AppResult<CancelMarketMoversSummaryResult> {
    let request_id = input.request_id.trim();
    if request_id.is_empty() {
        return Err("Market movers requestId is required.".to_string());
    }
    let guard = scan_registry()
        .lock()
        .map_err(|_| "Market movers cancellation registry is unavailable.".to_string())?;
    let cancelled = guard
        .get(request_id)
        .map(|flag| {
            flag.store(true, Ordering::Release);
            true
        })
        .unwrap_or(false);
    Ok(CancelMarketMoversSummaryResult { cancelled })
}

#[tauri::command]
pub async fn clear_market_movers_cache(app: AppHandle) -> AppResult<()> {
    crate::ui_thread::run_off_main_thread(move || {
        let folder = resolve_active_database_folder(&app)?
            .ok_or_else(|| "No active database".to_string())?;
        market_movers_cache::clear_for_folder(&folder)
    })
    .await
}

fn verify_database_path(active: &Path, expected: &str) -> AppResult<()> {
    if expected.trim().is_empty() {
        return Err("Market movers request has an empty database path.".to_string());
    }
    let active_canon = active.canonicalize().map_err(|error| error.to_string())?;
    let expected_canon = Path::new(expected)
        .canonicalize()
        .map_err(|error| error.to_string())?;
    if active_canon != expected_canon {
        return Err("The active database changed; the Market Movers request was ignored.".into());
    }
    Ok(())
}

fn scan_registry() -> &'static Mutex<HashMap<String, Arc<AtomicBool>>> {
    ACTIVE_SUMMARY_CANCELLATIONS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn register_scan(request_id: &str) -> AppResult<Arc<AtomicBool>> {
    let cancellation = Arc::new(AtomicBool::new(false));
    let mut guard = scan_registry()
        .lock()
        .map_err(|_| "Market movers cancellation registry is unavailable.".to_string())?;
    if let Some(previous) = guard.insert(request_id.to_string(), Arc::clone(&cancellation)) {
        previous.store(true, Ordering::Release);
    }
    Ok(cancellation)
}

fn unregister_scan(request_id: &str, cancellation: &Arc<AtomicBool>) -> AppResult<()> {
    let mut guard = scan_registry()
        .lock()
        .map_err(|_| "Market movers cancellation registry is unavailable.".to_string())?;
    let should_remove = guard
        .get(request_id)
        .map(|current| Arc::ptr_eq(current, cancellation))
        .unwrap_or(false);
    if should_remove {
        guard.remove(request_id);
    }
    Ok(())
}

fn normalize_request_id(value: Option<&str>) -> String {
    value
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(ToOwned::to_owned)
        .unwrap_or_else(|| {
            format!(
                "market-movers-{}",
                NEXT_FALLBACK_REQUEST_ID.fetch_add(1, Ordering::Relaxed)
            )
        })
}

fn validate_optional_date(raw: Option<&str>) -> AppResult<Option<String>> {
    let Some(value) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    let valid = value.len() == 10
        && chrono::NaiveDate::parse_from_str(value, "%Y-%m-%d")
            .ok()
            .is_some_and(|d| d.format("%Y-%m-%d").to_string() == value);
    if !valid {
        return Err(format!("Invalid asOfDate: {value}. Expected YYYY-MM-DD."));
    }
    Ok(Some(value.to_string()))
}

fn empty_summary_result(
    request_id: &str,
    database_identity: String,
    database_revision: String,
    basis: MarketMoversBasis,
    as_of_date: Option<String>,
    duration_ms: u64,
) -> MarketMoversSummaryResult {
    MarketMoversSummaryResult {
        request_id: request_id.to_string(),
        cache_hit: false,
        duration_ms,
        database_identity,
        database_revision,
        basis,
        as_of_date,
        latest_database_date: None,
        common_date_symbol_count: 0,
        common_date_coverage_percent: 0.0,
        coverage_warning: None,
        incomplete_universe_warning: None,
        target_symbol_count: 0,
        fetched_symbol_count: 0,
        failed_symbol_count: 0,
        insufficient_history_count: 0,
        stale_symbol_count: 0,
        invalid_metrics_count: 0,
        breadth: MarketMoversBreadth::default(),
        rows: Vec::new(),
        fetch_failure_messages: Vec::new(),
    }
}

pub(crate) fn compute_market_movers_summary_for_folder<F>(
    folder: &Path,
    db_file: &Path,
    input: &MarketMoversSummaryInput,
    request_id: &str,
    cancellation: &AtomicBool,
    on_progress: F,
) -> AppResult<MarketMoversSummaryResult>
where
    F: Fn(MarketMoversProgressEvent) + Sync,
{
    let started = Instant::now();
    let requested_as_of_date = validate_optional_date(input.as_of_date.as_deref())?;
    let connection = open_read_only_connection_for_folder(folder)?;
    let storage_mode = get_price_storage_mode(&connection)?;
    let db_stats = load_db_stats(folder, &connection)?;
    let database_identity = market_movers_cache::database_identity(folder)?;
    let database_revision =
        market_movers_cache::compute_database_revision(folder, db_file, &connection, &db_stats)?;
    let cache_key = market_movers_cache::compute_cache_key(
        input.basis.as_str(),
        requested_as_of_date.as_deref(),
    );

    if input.force_refresh != Some(true) {
        if let Some(payload_json) =
            market_movers_cache::lookup(folder, &cache_key, &database_revision)
        {
            if let Ok(mut cached) = serde_json::from_str::<MarketMoversSummaryResult>(&payload_json)
            {
                cached.request_id = request_id.to_string();
                cached.cache_hit = true;
                cached.duration_ms = started.elapsed().as_millis() as u64;
                return Ok(cached);
            }
        }
    }

    if input.cache_only == Some(true) {
        return Ok(empty_summary_result(
            request_id,
            database_identity,
            database_revision,
            input.basis,
            requested_as_of_date,
            started.elapsed().as_millis() as u64,
        ));
    }

    // Q1: Bulk-load active instruments (no exchange or series hardcoding).
    let instruments = load_active_instruments(&connection)?;
    // Q2: Bulk-load identity history into in-memory lookup tables.
    let identity_store = load_identity_history_store(&connection);
    // Optional external IDs (only loaded when a registered symbol resolver exists).
    let has_any_provider_plugin = instruments
        .iter()
        .any(|item| provider_plugin(&item.record.exchange).is_some());
    let external_ids = if has_any_provider_plugin {
        load_external_ids_map(&connection)
    } else {
        HashMap::new()
    };
    let in_memory_db = InMemorySymbolMetadata::new(&instruments, &external_ids);

    // Q3: Bulk-load corporate actions ONLY for adjusted basis (fallback calculation only).
    let ca_store = if input.basis == MarketMoversBasis::Adjusted {
        load_corporate_actions_store(&connection)
    } else {
        CorporateActionStore::default()
    };

    // Q4: Bulk-load read-time date mappings and raw routing SHA-256 versions.
    let read_time_maps = read_time_mapping::load_all(&connection);

    // Q5: Bulk-load adjusted store sync state and raw SQLite stats when initialized.
    let use_adjusted_fast_path =
        input.basis == MarketMoversBasis::Adjusted && adjusted_eod_store_initialized(folder);
    let sync_states: HashMap<(String, String), SyncStateRow> = if use_adjusted_fast_path {
        load_all_sync_state_rows(&connection).unwrap_or_default()
    } else {
        HashMap::new()
    };
    let raw_sqlite_stats: HashMap<String, HashMap<String, RawSqliteStats>> =
        if use_adjusted_fast_path {
            load_all_raw_sqlite_stats(&connection).unwrap_or_default()
        } else {
            HashMap::new()
        };

    // Known last price dates from binary state sidecar + SQLite (Hybrid/fallback) in bulk.
    let known_last_dates = load_known_last_price_dates(folder, &connection, storage_mode);

    // Q6: Optional built-daily metadata (only when <db>/intraday/daily_built directory exists).
    let built_daily_bundle = load_built_daily_bundle(folder, &connection, &instruments);

    // Resolve canonical targets in memory without N+1 queries.
    let mut fetch_failure_messages = Vec::new();
    let mut failed_symbol_count = 0usize;
    let mut targets = resolve_canonical_targets(
        &instruments,
        &identity_store,
        &in_memory_db,
        &ca_store,
        &known_last_dates,
        &built_daily_bundle,
        &mut failed_symbol_count,
        &mut fetch_failure_messages,
    );

    let target_symbol_count = targets.len();
    let latest_database_date = targets
        .iter()
        .filter_map(|t| t.known_last_price_date.as_deref())
        .max()
        .map(ToOwned::to_owned)
        .or_else(|| db_stats.date_to.clone());

    // Upfront modal date estimation & stale-date pruning before touching `.eod` files.
    let estimated_modal_date = requested_as_of_date.clone().or_else(|| {
        estimate_modal_date(
            targets
                .iter()
                .filter_map(|t| t.known_last_price_date.as_deref()),
        )
    });
    let read_to = requested_as_of_date
        .clone()
        .unwrap_or_else(|| LAST_DATE.to_string());

    let mut pre_pruned_stale_count = 0usize;
    let mut active_indices = Vec::with_capacity(targets.len());
    for (idx, target) in targets.iter().enumerate() {
        let should_prune = requested_as_of_date.is_none()
            && !target.has_built_daily
            && estimated_modal_date
                .as_deref()
                .zip(target.known_last_price_date.as_deref())
                .is_some_and(|(modal, last)| last < modal);
        if should_prune {
            pre_pruned_stale_count += 1;
        } else {
            active_indices.push(idx);
        }
    }

    on_progress(MarketMoversProgressEvent {
        request_id: String::new(),
        processed_symbol_count: pre_pruned_stale_count,
        target_symbol_count,
        fetched_symbol_count: 0,
        failed_symbol_count,
        current_symbol: None,
        current_exchange: None,
        cancelled: false,
    });

    if cancellation.load(Ordering::Acquire) {
        on_progress(MarketMoversProgressEvent {
            request_id: String::new(),
            processed_symbol_count: pre_pruned_stale_count,
            target_symbol_count,
            fetched_symbol_count: 0,
            failed_symbol_count,
            current_symbol: None,
            current_exchange: None,
            cancelled: true,
        });
        return Err("Market Movers scan cancelled.".to_string());
    }

    // Parallel tail-bounded read across worker threads (no SQLite access inside workers).
    let active_len = active_indices.len();
    let outcomes: Vec<Mutex<Option<TargetReadOutcome>>> =
        (0..active_len).map(|_| Mutex::new(None)).collect();
    let next_chunk = AtomicUsize::new(0);
    let processed_counter = AtomicUsize::new(pre_pruned_stale_count);
    let fetched_counter = AtomicUsize::new(0);
    let failed_counter = AtomicUsize::new(failed_symbol_count);
    let worker_count = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4)
        .clamp(2, 8)
        .min(active_len.max(1));

    let basis = input.basis;
    let from_u32 = date_to_u32(FIRST_DATE);
    let to_u32 = date_to_u32(&read_to);

    std::thread::scope(|scope| {
        for _ in 0..worker_count {
            scope.spawn(|| loop {
                if cancellation.load(Ordering::Acquire) {
                    break;
                }
                let start = next_chunk.fetch_add(CHUNK_SIZE, Ordering::Relaxed);
                if start >= active_len {
                    break;
                }
                let end = (start + CHUNK_SIZE).min(active_len);
                for local_idx in start..end {
                    if cancellation.load(Ordering::Acquire) {
                        break;
                    }
                    let target = &targets[active_indices[local_idx]];
                    let outcome = read_target_tail_bars(
                        folder,
                        target,
                        basis,
                        storage_mode,
                        use_adjusted_fast_path,
                        &sync_states,
                        &raw_sqlite_stats,
                        &read_time_maps,
                        from_u32,
                        to_u32,
                        &read_to,
                    );
                    let is_ok = outcome.error.is_none() && !outcome.needs_sql_fallback;
                    if is_ok {
                        fetched_counter.fetch_add(1, Ordering::Relaxed);
                    } else if outcome.error.is_some() {
                        failed_counter.fetch_add(1, Ordering::Relaxed);
                    }
                    if let Ok(mut slot) = outcomes[local_idx].lock() {
                        *slot = Some(outcome);
                    }
                    let done = processed_counter.fetch_add(1, Ordering::Relaxed) + 1;
                    if done.is_multiple_of(PROGRESS_EMIT_INTERVAL) || done == target_symbol_count {
                        on_progress(MarketMoversProgressEvent {
                            request_id: String::new(),
                            processed_symbol_count: done,
                            target_symbol_count,
                            fetched_symbol_count: fetched_counter.load(Ordering::Relaxed),
                            failed_symbol_count: failed_counter.load(Ordering::Relaxed),
                            current_symbol: Some(target.context.current_symbol.clone()),
                            current_exchange: Some(target.context.exchange.clone()),
                            cancelled: false,
                        });
                    }
                }
            });
        }
    });

    if cancellation.load(Ordering::Acquire) {
        on_progress(MarketMoversProgressEvent {
            request_id: String::new(),
            processed_symbol_count: processed_counter.load(Ordering::Relaxed),
            target_symbol_count,
            fetched_symbol_count: fetched_counter.load(Ordering::Relaxed),
            failed_symbol_count: failed_counter.load(Ordering::Relaxed),
            current_symbol: None,
            current_exchange: None,
            cancelled: true,
        });
        return Err("Market Movers scan cancelled.".to_string());
    }

    // Collect outcomes and run serial SQLite fallback for Hybrid targets missing `.eod` files.
    let mut fetched_bars: Vec<(usize, Vec<PriceRow>, bool)> = Vec::with_capacity(active_len);
    for (local_idx, slot) in outcomes.into_iter().enumerate() {
        let Some(outcome) = slot.into_inner().ok().flatten() else {
            continue;
        };
        let target_idx = active_indices[local_idx];
        let target = &targets[target_idx];
        if outcome.needs_sql_fallback {
            match read_target_hybrid_sqlite_fallback(
                folder,
                &connection,
                target,
                basis,
                &read_time_maps,
                FIRST_DATE,
                &read_to,
            ) {
                Ok((bars, is_built_daily)) => {
                    fetched_bars.push((target_idx, bars, is_built_daily));
                }
                Err(error) => {
                    failed_symbol_count += 1;
                    push_failure(
                        &mut fetch_failure_messages,
                        &target.context.exchange,
                        &target.context.current_symbol,
                        &error,
                    );
                }
            }
        } else if let Some(error) = outcome.error {
            failed_symbol_count += 1;
            push_failure(
                &mut fetch_failure_messages,
                &target.context.exchange,
                &target.context.current_symbol,
                &error,
            );
        } else {
            fetched_bars.push((target_idx, outcome.bars, outcome.is_built_daily));
        }
    }

    // Reconcile final modal as-of date across actually fetched targets.
    let final_as_of_date = requested_as_of_date.clone().or_else(|| {
        estimate_modal_date(
            fetched_bars
                .iter()
                .filter_map(|(_, bars, _)| bars.last().map(|row| row.date.as_str())),
        )
    });

    // Clear target metadata references only after metric calculation.
    let fetched_symbol_count = fetched_bars.len();
    let mut insufficient_history_count = 0usize;
    let mut stale_symbol_count = pre_pruned_stale_count;
    let mut invalid_metrics_count = 0usize;
    let mut common_date_symbol_count = 0usize;
    let mut breadth = MarketMoversBreadth::default();
    let mut rows = Vec::with_capacity(fetched_bars.len());
    let mut max_fetched_date: Option<String> = None;

    for (target_idx, bars, is_built_daily) in fetched_bars {
        if let Some(last) = bars.last() {
            if max_fetched_date
                .as_deref()
                .is_none_or(|cur| last.date.as_str() > cur)
            {
                max_fetched_date = Some(last.date.clone());
            }
        }
        if bars.len() < 2 {
            insufficient_history_count += 1;
            continue;
        }
        let latest = &bars[bars.len() - 1];
        if let Some(as_of) = final_as_of_date.as_deref() {
            if latest.date != as_of {
                stale_symbol_count += 1;
                continue;
            }
        }
        common_date_symbol_count += 1;
        let Some(previous_close) = latest.prev_close else {
            invalid_metrics_count += 1;
            continue;
        };
        if !latest.close.is_finite()
            || latest.close <= 0.0
            || !previous_close.is_finite()
            || previous_close <= 0.0
            || latest.volume < 0
        {
            invalid_metrics_count += 1;
            continue;
        }

        let absolute_change = latest.close - previous_close;
        let change_percent = (absolute_change / previous_close) * 100.0;
        let turnover = latest.close * (latest.volume as f64);
        if !change_percent.is_finite() || !turnover.is_finite() {
            invalid_metrics_count += 1;
            continue;
        }

        let (average_volume_20, volume_ratio_20) = if bars.len() >= REQUIRED_BARS_FOR_20D {
            let start = bars.len() - REQUIRED_BARS_FOR_20D;
            let prior_sum: f64 = bars[start..bars.len() - 1]
                .iter()
                .map(|bar| bar.volume.max(0) as f64)
                .sum();
            let avg = prior_sum / 20.0;
            if avg.is_finite() && avg > 0.0 {
                (Some(avg), Some((latest.volume as f64) / avg))
            } else {
                (None, None)
            }
        } else {
            (None, None)
        };

        let change_5d_percent = if bars.len() >= 6 {
            let base = bars[bars.len() - 6].close;
            (base.is_finite() && base > 0.0).then_some(((latest.close - base) / base) * 100.0)
        } else {
            None
        };

        let change_20d_percent = if bars.len() >= REQUIRED_BARS_FOR_20D {
            let base = bars[bars.len() - REQUIRED_BARS_FOR_20D].close;
            (base.is_finite() && base > 0.0).then_some(((latest.close - base) / base) * 100.0)
        } else {
            None
        };

        let (high_52w, low_52w, is_52w_high, is_52w_low) = compute_52w_metrics(&bars);

        if change_percent > 0.0 {
            breadth.advances += 1;
        } else if change_percent < 0.0 {
            breadth.declines += 1;
        } else {
            breadth.unchanged += 1;
        }

        let target = &targets[target_idx];
        rows.push(MarketMoverSummaryRow {
            symbol: target.context.current_symbol.clone(),
            exchange: target.context.exchange.clone(),
            name: target.context.current_name.clone(),
            series: target.series.clone(),
            is_index: target.is_index,
            trading_date: latest.date.clone(),
            close: latest.close,
            previous_close,
            absolute_change,
            change_percent,
            volume: latest.volume,
            turnover,
            average_volume_20,
            volume_ratio_20,
            change_5d_percent,
            change_20d_percent,
            high_52w,
            low_52w,
            is_52w_high,
            is_52w_low,
            is_built_daily,
        });
    }

    // Drop target metadata cleanly before serializing.
    targets.clear();

    rows.sort_by(|left, right| {
        left.exchange
            .cmp(&right.exchange)
            .then_with(|| left.symbol.cmp(&right.symbol))
    });

    let effective_latest_date = match (latest_database_date, max_fetched_date) {
        (Some(a), Some(b)) => Some(a.max(b)),
        (Some(a), None) => Some(a),
        (None, Some(b)) => Some(b),
        (None, None) => None,
    };

    let denominator = fetched_symbol_count + pre_pruned_stale_count;
    let common_date_coverage_percent = if denominator > 0 {
        (common_date_symbol_count as f64 / denominator as f64) * 100.0
    } else {
        0.0
    };

    let coverage_warning =
        if denominator > 0 && common_date_coverage_percent < LOW_COVERAGE_WARNING_PERCENT {
            Some(format!(
                "Only {:.1}% of symbols ({}/{}) share the common market date {}.",
                common_date_coverage_percent,
                common_date_symbol_count,
                denominator,
                final_as_of_date.as_deref().unwrap_or("unknown")
            ))
        } else {
            None
        };

    let incomplete_universe_warning = if failed_symbol_count > 0 {
        Some(format!(
            "{failed_symbol_count} symbol(s) could not be read and were omitted from this scan."
        ))
    } else if target_symbol_count >= MAX_UNIVERSE_SIZE {
        Some(format!(
            "Scan reached the {MAX_UNIVERSE_SIZE} instrument limit; results may be incomplete."
        ))
    } else {
        None
    };

    let result = MarketMoversSummaryResult {
        request_id: request_id.to_string(),
        cache_hit: false,
        duration_ms: started.elapsed().as_millis() as u64,
        database_identity,
        database_revision: database_revision.clone(),
        basis: input.basis,
        as_of_date: final_as_of_date,
        latest_database_date: effective_latest_date,
        common_date_symbol_count,
        common_date_coverage_percent,
        coverage_warning,
        incomplete_universe_warning,
        target_symbol_count,
        fetched_symbol_count,
        failed_symbol_count,
        insufficient_history_count,
        stale_symbol_count,
        invalid_metrics_count,
        breadth,
        rows,
        fetch_failure_messages,
    };

    if let Ok(payload_json) = serde_json::to_string(&result) {
        market_movers_cache::store(folder, &cache_key, &database_revision, &payload_json);
    }

    on_progress(MarketMoversProgressEvent {
        request_id: String::new(),
        processed_symbol_count: target_symbol_count,
        target_symbol_count,
        fetched_symbol_count,
        failed_symbol_count,
        current_symbol: None,
        current_exchange: None,
        cancelled: false,
    });

    Ok(result)
}

fn push_failure(messages: &mut Vec<String>, exchange: &str, symbol: &str, error: &str) {
    if messages.len() < MAX_FAILURE_DETAILS {
        messages.push(format!("{exchange}:{symbol}: {error}"));
    }
}

fn estimate_modal_date<'a>(dates: impl Iterator<Item = &'a str>) -> Option<String> {
    let mut counts: HashMap<&'a str, usize> = HashMap::new();
    for date in dates {
        if !date.is_empty() {
            *counts.entry(date).or_insert(0) += 1;
        }
    }
    counts
        .into_iter()
        .max_by(|(date_a, count_a), (date_b, count_b)| {
            count_a.cmp(count_b).then_with(|| date_a.cmp(date_b))
        })
        .map(|(date, _)| date.to_string())
}

fn load_active_instruments(connection: &Connection) -> AppResult<Vec<InstrumentRowMeta>> {
    let has_bse_code: bool = connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info('instruments') WHERE name = 'bse_security_code')",
            [],
            |row| row.get(0),
        )
        .unwrap_or(false);
    let sql = if has_bse_code {
        "SELECT symbol, exchange, isin, name, series, COALESCE(is_active, 1), sector, industry, bse_security_code
         FROM instruments
         WHERE COALESCE(is_active, 1) = 1
         ORDER BY exchange ASC, symbol ASC
         LIMIT ?1"
    } else {
        "SELECT symbol, exchange, isin, name, series, COALESCE(is_active, 1), sector, industry, NULL
         FROM instruments
         WHERE COALESCE(is_active, 1) = 1
         ORDER BY exchange ASC, symbol ASC
         LIMIT ?1"
    };
    let mut stmt = connection.prepare(sql).map_err(|error| error.to_string())?;
    let rows = stmt
        .query_map([MAX_UNIVERSE_SIZE as i64], |row| {
            Ok(InstrumentRowMeta {
                record: InstrumentRecord {
                    symbol: row.get(0)?,
                    exchange: row.get(1)?,
                    isin: row.get(2)?,
                    name: row.get(3)?,
                    series: row.get(4)?,
                    is_active: row.get::<_, i64>(5)? != 0,
                    lifecycle_status: None,
                    last_price_date: None,
                    exchange_latest_price_date: None,
                    sector: row.get(6)?,
                    industry: row.get(7)?,
                },
                bse_security_code: row.get(8)?,
            })
        })
        .map_err(|error| error.to_string())?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|error| error.to_string())
}

#[derive(Default)]
struct IdentityHistoryStore {
    all_rows: Vec<IdentityHistoryRow>,
    by_exchange_symbol: HashMap<(String, String), Vec<usize>>,
    by_exchange_isin: HashMap<(String, String), Vec<usize>>,
    rename_by_new_symbol: HashMap<(String, String), Vec<usize>>,
}

fn load_identity_history_store(connection: &Connection) -> IdentityHistoryStore {
    let mut store = IdentityHistoryStore::default();
    let Ok(mut stmt) = connection.prepare(
        "SELECT id, exchange, isin, current_symbol, current_name, old_symbol, old_name,
                new_symbol, new_name, effective_date, change_type
         FROM instrument_identity_history
         ORDER BY effective_date ASC, id ASC",
    ) else {
        return store;
    };
    let Ok(rows) = stmt.query_map([], super::map_identity_history_row) else {
        return store;
    };
    for row in rows.flatten() {
        let idx = store.all_rows.len();
        let ex = row.exchange.clone();
        let mut sym_keys: HashSet<&str> = HashSet::new();
        for opt in [&row.current_symbol, &row.old_symbol, &row.new_symbol] {
            if let Some(s) = opt.as_deref() {
                if !s.is_empty() && sym_keys.insert(s) {
                    store
                        .by_exchange_symbol
                        .entry((ex.clone(), s.to_string()))
                        .or_default()
                        .push(idx);
                }
            }
        }
        if let Some(isin) = row.isin.as_deref() {
            if !isin.is_empty() {
                store
                    .by_exchange_isin
                    .entry((ex.clone(), isin.to_string()))
                    .or_default()
                    .push(idx);
            }
        }
        if matches!(row.change_type.as_str(), "SYMBOL_CHANGE" | "BOTH") {
            if let Some(new_sym) = row.new_symbol.as_deref() {
                if !new_sym.is_empty() {
                    store
                        .rename_by_new_symbol
                        .entry((ex, new_sym.to_string()))
                        .or_default()
                        .push(idx);
                }
            }
        }
        store.all_rows.push(row);
    }
    store
}

fn history_matches_chart_settlement(
    exchange: &str,
    requested: &str,
    row: &IdentityHistoryRow,
) -> bool {
    [&row.current_symbol, &row.old_symbol, &row.new_symbol]
        .into_iter()
        .flatten()
        .filter(|symbol| !symbol.is_empty())
        .all(|symbol| same_chart_settlement(exchange, requested, symbol))
}

fn load_predecessor_history_in_memory(
    store: &IdentityHistoryStore,
    exchange: &str,
    current_symbol: &str,
) -> AppResult<Vec<IdentityHistoryRow>> {
    let mut history = Vec::new();
    let mut symbol = current_symbol.to_string();
    let mut visited = HashSet::from([symbol.clone()]);
    let mut later_date: Option<String> = None;

    loop {
        let Some(indices) = store
            .rename_by_new_symbol
            .get(&(exchange.to_string(), symbol.clone()))
        else {
            return Ok(history);
        };
        let mut seen_groups = HashSet::new();
        let mut edges: Vec<&IdentityHistoryRow> = Vec::new();
        for &idx in indices {
            let row = &store.all_rows[idx];
            if !history_matches_chart_settlement(exchange, current_symbol, row) {
                continue;
            }
            let group_key = (
                row.exchange.as_str(),
                row.isin.as_deref(),
                row.current_symbol.as_deref(),
                row.old_symbol.as_deref(),
                row.new_symbol.as_deref(),
                row.effective_date.as_str(),
                row.change_type.as_str(),
            );
            if seen_groups.insert(group_key) {
                edges.push(row);
                if edges.len() > 1 {
                    return Err(format!(
                        "Ambiguous chart predecessor history for {exchange}:{symbol}."
                    ));
                }
            }
        }
        if edges.is_empty() {
            return Ok(history);
        }
        if history.len() == 32 {
            return Err("Chart predecessor history exceeds 32 transitions.".to_string());
        }
        let edge = edges[0];
        let predecessor = edge
            .old_symbol
            .as_deref()
            .filter(|value| !value.trim().is_empty())
            .ok_or_else(|| "Chart predecessor history has no old symbol.".to_string())?;
        if !visited.insert(predecessor.to_string()) {
            return Err("Chart predecessor history contains a cycle.".to_string());
        }
        if later_date
            .as_deref()
            .is_some_and(|date| edge.effective_date.as_str() >= date)
        {
            return Err(
                "Chart predecessor dates must increase along the rename chain.".to_string(),
            );
        }
        symbol = predecessor.to_string();
        later_date = Some(edge.effective_date.clone());
        history.push(edge.clone());
    }
}

fn load_external_ids_map(connection: &Connection) -> HashMap<(String, String, String), String> {
    let mut map = HashMap::new();
    let Ok(mut stmt) = connection
        .prepare("SELECT exchange, symbol, id_kind, id_value FROM instrument_external_ids")
    else {
        return map;
    };
    let Ok(rows) = stmt.query_map([], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, String>(3)?,
        ))
    }) else {
        return map;
    };
    for (ex, sym, kind, val) in rows.flatten() {
        map.insert((ex, sym, kind), val);
    }
    map
}

struct InMemorySymbolMetadata {
    by_key: HashMap<(String, String), (Option<String>, Option<String>)>,
    owners_by_isin: HashMap<(String, String), Vec<String>>,
    owners_by_bse_code: HashMap<(String, String), Vec<String>>,
    external_ids: HashMap<(String, String, String), String>,
    owners_by_external_id: HashMap<(String, String, String), Vec<String>>,
}

impl InMemorySymbolMetadata {
    fn new(
        instruments: &[InstrumentRowMeta],
        external_ids: &HashMap<(String, String, String), String>,
    ) -> Self {
        let mut by_key = HashMap::with_capacity(instruments.len());
        let mut owners_by_isin: HashMap<(String, String), Vec<String>> = HashMap::new();
        let mut owners_by_bse_code: HashMap<(String, String), Vec<String>> = HashMap::new();
        for item in instruments {
            let ex = item.record.exchange.clone();
            let sym = item.record.symbol.clone();
            if let Some(isin) = item.record.isin.as_deref() {
                owners_by_isin
                    .entry((ex.clone(), isin.to_string()))
                    .or_default()
                    .push(sym.clone());
            }
            if let Some(code) = item.bse_security_code.as_deref() {
                owners_by_bse_code
                    .entry((ex.clone(), code.to_string()))
                    .or_default()
                    .push(sym.clone());
            }
            by_key.insert(
                (ex, sym),
                (item.record.isin.clone(), item.bse_security_code.clone()),
            );
        }
        let mut owners_by_external_id: HashMap<(String, String, String), Vec<String>> =
            HashMap::new();
        for ((ex, sym, kind), val) in external_ids {
            owners_by_external_id
                .entry((ex.clone(), kind.clone(), val.clone()))
                .or_default()
                .push(sym.clone());
        }
        Self {
            by_key,
            owners_by_isin,
            owners_by_bse_code,
            external_ids: external_ids.clone(),
            owners_by_external_id,
        }
    }
}

impl ReadOnlyDb for InMemorySymbolMetadata {
    fn lookup_external_id(
        &self,
        exchange: &str,
        symbol: &str,
        id_kind: &str,
    ) -> PluginResult<Option<String>> {
        let key = (exchange.to_string(), symbol.to_string());
        match id_kind {
            "ISIN" => Ok(self.by_key.get(&key).and_then(|pair| pair.0.clone())),
            "BSE_SECURITY_CODE" => Ok(self.by_key.get(&key).and_then(|pair| pair.1.clone())),
            _ => Ok(self
                .external_ids
                .get(&(
                    exchange.to_string(),
                    symbol.to_string(),
                    id_kind.to_string(),
                ))
                .cloned()),
        }
    }

    fn list_related_symbols(&self, exchange: &str, symbol: &str) -> PluginResult<Vec<String>> {
        match self.lookup_external_id(exchange, symbol, "ISIN")? {
            Some(isin) => self.list_external_id_owners(exchange, "ISIN", &isin),
            None => Ok(Vec::new()),
        }
    }

    fn list_external_id_owners(
        &self,
        exchange: &str,
        id_kind: &str,
        value: &str,
    ) -> PluginResult<Vec<String>> {
        let out = match id_kind {
            "ISIN" => self
                .owners_by_isin
                .get(&(exchange.to_string(), value.to_string()))
                .cloned(),
            "BSE_SECURITY_CODE" => self
                .owners_by_bse_code
                .get(&(exchange.to_string(), value.to_string()))
                .cloned(),
            _ => self
                .owners_by_external_id
                .get(&(exchange.to_string(), id_kind.to_string(), value.to_string()))
                .cloned(),
        };
        Ok(out.unwrap_or_default())
    }
}

#[derive(Default)]
struct CorporateActionStore {
    all_rows: Vec<(String, Option<String>, CorporateActionRow)>,
    by_exchange_symbol: HashMap<(String, String), Vec<usize>>,
    by_exchange_isin: HashMap<(String, String), Vec<usize>>,
}

impl CorporateActionStore {
    fn collect_for(
        &self,
        exchange: &str,
        related_symbols: &[String],
        isin: Option<&str>,
    ) -> Vec<CorporateActionRow> {
        if self.all_rows.is_empty() {
            return Vec::new();
        }
        let mut seen_ids = HashSet::new();
        let mut matched: Vec<CorporateActionRow> = Vec::new();
        for symbol in related_symbols {
            if let Some(indices) = self
                .by_exchange_symbol
                .get(&(exchange.to_string(), symbol.clone()))
            {
                for &idx in indices {
                    let (_, _, row) = &self.all_rows[idx];
                    if seen_ids.insert(row.id) {
                        matched.push(row.clone());
                    }
                }
            }
        }
        if let Some(isin_value) = isin {
            if let Some(indices) = self
                .by_exchange_isin
                .get(&(exchange.to_string(), isin_value.to_string()))
            {
                for &idx in indices {
                    let (row_ex, _, row) = &self.all_rows[idx];
                    if row_ex == exchange && seen_ids.insert(row.id) {
                        matched.push(row.clone());
                    }
                }
            }
        }
        matched.sort_by(|left, right| {
            left.effective_date
                .cmp(&right.effective_date)
                .then_with(|| left.id.cmp(&right.id))
        });
        matched
    }
}

fn load_corporate_actions_store(connection: &Connection) -> CorporateActionStore {
    let mut store = CorporateActionStore::default();
    let Ok(mut stmt) = connection.prepare(
        "SELECT id, exchange, symbol, isin, effective_date, action_type, factor,
                adjust_volume, ratio_num, ratio_den, old_face_value, new_face_value,
                cash_amount, source
         FROM corporate_actions
         WHERE action_type IN ('SPLIT', 'BONUS', 'DIVIDEND', 'RIGHTS', 'DEMERGER')
         ORDER BY effective_date ASC, id ASC",
    ) else {
        return store;
    };
    let Ok(rows) = stmt.query_map([], |row| {
        Ok((
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, Option<String>>(3)?,
            CorporateActionRow {
                id: row.get(0)?,
                effective_date: row.get(4)?,
                action_type: row.get(5)?,
                factor: row.get(6)?,
                adjust_volume: row.get(7)?,
                ratio_num: row.get(8)?,
                ratio_den: row.get(9)?,
                old_face_value: row.get(10)?,
                new_face_value: row.get(11)?,
                cash_amount: row.get(12)?,
                source: row.get(13)?,
            },
        ))
    }) else {
        return store;
    };
    for (exchange, symbol, isin, action) in rows.flatten() {
        let idx = store.all_rows.len();
        store
            .by_exchange_symbol
            .entry((exchange.clone(), symbol))
            .or_default()
            .push(idx);
        if let Some(isin_value) = isin.as_deref() {
            if !isin_value.is_empty() {
                store
                    .by_exchange_isin
                    .entry((exchange.clone(), isin_value.to_string()))
                    .or_default()
                    .push(idx);
            }
        }
        store.all_rows.push((exchange, isin, action));
    }
    store
}

fn load_known_last_price_dates(
    folder: &Path,
    connection: &Connection,
    storage_mode: PriceStorageMode,
) -> HashMap<(String, String), String> {
    let mut map: HashMap<(String, String), String> = HashMap::new();
    let bin_sidecar = BinaryStateIndex::sidecar_path_for(folder);
    if let Ok(bconn) = Connection::open_with_flags(
        &bin_sidecar,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    ) {
        if let Ok(mut stmt) = bconn.prepare(
            "SELECT exchange, symbol, last_date FROM eod_binary_state WHERE last_date IS NOT NULL",
        ) {
            if let Ok(rows) = stmt.query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, i64>(2)?,
                ))
            }) {
                for (ex, sym, ymd) in rows.flatten() {
                    if ymd > 0 {
                        let date = u32_to_date(ymd as u32);
                        map.entry((key_for_exchange(&ex), sym.trim().to_ascii_uppercase()))
                            .and_modify(|cur| {
                                if date > *cur {
                                    *cur = date.clone();
                                }
                            })
                            .or_insert(date);
                    }
                }
            }
        }
    }
    if storage_mode == PriceStorageMode::Hybrid || map.is_empty() {
        if let Ok(mut stmt) = connection
            .prepare("SELECT exchange, symbol, MAX(date) FROM eod_prices GROUP BY exchange, symbol")
        {
            if let Ok(rows) = stmt.query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, Option<String>>(2)?,
                ))
            }) {
                for (ex, sym, max_date) in rows.flatten() {
                    if let Some(date) = max_date {
                        map.entry((key_for_exchange(&ex), sym.trim().to_ascii_uppercase()))
                            .and_modify(|cur| {
                                if date > *cur {
                                    *cur = date.clone();
                                }
                            })
                            .or_insert(date);
                    }
                }
            }
        }
    }
    map
}

#[derive(Default)]
struct BuiltDailyBundle {
    always_intraday_exchanges: HashSet<String>,
    /// Keyed by `(exchange, symbol)` matching folder names uppercased.
    files: HashMap<(String, String), (String, String)>,
    unfinished_dates: HashMap<(String, String), Option<String>>,
}

fn load_built_daily_bundle(
    folder: &Path,
    connection: &Connection,
    instruments: &[InstrumentRowMeta],
) -> BuiltDailyBundle {
    let mut bundle = BuiltDailyBundle::default();
    let root = folder
        .join(INTRADAY_ROOT_DIR)
        .join(INTRADAY_DAILY_BUILT_DIR);
    if !root.is_dir() {
        return bundle;
    }

    let mut exchanges_to_check: HashSet<String> = instruments
        .iter()
        .map(|item| item.record.exchange.clone())
        .collect();
    if let Ok(entries) = fs::read_dir(&root) {
        for entry in entries.flatten() {
            if !entry.file_type().is_ok_and(|t| t.is_dir()) {
                continue;
            }
            let exchange = entry.file_name().to_string_lossy().to_string();
            exchanges_to_check.insert(exchange.clone());
            if let Ok(files) = fs::read_dir(entry.path()) {
                for file in files.flatten() {
                    let path = file.path();
                    if path.extension().and_then(|s| s.to_str()) != Some("eod") {
                        continue;
                    }
                    let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
                        continue;
                    };
                    let key = (
                        key_for_exchange(&exchange),
                        stem.trim().to_ascii_uppercase(),
                    );
                    bundle
                        .files
                        .insert(key.clone(), (exchange.clone(), stem.to_string()));
                    let unfinished = describe_built_daily(folder, connection, &exchange, stem)
                        .ok()
                        .and_then(|info| info.unfinished_date);
                    bundle.unfinished_dates.insert(key, unfinished);
                }
            }
        }
    }
    for exchange in exchanges_to_check {
        let always = read_intraday_settings(connection, Some(&exchange)).is_ok_and(|stored| {
            stored.settings.daily_charts_read == DailyChartsRead::AlwaysIntraday
        });
        if always {
            bundle
                .always_intraday_exchanges
                .insert(key_for_exchange(&exchange));
        }
    }
    bundle
}

#[allow(clippy::too_many_arguments)]
fn resolve_canonical_targets(
    instruments: &[InstrumentRowMeta],
    identity_store: &IdentityHistoryStore,
    in_memory_db: &InMemorySymbolMetadata,
    ca_store: &CorporateActionStore,
    known_last_dates: &HashMap<(String, String), String>,
    built_daily: &BuiltDailyBundle,
    failed_symbol_count: &mut usize,
    fetch_failure_messages: &mut Vec<String>,
) -> Vec<CanonicalTarget> {
    let by_ex_sym: HashMap<(&str, &str), &InstrumentRecord> = instruments
        .iter()
        .map(|item| {
            (
                (item.record.exchange.as_str(), item.record.symbol.as_str()),
                &item.record,
            )
        })
        .collect();
    let mut by_ex_isin: HashMap<(&str, &str), Vec<&str>> = HashMap::new();
    for item in instruments {
        if let Some(isin) = item.record.isin.as_deref() {
            by_ex_isin
                .entry((item.record.exchange.as_str(), isin))
                .or_default()
                .push(item.record.symbol.as_str());
        }
    }

    let mut targets = Vec::with_capacity(instruments.len());
    let mut seen_canonical: HashSet<(String, String)> = HashSet::with_capacity(instruments.len());

    for item in instruments {
        let req_sym = item.record.symbol.as_str();
        let ex = item.record.exchange.as_str();
        match resolve_context_in_memory(
            req_sym,
            ex,
            Some(&item.record),
            &by_ex_sym,
            &by_ex_isin,
            identity_store,
            in_memory_db,
            ca_store,
        ) {
            Ok(context) => {
                let canon_key = (
                    key_for_exchange(&context.exchange),
                    context.current_symbol.trim().to_ascii_uppercase(),
                );
                if !seen_canonical.insert(canon_key.clone()) {
                    continue;
                }
                let series = context
                    .current_instrument
                    .as_ref()
                    .and_then(|r| r.series.clone());
                let is_index = is_index_instrument(&context.exchange, series.as_deref());
                let known_last_price_date = canonical_member_symbols(&context)
                    .into_iter()
                    .filter_map(|member| {
                        known_last_dates
                            .get(&(canon_key.0.clone(), member.trim().to_ascii_uppercase()))
                            .cloned()
                    })
                    .max();
                let has_built_daily = built_daily.files.contains_key(&canon_key);
                let always_intraday = built_daily.always_intraday_exchanges.contains(&canon_key.0);
                let unfinished_built_date = built_daily
                    .unfinished_dates
                    .get(&canon_key)
                    .cloned()
                    .flatten();
                targets.push(CanonicalTarget {
                    context,
                    series,
                    is_index,
                    known_last_price_date,
                    has_built_daily,
                    built_daily_only: false,
                    always_intraday,
                    unfinished_built_date,
                });
            }
            Err(error) => {
                *failed_symbol_count += 1;
                push_failure(fetch_failure_messages, ex, req_sym, &error);
            }
        }
    }

    // Add intraday-only symbols that have a built-daily file but no `instruments` row.
    for (canon_key, (ex, sym)) in &built_daily.files {
        if !seen_canonical.insert(canon_key.clone()) {
            continue;
        }
        let context = ResolvedInstrumentContext {
            requested_symbol: sym.clone(),
            exchange: ex.clone(),
            current_symbol: sym.clone(),
            current_name: None,
            isin: None,
            current_instrument: None,
            related_symbols: vec![sym.clone()],
            identity_history: Vec::new(),
            symbol_transitions: Vec::new(),
            corporate_actions: Vec::new(),
            resolved_from_alias: false,
        };
        let unfinished_built_date = built_daily
            .unfinished_dates
            .get(canon_key)
            .cloned()
            .flatten();
        targets.push(CanonicalTarget {
            is_index: is_index_instrument(ex, None),
            context,
            series: None,
            known_last_price_date: None,
            has_built_daily: true,
            built_daily_only: true,
            always_intraday: true,
            unfinished_built_date,
        });
    }

    targets
}

fn is_index_instrument(exchange: &str, series: Option<&str>) -> bool {
    exchange.to_ascii_uppercase().ends_with("_INDEX")
        || series.is_some_and(|s| s.eq_ignore_ascii_case("INDEX"))
}

#[allow(clippy::too_many_arguments)]
fn resolve_context_in_memory(
    requested_symbol: &str,
    exchange: &str,
    requested_instrument: Option<&InstrumentRecord>,
    by_ex_sym: &HashMap<(&str, &str), &InstrumentRecord>,
    by_ex_isin: &HashMap<(&str, &str), Vec<&str>>,
    identity_store: &IdentityHistoryStore,
    in_memory_db: &InMemorySymbolMetadata,
    ca_store: &CorporateActionStore,
) -> AppResult<ResolvedInstrumentContext> {
    let alias_row = identity_store
        .by_exchange_symbol
        .get(&(exchange.to_string(), requested_symbol.to_string()))
        .and_then(|indices| {
            indices
                .iter()
                .rev()
                .map(|&idx| &identity_store.all_rows[idx])
                .find(|row| history_matches_chart_settlement(exchange, requested_symbol, row))
        });

    let current_symbol = alias_row
        .and_then(|row| row.current_symbol.clone())
        .or_else(|| alias_row.and_then(|row| row.new_symbol.clone()))
        .or_else(|| requested_instrument.map(|row| row.symbol.clone()))
        .unwrap_or_else(|| requested_symbol.to_string());
    let current_instrument = by_ex_sym
        .get(&(exchange, current_symbol.as_str()))
        .copied()
        .cloned()
        .or_else(|| requested_instrument.cloned());
    let current_name = current_instrument
        .as_ref()
        .and_then(|row| row.name.clone())
        .or_else(|| alias_row.and_then(|row| row.current_name.clone()))
        .or_else(|| alias_row.and_then(|row| row.new_name.clone()))
        .or_else(|| alias_row.and_then(|row| row.old_name.clone()))
        .or_else(|| requested_instrument.and_then(|row| row.name.clone()));
    let isin = current_instrument
        .as_ref()
        .and_then(|row| row.isin.clone())
        .or_else(|| alias_row.and_then(|row| row.isin.clone()))
        .or_else(|| requested_instrument.and_then(|row| row.isin.clone()));

    let mut history_indices: HashSet<usize> = HashSet::new();
    for sym in [&current_symbol, requested_symbol] {
        if let Some(indices) = identity_store
            .by_exchange_symbol
            .get(&(exchange.to_string(), sym.to_string()))
        {
            history_indices.extend(indices.iter().copied());
        }
    }
    if let Some(isin_value) = isin.as_deref() {
        if let Some(indices) = identity_store
            .by_exchange_isin
            .get(&(exchange.to_string(), isin_value.to_string()))
        {
            history_indices.extend(indices.iter().copied());
        }
    }
    let mut identity_history: Vec<IdentityHistoryRow> = history_indices
        .into_iter()
        .map(|idx| identity_store.all_rows[idx].clone())
        .filter(|row| history_matches_chart_settlement(exchange, requested_symbol, row))
        .collect();

    for predecessor in
        load_predecessor_history_in_memory(identity_store, exchange, &current_symbol)?
    {
        if !identity_history.iter().any(|row| row.id == predecessor.id) {
            identity_history.push(predecessor);
        }
    }
    identity_history.sort_by(|a, b| {
        a.effective_date
            .cmp(&b.effective_date)
            .then_with(|| a.id.cmp(&b.id))
    });
    let mut seen_rename_rows = HashSet::new();
    identity_history.retain(|row| {
        !matches!(row.change_type.as_str(), "SYMBOL_CHANGE" | "BOTH")
            || seen_rename_rows.insert((
                row.exchange.clone(),
                row.isin.clone(),
                row.current_symbol.clone(),
                row.old_symbol.clone(),
                row.new_symbol.clone(),
                row.effective_date.clone(),
                row.change_type.clone(),
            ))
    });

    let mut related_symbols = HashSet::from([requested_symbol.to_string(), current_symbol.clone()]);
    if let Some(instrument) = current_instrument.as_ref() {
        related_symbols.insert(instrument.symbol.clone());
    }
    for row in &identity_history {
        for sym in [&row.current_symbol, &row.old_symbol, &row.new_symbol]
            .into_iter()
            .flatten()
        {
            related_symbols.insert(sym.clone());
        }
    }
    if let Some(isin_value) = isin.as_deref() {
        if let Some(symbols) = by_ex_isin.get(&(exchange, isin_value)) {
            for &sym in symbols {
                if same_chart_settlement(exchange, requested_symbol, sym) {
                    related_symbols.insert(sym.to_string());
                }
            }
        }
    }

    let mut symbol_transitions = identity_history
        .iter()
        .filter(|row| row.change_type == "SYMBOL_CHANGE" || row.change_type == "BOTH")
        .map(|row| SymbolTransition {
            effective_date: row.effective_date.clone(),
            old_symbol: row.old_symbol.clone(),
            new_symbol: row
                .new_symbol
                .clone()
                .or_else(|| row.current_symbol.clone()),
        })
        .collect::<Vec<_>>();
    symbol_transitions.sort_by(|left, right| left.effective_date.cmp(&right.effective_date));

    let related_symbols: Vec<String> = related_symbols.into_iter().collect();
    let corporate_actions = ca_store.collect_for(exchange, &related_symbols, isin.as_deref());

    let mut context = ResolvedInstrumentContext {
        requested_symbol: requested_symbol.to_string(),
        exchange: exchange.to_string(),
        current_symbol: current_symbol.clone(),
        current_name,
        isin,
        current_instrument,
        related_symbols,
        identity_history,
        symbol_transitions,
        corporate_actions,
        resolved_from_alias: requested_symbol != current_symbol
            || alias_row
                .and_then(|row| row.old_symbol.as_deref())
                .is_some_and(|old| old == requested_symbol),
    };

    if let Some(plugin) = provider_plugin(&context.exchange) {
        if let Some(resolver) = plugin.symbol_resolver() {
            let mut expanded = plugin_context(&context);
            resolver
                .expand_symbol_context(in_memory_db, &mut expanded)
                .map_err(|error| error.message)?;
            if context.current_symbol != expanded.current_symbol {
                context.current_symbol = expanded.current_symbol;
                context.resolved_from_alias |= context.requested_symbol != context.current_symbol;
                if let Some(&instrument) =
                    by_ex_sym.get(&(context.exchange.as_str(), context.current_symbol.as_str()))
                {
                    context.current_name = instrument.name.clone();
                    context.current_instrument = Some(instrument.clone());
                }
            }
            if context.related_symbols != expanded.related_symbols {
                context.related_symbols = expanded.related_symbols;
                context.corporate_actions = ca_store.collect_for(
                    &context.exchange,
                    &context.related_symbols,
                    context.isin.as_deref(),
                );
            }
        }
    }

    Ok(context)
}

fn compute_52w_metrics(bars: &[PriceRow]) -> (Option<f64>, Option<f64>, bool, bool) {
    let Some(latest) = bars.last() else {
        return (None, None, false, false);
    };
    if !latest.high.is_finite()
        || latest.high <= 0.0
        || !latest.low.is_finite()
        || latest.low <= 0.0
    {
        return (None, None, false, false);
    }
    let Ok(latest_date) = NaiveDate::parse_from_str(&latest.date, "%Y-%m-%d") else {
        return (None, None, false, false);
    };
    let cutoff = (latest_date - Duration::days(LOOKBACK_52W_CALENDAR_DAYS))
        .format("%Y-%m-%d")
        .to_string();

    let mut valid_count = 0usize;
    let mut max_high = f64::NEG_INFINITY;
    let mut min_low = f64::INFINITY;
    for bar in bars {
        if bar.date.as_str() < cutoff.as_str() || bar.date.as_str() > latest.date.as_str() {
            continue;
        }
        if !bar.high.is_finite() || bar.high <= 0.0 || !bar.low.is_finite() || bar.low <= 0.0 {
            continue;
        }
        valid_count += 1;
        if bar.high > max_high {
            max_high = bar.high;
        }
        if bar.low < min_low {
            min_low = bar.low;
        }
    }

    if valid_count < MIN_BARS_FOR_52W {
        return (None, None, false, false);
    }
    let is_high = latest.high >= max_high - EPSILON_52W;
    let is_low = latest.low <= min_low + EPSILON_52W;
    (Some(max_high), Some(min_low), is_high, is_low)
}

#[allow(clippy::too_many_arguments)]
fn read_target_tail_bars(
    folder: &Path,
    target: &CanonicalTarget,
    basis: MarketMoversBasis,
    storage_mode: PriceStorageMode,
    use_adjusted_fast_path: bool,
    sync_states: &HashMap<(String, String), SyncStateRow>,
    raw_sqlite_stats: &HashMap<String, HashMap<String, RawSqliteStats>>,
    read_time_maps: &ReadTimeMappingsBundle,
    from_u32: u32,
    to_u32: u32,
    to_str: &str,
) -> TargetReadOutcome {
    let ctx = &target.context;

    // 1. Built-daily priority when intraday-only or AlwaysIntraday is set.
    if target.built_daily_only || (target.has_built_daily && target.always_intraday) {
        return read_built_daily_outcome(folder, target, to_str);
    }

    // 2. Canonical adjusted fast path (`eod_adjusted/`), failing closed to raw/fallback.
    if basis == MarketMoversBasis::Adjusted && use_adjusted_fast_path {
        if let Some(bars) = try_read_adjusted_fast_path(
            folder,
            ctx,
            sync_states,
            raw_sqlite_stats,
            read_time_maps,
            from_u32,
            to_u32,
        ) {
            return TargetReadOutcome {
                bars,
                is_built_daily: false,
                needs_sql_fallback: false,
                error: None,
            };
        }
    }

    // 3. Raw `.eod` tail read across canonical members.
    let plugin = provider_plugin(&ctx.exchange);
    let resolver = plugin.as_deref().and_then(|p| p.symbol_resolver());
    let resolved_plugin_ctx = resolver.map(|_| plugin_context(ctx));
    let mut raw_rows = Vec::new();
    let mut any_missing = false;

    for member in canonical_member_symbols(ctx) {
        let bin_path = match eod_path(folder, &ctx.exchange, &member) {
            Ok(path) => path,
            Err(error) => {
                return TargetReadOutcome {
                    bars: Vec::new(),
                    is_built_daily: false,
                    needs_sql_fallback: false,
                    error: Some(error),
                }
            }
        };
        if !bin_path.exists() {
            any_missing = true;
            continue;
        }
        let read_result = (|| -> AppResult<Vec<PriceRow>> {
            let bin_file = BinaryEodFile::open(&bin_path)?;
            validate_provider_file_identity(resolver, &ctx.exchange, &member, &bin_file)?;
            let records = bin_file.read_range_bounded(from_u32, to_u32, FETCH_LIMIT_BARS)?;
            Ok(records
                .iter()
                .map(|r| eod_record_to_price_row(r, &member, bin_file.header.price_scale))
                .collect())
        })();
        match read_result {
            Ok(rows) => raw_rows.extend(rows),
            Err(error) => {
                return TargetReadOutcome {
                    bars: Vec::new(),
                    is_built_daily: false,
                    needs_sql_fallback: false,
                    error: Some(error),
                }
            }
        }
    }

    if any_missing && storage_mode == PriceStorageMode::Hybrid {
        return TargetReadOutcome {
            bars: Vec::new(),
            is_built_daily: false,
            needs_sql_fallback: true,
            error: None,
        };
    }

    // If no own daily bars exist and a built-daily file exists, read built-daily (`daily_source` parity).
    if raw_rows.is_empty() && target.has_built_daily {
        return read_built_daily_outcome(folder, target, to_str);
    }

    match finalize_raw_rows(
        raw_rows,
        ctx,
        basis,
        read_time_maps,
        resolver,
        resolved_plugin_ctx.as_ref(),
    ) {
        Ok(bars) => TargetReadOutcome {
            bars,
            is_built_daily: false,
            needs_sql_fallback: false,
            error: None,
        },
        Err(error) => TargetReadOutcome {
            bars: Vec::new(),
            is_built_daily: false,
            needs_sql_fallback: false,
            error: Some(error),
        },
    }
}

fn read_built_daily_outcome(
    folder: &Path,
    target: &CanonicalTarget,
    to_str: &str,
) -> TargetReadOutcome {
    let ctx = &target.context;
    // One extra bar compensates for the unfinished last day dropped below.
    let limit = FETCH_LIMIT_BARS + 1;
    let res = read_built_daily_rows(
        folder,
        &ctx.exchange,
        &ctx.current_symbol,
        FIRST_DATE,
        to_str,
        Some(limit),
    );
    match res {
        Ok(Some(mut rows)) => {
            rows.retain(|row| Some(&row.date) != target.unfinished_built_date.as_ref());
            let rows = recompute_prev_close(rows);
            let rows = if target.built_daily_only {
                rows
            } else {
                guard_previous_close(&ctx.exchange, &ctx.current_symbol, rows)
            };
            let start = rows.len().saturating_sub(FETCH_LIMIT_BARS);
            TargetReadOutcome {
                bars: rows.into_iter().skip(start).collect(),
                is_built_daily: true,
                needs_sql_fallback: false,
                error: None,
            }
        }
        Ok(None) => TargetReadOutcome {
            bars: Vec::new(),
            is_built_daily: false,
            needs_sql_fallback: false,
            error: None,
        },
        Err(error) => TargetReadOutcome {
            bars: Vec::new(),
            is_built_daily: false,
            needs_sql_fallback: false,
            error: Some(error),
        },
    }
}

fn try_read_adjusted_fast_path(
    folder: &Path,
    context: &ResolvedInstrumentContext,
    sync_states: &HashMap<(String, String), SyncStateRow>,
    raw_sqlite_stats: &HashMap<String, HashMap<String, RawSqliteStats>>,
    read_time_maps: &ReadTimeMappingsBundle,
    from_u32: u32,
    to_u32: u32,
) -> Option<Vec<PriceRow>> {
    let state = sync_states.get(&(context.exchange.clone(), context.current_symbol.clone()))?;
    if state.basis_key != CANONICAL_ADJUSTED_BASIS_KEY || state.bar_count < 0 {
        return None;
    }
    let adj_path = adjusted_eod_path(folder, &context.exchange, &context.current_symbol).ok()?;
    let file_len = regular_file_len(&adj_path).ok()??;
    if file_len != state.file_size {
        return None;
    }
    let ex_stats = raw_sqlite_stats.get(&key_for_exchange(&context.exchange));
    let raw_fp =
        compute_raw_fingerprint_with_stats(folder, PriceStorageMode::Binary, context, ex_stats)
            .ok()?;
    let raw_fp_check = if raw_fp == state.raw_fingerprint {
        true
    } else {
        // Also allow Hybrid sync state created under Hybrid mode.
        compute_raw_fingerprint_with_stats(folder, PriceStorageMode::Hybrid, context, ex_stats)
            .ok()?
            == state.raw_fingerprint
    };
    if !raw_fp_check {
        return None;
    }
    let policy = default_adjusted_basis_policy();
    let routing_version = read_time_maps
        .routing_versions
        .get(&(context.exchange.clone(), context.current_symbol.clone()))
        .map(String::as_str);
    let ca_fp = with_routing_version(
        compute_ca_fingerprint_with_policy(&context.corporate_actions, policy),
        routing_version,
    );
    if ca_fp != state.ca_fingerprint {
        return None;
    }
    let file = BinaryEodFile::open(&adj_path).ok()?;
    if file.header.record_count as i64 != state.bar_count {
        return None;
    }
    let records = file
        .read_range_bounded(from_u32, to_u32, FETCH_LIMIT_BARS)
        .ok()?;
    let rows = records
        .iter()
        .map(|r| eod_record_to_price_row(r, &context.current_symbol, file.header.price_scale))
        .collect();
    let rows = recompute_prev_close(rows);
    Some(guard_previous_close(
        &context.exchange,
        &context.current_symbol,
        rows,
    ))
}

fn read_target_hybrid_sqlite_fallback(
    folder: &Path,
    connection: &Connection,
    target: &CanonicalTarget,
    basis: MarketMoversBasis,
    read_time_maps: &ReadTimeMappingsBundle,
    from: &str,
    to: &str,
) -> AppResult<(Vec<PriceRow>, bool)> {
    let ctx = &target.context;
    let from_u32 = date_to_u32(from);
    let to_u32 = date_to_u32(to);
    let plugin = provider_plugin(&ctx.exchange);
    let resolver = plugin.as_deref().and_then(|p| p.symbol_resolver());
    let resolved_plugin_ctx = resolver.map(|_| plugin_context(ctx));

    let mut raw_rows = Vec::new();
    for member in canonical_member_symbols(ctx) {
        let bin_path = eod_path(folder, &ctx.exchange, &member)?;
        if bin_path.exists() {
            let bin_file = BinaryEodFile::open(&bin_path)?;
            validate_provider_file_identity(resolver, &ctx.exchange, &member, &bin_file)?;
            let records = bin_file.read_range_bounded(from_u32, to_u32, FETCH_LIMIT_BARS)?;
            for r in records {
                raw_rows.push(eod_record_to_price_row(
                    &r,
                    &member,
                    bin_file.header.price_scale,
                ));
            }
        } else {
            let mut stmt = connection
                .prepare(
                    "SELECT symbol, date, open, high, low, close, prev_close, volume, open_interest
                     FROM eod_prices
                     WHERE exchange = ? AND symbol = ? AND date BETWEEN ? AND ?
                     ORDER BY date DESC
                     LIMIT ?",
                )
                .map_err(|error| error.to_string())?;
            let sql_rows = stmt
                .query_map(
                    params![ctx.exchange, member, from, to, FETCH_LIMIT_BARS as i64],
                    |row| {
                        Ok(PriceRow {
                            symbol: row.get(0)?,
                            date: row.get(1)?,
                            open: row.get(2)?,
                            high: row.get(3)?,
                            low: row.get(4)?,
                            close: row.get(5)?,
                            prev_close: row.get(6)?,
                            volume: row.get(7)?,
                            open_interest: row.get(8).unwrap_or(0),
                        })
                    },
                )
                .map_err(|error| error.to_string())?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|error| error.to_string())?;
            raw_rows.extend(sql_rows);
        }
    }

    if raw_rows.is_empty() && target.has_built_daily {
        let outcome = read_built_daily_outcome(folder, target, to);
        return match outcome.error {
            Some(err) => Err(err),
            None => Ok((outcome.bars, outcome.is_built_daily)),
        };
    }

    let bars = finalize_raw_rows(
        raw_rows,
        ctx,
        basis,
        read_time_maps,
        resolver,
        resolved_plugin_ctx.as_ref(),
    )?;
    Ok((bars, false))
}

fn finalize_raw_rows(
    raw_rows: Vec<PriceRow>,
    context: &ResolvedInstrumentContext,
    basis: MarketMoversBasis,
    read_time_maps: &ReadTimeMappingsBundle,
    resolver: Option<&dyn eod_plugin_sdk::v1::SymbolResolutionProvider>,
    resolved_plugin_ctx: Option<&eod_plugin_sdk::v1::ResolvedInstrumentContext>,
) -> AppResult<Vec<PriceRow>> {
    let mut by_date: HashMap<String, Vec<PriceRow>> = HashMap::new();
    for row in raw_rows {
        by_date.entry(row.date.clone()).or_default().push(row);
    }
    #[cfg(feature = "plugin-india-ca")]
    let date_map = read_time_maps
        .maps
        .get(&(context.exchange.clone(), context.current_symbol.clone()));
    #[cfg(not(feature = "plugin-india-ca"))]
    let date_map: Option<&read_time_mapping::ReadTimeMap> = {
        let _ = read_time_maps;
        None
    };

    let mut date_groups: Vec<(String, Vec<PriceRow>)> = by_date.into_iter().collect();
    date_groups.sort_by(|left, right| left.0.cmp(&right.0));
    let mut merged = Vec::with_capacity(date_groups.len());
    for (date, rows) in date_groups {
        let Some(rows) = read_time_mapping::apply(date_map, &date, rows) else {
            continue;
        };
        if let Some(resolved) = resolved_plugin_ctx {
            validate_merged_rows(resolver, &date, &rows, resolved)?;
        }
        if let Some(preferred) = select_preferred_price_row(&date, &rows, context) {
            merged.push(preferred);
        }
    }
    let merged = recompute_prev_close(merged);
    let adjusted = if basis == MarketMoversBasis::Adjusted {
        apply_corporate_adjustments(
            merged,
            &context.corporate_actions,
            CANONICAL_INCLUDE_DIVIDENDS,
            CANONICAL_INCLUDE_RIGHTS,
        )?
    } else {
        merged
    };
    Ok(guard_previous_close(
        &context.exchange,
        &context.current_symbol,
        adjusted,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::adjusted_eod::sync_adjusted_eod_for_folder;
    use crate::database::binary_eod::{EodRecord, DEFAULT_SCALE};
    use crate::database::bootstrap::prepare_database_connection;
    use crate::database::intraday_daily_build::{
        DAILY_BUILT_PARTITION, INTRADAY_DAILY_BUILT_DIR, PARTITION_STORE_DAILY_BUILT,
    };
    use crate::database::storage_mode::set_price_storage_mode;
    use crate::database::storage_paths;
    use crate::database::{EodDataInputPayload, PriceStorageMode};
    use tempfile::tempdir;

    fn create_test_db(folder: &Path) -> (std::path::PathBuf, Connection) {
        let db_file = folder.join("market-data.sqlite3");
        let conn = Connection::open(&db_file).unwrap();
        prepare_database_connection(&conn).unwrap();
        set_price_storage_mode(&conn, PriceStorageMode::Binary).unwrap();
        (db_file, conn)
    }

    fn write_eod_file(
        path: &Path,
        exchange: &str,
        symbol: &str,
        bars: &[(u32, f64, f64, f64, f64, u64)],
    ) {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        let mut records: Vec<EodRecord> = bars
            .iter()
            .enumerate()
            .map(|(idx, &(date, o, h, l, c, vol))| EodRecord {
                date,
                flags: 0,
                open: (o * DEFAULT_SCALE as f64).round() as i64,
                high: (h * DEFAULT_SCALE as f64).round() as i64,
                low: (l * DEFAULT_SCALE as f64).round() as i64,
                close: (c * DEFAULT_SCALE as f64).round() as i64,
                prev_close: if idx == 0 {
                    0
                } else {
                    (bars[idx - 1].4 * DEFAULT_SCALE as f64).round() as i64
                },
                volume: vol,
                oi: 0,
            })
            .collect();
        BinaryEodFile::write_all(path, symbol, exchange, DEFAULT_SCALE, &mut records).unwrap();
    }

    fn run_summary(
        folder: &Path,
        db_file: &Path,
        basis: MarketMoversBasis,
        as_of_date: Option<&str>,
        cache_only: bool,
        cancel: &AtomicBool,
    ) -> AppResult<MarketMoversSummaryResult> {
        let input = MarketMoversSummaryInput {
            request_id: Some("test-req".to_string()),
            expected_database_path: None,
            as_of_date: as_of_date.map(ToOwned::to_owned),
            basis,
            force_refresh: Some(false),
            cache_only: Some(cache_only),
        };
        compute_market_movers_summary_for_folder(
            folder,
            db_file,
            &input,
            "test-req",
            cancel,
            |_| {},
        )
    }

    #[test]
    fn market_agnostic_nasdaq_crypto_and_cache_only() {
        let dir = tempdir().unwrap();
        let (db_file, conn) = create_test_db(dir.path());
        conn.execute(
            "INSERT INTO instruments (symbol, exchange, name, series, is_active)
             VALUES ('AAPL', 'NASDAQ', 'Apple Inc', 'COMMON', 1),
                    ('BTCUSD', 'CRYPTO', 'Bitcoin', 'SPOT', 1),
                    ('NDX', 'NASDAQ_INDEX', 'Nasdaq 100', 'INDEX', 1)",
            [],
        )
        .unwrap();
        write_eod_file(
            &storage_paths::eod_path(dir.path(), "NASDAQ", "AAPL").unwrap(),
            "NASDAQ",
            "AAPL",
            &[
                (20260101, 100.0, 102.0, 99.0, 100.0, 1000),
                (20260102, 100.0, 112.0, 100.0, 110.0, 2000),
            ],
        );
        write_eod_file(
            &storage_paths::eod_path(dir.path(), "CRYPTO", "BTCUSD").unwrap(),
            "CRYPTO",
            "BTCUSD",
            &[
                (20260101, 50000.0, 51000.0, 49000.0, 50000.0, 50),
                (20260102, 50000.0, 50500.0, 47000.0, 47500.0, 80),
            ],
        );
        write_eod_file(
            &storage_paths::eod_path(dir.path(), "NASDAQ_INDEX", "NDX").unwrap(),
            "NASDAQ_INDEX",
            "NDX",
            &[
                (20260101, 20000.0, 20100.0, 19900.0, 20000.0, 0),
                (20260102, 20000.0, 20250.0, 19950.0, 20200.0, 0),
            ],
        );
        drop(conn);

        let cancel = AtomicBool::new(false);
        // cache_only misses cleanly with zero rows.
        let miss = run_summary(
            dir.path(),
            &db_file,
            MarketMoversBasis::Raw,
            None,
            true,
            &cancel,
        )
        .unwrap();
        assert!(!miss.cache_hit);
        assert!(miss.rows.is_empty());

        // Full scan computes all exchanges including index exchanges.
        let res = run_summary(
            dir.path(),
            &db_file,
            MarketMoversBasis::Raw,
            None,
            false,
            &cancel,
        )
        .unwrap();
        assert!(!res.cache_hit);
        assert_eq!(res.rows.len(), 3);
        assert_eq!(res.breadth.advances, 2);
        assert_eq!(res.breadth.declines, 1);

        let aapl = res.rows.iter().find(|r| r.symbol == "AAPL").unwrap();
        assert_eq!(aapl.exchange, "NASDAQ");
        assert!(!aapl.is_index);
        assert!((aapl.change_percent - 10.0).abs() < 1e-6);
        assert!((aapl.turnover - 220_000.0).abs() < 1e-6);

        let ndx = res.rows.iter().find(|r| r.symbol == "NDX").unwrap();
        assert!(ndx.is_index);
        assert!((ndx.change_percent - 1.0).abs() < 1e-6);

        // cache_only now hits.
        let hit = run_summary(
            dir.path(),
            &db_file,
            MarketMoversBasis::Raw,
            None,
            true,
            &cancel,
        )
        .unwrap();
        assert!(hit.cache_hit);
        assert_eq!(hit.rows.len(), 3);
    }

    #[test]
    fn thinly_traded_symbol_over_180_calendar_days_computes_volume_ratio_20() {
        let dir = tempdir().unwrap();
        let (db_file, conn) = create_test_db(dir.path());
        conn.execute(
            "INSERT INTO instruments (symbol, exchange, is_active) VALUES ('THIN', 'NASDAQ', 1)",
            [],
        )
        .unwrap();
        // 21 bars spaced 20 calendar days apart -> 400 calendar days span (> 180 days).
        let mut date = chrono::NaiveDate::from_ymd_opt(2025, 1, 1).unwrap();
        let mut bars = Vec::new();
        for i in 0..21 {
            let ymd = date.format("%Y%m%d").to_string().parse::<u32>().unwrap();
            let vol = if i == 20 { 3000 } else { 1000 };
            bars.push((ymd, 100.0, 105.0, 99.0, 100.0 + i as f64, vol));
            date += chrono::Duration::days(20);
        }
        write_eod_file(
            &storage_paths::eod_path(dir.path(), "NASDAQ", "THIN").unwrap(),
            "NASDAQ",
            "THIN",
            &bars,
        );
        drop(conn);

        let cancel = AtomicBool::new(false);
        let res = run_summary(
            dir.path(),
            &db_file,
            MarketMoversBasis::Raw,
            None,
            false,
            &cancel,
        )
        .unwrap();
        assert_eq!(res.rows.len(), 1);
        let row = &res.rows[0];
        assert_eq!(row.average_volume_20, Some(1000.0));
        assert_eq!(row.volume_ratio_20, Some(3.0));
        assert!(row.change_5d_percent.is_some());
        assert!(row.change_20d_percent.is_some());
    }

    #[test]
    fn adjusted_fast_path_and_corrupt_fallback_match_chart_data() {
        let dir = tempdir().unwrap();
        let (db_file, conn) = create_test_db(dir.path());
        conn.execute(
            "INSERT INTO instruments (symbol, exchange, is_active) VALUES ('SPLT', 'NASDAQ', 1)",
            [],
        )
        .unwrap();
        // 2:1 split effective 2026-01-03: prior close 200 adjusts to 100 -> 0% change on split day.
        conn.execute(
            "INSERT INTO corporate_actions (symbol, exchange, effective_date, action_type, factor, adjust_volume, source)
             VALUES ('SPLT', 'NASDAQ', '2026-01-03', 'SPLIT', 2.0, 1, 'OFFICIAL')",
            [],
        )
        .unwrap();
        write_eod_file(
            &storage_paths::eod_path(dir.path(), "NASDAQ", "SPLT").unwrap(),
            "NASDAQ",
            "SPLT",
            &[
                (20260102, 198.0, 202.0, 197.0, 200.0, 1000),
                (20260103, 100.0, 105.0, 99.0, 105.0, 2000),
            ],
        );
        sync_adjusted_eod_for_folder(dir.path(), &conn, true).unwrap();

        let chart = crate::database::eod_data::read_chart_data(
            dir.path(),
            &conn,
            &EodDataInputPayload {
                symbol: "SPLT".to_string(),
                exchange: "NASDAQ".to_string(),
                from: None,
                to: None,
                adjusted: Some(true),
                include_dividend_adjustments: Some(false),
                include_rights_adjustments: Some(true),
                resolve_identity: Some(true),
                history_page: None,
            },
            "SPLT",
            "NASDAQ",
        )
        .unwrap();
        let chart_last = chart.bars.last().unwrap();
        drop(conn);

        let cancel = AtomicBool::new(false);
        let fast = run_summary(
            dir.path(),
            &db_file,
            MarketMoversBasis::Adjusted,
            None,
            false,
            &cancel,
        )
        .unwrap();
        let row = &fast.rows[0];
        assert!((row.close - chart_last.close).abs() < 1e-6);
        assert!((row.previous_close - chart_last.prev_close.unwrap()).abs() < 1e-6);
        assert!((row.change_percent - 5.0).abs() < 1e-4);

        // Corrupt eod_adjusted file (change length) -> must fail closed to raw/CA calculation and still match.
        let adj_path = storage_paths::adjusted_eod_path(dir.path(), "NASDAQ", "SPLT").unwrap();
        fs::write(&adj_path, b"corrupt").unwrap();
        let fallback = compute_market_movers_summary_for_folder(
            dir.path(),
            &db_file,
            &MarketMoversSummaryInput {
                request_id: Some("fallback".to_string()),
                expected_database_path: None,
                as_of_date: None,
                basis: MarketMoversBasis::Adjusted,
                force_refresh: Some(true),
                cache_only: Some(false),
            },
            "fallback",
            &cancel,
            |_| {},
        )
        .unwrap();
        let fb_row = &fallback.rows[0];
        assert!((fb_row.close - chart_last.close).abs() < 1e-6);
        assert!((fb_row.previous_close - chart_last.prev_close.unwrap()).abs() < 1e-6);
        assert!((fb_row.change_percent - 5.0).abs() < 1e-4);
    }

    #[test]
    fn renames_and_bse_hash_settlement_isolation() {
        let dir = tempdir().unwrap();
        let (db_file, conn) = create_test_db(dir.path());
        conn.execute(
            "INSERT INTO instruments (symbol, exchange, isin, is_active)
             VALUES ('NEWCO', 'BSE', 'INE001A01010', 1),
                    ('NEWCO#', 'BSE', 'INE001A01010', 1)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO instrument_identity_history (exchange, isin, current_symbol, old_symbol, new_symbol, effective_date, change_type)
             VALUES ('BSE', 'INE001A01010', 'NEWCO', 'OLDCO', 'NEWCO', '2026-01-02', 'SYMBOL_CHANGE')",
            [],
        )
        .unwrap();
        write_eod_file(
            &storage_paths::eod_path(dir.path(), "BSE", "OLDCO").unwrap(),
            "BSE",
            "OLDCO",
            &[(20260101, 100.0, 101.0, 99.0, 100.0, 1000)],
        );
        write_eod_file(
            &storage_paths::eod_path(dir.path(), "BSE", "NEWCO").unwrap(),
            "BSE",
            "NEWCO",
            &[(20260102, 100.0, 110.0, 100.0, 110.0, 2000)],
        );
        write_eod_file(
            &storage_paths::eod_path(dir.path(), "BSE", "NEWCO#").unwrap(),
            "BSE",
            "NEWCO#",
            &[
                (20260101, 50.0, 51.0, 49.0, 50.0, 500),
                (20260102, 50.0, 55.0, 49.0, 52.0, 600),
            ],
        );
        drop(conn);

        let cancel = AtomicBool::new(false);
        let res = run_summary(
            dir.path(),
            &db_file,
            MarketMoversBasis::Raw,
            None,
            false,
            &cancel,
        )
        .unwrap();
        assert_eq!(res.rows.len(), 2);
        let regular = res.rows.iter().find(|r| r.symbol == "NEWCO").unwrap();
        assert!((regular.previous_close - 100.0).abs() < 1e-6);
        assert!((regular.close - 110.0).abs() < 1e-6);
        let hash = res.rows.iter().find(|r| r.symbol == "NEWCO#").unwrap();
        assert!((hash.previous_close - 50.0).abs() < 1e-6);
        assert!((hash.close - 52.0).abs() < 1e-6);
    }

    #[test]
    fn built_daily_excludes_unfinished_day() {
        let dir = tempdir().unwrap();
        let (db_file, conn) = create_test_db(dir.path());
        conn.execute(
            "INSERT INTO instruments (symbol, exchange, is_active) VALUES ('FUT1', 'MCX', 1)",
            [],
        )
        .unwrap();
        let built_path = dir
            .path()
            .join(INTRADAY_ROOT_DIR)
            .join(INTRADAY_DAILY_BUILT_DIR)
            .join("MCX")
            .join("FUT1.eod");
        write_eod_file(
            &built_path,
            "MCX",
            "FUT1",
            &[
                (20260101, 100.0, 102.0, 99.0, 100.0, 100),
                (20260102, 100.0, 106.0, 99.0, 105.0, 200),
                (20260103, 105.0, 120.0, 105.0, 119.0, 10),
            ],
        );
        // Mark last bar as stored before trading day end -> unfinished.
        let day_start_us = chrono::NaiveDate::from_ymd_opt(2026, 1, 3)
            .unwrap()
            .and_hms_opt(0, 0, 0)
            .unwrap()
            .and_utc()
            .timestamp_micros();
        crate::database::intraday_store::ensure_partition_state_table(&conn).unwrap();
        conn.execute(
            "INSERT INTO intraday_partition_state (
               exchange, symbol, store, partition_name, record_count,
               first_time_us, last_time_us, crc32, price_scale, size_scale, source_fingerprint
             ) VALUES ('MCX', 'FUT1', ?1, ?2, 3, ?3, ?3, 1, 10000, 1, ?4)",
            params![
                PARTITION_STORE_DAILY_BUILT,
                DAILY_BUILT_PARTITION,
                day_start_us,
                format!("src;last={day_start_us}@{}", day_start_us + 60_000_000)
            ],
        )
        .unwrap();
        drop(conn);

        let cancel = AtomicBool::new(false);
        let res = run_summary(
            dir.path(),
            &db_file,
            MarketMoversBasis::Raw,
            None,
            false,
            &cancel,
        )
        .unwrap();
        assert_eq!(res.rows.len(), 1);
        assert!(res.rows[0].is_built_daily);
        assert_eq!(res.rows[0].trading_date, "2026-01-02");
        assert!((res.rows[0].close - 105.0).abs() < 1e-6);
        assert!((res.rows[0].previous_close - 100.0).abs() < 1e-6);
    }

    #[test]
    fn upfront_stale_skip_and_cancellation() {
        let dir = tempdir().unwrap();
        let (db_file, conn) = create_test_db(dir.path());
        conn.execute(
            "INSERT INTO instruments (symbol, exchange, is_active)
             VALUES ('A', 'NASDAQ', 1), ('B', 'NASDAQ', 1), ('OLD', 'NASDAQ', 1)",
            [],
        )
        .unwrap();
        write_eod_file(
            &storage_paths::eod_path(dir.path(), "NASDAQ", "A").unwrap(),
            "NASDAQ",
            "A",
            &[
                (20260101, 10.0, 11.0, 9.0, 10.0, 100),
                (20260102, 10.0, 12.0, 10.0, 11.0, 100),
            ],
        );
        write_eod_file(
            &storage_paths::eod_path(dir.path(), "NASDAQ", "B").unwrap(),
            "NASDAQ",
            "B",
            &[
                (20260101, 20.0, 21.0, 19.0, 20.0, 100),
                (20260102, 20.0, 22.0, 19.0, 21.0, 100),
            ],
        );
        write_eod_file(
            &storage_paths::eod_path(dir.path(), "NASDAQ", "OLD").unwrap(),
            "NASDAQ",
            "OLD",
            &[
                (20250101, 10.0, 11.0, 9.0, 10.0, 100),
                (20250102, 10.0, 11.0, 9.0, 10.5, 100),
            ],
        );
        // Seed eod_binary_state sidecar so upfront pruning sees OLD < modal 2026-01-02.
        let sidecar = BinaryStateIndex::sidecar_path_for(dir.path());
        if let Some(parent) = sidecar.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        let bconn = Connection::open(&sidecar).unwrap();
        bconn
            .execute_batch(
                "CREATE TABLE eod_binary_state (exchange TEXT, symbol TEXT, last_date INTEGER);
                 INSERT INTO eod_binary_state VALUES ('NASDAQ', 'A', 20260102), ('NASDAQ', 'B', 20260102), ('NASDAQ', 'OLD', 20250102);",
            )
            .unwrap();
        drop(bconn);
        drop(conn);

        let cancel = AtomicBool::new(false);
        let res = run_summary(
            dir.path(),
            &db_file,
            MarketMoversBasis::Raw,
            None,
            false,
            &cancel,
        )
        .unwrap();
        assert_eq!(res.stale_symbol_count, 1);
        assert_eq!(res.rows.len(), 2);

        let cancelled_flag = AtomicBool::new(true);
        let err_forced = compute_market_movers_summary_for_folder(
            dir.path(),
            &db_file,
            &MarketMoversSummaryInput {
                request_id: Some("c".to_string()),
                expected_database_path: None,
                as_of_date: None,
                basis: MarketMoversBasis::Raw,
                force_refresh: Some(true),
                cache_only: Some(false),
            },
            "c",
            &cancelled_flag,
            |_| {},
        );
        assert!(err_forced.unwrap_err().contains("cancelled"));
    }

    #[test]
    fn guard_previous_close_suppresses_index_gap_when_provider_requires_it() {
        let dir = tempdir().unwrap();
        let (db_file, conn) = create_test_db(dir.path());
        conn.execute(
            "INSERT INTO instruments (symbol, exchange, series, is_active)
             VALUES ('NIFTY50', 'NSE_INDEX', 'INDEX', 1)",
            [],
        )
        .unwrap();
        // 9-day gap between bars (> 7): NSE_INDEX provider suppresses prev_close fallback across gap.
        write_eod_file(
            &storage_paths::eod_path(dir.path(), "NSE_INDEX", "NIFTY50").unwrap(),
            "NSE_INDEX",
            "NIFTY50",
            &[
                (20260101, 24000.0, 24100.0, 23900.0, 24000.0, 0),
                (20260110, 24200.0, 24300.0, 24100.0, 24250.0, 0),
            ],
        );
        drop(conn);

        let cancel = AtomicBool::new(false);
        let res = run_summary(
            dir.path(),
            &db_file,
            MarketMoversBasis::Raw,
            None,
            false,
            &cancel,
        )
        .unwrap();
        if cfg!(feature = "plugin-india-ca") {
            assert_eq!(res.invalid_metrics_count, 1);
            assert!(res.rows.is_empty());
        } else {
            assert_eq!(res.rows.len(), 1);
        }
    }

    #[test]
    fn fifty_two_week_window_boundary_and_exact_hits() {
        let dir = tempdir().unwrap();
        let (db_file, conn) = create_test_db(dir.path());
        conn.execute(
            "INSERT INTO instruments (symbol, exchange, is_active)
             VALUES ('NEWHI', 'NASDAQ', 1), ('NEWLO', 'NASDAQ', 1)",
            [],
        )
        .unwrap();

        let end = NaiveDate::from_ymd_opt(2026, 12, 29).unwrap();
        let mut hi_bars = Vec::new();
        // Bar 366 calendar days before end (> 365): huge old high must NOT block new 52W high.
        let old_date = (end - Duration::days(366))
            .format("%Y%m%d")
            .to_string()
            .parse::<u32>()
            .unwrap();
        hi_bars.push((old_date, 100.0, 500.0, 95.0, 100.0, 1000));
        for days_back in (1..=125).rev() {
            let ymd = (end - Duration::days(days_back))
                .format("%Y%m%d")
                .to_string()
                .parse::<u32>()
                .unwrap();
            let high = if days_back == 125 { 150.0 } else { 110.0 };
            hi_bars.push((ymd, 100.0, high, 90.0, 105.0, 1000));
        }
        // Latest bar hits high 150 intraday even though close is 140 (< 150).
        let end_ymd = end.format("%Y%m%d").to_string().parse::<u32>().unwrap();
        hi_bars.push((end_ymd, 130.0, 150.0, 125.0, 140.0, 1500));

        let mut lo_bars = Vec::new();
        for days_back in (1..=125).rev() {
            let ymd = (end - Duration::days(days_back))
                .format("%Y%m%d")
                .to_string()
                .parse::<u32>()
                .unwrap();
            let low = if days_back == 100 { 80.0 } else { 95.0 };
            lo_bars.push((ymd, 100.0, 120.0, low, 100.0, 1000));
        }
        lo_bars.push((end_ymd, 95.0, 98.0, 79.5, 82.0, 1500));

        write_eod_file(
            &storage_paths::eod_path(dir.path(), "NASDAQ", "NEWHI").unwrap(),
            "NASDAQ",
            "NEWHI",
            &hi_bars,
        );
        write_eod_file(
            &storage_paths::eod_path(dir.path(), "NASDAQ", "NEWLO").unwrap(),
            "NASDAQ",
            "NEWLO",
            &lo_bars,
        );
        drop(conn);

        let cancel = AtomicBool::new(false);
        let res = run_summary(
            dir.path(),
            &db_file,
            MarketMoversBasis::Raw,
            None,
            false,
            &cancel,
        )
        .unwrap();
        assert_eq!(res.rows.len(), 2);

        let hi = res.rows.iter().find(|r| r.symbol == "NEWHI").unwrap();
        assert_eq!(hi.high_52w, Some(150.0));
        assert_eq!(hi.low_52w, Some(90.0));
        assert!(hi.is_52w_high);
        assert!(!hi.is_52w_low);

        let lo = res.rows.iter().find(|r| r.symbol == "NEWLO").unwrap();
        assert_eq!(lo.high_52w, Some(120.0));
        assert_eq!(lo.low_52w, Some(79.5));
        assert!(!lo.is_52w_high);
        assert!(lo.is_52w_low);
    }

    #[test]
    fn fifty_two_week_excludes_symbols_with_fewer_than_120_bars() {
        let dir = tempdir().unwrap();
        let (db_file, conn) = create_test_db(dir.path());
        conn.execute(
            "INSERT INTO instruments (symbol, exchange, is_active) VALUES ('IPO', 'NASDAQ', 1)",
            [],
        )
        .unwrap();

        let end = NaiveDate::from_ymd_opt(2026, 12, 29).unwrap();
        let mut bars = Vec::new();
        for days_back in (0..119).rev() {
            let ymd = (end - Duration::days(days_back))
                .format("%Y%m%d")
                .to_string()
                .parse::<u32>()
                .unwrap();
            let px = 100.0 + (119 - days_back) as f64;
            bars.push((ymd, px, px + 1.0, px - 1.0, px, 1000));
        }
        write_eod_file(
            &storage_paths::eod_path(dir.path(), "NASDAQ", "IPO").unwrap(),
            "NASDAQ",
            "IPO",
            &bars,
        );
        drop(conn);

        let cancel = AtomicBool::new(false);
        let res = run_summary(
            dir.path(),
            &db_file,
            MarketMoversBasis::Raw,
            None,
            false,
            &cancel,
        )
        .unwrap();
        assert_eq!(res.rows.len(), 1);
        let ipo = &res.rows[0];
        assert_eq!(ipo.high_52w, None);
        assert_eq!(ipo.low_52w, None);
        assert!(!ipo.is_52w_high);
        assert!(!ipo.is_52w_low);
    }

    #[test]
    fn fifty_two_week_adjusted_vs_raw_split_parity() {
        let dir = tempdir().unwrap();
        let (db_file, conn) = create_test_db(dir.path());
        conn.execute(
            "INSERT INTO instruments (symbol, exchange, is_active) VALUES ('SPLT52', 'NASDAQ', 1)",
            [],
        )
        .unwrap();
        let end = NaiveDate::from_ymd_opt(2026, 12, 29).unwrap();
        let split_date = end - Duration::days(10);
        conn.execute(
            "INSERT INTO corporate_actions (symbol, exchange, effective_date, action_type, factor, adjust_volume, source)
             VALUES ('SPLT52', 'NASDAQ', ?1, 'SPLIT', 2.0, 1, 'OFFICIAL')",
            [split_date.format("%Y-%m-%d").to_string()],
        )
        .unwrap();

        let mut bars = Vec::new();
        for days_back in (0..130).rev() {
            let date = end - Duration::days(days_back);
            let ymd = date.format("%Y%m%d").to_string().parse::<u32>().unwrap();
            if date < split_date {
                let high = if days_back == 60 { 200.0 } else { 180.0 };
                bars.push((ymd, 160.0, high, 150.0, 170.0, 1000));
            } else if days_back == 0 {
                bars.push((ymd, 102.0, 110.0, 100.0, 108.0, 2000));
            } else {
                bars.push((ymd, 85.0, 95.0, 82.0, 90.0, 2000));
            }
        }
        write_eod_file(
            &storage_paths::eod_path(dir.path(), "NASDAQ", "SPLT52").unwrap(),
            "NASDAQ",
            "SPLT52",
            &bars,
        );
        sync_adjusted_eod_for_folder(dir.path(), &conn, true).unwrap();
        drop(conn);

        let cancel = AtomicBool::new(false);
        let adj = run_summary(
            dir.path(),
            &db_file,
            MarketMoversBasis::Adjusted,
            None,
            false,
            &cancel,
        )
        .unwrap();
        let adj_row = &adj.rows[0];
        assert_eq!(adj_row.high_52w, Some(110.0));
        assert!(adj_row.is_52w_high);

        let raw = run_summary(
            dir.path(),
            &db_file,
            MarketMoversBasis::Raw,
            None,
            false,
            &cancel,
        )
        .unwrap();
        let raw_row = &raw.rows[0];
        assert_eq!(raw_row.high_52w, Some(200.0));
        assert!(!raw_row.is_52w_high);
    }
}
