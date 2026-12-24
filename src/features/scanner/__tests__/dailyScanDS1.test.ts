import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { chartPatternScannerDefinitions } from '@/features/chartPatterns';
import {
  DAILY_SCAN_ALL_CHART_PATTERNS,
  DAILY_SCAN_LOOKBACK_BARS,
  DAILY_SCAN_PATTERN_SET_OPTIONS,
  DAILY_SCAN_QUALITY_OPTIONS,
  DEFAULT_DAILY_SCAN_PATTERN_SET,
  DEFAULT_DAILY_SCAN_QUALITY,
  filterDailyScanResults,
  formatDailyScanSummary,
  normalizeDailyScanQuality,
  resolveDailyScanMinQuality,
  normalizeDailyScanPatternSet,
  resolveDailyScanSelection,
} from '@/features/scanner/dailyScan';
import { READY_MADE_PATTERN_SCREENS } from '@/features/scanner/patternScannerPresets';
import {
  normalizeScannerWorkspaceConfig,
  type ScannerWorkspaceConfig,
} from '@/features/scanner/scannerWorkspace';
import { NATIVE_SCAN_LIMITS } from '@/platform/nativeScanContract';

const chartPatternIds = chartPatternScannerDefinitions.map((definition) => definition.id);
const availableScannerIds = new Set<string>([...chartPatternIds, 'nr7', 'high_52w', 'top_gainers', 'inside_bar']);

const defaults: ScannerWorkspaceConfig = {
  exchange: 'NSE',
  universeSource: 'active-chart',
  selectedWatchlistIds: [],
  selectedScannerIds: [],
  lookbackBars: 800,
  searchMode: 'latest',
  maxSymbols: 500,
  executionMode: 'responsive',
  familyFilter: 'all',
  directionFilter: 'all',
  minScore: 0,
  recentOnly: true,
  activeSection: 'daily',
  resultView: 'values',
  priorityFilter: 'all',
  prioritySort: 'category',
};

describe('DS-1 Daily Scan: what gets scanned', () => {
  it('scans every chart pattern by default and stays inside the native rule budget', () => {
    const selection = resolveDailyScanSelection({
      patternSet: DEFAULT_DAILY_SCAN_PATTERN_SET,
      chartPatternIds,
      availableScannerIds,
      alertScannerIds: [],
    });
    expect(DEFAULT_DAILY_SCAN_PATTERN_SET).toBe(DAILY_SCAN_ALL_CHART_PATTERNS);
    expect(selection.scannerIds).toEqual(chartPatternIds);
    expect(selection.chartPatternIds).toEqual(chartPatternIds);
    expect(selection.addedForAlerts).toEqual([]);
    expect(selection.scannerIds.length).toBeLessThanOrEqual(NATIVE_SCAN_LIMITS.maxRules);
    expect(DAILY_SCAN_LOOKBACK_BARS).toBe(800);
  });

  it('adds the scanners enabled alert rules need, once, after the pattern set', () => {
    const selection = resolveDailyScanSelection({
      patternSet: DAILY_SCAN_ALL_CHART_PATTERNS,
      chartPatternIds,
      availableScannerIds,
      alertScannerIds: ['nr7', 'chart_cup_handle', 'nr7', 'removed_scanner'],
    });
    expect(selection.scannerIds).toEqual([...chartPatternIds, 'nr7']);
    expect(selection.addedForAlerts).toEqual(['nr7']);
    // Only chart patterns get developing and lifecycle enrichment.
    expect(selection.chartPatternIds).toEqual(chartPatternIds);
    expect(new Set(selection.scannerIds).size).toBe(selection.scannerIds.length);
  });

  it('uses a ready-made screen as the pattern set and separates its non-pattern scanners', () => {
    const screen = READY_MADE_PATTERN_SCREENS.find((item) => item.id === 'breakouts')!;
    const selection = resolveDailyScanSelection({
      patternSet: 'breakouts',
      chartPatternIds,
      availableScannerIds,
      alertScannerIds: ['inside_bar'],
    });
    const expected = screen.scannerIds.filter((id) => availableScannerIds.has(id));
    expect(selection.scannerIds).toEqual([...expected, 'inside_bar']);
    expect(selection.chartPatternIds).toEqual(expected.filter((id) => id.startsWith('chart_')));
    expect(selection.scannerIds).toContain('high_52w');
    expect(selection.chartPatternIds).not.toContain('high_52w');
  });

  it('falls back to all chart patterns for an unknown pattern set', () => {
    expect(normalizeDailyScanPatternSet('breakouts')).toBe('breakouts');
    expect(normalizeDailyScanPatternSet('made-up')).toBe(DAILY_SCAN_ALL_CHART_PATTERNS);
    expect(normalizeDailyScanPatternSet(undefined)).toBe(DAILY_SCAN_ALL_CHART_PATTERNS);
    const selection = resolveDailyScanSelection({
      patternSet: 'made-up',
      chartPatternIds,
      availableScannerIds,
      alertScannerIds: [],
    });
    expect(selection.scannerIds).toEqual(chartPatternIds);
  });

  it('offers All chart patterns first, then every ready-made screen', () => {
    expect(DAILY_SCAN_PATTERN_SET_OPTIONS[0]).toMatchObject({ id: DAILY_SCAN_ALL_CHART_PATTERNS, label: 'All chart patterns' });
    expect(DAILY_SCAN_PATTERN_SET_OPTIONS.slice(1).map((option) => option.id)).toEqual(
      READY_MADE_PATTERN_SCREENS.map((screen) => screen.id),
    );
  });
});

