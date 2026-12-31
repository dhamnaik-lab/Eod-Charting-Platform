import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { loadNestedSourceFunction } from '@/components/__tests__/scannerDrawingTestHarness';
import {
  formatBarDateForReadout,
  formatIntradayElapsed,
} from '@/engine/IntradayTimeAxis';
import { formatRangeElapsed } from '@/engine/Renderer';
import type { ChartDrawing, OHLCBar } from '@/engine/types';
import { buildChartScreenshotFileName } from '@/features/charts/chartScreenshotService';
import {
  INTRADAY_ADJUSTMENT_NOTE,
  INTRADAY_ALERT_REFUSAL,
  INTRADAY_COMPARE_NOTE,
  alertRefusalOnTimeframe,
  drawingAlertGeometrySource,
  intradayAdjustmentTooltip,
  intradayCompareNote,
  timeframeFileNamePart,
  timeframeToShowDailyResult,
} from '@/features/charts/intradayChartToolRules';
import { buildDrawingAlertGeometryPatch } from '@/features/alerts/eodAlerts';

// IEOD-01 I7: what the chart tools do on an intraday time frame.

const MS_PER_HOUR = 3_600_000;

function dailyBar(date: string): OHLCBar {
  const [year, month, day] = date.split('-').map(Number);
  return { date, timestamp: new Date(year, month - 1, day).getTime(), open: 100, high: 101, low: 99, close: 100, volume: 1 };
}

/** Hourly bars of whole UTC days, marked with their day. */
function hourlyBars(firstDay: number, days: number): OHLCBar[] {
  return Array.from({ length: days * 24 }, (_, index) => {
    const timestamp = Date.UTC(2026, 9, firstDay) + index * MS_PER_HOUR;
    return {
      date: new Date(timestamp).toISOString().slice(0, 19), timestamp,
      dayKey: Math.floor(timestamp / 86_400_000), sessionKey: 0,
      open: 100, high: 101, low: 99, close: 100, volume: 1,
    };
  });
}

const options = { tradingDayOf: (timestampMs: number) => Math.floor(timestampMs / 86_400_000) };

describe('IEOD-01 I7 scanner and alert results are shown on a daily chart', () => {
  it('sends an intraday chart to the daily chart and leaves every other time frame', () => {
    for (const timeframe of ['1t', '100t', '30s', '5m', '2h'] as const) {
      expect(timeframeToShowDailyResult(timeframe)).toBe('D');
    }
    for (const timeframe of ['D', 'W', 'M', 'Q', 'Y', '2D', '3W', '6M'] as const) {
      expect(timeframeToShowDailyResult(timeframe)).toBe(timeframe);
    }
  });

  it.each([
    ['5m', ['D']],
    ['100t', ['D']],
    ['W', []],
    ['D', []],
  ] as const)('Show on chart from a %s chart sets the time frame %j', (timeframe, expected) => {
    const setTimeframe = vi.fn();
    const tab = { id: 'a', timeframe };
    const showDailyChartForResult = loadNestedSourceFunction('src/components/ScannerWindow.tsx', 'showDailyChartForResult', {
      useChartStore: { getState: () => ({ chartTabs: [tab], activeChartTabId: 'a', setTimeframe }) },
      getActiveChartTab: (tabs: Array<typeof tab>, id: string) => tabs.find((candidate) => candidate.id === id) ?? null,
      timeframeToShowDailyResult,
    }) as () => void;
    showDailyChartForResult();
    expect(setTimeframe.mock.calls.map((call) => call[0])).toEqual(expected);
  });

  it('is called by both Show on chart actions before the symbol loads', () => {
    const source = readFileSync(resolve('src/components/ScannerWindow.tsx'), 'utf8');
    const calls = source.split('showDailyChartForResult();').length - 1;
    expect(calls).toBe(2);
    for (const handler of ['handleShowOnChart', 'handleShowAlertOnChart']) {
      const body = source.slice(source.indexOf(`const ${handler} = async`));
      expect(body.indexOf('showDailyChartForResult();'), handler).toBeGreaterThan(0);
      expect(body.indexOf('showDailyChartForResult();'), handler).toBeLessThan(body.indexOf('await loadInstrument('));
    }
  });
});

