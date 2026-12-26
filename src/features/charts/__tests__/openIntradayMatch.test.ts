// Show on chart for a match of the intraday scan (scanner part 7b). The real
// chart store runs against a desktop API that answers from memory.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppSnapshot, EodDataInput, EodDataResult, IntradayHistoryInput, IntradayHistoryResult } from '@/platform';

const desktop = vi.hoisted(() => ({ api: null as unknown }));
vi.mock('@/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/platform')>()),
  getDesktopApi: () => desktop.api,
}));
vi.mock('@/features/watchlists/watchlistService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/watchlists/watchlistService')>()),
  fetchWatchlists: vi.fn(async () => []),
}));

import { createIntradayMatchOpener, indexOfBarAt } from '@/features/charts/openIntradayMatch';
import { timeframeToShowDailyResult } from '@/features/charts/intradayChartToolRules';
import { createBlankChartTab } from '@/features/charts/chartTabWorkspaceService';
import { notifyIntradayImported } from '@/features/intraday/intradayImportEvents';
import { getActiveChartTab, useChartStore } from '@/store/chartStore';
import type { ChartTabState } from '@/store/chartStoreTypes';

const DAY = Date.UTC(2026, 9, 1, 3, 45);
const BARS = 1_000;
const minutesOf = (timeFrame: string) => (timeFrame === '15m' ? 15 : 5);

function snapshot(): AppSnapshot {
  return { activeDatabasePath: 'E:\\db\\made-up', knownDatabases: [], dbStats: null, watchlists: [], theme: 'dark' };
}

const settle = async () => {
  for (let turn = 0; turn < 60; turn += 1) await Promise.resolve();
};

/** How many bars are stored now. A feed that saves adds some. */
let storedBars = BARS;
let intradayReads: string[] = [];
let holdIntraday: Promise<void> | null = null;

function useApi() {
  const known: Record<string, (...args: never[]) => unknown> = {
    getAppSnapshot: async () => snapshot(),
    getDbStats: async () => null,
    listSymbols: async () => [],
    getEodData: async (input: EodDataInput) => ({
      requestedSymbol: input.symbol, requestedExchange: input.exchange,
      instrument: { symbol: input.symbol, exchange: input.exchange, name: null, series: null, isin: null },
      adjusted: input.adjusted, includeDividendAdjustments: input.includeDividendAdjustments,
      includeRightsAdjustments: input.includeRightsAdjustments,
      bars: [{ date: '2026-10-01', open: 1, high: 1, low: 1, close: 1, volume: 1 }], events: [],
    }) as unknown as EodDataResult,
    getIntradayHistory: async (input: IntradayHistoryInput) => {
      intradayReads.push(`${input.exchange}:${input.symbol} ${input.timeFrame}`);
      if (holdIntraday) await holdIntraday;
      if (input.symbol === 'EMPTY') {
        return { version: 1, bars: [], finestTimeFrame: null, historyPage: { version: 1, nextBefore: null, stoppedBy: 'end' } } as unknown as IntradayHistoryResult;
      }
      const step = minutesOf(input.timeFrame) * 60_000_000;
      return {
        version: 1,
        bars: Array.from({ length: storedBars }, (_, index) => ({
          startUs: DAY * 1_000 + index * step, endUs: DAY * 1_000 + (index + 1) * step,
          open: 1, high: 1, low: 1, close: 1, volume: 1, openInterest: 0, tradeCount: 1, flags: 1,
        })),
        finestTimeFrame: '1t',
        historyPage: { version: 1, nextBefore: null, stoppedBy: 'end' },
      } as unknown as IntradayHistoryResult;
    },
  };
  desktop.api = new Proxy(known, {
    get: (target, name: string) => target[name] ?? (() => Promise.reject(new Error(`not faked: ${name}`))),
  });
}

function match(symbol: string, timeFrame: '5m' | '15m', bar: number) {
  return { exchange: 'X', symbol, timeFrame, barStartUs: (DAY + bar * minutesOf(timeFrame) * 60_000) * 1_000 };
}

const active = (): ChartTabState => {
  const { chartTabs, activeChartTabId } = useChartStore.getState();
  return getActiveChartTab(chartTabs, activeChartTabId)!;
};
/** The number of the bar in the middle of the chart. */
const middle = () => Math.floor((active().viewport.startIndex + active().viewport.endIndex) / 2);

