import { candleRange, computeAtrAt } from '@/features/chartPatterns/primitives';
import type {
  ChartPatternGeometryTrendLine,
  ChartPatternQualityBreakdown,
  ChartPatternScale,
} from '@/features/chartPatterns/types';
import type { EodBar, ScannerResult } from '@/features/scanner/types';

/**
 * ACP-04A — Strictly causal 7-component dynamic pattern quality scoring & 5-tier scale
 * classification.
 *
 * Causality guarantee: every calculation slices `bars` to `<= result.date` before
 * inspecting prices, ATR, pivots, or volume. Future bars after `result.date` can never
 * affect a historical pattern's `qualityScore`, `qualityBreakdown`, or `patternScale`.
 *
 * Note: `qualityScore` (0–100) measures structural cleanliness and confirmation strength.
 * It is NOT a calibrated statistical win probability.
 */

export const CHART_PATTERN_QUALITY_WEIGHTS = {
  geometry: 0.25,
  pivotTouches: 0.15,
  trendlineFit: 0.15,
  volumeBehavior: 0.15,
  priorTrend: 0.10,
  proportions: 0.10,
  breakoutStrength: 0.10,
} as const;

export function classifyChartPatternScale(spanBars: number): ChartPatternScale {
  if (spanBars <= 20) return 'micro';
  if (spanBars <= 50) return 'small';
  if (spanBars <= 120) return 'medium';
  if (spanBars <= 250) return 'large';
  return 'major';
}

export interface PatternBarSpan {
  startIndex: number;
  endIndex: number;
  spanBars: number;
}

export function resolvePatternBarSpan(
  bars: readonly EodBar[],
  result: ScannerResult,
): PatternBarSpan | null {
  if (bars.length === 0) return null;

  let endIndex = -1;
  for (let i = bars.length - 1; i >= 0; i -= 1) {
    if (bars[i]!.date === result.date) {
      endIndex = i;
      break;
    }
    if (bars[i]!.date < result.date) {
      endIndex = i;
      break;
    }
  }
  if (endIndex < 0) return null;

  // Strictly causal prefix: nothing after `endIndex` is ever inspected.
  const causalBars = bars.slice(0, endIndex + 1);
  const candidateDates: string[] = [];
  const pattern = result.chartPattern;
  if (pattern?.patternStartDate) candidateDates.push(pattern.patternStartDate);
  if (pattern?.pivots) {
    for (const pivot of pattern.pivots) {
      if (pivot.date) candidateDates.push(pivot.date);
    }
  }
  if (pattern?.geometry?.trendLines) {
    for (const line of pattern.geometry.trendLines) {
      if (line.start.date) candidateDates.push(line.start.date);
    }
  }
  if (pattern?.geometry?.zones) {
    for (const zone of pattern.geometry.zones) {
      if (zone.startDate) candidateDates.push(zone.startDate);
    }
  }
  if (pattern?.geometry?.pivotMarkers) {
    for (const marker of pattern.geometry.pivotMarkers) {
      if (marker.date) candidateDates.push(marker.date);
    }
  }

  let earliestIndex = endIndex;
  let foundStart = false;
  for (const date of candidateDates) {
    if (date > causalBars[endIndex]!.date) continue;
    const idx = findDateIndexOnOrAfter(causalBars, date);
    if (idx >= 0 && idx <= endIndex) {
      if (!foundStart || idx < earliestIndex) {
        earliestIndex = idx;
        foundStart = true;
      }
    }
  }

  const startIndex = foundStart
    ? earliestIndex
    : Math.max(0, endIndex - (pattern?.family === 'gap' ? 5 : 19));
  return {
    startIndex,
    endIndex,
    spanBars: Math.max(1, endIndex - startIndex + 1),
  };
}

