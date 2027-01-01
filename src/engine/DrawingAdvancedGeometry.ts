import type { OHLCBar } from './types';

export interface RegressionChannelResult {
  startIndex: number;
  endIndex: number;
  centerStart: number;
  centerEnd: number;
  upperStart: number;
  upperEnd: number;
  lowerStart: number;
  lowerEnd: number;
  slopePerBar: number;
  intercept: number;
  residualStdDev: number;
  sampleCount: number;
}

export const FIB_TIME_RATIOS = [0, 1, 2, 3, 5, 8, 13, 21, 34, 55, 89] as const;
export const FIB_RADIAL_LEVELS = [0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.618, 2.618, 3.618, 4.236, 4.618] as const;
export const FIB_ARC_LEVELS = [0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.618, 2.618, 3.618, 4.236, 4.618] as const;
export const GANN_BOX_LEVELS = [0, 0.25, 1 / 3, 0.5, 2 / 3, 0.75, 1] as const;

/**
 * Calculates a close-price least-squares regression channel over the inclusive
 * bar range. The channel width is based on population RMS residuals so it is
 * deterministic and stable for the same displayed bar series.
 */
export function calculateRegressionChannel(
  bars: readonly OHLCBar[],
  startIndex: number,
  endIndex: number,
  standardDeviations = 2,
): RegressionChannelResult | null {
  const name = `${Math.round(startIndex)} ${Math.round(endIndex)} ${standardDeviations}`;
  let known = regressionsOfBars.get(bars);
  if (!known || known.size >= 200) regressionsOfBars.set(bars, known = new Map());
  const found = known.get(name);
  if (found !== undefined) return found;
  const channel = computeRegressionChannel(bars, startIndex, endIndex, standardDeviations);
  known.set(name, channel);
  return channel;
}

/** One list of bars never changes: new prices come as a new list. So a channel on it is worked out once. */
const regressionsOfBars = new WeakMap<readonly OHLCBar[], Map<string, RegressionChannelResult | null>>();

function computeRegressionChannel(
  bars: readonly OHLCBar[],
  startIndex: number,
  endIndex: number,
  standardDeviations: number,
): RegressionChannelResult | null {
  if (!bars.length) return null;

  const left = Math.max(0, Math.min(bars.length - 1, Math.min(Math.round(startIndex), Math.round(endIndex))));
  const right = Math.max(0, Math.min(bars.length - 1, Math.max(Math.round(startIndex), Math.round(endIndex))));
  const samples: Array<{ x: number; y: number }> = [];
  for (let index = left; index <= right; index += 1) {
    const value = bars[index]?.close;
    if (Number.isFinite(value)) samples.push({ x: index, y: value });
  }
  if (samples.length < 2) return null;

  const meanX = samples.reduce((sum, sample) => sum + sample.x, 0) / samples.length;
  const meanY = samples.reduce((sum, sample) => sum + sample.y, 0) / samples.length;
  let numerator = 0;
  let denominator = 0;
  samples.forEach((sample) => {
    const dx = sample.x - meanX;
    numerator += dx * (sample.y - meanY);
    denominator += dx * dx;
  });
  const slopePerBar = Math.abs(denominator) < 1e-12 ? 0 : numerator / denominator;
  const intercept = meanY - slopePerBar * meanX;
  const residualVariance = samples.reduce((sum, sample) => {
    const fitted = intercept + slopePerBar * sample.x;
    const residual = sample.y - fitted;
    return sum + residual * residual;
  }, 0) / samples.length;
  const residualStdDev = Math.sqrt(Math.max(0, residualVariance));
  const width = residualStdDev * Math.max(0, standardDeviations);

  const centerStart = intercept + slopePerBar * left;
  const centerEnd = intercept + slopePerBar * right;
  return {
    startIndex: left,
    endIndex: right,
    centerStart,
    centerEnd,
    upperStart: centerStart + width,
    upperEnd: centerEnd + width,
    lowerStart: centerStart - width,
    lowerEnd: centerEnd - width,
    slopePerBar,
    intercept,
    residualStdDev,
    sampleCount: samples.length,
  };
}

export function buildFibTimeZoneIndexes(
  startIndex: number,
  endIndex: number,
  ratios: readonly number[] = FIB_TIME_RATIOS,
): number[] {
  const roundedStart = Math.round(startIndex);
  const delta = Math.round(endIndex) - roundedStart;
  const signedBase = delta === 0 ? 1 : delta;
  return ratios.map((ratio) => roundedStart + signedBase * ratio);
}

export function distanceToEllipseBoundary(
  point: { x: number; y: number },
  center: { x: number; y: number },
  radiusX: number,
  radiusY: number,
): number {
  const rx = Math.max(Math.abs(radiusX), 1e-6);
  const ry = Math.max(Math.abs(radiusY), 1e-6);
  const x = Math.abs(point.x - center.x);
  const y = Math.abs(point.y - center.y);
  // The nearest point of the outline is (rx * cos, ry * sin). Each round takes the outline near it as a
  // part of a circle, and takes the nearest point of that circle.
  let cos = Math.SQRT1_2;
  let sin = Math.SQRT1_2;
  for (let round = 0; round < 4; round += 1) {
    const middleX = ((rx * rx - ry * ry) * cos ** 3) / rx;
    const middleY = ((ry * ry - rx * rx) * sin ** 3) / ry;
    const size = Math.hypot(rx * cos - middleX, ry * sin - middleY);
    const away = Math.hypot(x - middleX, y - middleY) || 1e-9;
    cos = Math.min(1, Math.max(0, (((x - middleX) * size) / away + middleX) / rx));
    sin = Math.min(1, Math.max(0, (((y - middleY) * size) / away + middleY) / ry));
    const length = Math.hypot(cos, sin) || 1;
    cos /= length;
    sin /= length;
  }
  return Math.hypot(x - rx * cos, y - ry * sin);
}
