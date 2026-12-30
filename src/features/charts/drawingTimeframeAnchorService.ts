import {
  findRenkoAnchorIndex,
  isIntradayBarSeries,
  isRenkoAnchorOfTime,
  isRenkoBarSeries,
  renkoAnchorOfBar,
} from '@/engine/drawingAnchorBars';
import type { ChartDrawing, DrawingAnchor, OHLCBar, RenkoDrawingAnchor } from '@/engine/types';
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
  /**
   * True for a change to Renko, back, or of the box size: the same bars stay
   * loaded. A drawing that is hidden because its bars are not loaded then stays
   * hidden on the bricks, and no other one is hidden. A point ahead of the last
   * bar stays as far ahead of it.
   */
  sameLoadedBars?: boolean;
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
 * The points of a drawing after its coordinates were saved in Drawing Properties. A new bar
 * number is kept within the bars, and gives the point the time of that bar. A point whose bar was
 * not changed keeps its own time, which can be more exact than that of the bar shown now, and
 * stays where it is, also when that is ahead of the last bar (the Target and Stop of a Head and
 * Shoulders).
 */
export function applyAnchorCoordinates(
  anchors: readonly DrawingAnchor[],
  coordinates: ReadonlyArray<{ barIndex: number; price: number }>,
  bars: readonly OHLCBar[],
): DrawingAnchor[] {
  return anchors.map((anchor, index) => {
    const { barIndex: typedIndex, price } = coordinates[index];
    if (typedIndex === anchor.barIndex) return { ...anchor, price };
    const barIndex = clampIndex(typedIndex, bars);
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

/**
 * `lastBarAtOrBefore`, but the time of a bar goes to the first brick made from it. That is the
 * same, except for a bar that has only the brick that still forms, whose time is a little later.
 */
function lastBarOrBrickAtOrBefore(bars: readonly OHLCBar[], timestamp: number): number {
  const index = lastBarAtOrBefore(bars, timestamp);
  const madeFromBar = (at: number) => bars[at]?.renkoSourceTimestamp === timestamp;
  return madeFromBar(index + 1) && !madeFromBar(index) ? index + 1 : index;
}

/** The first bar of this trading day or a later one; `bars.length` when every bar is of an earlier day. */
function firstBarOfDayOrLater(
  bars: readonly OHLCBar[],
  dayNumber: number,
  dayOf: (bar: OHLCBar) => number | undefined = (bar) => bar.dayKey,
): number {
  let low = 0;
  let high = bars.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if ((dayOf(bars[mid]) ?? Number.NEGATIVE_INFINITY) < dayNumber) low = mid + 1;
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
 * - Renko bricks follow the same rules. A day or a bar without a brick goes to
 *   the last brick before it.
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
    return { index: Math.max(0, lastBarOrBrickAtOrBefore(bars, searchTime)), off: false };
  }

  if (isMoment) {
    const index = lastBarOrBrickAtOrBefore(bars, time);
    return index < 0 ? { index: 0, off: true } : { index, off: false };
  }

  const lastIndex = bars.length - 1;
  const tradingDayOf = options?.tradingDayOf;
  if (options?.sameLoadedBars && tradingDayOf && isRenkoBarSeries(bars)) {
    // Bricks carry no day marks, so ask for the trading day of the bar each was made from.
    const dayOf = (brick: OHLCBar) => tradingDayOf(brick.renkoSourceTimestamp ?? brick.timestamp);
    const day = pcDayNumber(time);
    const first = firstBarOfDayOrLater(bars, day, dayOf);
    const onDay = first <= lastIndex && dayOf(bars[first]) === day;
    return { index: onDay ? first : Math.max(0, first - 1), off: false };
  }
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
function withAnchorMarks(
  drawing: ChartDrawing,
  intradayAnchors: boolean,
  placedOff: boolean,
  { targetBars, options }: RemapContext,
): ChartDrawing {
  const { intradayAnchors: _mark, offLoadedBars, ...rest } = drawing;
  // Bricks do not tell which bars are loaded: a loaded bar can have no brick.
  const off = options?.sameLoadedBars && isRenkoBarSeries(targetBars) ? offLoadedBars === true : placedOff;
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

interface AnchorPoint {
  barIndex: number;
  timestamp: number | undefined;
  renkoAnchor: RenkoDrawingAnchor | undefined;
}

interface PlacedPoint extends AnchorPoint {
  off: boolean;
}

/**
 * The brick a point was put on, for as long as the time of the point is the time of that brick.
 * A point that has only the time of its brick gets it here, while the bricks are at hand.
 */
function brickOfPoint(
  { barIndex, renkoAnchor }: AnchorPoint,
  timestamp: number | undefined,
  sourceBars: readonly OHLCBar[],
): RenkoDrawingAnchor | undefined {
  if (renkoAnchor && isRenkoAnchorOfTime(renkoAnchor, timestamp)) return renkoAnchor;
  const bar = sourceBars[barIndex];
  const hasBrickTime = bar?.renkoSourceTimestamp !== undefined
    && bar.timestamp === timestamp
    && bar.timestamp !== bar.renkoSourceTimestamp;
  return hasBrickTime ? renkoAnchorOfBar(bar) : undefined;
}

/**
 * The bar of the target chart for one point. A point that was put on a brick finds that brick
 * again. On bars that are no bricks it goes by the time of the bar the brick was made from: the
 * time of the brick itself is a few milliseconds later and would be taken for a moment of a day.
 */
function placePoint(point: AnchorPoint, intradayAnchors: boolean, context: RemapContext): PlacedPoint {
  const { sourceBars, targetBars, options } = context;
  const timestamp = point.timestamp ?? getDrawingAnchorTimestamp(sourceBars, point.barIndex);

  // Ahead of the last bar, and not a bar number left over from other bars.
  const lastBar = sourceBars[sourceBars.length - 1];
  const barsAhead = point.barIndex - (sourceBars.length - 1);
  if (options?.sameLoadedBars && lastBar && barsAhead > 0 && (timestamp ?? 0) >= (lastBar.renkoSourceTimestamp ?? lastBar.timestamp)) {
    return { ...point, barIndex: targetBars.length - 1 + barsAhead, off: false };
  }

  const renkoAnchor = brickOfPoint(point, timestamp, sourceBars);
  const brickIndex = renkoAnchor && isRenkoBarSeries(targetBars) ? findRenkoAnchorIndex(targetBars, renkoAnchor) : -1;
  if (brickIndex >= 0) return { barIndex: brickIndex, timestamp, renkoAnchor, off: false };
  const place = placeAnchor(targetBars, renkoAnchor?.sourceTimestamp ?? timestamp, point.barIndex, intradayAnchors, options);
  return { barIndex: place.index, timestamp, renkoAnchor, off: place.off };
}

function remapPointDrawing(
  drawing: Extract<ChartDrawing, { barIndex: number }>,
  context: RemapContext,
): ChartDrawing {
  const intradayAnchors = anchorKindAfterStamping(drawing, drawing.anchorTimestamp !== undefined, context);
  const { barIndex, timestamp, renkoAnchor, off } = placePoint(
    { barIndex: drawing.barIndex, timestamp: drawing.anchorTimestamp, renkoAnchor: drawing.renkoAnchor },
    intradayAnchors,
    context,
  );
  return withAnchorMarks(
    { ...drawing, barIndex, anchorTimestamp: timestamp, renkoAnchor } as ChartDrawing,
    intradayAnchors,
    off,
    context,
  );
}

function remapMultiAnchorDrawing(
  drawing: Extract<ChartDrawing, { anchors: DrawingAnchor[] }>,
  context: RemapContext,
): ChartDrawing {
  const intradayAnchors = anchorKindAfterStamping(
    drawing,
    drawing.anchors.every((anchor) => anchor.timestamp !== undefined),
    context,
  );
  let anyOff = false;
  const anchors = drawing.anchors.map((anchor) => {
    const { off, ...place } = placePoint(
      { barIndex: anchor.barIndex, timestamp: anchor.timestamp, renkoAnchor: anchor.renkoAnchor },
      intradayAnchors,
      context,
    );
    anyOff = anyOff || off;
    return { ...anchor, ...place };
  });
  return withAnchorMarks({ ...drawing, anchors } as ChartDrawing, intradayAnchors, anyOff, context);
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
  const start = placePoint(
    { barIndex: drawing.startIndex, timestamp: drawing.startTimestamp, renkoAnchor: drawing.startRenkoAnchor },
    intradayAnchors,
    context,
  );
  const end = placePoint(
    { barIndex: drawing.endIndex, timestamp: drawing.endTimestamp, renkoAnchor: drawing.endRenkoAnchor },
    intradayAnchors,
    context,
  );
  return withAnchorMarks(
    {
      ...drawing,
      startIndex: start.barIndex,
      startTimestamp: start.timestamp,
      startRenkoAnchor: start.renkoAnchor,
      endIndex: end.barIndex,
      endTimestamp: end.timestamp,
      endRenkoAnchor: end.renkoAnchor,
    } as ChartDrawing,
    intradayAnchors,
    start.off || end.off,
    context,
  );
}

/**
 * The drawings on the bars of the target chart, after a change of the time frame, of the
 * symbol, or to and from Renko (`sameLoadedBars`).
 */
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
