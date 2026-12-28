import { describe, expect, it } from 'vitest';
import type { ChartDrawing, OHLCBar } from '@/engine/types';
import { aggregateBars } from '@/features/charts/chartDataUtils';
import {
  INTRADAY_CHART_PAGE_BARS,
  MAX_INTRADAY_CHART_BARS,
  applyIntradayErrorToTab,
  applyIntradayPageToTab,
  chartSourceBars,
  createChartIntradayController,
  emptyIntradayMessage,
  intradayBarsForChart,
  intradayChartKey,
  intradayChartHasNothingStored,
  intradayChartNotice,
  needsIntradayLoad,
  readIntradayChartPage,
  startIntradayLoadOnTab,
  toIntradayChartBar,
  wantsOlderIntradayBars,
} from '@/features/charts/chartIntradayBarsService';
import { applyTimeframeToTab } from '@/features/charts/chartTabStateMutationService';
import { createBlankChartTab } from '@/features/charts/chartTabWorkspaceService';
import {
  findDisplayBarIndexForTimestamp,
  remapDrawingsAcrossTimeframe,
} from '@/features/charts/drawingTimeframeAnchorService';
import type { IntradayHistoryBar, IntradayHistoryInput, IntradayHistoryResult } from '@/platform';
import type { ChartStoreState, ChartTabState } from '@/store/chartStoreTypes';

const BTC = { symbol: 'BTCUSD', exchange: 'CRYPTO' };

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

function dailyBar(date: string, close = 100): OHLCBar {
  const [year, month, day] = date.split('-').map(Number);
  return {
    date,
    timestamp: new Date(year, month - 1, day).getTime(),
    open: close - 1,
    high: close + 2,
    low: close - 3,
    close,
    volume: 10,
  };
}

/** Bars one minute apart from 09:15 local time on the given day. */
function minuteBars(year: number, month: number, day: number, count: number, close = 100): OHLCBar[] {
  return Array.from({ length: count }, (_, index) => {
    const at = new Date(year, month - 1, day, 9, 15 + index, 0);
    return {
      date: `${year}-${pad(month)}-${pad(day)}T${pad(at.getHours())}:${pad(at.getMinutes())}:00`,
      timestamp: at.getTime(),
      open: close,
      high: close + 1,
      low: close - 1,
      close: close + index,
      volume: 5,
    };
  });
}

function historyBar(at: Date, close: number): IntradayHistoryBar {
  const startUs = at.getTime() * 1_000;
  return {
    startUs, endUs: startUs + 60_000_000, open: close, high: close + 1, low: close - 1, close,
    volume: 3, openInterest: 0, tradeCount: 2, flags: 0,
  } as IntradayHistoryBar;
}

function historyResult(bars: IntradayHistoryBar[], nextBefore: string | null, finest: string | null = '1t'): IntradayHistoryResult {
  return {
    version: 1,
    bars,
    finestTimeFrame: finest,
    historyPage: { version: 1, nextBefore, stoppedBy: nextBefore === null ? 'end' : 'bars' },
  } as unknown as IntradayHistoryResult;
}

function tabOn(timeframe: ChartTabState['timeframe'], rawBars: OHLCBar[] = []): ChartTabState {
  return { ...createBlankChartTab(1), id: 'tab-1', instrument: BTC, timeframe, rawBars, displayBars: rawBars };
}

