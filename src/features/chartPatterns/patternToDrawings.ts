import type { ChartDrawing, DrawingAnchor, OHLCBar } from '@/engine/types';
import type { ChartPatternGeometry, ChartPatternLifecycleStage } from '@/features/chartPatterns/types';
import type { PatternOverlayPalette } from '@/features/chartPatterns/overlayPalette';
import {
  resolveMeasuredMoveTarget,
  resolvePatternTriggers,
  shouldDrawPatternZone,
  type PatternLevelInput,
} from '@/features/chartPatterns/overlayLevels';

/**
 * P3 — the chart's pattern list and "Keep as drawing".
 *
 * `buildPatternListRows` gives the figures shown in the pattern list panel;
 * `buildKeptPatternDrawings` turns one recognised pattern into normal, unlocked chart
 * drawings that the user can move, edit and delete, and that are saved with the chart.
 * Breakout and target use the same rules as the overlay (`overlayLevels.ts`), so the list,
 * the overlay and the kept drawings agree. Nothing here changes a scan result.
 */

/** Id prefix of kept pattern drawings; deliberately not a transient `scanner-` prefix. */
export const KEPT_PATTERN_DRAWING_ID_PREFIX = 'pattern-kept:';

export interface PatternFigureSource {
  date: string;
  patternStartDate?: string;
  direction?: 'bullish' | 'bearish' | 'neutral';
  levels: ReadonlyArray<{ label: string; value: number }>;
  geometry?: ChartPatternGeometry;
}

export interface PatternListSource extends PatternFigureSource {
  id: string;
  scannerName: string;
  score?: number;
  lifecycleStage?: ChartPatternLifecycleStage;
}

export interface PatternListRow {
  /** Id of the episode the row stands for. */
  id: string;
  /** Position of the episode in the stepper's (oldest-first) order. */
  episodeIndex: number;
  name: string;
  date: string;
  lifecycleStage?: ChartPatternLifecycleStage;
  score: number | null;
  bars: number | null;
  /** One trigger, or two for a two-sided (neutral) setup. */
  breakout: number[];
  target: number | null;
}

