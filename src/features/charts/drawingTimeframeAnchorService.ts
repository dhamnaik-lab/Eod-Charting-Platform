import { isIntradayBarSeries } from '@/engine/drawingAnchorBars';
import type { ChartDrawing, DrawingAnchor, OHLCBar } from '@/engine/types';
import { tradingDay } from '@/features/intraday/intradayTime';
import { intradaySettingsForExchange, pcUtcOffsetMinutesNow } from '@/features/intraday/intradayViewSettings';

const MS_PER_DAY = 86_400_000;

export interface DrawingRemapOptions {
  /**
   * IEOD-01 I7: the number of the trading day (days since 1 January 1970) a
   * moment belongs to, by the Intraday settings of the chart's exchange name.
   * With it an anchor made on an intraday chart goes to the daily bar of its
   * trading day, whatever the PC's own time zone is. Without it the anchor
   * goes to the daily bar of the PC's day, as before phase I7.
   */
  tradingDayOf?: (timestampMs: number) => number;
}

/** The remap options for a chart of this exchange name, from the Intraday settings in force. */
export function drawingRemapOptionsForExchange(exchange: string | null | undefined): DrawingRemapOptions {
  const settings = intradaySettingsForExchange(exchange);
  const pcUtcOffsetMinutes = pcUtcOffsetMinutesNow();
  return {
    tradingDayOf: (timestampMs) => {
      try {
        return tradingDay(settings, pcUtcOffsetMinutes, Math.round(timestampMs) * 1_000).dayNumber;
      } catch {
        return Number.NaN;
      }
    },
  };
}

function clampIndex(index: number, bars: readonly OHLCBar[]): number {
  if (!bars.length) return 0;
  return Math.max(0, Math.min(bars.length - 1, Math.round(index)));
}

export function getDrawingAnchorTimestamp(
  bars: readonly OHLCBar[],
  index: number,
): number | undefined {
  if (!bars.length) return undefined;
  const bar = bars[clampIndex(index, bars)];
  return Number.isFinite(bar?.timestamp) ? bar.timestamp : undefined;
}

/**
 * The points of a drawing after its coordinates were saved in Drawing Properties, with the
 * times of the bars they are on now. A new bar number is kept within the bars. A point whose
 * bar was not changed stays where it is, also when that is ahead of the last bar (the Target
 * and Stop of a Head and Shoulders).
 */
export function applyAnchorCoordinates(
  anchors: readonly DrawingAnchor[],
  coordinates: ReadonlyArray<{ barIndex: number; price: number }>,
  bars: readonly OHLCBar[],
): DrawingAnchor[] {
  return anchors.map((anchor, index) => {
    const { barIndex: typedIndex, price } = coordinates[index];
    const barIndex = typedIndex === anchor.barIndex ? typedIndex : clampIndex(typedIndex, bars);
    return { ...anchor, barIndex, price, timestamp: bars[barIndex]?.timestamp, renkoAnchor: undefined };
  });
}

/** The last bar that starts at or before the time, or -1 when every bar starts after it. */
function lastBarAtOrBefore(bars: readonly OHLCBar[], timestamp: number): number {
  let low = 0;
  let high = bars.length - 1;
  let best = -1;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const value = bars[mid]?.timestamp ?? Number.NEGATIVE_INFINITY;
    if (value <= timestamp) {
      best = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return best;
}

/** The first bar of this trading day or a later one; `bars.length` when every bar is of an earlier day. */
function firstBarOfDayOrLater(bars: readonly OHLCBar[], dayNumber: number): number {
  let low = 0;
  let high = bars.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if ((bars[mid]?.dayKey ?? Number.NEGATIVE_INFINITY) < dayNumber) low = mid + 1;
    else high = mid;
  }
  return low;
}

function isPcMidnight(timestamp: number): boolean {
  const at = new Date(timestamp);
  return at.getHours() === 0 && at.getMinutes() === 0 && at.getSeconds() === 0 && at.getMilliseconds() === 0;
}

/** The PC's calendar day of a time, as days since 1 January 1970. */
function pcDayNumber(timestamp: number): number {
  const at = new Date(timestamp);
  return Math.round(Date.UTC(at.getFullYear(), at.getMonth(), at.getDate()) / MS_PER_DAY);
}

/** The start of a calendar day on the PC's clock: the timestamp a daily bar of that date carries. */
function pcMidnightOfDay(dayNumber: number): number {
  const day = new Date(dayNumber * MS_PER_DAY);
  return new Date(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate()).getTime();
}

function localDayNumber(timestamp: number): number {
  const at = new Date(timestamp);
  return at.getFullYear() * 10_000 + (at.getMonth() + 1) * 100 + at.getDate();
}

/**
 * The rule of phase I6, kept for intraday bars that carry no day marks: an
 * anchor at the start of a PC day goes on the first bar of that PC day.
 */
function dayStartAnchorIndex(bars: readonly OHLCBar[], timestamp: number, best: number): number {
  const held = bars[best];
  const next = bars[best + 1];
  if (!held || !next || held.date.length <= 10 || held.timestamp >= timestamp) return best;
  const day = localDayNumber(timestamp);
  return localDayNumber(held.timestamp) < day && localDayNumber(next.timestamp) === day ? best + 1 : best;
}