describe('IEOD-01 I6 several days, weeks and months (D6)', () => {
  const january = ['2026-01-01', '2026-01-02', '2026-01-05', '2026-01-06', '2026-01-07', '2026-01-08', '2026-01-09'];
  const bars = [
    dailyBar('2025-12-29', 90), dailyBar('2025-12-30', 91), dailyBar('2025-12-31', 92),
    ...january.map((date, index) => dailyBar(date, 100 + index)),
  ];

  it('leaves D, W, M, Q and Y as they were', () => {
    expect(aggregateBars(bars, 'D')).toBe(bars);
    expect(aggregateBars(bars, 'W').map((bar) => bar.close)).toEqual([101, 106]);
    expect(aggregateBars(bars, 'M').map((bar) => bar.close)).toEqual([92, 106]);
    expect(aggregateBars(bars, 'Q').map((bar) => bar.close)).toEqual([92, 106]);
    expect(aggregateBars(bars, 'Y').map((bar) => bar.close)).toEqual([92, 106]);
  });

  it('returns intraday bars as the backend built them', () => {
    const intraday = minuteBars(2026, 10, 5, 4);
    expect(aggregateBars(intraday, '5m')).toBe(intraday);
    expect(aggregateBars(intraday, '100t')).toBe(intraday);
  });

  it('counts every 3 trading days from the first trading day of each year', () => {
    const result = aggregateBars(bars, '3D');
    expect(result.map((bar) => bar.date)).toEqual(['2025-12-29', '2026-01-01', '2026-01-06', '2026-01-09']);
    expect(result[1]).toMatchObject({ open: 99, close: 102, high: 104, low: 97, volume: 30 });
    expect(result[1].timestamp).toBe(dailyBar('2026-01-01').timestamp);
  });

  it('counts every 2 weeks, and a week belongs to the year of its first trading day', () => {
    const result = aggregateBars(bars, '2W');
    // The week of 29 Dec runs to 2 Jan and stays whole; the count restarts on 5 Jan.
    expect(result.map((bar) => bar.date)).toEqual(['2025-12-29', '2026-01-05']);
    expect(result[0].close).toBe(101);
    expect(result[1].close).toBe(106);
  });

  it('steps calendar months from January, so 6 months is a half year', () => {
    const months = ['2026-01-15', '2026-03-10', '2026-06-30', '2026-07-01', '2026-12-31', '2027-01-04'].map(
      (date, index) => dailyBar(date, 200 + index),
    );
    expect(aggregateBars(months, '6M').map((bar) => bar.date)).toEqual(['2026-01-15', '2026-07-01', '2027-01-04']);
    expect(aggregateBars(months, '2M').map((bar) => bar.date)).toEqual([
      '2026-01-15', '2026-03-10', '2026-06-30', '2026-07-01', '2026-12-31', '2027-01-04',
    ]);
    expect(aggregateBars(months, '6M').map((bar) => bar.close)).toEqual([202, 204, 205]);
  });
});

