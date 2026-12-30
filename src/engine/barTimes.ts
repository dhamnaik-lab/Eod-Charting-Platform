// The times of the places before the first bar and after the last bar of a chart.
//
// A point of a drawing can sit in the empty part right of the newest candle, or on a bar that is
// not loaded yet. Such a place has a bar number (past the last one, or below 0) but no bar. This
// module gives it a time, and finds the place of a time that lies outside the loaded bars. The two
// are each other's inverse, so a point stays where it is when it is saved and read again.
//
// - Daily and longer bars: the next trading days, weeks, months, quarters or years. Weekends and
//   the known holidays of the exchange are left out.
// - Intraday bars of a fixed length: the times of day at which the loaded days have bars.
// - Bars that do not follow the clock (ticks, ranges, Renko bricks), and bars of which no whole day
//   is loaded: evenly after the last bar. Their older bars cannot be counted, so a time before the
//   first bar has no known place there.

import { chartTimeframeParts } from './chartTimeframeKind';
import { isIntradayBarSeries, isRenkoBarSeries } from './drawingAnchorBars';
import type { ChartTimeframe, OHLCBar } from './types';

const MS_PER_DAY = 86_400_000;
/** The trading days, or the bars, that are counted before the count stops. */
const MAX_COUNT = 40_000;
/** So many whole days tell at which times of day a symbol has bars. */
const DAYS_FOR_THE_PATTERN = 10;

export interface BarCalendar {
  /** The time frame of the bars. Left out, daily and longer bars are told by the days between them. */
  timeframe?: ChartTimeframe;
  /** The days the exchange is closed, as days since 1 January 1970. */
  holidays?: ReadonlySet<number>;
  /** 0 for Monday to 6 for Sunday. Monday when left out. */
  weekStartsOn?: number;
}

/** A place on the chart by its bar number; `known` is false when the bars before it cannot be counted. */
export interface BarPlace {
  index: number;
  known: boolean;
}

/** The PC's calendar day of a time, as days since 1 January 1970. */
export function pcDayNumber(timestamp: number): number {
  const at = new Date(timestamp);
  return Math.round(Date.UTC(at.getFullYear(), at.getMonth(), at.getDate()) / MS_PER_DAY);
}

/** The start of a calendar day on the PC's clock: the timestamp a daily bar of that date carries. */
export function pcMidnightOfDay(dayNumber: number): number {
  const day = new Date(dayNumber * MS_PER_DAY);
  return new Date(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate()).getTime();
}

const mod = (value: number, divisor: number) => ((value % divisor) + divisor) % divisor;
/** 0 for Monday to 6 for Sunday. 1 January 1970 was a Thursday. */
const weekdayOf = (day: number) => mod(day + 3, 7);
const yearAndMonth = (day: number) => {
  const date = new Date(day * MS_PER_DAY);
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() };
};
const firstOfMonth = (year: number, month: number) => Date.UTC(year, month, 1) / MS_PER_DAY;

/** The trading day of a bar, as days since 1 January 1970. */
function dayOfBar(bar: OHLCBar, intraday: boolean): number {
  if (!intraday) return pcDayNumber(bar.renkoSourceTimestamp ?? bar.timestamp);
  return bar.dayKey ?? Date.parse(`${bar.date.slice(0, 10)}T00:00:00Z`) / MS_PER_DAY;
}

class TradingDays {
  private readonly weekend: readonly [saturday: boolean, sunday: boolean];

  /** A weekend day counts as a trading day when most of those in the newest bars had one, or began a bar of several days. */
  constructor(days: readonly number[], private readonly holidays: ReadonlySet<number> | undefined, daysPerBar = 1) {
    const first = days[0] ?? 0;
    const last = days[days.length - 1] ?? 0;
    const had = new Set(days);
    const mostly = (weekday: number) => {
      let traded = 0;
      let all = 0;
      for (let day = first; day <= last; day += 1) {
        if (weekdayOf(day) !== weekday) continue;
        all += 1;
        if (had.has(day)) traded += 1;
      }
      return traded * 2 * daysPerBar > all;
    };
    this.weekend = [mostly(5), mostly(6)];
  }

