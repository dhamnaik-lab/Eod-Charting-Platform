import { describe, expect, it } from 'vitest';
import { drawIntradaySeparators, intradaySeparators } from '../IntradaySeparators';
import type { OHLCBar, ScaleX } from '../types';

// IEOD-01 I6: where the day and session lines of an intraday chart stand.

function bar(date: string, dayKey?: number, sessionKey?: number): OHLCBar {
  return { date, timestamp: 0, open: 1, high: 1, low: 1, close: 1, volume: 0, dayKey, sessionKey };
}

const ALL = { startIndex: 0, endIndex: 100 };

describe('IEOD-01 I6 day and session separators', () => {
  it('puts a day line before the first bar of each day', () => {
    const bars = [bar('a', 10), bar('b', 10), bar('c', 11), bar('d', 11), bar('e', 12)];
    expect(intradaySeparators(bars, ALL, 800)).toEqual([
      { index: 2, kind: 'day' }, { index: 4, kind: 'day' },
    ]);
  });

  it('goes by the day of the settings, not by the date written on the bar', () => {
    // The chart clock shows two dates, yet both bars belong to one trading day.
    const bars = [bar('2026-10-05T23:59:00', 10), bar('2026-10-06T00:00:00', 10), bar('2026-10-06T00:01:00', 11)];
    expect(intradaySeparators(bars, ALL, 800)).toEqual([{ index: 2, kind: 'day' }]);
  });

  it('falls back to the date on a bar that carries no day', () => {
    const bars = [bar('2026-10-05T23:59:00'), bar('2026-10-06T00:00:00'), bar('2026-10-06T00:01:00')];
    expect(intradaySeparators(bars, ALL, 800)).toEqual([{ index: 1, kind: 'day' }]);
  });

  it('puts a session line where a session begins and where one ends inside a day', () => {
    const bars = [
      bar('a', 10, 0), bar('b', 10, 540), bar('c', 10, 540), bar('d', 10, 0), bar('e', 10, 1_080),
      bar('f', 11, 1_080), bar('g', 11, 1_980),
    ];
    expect(intradaySeparators(bars, ALL, 800)).toEqual([
      { index: 1, kind: 'session' }, { index: 3, kind: 'session' }, { index: 4, kind: 'session' },
      // A new day gets the day line alone, also when the session changes with it or runs on through it.
      { index: 5, kind: 'day' }, { index: 6, kind: 'session' },
    ]);
  });

  it('looks only at the bars in view, and never draws a line before the first bar', () => {
    const bars = [bar('a', 10), bar('b', 11), bar('c', 12), bar('d', 13), bar('e', 14)];
    expect(intradaySeparators(bars, { startIndex: 2, endIndex: 4 }, 800)).toEqual([
      { index: 2, kind: 'day' }, { index: 3, kind: 'day' },
    ]);
    expect(intradaySeparators(bars, { startIndex: -5, endIndex: 2 }, 800)).toEqual([{ index: 1, kind: 'day' }]);
    expect(intradaySeparators([], ALL, 800)).toEqual([]);
    expect(intradaySeparators(bars, ALL, 0)).toEqual([]);
  });

  it('leaves the session lines out first, then the day lines, when they would crowd the chart', () => {
    const bars: OHLCBar[] = [];
    for (let day = 0; day < 20; day += 1) {
      bars.push(bar('x', day, 0), bar('x', day, day * 1_440 + 540), bar('x', day, 0));
    }
    const view = { startIndex: 0, endIndex: bars.length };
    // 19 day lines and 40 session lines: both fit on a wide chart.
    expect(intradaySeparators(bars, view, 2_000)).toHaveLength(59);
    // Room for the days alone.
    const daysOnly = intradaySeparators(bars, view, 600);
    expect(daysOnly).toHaveLength(19);
    expect(daysOnly.every((separator) => separator.kind === 'day')).toBe(true);
    // Too narrow even for the days.
    expect(intradaySeparators(bars, view, 200)).toEqual([]);
  });
});

describe('IEOD-01 I6 drawing the separators', () => {
  function recorder() {
    const calls: string[] = [];
    const ctx = {
      lineWidth: 0, strokeStyle: '', globalAlpha: 1,
      save: () => calls.push('save'),
      restore: () => calls.push('restore'),
      setLineDash: (dash: number[]) => calls.push(`dash ${dash.join(',')}`),
      beginPath: () => {},
      moveTo: (x: number, y: number) => calls.push(`from ${x},${y} alpha ${ctx.globalAlpha} ${ctx.strokeStyle}`),
      lineTo: (x: number, y: number) => calls.push(`to ${x},${y}`),
      stroke: () => {},
    };
    return { ctx, calls };
  }
  const scaleX = { barWidth: 10, barGap: 2, bodyWidth: 8, toPixel: (index: number) => index * 10 + 5, toIndex: () => 0 } as ScaleX;

  it('draws a day line solid and a session line dashed and fainter, at the left edge of the bar', () => {
    const { ctx, calls } = recorder();
    drawIntradaySeparators(
      ctx as unknown as CanvasRenderingContext2D,
      [{ index: 3, kind: 'day' }, { index: 7, kind: 'session' }],
      scaleX, 400, { axisText: '#888' },
    );
    expect(calls).toEqual([
      'save',
      'dash ', 'from 30.5,0 alpha 0.4 #888', 'to 30.5,400',
      'dash 3,4', 'from 70.5,0 alpha 0.28 #888', 'to 70.5,400',
      'restore',
    ]);
  });

  it('touches nothing when there is no line to draw', () => {
    const { ctx, calls } = recorder();
    drawIntradaySeparators(ctx as unknown as CanvasRenderingContext2D, [], scaleX, 400, { axisText: '#888' });
    expect(calls).toEqual([]);
  });
});