describe('IEOD-01 I6 intraday bars on a chart tab', () => {
  it('turns a backend bar into a chart bar on the PC clock', () => {
    const at = new Date(2026, 9, 5, 9, 15, 30);
    const bar = toIntradayChartBar(historyBar(at, 42));
    expect(bar).toEqual({
      date: '2026-10-05T09:15:30', timestamp: at.getTime(), open: 42, high: 43, low: 41, close: 42, volume: 3,
      // With no settings to go by, the day is the UTC day and no session is set.
      dayKey: Math.floor(at.getTime() / 86_400_000), sessionKey: 0,
    });
  });

  it('keys the bars by symbol, exchange and time frame', () => {
    const bars = minuteBars(2026, 10, 5, 3);
    const intraday = {
      key: intradayChartKey(BTC, '1m'), status: 'ready' as const, bars, nextBefore: null,
      finestTimeFrame: '1t', message: null, loadingOlder: false,
    };
    expect(intradayChartKey(BTC, '1m')).toBe('CRYPTO|BTCUSD|1m');
    expect(intradayBarsForChart(intraday, BTC, '1m')).toBe(bars);
    expect(intradayBarsForChart(intraday, BTC, '5m')).toEqual([]);
    expect(intradayBarsForChart(intraday, { symbol: 'ETHUSD', exchange: 'CRYPTO' }, '1m')).toEqual([]);
    expect(intradayBarsForChart(null, BTC, '1m')).toEqual([]);
    expect(intradayBarsForChart(intraday, null, '1m')).toEqual([]);
  });

  it('builds a daily chart from the daily history and an intraday chart from the intraday bars', () => {
    const daily = [dailyBar('2026-10-05')];
    const bars = minuteBars(2026, 10, 5, 3);
    const tab = {
      ...tabOn('1m', daily),
      intraday: {
        key: intradayChartKey(BTC, '1m'), status: 'ready' as const, bars, nextBefore: null,
        finestTimeFrame: '1t', message: null, loadingOlder: false,
      },
    };
    expect(chartSourceBars(tab, 'D')).toBe(daily);
    expect(chartSourceBars(tab, 'W')).toBe(daily);
    expect(chartSourceBars(tab, '3D')).toBe(daily);
    expect(chartSourceBars(tab, '1m')).toBe(bars);
    expect(chartSourceBars(tab, '5m')).toEqual([]);
  });

  it('asks for a load only on an intraday time frame without bars for it', () => {
    expect(needsIntradayLoad(tabOn('D'))).toBe(false);
    expect(needsIntradayLoad(tabOn('3D'))).toBe(false);
    expect(needsIntradayLoad({ ...tabOn('5m'), instrument: null })).toBe(false);
    const tab = tabOn('5m');
    expect(needsIntradayLoad(tab)).toBe(true);
    const loading = startIntradayLoadOnTab(tab, intradayChartKey(BTC, '5m'));
    expect(loading.intraday).toMatchObject({ status: 'loading', bars: [] });
    expect(needsIntradayLoad(loading)).toBe(false);
    expect(needsIntradayLoad({ ...loading, timeframe: '1m' })).toBe(true);
    // A load for another time frame than the tab shows is not started.
    expect(startIntradayLoadOnTab(tab, intradayChartKey(BTC, '1m'))).toBe(tab);
  });

  it('opens a first page on the newest bars and leaves the daily history alone', () => {
    const daily = [dailyBar('2026-10-02'), dailyBar('2026-10-05')];
    const tab = startIntradayLoadOnTab(tabOn('1m', daily), intradayChartKey(BTC, '1m'));
    const bars = minuteBars(2026, 10, 5, 300);
    const next = applyIntradayPageToTab(
      { ...tab, displayBars: [] }, intradayChartKey(BTC, '1m'),
      { bars, nextBefore: 'cursor-1', finestTimeFrame: '1t' }, 'first',
    );
    expect(next.rawBars).toBe(daily);
    // IEOD-01 I7: older bars exist, so the first bar says that its day may be loaded in part.
    expect(next.displayBars).toEqual([{ ...bars[0], olderBarsNotLoaded: true }, ...bars.slice(1)]);
    expect(next.displayBars[1]).toBe(bars[1]);
    expect(next.intraday).toMatchObject({
      status: 'ready', nextBefore: 'cursor-1', finestTimeFrame: '1t', message: null, loadingOlder: false,
    });
    expect(next.viewport.endIndex).toBeGreaterThanOrEqual(300);
    expect(next.viewport.startIndex).toBeGreaterThan(0);
  });

  it('puts an older page in front and keeps the view and the drawings on their bars', () => {
    const key = intradayChartKey(BTC, '1m');
    const newer = minuteBars(2026, 10, 6, 200, 300);
    const older = minuteBars(2026, 10, 5, 150, 100);
    const line = {
      id: 'v', kind: 'vline', barIndex: 20, color: '#fff', lineWidth: 1, lineStyle: 'solid', locked: false, paneId: 'price',
    } as unknown as ChartDrawing;
    let tab = applyIntradayPageToTab(
      startIntradayLoadOnTab(tabOn('1m'), key), key,
      { bars: newer, nextBefore: 'cursor-1', finestTimeFrame: '1t' }, 'first',
    );
    tab = { ...tab, drawings: [line], viewport: { startIndex: 10, endIndex: 90 } };
    const next = applyIntradayPageToTab(tab, key, { bars: older, nextBefore: null, finestTimeFrame: '1t' }, 'older');
    expect(next.displayBars).toHaveLength(350);
    expect(next.displayBars[0]).toBe(older[0]);
    // IEOD-01 I7: the bar that was first lost its mark, and nothing older is left to load.
    expect(tab.displayBars[0].olderBarsNotLoaded).toBe(true);
    expect(next.displayBars[150]).toEqual(newer[0]);
    expect(next.displayBars[151]).toBe(newer[1]);
    expect(next.viewport).toEqual({ startIndex: 160, endIndex: 240 });
    expect(next.drawings[0]).toMatchObject({ barIndex: 170, anchorTimestamp: newer[20].timestamp });
    expect(next.intraday?.nextBefore).toBeNull();
  });

  it('drops a page for another symbol or time frame than the tab shows now', () => {
    const tab = tabOn('5m');
    const page = { bars: minuteBars(2026, 10, 5, 3), nextBefore: null, finestTimeFrame: '1t' };
    expect(applyIntradayPageToTab(tab, intradayChartKey(BTC, '1m'), page, 'first')).toBe(tab);
    expect(applyIntradayPageToTab({ ...tab, timeframe: 'D' }, intradayChartKey(BTC, '5m'), page, 'first').intraday)
      .toBeUndefined();
    expect(applyIntradayErrorToTab(tab, intradayChartKey(BTC, '1m'), 'x')).toBe(tab);
  });

  it('says why an intraday chart is empty', () => {
    expect(emptyIntradayMessage('RELIANCE', '5m', null)).toBe(
      'RELIANCE has no intraday data. Import ticks or 1-minute bars with File > Import Data.',
    );
    expect(emptyIntradayMessage('BANKNIFTY', '30s', '1m')).toBe('BANKNIFTY has 1-minute bars; a 30s chart needs ticks.');
    expect(emptyIntradayMessage('BANKNIFTY', '100t', '1m')).toBe('BANKNIFTY has 1-minute bars; a 100t chart needs ticks.');
    expect(emptyIntradayMessage('TCS', '100t', '1s')).toBe('TCS has 1-second bars; a 100t chart needs ticks.');
    expect(emptyIntradayMessage('TCS', '5s', '1s')).toBe('TCS has no bars to show on a 5s chart.');
    expect(emptyIntradayMessage('BTCUSD', '5m', '1t')).toBe('BTCUSD has no bars to show on a 5m chart.');

    const key = intradayChartKey(BTC, '5m');
    const empty = applyIntradayPageToTab(
      startIntradayLoadOnTab(tabOn('5m'), key), key, { bars: [], nextBefore: null, finestTimeFrame: null }, 'first',
    );
    expect(empty.intraday?.message).toContain('BTCUSD has no intraday data');
    expect(intradayChartNotice(empty)).toContain('BTCUSD has no intraday data');
    // Only such a chart can wait for the first live prices.
    expect(intradayChartHasNothingStored(empty)).toBe(true);
    expect(intradayChartHasNothingStored(startIntradayLoadOnTab(tabOn('5m'), key))).toBe(false);
    expect(intradayChartHasNothingStored(applyIntradayErrorToTab(tabOn('5m'), key, 'Locked.'))).toBe(false);
    const noTicks = applyIntradayPageToTab(
      startIntradayLoadOnTab(tabOn('5m'), key), key, { bars: [], nextBefore: null, finestTimeFrame: '1m' }, 'first',
    );
    expect(intradayChartHasNothingStored(noTicks)).toBe(false);
  });

  it('shows a line while loading, the error when the read fails, and nothing over bars', () => {
    const key = intradayChartKey(BTC, '5m');
    const tab = tabOn('5m');
    expect(intradayChartNotice(tabOn('D'))).toBeNull();
    expect(intradayChartNotice(null)).toBeNull();
    expect(intradayChartNotice(tab)).toBe('Loading 5m bars for BTCUSD...');
    const loading = startIntradayLoadOnTab(tab, key);
    expect(intradayChartNotice(loading)).toBe('Loading 5m bars for BTCUSD...');
    const failed = applyIntradayErrorToTab(loading, key, 'The intraday store is locked.');
    expect(failed.intraday).toMatchObject({ status: 'error', bars: [] });
    expect(intradayChartNotice(failed)).toBe('The intraday store is locked.');
    const ready = applyIntradayPageToTab(
      loading, key, { bars: minuteBars(2026, 10, 5, 10), nextBefore: 'c', finestTimeFrame: '1t' }, 'first',
    );
    expect(intradayChartNotice(ready)).toBeNull();
    // A failed older page keeps the bars the chart already shows.
    expect(applyIntradayErrorToTab(ready, key, 'x').intraday).toMatchObject({ status: 'ready', nextBefore: 'c' });
  });

  it('wants older bars only when the view nears the oldest bar and the backend has more', () => {
    const key = intradayChartKey(BTC, '1m');
    const ready = applyIntradayPageToTab(
      startIntradayLoadOnTab(tabOn('1m'), key), key,
      { bars: minuteBars(2026, 10, 5, 1000), nextBefore: 'c', finestTimeFrame: '1t' }, 'first',
    );
    expect(wantsOlderIntradayBars({ ...ready, viewport: { startIndex: 800, endIndex: 900 } })).toBe(false);
    expect(wantsOlderIntradayBars({ ...ready, viewport: { startIndex: 60, endIndex: 160 } })).toBe(true);
    expect(wantsOlderIntradayBars({ ...ready, viewport: { startIndex: 0, endIndex: 30 } })).toBe(true);
    const ended = { ...ready, intraday: { ...ready.intraday!, nextBefore: null }, viewport: { startIndex: 0, endIndex: 30 } };
    expect(wantsOlderIntradayBars(ended)).toBe(false);
    const busy = { ...ready, intraday: { ...ready.intraday!, loadingOlder: true }, viewport: { startIndex: 0, endIndex: 30 } };
    expect(wantsOlderIntradayBars(busy)).toBe(false);
    expect(wantsOlderIntradayBars({ ...ready, timeframe: 'D' })).toBe(false);
    expect(MAX_INTRADAY_CHART_BARS).toBeGreaterThan(INTRADAY_CHART_PAGE_BARS);
  });

  it('switching to an intraday time frame keeps the daily history and waits for bars', () => {
    const daily = [dailyBar('2026-10-02'), dailyBar('2026-10-05')];
    const tab = tabOn('D', daily);
    const intraday = applyTimeframeToTab(tab, '5m');
    expect(intraday.timeframe).toBe('5m');
    expect(intraday.rawBars).toBe(daily);
    expect(intraday.displayBars).toEqual([]);
    expect(needsIntradayLoad(intraday)).toBe(true);
    const back = applyTimeframeToTab(intraday, 'D');
    expect(back.displayBars).toEqual(daily);
  });
});