  isOpen(day: number): boolean {
    const weekday = weekdayOf(day);
    if (weekday === 5 && !this.weekend[0]) return false;
    if (weekday === 6 && !this.weekend[1]) return false;
    return !this.holidays?.has(day);
  }

  /** The trading day `count` after this day, or before it when the count is negative. */
  shift(day: number, count: number): number {
    const step = count < 0 ? -1 : 1;
    let left = Math.min(Math.abs(count), MAX_COUNT);
    let at = day;
    while (left > 0) {
      at += step;
      if (this.isOpen(at)) left -= 1;
    }
    return at;
  }

  /** The first trading day on or after this day. */
  onOrAfter(day: number): number {
    return this.isOpen(day) ? day : this.shift(day, 1);
  }

  onOrBefore(day: number): number {
    return this.isOpen(day) ? day : this.shift(day, -1);
  }

  /** How many trading days follow `from`, up to and including `to`. Negative when `to` is earlier. */
  between(from: number, to: number): number {
    const [low, high] = from <= to ? [from, to] : [to, from];
    let count = 0;
    for (let day = Math.max(low, high - MAX_COUNT) + 1; day <= high; day += 1) {
      if (this.isOpen(day)) count += 1;
    }
    return from <= to ? count : -count;
  }
}

interface CalendarStep {
  count: number;
  unit: 'D' | 'W' | 'M';
}

function calendarStep(bars: readonly OHLCBar[], timeframe: ChartTimeframe | undefined): CalendarStep {
  const parts = timeframe ? chartTimeframeParts(timeframe) : null;
  switch (parts?.unit) {
    case 'D':
    case 'W':
    case 'M':
      return { count: parts.count, unit: parts.unit };
    case 'Q':
      return { count: 3 * parts.count, unit: 'M' };
    case 'Y':
      return { count: 12 * parts.count, unit: 'M' };
    default:
  }
  const gap = medianGap(bars, MS_PER_DAY) / MS_PER_DAY;
  if (gap < 5) return { count: 1, unit: 'D' };
  if (gap < 15) return { count: 1, unit: 'W' };
  if (gap < 60) return { count: 1, unit: 'M' };
  return { count: gap < 200 ? 3 : 12, unit: 'M' };
}

/** The usual time between two of the newest bars, without the nights and weekends between them. */
function medianGap(bars: readonly OHLCBar[], whenUnknown: number): number {
  const gaps: number[] = [];
  for (let index = Math.max(1, bars.length - 200); index < bars.length; index += 1) {
    const gap = bars[index].timestamp - bars[index - 1].timestamp;
    if (gap > 0) gaps.push(gap);
  }
  gaps.sort((left, right) => left - right);
  return gaps[gaps.length >> 1] ?? whenUnknown;
}

/** Daily and longer bars. A bar begins on the first trading day of its days, week or months. */
class CalendarBars {
  private readonly step: CalendarStep;
  private readonly open: TradingDays;
  private readonly weekStartsOn: number;

  constructor(private readonly bars: readonly OHLCBar[], calendar: BarCalendar) {
    this.step = calendarStep(bars, calendar.timeframe);
    this.weekStartsOn = calendar.weekStartsOn ?? 0;
    // Only bars of days tell on which weekdays there is trading.
    const newest = this.step.unit === 'D' ? bars.slice(-60) : [];
    this.open = new TradingDays(newest.map((bar) => dayOfBar(bar, false)), calendar.holidays, this.step.count);
  }

