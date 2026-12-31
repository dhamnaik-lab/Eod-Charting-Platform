import type { OHLCBar } from './types';

/** How many of the newest bars tell the decimals of an instrument. */
const BARS_TO_READ = 50;

/**
 * The decimals that the prices of these bars have: two for a share or an index, four for a currency pair.
 * No database holds the tick size of an instrument, so its own prices tell. Prices that were adjusted
 * for a split, or that a brick size gives, can have any number of decimals and do not count.
 */
export function priceDecimalsOf(bars: readonly OHLCBar[]): number {
  const newest = bars.slice(-BARS_TO_READ).flatMap(({ open, high, low, close }) => [open, high, low, close]).filter(Number.isFinite);
  const isWhole = (value: number) => Math.abs(value - Math.round(value)) < 1e-4;
  const decimals = [2, 3, 4].find((count) => newest.every((price) => isWhole(price * 10 ** count)));
  return decimals ?? (Math.abs(newest[newest.length - 1] ?? 1) < 1 ? 4 : 2);
}