describe('IEOD-01 I6 reading pages for a chart', () => {
  it('asks for the newest page of everything stored, then pages back with the cursor', async () => {
    const calls: IntradayHistoryInput[] = [];
    const api = {
      getIntradayHistory: async (input: IntradayHistoryInput) => {
        calls.push(input);
        return historyResult([historyBar(new Date(2026, 9, 5, 9, 15), 10)], calls.length === 1 ? 'older' : null);
      },
    };
    const first = await readIntradayChartPage(api, BTC, '5m', null);
    expect(first).toMatchObject({ nextBefore: 'older', finestTimeFrame: '1t' });
    expect(first.bars).toHaveLength(1);
    expect(calls[0]).toEqual({
      version: 1, symbol: 'BTCUSD', exchange: 'CRYPTO', timeFrame: '5m',
      fromUs: 0, toUs: Date.UTC(2100, 0, 1) * 1_000, limit: 4096,
    });
    const second = await readIntradayChartPage(api, BTC, '5m', first.nextBefore);
    expect(calls[1].before).toBe('older');
    expect(second.nextBefore).toBeNull();
  });

  it('reads on past a page that holds no bar yet has older data behind it', async () => {
    let reads = 0;
    const api = {
      getIntradayHistory: async () => {
        reads += 1;
        return reads < 3
          ? historyResult([], `cursor-${reads}`)
          : historyResult([historyBar(new Date(2026, 9, 5, 9, 15), 10)], null);
      },
    };
    const page = await readIntradayChartPage(api, BTC, '100t', null);
    expect(reads).toBe(3);
    expect(page.bars).toHaveLength(1);
    expect(page.nextBefore).toBeNull();
  });

  it('gives up after a bounded number of empty pages', async () => {
    let reads = 0;
    const api = {
      getIntradayHistory: async () => {
        reads += 1;
        return historyResult([], `cursor-${reads}`);
      },
    };
    const page = await readIntradayChartPage(api, BTC, '100t', null);
    expect(reads).toBe(64);
    expect(page.bars).toEqual([]);
    expect(page.nextBefore).toBe('cursor-64');
  });
});

