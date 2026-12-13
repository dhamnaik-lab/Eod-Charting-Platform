import { sortToolbarChartPatternResults } from '@/features/chartPatterns/evaluation';
import type { EodBar, ScannerResult } from '@/features/scanner/types';

/**
 * ACP-04B — Nest-aware intelligent overlap resolution.
 *
 * Unlike blunt 12-bar family suppression, this resolver evaluates:
 * 1. Time-span IoU (Jaccard overlap) and span ratio between candidate structures.
 * 2. Price-envelope overlap and shared swing pivots.
 * 3. Signal direction compatibility (sequential opposite-direction turns are preserved).
 * 4. Nested formations: when a smaller pattern sits inside a much larger parent
 *    (`spanRatio <= nestedMaxRatio`, e.g., a Small Bull Flag inside a Large Rising Channel)
 *    with a different `scannerId`, BOTH patterns are preserved.
 */

export interface OverlapResolutionOptions {
  avoidOverlap: boolean;
  /** Maximum `minSpan / maxSpan` treated as a nested child-inside-parent formation. */
  nestedMaxRatio?: number;
  /** Minimum time Jaccard overlap (IoU) for same-scale duplicate suppression. */
  minTimeIoU?: number;
  /** Minimum price-range overlap for same-scale duplicate suppression. */
  minPriceOverlap?: number;
  /** Minimum shared-pivot ratio for same-scale duplicate suppression. */
  minSharedPivotRatio?: number;
}

interface PatternBounds {
  result: ScannerResult;
  startIndex: number;
  endIndex: number;
  spanBars: number;
  low: number;
  high: number;
  pivotKeys: Set<string>;
  rankScore: number;
  geometryRank: number;
}

export function resolveOverlappingChartPatterns(
  results: readonly ScannerResult[],
  bars: readonly EodBar[],
  options: OverlapResolutionOptions,
): ScannerResult[] {
  if (!options.avoidOverlap || results.length <= 1) {
    return sortToolbarChartPatternResults([...results]);
  }

  const nestedMaxRatio = options.nestedMaxRatio ?? 0.45;
  const minTimeIoU = options.minTimeIoU ?? 0.55;
  const minPriceOverlap = options.minPriceOverlap ?? 0.50;
  const minSharedPivotRatio = options.minSharedPivotRatio ?? 0.50;

  const barIndexByDate = new Map<string, number>();
  for (let i = 0; i < bars.length; i += 1) {
    const date = bars[i]!.date;
    if (!barIndexByDate.has(date)) {
      barIndexByDate.set(date, i);
    }
  }

  const candidates = results
    .map((result) => extractPatternBounds(result, barIndexByDate, bars))
    .sort((a, b) => {
      const scoreDelta = b.rankScore - a.rankScore;
      if (scoreDelta !== 0) return scoreDelta;
      const geoDelta = b.geometryRank - a.geometryRank;
      if (geoDelta !== 0) return geoDelta;
      const dateDelta = b.result.date.localeCompare(a.result.date);
      if (dateDelta !== 0) return dateDelta;
      return a.result.scannerId.localeCompare(b.result.scannerId);
    });

  const accepted: PatternBounds[] = [];

  for (const candidate of candidates) {
    const conflicts = accepted.some((existing) =>
      arePatternsConflictingDuplicates(existing, candidate, {
        nestedMaxRatio,
        minTimeIoU,
        minPriceOverlap,
        minSharedPivotRatio,
      }),
    );
    if (!conflicts) {
      accepted.push(candidate);
    }
  }

  return sortToolbarChartPatternResults(accepted.map((item) => item.result));
}

function arePatternsConflictingDuplicates(
  a: PatternBounds,
  b: PatternBounds,
  thresholds: {
    nestedMaxRatio: number;
    minTimeIoU: number;
    minPriceOverlap: number;
    minSharedPivotRatio: number;
  },
): boolean {
  const interStart = Math.max(a.startIndex, b.startIndex);
  const interEnd = Math.min(a.endIndex, b.endIndex);
  if (interEnd < interStart) return false;

  const interBars = interEnd - interStart + 1;
  const unionBars = Math.max(a.endIndex, b.endIndex) - Math.min(a.startIndex, b.startIndex) + 1;
  const minSpan = Math.min(a.spanBars, b.spanBars);
  const maxSpan = Math.max(a.spanBars, b.spanBars);
  const spanRatio = maxSpan > 0 ? minSpan / maxSpan : 1;
  const timeIoU = unionBars > 0 ? interBars / unionBars : 0;
  const containment = minSpan > 0 ? interBars / minSpan : 0;

  // Same detector overlapping itself over the same structure is always a duplicate.
  if (a.result.scannerId === b.result.scannerId && (timeIoU >= 0.45 || containment >= 0.65)) {
    return true;
  }

  // Nested formation preservation: a small pattern inside a much larger parent
  // (e.g., Small Bull Flag inside a Large Rising Channel) is preserved.
  if (spanRatio <= thresholds.nestedMaxRatio) {
    return false;
  }

  // Opposite directional turns (e.g., bullish Double Bottom leading into a later
  // bearish Head & Shoulders) are distinct sequential market events, not duplicates.
  if (
    a.result.direction &&
    b.result.direction &&
    a.result.direction !== 'neutral' &&
    b.result.direction !== 'neutral' &&
    a.result.direction !== b.result.direction
  ) {
    return false;
  }

  const priceOverlap = computePriceOverlap(a, b);
  if (timeIoU >= thresholds.minTimeIoU && priceOverlap >= thresholds.minPriceOverlap) {
    return true;
  }

  const sharedPivotRatio = computeSharedPivotRatio(a.pivotKeys, b.pivotKeys);
  if (timeIoU >= 0.45 && sharedPivotRatio >= thresholds.minSharedPivotRatio) {
    return true;
  }

  return false;
}

