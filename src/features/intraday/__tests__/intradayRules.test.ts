import { describe, expect, it } from 'vitest';
import {
  chartClockOffsetMinutes,
  formatSessionMinute,
  formatUtcOffset,
  neutralIntradaySettings,
  parseSessionMinute,
  parseUtcOffset,
  validateIntradaySettings,
  WEEKDAYS,
  type IntradaySettings,
} from '@/features/intraday/intradaySettings';
import {
  barDisplayTimeUs,
  civilFromDayNumber,
  intradayBarBoundsUs,
  isVisible,
  MAX_ABS_TIME_US,
  MICROS_PER_DAY,
  segmentBoundsUs,
  tradingDay,
  weekdayOfDayNumber,
  weekStartDayNumber,
} from '@/features/intraday/intradayTime';
import {
  createTimeFrame,
  formatTimeFrame,
  isIntradayTimeFrame,
  legacyTimeFrameLetter,
  maxTimeFrameCount,
  parseTimeFrame,
  TIME_FRAME_UNITS,
  timeFrameFixedSeconds,
  timeFrameSource,
  timeFrameUnitSuffix,
  type TimeFrame,
  type TimeFrameUnit,
} from '@/features/intraday/timeFrame';

function frame(text: string): TimeFrame {
  const parsed = parseTimeFrame(text);
  if (!parsed) throw new Error(`time frame ${text} refused`);
  return parsed;
}

/** UTC microseconds of a UTC date and time. */
function utc(year: number, month: number, day: number, hour = 0, minute = 0, second = 0): number {
  return Date.UTC(year, month - 1, day, hour, minute, second) * 1_000;
}

describe('time frame model', () => {
  it('keeps the limits of the design', () => {
    const limits: [TimeFrameUnit, number][] = [
      ['tick', 10_000],
      ['second', 3_599],
      ['minute', 1_439],
      ['hour', 23],
      ['day', 365],
      ['week', 52],
      ['month', 12],
      ['quarter', 1],
      ['year', 1],
      ['range', 10_000],
    ];
    expect(limits.map(([unit]) => unit)).toEqual(TIME_FRAME_UNITS);
    for (const [unit, max] of limits) {
      expect(maxTimeFrameCount(unit)).toBe(max);
      expect(createTimeFrame(0, unit)).toBeNull();
      expect(createTimeFrame(1, unit)).toEqual({ count: 1, unit });
      expect(createTimeFrame(max, unit)).toEqual({ count: max, unit });
      expect(createTimeFrame(max + 1, unit)).toBeNull();
      expect(createTimeFrame(1.5, unit)).toBeNull();
      expect(createTimeFrame(Number.NaN, unit)).toBeNull();
      expect(parseTimeFrame(`1${timeFrameUnitSuffix(unit)}`)).toEqual({ count: 1, unit });
    }
    expect(createTimeFrame(1, 'fortnight' as TimeFrameUnit)).toBeNull();
  });

  it("still loads today's five letters", () => {
    const letters: [string, TimeFrameUnit][] = [
      ['D', 'day'],
      ['W', 'week'],
      ['M', 'month'],
      ['Q', 'quarter'],
      ['Y', 'year'],
    ];
    for (const [letter, unit] of letters) {
      const parsed = frame(letter);
      expect(parsed).toEqual({ count: 1, unit });
      expect(legacyTimeFrameLetter(parsed)).toBe(letter);
      expect(timeFrameSource(parsed)).toBe('dailyFile');
      expect(isIntradayTimeFrame(parsed)).toBe(false);
    }
    expect(legacyTimeFrameLetter(frame('3D'))).toBeNull();
    expect(legacyTimeFrameLetter(frame('1m'))).toBeNull();
  });

  it('reads the text form strictly', () => {
    for (const text of ['', ' ', '1m ', ' 1m', 'm', '1', '0D', '007m', '1µ', '1é', '१m', '1M1', '+1m', '1m\n']) {
      expect(parseTimeFrame(text), JSON.stringify(text)).toBeNull();
    }
  });

  it('takes its source and bar length from the unit', () => {
    expect(timeFrameSource(frame('100t'))).toBe('ticks');
    expect(timeFrameSource(frame('30s'))).toBe('ticks');
    expect(timeFrameSource(frame('10r'))).toBe('ticks');
    expect(timeFrameSource(frame('7m'))).toBe('minuteBars');
    expect(timeFrameSource(frame('2h'))).toBe('minuteBars');
    expect(timeFrameSource(frame('2W'))).toBe('dailyFile');
    expect(isIntradayTimeFrame(frame('1s'))).toBe(true);
    expect(timeFrameFixedSeconds(frame('30s'))).toBe(30);
    expect(timeFrameFixedSeconds(frame('7m'))).toBe(420);
    expect(timeFrameFixedSeconds(frame('23h'))).toBe(82_800);
    for (const text of ['100t', '10r', '1D', '2W', '6M', 'Q', 'Y']) {
      expect(timeFrameFixedSeconds(frame(text)), text).toBeNull();
    }
    expect(formatTimeFrame(frame('D'))).toBe('1D');
  });
});

