import { describe, expect, it, vi } from 'vitest';
vi.mock('@/features/watchlists/watchlistService', () => ({
  fetchWatchlists: vi.fn(async () => []),
}));
import {
  createInstrumentDataCache,
  MAX_INSTRUMENT_DATA_CACHE_ENTRIES,
} from '@/features/charts/chartInstrumentHydrationService';
import { createBlankChartTab, shouldHydrateChartTab } from '@/features/charts/chartTabWorkspaceService';
import { createChartTabSessionController } from '@/features/charts/chartTabSessionController';
import {
  createChartRuntimeController,
  getVisibleHydratableChartTabIds,
} from '@/features/workspace/chartRuntimeController';
import type { AppSnapshot, DesktopApi, EodDataResult } from '@/platform';
import type { ChartStoreState, ChartTabState } from '@/store/chartStoreTypes';

function makeResult(symbol: string, exchange = 'NSE'): EodDataResult {
  return {
    requestedSymbol: symbol,
    requestedExchange: exchange,
    instrument: {
      symbol,
      exchange,
      name: symbol,
      series: 'EQ',
      isin: null,
    },
    adjusted: false,
    includeDividendAdjustments: false,
    includeRightsAdjustments: false,
    bars: [
      {
        date: '2026-12-01',
        open: 100,
        high: 105,
        low: 99,
        close: 104,
        volume: 1000,
      },
    ],
    events: [],
  };
}

function makeLoadedTab(id: string, symbol: string): ChartTabState {
  const base = createBlankChartTab(1);
  const bar = {
    timestamp: 1764547200,
    date: '2026-12-01',
    open: 100,
    high: 105,
    low: 99,
    close: 104,
    volume: 1000,
  };
  return {
    ...base,
    id,
    title: `NSE:${symbol}`,
    instrument: { symbol, exchange: 'NSE' },
    requestedInstrument: { symbol, exchange: 'NSE' },
    rawBars: [bar],
    displayBars: [bar],
    loadedAdjusted: false,
    loadedDividendAdjusted: false,
    loadedRightsAdjusted: false,
  };
}

function makeSnapshot(dbPath: string): AppSnapshot {
  return {
    activeDatabasePath: dbPath,
    knownDatabases: [],
    dbStats: null,
    watchlists: [],
    theme: 'dark',
  };
}

describe('Bound D1 (AUD-D-01): instrument data cache LRU bound', () => {
  it('evicts the least recently used entry when exceeding capacity and refreshes recency on read', () => {
    expect(MAX_INSTRUMENT_DATA_CACHE_ENTRIES).toBe(48);
    const cache = createInstrumentDataCache(2);
    const db = 'E:\\db\\test';

    cache.write(db, { symbol: 'A', exchange: 'NSE' }, makeResult('A'));
    cache.write(db, { symbol: 'B', exchange: 'NSE' }, makeResult('B'));
    // Touch A so B becomes the least recently used entry.
    expect(cache.read(db, { symbol: 'A', exchange: 'NSE' }, false, false, false)?.instrument?.symbol).toBe('A');

    cache.write(db, { symbol: 'C', exchange: 'NSE' }, makeResult('C'));
    expect(cache.read(db, { symbol: 'A', exchange: 'NSE' }, false, false, false)?.instrument?.symbol).toBe('A');
    expect(cache.read(db, { symbol: 'B', exchange: 'NSE' }, false, false, false)).toBeNull();
    expect(cache.read(db, { symbol: 'C', exchange: 'NSE' }, false, false, false)?.instrument?.symbol).toBe('C');
  });

  it('bounds total entries even when writing alias and canonical keys together', () => {
    const cache = createInstrumentDataCache(2);
    const db = 'E:\\db\\test';

    cache.write(db, { symbol: 'OLD_SYM', exchange: 'NSE' }, makeResult('NEW_SYM'));
    expect(cache.read(db, { symbol: 'OLD_SYM', exchange: 'NSE' }, false, false, false)?.instrument?.symbol).toBe('NEW_SYM');
    expect(cache.read(db, { symbol: 'NEW_SYM', exchange: 'NSE' }, false, false, false)?.instrument?.symbol).toBe('NEW_SYM');

    cache.write(db, { symbol: 'THIRD', exchange: 'NSE' }, makeResult('THIRD'));
    // Oldest key (OLD_SYM) is evicted; NEW_SYM and THIRD stay within capacity 2.
    expect(cache.read(db, { symbol: 'OLD_SYM', exchange: 'NSE' }, false, false, false)).toBeNull();
    expect(cache.read(db, { symbol: 'NEW_SYM', exchange: 'NSE' }, false, false, false)?.instrument?.symbol).toBe('NEW_SYM');
    expect(cache.read(db, { symbol: 'THIRD', exchange: 'NSE' }, false, false, false)?.instrument?.symbol).toBe('THIRD');
  });
});

