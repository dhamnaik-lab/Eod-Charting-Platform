import type { DesktopApi } from '@/platform';
import type { NativePriceBasis } from '@/features/scanner/nativeScanContract';
import type { ScannerChartPriceBasis } from '@/features/scanner/scannerChartPriceBasis';
import {
  mapEodRowsToScannerBars,
  type ScannerResult,
  type ScannerRunTarget,
} from '@/features/scanner/types';
import { detectDevelopingChartPatterns } from '@/features/chartPatterns/developingPatterns';
import {
  enrichPatternLifecycles,
  formatLifecycleStageLabel,
} from '@/features/chartPatterns/lifecycle';
import { enrichChartPatternResults } from '@/features/chartPatterns/qualityScoring';
import {
  detectPatternStageTransitions,
  type PatternStageTransition,
} from '@/features/chartPatterns/stageTransitions';
import type {
  ChartPatternLifecycle,
  ChartPatternLifecycleStage,
  ChartPatternScale,
} from '@/features/chartPatterns/types';

export type ResultLifecycleStageFilter =
  | 'all'
  | 'developing'
  | 'forming'
  | 'near-breakout'
  | 'active'
  | 'fresh-breakout'
  | 'retest'
  | 'target-reached'
  | 'failed-expired'
  | 'failed';

export interface LifecycleStageSummaryCounts {
  total: number;
  forming: number;
  nearBreakout: number;
  freshBreakout: number;
  retest: number;
  targetReached: number;
  failedExpired: number;
}

export interface ScannerChartPatternEnrichmentInput {
  results: ScannerResult[];
  targets: readonly ScannerRunTarget[];
  selectedChartPatternIds: readonly string[];
  includeDeveloping: boolean;
  lookbackBars: number | null;
  toDate?: string | null;
  priceBasis: NativePriceBasis;
  includeDividendAdjustments?: boolean;
  includeRightsAdjustments?: boolean;
  databasePath?: string | null;
  /** ACP-10: also report lifecycle stage changes that happened on each symbol's latest bar. */
  collectStageTransitions?: boolean;
  shouldCancel?: () => boolean;
  onProgress?: (progress: {
    completed: number;
    total: number;
    symbol: string;
    exchange: string;
  }) => void;
}

export interface ScannerChartPatternEnrichmentOutput {
  results: ScannerResult[];
  cancelled: boolean;
  errors: string[];
  /** Present only when `collectStageTransitions` was requested. */
  stageTransitions?: PatternStageTransition[];
}

export function matchesLifecycleStageFilter(
  result: ScannerResult,
  filter: ResultLifecycleStageFilter,
): boolean {
  if (filter === 'all') return true;
  const stage = result.chartPattern?.lifecycle?.stage;
  if (!stage) return false;
  switch (filter) {
    case 'developing':
      return stage === 'developing' || stage === 'near-breakout';
    case 'forming':
      return stage === 'developing';
    case 'near-breakout':
      return stage === 'near-breakout';
    case 'active':
      return stage === 'breakout' || stage === 'confirmed' || stage === 'retest';
    case 'fresh-breakout':
      return stage === 'breakout' || stage === 'confirmed';
    case 'retest':
      return stage === 'retest';
    case 'target-reached':
      return stage === 'target-reached';
    case 'failed-expired':
      return stage === 'failed' || stage === 'expired';
    case 'failed':
      return stage === 'failed';
  }
}

export function summarizeLifecycleStageCounts(
  results: readonly ScannerResult[],
): LifecycleStageSummaryCounts {
  const counts: LifecycleStageSummaryCounts = {
    total: 0,
    forming: 0,
    nearBreakout: 0,
    freshBreakout: 0,
    retest: 0,
    targetReached: 0,
    failedExpired: 0,
  };

  for (const result of results) {
    if (!result.chartPattern) continue;
    counts.total += 1;
    const stage = result.chartPattern.lifecycle?.stage;
    switch (stage) {
      case 'developing':
        counts.forming += 1;
        break;
      case 'near-breakout':
        counts.nearBreakout += 1;
        break;
      case 'breakout':
      case 'confirmed':
        counts.freshBreakout += 1;
        break;
      case 'retest':
        counts.retest += 1;
        break;
      case 'target-reached':
        counts.targetReached += 1;
        break;
      case 'failed':
      case 'expired':
        counts.failedExpired += 1;
        break;
      default:
        break;
    }
  }

  return counts;
}

export function formatPatternScaleLabel(scale: ChartPatternScale): string {
  switch (scale) {
    case 'micro':
      return 'Micro';
    case 'small':
      return 'Small';
    case 'medium':
      return 'Medium';
    case 'large':
      return 'Large';
    case 'major':
      return 'Major';
  }
}

export function formatBreakoutDistance(
  lifecycle: ChartPatternLifecycle | undefined,
): string | null {
  if (!lifecycle) return null;
  const hasPct = typeof lifecycle.breakoutDistancePct === 'number' && Number.isFinite(lifecycle.breakoutDistancePct);
  const hasAtr = typeof lifecycle.breakoutDistanceAtr === 'number' && Number.isFinite(lifecycle.breakoutDistanceAtr);
  if (!hasPct && !hasAtr) return null;
  if (hasPct && hasAtr) {
    return `${lifecycle.breakoutDistancePct!.toFixed(1)}% / ${lifecycle.breakoutDistanceAtr!.toFixed(2)} ATR`;
  }
  if (hasPct) return `${lifecycle.breakoutDistancePct!.toFixed(1)}%`;
  return `${lifecycle.breakoutDistanceAtr!.toFixed(2)} ATR`;
}

