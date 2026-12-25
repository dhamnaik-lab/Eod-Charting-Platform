import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  NATIVE_CANONICAL_ADJUSTED_BASIS_KEY,
  NATIVE_SCAN_CONTRACT_VERSION,
  NATIVE_SCAN_EVENT_VERSION,
  NATIVE_SCAN_SCHEMA_VERSION,
  NATIVE_SUPPORTED_PATTERN_IDS,
  createNativeScannerCapabilitiesV1,
} from '@/features/scanner/nativeScanContract';
import { readNativeScannerCapabilities } from '@/platform/nativeScannerBridge';
import { CANONICAL_ADJUSTED_SCANNER_PRICE_BASIS } from '@/plugins/scanner/scannerChartPriceBasis';
import { runNativeOrTypeScriptScannerBatch } from '@/plugins/scanner/nativeScannerRun';
import { runCoreEodScannerBatch } from '@/plugins/scanner/scannerRunner';
import type { ScannerRunOutput } from '@/plugins/scanner/types';

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@/platform/tauriDesktop', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/platform/tauriDesktop')>(),
  getTauriCore: async () => ({ invoke }),
}));

afterEach(() => {
  vi.clearAllMocks();
});

function makeTsOutput(): ScannerRunOutput {
  return {
    results: [
      {
        symbol: 'TCS',
        exchange: 'NSE',
        scannerId: 'gap_up',
        scannerName: 'Gap Up',
        categoryId: 'price_action',
        categoryName: 'Price Action',
        date: '2025-02-25',
        matched: true,
        direction: 'bullish',
        priceBasis: CANONICAL_ADJUSTED_SCANNER_PRICE_BASIS,
        generatedAt: '2025-02-25T00:00:00.000Z',
      },
    ],
    alertTriggers: [],
    errors: [],
    scannedSymbols: 1,
    cancelled: false,
  };
}

