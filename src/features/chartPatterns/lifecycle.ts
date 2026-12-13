import { computeAtrAt, highestHigh, lowestLow, round } from '@/features/chartPatterns/primitives';
import type {
  ChartPatternLifecycle,
  ChartPatternLifecycleStage,
} from '@/features/chartPatterns/types';
import type { EodBar, ScannerResult } from '@/features/scanner/types';

/**
 * ACP-05A — Strictly causal chart-pattern lifecycle tracker.
 *
 * Non-repainting & causality contract:
 * - Detection (`result.date`, `breakoutLevel`, `qualityScore`, `patternScale`) is NEVER modified.
 * - `evaluatePatternLifecycle(result, bars, { asOfDate })` only inspects bars up to `asOfDate`
 *   (defaulting to `bars[bars.length - 1].date`) and stamps `asOfDate` on `chartPattern.lifecycle`.
 * - Conservative ambiguity tie-break: if a single post-breakout candle spans both the invalidation
 *   stop and the measured target, the bar is marked `failed` so target outcomes are never overstated.
 */

export const NEAR_BREAKOUT_MAX_PCT = 2.5;
export const NEAR_BREAKOUT_MAX_ATR = 1.0;

const DEVELOPING_STAGES = new Set<ChartPatternLifecycleStage>(['developing', 'near-breakout']);
const ACTIVE_POST_BREAKOUT_STAGES = new Set<ChartPatternLifecycleStage>([
  'breakout',
  'confirmed',
  'retest',
]);
const TERMINAL_STAGES = new Set<ChartPatternLifecycleStage>([
  'target-reached',
  'failed',
  'expired',
]);

const INSIDE_RANGE_SCANNER_IDS = new Set([
  'chart_rectangle_range',
  'chart_diamond_pattern',
  'chart_broadening_formation',
  'chart_coil_volatility_squeeze',
  'chart_rising_channel',
  'chart_falling_channel',
]);

export function isDevelopingLifecycleStage(
  stage: ChartPatternLifecycleStage | undefined | null,
): boolean {
  return Boolean(stage && DEVELOPING_STAGES.has(stage));
}

export function isActiveLifecycleStage(
  stage: ChartPatternLifecycleStage | undefined | null,
): boolean {
  return Boolean(stage && (DEVELOPING_STAGES.has(stage) || ACTIVE_POST_BREAKOUT_STAGES.has(stage)));
}

export function isTerminalLifecycleStage(
  stage: ChartPatternLifecycleStage | undefined | null,
): boolean {
  return Boolean(stage && TERMINAL_STAGES.has(stage));
}

export function formatLifecycleStageLabel(stage: ChartPatternLifecycleStage): string {
  switch (stage) {
    case 'developing':
      return 'Developing';
    case 'near-breakout':
      return 'Near Breakout';
    case 'breakout':
      return 'Breakout';
    case 'confirmed':
      return 'Confirmed';
    case 'retest':
      return 'Retest';
    case 'target-reached':
      return 'Target Reached';
    case 'failed':
      return 'Failed';
    case 'expired':
      return 'Expired';
  }
}

export function classifyPreBreakoutProximity(
  close: number,
  triggerLevel: number,
  atr: number,
): { stage: 'developing' | 'near-breakout'; distancePct: number; distanceAtr: number } {
  const distance = Math.abs(triggerLevel - close);
  const distancePct = close > 0 ? round((distance / close) * 100, 2) : 0;
  const distanceAtr = atr > 0 ? round(distance / atr, 2) : 0;
  const isNear =
    distancePct <= NEAR_BREAKOUT_MAX_PCT ||
    (atr > 0 && distanceAtr <= NEAR_BREAKOUT_MAX_ATR);
  return {
    stage: isNear ? 'near-breakout' : 'developing',
    distancePct,
    distanceAtr,
  };
}

export interface LifecycleEvaluationOptions {
  /** Optional causal cutoff date (`YYYY-MM-DD`). Bars after this date are ignored. */
  asOfDate?: string;
}