describe('IEOD-01 I6 the intraday loader', () => {
  function harness(tab: ChartTabState, api: { getIntradayHistory: (input: IntradayHistoryInput) => Promise<IntradayHistoryResult> } | null) {
    let state = { chartTabs: [tab] } as unknown as ChartStoreState;
    const controller = createChartIntradayController({
      getApi: () => api,
      getState: () => state,
      setState: (updater) => {
        state = { ...state, ...updater(state) };
      },
    });
    return { controller, tab: () => state.chartTabs[0] };
  }

  it('loads the first page once and reads nothing older while the view is on the newest bars', async () => {
    const calls: IntradayHistoryInput[] = [];
    const newest = Array.from({ length: 600 }, (_, index) => historyBar(new Date(2026, 9, 6, 9, 15 + index), 300 + index));
    const oldest = Array.from({ length: 100 }, (_, index) => historyBar(new Date(2026, 9, 5, 9, 15 + index), 100 + index));
    const api = {
      getIntradayHistory: async (input: IntradayHistoryInput) => {
        calls.push(input);
        return input.before === undefined ? historyResult(newest, 'older') : historyResult(oldest, null);
      },
    };
    const { controller, tab } = harness(tabOn('1m'), api);
    await controller.ensureIntradayBars('tab-1');
    expect(tab().displayBars).toHaveLength(600);
    expect(tab().intraday).toMatchObject({ status: 'ready', nextBefore: 'older' });
    await controller.ensureIntradayBars('tab-1');
    expect(calls).toHaveLength(1);

    // Not near the oldest bar: nothing is read.
    await controller.loadOlderIntradayBars('tab-1');
    expect(calls).toHaveLength(1);
  });

  it('reads an older page when the view is at the oldest bars', async () => {
    const newest = Array.from({ length: 60 }, (_, index) => historyBar(new Date(2026, 9, 6, 9, 15 + index), 300 + index));
    const oldest = Array.from({ length: 40 }, (_, index) => historyBar(new Date(2026, 9, 5, 9, 15 + index), 100 + index));
    const calls: IntradayHistoryInput[] = [];
    const api = {
      getIntradayHistory: async (input: IntradayHistoryInput) => {
        calls.push(input);
        return input.before === undefined ? historyResult(newest, 'older') : historyResult(oldest, null);
      },
    };
    const { controller, tab } = harness(tabOn('1m'), api);
    await controller.ensureIntradayBars('tab-1');
    await controller.loadOlderIntradayBars('tab-1');
    expect(calls).toHaveLength(2);
    expect(calls[1].before).toBe('older');
    expect(tab().displayBars).toHaveLength(100);
    expect(tab().intraday?.nextBefore).toBeNull();
    await controller.loadOlderIntradayBars('tab-1');
    expect(calls).toHaveLength(2);
  });

  it('keeps the error on the tab and does not ask again by itself', async () => {
    let reads = 0;
    const api = {
      getIntradayHistory: async () => {
        reads += 1;
        throw new Error('The intraday store could not be opened.');
      },
    };
    const { controller, tab } = harness(tabOn('5m'), api);
    await controller.ensureIntradayBars('tab-1');
    expect(tab().intraday).toMatchObject({ status: 'error', message: 'The intraday store could not be opened.' });
    await controller.ensureIntradayBars('tab-1');
    expect(reads).toBe(1);
  });

  it('does nothing on a daily chart, without the desktop bridge or for an unknown tab', async () => {
    let reads = 0;
    const api = {
      getIntradayHistory: async () => {
        reads += 1;
        return historyResult([], null);
      },
    };
    await harness(tabOn('D'), api).controller.ensureIntradayBars('tab-1');
    await harness(tabOn('5m'), api).controller.ensureIntradayBars('other');
    const offline = harness(tabOn('5m'), null);
    await offline.controller.ensureIntradayBars('tab-1');
    expect(reads).toBe(0);
    expect(offline.tab().intraday ?? null).toBeNull();
  });

  it('drops a page that arrives after the tab moved to another time frame', async () => {
    let release: (value: IntradayHistoryResult) => void = () => {};
    const api = {
      getIntradayHistory: () => new Promise<IntradayHistoryResult>((resolve) => {
        release = resolve;
      }),
    };
    const daily = [dailyBar('2026-10-05')];
    let state = { chartTabs: [tabOn('1m', daily)] } as unknown as ChartStoreState;
    const controller = createChartIntradayController({
      getApi: () => api,
      getState: () => state,
      setState: (updater) => {
        state = { ...state, ...updater(state) };
      },
    });
    const pending = controller.ensureIntradayBars('tab-1');
    state = { ...state, chartTabs: [applyTimeframeToTab(state.chartTabs[0], 'D')] };
    release(historyResult([historyBar(new Date(2026, 9, 5, 9, 15), 10)], null));
    await pending;
    expect(state.chartTabs[0].timeframe).toBe('D');
    expect(state.chartTabs[0].displayBars).toEqual(daily);
  });

  it('after an import, open intraday charts drop their bars and daily charts are left as they are', async () => {
    const api = {
      getIntradayHistory: async () => historyResult([historyBar(new Date(2026, 9, 5, 9, 15), 10)], null),
    };
    const daily = [dailyBar('2026-10-05')];
    const { controller, tab } = harness(tabOn('1m', daily), api);
    await controller.ensureIntradayBars('tab-1');
    expect(tab().displayBars).toHaveLength(1);
    controller.reloadIntradayCharts();
    expect(tab().intraday).toBeNull();
    expect(tab().displayBars).toEqual([]);
    expect(tab().rawBars).toBe(daily);
    expect(needsIntradayLoad(tab())).toBe(true);

    const dailyTab = harness(tabOn('D', daily), api);
    const before = dailyTab.tab();
    dailyTab.controller.reloadIntradayCharts();
    expect(dailyTab.tab()).toBe(before);
  });
});