describe('IEOD-01 I7 alerts are made on daily charts', () => {
  const trendline = { kind: 'trendline' } as ChartDrawing;
  const hline = { kind: 'hline' } as ChartDrawing;

  it('refuses a sloped line and an indicator on an intraday chart, with one plain message', () => {
    expect(alertRefusalOnTimeframe('5m', { kind: 'drawing', drawing: trendline })).toBe(INTRADAY_ALERT_REFUSAL);
    expect(alertRefusalOnTimeframe('100t', { kind: 'drawing', drawing: { kind: 'ray' } as ChartDrawing })).toBe(INTRADAY_ALERT_REFUSAL);
    expect(alertRefusalOnTimeframe('2h', { kind: 'indicator' })).toBe(INTRADAY_ALERT_REFUSAL);
    expect(INTRADAY_ALERT_REFUSAL).toBe('Alerts are checked on daily data. Switch to D, W, M, Q or Y to add this alert.');
  });

  it('lets a horizontal line through on every time frame: a price level is the same on all of them', () => {
    for (const timeframe of ['5m', '30s', 'D', 'W'] as const) {
      expect(alertRefusalOnTimeframe(timeframe, { kind: 'drawing', drawing: hline })).toBeNull();
    }
  });

  it('refuses nothing on daily and longer charts', () => {
    for (const timeframe of ['D', 'W', 'M', 'Q', 'Y', '2D', '3W'] as const) {
      expect(alertRefusalOnTimeframe(timeframe, { kind: 'drawing', drawing: trendline })).toBeNull();
      expect(alertRefusalOnTimeframe(timeframe, { kind: 'indicator' })).toBeNull();
    }
  });

  it('asks before any alert is made, in the chart\'s two alert actions', () => {
    const source = readFileSync(resolve('src/components/ChartCanvas.tsx'), 'utf8');
    const drawingAction = source.slice(source.indexOf('const createAlertForDrawing = async'));
    expect(drawingAction.indexOf("alertRefusalOnTimeframe(timeframe, { kind: 'drawing', drawing })"))
      .toBeLessThan(drawingAction.indexOf('createDrawingAlertRule('));
    const indicatorAction = source.slice(source.indexOf('const createAlertForIndicator = async'));
    expect(indicatorAction.indexOf("alertRefusalOnTimeframe(timeframe, { kind: 'indicator' })"))
      .toBeLessThan(indicatorAction.indexOf('createIndicatorAlertRule('));
  });
});