export function scoreChartPatternResult(
  result: ScannerResult,
  bars: readonly EodBar[],
): ScannerResult {
  const pattern = result.chartPattern;
  if (!pattern) return result;

  const span = resolvePatternBarSpan(bars, result);
  if (!span) {
    const fallback = clampScore(result.score ?? pattern.confidence ?? 60);
    return {
      ...result,
      score: fallback,
      chartPattern: {
        ...pattern,
        qualityScore: fallback,
        patternScale: pattern.patternScale ?? 'micro',
        patternSpanBars: pattern.patternSpanBars ?? 1,
      },
    };
  }

  // Strictly causal view: no bar beyond `span.endIndex` is passed to any scorer.
  const causalBars = bars.slice(0, span.endIndex + 1);
  const patternBars = causalBars.slice(span.startIndex, span.endIndex + 1);
  const atr = resolveAtr(causalBars, span.endIndex, patternBars);

  const geometry = scoreGeometryAndContainment(result, causalBars, span, atr);
  const pivotTouches = scorePivotTouches(result, causalBars, span, atr);
  const trendlineFit = scoreTrendlineAccuracy(result, causalBars, span, atr);
  const volumeBehavior = scoreVolumeBehavior(causalBars, span);
  const priorTrend = scorePriorTrend(result, causalBars, span);
  const proportions = scoreProportions(result, patternBars, span.spanBars, atr);
  const breakoutStrength = scoreBreakoutConfirmation(result, causalBars, span, atr);

  const qualityBreakdown: ChartPatternQualityBreakdown = {
    geometry,
    pivotTouches,
    trendlineFit,
    volumeBehavior,
    priorTrend,
    proportions,
    breakoutStrength,
  };

  const weighted =
    geometry * CHART_PATTERN_QUALITY_WEIGHTS.geometry +
    pivotTouches * CHART_PATTERN_QUALITY_WEIGHTS.pivotTouches +
    trendlineFit * CHART_PATTERN_QUALITY_WEIGHTS.trendlineFit +
    volumeBehavior * CHART_PATTERN_QUALITY_WEIGHTS.volumeBehavior +
    priorTrend * CHART_PATTERN_QUALITY_WEIGHTS.priorTrend +
    proportions * CHART_PATTERN_QUALITY_WEIGHTS.proportions +
    breakoutStrength * CHART_PATTERN_QUALITY_WEIGHTS.breakoutStrength;

  const qualityScore = clampScore(weighted);
  const patternScale = classifyChartPatternScale(span.spanBars);

  return {
    ...result,
    score: qualityScore,
    chartPattern: {
      ...pattern,
      qualityScore,
      qualityBreakdown,
      patternScale,
      patternSpanBars: span.spanBars,
    },
  };
}

export function enrichChartPatternResults(
  results: readonly ScannerResult[],
  bars: readonly EodBar[],
): ScannerResult[] {
  return results.map((result) => scoreChartPatternResult(result, bars));
}

function scoreGeometryAndContainment(
  result: ScannerResult,
  causalBars: readonly EodBar[],
  span: PatternBarSpan,
  atr: number,
): number {
  const geometry = result.chartPattern?.geometry;
  if (!geometry) return 45;

  const trendCount = geometry.trendLines?.length ?? 0;
  const zoneCount = geometry.zones?.length ?? 0;
  const pivotCount = (geometry.pivotMarkers?.length ?? 0) + (result.chartPattern?.pivots?.length ?? 0);
  const hasTarget = Boolean(geometry.targetProjection);

  let completeness = 45;
  if (trendCount >= 2) completeness = 92;
  else if (trendCount === 1 && pivotCount >= 2) completeness = 85;
  else if (trendCount === 1 || zoneCount >= 1) completeness = 76;
  else if (pivotCount >= 2) completeness = 70;
  if (hasTarget) completeness = Math.min(100, completeness + 6);

  // Interior candle containment (excluding final breakout bar)
  const interiorEnd = Math.max(span.startIndex, span.endIndex - 1);
  if (interiorEnd <= span.startIndex) {
    return clampScore(completeness);
  }

  const lines = resolveIndexedLines(geometry.trendLines ?? [], causalBars);
  const upperBound = resolveUpperBoundaryFn(lines, result);
  const lowerBound = resolveLowerBoundaryFn(lines, result);
  if (!upperBound && !lowerBound) {
    return clampScore(completeness);
  }

  const tolerance = Math.max(atr * 0.5, 1e-6);
  let total = 0;
  let contained = 0;
  for (let i = span.startIndex; i <= interiorEnd; i += 1) {
    const bar = causalBars[i]!;
    total += 1;
    const upper = upperBound ? upperBound(i) : Infinity;
    const lower = lowerBound ? lowerBound(i) : -Infinity;
    if (bar.close <= upper + tolerance && bar.close >= lower - tolerance) {
      contained += 1;
    }
  }
  const containmentRatio = total > 0 ? contained / total : 0.7;
  const containmentScore = 25 + containmentRatio * 75;
  return clampScore(completeness * 0.45 + containmentScore * 0.55);
}