describe('IEOD-01 I6 drawings between daily and intraday charts', () => {
  const dayOne = minuteBars(2026, 10, 5, 5, 100);
  const dayTwo = minuteBars(2026, 10, 6, 5, 200);
  const intraday = [...dayOne, ...dayTwo];
  const daily = [dailyBar('2026-10-05'), dailyBar('2026-10-06')];

  it('puts a daily anchor on the first intraday bar of its day', () => {
    expect(findDisplayBarIndexForTimestamp(intraday, daily[1].timestamp, 0)).toBe(5);
    // The first day in view has no bar before it, so the anchor sits on its first bar.
    expect(findDisplayBarIndexForTimestamp(intraday, daily[0].timestamp, 3)).toBe(0);
  });

  it('keeps an intraday anchor on the bar that holds it', () => {
    expect(findDisplayBarIndexForTimestamp(intraday, dayTwo[3].timestamp, 0)).toBe(8);
    expect(findDisplayBarIndexForTimestamp(intraday, dayTwo[3].timestamp + 20_000, 0)).toBe(8);
  });

  it('maps an intraday anchor back to its day on the daily chart', () => {
    expect(findDisplayBarIndexForTimestamp(daily, dayTwo[3].timestamp, 0)).toBe(1);
    expect(findDisplayBarIndexForTimestamp(daily, dayOne[0].timestamp, 0)).toBe(0);
  });

  it('carries a line drawn on the daily chart to the intraday chart and back', () => {
    const line = {
      id: 'v', kind: 'vline', barIndex: 1, color: '#fff', lineWidth: 1, lineStyle: 'solid', locked: false, paneId: 'price',
    } as unknown as ChartDrawing;
    const onIntraday = remapDrawingsAcrossTimeframe([line], daily, intraday)[0];
    expect(onIntraday).toMatchObject({ barIndex: 5, anchorTimestamp: daily[1].timestamp });
    const onDaily = remapDrawingsAcrossTimeframe([onIntraday], intraday, daily)[0];
    expect(onDaily).toMatchObject({ barIndex: 1 });
  });
});
