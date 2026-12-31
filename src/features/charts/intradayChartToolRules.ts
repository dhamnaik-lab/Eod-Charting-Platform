// What each chart tool does on an intraday time frame (IEOD-01, phase I7).
//
// The design leaves it to this phase to decide, per feature, what runs on
// intraday bars (section 10). The decisions:
//
// - Drawings, indicators, signals and Auto Draw work on the bars shown.
// - The daily Scanner, Chart Patterns and alerts are found and checked on
//   daily data. Their results are shown on daily and longer charts. A match
//   of the intraday scan is shown on its own time frame, see
//   `openIntradayMatch.ts`.
// - Compare lines and capital adjustment belong to daily and longer charts:
//   intraday prices are shown as imported (decision D7).
//
// The functions here are the small rules the screens share, kept apart from
// the screens so that they can be tested.

import {
  chartTimeframeParts,
  isIntradayChartTimeframe,
  isTimeBasedIntradayTimeframe,
} from '@/engine/chartTimeframeKind';
import type { ChartDrawing, ChartTimeframe, ChartType, OHLCBar } from '@/engine/types';
import {
  remapDrawingsAcrossTimeframe,
  type DrawingRemapOptions,
} from '@/features/charts/drawingTimeframeAnchorService';

/**
 * The time frame a chart shows a Scanner result or an alert result on. Both
 * are found on daily data, so a chart on an intraday time frame goes to the
 * daily chart; a chart on any other time frame stays as it is.
 */
export function timeframeToShowDailyResult(timeframe: ChartTimeframe): ChartTimeframe {
  return isIntradayChartTimeframe(timeframe) ? 'D' : timeframe;
}

export const INTRADAY_ALERT_REFUSAL =
  'Alerts are checked on daily data. Switch to D, W, M, Q or Y to add this alert.';

/**
 * Why an alert cannot be made from a chart on this time frame, or null when it
 * can. A horizontal line is a price level, the same on every time frame, so
 * its alert can be made anywhere. A sloped line and an indicator are read
 * against daily bars when alerts are checked, so they are made on a daily or
 * longer chart.
 */
export function alertRefusalOnTimeframe(
  timeframe: ChartTimeframe,
  subject: { kind: 'indicator' } | { kind: 'drawing'; drawing: Pick<ChartDrawing, 'kind'> },
): string | null {
  if (!isIntradayChartTimeframe(timeframe)) return null;
  if (subject.kind === 'drawing' && subject.drawing.kind === 'hline') return null;
  return INTRADAY_ALERT_REFUSAL;
}

export interface DrawingAlertGeometrySource {
  drawing: ChartDrawing;
  bars: readonly OHLCBar[];
}

/**
 * The drawing and the bars an alert's line is taken from after the drawing
 * was moved. Alerts are checked on daily bars, so on an intraday chart the
 * drawing is first placed on the daily bars: each end on the bar of its
 * trading day, at the same price. Null when that gives no line to check: no
 * daily bars, or both ends on one day. The alert then keeps the line it had.
 */
export function drawingAlertGeometrySource(
  drawing: ChartDrawing,
  timeframe: ChartTimeframe,
  chartBars: readonly OHLCBar[],
  dailyBars: readonly OHLCBar[],
  options?: DrawingRemapOptions,
): DrawingAlertGeometrySource | null {
  if (!isIntradayChartTimeframe(timeframe)) return { drawing, bars: chartBars };
  if (drawing.kind === 'hline') return { drawing, bars: dailyBars };
  if (!dailyBars.length || !chartBars.length) return null;
  const onDaily = remapDrawingsAcrossTimeframe([drawing], chartBars, dailyBars, options)[0];
  if ('startIndex' in onDaily && onDaily.startIndex === onDaily.endIndex) return null;
  return { drawing: onDaily, bars: dailyBars };
}

export const INTRADAY_ADJUSTMENT_NOTE =
  'Intraday time frames show prices as imported. Capital adjustment applies to D, W, M, Q and Y charts.';

/** The Adj button's tooltip on an intraday chart: what the button does not do there, and what a click still changes. */
export function intradayAdjustmentTooltip(adjustedMode: boolean): string {
  return `${INTRADAY_ADJUSTMENT_NOTE} Click to turn it ${adjustedMode ? 'off' : 'on'} for those charts.`;
}

/** Why Chart Patterns is dimmed on an intraday chart. */
export const INTRADAY_CHART_PATTERNS_NOTE = 'Chart patterns use daily data. Switch to D, W, M, Q or Y to scan.';

export const INTRADAY_COMPARE_NOTE =
  'Intraday compare overlays use stored/saved intraday history aligned strictly by bar timestamp with zero forward-fill on time-based charts (1s-4h). Tick, range, and Renko charts are excluded because bar timestamps do not align across symbols.';

/** Note explaining compare overlay behavior for the active chart's timeframe and type. */
export function intradayCompareNote(
  timeframe: ChartTimeframe,
  chartType: ChartType = 'candles',
): string | null {
  if (chartType === 'renko' || (isIntradayChartTimeframe(timeframe) && !isTimeBasedIntradayTimeframe(timeframe))) {
    return 'Compare overlays are excluded on tick, range, and Renko charts because bar timestamps do not align across symbols. Switch to a time-based intraday (1s-4h) or D, W, M, Q, Y chart.';
  }
  if (isTimeBasedIntradayTimeframe(timeframe)) {
    return 'Intraday compare overlays use stored/saved intraday history aligned strictly by bar timestamp with zero forward-fill (live tick streaming is not subscribed for compare symbols).';
  }
  return null;
}

/**
 * A time frame as part of a file name. Windows file names do not tell `5m`
 * (minutes) from `5M` (months), so minutes are written out.
 */
export function timeframeFileNamePart(timeframe: ChartTimeframe): string {
  const parts = chartTimeframeParts(timeframe);
  return parts && parts.unit === 'm' ? `${parts.count}min` : timeframe;
}
