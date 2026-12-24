export interface BollingerBand {
  middle: number;
  upper: number;
  lower: number;
}

/**
 * The average and the population deviation of the `period` values that end at `end`.
 *
 * `SD` and `BollingerBands` of `technicalindicators` stop at the first 0 in a window, so they
 * suit prices only. Use this for values that can be 0.
 */
export function averageAndDeviationAt(values: readonly number[], end: number, period: number): { average: number; deviation: number } {
  const start = end - period + 1;
  let sum = 0;
  for (let i = start; i <= end; i++) sum += values[i];
  const average = sum / period;
  let squares = 0;
  for (let i = start; i <= end; i++) squares += (values[i] - average) ** 2;
  return { average, deviation: Math.sqrt(squares / period) };
}

/** The Bollinger Band of one bar: the average, plus and minus `mult` deviations. */
export function bollingerBandAt(values: readonly number[], end: number, period: number, mult: number): BollingerBand {
  const { average, deviation } = averageAndDeviationAt(values, end, period);
  return { middle: average, upper: average + mult * deviation, lower: average - mult * deviation };
}
