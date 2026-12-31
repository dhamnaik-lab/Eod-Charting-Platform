import { describe, expect, it } from 'vitest';
import { barHoldsEarlierDay, pcDayNumber, placeOfDay, placeOfMoment, timeOfBarIndex, type BarCalendar } from '../barTimes';
import type { ChartTimeframe, OHLCBar } from '../types';

// The time of a place outside the bars, and the place of a time outside them.

const DAY = 86_400_000;
const dayNumber = (date: string) => Date.parse(`${date}T00:00:00Z`) / DAY;
const dateOf = (time: number | undefined) => {
  const at = new Date(time!);
  return [at.getFullYear(), at.getMonth() + 1, at.getDate()].map((part) => String(part).padStart(2, '0')).join('-');
};
const price = { open: 100, high: 101, low: 99, close: 100, volume: 1 };

function daily(...dates: string[]): OHLCBar[] {
  return dates.map((date) => {
    const [year, month, day] = date.split('-').map(Number);
    return { ...price, date, timestamp: new Date(year, month - 1, day).getTime() };
  });
}

/** Every weekday between two dates, without the days left out. */
function weekdays(from: string, to: string, without: string[] = []): OHLCBar[] {
  const dates: string[] = [];
  for (let day = dayNumber(from); day <= dayNumber(to); day += 1) {
    const at = new Date(day * DAY);
    const date = at.toISOString().slice(0, 10);
    if (at.getUTCDay() % 6 !== 0 && !without.includes(date)) dates.push(date);
  }
  return daily(...dates);
}

/** Bars of a market 5 hours 30 minutes ahead of UTC, 09:15 to 15:30, on these dates. */
function session(dates: string[], minutes: number, { from = 555, to = 930, older = false } = {}): OHLCBar[] {
  const bars = dates.flatMap((date, index) => {
    const start = Date.parse(`${date}T00:00:00Z`) - 330 * 60_000;
    const end = index === dates.length - 1 ? to : 930;
    return Array.from({ length: Math.ceil((end - from) / minutes) }, (_, slot): OHLCBar => {
      const at = from + slot * minutes;
      const clock = `${String(Math.floor(at / 60)).padStart(2, '0')}:${String(at % 60).padStart(2, '0')}:00`;
      return { ...price, date: `${date}T${clock}`, timestamp: start + at * 60_000, dayKey: dayNumber(date) };
    });
  });
  if (older) bars[0] = { ...bars[0], olderBarsNotLoaded: true };
  return bars;
}
const inIndia = (time: number | undefined) => new Date(time! + 330 * 60_000).toISOString().slice(0, 16).replace('T', ' ');

/** Every place from the one before `far` up to the one after it has a time that leads back to it. */
function leadsBack(bars: OHLCBar[], calendar: BarCalendar, far: number, before = far): void {
  const intraday = bars[0].date.length > 10;
  const place = (index: number) => {
    const time = timeOfBarIndex(bars, index, calendar)!;
    return intraday ? placeOfMoment(bars, time, calendar) : placeOfDay(bars, pcDayNumber(time), calendar);
  };
  for (let ahead = 1; ahead <= far; ahead += 1) {
    expect(place(bars.length - 1 + ahead)).toEqual({ index: bars.length - 1 + ahead, known: true });
  }
  for (let back = 1; back <= before; back += 1) expect(place(-back)).toEqual({ index: -back, known: true });
}

