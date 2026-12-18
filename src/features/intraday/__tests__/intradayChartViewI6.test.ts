import { describe, expect, it } from 'vitest';
import {
  createIntradayBarMarker,
  createIntradayChartView,
  intradayDisplayDate,
  intradaySessionKey,
} from '@/features/intraday/intradayChartView';
import { neutralIntradaySettings, type IntradaySettings } from '@/features/intraday/intradaySettings';

// IEOD-01 I6: the time written on an intraday bar, and the day and the session it belongs to.

const MINUTE_US = 60_000_000;
const DAY_MINUTES = 1_440;

/** A time on the UTC clock, in microseconds since 1970. */
function utc(year: number, month: number, day: number, hour = 0, minute = 0): number {
  return Date.UTC(year, month - 1, day, hour, minute) * 1_000;
}

function dayNumber(year: number, month: number, day: number): number {
  return Date.UTC(year, month - 1, day) / 86_400_000;
}

function settings(marketUtcOffsetMinutes: number, changes: Partial<IntradaySettings> = {}): IntradaySettings {
  return { ...neutralIntradaySettings(marketUtcOffsetMinutes), ...changes };
}

describe('IEOD-01 I6 the chart clock on a bar', () => {
  const at = utc(2026, 10, 5, 3, 45);

  it("turns the four chart clocks into one offset, or the PC's own clock", () => {
    const market = settings(330);
    expect(createIntradayChartView(market, { kind: 'pcLocal' }, -300))
      .toEqual({ settings: market, displayOffsetMinutes: null, pcUtcOffsetMinutes: -300 });
    expect(createIntradayChartView(market, { kind: 'market' }, -300).displayOffsetMinutes).toBe(330);
    expect(createIntradayChartView(market, { kind: 'utc' }, -300).displayOffsetMinutes).toBe(0);
    expect(createIntradayChartView(market, { kind: 'offset', minutes: 540 }, -300).displayOffsetMinutes).toBe(540);
    // A PC offset that cannot be right is not used.
    expect(createIntradayChartView(market, { kind: 'utc' }, 100_000).pcUtcOffsetMinutes).toBe(0);
  });

  it('writes one moment as the time each clock shows', () => {
    expect(intradayDisplayDate(at, 0)).toBe('2026-10-05T03:45:00');
    expect(intradayDisplayDate(at, 330)).toBe('2026-10-05T09:15:00');
    expect(intradayDisplayDate(at, -300)).toBe('2026-10-04T22:45:00');
    expect(intradayDisplayDate(at + 59_999_999, 0)).toBe('2026-10-05T03:45:59');
    const local = new Date(Date.UTC(2026, 9, 5, 3, 45));
    const pad = (value: number) => String(value).padStart(2, '0');
    expect(intradayDisplayDate(at, null)).toBe(
      `${local.getFullYear()}-${pad(local.getMonth() + 1)}-${pad(local.getDate())}`
        + `T${pad(local.getHours())}:${pad(local.getMinutes())}:00`,
    );
  });

  it('shows the start of a bar, or its end when the settings say so', () => {
    const start = createIntradayBarMarker(createIntradayChartView(settings(330), { kind: 'market' }, 0));
    const end = createIntradayBarMarker(
      createIntradayChartView(settings(330, { barTimeShows: 'end' }), { kind: 'market' }, 0),
    );
    expect(start(at, at + 5 * MINUTE_US).date).toBe('2026-10-05T09:15:00');
    expect(end(at, at + 5 * MINUTE_US).date).toBe('2026-10-05T09:20:00');
    // The day and the session go by the start of the bar either way.
    expect(end(at, at + 5 * MINUTE_US).dayKey).toBe(start(at, at + 5 * MINUTE_US).dayKey);
  });
});