export function evaluatePatternLifecycle(
  result: ScannerResult,
  bars: readonly EodBar[],
  options: LifecycleEvaluationOptions = {},
): ScannerResult {
  const pattern = result.chartPattern;
  if (!pattern || bars.length === 0) return result;

  const asOfIndex = resolveAsOfIndex(bars, options.asOfDate);
  if (asOfIndex < 0) return result;
  const asOfBar = bars[asOfIndex]!;

  // Developing / near-breakout candidates detected at `asOfDate` retain their pre-breakout lifecycle.
  if (pattern.lifecycle && isDevelopingLifecycleStage(pattern.lifecycle.stage) && result.date === asOfBar.date) {
    return {
      ...result,
      chartPattern: {
        ...pattern,
        lifecycle: {
          ...pattern.lifecycle,
          asOfDate: asOfBar.date,
        },
      },
    };
  }

  const breakoutIndex = findLastIndexOnOrBefore(bars, result.date, asOfIndex);
  if (breakoutIndex < 0) return result;
  const breakoutBar = bars[breakoutIndex]!;
  const causalAtBreakout = bars.slice(0, breakoutIndex + 1);
  const atr = resolveSafeAtr(causalAtBreakout, breakoutIndex);

  const isInsideRange =
    result.direction === 'neutral' ||
    (INSIDE_RANGE_SCANNER_IDS.has(result.scannerId) && pattern.breakoutLevel === undefined);

  if (isInsideRange) {
    const lifecycle = evaluateInsideRangeLifecycle(result, bars, breakoutIndex, asOfIndex, atr);
    return {
      ...result,
      chartPattern: {
        ...pattern,
        lifecycle,
      },
    };
  }

  const isBearish = result.direction === 'bearish';
  const breakoutLevel = resolveBreakoutLevel(result, breakoutBar);
  const patternHeight = resolvePatternHeight(result, causalAtBreakout, breakoutIndex, breakoutLevel, atr);
  const targetPrice = resolveTargetPrice(result, breakoutLevel, patternHeight, isBearish);
  const stopLossPrice = resolveStopLossPrice(result, breakoutLevel, patternHeight, atr, isBearish);
  const expirationBars = Math.max(60, (pattern.patternSpanBars ?? 20) * 2);
  const retestTol = Math.max(atr * 0.5, Math.abs(breakoutLevel) * 0.015);

  let retestDate: string | undefined;
  let movedAwayFromBreakout = false;

  for (let i = breakoutIndex + 1; i <= asOfIndex; i += 1) {
    const bar = bars[i]!;
    const elapsed = i - breakoutIndex;

    const hitStopClose = isBearish ? bar.close > stopLossPrice : bar.close < stopLossPrice;
    const hitStopIntraday = isBearish ? bar.high >= stopLossPrice : bar.low <= stopLossPrice;
    const hitTargetIntraday = isBearish ? bar.low <= targetPrice : bar.high >= targetPrice;

    // Conservative ambiguity handling: same-bar stop+target counts as failed.
    if (hitStopClose || (hitStopIntraday && hitTargetIntraday)) {
      return withLifecycle(result, {
        stage: 'failed',
        asOfDate: asOfBar.date,
        ...(retestDate ? { retestDate } : {}),
        outcomeDate: bar.date,
        barsToOutcome: elapsed,
        barsSinceBreakout: asOfIndex - breakoutIndex,
        trackedTargetPrice: round(targetPrice, 4),
        trackedStopPrice: round(stopLossPrice, 4),
      });
    }

    if (hitTargetIntraday) {
      return withLifecycle(result, {
        stage: 'target-reached',
        asOfDate: asOfBar.date,
        ...(retestDate ? { retestDate } : {}),
        outcomeDate: bar.date,
        barsToOutcome: elapsed,
        barsSinceBreakout: asOfIndex - breakoutIndex,
        trackedTargetPrice: round(targetPrice, 4),
        trackedStopPrice: round(stopLossPrice, 4),
      });
    }

    if (!retestDate && movedAwayFromBreakout) {
      const touchedRetest = isBearish
        ? bar.high >= breakoutLevel - retestTol && bar.close <= breakoutLevel
        : bar.low <= breakoutLevel + retestTol && bar.close >= breakoutLevel;
      if (touchedRetest) {
        retestDate = bar.date;
      }
    }

    if (!movedAwayFromBreakout) {
      const separated = isBearish
        ? bar.high < breakoutLevel - retestTol || bar.close < breakoutLevel - retestTol * 1.25
        : bar.low > breakoutLevel + retestTol || bar.close > breakoutLevel + retestTol * 1.25;
      if (separated) {
        movedAwayFromBreakout = true;
      }
    }

    if (elapsed > expirationBars) {
      return withLifecycle(result, {
        stage: 'expired',
        asOfDate: asOfBar.date,
        ...(retestDate ? { retestDate } : {}),
        outcomeDate: bar.date,
        barsToOutcome: elapsed,
        barsSinceBreakout: asOfIndex - breakoutIndex,
        trackedTargetPrice: round(targetPrice, 4),
        trackedStopPrice: round(stopLossPrice, 4),
      });
    }
  }

  const barsSinceBreakout = asOfIndex - breakoutIndex;
  const stage: ChartPatternLifecycleStage = retestDate
    ? 'retest'
    : barsSinceBreakout <= 2
      ? 'breakout'
      : 'confirmed';

  return withLifecycle(result, {
    stage,
    asOfDate: asOfBar.date,
    ...(retestDate ? { retestDate } : {}),
    barsSinceBreakout,
    trackedTargetPrice: round(targetPrice, 4),
    trackedStopPrice: round(stopLossPrice, 4),
  });
}

