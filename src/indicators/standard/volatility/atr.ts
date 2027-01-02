import { buildLineSeries, getSourceRow, type IndicatorBuilder } from '../../base';
import { getCompactIndicatorDisplayLabel } from '../../catalog';
import { fastAtr } from '../../fastFormulas';
import type { ChartIndicator } from '@/engine/types';

export const buildATR: IndicatorBuilder<Extract<ChartIndicator, { kind: 'ATR' }>> = (
  bars,
  indicator,
  sources,
) => {
  const title = getCompactIndicatorDisplayLabel(indicator);
  return {
    indicator,
    title,
    lines: [
      buildLineSeries(
        'atr',
        title,
        fastAtr(
          getSourceRow(bars, sources, 'high'),
          getSourceRow(bars, sources, 'low'),
          getSourceRow(bars, sources, 'close'),
          indicator.period,
        ),
        bars.length,
        indicator.color,
        1.8,
      ),
    ],
  };
};
