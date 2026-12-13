import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_TOOLBAR_CHART_PATTERN_IDS,
  evaluateChartPatterns,
  evaluateToolbarChartPatterns,
  resolveToolbarChartPatternSelection,
  sortToolbarChartPatternResults,
  TOOLBAR_CHART_PATTERN_CONTEXT_BARS,
} from '@/features/chartPatterns/evaluation';
import {
  isNativeToolbarPriceBasisSupported,
  runToolbarChartPatternEvaluation,
  type ToolbarNativeCapabilities,
} from '@/features/chartPatterns/toolbarChartPatternService';
import type { ChartPatternEvaluationExecutor } from '@/features/chartPatterns/workerClient';
import type {
  NativeScannerRunOutcome,
  runNativeOrTypeScriptScannerBatch,
} from '@/features/scanner/nativeScannerRun';
import {
  CANONICAL_ADJUSTED_SCANNER_PRICE_BASIS,
  RAW_SCANNER_PRICE_BASIS,
} from '@/features/scanner/scannerChartPriceBasis';
import type { EodBar, ScannerResult } from '@/features/scanner/types';
import { NATIVE_CANONICAL_ADJUSTED_BASIS_KEY } from '@/platform/nativeScanContract';

const TARGET = { exchange: 'NSE', symbol: 'ACP02' };

function makeRectangleBars(length = 45): EodBar[] {
  return Array.from({ length }, (_, index) => {
    const date = new Date(Date.UTC(2025, 0, index + 1)).toISOString().slice(0, 10);
    const wave = index % 4 === 0 ? 104 : index % 4 === 2 ? 96 : 100;
    return {
      symbol: TARGET.symbol,
      date,
      open: wave - 0.5,
      high: wave + 1,
      low: wave - 1,
      close: wave,
      volume: 100_000,
    };
  });
}

function makeSyntheticHistory(length: number): EodBar[] {
  return Array.from({ length }, (_, index) => {
    const date = new Date(Date.UTC(2023, 0, index + 1)).toISOString().slice(0, 10);
    const close = 100 + index * 0.03 + Math.sin(index / 11) * 9 + Math.cos(index / 37) * 5;
    const open = close - Math.cos(index / 7);
    return {
      symbol: TARGET.symbol,
      date,
      open,
      high: Math.max(open, close) + 1.5,
      low: Math.min(open, close) - 1.5,
      close,
      volume: 120_000,
    };
  });
}

function makeNativeMatch(overrides: Partial<ScannerResult> = {}): ScannerResult {
  const date = overrides.date ?? '2025-02-10';
  return {
    symbol: TARGET.symbol,
    exchange: TARGET.exchange,
    scannerId: 'chart_head_shoulders',
    scannerName: 'Head and Shoulders',
    categoryId: 'chart_reversal',
    categoryName: 'Reversal Chart Patterns',
    date,
    matched: true,
    direction: 'bearish',
    score: 82,
    generatedAt: '2025-02-10T00:00:00.000Z',
    history: { firstMatchedDate: date, lastMatchedDate: date, matchCount: 2 },
    chartPattern: {
      family: 'reversal',
      confidence: 82,
      patternStartDate: '2025-01-20',
      patternEndDate: date,
      geometry: { family: 'head-and-shoulders' },
    },
    ...overrides,
  };
}

function fullNativeCapabilities(overrides: Partial<ToolbarNativeCapabilities> = {}): ToolbarNativeCapabilities {
  return {
    defaultEnabled: true,
    workerCount: 2,
    supportedPatternIds: [...DEFAULT_TOOLBAR_CHART_PATTERN_IDS, 'chart_rectangle_range'],
    adjustedBasisKey: NATIVE_CANONICAL_ADJUSTED_BASIS_KEY,
    maxLimits: { maxRules: 120 },
    ...overrides,
  };
}

function makeMockExecutor(results: ScannerResult[] = [], cancelled = false) {
  const executor: ChartPatternEvaluationExecutor = {
    evaluate: vi.fn(),
    evaluateToolbar: vi.fn(async () => ({ results, cancelled })),
    cancel: vi.fn(),
    dispose: vi.fn(),
  };
  return executor;
}

