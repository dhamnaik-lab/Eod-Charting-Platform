// Days, filtering and bar boundaries (IEOD-01, phase I2).
//
// Design: docs/plans/2026-12-18_IST_INTRADAY_TICK_TO_EOD_DESIGN.md, sections
// 5.3 and 6.2.
//
// Every function here is pure arithmetic on UTC microseconds held as whole
// numbers. It reads no clock: the caller passes the PC's offset from UTC.
//
// The same rules live in Rust in src-tauri-shell/src/database/intraday_time.rs.
// Both sides run the hand-checked cases of intraday_time_vectors.txt, which
// sits beside that Rust file. Nothing in the app uses this module yet.
//
// These functions throw a RangeError when the settings, the PC offset or the
// time is not valid. Check settings with `validateIntradaySettings` when they
// are loaded or edited, before they reach a chart.

import {
  isSessionSet,
  isValidPcUtcOffset,
  validateIntradaySettings,
  WEEKDAYS,
  type IntradaySettings,
  type SessionHours,
  type Weekday,
} from '@/features/intraday/intradaySettings';
import { formatTimeFrame, timeFrameFixedSeconds, type TimeFrame } from '@/features/intraday/timeFrame';

export const MICROS_PER_SECOND = 1_000_000;
export const MICROS_PER_MINUTE = 60 * MICROS_PER_SECOND;
export const MICROS_PER_DAY = 86_400 * MICROS_PER_SECOND;

/**
 * The renderer holds a time as a JavaScript number, which is exact only up to
 * 2^53. Times are therefore accepted up to 100,000 days either side of
 * 1 January 1970 (about the years 1696 to 2243), which leaves room for the day
 * arithmetic below. The Rust side accepts the whole range of the file format.
 */
export const MAX_ABS_TIME_US = 100_000 * MICROS_PER_DAY;

export interface TimeRangeUs {
  /** Inclusive, UTC microseconds. */
  readonly startUs: number;
  /** Exclusive, UTC microseconds. */
  readonly endUs: number;
}

/** One day of a daily bar built from intraday data. */
export interface TradingDay extends TimeRangeUs {
  /** The date the day is known by, counted from 1 January 1970. */
  readonly dayNumber: number;
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

/** The remainder that is never negative. Exact for whole numbers. */
function floorMod(value: number, divisor: number): number {
  return ((value % divisor) + divisor) % divisor;
}

/** Division rounded down. Exact for whole numbers, unlike `Math.floor(a / b)` near 2^53. */
function floorDiv(value: number, divisor: number): number {
  return (value - floorMod(value, divisor)) / divisor;
}

/** The calendar date of a day counted from 1 January 1970. */
export function civilFromDayNumber(dayNumber: number): { year: number; month: number; day: number } {
  const z = dayNumber + 719_468;
  const era = floorDiv(z, 146_097);
  const dayOfEra = floorMod(z, 146_097);
  const yearOfEra = Math.floor(
    (dayOfEra -
      Math.floor(dayOfEra / 1_460) +
      Math.floor(dayOfEra / 36_524) -
      Math.floor(dayOfEra / 146_096)) /
      365,
  );
  const dayOfYear =
    dayOfEra - (365 * yearOfEra + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100));
  const monthIndex = Math.floor((5 * dayOfYear + 2) / 153);
  const day = dayOfYear - Math.floor((153 * monthIndex + 2) / 5) + 1;
  const month = monthIndex < 10 ? monthIndex + 3 : monthIndex - 9;
  const year = yearOfEra + era * 400 + (month <= 2 ? 1 : 0);
  return { year, month, day };
}

/** The weekday of a day counted from 1 January 1970, which was a Thursday. */
export function weekdayOfDayNumber(dayNumber: number): Weekday {
  return WEEKDAYS[floorMod(dayNumber + 3, 7)];
}

/**
 * The first day of the week that holds `dayNumber`, following "First day of
 * week". Days are counted from 1 January 1970.
 */
export function weekStartDayNumber(firstDayOfWeek: Weekday, dayNumber: number): number {
  const back = floorMod(
    WEEKDAYS.indexOf(weekdayOfDayNumber(dayNumber)) - WEEKDAYS.indexOf(firstDayOfWeek),
    7,
  );
  return dayNumber - back;
}

function checkInputs(settings: IntradaySettings, pcUtcOffsetMinutes: number, timeUs: number): void {
  const problem = validateIntradaySettings(settings);
  if (problem) throw new RangeError(problem);
  if (!isValidPcUtcOffset(pcUtcOffsetMinutes)) {
    throw new RangeError(
      `Invalid PC time zone offset of ${pcUtcOffsetMinutes} minutes; expected -12:00 to +14:00.`,
    );
  }
  if (!Number.isSafeInteger(timeUs) || Math.abs(timeUs) > MAX_ABS_TIME_US) {
    throw new RangeError(`Intraday time ${timeUs} is outside the supported date range.`);
  }
}

/** Microseconds after midnight on a clock `offsetMinutes` ahead of UTC. */
function timeOfDayUs(offsetMinutes: number, timeUs: number): number {
  return floorMod(timeUs + offsetMinutes * MICROS_PER_MINUTE, MICROS_PER_DAY);
}

