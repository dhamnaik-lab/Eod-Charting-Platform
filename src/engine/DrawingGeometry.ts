import { dateLikeBars } from './barTimes';
import { isRenkoBarSeries } from './drawingAnchorBars';
import type { OHLCBar } from './types';
import { roundToScreen } from './priceDecimals';

export interface DrawingPoint {
  x: number;
  y: number;
}

export interface DrawingSegment {
  start: DrawingPoint;
  end: DrawingPoint;
}

export interface DrawingRangeMetrics {
  startPrice: number;
  endPrice: number;
  priceChange: number;
  percentChange: number | null;
  barSpan: number;
  calendarDays: number | null;
  startDate: string | null;
  endDate: string | null;
}

const EPSILON = 1e-9;
const DAY_MS = 86_400_000;

/**
 * Clips the infinite line through two screen-space points to a rectangular pane.
 * Returns the two farthest valid boundary intersections, or null for a degenerate line.
 */
export function extendInfiniteLineToRect(
  start: DrawingPoint,
  end: DrawingPoint,
  width: number,
  height: number,
): DrawingSegment | null {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  if (Math.abs(dx) < EPSILON && Math.abs(dy) < EPSILON) {
    return null;
  }

  const candidates: DrawingPoint[] = [];
  const addCandidate = (x: number, y: number) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (x < -EPSILON || x > width + EPSILON || y < -EPSILON || y > height + EPSILON) return;
    const clamped = {
      x: Math.min(Math.max(x, 0), width),
      y: Math.min(Math.max(y, 0), height),
    };
    if (!candidates.some((point) => Math.hypot(point.x - clamped.x, point.y - clamped.y) < 0.01)) {
      candidates.push(clamped);
    }
  };

  if (Math.abs(dx) >= EPSILON) {
    let t = (0 - start.x) / dx;
    addCandidate(0, start.y + t * dy);
    t = (width - start.x) / dx;
    addCandidate(width, start.y + t * dy);
  }

  if (Math.abs(dy) >= EPSILON) {
    let t = (0 - start.y) / dy;
    addCandidate(start.x + t * dx, 0);
    t = (height - start.y) / dy;
    addCandidate(start.x + t * dx, height);
  }

  if (candidates.length < 2) {
    return null;
  }

  let bestStart = candidates[0];
  let bestEnd = candidates[1];
  let bestDistance = -1;
  for (let left = 0; left < candidates.length; left += 1) {
    for (let right = left + 1; right < candidates.length; right += 1) {
      const distance = Math.hypot(
        candidates[right].x - candidates[left].x,
        candidates[right].y - candidates[left].y,
      );
      if (distance > bestDistance) {
        bestDistance = distance;
        bestStart = candidates[left];
        bestEnd = candidates[right];
      }
    }
  }

  return { start: bestStart, end: bestEnd };
}

export function isHorizontalRayHit(
  point: DrawingPoint,
  anchor: DrawingPoint,
  tolerance: number,
  direction: 'right' | 'left' = 'right',
): boolean {
  if (Math.abs(point.y - anchor.y) > tolerance) {
    return false;
  }
  return direction === 'right' ? point.x >= anchor.x - tolerance : point.x <= anchor.x + tolerance;
}

export function calculatePercentChange(startPrice: number, endPrice: number): number | null {
  if (!Number.isFinite(startPrice) || !Number.isFinite(endPrice) || Math.abs(startPrice) < EPSILON) {
    return null;
  }
  return ((endPrice - startPrice) / startPrice) * 100;
}

export function calculatePriceRangePercent(priceA: number, priceB: number): number | null {
  const min = Math.min(priceA, priceB);
  const max = Math.max(priceA, priceB);
  if (!Number.isFinite(min) || !Number.isFinite(max) || Math.abs(min) < EPSILON) {
    return null;
  }
  return ((max - min) / Math.abs(min)) * 100;
}

export function calculateSlopePerBar(
  startIndex: number,
  startPrice: number,
  endIndex: number,
  endPrice: number,
): number | null {
  const deltaIndex = endIndex - startIndex;
  if (!Number.isFinite(deltaIndex) || deltaIndex === 0) {
    return null;
  }
  return (endPrice - startPrice) / deltaIndex;
}

/**
 * How far a whole drawing can move by `shift` bars and keep its shape: it stops as one when its
 * first point is on the first bar. A drawing that began before that bar already can go on.
 */
export function limitDrawingShift(barIndexes: readonly number[], shift: number): number {
  const first = Math.min(...barIndexes);
  return first >= 0 ? Math.max(-first, shift) : shift;
}