describe('intraday settings', () => {
  it('round-trips zone offsets and session times', () => {
    const offsets: [string, number][] = [
      ['+00:00', 0],
      ['+05:30', 330],
      ['-05:00', -300],
      ['+05:45', 345],
      ['-12:00', -720],
      ['+14:00', 840],
      ['-00:15', -15],
    ];
    for (const [text, minutes] of offsets) {
      expect(parseUtcOffset(text)).toBe(minutes);
      expect(formatUtcOffset(minutes)).toBe(text);
    }
    for (const text of ['', '05:30', '+5:30', '+05.30', '+05:3', '+05:60', '+05:20', '-00:00', '+14:15', '-12:15', '+24:00', ' +05:30', '+0a:00', '＋05:30']) {
      expect(parseUtcOffset(text), JSON.stringify(text)).toBeNull();
    }
    const times: [string, number][] = [
      ['00:00', 0],
      ['09:15', 555],
      ['23:59', 1_439],
    ];
    for (const [text, minute] of times) {
      expect(parseSessionMinute(text)).toBe(minute);
      expect(formatSessionMinute(minute)).toBe(text);
    }
    for (const text of ['', '9:15', '24:00', '09:60', '09-15', '0915', '09:15 ', 'ab:cd']) {
      expect(parseSessionMinute(text), JSON.stringify(text)).toBeNull();
    }
  });

  it('starts a new database neutral', () => {
    const settings = neutralIntradaySettings(0);
    expect(settings).toEqual({
      filtering: 'show24Hours',
      filterWeekends: false,
      daySession: { startMinute: 0, endMinute: 0 },
      nightSession: { startMinute: 0, endMinute: 0 },
      dailyBarsUse: 'exchangeTime',
      firstDayOfWeek: 'monday',
      marketUtcOffsetMinutes: 0,
      dailyChartsRead: 'dailyFileWhenPresent',
      barTimeShows: 'start',
    });
    expect(validateIntradaySettings(settings)).toBeNull();
    // Every instant is shown, weekends included.
    expect(isVisible(settings, utc(2026, 10, 3, 12))).toBe(true);
    expect(isVisible(settings, utc(2026, 10, 4, 23, 59, 59))).toBe(true);
  });

  it('refuses values a saved file could hold but the types do not allow', () => {
    const neutral = neutralIntradaySettings(0);
    const broken: Partial<Record<keyof IntradaySettings, unknown>>[] = [
      { filtering: 'lunchOnly' },
      { filterWeekends: 'yes' },
      { dailyBarsUse: 'moonTime' },
      { firstDayOfWeek: 'someday' },
      { dailyChartsRead: 'never' },
      { barTimeShows: 'middle' },
      { marketUtcOffsetMinutes: 20 },
      { marketUtcOffsetMinutes: 330.5 },
      { marketUtcOffsetMinutes: Number.NaN },
      { daySession: { startMinute: 600, endMinute: 600 } },
      { daySession: { startMinute: 600, endMinute: 1_440 } },
      { daySession: { startMinute: -1, endMinute: 600 } },
      { daySession: { startMinute: 600.5, endMinute: 700 } },
      { nightSession: null },
    ];
    for (const change of broken) {
      const settings = { ...neutral, ...change } as IntradaySettings;
      expect(validateIntradaySettings(settings), JSON.stringify(change)).not.toBeNull();
    }
  });

  it('picks the chart clock offset', () => {
    expect(chartClockOffsetMinutes({ kind: 'pcLocal' }, 330, -480)).toBe(-480);
    expect(chartClockOffsetMinutes({ kind: 'market' }, 330, -480)).toBe(330);
    expect(chartClockOffsetMinutes({ kind: 'utc' }, 330, -480)).toBe(0);
    expect(chartClockOffsetMinutes({ kind: 'offset', minutes: -300 }, 330, -480)).toBe(-300);
    expect(chartClockOffsetMinutes({ kind: 'offset', minutes: 20 }, 330, -480)).toBeNull();
    expect(chartClockOffsetMinutes({ kind: 'pcLocal' }, 330, 2_000)).toBeNull();
  });
});

