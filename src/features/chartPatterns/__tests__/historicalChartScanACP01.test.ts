import { describe, expect, it, vi } from 'vitest';
import type { EodBar, ScannerResult } from '@/features/scanner/types';
import type { NativeScannerRunOutcome } from '@/features/scanner/nativeScannerRun';
import { runHistoricalChartPatternScan } from '@/features/chartPatterns/historicalChartScan';
import type { runNativeOrTypeScriptScannerBatch } from '@/features/scanner/nativeScannerRun';

type RunBatchArgs = Parameters<typeof runNativeOrTypeScriptScannerBatch>;

function bars(count: number): EodBar[] {
  return Array.from({ length: count }, (_, index) => ({
    symbol: 'ABC',
    date: `2024-${String(1 + Math.floor(index / 28)).padStart(2, '0')}-${String(1 + (index % 28)).padStart(2, '0')}`,
    open: 100 + index,
    high: 102 + index,
    low: 98 + index,
    close: 101 + index,
    volume: 100_000,
  }));
}

function result(overrides: Partial<ScannerResult> = {}): ScannerResult {
  return {
    symbol: 'ABC',
    exchange: 'NSE',
    scannerId: 'chart_head_shoulders',
    scannerName: 'Head and Shoulders',
    categoryId: 'chart_reversal',
    categoryName: 'Chart Patterns - Reversals',
    date: '2024-02-20',
    matched: true,
    direction: 'bearish',
    score: 85,
    generatedAt: '2024-02-20T00:00:00.000Z',
    chartPattern: {
      family: 'reversal',
      confidence: 85,
      patternEndDate: '2024-02-20',
      patternStartDate: '2024-01-05',
      geometry: { family: 'head-and-shoulders' },
    },
    history: { firstMatchedDate: '2024-01-05', lastMatchedDate: '2024-02-20', matchCount: 30 },
    ...overrides,
  };
}

function nativeOutcome(results: ScannerResult[], cancelled = false): NativeScannerRunOutcome {
  return { backend: 'native', results, alertTriggers: [], errors: [], scannedSymbols: 1, cancelled };
}

const priceBasis = { adjusted: true, includeDividendAdjustments: false, includeRightsAdjustments: true };

describe('ACP-01 native historical chart-pattern scan', () => {
  it('asks the native engine for one explicit target with complete grouped history', async () => {
    const runBatch = vi.fn(async (..._args: RunBatchArgs) => nativeOutcome([result()]));
    const output = await runHistoricalChartPatternScan(
      { target: { exchange: 'NSE', symbol: 'ABC' }, bars: bars(300), scannerIds: ['chart_head_shoulders'], minScore: 65, priceBasis },
      { canRunNatively: () => true, runBatch },
    );

    expect(output.backend).toBe('native');
    expect(output.results).toHaveLength(1);
    expect(runBatch).toHaveBeenCalledOnce();
    const [options] = runBatch.mock.calls[0]!;
    expect(options.targets).toEqual([{ exchange: 'NSE', symbol: 'ABC' }]);
    expect(options.evaluateHistory).toBe(true);
    expect(options.lookbackBars).toBe(300);
    expect(options.priceBasis).toBe('adjusted');
    expect(options.includeDividendAdjustments).toBe(false);
    expect(options.includeRightsAdjustments).toBe(true);
    expect(options.alertRules).toEqual([]);
  });

  it('drops matches below the accepted score and other instruments', async () => {
    const runBatch = vi.fn(async (..._args: RunBatchArgs) =>
      nativeOutcome([
        result(),
        result({ date: '2023-05-10', score: 40, scannerId: 'chart_rectangle_range' }),
        result({ symbol: 'XYZ' }),
      ]),
    );
    const output = await runHistoricalChartPatternScan(
      { target: { exchange: 'NSE', symbol: 'ABC' }, bars: bars(300), scannerIds: ['chart_head_shoulders'], minScore: 65, priceBasis },
      { canRunNatively: () => true, runBatch },
    );
    expect(output.results.map((entry) => entry.scannerId)).toEqual(['chart_head_shoulders']);
  });

  it('keeps the existing TypeScript worker path when the shell cannot run the selection natively', async () => {
    const runBatch = vi.fn();
    const output = await runHistoricalChartPatternScan(
      { target: { exchange: 'NSE', symbol: 'ABC' }, bars: bars(300), scannerIds: ['chart_head_shoulders'], minScore: 65, priceBasis },
      { canRunNatively: () => false, describeNativeUnsupported: () => 'native history unavailable', runBatch },
    );
    expect(output.backend).toBe('typescript-required');
    expect(output.reason).toBe('native history unavailable');
    expect(output.results).toEqual([]);
    expect(runBatch).not.toHaveBeenCalled();
  });

  it('never draws results when the native attempt silently falls back', async () => {
    const runBatch = vi.fn(async (..._args: RunBatchArgs) => ({ ...nativeOutcome([]), backend: 'typescript-fallback' as const, fallbackReason: 'older shell' }));
    const output = await runHistoricalChartPatternScan(
      { target: { exchange: 'NSE', symbol: 'ABC' }, bars: bars(300), scannerIds: ['chart_head_shoulders'], minScore: 65, priceBasis },
      { canRunNatively: () => true, runBatch },
    );
    expect(output.backend).toBe('typescript-required');
    expect(output.reason).toBe('older shell');
    expect(output.results).toEqual([]);
  });

  it('reports cancellation without touching the drawing state', async () => {
    const runBatch = vi.fn(async (..._args: RunBatchArgs) => nativeOutcome([result()], true));
    const output = await runHistoricalChartPatternScan(
      { target: { exchange: 'NSE', symbol: 'ABC' }, bars: bars(300), scannerIds: ['chart_head_shoulders'], minScore: 65, priceBasis },
      { canRunNatively: () => true, runBatch },
    );
    expect(output.cancelled).toBe(true);
    expect(output.results).toHaveLength(1);
  });

  it('declines a request with no selected patterns or too little history', async () => {
    const runBatch = vi.fn();
    const empty = await runHistoricalChartPatternScan(
      { target: { exchange: 'NSE', symbol: 'ABC' }, bars: bars(300), scannerIds: [], minScore: 65, priceBasis },
      { canRunNatively: () => true, runBatch },
    );
    const short = await runHistoricalChartPatternScan(
      { target: { exchange: 'NSE', symbol: 'ABC' }, bars: bars(10), scannerIds: ['chart_head_shoulders'], minScore: 65, priceBasis },
      { canRunNatively: () => true, runBatch },
    );
    expect(empty.backend).toBe('typescript-required');
    expect(short.backend).toBe('typescript-required');
    expect(runBatch).not.toHaveBeenCalled();
  });
});