function computePriceOverlap(a: PatternBounds, b: PatternBounds): number {
  const interLow = Math.max(a.low, b.low);
  const interHigh = Math.min(a.high, b.high);
  if (interHigh <= interLow) return 0;
  const minHeight = Math.min(a.high - a.low, b.high - b.low);
  if (minHeight <= 0) return 1;
  return (interHigh - interLow) / minHeight;
}

function computeSharedPivotRatio(a: Set<string>, b: Set<string>): number {
  const minCount = Math.min(a.size, b.size);
  if (minCount === 0) return 0;
  let shared = 0;
  for (const key of a) {
    if (b.has(key)) shared += 1;
  }
  return shared / minCount;
}

function extractPatternBounds(
  result: ScannerResult,
  barIndexByDate: Map<string, number>,
  bars: readonly EodBar[],
): PatternBounds {
  const lookupIndex = (date: string | undefined): number => {
    if (!date) return -1;
    const exact = barIndexByDate.get(date);
    if (exact !== undefined) return exact;
    for (let i = 0; i < bars.length; i += 1) {
      if (bars[i]!.date >= date) return i;
    }
    return bars.length - 1;
  };

  const endIndex = Math.max(0, lookupIndex(result.date));
  const pattern = result.chartPattern;

  const candidateStarts: number[] = [];
  if (pattern?.patternStartDate) {
    const idx = lookupIndex(pattern.patternStartDate);
    if (idx >= 0) candidateStarts.push(idx);
  }
  const pivotKeys = new Set<string>();
  const prices: number[] = [];

  if (pattern?.pivots) {
    for (const pivot of pattern.pivots) {
      const idx = lookupIndex(pivot.date);
      if (idx >= 0) candidateStarts.push(idx);
      pivotKeys.add(`${pivot.date}:${pivot.kind}`);
      if (Number.isFinite(pivot.price)) prices.push(pivot.price);
    }
  }
  if (pattern?.geometry?.pivotMarkers) {
    for (const marker of pattern.geometry.pivotMarkers) {
      const idx = lookupIndex(marker.date);
      if (idx >= 0) candidateStarts.push(idx);
      pivotKeys.add(`${marker.date}:${marker.kind}`);
      if (Number.isFinite(marker.price)) prices.push(marker.price);
    }
  }
  if (pattern?.geometry?.trendLines) {
    for (const line of pattern.geometry.trendLines) {
      const sIdx = lookupIndex(line.start.date);
      if (sIdx >= 0) candidateStarts.push(sIdx);
      if (Number.isFinite(line.start.price)) prices.push(line.start.price);
      if (Number.isFinite(line.end.price)) prices.push(line.end.price);
    }
  }
  if (pattern?.geometry?.zones) {
    for (const zone of pattern.geometry.zones) {
      const sIdx = lookupIndex(zone.startDate);
      if (sIdx >= 0) candidateStarts.push(sIdx);
      if (Number.isFinite(zone.low)) prices.push(zone.low);
      if (Number.isFinite(zone.high)) prices.push(zone.high);
    }
  }
  for (const level of [
    pattern?.breakoutLevel,
    pattern?.supportLevel,
    pattern?.resistanceLevel,
    pattern?.necklineLevel,
  ]) {
    if (typeof level === 'number' && Number.isFinite(level)) {
      prices.push(level);
    }
  }

  const startIndex =
    candidateStarts.length > 0
      ? Math.min(endIndex, Math.min(...candidateStarts))
      : Math.max(0, endIndex - (pattern?.patternSpanBars ? pattern.patternSpanBars - 1 : 10));

  let low = prices.length > 0 ? Math.min(...prices) : Infinity;
  let high = prices.length > 0 ? Math.max(...prices) : -Infinity;
  if (!Number.isFinite(low) || !Number.isFinite(high) || high <= low) {
    for (let i = startIndex; i <= Math.min(endIndex, bars.length - 1); i += 1) {
      const bar = bars[i]!;
      if (bar.low < low) low = bar.low;
      if (bar.high > high) high = bar.high;
    }
  }
  if (!Number.isFinite(low) || !Number.isFinite(high)) {
    low = 0;
    high = 1;
  }

  const trendLineCount = pattern?.geometry?.trendLines?.length ?? 0;
  const zoneCount = pattern?.geometry?.zones?.length ?? 0;
  const geometryRank =
    trendLineCount >= 2 ? 4 : trendLineCount === 1 ? 3 : zoneCount > 0 ? 2 : pivotKeys.size > 0 ? 1 : 0;

  return {
    result,
    startIndex,
    endIndex,
    spanBars: Math.max(1, endIndex - startIndex + 1),
    low,
    high,
    pivotKeys,
    rankScore: pattern?.qualityScore ?? result.score ?? pattern?.confidence ?? 0,
    geometryRank,
  };
}