describe('DS-1 Daily Scan: summary line', () => {
  const stageCounts = {
    total: 40,
    forming: 12,
    nearBreakout: 18,
    freshBreakout: 6,
    retest: 2,
    targetReached: 1,
    failedExpired: 1,
  };

  it('reads as one glanceable line', () => {
    expect(formatDailyScanSummary({ symbolCount: 1240, stageCounts, alertCount: 3 })).toBe(
      'Daily Scan: 1,240 symbols, 12 forming, 18 near breakout, 6 fresh breakouts, 3 alerts.',
    );
  });

  it('handles singular counts and a cancelled run', () => {
    expect(
      formatDailyScanSummary({
        symbolCount: 1,
        stageCounts: { ...stageCounts, forming: 0, nearBreakout: 0, freshBreakout: 1 },
        alertCount: 1,
        cancelled: true,
      }),
    ).toBe('Daily Scan cancelled: 1 symbol, 0 forming, 0 near breakout, 1 fresh breakout, 1 alert.');
  });
});

describe('Daily Scan: quality floor (live-test fix)', () => {
  const pattern = (symbol: string, qualityScore: number | undefined, score = 50) =>
    ({ symbol, exchange: 'NSE', scannerId: 'chart_flat_base', scannerName: 'Flat Base', date: '2026-12-11', score, chartPattern: { qualityScore } }) as never;
  const plain = { symbol: 'X', exchange: 'NSE', scannerId: 'nr7', scannerName: 'NR7', date: '2026-12-11', score: 10 } as never;

  it('shows only the best setups by default and always keeps non-pattern results', () => {
    expect(DEFAULT_DAILY_SCAN_QUALITY).toBe('strict');
    expect(resolveDailyScanMinQuality('strict')).toBe(75);
    expect(resolveDailyScanMinQuality('balanced')).toBe(55);
    expect(resolveDailyScanMinQuality('all')).toBe(0);
    expect(resolveDailyScanMinQuality('made-up')).toBe(75);
    const results = [pattern('A', 82), pattern('B', 75), pattern('C', 74), pattern('D', 40), pattern('E', undefined, 80), plain];
    const strict = filterDailyScanResults(results, 'strict');
    expect(strict.results.map((result) => result.symbol)).toEqual(['A', 'B', 'E', 'X']);
    expect(strict.hiddenCount).toBe(2);
    expect(filterDailyScanResults(results, 'balanced').hiddenCount).toBe(1);
    expect(filterDailyScanResults(results, 'all')).toEqual({ results, hiddenCount: 0 });
    expect(normalizeDailyScanQuality('balanced')).toBe('balanced');
    expect(DAILY_SCAN_QUALITY_OPTIONS.map((option) => option.id)).toEqual(['strict', 'balanced', 'all']);
  });

  it('says how many setups were hidden', () => {
    const stageCounts = { total: 3, forming: 1, nearBreakout: 1, freshBreakout: 1, retest: 0, targetReached: 0, failedExpired: 0 };
    expect(formatDailyScanSummary({ symbolCount: 893, stageCounts, alertCount: 0, hiddenCount: 2480 })).toBe(
      'Daily Scan: 893 symbols, 1 forming, 1 near breakout, 1 fresh breakout, 0 alerts. 2,480 lower-quality setups hidden.',
    );
  });
});

