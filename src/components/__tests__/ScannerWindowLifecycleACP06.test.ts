import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { loadNestedSourceFunction, loadSourceFunctions } from './scannerDrawingTestHarness';
import {
  enrichScannerChartPatternResults,
  formatBreakoutDistance,
  formatLifecycleStageBadgeText,
  formatPatternScaleLabel,
  matchesLifecycleStageFilter,
  type ResultLifecycleStageFilter,
} from '@/features/scanner/scannerChartPatternEnrichment';
import type { ChartPatternLifecycleStage } from '@/features/chartPatterns/types';
import type { ScannerDefinition, ScannerResult } from '@/features/scanner/types';
import { getScannerPatternMapResultKey } from '@/features/scanner/scannerPatternMap';
import {
  getLoadedScannerPriceBasis,
  resolveScannerOverlayPriceBasis,
} from '@/features/scanner/scannerChartPriceBasis';

function makeBar(index: number, open: number, high: number, low: number, close: number, volume = 100_000) {
  const timestamp = Date.UTC(2028, 0, 1 + index);
  const date = new Date(timestamp).toISOString().slice(0, 10);
  return { date, timestamp, open, high, low, close, volume };
}

function makeAscendingTriangleBars() {
  // 28 bars forming a clean flat-top (~100) ascending triangle with rising lows,
  // ending just under resistance (99.1) on the latest bar so developing/near-breakout triggers.
  const bars = [];
  const pattern: Array<[number, number, number, number]> = [
    [82, 85, 81, 84],
    [84, 88, 83, 87],
    [87, 92, 86, 91],
    [91, 96, 90, 95],
    [95, 100, 94, 99],
    [99, 100.2, 95, 96],
    [96, 97, 91, 92],
    [92, 94, 90, 93],
    [93, 97, 92, 96],
    [96, 100.1, 95, 99.5],
    [99.5, 100, 96, 96.5],
    [96.5, 97, 93, 93.5],
    [93.5, 95, 92.5, 94.5],
    [94.5, 98, 94, 97.5],
    [97.5, 100.2, 97, 99.6],
    [99.6, 100, 96.5, 97],
    [97, 98, 95, 95.5],
    [95.5, 97.5, 95, 97],
    [97, 99.8, 96.8, 99.4],
    [99.4, 99.9, 97.5, 98],
    [98, 98.5, 96.5, 97],
    [97, 99, 96.8, 98.6],
    [98.6, 99.5, 98, 99.1],
  ];
  for (let i = 0; i < pattern.length; i += 1) {
    const [o, h, l, c] = pattern[i]!;
    bars.push(makeBar(i, o, h, l, c, 120_000));
  }
  return bars;
}

function makeConfirmedResult(date: string, overrides: Partial<ScannerResult> = {}): ScannerResult {
  return {
    symbol: 'ABC',
    exchange: 'NSE',
    scannerId: 'chart_ascending_triangle',
    scannerName: 'Ascending Triangle',
    categoryId: 'chart_patterns',
    categoryName: 'Chart Patterns',
    date,
    matched: true,
    direction: 'bullish',
    score: 70,
    reasons: ['Ascending triangle breakout'],
    values: { breakoutLevel: 100 },
    generatedAt: '2028-01-23T00:00:00.000Z',
    history: {
      matchCount: 1,
      firstMatchedDate: date,
      lastMatchedDate: date,
    },
    chartPattern: {
      family: 'continuation',
      confidence: 70,
      patternStartDate: '2028-01-05',
      patternEndDate: date,
      breakoutLevel: 100,
      supportLevel: 92,
      resistanceLevel: 100,
      targetPrice: 108,
      stopLossPrice: 95,
      potentialGainPct: 8,
      riskRewardRatio: 1.6,
      pivots: [
        { index: 4, date: '2028-01-05', price: 100, kind: 'high' },
        { index: 7, date: '2028-01-08', price: 90, kind: 'low' },
        { index: 9, date: '2028-01-10', price: 100.1, kind: 'high' },
        { index: 12, date: '2028-01-13', price: 92.5, kind: 'low' },
      ],
    },
    ...overrides,
  };
}