describe('Bound D1 (AUD-E-08): visible-tab-only reload on same-database change', () => {
  it('selects only visible tabs in single, auto-tile, and maximized modes', () => {
    const tabs = ['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7'].map((sym, i) => makeLoadedTab(`tab-${i + 1}`, sym));

    const singleState = {
      chartTabs: tabs,
      activeChartTabId: 'tab-2',
      workspaceLayoutMode: 'single',
      maximizedChartTabId: null,
    } as unknown as ChartStoreState;
    expect(getVisibleHydratableChartTabIds(singleState)).toEqual(['tab-2']);

    // UX-26: charts are on screen together when they stand in one tab. The seventh chart has a tab of its own.
    const tileState = {
      ...singleState,
      workspaceLayoutMode: 'tile',
      chartGroups: [{
        id: 'tab-1', grid: 'auto', activeChartId: 'tab-2',
        chartIds: ['tab-1', 'tab-2', 'tab-3', 'tab-4', 'tab-5', 'tab-6'],
      }],
    } as unknown as ChartStoreState;
    expect(getVisibleHydratableChartTabIds(tileState)).toEqual([
      'tab-1',
      'tab-2',
      'tab-3',
      'tab-4',
      'tab-5',
      'tab-6',
    ]);

    const maximizedState = {
      ...tileState,
      maximizedChartTabId: 'tab-4',
    } as unknown as ChartStoreState;
    expect(getVisibleHydratableChartTabIds(maximizedState)).toEqual(['tab-4']);
  });

  it('reloads only visible tabs on same-DB onDatabaseChanged and marks hidden tabs stale for lazy reload', async () => {
    let dbChangedHandler: ((snapshot: AppSnapshot) => void) | null = null;
    const dbPath = 'E:\\db\\prod';
    const tabs = [
      makeLoadedTab('tab-1', 'NIFTY'),
      makeLoadedTab('tab-2', 'TCS'),
      makeLoadedTab('tab-3', 'INFY'),
    ];
    let state = {
      snapshot: makeSnapshot(dbPath),
      chartTabs: tabs,
      activeChartTabId: 'tab-1',
      workspaceLayoutMode: 'single',
      maximizedChartTabId: null,
      adjustedMode: false,
      includeDividendAdjustments: false,
      includeRightsAdjustments: false,
      symbolBrowserQuery: '',
      symbolExchangeFilter: 'NSE',
      symbolBrowserItems: [],
      selectedWatchlistId: null,
    } as unknown as ChartStoreState;

    const setState = (update: Partial<ChartStoreState> | ((s: ChartStoreState) => Partial<ChartStoreState>)) => {
      const patch = typeof update === 'function' ? update(state) : update;
      state = { ...state, ...patch };
    };
    const hydrateChartTabData = vi.fn(async () => {});
    const clearInstrumentDataCache = vi.fn();

    const api = {
      getAppSnapshot: vi.fn(async () => makeSnapshot(dbPath)),
      getDbStats: vi.fn(async () => null),
      listWatchlists: vi.fn(async () => []),
      onDatabaseChanged: vi.fn((cb: (snapshot: AppSnapshot) => void) => {
        dbChangedHandler = cb;
        return () => {};
      }),
      onLiveFeedStatus: () => () => {},
      onImportProgress: vi.fn(() => () => {}),
      onDownloadProgress: vi.fn(() => () => {}),
    } as unknown as DesktopApi;

    const runtime = createChartRuntimeController({
      getApi: () => api,
      getShellApi: () => null,
      getState: () => state,
      subscribe: () => () => {},
      setState,
      applySnapshot: vi.fn(async () => {}),
      clearInstrumentDataCache,
      shouldSuppressDatabaseChangedEvent: () => false,
      getActiveSelectedDrawingId: () => null,
      hydrateChartTabData,
    });

    await runtime.init();
    expect(dbChangedHandler).not.toBeNull();
    hydrateChartTabData.mockClear();

    // Trigger same-DB update (e.g., Bhavcopy download or corporate action approval)
    dbChangedHandler!(makeSnapshot(dbPath));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(clearInstrumentDataCache).toHaveBeenCalledTimes(1);
    expect(hydrateChartTabData).toHaveBeenCalledTimes(1);
    expect(hydrateChartTabData).toHaveBeenCalledWith('tab-1');

    // Hidden tabs keep their bars/viewport intact but are marked stale so switching rehydrates them.
    const hiddenTab2 = state.chartTabs.find((t) => t.id === 'tab-2')!;
    expect(hiddenTab2.rawBars).toHaveLength(1);
    expect(hiddenTab2.loadedAdjusted).toBeNull();
    expect(shouldHydrateChartTab(hiddenTab2, false, false, false)).toBe(true);

    // Activating the hidden tab triggers hydration now.
    const tabSession = createChartTabSessionController({
      getState: () => state,
      setState,
      resetChartInteractionUi: () => {},
      hydrateChartTabData,
    });
    tabSession.activateChartTab('tab-2');
    expect(hydrateChartTabData).toHaveBeenCalledWith('tab-2');
  });

  it('rehydrates stale tiles when un-maximizing a chart in tile mode', async () => {
    const tabs = [
      makeLoadedTab('tab-1', 'NIFTY'),
      { ...makeLoadedTab('tab-2', 'TCS'), loadedAdjusted: null, loadedDividendAdjusted: null, loadedRightsAdjusted: null },
    ];
    let state = {
      snapshot: makeSnapshot('E:\\db\\prod'),
      chartTabs: tabs,
      // UX-26: the two charts stand in one tab.
      chartGroups: [{ id: 'tab-1', grid: 'auto', activeChartId: 'tab-1', chartIds: ['tab-1', 'tab-2'] }],
      activeChartTabId: 'tab-1',
      workspaceLayoutMode: 'tile',
      maximizedChartTabId: 'tab-1',
      adjustedMode: false,
      includeDividendAdjustments: false,
      includeRightsAdjustments: false,
    } as unknown as ChartStoreState;

    const setState = (update: Partial<ChartStoreState> | ((s: ChartStoreState) => Partial<ChartStoreState>)) => {
      const patch = typeof update === 'function' ? update(state) : update;
      state = { ...state, ...patch };
    };
    const hydrateChartTabData = vi.fn(async () => {});
    const tabSession = createChartTabSessionController({
      getState: () => state,
      setState,
      resetChartInteractionUi: () => {},
      hydrateChartTabData,
    });

    tabSession.toggleChartMaximize('tab-1');
    await Promise.resolve();
    await Promise.resolve();
    expect(state.maximizedChartTabId).toBeNull();
    expect(hydrateChartTabData).toHaveBeenCalledWith('tab-2');
  });
});

