// After an intraday import the chart store has the open charts and the side
// panel's symbol list read again. These tests run the real store against a
// desktop API that answers from memory.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppSnapshot, InstrumentSummary } from '@/platform';

const desktop = vi.hoisted(() => ({ api: null as unknown }));

vi.mock('@/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/platform')>()),
  getDesktopApi: () => desktop.api,
}));
vi.mock('@/features/watchlists/watchlistService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/watchlists/watchlistService')>()),
  fetchWatchlists: vi.fn(async () => []),
}));

import { intradayChartKey } from '@/features/charts/chartIntradayBarsService';
import { createBlankChartTab } from '@/features/charts/chartTabWorkspaceService';
import { notifyIntradayImported } from '@/features/intraday/intradayImportEvents';
import { useChartStore } from '@/store/chartStore';
import type { ChartTabState } from '@/store/chartStoreTypes';
import type { EodDataInput, EodDataResult, IntradayHistoryResult } from '@/platform';

const DATABASE = 'E:\\db\\intraday-test';

function snapshot(): AppSnapshot {
  return { activeDatabasePath: DATABASE, knownDatabases: [], dbStats: null, watchlists: [], theme: 'dark' };
}

function symbol(name: string, exchange: string, lastDate: string): InstrumentSummary {
  return {
    symbol: name,
    exchange,
    name: null,
    series: null,
    isin: null,
    isActive: true,
    lifecycleStatus: 'CURRENT',
    lastPriceDate: lastDate,
    exchangeLatestPriceDate: lastDate,
  } as unknown as InstrumentSummary;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const settle = async () => {
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
};

describe('the chart store after an intraday import', () => {
  const calls: string[] = [];
  const initial = useChartStore.getState();

  beforeEach(() => {
    calls.length = 0;
  });

  afterEach(() => {
    desktop.api = null;
    useChartStore.setState(initial);
  });

  function useApi(methods: Record<string, (...args: never[]) => unknown>) {
    desktop.api = new Proxy(methods, {
      get(target, name: string) {
        if (name in target) {
          return (...args: never[]) => {
            calls.push(name);
            return target[name](...args);
          };
        }
        return () => {
          calls.push(`?${name}`);
          return Promise.reject(new Error(`not faked: ${name}`));
        };
      },
    });
  }

  it('reads the symbol list again, and the snapshot refresh that ends later keeps the new list', async () => {
    const stats = deferred<null>();
    const listed = [symbol('BTCUSD', 'CRYPTO', '2026-10-26'), symbol('ETHUSD', 'CRYPTO', '2026-10-26')];
    const list = deferred<InstrumentSummary[]>();
    const listSymbols = vi.fn(() => list.promise);
    useApi({
      getAppSnapshot: async () => snapshot(),
      getDbStats: () => stats.promise,
      listSymbols,
      getIntradaySettings: () => Promise.reject(new Error('no settings in this test')),
      listMarketHolidays: async () => [],
      listOfficialExchangeHolidays: async () => [],
    });
    useChartStore.setState({
      snapshot: snapshot(),
      chartTabs: [],
      symbolBrowserItems: [symbol('BTCUSD', 'CRYPTO', '2026-10-01')],
      symbolBrowserLoadedDatabasePath: DATABASE,
      symbolBrowserQuery: '',
    });

    notifyIntradayImported();
    await settle();

    expect(listSymbols).toHaveBeenCalledTimes(1);
    expect(listSymbols.mock.calls[0]).toEqual([expect.objectContaining({ includeIntradayOnly: true, query: '' })]);

    // The snapshot refresh has started and waits for the statistics. The list arrives first.
    list.resolve(listed);
    await settle();
    expect(useChartStore.getState().symbolBrowserItems).toEqual(listed);

    // The statistics arrive after the list. The refresh they belong to started with the old list.
    stats.resolve(null);
    await settle();
    expect(useChartStore.getState().symbolBrowserItems).toEqual(listed);
    expect(useChartStore.getState().isSymbolBrowserLoading).toBe(false);
    expect(calls.filter((name) => name.startsWith('?'))).toEqual([]);
  });

  it('has an open intraday chart read its bars again and show the newly imported days', async () => {
    const BTC = { symbol: 'BTCUSD', exchange: 'CRYPTO' };
    const minute = (at: number, close: number) => ({
      startUs: at * 1_000, endUs: at * 1_000 + 60_000_000, open: close, high: close, low: close, close,
      volume: 1, openInterest: 0, tradeCount: 1, flags: 1,
    });
    const october1 = Date.UTC(2026, 9, 1, 0, 0);
    const october26 = Date.UTC(2026, 9, 26, 23, 59);
    // What is stored: one day before the import, the whole month after it.
    let stored = [minute(october1, 83_576)];
    let dailyReads = 0;
    const getIntradayHistory = vi.fn(async () => ({
      version: 1,
      bars: stored,
      finestTimeFrame: '1t',
      historyPage: { version: 1, nextBefore: null, stoppedBy: 'end' },
    }) as unknown as IntradayHistoryResult);
    useApi({
      getAppSnapshot: async () => snapshot(),
      getDbStats: async () => null,
      listSymbols: async () => [],
      getIntradaySettings: () => Promise.reject(new Error('no settings in this test')),
      listMarketHolidays: async () => [],
      listOfficialExchangeHolidays: async () => [],
      getIntradayHistory,
      // The symbol's daily bars, built from the import: one bar a day.
      getEodData: async (input: EodDataInput) => {
        dailyReads += 1;
        return {
          requestedSymbol: input.symbol,
          requestedExchange: input.exchange,
          instrument: { ...BTC, name: null, series: null, isin: null },
          adjusted: input.adjusted,
          includeDividendAdjustments: input.includeDividendAdjustments,
          includeRightsAdjustments: input.includeRightsAdjustments,
          bars: stored.map((bar) => ({
            date: new Date(bar.startUs / 1_000).toISOString().slice(0, 10),
            open: bar.open, high: bar.high, low: bar.low, close: bar.close, volume: bar.volume,
          })),
          events: [],
        } as unknown as EodDataResult;
      },
    });
    // The database is open, and a chart of the symbol is put on 1 minute: it reads what is stored then.
    useChartStore.setState({ snapshot: snapshot(), chartTabs: [], symbolBrowserLoadedDatabasePath: null });
    await settle();
    useChartStore.setState({
      chartTabs: [{ ...createBlankChartTab(1), id: 'tab-1', instrument: BTC, timeframe: '1m' } as ChartTabState],
      activeChartTabId: 'tab-1',
    });
    await settle();
    const shownTimes = () => useChartStore.getState().chartTabs[0].intraday?.bars.map((bar) => bar.timestamp);
    expect(shownTimes()).toEqual([october1]);
    expect(useChartStore.getState().chartTabs[0].intraday?.key).toBe(intradayChartKey(BTC, '1m'));
    const readsBefore = getIntradayHistory.mock.calls.length;

    stored = [minute(october1, 83_576), minute(october26, 90_000)];
    notifyIntradayImported();
    await settle();

    expect(getIntradayHistory.mock.calls.length).toBeGreaterThan(readsBefore);
    const shown = useChartStore.getState().chartTabs[0];
    expect(shown.intraday?.status).toBe('ready');
    expect(shownTimes()).toEqual([october1, october26]);
    expect(shown.displayBars).toHaveLength(2);
    // Its daily bars were read again too, and are kept for the D chart.
    expect(dailyReads).toBeGreaterThan(0);
    expect(shown.rawBars.map((bar) => bar.date)).toEqual(['2026-10-01', '2026-10-26']);
    expect(calls.filter((name) => name.startsWith('?'))).toEqual([]);
  });

  it('does not read a symbol list that was never read for this database', async () => {
    const listSymbols = vi.fn(async () => []);
    useApi({
      getAppSnapshot: async () => snapshot(),
      getDbStats: async () => null,
      listSymbols,
      getIntradaySettings: () => Promise.reject(new Error('no settings in this test')),
      listMarketHolidays: async () => [],
      listOfficialExchangeHolidays: async () => [],
    });
    useChartStore.setState({
      snapshot: snapshot(),
      chartTabs: [],
      symbolBrowserItems: [],
      symbolBrowserLoadedDatabasePath: null,
    });

    notifyIntradayImported();
    await settle();

    expect(listSymbols).not.toHaveBeenCalled();
    expect(calls.filter((name) => name.startsWith('?'))).toEqual([]);
  });
});