export function enrichPatternLifecycles(
  results: readonly ScannerResult[],
  bars: readonly EodBar[],
  options: LifecycleEvaluationOptions = {},
): ScannerResult[] {
  return results.map((result) => evaluatePatternLifecycle(result, bars, options));
}

function evaluateInsideRangeLifecycle(
  result: ScannerResult,
  bars: readonly EodBar[],
  breakoutIndex: number,
  asOfIndex: number,
  atr: number,
): ChartPatternLifecycle {
  const pattern = result.chartPattern!;
  const asOfBar = bars[asOfIndex]!;
  const upper = pattern.resistanceLevel;
  const lower = pattern.supportLevel;

  if (breakoutIndex === asOfIndex) {
    const candidates: number[] = [];
    if (typeof upper === 'number' && Number.isFinite(upper) && upper >= asOfBar.close) {
      candidates.push(upper);
    }
    if (typeof lower === 'number' && Number.isFinite(lower) && lower <= asOfBar.close) {
      candidates.push(lower);
    }
    if (candidates.length > 0) {
      const nearest = candidates.reduce((best, lvl) =>
        Math.abs(lvl - asOfBar.close) < Math.abs(best - asOfBar.close) ? lvl : best,
      );
      const proximity = classifyPreBreakoutProximity(asOfBar.close, nearest, atr);
      return {
        stage: proximity.stage,
        asOfDate: asOfBar.date,
        breakoutDistancePct: proximity.distancePct,
        breakoutDistanceAtr: proximity.distanceAtr,
      };
    }
    return {
      stage: 'developing',
      asOfDate: asOfBar.date,
    };
  }

  const expirationBars = Math.max(60, (pattern.patternSpanBars ?? 20) * 2);
  for (let i = breakoutIndex + 1; i <= asOfIndex; i += 1) {
    const bar = bars[i]!;
    const elapsed = i - breakoutIndex;
    const brokeOut =
      (typeof upper === 'number' && Number.isFinite(upper) && bar.close > upper) ||
      (typeof lower === 'number' && Number.isFinite(lower) && bar.close < lower);
    if (brokeOut || elapsed > expirationBars) {
      return {
        stage: 'expired',
        asOfDate: asOfBar.date,
        outcomeDate: bar.date,
        barsToOutcome: elapsed,
        barsSinceBreakout: asOfIndex - breakoutIndex,
      };
    }
  }

  return {
    stage: 'developing',
    asOfDate: asOfBar.date,
    barsSinceBreakout: asOfIndex - breakoutIndex,
  };
}

function withLifecycle(result: ScannerResult, lifecycle: ChartPatternLifecycle): ScannerResult {
  return {
    ...result,
    chartPattern: {
      ...result.chartPattern!,
      lifecycle,
    },
  };
}

function resolveBreakoutLevel(result: ScannerResult, breakoutBar: EodBar): number {
  const pattern = result.chartPattern!;
  const explicit =
    pattern.breakoutLevel ??
    pattern.necklineLevel ??
    (result.direction === 'bearish' ? pattern.supportLevel : pattern.resistanceLevel);
  if (typeof explicit === 'number' && Number.isFinite(explicit) && explicit > 0) {
    return explicit;
  }
  return breakoutBar.close;
}

