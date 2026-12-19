import { buildLineSeries, tradingDayRuns, type IndicatorBuilder } from '../../base';
import { getCompactIndicatorDisplayLabel } from '../../catalog';
import type { ChartIndicator, OHLCBar } from '@/engine/types';

export interface CprLevels {
  pivot: Array<number | null>;
  tc: Array<number | null>;
  bc: Array<number | null>;
}

/**
 * Central pivot range: pivot = (high + low + close) / 3, with the two lines
 * around it, taken from the period before.
 *
 * On daily and longer bars the period before is the bar before, as it always
 * has been. IEOD-01 I7: on intraday bars it is the trading day before, so
 * every bar of a day shows that day's three levels. A day shows no levels when
 * the day before it is not loaded in full.
 */
export function calculateCPR(bars: readonly OHLCBar[]): CprLevels {
  const pivot: Array<number | null> = new Array(bars.length).fill(null);
  const tc: Array<number | null> = new Array(bars.length).fill(null);
  const bc: Array<number | null> = new Array(bars.length).fill(null);
  const set = (from: number, to: number, high: number, low: number, close: number) => {
    const p = (high + low + close) / 3;
    const b = (high + low) / 2;
    const t = p - b + p;
    for (let i = from; i < to; i++) {
      pivot[i] = p;
      tc[i] = Math.max(t, b);
      bc[i] = Math.min(t, b);
    }
  };
  const days = tradingDayRuns(bars);
  if (days) {
    for (let d = 1; d < days.length; d++) {
      const before = days[d - 1];
      if (before.complete) set(days[d].start, days[d].end, before.high, before.low, before.close);
    }
  } else {
    for (let i = 1; i < bars.length; i++) {
      const prev = bars[i - 1];
      set(i, i + 1, prev.high, prev.low, prev.close);
    }
  }
  return { pivot, tc, bc };
}

export const buildCPR: IndicatorBuilder<Extract<ChartIndicator, { kind: 'CPR' }>> = (
  bars,
  indicator,
) => {
  const title = getCompactIndicatorDisplayLabel(indicator);
  const { pivot, tc, bc } = calculateCPR(bars);
  return {
    indicator,
    title,
    lines: [
      buildLineSeries('pivot', 'Pivot', pivot, bars.length, indicator.pivotColor ?? '#00b4d8', 1.8),
      buildLineSeries('tc', 'TC', tc, bars.length, indicator.tcColor ?? '#26a69a', 1.4, 'dashed'),
      buildLineSeries('bc', 'BC', bc, bars.length, indicator.bcColor ?? '#ef5350', 1.4, 'dashed'),
    ],
  };
};
