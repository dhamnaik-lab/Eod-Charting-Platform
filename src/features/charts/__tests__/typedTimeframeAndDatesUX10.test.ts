import { describe, expect, it, vi } from 'vitest';
import type { OHLCBar } from '@/engine/types';
import type { ChartTabState } from '@/store/chartStoreTypes';
import {
  chartDateRanges,
  firstBarOnOrAfter,
  goToChartDate,
  monthsBefore,
  rangeStartIndex,
  showChartDateRange,
  type ChartDateHandle,
} from '../chartDateNavigation';
import {
  CHART_TIMEFRAME_PREFERENCES_KEY,
  readChartTimeframePreferences,
  seedFirstRunChartTimeframes,
} from '../chartTimeFrameMenu';
import { createBlankChartTab, createChartTabWorkspaceState } from '../chartTabWorkspaceService';
import { typedTimeframeHint, typedTimeframeOf, typedTimeframeStep } from '../typedTimeframe';

const typed = (...keys: string[]) => {
  let text = '';
  for (const key of keys) {
    const step = typedTimeframeStep(text, key);
    if (step.kind === 'typing') text = step.text;
    else return step;
  }
  return { kind: 'typing', text };
};

describe('UX-10: a time frame typed on the chart', () => {
  it('takes a number as minutes, and a letter as its unit', () => {
    expect(typed('5', 'Enter')).toEqual({ kind: 'chosen', timeframe: '5m' });
    expect(typed('6', '0', 'Enter')).toEqual({ kind: 'chosen', timeframe: '1h' });
    expect(typed('2', 'h', 'Enter')).toEqual({ kind: 'chosen', timeframe: '2h' });
    expect(typed('1', 'd', 'Enter')).toEqual({ kind: 'chosen', timeframe: 'D' });
    expect(typedTimeframeOf('3m')).toBe('3m');
    expect(typed('3', 'Shift', 'M', 'Enter')).toEqual({ kind: 'chosen', timeframe: 'Q' });
    expect(typedTimeframeHint('5')).toContain('Press Enter');
  });

  it('leaves 0 and the letters to their own shortcuts until a digit is typed', () => {
    for (const key of ['0', 'D', 'h', 'Enter', 'Escape', 'Backspace', 'ArrowLeft', 'Delete']) {
      expect(typedTimeframeStep('', key)).toEqual({ kind: 'ignored' });
    }
    expect(typed('1', '0')).toEqual({ kind: 'typing', text: '10' });
  });

  it('can be corrected, given up, or left by an arrow key', () => {
    expect(typed('1', '5', 'Backspace')).toEqual({ kind: 'typing', text: '1' });
    expect(typed('1', 'Backspace')).toEqual({ kind: 'cancelled' });
    expect(typed('1', '5', 'Escape')).toEqual({ kind: 'cancelled' });
    expect(typed('1', 'ArrowLeft')).toEqual({ kind: 'ignored' });
  });

  it('stays open and says so when there is no such time frame', () => {
    expect(typed('9', '9', '9', '9', '9', 'Enter')).toEqual({ kind: 'typing', text: '99999' });
    expect(typedTimeframeHint('99999')).toBe('No such time frame.');
    // A letter that is no unit changes nothing, and does not pick a drawing tool.
    expect(typed('5', 'v')).toEqual({ kind: 'typing', text: '5' });
  });
});

const bar = (date: string): OHLCBar => ({ date, open: 1, high: 1, low: 1, close: 1, volume: 1 }) as OHLCBar;
const days = (from: string, count: number): OHLCBar[] =>
  Array.from({ length: count }, (_, index) =>
    bar(new Date(Date.parse(`${from}T00:00:00Z`) + index * 86_400_000).toISOString().slice(0, 10)));

describe('UX-10: the date buttons', () => {
  it('offers ranges that fit the time frame', () => {
    expect(chartDateRanges('5m')).toEqual(['1D', '5D', '1M', 'All']);
    expect(chartDateRanges('D')).toContain('1Y');
    expect(chartDateRanges('D')).not.toContain('1D');
    expect(chartDateRanges('M')).toEqual(['5Y', 'All']);
  });

  it('counts months by the calendar', () => {
    expect(monthsBefore('2026-03-31', 1)).toBe('2026-02-28');
    expect(monthsBefore('2026-01-15', 1)).toBe('2025-12-15');
    expect(monthsBefore('2024-02-29', 12)).toBe('2023-02-28');
    expect(monthsBefore('2026-12-24', 60)).toBe('2021-12-24');
  });

  it('finds the first bar of a range, and says when the bars do not reach back that far', () => {
    const intraday = ['2026-12-22', '2026-12-23', '2026-12-24'].flatMap((day) =>
      ['09:15:00', '09:20:00', '09:25:00'].map((time) => bar(`${day} ${time}`)));
    expect(rangeStartIndex(intraday, '1D')).toBe(6);
    expect(rangeStartIndex(intraday, '5D')).toBeNull();
    expect(rangeStartIndex(intraday, 'All')).toBe(0);
    expect(rangeStartIndex([], '1D')).toBeNull();
    const daily = days('2026-01-01', 200);
    expect(daily[rangeStartIndex(daily, '1M') ?? -1].date).toBe('2026-06-19');
    expect(rangeStartIndex(daily, '1Y')).toBeNull();
  });

  it('finds a day, or the next one that has a bar', () => {
    const bars = [bar('2026-12-22'), bar('2026-12-24'), bar('2026-12-28')];
    expect(firstBarOnOrAfter(bars, '2026-12-24')).toBe(1);
    expect(firstBarOnOrAfter(bars, '2026-12-25')).toBe(2);
    expect(firstBarOnOrAfter(bars, '2027-01-05')).toBe(2);
  });
});

