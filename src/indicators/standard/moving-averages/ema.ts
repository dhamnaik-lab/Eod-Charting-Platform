import { buildLineSeries, getSourceRow, type IndicatorBuilder } from '../../base';
import { getCompactIndicatorDisplayLabel } from '../../catalog';
import { fastEma } from '../../fastFormulas';
import type { ChartIndicator } from '@/engine/types';

export const buildEMA: IndicatorBuilder<Extract<ChartIndicator, { kind: 'EMA' }>> = (
  bars,
  indicator,
  sources,
  sourceSeriesMap,
) => {
  const srcValues = getSourceRow(bars, sources, indicator.source ?? 'close', indicator.sourceIndicatorId, sourceSeriesMap);
  const title = getCompactIndicatorDisplayLabel(indicator);
  return {
    indicator,
    title,
    lines: [
      buildLineSeries(
        'ema',
        title,
        fastEma(srcValues, indicator.period),
        bars.length,
        indicator.color,
        1.8,
      ),
    ],
  };
};
