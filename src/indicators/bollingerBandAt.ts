export interface BollingerBand {
  middle: number;
  upper: number;
  lower: number;
}

/** The Bollinger Band of one bar: the average of the `period` values that end there, plus and minus `mult` population deviations. */
export function bollingerBandAt(values: readonly number[], end: number, period: number, mult: number): BollingerBand {
  const start = end - period + 1;
  let sum = 0;
  for (let i = start; i <= end; i++) sum += values[i];
  const middle = sum / period;
  let squares = 0;
  for (let i = start; i <= end; i++) squares += (values[i] - middle) ** 2;
  const spread = mult * Math.sqrt(squares / period);
  return { middle, upper: middle + spread, lower: middle - spread };
}
