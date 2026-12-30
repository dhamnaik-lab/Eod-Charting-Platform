import type { OHLCBar } from './types';

/** The most bars drawn as one. */
export const MAX_CONFLATION_FACTOR = 1024;

/**
 * How many bars are drawn as one. 1 while a bar is one pixel wide or more: nothing is merged that
 * the screen can show apart. Below that, the smallest power of two that makes a merged bar one
 * pixel wide or more.
 */
export function pickConflationFactor(barWidthPx: number): number {
  if (!(barWidthPx > 0) || barWidthPx >= 1) return 1;
  let factor = 2;
  while (factor < MAX_CONFLATION_FACTOR && barWidthPx * factor < 1) factor *= 2;
  return factor;
}

/**
 * Merges each run of `factor` bars into one, counted from the first bar, so the merged bar `i`
 * stands for the bars `i * factor` to `i * factor + factor - 1`. For drawing only: indicators,
 * signals and readouts use the bars themselves.
 */
export function conflateBars(bars: OHLCBar[], factor: number): OHLCBar[] {
  if (factor <= 1) return bars;
  const merged: OHLCBar[] = [];
  for (let from = 0; from < bars.length; from += factor) {
    const to = Math.min(from + factor, bars.length);
    const first = bars[from];
    let high = first.high;
    let low = first.low;
    let volume = first.volume;
    for (let index = from + 1; index < to; index += 1) {
      const bar = bars[index];
      if (bar.high > high) high = bar.high;
      if (bar.low < low) low = bar.low;
      volume += bar.volume;
    }
    merged.push({
      date: first.date,
      timestamp: first.timestamp,
      open: first.open,
      high,
      low,
      close: bars[to - 1].close,
      volume,
      prevClose: first.prevClose,
    });
  }
  return merged;
}