/** Visual screen-space angle. This intentionally changes with chart scaling. */
export function calculateVisualAngleDegrees(start: DrawingPoint, end: DrawingPoint): number {
  const dx = end.x - start.x;
  const dy = start.y - end.y;
  if (Math.abs(dx) < EPSILON && Math.abs(dy) < EPSILON) {
    return 0;
  }
  return (Math.atan2(dy, dx) * 180) / Math.PI;
}

export function calculateDrawingRangeMetrics(
  startIndex: number,
  startPrice: number,
  endIndex: number,
  endPrice: number,
  bars: readonly OHLCBar[] = [],
  times: { start?: number; end?: number } = {},
): DrawingRangeMetrics {
  const startBar = bars[startIndex];
  const endBar = bars[endIndex];
  // The next Renko brick has no time, only a number of bricks.
  const timed = !isRenkoBarSeries(bars);
  // A point outside the bars goes by its own time.
  const startTimestamp = startBar?.timestamp ?? (timed ? times.start : undefined);
  const endTimestamp = endBar?.timestamp ?? (timed ? times.end : undefined);
  const calendarDays =
    typeof startTimestamp === 'number' &&
    typeof endTimestamp === 'number' &&
    Number.isFinite(startTimestamp) &&
    Number.isFinite(endTimestamp)
      ? Math.abs((endTimestamp - startTimestamp) / DAY_MS)
      : null;

  return {
    startPrice,
    endPrice,
    priceChange: endPrice - startPrice,
    percentChange: calculatePercentChange(startPrice, endPrice),
    barSpan: Math.abs(endIndex - startIndex),
    calendarDays,
    startDate: startBar?.date ?? dateLikeBars(bars, timed ? times.start : undefined),
    endDate: endBar?.date ?? dateLikeBars(bars, timed ? times.end : undefined),
  };
}

/**
 * Chooses a label Y outside the candle body/range where practical.
 * Bottom placement is preferred so date-range labels do not collide with the chart title/OHLC header.
 */
export function chooseRangeLabelY(
  candleTopY: number | null,
  candleBottomY: number | null,
  paneHeight: number,
  options: { reservedTop?: number; reservedBottom?: number; labelHeight?: number; gap?: number } = {},
): number {
  const reservedTop = options.reservedTop ?? 46;
  const reservedBottom = options.reservedBottom ?? 8;
  const labelHeight = options.labelHeight ?? 19;
  const gap = options.gap ?? 8;
  const half = labelHeight / 2;
  const minimumY = reservedTop + half;
  const maximumY = Math.max(minimumY, paneHeight - reservedBottom - half);

  if (candleBottomY != null && Number.isFinite(candleBottomY)) {
    const below = candleBottomY + gap + half;
    if (below <= maximumY) {
      return Math.max(minimumY, below);
    }
  }

  if (candleTopY != null && Number.isFinite(candleTopY)) {
    const above = candleTopY - gap - half;
    if (above >= minimumY) {
      return Math.min(maximumY, above);
    }
  }

  // When neither side has enough clear space, keep the label near the lower edge,
  // away from the title/OHLC strip. It remains clamped inside the pane.
  return maximumY;
}

/**
 * Extends a screen-space segment toward the visible chart's left/right edges while preserving
 * the line slope. Canvas clipping handles Y values that project outside the pane.
 */
export function extendSegmentHorizontally(
  start: DrawingPoint,
  end: DrawingPoint,
  width: number,
  extendLeft: boolean,
  extendRight: boolean,
): DrawingSegment {
  const dx = end.x - start.x;
  if (Math.abs(dx) < EPSILON) {
    return { start, end };
  }

  const leftAnchor = start.x <= end.x ? start : end;
  const rightAnchor = start.x <= end.x ? end : start;
  const slope = (rightAnchor.y - leftAnchor.y) / (rightAnchor.x - leftAnchor.x);
  const left = extendLeft
    ? { x: 0, y: leftAnchor.y + (0 - leftAnchor.x) * slope }
    : leftAnchor;
  const right = extendRight
    ? { x: width, y: rightAnchor.y + (width - rightAnchor.x) * slope }
    : rightAnchor;

  return { start: left, end: right };
}

/**
 * A ray from its first point through another one to the edge of the pane. It is worked out on the screen,
 * so it meets that point on a log scale too. Null when it begins beyond that edge.
 */