/** A chart that reads one older day each time its view is put at the oldest bar. */
function chart(tab: Partial<ChartTabState>, olderDays: string[] = []) {
  const listeners = new Set<() => void>();
  let state = { chartTabs: [{ ...createBlankChartTab(1), id: 'a', instrument: { exchange: 'X', symbol: 'A' }, ...tab }] as ChartTabState[] };
  const views: Array<{ startIndex: number; endIndex: number }> = [];
  const put = (part: Partial<ChartTabState>) => {
    state = { chartTabs: [{ ...state.chartTabs[0], ...part }] };
    for (const listener of [...listeners]) listener();
  };
  const store: ChartDateHandle = {
    getState: () => ({
      ...state,
      syncViewport: (viewport) => {
        views.push(viewport);
        put({ viewport });
        const { intraday } = state.chartTabs[0];
        if (!intraday || intraday.nextBefore === null || intraday.loadingOlder || viewport.startIndex > 0) return;
        put({ intraday: { ...intraday, loadingOlder: true } });
        void Promise.resolve().then(() => {
          const day = olderDays.shift();
          const older = day ? [bar(`${day} 09:15:00`), bar(`${day} 09:20:00`)] : [];
          const bars = [...older, ...intraday.bars];
          put({ displayBars: bars, intraday: { ...intraday, bars, loadingOlder: false, nextBefore: olderDays.length > 0 ? 'x' : null } });
        });
      },
    }) as ReturnType<ChartDateHandle['getState']>,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return { store, views, tab: () => state.chartTabs[0], listeners, put };
}

const intradayTab = (day: string): Partial<ChartTabState> => {
  const bars = [bar(`${day} 09:15:00`), bar(`${day} 09:20:00`)];
  return {
    timeframe: '5m', displayBars: bars, viewport: { startIndex: 0, endIndex: 10 },
    intraday: { key: 'k', status: 'ready', bars, nextBefore: 'x', finestTimeFrame: '1m', message: null, loadingOlder: false },
  };
};

describe('UX-10: going back to days that are not loaded yet', () => {
  it('reads older pages until the day is there', async () => {
    const { store, tab, views, listeners } = chart(intradayTab('2026-12-24'), ['2026-12-23', '2026-12-22', '2026-12-21']);
    const result = await goToChartDate(store, 'a', '2026-12-22');
    expect(result).toEqual({ shown: true, onlyFrom: null });
    expect(tab().displayBars.some((item) => item.date.startsWith('2026-12-22'))).toBe(true);
    expect(views.at(-1)?.startIndex).toBe(0);
    expect(listeners.size).toBe(0);
  });

  it('shows the oldest day and names it when the data starts later', async () => {
    const { store } = chart(intradayTab('2026-12-24'), ['2026-12-23']);
    expect(await goToChartDate(store, 'a', '2020-01-01')).toEqual({ shown: true, onlyFrom: '2026-12-23' });
  });

  it('stops when the chart is changed meanwhile', async () => {
    const { store, put, views } = chart(intradayTab('2026-12-24'), ['2026-12-23', '2026-12-22']);
    const going = goToChartDate(store, 'a', '2020-01-01');
    put({ timeframe: '15m' });
    expect(await going).toEqual({ shown: false, onlyFrom: null });
    expect(views).toHaveLength(1);
  });

  it('shows a range up to the newest bar with the usual room after it', async () => {
    const bars = days('2026-01-01', 200);
    const { store, views } = chart({ timeframe: 'D', displayBars: bars });
    await showChartDateRange(store, 'a', '1M');
    const view = views.at(-1);
    expect(bars[view?.startIndex ?? -1].date).toBe('2026-06-19');
    expect(view?.endIndex).toBeGreaterThan(200);
    expect(await showChartDateRange(store, 'a', '5Y')).toEqual({ shown: true, onlyFrom: '2026-01-01' });
    expect(views.at(-1)?.startIndex).toBe(0);
  });
});

describe('UX-10: a new tab and a new install', () => {
  it('starts a new tab on the time frame it is given, and on daily without one', () => {
    expect(createChartTabWorkspaceState([createBlankChartTab(1)], '5m').chartTabs[1].timeframe).toBe('5m');
    expect(createChartTabWorkspaceState([createBlankChartTab(1)]).chartTabs[1].timeframe).toBe('D');
  });

  it('gives a new install intraday buttons, and never changes buttons that were chosen', () => {
    const kept = new Map<string, string>();
    const storage = {
      getItem: vi.fn((key: string) => kept.get(key) ?? null),
      setItem: vi.fn((key: string, value: string) => { kept.set(key, value); }),
    };
    expect(readChartTimeframePreferences(storage).favorites).toEqual(['D', 'W', 'M', 'Q', 'Y']);
    seedFirstRunChartTimeframes(storage);
    expect(readChartTimeframePreferences(storage).favorites).toEqual(['5m', '15m', '1h', 'D', 'W']);
    kept.set(CHART_TIMEFRAME_PREFERENCES_KEY, JSON.stringify({ favorites: ['D'], custom: [], collapsedGroups: [] }));
    seedFirstRunChartTimeframes(storage);
    expect(readChartTimeframePreferences(storage).favorites).toEqual(['D']);
  });
});