describe('a match of the intraday scan on the chart', () => {
  const initial = useChartStore.getState();
  let show: ReturnType<typeof createIntradayMatchOpener>;

  beforeEach(async () => {
    storedBars = BARS;
    intradayReads = [];
    holdIntraday = null;
    useApi();
    const tab = createBlankChartTab(1);
    useChartStore.setState({ snapshot: snapshot(), chartTabs: [{ ...tab, timeframe: 'D' }], activeChartTabId: tab.id });
    show = createIntradayMatchOpener(useChartStore);
    await settle();
  });
  afterEach(() => {
    desktop.api = null;
    useChartStore.setState(initial);
  });

  it.each(['5m', '15m'] as const)('opens on its own %s time frame, with its bar in the middle', async (timeFrame) => {
    expect(await show(match('ABC', timeFrame, 400))).toEqual({ status: 'shown' });
    expect(active()).toMatchObject({ timeframe: timeFrame, instrument: { exchange: 'X', symbol: 'ABC' } });
    expect(intradayReads).toContain(`X:ABC ${timeFrame}`);
    expect(middle()).toBe(400);
    expect(active().displayBars[middle()]!.timestamp).toBe(DAY + 400 * minutesOf(timeFrame) * 60_000);
  });

  it('goes from one intraday time frame to the other', async () => {
    await show(match('ABC', '5m', 400));
    expect(await show(match('ABC', '15m', 100))).toEqual({ status: 'shown' });
    expect(active().timeframe).toBe('15m');
    expect(middle()).toBe(100);
  });

  it('shows the newest bar too, as near to the middle as the chart allows', async () => {
    expect(await show(match('ABC', '5m', BARS - 1))).toEqual({ status: 'shown' });
    const { startIndex, endIndex } = active().viewport;
    expect(startIndex).toBeLessThan(BARS - 1);
    expect(endIndex).toBeGreaterThan(BARS - 1);
  });

  it('comes back to the bar when a feed has saved and the chart read again', async () => {
    await show(match('ABC', '5m', 400));
    for (const more of [10, 25]) {
      storedBars = BARS + more;
      notifyIntradayImported();
      await settle();
      expect(active().displayBars).toHaveLength(BARS + more);
      expect(middle()).toBe(400);
    }
  });

  it.each([400, 995])('stays on bar %s while a feed adds its newest ticks', async (bar) => {
    await show(match('ABC', '5m', bar));
    const at = () => active().displayBars.findIndex((item) => item.timestamp === DAY + bar * 5 * 60_000);
    for (const more of [10, 70, 200]) {
      storedBars = BARS + more;
      notifyIntradayImported({ newestTicksOnly: true });
      await settle();
      expect(active().displayBars).toHaveLength(BARS + more);
      expect(at()).toBe(bar);
      expect(active().viewport.startIndex).toBeLessThan(bar);
      expect(active().viewport.endIndex).toBeGreaterThan(bar);
    }
    expect(middle()).toBe(bar);
  });

  it('stays where the user moved it while a feed adds its newest ticks', async () => {
    await show(match('ABC', '5m', 400));
    useChartStore.getState().scrollToViewportStart(700);
    const { viewport } = active();
    storedBars = BARS + 10;
    notifyIntradayImported({ newestTicksOnly: true });
    await settle();
    expect(active().displayBars).toHaveLength(BARS + 10);
    expect(active().viewport).toEqual(viewport);
  });

  it('leaves the chart alone once the user has moved it', async () => {
    await show(match('ABC', '5m', 400));
    useChartStore.getState().scrollToViewportStart(700);
    storedBars = BARS + 10;
    notifyIntradayImported();
    await settle();
    expect(middle()).toBeGreaterThan(900);
  });

  it('leaves the chart alone once another symbol or time frame was picked', async () => {
    await show(match('ABC', '5m', 400));
    await useChartStore.getState().loadInstrument({ exchange: 'X', symbol: 'DEF' }, null, { preserveViewport: false });
    await settle();
    notifyIntradayImported();
    await settle();
    expect(middle()).toBeGreaterThan(900);
  });

  it('does not move a chart that was given another symbol while the bars were read', async () => {
    let release!: () => void;
    holdIntraday = new Promise((done) => { release = done; });
    const first = show(match('ABC', '5m', 400));
    await settle();
    const second = show(match('DEF', '5m', 200));
    await settle();
    release();
    expect(await first).toEqual({ status: 'replaced' });
    expect(await second).toEqual({ status: 'shown' });
    expect(active().instrument).toEqual({ exchange: 'X', symbol: 'DEF' });
    expect(middle()).toBe(200);
  });

  it('says why when the bar cannot be shown', async () => {
    // UX-26: a symbol without intraday data is shown on Daily, and a message says why.
    expect(await show(match('EMPTY', '5m', 0))).toEqual({ status: 'replaced' });
    expect(active().timeframe).toBe('D');
    expect(useChartStore.getState().toasts.at(-1)?.message).toContain('EMPTY has no intraday data');
    expect(await show(match('ABC', '5m', BARS + 5))).toEqual({ status: 'failed', message: 'The bar of this match is not on the chart.' });
    useChartStore.setState({ chartTabs: [] });
    expect(await show(match('ABC', '5m', 0))).toEqual({ status: 'failed', message: 'Open a chart first.' });
  });

  it('tells when the bars take too long', async () => {
    holdIntraday = new Promise(() => undefined);
    const hurried = createIntradayMatchOpener(useChartStore, 5);
    expect(await hurried(match('ABC', '5m', 1))).toMatchObject({ status: 'failed', message: expect.stringContaining('still being read') });
  });
});

describe('daily results', () => {
  it('still go to the daily chart, from every intraday time frame', () => {
    for (const timeframe of ['5m', '15m', '1h'] as const) expect(timeframeToShowDailyResult(timeframe)).toBe('D');
    expect(timeframeToShowDailyResult('W')).toBe('W');
    // The Scanner's own two ways to the chart keep the daily rule, and do not use the new one.
    const source = readFileSync(resolve(process.cwd(), 'src/components/ScannerWindow.tsx'), 'utf8');
    expect(source.split('showDailyChartForResult();')).toHaveLength(3);
    expect(source).not.toContain('openIntradayMatch');
  });
});

describe('indexOfBarAt', () => {
  it('finds the bar, or the last one that began before it on a chart that joins bars', () => {
    const bars = [10, 20, 40].map((timestamp) => ({ date: '', timestamp, open: 1, high: 1, low: 1, close: 1, volume: 1 }));
    expect(indexOfBarAt(bars, 20)).toBe(1);
    expect(indexOfBarAt(bars, 30)).toBe(1);
    expect(indexOfBarAt(bars, 5)).toBe(-1);
  });
});