describe('closing chart tabs loads the chart that is revealed', () => {
  const unloaded = (id: string, symbol: string): ChartTabState => ({
    ...makeLoadedTab(id, symbol),
    rawBars: [],
    displayBars: [],
    loadedAdjusted: null,
    loadedDividendAdjusted: null,
    loadedRightsAdjusted: null,
  });

  function setup(
    chartTabs: ChartTabState[],
    activeChartTabId: string,
    workspaceLayoutMode = 'single',
    chartGroups: ChartStoreState['chartGroups'] = [],
  ) {
    let state = {
      snapshot: makeSnapshot('E:\\db\\prod'),
      chartTabs,
      chartGroups,
      activeChartTabId,
      workspaceLayoutMode,
      maximizedChartTabId: null,
      adjustedMode: false,
      includeDividendAdjustments: false,
      includeRightsAdjustments: false,
    } as unknown as ChartStoreState;
    const hydrateChartTabData = vi.fn(async (_tabId: string) => {});
    const session = createChartTabSessionController({
      getState: () => state,
      setState: (update) => {
        state = { ...state, ...(typeof update === 'function' ? update(state) : update) };
      },
      resetChartInteractionUi: () => {},
      hydrateChartTabData,
    });
    const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
    const hydrated = () => hydrateChartTabData.mock.calls.map(([tabId]) => tabId);
    return { session, flush, hydrated, getState: () => state };
  }

  it('loads the unloaded tab that becomes active after closing the active tab', async () => {
    const h = setup([unloaded('tab-1', 'BOSCHLTD'), makeLoadedTab('tab-2', 'TCS')], 'tab-2');
    h.session.closeChartTab('tab-2');
    await h.flush();
    expect(h.getState().activeChartTabId).toBe('tab-1');
    expect(h.hydrated()).toEqual(['tab-1']);
  });

  it('does not reload a loaded tab, or the chart already on screen when another tab closes', async () => {
    const loaded = setup([makeLoadedTab('tab-1', 'INFY'), makeLoadedTab('tab-2', 'TCS')], 'tab-2');
    loaded.session.closeChartTab('tab-2');
    await loaded.flush();
    expect(loaded.hydrated()).toEqual([]);

    const stillLoading = setup([unloaded('tab-1', 'INFY'), makeLoadedTab('tab-2', 'TCS')], 'tab-1');
    stillLoading.session.closeChartTab('tab-2');
    await stillLoading.flush();
    expect(stillLoading.hydrated()).toEqual([]);
  });

  it('loads the kept tab after Close others and Close to the right', async () => {
    const others = setup([unloaded('tab-1', 'INFY'), makeLoadedTab('tab-2', 'TCS')], 'tab-2');
    others.session.closeOtherChartTabs('tab-1');
    await others.flush();
    expect(others.hydrated()).toEqual(['tab-1']);

    const right = setup([unloaded('tab-1', 'INFY'), makeLoadedTab('tab-2', 'TCS')], 'tab-2');
    right.session.closeChartTabsToRight('tab-1');
    await right.flush();
    expect(right.hydrated()).toEqual(['tab-1']);
  });

  it('loads nothing when one chart of a tab closes, and the tab shown next when the whole tab closes', async () => {
    // UX-26: every chart of a tab is on screen, so a closed chart brings no other chart into the grid.
    const tabs = [1, 2, 3, 4, 5, 6].map((n) => makeLoadedTab(`tab-${n}`, `S${n}`));
    const groups = (first: string): ChartStoreState['chartGroups'] => [
      { id: 'own', grid: 'single', activeChartId: first, chartIds: [first] },
      { id: 'six', grid: 'auto', activeChartId: 'tab-1', chartIds: tabs.map((tab) => tab.id) },
    ];
    const one = setup([unloaded('tab-7', 'S7'), ...tabs], 'tab-1', 'tile', groups('tab-7'));
    one.session.closeChart('tab-3');
    await one.flush();
    expect(one.getState().chartTabs.map((tab) => tab.id)).toEqual(['tab-7', 'tab-1', 'tab-2', 'tab-4', 'tab-5', 'tab-6']);
    expect(one.hydrated()).toEqual([]);

    const whole = setup([unloaded('tab-7', 'S7'), ...tabs], 'tab-1', 'tile', groups('tab-7'));
    whole.session.closeChartTab('tab-3');
    await whole.flush();
    expect(whole.getState().chartTabs.map((tab) => tab.id)).toEqual(['tab-7']);
    expect(whole.hydrated()).toEqual(['tab-7']);
  });
});