describe('IEOD-01 I7 an alert line moved on an intraday chart stays a daily line', () => {
  const daily = ['2026-10-05', '2026-10-06', '2026-10-07'].map(dailyBar);
  const hourly = hourlyBars(5, 3);
  const line = (startIndex: number, endIndex: number): ChartDrawing => ({
    id: 'l', kind: 'trendline', color: '#fff', startIndex, startPrice: 100, endIndex, endPrice: 110,
  } as unknown as ChartDrawing);

  it('uses the chart\'s own bars on a daily chart, as before', () => {
    const drawing = line(0, 2);
    expect(drawingAlertGeometrySource(drawing, 'D', daily, daily, options)).toEqual({ drawing, bars: daily });
  });

  it('places the line on the daily bars of its trading days', () => {
    // Bar 5 is on 5 October, bar 60 on 7 October.
    const source = drawingAlertGeometrySource(line(5, 60), '1h', hourly, daily, options);
    expect(source?.bars).toBe(daily);
    expect(source?.drawing).toMatchObject({ startIndex: 0, endIndex: 2, startPrice: 100, endPrice: 110 });
    const patch = buildDrawingAlertGeometryPatch(
      source!.drawing,
      daily.map((bar) => ({ symbol: 'X', date: bar.date, open: bar.open, high: bar.high, low: bar.low, close: bar.close, volume: bar.volume })),
    );
    expect(patch).toMatchObject({
      drawingStartIndex: 0, drawingStartDate: '2026-10-05', drawingEndIndex: 2, drawingEndDate: '2026-10-07',
      drawingStartPrice: 100, drawingEndPrice: 110,
    });
  });

  it('gives no line when both ends are on one day, or when there are no daily bars: the alert keeps what it had', () => {
    expect(drawingAlertGeometrySource(line(5, 9), '1h', hourly, daily, options)).toBeNull();
    expect(drawingAlertGeometrySource(line(5, 60), '1h', hourly, [], options)).toBeNull();
    expect(drawingAlertGeometrySource(line(5, 60), '1h', [], daily, options)).toBeNull();
  });

  it('passes a horizontal line through: it has a price and no bars', () => {
    const level = { id: 'h', kind: 'hline', color: '#fff', price: 105 } as unknown as ChartDrawing;
    expect(drawingAlertGeometrySource(level, '5m', hourly, daily, options)).toEqual({ drawing: level, bars: daily });
  });

  it('is what the chart uses when a drawing with an alert is moved', () => {
    const source = readFileSync(resolve('src/features/alerts/drawingAlertLinks.ts'), 'utf8');
    const sync = source.slice(source.indexOf('function linePatch('));
    expect(sync.indexOf('drawingAlertGeometrySource(')).toBeGreaterThan(0);
    expect(sync.indexOf('drawingAlertGeometrySource(')).toBeLessThan(sync.indexOf('buildDrawingAlertGeometryPatch(source.drawing'));
  });
});

describe('IEOD-01 I7 notes on tools that belong to daily charts', () => {
  it('says on the Adj button that intraday prices are as imported, and what a click still does', () => {
    expect(INTRADAY_ADJUSTMENT_NOTE).toBe(
      'Intraday time frames show prices as imported. Capital adjustment applies to D, W, M, Q and Y charts.',
    );
    expect(intradayAdjustmentTooltip(true)).toBe(`${INTRADAY_ADJUSTMENT_NOTE} Click to turn it off for those charts.`);
    expect(intradayAdjustmentTooltip(false)).toBe(`${INTRADAY_ADJUSTMENT_NOTE} Click to turn it on for those charts.`);
    const toolbar = readFileSync(resolve('src/components/Toolbar.tsx'), 'utf8');
    expect(toolbar).toContain('isIntradayChartTimeframe(activeTab.timeframe)');
    expect(toolbar).toContain('intradayAdjustmentTooltip(adjustedMode)');
  });

  it('explains time-based intraday compare history and tick/range/Renko exclusions in the compare dialog', () => {
    expect(INTRADAY_COMPARE_NOTE).toContain('stored/saved intraday history');
    expect(INTRADAY_COMPARE_NOTE).toContain('Tick, range, and Renko charts are excluded');
    expect(intradayCompareNote('5m')).toContain('stored/saved intraday history');
    expect(intradayCompareNote('100t')).toContain('excluded');
    expect(intradayCompareNote('10r')).toContain('excluded');
    expect(intradayCompareNote('5m', 'renko')).toContain('excluded');
    expect(intradayCompareNote('D')).toBeNull();
    const dialog = readFileSync(resolve('src/components/CompareOverlayDialog.tsx'), 'utf8');
    expect(dialog).toContain('intradayCompareNote(');
    expect(dialog).toContain('{compareNote ? (');
  });

  it('names no market in any of the notes', () => {
    for (const text of [INTRADAY_ADJUSTMENT_NOTE, INTRADAY_ALERT_REFUSAL, INTRADAY_COMPARE_NOTE]) {
      expect(text).not.toMatch(/NSE|BSE|NIFTY|09:15|15:30/);
    }
  });
});

