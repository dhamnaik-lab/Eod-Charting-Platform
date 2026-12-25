// The previous trading day's close on intraday bars (UX-01).
//
// An intraday chart shows the change since the previous trading day's close, as
// the daily chart does. That close comes from the symbol's daily bars. Intraday
// prices are never adjusted for splits, bonuses or dividends, while the daily
// bars of a tab can be, so an adjusted close is first brought to the prices of
// the day it is compared with. On an ex-date both charts then show one change.
//
// When the daily bars do not reach the day before, the last loaded intraday bar
// of that day is used. A close more than a week old is not used, which is also
// the rule for the daily bars of an index.

import type { OHLCBar } from '@/engine/types';
import { formatBarDateForReadout } from '@/engine/IntradayTimeAxis';
import { civilFromDayNumber } from '@/features/intraday/intradayTime';

/** A close older than this many calendar days is not the previous trading day's. */
export const MAX_PREVIOUS_CLOSE_AGE_DAYS = 7;

const MS_PER_DAY = 86_400_000;
const DAILY_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

export interface DailyCloseRow {
  /** The trading day, counted from 1 January 1970. */
  day: number;
  /** What the daily chart compares this day with, in this day's own prices. Null when it has nothing. */
  previousClose: number | null;
  /** This day's close, in the prices of the days after it. */
  closeForNextDay: number;
}

export interface IntradayDailyCloses {
  /** The daily bars of the tab the rows were made from. Another list means the rows are out of date. */
  source: OHLCBar[];
  /** Oldest first. */
  rows: DailyCloseRow[];
}

interface PreviousClose {
  close: number;
  /** Left out when the daily bar has a previous close and no bar before it. */
  day?: number;
}

function isPrice(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function dayNumberOf(date: string): number | null {
  const parts = DAILY_DATE.exec(date);
  return parts ? Date.UTC(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3])) / MS_PER_DAY : null;
}

/** An adjusted price in unadjusted prices. Adjusted prices are rounded, so the result is rounded to paise. */
function scaled(price: number, factor: number): number {
  return factor === 1 ? price : Math.round(price * factor * 100) / 100;
}

/**
 * The closes to compare intraday bars with.
 *
 * `source` is the tab's daily history. `unadjusted` holds the same days without
 * adjustment, or is null when `source` is not adjusted. A day that is missing
 * there is left out, because its prices cannot be compared.
 */
export function buildIntradayDailyCloses(
  source: OHLCBar[],
  unadjusted: ReadonlyArray<{ date: string; close: number }> | null,
): IntradayDailyCloses {
  const unadjustedCloses = unadjusted ? new Map(unadjusted.map((row) => [row.date, row.close])) : null;
  const days: Array<{ day: number; bar: OHLCBar; factor: number }> = [];
  for (const bar of source) {
    const day = dayNumberOf(bar.date);
    if (day === null || !isPrice(bar.close)) continue;
    const plainClose = unadjustedCloses ? unadjustedCloses.get(bar.date) : bar.close;
    if (!isPrice(plainClose)) continue;
    days.push({ day, bar, factor: plainClose / bar.close });
  }
  return {
    source,
    rows: days.map(({ day, bar, factor }, index) => ({
      day,
      previousClose: isPrice(bar.prevClose) ? scaled(bar.prevClose, factor) : null,
      // The newest adjusted prices are today's prices, so after the last daily bar nothing is scaled.
      closeForNextDay: scaled(bar.close, days[index + 1]?.factor ?? 1),
    })),
  };
}

/** The index of the first row on or after `day`. */
function firstRowFrom(rows: readonly DailyCloseRow[], day: number): number {
  let low = 0;
  let high = rows.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (rows[middle].day < day) low = middle + 1;
    else high = middle;
  }
  return low;
}

function previousCloseFor(
  day: number,
  rows: readonly DailyCloseRow[],
  loadedBefore: PreviousClose | null,
): PreviousClose | null {
  const at = firstRowFrom(rows, day);
  const own = rows[at]?.day === day ? rows[at] : null;
  const earlier = at > 0 ? rows[at - 1] : null;
  if (own && own.previousClose !== null) {
    return { close: own.previousClose, ...(earlier ? { day: earlier.day } : {}) };
  }
  // A daily bar without a previous close says that the bar before it does not count.
  let found: PreviousClose | null = !own && earlier ? { close: earlier.closeForNextDay, day: earlier.day } : null;
  if (
    loadedBefore?.day !== undefined && loadedBefore.day < day && isPrice(loadedBefore.close)
    && (!earlier || loadedBefore.day > earlier.day)
  ) {
    found = loadedBefore;
  }
  return found?.day !== undefined && day - found.day <= MAX_PREVIOUS_CLOSE_AGE_DAYS ? found : null;
}

/**
 * The bars, oldest first, each with the previous trading day's close. Works for
 * every intraday time frame, since it goes only by the day a bar belongs to.
 * Returns the same array when nothing changes. Bars without a day are left alone.
 */
export function withPreviousDayCloses(bars: OHLCBar[], rows: readonly DailyCloseRow[] = []): OHLCBar[] {
  let changed = false;
  let day: number | undefined;
  let previous: PreviousClose | null = null;
  const result = bars.map((bar, index) => {
    if (bar.dayKey === undefined) return bar;
    if (bar.dayKey !== day) {
      const before = index > 0 ? bars[index - 1] : null;
      day = bar.dayKey;
      previous = previousCloseFor(day, rows, before ? { close: before.close, day: before.dayKey } : null);
    }
    if (bar.prevClose === previous?.close && bar.prevCloseDay === previous?.day) return bar;
    changed = true;
    const { prevClose: _close, prevCloseDay: _day, ...rest } = bar;
    if (!previous) return rest;
    return {
      ...rest,
      prevClose: previous.close,
      ...(previous.day !== undefined ? { prevCloseDay: previous.day } : {}),
    };
  });
  return changed ? result : bars;
}

/** Says what the change of an intraday bar is measured from. */
export function intradayChangeTooltip(bar: Pick<OHLCBar, 'prevClose' | 'prevCloseDay'>): string {
  if (!isPrice(bar.prevClose)) return "The previous trading day's close is not known, so there is no day change to show.";
  if (bar.prevCloseDay === undefined) return "Change since the previous trading day's close";
  const { year, month, day } = civilFromDayNumber(bar.prevCloseDay);
  const date = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  return `Change since the close of ${formatBarDateForReadout(date)}`;
}
