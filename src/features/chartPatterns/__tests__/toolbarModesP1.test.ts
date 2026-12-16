import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { evaluateToolbarChartPatterns } from '@/features/chartPatterns/evaluation';
import { buildToolbarChartPatternCacheKey } from '@/features/chartPatterns/toolbarChartPatternCache';
import {
  runToolbarChartPatternEvaluation,
  type ToolbarNativeCapabilities,
} from '@/features/chartPatterns/toolbarChartPatternService';
import {
  DEFAULT_TOOLBAR_CHART_PATTERN_PREFERENCES,
  formatToolbarPatternAge,
  LEGACY_TOOLBAR_CHART_PATTERN_PREFS_STORAGE_KEY,
  readStoredToolbarChartPatternPreferences,
  resolveToolbarChartPatternScanPlan,
  resolveVisibleStartDate,
  selectToolbarChartPatternView,
  sliceBarsForToolbarScanPlan,
  TOOLBAR_CHART_PATTERN_PREFS_STORAGE_KEY,
  TOOLBAR_CURRENT_SETUP_LOOKBACK_BARS,
  TOOLBAR_HISTORY_CONTEXT_BARS,
  toolbarPreferencesForViewMode,
  writeStoredToolbarChartPatternPreferences,
} from '@/features/chartPatterns/toolbarPreferences';
import type { ChartPatternLifecycleStage } from '@/features/chartPatterns/types';
import type { ChartPatternEvaluationExecutor } from '@/features/chartPatterns/workerClient';
import type {
  NativeScannerRunOutcome,
  runNativeOrTypeScriptScannerBatch,
} from '@/features/scanner/nativeScannerRun';
import { CANONICAL_ADJUSTED_SCANNER_PRICE_BASIS } from '@/features/scanner/scannerChartPriceBasis';
import type { EodBar, ScannerResult } from '@/features/scanner/types';
import { NATIVE_CANONICAL_ADJUSTED_BASIS_KEY } from '@/platform/nativeScanContract';

const TARGET = { exchange: 'NSE', symbol: 'P1' };

function makeBars(length: number): EodBar[] {
  return Array.from({ length }, (_, index) => {
    const date = new Date(Date.UTC(2024, 0, index + 1)).toISOString().slice(0, 10);
    const close = 100 + Math.sin(index / 9) * 8 + index * 0.02;
    return { symbol: TARGET.symbol, date, open: close - 0.5, high: close + 1.5, low: close - 1.5, close, volume: 100_000 };
  });
}

function result(date: string, stage: ChartPatternLifecycleStage | null, quality = 80, scannerId = 'chart_double_bottom'): ScannerResult {
  return {
    symbol: TARGET.symbol,
    exchange: TARGET.exchange,
    scannerId,
    scannerName: scannerId,
    categoryId: 'chart_reversal',
    categoryName: 'Reversal Chart Patterns',
    date,
    matched: true,
    direction: 'bullish',
    score: quality,
    generatedAt: `${date}T00:00:00.000Z`,
    chartPattern: {
      family: 'reversal',
      confidence: quality,
      qualityScore: quality,
      patternEndDate: date,
      ...(stage ? { lifecycle: { stage, asOfDate: date } } : {}),
    },
  } as ScannerResult;
}

function memoryStorage(initial: Record<string, string> = {}) {
  const store = new Map(Object.entries(initial));
  return {
    store,
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
  };
}

