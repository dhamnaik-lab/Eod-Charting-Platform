import { BollingerBands, EMA, WMA } from 'technicalindicators';
import { bollingerBandAt } from '../../bollingerBandAt';
import {
  buildLineSeries,
  getPlotColor,
  getPlotLineStyle,
  getPlotLineWidth,
  getSourceValues,
  isPlotVisible,
  padSeries,
  type IndicatorBuilder,
  type RenderableLineSeries,
} from '../../base';
import { getCompactIndicatorDisplayLabel } from '../../catalog';
import type { ChartIndicator } from '@/engine/types';

export const buildBOLL: IndicatorBuilder<Extract<ChartIndicator, { kind: 'BOLL' }>> = (
  bars,
  indicator,
  sources,
  sourceSeriesMap,
) => {
  const srcValues = getSourceValues(bars, indicator.source ?? 'close', indicator.sourceIndicatorId, sourceSeriesMap);
  const title = getCompactIndicatorDisplayLabel(indicator);
  const { period, stdDev } = indicator;
  // The library's deviation stops at the first 0 in a window, and a window whose average is 0 gets
  // no band of its own. Prices are never 0; the values of another study can be.
  const values = indicator.sourceIndicatorId
    ? srcValues.slice(period - 1).map((_, index) => bollingerBandAt(srcValues, index + period - 1, period, stdDev))
    : BollingerBands.calculate({ values: srcValues, period, stdDev });
  // Another average moves the middle; the distance to the bands stays the deviation of the period.
  const maType = indicator.maType ?? 'SMA';
  if (maType !== 'SMA') {
    const averages = (maType === 'EMA' ? EMA : WMA).calculate({ values: srcValues, period });
    averages.forEach((average, index) => {
      const value = values[index];
      if (!value) return;
      values[index] = {
        ...value,
        middle: average,
        upper: average + (value.upper - value.middle),
        lower: average - (value.middle - value.lower),
      };
    });
  }
  const basisValues = values.map((v) => v.middle ?? null);
  const upperValues = values.map((v) => v.upper ?? null);
  const lowerValues = values.map((v) => v.lower ?? null);
  const lineCandidates = [
    isPlotVisible(indicator, 'basis')
      ? buildLineSeries(
          'boll-mid',
          'Basis',
          basisValues,
          bars.length,
          getPlotColor(indicator, 'basis', indicator.color),
          getPlotLineWidth(indicator, 'basis', 1),
          getPlotLineStyle(indicator, 'basis'),
        )
      : null,
    isPlotVisible(indicator, 'upper')
      ? buildLineSeries(
          'boll-upper',
          'Upper',
          upperValues,
          bars.length,
          getPlotColor(indicator, 'upper', indicator.color),
          getPlotLineWidth(indicator, 'upper', 1),
          getPlotLineStyle(indicator, 'upper'),
        )
      : null,
    isPlotVisible(indicator, 'lower')
      ? buildLineSeries(
          'boll-lower',
          'Lower',
          lowerValues,
          bars.length,
          getPlotColor(indicator, 'lower', indicator.color),
          getPlotLineWidth(indicator, 'lower', 1),
          getPlotLineStyle(indicator, 'lower'),
        )
      : null,
  ];
  return {
    indicator,
    title,
    lines: lineCandidates.filter((line): line is RenderableLineSeries => Boolean(line)),
    band: {
      upper: padSeries(upperValues, bars.length),
      lower: padSeries(lowerValues, bars.length),
      color: getPlotColor(indicator, 'band', indicator.color),
      visible: isPlotVisible(indicator, 'band'),
    },
  };
};