describe('daily bars', () => {
  // Wednesday 21 January 2026. Monday the 26th is a holiday.
  const bars = weekdays('2025-12-01', '2026-01-21');
  const last = bars.length - 1;

  it('goes on with the next weekdays', () => {
    expect([1, 2, 3, 4].map((ahead) => dateOf(timeOfBarIndex(bars, last + ahead, { timeframe: 'D' }))))
      .toEqual(['2026-01-22', '2026-01-23', '2026-01-26', '2026-01-27']);
    leadsBack(bars, { timeframe: 'D' }, 30);
  });

  it('leaves out a known holiday, and puts that day itself on the bar before it', () => {
    const calendar = { timeframe: 'D' as const, holidays: new Set([dayNumber('2026-01-26')]) };
    expect(dateOf(timeOfBarIndex(bars, last + 3, calendar))).toBe('2026-01-27');
    expect(placeOfDay(bars, dayNumber('2026-01-26'), calendar)).toEqual({ index: last + 2, known: true });
    expect(placeOfDay(bars, dayNumber('2026-01-25'), calendar)).toEqual({ index: last + 2, known: true });
    leadsBack(bars, calendar, 30);
  });

  it('counts back from the first bar in the same way', () => {
    expect(dateOf(timeOfBarIndex(bars, -1, { timeframe: 'D' }))).toBe('2025-11-28');
    expect(placeOfDay(bars, dayNumber('2025-11-24'), { timeframe: 'D' })).toEqual({ index: -5, known: true });
  });

  it('keeps the weekend of a market that trades on it, but not for one special Saturday', () => {
    const everyDay = daily(...Array.from({ length: 30 }, (_, index) => new Date((dayNumber('2026-01-01') + index) * DAY).toISOString().slice(0, 10)));
    expect(dateOf(timeOfBarIndex(everyDay, 30, { timeframe: 'D' }))).toBe('2026-01-31');
    leadsBack(everyDay, { timeframe: 'D' }, 20);
    const everyOther = everyDay.filter((_, index) => index % 2 === 0);
    expect(dateOf(timeOfBarIndex(everyOther, everyOther.length, { timeframe: '2D' }))).toBe('2026-01-31');
    const special = daily(...weekdays('2026-01-05', '2026-01-23').map((bar) => bar.date), '2026-01-24');
    expect(dateOf(timeOfBarIndex(special, special.length, { timeframe: 'D' }))).toBe('2026-01-26');
  });
});

describe('longer bars', () => {
  const cases: Array<[ChartTimeframe, string[], string[]]> = [
    ['W', ['2025-12-01', '2025-12-08', '2025-12-15'], ['2025-12-22', '2025-12-29', '2026-01-05']],
    // The last week began with a holiday. The next ones begin on Monday again.
    ['W', ['2025-12-08', '2025-12-16'], ['2025-12-22', '2025-12-29', '2026-01-05']],
    ['M', ['2025-10-01', '2025-11-03', '2025-12-01'], ['2026-01-01', '2026-02-02', '2026-03-02']],
    ['Q', ['2025-04-01', '2025-07-01', '2025-10-01'], ['2026-01-01', '2026-04-01', '2026-07-01']],
    ['Y', ['2023-01-02', '2024-01-01', '2025-01-01'], ['2026-01-01', '2027-01-01', '2028-01-03']],
    // The count of days and weeks starts again with the year.
    ['3D', ['2025-12-23', '2025-12-26'], ['2025-12-31', '2026-01-01', '2026-01-06']],
    ['2W', ['2025-12-01', '2025-12-15'], ['2025-12-29', '2026-01-05', '2026-01-19']],
    ['5M', ['2025-01-01', '2025-06-02'], ['2025-11-03', '2026-01-01', '2026-06-01']],
    ['6M', ['2025-01-01', '2025-07-01'], ['2026-01-01', '2026-07-01', '2027-01-01']],
  ];
  it.each(cases)('%s bars go on with the first trading day of the next ones', (timeframe, dates, next) => {
    const bars = daily(...dates);
    expect(next.map((_, index) => dateOf(timeOfBarIndex(bars, bars.length + index, { timeframe })))).toEqual(next);
    leadsBack(bars, { timeframe }, 12, 0);
  });

  it.each(['W', 'M', 'Q', 'Y', '6M'] as ChartTimeframe[])('%s bars lead back from places before the first one', (timeframe) => {
    leadsBack(daily('2024-01-01', '2024-07-01'), { timeframe }, 0, 12);
  });

  it('puts a day of the last week, month or year on that bar', () => {
    const weeks = daily('2025-12-08', '2025-12-16');
    expect(placeOfDay(weeks, dayNumber('2025-12-19'), { timeframe: 'W' }).index).toBe(1);
    expect(placeOfDay(weeks, dayNumber('2025-12-26'), { timeframe: 'W' }).index).toBe(2);
  });

  it('gives the holiday at the start of a week or month to the bar of that week or month', () => {
    const weeks = daily('2025-12-08', '2025-12-16');
    expect(barHoldsEarlierDay(weeks, 1, dayNumber('2025-12-15'), { timeframe: 'W' })).toBe(true);
    expect(barHoldsEarlierDay(weeks, 1, dayNumber('2025-12-12'), { timeframe: 'W' })).toBe(false);
    expect(barHoldsEarlierDay(weeks, 1, dayNumber('2025-12-15'), { timeframe: 'D' })).toBe(false);
    // With Sunday as the first day of the week.
    expect(barHoldsEarlierDay(weeks, 1, dayNumber('2025-12-14'), { timeframe: 'W', weekStartsOn: 6 })).toBe(true);
    expect(barHoldsEarlierDay(daily('2026-01-01', '2026-02-02'), 1, dayNumber('2026-02-01'), { timeframe: 'M' })).toBe(true);
  });

  it('tells the kind of bars by the days between them when no time frame is given', () => {
    expect(dateOf(timeOfBarIndex(daily('2025-12-01', '2025-12-08', '2025-12-15'), 3))).toBe('2025-12-22');
    expect(dateOf(timeOfBarIndex(daily('2025-10-01', '2025-11-03', '2025-12-01'), 3))).toBe('2026-01-01');
    expect(dateOf(timeOfBarIndex(daily('2025-04-01', '2025-07-01', '2025-10-01'), 3))).toBe('2026-01-01');
    expect(dateOf(timeOfBarIndex(daily('2023-01-02', '2024-01-01', '2025-01-01'), 3))).toBe('2026-01-01');
  });
});