  /** The day on which the bar after, or before, the one of this day begins. */
  private neighbour(day: number, direction: 1 | -1): number {
    const { count, unit } = this.step;
    if (unit === 'M') {
      const { year, month } = yearAndMonth(day);
      const group = Math.floor(month / count) + direction;
      // The count of months starts again each January.
      if (group * count > 11) return this.open.onOrAfter(firstOfMonth(year + Math.max(1, Math.floor(count / 12)), 0));
      if (group < 0) return this.open.onOrAfter(firstOfMonth(year - Math.max(1, Math.floor(count / 12)), Math.floor(11 / count) * count));
      return this.open.onOrAfter(firstOfMonth(year, group * count));
    }
    if (direction < 0) {
      return unit === 'D'
        ? this.open.shift(day, -count)
        : this.open.onOrAfter(this.weekStart(day) - 7 * count);
    }
    // The count of days and weeks starts again with the first one that begins in a new year.
    const { year } = yearAndMonth(day);
    let at = day;
    for (let counted = 1; ; counted += 1) {
      at = unit === 'D' ? this.open.shift(at, 1) : this.open.onOrAfter(this.weekStart(at) + 7);
      if (counted >= count || yearAndMonth(at).year !== year) return at;
    }
  }

  private weekStart(day: number): number {
    return day - mod(weekdayOf(day) - this.weekStartsOn, 7);
  }

  timeOf(index: number): number {
    const last = this.bars.length - 1;
    const direction = index > last ? 1 : -1;
    let day = dayOfBar(this.bars[index > last ? last : 0], false);
    for (let left = Math.min(MAX_COUNT, index > last ? index - last : -index); left > 0; left -= 1) {
      day = this.neighbour(day, direction);
    }
    return pcMidnightOfDay(day);
  }

  placeOf(day: number): BarPlace {
    const last = this.bars.length - 1;
    let index = last;
    let at = dayOfBar(this.bars[last], false);
    if (day >= at) {
      for (let next = this.neighbour(at, 1); next <= day && index - last < MAX_COUNT; next = this.neighbour(at, 1)) {
        at = next;
        index += 1;
      }
      return { index, known: true };
    }
    index = 0;
    at = dayOfBar(this.bars[0], false);
    while (at > day && index > -MAX_COUNT) {
      at = this.neighbour(at, -1);
      index -= 1;
    }
    return { index, known: true };
  }

  /** Whether the bar that begins on `firstDay` would also hold this earlier day: its week or months are the same. */
  holds(firstDay: number, day: number): boolean {
    const { count, unit } = this.step;
    if (unit === 'D') return false;
    if (unit === 'W') return count === 1 && this.weekStart(firstDay) === this.weekStart(day);
    const [bar, at] = [yearAndMonth(firstDay), yearAndMonth(day)];
    return bar.year === at.year && Math.floor(bar.month / count) === Math.floor(at.month / count);
  }
}

/** Intraday bars of a fixed length: every trading day has its bars at the same times of day. */
class ClockBars {
  /** When the bars of a day begin, in milliseconds from the start of its date in UTC. */
  private readonly times: readonly number[] | null;
  private readonly open: TradingDays;
  private readonly gap: number;

  constructor(private readonly bars: readonly OHLCBar[], { timeframe, holidays }: BarCalendar) {
    const unit = timeframe ? chartTimeframeParts(timeframe)?.unit : undefined;
    const byClock = unit !== 't' && unit !== 'r' && !isRenkoBarSeries(bars);
    const days = byClock ? daysOf(bars) : [];
    this.open = new TradingDays(days.map(({ day }) => day), holidays);
    // The newest day still grows, and older bars of the first one can be missing.
    const whole = withoutOtherClock(days.slice(bars[0].olderBarsNotLoaded ? 1 : 0, -1).slice(-DAYS_FOR_THE_PATTERN));
    this.times = whole.length > 0 ? usualTimes(whole.map(({ times }) => times)) : null;
    this.gap = medianGap(bars, 60_000);
  }

  timeOf(index: number): number | undefined {
    const last = this.bars.length - 1;
    const isAhead = index > last;
    const bar = this.bars[isAhead ? last : 0];
    const { times } = this;
    if (!times) return isAhead ? bar.timestamp + (index - last) * this.gap : undefined;
    const day = dayOfBar(bar, true);
    const slot = this.slotOf(bar, isAhead) + (isAhead ? index - last : index);
    return this.dayAfter(day, Math.floor(slot / times.length)) * MS_PER_DAY + times[mod(slot, times.length)];
  }

