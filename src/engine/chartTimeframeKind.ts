// What kind of time frame a chart shows (IEOD-01, phase I6).
//
// A chart time frame is one of today's five letters (D, W, M, Q, Y), an
// intraday text form (100t, 30s, 5m, 2h) or several days, weeks or months
// (3D, 2W, 6M). The engine only needs to tell these apart; the limits and the
// one-form rules live in src/features/intraday/timeFrame.ts.

import type { CalendarChartTimeframe, ChartTimeframe, IntradayChartTimeframe } from './types';

export type ChartTimeframeUnit = 't' | 's' | 'm' | 'h' | 'D' | 'W' | 'M' | 'Q' | 'Y';

export interface ChartTimeframeParts {
  count: number;
  unit: ChartTimeframeUnit;
}

const CHART_TIMEFRAME_TEXT = /^([1-9][0-9]{0,4})?([tsmhDWMQY])$/;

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

/** True for tick, second, minute and hour time frames. */
export function isIntradayChartTimeframe(timeframe: string): timeframe is IntradayChartTimeframe {
  const parts = chartTimeframeParts(timeframe);
  return parts !== null && (parts.unit === 't' || parts.unit === 's' || parts.unit === 'm' || parts.unit === 'h');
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
