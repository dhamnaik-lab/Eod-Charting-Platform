import { buildLineSeries, tradingDayRuns, type IndicatorBuilder } from '../../base';
import { getCompactIndicatorDisplayLabel } from '../../catalog';
import type { ChartIndicator, OHLCBar } from '@/engine/types';

/**
 * Volume-weighted average price of the typical price (high + low + close) / 3.
 *
 * On daily and longer bars it runs from the first bar, as it always has.
 * IEOD-01 I7: on intraday bars it starts again with each trading day, so a
 * bar's value does not depend on how far back the chart has loaded. The
 * oldest day shows no value while older bars exist that are not loaded,
 * because the day's first bars may be among them.
 */
export function calculateVWAP(bars: readonly OHLCBar[]): Array<number | null> {
  const values: Array<number | null> = new Array(bars.length).fill(null);
  const days = tradingDayRuns(bars);
  const spans = days
    ? days.filter((day) => day.complete).map((day) => [day.start, day.end] as const)
    : [[0, bars.length] as const];
  for (const [start, end] of spans) {
    let cumulativeTPV = 0;
    let cumulativeVol = 0;
    for (let i = start; i < end; i++) {
      const bar = bars[i];
      const tp = (bar.high + bar.low + bar.close) / 3;
      cumulativeTPV += tp * bar.volume;
      cumulativeVol += bar.volume;
      values[i] = cumulativeVol > 0 ? cumulativeTPV / cumulativeVol : null;
    }
  }
  return values;
}

export const buildVWAP: IndicatorBuilder<Extract<ChartIndicator, { kind: 'VWAP' }>> = (
  bars,
  indicator,
) => {
  const title = getCompactIndicatorDisplayLabel(indicator);
  const values = calculateVWAP(bars);
  return {
    indicator,
    title,
    lines: [buildLineSeries('vwap', title, values, bars.length, indicator.color, 1.8)],
  };
};