interface AnchorPlace {
  index: number;
  /** True when the anchor lies before or after the intraday bars that are loaded. */
  off: boolean;
}

/**
 * The bar an anchor sits on.
 *
 * An anchor is a day (stamped from a daily or longer bar: the start of that
 * day on the PC's clock) or a moment (stamped from an intraday bar).
 *
 * - On daily and longer bars a day goes to the last bar that starts on or
 *   before it, as it always has. A moment goes to the bar of its trading day.
 * - On intraday bars a moment goes to the last bar that starts at or before
 *   it. A day goes to the first bar of that trading day, by the day each bar
 *   is marked with; when the day has no bars, to the last bar before it.
 */
function placeAnchor(
  bars: readonly OHLCBar[],
  timestamp: number | undefined,
  fallbackIndex: number,
  stampedFromIntradayBars: boolean,
  options: DrawingRemapOptions | undefined,
): AnchorPlace {
  if (!bars.length) return { index: 0, off: false };
  if (!Number.isFinite(timestamp)) return { index: clampIndex(fallbackIndex, bars), off: false };
  const time = timestamp as number;
  const isMoment = stampedFromIntradayBars || !isPcMidnight(time);

  if (!isIntradayBarSeries(bars)) {
    let searchTime = time;
    if (isMoment && options?.tradingDayOf) {
      const day = options.tradingDayOf(time);
      if (Number.isFinite(day)) searchTime = pcMidnightOfDay(day);
    }
    return { index: Math.max(0, lastBarAtOrBefore(bars, searchTime)), off: false };
  }

  if (isMoment) {
    const index = lastBarAtOrBefore(bars, time);
    return index < 0 ? { index: 0, off: true } : { index, off: false };
  }

  const lastIndex = bars.length - 1;
  const hasDayMarks = typeof bars[0]?.dayKey === 'number' && typeof bars[lastIndex]?.dayKey === 'number';
  if (!hasDayMarks) {
    const best = Math.max(0, lastBarAtOrBefore(bars, time));
    return { index: dayStartAnchorIndex(bars, time, best), off: false };
  }
  const day = pcDayNumber(time);
  const first = firstBarOfDayOrLater(bars, day);
  if (first <= lastIndex && bars[first].dayKey === day) return { index: first, off: false };
  if (first === 0) return { index: 0, off: true };
  if (first > lastIndex) return { index: lastIndex, off: true };
  return { index: first - 1, off: false };
}

/**
 * Maps a stable source timestamp to the display bar that contains it.
 * Aggregated EOD bars use the first source bar timestamp for each W/M/Q/Y bucket,
 * so the containing bucket is the last bar whose timestamp is <= the anchor.
 */
export function findDisplayBarIndexForTimestamp(
  bars: readonly OHLCBar[],
  timestamp: number | undefined,
  fallbackIndex: number,
  options?: DrawingRemapOptions,
): number {
  return placeAnchor(bars, timestamp, fallbackIndex, false, options).index;
}

/**
 * Where the crosshair of a chart stands, for the other charts to follow: the
 * trading day, and on an intraday chart also the moment its bar starts.
 */
export interface CrosshairTime {
  /** Days since 1 January 1970. */
  dayNumber: number;
  /** The start of an intraday bar in milliseconds. Null on daily and longer bars. */
  momentMs: number | null;
}

/** The day written in a bar's date, as days since 1 January 1970. */
function writtenDayNumber(bar: OHLCBar): number {
  return Date.parse(`${bar.date.slice(0, 10)}T00:00:00Z`) / MS_PER_DAY;
}

export function crosshairTimeOfBar(bar: OHLCBar): CrosshairTime | null {
  const intraday = isIntradayBarSeries([bar]);
  const dayNumber = intraday ? bar.dayKey ?? writtenDayNumber(bar) : pcDayNumber(bar.timestamp);
  return Number.isFinite(dayNumber) ? { dayNumber, momentMs: intraday ? bar.timestamp : null } : null;
}

/**
 * The bar that holds the time another chart's crosshair stands on, or -1.
 *
 * - On daily and longer bars: the last bar that starts on or before that day.
 * - On intraday bars: the bar of that moment, or the first bar of that day when
 *   the other chart shows days. It stays within the trading day; when the day
 *   has no loaded bars there is no bar to point at.
 */
export function findCrosshairBarIndex(bars: readonly OHLCBar[], at: CrosshairTime): number {
  if (!isIntradayBarSeries(bars)) return lastBarAtOrBefore(bars, pcMidnightOfDay(at.dayNumber));
  // Renko bricks carry no day marks, so they go by the day in their date.
  const first = typeof bars[0].dayKey === 'number'
    ? firstBarOfDayOrLater(bars, at.dayNumber)
    : bars.findIndex((bar) => writtenDayNumber(bar) >= at.dayNumber);
  const firstBar = bars[first];
  if (!firstBar || (firstBar.dayKey ?? writtenDayNumber(firstBar)) !== at.dayNumber) return -1;
  return at.momentMs === null ? first : Math.max(first, lastBarAtOrBefore(bars, at.momentMs));
}

