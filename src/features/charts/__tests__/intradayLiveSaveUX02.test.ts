import { describe, expect, it, vi } from 'vitest';
import type { ChartDrawing, ChartTimeframe } from '@/engine/types';
import { createChartIntradayController } from '@/features/charts/chartIntradayBarsService';
import { applyEodResultToTab } from '@/features/charts/chartInstrumentHydrationService';
import { createBlankChartTab } from '@/features/charts/chartTabWorkspaceService';
import type { EodDataResult, IntradayHistoryBar, IntradayHistoryInput, IntradayHistoryResult } from '@/platform';
import type { ChartStoreState, ChartTabState } from '@/store/chartStoreTypes';

const STOCK = { symbol: 'TEST', exchange: 'NSE' };
const START = Date.UTC(2026, 11, 24, 3, 45);

function bar(index: number, close = 100 + index, startMs = START + index * 60_000): IntradayHistoryBar {
  return {
    startUs: startMs * 1_000, endUs: startMs * 1_000 + 60_000_000, open: 100, high: close + 1, low: 99, close,
    volume: 10, openInterest: 0, tradeCount: 1, flags: 0,
  } as IntradayHistoryBar;
}

const range = (count: number, from = 0) => Array.from({ length: count }, (_, index) => bar(from + index));

/** A chart store with one tab, over a stock whose stored bars can grow. Pages are cut as the backend cuts them. */
function setup(stored: IntradayHistoryBar[], options: { pageBars?: number; tab?: Partial<ChartTabState> } = {}) {
  const store = { bars: stored, fails: false };
  let gate: Promise<void> | null = null;
  const getIntradayHistory = vi.fn(async (input: IntradayHistoryInput) => {
    const answer = [...store.bars];
    if (gate) await gate;
    if (store.fails) throw new Error('The store is busy.');
    const end = input.before === undefined ? answer.length : Number(input.before);
    const start = Math.max(0, end - (options.pageBars ?? 4_096));
    return {
      version: 1, bars: answer.slice(start, end), finestTimeFrame: '1t',
      historyPage: { version: 1, nextBefore: start === 0 ? null : String(start) },
    } as unknown as IntradayHistoryResult;
  });
  let state = {
    chartTabs: [{ ...createBlankChartTab(1), id: 'tab-1', instrument: STOCK, timeframe: '1m', ...options.tab }],
    snapshot: null,
  } as unknown as ChartStoreState;
  const controller = createChartIntradayController({
    getApi: () => ({ getIntradayHistory }),
    getState: () => state,
    setState: (updater) => { state = { ...state, ...updater(state) }; },
  });
  const settle = async () => { for (let turn = 0; turn < 60; turn += 1) await Promise.resolve(); };
  return {
    store,
    controller,
    getIntradayHistory,
    settle,
    tab: () => state.chartTabs[0],
    change: (next: Partial<ChartTabState>) => {
      state = { ...state, chartTabs: [{ ...state.chartTabs[0], ...next }] };
    },
    hold: () => {
      let release!: () => void;
      gate = new Promise((resolve) => { release = resolve; });
      return () => { gate = null; release(); };
    },
    save: async (bars: IntradayHistoryBar[]) => {
      store.bars = bars;
      controller.refreshIntradayCharts();
      await settle();
    },
  };
}

const closes = (tab: ChartTabState) => tab.displayBars.map((item) => item.close);

