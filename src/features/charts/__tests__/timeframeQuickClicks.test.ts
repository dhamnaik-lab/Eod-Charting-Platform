import { describe, expect, it } from 'vitest';
import type { ChartTimeframe } from '@/engine/types';
import { createBlankChartTab } from '@/features/charts/chartTabWorkspaceService';
import { createTimeframeGate } from '@/features/charts/timeframeGate';
import type { ChartStoreState } from '@/store/chartStoreTypes';

// An intraday time frame waits for the answer whether the symbol has the data; day and longer do not.
// A click on 5m and then on D at once left the chart on 5m: the answer to the first click came last.

/** The choice of a time frame over two charts of their own tabs. The test gives each answer. */
function harness(start: ChartTimeframe = 'D') {
  const chart = (id: string, symbol: string) => ({
    ...createBlankChartTab(1), id, instrument: { symbol, exchange: 'XCH' }, requestedInstrument: { symbol, exchange: 'XCH' }, timeframe: start,
  });
  let state = {
    chartTabs: [chart('a', 'ABC'), chart('b', 'XYZ')], activeChartTabId: 'a', snapshot: { activeDatabasePath: 'db' },
  } as unknown as ChartStoreState;
  const answers: Array<(finestTimeFrame: '1t' | '1m' | null) => void> = [];
  const choose = createTimeframeGate({
    getApi: () => ({
      getIntradayCoverage: () => new Promise((resolve) => {
        answers.push((finestTimeFrame) => resolve({ finestTimeFrame } as never));
      }),
    }) as never,
    getState: () => state,
    setTimeframe: (timeframe) => {
      state = { ...state, chartTabs: state.chartTabs.map((tab) => (tab.id === state.activeChartTabId ? { ...tab, timeframe } : tab)) };
    },
  });
  return {
    choose, answers,
    select: (activeChartTabId: string) => { state = { ...state, activeChartTabId }; },
    timeframes: () => state.chartTabs.map(({ timeframe }) => timeframe),
  };
}

describe('time frames chosen quickly one after another', () => {
  it.each(['D', 'W'] as const)('5m and then %s at once ends on the last one', async (last) => {
    const h = harness();
    const first = h.choose('5m');
    expect(await h.choose(last)).toBe(true);

    h.answers[0]!('1m');

    expect(await first).toBe(false);
    expect(h.timeframes()[0]).toBe(last);
  });

  it('5m and then 15m end on 15m, also when the answer for 5m comes last', async () => {
    const h = harness();
    const first = h.choose('5m');
    const second = h.choose('15m');

    h.answers[1]!('1m');
    expect(await second).toBe(true);
    h.answers[0]!('1m');

    expect(await first).toBe(false);
    expect(h.timeframes()[0]).toBe('15m');
  });

  it('D and then 5m end on 5m', async () => {
    const h = harness('W');
    await h.choose('D');
    const last = h.choose('5m');
    h.answers[0]!('1m');

    expect(await last).toBe(true);
    expect(h.timeframes()[0]).toBe('5m');
  });

  it('a later choice without data takes nothing away from the one before', async () => {
    const h = harness();
    const first = h.choose('5m');
    const withoutTicks = h.choose('100t');

    h.answers[1]!('1m');
    expect(await withoutTicks).toBe(false);
    h.answers[0]!('1m');

    expect(await first).toBe(true);
    expect(h.timeframes()[0]).toBe('5m');
  });

  it('a choice on another chart does not count for this one', async () => {
    const h = harness();
    const first = h.choose('5m');
    h.select('b');
    await h.choose('W');
    h.select('a');

    h.answers[0]!('1m');

    expect(await first).toBe(true);
    expect(h.timeframes()).toEqual(['5m', 'W']);
  });
});
