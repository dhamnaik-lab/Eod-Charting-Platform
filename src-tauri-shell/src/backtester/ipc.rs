//! The Backtester's commands, and its events on their way to the window.
//!
//! Setting a run up and running it is done on blocking threads. A run holds a permit on the
//! database for its whole length, and it holds it through the Scanner's registry, which lets
//! one run at a time in and gives the permit back when that run ends.

use super::admission::{
    admit_value, is_chart_pattern_source, AdmittedRequest, AdmittedUniverse,
    MAX_CHART_PATTERN_TARGETS, MAX_TARGETS,
};
use super::contract::{
    codes, events, BacktestAnalyticsRequestV1, BacktestAnalyticsV1, BacktestCancelledV1,
    BacktestCapabilitiesV1, BacktestComparisonV1, BacktestErrorV1, BacktestStartedV1,
    CompareBacktestRunsInputV1, CompareRunRefV1, DeleteSavedBacktestRunInputV1,
    ExportBacktestInputV1, ExportBacktestResultV1, OpenSavedBacktestRunInputV1,
    OpenedSavedBacktestRunV1, RefusalV1, RenameSavedBacktestRunInputV1, SaveBacktestRunInputV1,
    SavedBacktestAnalyticsInputV1, SavedBacktestRunSummaryV1, SavedRunDeletedV1,
    SavedRunsDatabaseInputV1, SavedSymbolPageRequestV1, SavedTradePageRequestV1,
    SymbolPageRequestV1, SymbolPageV1, TradePageRequestV1, TradePageV1, CONTRACT_VERSION,
};
use super::export::{
    write_tearsheet_html_from_kept, write_tearsheet_html_from_saved, write_trades_csv_from_kept,
    write_trades_csv_from_saved,
};
use super::figures::MIN_TRADES_FOR_RATES;
use super::intraday::{DatabaseIntradayBacktestSource, MAX_INTRADAY_BARS};
use super::job::{
    error, run_job, BacktestEvent, BacktestState, EventSink, RunLimits, MAX_KEPT_TRADES,
    MAX_PAGE_SIZE, MAX_SYMBOL_PAGE_SIZE,
};
use super::run::{BacktestSource, DatabaseBacktestSource, MAX_FULL_HISTORY_BARS};
use super::saved_runs::{
    compare_runs, delete_saved_run_in_folder, get_saved_analytics_in_folder,
    list_saved_runs_in_folder, load_saved_run_for_compare, open_saved_run_in_folder,
    page_saved_symbols_in_folder, page_saved_trades_in_folder, rename_saved_run_in_folder,
    save_run_to_folder, verify_database_path,
};
use crate::database::database_use::acquire_use;
use crate::database::{
    read_native_scan_selection, resolve_backtest_universe_with_inactive, NativeScanSelection,
};
use crate::native_scanner::ast::{UniverseSourceV1, UniverseV1};
use crate::native_scanner::database_source::ReadOnlyDatabaseSource;
use crate::native_scanner::ipc::NativeScanState;
use crate::native_scanner::job::{NativeScanJobRegistry, RunCancelState, RunKind};
use crate::native_scanner::scan::{default_worker_count, effective_worker_count, ScanTarget};
use crate::native_scanner::universe::enumerate_targets;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager, State};

struct WindowSink(AppHandle);

impl EventSink for WindowSink {
    fn send(&self, event: BacktestEvent) {
        fn emit<T: Serialize + Clone>(app: &AppHandle, name: &str, payload: T) {
            // A closed window is no error: the run still has to end as it should.
            let _ = app.emit(name, payload);
        }
        match event {
            BacktestEvent::Progress(event) => emit(&self.0, events::PROGRESS, event),
            BacktestEvent::Complete(event) => emit(&self.0, events::COMPLETE, *event),
            BacktestEvent::Error(event) => emit(&self.0, events::ERROR, event),
        }
    }
}

