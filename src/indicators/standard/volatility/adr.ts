import { SMA } from 'technicalindicators';
import { buildLineSeries, padSeries, tradingDayRuns, type IndicatorBuilder } from '../../base';
import { getCompactIndicatorDisplayLabel } from '../../catalog';
import type { ChartIndicator, OHLCBar } from '@/engine/types';

export function calculateADR(highs: number[], lows: number[], period = 14): Array<number | null> {
  const total = highs.length;
  const result: Array<number | null> = new Array(total).fill(null);
  if (total < period) return result;

  const ranges = highs.map((h, i) => h - lows[i]);
  const smaRaw = SMA.calculate({ values: ranges, period });
  const smaPadded = padSeries(smaRaw, total);

  for (let i = period - 1; i < total; i++) {
    result[i] = smaPadded[i];
  }

  return result;
}

/**
 * IEOD-01 I7: the average daily range on intraday bars. Every bar of a
 * trading day shows the average of high minus low over the `period` trading
 * days before it. The day itself is left out, because its range is not known
 * until it ends. Null for bars that are not intraday bars marked with their
 * day, and for a day with fewer than `period` whole days loaded before it.
 */
export function calculateIntradayADR(bars: readonly OHLCBar[], period = 14): Array<number | null> | null {
  const days = tradingDayRuns(bars);
  if (!days) return null;
  const result: Array<number | null> = new Array(bars.length).fill(null);
  if (!Number.isInteger(period) || period < 1) return result;
  for (let d = period; d < days.length; d++) {
    let sum = 0;
    let whole = true;
    for (let k = d - period; k < d; k++) {
      if (!days[k].complete) whole = false;
      sum += days[k].high - days[k].low;
    }
    if (!whole) continue;
    const value = sum / period;
    for (let i = days[d].start; i < days[d].end; i++) result[i] = value;
  }
  return result;
}

export const buildADR: IndicatorBuilder<Extract<ChartIndicator, { kind: 'ADR' }>> = (
  bars,
  indicator,
  sources,
) => {
  const { highs, lows } = sources;
  const title = getCompactIndicatorDisplayLabel(indicator);
  const period = indicator.period ?? 14;
  const values = calculateIntradayADR(bars, period) ?? calculateADR(highs, lows, period);

  return {
    indicator,
    title,
    lines: [buildLineSeries('adr', 'ADR', values, bars.length, indicator.color ?? '#2962FF', 1.8)],
  };
};
