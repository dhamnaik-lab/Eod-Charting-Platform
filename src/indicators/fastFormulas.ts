import { ATR, BollingerBands, EMA, MACD, RSI, SMA } from 'technicalindicators';
import { padSeries } from './base';
import { activeRustFormulas } from './rust/rustIndicators';
import { NumberRow, type SeriesValues } from './seriesValues';

/**
 * The six formulas that are on most live charts, as plain loops over the bars.
 *
 * `technicalindicators` gives the same numbers, but sends each bar through generators and linked
 * lists, and a live chart calculates all its bars again with each new price. The loops do the same
 * sums in the same order, so the values are the same to the last digit;
 * `fastFormulas.test.ts` compares them with the library.
 *
 * Every function gives one value for each bar, and none where there is none yet: read them with
 * `valueAt`. What the library treats in a way of its own (a period that is no whole number, a value
 * that is no number) goes to the library.
 *
 * Trial: while the formulas in Rust are in use, they take the place of the loops. They do the same
 * sums; `rustIndicators.test.ts` compares them. See `rust/rustIndicators.ts`.
 */
export type AlignedValues = SeriesValues;

const isCount = (period: number): boolean => Number.isInteger(period) && period >= 1;

/** A list, or plain numbers as `getSourceRow` gives them. */
type Input = readonly number[] | Float64Array;

/** The library wants lists. */
const listed = (values: Input): number[] => (Array.isArray(values) ? values : Array.from(values));

function allFinite(values: Input): boolean {
  for (let i = 0; i < values.length; i += 1) {
    if (!Number.isFinite(values[i])) return false;
  }
  return true;
}

export function fastSma(values: Input, period: number): AlignedValues {
  if (!isCount(period) || !allFinite(values)) {
    return padSeries(SMA.calculate({ values: listed(values), period }), values.length);
  }
  const inRust = activeRustFormulas()?.sma(values, period);
  if (inRust) return inRust;
  const row = NumberRow.empty(values.length);
  const result = row.numbers;
  let sum = 0;
  for (let i = 0; i < values.length; i += 1) {
    if (i < period - 1) {
      sum += values[i];
      continue;
    }
    sum = sum - (i >= period ? values[i - period] : 0) + values[i];
    result[i] = sum / period;
  }
  return row;
}

/** One exponential average, fed bar by bar. It starts from the plain average of its first `period` values. */
class ExponentialAverage {
  private readonly period: number;
  private readonly weight: number;
  private seen = 0;
  private sum = 0;
  private average = 0;

  constructor(period: number) {
    this.period = period;
    this.weight = 2 / (period + 1);
  }

  next(value: number): number | undefined {
    if (this.seen < this.period) {
      this.seen += 1;
      this.sum += value;
      if (this.seen < this.period) return undefined;
      this.average = this.sum / this.period;
      // The library counts the value once more when this first average is 0.
      if (this.average !== 0) return this.average;
    }
    this.average = (value - this.average) * this.weight + this.average;
    return this.average;
  }
}

export function fastEma(values: Input, period: number): AlignedValues {
  if (!isCount(period) || !allFinite(values)) {
    return padSeries(EMA.calculate({ values: listed(values), period }), values.length);
  }
  const inRust = activeRustFormulas()?.ema(values, period);
  if (inRust) return inRust;
  const row = NumberRow.empty(values.length);
  const result = row.numbers;
  const average = new ExponentialAverage(period);
  for (let i = 0; i < values.length; i += 1) {
    const value = average.next(values[i]);
    if (value !== undefined) result[i] = value;
  }
  return row;
}

/** `parseFloat(value.toFixed(2))` without the text, for values from 0 to 100. */
function roundToHundredths(value: number): number {
  const hundredths = value * 100;
  const fraction = hundredths - Math.floor(hundredths);
  // Close to the middle only the exact decimals of `toFixed` can tell which way it goes.
  if (!(Math.abs(fraction - 0.5) > 1e-6)) return parseFloat(value.toFixed(2));
  return Math.round(hundredths) / 100;
}

export function fastRsi(values: Input, period: number): AlignedValues {
  if (!isCount(period) || !allFinite(values)) {
    return padSeries(RSI.calculate({ values: listed(values), period }), values.length);
  }
  const inRust = activeRustFormulas()?.rsi(values, period, roundToHundredths);
  if (inRust) return inRust;
  const row = NumberRow.empty(values.length);
  const result = row.numbers;
  let gains = 0;
  let losses = 0;
  let averageGain = 0;
  let averageLoss = 0;
  for (let i = 1; i < values.length; i += 1) {
    const change = values[i] - values[i - 1];
    const gain = change > 0 ? change : 0;
    const loss = change < 0 ? -change : 0;
    if (i <= period) {
      gains += gain;
      losses += loss;
      if (i < period) continue;
      averageGain = gains / period;
      averageLoss = losses / period;
    } else {
      averageGain = (averageGain * (period - 1) + gain) / period;
      averageLoss = (averageLoss * (period - 1) + loss) / period;
    }
    if (averageLoss === 0) result[i] = 100;
    else if (averageGain === 0) result[i] = 0;
    else result[i] = roundToHundredths(100 - 100 / (1 + averageGain / averageLoss));
  }
  return row;
}

/** As in the library: a signal of exactly 0 has no point of its own. */
const gapAtZero = (value: number): number => (value === 0 ? NaN : value);