describe('days, filtering and bar boundaries', () => {
  it('refuses invalid settings, offsets, times and time frames', () => {
    const at = utc(2026, 10, 1, 12);
    const needsDay: IntradaySettings = { ...neutralIntradaySettings(0), filtering: 'daySessionOnly' };
    expect(validateIntradaySettings(needsDay)).not.toBeNull();
    expect(() => isVisible(needsDay, at)).toThrow(RangeError);
    expect(() => tradingDay(needsDay, 0, at)).toThrow(RangeError);
    expect(() => segmentBoundsUs(needsDay, 0, at)).toThrow(RangeError);
    expect(() => intradayBarBoundsUs(needsDay, 0, frame('1m'), at)).toThrow(RangeError);

    const neutral = neutralIntradaySettings(0);
    expect(() => tradingDay(neutral, 900, at)).toThrow(RangeError);
    expect(() => tradingDay(neutral, 0.5, at)).toThrow(RangeError);
    for (const bad of [at + 0.5, Number.NaN, Number.POSITIVE_INFINITY, MAX_ABS_TIME_US + 1, -MAX_ABS_TIME_US - 1]) {
      expect(() => tradingDay(neutral, 0, bad), String(bad)).toThrow(RangeError);
      expect(() => isVisible(neutral, bad), String(bad)).toThrow(RangeError);
    }
    // Only second, minute and hour time frames have bar boundaries here.
    for (const text of ['100t', '10r', '1D', '2W', 'Q']) {
      expect(() => intradayBarBoundsUs(neutral, 0, frame(text), at), text).toThrow(RangeError);
    }
  });

  it('stays exact at both ends of the supported range', () => {
    const neutral = neutralIntradaySettings(0);
    const last = tradingDay(neutral, 0, MAX_ABS_TIME_US);
    expect(last.startUs).toBe(MAX_ABS_TIME_US);
    expect(last.endUs).toBe(MAX_ABS_TIME_US + MICROS_PER_DAY);
    expect(last.dayNumber).toBe(100_000);
    const first = tradingDay(neutral, 0, -MAX_ABS_TIME_US);
    expect(first.startUs).toBe(-MAX_ABS_TIME_US);
    expect(first.dayNumber).toBe(-100_000);
    // One microsecond before a day start belongs to the day before.
    const before = tradingDay(neutral, 0, MAX_ABS_TIME_US - 1);
    expect(before.endUs).toBe(MAX_ABS_TIME_US);
    expect(before.dayNumber).toBe(99_999);
    const bar = intradayBarBoundsUs(neutral, 0, frame('1s'), MAX_ABS_TIME_US - 1);
    expect(bar).toEqual({ startUs: MAX_ABS_TIME_US - 1_000_000, endUs: MAX_ABS_TIME_US });
    const eastern = neutralIntradaySettings(840);
    expect(Number.isSafeInteger(tradingDay(eastern, 0, MAX_ABS_TIME_US).endUs)).toBe(true);
  });

  it('agrees with the JavaScript calendar on every date it can be asked for', () => {
    for (let dayNumber = -100_000; dayNumber <= 100_000; dayNumber += 1) {
      const date = new Date(dayNumber * 86_400_000);
      const civil = civilFromDayNumber(dayNumber);
      if (
        civil.year !== date.getUTCFullYear() ||
        civil.month !== date.getUTCMonth() + 1 ||
        civil.day !== date.getUTCDate() ||
        weekdayOfDayNumber(dayNumber) !== WEEKDAYS[(date.getUTCDay() + 6) % 7]
      ) {
        throw new Error(`day ${dayNumber} disagrees with the JavaScript calendar`);
      }
    }
  });

  it('cuts segments at the sessions that are set', () => {
    const offset = 330 * 60_000_000;
    const local = (hour: number, minute = 0, day = 1): number => utc(2026, 10, day, hour, minute) - offset;
    let settings = neutralIntradaySettings(330);
    expect(segmentBoundsUs(settings, 0, local(12))).toEqual({ startUs: local(0), endUs: local(0, 0, 2) });
    settings = { ...settings, daySession: { startMinute: 555, endMinute: 930 } };
    expect(segmentBoundsUs(settings, 0, local(12))).toEqual({ startUs: local(9, 15), endUs: local(15, 30) });
    // The Filtering choice hides rows; it does not move a boundary.
    settings = { ...settings, filtering: 'daySessionOnly' };
    expect(segmentBoundsUs(settings, 0, local(8))).toEqual({ startUs: local(0), endUs: local(9, 15) });
  });

  it('labels a bar with its start or its end', () => {
    const bar = { startUs: 10, endUs: 70 };
    const settings = neutralIntradaySettings(0);
    expect(barDisplayTimeUs(settings, bar)).toBe(10);
    expect(barDisplayTimeUs({ ...settings, barTimeShows: 'end' }, bar)).toBe(70);
  });

  it('starts weeks on the chosen day', () => {
    // 1 October 2026 is a Thursday.
    const thursday = utc(2026, 10, 1) / MICROS_PER_DAY;
    expect(weekdayOfDayNumber(thursday)).toBe('thursday');
    expect(weekdayOfDayNumber(0)).toBe('thursday');
    expect(weekdayOfDayNumber(-1)).toBe('wednesday');
    expect(weekStartDayNumber('monday', thursday)).toBe(thursday - 3);
    expect(weekStartDayNumber('sunday', thursday)).toBe(thursday - 4);
    expect(weekStartDayNumber('thursday', thursday)).toBe(thursday);
    expect(weekStartDayNumber('friday', thursday)).toBe(thursday - 6);
    for (const first of WEEKDAYS) {
      for (let day = -10; day < 10; day += 1) {
        const start = weekStartDayNumber(first, day);
        expect(weekdayOfDayNumber(start)).toBe(first);
        expect(start <= day && day - start < 7).toBe(true);
      }
    }
  });
});
