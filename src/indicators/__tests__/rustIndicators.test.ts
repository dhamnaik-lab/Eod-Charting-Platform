import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ChartIndicator, OHLCBar, OverlayIndicator } from '@/engine/types';
import { getUiPreferences, resetUiPreferencesForTests } from '@/features/app/uiPreferences';
import { toggleRustIndicators } from '@/features/charts/rustIndicatorSwitch';
import { createIndicatorFromKind } from '@/indicators/catalog';
import { fastAtr, fastBollinger, fastEma, fastMacd, fastRsi, fastSma } from '@/indicators/fastFormulas';
import { buildRenderableIndicators } from '@/indicators/registry';
import {
  activateRustFormulas,
  activeRustFormulas,
  createRustFormulas,
  type RustFormulas,
} from '@/indicators/rust/rustIndicators';

/**
 * Trial: the formulas in Rust must give the values of the loops in TypeScript, to the last digit.
 * `INDICATORS_WASM` names another file to test, such as one that was just built from the source.
 */
const FILE = process.env.INDICATORS_WASM ?? resolve(__dirname, '../rust/eod_indicators.wasm');

let rust: RustFormulas;
beforeAll(async () => {
  rust = await createRustFormulas(readFileSync(FILE));
});
afterEach(() => {
  activateRustFormulas(null);
  resetUiPreferencesForTests();
  vi.unstubAllGlobals();
});

/** A repeatable walk in steps of 0.05. `stillness` is the share of bars without a move. */
function makeBars(count: number, start: number, stillness = 0, seed = 7): OHLCBar[] {
  let state = seed;
  const random = () => {
    state = (state * 1_664_525 + 1_013_904_223) >>> 0;
    return state / 4_294_967_296;
  };
  const snap = (value: number) => Number(Math.max(0.05, Math.round(value * 20) / 20).toFixed(2));
  let price = start;
  return Array.from({ length: count }, (_, index) => {
    const open = price;
    const still = random() < stillness;
    const close = still ? open : snap(open * (1 + (random() - 0.5) * 0.004));
    price = close;
    const timestamp = Date.UTC(2026, 11, 31, 3, 45) + index * 1_000;
    return {
      date: new Date(timestamp).toISOString().slice(0, 19),
      timestamp,
      open,
      high: still ? open : snap(Math.max(open, close) * (1 + random() * 0.001)),
      low: still ? open : snap(Math.min(open, close) * (1 - random() * 0.001)),
      close,
      volume: 1_000,
    };
  });
}

const SERIES: Array<[string, OHLCBar[]]> = [
  ['an index', makeBars(3_000, 24_000)],
  ['a share of a few rupees', makeBars(1_500, 3.4, 0, 23)],
  ['quiet seconds', makeBars(3_000, 812.35, 0.8, 5)],
  ['a price that never moves', makeBars(400, 101.5, 1)],
  ['flat first, then moving', [...makeBars(200, 500, 1), ...makeBars(600, 500, 0, 9)]],
  ['nineteen bars', makeBars(19, 100)],
  ['twenty bars', makeBars(20, 100)],
  ['one bar', makeBars(1, 100)],
  ['no bars', []],
];

/** The same call with the loops and with Rust. */
function bothWays<T>(calculate: () => T): { loops: T; inRust: T } {
  activateRustFormulas(null);
  const loops = calculate();
  activateRustFormulas(rust);
  return { loops, inRust: calculate() };
}

describe.each(SERIES)('the formulas in Rust give the values of the loops: %s', (_name, bars) => {
  const closes = bars.map((bar) => bar.close);
  const highs = bars.map((bar) => bar.high);
  const lows = bars.map((bar) => bar.low);

  it.each([1, 2, 3, 14, 20, 50, 200, 2.5])('SMA, EMA, RSI and ATR of %s', (period) => {
    const { loops, inRust } = bothWays(() => [
      fastSma(closes, period),
      fastEma(closes, period),
      fastRsi(closes, period),
      fastAtr(highs, lows, closes, period),
    ]);
    expect(inRust).toEqual(loops);
  });

  it.each([[20, 2], [5, 2.5], [1, 2], [50, 1]])('Bollinger Bands of %s and %s deviations', (period, deviations) => {
    const { loops, inRust } = bothWays(() => fastBollinger(closes, period, deviations));
    expect(inRust).toEqual(loops);
  });

  it.each([[12, 26, 9], [3, 10, 16], [1, 2, 1], [9, 9, 5], [26, 12, 9]])('MACD of %s, %s and %s', (fast, slow, signal) => {
    const { loops, inRust } = bothWays(() => fastMacd(closes, fast, slow, signal));
    expect(inRust).toEqual(loops);
  });
});