function scorePivotTouches(
  result: ScannerResult,
  causalBars: readonly EodBar[],
  span: PatternBarSpan,
  atr: number,
): number {
  const pattern = result.chartPattern;
  if (!pattern) return 50;

  const explicitPivots = Math.max(
    pattern.pivots?.length ?? 0,
    pattern.geometry?.pivotMarkers?.length ?? 0,
  );
  const lines = resolveIndexedLines(pattern.geometry?.trendLines ?? [], causalBars);
  let boundaryTouches = 0;
  const interiorEnd = Math.max(span.startIndex, span.endIndex - 1);

  if (lines.length > 0) {
    for (const line of lines) {
      if (line.role === 'pole') continue;
      let lastTouch = -3;
      const lineStart = Math.max(span.startIndex, Math.min(line.startIndex, line.endIndex));
      const lineEnd = Math.min(interiorEnd, Math.max(line.startIndex, line.endIndex));
      for (let i = lineStart; i <= lineEnd; i += 1) {
        const bar = causalBars[i]!;
        const expected = interpolateLine(line, i);
        const tol = Math.max(atr * 0.45, Math.abs(expected) * 0.015);
        const touched =
          line.role === 'upper' || line.role === 'resistance'
            ? Math.abs(bar.high - expected) <= tol
            : line.role === 'lower' || line.role === 'support'
              ? Math.abs(bar.low - expected) <= tol
              : Math.abs(bar.high - expected) <= tol || Math.abs(bar.low - expected) <= tol;
        if (touched && i - lastTouch >= 2) {
          boundaryTouches += 1;
          lastTouch = i;
        }
      }
    }
  } else {
    const levels = [pattern.resistanceLevel, pattern.supportLevel, pattern.necklineLevel].filter(
      (v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0,
    );
    for (const level of levels) {
      let lastTouch = -3;
      const tol = Math.max(atr * 0.45, level * 0.015);
      for (let i = span.startIndex; i <= interiorEnd; i += 1) {
        const bar = causalBars[i]!;
        if ((Math.abs(bar.high - level) <= tol || Math.abs(bar.low - level) <= tol) && i - lastTouch >= 2) {
          boundaryTouches += 1;
          lastTouch = i;
        }
      }
    }
  }

  const effectiveTouches = Math.max(explicitPivots, boundaryTouches);
  if (effectiveTouches >= 6) return 98;
  if (effectiveTouches === 5) return 92;
  if (effectiveTouches === 4) return 84;
  if (effectiveTouches === 3) return 72;
  if (effectiveTouches === 2) return 58;
  if (effectiveTouches === 1) return 44;
  return 35;
}

function scoreTrendlineAccuracy(
  result: ScannerResult,
  causalBars: readonly EodBar[],
  span: PatternBarSpan,
  atr: number,
): number {
  const pattern = result.chartPattern;
  if (!pattern) return 55;
  const lines = resolveIndexedLines(pattern.geometry?.trendLines ?? [], causalBars).filter(
    (line) => line.role !== 'pole' && line.endIndex > line.startIndex,
  );

  if (lines.length === 0) {
    if (pattern.geometry?.zones && pattern.geometry.zones.length > 0) {
      const zone = pattern.geometry.zones[0]!;
      const zoneHeight = Math.abs(zone.high - zone.low);
      if (zoneHeight > 0 && atr > 0) {
        const ratio = zoneHeight / atr;
        return clampScore(ratio >= 1.5 && ratio <= 15 ? 74 : 58);
      }
    }
    return 60;
  }

  let totalScore = 0;
  for (const line of lines) {
    const segStart = Math.max(span.startIndex, line.startIndex);
    const segEnd = Math.min(Math.max(span.startIndex, span.endIndex - 1), line.endIndex);
    if (segEnd <= segStart) {
      totalScore += 65;
      continue;
    }
    let violations = 0;
    let total = 0;
    let sumExcessAtr = 0;
    const tol = Math.max(atr * 0.25, 1e-6);
    for (let i = segStart; i <= segEnd; i += 1) {
      const bar = causalBars[i]!;
      const expected = interpolateLine(line, i);
      total += 1;
      if (line.role === 'upper' || line.role === 'resistance') {
        const excess = bar.close - expected;
        if (excess > tol) {
          violations += 1;
          sumExcessAtr += excess / Math.max(atr, 1e-6);
        }
      } else if (line.role === 'lower' || line.role === 'support') {
        const excess = expected - bar.close;
        if (excess > tol) {
          violations += 1;
          sumExcessAtr += excess / Math.max(atr, 1e-6);
        }
      }
    }
    const cleanFraction = total > 0 ? 1 - violations / total : 0.7;
    const avgPenalty = total > 0 ? Math.min(30, (sumExcessAtr / total) * 20) : 0;
    totalScore += clampScore(35 + cleanFraction * 63 - avgPenalty);
  }

  const avgLineScore = totalScore / lines.length;
  const dualBoundaryBonus = lines.length >= 2 ? 6 : 0;
  return clampScore(avgLineScore + dualBoundaryBonus);
}

function scoreVolumeBehavior(
  causalBars: readonly EodBar[],
  span: PatternBarSpan,
): number {
  const baseBars = causalBars.slice(span.startIndex, span.endIndex);
  const breakoutBar = causalBars[span.endIndex]!;
  if (baseBars.length === 0) return 60;

  const avgBaseVol = baseBars.reduce((sum, b) => sum + Math.max(0, b.volume), 0) / baseBars.length;
  if (avgBaseVol <= 0) {
    // Indices or zero-volume symbols receive a neutral score rather than a penalty.
    return 60;
  }

  const breakoutRatio = Math.max(0, breakoutBar.volume) / avgBaseVol;
  let score: number;
  if (breakoutRatio >= 2.0) score = 95;
  else if (breakoutRatio >= 1.5) score = 86;
  else if (breakoutRatio >= 1.2) score = 75;
  else if (breakoutRatio >= 0.9) score = 62;
  else if (breakoutRatio >= 0.6) score = 48;
  else score = 36;

  // Reward volume dry-up in the second half of consolidation
  if (baseBars.length >= 6) {
    const mid = Math.floor(baseBars.length / 2);
    const firstHalfVol = baseBars.slice(0, mid).reduce((s, b) => s + Math.max(0, b.volume), 0) / mid;
    const secondHalfVol =
      baseBars.slice(mid).reduce((s, b) => s + Math.max(0, b.volume), 0) / (baseBars.length - mid);
    if (firstHalfVol > 0 && secondHalfVol <= firstHalfVol * 0.85) {
      score += 8;
    }
  }

  return clampScore(score);
}

function scorePriorTrend(
  result: ScannerResult,
  causalBars: readonly EodBar[],
  span: PatternBarSpan,
): number {
  const pattern = result.chartPattern;
  if (!pattern || pattern.family === 'gap' || pattern.family === 'neutral-bilateral') {
    return 65;
  }
  const lookback = Math.min(40, Math.max(10, Math.round(span.spanBars * 0.75)));
  const priorStart = Math.max(0, span.startIndex - lookback);
  if (span.startIndex - priorStart < 4) {
    return 62;
  }
  const firstClose = causalBars[priorStart]!.close;
  const endClose = causalBars[span.startIndex]!.close;
  if (firstClose <= 0) return 62;
  const movePct = ((endClose - firstClose) / firstClose) * 100;

  // Bullish reversal wants a prior downtrend; bearish reversal wants a prior uptrend.
  // Bullish continuation wants a prior uptrend; bearish continuation wants a prior downtrend.
  const expectsUpPrior =
    (pattern.family === 'reversal' && result.direction === 'bearish') ||
    (pattern.family === 'continuation' && result.direction === 'bullish');
  const alignedMove = expectsUpPrior ? movePct : -movePct;

  if (alignedMove >= 15) return 96;
  if (alignedMove >= 8) return 85;
  if (alignedMove >= 4) return 74;
  if (alignedMove >= 0) return 60;
  if (alignedMove >= -5) return 45;
  return 32;
}

function scoreProportions(
  result: ScannerResult,
  patternBars: readonly EodBar[],
  spanBars: number,
  atr: number,
): number {
  const family = result.chartPattern?.family;
  let durationScore: number;
  if (family === 'gap') {
    durationScore = 75;
  } else if (spanBars >= 15 && spanBars <= 140) {
    durationScore = 90;
  } else if (spanBars >= 8 && spanBars <= 220) {
    durationScore = 76;
  } else if (spanBars >= 5) {
    durationScore = 62;
  } else {
    durationScore = 45;
  }

  let high = -Infinity;
  let low = Infinity;
  for (const bar of patternBars) {
    if (bar.high > high) high = bar.high;
    if (bar.low < low) low = bar.low;
  }
  const height = high > low ? high - low : 0;
  let heightScore = 70;
  if (atr > 0 && height > 0) {
    const heightAtrs = height / atr;
    if (heightAtrs >= 3 && heightAtrs <= 18) heightScore = 90;
    else if (heightAtrs >= 2 && heightAtrs <= 28) heightScore = 74;
    else if (heightAtrs >= 1.2) heightScore = 58;
    else heightScore = 40;
  }

  return clampScore(durationScore * 0.5 + heightScore * 0.5);
}

function scoreBreakoutConfirmation(
  result: ScannerResult,
  causalBars: readonly EodBar[],
  span: PatternBarSpan,
  atr: number,
): number {
  const pattern = result.chartPattern;
  const bar = causalBars[span.endIndex]!;
  if (!pattern) return 60;

  if (result.direction === 'neutral' || (!pattern.breakoutLevel && !pattern.necklineLevel)) {
    return 65;
  }

  const level = pattern.breakoutLevel ?? pattern.necklineLevel!;
  const isBearish = result.direction === 'bearish';
  const clearance = isBearish ? level - bar.close : bar.close - level;
  const clearanceAtrs = atr > 0 ? clearance / atr : 0;

  let clearanceScore: number;
  if (clearanceAtrs >= 1.0) clearanceScore = 95;
  else if (clearanceAtrs >= 0.45) clearanceScore = 84;
  else if (clearanceAtrs >= 0.15) clearanceScore = 72;
  else if (clearanceAtrs > 0) clearanceScore = 60;
  else clearanceScore = 40;

  const range = candleRange(bar);
  const signedBody = isBearish ? bar.open - bar.close : bar.close - bar.open;
  const bodyRatio = range > 0 ? signedBody / range : 0;
  const candleScore = bodyRatio >= 0.55 ? 92 : bodyRatio >= 0.25 ? 74 : bodyRatio > 0 ? 58 : 38;

  return clampScore(clearanceScore * 0.6 + candleScore * 0.4);
}

interface IndexedLine {
  role: ChartPatternGeometryTrendLine['role'];
  startIndex: number;
  startPrice: number;
  endIndex: number;
  endPrice: number;
}

function resolveIndexedLines(
  lines: readonly ChartPatternGeometryTrendLine[],
  causalBars: readonly EodBar[],
): IndexedLine[] {
  const resolved: IndexedLine[] = [];
  for (const line of lines) {
    if (!Number.isFinite(line.start.price) || !Number.isFinite(line.end.price)) continue;
    const sIdx = findDateIndexOnOrAfter(causalBars, line.start.date);
    const eIdx = findDateIndexOnOrAfter(causalBars, line.end.date);
    if (sIdx < 0 || eIdx < 0) continue;
    resolved.push({
      role: line.role,
      startIndex: sIdx,
      startPrice: line.start.price,
      endIndex: eIdx,
      endPrice: line.end.price,
    });
  }
  return resolved;
}

function interpolateLine(line: IndexedLine, index: number): number {
  if (line.endIndex === line.startIndex) return line.endPrice;
  const t = (index - line.startIndex) / (line.endIndex - line.startIndex);
  return line.startPrice + t * (line.endPrice - line.startPrice);
}

function resolveUpperBoundaryFn(
  lines: readonly IndexedLine[],
  result: ScannerResult,
): ((index: number) => number) | null {
  const upper = lines.find((line) => line.role === 'upper' || line.role === 'resistance');
  if (upper) return (index) => interpolateLine(upper, index);
  const resistance = result.chartPattern?.resistanceLevel;
  if (typeof resistance === 'number' && Number.isFinite(resistance)) return () => resistance;
  const zone = result.chartPattern?.geometry?.zones?.[0];
  if (zone && Number.isFinite(zone.high)) return () => Math.max(zone.high, zone.low);
  return null;
}

function resolveLowerBoundaryFn(
  lines: readonly IndexedLine[],
  result: ScannerResult,
): ((index: number) => number) | null {
  const lower = lines.find((line) => line.role === 'lower' || line.role === 'support');
  if (lower) return (index) => interpolateLine(lower, index);
  const support = result.chartPattern?.supportLevel;
  if (typeof support === 'number' && Number.isFinite(support)) return () => support;
  const zone = result.chartPattern?.geometry?.zones?.[0];
  if (zone && Number.isFinite(zone.low)) return () => Math.min(zone.high, zone.low);
  return null;
}

function resolveAtr(
  causalBars: readonly EodBar[],
  endIndex: number,
  patternBars: readonly EodBar[],
): number {
  const atr = computeAtrAt(causalBars as EodBar[], endIndex, Math.min(14, Math.max(1, endIndex)));
  if (atr !== null && Number.isFinite(atr) && atr > 0) return atr;
  const avgRange =
    patternBars.length > 0
      ? patternBars.reduce((sum, b) => sum + candleRange(b), 0) / patternBars.length
      : 0;
  if (avgRange > 0) return avgRange;
  const close = causalBars[endIndex]?.close ?? 100;
  return Math.max(close * 0.015, 1e-4);
}

function findDateIndexOnOrAfter(bars: readonly EodBar[], date: string): number {
  let lo = 0;
  let hi = bars.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid]!.date >= date) {
      ans = mid;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }
  return ans;
}

function clampScore(value: number): number {
  if (!Number.isFinite(value)) return 50;
  return Math.max(0, Math.min(100, Math.round(value)));
}
