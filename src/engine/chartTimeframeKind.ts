// What kind of time frame a chart shows (IEOD-01, phase I6).
//
// A chart time frame is one of today's five letters (D, W, M, Q, Y), an
// intraday text form (100t, 30s, 5m, 2h, and 10r for range bars since phase
// I8) or several days, weeks or months (3D, 2W, 6M). The engine only needs to tell these apart; the limits and the
// one-form rules live in src/features/intraday/timeFrame.ts.

import type { CalendarChartTimeframe, ChartTimeframe, IntradayChartTimeframe } from './types';
import type { TimeframeGroup } from './UnifiedStyleContracts';

export type ChartTimeframeUnit = 't' | 's' | 'm' | 'h' | 'r' | 'D' | 'W' | 'M' | 'Q' | 'Y';

export interface ChartTimeframeParts {
  count: number;
  unit: ChartTimeframeUnit;
}

const CHART_TIMEFRAME_TEXT = /^([1-9][0-9]{0,4})?([tsmhrDWMQY])$/;

/** The count and the unit letter, or `null` when the text is no time frame. */
export function chartTimeframeParts(timeframe: string): ChartTimeframeParts | null {
  const match = CHART_TIMEFRAME_TEXT.exec(timeframe);
  if (!match) return null;
  const unit = match[2] as ChartTimeframeUnit;
  if (match[1] === undefined) {
    return unit === 'D' || unit === 'W' || unit === 'M' || unit === 'Q' || unit === 'Y' ? { count: 1, unit } : null;
  }
  return { count: Number(match[1]), unit };
}

const GROUP_OF_UNIT: Record<ChartTimeframeUnit, TimeframeGroup> = {
  t: 'ticks', s: 'seconds', m: 'minutes', h: 'hours', r: 'ranges', D: 'D', W: 'W', M: 'M', Q: 'Q', Y: 'Y',
};

/** The groups, in the order in which a settings window shows them. */
export const TIMEFRAME_GROUPS: ReadonlyArray<{ id: TimeframeGroup; label: string }> = [
  { id: 'ticks', label: 'Ticks' },
  { id: 'seconds', label: 'Seconds' },
  { id: 'minutes', label: 'Minutes' },
  { id: 'hours', label: 'Hours' },
  { id: 'ranges', label: 'Ranges' },
  { id: 'D', label: 'D' },
  { id: 'W', label: 'W' },
  { id: 'M', label: 'M' },
  { id: 'Q', label: 'Q' },
  { id: 'Y', label: 'Y' },
];

/** The group of a time frame, or `null` when the text is no time frame. */
export function timeframeGroup(timeframe: string): TimeframeGroup | null {
  const parts = chartTimeframeParts(timeframe);
  return parts ? GROUP_OF_UNIT[parts.unit] : null;
}

/** True for tick, second, minute, hour and range time frames. */
export function isIntradayChartTimeframe(timeframe: string): timeframe is IntradayChartTimeframe {
  const parts = chartTimeframeParts(timeframe);
  return parts !== null && (
    parts.unit === 't' || parts.unit === 's' || parts.unit === 'm' || parts.unit === 'h' || parts.unit === 'r'
  );
}

/** True for time-based intraday time frames (seconds, minutes, hours), excluding ticks and ranges. */
export function isTimeBasedIntradayTimeframe(timeframe: string): boolean {
  const unit = chartTimeframeParts(timeframe)?.unit;
  return unit === 's' || unit === 'm' || unit === 'h';
}

/**
 * True for the time frames built straight from trades: ticks, seconds and
 * ranges. Their bars can be shorter than a minute, so times show seconds.
 */
export function isTradeBuiltChartTimeframe(timeframe: string): boolean {
  const unit = chartTimeframeParts(timeframe)?.unit;
  return unit === 't' || unit === 's' || unit === 'r';
}

/**
 * The one of the five letters a time frame stands closest to. It picks the
 * style of the date labels and the per-time-frame switch of a drawing:
 * intraday and several days read as D, several weeks as W, several months as M.
 */
export function calendarTimeframeFor(timeframe: ChartTimeframe): CalendarChartTimeframe {
  const parts = chartTimeframeParts(timeframe);
  if (!parts) return 'D';
  switch (parts.unit) {
    case 'W':
    case 'M':
    case 'Q':
    case 'Y':
      return parts.unit;
    default:
      return 'D';
  }
}
