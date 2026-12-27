// Backtester: the calls to the engine and its events. All of its `invoke` and `listen` calls
// are here. Nothing is calculated on this side: the engine is `src-tauri-shell/src/backtester`.

import { getNativeTauriEvent, getTauriCore } from './tauriDesktop';
import {
  BACKTEST_CONTRACT_VERSION,
  BACKTEST_ERROR_CODES,
  BACKTEST_EVENT_NAMES,
  type BacktestAnalytics,
  type BacktestAnalyticsRequest,
  type BacktestCancelled,
  type BacktestCapabilities,
  type BacktestComparison,
  type BacktestCompleteEvent,
  type BacktestError,
  type BacktestErrorEvent,
  type BacktestProgressEvent,
  type BacktestRequest,
  type BacktestStarted,
  type BacktestSymbolPage,
  type BacktestSymbolPageRequest,
  type BacktestTradePage,
  type BacktestTradePageRequest,
  type CompareBacktestRunsInput,
  type DeleteSavedBacktestRunInput,
  type ExportBacktestInput,
  type ExportBacktestResult,
  type OpenSavedBacktestRunInput,
  type OpenedSavedBacktestRun,
  type RenameSavedBacktestRunInput,
  type SaveBacktestRunInput,
  type SavedBacktestAnalyticsInput,
  type SavedBacktestRunSummary,
  type SavedRunDeleted,
  type SavedRunsDatabaseInput,
  type SavedSymbolPageRequest,
  type SavedTradePageRequest,
} from './backtesterContract';

/** What a failed call threw, in the form of the engine's own errors. */
export function toBacktestError(error: unknown): BacktestError {
  if (typeof error === 'object' && error !== null) {
    const { code, message, refusals } = error as Partial<Record<keyof BacktestError, unknown>>;
    if (typeof code === 'string' && typeof message === 'string') {
      return { code, message, ...(Array.isArray(refusals) ? { refusals } : {}) };
    }
  }
  return {
    code: BACKTEST_ERROR_CODES.bridge,
    message: error instanceof Error ? error.message : String(error),
  };
}

async function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  try {
    const { invoke } = await getTauriCore();
    return await invoke<T>(command, args);
  } catch (error) {
    throw toBacktestError(error);
  }
}

/** Answers once the run is let in. Its events bring the rest. Throws a `BacktestError`. */
export function startBacktest(request: BacktestRequest): Promise<BacktestStarted> {
  return call('start_backtest', { request });
}

/** It is no error when the run has ended already. `discard` also lets go of its trades. */
export function cancelBacktest(runId: string, discard = false): Promise<BacktestCancelled> {
  return call('cancel_backtest', { payload: { runId, discard } });
}

export function readBacktestCapabilities(): Promise<BacktestCapabilities> {
  return call('backtest_capabilities');
}

/** The Scanner asks this when its scan is not let in. */
export async function isBacktestRunning(): Promise<boolean> {
  return (await readBacktestCapabilities().catch(() => null))?.running === 'backtest';
}

/** A page of the symbols of the last run. */
export function pageBacktestSymbols(request: BacktestSymbolPageRequest): Promise<BacktestSymbolPage> {
  return call('page_backtest_symbols', { request });
}

/** A page of the trades of the last run. */
export function pageBacktestTrades(request: BacktestTradePageRequest): Promise<BacktestTradePage> {
  return call('page_backtest_trades', { request });
}

export function saveBacktestRun(input: SaveBacktestRunInput): Promise<SavedBacktestRunSummary> {
  return call('save_backtest_run', { input });
}

export function listSavedBacktestRuns(input: SavedRunsDatabaseInput): Promise<SavedBacktestRunSummary[]> {
  return call('list_saved_backtest_runs', { input });
}

export function openSavedBacktestRun(input: OpenSavedBacktestRunInput): Promise<OpenedSavedBacktestRun> {
  return call('open_saved_backtest_run', { input });
}

export function renameSavedBacktestRun(input: RenameSavedBacktestRunInput): Promise<SavedBacktestRunSummary> {
  return call('rename_saved_backtest_run', { input });
}

export function deleteSavedBacktestRun(input: DeleteSavedBacktestRunInput): Promise<SavedRunDeleted> {
  return call('delete_saved_backtest_run', { input });
}

export function pageSavedBacktestSymbols(request: SavedSymbolPageRequest): Promise<BacktestSymbolPage> {
  return call('page_saved_backtest_symbols', { request });
}

export function pageSavedBacktestTrades(request: SavedTradePageRequest): Promise<BacktestTradePage> {
  return call('page_saved_backtest_trades', { request });
}

export function getBacktestAnalytics(request: BacktestAnalyticsRequest): Promise<BacktestAnalytics> {
  return call('get_backtest_analytics', { request });
}

export function getSavedBacktestAnalytics(input: SavedBacktestAnalyticsInput): Promise<BacktestAnalytics> {
  return call('get_saved_backtest_analytics', { input });
}

export function exportBacktestTradesCsv(input: ExportBacktestInput): Promise<ExportBacktestResult> {
  return call('export_backtest_trades_csv', { input });
}

export function exportBacktestTearsheetHtml(input: ExportBacktestInput): Promise<ExportBacktestResult> {
  return call('export_backtest_tearsheet_html', { input });
}

export function compareSavedBacktestRuns(input: CompareBacktestRunsInput): Promise<BacktestComparison> {
  return call('compare_saved_backtest_runs', { input });
}

export interface BacktestEventHandlers {
  onProgress: (event: BacktestProgressEvent) => void;
  onComplete: (event: BacktestCompleteEvent) => void;
  onError: (event: BacktestErrorEvent) => void;
}

/**
 * Listens to the events of one run. Those of another run, of another version, and those that
 * come out of order are left out. Throws when it cannot listen: a run without its events would
 * never end for the window. The function it gives stops listening and can be called twice.
 */
export async function subscribeToBacktest(runId: string, handlers: BacktestEventHandlers): Promise<() => void> {
  const stops: Array<() => void> = [];
  let stopped = false;
  let lastSequence = 0;
  const stop = () => {
    stopped = true;
    for (const unlisten of stops.splice(0)) unlisten();
  };

  try {
    const { listen } = await getNativeTauriEvent();
    const on = async <T extends BacktestProgressEvent | BacktestCompleteEvent | BacktestErrorEvent>(
      name: string,
      handle: (event: T) => void,
    ) => {
      stops.push(await listen<T>(name, ({ payload }) => {
        if (stopped || payload?.runId !== runId || payload.version !== BACKTEST_CONTRACT_VERSION) return;
        if (!(payload.sequence > lastSequence)) return;
        lastSequence = payload.sequence;
        handle(payload);
      }));
    };
    await on(BACKTEST_EVENT_NAMES.progress, handlers.onProgress);
    await on(BACKTEST_EVENT_NAMES.complete, handlers.onComplete);
    await on(BACKTEST_EVENT_NAMES.error, handlers.onError);
  } catch (error) {
    stop();
    throw toBacktestError(error);
  }
  return stop;
}