describe('UX-02 a save of the live feed keeps the chart where it is', () => {
  it.each<ChartTimeframe>(['1t', '100t', '30s', '1m', '5m', '7m', '1h', '4h', '10r'])(
    'keeps the zoom and the place on %s, and never shows an empty chart',
    async (timeframe) => {
      const chart = setup(range(500), { tab: { timeframe } });
      await chart.controller.ensureIntradayBars('tab-1');
      chart.change({ viewport: { startIndex: 100.5, endIndex: 160.25 } });
      const release = chart.hold();
      chart.store.bars = range(503);
      chart.controller.refreshIntradayCharts();
      await chart.settle();
      expect(chart.tab().displayBars).toHaveLength(500);
      release();
      await chart.settle();
      expect(chart.tab().displayBars).toHaveLength(503);
      expect(chart.tab().viewport).toEqual({ startIndex: 100.5, endIndex: 160.25 });
    },
  );

  it('goes along with the newest bar when the chart shows it, with the same zoom', async () => {
    const chart = setup(range(500));
    await chart.controller.ensureIntradayBars('tab-1');
    const before = chart.tab().viewport;
    await chart.save(range(502));
    expect(chart.tab().viewport).toEqual({ startIndex: before.startIndex + 2, endIndex: before.endIndex + 2 });
  });

  it('takes in the newest bar as it grows', async () => {
    const chart = setup(range(300));
    await chart.controller.ensureIntradayBars('tab-1');
    const before = chart.tab();
    await chart.save([...range(299), bar(299, 555)]);
    expect(chart.tab().displayBars).toHaveLength(300);
    expect(chart.tab().displayBars.at(-1)!.close).toBe(555);
    expect(chart.tab().viewport).toEqual(before.viewport);
    // The bars before it are the same objects.
    expect(chart.tab().displayBars[298]).toBe(before.displayBars[298]);
  });

  it('leaves the chart of a symbol without new ticks untouched', async () => {
    const chart = setup(range(300));
    await chart.controller.ensureIntradayBars('tab-1');
    const before = chart.tab();
    await chart.save(range(300));
    expect(chart.getIntradayHistory).toHaveBeenCalledTimes(2);
    expect(chart.tab()).toBe(before);
  });

  it('keeps the older pages that were loaded, and goes on loading older ones', async () => {
    const chart = setup(range(1_000), { pageBars: 200 });
    await chart.controller.ensureIntradayBars('tab-1');
    chart.change({ viewport: { startIndex: 10, endIndex: 60 } });
    await chart.controller.loadOlderIntradayBars('tab-1');
    expect(chart.tab().displayBars).toHaveLength(400);
    await chart.save(range(1_005));
    expect(chart.tab().displayBars).toHaveLength(405);
    expect(chart.tab().viewport).toEqual({ startIndex: 210, endIndex: 260 });
    expect(chart.tab().intraday!.nextBefore).toBe('600');
    expect(chart.tab().displayBars[0].olderBarsNotLoaded).toBe(true);
    chart.change({ viewport: { startIndex: 0, endIndex: 50 } });
    await chart.controller.loadOlderIntradayBars('tab-1');
    expect(chart.tab().displayBars).toHaveLength(605);
    expect(chart.tab().displayBars.map((item) => item.timestamp)).toEqual(range(605, 400).map((item) => item.startUs / 1_000));
  });

  it('reads back until it meets the bars it holds when many came at once', async () => {
    const chart = setup(range(300), { pageBars: 200 });
    await chart.controller.ensureIntradayBars('tab-1');
    chart.change({ viewport: { startIndex: 120, endIndex: 150 } });
    await chart.save(range(900));
    expect(chart.tab().displayBars.map((item) => item.timestamp)).toEqual(range(800, 100).map((item) => item.startUs / 1_000));
    expect(chart.tab().viewport).toEqual({ startIndex: 120, endIndex: 150 });
  });

  it('loses and doubles no bar when several begin in one millisecond', async () => {
    const ticks = Array.from({ length: 300 }, (_, index) => bar(index, 100 + index, START + Math.floor(index / 7)));
    const chart = setup(ticks.slice(0, 290), { pageBars: 100, tab: { timeframe: '1t' } });
    await chart.controller.ensureIntradayBars('tab-1');
    for (const count of [291, 295, 300]) {
      await chart.save(ticks.slice(0, count));
      expect(closes(chart.tab())).toEqual(ticks.slice(190, count).map((item) => item.close));
    }
  });

  it('stays on the same time when a late trade adds a bar in the middle', async () => {
    const all = range(500);
    const chart = setup(all.filter((_, index) => index !== 50));
    await chart.controller.ensureIntradayBars('tab-1');
    chart.change({ viewport: { startIndex: 100, endIndex: 160 } });
    const shown = chart.tab().displayBars[100].timestamp;
    await chart.save(all);
    expect(chart.tab().displayBars).toHaveLength(500);
    expect(chart.tab().viewport.startIndex).toBe(101);
    expect(chart.tab().displayBars[101].timestamp).toBe(shown);
  });

  it('keeps drawings on their bars, and the selected one selected', async () => {
    const chart = setup(range(500));
    await chart.controller.ensureIntradayBars('tab-1');
    const line = {
      id: 'line-1', kind: 'trendline', startIndex: 110, endIndex: 140, startPrice: 1, endPrice: 2,
      startTimestamp: START + 110 * 60_000, endTimestamp: START + 140 * 60_000,
    } as unknown as ChartDrawing;
    chart.change({ drawings: [line], selectedDrawingId: 'line-1', viewport: { startIndex: 100, endIndex: 160 } });
    await chart.save(range(510));
    expect(chart.tab().drawings[0]).toMatchObject({ id: 'line-1', startIndex: 110, endIndex: 140 });
    expect(chart.tab().selectedDrawingId).toBe('line-1');
  });

  it('keeps the chart when the read fails, and takes in the bars at the next save', async () => {
    const chart = setup(range(300));
    await chart.controller.ensureIntradayBars('tab-1');
    const before = chart.tab();
    chart.store.fails = true;
    await chart.save(range(301));
    expect(chart.tab()).toBe(before);
    chart.store.fails = false;
    await chart.save(range(302));
    expect(chart.tab().displayBars).toHaveLength(302);
  });

  it('reads once more when the feed saves while the bars are being read', async () => {
    const chart = setup(range(300));
    await chart.controller.ensureIntradayBars('tab-1');
    const release = chart.hold();
    chart.store.bars = range(301);
    chart.controller.refreshIntradayCharts();
    await chart.settle();
    chart.store.bars = range(303);
    chart.controller.refreshIntradayCharts();
    chart.controller.refreshIntradayCharts();
    release();
    await chart.settle();
    expect(chart.tab().displayBars).toHaveLength(303);
    expect(chart.getIntradayHistory).toHaveBeenCalledTimes(3);
  });

  it('takes in a save that came while the chart was still opening', async () => {
    const chart = setup(range(300));
    const release = chart.hold();
    const opening = chart.controller.ensureIntradayBars('tab-1');
    await chart.settle();
    chart.store.bars = range(301);
    chart.controller.refreshIntradayCharts();
    release();
    await opening;
    await chart.settle();
    expect(chart.tab().displayBars).toHaveLength(301);
  });

  it('drops the bars when another time frame was picked meanwhile', async () => {
    const chart = setup(range(300));
    await chart.controller.ensureIntradayBars('tab-1');
    const release = chart.hold();
    chart.store.bars = range(301);
    chart.controller.refreshIntradayCharts();
    chart.change({ timeframe: '5m' });
    const before = chart.tab();
    release();
    await chart.settle();
    expect(chart.tab()).toBe(before);
  });

  it('has a chart without bars read from the start, and an import does so for every chart', async () => {
    const empty = setup([]);
    await empty.controller.ensureIntradayBars('tab-1');
    empty.store.bars = range(3);
    empty.controller.refreshIntradayCharts();
    expect(empty.tab().intraday).toBeNull();
    const chart = setup(range(300));
    await chart.controller.ensureIntradayBars('tab-1');
    chart.controller.reloadIntradayCharts();
    expect(chart.tab().displayBars).toEqual([]);
  });
});

