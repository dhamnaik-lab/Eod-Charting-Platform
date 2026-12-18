// The time frame model (IEOD-01, phase I2).
//
// Design: docs/plans/2026-12-18_IST_INTRADAY_TICK_TO_EOD_DESIGN.md, section 6.1.
//
// The same rules live in Rust in src-tauri-shell/src/database/intraday_time.rs.
// Both sides run the hand-checked cases of intraday_time_vectors.txt, which
// sits beside that Rust file.
//
// Nothing in the app uses this module yet. Today's chart types still hold the
// five letters D, W, M, Q and Y; a later phase moves them onto this model.

export type TimeFrameUnit =
  | 'tick'
  | 'second'
  | 'minute'
  | 'hour'
  | 'day'
  | 'week'
  | 'month'
  | 'quarter'
  | 'year'
  | 'range';

/** A count and a unit. Make one with `createTimeFrame` or `parseTimeFrame`. */
export interface TimeFrame {
  readonly count: number;
  readonly unit: TimeFrameUnit;
}

/** What a time frame's bars are built from (design section 6.2). */
export type BarSource = 'ticks' | 'minuteBars' | 'dailyFile';

/** One of the five time frames the app has today. */
export type LegacyTimeFrameLetter = 'D' | 'W' | 'M' | 'Q' | 'Y';

export const TIME_FRAME_UNITS: readonly TimeFrameUnit[] = [
  'tick',
  'second',
  'minute',
  'hour',
  'day',
  'week',
  'month',
  'quarter',
  'year',
  'range',
];

/** The unit's letter in the text form. Lower-case `m` is minutes and upper-case `M` is months. */
const SUFFIX_BY_UNIT: Readonly<Record<TimeFrameUnit, string>> = {
  tick: 't',
  second: 's',
  minute: 'm',
  hour: 'h',
  day: 'D',
  week: 'W',
  month: 'M',
  quarter: 'Q',
  year: 'Y',
  range: 'r',
};

/**
 * The largest count each unit takes. A quarter and a year exist once each, as
 * today's `Q` and `Y`; longer spans are written in months.
 */
const MAX_COUNT_BY_UNIT: Readonly<Record<TimeFrameUnit, number>> = {
  tick: 10_000,
  second: 3_599,
  minute: 1_439,
  hour: 23,
  day: 365,
  week: 52,
  month: 12,
  quarter: 1,
  year: 1,
  range: 10_000,
};

const UNIT_BY_SUFFIX: ReadonlyMap<string, TimeFrameUnit> = new Map(
  TIME_FRAME_UNITS.map((unit) => [SUFFIX_BY_UNIT[unit], unit]),
);

const LEGACY_UNITS: ReadonlySet<TimeFrameUnit> = new Set(['day', 'week', 'month', 'quarter', 'year']);

// Up to five digits with no leading zero, then one unit letter.
const TIME_FRAME_TEXT = /^([1-9][0-9]{0,4})?([tsmhDWMQYr])$/;

export function timeFrameUnitSuffix(unit: TimeFrameUnit): string {
  return SUFFIX_BY_UNIT[unit];
}

export function maxTimeFrameCount(unit: TimeFrameUnit): number {
  return MAX_COUNT_BY_UNIT[unit];
}

/** Returns the time frame, or `null` when the count is outside the unit's limits. */
export function createTimeFrame(count: number, unit: TimeFrameUnit): TimeFrame | null {
  const max = MAX_COUNT_BY_UNIT[unit];
  if (max === undefined || !Number.isInteger(count) || count < 1 || count > max) return null;
  return { count, unit };
}

/**
 * Reads the text form: `100t`, `30s`, `7m`, `2h`, `3D`, `2W`, `6M`, `10r`.
 * The letters `D`, `W`, `M`, `Q` and `Y` alone are today's saved values and
 * mean 1 day, week, month, quarter and year. Returns `null` for anything else.
 */
export function parseTimeFrame(text: string): TimeFrame | null {
  const match = TIME_FRAME_TEXT.exec(text);
  if (!match) return null;
  const unit = UNIT_BY_SUFFIX.get(match[2]);
  if (!unit) return null;
  if (match[1] === undefined) return LEGACY_UNITS.has(unit) ? createTimeFrame(1, unit) : null;
  return createTimeFrame(Number(match[1]), unit);
}

/** The text form with its count, such as `1D` or `30s`. */
export function formatTimeFrame(timeFrame: TimeFrame): string {
  return `${timeFrame.count}${SUFFIX_BY_UNIT[timeFrame.unit]}`;
}

/** `D`, `W`, `M`, `Q` or `Y` for the five time frames the app has today. */
export function legacyTimeFrameLetter(timeFrame: TimeFrame): LegacyTimeFrameLetter | null {
  if (timeFrame.count !== 1 || !LEGACY_UNITS.has(timeFrame.unit)) return null;
  return SUFFIX_BY_UNIT[timeFrame.unit] as LegacyTimeFrameLetter;
}

/**
 * One form for time frames that give the same bars: 3 months is a quarter,
 * 12 months is a year, and whole hours of minutes are hours.
 */
export function normalizeTimeFrame(timeFrame: TimeFrame): TimeFrame {
  const { count, unit } = timeFrame;
  if (unit === 'month' && count === 3) return { count: 1, unit: 'quarter' };
  if (unit === 'month' && count === 12) return { count: 1, unit: 'year' };
  if (unit === 'minute' && count % 60 === 0) return { count: count / 60, unit: 'hour' };
  return timeFrame;
}

export function timeFrameSource(timeFrame: TimeFrame): BarSource {
  switch (timeFrame.unit) {
    case 'tick':
    case 'second':
    case 'range':
      return 'ticks';
    case 'minute':
    case 'hour':
      return 'minuteBars';
    case 'day':
    case 'week':
    case 'month':
    case 'quarter':
    case 'year':
      return 'dailyFile';
  }
}

export function isIntradayTimeFrame(timeFrame: TimeFrame): boolean {
  return timeFrameSource(timeFrame) !== 'dailyFile';
}

/**
 * The bar length for second, minute and hour time frames. Other units have no
 * fixed length and give `null`.
 */
export function timeFrameFixedSeconds(timeFrame: TimeFrame): number | null {
  switch (timeFrame.unit) {
    case 'second':
      return timeFrame.count;
    case 'minute':
      return timeFrame.count * 60;
    case 'hour':
      return timeFrame.count * 3_600;
    default:
      return null;
  }
}
