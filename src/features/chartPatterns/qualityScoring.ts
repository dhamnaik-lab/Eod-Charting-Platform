import { candleRange, computeAtrAt } from '@/features/chartPatterns/primitives';
import type {
  ChartPatternGeometryFamily,
  ChartPatternGeometryTrendLine,
  ChartPatternQualityBreakdown,
  ChartPatternScale,
} from '@/features/chartPatterns/types';
import type { EodBar, ScannerResult } from '@/features/scanner/types';

/**
 * ACP-04A — Strictly causal 7-component dynamic pattern quality scoring & 5-tier scale
 * classification.
 *
 * QS-1 (16 December 2026) rewrote the seven components. The first version measured mostly
 * what the detector had already enforced (closes inside the detector's own trendlines,
 * line count, pivot count, broad duration bands), so geometry, pivot touches, trendline fit
 * and proportions sat near 90-97 for almost every setup and 81% of a live 893-symbol scan
 * scored 75 or more. Each component is now a continuous measure of the individual
 * occurrence, calibrated so an ordinary setup lands near 50:
 *
 * - geometry: share of closes inside the boundaries, plus range contraction for
 *   consolidation shapes;
 * - pivotTouches: distinct touches on the weaker boundary, with a tight ATR tolerance;
 * - trendlineFit: distance of the non-anchor pivots from their boundary and the size of
 *   wick overshoots;
 * - volumeBehavior: dry-up inside the pattern and, on a breakout, breakout-bar volume
 *   against the 50-bar median;
 * - priorTrend: the move into the pattern, in ATR per square-root bar;
 * - proportions: pattern scale and height in ATR;
 * - breakoutStrength: on a breakout, clearance, body and close location; before one, the
 *   distance to the trigger and how tight the last five bars are.
 *
 * A weakest-link cap keeps a setup with poor structure (geometry, pivot touches or
 * trendline fit below 40) under 75.
 *
 * Causality guarantee: every calculation slices `bars` to `<= result.date` before
 * inspecting prices, ATR, pivots, or volume. Future bars after `result.date` can never
 * affect a historical pattern's `qualityScore`, `qualityBreakdown`, or `patternScale`.
 *
 * Note: `qualityScore` (0–100) measures structural cleanliness and confirmation strength.
 * It is NOT a calibrated statistical win probability. The detector's fixed `confidence`
 * is a per-pattern constant and deliberately takes no part in it.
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

/** A setup whose weakest structural component is below this cannot score above the cap. */
export const QUALITY_STRUCTURE_GATE = 40;
export const QUALITY_GATED_MAX_SCORE = 72;

/** Score for a component that has nothing to measure on this occurrence. */
const NEUTRAL_SCORE = 50;

/** Shapes that should tighten as they mature; range contraction counts toward geometry. */
const CONTRACTION_GEOMETRY_FAMILIES: ReadonlySet<ChartPatternGeometryFamily> = new Set<ChartPatternGeometryFamily>([
  'triangle',
  'wedge',
  'flag',
  'pennant',
  'range',
  'coil',
  'diamond',
  'high-tight-flag',
  'cup-handle',
]);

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
  const context = buildScoringContext(result, causalBars, span, atr);

  const qualityBreakdown: ChartPatternQualityBreakdown = {
    geometry: clampScore(scoreGeometry(context)),
    pivotTouches: clampScore(scorePivotTouches(context)),
    trendlineFit: clampScore(scoreTrendlineAccuracy(context)),
    volumeBehavior: clampScore(scoreVolumeBehavior(context)),
    priorTrend: clampScore(scorePriorTrend(context)),
    proportions: clampScore(scoreProportions(context, patternBars)),
    breakoutStrength: clampScore(scoreBreakoutConfirmation(context)),
  };

  const weighted =
    qualityBreakdown.geometry * CHART_PATTERN_QUALITY_WEIGHTS.geometry +
    qualityBreakdown.pivotTouches * CHART_PATTERN_QUALITY_WEIGHTS.pivotTouches +
    qualityBreakdown.trendlineFit * CHART_PATTERN_QUALITY_WEIGHTS.trendlineFit +
    qualityBreakdown.volumeBehavior * CHART_PATTERN_QUALITY_WEIGHTS.volumeBehavior +
    qualityBreakdown.priorTrend * CHART_PATTERN_QUALITY_WEIGHTS.priorTrend +
    qualityBreakdown.proportions * CHART_PATTERN_QUALITY_WEIGHTS.proportions +
    qualityBreakdown.breakoutStrength * CHART_PATTERN_QUALITY_WEIGHTS.breakoutStrength;

  const weakestStructure = Math.min(
    qualityBreakdown.geometry,
    qualityBreakdown.pivotTouches,
    qualityBreakdown.trendlineFit,
  );
  const gated = weakestStructure < QUALITY_STRUCTURE_GATE
    ? Math.min(weighted, QUALITY_GATED_MAX_SCORE)
    : weighted;

  const qualityScore = clampScore(gated);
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