export function formatLifecycleStageBadgeText(stage: ChartPatternLifecycleStage): string {
  return formatLifecycleStageLabel(stage);
}

export async function enrichScannerChartPatternResults(
  api: Pick<DesktopApi, 'getEodData'>,
  input: ScannerChartPatternEnrichmentInput,
): Promise<ScannerChartPatternEnrichmentOutput> {
  if (input.shouldCancel?.()) {
    return { results: [], cancelled: true, errors: [] };
  }

  const nonChartResults: ScannerResult[] = [];
  const chartResultsByKey = new Map<string, ScannerResult[]>();
  const targetByKey = new Map<string, ScannerRunTarget>();

  for (const result of input.results) {
    if (!result.chartPattern) {
      nonChartResults.push(result);
      continue;
    }
    const key = `${result.exchange}:${result.symbol}`;
    const list = chartResultsByKey.get(key) ?? [];
    list.push(result);
    chartResultsByKey.set(key, list);
    if (!targetByKey.has(key)) {
      targetByKey.set(key, { exchange: result.exchange, symbol: result.symbol });
    }
  }

  if (input.includeDeveloping && input.selectedChartPatternIds.length > 0) {
    for (const target of input.targets) {
      const key = `${target.exchange}:${target.symbol}`;
      if (!targetByKey.has(key)) {
        targetByKey.set(key, { exchange: target.exchange, symbol: target.symbol });
      }
    }
  }

  const targetsToProcess = [...targetByKey.entries()];
  if (targetsToProcess.length === 0) {
    return { results: input.results, cancelled: false, errors: [] };
  }

  const isAdjusted = input.priceBasis === 'adjusted';
  const includeDividendAdjustments = isAdjusted ? (input.includeDividendAdjustments ?? false) : false;
  const includeRightsAdjustments = isAdjusted ? (input.includeRightsAdjustments ?? true) : false;
  const adjustedResultPriceBasis: ScannerChartPriceBasis | undefined = isAdjusted
    ? { adjusted: true, includeDividendAdjustments, includeRightsAdjustments }
    : undefined;

  const enrichedChartResults: ScannerResult[] = [];
  const stageTransitions: PatternStageTransition[] = [];
  const errors: string[] = [];
  let completed = 0;

  for (const [key, target] of targetsToProcess) {
    if (input.shouldCancel?.()) {
      return { results: [], cancelled: true, errors };
    }

    const existingChartResults = chartResultsByKey.get(key) ?? [];
    try {
      const data = await api.getEodData({
        symbol: target.symbol,
        exchange: target.exchange,
        to: input.toDate || undefined,
        databasePath: input.databasePath ?? undefined,
        ...(isAdjusted
          ? {
              adjusted: true,
              includeDividendAdjustments,
              includeRightsAdjustments,
            }
          : {}),
      });
      if (input.shouldCancel?.()) {
        return { results: [], cancelled: true, errors };
      }

      const symbol = data.instrument?.symbol ?? data.requestedSymbol ?? target.symbol;
      const bars = mapEodRowsToScannerBars(symbol, data.bars, input.lookbackBars);
      if (bars.length === 0) {
        enrichedChartResults.push(...existingChartResults);
      } else {
        const developingResults =
          input.includeDeveloping && input.selectedChartPatternIds.length > 0 && bars.length >= 20
            ? detectDevelopingChartPatterns({
                target,
                bars,
                scannerIds: input.selectedChartPatternIds,
                existingConfirmed: existingChartResults,
              })
            : [];
        if (adjustedResultPriceBasis && developingResults.length > 0) {
          for (const candidate of developingResults) {
            candidate.priceBasis = adjustedResultPriceBasis;
          }
        }
        const combined = [...existingChartResults, ...developingResults];
        if (combined.length > 0) {
          const scored = enrichChartPatternResults(combined, bars);
          const withLifecycle = enrichPatternLifecycles(scored, bars);
          enrichedChartResults.push(...withLifecycle);
          if (input.collectStageTransitions) {
            stageTransitions.push(
              ...detectPatternStageTransitions({ target, bars, results: withLifecycle }),
            );
          }
        }
      }
    } catch (error) {
      enrichedChartResults.push(...existingChartResults);
      errors.push(
        `${target.exchange}:${target.symbol}: lifecycle enrichment skipped (${error instanceof Error ? error.message : 'failed to load bars'}).`,
      );
    }

    completed += 1;
    input.onProgress?.({
      completed,
      total: targetsToProcess.length,
      symbol: target.symbol,
      exchange: target.exchange,
    });
    if (completed % 8 === 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  }

  if (input.shouldCancel?.()) {
    return { results: [], cancelled: true, errors };
  }

  const mergedResults = [...nonChartResults, ...enrichedChartResults].sort(
    (first, second) =>
      second.date.localeCompare(first.date) ||
      first.scannerName.localeCompare(second.scannerName),
  );
  return {
    results: mergedResults,
    cancelled: false,
    errors,
    ...(input.collectStageTransitions ? { stageTransitions } : {}),
  };
}
