import { describe, expect, it, vi } from 'vitest';
import { buildChartPriceLegendSnapshot } from '@/components/ChartPriceLegendOverlay';
import { changeReferenceOf, lastPriceColorReference } from '@/engine/barChange';
import type { ChartTimeframe, OHLCBar } from '@/engine/types';
import {
  applyIntradayPageToTab,
  createChartIntradayController,
  intradayChartKey,
  needsIntradayDailyCloses,
  startIntradayLoadOnTab,
} from '@/features/charts/chartIntradayBarsService';
import { createBlankChartTab } from '@/features/charts/chartTabWorkspaceService';
import {
  buildChartDisplayBars,
  DEFAULT_RENKO_SETTINGS,
} from '@/features/charts/chartTypeTransformService';
import { formatCrosshairReadout } from '@/features/charts/crosshairDataPanel';
import {
  buildIntradayDailyCloses,
  intradayChangeTooltip,
  withPreviousDayCloses,
} from '@/features/charts/intradayPreviousClose';
import type { EodDataInput, EodDataResult, IntradayHistoryBar, IntradayHistoryResult } from '@/platform';
import type { ChartStoreState, ChartTabState } from '@/store/chartStoreTypes';

const STOCK = { symbol: 'TEST', exchange: 'NSE' };
const DAY_US = 86_400_000_000;

function dayOf(date: string): number {
  return Date.parse(`${date}T00:00:00Z`) / 86_400_000;
}

function daily(date: string, close: number, prevClose?: number): OHLCBar {
  return {
    date, timestamp: Date.parse(`${date}T00:00:00Z`), open: close, high: close, low: close, close, volume: 1,
    ...(prevClose !== undefined ? { prevClose } : {}),
  };
}

function intraday(date: string, close: number, minute = 0, open = close): OHLCBar {
  return {
    date: `${date}T10:${String(minute).padStart(2, '0')}:00`,
    timestamp: Date.parse(`${date}T10:00:00Z`) + minute * 60_000,
    open, high: Math.max(open, close), low: Math.min(open, close), close, volume: 1, dayKey: dayOf(date), sessionKey: 0,
  };
}

function historyBar(date: string, close: number, minute = 0, open = close): IntradayHistoryBar {
  const startUs = dayOf(date) * DAY_US + (600 + minute) * 60_000_000;
  return {
    startUs, endUs: startUs + 60_000_000, open, high: Math.max(open, close), low: Math.min(open, close), close,
    volume: 1, openInterest: 0, tradeCount: 1, flags: 0,
  } as IntradayHistoryBar;
}

/** A chart store with one tab, and a desktop that has these bars. */
function setup(options: {
  timeframe?: ChartTimeframe;
  chartType?: ChartTabState['chartType'];
  rawBars?: OHLCBar[];
  adjusted?: boolean | null;
  unadjusted?: Array<{ date: string; close: number }> | 'fails';
  bars: IntradayHistoryBar[];
}) {
  const tab: ChartTabState = {
    ...createBlankChartTab(1),
    id: 'tab-1',
    instrument: STOCK,
    timeframe: options.timeframe ?? '5m',
    chartType: options.chartType ?? 'candles',
    rawBars: options.rawBars ?? [],
    loadedAdjusted: options.adjusted ?? null,
  };
  let state = { chartTabs: [tab], snapshot: null } as unknown as ChartStoreState;
  const getEodData = vi.fn(async (_input: EodDataInput): Promise<EodDataResult> => {
    if (options.unadjusted === 'fails' || !options.unadjusted) throw new Error('No daily bars.');
    return { bars: options.unadjusted } as unknown as EodDataResult;
  });
  const controller = createChartIntradayController({
    getApi: () => ({
      getIntradayHistory: async () => ({
        version: 1, bars: options.bars, finestTimeFrame: '1t', historyPage: { version: 1, nextBefore: null },
      } as unknown as IntradayHistoryResult),
      getEodData,
    }),
    getState: () => state,
    setState: (updater) => { state = { ...state, ...updater(state) }; },
  });
  return {
    controller,
    getEodData,
    tab: () => state.chartTabs[0],
    change: (next: Partial<ChartTabState>) => {
      state = { ...state, chartTabs: [{ ...state.chartTabs[0], ...next }] };
    },
    open: async () => {
      await controller.ensureIntradayBars('tab-1');
      await controller.ensureIntradayDailyCloses('tab-1');
      return state.chartTabs[0];
    },
  };
}

