// Which kind of bars a drawing's anchor times were taken from (IEOD-01, phase I7).
//
// A daily or longer bar carries a date without a time, and its timestamp is the
// start of that day on the PC's clock. An intraday bar carries a date with a
// time, and its timestamp is the moment the bar starts. A drawing remembers
// which of the two its anchors were stamped from, so an intraday bar that
// starts at the PC's midnight is not taken for a day of a daily chart.

import type { ChartDrawing, OHLCBar } from './types';

/** True when the bars are intraday bars: their date carries a time of day. */
export function isIntradayBarSeries(bars: readonly OHLCBar[]): boolean {
  const first = bars[0];
  return first !== undefined && typeof first.date === 'string' && first.date.length > 10;
}

/**
 * The drawing, marked as stamped from these bars. It is called when every
 * anchor time of the drawing was just taken from `bars`, so the drawing is on
 * loaded bars and `offLoadedBars` is dropped. A drawing that needs no change
 * is returned as it is.
 */
export function markDrawingAnchorBars<T extends ChartDrawing>(drawing: T, bars: readonly OHLCBar[]): T {
  if (!bars.length) return drawing;
  const intraday = isIntradayBarSeries(bars);
  if ((drawing.intradayAnchors === true) === intraday && drawing.offLoadedBars === undefined) return drawing;
  const { intradayAnchors: _mark, offLoadedBars: _off, ...rest } = drawing;
  return (intraday ? { ...rest, intradayAnchors: true } : rest) as T;
}

/**
 * The two marks for a drawing whose anchor times are being set from `bars` by
 * hand, to spread into the drawing: stamped from intraday bars or not, and on
 * loaded bars.
 */
export function anchorBarsMark(bars: readonly OHLCBar[]): { intradayAnchors: true | undefined; offLoadedBars: undefined } {
  return { intradayAnchors: isIntradayBarSeries(bars) ? true : undefined, offLoadedBars: undefined };
}