it('gives the values of the loops for the values of another study, with zeros and signs among them', () => {
  const values = makeBars(900, 100).map((bar, index) => (index < 60 || index % 17 === 0 ? 0 : Number((bar.close - 100).toFixed(2))));
  const { loops, inRust } = bothWays(() => [
    fastSma(values, 5),
    fastEma(values, 9),
    fastRsi(values, 14),
    Object.values(fastMacd(values, 12, 26, 9)),
    Object.values(fastBollinger(values, 20, 2)),
  ]);
  expect(inRust).toEqual(loops);
});

it('gives the same indicators on a chart, and keeps the results of the two apart', () => {
  const bars = makeBars(500, 24_000);
  const indicator = (kind: ChartIndicator['kind'], id: string, more: object = {}) =>
    ({ ...createIndicatorFromKind(kind), id, ...more }) as OverlayIndicator;
  const indicators = [
    indicator('SMA', 's'),
    indicator('EMA', 'e', { source: 'hlc3' }),
    indicator('RSI', 'r'),
    indicator('MACD', 'm'),
    indicator('ATR', 'a'),
    indicator('BOLL', 'b', { maType: 'EMA' }),
    indicator('SMA', 'of-rsi', { sourceIndicatorId: 'r' }),
  ];
  const macd = vi.spyOn(rust, 'macd');
  const { loops, inRust } = bothWays(() => buildRenderableIndicators(bars, indicators));
  expect(inRust).toEqual(loops);
  expect(inRust.diagnostics).toBeUndefined();
  // The bars are the same, but the results of the loops are not taken for those of Rust.
  expect(macd).toHaveBeenCalledTimes(1);
  buildRenderableIndicators(bars, indicators);
  expect(macd).toHaveBeenCalledTimes(1);
  macd.mockRestore();
});

describe('the door to Rust', () => {
  it('answers null for rows of other lengths, no bars and a period that is too large', () => {
    expect(rust.atr([1, 2], [1, 2], [1], 1)).toBeNull();
    expect(rust.sma([], 3)).toBeNull();
    expect(rust.sma([1, 2, 3], 2 ** 32 + 1)).toBeNull();
  });

  it('works on after a much longer history made its memory grow', () => {
    const short = rust.sma([1, 2, 3], 2);
    const long = Array.from({ length: 400_000 }, (_, index) => index % 100);
    expect(rust.bollinger(long, 20, 2)?.[0]).toHaveLength(long.length);
    expect(rust.sma([1, 2, 3], 2)).toEqual(short);
  });

  it('refuses a file of another kind', async () => {
    // The smallest WebAssembly file: a head and nothing in it.
    await expect(createRustFormulas(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]))).rejects.toThrow('version 0');
  });
});

describe('the switch in the Command Palette', () => {
  const answer = (ok: boolean) =>
    vi.fn(async () => ({ ok, status: ok ? 200 : 404, arrayBuffer: async () => new Uint8Array(readFileSync(FILE)).buffer }));

  it('is off at first, stays off when the file cannot be loaded, and can be tried again', async () => {
    const notify = vi.fn();
    expect(getUiPreferences().rustIndicators).toBe(false);
    vi.stubGlobal('fetch', answer(false));
    await toggleRustIndicators(notify);
    expect(notify).toHaveBeenLastCalledWith(expect.stringContaining('go on with TypeScript'), 'warning', expect.any(String));
    expect(getUiPreferences().rustIndicators).toBe(false);
    expect(activeRustFormulas()).toBeNull();

    vi.stubGlobal('fetch', answer(true));
    await toggleRustIndicators(notify);
    expect(notify).toHaveBeenLastCalledWith(expect.stringContaining('in Rust'), 'info', expect.any(String));
    expect(getUiPreferences().rustIndicators).toBe(true);
    expect(activeRustFormulas()).not.toBeNull();

    await toggleRustIndicators(notify);
    expect(notify).toHaveBeenLastCalledWith(expect.stringContaining('in TypeScript'), 'info', expect.any(String));
    expect(activeRustFormulas()).toBeNull();
  });
});
