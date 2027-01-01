import { getDrawingKindTitle } from '@/engine/DrawingMetadata';
import { isDrawingVisibleOnTimeframe } from '@/engine/DrawingStyleSchema';
import { formatPrice } from '@/engine/Renderer';
import type { BarCalendar } from '@/engine/barTimes';
import { scaleMarksOf } from '@/engine/drawingScaleTags';
import { decimalsOfExchange } from '@/engine/priceDecimals';
import { formatCrosshairLogicalDate } from '@/engine/ScaleManager';
import type { ChartDrawing, ChartTimeframe, OHLCBar } from '@/engine/types';

/** The same switch as "Visible" in Drawing Properties. The choice of time frames is another one. */
export function isDrawingSwitchedOff(drawing: ChartDrawing): boolean {
  return drawing.visibility?.visible === false;
}

/** A vertical line is painted over every pane, after all others, so it always lies in front. */
export function canBeOrdered(drawing: ChartDrawing): boolean {
  return drawing.kind !== 'vline';
}

export interface DrawingRow {
  id: string;
  kind: ChartDrawing['kind'];
  name: string;
  /** What tells it from another drawing of its kind: the words of a text, the price of a level, a date. */
  detail: string;
  isShown: boolean;
  isLocked: boolean;
  /** Why the chart does not draw it although it is switched on. Empty when it does. */
  absence: string;
}

const firstAndLast = (values: readonly number[]) => (values.length > 2 ? [values[0], values[values.length - 1]] : values);

function describe(drawing: ChartDrawing, decimals: number | undefined, dateOf: (barIndex: number) => string | null): string {
  if (drawing.kind === 'text') return drawing.text.replace(/\s+/g, ' ').trim();
  const { prices, bars } = scaleMarksOf(drawing, false);
  return prices.length
    ? firstAndLast(prices).map((price) => formatPrice(price, decimals, decimals)).join(' to ')
    : firstAndLast(bars).map(dateOf).filter(Boolean).join(' to ');
}

/** The first and the last bar that a drawing has a point on. Null for a level, which is on every bar. */
export function barsOfDrawing(drawing: ChartDrawing): { first: number; last: number } | null {
  if (drawing.kind === 'hline') return null;
  const indexes = 'anchors' in drawing
    ? drawing.anchors.map((anchor) => anchor.barIndex)
    : 'startIndex' in drawing ? [drawing.startIndex, drawing.endIndex] : [drawing.barIndex];
  return { first: Math.min(...indexes), last: Math.max(...indexes) };
}

/** The drawings of a chart as a list. The one in front, which is painted last, comes first. */
export function buildDrawingRows(
  drawings: readonly ChartDrawing[],
  timeframe: ChartTimeframe,
  exchange?: string | null,
  bars: OHLCBar[] = [],
  /** The days of the exchange, for a place after the newest bar. */
  calendar?: BarCalendar,
): DrawingRow[] {
  const decimals = decimalsOfExchange(exchange ?? '');
  const dateOf = (barIndex: number) => formatCrosshairLogicalDate(bars, barIndex, timeframe, calendar);
  return drawings.map((drawing) => {
    const isShown = !isDrawingSwitchedOff(drawing);
    return {
      id: drawing.id,
      kind: drawing.kind,
      name: getDrawingKindTitle(drawing.kind),
      detail: describe(drawing, decimals, dateOf),
      isShown,
      isLocked: drawing.locked === true,
      absence: !isShown || isDrawingVisibleOnTimeframe(drawing, timeframe)
        ? ''
        : drawing.offLoadedBars ? 'Its place is outside the bars that are loaded' : 'Not chosen for this time frame',
    };
  }).reverse();
}
