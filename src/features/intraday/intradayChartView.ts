// How an intraday bar is shown on a chart (IEOD-01, phase I6).
//
// A stored bar has a start and an end in UTC. The chart shows one of the two
// ("Bar time shows") on the chart clock (design D2), and marks where a day
// and a session begin. The day follows "Daily bars use" and the sessions
// follow the market's clock, whatever clock the chart shows.

import {
  chartClockOffsetMinutes,
  isSessionSet,
  isValidPcUtcOffset,
  validateIntradaySettings,
  type ChartClock,
  type IntradaySettings,
  type SessionHours,
} from '@/features/intraday/intradaySettings';
import { MICROS_PER_MINUTE, tradingDay } from '@/features/intraday/intradayTime';

const MINUTES_PER_DAY = 1_440;

export interface IntradayChartView {
  /** The settings of the symbol's exchange name. */
  settings: IntradaySettings;
  /**
   * The chart clock as minutes ahead of UTC. Null is the PC's own clock, which
   * follows the PC's daylight saving time for each date.
   */
  displayOffsetMinutes: number | null;
  /** The PC's offset, used only by "Daily bars use: local time". */
  pcUtcOffsetMinutes: number;
}

export interface IntradayBarMarks {
  /** The bar's time on the chart clock, as YYYY-MM-DDTHH:mm:ss. */
  date: string;
  /** The number of the day the bar belongs to, counted from 1 January 1970. */
  dayKey: number;
  /** The session the bar began in: its start in minutes on the market's clock. 0 outside both sessions. */
  sessionKey: number;
}

/** The view for one symbol. Settings that break a rule fall back to showing UTC days without sessions. */
export function createIntradayChartView(
  settings: IntradaySettings,
  clock: ChartClock,
  pcUtcOffsetMinutes: number,
): IntradayChartView {
  const pc = isValidPcUtcOffset(pcUtcOffsetMinutes) ? pcUtcOffsetMinutes : 0;
  return {
    settings,
    displayOffsetMinutes:
      clock.kind === 'pcLocal' ? null : chartClockOffsetMinutes(clock, settings.marketUtcOffsetMinutes, pc),
    pcUtcOffsetMinutes: pc,
  };
}

function pad(value: number, width = 2): string {
  return String(value).padStart(width, '0');
}

/** A time in microseconds since 1970 on the chart clock, as YYYY-MM-DDTHH:mm:ss. */
export function intradayDisplayDate(timeUs: number, displayOffsetMinutes: number | null): string {
  const milliseconds = Math.floor(timeUs / 1_000);
  if (displayOffsetMinutes === null) {
    const at = new Date(milliseconds);
    return `${pad(at.getFullYear(), 4)}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`
      + `T${pad(at.getHours())}:${pad(at.getMinutes())}:${pad(at.getSeconds())}`;
  }
  const at = new Date(milliseconds + displayOffsetMinutes * 60_000);
  return `${pad(at.getUTCFullYear(), 4)}-${pad(at.getUTCMonth() + 1)}-${pad(at.getUTCDate())}`
    + `T${pad(at.getUTCHours())}:${pad(at.getUTCMinutes())}:${pad(at.getUTCSeconds())}`;
}

function sessionStartMinute(session: SessionHours, marketMinute: number): number {
  if (!isSessionSet(session)) return 0;
  const day = Math.floor(marketMinute / MINUTES_PER_DAY);
  const minuteOfDay = marketMinute - day * MINUTES_PER_DAY;
  const { startMinute, endMinute } = session;
  if (startMinute < endMinute) {
    return minuteOfDay >= startMinute && minuteOfDay < endMinute ? day * MINUTES_PER_DAY + startMinute : 0;
  }
  // The session runs through midnight.
  if (minuteOfDay >= startMinute) return day * MINUTES_PER_DAY + startMinute;
  if (minuteOfDay < endMinute) return (day - 1) * MINUTES_PER_DAY + startMinute;
  return 0;
}

/**
 * The session a time lies in: the start of that session in minutes since 1970
 * on the market's clock, so two bars of one session share a key and the next
 * session has another. 0 when the time lies in neither session, or none is set.
 */
export function intradaySessionKey(settings: IntradaySettings, timeUs: number): number {
  const marketMinute = Math.floor(timeUs / MICROS_PER_MINUTE) + settings.marketUtcOffsetMinutes;
  return sessionStartMinute(settings.daySession, marketMinute)
    || sessionStartMinute(settings.nightSession, marketMinute);
}

/** A function that marks bars for one view. The settings are checked once, not for every bar. */
export function createIntradayBarMarker(
  view: IntradayChartView,
): (startUs: number, endUs: number) => IntradayBarMarks {
  const usable = validateIntradaySettings(view.settings) === null;
  return (startUs, endUs) => {
    const shownUs = view.settings.barTimeShows === 'end' ? endUs : startUs;
    const date = intradayDisplayDate(shownUs, view.displayOffsetMinutes);
    if (!usable) {
      return { date, dayKey: Math.floor(startUs / (MINUTES_PER_DAY * MICROS_PER_MINUTE)), sessionKey: 0 };
    }
    let dayKey: number;
    try {
      dayKey = tradingDay(view.settings, view.pcUtcOffsetMinutes, startUs).dayNumber;
    } catch {
      dayKey = Math.floor(startUs / (MINUTES_PER_DAY * MICROS_PER_MINUTE));
    }
    return { date, dayKey, sessionKey: intradaySessionKey(view.settings, startUs) };
  };
}
