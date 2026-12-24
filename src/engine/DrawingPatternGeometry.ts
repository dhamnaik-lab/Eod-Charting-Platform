// Where the lines and filled areas of the pattern drawings are (Advanced Charting plan, step 0.5).
//
// The renderer draws from these functions and the chart engine looks for the mouse on them,
// so what is drawn is what can be clicked.

import type { DrawingPoint, DrawingSegment } from './DrawingGeometry';
import { resolveDrawingFillPresentationForSlot, resolveDrawingLinePresentationForSlot } from './DrawingStyleSchema';
import type { ChartDrawing, DrawingAnchor } from './types';

export type PatternDrawing = Extract<ChartDrawing, {
  kind:
    | 'xabcdPattern'
    | 'abcdPattern'
    | 'headAndShouldersPattern'
    | 'doubleTopBottomPattern'
    | 'tripleTopBottomPattern'
    | 'elliottImpulse'
    | 'elliottCorrection';
}>;

/** The style slot each pattern fills its area with; null when it has no filled area. */
const PATTERN_FILL_SLOTS: Record<PatternDrawing['kind'], string | null> = {
  xabcdPattern: 'pattern',
  abcdPattern: null,
  headAndShouldersPattern: 'shoulders',
  doubleTopBottomPattern: 'pattern',
  tripleTopBottomPattern: 'pattern',
  elliottImpulse: null,
  elliottCorrection: null,
};

export function isPatternDrawing(drawing: ChartDrawing): drawing is PatternDrawing {
  return Object.prototype.hasOwnProperty.call(PATTERN_FILL_SLOTS, drawing.kind);
}

/** The areas a pattern fills: two triangles for XABCD, one closed shape for the others. */
export function getPatternFillPolygons(
  kind: PatternDrawing['kind'],
  points: readonly DrawingPoint[],
): DrawingPoint[][] {
  switch (kind) {
    case 'xabcdPattern':
      return [
        ...(points.length >= 3 ? [points.slice(0, 3)] : []),
        ...(points.length >= 5 ? [points.slice(2, 5)] : []),
      ];
    case 'headAndShouldersPattern':
      // The Target and Stop points after the right shoulder are not part of the shape.
      return points.length >= 5 ? [points.slice(0, 5)] : [];
    case 'doubleTopBottomPattern':
    case 'tripleTopBottomPattern':
      return points.length >= 3 ? [[...points]] : [];
    default:
      return [];
  }
}

/** A Double or Triple Bottom (W) has its first pivot below the first peak; a Top (M) above. */
export function isReversalBottom(anchors: readonly Pick<DrawingAnchor, 'price'>[]): boolean {
  return anchors.length >= 3 ? anchors[1].price < anchors[2].price : true;
}

/**
 * The neckline: through the two neck points of a Head and Shoulders; level with the highest
 * inner peak of a W (lowest inner trough of an M), from the first peak to the end.
 */
export function getPatternNeckline(
  drawing: Pick<PatternDrawing, 'kind' | 'anchors'>,
  points: readonly DrawingPoint[],
): DrawingSegment | null {
  if (drawing.kind === 'headAndShouldersPattern') {
    return points.length >= 4 ? { start: points[1], end: points[3] } : null;
  }
  if (drawing.kind !== 'doubleTopBottomPattern' && drawing.kind !== 'tripleTopBottomPattern') {
    return null;
  }
  const { anchors } = drawing;
  const peaks = (drawing.kind === 'tripleTopBottomPattern' ? [2, 4] : [2]).filter((index) => index < points.length - 1);
  if (peaks.length === 0) return null;
  const isBottom = isReversalBottom(anchors);
  const necklinePeak = peaks.reduce((best, index) => {
    const beyond = isBottom ? anchors[index].price > anchors[best].price : anchors[index].price < anchors[best].price;
    return beyond ? index : best;
  });
  const y = points[necklinePeak].y;
  return { start: { x: points[peaks[0]].x, y }, end: { x: points[points.length - 1].x, y } };
}

