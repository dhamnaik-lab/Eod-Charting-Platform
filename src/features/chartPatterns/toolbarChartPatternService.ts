import type { WorkspaceTimeframe } from '@/features/workspace/workspacePersistence';
import {
  sortToolbarChartPatternResults,
  TOOLBAR_CHART_PATTERN_MIN_BARS,
  type ScannerExecutionMode,
} from '@/features/chartPatterns/evaluation';
import type { ChartPatternEvaluationExecutor } from '@/features/chartPatterns/workerClient';
import {
  canRunNatively,
  runNativeOrTypeScriptScannerBatch,
} from '@/features/scanner/nativeScannerRun';
import type { ScannerChartPriceBasis } from '@/features/scanner/scannerChartPriceBasis';
import type { EodBar, ScannerResult } from '@/features/scanner/types';
import { NATIVE_CANONICAL_ADJUSTED_BASIS_KEY } from '@/platform/nativeScanContract';
import { readNativeScannerCapabilities } from '@/platform/nativeScannerBridge';

/**
 * ACP-02: Unified Toolbar chart-pattern evaluation service.
 *
 * Routes eligible Daily Raw and Canonical Adjusted (`eod_adjusted/`) toolbar scans
 * through the existing Native Rust historical pattern executor (`lookbackBars: null`,
 * `evaluateHistory: true`), so >5,000-bar histories page natively with exact 260-bar
 * window and `HistoricalGroups` parity.
 *
 * Automatically fails closed to the TypeScript Web Worker on non-Daily timeframes,
 * non-canonical adjustments (Dividends ON / Rights OFF), stale/uninitialized
 * `eod_adjusted/`, older shells, `RUN_ALREADY_ACTIVE`, or native target errors.
 * Never falls back on `DATABASE_CHANGED` or user cancellation.
 */

export interface ToolbarNativeCapabilities {
  defaultEnabled: boolean;
  workerCount: number;
  supportedPatternIds: readonly string[];
  adjustedBasisKey?: string;
  maxLimits?: { maxRules?: number };
}

export interface ToolbarChartPatternRunInput {
  target: { exchange: string; symbol: string };
  bars: EodBar[];
  scannerIds: string[];
  minScore: number;
  timeframe: WorkspaceTimeframe;
  priceBasis: ScannerChartPriceBasis;
  databasePath: string | null;
  getActiveDatabasePath?: () => string | null;
  executionMode: ScannerExecutionMode;
  getWorkerExecutor: () => ChartPatternEvaluationExecutor;
  shouldCancel?: () => boolean;
  /** P1 "Current setups": latest-bar check only, as the Daily Scan does. */
  latestBarOnly?: boolean;
  /**
   * P1: native lookback in bars (the same window as `bars`); null or omitted scans the full
   * history (today's History behaviour).
   */
  lookbackBars?: number | null;
}

export interface ToolbarChartPatternRunOutput {
  results: ScannerResult[];
  backend: 'native' | 'typescript-worker';
  cancelled: boolean;
  fallbackReason?: string;
}

export interface ToolbarChartPatternRunDeps {
  canRunNatively?: typeof canRunNatively;
  readCapabilities?: () => Promise<ToolbarNativeCapabilities>;
  runNativeBatch?: typeof runNativeOrTypeScriptScannerBatch;
}

export function isNativeToolbarPriceBasisSupported(priceBasis: ScannerChartPriceBasis): boolean {
  if (!priceBasis.adjusted) {
    return !priceBasis.includeDividendAdjustments && !priceBasis.includeRightsAdjustments;
  }
  return !priceBasis.includeDividendAdjustments && priceBasis.includeRightsAdjustments;
}