// ---------------------------------------------------------------------------
// Scoring context
// ---------------------------------------------------------------------------

type BreakoutPhase = 'breakout' | 'pre-breakout' | 'none';

interface Boundary {
  at: (index: number) => number;
  /** Bar indexes that define the line; their pivots are excluded from residuals. */
  anchors: ReadonlySet<number>;
}

interface ScoringContext {
  result: ScannerResult;
  causalBars: readonly EodBar[];
  span: PatternBarSpan;
  atr: number;
  isGap: boolean;
  upper: Boundary | null;
  lower: Boundary | null;
  phase: BreakoutPhase;
  /** Close beyond the trigger level in ATR (negative before a breakout). */
  clearanceAtr: number;
  /** Bars inside the pattern: excludes the breakout bar once price has broken out. */
  interiorStart: number;
  interiorEnd: number;
}

function buildScoringContext(
  result: ScannerResult,
  causalBars: readonly EodBar[],
  span: PatternBarSpan,
  atr: number,
): ScoringContext {
  const pattern = result.chartPattern;
  const isGap = pattern?.family === 'gap';
  const lines = resolveIndexedLines(pattern?.geometry?.trendLines ?? [], causalBars).filter(
    (line) => line.role !== 'pole',
  );
  const upper = resolveUpperBoundary(lines, result);
  const lower = resolveLowerBoundary(lines, result);

  const level = pattern?.breakoutLevel ?? pattern?.necklineLevel;
  const lastClose = causalBars[span.endIndex]!.close;
  let phase: BreakoutPhase = 'none';
  let clearanceAtr = 0;
  if (
    result.direction !== 'neutral' &&
    typeof level === 'number' &&
    Number.isFinite(level) &&
    level > 0
  ) {
    const clearance = result.direction === 'bearish' ? level - lastClose : lastClose - level;
    clearanceAtr = clearance / Math.max(atr, 1e-9);
    phase = clearance > 0 ? 'breakout' : 'pre-breakout';
  }

  const interiorStart = span.startIndex;
  const interiorEnd =
    phase === 'pre-breakout' ? span.endIndex : Math.max(span.startIndex, span.endIndex - 1);

  return {
    result,
    causalBars,
    span,
    atr,
    isGap,
    upper,
    lower,
    phase,
    clearanceAtr,
    interiorStart,
    interiorEnd,
  };
}

// ---------------------------------------------------------------------------
// Components
// ---------------------------------------------------------------------------

/** Geometry (25%): closes held inside the boundaries, and range contraction where it applies. */
function scoreGeometry(ctx: ScoringContext): number {
  if (ctx.isGap) return NEUTRAL_SCORE;

  const containment = measureCloseContainment(ctx);
  const geometryFamily = ctx.result.chartPattern?.geometry?.family;
  const contraction =
    geometryFamily && CONTRACTION_GEOMETRY_FAMILIES.has(geometryFamily)
      ? measureRangeContraction(ctx)
      : null;

  const containmentScore =
    containment === null
      ? null
      : lerpScore(containment, [
          [0.6, 0],
          [0.8, 45],
          [0.95, 85],
          [1, 100],
        ]);
  const contractionScore =
    contraction === null
      ? null
      : lerpScore(contraction, [
          [0.5, 100],
          [0.75, 75],
          [1, 45],
          [1.3, 10],
        ]);

  if (containmentScore !== null && contractionScore !== null) {
    return containmentScore * 0.6 + contractionScore * 0.4;
  }
  return containmentScore ?? contractionScore ?? NEUTRAL_SCORE;
}

