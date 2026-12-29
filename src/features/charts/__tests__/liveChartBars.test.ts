import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createChartIntradayController } from '@/features/charts/chartIntradayBarsService';
import { createBlankChartTab } from '@/features/charts/chartTabWorkspaceService';
import { followLiveCharts, useLivePricesStore, withLivePrice } from '@/features/intraday/liveCharts';
import type { IntradayHistoryBar, IntradayHistoryResult, LiveFeedStatus } from '@/platform';
import type { ChartStoreState, ChartTabState } from '@/store/chartStoreTypes';

const STOCK = { symbol: 'TEST', exchange: 'NSE' };
const START = Date.UTC(2026, 11, 24, 3, 45);

function bar(index: number, close = 100 + index): IntradayHistoryBar {
  const startUs = (START + index * 60_000) * 1_000;
  return {
    startUs, endUs: startUs + 60_000_000, open: 100, high: close + 1, low: 99, close,
    volume: 10, openInterest: 0, tradeCount: 1, flags: 0,
  } as IntradayHistoryBar;
}

const page = (bars: IntradayHistoryBar[]) => ({
  version: 1, bars, finestTimeFrame: '1t', historyPage: { version: 1, nextBefore: null },
}) as unknown as IntradayHistoryResult;

async function setup(stored: IntradayHistoryBar[], tab: Partial<ChartTabState> = {}) {
  const store = { stored, live: null as IntradayHistoryBar[] | null };
  let gate: Promise<void> | null = null;
  const getLiveChartBars = vi.fn(async () => {
    const answer = store.live;
    if (gate) await gate;
    return answer && page([...answer]);
  });
  let shown = new Set(['tab-1']);
  let state = {
    chartTabs: [{ ...createBlankChartTab(1), id: 'tab-1', instrument: STOCK, timeframe: '1m', ...tab }],
    snapshot: { activeDatabasePath: 'E:\\Live' },
  } as unknown as ChartStoreState;
  let quiet = 0;
  const controller = createChartIntradayController({
    getApi: () => ({ getIntradayHistory: async () => page([...store.stored]), getLiveChartBars }),
    getState: () => state,
    setState: (updater) => { state = { ...state, ...updater(state) }; },
    getShownTabIds: () => shown,
    whileLive: (apply) => { quiet += 1; apply(); },
  });
  const settle = async () => { for (let turn = 0; turn < 60; turn += 1) await Promise.resolve(); };
  await controller.ensureIntradayBars('tab-1');
  return {
    store, controller, getLiveChartBars, settle,
    tab: () => state.chartTabs[0]!,
    closes: () => state.chartTabs[0]!.displayBars.map((one) => one.close),
    quiet: () => quiet,
    show: (ids: string[]) => { shown = new Set(ids); },
    change: (next: Partial<ChartTabState>) => { state = { ...state, chartTabs: [{ ...state.chartTabs[0]!, ...next }] }; },
    price: async (live: IntradayHistoryBar[]) => { store.live = live; controller.followLiveCharts(); await settle(); },
    hold: () => {
      let release!: () => void;
      gate = new Promise((resolve) => { release = resolve; });
      return () => { gate = null; release(); };
    },
  };
}