fn refused(refusals: Vec<RefusalV1>) -> BacktestErrorV1 {
    BacktestErrorV1 {
        code: codes::REFUSED.to_string(),
        message: "This backtest cannot be run as it is.".to_string(),
        refusals,
    }
}

/// Says which run is in the way.
pub(super) fn busy(running: RunKind) -> BacktestErrorV1 {
    match running {
        RunKind::Backtest => error(
            codes::BACKTEST_RUNNING,
            "A backtest is running. Cancel it or wait until it has ended.",
        ),
        RunKind::Scan => error(
            codes::SCAN_RUNNING,
            "The Scanner is running a scan. Cancel it or wait until it has ended.",
        ),
    }
}

/// Lets a run in, with its permit, or says which run is in the way.
pub(super) fn register(
    registry: &NativeScanJobRegistry,
    run_id: &str,
    database_identity: &str,
    permit: Option<std::fs::File>,
) -> Result<Arc<RunCancelState>, BacktestErrorV1> {
    registry
        .register_kind(RunKind::Backtest, run_id, database_identity, permit)
        .map(|(cancel, _)| cancel)
        .map_err(|rejection| match registry.running() {
            Some(running) => busy(running),
            None => error(codes::FAILED, rejection.message),
        })
}

enum PreparedSource {
    Daily(DatabaseBacktestSource),
    Intraday(DatabaseIntradayBacktestSource),
}

impl PreparedSource {
    fn database_identity(&self) -> &str {
        match self {
            PreparedSource::Daily(source) => source.database_identity(),
            PreparedSource::Intraday(source) => source.database_identity(),
        }
    }
}

struct PreparedRun {
    request: AdmittedRequest,
    source: PreparedSource,
    selection: NativeScanSelection,
    cancel: Arc<RunCancelState>,
    limits: RunLimits,
}

fn active_selection(app: &AppHandle) -> Result<NativeScanSelection, BacktestErrorV1> {
    read_native_scan_selection(app)
        .map_err(|reason| {
            error(
                codes::DATABASE_UNAVAILABLE,
                format!("The active database cannot be checked: {reason}"),
            )
        })?
        .ok_or_else(|| error(codes::DATABASE_UNAVAILABLE, "No database is active."))
}

fn is_still_active(app: &AppHandle, selection: &NativeScanSelection) -> bool {
    active_selection(app).is_ok_and(|current| current == *selection)
}

/// Enumerates symbols for a checked exchange universe, returning `(targets, inactive_without_series_skipped)`.
pub(crate) fn resolve_universe_targets(
    connection: &Connection,
    universe: &AdmittedUniverse,
) -> Result<(Vec<ScanTarget>, usize), BacktestErrorV1> {
    let (targets, skipped) = if universe.include_inactive {
        let resolved = resolve_backtest_universe_with_inactive(
            connection,
            &universe.exchange,
            &universe.series_in,
        )
        .map_err(|reason| {
            error(
                codes::DATABASE_UNAVAILABLE,
                format!(
                    "The symbols of {} cannot be listed: {reason}",
                    universe.exchange
                ),
            )
        })?;
        let targets: Vec<ScanTarget> = resolved
            .targets
            .into_iter()
            .map(|(exchange, symbol)| ScanTarget { exchange, symbol })
            .collect();
        (targets, resolved.inactive_without_series_skipped)
    } else {
        let series_in = (!universe.series_in.is_empty()).then(|| universe.series_in.clone());
        let targets: Vec<ScanTarget> = enumerate_targets(
            connection,
            &UniverseV1 {
                source: UniverseSourceV1::ExchangeFilter {
                    exchange: universe.exchange.clone(),
                    series_in,
                    active_only: Some(true),
                },
                targets: Vec::new(),
            },
        )
        .map_err(|reason| {
            error(
                codes::DATABASE_UNAVAILABLE,
                format!(
                    "The symbols of {} cannot be listed: {reason}",
                    universe.exchange
                ),
            )
        })?
        .into_iter()
        .map(|target| ScanTarget {
            exchange: target.exchange,
            symbol: target.symbol,
        })
        .collect();
        (targets, 0)
    };
    if targets.is_empty() {
        let series_text = if universe.series_in.is_empty() {
            String::new()
        } else {
            format!(" in series {}", universe.series_in.join(", "))
        };
        let label = if universe.include_inactive {
            "No symbols were found"
        } else {
            "No active symbols were found"
        };
        return Err(refused(vec![RefusalV1 {
            field: "universe.exchange".to_string(),
            code: "empty-universe".to_string(),
            message: format!("{label} for {}{series_text}.", universe.exchange),
        }]));
    }
    Ok((targets, skipped))
}