/** Share of interior closes within 0.1 ATR of the pattern's boundaries. */
function measureCloseContainment(ctx: ScoringContext): number | null {
  if (!ctx.upper && !ctx.lower) return null;
  const count = ctx.interiorEnd - ctx.interiorStart + 1;
  if (count < 3) return null;
  const tolerance = Math.max(ctx.atr * 0.1, 1e-9);
  let contained = 0;
  for (let i = ctx.interiorStart; i <= ctx.interiorEnd; i += 1) {
    const close = ctx.causalBars[i]!.close;
    const aboveUpper = ctx.upper ? close > ctx.upper.at(i) + tolerance : false;
    const belowLower = ctx.lower ? close < ctx.lower.at(i) - tolerance : false;
    if (!aboveUpper && !belowLower) contained += 1;
  }
  return contained / count;
}

/** Average bar range of the last third of the pattern divided by the first third. */
function measureRangeContraction(ctx: ScoringContext): number | null {
  const count = ctx.interiorEnd - ctx.interiorStart + 1;
  if (count < 9) return null;
  const third = Math.floor(count / 3);
  let firstSum = 0;
  let lastSum = 0;
  for (let k = 0; k < third; k += 1) {
    firstSum += candleRange(ctx.causalBars[ctx.interiorStart + k]!);
    lastSum += candleRange(ctx.causalBars[ctx.interiorEnd - k]!);
  }
  if (firstSum <= 0) return null;
  return lastSum / firstSum;
}

/** Pivot touches (15%): distinct touches on the weaker boundary within 0.2 ATR. */
function scorePivotTouches(ctx: ScoringContext): number {
  if (ctx.isGap) return NEUTRAL_SCORE;

  const upperTouches = ctx.upper ? countBoundaryTouches(ctx, ctx.upper, 'upper') : null;
  const lowerTouches = ctx.lower ? countBoundaryTouches(ctx, ctx.lower, 'lower') : null;

  if (upperTouches !== null && lowerTouches !== null) {
    return touchCountScore(Math.min(upperTouches, lowerTouches));
  }
  const single = upperTouches ?? lowerTouches;
  if (single !== null) return touchCountScore(single) - 10;

  const pivotCount = ctx.result.chartPattern?.pivots?.length ?? 0;
  return pivotCount > 0 ? touchCountScore(pivotCount) - 15 : 35;
}

function countBoundaryTouches(
  ctx: ScoringContext,
  boundary: Boundary,
  side: 'upper' | 'lower',
): number {
  const tolerance = Math.max(ctx.atr * 0.2, 1e-9);
  let touches = 0;
  let lastTouch = -Infinity;
  for (let i = ctx.interiorStart; i <= ctx.interiorEnd; i += 1) {
    const bar = ctx.causalBars[i]!;
    const value = side === 'upper' ? bar.high : bar.low;
    if (Math.abs(value - boundary.at(i)) <= tolerance && i - lastTouch >= 3) {
      touches += 1;
      lastTouch = i;
    }
  }
  return touches;
}

function touchCountScore(touches: number): number {
  return lerpScore(touches, [
    [0, 10],
    [1, 20],
    [2, 45],
    [3, 70],
    [4, 85],
    [5, 95],
  ]);
}

