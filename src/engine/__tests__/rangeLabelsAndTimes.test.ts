import { describe, expect, it } from 'vitest';
import { timeOfBarIndex } from '../barTimes';
import { calculateDrawingRangeMetrics } from '../DrawingGeometry';
import { drawDrawing } from '../Renderer';
import { formatCrosshairLogicalDate } from '../ScaleManager';
import type { ChartDrawing, OHLCBar, ScaleX, ScaleY } from '../types';

// What the test of pull request 466 in the application found on 31 December 2026:
// - on a 5m chart the axis showed no time under the crosshair right of the last candle,
// - the label of a Date Range stood in the picture with its range about 7,500 bars away,
// - on Renko a Date Range that ends after the last brick named the time of that brick as its end.

const WIDTH = 1000;
const HEIGHT = 400;
const scaleX: ScaleX = { barWidth: 10, barGap: 0, bodyWidth: 8, toPixel: (index) => index * 10, toIndex: (pixel) => pixel / 10 };
const scaleY = { min: 0, max: 100, toPixel: (price: number) => HEIGHT - price * 4, toPrice: (pixel: number) => (HEIGHT - pixel) / 4 } as unknown as ScaleY;

/** The texts that are painted for a drawing on a picture of bars 0 to 100. */
function textsOf(drawing: ChartDrawing, bars: readonly OHLCBar[] = []): string[] {
  const texts: string[] = [];
  const target: Record<string | symbol, unknown> = {
    canvas: { width: WIDTH, height: HEIGHT },
    measureText: (text: string) => ({ width: String(text).length * 6 }),
    fillText: (text: string) => { texts.push(String(text)); },
  };
  const ctx = new Proxy(target, {
    get: (object, key) => (key in object ? object[key] : () => undefined),
    set: (object, key, value) => { object[key] = value; return true; },
  }) as unknown as CanvasRenderingContext2D;
  drawDrawing(ctx, drawing, { startIndex: 0, endIndex: 100 }, scaleX, scaleY, WIDTH, HEIGHT, false, bars);
  return texts;
}

function between(kind: 'dateRange' | 'infoLine' | 'trendAngle', startIndex: number, endIndex: number, times: { startTimestamp?: number; endTimestamp?: number } = {}): ChartDrawing {
  return { id: 'd', kind, color: '#20d18b', lineWidth: 1.4, lineStyle: 'solid', locked: false, startIndex, startPrice: 40, endIndex, endPrice: 60, ...times } as unknown as ChartDrawing;
}

/** 5m bars from 09:15 to 15:25, Monday 5 to Friday 9 October 2026, with the clock of India. */
function fiveMinuteBars(): OHLCBar[] {
  const bars: OHLCBar[] = [];
  for (let day = 5; day <= 9; day += 1) {
    for (let minute = 9 * 60 + 15; minute < 15 * 60 + 30; minute += 5) {
      const date = `2026-10-${String(day).padStart(2, '0')}T${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}:00`;
      bars.push({ date, timestamp: Date.parse(`${date}+05:30`), open: 50, high: 60, low: 40, close: 55, volume: 10 });
    }
  }
  return bars;
}

describe('the label of a range that is outside the picture', () => {
  it.each(['dateRange', 'infoLine', 'trendAngle'] as const)('%s: shown inside and partly outside, not shown fully outside', (kind) => {
    // Inside, over the left edge, over the right edge.
    for (const [start, end] of [[10, 25], [-20, 5], [95, 120]]) {
      expect(textsOf(between(kind, start, end)), `${start} to ${end}`).toHaveLength(1);
    }
    // Wholly left of the picture and wholly right of it, near and far.
    for (const [start, end] of [[-40, -20], [150, 170], [7600, 7621]]) {
      expect(textsOf(between(kind, start, end)), `${start} to ${end}`).toEqual([]);
    }
  });
});

describe('the time of a place after the last bar', () => {
  const bars = fiveMinuteBars();
  const last = bars.length - 1;
  const bricks = bars.map((bar) => ({ ...bar, renkoSourceTimestamp: bar.timestamp }));

  it('shows under the crosshair on a 5m chart, without the night and the weekend', () => {
    expect(formatCrosshairLogicalDate(bars, last, '5m')).toBe('09 Oct 2026 15:25');
    expect([1, 3, 7].map((ahead) => formatCrosshairLogicalDate(bars, last + ahead, '5m')))
      .toEqual(['12 Oct 2026 09:15', '12 Oct 2026 09:25', '12 Oct 2026 09:45']);
  });

  it('is not shown under the crosshair after the last Renko brick', () => {
    expect(formatCrosshairLogicalDate(bricks, last, '5m')).toBe('09 Oct 2026 15:25');
    expect([1, 3, 7].map((ahead) => formatCrosshairLogicalDate(bricks, last + ahead, '5m'))).toEqual([null, null, null]);
  });

  it('is the end of a Date Range on a 5m chart, the same time as under the crosshair', () => {
    const end = timeOfBarIndex(bars, last + 3, { timeframe: '5m' });
    const metrics = calculateDrawingRangeMetrics(last - 10, 40, last + 3, 60, bars, { end });
    expect(metrics).toMatchObject({ barSpan: 13, startDate: '2026-10-09T14:35:00', endDate: '2026-10-12T09:25:00' });
    expect(metrics.calendarDays).toBeGreaterThan(2);
    const [label] = textsOf(between('dateRange', 5, 20, { endTimestamp: end }), bars.slice(last - 15));
    // The picture holds the last 16 bars; the range ends 4 bars after them.
    expect(label).toMatch(/^15 bars · .+ → .*12.*09:25/);
  });

  it('is left out of a Date Range that ends after the last Renko brick: only the number of bricks', () => {
    // A point after the last brick is saved with the time of that brick.
    const metrics = calculateDrawingRangeMetrics(last - 10, 40, last + 3, 60, bricks, { end: bricks[last].timestamp });
    expect(metrics).toMatchObject({ barSpan: 13, startDate: '2026-10-09T14:35:00', endDate: null, calendarDays: null });
    expect(textsOf(between('dateRange', 5, 20, { endTimestamp: bricks[last].timestamp }), bricks.slice(last - 15))).toEqual(['15 bars']);
  });

  it('stays in a Date Range between two Renko bricks', () => {
    const metrics = calculateDrawingRangeMetrics(last - 10, 40, last - 2, 60, bricks);
    expect(metrics).toMatchObject({ startDate: '2026-10-09T14:35:00', endDate: '2026-10-09T15:15:00' });
    expect(metrics.calendarDays).not.toBeNull();
  });
});