function legendChange(tab: ChartTabState, exchange = 'NSE') {
  return buildChartPriceLegendSnapshot({
    instrument: { symbol: 'TEST', exchange }, instrumentName: null, timeframe: tab.timeframe, chartType: tab.chartType,
    renkoSettings: DEFAULT_RENKO_SETTINGS, bars: tab.displayBars,
    viewport: { startIndex: 0, endIndex: tab.displayBars.length }, compareOverlays: [], overlays: [], hoverBarIndex: null,
  }).segments.at(-1)!;
}

describe('UX-01 the change on an intraday chart is the change of the day', () => {
  const rawBars = [daily('2026-12-22', 98), daily('2026-12-23', 100, 98), daily('2026-12-24', 103, 100)];

  it.each<ChartTimeframe>([
    '1t', '100t', '1s', '30s', '1m', '5m', '7m', '15m', '45m', '1h', '2h', '4h', '10r',
  ])('shows on %s what the daily chart shows', async (timeframe) => {
    const chart = setup({
      timeframe,
      rawBars,
      adjusted: false,
      bars: [
        historyBar('2026-12-23', 99.5),
        historyBar('2026-12-24', 101, 0, 102),
        historyBar('2026-12-24', 103, 5, 104),
      ],
    });
    const tab = await chart.open();
    expect(tab.displayBars.map((bar) => bar.prevClose)).toEqual([98, 100, 100]);
    // The last bar fell from 104 to 103. The day is up.
    expect(legendChange(tab)).toMatchObject({
      text: '+3.00 (+3.00%)', color: 'var(--green)', tooltip: 'Change since the close of 2026-12-23',
    });
    expect(chart.getEodData).not.toHaveBeenCalled();
  });

  it('uses the last daily close on a day the daily bars do not hold yet', async () => {
    const chart = setup({
      rawBars: rawBars.slice(0, 2), adjusted: false,
      bars: [historyBar('2026-12-23', 99.5), historyBar('2026-12-24', 95)],
    });
    expect(legendChange(await chart.open()).text).toBe('-5.00 (-5.00%)');
  });

  it('uses the last loaded bar of the day before when the daily bars are older or missing', async () => {
    const bars = [historyBar('2026-12-23', 99), historyBar('2026-12-23', 99.5, 5), historyBar('2026-12-24', 100.5)];
    const older = setup({ rawBars: rawBars.slice(0, 1), adjusted: false, bars });
    expect((await older.open()).displayBars.at(-1)).toMatchObject({ prevClose: 99.5, prevCloseDay: dayOf('2026-12-23') });
    const none = setup({ bars });
    expect((await none.open()).displayBars.map((bar) => bar.prevClose)).toEqual([undefined, undefined, 99.5]);
  });

  it('says that the change is not known when there is no close to compare with', async () => {
    const tab = await setup({ bars: [historyBar('2026-12-24', 103, 0, 100)] }).open();
    expect(legendChange(tab)).toMatchObject({ text: 'Change unavailable', color: 'var(--legend-text)' });
    expect(legendChange(tab, 'NSE_INDEX').text).toBe('Change unavailable');
    expect(intradayChangeTooltip(tab.displayBars[0])).toContain('not known');
  });

  it('does not use a close that is more than a week old', () => {
    const rows = buildIntradayDailyCloses([daily('2026-12-16', 90)], null).rows;
    expect(withPreviousDayCloses([intraday('2026-12-23', 95)], rows)[0].prevClose).toBe(90);
    expect(withPreviousDayCloses([intraday('2026-12-24', 95)], rows)[0].prevClose).toBeUndefined();
  });

  it('leaves a gap in the daily bars of an index without a change', () => {
    const rows = buildIntradayDailyCloses([daily('2026-12-22', 98), daily('2026-12-24', 103)], null).rows;
    expect(withPreviousDayCloses([intraday('2026-12-24', 103)], rows)[0].prevClose).toBeUndefined();
  });
});

