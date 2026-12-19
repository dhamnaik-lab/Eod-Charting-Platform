// A daily chart of a symbol whose daily bars are built from intraday data,
// after an intraday import. This test runs the real chart store on the real
// desktop bridge, with only the backend's answers faked: the bridge keeps
// daily answers, and the chart must not be given one from before the import.

import { afterEach, describe, expect, it, vi } from 'vitest';

const backend = vi.hoisted(() => ({ invoke: vi.fn(), listen: vi.fn(async () => () => {}) }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: backend.invoke }));
vi.mock('@tauri-apps/api/event', () => ({ listen: backend.listen }));
vi.mock('@/features/watchlists/watchlistService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/watchlists/watchlistService')>()),
  fetchWatchlists: vi.fn(async () => []),
}));

const DATABASE = 'E:\\db\\intraday-test';
const BTC = { symbol: 'BTCUSD', exchange: 'CRYPTO' };

const settle = async () => {
  for (let round = 0; round < 5; round += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    for (let turn = 0; turn < 40; turn += 1) await Promise.resolve();
  }
};

describe('a daily chart built from intraday data, on the real bridge', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetAllMocks();
    vi.resetModules();
  });

  it('shows the newly imported days after an intraday import', async () => {
    // What the backend holds: the built daily bars of the symbol, one a day.
    const stored = { dates: ['2026-10-01'], dailyReads: 0 };
    const snapshot = { activeDatabasePath: DATABASE, knownDatabases: [], dbStats: null, watchlists: [], theme: 'dark' };
    backend.invoke.mockImplementation(async (command: string, payload?: { input?: Record<string, unknown> }) => {
      switch (command) {
        case 'get_app_snapshot':
          return snapshot;
        case 'get_db_stats':
          return null;
        case 'list_symbols':
          return [];
        case 'import_intraday_csv':
          return { version: 1, status: 'imported', message: null, report: null };
        case 'get_eod_data_binary': {
          stored.dailyReads += 1;
          const input = payload?.input ?? {};
          return {
            requestedSymbol: 'BTCUSD', requestedExchange: 'CRYPTO',
            adjusted: input.adjusted === true,
            includeDividendAdjustments: input.includeDividendAdjustments === true,
            includeRightsAdjustments: input.includeRightsAdjustments === true,
            instrument: { ...BTC, name: null, series: null, isin: null },
            bars: stored.dates.map((date) => ({ date, open: 1, high: 1, low: 1, close: 1, volume: 1 })),
            events: [],
          };
        }
        default:
          throw new Error(`not faked: ${command}`);
      }
    });

    const { getDesktopApi } = await import('@/platform');
    const { useChartStore } = await import('@/store/chartStore');
    const { createBlankChartTab } = await import('@/features/charts/chartTabWorkspaceService');
    const { notifyIntradayImported } = await import('@/features/intraday/intradayImportEvents');
    // The stores were built as in every renderer test, with no window. The bridge looks for one when it is asked.
    const memory = new Map<string, string>();
    vi.stubGlobal('window', {
      // Some reads reach the backend through Tauri's own `invoke`, which calls this one.
      __TAURI_INTERNALS__: { invoke: (command: string, payload?: unknown) => backend.invoke(command, payload) },
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      addEventListener: () => {},
      removeEventListener: () => {},
      localStorage: {
        getItem: (key: string) => memory.get(key) ?? null,
        setItem: (key: string, value: string) => void memory.set(key, value),
        removeItem: (key: string) => void memory.delete(key),
      },
    });
    const api = getDesktopApi()!;

    useChartStore.setState({ snapshot, chartTabs: [], symbolBrowserLoadedDatabasePath: null });
    await settle();
    useChartStore.setState({
      chartTabs: [{ ...createBlankChartTab(1), id: 'tab-1', timeframe: 'D' }],
      activeChartTabId: 'tab-1',
      workspaceLayoutMode: 'single',
      maximizedChartTabId: null,
    });
    await useChartStore.getState().loadInstrument(BTC);
    await settle();
    const shownDates = () => useChartStore.getState().chartTabs[0].rawBars.map((bar) => bar.date);
    expect(shownDates()).toEqual(['2026-10-01']);

    // The import stores the rest of the month and builds its daily bars; the form then says so.
    const readsBefore = stored.dailyReads;
    stored.dates.push('2026-10-02', '2026-10-26');
    await api.importIntradayCsv({
      version: 1, kind: 'ticks', filePath: 'month.csv', exchange: 'CRYPTO', fileUtcOffsetMinutes: 0, sizeDecimals: 0,
    });
    notifyIntradayImported();
    await settle();

    // The daily bars were asked of the backend again, not taken from the answer kept before the import.
    expect(stored.dailyReads).toBeGreaterThan(readsBefore);
    expect(shownDates()).toEqual(['2026-10-01', '2026-10-02', '2026-10-26']);
    expect(useChartStore.getState().chartTabs[0].displayBars).toHaveLength(3);
  });
});