export function rayToPaneEdge(start: DrawingPoint, through: DrawingPoint, width: number, height: number): DrawingSegment | null {
  const dx = through.x - start.x;
  if (Math.abs(dx) < EPSILON) {
    const y = through.y < start.y ? Math.min(0, start.y) : Math.max(height, start.y);
    return { start, end: { x: start.x, y } };
  }
  const edge = dx > 0 ? width : 0;
  if ((edge - start.x) * dx <= 0) return null;
  return { start, end: { x: edge, y: start.y + (edge - start.x) * ((through.y - start.y) / dx) } };
}

type PixelScale = { toPixel: (value: number) => number };
type PriceScale = PixelScale & { toPrice: (px: number) => number; decimals?: number };

/**
 * One line of a Gann Fan, from its first point to the edge of the pane. 1x1 goes through both points, and
 * 1x2 rises half as fast on the screen. So on a log scale the lines divide the percent and not the price.
 */
export function gannFanLine(
  start: DrawingPoint,
  end: DrawingPoint,
  factor: number,
  scaleX: PixelScale,
  width: number,
  height: number,
): DrawingSegment | null {
  // With both points on one bar, the second counts as one bar further.
  const endX = end.x === start.x ? start.x + scaleX.toPixel(1) - scaleX.toPixel(0) : end.x;
  return rayToPaneEdge(start, { x: endX, y: start.y + (end.y - start.y) * factor }, width, height);
}

/** A Parallel Channel: a base line, and how far the other line is from it in price, at the first point. */
interface ChannelPlace {
  startIndex: number;
  startPrice: number;
  endIndex: number;
  endPrice: number;
  offset: number;
}

export interface ChannelLines {
  base: DrawingSegment;
  offset: DrawingSegment;
  center: DrawingSegment;
  /** The middle of the other line, where its distance can be dragged. */
  widthHandle: DrawingPoint;
}

/** The lines of a Parallel Channel. The distance is the same height on the screen everywhere, so they stay parallel on a log scale. */
export function buildChannelLines(
  channel: ChannelPlace & { extendLeft?: boolean; extendRight?: boolean },
  scaleX: PixelScale,
  scaleY: PixelScale,
  width: number,
): ChannelLines {
  const start = { x: scaleX.toPixel(channel.startIndex), y: scaleY.toPixel(channel.startPrice) };
  const end = { x: scaleX.toPixel(channel.endIndex), y: scaleY.toPixel(channel.endPrice) };
  const gap = scaleY.toPixel(channel.startPrice + channel.offset) - start.y;
  const line = (down: number) => extendSegmentHorizontally(
    { x: start.x, y: start.y + down },
    { x: end.x, y: end.y + down },
    width,
    channel.extendLeft === true,
    channel.extendRight === true,
  );
  return {
    base: line(0),
    offset: line(gap),
    center: line(gap / 2),
    widthHandle: { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 + gap },
  };
}

/** The offset that puts the other line of a Parallel Channel through a place on the screen. */
export function channelOffsetThrough(
  base: Omit<ChannelPlace, 'offset'>,
  place: DrawingPoint,
  scaleX: PixelScale,
  scaleY: PriceScale,
): number {
  const start = { x: scaleX.toPixel(base.startIndex), y: scaleY.toPixel(base.startPrice) };
  const end = { x: scaleX.toPixel(base.endIndex), y: scaleY.toPixel(base.endPrice) };
  const dx = end.x - start.x;
  const slope = Math.abs(dx) < EPSILON ? 0 : (end.y - start.y) / dx;
  const baseY = start.y + (place.x - start.x) * slope;
  return offsetTo(scaleY.toPrice(start.y + place.y - baseY), base.startPrice, scaleY);
}

/** The offset that keeps the two lines as far apart on the screen when the first point gets another price. */
export function channelOffsetAtPrice(channel: ChannelPlace, startPrice: number, scaleY: PriceScale): number {
  const gap = scaleY.toPixel(channel.startPrice + channel.offset) - scaleY.toPixel(channel.startPrice);
  const price = scaleY.toPrice(scaleY.toPixel(startPrice) + gap);
  // On a regular scale it is the same offset, but for a remainder far behind the point.
  const isSame = Math.abs(price - startPrice - channel.offset) <= 1e-9 * Math.max(1, Math.abs(startPrice), Math.abs(channel.offset));
  return isSame ? channel.offset : offsetTo(price, startPrice, scaleY);
}

/** From one price to another, both as they are typed. */
function offsetTo(price: number, startPrice: number, scaleY: PriceScale): number {
  return Number((roundToScreen(price, scaleY) - startPrice).toPrecision(12));
}