describe('IEOD-01 I7 the chart image file name', () => {
  it('writes minutes out, so that 5 minutes and 5 months do not differ by case only', () => {
    expect(timeframeFileNamePart('5m')).toBe('5min');
    expect(timeframeFileNamePart('5M')).toBe('5M');
    expect(timeframeFileNamePart('1m')).toBe('1min');
    expect(timeframeFileNamePart('M')).toBe('M');
    expect(timeframeFileNamePart('5m').toLowerCase()).not.toBe(timeframeFileNamePart('5M').toLowerCase());
  });

  it('leaves every other time frame as it is', () => {
    for (const timeframe of ['D', 'W', 'Q', 'Y', '2D', '3W', '100t', '30s', '2h'] as const) {
      expect(timeframeFileNamePart(timeframe)).toBe(timeframe);
    }
  });

  it('is used in the name of a saved chart image', () => {
    const at = new Date(2026, 11, 19, 11, 2, 3);
    const instrument = { exchange: 'XCH', symbol: 'ABC' };
    expect(buildChartScreenshotFileName(instrument, '5m', at)).toBe('XCH_ABC_5min_20261219110203.png');
    expect(buildChartScreenshotFileName(instrument, '5M', at)).toBe('XCH_ABC_5M_20261219110203.png');
    expect(buildChartScreenshotFileName(instrument, 'D', at)).toBe('XCH_ABC_D_20261219110203.png');
  });
});

describe('IEOD-01 I7 dates and measured times of intraday bars', () => {
  it('shows an intraday bar\'s date and time without the stored "T"', () => {
    expect(formatBarDateForReadout('2026-10-05T09:15:00')).toBe('2026-10-05 09:15');
    expect(formatBarDateForReadout('2026-10-05T09:15:30')).toBe('2026-10-05 09:15:30');
    expect(formatBarDateForReadout('2026-10-05T09:15')).toBe('2026-10-05 09:15');
  });

  it('shows a daily bar\'s date as it is', () => {
    expect(formatBarDateForReadout('2026-10-05')).toBe('2026-10-05');
    expect(formatBarDateForReadout('')).toBe('');
  });

  it('is what the price legend shows', () => {
    const legend = readFileSync(resolve('src/components/ChartPriceLegendOverlay.tsx'), 'utf8');
    expect(legend).toContain('{ text: formatBarDateForReadout(bar.date), color: "var(--legend-text)", muted: false }');
  });

  it('gives the time between two intraday bars in whole parts', () => {
    expect(formatIntradayElapsed(45_000)).toBe('45s');
    expect(formatIntradayElapsed(25 * 60_000)).toBe('25m');
    expect(formatIntradayElapsed(60 * 60_000)).toBe('1h');
    expect(formatIntradayElapsed(150 * 60_000)).toBe('2h 30m');
    expect(formatIntradayElapsed(24 * MS_PER_HOUR)).toBe('1d');
    expect(formatIntradayElapsed(76 * MS_PER_HOUR)).toBe('3d 4h');
    expect(formatIntradayElapsed(-150 * 60_000)).toBe('2h 30m');
    expect(formatIntradayElapsed(0)).toBe('0s');
  });

  it('measures intraday ranges in hours and minutes and daily ranges in days, as before', () => {
    expect(formatRangeElapsed({
      calendarDays: 2.5 / 24, startDate: '2026-10-05T09:15:00', endDate: '2026-10-05T11:45:00',
    })).toBe('2h 30m');
    expect(formatRangeElapsed({ calendarDays: 30, startDate: '2026-10-05', endDate: '2026-11-04' })).toBe('30d');
    // A daily range across a clock change is a fraction off a whole day and still reads in days.
    expect(formatRangeElapsed({ calendarDays: 29.958, startDate: '2026-10-05', endDate: '2026-11-04' })).toBe('30d');
    expect(formatRangeElapsed({ calendarDays: 1.5, startDate: '2026-10-05', endDate: '2026-10-06' })).toBe('1.5d');
    expect(formatRangeElapsed({ calendarDays: null, startDate: null, endDate: null })).toBe('');
  });
});
