import { describe, expect, it } from 'vitest';
import type { OHLCBar } from '@/engine/types';
import { aggregateBars, toBar } from '@/features/charts/chartDataUtils';
import { buildChartDisplayBars, DEFAULT_RENKO_SETTINGS } from '@/features/charts/chartTypeTransformService';
import { crosshairTimeOfBar, findCrosshairBarIndex } from '@/features/charts/drawingTimeframeAnchorService';

const day = (date: string) => Date.parse(`${date}T00:00:00Z`) / 86_400_000;

/** Daily bars as the charts hold them: the timestamp is the start of the day on the PC's clock. */
function dailyBars(dates: string[]): OHLCBar[] {
  return dates.map((date, index) => toBar({
    date, open: 100 + index, high: 102 + index, low: 98 + index, close: 101 + index, volume: 1_000,
  } as Parameters<typeof toBar>[0]));
}

/** 5-minute bars of an exchange at UTC+5:30, written on its own clock. `tradingDay` can differ from the date. */
function fiveMinuteBars(starts: Array<{ local: string; tradingDay?: string }>): OHLCBar[] {
  return starts.map(({ local, tradingDay }, index) => ({
    date: `${local}:00`,
    timestamp: Date.parse(`${local}:00+05:30`),
    open: 100 + index, high: 102 + index, low: 98 + index, close: 101 + index, volume: 1_000,
    dayKey: day(tradingDay ?? local.slice(0, 10)),
  }));
}

/** The date of the bar the other chart marks, or null when it marks none. */
function marked(from: OHLCBar[], hovered: number, to: OHLCBar[]): string | null {
  const index = findCrosshairBarIndex(to, crosshairTimeOfBar(from[hovered])!);
  return index < 0 ? null : to[index].date;
}

const DATES = ['2026-09-30', '2026-10-01', '2026-10-05', '2026-10-06', '2026-10-07', '2026-10-12'];
const daily = dailyBars(DATES);
const minutes = fiveMinuteBars([
  { local: '2026-10-05T09:15' }, { local: '2026-10-05T11:15' }, { local: '2026-10-05T15:25' },
  { local: '2026-10-06T09:15' }, { local: '2026-10-06T09:20' },
  { local: '2026-10-12T09:15' }, { local: '2026-10-12T15:25' },
]);

describe('the bar a synced crosshair marks on another chart', () => {
  it('marks the same day on a daily chart for every 5-minute bar, also on the newest day', () => {
    expect(minutes.map((_, index) => marked(minutes, index, daily))).toEqual([
      '2026-10-05', '2026-10-05', '2026-10-05', '2026-10-06', '2026-10-06', '2026-10-12', '2026-10-12',
    ]);
  });

  it('marks the first bar of the day on a 5-minute chart, and none when the day is not loaded', () => {
    expect(marked(daily, 2, minutes)).toBe('2026-10-05T09:15:00');
    expect(marked(daily, 5, minutes)).toBe('2026-10-12T09:15:00');
    expect(marked(daily, 0, minutes)).toBeNull();
    expect(marked(daily, 4, minutes)).toBeNull();
  });

  it('marks the week or month that holds the day, and the first day of a week the other way', () => {
    const weekly = aggregateBars(daily, 'W');
    const monthly = aggregateBars(daily, 'M');
    expect(marked(daily, 4, weekly)).toBe(weekly[1].date);
    expect(marked(minutes, 4, weekly)).toBe(weekly[1].date);
    expect(marked(daily, 0, monthly)).toBe(monthly[0].date);
    expect(marked(minutes, 6, monthly)).toBe(monthly[1].date);
    expect(marked(weekly, 1, daily)).toBe('2026-10-05');
    expect(marked(monthly, 1, daily)).toBe('2026-10-01');
  });

  it('goes by the trading day when a session runs past midnight', () => {
    const night = fiveMinuteBars([
      { local: '2026-10-05T23:55' }, { local: '2026-10-06T00:05', tradingDay: '2026-10-05' }, { local: '2026-10-06T18:00' },
    ]);
    expect(marked(night, 1, daily)).toBe('2026-10-05');
    expect(marked(night, 2, daily)).toBe('2026-10-06');
    expect(marked(daily, 3, night)).toBe('2026-10-06T18:00:00');
  });

  it('stays on the trading day between two intraday charts', () => {
    const thin = fiveMinuteBars([{ local: '2026-10-05T10:00' }, { local: '2026-10-05T12:00' }, { local: '2026-10-07T10:00' }]);
    expect(marked(minutes, 1, thin)).toBe('2026-10-05T10:00:00');
    // Before its first trade of the day: that first bar, not the day before.
    expect(marked(minutes, 0, thin)).toBe('2026-10-05T10:00:00');
    expect(marked(minutes, 3, thin)).toBeNull();
  });

  it('marks nothing before the first bar and on an empty chart', () => {
    expect(marked(dailyBars(['2026-01-05']), 0, daily)).toBeNull();
    expect(findCrosshairBarIndex([], { dayNumber: day('2026-10-05'), momentMs: null })).toBe(-1);
  });

  it('works with Renko bricks, which carry no day marks', () => {
    const steps = fiveMinuteBars([
      ...['09:15', '09:20', '09:25', '09:30'].map((time) => ({ local: `2026-10-05T${time}` })),
      ...['09:15', '09:20', '09:25', '09:30'].map((time) => ({ local: `2026-10-06T${time}` })),
    ]);
    const settings = { ...DEFAULT_RENKO_SETTINGS, boxSizeMode: 'traditional' as const, boxSize: 1 };
    const bricks = buildChartDisplayBars(steps, '5m', 'renko', 1, settings);
    expect(bricks.length).toBeGreaterThan(3);
    expect(bricks.every((brick) => brick.dayKey === undefined)).toBe(true);
    bricks.forEach((brick, index) => expect(marked(bricks, index, daily)).toBe(brick.date.slice(0, 10)));
    expect(marked(daily, 3, bricks)?.slice(0, 10)).toBe('2026-10-06');
  });
});