/// The same order as the Scanner's: the permit before the database is opened, and the
/// selection checked again before the run is let in.
fn prepare(app: &AppHandle, mut request: AdmittedRequest) -> Result<PreparedRun, BacktestErrorV1> {
    let scans = app.state::<NativeScanState>();
    let registry = scans.registry();
    if let Some(running) = registry.running() {
        return Err(busy(running));
    }
    let selection = active_selection(app)?;
    let unavailable = |reason| {
        error(
            codes::DATABASE_UNAVAILABLE,
            format!("The database cannot be read: {reason}"),
        )
    };
    let permit = acquire_use().map_err(unavailable)?;
    let mut source = ReadOnlyDatabaseSource::open(selection.folder.clone()).map_err(unavailable)?;
    source.bind_selection_identity(selection.database_identity.clone());
    if let Some(universe) = &request.universe {
        let connection = source
            .connection_for_current_thread()
            .map_err(unavailable)?;
        let connection = connection
            .lock()
            .map_err(|_| unavailable("The database connection is broken.".to_string()))?;
        let (targets, skipped) = resolve_universe_targets(&connection, universe)?;
        request.targets = targets;
        request.inactive_without_series_skipped = skipped;
        if is_chart_pattern_source(&request.entry)
            && request.targets.len() > MAX_CHART_PATTERN_TARGETS
        {
            return Err(refused(vec![RefusalV1 {
                field: "universe.exchange".to_string(),
                code: "too-many-chart-pattern-symbols".to_string(),
                message: format!(
                    "A chart pattern backtest runs on at most {MAX_CHART_PATTERN_TARGETS} symbols \
                     so that it finishes within 30 minutes ({} matched {}). Use a smaller list or \
                     a candlestick pattern.",
                    request.targets.len(),
                    universe.exchange
                ),
            }]));
        }
    }
    if !is_still_active(app, &selection) {
        return Err(error(
            codes::DATABASE_CHANGED,
            "The active database changed while the backtest was set up.",
        ));
    }
    let prepared_source = if request.intraday.is_some() {
        PreparedSource::Intraday(
            DatabaseIntradayBacktestSource::new(selection.folder.clone(), source)
                .map_err(unavailable)?,
        )
    } else {
        PreparedSource::Daily(DatabaseBacktestSource::new(
            selection.folder.clone(),
            source,
        ))
    };
    let cancel = register(
        registry,
        &request.run_id,
        &selection.database_identity,
        Some(permit),
    )?;
    app.state::<BacktestState>().forget();
    Ok(PreparedRun {
        source: prepared_source,
        selection,
        cancel,
        limits: RunLimits {
            workers: effective_worker_count(default_worker_count(), request.targets.len()),
            kept_trades: MAX_KEPT_TRADES,
        },
        request,
    })
}

