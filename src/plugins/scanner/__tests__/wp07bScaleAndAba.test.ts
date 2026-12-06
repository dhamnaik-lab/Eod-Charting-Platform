import { describe, expect, it, vi } from 'vitest';
import type { EodAlertRule } from '@/features/alerts/eodAlerts';
import {
  createNativeScannerCapabilitiesV1,
  NATIVE_SCAN_LIMITS,
  type NativeScanErrorEventV1,
  type NativeScanMatchBatchEventV1,
} from '@/features/scanner/nativeScanContract';
import {
  runNativeOrTypeScriptScannerBatch,
  type NativeScannerRunDeps,
} from '@/plugins/scanner/nativeScannerRun';
import type { ScannerRunOutput } from '@/plugins/scanner/types';

function makeTargets(count: number) {
  return Array.from({ length: count }, (_, i) => ({
    exchange: i % 2 === 0 ? 'NSE' : 'BSE',
    symbol: i % 2 === 0 ? `SYM${i}` : String(500000 + i),
  }));
}

function makePriceAlert(): EodAlertRule {
  return {
    id: 'price-bse-500325',
    enabled: true,
    locked: true,
    name: 'BSE 500325 Close Above 100',
    scope: 'any-scanned-symbol',
    conditionType: 'price',
    frequency: 'once_per_symbol_date',
    priceField: 'close',
    operator: 'above',
    value: 100,
    message: '',
    lastTriggeredKey: null,
    lastTriggeredAt: null,
    triggeredKeys: [],
    createdAt: '2026-12-06T00:00:00.000Z',
    updatedAt: '2026-12-06T00:00:00.000Z',
  };
}

function tsFallbackResult(): ScannerRunOutput {
  return {
    results: [],
    alertTriggers: [],
    errors: [],
    scannedSymbols: 1,
    cancelled: false,
  };
}