describe('IEOD-01 I6 the day a bar belongs to', () => {
  // 19:00 UTC on 5 October is 00:30 on 6 October on a market clock of UTC+05:30.
  const late = utc(2026, 10, 5, 19, 0);

  it("follows the market's clock, whatever clock the chart shows", () => {
    const mark = createIntradayBarMarker(createIntradayChartView(settings(330), { kind: 'utc' }, 0));
    const marks = mark(late, late + MINUTE_US);
    expect(marks.date).toBe('2026-10-05T19:00:00');
    expect(marks.dayKey).toBe(dayNumber(2026, 10, 6));
    expect(mark(late - 31 * MINUTE_US, late).dayKey).toBe(dayNumber(2026, 10, 5));
  });

  it('follows the PC clock when "Daily bars use" is local time', () => {
    const local = settings(330, { dailyBarsUse: 'localTime' });
    const mark = createIntradayBarMarker(createIntradayChartView(local, { kind: 'utc' }, -300));
    expect(mark(late, late + MINUTE_US).dayKey).toBe(dayNumber(2026, 10, 5));
    // 04:59 UTC is still the day before at UTC-05:00, and 05:00 UTC begins the day.
    expect(mark(utc(2026, 10, 6, 4, 59), 0).dayKey).toBe(dayNumber(2026, 10, 5));
    expect(mark(utc(2026, 10, 6, 5, 0), 0).dayKey).toBe(dayNumber(2026, 10, 6));
  });

  it('begins the day with the night session when "Daily bars use" is the session times', () => {
    const sessions = settings(0, {
      daySession: { startMinute: 540, endMinute: 1_020 },
      nightSession: { startMinute: 1_080, endMinute: 120 },
      dailyBarsUse: 'sessionTimes',
    });
    const mark = createIntradayBarMarker(createIntradayChartView(sessions, { kind: 'utc' }, 0));
    expect(mark(utc(2026, 10, 5, 10, 0), 0).dayKey).toBe(dayNumber(2026, 10, 5));
    expect(mark(utc(2026, 10, 5, 17, 59), 0).dayKey).toBe(dayNumber(2026, 10, 5));
    // The night session from 18:00 opens the day that is known by the next date.
    expect(mark(utc(2026, 10, 5, 18, 0), 0).dayKey).toBe(dayNumber(2026, 10, 6));
    expect(mark(utc(2026, 10, 6, 1, 0), 0).dayKey).toBe(dayNumber(2026, 10, 6));
    expect(mark(utc(2026, 10, 6, 10, 0), 0).dayKey).toBe(dayNumber(2026, 10, 6));
  });

  it('falls back to UTC days without sessions when the settings break a rule', () => {
    const broken = settings(330, { filtering: 'daySessionOnly' });
    const mark = createIntradayBarMarker(createIntradayChartView(broken, { kind: 'market' }, 0));
    expect(mark(late, late + MINUTE_US)).toEqual({
      date: '2026-10-06T00:30:00', dayKey: dayNumber(2026, 10, 5), sessionKey: 0,
    });
  });
});

describe('IEOD-01 I6 the session a bar belongs to', () => {
  const day = dayNumber(2026, 10, 5);

  it('is nothing when no session is set', () => {
    expect(intradaySessionKey(settings(0), utc(2026, 10, 5, 10, 0))).toBe(0);
  });

  it('is the start of the day session for every bar inside it', () => {
    const market = settings(0, { daySession: { startMinute: 540, endMinute: 1_020 } });
    const key = day * DAY_MINUTES + 540;
    expect(intradaySessionKey(market, utc(2026, 10, 5, 8, 59))).toBe(0);
    expect(intradaySessionKey(market, utc(2026, 10, 5, 9, 0))).toBe(key);
    expect(intradaySessionKey(market, utc(2026, 10, 5, 16, 59))).toBe(key);
    expect(intradaySessionKey(market, utc(2026, 10, 5, 17, 0))).toBe(0);
    expect(intradaySessionKey(market, utc(2026, 10, 6, 9, 0))).toBe(key + DAY_MINUTES);
  });

  it('keeps a night session that runs through midnight as one session', () => {
    const market = settings(0, {
      daySession: { startMinute: 540, endMinute: 1_020 },
      nightSession: { startMinute: 1_080, endMinute: 120 },
    });
    const night = day * DAY_MINUTES + 1_080;
    expect(intradaySessionKey(market, utc(2026, 10, 5, 17, 30))).toBe(0);
    expect(intradaySessionKey(market, utc(2026, 10, 5, 18, 0))).toBe(night);
    expect(intradaySessionKey(market, utc(2026, 10, 5, 23, 59))).toBe(night);
    expect(intradaySessionKey(market, utc(2026, 10, 6, 1, 59))).toBe(night);
    expect(intradaySessionKey(market, utc(2026, 10, 6, 2, 0))).toBe(0);
    expect(intradaySessionKey(market, utc(2026, 10, 6, 9, 0))).toBe((day + 1) * DAY_MINUTES + 540);
  });

  it("reads the session hours on the market's clock", () => {
    const market = settings(330, { daySession: { startMinute: 555, endMinute: 930 } });
    // 03:45 UTC is 09:15 at UTC+05:30.
    expect(intradaySessionKey(market, utc(2026, 10, 5, 3, 44))).toBe(0);
    expect(intradaySessionKey(market, utc(2026, 10, 5, 3, 45))).toBe(day * DAY_MINUTES + 555);
    expect(intradaySessionKey(market, utc(2026, 10, 5, 9, 59))).toBe(day * DAY_MINUTES + 555);
    expect(intradaySessionKey(market, utc(2026, 10, 5, 10, 0))).toBe(0);
  });
});