interface RemapContext {
  sourceBars: readonly OHLCBar[];
  targetBars: readonly OHLCBar[];
  options: DrawingRemapOptions | undefined;
}

/** The mark to keep on a drawing: stamped from intraday bars or not, and on loaded bars or not. */
function withAnchorMarks(drawing: ChartDrawing, intradayAnchors: boolean, off: boolean): ChartDrawing {
  const { intradayAnchors: _mark, offLoadedBars: _off, ...rest } = drawing;
  return {
    ...rest,
    ...(intradayAnchors ? { intradayAnchors: true } : {}),
    ...(off ? { offLoadedBars: true } : {}),
  } as ChartDrawing;
}

/**
 * Whether the drawing's anchor times count as taken from intraday bars. A
 * drawing that had no times yet takes them from the source bars now, and so
 * takes their kind too.
 */
function anchorKindAfterStamping(drawing: ChartDrawing, hadEveryTimestamp: boolean, context: RemapContext): boolean {
  if (hadEveryTimestamp || !context.sourceBars.length) return drawing.intradayAnchors === true;
  return isIntradayBarSeries(context.sourceBars);
}

function remapPointDrawing(
  drawing: Extract<ChartDrawing, { barIndex: number }>,
  context: RemapContext,
): ChartDrawing {
  const intradayAnchors = anchorKindAfterStamping(drawing, drawing.anchorTimestamp !== undefined, context);
  const anchorTimestamp = drawing.anchorTimestamp ?? getDrawingAnchorTimestamp(context.sourceBars, drawing.barIndex);
  const place = placeAnchor(context.targetBars, anchorTimestamp, drawing.barIndex, intradayAnchors, context.options);
  return withAnchorMarks({ ...drawing, anchorTimestamp, barIndex: place.index } as ChartDrawing, intradayAnchors, place.off);
}

function remapMultiAnchorDrawing(
  drawing: Extract<ChartDrawing, { anchors: { barIndex: number; timestamp?: number }[] }>,
  context: RemapContext,
): ChartDrawing {
  const intradayAnchors = anchorKindAfterStamping(
    drawing,
    drawing.anchors.every((anchor) => anchor.timestamp !== undefined),
    context,
  );
  let off = false;
  const anchors = drawing.anchors.map((anchor) => {
    const timestamp = anchor.timestamp ?? getDrawingAnchorTimestamp(context.sourceBars, anchor.barIndex);
    const place = placeAnchor(context.targetBars, timestamp, anchor.barIndex, intradayAnchors, context.options);
    off = off || place.off;
    return { ...anchor, timestamp, barIndex: place.index };
  });
  return withAnchorMarks({ ...drawing, anchors } as ChartDrawing, intradayAnchors, off);
}

function remapAnchoredDrawing(
  drawing: Extract<ChartDrawing, { startIndex: number }>,
  context: RemapContext,
): ChartDrawing {
  const intradayAnchors = anchorKindAfterStamping(
    drawing,
    drawing.startTimestamp !== undefined && drawing.endTimestamp !== undefined,
    context,
  );
  const startTimestamp = drawing.startTimestamp ?? getDrawingAnchorTimestamp(context.sourceBars, drawing.startIndex);
  const endTimestamp = drawing.endTimestamp ?? getDrawingAnchorTimestamp(context.sourceBars, drawing.endIndex);
  const start = placeAnchor(context.targetBars, startTimestamp, drawing.startIndex, intradayAnchors, context.options);
  const end = placeAnchor(context.targetBars, endTimestamp, drawing.endIndex, intradayAnchors, context.options);
  return withAnchorMarks(
    { ...drawing, startTimestamp, endTimestamp, startIndex: start.index, endIndex: end.index } as ChartDrawing,
    intradayAnchors,
    start.off || end.off,
  );
}

export function remapDrawingsAcrossTimeframe(
  drawings: readonly ChartDrawing[],
  sourceBars: readonly OHLCBar[],
  targetBars: readonly OHLCBar[],
  options?: DrawingRemapOptions,
): ChartDrawing[] {
  if (!drawings.length || !targetBars.length) return [...drawings];
  const context: RemapContext = { sourceBars, targetBars, options };

  return drawings.map((drawing) => {
    if (
      drawing.kind === 'vline' ||
      drawing.kind === 'text' ||
      drawing.kind === 'horizontalRay' ||
      drawing.kind === 'crossLine' ||
      drawing.kind === 'arrowMarker' ||
      drawing.kind === 'arrowUp' ||
      drawing.kind === 'arrowDown'
    ) {
      return remapPointDrawing(drawing, context);
    }

    if ('anchors' in drawing) {
      return remapMultiAnchorDrawing(drawing, context);
    }

    if ('startIndex' in drawing) {
      return remapAnchoredDrawing(drawing, context);
    }

    return drawing;
  });
}