/// Starts a backtest and answers once it is let in. Its events bring the rest.
#[tauri::command]
pub async fn start_backtest(
    app: AppHandle,
    request: Value,
) -> Result<BacktestStartedV1, BacktestErrorV1> {
    let request = admit_value(request).map_err(refused)?;
    let setup = app.clone();
    let prepared = tauri::async_runtime::spawn_blocking(move || prepare(&setup, request))
        .await
        .map_err(|reason| {
            error(
                codes::FAILED,
                format!("The backtest did not start: {reason}"),
            )
        })??;
    let started = BacktestStartedV1 {
        version: CONTRACT_VERSION,
        run_id: prepared.request.run_id.clone(),
        database_identity: prepared.source.database_identity().to_string(),
        total_symbols: prepared.request.targets.len(),
        worker_count: prepared.limits.workers,
        notes: prepared.request.notes.clone(),
    };
    tauri::async_runtime::spawn_blocking(move || match &prepared.source {
        PreparedSource::Daily(source) => run_job(
            app.state::<NativeScanState>().registry(),
            &app.state::<BacktestState>(),
            source,
            &prepared.request,
            prepared.limits,
            &prepared.cancel,
            &WindowSink(app.clone()),
            || is_still_active(&app, &prepared.selection),
        ),
        PreparedSource::Intraday(source) => run_job(
            app.state::<NativeScanState>().registry(),
            &app.state::<BacktestState>(),
            source,
            &prepared.request,
            prepared.limits,
            &prepared.cancel,
            &WindowSink(app.clone()),
            || is_still_active(&app, &prepared.selection),
        ),
    });
    Ok(started)
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CancelPayload {
    pub run_id: String,
    /// Also lets go of the kept trades. The window sends it when it closes.
    #[serde(default)]
    pub discard: bool,
}

/// Cancels a run. It is no error when the run has ended already.
#[tauri::command]
pub fn cancel_backtest(
    scans: State<'_, NativeScanState>,
    state: State<'_, BacktestState>,
    payload: CancelPayload,
) -> BacktestCancelledV1 {
    cancel_run(scans.registry(), &state, payload)
}

pub(super) fn cancel_run(
    registry: &NativeScanJobRegistry,
    state: &BacktestState,
    payload: CancelPayload,
) -> BacktestCancelledV1 {
    // A scan is not cancelled from here, whatever its id is.
    let cancel_requested = registry.running() == Some(RunKind::Backtest)
        && registry.cancel(&payload.run_id).cancel_requested;
    BacktestCancelledV1 {
        discarded: payload.discard && state.discard(&payload.run_id, cancel_requested),
        cancel_requested,
        run_id: payload.run_id,
    }
}

#[tauri::command]
pub fn backtest_capabilities(scans: State<'_, NativeScanState>) -> BacktestCapabilitiesV1 {
    BacktestCapabilitiesV1 {
        version: CONTRACT_VERSION,
        max_targets: MAX_TARGETS,
        max_chart_pattern_targets: MAX_CHART_PATTERN_TARGETS,
        max_bars: MAX_FULL_HISTORY_BARS,
        max_intraday_bars: MAX_INTRADAY_BARS,
        max_kept_trades: MAX_KEPT_TRADES,
        max_page_size: MAX_PAGE_SIZE,
        max_symbol_page_size: MAX_SYMBOL_PAGE_SIZE,
        min_trades_for_rates: MIN_TRADES_FOR_RATES,
        worker_count: default_worker_count(),
        signal_sources: ["signalRule", "expression", "pattern"]
            .map(str::to_string)
            .to_vec(),
        supports_exchange_universe: true,
        supports_turnover_filter: true,
        running: scans.registry().running().map(|running| {
            match running {
                RunKind::Backtest => "backtest",
                RunKind::Scan => "scan",
            }
            .to_string()
        }),
    }
}

/// A page of the symbols of the last run.
#[tauri::command]
pub async fn page_backtest_symbols(
    app: AppHandle,
    request: SymbolPageRequestV1,
) -> Result<SymbolPageV1, BacktestErrorV1> {
    tauri::async_runtime::spawn_blocking(move || {
        // When the active database cannot be checked just now, the results stay kept.
        let active = active_selection(&app)?;
        app.state::<BacktestState>()
            .page_symbols(&request, &active.database_identity)
    })
    .await
    .map_err(|reason| {
        error(
            codes::FAILED,
            format!("The symbols cannot be read: {reason}"),
        )
    })?
}

/// A page of the trades of the last run.
#[tauri::command]
pub async fn page_backtest_trades(
    app: AppHandle,
    request: TradePageRequestV1,
) -> Result<TradePageV1, BacktestErrorV1> {
    tauri::async_runtime::spawn_blocking(move || {
        // When the active database cannot be checked just now, the trades stay kept.
        let active = active_selection(&app)?;
        app.state::<BacktestState>()
            .page(&request, &active.database_identity)
    })
    .await
    .map_err(|reason| {
        error(
            codes::FAILED,
            format!("The trades cannot be read: {reason}"),
        )
    })?
}

fn guarded_selection(
    app: &AppHandle,
    expected_database_path: &str,
) -> Result<NativeScanSelection, BacktestErrorV1> {
    let active = active_selection(app)?;
    verify_database_path(&active.folder, expected_database_path)?;
    Ok(active)
}

#[tauri::command]
pub async fn save_backtest_run(
    app: AppHandle,
    input: SaveBacktestRunInputV1,
) -> Result<SavedBacktestRunSummaryV1, BacktestErrorV1> {
    tauri::async_runtime::spawn_blocking(move || {
        let active = guarded_selection(&app, &input.expected_database_path)?;
        let kept = app
            .state::<BacktestState>()
            .snapshot_kept(&input.run_id, &active.database_identity)?;
        save_run_to_folder(
            &active.folder,
            &kept,
            &input.name,
            input.note.as_deref(),
            &input.scope_text,
        )
    })
    .await
    .map_err(|reason| {
        error(
            codes::FAILED,
            format!("The run could not be saved: {reason}"),
        )
    })?
}

#[tauri::command]
pub async fn list_saved_backtest_runs(
    app: AppHandle,
    input: SavedRunsDatabaseInputV1,
) -> Result<Vec<SavedBacktestRunSummaryV1>, BacktestErrorV1> {
    tauri::async_runtime::spawn_blocking(move || {
        let active = guarded_selection(&app, &input.expected_database_path)?;
        list_saved_runs_in_folder(&active.folder)
    })
    .await
    .map_err(|reason| {
        error(
            codes::FAILED,
            format!("Saved runs could not be listed: {reason}"),
        )
    })?
}

#[tauri::command]
pub async fn open_saved_backtest_run(
    app: AppHandle,
    input: OpenSavedBacktestRunInputV1,
) -> Result<OpenedSavedBacktestRunV1, BacktestErrorV1> {
    tauri::async_runtime::spawn_blocking(move || {
        let active = guarded_selection(&app, &input.expected_database_path)?;
        open_saved_run_in_folder(&active.folder, &input.saved_run_id)
    })
    .await
    .map_err(|reason| {
        error(
            codes::FAILED,
            format!("The saved run could not be opened: {reason}"),
        )
    })?
}

#[tauri::command]
pub async fn rename_saved_backtest_run(
    app: AppHandle,
    input: RenameSavedBacktestRunInputV1,
) -> Result<SavedBacktestRunSummaryV1, BacktestErrorV1> {
    tauri::async_runtime::spawn_blocking(move || {
        let active = guarded_selection(&app, &input.expected_database_path)?;
        rename_saved_run_in_folder(&active.folder, &input.saved_run_id, &input.name)
    })
    .await
    .map_err(|reason| {
        error(
            codes::FAILED,
            format!("The saved run could not be renamed: {reason}"),
        )
    })?
}

#[tauri::command]
pub async fn delete_saved_backtest_run(
    app: AppHandle,
    input: DeleteSavedBacktestRunInputV1,
) -> Result<SavedRunDeletedV1, BacktestErrorV1> {
    tauri::async_runtime::spawn_blocking(move || {
        let active = guarded_selection(&app, &input.expected_database_path)?;
        delete_saved_run_in_folder(&active.folder, &input.saved_run_id)
    })
    .await
    .map_err(|reason| {
        error(
            codes::FAILED,
            format!("The saved run could not be deleted: {reason}"),
        )
    })?
}

#[tauri::command]
pub async fn page_saved_backtest_symbols(
    app: AppHandle,
    request: SavedSymbolPageRequestV1,
) -> Result<SymbolPageV1, BacktestErrorV1> {
    tauri::async_runtime::spawn_blocking(move || {
        let active = guarded_selection(&app, &request.expected_database_path)?;
        page_saved_symbols_in_folder(&active.folder, &request)
    })
    .await
    .map_err(|reason| {
        error(
            codes::FAILED,
            format!("The saved run symbols could not be read: {reason}"),
        )
    })?
}

#[tauri::command]
pub async fn page_saved_backtest_trades(
    app: AppHandle,
    request: SavedTradePageRequestV1,
) -> Result<TradePageV1, BacktestErrorV1> {
    tauri::async_runtime::spawn_blocking(move || {
        let active = guarded_selection(&app, &request.expected_database_path)?;
        page_saved_trades_in_folder(&active.folder, &request)
    })
    .await
    .map_err(|reason| {
        error(
            codes::FAILED,
            format!("The saved run trades could not be read: {reason}"),
        )
    })?
}

/// Curves, monthly P&L, histogram, and MAE/MFE analytics for the last live run.
#[tauri::command]
pub async fn get_backtest_analytics(
    app: AppHandle,
    request: BacktestAnalyticsRequestV1,
) -> Result<BacktestAnalyticsV1, BacktestErrorV1> {
    tauri::async_runtime::spawn_blocking(move || {
        let active = active_selection(&app)?;
        app.state::<BacktestState>()
            .analytics(&request, &active.database_identity)
    })
    .await
    .map_err(|reason| {
        error(
            codes::FAILED,
            format!("The analytics cannot be computed: {reason}"),
        )
    })?
}

/// Curves, monthly P&L, histogram, and MAE/MFE analytics for a saved run.
#[tauri::command]
pub async fn get_saved_backtest_analytics(
    app: AppHandle,
    input: SavedBacktestAnalyticsInputV1,
) -> Result<BacktestAnalyticsV1, BacktestErrorV1> {
    tauri::async_runtime::spawn_blocking(move || {
        let active = guarded_selection(&app, &input.expected_database_path)?;
        get_saved_analytics_in_folder(&active.folder, &input.saved_run_id)
    })
    .await
    .map_err(|reason| {
        error(
            codes::FAILED,
            format!("The saved run analytics could not be computed: {reason}"),
        )
    })?
}

fn pick_export_path(
    suggested_file_name: &str,
    filter_label: &str,
    extension: &str,
    explicit: Option<&str>,
) -> Option<std::path::PathBuf> {
    if let Some(path) = explicit {
        return Some(std::path::PathBuf::from(path));
    }
    let mut picked = rfd::FileDialog::new()
        .set_file_name(suggested_file_name)
        .add_filter(filter_label, &[extension])
        .save_file()?;
    if picked.extension().is_none() {
        picked.set_extension(extension);
    }
    Some(picked)
}

#[tauri::command]
pub async fn export_backtest_trades_csv(
    app: AppHandle,
    input: ExportBacktestInputV1,
) -> Result<ExportBacktestResultV1, BacktestErrorV1> {
    tauri::async_runtime::spawn_blocking(move || {
        let active = guarded_selection(&app, &input.expected_database_path)?;
        let Some(output_path) = pick_export_path(
            &input.suggested_file_name,
            "CSV File",
            "csv",
            input.output_path.as_deref(),
        ) else {
            return Ok(ExportBacktestResultV1 {
                cancelled: true,
                file_path: None,
                exported_rows: 0,
                trades_cut: false,
            });
        };
        match (input.saved_run_id.as_deref(), input.run_id.as_deref()) {
            (Some(saved_id), None) => {
                write_trades_csv_from_saved(&active.folder, saved_id, &output_path)
            }
            (None, Some(run_id)) => {
                let kept = app
                    .state::<BacktestState>()
                    .snapshot_kept(run_id, &active.database_identity)?;
                write_trades_csv_from_kept(&kept, &active.folder, &output_path)
            }
            _ => Err(error(
                codes::REFUSED,
                "Choose exactly one live run or saved run to export.",
            )),
        }
    })
    .await
    .map_err(|reason| error(codes::FAILED, format!("CSV export failed: {reason}")))?
}

#[tauri::command]
pub async fn export_backtest_tearsheet_html(
    app: AppHandle,
    input: ExportBacktestInputV1,
) -> Result<ExportBacktestResultV1, BacktestErrorV1> {
    tauri::async_runtime::spawn_blocking(move || {
        let active = guarded_selection(&app, &input.expected_database_path)?;
        let Some(output_path) = pick_export_path(
            &input.suggested_file_name,
            "HTML Report",
            "html",
            input.output_path.as_deref(),
        ) else {
            return Ok(ExportBacktestResultV1 {
                cancelled: true,
                file_path: None,
                exported_rows: 0,
                trades_cut: false,
            });
        };
        match (input.saved_run_id.as_deref(), input.run_id.as_deref()) {
            (Some(saved_id), None) => write_tearsheet_html_from_saved(
                &active.folder,
                saved_id,
                &input.strategy_name,
                &input.scope_text,
                &output_path,
            ),
            (None, Some(run_id)) => {
                let kept = app
                    .state::<BacktestState>()
                    .snapshot_kept(run_id, &active.database_identity)?;
                write_tearsheet_html_from_kept(
                    &kept,
                    &active.folder,
                    &input.strategy_name,
                    &input.scope_text,
                    &output_path,
                )
            }
            _ => Err(error(
                codes::REFUSED,
                "Choose exactly one live run or saved run to export.",
            )),
        }
    })
    .await
    .map_err(|reason| {
        error(
            codes::FAILED,
            format!("HTML tearsheet export failed: {reason}"),
        )
    })?
}

fn scope_text_from_kept(kept: &super::job::KeptRun) -> String {
    if let Some(univ) = &kept.request.universe {
        return format!("{} exchange", univ.exchange);
    }
    match kept.request.targets.len() {
        0 => "unknown scope".to_string(),
        1 => {
            let t = &kept.request.targets[0];
            format!("{}:{}", t.exchange, t.symbol)
        }
        n => format!("{n} symbols"),
    }
}

#[tauri::command]
pub async fn compare_saved_backtest_runs(
    app: AppHandle,
    input: CompareBacktestRunsInputV1,
) -> Result<BacktestComparisonV1, BacktestErrorV1> {
    tauri::async_runtime::spawn_blocking(move || {
        let active = guarded_selection(&app, &input.expected_database_path)?;
        let load = |reference: &CompareRunRefV1| match reference {
            CompareRunRefV1::Saved { saved_run_id } => {
                load_saved_run_for_compare(&active.folder, saved_run_id)
            }
            CompareRunRefV1::Current { run_id } => {
                let kept = app
                    .state::<BacktestState>()
                    .snapshot_kept(run_id, &active.database_identity)?;
                let analytics = kept.analytics();
                let scope_text = scope_text_from_kept(&kept);
                Ok((
                    "Current run".to_string(),
                    false,
                    scope_text,
                    kept.request,
                    kept.complete,
                    analytics,
                ))
            }
        };
        let side_a = load(&input.run_a)?;
        let side_b = load(&input.run_b)?;
        Ok(compare_runs(side_a, side_b))
    })
    .await
    .map_err(|reason| error(codes::FAILED, format!("Comparison failed: {reason}")))?
}
