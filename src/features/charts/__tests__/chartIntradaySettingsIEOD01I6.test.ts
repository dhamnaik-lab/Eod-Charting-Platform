import { beforeEach, describe, expect, it } from 'vitest';
import type { OHLCBar } from '@/engine/types';
import { aggregateBars } from '@/features/charts/chartDataUtils';
import { createChartIntradayController } from '@/features/charts/chartIntradayBarsService';
import { applyTimeframeToTab, regroupWeekChartOnTab } from '@/features/charts/chartTabStateMutationService';
import { createBlankChartTab } from '@/features/charts/chartTabWorkspaceService';
import { buildChartDisplayBars } from '@/features/charts/chartTypeTransformService';
import { createIntradayChartView } from '@/features/intraday/intradayChartView';
import { neutralIntradaySettings } from '@/features/intraday/intradaySettings';
import { loadIntradayViewSettings, resetIntradayViewSettings } from '@/features/intraday/intradayViewSettings';
import type {
  IntradayHistoryBar,
  IntradayHistoryInput,
  IntradayHistoryResult,
  IntradaySettingsInput,
  IntradaySettingsResult,
  IntradaySettingsValues,
} from '@/platform';
import type { ChartStoreState, ChartTabState } from '@/store/chartStoreTypes';

// IEOD-01 I6: what the Intraday settings change on a chart: the first day of
// the week on week charts, and the clock, day and session of intraday bars.

const BTC = { symbol: 'BTCUSD', exchange: 'CRYPTO' };

function dailyBar(date: string, close: number): OHLCBar {
  const [year, month, day] = date.split('-').map(Number);
  return {
    date, timestamp: new Date(year, month - 1, day).getTime(),
    open: close - 1, high: close + 2, low: close - 3, close, volume: 10,
  };
}

/** Every day from Thursday 1 January 2026, weekends included, closing at its day of the month. */
function januaryDays(count: number): OHLCBar[] {
  return Array.from({ length: count }, (_, index) =>
    dailyBar(`2026-01-${String(index + 1).padStart(2, '0')}`, index + 1));
}

const NEUTRAL: IntradaySettingsValues = {
  filtering: 'show24Hours', filterWeekends: false,
  daySessionStart: '00:00', daySessionEnd: '00:00', nightSessionStart: '00:00', nightSessionEnd: '00:00',
  dailyBarsUse: 'exchangeTime', firstDayOfWeek: 'monday', marketTimeZone: '+00:00',
  dailyChartsRead: 'dailyFileWhenPresent', barTimeShows: 'start',
};

function settingsApi(firstDayOfWeek: IntradaySettingsValues['firstDayOfWeek']) {
  return {
    getIntradaySettings: async (input: IntradaySettingsInput): Promise<IntradaySettingsResult> => ({
      version: 1, exchange: input.exchange ?? null, source: 'database',
      settings: { ...NEUTRAL, firstDayOfWeek }, exchangesWithOwnSettings: [], pcUtcOffsetMinutes: 0,
    }),
  };
}

