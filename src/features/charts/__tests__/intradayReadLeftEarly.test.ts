import { describe, expect, it } from 'vitest';
import type { OHLCBar } from '@/engine/types';
import {
  createChartIntradayController,
  needsIntradayLoad,
  wantsOlderIntradayBars,
} from '@/features/charts/chartIntradayBarsService';
import { applyTimeframeToTab, setTabChartType } from '@/features/charts/chartTabStateMutationService';
import { createBlankChartTab } from '@/features/charts/chartTabWorkspaceService';
import type { IntradayHistoryBar, IntradayHistoryInput, IntradayHistoryResult } from '@/platform';
import type { ChartStoreState, ChartTabState } from '@/store/chartStoreTypes';

// A chart that left its time frame or chart type while its bars were read. The page is dropped when
// it comes, and the chart must ask again when it comes back. Before, it stayed on "Loading 5m bars".

const daily: OHLCBar[] = [1, 2, 5].map((day) => ({
  date: `2026-10-0${day}`, timestamp: new Date(2026, 9, day).getTime(), open: 10, high: 12, low: 9, close: 11, volume: 1,
}));

function historyBar(minute: number): IntradayHistoryBar {
  const startUs = new Date(2026, 9, 5, 9, 15 + minute).getTime() * 1_000;
  return {
    startUs, endUs: startUs + 60_000_000, open: 10, high: 12, low: 9, close: 11, volume: 3, openInterest: 0, tradeCount: 2, flags: 0,
  } as IntradayHistoryBar;
}

const answer = (bars: IntradayHistoryBar[], nextBefore: string | null = null) => ({
  version: 1, bars, finestTimeFrame: '1t', historyPage: { version: 1, nextBefore, stoppedBy: nextBefore === null ? 'end' : 'bars' },
}) as unknown as IntradayHistoryResult;

/** A chart with the real controller, and a backend that answers when the test says so. */
function harness(timeframe: ChartTabState['timeframe']) {
  const chart: ChartTabState = {
    ...createBlankChartTab(1), id: 'c1', instrument: { symbol: 'NIFTY', exchange: 'NSE' }, timeframe, rawBars: daily, displayBars: [],
  };
  let state = { chartTabs: [chart] } as unknown as ChartStoreState;
  const reads: Array<{ input: IntradayHistoryInput; answer: (result: IntradayHistoryResult) => void; fail: (error: Error) => void }> = [];
  const controller = createChartIntradayController({
    getApi: () => ({
      getIntradayHistory: (input: IntradayHistoryInput) => new Promise<IntradayHistoryResult>((resolve, reject) => {
        reads.push({ input, answer: resolve, fail: reject });
      }),
    }),
    getState: () => state,
    setState: (updater) => {
      state = { ...state, ...updater(state) };
    },
  });
  const tab = () => state.chartTabs[0]!;
  const change = (make: (current: ChartTabState) => ChartTabState) => {
    state = { ...state, chartTabs: [make(tab())] };
  };
  return { controller, reads, tab, change };
}

describe('a chart that was left while its first bars were read', () => {
  it('reads them again when the page came while it was on another time frame', async () => {
    const h = harness('5m');
    const first = h.controller.ensureIntradayBars('c1');
    h.change((tab) => applyTimeframeToTab(tab, 'D'));
    h.reads[0]!.answer(answer([historyBar(0)]));
    await first;
    expect(h.tab().displayBars).toEqual(daily);

    h.change((tab) => applyTimeframeToTab(tab, '5m'));
    expect(needsIntradayLoad(h.tab())).toBe(true);
    const second = h.controller.ensureIntradayBars('c1');
    h.reads[1]!.answer(answer([historyBar(0), historyBar(5)]));
    await second;

    expect(h.tab().intraday?.status).toBe('ready');
    expect(h.tab().displayBars).toHaveLength(2);
  });

  it('reads them again when the read failed while it was on another time frame', async () => {
    const h = harness('5m');
    const first = h.controller.ensureIntradayBars('c1');
    h.change((tab) => applyTimeframeToTab(tab, 'D'));
    h.reads[0]!.fail(new Error('no answer'));
    await first;

    h.change((tab) => applyTimeframeToTab(tab, '5m'));

    expect(needsIntradayLoad(h.tab())).toBe(true);
  });

  it('takes the page that comes after the return, without a second read', async () => {
    const h = harness('5m');
    const first = h.controller.ensureIntradayBars('c1');
    h.change((tab) => applyTimeframeToTab(tab, 'D'));
    h.change((tab) => applyTimeframeToTab(tab, '5m'));
    expect(needsIntradayLoad(h.tab())).toBe(false);

    h.reads[0]!.answer(answer([historyBar(0), historyBar(5)]));
    await first;

    expect(h.tab().displayBars).toHaveLength(2);
    expect(h.reads).toHaveLength(1);
  });

  it('reads them again after Renko made from every price, which has bars of its own', async () => {
    const h = harness('5s');
    const first = h.controller.ensureIntradayBars('c1');
    h.change((tab) => setTabChartType(tab, 'renko'));
    expect(needsIntradayLoad(h.tab())).toBe(true);
    h.reads[0]!.answer(answer([historyBar(0)]));
    await first;

    h.change((tab) => setTabChartType(tab, 'candles'));

    expect(needsIntradayLoad(h.tab())).toBe(true);
  });

  it('leaves the read of another time frame alone', async () => {
    const h = harness('5m');
    const first = h.controller.ensureIntradayBars('c1');
    h.change((tab) => applyTimeframeToTab(tab, '15m'));
    const second = h.controller.ensureIntradayBars('c1');
    h.reads[0]!.answer(answer([historyBar(0)]));
    await first;
    expect(h.tab().intraday).toMatchObject({ status: 'loading' });
    expect(h.tab().intraday?.key).toContain('15m');

    h.reads[1]!.answer(answer([historyBar(0), historyBar(15)]));
    await second;

    expect(h.tab().displayBars).toHaveLength(2);
  });
});

describe('a chart that was left while older bars were read', () => {
  it.each(['answer', 'error'] as const)('goes on reading older bars after an %s that came meanwhile', async (end) => {
    const h = harness('5m');
    const first = h.controller.ensureIntradayBars('c1');
    h.reads[0]!.answer(answer([historyBar(60), historyBar(65)], 'older'));
    await first;
    expect(wantsOlderIntradayBars(h.tab())).toBe(true);
    const older = h.controller.loadOlderIntradayBars('c1');
    expect(h.tab().intraday?.loadingOlder).toBe(true);
    h.change((tab) => applyTimeframeToTab(tab, 'D'));
    if (end === 'answer') h.reads[1]!.answer(answer([historyBar(0)]));
    else h.reads[1]!.fail(new Error('no answer'));
    await older;

    h.change((tab) => applyTimeframeToTab(tab, '5m'));

    // The bars that were there are shown at once, and the older ones are asked for again.
    expect(h.tab().displayBars).toHaveLength(2);
    expect(needsIntradayLoad(h.tab())).toBe(false);
    expect(wantsOlderIntradayBars(h.tab())).toBe(true);
  });
});