/** Trendline accuracy (15%): pivot residuals from their boundary and wick overshoots. */
function scoreTrendlineAccuracy(ctx: ScoringContext): number {
  if (ctx.isGap || (!ctx.upper && !ctx.lower)) return NEUTRAL_SCORE;

  const residual = measurePivotResidualAtr(ctx);
  const overshoot = measureWickOvershootAtr(ctx);

  const overshootScore =
    overshoot === null
      ? NEUTRAL_SCORE
      : lerpScore(overshoot, [
          [0, 100],
          [0.05, 85],
          [0.15, 55],
          [0.4, 10],
        ]);
  if (residual === null) return overshootScore;

  const residualScore = lerpScore(residual, [
    [0, 100],
    [0.25, 80],
    [0.5, 50],
    [1, 10],
  ]);
  return residualScore * 0.5 + overshootScore * 0.5;
}

/** Median distance, in ATR, of the pattern's non-anchor pivots from their boundary. */
function measurePivotResidualAtr(ctx: ScoringContext): number | null {
  const pattern = ctx.result.chartPattern;
  const candidates: Array<{ date: string; price: number; kind: 'high' | 'low' }> = [];
  const seen = new Set<string>();
  const push = (date: string | undefined, price: number, kind: string | undefined) => {
    if (!date || !Number.isFinite(price) || (kind !== 'high' && kind !== 'low')) return;
    const key = `${date}:${kind}`;
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push({ date, price, kind });
  };
  for (const pivot of pattern?.pivots ?? []) push(pivot.date, pivot.price, pivot.kind);
  for (const marker of pattern?.geometry?.pivotMarkers ?? []) push(marker.date, marker.price, marker.kind);

  const residuals: number[] = [];
  for (const pivot of candidates) {
    const boundary = pivot.kind === 'high' ? ctx.upper : ctx.lower;
    if (!boundary) continue;
    const index = findDateIndexOnOrAfter(ctx.causalBars, pivot.date);
    if (index < ctx.interiorStart || index > ctx.interiorEnd) continue;
    if (boundary.anchors.has(index)) continue;
    residuals.push(Math.abs(pivot.price - boundary.at(index)) / Math.max(ctx.atr, 1e-9));
  }
  return residuals.length > 0 ? median(residuals) : null;
}

/** Mean wick overshoot beyond the boundaries per interior bar, in ATR. */
function measureWickOvershootAtr(ctx: ScoringContext): number | null {
  const count = ctx.interiorEnd - ctx.interiorStart + 1;
  if (count < 3) return null;
  let total = 0;
  for (let i = ctx.interiorStart; i <= ctx.interiorEnd; i += 1) {
    const bar = ctx.causalBars[i]!;
    if (ctx.upper) total += Math.max(0, bar.high - ctx.upper.at(i));
    if (ctx.lower) total += Math.max(0, ctx.lower.at(i) - bar.low);
  }
  return total / count / Math.max(ctx.atr, 1e-9);
}

/**
 * Volume behaviour (15%): dry-up inside the pattern; on a breakout, mostly the breakout
 * bar's volume against the 50-bar median before it. Zero-volume series score neutral.
 */
function scoreVolumeBehavior(ctx: ScoringContext): number {
  const end = ctx.span.endIndex;
  const baselineBars = ctx.causalBars.slice(Math.max(0, end - 50), end);
  const baseline = median(baselineBars.map((bar) => Math.max(0, bar.volume)));
  if (!(baseline > 0)) return NEUTRAL_SCORE;

  const dryUp = measureVolumeDryUp(ctx);
  const dryUpScore =
    dryUp === null
      ? null
      : lerpScore(dryUp, [
          [0.6, 100],
          [0.8, 75],
          [1, 50],
          [1.3, 20],
          [1.6, 5],
        ]);

  if (ctx.phase === 'breakout' || ctx.isGap) {
    const ratio = Math.max(0, ctx.causalBars[end]!.volume) / baseline;
    const breakoutScore = lerpScore(ratio, [
      [0.7, 5],
      [1, 30],
      [1.5, 65],
      [2, 85],
      [3, 100],
    ]);
    return dryUpScore === null ? breakoutScore : breakoutScore * 0.7 + dryUpScore * 0.3;
  }
  return dryUpScore ?? NEUTRAL_SCORE;
}