describe('IEOD-01 I6 the first day of the week on week charts', () => {
  const days = januaryDays(13);

  it('leaves a week chart exactly as it was while the week begins on Monday', () => {
    const before = aggregateBars(days, 'W');
    expect(aggregateBars(days, 'W', 'monday')).toEqual(before);
    // Thursday 1 to Sunday 4, Monday 5 to Sunday 11, Monday 12 and Tuesday 13.
    expect(before.map((bar) => bar.close)).toEqual([4, 11, 13]);
    expect(aggregateBars(days, '2W', 'monday')).toEqual(aggregateBars(days, '2W'));
    expect(buildChartDisplayBars(days, 'W', 'candles', 1)).toEqual(before);
  });

  it('begins the week on the day the settings name', () => {
    expect(aggregateBars(days, 'W', 'sunday').map((bar) => bar.close)).toEqual([3, 10, 13]);
    expect(aggregateBars(days, 'W', 'saturday').map((bar) => bar.close)).toEqual([2, 9, 13]);
    expect(aggregateBars(days, 'W', 'thursday').map((bar) => bar.close)).toEqual([7, 13]);
    const sunday = aggregateBars(days, 'W', 'sunday');
    expect(sunday[1]).toMatchObject({ open: 3, close: 10, high: 12, low: 1, volume: 70 });
    expect(buildChartDisplayBars(days, 'W', 'candles', 1, undefined, 'sunday')).toEqual(sunday);
  });

  it('counts several weeks from the same first day', () => {
    expect(aggregateBars(days, '2W', 'monday').map((bar) => bar.close)).toEqual([11, 13]);
    expect(aggregateBars(days, '2W', 'sunday').map((bar) => bar.close)).toEqual([10, 13]);
  });

  it('changes no day, month, quarter or year chart', () => {
    for (const timeframe of ['D', '3D', 'M', '2M', 'Q', 'Y'] as const) {
      expect(aggregateBars(days, timeframe, 'sunday')).toEqual(aggregateBars(days, timeframe));
    }
  });
});

describe('IEOD-01 I6 an open week chart when the first day of the week changes', () => {
  beforeEach(() => resetIntradayViewSettings());

  /** Every day from Thursday 1 January 2026, closing at its number. */
  function daysFromNewYear(count: number): OHLCBar[] {
    return Array.from({ length: count }, (_, index) => {
      const at = new Date(2026, 0, 1 + index);
      const date = `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`;
      return dailyBar(date, index + 1);
    });
  }

  function weekTab(days: OHLCBar[] = januaryDays(13)): ChartTabState {
    const tab = { ...createBlankChartTab(1), id: 'tab-1', instrument: BTC, rawBars: days, displayBars: days };
    return applyTimeframeToTab({ ...tab, timeframe: 'D' }, 'W');
  }

  it('groups the weeks again and keeps the view on the same weeks counted from the newest', async () => {
    // 403 days are 58 weeks from Monday and 59 weeks from Sunday.
    const tab = { ...weekTab(daysFromNewYear(403)), viewport: { startIndex: 20, endIndex: 50 } };
    expect(tab.displayBars).toHaveLength(58);
    await loadIntradayViewSettings(settingsApi('sunday'));
    const regrouped = regroupWeekChartOnTab(tab);
    expect(regrouped.displayBars).toHaveLength(59);
    expect(regrouped.displayBars[0].close).toBe(3);
    expect(regrouped.displayBars[58].close).toBe(403);
    // One more week in front: the view moves one bar along and shows the weeks it showed.
    expect(regrouped.viewport).toEqual({ startIndex: 21, endIndex: 51 });
    expect(regrouped.visibleBarCount).toBe(30);
    expect(regrouped.rawBars).toBe(tab.rawBars);
    expect(regrouped.timeframe).toBe('W');
  });

  it('returns the same tab when the weeks come out the same, and never touches a chart that is not in weeks', async () => {
    const tab = weekTab();
    expect(regroupWeekChartOnTab(tab)).toBe(tab);
    await loadIntradayViewSettings(settingsApi('sunday'));
    const daily = { ...tab, timeframe: 'D' as const, displayBars: tab.rawBars };
    expect(regroupWeekChartOnTab(daily)).toBe(daily);
    const month = applyTimeframeToTab(daily, 'M');
    expect(regroupWeekChartOnTab(month)).toBe(month);
    const empty = { ...tab, rawBars: [], displayBars: [] };
    expect(regroupWeekChartOnTab(empty)).toBe(empty);
  });

  it('opens a week chart on the first day of the week of its exchange name', async () => {
    await loadIntradayViewSettings(settingsApi('sunday'));
    expect(weekTab().displayBars.map((bar) => bar.close)).toEqual([3, 10, 13]);
  });
});

