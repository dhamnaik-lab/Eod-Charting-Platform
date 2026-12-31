import type { DrawingAnchor } from './types';
import type { DrawingPoint, DrawingSegment } from './DrawingGeometry';

export type PositionDrawingKind = 'longPosition' | 'shortPosition';
export type D3CDrawingKind = PositionDrawingKind | 'projection';

export interface PositionMetrics {
  entry: number;
  target: number;
  stop: number;
  risk: number;
  reward: number;
  riskPercent: number;
  rewardPercent: number;
  riskRewardRatio: number | null;
  validOrientation: boolean;
}

export interface PositionPixelGeometry {
  entry: DrawingSegment;
  target: DrawingSegment;
  stop: DrawingSegment;
  leftEdge: DrawingSegment;
  rightEdge: DrawingSegment;
  left: number;
  right: number;
  entryY: number;
  targetY: number;
  stopY: number;
}

export interface ProjectionMetrics {
  startPrice: number;
  endPrice: number;
  projectionStartPrice: number;
  targetPrice: number;
  moveSize: number;
  movePercent: number;
  barSpan: number;
  targetBarIndex: number;
  isUp: boolean;
}

export interface ProjectionPixelGeometry {
  a: DrawingPoint;
  b: DrawingPoint;
  c: DrawingPoint;
  d: DrawingPoint;
  reference: DrawingSegment;
  projected: DrawingSegment;
  connectorA: DrawingSegment;
  connectorB: DrawingSegment;
}

const EPSILON = 1e-9;

export function isD3CDrawingKind(kind: string): kind is D3CDrawingKind {
  return kind === 'longPosition' || kind === 'shortPosition' || kind === 'projection';
}

/** 1 when the target lies above the entry, -1 when it lies below it. */
const targetSide = (kind: PositionDrawingKind): 1 | -1 => (kind === 'longPosition' ? 1 : -1);

/** A price on this side of the entry stays as it is. One on the other side is put as far away on this one. */
function onSide(price: number, entry: number, side: 1 | -1): number {
  // A sum of two prices can end in digits that neither has.
  return (price - entry) * side >= 0 ? price : Number((2 * entry - price).toPrecision(12));
}

/** Whether no level of a position lies on the wrong side of its entry. One can lie on the entry. */
export function hasLevelsOnTheirSides(kind: PositionDrawingKind, anchors: readonly Pick<DrawingAnchor, 'price'>[]): boolean {
  const [entry, target, stop] = anchors;
  const side = targetSide(kind);
  return !entry || !target || !stop || ((target.price - entry.price) * side >= 0 && (stop.price - entry.price) * side <= 0);
}

/**
 * Position tools use anchor 0 = Entry, anchor 1 = Target/end-time,
 * anchor 2 = Stop. Target and Stop intentionally share one horizontal end
 * index so the risk/reward zones remain a single coherent planning block.
 * This one is for saved positions, which older versions could leave with a level on the wrong side.
 */
export function normalizePositionAnchors(
  kind: PositionDrawingKind,
  anchors: readonly DrawingAnchor[],
): DrawingAnchor[] {
  const normalized = anchors.map((anchor) => ({ ...anchor }));
  if (normalized.length >= 3) {
    const entry = normalized[0].price;
    const side = targetSide(kind);
    normalized[1].price = onSide(normalized[1].price, entry, side);
    normalized[2] = { ...normalized[2], barIndex: normalized[1].barIndex, price: onSide(normalized[2].price, entry, side === 1 ? -1 : 1) };
  }
  return normalized;
}

/**
 * The points of a new position from its three clicks. The click on the profit side of the entry is the
 * target and the one on the other side is the stop, in either order. With both on one side the first
 * keeps its place, and the second gives only the distance of the other level.
 */
export function placePositionAnchors(kind: PositionDrawingKind, clicks: readonly DrawingAnchor[]): DrawingAnchor[] {
  if (clicks.length < 3) return clicks.map((click) => ({ ...click }));
  const [entry, first, second] = clicks;
  const side = targetSide(kind);
  // A first click right on the entry is on no side, and leaves it to the second one.
  const firstIsTarget = first.price === entry.price
    ? (second.price - entry.price) * side <= 0
    : (first.price - entry.price) * side > 0;
  const otherPrice = onSide(second.price, entry.price, firstIsTarget === (side === 1) ? -1 : 1);
  return [
    { ...entry },
    { ...first, price: firstIsTarget ? first.price : otherPrice },
    { ...first, price: firstIsTarget ? otherPrice : first.price },
  ];
}

/** The position with one of its points dragged. A level stops at the entry, and the entry stops at a level. */
export function movePositionAnchor(
  kind: PositionDrawingKind,
  anchors: readonly DrawingAnchor[],
  ordinal: number,
  point: Pick<DrawingAnchor, 'barIndex' | 'price'>,
): DrawingAnchor[] {
  const [entry, target, stop] = anchors;
  if (!entry || !target || !stop) return anchors.map((anchor) => ({ ...anchor }));
  const side = targetSide(kind);
  const least = (price: number, limit: number) => side * Math.max(side * price, side * limit);
  const most = (price: number, limit: number) => side * Math.min(side * price, side * limit);
  const { barIndex, price } = point;
  if (ordinal === 0) {
    return [{ ...entry, barIndex, price: most(least(price, stop.price), target.price) }, { ...target }, { ...stop }];
  }
  return [
    { ...entry },
    { ...target, barIndex, price: ordinal === 1 ? least(price, entry.price) : target.price },
    { ...stop, barIndex, price: ordinal === 2 ? most(price, entry.price) : stop.price },
  ];
}

