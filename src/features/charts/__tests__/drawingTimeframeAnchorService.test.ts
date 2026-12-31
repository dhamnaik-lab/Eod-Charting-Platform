import { describe, expect, it } from 'vitest';
import type { ChartDrawing, ChartTimeframe, OHLCBar } from '@/engine/types';
import { remapDrawingsAcrossTimeframe } from '@/features/charts/drawingTimeframeAnchorService';

function bar(date: string, close: number): OHLCBar {
  return {
    date,
    // As the chart builds it: the start of the date on the PC's clock.
    timestamp: new Date(`${date}T00:00:00`).getTime(),
    open: close,
    high: close + 1,
    low: close - 1,
    close,
    volume: 1,
  };
}

const dailyBars = [
  bar('2026-08-03', 100),
  bar('2026-08-04', 101),
  bar('2026-08-05', 102),
  bar('2026-08-06', 103),
  bar('2026-08-07', 104),
  bar('2026-08-10', 105),
  bar('2026-08-11', 106),
  bar('2026-08-12', 107),
  bar('2026-08-13', 108),
  bar('2026-08-14', 109),
];

const weeklyBars = [
  { ...dailyBars[0], high: 105, low: 99, close: 104 },
  { ...dailyBars[5], high: 110, low: 104, close: 109 },
];

const common = {
  color: '#3b82f6',
  lineWidth: 1.4,
  lineStyle: 'solid' as const,
  locked: false,
  paneId: 'price' as const,
};

describe('drawingTimeframeAnchorService', () => {
  it('preserves exact daily anchor timestamps through D -> W -> D remapping', () => {
    const original: ChartDrawing = {
      ...common,
      id: 'range',
      kind: 'dateRange',
      startIndex: 2,
      startPrice: 102,
      endIndex: 7,
      endPrice: 107,
    };

    const weekly = remapDrawingsAcrossTimeframe([original], dailyBars, weeklyBars)[0];
    expect(weekly).toMatchObject({ startIndex: 0, endIndex: 1 });
    expect('startTimestamp' in weekly ? weekly.startTimestamp : undefined).toBe(dailyBars[2].timestamp);
    expect('endTimestamp' in weekly ? weekly.endTimestamp : undefined).toBe(dailyBars[7].timestamp);

    const dailyAgain = remapDrawingsAcrossTimeframe([weekly], weeklyBars, dailyBars)[0];
    expect(dailyAgain).toMatchObject({ startIndex: 2, endIndex: 7 });
  });

  it('remaps one-point drawings to the aggregated bar and restores their original date', () => {
    const originals: ChartDrawing[] = [
      { ...common, id: 'cross', kind: 'crossLine', barIndex: 8, price: 108 },
      { ...common, id: 'marker', kind: 'arrowMarker', barIndex: 8, price: 108 },
      { ...common, id: 'up', kind: 'arrowUp', barIndex: 8, price: 108 },
      { ...common, id: 'down', kind: 'arrowDown', barIndex: 8, price: 108 },
    ];

    const weekly = remapDrawingsAcrossTimeframe(originals, dailyBars, weeklyBars);
    weekly.forEach((drawing) => {
      expect(drawing).toMatchObject({ barIndex: 1 });
      expect('anchorTimestamp' in drawing ? drawing.anchorTimestamp : undefined).toBe(dailyBars[8].timestamp);
    });

    const dailyAgain = remapDrawingsAcrossTimeframe(weekly, weeklyBars, dailyBars);
    dailyAgain.forEach((drawing) => expect(drawing).toMatchObject({ barIndex: 8 }));
  });

  it('preserves every generalized D3 multi-anchor timestamp through D -> W -> D remapping', () => {
    const original: ChartDrawing = {
      ...common,
      id: 'triangle',
      kind: 'triangle',
      anchors: [
        { barIndex: 2, price: 102 },
        { barIndex: 7, price: 107 },
        { barIndex: 8, price: 108 },
      ],
    };
    const weekly = remapDrawingsAcrossTimeframe([original], dailyBars, weeklyBars)[0];
    expect('anchors' in weekly ? weekly.anchors.map((anchor) => anchor.barIndex) : []).toEqual([0, 1, 1]);
    expect('anchors' in weekly ? weekly.anchors.map((anchor) => anchor.timestamp) : []).toEqual([
      dailyBars[2].timestamp,
      dailyBars[7].timestamp,
      dailyBars[8].timestamp,
    ]);
    const dailyAgain = remapDrawingsAcrossTimeframe([weekly], weeklyBars, dailyBars)[0];
    expect('anchors' in dailyAgain ? dailyAgain.anchors.map((anchor) => anchor.barIndex) : []).toEqual([2, 7, 8]);
  });

  it('preserves D2 two-anchor dates through D -> W -> D remapping', () => {
    const original: ChartDrawing = {
      ...common,
      id: 'ellipse',
      kind: 'ellipse',
      startIndex: 2,
      startPrice: 102,
      endIndex: 7,
      endPrice: 107,
    };
    const weekly = remapDrawingsAcrossTimeframe([original], dailyBars, weeklyBars)[0];
    expect(weekly).toMatchObject({ startIndex: 0, endIndex: 1 });
    const dailyAgain = remapDrawingsAcrossTimeframe([weekly], weeklyBars, dailyBars)[0];
    expect(dailyAgain).toMatchObject({ startIndex: 2, endIndex: 7 });
  });
});