export interface XabcdRatio {
  label: 'AB/XA' | 'BC/AB' | 'CD/BC' | 'AD/XA';
  value: number;
  /** The line between the two outer points of the legs that are compared; the label sits on its middle. */
  segment: DrawingSegment;
}

const XABCD_RATIO_LEGS: ReadonlyArray<{
  label: XabcdRatio['label'];
  leg: readonly [number, number];
  base: readonly [number, number];
}> = [
  { label: 'AB/XA', leg: [1, 2], base: [0, 1] },
  { label: 'BC/AB', leg: [2, 3], base: [1, 2] },
  { label: 'CD/BC', leg: [3, 4], base: [2, 3] },
  { label: 'AD/XA', leg: [1, 4], base: [0, 1] },
];

/**
 * The four price ratios of an XABCD pattern. A ratio with a leg of no height says nothing
 * (it would be 0 or a division by zero), so it is left out. So is a ratio to a point that still
 * lies on the point before it: while the pattern is being drawn, that point is not placed yet.
 */
export function getXabcdRatios(
  anchors: readonly Pick<DrawingAnchor, 'price'>[],
  points: readonly DrawingPoint[],
): XabcdRatio[] {
  const count = Math.min(anchors.length, points.length);
  const height = ([from, to]: readonly [number, number]) => Math.abs(anchors[to].price - anchors[from].price);
  return XABCD_RATIO_LEGS.flatMap(({ label, leg, base }) => {
    const end = leg[1];
    if (end >= count || (points[end].x === points[end - 1].x && points[end].y === points[end - 1].y)) return [];
    const value = height(leg) / height(base);
    if (!Number.isFinite(value) || value === 0) return [];
    return [{ label, value, segment: { start: points[base[0]], end: points[end] } }];
  });
}

/** The lines and filled areas of a pattern that are drawn now, with its own style applied. */
export function getPatternHitAreas(
  drawing: PatternDrawing,
  points: readonly DrawingPoint[],
): { lines: DrawingSegment[]; fills: DrawingPoint[][] } {
  const isLineDrawn = (slotId: string) => {
    const line = resolveDrawingLinePresentationForSlot(drawing, slotId);
    return line.visible && line.opacity > 0;
  };

  const lines: DrawingSegment[] = [];
  if (isLineDrawn('outline')) {
    points.slice(1).forEach((point, index) => lines.push({ start: points[index], end: point }));
  }
  const neckline = getPatternNeckline(drawing, points);
  if (neckline && isLineDrawn('neckline')) {
    lines.push(neckline);
  }
  if (drawing.kind === 'xabcdPattern' && isLineDrawn('ratios')) {
    lines.push(...getXabcdRatios(drawing.anchors, points).map((ratio) => ratio.segment));
  }

  const fillSlot = PATTERN_FILL_SLOTS[drawing.kind];
  const fill = fillSlot === null ? null : resolveDrawingFillPresentationForSlot(drawing, fillSlot);
  return {
    lines,
    fills: fill && fill.visible && fill.opacity > 0 ? getPatternFillPolygons(drawing.kind, points) : [],
  };
}

/**
 * How many bars a whole pattern may move, so that it keeps its shape at the ends of the chart.
 * The Target and Stop points of a Head and Shoulders can lie ahead of the last bar; they do not
 * go further ahead, and they are not pulled back to it.
 */
export function limitPatternShift(
  anchors: readonly Pick<DrawingAnchor, 'barIndex'>[],
  shift: number,
  lastBarIndex: number,
): number {
  if (anchors.length === 0) return 0;
  const indexes = anchors.map((anchor) => anchor.barIndex);
  const furthestLeft = Math.min(0, -Math.min(...indexes));
  const furthestRight = Math.max(0, lastBarIndex - Math.max(...indexes));
  return Math.max(furthestLeft, Math.min(furthestRight, shift));
}