describe('Live-test fixes: ScannerWindow and Alert Manager', () => {
  const source = readFileSync(resolve(process.cwd(), 'src/components/ScannerWindow.tsx'), 'utf8');
  const run = source.slice(source.indexOf('const handleRun = async'), source.indexOf('const handleRunAlertScan = async'));

  it('filters the dashboard after alerts and the cache, and keeps the native fallback notice', () => {
    const evaluate = run.indexOf('stageAlertTriggers = evaluatePatternStageEodAlertRules(');
    const store = run.indexOf('await storeScannedPatternResults(');
    const outcome = run.indexOf('const summary = showDailyScanOutcome(finalResults, allAlertTriggers.length, output.cancelled, behind.summary);');
    expect(evaluate).toBeGreaterThan(-1);
    expect(store).toBeGreaterThan(evaluate);
    expect(outcome).toBeGreaterThan(store);
    expect(run).toContain("const shown = filterDailyScanResults(dailyResults, daily?.quality ?? 'all');");
    expect(run).toContain("output.backend === 'typescript-fallback'");
    expect(run).toContain("setStatus([summary, backendNote, cacheStatus].filter(Boolean).join(' '));");
  });

  it('reports progress while scoring and lets narrow windows wrap and scroll', () => {
    expect(run).toContain('Scoring chart patterns and checking developing setups: ${completed} of ${total} symbols...');
    expect(source).toContain("gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))',");
    expect(source).not.toContain("gridTemplateColumns: 'repeat(6, minmax(110px, 1fr)) auto',");
    expect(source).toContain('<div style={resultsScrollStyle} data-testid="scanner-results-scroll">');
    expect(source).toMatch(/const resultsCardsAreaStyle[^}]*minHeight: 420,/);
    expect(source).toContain('style={scanCacheClearButtonStyle}');
    expect(source).toContain('Checked by the Daily Scan, or by a normal scan on the Run tab');
  });

  it('keeps the Alert Manager rules list visible however long the history is', () => {
    const manager = readFileSync(resolve(process.cwd(), 'src/components/AlertManagerWindow.tsx'), 'utf8');
    expect(manager).toContain('<div style={rulesTableWrapStyle} data-testid="alert-manager-rules">');
    expect(manager).toContain('<div style={historyTableWrapStyle} data-testid="alert-manager-history">');
    expect(manager).toMatch(/const rulesTableWrapStyle[^}]*flex: '0 0 auto',[^}]*maxHeight: '45%',/);
    expect(manager.indexOf('const rulesTableWrapStyle')).toBeGreaterThan(manager.indexOf('const tableWrapStyle'));
  });
});

describe('DS-1 Daily Scan: saved workspace', () => {
  it('keeps the Daily section and pattern set across a save and load', () => {
    const restored = normalizeScannerWorkspaceConfig(
      JSON.parse(JSON.stringify({ ...defaults, activeSection: 'daily', dailyPatternSet: 'compression-vcp' })),
      defaults,
    );
    expect(restored.activeSection).toBe('daily');
    expect(restored.dailyPatternSet).toBe('compression-vcp');
  });

  it('loads a workspace saved before Daily Scan existed without inventing a pattern set', () => {
    const { activeSection: _section, ...legacy } = defaults;
    const restored = normalizeScannerWorkspaceConfig({ ...legacy, activeSection: 'run' }, defaults);
    expect(restored.activeSection).toBe('run');
    expect('dailyPatternSet' in restored).toBe(false);
    expect(normalizeDailyScanPatternSet(restored.dailyPatternSet)).toBe(DAILY_SCAN_ALL_CHART_PATTERNS);
  });

  it('opens new profiles on the Daily section', () => {
    const settings = readFileSync(resolve(process.cwd(), 'src/features/app/appSettingsService.ts'), 'utf8');
    expect(settings).toContain("activeSection: 'daily',");
  });
});

