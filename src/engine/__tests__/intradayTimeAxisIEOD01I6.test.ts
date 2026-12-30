import { describe, expect, it } from 'vitest';
import { dateLikeBars, timeOfBarIndex } from '../barTimes';
import {
  calendarTimeframeFor,
  chartTimeframeParts,
  isIntradayChartTimeframe,
} from '../chartTimeframeKind';
import {
  formatIntradayDateTime,
  formatIntradayDayLabel,
  formatIntradayTimeLabel,
  intradaySecondOfDay,
  niceIntradayXTicks,
} from '../IntradayTimeAxis';
import { isDrawingVisibleOnTimeframe } from '../DrawingStyleSchema';
import { buildScaleX, formatCrosshairLogicalDate, layoutXAxisLabels, niceXTicks } from '../ScaleManager';
import type { ChartDrawing, OHLCBar, ScaleX } from '../types';

function scale(pixelsPerBar: number, startIndex = 0): ScaleX {
  return {
    barWidth: pixelsPerBar,
    barGap: 0,
    bodyWidth: pixelsPerBar,
    toPixel: (index) => (index - startIndex) * pixelsPerBar,
    toIndex: (pixel) => pixel / pixelsPerBar + startIndex,
  };
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

/** Bars every `stepMinutes` from 09:15 to 15:25 on each of the given days. */
function sessionBars(days: string[], stepMinutes: number): OHLCBar[] {
  const bars: OHLCBar[] = [];
  for (const day of days) {
    for (let minute = 9 * 60 + 15; minute < 15 * 60 + 30; minute += stepMinutes) {
      const date = `${day}T${pad(Math.floor(minute / 60))}:${pad(minute % 60)}:00`;
      bars.push({ date, timestamp: bars.length, open: 1, high: 2, low: 0.5, close: 1.5, volume: 10 });
    }
  }
  return bars;
}

describe('IEOD-01 I6 chart time frame kinds', () => {
  it('reads the count and the unit of every form', () => {
    expect(chartTimeframeParts('D')).toEqual({ count: 1, unit: 'D' });
    expect(chartTimeframeParts('Y')).toEqual({ count: 1, unit: 'Y' });
    expect(chartTimeframeParts('5m')).toEqual({ count: 5, unit: 'm' });
    expect(chartTimeframeParts('1000t')).toEqual({ count: 1000, unit: 't' });
    expect(chartTimeframeParts('6M')).toEqual({ count: 6, unit: 'M' });
    expect(chartTimeframeParts('3D')).toEqual({ count: 3, unit: 'D' });
  });

  it('refuses text that is no time frame', () => {
    for (const text of ['', 'm', 't', '0m', '05m', '5', '5x', '5 m', 'd', '100000t']) {
      expect(chartTimeframeParts(text)).toBeNull();
    }
  });

  it('tells intraday time frames from calendar ones, and minutes from months', () => {
    for (const timeframe of ['1t', '30s', '5m', '4h']) expect(isIntradayChartTimeframe(timeframe)).toBe(true);
    for (const timeframe of ['D', 'W', 'M', 'Q', 'Y', '3D', '2W', '6M']) {
      expect(isIntradayChartTimeframe(timeframe)).toBe(false);
    }
  });

  it('maps every time frame to the closest of the five letters', () => {
    expect(calendarTimeframeFor('D')).toBe('D');
    expect(calendarTimeframeFor('W')).toBe('W');
    expect(calendarTimeframeFor('M')).toBe('M');
    expect(calendarTimeframeFor('Q')).toBe('Q');
    expect(calendarTimeframeFor('Y')).toBe('Y');
    expect(calendarTimeframeFor('5m')).toBe('D');
    expect(calendarTimeframeFor('100t')).toBe('D');
    expect(calendarTimeframeFor('3D')).toBe('D');
    expect(calendarTimeframeFor('2W')).toBe('W');
    expect(calendarTimeframeFor('6M')).toBe('M');
  });

  it('shows a drawing on an intraday chart by its daily switch', () => {
    const base = { id: 'a', kind: 'hline', price: 1 } as unknown as ChartDrawing;
    const dailyOff = { ...base, visibility: { D: false } } as unknown as ChartDrawing;
    const weeklyOff = { ...base, visibility: { W: false } } as unknown as ChartDrawing;
    expect(isDrawingVisibleOnTimeframe(base, '5m')).toBe(true);
    expect(isDrawingVisibleOnTimeframe(dailyOff, '5m')).toBe(isDrawingVisibleOnTimeframe(dailyOff, 'D'));
    expect(isDrawingVisibleOnTimeframe(weeklyOff, '5m')).toBe(isDrawingVisibleOnTimeframe(weeklyOff, 'D'));
    expect(isDrawingVisibleOnTimeframe(weeklyOff, '2W')).toBe(isDrawingVisibleOnTimeframe(weeklyOff, 'W'));
  });
});

describe('IEOD-01 I6 time-of-day labels', () => {
  it('reads the second of the day from the bar text', () => {
    expect(intradaySecondOfDay('2026-10-05T09:15:00')).toBe(9 * 3600 + 15 * 60);
    expect(intradaySecondOfDay('2026-10-05T23:59:59')).toBe(86_399);
    expect(intradaySecondOfDay('2026-10-05T09:15')).toBe(9 * 3600 + 15 * 60);
    expect(intradaySecondOfDay('2026-10-05')).toBe(-1);
  });

  it('formats the day, the time and both together', () => {
    expect(formatIntradayDayLabel('2026-10-05T09:15:00')).toBe('05 Oct');
    expect(formatIntradayTimeLabel('2026-10-05T09:15:30', false)).toBe('09:15');
    expect(formatIntradayTimeLabel('2026-10-05T09:15:30', true)).toBe('09:15:30');
    expect(formatIntradayTimeLabel('2026-10-05', false)).toBe('');
    expect(formatIntradayDateTime('2026-10-05T09:15:30', false)).toBe('05 Oct 2026 09:15');
    expect(formatIntradayDateTime('2026-10-05T09:15:30', true)).toBe('05 Oct 2026 09:15:30');
    expect(formatIntradayDateTime('2026-10-05', false)).toBe('05 Oct 2026');
  });

  it('labels round times inside a day and the date at the first bar of a day', () => {
    const bars = sessionBars(['2026-10-05', '2026-10-06'], 5);
    const perDay = bars.length / 2;
    const ticks = niceIntradayXTicks(bars, { startIndex: 0, endIndex: bars.length }, scale(8), bars.length * 8, 80);
    const dayTick = ticks.find((tick) => tick.index === perDay);
    expect(dayTick).toMatchObject({ label: '06 Oct', isMajor: true });
    const timeLabels = ticks.filter((tick) => !tick.isMajor).map((tick) => tick.label);
    expect(timeLabels.length).toBeGreaterThan(2);
    for (const label of timeLabels) expect(label).toMatch(/^\d{2}:00$/);
    expect(timeLabels).toContain('10:00');
    // Labels come in bar order and never closer than the gap allows.
    for (let index = 1; index < ticks.length; index += 1) {
      expect(ticks[index].index).toBeGreaterThan(ticks[index - 1].index);
      expect((ticks[index].index - ticks[index - 1].index) * 8).toBeGreaterThanOrEqual(60);
    }
  });

  it('shows seconds when the step between labels is under a minute', () => {
    const bars: OHLCBar[] = [];
    for (let second = 0; second < 120; second += 1) {
      const date = `2026-10-05T09:${pad(15 + Math.floor(second / 60))}:${pad(second % 60)}`;
      bars.push({ date, timestamp: second, open: 1, high: 1, low: 1, close: 1, volume: 1 });
    }
    const ticks = niceIntradayXTicks(bars, { startIndex: 0, endIndex: 120 }, scale(10), 1200, 80);
    expect(ticks.length).toBeGreaterThan(2);
    for (const tick of ticks) expect(tick.label).toMatch(/^\d{2}:\d{2}(:\d{2})?$/);
    expect(ticks.some((tick) => /^\d{2}:\d{2}:\d{2}$/.test(tick.label))).toBe(true);
    // A label on a whole minute carries no seconds.
    expect(ticks.find((tick) => tick.index === 60)?.label).toBe('09:16');
  });

  it('keeps only days, then months, when many days are in view', () => {
    const days: string[] = [];
    for (let month = 1; month <= 6; month += 1) {
      for (let day = 1; day <= 20; day += 1) days.push(`2026-${pad(month)}-${pad(day)}`);
    }
    const bars = sessionBars(days, 75);
    const ticks = niceIntradayXTicks(bars, { startIndex: 0, endIndex: bars.length }, scale(1), 600, 100);
    expect(ticks.length).toBeGreaterThan(0);
    expect(ticks.every((tick) => tick.isMajor)).toBe(true);
    expect(ticks.map((tick) => tick.label)).toEqual(['Feb', 'Mar', 'Apr', 'May', 'Jun']);
  });

  it.each([
    { span: 'within one month', firstDay: 12 },
    { span: 'across one month boundary', firstDay: 25 },
  ])('keeps readable dates $span at full five-second Renko zoom-out', ({ firstDay }) => {
    const width = 1124;
    const minGap = 110;
    const brickCount = 6770;
    const bars: OHLCBar[] = Array.from({ length: brickCount }, (_, index) => {
      const minutes = Math.floor(index * 16 * 24 * 60 / brickCount);
      const timestamp = Date.UTC(2026, 9, firstDay, 0, minutes);
      const date = new Date(timestamp).toISOString().slice(0, 19);
      return { date, timestamp, open: 1, high: 2, low: 0.5, close: 1.5, volume: 10 };
    });
    const viewport = { startIndex: 0, endIndex: brickCount + 8 };
    const scaleX = buildScaleX(viewport, width);
    const ticks = niceXTicks(bars, viewport, scaleX, width, '5s', minGap);
    const labels = layoutXAxisLabels(ticks, scaleX, width);

    expect(labels.length).toBeGreaterThanOrEqual(5);
    expect(labels[0].x).toBeLessThan(width * 0.15);
    expect(labels.at(-1)!.x).toBeGreaterThan(width * 0.85);
    expect(labels.every(({ tick }) => tick.isMajor && /^\d{2} (Oct|Nov)$/.test(tick.label))).toBe(true);
    for (let index = 1; index < labels.length; index += 1) {
      expect(labels[index].x - labels[index - 1].x).toBeGreaterThanOrEqual(minGap * 0.75);
    }
  });

  it('spaces month labels across one year when the yearly level has no boundaries', () => {
    const width = 500;
    const days = Array.from({ length: 12 }, (_, month) => `2026-${pad(month + 1)}-05`);
    const bars = sessionBars(days, 75);
    const viewport = { startIndex: 0, endIndex: bars.length };
    const ticks = niceIntradayXTicks(bars, viewport, scale(width / bars.length), width, 100);

    expect(ticks.map((tick) => tick.label)).toEqual(['Feb', 'Apr', 'Jun', 'Aug', 'Oct', 'Dec']);
  });

  it('keeps yearly labels when enough year boundaries fit', () => {
    const width = 500;
    const days = [2023, 2024, 2025, 2026].flatMap((year) =>
      Array.from({ length: 6 }, (_, month) => `${year}-${pad(month + 1)}-05`));
    const bars = sessionBars(days, 75);
    const viewport = { startIndex: 0, endIndex: bars.length };
    const ticks = niceIntradayXTicks(bars, viewport, scale(width / bars.length), width, 100);

    expect(ticks.map((tick) => tick.label)).toEqual(['2024', '2025', '2026']);
  });

  it('says which day it is when nothing round is in view', () => {
    const bars = sessionBars(['2026-10-05'], 1).slice(1, 2);
    const ticks = niceIntradayXTicks(bars, { startIndex: 0, endIndex: 1 }, scale(100), 300, 80);
    expect(ticks).toEqual([{ index: 0, label: '05 Oct', isMajor: true, isContext: true }]);
  });

  it('returns nothing for an empty chart', () => {
    expect(niceIntradayXTicks([], { startIndex: 0, endIndex: 0 }, scale(8), 800)).toEqual([]);
  });
});

describe('IEOD-01 I6 the axis entry points', () => {
  const intraday = sessionBars(['2026-10-05', '2026-10-06'], 5);

  it('gives an intraday chart time-of-day ticks', () => {
    const viewport = { startIndex: 0, endIndex: intraday.length };
    const ticks = niceXTicks(intraday, viewport, scale(8), intraday.length * 8, '5m', 80);
    expect(ticks).toEqual(niceIntradayXTicks(intraday, viewport, scale(8), intraday.length * 8, 80));
  });

  it('labels several-day charts as the daily chart does', () => {
    const daily: OHLCBar[] = [];
    for (let day = 1; day <= 28; day += 1) {
      const date = `2026-0${1 + Math.floor((day - 1) / 14)}-${pad(((day - 1) % 14) + 1)}`;
      daily.push({ date, timestamp: Date.parse(`${date}T00:00:00`), open: 1, high: 1, low: 1, close: 1, volume: 1 });
    }
    const viewport = { startIndex: 0, endIndex: daily.length };
    expect(niceXTicks(daily, viewport, scale(20), 560, '3D', 80)).toEqual(
      niceXTicks(daily, viewport, scale(20), 560, 'D', 80),
    );
  });

  it('shows the bar time under the crosshair, with seconds on tick and second charts', () => {
    expect(formatCrosshairLogicalDate(intraday, 1, '5m')).toBe('05 Oct 2026 09:20');
    expect(formatCrosshairLogicalDate(intraday, 1, '30s')).toBe('05 Oct 2026 09:20:00');
    expect(formatCrosshairLogicalDate(intraday, 1, '100t')).toBe('05 Oct 2026 09:20:00');
    // The next tick or brick has no time.
    expect(formatCrosshairLogicalDate(intraday, intraday.length + 5, '100t')).toBeNull();
    expect(formatCrosshairLogicalDate(intraday.map((bar) => ({ ...bar, renkoSourceTimestamp: bar.timestamp })), intraday.length + 5, '5m')).toBeNull();
    // A place after the last bar shows the time that a point placed there gets.
    const at = timeOfBarIndex(intraday, intraday.length + 5, { timeframe: '5m' });
    expect(formatCrosshairLogicalDate(intraday, intraday.length + 5, '5m')).toBe(formatIntradayDateTime(dateLikeBars(intraday, at)!, false));
  });

  it('names the day, week or months that a point after the last bar gets', () => {
    const bars = (...dates: Array<[number, number, number]>) => dates.map(([year, month, day]): OHLCBar => ({
      open: 1, high: 1, low: 1, close: 1, volume: 1, date: `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`, timestamp: new Date(year, month - 1, day).getTime(),
    }));
    const friday = bars([2026, 1, 21], [2026, 1, 22], [2026, 1, 23]);
    const holiday = { holidays: new Set([Date.UTC(2026, 0, 26) / 86_400_000]) };
    expect(formatCrosshairLogicalDate(friday, 3, 'D')).toBe('26 Jan 2026');
    expect(formatCrosshairLogicalDate(friday, 3, 'D', holiday)).toBe('27 Jan 2026');
    expect(formatCrosshairLogicalDate(bars([2026, 1, 5], [2026, 1, 13]), 2, 'W', holiday)).toBe('19 Jan 2026');
    expect(formatCrosshairLogicalDate(bars([2025, 1, 1], [2025, 7, 1]), 2, '6M')).toBe('Jan 2026');
    expect(formatCrosshairLogicalDate(bars([2025, 11, 3], [2025, 12, 1]), 2, 'M')).toBe('Jan 2026');
  });
});