/** Average volume of the second half of the pattern divided by the first half. */
function measureVolumeDryUp(ctx: ScoringContext): number | null {
  const bars = ctx.causalBars.slice(ctx.interiorStart, ctx.interiorEnd + 1);
  if (bars.length < 6) return null;
  const mid = Math.floor(bars.length / 2);
  const firstHalf = bars.slice(0, mid).reduce((sum, bar) => sum + Math.max(0, bar.volume), 0) / mid;
  const secondHalf =
    bars.slice(mid).reduce((sum, bar) => sum + Math.max(0, bar.volume), 0) / (bars.length - mid);
  if (!(firstHalf > 0)) return null;
  return secondHalf / firstHalf;
}

/** Prior trend (10%): the aligned move into the pattern in ATR per square-root bar. */
function scorePriorTrend(ctx: ScoringContext): number {
  const pattern = ctx.result.chartPattern;
  if (
    !pattern ||
    ctx.isGap ||
    pattern.family === 'neutral-bilateral' ||
    ctx.result.direction === 'neutral'
  ) {
    return NEUTRAL_SCORE;
  }
  const lookback = Math.min(40, Math.max(10, Math.round(ctx.span.spanBars * 0.75)));
  const priorStart = Math.max(0, ctx.span.startIndex - lookback);
  const priorBars = ctx.span.startIndex - priorStart;
  if (priorBars < 4) return 45;

  const change = ctx.causalBars[ctx.span.startIndex]!.close - ctx.causalBars[priorStart]!.close;
  // Bullish reversal wants a prior downtrend; bearish reversal wants a prior uptrend.
  // Bullish continuation wants a prior uptrend; bearish continuation wants a prior downtrend.
  const expectsUpPrior =
    (pattern.family === 'reversal' && ctx.result.direction === 'bearish') ||
    (pattern.family === 'continuation' && ctx.result.direction === 'bullish');
  const aligned = expectsUpPrior ? change : -change;
  const strength = aligned / Math.max(ctx.atr, 1e-9) / Math.sqrt(priorBars);

  return lerpScore(strength, [
    [-1.5, 5],
    [-0.5, 25],
    [0, 35],
    [0.5, 55],
    [1, 72],
    [1.5, 85],
    [2.5, 100],
  ]);
}

/** Proportions (10%): pattern scale (short patterns are mostly noise) and height in ATR. */
function scoreProportions(ctx: ScoringContext, patternBars: readonly EodBar[]): number {
  if (ctx.isGap) return NEUTRAL_SCORE;

  const scaleScore = lerpScore(ctx.span.spanBars, [
    [8, 15],
    [15, 30],
    [20, 40],
    [35, 60],
    [50, 72],
    [80, 85],
    [120, 95],
    [250, 95],
    [400, 85],
  ]);

  let high = -Infinity;
  let low = Infinity;
  for (const bar of patternBars) {
    if (bar.high > high) high = bar.high;
    if (bar.low < low) low = bar.low;
  }
  const height = high > low ? high - low : 0;
  const heightScore =
    height > 0 && ctx.atr > 0
      ? lerpScore(height / ctx.atr, [
          [1, 10],
          [2, 30],
          [3, 60],
          [4, 85],
          [12, 100],
          [20, 70],
          [35, 30],
        ])
      : NEUTRAL_SCORE;

  return scaleScore * 0.6 + heightScore * 0.4;
}

/**
 * Breakout or readiness (10%). After a breakout: clearance, body and close location of the
 * breakout bar. Before one: distance to the trigger and how tight the last five bars are.
 */