  /** The place of a moment, or of the first bar of a day. */
  placeOf(at: { moment: number } | { day: number }): BarPlace {
    const last = this.bars.length - 1;
    const newest = this.bars[last];
    const { times } = this;
    if (!times) {
      const moment = 'moment' in at ? at.moment : pcMidnightOfDay(at.day);
      const ahead = Math.floor((moment - newest.timestamp) / this.gap);
      // Of another day the number of bars until then is not known.
      return ahead >= 0 && moment - newest.timestamp < MS_PER_DAY / 2 && 'moment' in at
        ? { index: last + ahead, known: true }
        : { index: moment > newest.timestamp ? last + 1 : -1, known: false };
    }
    const wanted = 'day' in at ? at.day : Math.floor((at.moment - times[0]) / MS_PER_DAY);
    const day = this.open.isOpen(wanted) || wanted === dayOfBar(newest, true) ? wanted : this.open.shift(wanted, -1);
    const slot = day !== wanted
      ? times.length - 1
      : 'day' in at ? 0 : Math.max(0, lastAtOrBefore(times, at.moment - day * MS_PER_DAY));
    // A moment on the newest bar itself counts from that bar too: it is not before the first one.
    const isAhead = 'day' in at ? wanted > dayOfBar(newest, true) : at.moment >= newest.timestamp;
    const bar = this.bars[isAhead ? last : 0];
    const slots = this.open.between(dayOfBar(bar, true), day) * times.length + slot - this.slotOf(bar, isAhead);
    return { index: isAhead ? Math.max(last, last + slots) : Math.min(-1, slots), known: true };
  }

  /** The trading day `count` after a day; the day itself when the count is 0. */
  private dayAfter(day: number, count: number): number {
    return count === 0 ? day : this.open.shift(day, count);
  }

  /** The place of a bar among the times of its day: the last time it covers, or for the first bar the first one from it on. */
  private slotOf(bar: OHLCBar, isLast: boolean): number {
    const time = bar.timestamp - dayOfBar(bar, true) * MS_PER_DAY;
    const at = lastAtOrBefore(this.times!, time);
    return isLast || this.times![at] === time ? at : at + 1;
  }
}

function lastAtOrBefore(sorted: readonly number[], value: number): number {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (sorted[mid] <= value) low = mid + 1;
    else high = mid;
  }
  return low - 1;
}

/** The newest days of intraday bars with the times of day of their bars, the oldest day first. */
function daysOf(bars: readonly OHLCBar[]): Array<{ day: number; times: number[] }> {
  const days: Array<{ day: number; times: number[] }> = [];
  for (let index = bars.length - 1; index >= 0; index -= 1) {
    const day = dayOfBar(bars[index], true);
    if (days[days.length - 1]?.day !== day) {
      if (days.length > DAYS_FOR_THE_PATTERN + 1) break;
      days.push({ day, times: [] });
    }
    days[days.length - 1].times.push(bars[index].timestamp - day * MS_PER_DAY);
  }
  return days.reverse();
}

/** The days whose bars began as those of the newest day. The others are of before the clocks changed, an hour off. */
function withoutOtherClock<T extends { times: number[] }>(days: readonly T[]): T[] {
  const newest = days[days.length - 1]?.times;
  if (!newest) return [];
  return days.filter(({ times }) => {
    const shift = times[times.length - 1] - newest[newest.length - 1];
    return Math.abs(shift) !== 3_600_000 || times[0] - newest[0] !== shift;
  });
}

/** All times of day between the usual first and the usual last one, so a day with a short session adds nothing. */
function usualTimes(days: ReadonlyArray<readonly number[]>): number[] {
  // A quarter of the days may begin or end otherwise: a share can have no trade in its first or last minute.
  const part = (values: number[], share: number) =>
    values.sort((left, right) => left - right)[Math.round((values.length - 1) * share)];
  const first = part(days.map((times) => Math.min(times[0], times[times.length - 1])), 0.3);
  const last = part(days.map((times) => Math.max(times[0], times[times.length - 1])), 0.7);
  const all = new Set<number>();
  for (const times of days) for (const time of times) if (time >= first && time <= last) all.add(time);
  return [...all].sort((left, right) => left - right);
}

