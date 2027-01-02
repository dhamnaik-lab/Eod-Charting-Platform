import { buildLineSeries, getSourceRow, type IndicatorBuilder } from '../../base';
import { getCompactIndicatorDisplayLabel } from '../../catalog';
import { fastSma } from '../../fastFormulas';
import type { ChartIndicator } from '@/engine/types';

export const buildSMA: IndicatorBuilder<Extract<ChartIndicator, { kind: 'SMA' }>> = (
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
        'sma',
        title,
        fastSma(srcValues, indicator.period),
        bars.length,
        indicator.color,
        1.8,
      ),
    ],
  };
};