describe('WP-07B: target scale pre-gate and DB-switch ABA cancellation', () => {
  it('pre-gates > 5,000 explicit targets to TypeScript without calling native start IPC', async () => {
    const runTypeScript = vi.fn(async () => tsFallbackResult());
    const start = vi.fn();
    const overLimitTargets = makeTargets(NATIVE_SCAN_LIMITS.maxExplicitTargets + 1);

    const scanOutcome = await runNativeOrTypeScriptScannerBatch(
      {
        targets: overLimitTargets,
        scannerIds: ['gap_up'],
        lookbackBars: 250,
        evaluateHistory: false,
        alertRules: [],
      },
      { runTypeScript, start },
    );
    expect(scanOutcome.backend).toBe('typescript-fallback');
    expect(scanOutcome.fallbackReason).toContain('5,000 targets');
    expect(start).not.toHaveBeenCalled();
    expect(runTypeScript).toHaveBeenCalledTimes(1);

    const alertRunTypeScript = vi.fn(async () => tsFallbackResult());
    const alertStart = vi.fn();
    const alertOutcome = await runNativeOrTypeScriptScannerBatch(
      {
        targets: overLimitTargets,
        scannerIds: [],
        lookbackBars: 250,
        evaluateHistory: false,
        alertRules: [makePriceAlert()],
      },
      {
        runTypeScript: alertRunTypeScript,
        start: alertStart,
        readCapabilities: async () => ({
          ...createNativeScannerCapabilitiesV1(2),
          barAlerts: { evaluatorVersion: 1, maxRules: 128, maxHits: 4096, alertOnly: true },
        }),
      },
    );
    expect(alertOutcome.backend).toBe('typescript-fallback');
    expect(alertOutcome.fallbackReason).toContain('5,000 targets');
    expect(alertStart).not.toHaveBeenCalled();
    expect(alertRunTypeScript).toHaveBeenCalledTimes(1);
  });

  it('cancels without TypeScript fallback when start IPC rejects with native-scan-database-changed (ABA)', async () => {
    const runTypeScript = vi.fn(async () => tsFallbackResult());
    const onResultChunk = vi.fn();
    const start = vi.fn(async () => {
      throw {
        code: 'native-scan-database-changed',
        message: 'Database selection revision changed before scan start.',
      };
    });

    const outcome = await runNativeOrTypeScriptScannerBatch(
      {
        targets: [{ exchange: 'BSE', symbol: '500325' }],
        scannerIds: ['gap_up'],
        lookbackBars: 250,
        evaluateHistory: false,
        alertRules: [],
        expectedDatabasePath: 'E:\\DB\\A',
        getActiveDatabasePath: () => 'E:\\DB\\A', // ABA: path matches, but backend revision changed
        onResultChunk,
      },
      {
        runTypeScript,
        start,
        subscribe: async () => () => undefined,
        cancel: async () => ({ runId: 'run-aba', cancelRequested: true, alreadyFinished: true }),
      },
    );

    expect(outcome.backend).toBe('native');
    expect(outcome.cancelled).toBe(true);
    expect(outcome.results).toEqual([]);
    expect(outcome.alertTriggers).toEqual([]);
    expect(onResultChunk).not.toHaveBeenCalled();
    expect(runTypeScript).not.toHaveBeenCalled();
  });

  it('discards buffered matches and never runs TS fallback on mid-run native-scan-database-changed error', async () => {
    const runTypeScript = vi.fn(async () => tsFallbackResult());
    const onResultChunk = vi.fn();
    let listeners: Parameters<NonNullable<NativeScannerRunDeps['subscribe']>>[1] | null = null;

    const outcome = await runNativeOrTypeScriptScannerBatch(
      {
        targets: [{ exchange: 'BSE', symbol: '500325' }],
        scannerIds: ['gap_up'],
        lookbackBars: 250,
        evaluateHistory: false,
        alertRules: [],
        expectedDatabasePath: 'E:\\DB\\A',
        getActiveDatabasePath: () => 'E:\\DB\\A',
        onResultChunk,
      },
      {
        runTypeScript,
        newRunId: () => 'run-aba-mid',
        subscribe: async (_runId, handlers) => {
          listeners = handlers;
          return () => undefined;
        },
        start: async (request) => {
          queueMicrotask(() => {
            const batch: NativeScanMatchBatchEventV1 = {
              eventVersion: 1,
              runId: request.requestedRunId,
              sequence: 1,
              databaseIdentity: 'E:\\DB\\A#100',
              matches: [
                {
                  exchange: 'BSE',
                  symbol: '500325',
                  ruleId: 'gap_up',
                  date: '2026-12-06',
                  scannerName: 'Gap Up',
                  categoryId: 'core_ohlcv',
                  categoryName: 'Core OHLCV',
                  direction: 'bullish',
                  score: 75,
                  reasons: ['Open gapped above previous high'],
                  values: { open: 120 },
                  source: 'core-eod-scanner',
                },
              ],
            };
            listeners?.onMatches?.(batch);
            const err: NativeScanErrorEventV1 = {
              eventVersion: 1,
              runId: request.requestedRunId,
              sequence: 2,
              databaseIdentity: 'E:\\DB\\A#100',
              code: 'native-scan-database-changed',
              message: 'Native scan stopped because its database selection or file identity changed.',
              counts: { targets: 1, matched: 0, noMatch: 0, skipped: 0, failed: 0 },
              diagnostics: [],
            };
            listeners?.onError?.(err);
          });
          return {
            accepted: true,
            runId: request.requestedRunId,
            schemaVersion: 1,
            databaseIdentity: 'E:\\DB\\A#100',
            workerCount: 1,
            totalTargets: 1,
          };
        },
        cancel: async () => ({ runId: 'run-aba-mid', cancelRequested: true, alreadyFinished: true }),
      },
    );

    expect(outcome.backend).toBe('native');
    expect(outcome.cancelled).toBe(true);
    expect(outcome.results).toEqual([]);
    expect(onResultChunk).not.toHaveBeenCalled();
    expect(runTypeScript).not.toHaveBeenCalled();
  });
});