describe('DS-1 Daily Scan: ScannerWindow wiring', () => {
  const source = readFileSync(resolve(process.cwd(), 'src/components/ScannerWindow.tsx'), 'utf8');
  const daily = source.slice(source.indexOf('const handleDailyScan = async'), source.indexOf('const handleRun = async'));
  const run = source.slice(source.indexOf('const handleRun = async'), source.indexOf('const handleRunAlertScan = async'));

  it('runs the standard pipeline with the pattern set plus the alert rules\' scanners', () => {
    expect(daily).toContain('settings.eodAlertRules.filter((rule) => rule.enabled)');
    expect(daily).toContain('resolveDailyScanSelection({');
    expect(daily).toContain('patternSet: dailyPatternSet,');
    expect(daily).toContain('await handleRun({');
    expect(daily).toContain('scannerIds: selection.scannerIds,');
    expect(daily).toContain('quality: dailyQuality,');
  });

  it('gives a Daily Scan fixed simple settings and leaves the Run tab settings untouched', () => {
    expect(run).toContain('const handleRun = async (daily?: DailyScanRunSettings) => {');
    expect(run).toContain('const runScannerIds = daily ? daily.scannerIds : selectedScannerIds;');
    expect(run).toContain('const runIncludeDeveloping = daily ? true : includeDevelopingPatterns;');
    expect(run).toContain("const runToDate = daily ? '' : toDate;");
    expect(run).toContain('const runNativeEnabled = daily ? true : nativeScannerEnabled;');
    expect(run).toContain('const effectiveEvaluateHistory = daily ? false : isHistoricalSearchMode(searchMode);');
    expect(run).toContain("const scanPriceBasis: NativePriceBasis = daily ? 'adjusted' : priceBasis;");
    expect(run).toContain('if (!daily && effectiveLookbackBars !== null) {');
    // The Run tab's own state is read only where a non-Daily run falls back to it.
    for (const name of ['selectedScannerIds', 'selectedChartPatternIds', 'includeDevelopingPatterns', 'nativeScannerEnabled', 'scanCacheEnabled']) {
      const uses = run.split('\n').filter((line) => new RegExp(`\\b${name}\\b`).test(line));
      expect(uses.every((line) => line.includes('daily ?') || line.includes(`${name}: run`)), name).toBe(true);
    }
  });

  it('lands on the unfiltered stage dashboard with chart cards and announces alerts', () => {
    expect(run).toContain('setDailyScanSummary(summary);');
    expect(run).toContain('handleResetResultFilters();');
    expect(run).toContain("setResultsLayout('cards');");
    expect(run).toContain('triggered by the Daily Scan. Open Alerts to review.');
    // Alert history is still saved before the outcome is shown.
    expect(run.indexOf('await writeAppSettings')).toBeLessThan(run.indexOf('if (daily) {\n        // The Daily Scan always lands'.replace('\n', run.includes('\r\n') ? '\r\n' : '\n')));
  });

  it('shows a Daily section first in the navigation with one run button', () => {
    expect(source).toContain("(['daily', 'run', 'results', 'intraday', 'alerts', 'warnings', 'library', 'market-movers'] as const)");
    expect(source).toContain('data-testid="scanner-daily-section"');
    expect(source).toContain('data-testid="scanner-daily-run"');
    expect(source).toContain('onClick={() => void handleDailyScan()}');
    expect(source).toContain("if (section === 'daily') return 'Daily';");
    const palette = readFileSync(resolve(process.cwd(), 'src/components/CommandPalette.tsx'), 'utf8');
    expect(palette).toContain("openScannerWindow('daily')");
  });
});
