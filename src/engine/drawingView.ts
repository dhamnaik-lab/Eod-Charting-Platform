import { drawingSupportsExtension, getEffectiveDrawingExtendRight } from './DrawingCapabilities';
import type { ChartDrawing, ScaleX, ScaleY } from './types';

/** All that is painted of these lies around their points: not further away than they are from each other. */
const AROUND_THEIR_POINTS: ReadonlySet<ChartDrawing['kind']> = new Set<ChartDrawing['kind']>([
  'trendline', 'infoLine', 'trendAngle', 'arrow', 'measure', 'forecast', 'projection',
  'rect', 'rotatedRect', 'circle', 'ellipse', 'triangle', 'arc', 'gannBox', 'channel', 'disjointChannel',
  'text', 'arrowMarker', 'arrowUp', 'arrowDown', 'longPosition', 'shortPosition',
  'xabcdPattern', 'abcdPattern', 'headAndShouldersPattern', 'doubleTopBottomPattern', 'tripleTopBottomPattern',
  'elliottImpulse', 'elliottCorrection',
]);

/** These stay between the bars of their points, but go up or down without an end that their points tell. */
const BETWEEN_THEIR_BARS: ReadonlySet<ChartDrawing['kind']> = new Set<ChartDrawing['kind']>([
  'dateRange', 'regressionTrend', 'fib', 'trendFibExtension',
]);

/** Room for a label beside a drawing, for its handles and for thick lines. */
const LABEL_ROOM = 420;

/**
 * False when nothing of the drawing can be on the pane, so that it need not be painted. True when in doubt:
 * for the kinds that go on to the edge of the chart, and for a place that is no number.
 */
export function isDrawingInView(
  drawing: ChartDrawing,
  scaleX: Pick<ScaleX, 'toPixel'>,
  scaleY: Pick<ScaleY, 'toPixel'>,
  width: number,
  height: number,
): boolean {
  if (drawing.kind === 'hline' || drawing.kind === 'vline') return true;
  // The name of a shape that the scanner found is put where there is room for it.
  if (drawing.kind === 'text' && drawing.renderTextBox) return true;
  const isAround = AROUND_THEIR_POINTS.has(drawing.kind);
  if (!isAround && !BETWEEN_THEIR_BARS.has(drawing.kind)) return true;

  const points = 'anchors' in drawing
    ? drawing.anchors
    : 'startIndex' in drawing
      ? [{ barIndex: drawing.startIndex, price: drawing.startPrice }, { barIndex: drawing.endIndex, price: drawing.endPrice }]
      : [drawing];
  const xs = points.map((point) => scaleX.toPixel(point.barIndex));
  const ys = points.map((point) => scaleY.toPixel(point.price));
  // The width of a channel is a price of its own, beside its two points.
  if (drawing.kind === 'channel') ys.push(scaleY.toPixel(drawing.startPrice + drawing.offset));
  const [left, right, top, bottom] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const reach = LABEL_ROOM + sizeOfText(drawing) + (isAround ? Math.hypot(right - left, bottom - top) : right - left);

  const goesLeft = drawingSupportsExtension(drawing.kind) && drawing.extendLeft === true;
  const goesRight = getEffectiveDrawingExtendRight(drawing);
  if ((!goesRight && right + reach < 0) || (!goesLeft && left - reach > width)) return false;
  return !isAround || goesLeft || goesRight || !(bottom + reach < 0 || top - reach > height);
}

function sizeOfText(drawing: ChartDrawing): number {
  if (drawing.kind !== 'text') return 0;
  const fontSize = drawing.fontSize ?? 13;
  return Math.max(drawing.width ?? 0, drawing.text.length * fontSize) + (drawing.height ?? drawing.text.split('\n').length * fontSize * 2);
}