describe('UX-01 splits, bonuses and dividends', () => {
  // A 1:2 split on 23 December. The adjusted history halves the prices before it.
  const adjusted = [daily('2026-12-21', 98), daily('2026-12-22', 100, 98), daily('2026-12-23', 102, 100), daily('2026-12-24', 104, 102)];
  const unadjusted = [
    { date: '2026-12-21', close: 196 }, { date: '2026-12-22', close: 200 },
    { date: '2026-12-23', close: 102 }, { date: '2026-12-24', close: 104 },
  ];
  const bars = [historyBar('2026-12-22', 200), historyBar('2026-12-23', 102), historyBar('2026-12-24', 104)];

  it('compares each day in its own prices, so the ex-date shows the same change as the adjusted daily chart', async () => {
    const chart = setup({ rawBars: adjusted, adjusted: true, unadjusted, bars });
    const tab = await chart.open();
    expect(tab.displayBars.map((bar) => bar.prevClose)).toEqual([196, 100, 102]);
    expect(tab.displayBars.map((bar) => bar.close)).toEqual([200, 102, 104]);
    expect(chart.getEodData).toHaveBeenCalledTimes(1);
    expect(chart.getEodData.mock.calls[0][0]).toMatchObject({ symbol: 'TEST', exchange: 'NSE', adjusted: false });
  });

  it('shows the full fall on the ex-date when the daily chart is not adjusted, as that chart does', async () => {
    const plain = unadjusted.map((row, index) => daily(row.date, row.close, unadjusted[index - 1]?.close));
    const tab = await setup({ rawBars: plain, adjusted: false, bars }).open();
    expect(tab.displayBars.map((bar) => bar.prevClose)).toEqual([196, 200, 102]);
  });

  it('has the adjusted close ready on the ex-date itself, before its daily bar exists', async () => {
    const tab = await setup({
      rawBars: adjusted.slice(0, 2), adjusted: true, unadjusted: unadjusted.slice(0, 2), bars: bars.slice(0, 2),
    }).open();
    expect(tab.displayBars[1]).toMatchObject({ prevClose: 100, prevCloseDay: dayOf('2026-12-22') });
  });

  it('goes by the loaded bars when the unadjusted closes cannot be read, and does not ask again', async () => {
    const chart = setup({ rawBars: adjusted, adjusted: true, unadjusted: 'fails', bars });
    const tab = await chart.open();
    expect(tab.displayBars.map((bar) => bar.prevClose)).toEqual([undefined, 200, 102]);
    expect(needsIntradayDailyCloses(tab)).toBe(false);
  });

  it('compares again when the daily bars change, and keeps the view', async () => {
    const chart = setup({ rawBars: adjusted, adjusted: true, unadjusted, bars });
    await chart.open();
    const plain = unadjusted.map((row, index) => daily(row.date, row.close, unadjusted[index - 1]?.close));
    chart.change({ rawBars: plain, loadedAdjusted: false, viewport: { startIndex: 1, endIndex: 3 } });
    expect(needsIntradayDailyCloses(chart.tab())).toBe(true);
    await chart.controller.ensureIntradayDailyCloses('tab-1');
    expect(chart.tab().displayBars[1].prevClose).toBe(200);
    expect(chart.tab().viewport).toEqual({ startIndex: 1, endIndex: 3 });
  });

  it('drops closes that were read for daily bars the tab no longer holds', async () => {
    const chart = setup({ rawBars: adjusted, adjusted: true, unadjusted, bars });
    await chart.controller.ensureIntradayBars('tab-1');
    const reading = chart.controller.ensureIntradayDailyCloses('tab-1');
    chart.change({ rawBars: [...adjusted] });
    await reading;
    expect(needsIntradayDailyCloses(chart.tab())).toBe(true);
  });
});