function isPositivePrice(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

/** Index of the bar on `date`, else the first bar after it, else the last bar; -1 with no bars. */
export function findPatternBarIndex(bars: readonly OHLCBar[], date: string): number {
  if (bars.length === 0) return -1;
  const exact = bars.findIndex((bar) => bar.date === date);
  if (exact >= 0) return exact;
  const next = bars.findIndex((bar) => bar.date > date);
  return next >= 0 ? next : bars.length - 1;
}

function levelValue(levels: PatternFigureSource['levels'], label: string): number | undefined {
  const found = levels.find((level) => level.label === label && isPositivePrice(level.value));
  return found ? found.value : undefined;
}

/** Earliest date the pattern's geometry touches, for sources with no `patternStartDate`. */
function earliestGeometryDate(geometry: ChartPatternGeometry | undefined): string | null {
  if (!geometry) return null;
  const dates: string[] = [];
  geometry.zones?.forEach((zone) => dates.push(zone.startDate));
  geometry.trendLines?.forEach((line) => dates.push(line.start.date, line.end.date));
  geometry.pivotMarkers?.forEach((pivot) => dates.push(pivot.date));
  const valid = dates.filter((date) => typeof date === 'string' && date.length > 0).sort();
  return valid[0] ?? null;
}

/** Length of the pattern in bars, first bar to last bar inclusive. */
export function resolvePatternLengthBars(bars: readonly OHLCBar[], source: PatternFigureSource): number | null {
  const startDate = source.patternStartDate ?? earliestGeometryDate(source.geometry);
  if (!startDate || bars.length === 0) return null;
  const startIndex = findPatternBarIndex(bars, startDate);
  const endIndex = findPatternBarIndex(bars, source.date);
  if (startIndex < 0 || endIndex < 0 || endIndex < startIndex) return null;
  return endIndex - startIndex + 1;
}

function levelInputFor(bars: readonly OHLCBar[], source: PatternFigureSource): PatternLevelInput {
  return {
    direction: source.direction,
    breakoutLevel: levelValue(source.levels, 'Breakout'),
    necklineLevel: levelValue(source.levels, 'Neckline'),
    resistanceLevel: levelValue(source.levels, 'Resistance'),
    supportLevel: levelValue(source.levels, 'Support'),
    geometry: source.geometry,
    indexOf: (date) => findPatternBarIndex(bars, date),
    atIndex: Math.max(0, findPatternBarIndex(bars, source.date)),
  };
}

/** Breakout trigger(s) and target, by the overlay's rules; the pattern's own target wins. */
export function resolvePatternFigures(
  bars: readonly OHLCBar[],
  source: PatternFigureSource,
): { breakout: Array<{ side: 'up' | 'down'; price: number }>; target: number | null } {
  if (bars.length === 0) return { breakout: [], target: null };
  const input = levelInputFor(bars, source);
  const breakout = resolvePatternTriggers(input);
  const ownTarget = source.geometry?.targetProjection?.targetPrice;
  const target = isPositivePrice(ownTarget) ? ownTarget : resolveMeasuredMoveTarget(input);
  return { breakout, target };
}

/** Rows for the pattern list, newest first. */
export function buildPatternListRows(
  episodes: readonly PatternListSource[],
  bars: readonly OHLCBar[],
): PatternListRow[] {
  const rows = episodes.map((episode, episodeIndex): PatternListRow => {
    const figures = resolvePatternFigures(bars, episode);
    return {
      id: episode.id,
      episodeIndex,
      name: episode.scannerName,
      date: episode.date,
      ...(episode.lifecycleStage ? { lifecycleStage: episode.lifecycleStage } : {}),
      score: typeof episode.score === 'number' && Number.isFinite(episode.score) ? Math.round(episode.score) : null,
      bars: resolvePatternLengthBars(bars, episode),
      breakout: figures.breakout.map((trigger) => trigger.price),
      target: figures.target,
    };
  });
  return rows.reverse();
}

export interface KeptPatternSource extends PatternFigureSource {
  scannerName: string;
}

export interface KeepPatternOptions {
  /** Unique per keep, so keeping the same pattern twice adds a second set of drawings. */
  idSeed: string;
  palette?: PatternOverlayPalette;
}

function directionColor(direction: KeptPatternSource['direction'], palette?: PatternOverlayPalette): string {
  if (direction === 'bearish') return palette?.bearish ?? '#ff5757';
  if (direction === 'neutral') return palette?.neutral ?? '#f0c34e';
  return palette?.bullish ?? '#20d18b';
}

function buildHeadAndShouldersAnchors(
  bars: readonly OHLCBar[],
  geometry: ChartPatternGeometry,
): DrawingAnchor[] | null {
  if (geometry.family !== 'head-and-shoulders' && geometry.family !== 'complex-head-and-shoulders') return null;
  const find = (...labels: string[]) => geometry.pivotMarkers?.find((pivot) => labels.includes(pivot.label));
  const markers = [find('LS'), find('N1'), find('H', 'Head'), find('N2'), find('RS')];
  if (markers.some((marker) => !marker || !isPositivePrice(marker.price))) return null;
  const anchorAt = (barIndex: number, price: number): DrawingAnchor => {
    const timestamp = bars[barIndex]?.timestamp;
    return typeof timestamp === 'number' ? { barIndex, price, timestamp } : { barIndex, price };
  };
  const anchors = markers.map((marker) => anchorAt(findPatternBarIndex(bars, marker!.date), marker!.price));
  for (let i = 1; i < anchors.length; i += 1) {
    if (!(anchors[i - 1]!.barIndex < anchors[i]!.barIndex)) return null;
  }
  // The drawing tool's two further anchors are Target and Stop, five bars after RS (as on the overlay).
  const projection = geometry.targetProjection;
  if (projection && isPositivePrice(projection.targetPrice) && isPositivePrice(projection.stopLossPrice)) {
    const projectionIndex = anchors[4]!.barIndex + 5;
    anchors.push(anchorAt(projectionIndex, projection.targetPrice), anchorAt(projectionIndex, projection.stopLossPrice));
  }
  return anchors;
}

/**
 * WM01: anchors of the filled W / M for a Double or Triple Top / Bottom:
 * start → pivot → peak → pivot (→ peak → pivot) → end.
 * - start: the highest high (W) or lowest low (M) in the bars before the first pivot,
 *   looking back at most half the gap between the first two pivots;
 * - peaks: the highest high (W) or lowest low (M) strictly between each pair of pivots;
 * - end: the first close beyond the neckline after the last pivot, at the neckline price;
 *   if none up to the detection bar (still developing), the detection bar at its close.
 * Returns null when any point cannot be placed in time order (the generic drawing is used).
 * `geometryToMultiAnchorDrawing` in ChartCanvas.tsx applies the same rules inline.
 */
export function buildReversalShapeAnchors(
  bars: readonly OHLCBar[],
  geometry: ChartPatternGeometry,
  detectionDate: string,
): { kind: 'doubleTopBottomPattern' | 'tripleTopBottomPattern'; anchors: DrawingAnchor[] } | null {
  if (geometry.family !== 'double-top-bottom' && geometry.family !== 'triple-top-bottom') return null;
  const count = geometry.family === 'triple-top-bottom' ? 3 : 2;
  const pivots = (geometry.pivotMarkers ?? []).filter((pivot) => pivot.role !== 'breakout' && (pivot.kind === 'low' || pivot.kind === 'high'));
  if (pivots.length !== count || pivots.some((pivot) => pivot.kind !== pivots[0]!.kind)) return null;
  const isBottom = pivots[0]!.kind === 'low';
  const neckline = geometry.trendLines?.find((line) => line.id === 'confirmation-level')?.start.price;
  if (!isPositivePrice(neckline)) return null;
  if (pivots.some((pivot) => !isPositivePrice(pivot.price))) return null;
  const pivotIdx = pivots.map((pivot) => findPatternBarIndex(bars, pivot.date));
  if (pivotIdx.some((index) => index < 0)) return null;
  for (let i = 1; i < pivotIdx.length; i += 1) {
    if (!(pivotIdx[i - 1]! < pivotIdx[i]!)) return null;
  }
  const lastPivotIdx = pivotIdx[count - 1]!;
  const endLimit = findPatternBarIndex(bars, detectionDate);
  if (endLimit <= lastPivotIdx) return null;
  const priceAt = (index: number): number => (isBottom ? bars[index]!.high : bars[index]!.low);
  const extremeIn = (from: number, to: number): number => {
    let best = -1;
    for (let k = Math.max(0, from); k <= to && k < bars.length; k += 1) {
      const value = priceAt(k);
      if (!Number.isFinite(value)) continue;
      if (best < 0 || (isBottom ? value > priceAt(best) : value < priceAt(best))) best = k;
    }
    return best;
  };
  const anchorAt = (barIndex: number, price: number): DrawingAnchor => {
    const timestamp = bars[barIndex]?.timestamp;
    return typeof timestamp === 'number' ? { barIndex, price, timestamp } : { barIndex, price };
  };
  // VS3: look back at most half the gap between the first two pivots.
  const startIdx = extremeIn(
    pivotIdx[0]! - Math.max(1, Math.floor((pivotIdx[1]! - pivotIdx[0]!) / 2)),
    pivotIdx[0]! - 1,
  );
  if (startIdx < 0) return null;
  const anchors: DrawingAnchor[] = [anchorAt(startIdx, priceAt(startIdx))];
  for (let i = 0; i < count; i += 1) {
    anchors.push(anchorAt(pivotIdx[i]!, pivots[i]!.price));
    if (i < count - 1) {
      const peakIdx = extremeIn(pivotIdx[i]! + 1, pivotIdx[i + 1]! - 1);
      if (peakIdx < 0) return null;
      anchors.push(anchorAt(peakIdx, priceAt(peakIdx)));
    }
  }
  let end = anchorAt(endLimit, bars[endLimit]!.close);
  for (let k = lastPivotIdx + 1; k <= endLimit; k += 1) {
    const close = bars[k]!.close;
    if (Number.isFinite(close) && (isBottom ? close > neckline : close < neckline)) {
      end = anchorAt(k, neckline);
      break;
    }
  }
  if (!Number.isFinite(end.price)) return null;
  anchors.push(end);
  return { kind: count === 3 ? 'tripleTopBottomPattern' : 'doubleTopBottomPattern', anchors };
}

type AnchoredDrawing = Extract<ChartDrawing, { startIndex: number; endIndex: number }>;

function withTimestamps(drawing: AnchoredDrawing, bars: readonly OHLCBar[]): ChartDrawing {
  const startTimestamp = bars[drawing.startIndex]?.timestamp;
  const endTimestamp = bars[drawing.endIndex]?.timestamp;
  return {
    ...drawing,
    ...(typeof startTimestamp === 'number' ? { startTimestamp } : {}),
    ...(typeof endTimestamp === 'number' ? { endTimestamp } : {}),
  };
}

/**
 * Normal, unlocked drawings for one pattern: zones as rectangles, boundary lines and
 * necklines as trend lines or rays (a head-and-shoulders as the Head and Shoulders tool),
 * the breakout level and target as horizontal rays from the pattern's last bar, and the
 * pattern name as a text label. Returns [] when nothing can be placed on `bars`.
 */
export function buildKeptPatternDrawings(
  source: KeptPatternSource,
  bars: readonly OHLCBar[],
  options: KeepPatternOptions,
): ChartDrawing[] {
  if (bars.length === 0) return [];
  const endIndex = findPatternBarIndex(bars, source.date);
  if (endIndex < 0) return [];

  const geometry = source.geometry;
  const prefix = `${KEPT_PATTERN_DRAWING_ID_PREFIX}${options.idSeed}`;
  const color = directionColor(source.direction, options.palette);
  const targetColor = options.palette?.target ?? '#22c55e';
  const drawings: ChartDrawing[] = [];
  const prices: number[] = [];
  let firstIndex = endIndex;
  const noteIndex = (index: number) => {
    if (index >= 0 && index < firstIndex) firstIndex = index;
  };

  const headAndShoulders = geometry ? buildHeadAndShouldersAnchors(bars, geometry) : null;
  const reversalShape = geometry && !headAndShoulders ? buildReversalShapeAnchors(bars, geometry, source.date) : null;

  geometry?.zones?.forEach((zone) => {
    if (!isPositivePrice(zone.low) || !isPositivePrice(zone.high) || !shouldDrawPatternZone(zone, geometry)) return;
    // WM01: the filled W / M replaces the flat base box.
    if (reversalShape && zone.role === 'base') return;
    const startIndex = findPatternBarIndex(bars, zone.startDate);
    const zoneEndIndex = findPatternBarIndex(bars, zone.endDate);
    const low = Math.min(zone.low, zone.high);
    const high = Math.max(zone.low, zone.high);
    const opacity = typeof zone.fillOpacity === 'number' ? zone.fillOpacity : zone.role === 'base' ? 0.12 : 0.1;
    noteIndex(Math.min(startIndex, zoneEndIndex));
    prices.push(high, low);
    drawings.push(
      withTimestamps(
        {
          id: `${prefix}:zone:${zone.id}`,
          kind: 'rect',
          startIndex: Math.min(startIndex, zoneEndIndex),
          startPrice: high,
          endIndex: Math.max(startIndex, zoneEndIndex),
          endPrice: low,
          color,
          lineWidth: 1,
          lineStyle: 'solid',
          locked: false,
          presentation: { fills: { body: { visible: true, color, opacity } } },
        },
        bars,
      ),
    );
  });

  if (headAndShoulders) {
    headAndShoulders.slice(0, 5).forEach((anchor) => {
      noteIndex(anchor.barIndex);
      prices.push(anchor.price);
    });
    drawings.push({
      id: `${prefix}:head-and-shoulders`,
      kind: 'headAndShouldersPattern',
      anchors: headAndShoulders,
      color,
      lineWidth: 1.5,
      lineStyle: 'solid',
      locked: false,
    });
  } else if (reversalShape) {
    reversalShape.anchors.forEach((anchor) => {
      noteIndex(anchor.barIndex);
      prices.push(anchor.price);
    });
    drawings.push({
      id: `${prefix}:reversal-shape`,
      kind: reversalShape.kind,
      anchors: reversalShape.anchors,
      color,
      lineWidth: 1.5,
      lineStyle: 'solid',
      locked: false,
    });
  } else {
    geometry?.trendLines?.forEach((line) => {
      if (!isPositivePrice(line.start.price) || !isPositivePrice(line.end.price)) return;
      const startIndex = findPatternBarIndex(bars, line.start.date);
      const lineEndIndex = findPatternBarIndex(bars, line.end.date);
      if (startIndex === lineEndIndex) return;
      noteIndex(Math.min(startIndex, lineEndIndex));
      prices.push(line.start.price, line.end.price);
      drawings.push(
        withTimestamps(
          {
            id: `${prefix}:line:${line.id}`,
            kind: line.extendRight ? 'ray' : 'trendline',
            startIndex,
            startPrice: line.start.price,
            endIndex: lineEndIndex,
            endPrice: line.end.price,
            color,
            lineWidth: 1.5,
            lineStyle: line.role === 'neckline' || line.role === 'midline' ? 'dashed' : 'solid',
            locked: false,
          },
          bars,
        ),
      );
    });
  }

  const figures = resolvePatternFigures(bars, source);
  // A drawn resistance, support or neckline already marks the breakout, as on the overlay.
  const hasConfirmationLine = Boolean(
    headAndShoulders ||
      reversalShape ||
      geometry?.trendLines?.some(
        (line) => line.role === 'resistance' || line.role === 'support' || line.role === 'neckline',
      ),
  );
  const endTimestamp = bars[endIndex]?.timestamp;
  const rayAt = (id: string, price: number, rayColor: string, lineStyle: 'dashed' | 'dotted'): ChartDrawing => ({
    id,
    kind: 'horizontalRay',
    barIndex: endIndex,
    price,
    ...(typeof endTimestamp === 'number' ? { anchorTimestamp: endTimestamp } : {}),
    color: rayColor,
    lineWidth: 1,
    lineStyle,
    locked: false,
  });
  if (!hasConfirmationLine) {
    figures.breakout.forEach((trigger) => {
      prices.push(trigger.price);
      drawings.push(rayAt(`${prefix}:breakout:${trigger.side}`, trigger.price, color, 'dashed'));
    });
  }
  const hasHeadAndShouldersTarget = Boolean(headAndShoulders && headAndShoulders.length > 5);
  if (figures.target !== null && !hasHeadAndShouldersTarget) {
    drawings.push(rayAt(`${prefix}:target`, figures.target, targetColor, 'dotted'));
  }

  if (drawings.length === 0) return [];

  const top = prices.length > 0 ? Math.max(...prices) : bars[endIndex]!.high;
  const bottom = prices.length > 0 ? Math.min(...prices) : bars[endIndex]!.low;
  const labelTimestamp = bars[firstIndex]?.timestamp;
  drawings.push({
    id: `${prefix}:label`,
    kind: 'text',
    barIndex: firstIndex,
    price: top + Math.max(top - bottom, 0) * 0.06,
    ...(typeof labelTimestamp === 'number' ? { anchorTimestamp: labelTimestamp } : {}),
    text: source.scannerName,
    color,
    fontSize: 12,
    locked: false,
  });
  return drawings;
}
