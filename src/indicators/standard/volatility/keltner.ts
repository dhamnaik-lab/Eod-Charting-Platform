import { ATR, EMA } from 'technicalindicators';
import { buildLineSeries, padSeries, type IndicatorBuilder } from '../../base';
import { getCompactIndicatorDisplayLabel } from '../../catalog';
import type { ChartIndicator } from '@/engine/types';

export const buildKELTNER: IndicatorBuilder<Extract<ChartIndicator, { kind: 'KELTNER' }>> = (
  bars,
  indicator,
  sources,
) => {
  const { highs, lows, closes } = sources;
  const title = getCompactIndicatorDisplayLabel(indicator);
  const ema = EMA.calculate({ values: closes, period: indicator.period });
  const atr = ATR.calculate({ high: highs, low: lows, close: closes, period: indicator.period });
  const upper: Array<number | null> = new Array(bars.length).fill(null);
  const lower: Array<number | null> = new Array(bars.length).fill(null);
  // The average range needs the close before, so it starts one bar later than the average price.
  const middle = padSeries(ema, bars.length);
  const range = padSeries(atr, bars.length);
  for (let i = 0; i < bars.length; i++) {
    const m = middle[i];
    const a = range[i];
    if (m !== null && a !== null) {
      upper[i] = m + a * indicator.multiplier;
      lower[i] = m - a * indicator.multiplier;
    }
  }
  return {
    indicator,
    title,
    lines: [
      buildLineSeries('mid', 'Basis', ema, bars.length, indicator.color, 1),
      buildLineSeries('upper', 'Upper', upper, bars.length, indicator.color, 1),
      buildLineSeries('lower', 'Lower', lower, bars.length, indicator.color, 1),
    ],
    band: { upper, lower, color: indicator.color },
  };
};
