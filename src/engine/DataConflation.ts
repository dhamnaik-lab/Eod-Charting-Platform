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

function startsDay(bars: OHLCBar[], index: number): boolean {
  const day = bars[index].dayKey;
  return day !== undefined && bars[index - 1].dayKey !== undefined && day !== bars[index - 1].dayKey;
}

/**
 * Where each merged bar begins: every `factor` bars, but moved to the first bar of a day that
 * begins inside a run, so the gap between two intraday days stays open. The merged bar `i` keeps
 * its place and stands less than one run away from its bars. Where a run holds several whole days
 * the days cannot be told apart on the screen, and they are merged.
 */
function runStarts(bars: OHLCBar[], factor: number): number[] {
  const count = Math.ceil(bars.length / factor);
  const starts = Array.from({ length: count }, (_, run) => run * factor);
  for (let run = 0; run < count; run += 1) {
    const from = run * factor;
    if (run > 0 && startsDay(bars, from)) {
      // The run before may have reached for this place: the day begins here.
      starts[run] = from;
      continue;
    }
    const to = Math.min(from + factor, bars.length);
    for (let index = from + 1; index < to; index += 1) {
      if (!startsDay(bars, index)) continue;
      // Nothing stands before the first run, so there the next one begins early.
      if (run > 0) starts[run] = index;
      else if (count > 1) starts[1] = index;
      break;
    }
  }
  return starts;
}

/**
 * Merges each run of about `factor` bars into one, counted from the first bar, so the merged bar
 * `i` is drawn where the bars from `i * factor` on are. For drawing only: indicators, signals and
 * readouts use the bars themselves.
 */
export function conflateBars(bars: OHLCBar[], factor: number): OHLCBar[] {
  if (factor <= 1) return bars;
  const merged: OHLCBar[] = [];
  const starts = runStarts(bars, factor);
  for (let run = 0; run < starts.length; run += 1) {
    const from = starts[run];
    const to = starts[run + 1] ?? bars.length;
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
