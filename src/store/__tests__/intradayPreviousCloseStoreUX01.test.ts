// The change of the day on an intraday chart (UX-01), with the real chart store
// on the real desktop bridge. Only the backend's answers are faked.

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IntradayHistoryResult } from '@/platform';

const backend = vi.hoisted(() => ({ invoke: vi.fn(), listen: vi.fn(async () => () => {}) }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: backend.invoke }));
vi.mock('@tauri-apps/api/event', () => ({ listen: backend.listen }));
vi.mock('@/features/watchlists/watchlistService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/watchlists/watchlistService')>()),
  fetchWatchlists: vi.fn(async () => []),
}));

const DATABASE = 'E:\\db\\previous-close-test';
const STOCK = { symbol: 'TEST', exchange: 'NSE' };

const settle = async () => {
  for (let round = 0; round < 5; round += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    for (let turn = 0; turn < 40; turn += 1) await Promise.resolve();
  }
};

function dailyRow(date: string, close: number, prevClose: number | null) {
  return { date, open: close, high: close, low: close, close, prevClose, volume: 1 };
}

// A 1:2 split on 23 December.
const ADJUSTED = [dailyRow('2026-12-22', 100, null), dailyRow('2026-12-23', 102, 100), dailyRow('2026-12-24', 104, 102)];
const UNADJUSTED = [dailyRow('2026-12-22', 200, null), dailyRow('2026-12-23', 102, 200), dailyRow('2026-12-24', 104, 102)];

describe('the change of the day on an intraday chart, in the chart store', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetAllMocks();
    vi.resetModules();
  });

  it('follows the daily chart by itself, also when Adj is switched off', async () => {
    const reads = { adjusted: 0, unadjusted: 0 };
    const snapshot = { activeDatabasePath: DATABASE, knownDatabases: [], dbStats: null, watchlists: [], theme: 'dark' };
    backend.invoke.mockImplementation(async (command: string, payload?: { input?: Record<string, unknown> }) => {
      const input = payload?.input ?? {};
      switch (command) {
        case 'get_app_snapshot':
          return snapshot;
        case 'get_db_stats':
          return null;
        case 'list_symbols':
          return [];
        case 'get_eod_data_binary': {
          const adjusted = input.adjusted === true;
          reads[adjusted ? 'adjusted' : 'unadjusted'] += 1;
          return {
            requestedSymbol: 'TEST', requestedExchange: 'NSE', adjusted,
            includeDividendAdjustments: input.includeDividendAdjustments === true,
            includeRightsAdjustments: input.includeRightsAdjustments === true,
            instrument: { ...STOCK, name: null, series: null, isin: null },
            bars: adjusted ? ADJUSTED : UNADJUSTED,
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
    const memory = new Map<string, string>();
    vi.stubGlobal('window', {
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

    // The backend sends intraday bars in a binary form, so the bridge's own answer is given here.
    getDesktopApi()!.getIntradayHistory = async () => ({
      version: 1,
      bars: [['2026-12-22', 200], ['2026-12-23', 102], ['2026-12-24', 104]].map(([date, close]) => {
        const startUs = Date.parse(`${date}T06:00:00Z`) * 1_000;
        return {
          startUs, endUs: startUs + 300_000_000, open: close, high: close, low: close, close,
          volume: 1, openInterest: 0, tradeCount: 1, flags: 0,
        };
      }),
      finestTimeFrame: '1t',
      historyPage: { version: 1, nextBefore: null, stoppedBy: 'end' },
    } as unknown as IntradayHistoryResult);

    useChartStore.setState({ snapshot, chartTabs: [], symbolBrowserLoadedDatabasePath: null });
    await settle();
    useChartStore.setState({
      chartTabs: [{ ...createBlankChartTab(1), id: 'tab-1', timeframe: '5m' }],
      activeChartTabId: 'tab-1',
      workspaceLayoutMode: 'single',
      maximizedChartTabId: null,
    });
    await useChartStore.getState().loadInstrument(STOCK);
    await settle();
    const previousCloses = () => useChartStore.getState().chartTabs[0].displayBars.map((bar) => bar.prevClose);

    // On the ex-date the previous close is the adjusted one, as on the daily chart.
    expect(previousCloses()).toEqual([undefined, 100, 102]);
    expect(reads.unadjusted).toBe(1);

    // Nothing is read again while the chart only changes its view.
    useChartStore.setState((state) => ({
      chartTabs: state.chartTabs.map((tab) => ({ ...tab, viewport: { startIndex: 0, endIndex: 2 } })),
    }));
    await settle();
    expect(reads.unadjusted).toBe(1);

    useChartStore.getState().setAdjustedMode(false);
    await settle();
    expect(useChartStore.getState().chartTabs[0].loadedAdjusted).toBe(false);
    expect(previousCloses()).toEqual([undefined, 200, 102]);
  });
});
