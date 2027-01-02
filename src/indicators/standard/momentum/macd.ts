import {
  buildLineSeries,
  getPlotColor,
  getPlotLabel,
  getPlotLineStyle,
  getPlotLineWidth,
  getPlotSettings,
  getSourceRow,
  isPlotVisible,
  type IndicatorBuilder,
  type RenderableLineSeries,
} from '../../base';
import { getCompactIndicatorDisplayLabel } from '../../catalog';
import { fastMacd } from '../../fastFormulas';
import type { ChartIndicator } from '@/engine/types';

export const buildMACD: IndicatorBuilder<Extract<ChartIndicator, { kind: 'MACD' }>> = (
  bars,
  indicator,
  sources,
  sourceSeriesMap,
) => {
  const srcValues = getSourceRow(bars, sources, indicator.source ?? 'close', indicator.sourceIndicatorId, sourceSeriesMap);
  const title = getCompactIndicatorDisplayLabel(indicator);
  const values = fastMacd(srcValues, indicator.fastPeriod, indicator.slowPeriod, indicator.signalPeriod);
  const macdLine = buildLineSeries(
    'macd-main',
    getPlotLabel(indicator, 'macd', 'MACD'),
    values.macd,
    bars.length,
    getPlotColor(indicator, 'macd', indicator.color),
    getPlotLineWidth(indicator, 'macd', 1.8),
    getPlotLineStyle(indicator, 'macd'),
  );
  const signalLine = buildLineSeries(
    'macd-sig',
    getPlotLabel(indicator, 'signal', 'Signal'),
    values.signal,
    bars.length,
    getPlotColor(indicator, 'signal', indicator.signalColor),
    getPlotLineWidth(indicator, 'signal', 1.4),
    getPlotLineStyle(indicator, 'signal'),
  );
  const histogramSettings = getPlotSettings(indicator, 'histogram');
  return {
    indicator,
    title,
    lines: [
      isPlotVisible(indicator, 'macd') ? macdLine : null,
      isPlotVisible(indicator, 'signal') ? signalLine : null,
    ].filter((line): line is RenderableLineSeries => Boolean(line)),
    histogram: isPlotVisible(indicator, 'histogram')
      ? {
          key: 'macd-hist',
          label: getPlotLabel(indicator, 'histogram', 'Histogram'),
          values: values.histogram,
          positiveColor: histogramSettings?.positiveColor ?? indicator.histogramPositiveColor,
          negativeColor: histogramSettings?.negativeColor ?? indicator.histogramNegativeColor,
        }
      : undefined,
  };
};