function scoreBreakoutConfirmation(ctx: ScoringContext): number {
  const bar = ctx.causalBars[ctx.span.endIndex]!;
  const range = candleRange(bar);

  if (ctx.phase === 'breakout') {
    const isBearish = ctx.result.direction === 'bearish';
    const clearanceScore = lerpScore(ctx.clearanceAtr, [
      [0, 30],
      [0.25, 50],
      [0.5, 70],
      [1, 90],
      [1.5, 100],
    ]);
    const signedBody = isBearish ? bar.open - bar.close : bar.close - bar.open;
    const bodyScore = lerpScore(range > 0 ? signedBody / range : 0, [
      [0, 20],
      [0.3, 50],
      [0.6, 85],
      [0.8, 100],
    ]);
    const closeLocation =
      range > 0 ? (isBearish ? bar.high - bar.close : bar.close - bar.low) / range : 0.5;
    const closeScore = lerpScore(closeLocation, [
      [0.3, 10],
      [0.6, 50],
      [0.9, 100],
    ]);
    return clearanceScore * 0.5 + bodyScore * 0.3 + closeScore * 0.2;
  }

  if (ctx.phase === 'pre-breakout') {
    const proximityScore = lerpScore(-ctx.clearanceAtr, [
      [0, 100],
      [0.5, 80],
      [1, 55],
      [2, 25],
      [4, 5],
    ]);
    const recent = ctx.causalBars.slice(Math.max(0, ctx.span.endIndex - 4), ctx.span.endIndex + 1);
    const recentRange = recent.reduce((sum, item) => sum + candleRange(item), 0) / recent.length;
    const tightnessScore = lerpScore(recentRange / Math.max(ctx.atr, 1e-9), [
      [0.4, 100],
      [0.7, 70],
      [1, 40],
      [1.5, 10],
    ]);
    return proximityScore * 0.6 + tightnessScore * 0.4;
  }

  return NEUTRAL_SCORE;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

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

const NO_ANCHORS: ReadonlySet<number> = new Set<number>();

function lineBoundary(line: IndexedLine): Boundary {
  return {
    at: (index) => interpolateLine(line, index),
    anchors: new Set<number>([line.startIndex, line.endIndex]),
  };
}

function constantBoundary(level: number): Boundary {
  return { at: () => level, anchors: NO_ANCHORS };
}

function resolveUpperBoundary(lines: readonly IndexedLine[], result: ScannerResult): Boundary | null {
  const upper = lines.find((line) => line.role === 'upper' || line.role === 'resistance');
  if (upper) return lineBoundary(upper);
  const resistance = result.chartPattern?.resistanceLevel;
  if (typeof resistance === 'number' && Number.isFinite(resistance)) return constantBoundary(resistance);
  const zone = result.chartPattern?.geometry?.zones?.[0];
  if (zone && Number.isFinite(zone.high) && Number.isFinite(zone.low)) {
    return constantBoundary(Math.max(zone.high, zone.low));
  }
  return null;
}

function resolveLowerBoundary(lines: readonly IndexedLine[], result: ScannerResult): Boundary | null {
  const lower = lines.find((line) => line.role === 'lower' || line.role === 'support');
  if (lower) return lineBoundary(lower);
  const support = result.chartPattern?.supportLevel;
  if (typeof support === 'number' && Number.isFinite(support)) return constantBoundary(support);
  const zone = result.chartPattern?.geometry?.zones?.[0];
  if (zone && Number.isFinite(zone.high) && Number.isFinite(zone.low)) {
    return constantBoundary(Math.min(zone.high, zone.low));
  }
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

/** Piecewise-linear map through ascending `[x, score]` points, flat beyond both ends. */
function lerpScore(value: number, points: ReadonlyArray<readonly [number, number]>): number {
  if (!Number.isFinite(value)) return NEUTRAL_SCORE;
  const first = points[0]!;
  if (value <= first[0]) return first[1];
  for (let k = 1; k < points.length; k += 1) {
    const [x1, y1] = points[k]!;
    if (value <= x1) {
      const [x0, y0] = points[k - 1]!;
      return x1 === x0 ? y1 : y0 + ((value - x0) / (x1 - x0)) * (y1 - y0);
    }
  }
  return points[points.length - 1]![1];
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function clampScore(value: number): number {
  if (!Number.isFinite(value)) return 50;
  return Math.max(0, Math.min(100, Math.round(value)));
}
