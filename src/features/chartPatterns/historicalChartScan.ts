import { canRunNatively, describeNativeUnsupportedScanners, runNativeOrTypeScriptScannerBatch } from '@/features/scanner/nativeScannerRun';
import { NATIVE_SCAN_LIMITS } from '@/features/scanner/nativeScanContract';
import type { ScannerChartPriceBasis } from '@/features/scanner/scannerChartPriceBasis';
import type { EodBar, ScannerResult } from '@/features/scanner/types';
import { clusterToolbarChartPatternResults } from '@/features/chartPatterns/evaluation';

/**
 * ACP-01: historical chart-pattern drawings come from the native (Rust) engine.
 *
 * The Rust scan executor already groups repeated daily matches into historical
 * episodes and returns the pattern geometry. The renderer only asks one explicit
 * target for its complete history, filters the accepted score threshold, and
 * hands the episodes to the chart. When the installed shell cannot evaluate the
 * selection natively, the caller keeps the existing TypeScript worker path: a
 * partial or different-basis result is never drawn.
 */

export interface HistoricalChartPatternScanInput {
  target: { exchange: string; symbol: string };
  bars: EodBar[];
  scannerIds: string[];
  minScore: number;
  priceBasis: ScannerChartPriceBasis;
  shouldCancel?: () => boolean;
}

export interface HistoricalChartPatternScanOutput {
  results: ScannerResult[];
  backend: 'native' | 'typescript-required';
  reason?: string;
  cancelled: boolean;
}

export interface HistoricalChartPatternScannerDeps {
  canRunNatively?: typeof canRunNatively;
  describeNativeUnsupported?: typeof describeNativeUnsupportedScanners;
  runBatch?: typeof runNativeOrTypeScriptScannerBatch;
}

/** Minimum bars a historical chart scan needs before it is worth running. */
export const HISTORICAL_CHART_SCAN_MIN_BARS = 20;

export async function runHistoricalChartPatternScan(
  input: HistoricalChartPatternScanInput,
  deps: HistoricalChartPatternScannerDeps = {},
): Promise<HistoricalChartPatternScanOutput> {
  const canRun = deps.canRunNatively ?? canRunNatively;
  const describe = deps.describeNativeUnsupported ?? describeNativeUnsupportedScanners;
  const runBatch = deps.runBatch ?? runNativeOrTypeScriptScannerBatch;

  if (input.scannerIds.length === 0) {
    return { results: [], backend: 'typescript-required', reason: 'No chart patterns are selected.', cancelled: false };
  }
  if (input.bars.length < HISTORICAL_CHART_SCAN_MIN_BARS) {
    return {
      results: [],
      backend: 'typescript-required',
      reason: `Chart-pattern history needs at least ${HISTORICAL_CHART_SCAN_MIN_BARS} loaded bars.`,
      cancelled: false,
    };
  }
  if (input.shouldCancel?.()) {
    return { results: [], backend: 'native', cancelled: true };
  }

  const lookbackBars = Math.min(input.bars.length, NATIVE_SCAN_LIMITS.maxLookbackBars);
  if (!canRun(input.scannerIds, undefined, true, lookbackBars)) {
    return {
      results: [],
      backend: 'typescript-required',
      reason: describe(input.scannerIds, true, lookbackBars),
      cancelled: false,
    };
  }

  try {
    const outcome = await runBatch(
      {
        targets: [{ exchange: input.target.exchange, symbol: input.target.symbol }],
        scannerIds: input.scannerIds,
        lookbackBars,
        toDate: null,
        evaluateHistory: true,
        priceBasis: input.priceBasis.adjusted ? 'adjusted' : 'raw',
        includeDividendAdjustments: input.priceBasis.includeDividendAdjustments,
        includeRightsAdjustments: input.priceBasis.includeRightsAdjustments,
        alertRules: [],
        shouldCancel: input.shouldCancel,
      },
      {
        // The native attempt is the whole point of this call. A fallback here would
        // silently replace it with a different evaluation, so report it instead.
        runTypeScript: async () => ({
          results: [],
          alertTriggers: [],
          errors: ['Native historical chart-pattern evaluation is unavailable.'],
          scannedSymbols: 0,
          cancelled: true,
        }),
      },
    );

    if (outcome.backend !== 'native') {
      return {
        results: [],
        backend: 'typescript-required',
        reason: outcome.fallbackReason ?? outcome.errors[0],
        cancelled: outcome.cancelled,
      };
    }

    const matches = outcome.results.filter(
      (result) =>
        result.matched &&
        Boolean(result.chartPattern) &&
        (result.score ?? 0) >= input.minScore &&
        result.exchange === input.target.exchange &&
        result.symbol === input.target.symbol,
    );
    return {
      results: clusterToolbarChartPatternResults(matches, input.bars),
      backend: 'native',
      cancelled: outcome.cancelled,
    };
  } catch (error) {
    return {
      results: [],
      backend: 'typescript-required',
      reason: error instanceof Error ? error.message : String(error),
      cancelled: false,
    };
  }
}
