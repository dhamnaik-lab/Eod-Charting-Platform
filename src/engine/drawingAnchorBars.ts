// Which kind of bars a drawing's anchor times were taken from (IEOD-01, phase I7).
//
// A daily or longer bar carries a date without a time, and its timestamp is the
// start of that day on the PC's clock. An intraday bar carries a date with a
// time, and its timestamp is the moment the bar starts. A drawing remembers
// which of the two its anchors were stamped from, so an intraday bar that
// starts at the PC's midnight is not taken for a day of a daily chart.

import type { ChartDrawing, OHLCBar, RenkoDrawingAnchor } from './types';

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

const MS_PER_DAY = 86_400_000;

/** True when the bars are Renko bricks: each names the bar it was made from. */
export function isRenkoBarSeries(bars: readonly OHLCBar[]): boolean {
  return bars[0]?.renkoSourceTimestamp !== undefined;
}

/**
 * What a drawing remembers of a place after the newest brick: the newest finished brick, and how
 * many bricks after it. When the next bricks come has no fixed time, so on Renko the count is what
 * tells. A brick that still forms is another one with the next bar, so it is not remembered.
 * `timestamp` is the time the point has; `putOnBricks` when it got it on a Renko chart.
 */
export function renkoAnchorAhead(
  bricks: readonly OHLCBar[],
  index: number,
  timestamp: number | undefined,
  putOnBricks: boolean,
): RenkoDrawingAnchor {
  let known = bricks.length - 1;
  if (known > 0 && bricks[known].renkoComplete === false) known -= 1;
  return {
    ...renkoAnchorOfBar(bricks[known]),
    ahead: { bricks: index - known, timestamp: timestamp ?? bricks[known].timestamp, ...(putOnBricks ? { putOnBricks: true } : {}) },
  };
}

/** What a drawing remembers of the brick it is put on, to find that brick again. */
export function renkoAnchorOfBar(bar: OHLCBar): RenkoDrawingAnchor {
  return {
    sourceTimestamp: bar.renkoSourceTimestamp ?? bar.timestamp,
    sourceDate: bar.date,
    brickOrdinal: bar.renkoBrickOrdinal ?? 1,
    open: bar.open,
    close: bar.close,
    direction: bar.renkoDirection,
    complete: bar.renkoComplete !== false,
  };
}

/**
 * Whether a remembered brick still belongs to a point with this time. It does not when the
 * point was moved on another chart type since. The bricks of one bar carry the time of the
 * bar plus 0, 1, 2 and so on milliseconds; a brick that still forms carries a larger number.
 */
export function isRenkoAnchorOfTime(anchor: RenkoDrawingAnchor, timestamp: number | undefined): boolean {
  if (timestamp === undefined) return false;
  if (anchor.ahead) return anchor.ahead.timestamp === timestamp;
  const offset = timestamp - anchor.sourceTimestamp;
  return offset === 0
    || offset === anchor.brickOrdinal - 1
    || (anchor.complete === false && offset > 0 && offset < MS_PER_DAY);
}

/** The place a drawing remembers on the bricks, also after the newest one, or -1 when its brick is not found. */
export function findRenkoAnchorIndex(bars: readonly OHLCBar[], anchor: RenkoDrawingAnchor): number {
  const index = findBrickIndex(bars, anchor);
  return index >= 0 ? index + (anchor.ahead?.bricks ?? 0) : -1;
}

/**
 * The brick a drawing remembers, or -1. When the bar it was made from has fewer bricks now,
 * the nearest one of that bar; else the brick of the same date with the nearest price.
 */
function findBrickIndex(bars: readonly OHLCBar[], anchor: RenkoDrawingAnchor): number {
  const exactIndex = bars.findIndex((bar) =>
    (bar.renkoSourceTimestamp ?? bar.timestamp) === anchor.sourceTimestamp &&
    (bar.renkoBrickOrdinal ?? 1) === anchor.brickOrdinal
  );
  if (exactIndex >= 0) {
    return exactIndex;
  }

  const sameBrickIndex = bars.findIndex((bar) =>
    (bar.renkoSourceTimestamp ?? bar.timestamp) === anchor.sourceTimestamp &&
    Math.abs(bar.open - anchor.open) < 0.0001 &&
    Math.abs(bar.close - anchor.close) < 0.0001 &&
    (!anchor.direction || bar.renkoDirection === anchor.direction)
  );
  if (sameBrickIndex >= 0) {
    return sameBrickIndex;
  }

  let nearestSameSource = -1;
  let nearestOrdinalDistance = Number.POSITIVE_INFINITY;
  bars.forEach((bar, index) => {
    if ((bar.renkoSourceTimestamp ?? bar.timestamp) !== anchor.sourceTimestamp) {
      return;
    }
    const distance = Math.abs((bar.renkoBrickOrdinal ?? 1) - anchor.brickOrdinal);
    if (distance < nearestOrdinalDistance) {
      nearestOrdinalDistance = distance;
      nearestSameSource = index;
    }
  });
  if (nearestSameSource >= 0) {
    return nearestSameSource;
  }

  let nearestDateIndex = -1;
  let nearestPriceDistance = Number.POSITIVE_INFINITY;
  bars.forEach((bar, index) => {
    if (bar.date !== anchor.sourceDate) {
      return;
    }
    const distance = Math.abs(bar.close - anchor.close);
    if (distance < nearestPriceDistance) {
      nearestPriceDistance = distance;
      nearestDateIndex = index;
    }
  });
  return nearestDateIndex;
}
