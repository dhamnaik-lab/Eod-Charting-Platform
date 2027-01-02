import { ATR, BollingerBands, EMA, MACD, RSI, SMA } from 'technicalindicators';
import { describe, expect, it } from 'vitest';
import { padSeries } from '@/indicators/base';
import {
  fastAtr,
  fastBollinger,
  fastEma,
  fastMacd,
  fastRsi,
  fastSma,
  type AlignedValues,
} from '@/indicators/fastFormulas';
import { listOf, type SeriesValues } from '@/indicators/seriesValues';

/**
 * The plain loops must give the values of `technicalindicators`, which every chart had before, to the
 * last digit. A saved alert, a signal or a backtest may sit exactly on one of them.
 */

interface Prices {
  highs: number[];
  lows: number[];
  closes: number[];
}

/** A repeatable walk. `step` is the price step; `stillness` is the share of bars without a move. */
function walk(count: number, seed: number, start: number, step: number, stillness = 0): Prices {
  let state = seed;
  const random = () => {
    state = (state * 1_664_525 + 1_013_904_223) >>> 0;
    return state / 4_294_967_296;
  };
  const snap = (value: number) => (step > 0 ? Number((Math.round(value / step) * step).toFixed(4)) : value);
  const prices: Prices = { highs: [], lows: [], closes: [] };
  let price = start;
  for (let i = 0; i < count; i += 1) {
    const open = price;
    const still = random() < stillness;
    const close = still ? open : Math.max(step || 0.01, snap(open * (1 + (random() - 0.5) * 0.004)));
    prices.highs.push(still ? open : snap(Math.max(open, close) * (1 + random() * 0.001)));
    prices.lows.push(still ? open : snap(Math.min(open, close) * (1 - random() * 0.001)));
    prices.closes.push(close);
    price = close;
  }
  return prices;
}

const flat = (count: number, price: number): Prices => ({
  highs: Array<number>(count).fill(price),
  lows: Array<number>(count).fill(price),
  closes: Array<number>(count).fill(price),
});

/** Values around 0, as another study gives them, with exact zeros among them. */
function aroundZero(count: number): Prices {
  const closes = walk(count, 77, 100, 0.05).closes.map((value, i) => (i % 17 === 0 ? 0 : Number((value - 100).toFixed(2))));
  return { highs: closes.map((value) => value + 0.5), lows: closes.map((value) => value - 0.5), closes };
}

/** The averages of the first bars are exactly 0, which the library counts in a way of its own. */
function startsAtZero(count: number): Prices {
  const closes = Array.from({ length: count }, (_, i) => (i < 60 ? 0 : Math.sin(i / 9) * 4));
  return { highs: closes.map((value) => value + 0.5), lows: closes.map((value) => value - 0.5), closes };
}

const SERIES: Array<[string, Prices]> = [
  ['an index, steps of 0.05', walk(3_000, 11, 24_000, 0.05)],
  ['a share of a few rupees', walk(1_500, 23, 3.4, 0.05)],
  ['quiet seconds, most bars without a move', walk(3_000, 5, 812.35, 0.05, 0.8)],
  ['prices with many decimals', walk(1_500, 31, 1.08237, 0)],
  ['a price that never moves', flat(400, 101.5)],
  ['flat first, then moving', (() => {
    const first = flat(200, 500);
    const then = walk(600, 8, 500, 0.05);
    return {
      highs: [...first.highs, ...then.highs],
      lows: [...first.lows, ...then.lows],
      closes: [...first.closes, ...then.closes],
    };
  })()],
  ['only rising', (() => {
    const closes = Array.from({ length: 300 }, (_, i) => 100 + i * 0.05);
    return { highs: closes, lows: closes, closes };
  })()],
  ['only falling', (() => {
    const closes = Array.from({ length: 300 }, (_, i) => 100 - i * 0.05);
    return { highs: closes, lows: closes, closes };
  })()],
  ['values around 0', aroundZero(900)],
  ['zeros first', startsAtZero(400)],
  ['a missing price', (() => {
    const prices = walk(300, 3, 50, 0.05);
    prices.closes[140] = Number.NaN;
    return prices;
  })()],
  ['no bars', { highs: [], lows: [], closes: [] }],
  ['one bar', walk(1, 4, 100, 0.05)],
  ['nineteen bars', walk(19, 4, 100, 0.05)],
  ['twenty bars', walk(20, 4, 100, 0.05)],
];

const PERIODS = [1, 2, 3, 9, 14, 20, 50, 200, 2.5];

const aligned = (values: Array<number | null | undefined>, bars: number): AlignedValues =>
  padSeries(values.map((value) => value ?? null), bars);

/** The rows of one result as lists. */
const lists = (rows: object) =>
  Object.fromEntries(Object.entries(rows).map(([name, values]) => [name, listOf(values as SeriesValues)]));

describe.each(SERIES)('the plain formulas give the values of the library: %s', (_name, { highs, lows, closes }) => {
  const bars = closes.length;

  it.each(PERIODS)('SMA, EMA, RSI and ATR of %s', (period) => {
    expect(listOf(fastSma(closes, period))).toEqual(aligned(SMA.calculate({ values: closes, period }), bars));
    expect(listOf(fastEma(closes, period))).toEqual(aligned(EMA.calculate({ values: closes, period }), bars));
    expect(listOf(fastRsi(closes, period))).toEqual(aligned(RSI.calculate({ values: closes, period }), bars));
    expect(listOf(fastAtr(highs, lows, closes, period))).toEqual(
      aligned(ATR.calculate({ high: highs, low: lows, close: closes, period }), bars),
    );
  });

  it.each([[20, 2], [5, 2.5], [1, 2], [50, 1]])('Bollinger Bands of %s and %s deviations', (period, stdDev) => {
    const rows = BollingerBands.calculate({ values: closes, period, stdDev });
    expect(lists(fastBollinger(closes, period, stdDev))).toEqual({
      middle: aligned(rows.map((row) => row.middle), bars),
      upper: aligned(rows.map((row) => row.upper), bars),
      lower: aligned(rows.map((row) => row.lower), bars),
    });
  });

  it.each([[12, 26, 9], [3, 10, 16], [1, 2, 1], [9, 9, 5], [26, 12, 9]])('MACD of %s, %s and %s', (fast, slow, signal) => {
    const rows = MACD.calculate({
      values: closes,
      fastPeriod: fast,
      slowPeriod: slow,
      signalPeriod: signal,
      SimpleMAOscillator: false,
      SimpleMASignal: false,
    });
    expect(lists(fastMacd(closes, fast, slow, signal))).toEqual({
      macd: aligned(rows.map((row) => row.MACD), bars),
      signal: aligned(rows.map((row) => row.signal), bars),
      histogram: aligned(rows.map((row) => row.histogram), bars),
    });
  });
});