describe('a chart that moves with each price', () => {
  it('changes its newest bar and adds new ones, and keeps the older bars as they are', async () => {
    const chart = await setup([bar(0), bar(1), bar(2)]);
    const older = chart.tab().displayBars[0];
    await chart.price([bar(1), bar(2, 150)]);
    expect(chart.closes()).toEqual([100, 101, 150]);
    await chart.price([bar(1), bar(2, 151), bar(3, 152)]);
    expect(chart.closes()).toEqual([100, 101, 151, 152]);
    expect(chart.tab().displayBars[0]).toBe(older);
    expect(chart.tab().displayBars[3]!.volume).toBe(10);
    // It is no change of the workspace.
    expect(chart.quiet()).toBe(2);
    // Without news it is not drawn again.
    const before = chart.tab();
    await chart.price([bar(1), bar(2, 151), bar(3, 152)]);
    expect(chart.tab()).toBe(before);
  });

  it('keeps the bar under the pointer and the drawings while only the newest bar moves', async () => {
    const chart = await setup([bar(0), bar(1)]);
    const drawings = chart.tab().drawings;
    chart.change({ hoverBar: chart.tab().displayBars[1]! });
    await chart.price([bar(1, 140)]);
    expect(chart.tab().hoverBar?.close).toBe(140);
    expect(chart.tab().drawings).toBe(drawings);
  });

  it('does not go back to the last save when it reads the stored bars', async () => {
    const chart = await setup([bar(0), bar(1)]);
    await chart.price([bar(1, 120), bar(2, 130)]);
    chart.store.stored = [bar(0), bar(1, 110)];
    chart.controller.refreshIntradayCharts();
    await chart.settle();
    expect(chart.closes()).toEqual([100, 120, 130]);
    // After the feed, the stored bars are the whole truth.
    chart.controller.endLiveCharts();
    chart.store.stored = [bar(0), bar(1, 121), bar(2, 131)];
    chart.controller.refreshIntradayCharts();
    await chart.settle();
    expect(chart.closes()).toEqual([100, 121, 131]);
  });

  it('asks once at a time, only for a chart on screen, and drops an answer for another time frame', async () => {
    const chart = await setup([bar(0), bar(1)]);
    const release = chart.hold();
    await chart.price([bar(1, 140)]);
    await chart.price([bar(1, 141)]);
    expect(chart.getLiveChartBars).toHaveBeenCalledTimes(1);
    chart.change({ timeframe: '5m' });
    release();
    await chart.settle();
    expect(chart.tab().displayBars[1]!.close).toBe(101);
    chart.change({ timeframe: '1m' });
    chart.show([]);
    await chart.price([bar(1, 142)]);
    expect(chart.getLiveChartBars).toHaveBeenCalledTimes(1);
  });
});

describe('the Watchlist panel', () => {
  beforeEach(() => useLivePricesStore.setState({ prices: new Map() }));

  it('shows the live price as the close of its day', () => {
    const live = { price: 105, day: '2026-12-29' };
    expect(withLivePrice({ closes: [100, 101], lastDate: '2026-12-29' }, live)).toEqual({ closes: [100, 105], lastDate: '2026-12-29' });
    expect(withLivePrice({ closes: [100, 101], lastDate: '2026-12-28' }, live)).toEqual({ closes: [100, 101, 105], lastDate: '2026-12-29' });
    const row = { closes: [100, 101], lastDate: '2026-12-30' };
    expect(withLivePrice(row, live)).toBe(row);
    expect(withLivePrice(row, undefined)).toBe(row);
  });

  it('asks for prices once a second while a feed runs, and forgets them at its end', async () => {
    let hear!: (status: LiveFeedStatus) => void;
    let time = 0;
    const getLiveSymbolPrices = vi.fn(async () => [
      { exchange: 'NSE', symbol: 'TCS', price: '2490.5', timeUs: new Date(2026, 11, 29, 11).getTime() * 1_000 },
    ]);
    const charts = { followLiveCharts: vi.fn(), endLiveCharts: vi.fn() };
    followLiveCharts({ onLiveFeedStatus: (callback) => { hear = callback; return () => {}; }, getLiveSymbolPrices }, charts, () => time);
    const say = async (state: string) => {
      hear({ state } as LiveFeedStatus);
      for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    };
    for (time = 0; time <= 1_000; time += 250) await say('connected');
    expect(charts.followLiveCharts).toHaveBeenCalledTimes(5);
    expect(getLiveSymbolPrices).toHaveBeenCalledTimes(2);
    expect(useLivePricesStore.getState().prices.get('NSE:TCS')).toEqual({ price: 2490.5, day: '2026-12-29' });
    await say('stopped');
    expect(charts.endLiveCharts).toHaveBeenCalledTimes(1);
    expect(useLivePricesStore.getState().prices.size).toBe(0);
  });
});
