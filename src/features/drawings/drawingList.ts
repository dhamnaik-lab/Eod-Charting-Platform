import { getDrawingKindTitle } from '@/engine/DrawingMetadata';
import { isDrawingVisibleOnTimeframe } from '@/engine/DrawingStyleSchema';
import { formatPrice } from '@/engine/Renderer';
import { decimalsOfExchange } from '@/engine/priceDecimals';
import { formatCrosshairLogicalDate } from '@/engine/ScaleManager';
import type { ChartDrawing, ChartTimeframe, OHLCBar } from '@/engine/types';

/** The same switch as "Visible" in Drawing Properties. The choice of time frames is another one. */
export function isDrawingSwitchedOff(drawing: ChartDrawing): boolean {
  return drawing.visibility?.visible === false;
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

/** The first and the last price of a drawing, or the one it has. */
function pricesOf(drawing: ChartDrawing): number[] {
  if ('anchors' in drawing) {
    const prices = drawing.anchors.map((anchor) => anchor.price);
    return prices.length > 2 ? [prices[0], prices[prices.length - 1]] : prices;
  }
  if (drawing.kind === 'vline') return [];
  if ('startPrice' in drawing) return [drawing.startPrice, drawing.endPrice];
  return [drawing.price];
}

function describe(drawing: ChartDrawing, decimals: number | undefined, dateOf: (barIndex: number) => string | null): string {
  if (drawing.kind === 'text') return drawing.text.replace(/\s+/g, ' ').trim();
  if (drawing.kind === 'vline') return dateOf(drawing.barIndex) ?? '';
  if (drawing.kind === 'dateRange' || drawing.kind === 'fibTimeZone') {
    return [drawing.startIndex, drawing.endIndex].map(dateOf).filter(Boolean).join(' to ');
  }
  return pricesOf(drawing).map((price) => formatPrice(price, decimals, decimals)).join(' to ');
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
): DrawingRow[] {
  const decimals = decimalsOfExchange(exchange ?? '');
  const dateOf = (barIndex: number) => formatCrosshairLogicalDate(bars, barIndex, timeframe);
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
        : drawing.offLoadedBars ? 'Its place is before the bars that are loaded' : 'Not chosen for this time frame',
    };
  }).reverse();
}
