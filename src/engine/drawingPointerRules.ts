import { snapFibCirclePointTo45Degrees } from './DrawingF1CGeometry';
import type { ChartDrawing, ChartPaneId, DrawingTool, OHLCBar, ScaleX, ScaleY } from './types';

/** A press that moves less than this is a click, and changes nothing. */
export const DRAG_START_PX = 4;
/** A press that moves at least this far draws from the place of the press to the place of the release. */
export const DRAW_BY_DRAG_PX = 12;
/** How far a weak magnet reaches. */
const WEAK_MAGNET_PX = 10;

/** A weak magnet takes only a point beside a price of the bar, a strong one takes every point. */
export type MagnetStrength = 'weak' | 'strong';

type DrawingKind = DrawingTool | ChartDrawing['kind'];

/** The price of a point: the nearest of the open, high, low and close of its bar, where the magnet takes it. */
export function resolveMagnetPrice(
  magnet: MagnetStrength | null,
  kind: DrawingKind | undefined,
  paneId: ChartPaneId,
  bar: OHLCBar | undefined,
  price: number,
  toPixel: (price: number) => number,
): number {
  if (!magnet || kind === 'text' || paneId !== 'price' || !bar) return price;
  const y = toPixel(price);
  const distanceTo = (value: number) => Math.abs(toPixel(value) - y);
  const nearest = [bar.open, bar.high, bar.low, bar.close].reduce((best, value) => (distanceTo(value) < distanceTo(best) ? value : best));
  return magnet === 'strong' || distanceTo(nearest) <= WEAK_MAGNET_PX ? nearest : price;
}

const STRAIGHT_KINDS: ReadonlySet<string> = new Set(['trendline', 'extendedLine', 'infoLine', 'trendAngle', 'ray', 'arrow', 'channel']);
const SQUARE_KINDS: ReadonlySet<string> = new Set(['rect', 'ellipse', 'gannBox', 'fibCircles']);

/**
 * The second point of a drawing while Shift is held: a line is level or rises or falls at 45 degrees,
 * a shape is as wide as it is high. Null for a drawing that has no such rule.
 */
export function alignSecondPoint(
  kind: DrawingKind,
  first: { barIndex: number; price: number },
  pointer: { x: number; y: number },
  scaleX: ScaleX,
  scaleY: ScaleY,
  toBar: (logicalIndex: number) => number,
): { barIndex: number; price: number } | null {
  const isLine = STRAIGHT_KINDS.has(kind);
  if (!isLine && !SQUARE_KINDS.has(kind)) return null;
  const start = { x: scaleX.toPixel(first.barIndex), y: scaleY.toPixel(first.price) };
  if (isLine && Math.abs(pointer.y - start.y) <= Math.abs(pointer.x - start.x) * Math.tan(Math.PI / 8)) {
    return { barIndex: toBar(scaleX.toIndex(pointer.x)), price: first.price };
  }
  const corner = snapFibCirclePointTo45Degrees(start, pointer);
  const barIndex = toBar(scaleX.toIndex(corner.x));
  // The bar is not exactly under the corner, so the height is taken from the bar.
  const size = Math.abs(scaleX.toPixel(barIndex) - start.x);
  return { barIndex, price: scaleY.toPrice(start.y + (corner.y < start.y ? -size : size)) };
}