describe('intraday bars', () => {
  const dates = weekdays('2026-01-05', '2026-01-22').map((bar) => bar.date);

  it('goes on to the end of the day and then with the next trading day', () => {
    // Thursday 22 January, up to the bar of 15:15.
    const bars = session(dates, 5, { to: 920 });
    const at = (ahead: number, calendar: BarCalendar = { timeframe: '5m' }) => inIndia(timeOfBarIndex(bars, bars.length - 1 + ahead, calendar));
    expect([1, 2, 3, 4].map((ahead) => at(ahead))).toEqual(['2026-01-22 15:20', '2026-01-22 15:25', '2026-01-23 09:15', '2026-01-23 09:20']);
    expect(at(2 + 75 + 1)).toBe('2026-01-26 09:15');
    expect(at(2 + 75 + 1, { timeframe: '5m', holidays: new Set([dayNumber('2026-01-26')]) })).toBe('2026-01-27 09:15');
    leadsBack(bars, { timeframe: '5m' }, 400);
    leadsBack(bars, { timeframe: '5m', holidays: new Set([dayNumber('2026-01-26'), dayNumber('2026-01-01')]) }, 400);
  });

  it('puts a moment inside a bar on that bar, and one at night on the last bar before it', () => {
    const bars = session(dates, 5, { to: 920 });
    const last = bars.length - 1;
    const moment = (date: string, clock: string) => Date.parse(`${date}T${clock}:00Z`) - 330 * 60_000;
    const place = (date: string, clock: string) => placeOfMoment(bars, moment(date, clock), { timeframe: '5m' }).index - last;
    expect(place('2026-01-22', '15:19')).toBe(0);
    expect(place('2026-01-22', '15:23')).toBe(1);
    expect(place('2026-01-22', '21:00')).toBe(2);
    expect(place('2026-01-24', '11:00')).toBe(2 + 75);
    expect(place('2026-01-26', '09:16')).toBe(2 + 75 + 1);
  });

  it('puts a day on its first bar, before and after the loaded bars', () => {
    const bars = session(dates, 60, { older: true });
    const day = (date: string) => placeOfDay(bars, dayNumber(date), { timeframe: '1h' }).index;
    // Seven hourly bars a day, from 09:15 to 15:15.
    expect(day('2026-01-23') - (bars.length - 1)).toBe(1);
    expect(day('2026-01-26') - (bars.length - 1)).toBe(8);
    expect(day('2026-01-02')).toBe(-7);
    expect(day('2025-12-31')).toBe(-21);
  });

  it('does not take a short special day, or minutes without a trade, for the usual day', () => {
    const muhurat = Array.from({ length: 12 }, (_, slot): OHLCBar => ({
      ...price, date: `2026-01-21T18:${String(slot * 5).padStart(2, '0')}:00`, dayKey: dayNumber('2026-01-21'),
      timestamp: Date.parse('2026-01-21T00:00:00Z') - 330 * 60_000 + (18 * 60 + slot * 5) * 60_000,
    }));
    const all = session(dates.filter((date) => date !== '2026-01-21'), 5);
    const first = all.findIndex((bar) => bar.dayKey === dayNumber('2026-01-22'));
    const bars = [...all.slice(0, first), ...muhurat, ...all.slice(first)];
    expect(inIndia(timeOfBarIndex(bars, bars.length + 74, { timeframe: '5m' }))).toBe('2026-01-23 15:25');
    // A share that trades in three of four bars, each day in other ones.
    const thin = session(dates, 5).filter((_, index) => index % 4 !== 1);
    expect(inIndia(timeOfBarIndex(thin, thin.length, { timeframe: '5m' }))).toBe('2026-01-22 15:25');
    expect(inIndia(timeOfBarIndex(thin, thin.length + 75, { timeframe: '5m' }))).toBe('2026-01-23 15:25');
  });

  it('puts the time of the newest bar on that bar, not before the first one', () => {
    const bars = session(dates, 5);
    expect(placeOfMoment(bars, bars[bars.length - 1].timestamp, { timeframe: '5m' })).toEqual({ index: bars.length - 1, known: true });
  });

  it('keeps the hours of now in a market whose clocks changed a few days ago', () => {
    const hour = (count: number) => count * 3_600_000;
    const wasEarlier = dates.slice(0, 8);
    const bars = session(dates, 30).map((bar) => (wasEarlier.includes(bar.date.slice(0, 10)) ? { ...bar, timestamp: bar.timestamp + hour(1) } : bar));
    leadsBack(bars, { timeframe: '30m' }, 60, 0);
    expect(inIndia(timeOfBarIndex(bars, bars.length, { timeframe: '30m' }))).toBe('2026-01-23 09:15');
    expect(inIndia(timeOfBarIndex(bars, bars.length + 13, { timeframe: '30m' }))).toBe('2026-01-26 09:15');
  });

  it('goes on evenly, and counts nothing back, when no whole day is loaded or bars do not follow the clock', () => {
    const part = session(['2026-01-22'], 1, { to: 700, older: true });
    expect(inIndia(timeOfBarIndex(part, part.length + 1, { timeframe: '1m' }))).toBe('2026-01-22 11:41');
    expect(timeOfBarIndex(part, -1, { timeframe: '1m' })).toBeUndefined();
    expect(placeOfMoment(part, part[0].timestamp - 60_000, { timeframe: '1m' })).toEqual({ index: -1, known: false });
    expect(placeOfDay(part, dayNumber('2026-01-27'), { timeframe: '1m' }).known).toBe(false);
    leadsBack(part, { timeframe: '1m' }, 12, 0);

    let time = part[0].timestamp;
    const ticks = Array.from({ length: 300 }, (_, index): OHLCBar => {
      time += [700, 1_300, 900, 1_000][index % 4];
      return { ...part[0], timestamp: time };
    });
    leadsBack(ticks, { timeframe: '100t' }, 12, 0);
    expect(timeOfBarIndex(ticks, 302, { timeframe: '100t' })! - ticks[299].timestamp).toBe(3_000);
  });
});

it('gives a bar its own time, and nothing without bars', () => {
  const bars = daily('2026-01-05', '2026-01-06');
  expect(timeOfBarIndex(bars, 1)).toBe(bars[1].timestamp);
  expect(timeOfBarIndex([], 3)).toBeUndefined();
  expect(timeOfBarIndex(bars, Number.NaN)).toBeUndefined();
});