describe('Phase 3 native adjusted scanner capabilities, routing, and fail-closed guards', () => {
  it('propagates adjustedBasisKey only when Rust advertises a valid contract and workers', async () => {
    invoke.mockResolvedValueOnce({
      contractVersion: NATIVE_SCAN_CONTRACT_VERSION,
      schemaVersion: NATIVE_SCAN_SCHEMA_VERSION,
      defaultEnabled: true,
      workerCount: 4,
      supportedPatternIds: [...NATIVE_SUPPORTED_PATTERN_IDS],
      adjustedBasisKey: NATIVE_CANONICAL_ADJUSTED_BASIS_KEY,
      maxRules: 120,
      maxLookbackBars: 5000,
    });
    const supported = await readNativeScannerCapabilities();
    expect(supported.adjustedBasisKey).toBe(NATIVE_CANONICAL_ADJUSTED_BASIS_KEY);

    // Older shell omitting adjustedBasisKey must not fabricate it.
    invoke.mockResolvedValueOnce({
      contractVersion: NATIVE_SCAN_CONTRACT_VERSION,
      schemaVersion: NATIVE_SCAN_SCHEMA_VERSION,
      defaultEnabled: true,
      workerCount: 4,
      supportedPatternIds: [...NATIVE_SUPPORTED_PATTERN_IDS],
    });
    expect((await readNativeScannerCapabilities()).adjustedBasisKey).toBeUndefined();

    // 0 workers invalidates the contract, so adjustedBasisKey is omitted.
    invoke.mockResolvedValueOnce({
      contractVersion: NATIVE_SCAN_CONTRACT_VERSION,
      schemaVersion: NATIVE_SCAN_SCHEMA_VERSION,
      defaultEnabled: true,
      workerCount: 0,
      supportedPatternIds: [],
      adjustedBasisKey: NATIVE_CANONICAL_ADJUSTED_BASIS_KEY,
    });
    expect((await readNativeScannerCapabilities()).adjustedBasisKey).toBeUndefined();
    expect(createNativeScannerCapabilitiesV1(4).adjustedBasisKey).toBeUndefined();
  });

  it('sends canonical Option A adjusted payload and stamps priceBasis on native results', async () => {
    const start = vi.fn(async (request) => ({
      accepted: true as const,
      runId: request.requestedRunId,
      schemaVersion: 1 as const,
      databaseIdentity: 'E:/DB#1',
      workerCount: 2,
      totalTargets: 1,
    }));
    const runTypeScript = vi.fn(async () => makeTsOutput());
    const publishedChunks: unknown[] = [];

    const outcome = await runNativeOrTypeScriptScannerBatch(
      {
        targets: [{ exchange: 'NSE', symbol: 'TCS' }],
        scannerIds: ['gap_up'],
        lookbackBars: 250,
        evaluateHistory: false,
        priceBasis: 'adjusted',
        includeDividendAdjustments: false,
        includeRightsAdjustments: true,
        alertRules: [],
        expectedDatabasePath: 'E:/DB',
        getActiveDatabasePath: () => 'E:/DB',
        onResultChunk: (chunk) => publishedChunks.push(...chunk),
      },
      {
        runTypeScript,
        start,
        cancel: vi.fn(async () => ({ runId: 'r', cancelRequested: true, alreadyFinished: true })),
        readCapabilities: async () => ({
          ...createNativeScannerCapabilitiesV1(4),
          defaultEnabled: true,
          adjustedBasisKey: NATIVE_CANONICAL_ADJUSTED_BASIS_KEY,
        }),
        subscribe: async (runId, handlers) => {
          queueMicrotask(() => {
            handlers.onMatches?.({
              eventVersion: NATIVE_SCAN_EVENT_VERSION,
              runId,
              sequence: 1,
              databaseIdentity: 'E:/DB#1',
              matches: [
                {
                  exchange: 'NSE',
                  symbol: 'TCS',
                  ruleId: 'gap_up',
                  scannerName: 'Gap Up',
                  categoryId: 'price_action',
                  categoryName: 'Price Action',
                  direction: 'bullish',
                  reasons: ['Today opened at 104, gapping up above yesterday high (101)'],
                  date: '2025-02-25',
                  values: { open: 104, prev_high: 101, gap_pct: 2.97 },
                  source: 'EODScannerPlugin_v1',
                },
              ],
            });
            handlers.onComplete?.({
              eventVersion: NATIVE_SCAN_EVENT_VERSION,
              runId,
              sequence: 2,
              databaseIdentity: 'E:/DB#1',
              cancelled: false,
              durationMs: 4,
              counts: { targets: 1, matched: 1, noMatch: 0, skipped: 0, failed: 0 },
              diagnostics: [],
            });
          });
          return () => {};
        },
      },
    );

    expect(runTypeScript).not.toHaveBeenCalled();
    expect(start).toHaveBeenCalledTimes(1);
    expect(start.mock.calls[0]?.[0].evaluation).toEqual({
      asOfDate: null,
      lookbackBars: 250,
      evaluateHistory: false,
      priceBasis: 'adjusted',
      includeDividendAdjustments: false,
      includeRightsAdjustments: true,
    });
    expect(outcome.backend).toBe('native');
    expect(outcome.results).toHaveLength(1);
    expect(outcome.results[0]?.priceBasis).toEqual(CANONICAL_ADJUSTED_SCANNER_PRICE_BASIS);
    expect(publishedChunks).toHaveLength(1);
  });

  it('fails closed to TypeScript for non-canonical adjusted flags without calling native start', async () => {
    for (const flags of [
      { includeDividendAdjustments: true, includeRightsAdjustments: true },
      { includeDividendAdjustments: false, includeRightsAdjustments: false },
    ]) {
      const start = vi.fn();
      const runTypeScript = vi.fn(async () => makeTsOutput());
      const readCapabilities = vi.fn();

      const outcome = await runNativeOrTypeScriptScannerBatch(
        {
          targets: [{ exchange: 'NSE', symbol: 'TCS' }],
          scannerIds: ['gap_up'],
          lookbackBars: 250,
          evaluateHistory: false,
          priceBasis: 'adjusted',
          ...flags,
          alertRules: [],
        },
        { runTypeScript, start, readCapabilities },
      );
      expect(outcome.backend).toBe('typescript-fallback');
      expect(outcome.fallbackReason).toContain('Non-canonical');
      expect(start).not.toHaveBeenCalled();
      expect(readCapabilities).not.toHaveBeenCalled();
      expect(runTypeScript).toHaveBeenCalledTimes(1);
    }
  });

  it('fails closed to TypeScript when an older executable lacks adjustedBasisKey', async () => {
    const start = vi.fn();
    const runTypeScript = vi.fn(async () => makeTsOutput());

    const outcome = await runNativeOrTypeScriptScannerBatch(
      {
        targets: [{ exchange: 'NSE', symbol: 'TCS' }],
        scannerIds: ['gap_up'],
        lookbackBars: 250,
        evaluateHistory: false,
        priceBasis: 'adjusted',
        includeDividendAdjustments: false,
        includeRightsAdjustments: true,
        alertRules: [],
      },
      {
        runTypeScript,
        start,
        readCapabilities: async () => createNativeScannerCapabilitiesV1(4),
      },
    );

    expect(outcome.backend).toBe('typescript-fallback');
    expect(outcome.fallbackReason).toContain('canonical adjusted');
    expect(start).not.toHaveBeenCalled();
    expect(runTypeScript).toHaveBeenCalledTimes(1);
  });

  it('falls back whole-run to TypeScript when the native source cannot be opened at start', async () => {
    const start = vi.fn(async () => {
      throw {
        code: 'native-scan-source-failed',
        message: 'The database could not be opened.',
      };
    });
    const runTypeScript = vi.fn(async () => makeTsOutput());

    const outcome = await runNativeOrTypeScriptScannerBatch(
      {
        targets: [{ exchange: 'NSE', symbol: 'TCS' }],
        scannerIds: ['gap_up'],
        lookbackBars: 250,
        evaluateHistory: false,
        priceBasis: 'adjusted',
        includeDividendAdjustments: false,
        includeRightsAdjustments: true,
        alertRules: [],
        expectedDatabasePath: 'E:/DB',
        getActiveDatabasePath: () => 'E:/DB',
      },
      {
        runTypeScript,
        start,
        cancel: vi.fn(async () => ({ runId: 'r', cancelRequested: true, alreadyFinished: true })),
        subscribe: async () => () => {},
        readCapabilities: async () => ({
          ...createNativeScannerCapabilitiesV1(4),
          adjustedBasisKey: NATIVE_CANONICAL_ADJUSTED_BASIS_KEY,
        }),
      },
    );

    expect(outcome.backend).toBe('typescript-fallback');
    expect(outcome.fallbackReason).toContain('The database could not be opened.');
    expect(runTypeScript).toHaveBeenCalledTimes(1);
  });

  it('preserves ABA database-changed cancellation in adjusted mode without running TypeScript', async () => {
    const start = vi.fn(async () => {
      throw {
        code: 'native-scan-database-changed',
        message: 'The registered database selection changed during native scan setup.',
      };
    });
    const runTypeScript = vi.fn(async () => makeTsOutput());

    const outcome = await runNativeOrTypeScriptScannerBatch(
      {
        targets: [{ exchange: 'NSE', symbol: 'TCS' }],
        scannerIds: ['gap_up'],
        lookbackBars: 250,
        evaluateHistory: false,
        priceBasis: 'adjusted',
        includeDividendAdjustments: false,
        includeRightsAdjustments: true,
        alertRules: [],
        expectedDatabasePath: 'E:/DB',
        getActiveDatabasePath: () => 'E:/DB',
      },
      {
        runTypeScript,
        start,
        cancel: vi.fn(async () => ({ runId: 'r', cancelRequested: true, alreadyFinished: true })),
        subscribe: async () => () => {},
        readCapabilities: async () => ({
          ...createNativeScannerCapabilitiesV1(4),
          adjustedBasisKey: NATIVE_CANONICAL_ADJUSTED_BASIS_KEY,
        }),
      },
    );

    expect(outcome.cancelled).toBe(true);
    expect(outcome.results).toEqual([]);
    expect(runTypeScript).not.toHaveBeenCalled();
  });

  it('forwards adjusted flags and stamps priceBasis in runCoreEodScannerBatch while leaving raw call shape intact', async () => {
    const bars = [
      { date: '2025-02-24', open: 100, high: 101, low: 99, close: 100, volume: 1000 },
      { date: '2025-02-25', open: 103, high: 105, low: 102, close: 104, volume: 2000 },
    ];
    const getEodData = vi.fn(async () => ({
      requestedSymbol: 'TCS',
      requestedExchange: 'NSE',
      adjusted: true,
      includeDividendAdjustments: false,
      includeRightsAdjustments: true,
      instrument: null,
      bars,
      events: [],
    }));

    const adjustedOut = await runCoreEodScannerBatch(
      { getEodData },
      {
        targets: [{ exchange: 'NSE', symbol: 'TCS' }],
        scannerIds: ['gap_up'],
        lookbackBars: 250,
        priceBasis: 'adjusted',
        includeDividendAdjustments: false,
        includeRightsAdjustments: true,
      },
    );
    expect(getEodData).toHaveBeenCalledWith({
      symbol: 'TCS',
      exchange: 'NSE',
      to: undefined,
      databasePath: undefined,
      adjusted: true,
      includeDividendAdjustments: false,
      includeRightsAdjustments: true,
    });
    expect(adjustedOut.results).toHaveLength(1);
    expect(adjustedOut.results[0]?.priceBasis).toEqual(CANONICAL_ADJUSTED_SCANNER_PRICE_BASIS);

    getEodData.mockClear();
    const rawOut = await runCoreEodScannerBatch(
      { getEodData },
      {
        targets: [{ exchange: 'NSE', symbol: 'TCS' }],
        scannerIds: ['gap_up'],
        lookbackBars: 250,
      },
    );
    expect(getEodData).toHaveBeenCalledWith({
      symbol: 'TCS',
      exchange: 'NSE',
      to: undefined,
      databasePath: undefined,
    });
    expect(rawOut.results).toHaveLength(1);
    expect(rawOut.results[0]?.priceBasis).toBeUndefined();
  });

  it('stays native and names the symbols with calculated prices and the one it could not read', async () => {
    const symbols = ['OLD', 'BAD', 'TCS'];
    const runTypeScript = vi.fn(async () => makeTsOutput());
    const outcome = await runNativeOrTypeScriptScannerBatch(
      {
        targets: symbols.map((symbol) => ({ exchange: 'NSE', symbol })),
        scannerIds: ['gap_up'],
        lookbackBars: 250,
        evaluateHistory: false,
        priceBasis: 'adjusted',
        includeDividendAdjustments: false,
        includeRightsAdjustments: true,
        alertRules: [],
        expectedDatabasePath: 'E:/DB',
        getActiveDatabasePath: () => 'E:/DB',
      },
      {
        runTypeScript,
        start: async (request) => ({
          accepted: true as const, runId: request.requestedRunId, schemaVersion: 1 as const,
          databaseIdentity: 'E:/DB#1', workerCount: 2, totalTargets: 3,
        }),
        cancel: vi.fn(async () => ({ runId: 'r', cancelRequested: true, alreadyFinished: true })),
        readCapabilities: async () => ({
          ...createNativeScannerCapabilitiesV1(4),
          adjustedBasisKey: NATIVE_CANONICAL_ADJUSTED_BASIS_KEY,
        }),
        subscribe: async (runId, handlers) => {
          queueMicrotask(() => handlers.onComplete?.({
            eventVersion: NATIVE_SCAN_EVENT_VERSION, runId, sequence: 1, databaseIdentity: 'E:/DB#1',
            cancelled: false, durationMs: 4,
            counts: { targets: 3, matched: 0, noMatch: 2, skipped: 0, failed: 1 },
            diagnostics: [{ code: 'target-error', message: 'NSE:BAD: damaged file', target: { exchange: 'NSE', symbol: 'BAD' } }],
            calculatedAdjustedTargets: [{ exchange: 'NSE', symbol: 'OLD' }],
            workersUsed: 2,
            stepTimes: { readMs: 3, rulesMs: 4, alertsMs: 0 },
          }));
          return () => {};
        },
      },
    );
    expect(runTypeScript).not.toHaveBeenCalled();
    expect(outcome.backend).toBe('native');
    expect(outcome.nativeTimes).toEqual({ durationMs: 4, workers: 2, steps: { readMs: 3, rulesMs: 4, alertsMs: 0 } });
    expect(outcome.calculatedTargets).toEqual([{ exchange: 'NSE', symbol: 'OLD' }]);
    expect(outcome.errors).toEqual(['NSE:BAD: damaged file']);
    expect(outcome.unreadTargets).toEqual([{ exchange: 'NSE', symbol: 'BAD', reason: 'NSE:BAD: damaged file' }]);
  });
});