describe('P1: toolbar chart-pattern modes', () => {
  it('starts on Current setups, Conservative, pivot points off, and migrates v1 settings once', () => {
    expect(DEFAULT_TOOLBAR_CHART_PATTERN_PREFERENCES.viewMode).toBe('current');
    expect(DEFAULT_TOOLBAR_CHART_PATTERN_PREFERENCES.fullHistory).toBe(false);
    expect(DEFAULT_TOOLBAR_CHART_PATTERN_PREFERENCES.sensitivity).toBe('conservative');
    expect(DEFAULT_TOOLBAR_CHART_PATTERN_PREFERENCES.drawingOptions.showPivotPoints).toBe(false);
    expect(TOOLBAR_CHART_PATTERN_PREFS_STORAGE_KEY).toBe('eod-chart.toolbar-chart-patterns.prefs.v2');

    const storage = memoryStorage({
      [LEGACY_TOOLBAR_CHART_PATTERN_PREFS_STORAGE_KEY]: JSON.stringify({
        displayMode: 'latest-only',
        sensitivity: 'aggressive',
        lifecycleFilter: 'confirmed-only',
        targetDisplay: 'awaiting',
        drawingOptions: { showPivotPoints: true, showLabels: false },
      }),
    });
    const migrated = readStoredToolbarChartPatternPreferences(storage);
    expect(migrated.viewMode).toBe('current');
    expect(migrated.sensitivity).toBe('conservative');
    expect(migrated.drawingOptions.showPivotPoints).toBe(false);
    // The user's other choices are kept.
    expect(migrated.drawingOptions.showLabels).toBe(false);
    expect(migrated.targetDisplay).toBe('awaiting');
    expect(migrated.lifecycleFilter).toBe('confirmed-only');

    writeStoredToolbarChartPatternPreferences({ ...migrated, viewMode: 'history' }, storage);
    expect(storage.store.has(LEGACY_TOOLBAR_CHART_PATTERN_PREFS_STORAGE_KEY)).toBe(false);
    expect(readStoredToolbarChartPatternPreferences(storage).viewMode).toBe('history');
  });

  it('plans Current setups on the last 800 bars and History on the visible range with lead-in', () => {
    const bars = makeBars(1200);
    const visibleStart = bars[1000]!.date;

    const current = resolveToolbarChartPatternScanPlan({ viewMode: 'current', fullHistory: false }, visibleStart);
    expect(current).toEqual({ latestBarOnly: true, windowStartDate: null, scope: 'current' });
    expect(sliceBarsForToolbarScanPlan(bars, current)).toHaveLength(TOOLBAR_CURRENT_SETUP_LOOKBACK_BARS);

    const history = resolveToolbarChartPatternScanPlan({ viewMode: 'history', fullHistory: false }, visibleStart);
    expect(history).toEqual({ latestBarOnly: false, windowStartDate: visibleStart, scope: `history:${visibleStart}` });
    const window = sliceBarsForToolbarScanPlan(bars, history);
    expect(window[0]!.date).toBe(bars[1000 - TOOLBAR_HISTORY_CONTEXT_BARS]!.date);
    expect(window.at(-1)!.date).toBe(bars.at(-1)!.date);

    const full = resolveToolbarChartPatternScanPlan({ viewMode: 'history', fullHistory: true }, visibleStart);
    expect(full.windowStartDate).toBeNull();
    expect(full.scope).toBe('history:all');
    expect(sliceBarsForToolbarScanPlan(bars, full)).toHaveLength(1200);

    const latest = resolveToolbarChartPatternScanPlan({ viewMode: 'latest-completed', fullHistory: true }, visibleStart);
    expect(latest.windowStartDate).toBe(visibleStart);
  });

  it('reads the first visible bar from the tab viewport, or null when it is unknown', () => {
    const displayBars = makeBars(10);
    expect(resolveVisibleStartDate({ displayBars, viewport: { startIndex: 4.6, endIndex: 9 } })).toBe(displayBars[4]!.date);
    expect(resolveVisibleStartDate({ displayBars, viewport: { startIndex: -5, endIndex: 9 } })).toBe(displayBars[0]!.date);
    expect(resolveVisibleStartDate({ displayBars, viewport: { startIndex: 0, endIndex: 0 } })).toBeNull();
    expect(resolveVisibleStartDate({ displayBars })).toBeNull();
    expect(resolveVisibleStartDate(null)).toBeNull();
  });

  it('draws only live setups in Current, one completed pattern in Latest completed, and the range in History', () => {
    const items = [
      result('2024-03-01', 'target-reached'),
      result('2024-03-10', 'failed'),
      result('2024-03-20', 'confirmed'),
      result('2024-03-25', 'near-breakout'),
      result('2024-03-25', 'developing'),
    ];
    expect(
      selectToolbarChartPatternView(items, { viewMode: 'current' }, null).map((r) => r.chartPattern?.lifecycle?.stage),
    ).toEqual(['confirmed', 'near-breakout', 'developing']);
    expect(
      selectToolbarChartPatternView(items, { viewMode: 'latest-completed' }, null).map((r) => r.date),
    ).toEqual(['2024-03-20']);
    expect(selectToolbarChartPatternView(items, { viewMode: 'latest-completed' }, '2024-03-21')).toEqual([]);
    expect(selectToolbarChartPatternView(items, { viewMode: 'history' }, '2024-03-10')).toHaveLength(4);
  });

  it('ignores the Lifecycle filter outside History, so Confirmed only cannot hide current setups', () => {
    const prefs = { ...DEFAULT_TOOLBAR_CHART_PATTERN_PREFERENCES, lifecycleFilter: 'confirmed-only' as const };
    expect(toolbarPreferencesForViewMode(prefs).lifecycleFilter).toBe('all');
    expect(toolbarPreferencesForViewMode({ ...prefs, viewMode: 'history' }).lifecycleFilter).toBe('confirmed-only');
    expect(toolbarPreferencesForViewMode({ ...prefs, recognizerMode: 'trading' }).recognizerMode).toBe('study');
  });

  it('formats a pattern age in bars', () => {
    const bars = makeBars(60);
    expect(formatToolbarPatternAge(bars[3]!.date, bars)).toBe('56 bars ago');
    expect(formatToolbarPatternAge(bars[58]!.date, bars)).toBe('1 bar ago');
    expect(formatToolbarPatternAge(bars[59]!.date, bars)).toBe('on the latest bar');
  });

  it('keeps each mode in its own cache entry', () => {
    const base = {
      databasePath: 'DB',
      exchange: 'NSE',
      symbol: 'P1',
      timeframe: 'D' as const,
      priceBasis: CANONICAL_ADJUSTED_SCANNER_PRICE_BASIS,
      scannerIds: ['chart_double_bottom'],
      minScore: 0,
    };
    const plain = buildToolbarChartPatternCacheKey(base);
    expect(buildToolbarChartPatternCacheKey({ ...base, scope: 'current' })).toBe(`${plain}|current`);
    expect(buildToolbarChartPatternCacheKey({ ...base, scope: 'current' }))
      .not.toBe(buildToolbarChartPatternCacheKey({ ...base, scope: 'history:all' }));
  });

  it('evaluates only the latest bar in Current setups (worker path)', async () => {
    const bars = makeBars(300);
    const latest = await evaluateToolbarChartPatterns({
      target: TARGET,
      bars,
      scannerIds: ['chart_rectangle_range', 'chart_double_bottom'],
      minScore: 0,
      executionMode: 'fast',
      latestBarOnly: true,
    });
    expect(latest.cancelled).toBe(false);
    expect(latest.results.every((r) => r.date === bars.at(-1)!.date)).toBe(true);
  });

  it('passes the latest-bar check and the 800-bar window to the native backend and the worker', async () => {
    const bars = makeBars(900).slice(-TOOLBAR_CURRENT_SETUP_LOOKBACK_BARS);
    const capabilities: ToolbarNativeCapabilities = {
      defaultEnabled: true,
      workerCount: 2,
      supportedPatternIds: ['chart_double_bottom'],
      adjustedBasisKey: NATIVE_CANONICAL_ADJUSTED_BASIS_KEY,
      maxLimits: { maxRules: 120 },
    };
    const runNativeBatch = vi.fn<typeof runNativeOrTypeScriptScannerBatch>(async (): Promise<NativeScannerRunOutcome> => ({
      backend: 'native',
      results: [],
      alertTriggers: [],
      errors: [],
      scannedSymbols: 1,
      cancelled: false,
      nativeCounts: { targets: 1, matched: 0, noMatch: 1, skipped: 0, failed: 0 },
    }));
    const canRunNatively = vi.fn((..._args: unknown[]) => true);
    const input = {
      target: TARGET,
      bars,
      scannerIds: ['chart_double_bottom'],
      minScore: 0,
      timeframe: 'D' as const,
      priceBasis: CANONICAL_ADJUSTED_SCANNER_PRICE_BASIS,
      databasePath: 'DB',
      getActiveDatabasePath: () => 'DB',
      executionMode: 'fast' as const,
      latestBarOnly: true,
      lookbackBars: TOOLBAR_CURRENT_SETUP_LOOKBACK_BARS,
    };
    await runToolbarChartPatternEvaluation(
      { ...input, getWorkerExecutor: () => { throw new Error('worker not expected'); } },
      { readCapabilities: async () => capabilities, runNativeBatch, canRunNatively },
    );
    expect(canRunNatively).toHaveBeenCalledWith(['chart_double_bottom'], undefined, false, TOOLBAR_CURRENT_SETUP_LOOKBACK_BARS);
    expect(runNativeBatch.mock.calls[0]![0]).toMatchObject({
      lookbackBars: TOOLBAR_CURRENT_SETUP_LOOKBACK_BARS,
      evaluateHistory: false,
    });

    const evaluateToolbar = vi.fn(async (_input: unknown) => ({ results: [] as ScannerResult[], cancelled: false }));
    const executor = { evaluate: vi.fn(), evaluateToolbar, cancel: vi.fn(), dispose: vi.fn() } as unknown as ChartPatternEvaluationExecutor;
    await runToolbarChartPatternEvaluation({ ...input, timeframe: 'W', getWorkerExecutor: () => executor });
    expect(evaluateToolbar.mock.calls[0]![0]).toMatchObject({ latestBarOnly: true });
  });

  it('wires the modes, honest messages and faint map outlines into the toolbar and chart', () => {
    // P2: the settings dialog moved to its own file; read both.
    const toolbar = readFileSync(resolve(process.cwd(), 'src/components/Toolbar.tsx'), 'utf8') +
      readFileSync(resolve(process.cwd(), 'src/components/ToolbarChartPatternSettingsDialog.tsx'), 'utf8');
    expect(toolbar).toContain('data-testid="toolbar-chart-pattern-view-mode"');
    expect(toolbar).toContain('<option value="current">Current setups</option>');
    expect(toolbar).toContain('<option value="latest-completed">Latest completed</option>');
    expect(toolbar).toContain('<option value="history">History (study)</option>');
    expect(toolbar).toContain('data-testid="toolbar-chart-pattern-full-history"');
    expect(toolbar).toContain('No current chart pattern on this');
    expect(toolbar).toContain('outlineOnly: true,');
    expect(toolbar).not.toContain('Study Mode (All History)');
    const canvas = readFileSync(resolve(process.cwd(), 'src/components/ChartCanvas.tsx'), 'utf8');
    expect(canvas).toContain('...(scannerPatternMap.outlineOnly ? { outlineOnly: true } : {}),');
  });
});