function resolvePatternHeight(
  result: ScannerResult,
  causalBars: readonly EodBar[],
  breakoutIndex: number,
  breakoutLevel: number,
  atr: number,
): number {
  const pattern = result.chartPattern!;
  const projHeight = pattern.geometry?.targetProjection?.patternHeight;
  if (typeof projHeight === 'number' && Number.isFinite(projHeight) && projHeight > 0) {
    return projHeight;
  }
  if (
    typeof pattern.resistanceLevel === 'number' &&
    typeof pattern.supportLevel === 'number' &&
    Number.isFinite(pattern.resistanceLevel) &&
    Number.isFinite(pattern.supportLevel) &&
    pattern.resistanceLevel > pattern.supportLevel
  ) {
    return pattern.resistanceLevel - pattern.supportLevel;
  }
  if (result.direction === 'bearish' && typeof pattern.resistanceLevel === 'number' && pattern.resistanceLevel > breakoutLevel) {
    return pattern.resistanceLevel - breakoutLevel;
  }
  if (result.direction !== 'bearish' && typeof pattern.supportLevel === 'number' && breakoutLevel > pattern.supportLevel) {
    return breakoutLevel - pattern.supportLevel;
  }
  const span = Math.max(5, Math.min(breakoutIndex + 1, pattern.patternSpanBars ?? 20));
  const slice = causalBars.slice(Math.max(0, breakoutIndex - span + 1), breakoutIndex + 1);
  const hi = highestHigh(slice as EodBar[]);
  const lo = lowestLow(slice as EodBar[]);
  if (hi !== null && lo !== null && hi > lo) {
    return hi - lo;
  }
  return Math.max(atr * 2, breakoutLevel * 0.04);
}

function resolveTargetPrice(
  result: ScannerResult,
  breakoutLevel: number,
  patternHeight: number,
  isBearish: boolean,
): number {
  const pattern = result.chartPattern!;
  const explicit = pattern.targetPrice ?? pattern.geometry?.targetProjection?.targetPrice;
  if (typeof explicit === 'number' && Number.isFinite(explicit) && explicit > 0) {
    return explicit;
  }
  return isBearish
    ? Math.max(0.01, breakoutLevel - patternHeight)
    : breakoutLevel + patternHeight;
}

function resolveStopLossPrice(
  result: ScannerResult,
  breakoutLevel: number,
  patternHeight: number,
  atr: number,
  isBearish: boolean,
): number {
  const pattern = result.chartPattern!;
  const explicit = pattern.stopLossPrice ?? pattern.geometry?.targetProjection?.stopLossPrice;
  if (typeof explicit === 'number' && Number.isFinite(explicit) && explicit > 0) {
    return explicit;
  }
  const minRisk = Math.max(patternHeight * 0.45, atr * 1.2);
  if (isBearish) {
    if (typeof pattern.resistanceLevel === 'number' && pattern.resistanceLevel > breakoutLevel) {
      return pattern.resistanceLevel;
    }
    return breakoutLevel + minRisk;
  }
  if (typeof pattern.supportLevel === 'number' && pattern.supportLevel < breakoutLevel) {
    return pattern.supportLevel;
  }
  return Math.max(0.01, breakoutLevel - minRisk);
}

function resolveSafeAtr(causalBars: readonly EodBar[], index: number): number {
  const period = Math.min(14, Math.max(1, index));
  const atr = computeAtrAt(causalBars as EodBar[], index, period);
  if (atr !== null && Number.isFinite(atr) && atr > 0) return atr;
  const bar = causalBars[index]!;
  return Math.max(bar.high - bar.low, bar.close * 0.015, 1e-4);
}

function resolveAsOfIndex(bars: readonly EodBar[], asOfDate?: string): number {
  if (!asOfDate) return bars.length - 1;
  return findLastIndexOnOrBefore(bars, asOfDate, bars.length - 1);
}

function findLastIndexOnOrBefore(
  bars: readonly EodBar[],
  date: string,
  maxIndex: number,
): number {
  let lo = 0;
  let hi = Math.min(maxIndex, bars.length - 1);
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid]!.date <= date) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}
