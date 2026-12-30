import type { OHLCBar } from '@/engine/types';

/** What a chart shows: which chart it is, its bars, and where its view begins. */
export interface ShownChart {
  /** Symbol, time frame and chart type. */
  key: string;
  bars: readonly OHLCBar[];
  startIndex: number;
}

/**
 * The bar under a pointer that has not moved, after the bars of the chart have changed. A live price changes them
 * several times a second, and the title line must not go back to the newest bar each time. When the view goes along
 * with new bars, another bar comes under the pointer. Null when there is none, or when it is another chart.
 */
export function hoveredBarAfterNewBars(
  barIndex: number | null, before: ShownChart, now: ShownChart,
): number | null {
  if (barIndex === null || before.key !== now.key) return null;
  if (before.bars === now.bars) return barIndex;
  const next = barIndex + Math.round(now.startIndex - before.startIndex);
  return next >= 0 && next < now.bars.length ? next : null;
}
