// Day and session separators on intraday charts (IEOD-01, phase I6).
//
// A day separator stands before the first bar of a day, a session separator
// before the first bar of a session and before the first bar after one. The
// bars carry the day and the session they belong to (`dayKey`, `sessionKey`),
// worked out from the Intraday settings when the bars were read. A bar without
// them (a Renko brick, say) falls back to the date written on it.

import type { ChartTheme, OHLCBar, ScaleX, Viewport } from './types';

export interface IntradaySeparator {
  /** The bar the line stands in front of. */
  index: number;
  kind: 'day' | 'session';
}

/** Lines closer together than this many pixels on average are left out. */
const MIN_DAY_GAP_PX = 12;
const MIN_SESSION_GAP_PX = 24;

function dayChanged(bar: OHLCBar, previous: OHLCBar): boolean {
  if (bar.dayKey !== undefined && previous.dayKey !== undefined) return bar.dayKey !== previous.dayKey;
  return bar.date.slice(0, 10) !== previous.date.slice(0, 10);
}

function sessionChanged(bar: OHLCBar, previous: OHLCBar): boolean {
  return (bar.sessionKey ?? 0) !== (previous.sessionKey ?? 0);
}

/**
 * The separators in view. Zoomed out so far that the lines would crowd the
 * chart, the session lines go first and then the day lines.
 */
export function intradaySeparators(
  bars: readonly OHLCBar[],
  viewport: Viewport,
  chartWidth: number,
): IntradaySeparator[] {
  const start = Math.max(Math.floor(viewport.startIndex), 1);
  const end = Math.min(Math.ceil(viewport.endIndex) - 1, bars.length - 1);
  if (end < start || chartWidth <= 0) return [];
  const days: IntradaySeparator[] = [];
  const sessions: IntradaySeparator[] = [];
  for (let index = start; index <= end; index += 1) {
    const bar = bars[index];
    const previous = bars[index - 1];
    if (dayChanged(bar, previous)) {
      days.push({ index, kind: 'day' });
    } else if (sessionChanged(bar, previous)) {
      sessions.push({ index, kind: 'session' });
    }
  }
  if (days.length > chartWidth / MIN_DAY_GAP_PX) return [];
  if (sessions.length === 0 || days.length + sessions.length > chartWidth / MIN_SESSION_GAP_PX) return days;
  return [...days, ...sessions].sort((left, right) => left.index - right.index);
}

/** Draws the lines at the left edge of their bars: day lines solid, session lines dashed. */
export function drawIntradaySeparators(
  ctx: CanvasRenderingContext2D,
  separators: readonly IntradaySeparator[],
  scaleX: ScaleX,
  height: number,
  theme: Pick<ChartTheme, 'axisText'>,
): void {
  if (separators.length === 0) return;
  ctx.save();
  ctx.lineWidth = 1;
  ctx.strokeStyle = theme.axisText;
  for (const separator of separators) {
    const x = Math.floor(scaleX.toPixel(separator.index) - scaleX.barWidth / 2) + 0.5;
    const isDay = separator.kind === 'day';
    ctx.globalAlpha = isDay ? 0.4 : 0.28;
    ctx.setLineDash(isDay ? [] : [3, 4]);
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, height);
    ctx.stroke();
  }
  ctx.restore();
}