describe('points outside the bars', () => {
  const HOLIDAY = Date.UTC(2026, 0, 26) / 86_400_000;
  const weekday = (year: number, month: number, day: number): OHLCBar | null => {
    const at = new Date(year, month - 1, day);
    if (at.getDay() % 6 === 0) return null;
    const date = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    return { date, timestamp: at.getTime(), open: 1, high: 2, low: 0, close: 1, volume: 1 };
  };
  /** Weekdays of December 2025 and January 2026 up to a day of January. */
  const daily = (to: number, without: number[] = []): OHLCBar[] => [
    ...Array.from({ length: 31 }, (_, index) => weekday(2025, 12, index + 1)),
    ...Array.from({ length: to }, (_, index) => (without.includes(index + 1) ? null : weekday(2026, 1, index + 1))),
  ].filter((bar): bar is OHLCBar => bar !== null);
  const hourly = (days: readonly OHLCBar[]): OHLCBar[] => days.flatMap((day) => Array.from({ length: 7 }, (_, slot): OHLCBar => {
    const clock = `${String(9 + slot).padStart(2, '0')}:15:00`;
    return {
      ...day, date: `${day.date}T${clock}`, timestamp: day.timestamp + (9 + slot) * 3_600_000 + 900_000,
      dayKey: Date.parse(`${day.date}T00:00:00Z`) / 86_400_000,
    };
  }));
  const line = (startIndex: number, endIndex: number, extra: object = {}) => ({
    id: 'line', kind: 'trendline', color: '#fff', lineWidth: 1, startIndex, startPrice: 1, endIndex, endPrice: 2, ...extra,
  } as ChartDrawing);
  const places = (drawing: ChartDrawing) => ('startIndex' in drawing ? [drawing.startIndex, drawing.endIndex, drawing.offLoadedBars] : []);
  const options = (sourceTimeframe: ChartTimeframe, targetTimeframe: ChartTimeframe = sourceTimeframe) => ({
    sourceTimeframe, targetTimeframe, calendar: { holidays: new Set([HOLIDAY]) },
  });

  it('stay on their day while the next bars arrive, also over a holiday that nobody knew of', () => {
    const now = daily(21);
    const last = now.length - 1;
    // Four trading days ahead: Thursday, Friday, Monday the 26th and Tuesday the 27th.
    const [ahead] = remapDrawingsAcrossTimeframe([line(10, last + 4)], now, now, { sourceTimeframe: 'D', targetTimeframe: 'D' });
    const [nextDay] = remapDrawingsAcrossTimeframe([ahead], now, daily(22), { sourceTimeframe: 'D', targetTimeframe: 'D' });
    expect(places(nextDay)).toEqual([10, last + 4, undefined]);
    const later = daily(30, [26]);
    const [arrived] = remapDrawingsAcrossTimeframe([nextDay], daily(22), later, options('D'));
    const end = places(arrived)[1] as number;
    expect(later[end].date).toBe('2026-01-27');
  });

  it('go from daily to hours, weeks and months and back to the same day', () => {
    const days = daily(21);
    const last = days.length - 1;
    const [drawn] = remapDrawingsAcrossTimeframe([line(5, last + 3)], days, days, options('D'));
    const hours = hourly(days.slice(20));
    hours[0] = { ...hours[0], olderBarsNotLoaded: true };
    const [onHours] = remapDrawingsAcrossTimeframe([drawn], days, hours, options('D', '1h'));
    // 15 trading days before the loaded hours, and the first hour of the third trading day after them.
    expect(places(onHours)).toEqual([-15 * 7, hours.length + 2 * 7, undefined]);
    expect(places(remapDrawingsAcrossTimeframe([onHours], hours, days, options('1h', 'D'))[0])).toEqual([5, last + 3, undefined]);
    // Older hours arrive: the drawing is on its bars.
    const allHours = hourly(days);
    expect(places(remapDrawingsAcrossTimeframe([onHours], hours, allHours, options('1h'))[0])).toEqual([5 * 7, allHours.length + 2 * 7, undefined]);

    for (const timeframe of ['W', 'M'] as const) {
      const bars = days.filter((bar) => (timeframe === 'M' ? bar.date.endsWith('-01') : new Date(bar.timestamp).getDay() === 1));
      const [longer] = remapDrawingsAcrossTimeframe([drawn], days, bars, options('D', timeframe));
      expect(places(remapDrawingsAcrossTimeframe([longer], bars, days, options(timeframe, 'D'))[0])).toEqual([5, last + 3, undefined]);
    }
  });

  it('put a holiday at the start of a week on the bar of that week', () => {
    const weeks = daily(30, [26]).filter((bar) => [1, 2].includes(new Date(bar.timestamp).getDay()) && !['01-20', '01-06', '01-13', '12-02', '12-09', '12-16', '12-23', '12-30'].some((part) => bar.date.endsWith(part)));
    expect(weeks[weeks.length - 1].date).toBe('2026-01-27');
    const at = line(0, 0, { startTimestamp: weeks[0].timestamp, endTimestamp: new Date(2026, 0, 26).getTime() });
    expect(places(remapDrawingsAcrossTimeframe([at], weeks, weeks, options('W'))[0])).toEqual([0, weeks.length - 1, undefined]);
  });

  it('stay on every bar while older hours load in front and new ones arrive, the newest bar too', () => {
    const all = hourly(daily(21));
    for (const from of [0, 35]) {
      for (let to = all.length - 9; to <= all.length; to += 1) {
        const before = all.slice(70, to);
        const last = before.length - 1;
        const [drawn] = remapDrawingsAcrossTimeframe([line(0, last), line(last - 3, last + 4)], before, before, options('1h'));
        expect(places(drawn)).toEqual([0, last, undefined]);
        const older = all.slice(from, to);
        expect(places(remapDrawingsAcrossTimeframe([drawn], before, older, options('1h'))[0])).toEqual([70 - from, 70 - from + last, undefined]);
        // Then hour by hour: the point ahead waits for its own bar, sits on it, and stays there.
        let [ahead] = remapDrawingsAcrossTimeframe([line(last - 3, last + 4)], before, before, options('1h'));
        let shown = before;
        for (let next = to + 1; next <= all.length; next += 1) {
          const now = all.slice(70, next);
          [ahead] = remapDrawingsAcrossTimeframe([ahead], shown, now, options('1h'));
          shown = now;
          expect(places(ahead)).toEqual([last - 3, last + 4, undefined]);
        }
      }
    }
  });
});