export async function runToolbarChartPatternEvaluation(
  input: ToolbarChartPatternRunInput,
  deps: ToolbarChartPatternRunDeps = {},
): Promise<ToolbarChartPatternRunOutput> {
  if (input.shouldCancel?.()) {
    return { results: [], backend: 'typescript-worker', cancelled: true };
  }
  if (input.scannerIds.length === 0 || input.bars.length < TOOLBAR_CHART_PATTERN_MIN_BARS) {
    return { results: [], backend: 'typescript-worker', cancelled: false };
  }

  const runWorkerFallback = async (fallbackReason?: string): Promise<ToolbarChartPatternRunOutput> => {
    if (input.shouldCancel?.()) {
      return {
        results: [],
        backend: 'typescript-worker',
        cancelled: true,
        ...(fallbackReason ? { fallbackReason } : {}),
      };
    }
    const executor = input.getWorkerExecutor();
    const evaluation = await executor.evaluateToolbar({
      target: input.target,
      bars: input.bars,
      scannerIds: input.scannerIds,
      minScore: input.minScore,
      executionMode: input.executionMode,
      shouldCancel: input.shouldCancel,
      ...(input.latestBarOnly ? { latestBarOnly: true } : {}),
    });
    if (evaluation.cancelled || input.shouldCancel?.()) {
      return {
        results: [],
        backend: 'typescript-worker',
        cancelled: true,
        ...(fallbackReason ? { fallbackReason } : {}),
      };
    }
    return {
      results: sortToolbarChartPatternResults(evaluation.results),
      backend: 'typescript-worker',
      cancelled: false,
      ...(fallbackReason ? { fallbackReason } : {}),
    };
  };

  if (input.timeframe !== 'D') {
    return runWorkerFallback('Non-daily chart timeframes use the TypeScript worker.');
  }
  if (!input.databasePath) {
    return runWorkerFallback('Active database path is unavailable for native scanning.');
  }
  if (!isNativeToolbarPriceBasisSupported(input.priceBasis)) {
    return runWorkerFallback('Non-canonical price basis uses the TypeScript worker.');
  }

  const canRun = deps.canRunNatively ?? canRunNatively;
  const latestBarOnly = input.latestBarOnly === true;
  const lookbackBars = input.lookbackBars ?? null;
  if (!canRun(input.scannerIds, undefined, !latestBarOnly, lookbackBars)) {
    return runWorkerFallback('Selected chart patterns are not natively supported.');
  }

  const readCapabilities = deps.readCapabilities ?? readNativeScannerCapabilities;
  const capabilities = await readCapabilities().catch(() => null);
  if (input.shouldCancel?.()) {
    return { results: [], backend: 'native', cancelled: true };
  }
  if (!capabilities || !capabilities.defaultEnabled || capabilities.workerCount <= 0) {
    return runWorkerFallback('Native scanner backend is unavailable in this shell.');
  }

  const supportedMaxRules = capabilities.maxLimits?.maxRules ?? 32;
  if (input.scannerIds.length > supportedMaxRules) {
    return runWorkerFallback(
      `Shell native rule limit (${supportedMaxRules}) is below the selected count (${input.scannerIds.length}).`,
    );
  }
  const supportedPatterns = new Set(capabilities.supportedPatternIds ?? []);
  if (input.scannerIds.some((id) => !supportedPatterns.has(id))) {
    return runWorkerFallback('One or more selected patterns are not advertised by this shell.');
  }
  if (
    input.priceBasis.adjusted &&
    capabilities.adjustedBasisKey !== NATIVE_CANONICAL_ADJUSTED_BASIS_KEY
  ) {
    return runWorkerFallback('Shell does not advertise canonical adjusted native scanning.');
  }

  const runNativeBatch = deps.runNativeBatch ?? runNativeOrTypeScriptScannerBatch;
  let fallbackTriggered = false;
  try {
    const outcome = await runNativeBatch(
      {
        targets: [{ exchange: input.target.exchange, symbol: input.target.symbol }],
        scannerIds: input.scannerIds,
        lookbackBars,
        toDate: null,
        evaluateHistory: !latestBarOnly,
        priceBasis: input.priceBasis.adjusted ? 'adjusted' : 'raw',
        includeDividendAdjustments: input.priceBasis.adjusted ? input.priceBasis.includeDividendAdjustments : false,
        includeRightsAdjustments: input.priceBasis.adjusted ? input.priceBasis.includeRightsAdjustments : false,
        alertRules: [],
        shouldCancel: input.shouldCancel,
        expectedDatabasePath: input.databasePath,
        getActiveDatabasePath: input.getActiveDatabasePath,
      },
      {
        runTypeScript: async () => {
          fallbackTriggered = true;
          return {
            results: [],
            alertTriggers: [],
            errors: [],
            scannedSymbols: 0,
            cancelled: false,
          };
        },
        ...(deps.readCapabilities
          ? { readCapabilities: deps.readCapabilities as typeof readNativeScannerCapabilities }
          : {}),
      },
    );

    if (outcome.backend === 'native') {
      if (outcome.cancelled || input.shouldCancel?.()) {
        return { results: [], backend: 'native', cancelled: true };
      }
      if ((outcome.nativeCounts?.failed ?? 0) > 0) {
        return runWorkerFallback(outcome.errors[0] ?? 'Native chart-pattern scan reported a target error.');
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
        results: sortToolbarChartPatternResults(matches),
        backend: 'native',
        cancelled: false,
      };
    }

    return runWorkerFallback(
      outcome.fallbackReason ?? (fallbackTriggered ? outcome.errors[0] : 'Native scan fell back to TypeScript.'),
    );
  } catch (error) {
    if (input.shouldCancel?.()) {
      return { results: [], backend: 'native', cancelled: true };
    }
    return runWorkerFallback(error instanceof Error ? error.message : String(error));
  }
}