export interface MacdValues {
  macd: AlignedValues;
  signal: AlignedValues;
  histogram: AlignedValues;
}

export function fastMacd(
  values: Input,
  fastPeriod: number,
  slowPeriod: number,
  signalPeriod: number,
): MacdValues {
  if (
    !isCount(fastPeriod) || !isCount(slowPeriod) || !isCount(signalPeriod)
    || fastPeriod > slowPeriod || !allFinite(values)
  ) {
    const rows = MACD.calculate({
      values: listed(values),
      fastPeriod,
      slowPeriod,
      signalPeriod,
      SimpleMAOscillator: false,
      SimpleMASignal: false,
    });
    return {
      macd: padSeries(rows.map((row) => row.MACD ?? null), values.length),
      signal: padSeries(rows.map((row) => row.signal ?? null), values.length),
      histogram: padSeries(rows.map((row) => row.histogram ?? null), values.length),
    };
  }
  const inRust = activeRustFormulas()?.macd(values, fastPeriod, slowPeriod, signalPeriod, gapAtZero);
  if (inRust) return { macd: inRust[0], signal: inRust[1], histogram: inRust[2] };
  const macdRow = NumberRow.empty(values.length);
  const signalRow = NumberRow.empty(values.length);
  const histogramRow = NumberRow.empty(values.length);
  const fastAverage = new ExponentialAverage(fastPeriod);
  const slowAverage = new ExponentialAverage(slowPeriod);
  const signalAverage = new ExponentialAverage(signalPeriod);
  let macd: number | undefined;
  let signal: number | undefined;
  for (let i = 0; i < values.length; i += 1) {
    const fast = fastAverage.next(values[i]);
    const slow = slowAverage.next(values[i]);
    if (i < slowPeriod - 1) continue;
    // As in the library: an average of exactly 0 keeps the values of the bar before.
    if (fast && slow) {
      macd = fast - slow;
      signal = signalAverage.next(macd);
    }
    if (macd === undefined) continue;
    macdRow.numbers[i] = macd;
    if (signal === undefined) continue;
    // As in the library: a signal of exactly 0 has no point of its own, but the histogram has one.
    if (signal !== 0) signalRow.numbers[i] = signal;
    histogramRow.numbers[i] = macd - signal;
  }
  return { macd: macdRow, signal: signalRow, histogram: histogramRow };
}

export function fastAtr(highs: Input, lows: Input, closes: Input, period: number): AlignedValues {
  if (
    !isCount(period) || highs.length !== lows.length || highs.length !== closes.length
    || !allFinite(highs) || !allFinite(lows) || !allFinite(closes)
  ) {
    return padSeries(ATR.calculate({ high: listed(highs), low: listed(lows), close: listed(closes), period }), closes.length);
  }
  const inRust = activeRustFormulas()?.atr(highs, lows, closes, period);
  if (inRust) return inRust;
  const row = NumberRow.empty(closes.length);
  const result = row.numbers;
  const weight = 1 / period;
  let sum = 0;
  let average = 0;
  for (let i = 1; i < closes.length; i += 1) {
    const before = closes[i - 1];
    const range = Math.max(highs[i] - lows[i], Math.abs(highs[i] - before), Math.abs(lows[i] - before));
    if (i <= period) {
      sum += range;
      if (i < period) continue;
      average = sum / period;
    } else {
      average = (range - average) * weight + average;
    }
    result[i] = average;
  }
  return row;
}

export interface BollingerValues {
  middle: AlignedValues;
  upper: AlignedValues;
  lower: AlignedValues;
}

export function fastBollinger(values: Input, period: number, stdDev: number): BollingerValues {
  // The library's deviation stops at a 0. Prices are never 0, so that case stays with the library.
  if (!isCount(period) || !allFinite(values) || values.includes(0)) return libraryBollinger(values, period, stdDev);
  const inRust = activeRustFormulas()?.bollinger(values, period, stdDev);
  // An average of exactly 0 goes to the library, as below.
  if (inRust && !inRust[0].numbers.includes(0)) return { middle: inRust[0], upper: inRust[1], lower: inRust[2] };
  const middleRow = NumberRow.empty(values.length);
  const upperRow = NumberRow.empty(values.length);
  const lowerRow = NumberRow.empty(values.length);
  let sum = 0;
  for (let i = 0; i < values.length; i += 1) {
    if (i < period - 1) {
      sum += values[i];
      continue;
    }
    sum = sum - (i >= period ? values[i - period] : 0) + values[i];
    const middle = sum / period;
    if (middle === 0) return libraryBollinger(values, period, stdDev);
    let squares = 0;
    for (let j = i - period + 1; j <= i; j += 1) {
      const distance = values[j] - middle;
      squares += distance * distance;
    }
    const width = Math.sqrt(squares / period) * stdDev;
    middleRow.numbers[i] = middle;
    upperRow.numbers[i] = middle + width;
    lowerRow.numbers[i] = middle - width;
  }
  return { middle: middleRow, upper: upperRow, lower: lowerRow };
}

function libraryBollinger(values: Input, period: number, stdDev: number): BollingerValues {
  const rows = BollingerBands.calculate({ values: listed(values), period, stdDev });
  return {
    middle: padSeries(rows.map((row) => row.middle ?? null), values.length),
    upper: padSeries(rows.map((row) => row.upper ?? null), values.length),
    lower: padSeries(rows.map((row) => row.lower ?? null), values.length),
  };
}