describe('UX-01 every place that shows the change', () => {
  it('fills in the first day once an older page brings the day before it', () => {
    const key = intradayChartKey(STOCK, '5m');
    const blank: ChartTabState = { ...createBlankChartTab(1), instrument: STOCK, timeframe: '5m' };
    const first = applyIntradayPageToTab(
      startIntradayLoadOnTab(blank, key), key,
      { bars: [intraday('2026-12-24', 101)], nextBefore: 'older', finestTimeFrame: '1t' }, 'first',
    );
    expect(first.displayBars[0].prevClose).toBeUndefined();
    const older = applyIntradayPageToTab(
      first, key, { bars: [intraday('2026-12-23', 100)], nextBefore: null, finestTimeFrame: '1t' }, 'older',
    );
    expect(older.displayBars.map((bar) => bar.prevClose)).toEqual([undefined, 100]);
  });

  it('keeps the same list when nothing changes', () => {
    const rows = buildIntradayDailyCloses([daily('2026-12-23', 100)], null).rows;
    const bars = withPreviousDayCloses([intraday('2026-12-24', 101), intraday('2026-12-24', 102, 5)], rows);
    expect(withPreviousDayCloses(bars, rows)).toBe(bars);
  });

  it('keeps the previous day on Heikin Ashi and Renko, and leaves their daily charts as they were', () => {
    const bars = withPreviousDayCloses(
      [intraday('2026-12-24', 100), intraday('2026-12-24', 105, 5), intraday('2026-12-24', 112, 10)],
      buildIntradayDailyCloses([daily('2026-12-23', 90)], null).rows,
    );
    const renko = { ...DEFAULT_RENKO_SETTINGS, boxSizeMode: 'traditional' as const, boxSize: 2 };
    for (const chartType of ['heikinAshi', 'renko'] as const) {
      const shown = buildChartDisplayBars(bars, '5m', chartType, 2, renko);
      expect(shown.length).toBeGreaterThan(1);
      expect(new Set(shown.map((bar) => bar.prevClose))).toEqual(new Set([90]));
    }
    const dailyBars = [daily('2026-12-22', 100), daily('2026-12-23', 105, 100), daily('2026-12-24', 112, 105)];
    const heikin = buildChartDisplayBars(dailyBars, 'D', 'heikinAshi', 2, renko);
    expect(heikin[2].prevClose).toBe(heikin[1].close);
    const bricks = buildChartDisplayBars(dailyBars, 'D', 'renko', 2, renko);
    expect(bricks[2].prevClose).toBe(bricks[1].close);
  });

  it('gives the crosshair panel the same change as the legend', () => {
    const before = intraday('2026-12-24', 104);
    const bar = { ...intraday('2026-12-24', 103, 5), prevClose: 100 };
    const changeOf = (value: OHLCBar, onIntraday: boolean) =>
      formatCrosshairReadout(value, before, [], onIntraday)!.rows.at(-1)!.value;
    expect(changeOf(bar, true)).toContain('+3.00%');
    expect(changeOf(intraday('2026-12-24', 103, 5), true)).toBe('—');
    expect(changeOf(intraday('2026-12-24', 103, 5), false)).toContain('-0.96%');
  });

  it('colours the last price by the day, or by the bar when the day before is not known', () => {
    expect(lastPriceColorReference({ open: 104, prevClose: 100 }, true)).toBe(100);
    expect(lastPriceColorReference({ open: 104 }, true)).toBe(104);
    expect(lastPriceColorReference({ open: 104 }, false)).toBeUndefined();
  });

  it('leaves the change on daily charts as it was', () => {
    const options = { intraday: false, suppressOpenFallback: false };
    expect(changeReferenceOf({ open: 104, prevClose: 100 }, options)).toBe(100);
    expect(changeReferenceOf({ open: 104 }, options)).toBe(104);
    expect(changeReferenceOf({ open: 104, prevClose: 0 }, options)).toBe(0);
    expect(changeReferenceOf({ open: 104 }, { intraday: false, suppressOpenFallback: true })).toBeNull();
  });
});