export function calculatePositionMetrics(
  kind: PositionDrawingKind,
  anchors: readonly Pick<DrawingAnchor, 'price'>[],
): PositionMetrics | null {
  if (anchors.length < 3) return null;
  const entry = anchors[0].price;
  const target = anchors[1].price;
  const stop = anchors[2].price;
  const risk = Math.abs(entry - stop);
  const reward = Math.abs(target - entry);
  const denominator = Math.abs(entry) > EPSILON ? Math.abs(entry) : 0;
  const riskPercent = denominator > 0 ? (risk / denominator) * 100 : 0;
  const rewardPercent = denominator > 0 ? (reward / denominator) * 100 : 0;
  const riskRewardRatio = risk > EPSILON ? reward / risk : null;
  const validOrientation = kind === 'longPosition'
    ? target > entry && stop < entry
    : target < entry && stop > entry;

  return {
    entry,
    target,
    stop,
    risk,
    reward,
    riskPercent,
    rewardPercent,
    riskRewardRatio,
    validOrientation,
  };
}

/** What the user set to work out how many to trade. */
export interface PositionSizing {
  accountSize?: number;
  /** What may be lost at the stop. */
  risk?: number;
  riskUnit?: 'percent' | 'amount';
  lotSize?: number;
  /** A quantity of the user's own, in place of the one that follows from the risk. */
  quantity?: number;
}

export interface PositionSize {
  quantity: number;
  /** In whole lots. False for a quantity of the user's own. */
  isFromRisk: boolean;
  value: number;
  profit: number;
  loss: number;
}

/** How many to trade, and what the target and the stop come to in money, before costs. Null until the user has set it. */
export function calculatePositionSize(metrics: PositionMetrics, sizing: PositionSizing | undefined): PositionSize | null {
  if (!sizing) return null;
  let { quantity } = sizing;
  const isFromRisk = quantity === undefined;
  if (quantity === undefined) {
    const { risk = 0, accountSize = 0, riskUnit } = sizing;
    const lot = sizing.lotSize && sizing.lotSize > 0 ? sizing.lotSize : 1;
    const amount = riskUnit === 'amount' ? risk : (accountSize * risk) / 100;
    if (!(amount > 0) || metrics.risk <= EPSILON) return null;
    // The remainder of a division may leave a whole number of lots just below itself.
    quantity = Math.floor(amount / metrics.risk / lot + 1e-9) * lot;
  }
  return {
    quantity,
    isFromRisk,
    value: quantity * metrics.entry,
    profit: quantity * metrics.reward,
    loss: quantity * metrics.risk,
  };
}

export function buildPositionPixelGeometry(anchors: readonly DrawingPoint[]): PositionPixelGeometry | null {
  if (anchors.length < 3) return null;
  const entryPoint = anchors[0];
  const targetPoint = anchors[1];
  const stopPoint = anchors[2];
  const endX = targetPoint.x;
  const left = Math.min(entryPoint.x, endX);
  const right = Math.max(entryPoint.x, endX);

  return {
    entry: { start: { x: entryPoint.x, y: entryPoint.y }, end: { x: endX, y: entryPoint.y } },
    target: { start: { x: entryPoint.x, y: targetPoint.y }, end: { x: endX, y: targetPoint.y } },
    stop: { start: { x: entryPoint.x, y: stopPoint.y }, end: { x: endX, y: stopPoint.y } },
    leftEdge: { start: { x: entryPoint.x, y: targetPoint.y }, end: { x: entryPoint.x, y: stopPoint.y } },
    rightEdge: { start: { x: endX, y: targetPoint.y }, end: { x: endX, y: stopPoint.y } },
    left,
    right,
    entryY: entryPoint.y,
    targetY: targetPoint.y,
    stopY: stopPoint.y,
  };
}

/**
 * `targetPrice` is the price at the tip of the arrow. The arrow is the move from A to B, put at C as it is on
 * the screen: the same move in price on a regular scale, and in percent on a log scale.
 */
export function calculateProjectionMetrics(
  anchors: readonly Pick<DrawingAnchor, 'barIndex' | 'price'>[],
  targetPrice: number,
): ProjectionMetrics | null {
  if (anchors.length < 3) return null;
  const [a, b, c] = anchors;
  const moveSize = targetPrice - c.price;
  const barSpan = b.barIndex - a.barIndex;
  return {
    startPrice: a.price,
    endPrice: b.price,
    projectionStartPrice: c.price,
    targetPrice,
    moveSize,
    movePercent: Math.abs(c.price) > EPSILON ? (moveSize / Math.abs(c.price)) * 100 : 0,
    barSpan,
    targetBarIndex: c.barIndex + barSpan,
    isUp: moveSize >= 0,
  };
}

export function buildProjectionPixelGeometry(anchors: readonly DrawingPoint[]): ProjectionPixelGeometry | null {
  if (anchors.length < 3) return null;
  const [a, b, c] = anchors;
  const d = { x: c.x + (b.x - a.x), y: c.y + (b.y - a.y) };
  return {
    a,
    b,
    c,
    d,
    reference: { start: a, end: b },
    projected: { start: c, end: d },
    connectorA: { start: a, end: c },
    connectorB: { start: b, end: d },
  };
}

export function buildD3CHitSegments(kind: D3CDrawingKind, anchors: readonly DrawingPoint[]): DrawingSegment[] {
  if (kind === 'projection') {
    const geometry = buildProjectionPixelGeometry(anchors);
    return geometry
      ? [geometry.reference, geometry.projected, geometry.connectorA, geometry.connectorB]
      : [];
  }

  const geometry = buildPositionPixelGeometry(anchors);
  return geometry
    ? [geometry.entry, geometry.target, geometry.stop, geometry.leftEdge, geometry.rightEdge]
    : [];
}