/** Whether a time of day lies inside a session. The start is inside, the end is not. */
function sessionContains(session: SessionHours, timeOfDay: number): boolean {
  if (!isSessionSet(session)) return false;
  const start = session.startMinute * MICROS_PER_MINUTE;
  const end = session.endMinute * MICROS_PER_MINUTE;
  return start < end ? timeOfDay >= start && timeOfDay < end : timeOfDay >= start || timeOfDay < end;
}

/**
 * The day a time belongs to, following "Daily bars use".
 *
 * With session times the day begins at the start of the night session and is
 * known by the date on which its day session ends. `pcUtcOffsetMinutes` is used
 * only by "local time"; the caller passes the PC's offset in force.
 */
export function tradingDay(
  settings: IntradaySettings,
  pcUtcOffsetMinutes: number,
  timeUs: number,
): TradingDay {
  checkInputs(settings, pcUtcOffsetMinutes, timeUs);
  const bySessions = settings.dailyBarsUse === 'sessionTimes';
  const clockUs =
    (settings.dailyBarsUse === 'localTime' ? pcUtcOffsetMinutes : settings.marketUtcOffsetMinutes) *
    MICROS_PER_MINUTE;
  const dayStartUs = bySessions ? settings.nightSession.startMinute * MICROS_PER_MINUTE : 0;
  const dayIndex = floorDiv(timeUs + clockUs - dayStartUs, MICROS_PER_DAY);
  const startOnClockUs = dayIndex * MICROS_PER_DAY + dayStartUs;
  let dayNumber = dayIndex;
  if (bySessions) {
    const daySessionEndUs = settings.daySession.endMinute * MICROS_PER_MINUTE;
    const toEndUs = floorMod(daySessionEndUs - dayStartUs, MICROS_PER_DAY) || MICROS_PER_DAY;
    dayNumber = floorDiv(startOnClockUs + toEndUs - 1, MICROS_PER_DAY);
  }
  const startUs = startOnClockUs - clockUs;
  return {
    startUs,
    endUs: startUs + MICROS_PER_DAY,
    dayNumber,
    ...civilFromDayNumber(dayNumber),
  };
}

/**
 * Whether a chart shows a record at this time, following Filtering and Filter
 * weekends. Storage is never filtered: this only decides the view.
 */
export function isVisible(settings: IntradaySettings, timeUs: number): boolean {
  checkInputs(settings, 0, timeUs);
  const market = settings.marketUtcOffsetMinutes;
  if (settings.filterWeekends) {
    const weekday = weekdayOfDayNumber(
      floorDiv(timeUs + market * MICROS_PER_MINUTE, MICROS_PER_DAY),
    );
    if (weekday === 'saturday' || weekday === 'sunday') return false;
  }
  const timeOfDay = timeOfDayUs(market, timeUs);
  const inDay = sessionContains(settings.daySession, timeOfDay);
  const inNight = sessionContains(settings.nightSession, timeOfDay);
  switch (settings.filtering) {
    case 'show24Hours':
      return true;
    case 'daySessionOnly':
      return inDay;
    case 'nightSessionOnly':
      return inNight;
    case 'dayAndNightSessions':
      return inDay || inNight;
  }
}

/**
 * The segment of the day that holds a time. A day is cut at its start and at
 * the start and end of each session that is set. With no session set the
 * segment is the whole day.
 */
export function segmentBoundsUs(
  settings: IntradaySettings,
  pcUtcOffsetMinutes: number,
  timeUs: number,
): TimeRangeUs {
  const day = tradingDay(settings, pcUtcOffsetMinutes, timeUs);
  const dayStartTimeOfDay = timeOfDayUs(settings.marketUtcOffsetMinutes, day.startUs);
  let startUs = day.startUs;
  let endUs = day.endUs;
  for (const session of [settings.daySession, settings.nightSession]) {
    if (!isSessionSet(session)) continue;
    for (const minute of [session.startMinute, session.endMinute]) {
      const cutUs =
        day.startUs + floorMod(minute * MICROS_PER_MINUTE - dayStartTimeOfDay, MICROS_PER_DAY);
      if (cutUs <= timeUs) startUs = Math.max(startUs, cutUs);
      else endUs = Math.min(endUs, cutUs);
    }
  }
  return { startUs, endUs };
}

/**
 * The bar that holds a time, for a second, minute or hour time frame. A bar is
 * anchored at the start of its segment and never crosses into the next one, so
 * the last bar of a segment can be shorter.
 */
export function intradayBarBoundsUs(
  settings: IntradaySettings,
  pcUtcOffsetMinutes: number,
  timeFrame: TimeFrame,
  timeUs: number,
): TimeRangeUs {
  const seconds = timeFrameFixedSeconds(timeFrame);
  if (seconds === null) {
    throw new RangeError(`Time frame ${formatTimeFrame(timeFrame)} has no fixed bar length.`);
  }
  const lengthUs = seconds * MICROS_PER_SECOND;
  const segment = segmentBoundsUs(settings, pcUtcOffsetMinutes, timeUs);
  const startUs = segment.startUs + floorDiv(timeUs - segment.startUs, lengthUs) * lengthUs;
  return { startUs, endUs: Math.min(startUs + lengthUs, segment.endUs) };
}

/** The time a bar is labelled with, following "Bar time shows". */
export function barDisplayTimeUs(settings: IntradaySettings, bar: TimeRangeUs): number {
  return settings.barTimeShows === 'end' ? bar.endUs : bar.startUs;
}