describe('IEOD-01 I6 the intraday loader and the settings', () => {
  function historyBar(startMs: number, close: number): IntradayHistoryBar {
    const startUs = startMs * 1_000;
    return {
      startUs, endUs: startUs + 60_000_000, open: close, high: close + 1, low: close - 1, close,
      volume: 3, openInterest: 0, tradeCount: 2, flags: 0,
    } as IntradayHistoryBar;
  }

  function historyResult(bars: IntradayHistoryBar[]): IntradayHistoryResult {
    return {
      version: 1, bars, finestTimeFrame: '1t', historyPage: { version: 1, nextBefore: null, stoppedBy: 'end' },
    } as unknown as IntradayHistoryResult;
  }

  function minuteTab(): ChartTabState {
    return { ...createBlankChartTab(1), id: 'tab-1', instrument: BTC, timeframe: '1m' };
  }

  function harness(
    api: { getIntradayHistory: (input: IntradayHistoryInput) => Promise<IntradayHistoryResult> },
    extra: Partial<Parameters<typeof createChartIntradayController>[0]> = {},
  ) {
    let state = { chartTabs: [minuteTab()] } as unknown as ChartStoreState;
    const controller = createChartIntradayController({
      getApi: () => api,
      getState: () => state,
      setState: (updater) => { state = { ...state, ...updater(state) }; },
      ...extra,
    });
    return { controller, tab: () => state.chartTabs[0] };
  }

  const at = Date.UTC(2026, 9, 5, 3, 45);

  it("shows the bars on the clock and the settings of the symbol's exchange name", async () => {
    const asked: string[] = [];
    const settings = {
      ...neutralIntradaySettings(330), barTimeShows: 'end' as const, daySession: { startMinute: 555, endMinute: 930 },
    };
    const { controller, tab } = harness(
      { getIntradayHistory: async () => historyResult([historyBar(at, 10)]) },
      {
        getView: (exchange) => {
          asked.push(exchange);
          return createIntradayChartView(settings, { kind: 'market' }, 0);
        },
      },
    );
    await controller.ensureIntradayBars('tab-1');
    expect(asked).toEqual(['CRYPTO']);
    expect(tab().displayBars).toEqual([{
      date: '2026-10-05T09:16:00', timestamp: at, open: 10, high: 11, low: 9, close: 10, volume: 3,
      dayKey: Date.UTC(2026, 9, 5) / 86_400_000,
      sessionKey: (Date.UTC(2026, 9, 5) / 86_400_000) * 1_440 + 555,
    }]);
  });

  it('waits for the settings of a database that was just opened before it reads', async () => {
    let calls = 0;
    let ready: () => void = () => {};
    const { controller, tab } = harness(
      { getIntradayHistory: async () => { calls += 1; return historyResult([historyBar(at, 10)]); } },
      { whenViewReady: () => new Promise<void>((resolve) => { ready = resolve; }) },
    );
    const pending = controller.ensureIntradayBars('tab-1');
    await Promise.resolve();
    expect(calls).toBe(0);
    ready();
    await pending;
    expect(calls).toBe(1);
    expect(tab().displayBars).toHaveLength(1);
  });

  it('drops a page that was read before the settings changed, and reads again', async () => {
    const releases: Array<(value: IntradayHistoryResult) => void> = [];
    const { controller, tab } = harness({
      getIntradayHistory: () => new Promise<IntradayHistoryResult>((resolve) => { releases.push(resolve); }),
    });
    const first = controller.ensureIntradayBars('tab-1');
    controller.reloadIntradayCharts();
    releases[0](historyResult([historyBar(at, 10)]));
    await first;
    expect(tab().displayBars).toEqual([]);

    const second = controller.ensureIntradayBars('tab-1');
    releases[1](historyResult([historyBar(at, 20), historyBar(at + 60_000, 21)]));
    await second;
    expect(tab().displayBars.map((bar) => bar.close)).toEqual([20, 21]);
  });
});