describe('ACP-02: Toolbar & Scanner chart-pattern unification and native fast path', () => {
  it('aligns Toolbar default selection, 520-bar window, and zero hidden score cutoff with Scanner Window', async () => {
    expect(TOOLBAR_CHART_PATTERN_CONTEXT_BARS).toBe(520);
    const defaultSelection = resolveToolbarChartPatternSelection(null);
    expect(defaultSelection.scannerIds).toEqual(DEFAULT_TOOLBAR_CHART_PATTERN_IDS);
    expect(defaultSelection.minScore).toBe(0);

    // Rectangle/Range (score 62) is no longer silently dropped by a hardcoded 65 cutoff
    const rectBars = makeRectangleBars(45);
    const scannerRect = await evaluateChartPatterns({
      target: TARGET,
      bars: rectBars,
      scannerIds: ['chart_rectangle_range'],
      evaluateHistory: true,
      executionMode: 'fast',
    });
    const toolbarRect = await evaluateToolbarChartPatterns({
      target: TARGET,
      bars: rectBars,
      scannerIds: ['chart_rectangle_range'],
      minScore: defaultSelection.minScore,
      executionMode: 'fast',
    });
    expect(toolbarRect.results.map((r) => [r.scannerId, r.date, r.history])).toEqual(
      sortToolbarChartPatternResults(scannerRect.historicalResults).map((r) => [r.scannerId, r.date, r.history]),
    );

    // Exact multi-pattern historical episode parity between Toolbar and Scanner Window
    const history = makeSyntheticHistory(340);
    const scannerOut = await evaluateChartPatterns({
      target: TARGET,
      bars: history,
      scannerIds: defaultSelection.scannerIds,
      evaluateHistory: true,
      executionMode: 'fast',
    });
    const toolbarOut = await evaluateToolbarChartPatterns({
      target: TARGET,
      bars: history,
      scannerIds: defaultSelection.scannerIds,
      minScore: defaultSelection.minScore,
      executionMode: 'fast',
    });
    const summarize = (list: ScannerResult[]) =>
      list.map((r) => ({
        scannerId: r.scannerId,
        direction: r.direction,
        date: r.date,
        score: r.score,
        history: r.history,
      }));
    expect(summarize(toolbarOut.results)).toEqual(
      summarize(sortToolbarChartPatternResults(scannerOut.historicalResults)),
    );
  }, 60_000);

  it('routes Daily Raw and Canonical Adjusted scans natively with full-history paging and never spawns a Web Worker', async () => {
    expect(isNativeToolbarPriceBasisSupported(RAW_SCANNER_PRICE_BASIS)).toBe(true);
    expect(isNativeToolbarPriceBasisSupported(CANONICAL_ADJUSTED_SCANNER_PRICE_BASIS)).toBe(true);
    expect(
      isNativeToolbarPriceBasisSupported({ adjusted: true, includeDividendAdjustments: true, includeRightsAdjustments: true }),
    ).toBe(false);
    expect(
      isNativeToolbarPriceBasisSupported({ adjusted: true, includeDividendAdjustments: false, includeRightsAdjustments: false }),
    ).toBe(false);

    const bars = makeRectangleBars(30);
    const nativeMatch = makeNativeMatch();
    const getWorkerExecutor = vi.fn(() => makeMockExecutor());
    const runNativeBatch = vi.fn<typeof runNativeOrTypeScriptScannerBatch>(async (): Promise<NativeScannerRunOutcome> => ({
      backend: 'native',
      results: [nativeMatch],
      alertTriggers: [],
      errors: [],
      scannedSymbols: 1,
      cancelled: false,
      nativeCounts: { targets: 1, matched: 1, noMatch: 0, skipped: 0, failed: 0 },
    }));

    const out = await runToolbarChartPatternEvaluation(
      {
        target: TARGET,
        bars,
        scannerIds: ['chart_head_shoulders'],
        minScore: 0,
        timeframe: 'D',
        priceBasis: CANONICAL_ADJUSTED_SCANNER_PRICE_BASIS,
        databasePath: 'DB_A',
        getActiveDatabasePath: () => 'DB_A',
        executionMode: 'fast',
        getWorkerExecutor,
      },
      {
        readCapabilities: async () => fullNativeCapabilities(),
        runNativeBatch,
      },
    );

    expect(out.backend).toBe('native');
    expect(out.cancelled).toBe(false);
    expect(out.results).toEqual([nativeMatch]);
    expect(getWorkerExecutor).not.toHaveBeenCalled();
    expect(runNativeBatch).toHaveBeenCalledOnce();
    expect(runNativeBatch.mock.calls[0]![0]).toMatchObject({
      targets: [TARGET],
      scannerIds: ['chart_head_shoulders'],
      lookbackBars: null,
      evaluateHistory: true,
      priceBasis: 'adjusted',
      includeDividendAdjustments: false,
      includeRightsAdjustments: true,
      expectedDatabasePath: 'DB_A',
    });
  });

  it('falls back cleanly to the TypeScript worker for non-Daily timeframes, non-canonical basis, older shells, or busy native runner', async () => {
    const bars = makeRectangleBars(30);
    const workerMatch = makeNativeMatch({ scannerName: 'Worker Result' });

    // 1. Weekly timeframe skips native completely
    const weeklyWorker = makeMockExecutor([workerMatch]);
    const runNativeBatch = vi.fn<typeof runNativeOrTypeScriptScannerBatch>();
    const weeklyOut = await runToolbarChartPatternEvaluation(
      {
        target: TARGET,
        bars,
        scannerIds: ['chart_head_shoulders'],
        minScore: 0,
        timeframe: 'W',
        priceBasis: CANONICAL_ADJUSTED_SCANNER_PRICE_BASIS,
        databasePath: 'DB_A',
        executionMode: 'fast',
        getWorkerExecutor: () => weeklyWorker,
      },
      { readCapabilities: async () => fullNativeCapabilities(), runNativeBatch },
    );
    expect(weeklyOut.backend).toBe('typescript-worker');
    expect(weeklyOut.results).toEqual([workerMatch]);
    expect(runNativeBatch).not.toHaveBeenCalled();

    // 2. Dividends ON skips native completely
    const divWorker = makeMockExecutor([workerMatch]);
    const divOut = await runToolbarChartPatternEvaluation(
      {
        target: TARGET,
        bars,
        scannerIds: ['chart_head_shoulders'],
        minScore: 0,
        timeframe: 'D',
        priceBasis: { adjusted: true, includeDividendAdjustments: true, includeRightsAdjustments: true },
        databasePath: 'DB_A',
        executionMode: 'fast',
        getWorkerExecutor: () => divWorker,
      },
      { readCapabilities: async () => fullNativeCapabilities(), runNativeBatch },
    );
    expect(divOut.backend).toBe('typescript-worker');
    expect(runNativeBatch).not.toHaveBeenCalled();

    // 3. Older shell (maxRules: 32 with 40 selected patterns) skips native
    const oldShellWorker = makeMockExecutor([workerMatch]);
    const oldShellOut = await runToolbarChartPatternEvaluation(
      {
        target: TARGET,
        bars,
        scannerIds: DEFAULT_TOOLBAR_CHART_PATTERN_IDS,
        minScore: 0,
        timeframe: 'D',
        priceBasis: RAW_SCANNER_PRICE_BASIS,
        databasePath: 'DB_A',
        executionMode: 'fast',
        getWorkerExecutor: () => oldShellWorker,
      },
      {
        readCapabilities: async () => fullNativeCapabilities({ maxLimits: { maxRules: 32 } }),
        runNativeBatch,
      },
    );
    expect(oldShellOut.backend).toBe('typescript-worker');
    expect(runNativeBatch).not.toHaveBeenCalled();

    // 4. Native RUN_ALREADY_ACTIVE / typescript-fallback falls back cleanly to TS worker
    const busyWorker = makeMockExecutor([workerMatch]);
    const busyNative = vi.fn<typeof runNativeOrTypeScriptScannerBatch>(async (): Promise<NativeScannerRunOutcome> => ({
      backend: 'typescript-fallback',
      fallbackReason: 'Another native scan run is already active.',
      results: [],
      alertTriggers: [],
      errors: [],
      scannedSymbols: 0,
      cancelled: false,
    }));
    const busyOut = await runToolbarChartPatternEvaluation(
      {
        target: TARGET,
        bars,
        scannerIds: ['chart_head_shoulders'],
        minScore: 0,
        timeframe: 'D',
        priceBasis: RAW_SCANNER_PRICE_BASIS,
        databasePath: 'DB_A',
        executionMode: 'fast',
        getWorkerExecutor: () => busyWorker,
      },
      { readCapabilities: async () => fullNativeCapabilities(), runNativeBatch: busyNative },
    );
    expect(busyOut.backend).toBe('typescript-worker');
    expect(busyOut.results).toEqual([workerMatch]);
    expect(busyWorker.evaluateToolbar).toHaveBeenCalledOnce();
  });

  it('never falls back to TypeScript when native cancels on DATABASE_CHANGED or user cancellation', async () => {
    const bars = makeRectangleBars(30);
    const getWorkerExecutor = vi.fn(() => makeMockExecutor([makeNativeMatch()]));
    const dbChangedNative = vi.fn<typeof runNativeOrTypeScriptScannerBatch>(async (): Promise<NativeScannerRunOutcome> => ({
      backend: 'native',
      results: [],
      alertTriggers: [],
      errors: ['Native scan cancelled because the active database changed.'],
      scannedSymbols: 0,
      cancelled: true,
    }));

    const out = await runToolbarChartPatternEvaluation(
      {
        target: TARGET,
        bars,
        scannerIds: ['chart_head_shoulders'],
        minScore: 0,
        timeframe: 'D',
        priceBasis: RAW_SCANNER_PRICE_BASIS,
        databasePath: 'DB_A',
        getActiveDatabasePath: () => 'DB_B',
        executionMode: 'fast',
        getWorkerExecutor,
      },
      { readCapabilities: async () => fullNativeCapabilities(), runNativeBatch: dbChangedNative },
    );

    expect(out.backend).toBe('native');
    expect(out.cancelled).toBe(true);
    expect(out.results).toEqual([]);
    expect(getWorkerExecutor).not.toHaveBeenCalled();
  });
});