interface Known {
  calendar: BarCalendar;
  places: CalendarBars | ClockBars;
}

/** What was worked out for a series of bars. A new series is a new array, so nothing here grows old. */
const known = new WeakMap<readonly OHLCBar[], Known>();

function placesOf(bars: readonly OHLCBar[], calendar: BarCalendar): CalendarBars | ClockBars {
  const held = known.get(bars);
  if (
    held
    && held.calendar.timeframe === calendar.timeframe
    && held.calendar.holidays === calendar.holidays
    && held.calendar.weekStartsOn === calendar.weekStartsOn
  ) return held.places;
  const places = isIntradayBarSeries(bars) ? new ClockBars(bars, calendar) : new CalendarBars(bars, calendar);
  known.set(bars, { calendar, places });
  return places;
}

/**
 * The time of a bar number: that of the bar, or for a place before or after the bars the time
 * the bar there has or will have. Undefined when that is not known.
 */
export function timeOfBarIndex(
  bars: readonly OHLCBar[],
  index: number,
  calendar: BarCalendar = {},
): number | undefined {
  if (!bars.length || !Number.isFinite(index)) return undefined;
  const at = Math.round(index);
  const time = at >= 0 && at < bars.length ? bars[at]?.timestamp : placesOf(bars, calendar).timeOf(at);
  return Number.isFinite(time) ? time : undefined;
}

/** The place of a moment that lies before the first or after the last of these intraday bars. */
export function placeOfMoment(bars: readonly OHLCBar[], moment: number, calendar: BarCalendar = {}): BarPlace {
  const places = placesOf(bars, calendar);
  return places instanceof ClockBars ? places.placeOf({ moment }) : places.placeOf(pcDayNumber(moment));
}

/**
 * The place of a day that lies before the first or after the last of these bars. On intraday bars
 * that is the first bar of that day; a day without trading goes to the last bar before it.
 */
export function placeOfDay(bars: readonly OHLCBar[], day: number, calendar: BarCalendar = {}): BarPlace {
  const places = placesOf(bars, calendar);
  return places instanceof ClockBars ? places.placeOf({ day }) : places.placeOf(day);
}

/** Whether the week, month, quarter or year of this bar also holds an earlier day, on which there was no trading. */
export function barHoldsEarlierDay(
  bars: readonly OHLCBar[],
  index: number,
  day: number,
  calendar: BarCalendar = {},
): boolean {
  const bar = bars[index];
  if (!bar || isIntradayBarSeries(bars)) return false;
  const places = placesOf(bars, calendar);
  return places instanceof CalendarBars && places.holds(dayOfBar(bar, false), day);
}

/** The day of a bar number on daily and longer bars, as days since 1 January 1970, also past the last bar. */
export function dayOfBarIndex(
  bars: readonly OHLCBar[],
  index: number,
  calendar: BarCalendar = {},
): number | undefined {
  const time = timeOfBarIndex(bars, index, calendar);
  return time === undefined ? undefined : pcDayNumber(time);
}

/**
 * The date of a time outside the bars, written as the bars write theirs: a day, or for intraday
 * bars a day and a time on the clock of the chart. Null when the time or the bars are missing.
 */
export function dateLikeBars(bars: readonly OHLCBar[], timestamp: number | undefined): string | null {
  const bar = bars[0];
  if (!bar || timestamp === undefined || !Number.isFinite(timestamp)) return null;
  if (!isIntradayBarSeries(bars)) return new Date(pcDayNumber(timestamp) * MS_PER_DAY).toISOString().slice(0, 10);
  const clock = Date.parse(`${bar.date.slice(0, 19).replace(' ', 'T')}Z`) - bar.timestamp;
  return Number.isFinite(clock) ? new Date(timestamp + clock).toISOString().slice(0, bar.date.length) : null;
}
