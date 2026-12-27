// Backtester: one run, from its start to its answer. The window shows this state.
//
// A run lives until the next one, until the window is closed or until another database is
// active (decision D7 of the plan). Its trades stay in the engine and are asked for in pages.

import { create } from 'zustand';
import {
  BACKTEST_ERROR_CODES,
  cancelBacktest,
  getBacktestAnalytics,
  getSavedBacktestAnalytics,
  pageBacktestSymbols,
  pageBacktestTrades,
  pageSavedBacktestSymbols,
  pageSavedBacktestTrades,
  startBacktest,
  subscribeToBacktest,
  toBacktestError,
  type BacktestAnalytics,
  type BacktestCompleteEvent,
  type BacktestError,
  type BacktestRequest,
  type BacktestSortDirection,
  type BacktestSymbolFilter,
  type BacktestSymbolResult,
  type BacktestSymbolSortBy,
  type BacktestTarget,
  type BacktestTradeFilter,
  type BacktestTradePage,
  type BacktestTradeRow,
  type BacktestTradeSortBy,
  type OpenedSavedBacktestRun,
} from '@/platform';
import type { ScanDatabaseStore } from '@/features/scanner/scanDatabaseGuard';
import { useUiStore } from '@/store/uiStore';
import type { BacktestScope } from './runScope';

export const SYMBOL_PAGE_SIZE = 200;
export const TRADE_PAGE_SIZE = 500;
export const DATABASE_CHANGED_MESSAGE = 'The active database has changed, so this run was discarded. Run the backtest again.';

export interface SymbolQueryPatch {
  filter?: BacktestSymbolFilter;
  sortBy?: BacktestSymbolSortBy;
  direction?: BacktestSortDirection;
}

export interface TradeQueryPatch {
  filter?: BacktestTradeFilter;
  sortBy?: BacktestTradeSortBy;
  direction?: BacktestSortDirection;
}

export interface SavedRunMeta {
  id: string;
  name: string;
  savedAtUtc: string;
  scopeText: string;
  lastPriceDate: number | null;
  databaseHasNewerPrices: boolean;
  databaseLatestPriceDate?: number;
}

export interface BacktestRun {
  runId: string;
  /** The database that was active when the run was started or opened. */
  databasePath: string | null;
  scope: BacktestScope;
  /** What was run, so that the result can say what it is the result of. */
  request: BacktestRequest;
  strategyName: string;
  /** Present when viewing a saved run opened from `backtest_runs.sqlite` (Phase B6). */
  savedRun?: SavedRunMeta;
  phase: 'running' | 'ended';
  cancelRequested: boolean;
  progress: { completed: number; total: number } | null;
  notes: string[];
  symbols: BacktestSymbolResult[];
  symbolTotal: number;
  symbolFilter: BacktestSymbolFilter;
  symbolSortBy: BacktestSymbolSortBy;
  symbolDirection: BacktestSortDirection;
  symbolsLoading: boolean;
  symbolsError: string;
  complete: BacktestCompleteEvent | null;
  trades: BacktestTradeRow[];
  tradeTotal: number;
  tradeFilter: BacktestTradeFilter;
  tradeSortBy: BacktestTradeSortBy;
  tradeDirection: BacktestSortDirection;
  selectedTradeKey: string | null;
  tradesLoading: boolean;
  tradesError: string;
  analytics: BacktestAnalytics | null;
  analyticsLoading: boolean;
  analyticsError: string;
}

interface BacktestRunStore {
  run: BacktestRun | null;
  /** Why the last start or run ended without a result. */
  error: BacktestError | null;
  start: (request: BacktestRequest, databasePath: string | null, strategyName: string, scope: BacktestScope) => Promise<void>;
  openSavedRun: (opened: OpenedSavedBacktestRun, databasePath: string | null) => void;
  cancel: () => void;
  /** Lets go of the run, in the engine too. The window calls it when it closes. */
  discard: (reason?: string) => void;
  loadMoreSymbols: () => Promise<void>;
  setSymbolQuery: (patch: SymbolQueryPatch) => Promise<void>;
  loadMoreTrades: () => Promise<void>;
  setTradeQuery: (patch: TradeQueryPatch) => Promise<void>;
  selectTrade: (key: string | null) => void;
  loadAnalytics: () => Promise<void>;
}

