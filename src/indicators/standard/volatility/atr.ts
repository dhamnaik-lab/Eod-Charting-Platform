import { buildLineSeries, type IndicatorBuilder } from '../../base';
import { getCompactIndicatorDisplayLabel } from '../../catalog';
import { fastAtr } from '../../fastFormulas';
import type { ChartIndicator } from '@/engine/types';

export const buildATR: IndicatorBuilder<Extract<ChartIndicator, { kind: 'ATR' }>> = (
  bars,
  indicator,
  sources,
) => {
  const { highs, lows, closes } = sources;
  const title = getCompactIndicatorDisplayLabel(indicator);
  return {
    indicator,
    title,
    lines: [
      buildLineSeries(
        'atr',
        title,
        fastAtr(highs, lows, closes, indicator.period),
        bars.length,
        indicator.color,
        1.8,
      ),
    ],
  };
};