describe('UX-02 the daily bars that a save has read again', () => {
  const daily = {
    requestedSymbol: 'TEST', requestedExchange: 'NSE', adjusted: true, includeDividendAdjustments: false,
    includeRightsAdjustments: false, instrument: { ...STOCK, name: 'Test' },
    bars: [{ date: '2026-12-24', open: 1, high: 1, low: 1, close: 1, volume: 1 }], events: [],
  } as unknown as EodDataResult;

  it('reach the tab without a change of the intraday chart', async () => {
    const chart = setup(range(300));
    await chart.controller.ensureIntradayBars('tab-1');
    chart.change({ viewport: { startIndex: 100.4, endIndex: 160.9 }, selectedDrawingId: 'line-1' });
    const before = chart.tab();
    const after = applyEodResultToTab(before, STOCK, daily, true);
    expect(after.rawBars.map((item) => item.date)).toEqual(['2026-12-24']);
    expect(after.loadedAdjusted).toBe(true);
    expect(after.displayBars).toBe(before.displayBars);
    expect(after.viewport).toBe(before.viewport);
    expect(after.selectedDrawingId).toBe('line-1');
  });

  it('change a daily chart, and an intraday chart of another symbol, as before', async () => {
    const chart = setup(range(300));
    await chart.controller.ensureIntradayBars('tab-1');
    const other = { symbol: 'OTHER', exchange: 'NSE' };
    const moved = applyEodResultToTab(chart.tab(), other, { ...daily, instrument: { ...other, name: null } } as unknown as EodDataResult, true);
    expect(moved.instrument).toEqual(other);
    expect(moved.displayBars).toEqual([]);
    expect(applyEodResultToTab({ ...chart.tab(), timeframe: 'D' }, STOCK, daily, true).displayBars).toHaveLength(1);
  });
});