function scopeFromRequest(request: BacktestRequest, scopeText: string): BacktestScope {
  if (request.universe) {
    return {
      kind: 'exchange',
      exchange: request.universe.exchange,
      seriesIn: request.universe.seriesIn && request.universe.seriesIn.length > 0 ? request.universe.seriesIn : null,
      includeInactive: request.universe.includeInactive === true,
    };
  }
  const targets = request.targets ?? [];
  if (targets.length === 1 && !scopeText.startsWith('watchlists')) {
    return { kind: 'chart', target: targets[0]! };
  }
  return {
    kind: 'watchlists',
    watchlistIds: [],
    watchlistNames: scopeText ? [scopeText.replace(/^watchlists \((.*)\)$/, '$1')] : [],
    targets,
  };
}

function ask(runId: string, discard: boolean): void {
  void cancelBacktest(runId, discard).catch(() => undefined);
}

export const useBacktestRun = create<BacktestRunStore>((set, get) => {
  const change = (runId: string, patch: (run: BacktestRun) => Partial<BacktestRun>) =>
    set(({ run }) => (run?.runId === runId ? { run: { ...run, ...patch(run) } } : {}));
  const isCurrent = (runId: string) => get().run?.runId === runId;
  let stopListening: () => void = () => undefined;

  let symbolQueryEpoch = 0;
  let tradeQueryEpoch = 0;

  return {
    run: null,
    error: null,

    start: async (request, databasePath, strategyName, scope) => {
      const { runId } = request;
      if ((!request.targets?.length && !request.universe) || get().run?.phase === 'running') return;
      // The last result stays when this start is refused, and so do its marks.
      const before = get().run;
      const overlayBefore = useUiStore.getState().backtestChartOverlay;
      useUiStore.getState().setBacktestChartOverlay(null);
      set({
        error: null,
        run: {
          runId, databasePath, scope, request, strategyName, phase: 'running', cancelRequested: false, progress: null, notes: [],
          symbols: [], symbolTotal: 0, symbolFilter: 'all', symbolSortBy: 'listOrder', symbolDirection: 'asc', symbolsLoading: false, symbolsError: '',
          complete: null, trades: [], tradeTotal: 0,
          tradeFilter: { kind: 'all' }, tradeSortBy: 'chronological', tradeDirection: 'asc', selectedTradeKey: null,
          tradesLoading: false, tradesError: '',
          analytics: null, analyticsLoading: false, analyticsError: '',
        },
      });
      let stop: () => void = () => undefined;
      // The window closed while this run was starting: the engine still holds the trades of the last one.
      const letGo = (last: BacktestRun | null) => { if (last) ask(last.runId, true); };
      const fail = (error: BacktestError) => {
        stop();
        if (isCurrent(runId)) set({ run: null, error });
      };
      try {
        stop = await subscribeToBacktest(runId, {
          onProgress: ({ completed, total }) => change(runId, () => ({ progress: { completed, total } })),
          onComplete: (complete) => {
            stop();
            change(runId, () => ({ phase: 'ended', complete, notes: complete.notes }));
            if (isCurrent(runId)) {
              void get().loadMoreSymbols();
              if (complete.keptTrades > 0) void get().loadMoreTrades();
              if (complete.figures.closedTrades > 0) void get().loadAnalytics();
            }
          },
          onError: ({ code, message }) => fail(
            code === BACKTEST_ERROR_CODES.databaseChanged ? { code, message: DATABASE_CHANGED_MESSAGE } : { code, message },
          ),
        });
        if (!isCurrent(runId)) {
          stop();
          letGo(before);
          return;
        }
        stopListening = stop;
        const started = await startBacktest(request);
        change(runId, ({ complete }) => (complete ? {} : { notes: started.notes }));
        // A cancel that came before the run was let in found nothing, so it is sent again.
        if (!isCurrent(runId)) ask(runId, true);
        else if (get().run?.cancelRequested) ask(runId, false);
      } catch (error) {
        stop();
        if (isCurrent(runId)) {
          // A page that was asked for meanwhile found no place, so it can be asked for again.
          set({ run: before && { ...before, tradesLoading: false, symbolsLoading: false }, error: toBacktestError(error) });
          useUiStore.getState().setBacktestChartOverlay(overlayBefore);
        } else {
          letGo(before);
        }
      }
    },

    openSavedRun: (opened, databasePath) => {
      const current = get().run;
      if (current?.phase === 'running') return;
      if (current && !current.savedRun) ask(current.runId, true);
      stopListening();
      symbolQueryEpoch += 1;
      tradeQueryEpoch += 1;
      useUiStore.getState().setBacktestChartOverlay(null);
      const { summary, request, complete, databaseHasNewerPrices, databaseLatestPriceDate } = opened;
      set({
        error: null,
        run: {
          runId: summary.id,
          databasePath,
          scope: scopeFromRequest(request, summary.scopeText),
          request,
          strategyName: summary.name,
          savedRun: {
            id: summary.id,
            name: summary.name,
            savedAtUtc: summary.savedAtUtc,
            scopeText: summary.scopeText,
            lastPriceDate: summary.lastPriceDate,
            databaseHasNewerPrices,
            databaseLatestPriceDate,
          },
          phase: 'ended',
          cancelRequested: false,
          progress: null,
          notes: complete.notes,
          symbols: [],
          symbolTotal: 0,
          symbolFilter: 'all',
          symbolSortBy: 'listOrder',
          symbolDirection: 'asc',
          symbolsLoading: false,
          symbolsError: '',
          complete,
          trades: [],
          tradeTotal: complete.keptTrades,
          tradeFilter: { kind: 'all' },
          tradeSortBy: 'chronological',
          tradeDirection: 'asc',
          selectedTradeKey: null,
          tradesLoading: false,
          tradesError: '',
          analytics: null,
          analyticsLoading: false,
          analyticsError: '',
        },
      });
      void get().loadMoreSymbols();
      if (complete.keptTrades > 0) void get().loadMoreTrades();
      if (complete.figures.closedTrades > 0) void get().loadAnalytics();
    },

    cancel: () => {
      const { run } = get();
      if (run?.phase !== 'running') return;
      set({ run: { ...run, cancelRequested: true } });
      ask(run.runId, false);
    },

    discard: (reason) => {
      const { run } = get();
      const error = reason && run ? { code: BACKTEST_ERROR_CODES.databaseChanged, message: reason } : null;
      symbolQueryEpoch += 1;
      tradeQueryEpoch += 1;
      set({ run: null, error });
      useUiStore.getState().setBacktestChartOverlay(null);
      if (!run) return;
      stopListening();
      if (!run.savedRun) ask(run.runId, true);
    },

    loadMoreSymbols: async () => {
      const { run } = get();
      if (!run?.complete || run.symbolsLoading || (run.symbols.length > 0 && run.symbols.length >= run.symbolTotal)) return;
      const { runId, symbolFilter, symbolSortBy, symbolDirection, savedRun, databasePath } = run;
      const offset = run.symbols.length;
      const epoch = symbolQueryEpoch;
      change(runId, () => ({ symbolsLoading: true, symbolsError: '' }));
      try {
        const page = savedRun
          ? await pageSavedBacktestSymbols({
            expectedDatabasePath: databasePath ?? '',
            savedRunId: savedRun.id,
            filter: symbolFilter,
            sortBy: symbolSortBy,
            direction: symbolDirection,
            offset,
            limit: SYMBOL_PAGE_SIZE,
          })
          : await pageBacktestSymbols({
            runId,
            filter: symbolFilter,
            sortBy: symbolSortBy,
            direction: symbolDirection,
            offset,
            limit: SYMBOL_PAGE_SIZE,
          });
        if (epoch !== symbolQueryEpoch) return;
        change(runId, ({ symbols }) => (symbols.length !== offset ? {} : {
          symbols: [...symbols, ...page.symbols],
          symbolTotal: page.total,
          symbolsLoading: false,
        }));
      } catch (error) {
        if (epoch !== symbolQueryEpoch) return;
        change(runId, () => ({ symbolsLoading: false, symbolsError: toBacktestError(error).message }));
      }
    },

    setSymbolQuery: async (patch) => {
      const { run } = get();
      if (!run?.complete) return;
      const { runId } = run;
      symbolQueryEpoch += 1;
      change(runId, (current) => ({
        symbolFilter: patch.filter ?? current.symbolFilter,
        symbolSortBy: patch.sortBy ?? current.symbolSortBy,
        symbolDirection: patch.direction ?? current.symbolDirection,
        symbols: [],
        symbolTotal: 0,
        symbolsLoading: false,
        symbolsError: '',
      }));
      await get().loadMoreSymbols();
    },

    loadMoreTrades: async () => {
      const { run } = get();
      if (!run?.complete || run.tradesLoading || (run.trades.length > 0 && run.trades.length >= run.tradeTotal)) return;
      const { runId, tradeFilter, tradeSortBy, tradeDirection, savedRun, databasePath } = run;
      const offset = run.trades.length;
      const epoch = tradeQueryEpoch;
      change(runId, () => ({ tradesLoading: true, tradesError: '' }));
      try {
        const page = savedRun
          ? await pageSavedBacktestTrades({
            expectedDatabasePath: databasePath ?? '',
            savedRunId: savedRun.id,
            filter: tradeFilter,
            sortBy: tradeSortBy,
            direction: tradeDirection,
            offset,
            limit: TRADE_PAGE_SIZE,
          })
          : await pageBacktestTrades({
            runId,
            filter: tradeFilter,
            sortBy: tradeSortBy,
            direction: tradeDirection,
            offset,
            limit: TRADE_PAGE_SIZE,
          });
        if (epoch !== tradeQueryEpoch) return;
        change(runId, ({ trades }) => (trades.length !== offset ? {} : { trades: [...trades, ...page.trades], tradeTotal: page.total, tradesLoading: false }));
      } catch (error) {
        if (epoch !== tradeQueryEpoch) return;
        change(runId, () => ({ tradesLoading: false, tradesError: toBacktestError(error).message }));
      }
    },

    setTradeQuery: async (patch) => {
      const { run } = get();
      if (!run?.complete) return;
      const { runId } = run;
      tradeQueryEpoch += 1;
      change(runId, (current) => ({
        tradeFilter: patch.filter ?? current.tradeFilter,
        tradeSortBy: patch.sortBy ?? current.tradeSortBy,
        tradeDirection: patch.direction ?? current.tradeDirection,
        trades: [],
        tradeTotal: 0,
        selectedTradeKey: null,
        tradesLoading: false,
        tradesError: '',
      }));
      await get().loadMoreTrades();
    },

    selectTrade: (key) => {
      const { run } = get();
      if (!run) return;
      change(run.runId, () => ({ selectedTradeKey: key }));
    },

    loadAnalytics: async () => {
      const { run } = get();
      if (!run?.complete || run.analyticsLoading) return;
      const { runId, savedRun, databasePath } = run;
      change(runId, () => ({ analyticsLoading: true, analyticsError: '' }));
      try {
        const analytics = savedRun
          ? await getSavedBacktestAnalytics({
            expectedDatabasePath: databasePath ?? '',
            savedRunId: savedRun.id,
          })
          : await getBacktestAnalytics({ runId });
        if (!isCurrent(runId)) return;
        change(runId, () => ({ analytics, analyticsLoading: false }));
      } catch (error) {
        if (!isCurrent(runId)) return;
        change(runId, () => ({ analyticsLoading: false, analyticsError: toBacktestError(error).message }));
      }
    },
  };
});

/** Lets go of a run as soon as another database is active. The function it gives stops that. */
export function discardOnDatabaseChange(charts: ScanDatabaseStore): () => void {
  return charts.subscribe(({ snapshot }) => {
    const { run, discard } = useBacktestRun.getState();
    if (run && run.databasePath !== (snapshot?.activeDatabasePath ?? null)) discard(DATABASE_CHANGED_MESSAGE);
  });
}

/** Every kept trade of one symbol of a live or saved run, page after page. */
export async function readTradesOf(
  runId: string,
  target: BacktestTarget,
  savedContext?: { expectedDatabasePath: string },
): Promise<BacktestTradeRow[]> {
  const trades: BacktestTradeRow[] = [];
  let page: BacktestTradePage;
  do {
    page = savedContext
      ? await pageSavedBacktestTrades({
        expectedDatabasePath: savedContext.expectedDatabasePath,
        savedRunId: runId,
        target,
        offset: trades.length,
        limit: 1_000,
      })
      : await pageBacktestTrades({ runId, target, offset: trades.length, limit: 1_000 });
    trades.push(...page.trades);
  } while (page.trades.length > 0 && trades.length < page.total);
  return trades;
}
