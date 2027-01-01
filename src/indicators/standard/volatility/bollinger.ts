import { WMA } from 'technicalindicators';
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
import { fastBollinger, fastEma, type BollingerValues } from '../../fastFormulas';
import type { ChartIndicator } from '@/engine/types';

/**
 * The values of another study can be 0. The library's deviation stops at the first 0 in a window, and
 * a window whose average is 0 gets no band of its own, so these bands are worked out bar by bar.
 */
function bandsOfStudy(values: number[], period: number, stdDev: number): BollingerValues {
  const bands = values.slice(period - 1).map((_, index) => bollingerBandAt(values, index + period - 1, period, stdDev));
  return {
    middle: padSeries(bands.map((band) => band.middle), values.length),
    upper: padSeries(bands.map((band) => band.upper), values.length),
    lower: padSeries(bands.map((band) => band.lower), values.length),
  };
}

export const buildBOLL: IndicatorBuilder<Extract<ChartIndicator, { kind: 'BOLL' }>> = (
  bars,
  indicator,
  sources,
  sourceSeriesMap,
) => {
  const srcValues = getSourceValues(bars, indicator.source ?? 'close', indicator.sourceIndicatorId, sourceSeriesMap);
  const title = getCompactIndicatorDisplayLabel(indicator);
  const { period, stdDev } = indicator;
  const { middle: basisValues, upper: upperValues, lower: lowerValues } = indicator.sourceIndicatorId
    ? bandsOfStudy(srcValues, period, stdDev)
    : fastBollinger(srcValues, period, stdDev);
  // Another average moves the middle; the distance to the bands stays the deviation of the period.
  const maType = indicator.maType ?? 'SMA';
  if (maType !== 'SMA') {
    const averages = maType === 'EMA'
      ? fastEma(srcValues, period)
      : padSeries(WMA.calculate({ values: srcValues, period }), srcValues.length);
    averages.forEach((average, index) => {
      const middle = basisValues[index];
      const upper = upperValues[index];
      const lower = lowerValues[index];
      if (average === null || middle === null || upper === null || lower === null) return;
      basisValues[index] = average;
      upperValues[index] = average + (upper - middle);
      lowerValues[index] = average - (middle - lower);
    });
  }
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