describe('ACP-06: Scanner chart-pattern enrichment & lifecycle UI', () => {
  it('enriches confirmed chart-pattern results with qualityScore, patternScale, and lifecycle while leaving non-pattern rows untouched', async () => {
    const bars = [
      ...makeAscendingTriangleBars(),
      makeBar(23, 99.2, 102, 99, 101.5, 220_000), // breakout bar
      makeBar(24, 101.5, 105, 101, 104.5, 180_000),
      makeBar(25, 104.5, 109, 104, 108.5, 200_000), // target reached (>= 108)
    ];
    const breakoutDate = bars[23]!.date;
    const confirmed = makeConfirmedResult(breakoutDate);
    const coreRow: ScannerResult = {
      symbol: 'ABC',
      exchange: 'NSE',
      scannerId: 'core_price_up',
      scannerName: 'Price Up',
      categoryId: 'core',
      categoryName: 'Core',
      date: bars[25]!.date,
      matched: true,
      direction: 'bullish',
      score: 55,
      reasons: ['Close > Prev Close'],
      values: { changePct: 3.8 },
      generatedAt: '2028-01-26T00:00:00.000Z',
    };

    const getEodData = vi.fn(async () => ({
      instrument: { exchange: 'NSE', symbol: 'ABC' },
      requestedExchange: 'NSE',
      requestedSymbol: 'ABC',
      bars,
      adjusted: true,
      includeDividendAdjustments: false,
      includeRightsAdjustments: true,
      events: [],
    }));

    const output = await enrichScannerChartPatternResults(
      { getEodData },
      {
        results: [confirmed, coreRow],
        targets: [{ exchange: 'NSE', symbol: 'ABC' }],
        selectedChartPatternIds: ['chart_ascending_triangle'],
        includeDeveloping: false,
        lookbackBars: 250,
        priceBasis: 'adjusted',
        databasePath: 'DB_A',
      },
    );

    expect(output.cancelled).toBe(false);
    expect(output.errors).toEqual([]);
    expect(getEodData).toHaveBeenCalledOnce();
    expect(output.results).toHaveLength(2);

    const enrichedPattern = output.results.find((r) => r.scannerId === 'chart_ascending_triangle');
    const untouchedCore = output.results.find((r) => r.scannerId === 'core_price_up');

    expect(enrichedPattern?.chartPattern?.qualityScore).toBeTypeOf('number');
    expect(enrichedPattern?.score).toBe(enrichedPattern?.chartPattern?.qualityScore);
    expect(enrichedPattern?.chartPattern?.patternScale).toBeDefined();
    expect(enrichedPattern?.chartPattern?.lifecycle?.stage).toBe('target-reached');
    expect(enrichedPattern?.chartPattern?.lifecycle?.outcomeDate).toBe(bars[25]!.date);
    expect(untouchedCore).toEqual(coreRow);
  });

  it('skips bar loading completely when no chart-pattern scanners are selected or matched', async () => {
    const getEodData = vi.fn();
    const coreRow: ScannerResult = {
      symbol: 'INFY',
      exchange: 'NSE',
      scannerId: 'core_price_up',
      scannerName: 'Price Up',
      categoryId: 'core',
      categoryName: 'Core',
      date: '2028-01-26',
      matched: true,
      direction: 'bullish',
      score: 60,
      reasons: [],
      values: {},
      generatedAt: '2028-01-26T00:00:00.000Z',
    };

    const output = await enrichScannerChartPatternResults(
      { getEodData },
      {
        results: [coreRow],
        targets: [{ exchange: 'NSE', symbol: 'INFY' }],
        selectedChartPatternIds: [],
        includeDeveloping: true,
        lookbackBars: 250,
        priceBasis: 'raw',
      },
    );

    expect(output.cancelled).toBe(false);
    expect(output.results).toEqual([coreRow]);
    expect(getEodData).not.toHaveBeenCalled();
  });

  it('cancels enrichment immediately when shouldCancel / databaseGuard trips', async () => {
    let cancelled = false;
    const getEodData = vi.fn(async () => {
      cancelled = true;
      return {
        instrument: { exchange: 'NSE', symbol: 'ABC' },
        requestedExchange: 'NSE',
        requestedSymbol: 'ABC',
        bars: makeAscendingTriangleBars(),
        adjusted: false,
        includeDividendAdjustments: false,
        includeRightsAdjustments: false,
        events: [],
      };
    });

    const output = await enrichScannerChartPatternResults(
      { getEodData },
      {
        results: [makeConfirmedResult('2028-01-23')],
        targets: [
          { exchange: 'NSE', symbol: 'ABC' },
          { exchange: 'NSE', symbol: 'DEF' },
        ],
        selectedChartPatternIds: ['chart_ascending_triangle'],
        includeDeveloping: true,
        lookbackBars: 250,
        priceBasis: 'raw',
        shouldCancel: () => cancelled,
      },
    );

    expect(output.cancelled).toBe(true);
    expect(output.results).toEqual([]);
    expect(getEodData).toHaveBeenCalledOnce();
  });

  it('filters results accurately across all ACP-06 lifecycle stage buckets', () => {
    const stages: ChartPatternLifecycleStage[] = [
      'developing',
      'near-breakout',
      'breakout',
      'confirmed',
      'retest',
      'target-reached',
      'failed',
      'expired',
    ];
    const results: ScannerResult[] = stages.map((stage, idx) =>
      makeConfirmedResult(`2028-02-0${idx + 1}`, {
        scannerId: `chart_${stage}`,
        chartPattern: {
          ...makeConfirmedResult(`2028-02-0${idx + 1}`).chartPattern!,
          lifecycle: { stage, asOfDate: '2028-02-10' },
        },
      }),
    );
    const nonPattern: ScannerResult = {
      symbol: 'ABC',
      exchange: 'NSE',
      scannerId: 'core_vol',
      scannerName: 'Volume',
      categoryId: 'core',
      categoryName: 'Core',
      date: '2028-02-10',
      matched: true,
      direction: 'bullish',
      score: 50,
      reasons: [],
      values: {},
      generatedAt: '2028-02-10T00:00:00.000Z',
    };
    const allResults = [...results, nonPattern];

    const byFilter = (filter: ResultLifecycleStageFilter) =>
      allResults.filter((r) => matchesLifecycleStageFilter(r, filter)).map((r) => r.scannerId);

    expect(byFilter('all')).toHaveLength(9);
    expect(byFilter('developing')).toEqual(['chart_developing', 'chart_near-breakout']);
    expect(byFilter('active')).toEqual(['chart_breakout', 'chart_confirmed', 'chart_retest']);
    expect(byFilter('target-reached')).toEqual(['chart_target-reached']);
    expect(byFilter('failed-expired')).toEqual(['chart_failed', 'chart_expired']);
  });

  it('removes stale Pattern Map developing-reserved text from ScannerWindow.tsx', () => {
    const source = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/ScannerWindow.tsx'),
      'utf8',
    );
    expect(source).not.toContain('Developing is reserved for a later candidate-output phase');
    expect(source).toContain('scanner-lifecycle-stage-filter');
    expect(source).toContain('scanner-include-developing-checkbox');
  });

  it('formats lifecycle stage, breakout distance, pattern scale, and qualityScore in ScannerWindow helpers', () => {
    const helpers = loadSourceFunctions('src/components/ScannerWindow.tsx', [
      'formatPatternDetails',
      'filterScannerResults',
      'getRecentResultCutoff',
    ], {
      formatBreakoutDistance,
      formatLifecycleStageBadgeText,
      formatPatternScaleLabel,
      matchesLifecycleStageFilter,
      formatValues: () => '',
    });

    const result = makeConfirmedResult('2028-01-23', {
      score: 84,
      chartPattern: {
        ...makeConfirmedResult('2028-01-23').chartPattern!,
        qualityScore: 84,
        patternScale: 'medium',
        patternSpanBars: 65,
        lifecycle: {
          stage: 'near-breakout',
          asOfDate: '2028-01-23',
          breakoutDistancePct: 1.35,
          breakoutDistanceAtr: 0.62,
        },
      },
    });

    const formatted = helpers.formatPatternDetails(result) as string;
    expect(formatted).toContain('stage: Near Breakout');
    expect(formatted).toContain('distance: 1.4% / 0.62 ATR');
    expect(formatted).toContain('scale: Medium (65b)');
    expect(formatted).toContain('quality: 84/100');

    const definitions = new Map<string, ScannerDefinition>();
    const kept = helpers.filterScannerResults([result], definitions, {
      familyFilter: 'all',
      directionFilter: 'all',
      lifecycleStageFilter: 'developing',
      minScore: 0,
      recentOnly: false,
    }) as ScannerResult[];
    expect(kept).toHaveLength(1);

    const excluded = helpers.filterScannerResults([result], definitions, {
      familyFilter: 'all',
      directionFilter: 'all',
      lifecycleStageFilter: 'failed-expired',
      minScore: 0,
      recentOnly: false,
    }) as ScannerResult[];
    expect(excluded).toHaveLength(0);
  });

  it('forwards lifecycleStage and breakoutDistancePct in ScannerWindow handleShowOnChart', async () => {
    const bars = makeAscendingTriangleBars();
    const activeTab = {
      id: 'tab-1',
      instrument: { exchange: 'NSE', symbol: 'ABC' },
      rawBars: bars,
      displayBars: bars,
      visibleBarCount: 60,
      timeframe: 'D' as const,
      loadedAdjusted: false,
      loadedDividendAdjusted: false,
      loadedRightsAdjusted: false,
    };
    const showScannerChartOverlay = vi.fn();
    const clearScannerChartOverlay = vi.fn();
    const state = {
      chartTabs: [activeTab],
      activeChartTabId: 'tab-1',
      snapshot: { activeDatabasePath: 'DB_A' },
    };

    const helpers = loadSourceFunctions('src/components/ScannerWindow.tsx', [
      'getScannerChartLevels',
      'findBarIndexOnOrAfter',
    ]);

    const handleShowOnChart = loadNestedSourceFunction(
      'src/components/ScannerWindow.tsx',
      'handleShowOnChart',
      {
        scannerPatternMap: null,
        getScannerPatternMapResultKey,
        selectScannerPatternMapEntry: vi.fn(),
        setStatus: vi.fn(),
        loadInstrument: vi.fn(async () => undefined),
        getActiveChartTab: (tabs: typeof state.chartTabs, id: string) =>
          tabs.find((tab) => tab.id === id) ?? null,
        useChartStore: { getState: () => state },
        useUiStore: { getState: () => ({ clearScannerChartOverlay }) },
        findBarIndexOnOrAfter: helpers.findBarIndexOnOrAfter,
        scrollToViewportStart: vi.fn(),
        getScannerChartLevels: helpers.getScannerChartLevels,
        getLoadedScannerPriceBasis,
        resolveScannerOverlayPriceBasis,
        showScannerChartOverlay,
        addToast: vi.fn(),
        showDailyChartForResult: vi.fn(),
      },
    );

    const developingResult = makeConfirmedResult(bars[bars.length - 1]!.date, {
      chartPattern: {
        ...makeConfirmedResult(bars[bars.length - 1]!.date).chartPattern!,
        lifecycle: {
          stage: 'near-breakout',
          asOfDate: bars[bars.length - 1]!.date,
          breakoutDistancePct: 0.9,
          breakoutDistanceAtr: 0.45,
        },
      },
    });

    await handleShowOnChart(developingResult);
    expect(showScannerChartOverlay).toHaveBeenCalledOnce();
    const overlay = showScannerChartOverlay.mock.calls[0]![0];
    expect(overlay.lifecycleStage).toBe('near-breakout');
    expect(overlay.breakoutDistancePct).toBe(0.9);
  });
});
