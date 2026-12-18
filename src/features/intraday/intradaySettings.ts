// Intraday settings (IEOD-01, phase I2).
//
// Design: docs/plans/2026-12-18_IST_INTRADAY_TICK_TO_EOD_DESIGN.md, section 5.2.
//
// No market is built in. Trading hours, the day start, the first day of the
// week and the market's offset from UTC are all values of `IntradaySettings`,
// and a neutral setting shows 24 hours with no session.
//
// The same rules live in Rust in src-tauri-shell/src/database/intraday_time.rs.
// Nothing in the app uses this module yet, and nothing is stored yet.

export const MINUTES_PER_DAY = 1_440;
/** A market's offset from UTC is a multiple of this many minutes. */
export const UTC_OFFSET_STEP_MINUTES = 15;
/** -12:00, the most western offset in use. */
export const MIN_UTC_OFFSET_MINUTES = -720;
/** +14:00, the most eastern offset in use. */
export const MAX_UTC_OFFSET_MINUTES = 840;

export type SessionFilter =
  | 'show24Hours'
  | 'daySessionOnly'
  | 'nightSessionOnly'
  | 'dayAndNightSessions';

/**
 * A session's start and end as minutes after midnight on the market's clock.
 * `00:00` to `00:00` means the session is not set.
 */
export interface SessionHours {
  readonly startMinute: number;
  readonly endMinute: number;
}

/**
 * `exchangeTime` is midnight to midnight on the market's clock, `localTime` is
 * midnight to midnight on the PC's clock, and `sessionTimes` runs from the
 * start of the night session to the end of the day session.
 */
export type DailyBarsUse = 'exchangeTime' | 'localTime' | 'sessionTimes';

export type Weekday =
  | 'monday'
  | 'tuesday'
  | 'wednesday'
  | 'thursday'
  | 'friday'
  | 'saturday'
  | 'sunday';

export type DailyChartsRead = 'dailyFileWhenPresent' | 'alwaysIntraday';

export type BarTimeShows = 'start' | 'end';

export interface IntradaySettings {
  readonly filtering: SessionFilter;
  readonly filterWeekends: boolean;
  readonly daySession: SessionHours;
  readonly nightSession: SessionHours;
  readonly dailyBarsUse: DailyBarsUse;
  readonly firstDayOfWeek: Weekday;
  readonly marketUtcOffsetMinutes: number;
  readonly dailyChartsRead: DailyChartsRead;
  readonly barTimeShows: BarTimeShows;
}

/**
 * Which clock an intraday chart shows. This is a view setting of the app, not
 * of a database (design section 5.1).
 */
export type ChartClock =
  | { readonly kind: 'pcLocal' }
  | { readonly kind: 'market' }
  | { readonly kind: 'utc' }
  | { readonly kind: 'offset'; readonly minutes: number };

/** Monday first, so a weekday's place here is 0 for Monday to 6 for Sunday. */
export const WEEKDAYS: readonly Weekday[] = [
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday',
];

export const SESSION_NOT_SET: SessionHours = { startMinute: 0, endMinute: 0 };

const SESSION_FILTERS: readonly string[] = [
  'show24Hours',
  'daySessionOnly',
  'nightSessionOnly',
  'dayAndNightSessions',
];
const DAILY_BARS_USES: readonly string[] = ['exchangeTime', 'localTime', 'sessionTimes'];
const DAILY_CHARTS_READS: readonly string[] = ['dailyFileWhenPresent', 'alwaysIntraday'];
const BAR_TIME_SHOWS: readonly string[] = ['start', 'end'];

/** What a new database starts with: 24 hours, no session, no market. */
export function neutralIntradaySettings(marketUtcOffsetMinutes: number): IntradaySettings {
  return {
    filtering: 'show24Hours',
    filterWeekends: false,
    daySession: SESSION_NOT_SET,
    nightSession: SESSION_NOT_SET,
    dailyBarsUse: 'exchangeTime',
    firstDayOfWeek: 'monday',
    marketUtcOffsetMinutes,
    dailyChartsRead: 'dailyFileWhenPresent',
    barTimeShows: 'start',
  };
}

export function isSessionSet(session: SessionHours): boolean {
  return session.startMinute !== session.endMinute;
}

export function isValidMarketUtcOffset(minutes: number): boolean {
  return (
    Number.isInteger(minutes) &&
    minutes >= MIN_UTC_OFFSET_MINUTES &&
    minutes <= MAX_UTC_OFFSET_MINUTES &&
    minutes % UTC_OFFSET_STEP_MINUTES === 0
  );
}

/**
 * The PC's offset is whatever the operating system reports, so any whole
 * minute inside the range is accepted.
 */
export function isValidPcUtcOffset(minutes: number): boolean {
  return (
    Number.isInteger(minutes) && minutes >= MIN_UTC_OFFSET_MINUTES && minutes <= MAX_UTC_OFFSET_MINUTES
  );
}

function sessionError(label: string, session: SessionHours): string | null {
  const inRange = (minute: number): boolean =>
    Number.isInteger(minute) && minute >= 0 && minute < MINUTES_PER_DAY;
  if (!session || !inRange(session.startMinute) || !inRange(session.endMinute)) {
    return `${label} session times must lie between 00:00 and 23:59.`;
  }
  if (session.startMinute === session.endMinute && session.startMinute !== 0) {
    return `${label} session starts and ends at the same time; use 00:00 to 00:00 for no session.`;
  }
  return null;
}