describe('IEOD-01 I6: reloading charts after daily prices changed without a database event', () => {
  it('clears the cache, reloads the visible tab and marks hidden tabs to reload, as a database event does', async () => {
    const dbPath = 'E:\\db\\prod';
    let state = {
      snapshot: makeSnapshot(dbPath),
      chartTabs: [makeLoadedTab('tab-1', 'AAA'), makeLoadedTab('tab-2', 'BBB')],
      activeChartTabId: 'tab-1',
      workspaceLayoutMode: 'single',
      maximizedChartTabId: null,
      symbolBrowserQuery: '',
      symbolExchangeFilter: '',
      symbolBrowserItems: [],
      selectedWatchlistId: null,
    } as unknown as ChartStoreState;
    const setState = (update: Partial<ChartStoreState> | ((s: ChartStoreState) => Partial<ChartStoreState>)) => {
      const patch = typeof update === 'function' ? update(state) : update;
      state = { ...state, ...patch };
    };
    const hydrateChartTabData = vi.fn(async () => {});
    const clearInstrumentDataCache = vi.fn();
    const api = {
      getAppSnapshot: vi.fn(async () => makeSnapshot(dbPath)),
      getDbStats: vi.fn(async () => null),
      listWatchlists: vi.fn(async () => []),
    } as unknown as DesktopApi;
    const runtime = createChartRuntimeController({
      getApi: () => api,
      getShellApi: () => null,
      getState: () => state,
      subscribe: () => () => {},
      setState,
      applySnapshot: vi.fn(async () => {}),
      clearInstrumentDataCache,
      shouldSuppressDatabaseChangedEvent: () => false,
      getActiveSelectedDrawingId: () => null,
      hydrateChartTabData,
    });

    runtime.reloadChartData();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(clearInstrumentDataCache).toHaveBeenCalledTimes(1);
    expect(hydrateChartTabData).toHaveBeenCalledTimes(1);
    expect(hydrateChartTabData).toHaveBeenCalledWith('tab-1');
    const hidden = state.chartTabs.find((tab) => tab.id === 'tab-2')!;
    expect(hidden.rawBars).toHaveLength(1);
    expect(hidden.loadedAdjusted).toBeNull();
  });
});
