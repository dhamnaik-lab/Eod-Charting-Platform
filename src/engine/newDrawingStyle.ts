import { isFibonacciToolKind } from './DrawingFibonacciContracts';
import { createDefaultFibonacciSettings } from './DrawingFibonacciDefaults';
import type { ChartDrawing } from './types';

const LINE_WIDTHS: Partial<Record<ChartDrawing['kind'], number>> = {
  trendline: 1.6, ray: 1.6, arrow: 1.6,
  extendedLine: 1.5, infoLine: 1.5, trendAngle: 1.5, regressionTrend: 1.5, gannBox: 1.5, circle: 1.5, ellipse: 1.5, forecast: 1.5,
  priceRange: 1.2, dateRange: 1.2, measure: 1.2, fib: 1.2, fibExtension: 1.2, fibFan: 1.2, fibTimeZone: 1.2, fibCircles: 1.2, fibSpiral: 1.2, fibArcs: 1.2,
};

const EXTENDED_RIGHT: readonly ChartDrawing['kind'][] = [
  'fib', 'trendFibExtension', 'pitchfan', 'andrewsPitchfork', 'schiffPitchfork', 'modifiedSchiffPitchfork', 'insidePitchfork',
];

/** The style that TickAnvil gives a new drawing: a plain solid line. The user's own default comes over it. */
export function newDrawingStyle(kind: ChartDrawing['kind']): Partial<ChartDrawing> {
  const color = '#3b82f6';
  if (kind === 'text') return { color, fontSize: 13, fontFamily: 'sans', textAlign: 'left', locked: false } as Partial<ChartDrawing>;
  return {
    color,
    lineWidth: LINE_WIDTHS[kind] ?? 1.4,
    lineStyle: 'solid',
    locked: false,
    ...(EXTENDED_RIGHT.includes(kind) ? { extendLeft: false, extendRight: true } : {}),
    ...(isFibonacciToolKind(kind) ? { toolSettings: { fibonacci: createDefaultFibonacciSettings(kind) } } : {}),
  };
}