/** The minutes after its start at which a session ends: 1 to 1,440. */
function sessionLengthMinutes(session: SessionHours): number {
  const length =
    (((session.endMinute - session.startMinute) % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  return length === 0 ? MINUTES_PER_DAY : length;
}

function sessionsOverlap(a: SessionHours, b: SessionHours): boolean {
  const after = (later: number, earlier: number): number =>
    (((later - earlier) % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  return (
    after(b.startMinute, a.startMinute) < sessionLengthMinutes(a) ||
    after(a.startMinute, b.startMinute) < sessionLengthMinutes(b)
  );
}

/** Returns what is wrong with the settings, or `null` when they are valid. */
export function validateIntradaySettings(settings: IntradaySettings): string | null {
  if (!SESSION_FILTERS.includes(settings.filtering)) return 'Unknown Filtering choice.';
  if (typeof settings.filterWeekends !== 'boolean') return 'Filter weekends must be on or off.';
  if (!DAILY_BARS_USES.includes(settings.dailyBarsUse)) return 'Unknown "Daily bars use" choice.';
  if (!(WEEKDAYS as readonly string[]).includes(settings.firstDayOfWeek)) {
    return 'Unknown first day of week.';
  }
  if (!DAILY_CHARTS_READS.includes(settings.dailyChartsRead)) {
    return 'Unknown "Daily charts read" choice.';
  }
  if (!BAR_TIME_SHOWS.includes(settings.barTimeShows)) return 'Unknown "Bar time shows" choice.';
  if (!isValidMarketUtcOffset(settings.marketUtcOffsetMinutes)) {
    return `Invalid market time zone offset of ${settings.marketUtcOffsetMinutes} minutes; expected -12:00 to +14:00 in steps of 15 minutes.`;
  }
  const day = settings.daySession;
  const night = settings.nightSession;
  const badSession = sessionError('Day', day) ?? sessionError('Night', night);
  if (badSession) return badSession;
  if (isSessionSet(day) && day.endMinute !== 0 && day.endMinute < day.startMinute) {
    return 'The day session cannot cross midnight.';
  }
  if (isSessionSet(day) && isSessionSet(night) && sessionsOverlap(day, night)) {
    return 'The day session and the night session overlap.';
  }
  const needsDay =
    settings.filtering === 'daySessionOnly' || settings.filtering === 'dayAndNightSessions';
  const needsNight =
    settings.filtering === 'nightSessionOnly' || settings.filtering === 'dayAndNightSessions';
  if (needsDay && !isSessionSet(day)) return 'This Filtering choice needs a day session.';
  if (needsNight && !isSessionSet(night)) return 'This Filtering choice needs a night session.';
  if (settings.dailyBarsUse === 'sessionTimes' && !(isSessionSet(day) && isSessionSet(night))) {
    return 'Daily bars by session times need a day session and a night session.';
  }
  return null;
}

/** Reads a market time zone as stored: `+05:30`, `-05:00`, `+00:00`. Returns `null` for anything else. */
export function parseUtcOffset(text: string): number | null {
  const match = /^([+-])([0-9]{2}):([0-9]{2})$/.exec(text);
  if (!match) return null;
  const hours = Number(match[2]);
  const minutes = Number(match[3]);
  if (minutes >= 60) return null;
  const total = hours * 60 + minutes;
  if (match[1] === '-' && total === 0) return null;
  const offset = match[1] === '-' ? -total : total;
  return isValidMarketUtcOffset(offset) ? offset : null;
}

export function formatUtcOffset(minutes: number): string {
  const absolute = Math.abs(minutes);
  const hours = String(Math.floor(absolute / 60)).padStart(2, '0');
  const rest = String(absolute % 60).padStart(2, '0');
  return `${minutes < 0 ? '-' : '+'}${hours}:${rest}`;
}

/** Reads a session time as typed: `09:15`, `00:00`, `23:59`. Returns `null` for anything else. */
export function parseSessionMinute(text: string): number | null {
  const match = /^([0-9]{2}):([0-9]{2})$/.exec(text);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours >= 24 || minutes >= 60) return null;
  return hours * 60 + minutes;
}

export function formatSessionMinute(minute: number): string {
  const hours = String(Math.floor(minute / 60)).padStart(2, '0');
  const rest = String(minute % 60).padStart(2, '0');
  return `${hours}:${rest}`;
}

/**
 * The offset from UTC, in minutes, that a chart clock shows times in. Returns
 * `null` when the offset it needs is not valid.
 */
export function chartClockOffsetMinutes(
  clock: ChartClock,
  marketUtcOffsetMinutes: number,
  pcUtcOffsetMinutes: number,
): number | null {
  switch (clock.kind) {
    case 'pcLocal':
      return isValidPcUtcOffset(pcUtcOffsetMinutes) ? pcUtcOffsetMinutes : null;
    case 'market':
      return isValidMarketUtcOffset(marketUtcOffsetMinutes) ? marketUtcOffsetMinutes : null;
    case 'utc':
      return 0;
    case 'offset':
      return isValidMarketUtcOffset(clock.minutes) ? clock.minutes : null;
  }
}
