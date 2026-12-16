import { describe, expect, it } from 'vitest';
import { chartPatternScannerDefinitions } from '@/features/chartPatterns/definitions';
import { detectDevelopingChartPatterns } from '@/features/chartPatterns/developingPatterns';
import {
  classifyPreBreakoutProximity,
  enrichPatternLifecycles,
  evaluatePatternLifecycle,
  formatLifecycleStageLabel,
  isActiveLifecycleStage,
  isDevelopingLifecycleStage,
} from '@/features/chartPatterns/lifecycle';
import {
  applyToolbarChartPatternPreferences,
  DEFAULT_TOOLBAR_CHART_PATTERN_PREFERENCES,
} from '@/features/chartPatterns/toolbarPreferences';
import {
  buildScannerPatternDrawingOverlay,
  buildScannerPatternMapEntries,
} from '@/features/scanner/scannerPatternMap';
import type { EodBar, ScannerResult } from '@/features/scanner/types';

function makeDatedBars(
  specs: Array<[open: number, high: number, low: number, close: number, volume?: number]>,
  startDay = 1,
): EodBar[] {
  return specs.map(([open, high, low, close, volume = 100_000], index) => ({
    symbol: 'ACP05',
    date: new Date(Date.UTC(2025, 0, startDay + index)).toISOString().slice(0, 10),
    open,
    high,
    low,
    close,
    volume,
  }));
}

function makeAscendingTriangleDevelopingBars(latestClose: number): EodBar[] {
  // Flat resistance at 110 with rising swing lows at 94 -> 99 -> 104, latest bar still below 110
  const base: Array<[number, number, number, number]> = [
    [100, 104, 98, 102],
    [102, 110, 101, 108],
    [107, 108, 99, 100],
    [100, 101, 94, 96],   // low pivot 1 = 94
    [97, 104, 96, 103],
    [103, 110, 102, 109], // resistance touch 2 = 110
    [108, 109, 102, 103],
    [103, 104, 99, 101],  // low pivot 2 = 99
    [101, 107, 100, 106],
    [106, 110, 105, 109], // resistance touch 3 = 110
    [108, 109, 105, 106],
    [106, 107, 104, 105], // low pivot 3 = 104
    [105, 108, 105, 107],
    [107, 109, 106, 108],
    [108, 109.5, 106.5, 107.5],
    [107, 109, 106, 107],
    [107, 108.5, 106, 107.5],
    [107, 109, 106, 108],
    [107.5, 109, 106.5, 108],
    [latestClose - 0.5, Math.min(109.9, latestClose + 0.4), latestClose - 0.8, latestClose],
  ];
  return makeDatedBars(base);
}

function makeConfirmedBreakout(bars: EodBar[], breakoutIdx: number, overrides: Partial<ScannerResult> = {}): ScannerResult {
  const date = bars[breakoutIdx]!.date;
  return {
    symbol: 'ACP05',
    exchange: 'NSE',
    scannerId: 'chart_ascending_triangle',
    scannerName: 'Ascending Triangle',
    categoryId: 'chart_patterns_structure',
    categoryName: 'Chart Patterns - Structures',
    date,
    matched: true,
    direction: 'bullish',
    score: 82,
    generatedAt: '2025-02-01T00:00:00.000Z',
    history: { firstMatchedDate: date, lastMatchedDate: date, matchCount: 1 },
    chartPattern: {
      family: 'continuation',
      confidence: 76,
      qualityScore: 82,
      patternScale: 'small',
      patternSpanBars: 25,
      patternStartDate: bars[Math.max(0, breakoutIdx - 24)]!.date,
      patternEndDate: date,
      breakoutLevel: 110,
      resistanceLevel: 110,
      supportLevel: 100,
      targetPrice: 120,
      stopLossPrice: 100,
    },
    ...overrides,
  };
}

describe('ACP-05A: Developing & Near-Breakout pattern detection', () => {
  it('detects Near-Breakout and Developing Ascending Triangles and suppresses duplicates when confirmed on latest bar', () => {
    const nearBars = makeAscendingTriangleDevelopingBars(108.5);
    const nearMatches = detectDevelopingChartPatterns({
      target: { exchange: 'NSE', symbol: 'ACP05' },
      bars: nearBars,
      scannerIds: ['chart_ascending_triangle'],
    });

    expect(nearMatches).toHaveLength(1);
    expect(nearMatches[0]!.chartPattern?.lifecycle?.stage).toBe('near-breakout');
    expect(nearMatches[0]!.chartPattern?.lifecycle?.breakoutDistancePct).toBeLessThanOrEqual(2.5);
    expect(isDevelopingLifecycleStage(nearMatches[0]!.chartPattern?.lifecycle?.stage)).toBe(true);
    expect(isActiveLifecycleStage(nearMatches[0]!.chartPattern?.lifecycle?.stage)).toBe(true);

    // Suppresses duplicate if the same scanner already fired as a confirmed breakout on the latest bar
    const confirmedLatest = makeConfirmedBreakout(nearBars, nearBars.length - 1);
    const deduped = detectDevelopingChartPatterns({
      target: { exchange: 'NSE', symbol: 'ACP05' },
      bars: nearBars,
      scannerIds: ['chart_ascending_triangle'],
      existingConfirmed: [confirmedLatest],
    });
    expect(deduped).toHaveLength(0);

    // Farther below resistance (still above rising low 104) -> classified as 'developing'
    const farBars = makeAscendingTriangleDevelopingBars(105.0);
    const farMatches = detectDevelopingChartPatterns({
      target: { exchange: 'NSE', symbol: 'ACP05' },
      bars: farBars,
      scannerIds: ['chart_ascending_triangle'],
    });
    expect(farMatches).toHaveLength(1);
    expect(farMatches[0]!.chartPattern?.lifecycle?.stage).toBe('developing');
    expect(farMatches[0]!.chartPattern?.lifecycle?.breakoutDistancePct).toBeGreaterThan(2.5);

    // Broken below rising low (104) -> invalidated, returns empty
    const brokenBars = makeAscendingTriangleDevelopingBars(102.0);
    expect(
      detectDevelopingChartPatterns({
        target: { exchange: 'NSE', symbol: 'ACP05' },
        bars: brokenBars,
        scannerIds: ['chart_ascending_triangle'],
      }),
    ).toEqual([]);
  });

  it('wires Developing vs Confirmed status into ScannerPatternMap and drawing overlays cleanly', () => {
    const nearBars = makeAscendingTriangleDevelopingBars(108.5);
    const developing = detectDevelopingChartPatterns({
      target: { exchange: 'NSE', symbol: 'ACP05' },
      bars: nearBars,
      scannerIds: ['chart_ascending_triangle'],
    })[0]!;
    const confirmed = makeConfirmedBreakout(nearBars, 10, { scannerId: 'chart_double_bottom', scannerName: 'Double Bottom' });
    const defs = new Map(chartPatternScannerDefinitions.map((d) => [d.id, d]));

    const onlyDeveloping = buildScannerPatternMapEntries([developing, confirmed], defs, {
      family: 'all',
      direction: 'all',
      priority: 'all',
      status: 'developing',
    });
    expect(onlyDeveloping).toHaveLength(1);
    expect(onlyDeveloping[0]!.status).toBe('developing');
    expect(onlyDeveloping[0]!.lifecycleStage).toBe('near-breakout');

    const overlay = buildScannerPatternDrawingOverlay(onlyDeveloping[0]!);
    expect(overlay?.lifecycleStage).toBe('near-breakout');
    expect(overlay?.breakoutDistancePct).toBeLessThanOrEqual(2.5);

    const onlyConfirmed = buildScannerPatternMapEntries([developing, confirmed], defs, {
      family: 'all',
      direction: 'all',
      priority: 'all',
      status: 'confirmed',
    });
    expect(onlyConfirmed).toHaveLength(1);
    expect(onlyConfirmed[0]!.status).toBe('confirmed');
  });
});

describe('ACP-05A: Strictly causal post-breakout lifecycle state machine', () => {
  const basePrefix: Array<[number, number, number, number]> = Array.from({ length: 25 }, (_, i) => [
    100 + i * 0.3,
    102 + i * 0.3,
    98 + i * 0.3,
    101 + i * 0.3,
  ]);
  const breakoutBar: [number, number, number, number] = [109, 113, 108.5, 112];

  it('tracks Breakout -> Confirmed -> Retest -> Target Reached causally with zero future leakage', () => {
    const bars = makeDatedBars([
      ...basePrefix,
      breakoutBar,           // idx 25: breakout
      [112, 114, 111.5, 113],// idx 26: breakout (1 bar)
      [113, 115, 112.5, 114],// idx 27: breakout (2 bars)
      [114, 116, 113, 115],  // idx 28: confirmed (3 bars)
      [115, 115.5, 110.2, 112.5], // idx 29: retest of 110 and held above 110
      [113, 121, 112.5, 120.5],   // idx 30: target 120 reached
    ]);
    const match = makeConfirmedBreakout(bars, 25);

    expect(evaluatePatternLifecycle(match, bars, { asOfDate: bars[26]!.date }).chartPattern?.lifecycle?.stage).toBe('breakout');
    expect(evaluatePatternLifecycle(match, bars, { asOfDate: bars[28]!.date }).chartPattern?.lifecycle?.stage).toBe('confirmed');

    const atRetest = evaluatePatternLifecycle(match, bars, { asOfDate: bars[29]!.date });
    expect(atRetest.chartPattern?.lifecycle?.stage).toBe('retest');
    expect(atRetest.chartPattern?.lifecycle?.retestDate).toBe(bars[29]!.date);

    const atTarget = evaluatePatternLifecycle(match, bars, { asOfDate: bars[30]!.date });
    expect(atTarget.chartPattern?.lifecycle?.stage).toBe('target-reached');
    expect(atTarget.chartPattern?.lifecycle?.outcomeDate).toBe(bars[30]!.date);
    expect(atTarget.chartPattern?.lifecycle?.barsToOutcome).toBe(5);
    expect(atTarget.chartPattern?.lifecycle?.retestDate).toBe(bars[29]!.date);
    // Original detection fields and score stay locked
    expect(atTarget.score).toBe(82);
    expect(atTarget.date).toBe(bars[25]!.date);
  });

  it('marks closing breakdowns and ambiguous same-bar stop+target candles conservatively as Failed', () => {
    const failedBars = makeDatedBars([
      ...basePrefix,
      breakoutBar,
      [111, 112, 98, 99], // closes below stopLoss 100
    ]);
    const failed = evaluatePatternLifecycle(makeConfirmedBreakout(failedBars, 25), failedBars);
    expect(failed.chartPattern?.lifecycle?.stage).toBe('failed');
    expect(failed.chartPattern?.lifecycle?.outcomeDate).toBe(failedBars[26]!.date);

    const ambiguousBars = makeDatedBars([
      ...basePrefix,
      breakoutBar,
      [111, 122, 99, 118], // intrabar hits BOTH stop 100 and target 120 -> conservatively failed
    ]);
    const ambiguous = evaluatePatternLifecycle(makeConfirmedBreakout(ambiguousBars, 25), ambiguousBars);
    expect(ambiguous.chartPattern?.lifecycle?.stage).toBe('failed');
  });

  it('marks unresolved breakouts past the expiration window as Expired and formats labels cleanly', () => {
    const flatPost: Array<[number, number, number, number]> = Array.from({ length: 65 }, () => [112, 114, 111, 113]);
    const bars = makeDatedBars([...basePrefix, breakoutBar, ...flatPost]);
    const expired = enrichPatternLifecycles([makeConfirmedBreakout(bars, 25)], bars)[0]!;
    expect(expired.chartPattern?.lifecycle?.stage).toBe('expired');
    expect(expired.chartPattern?.lifecycle?.barsToOutcome).toBe(61);

    expect(classifyPreBreakoutProximity(108, 110, 2.5).stage).toBe('near-breakout');
    expect(formatLifecycleStageLabel('near-breakout')).toBe('Near Breakout');
    expect(formatLifecycleStageLabel('target-reached')).toBe('Target Reached');
  });
});

describe('ACP-05B1: Toolbar showDeveloping and lifecycleFilter preferences', () => {
  it('filters developing, active, and terminal patterns according to Toolbar preferences', () => {
    const bars = makeAscendingTriangleDevelopingBars(108.5);
    const developing = detectDevelopingChartPatterns({
      target: { exchange: 'NSE', symbol: 'ACP05' },
      bars,
      scannerIds: ['chart_ascending_triangle'],
    })[0]!;
    const activeBreakout = makeConfirmedBreakout(bars, 18, {
      scannerId: 'chart_bull_flag',
      scannerName: 'Bull Flag',
      chartPattern: {
        family: 'continuation',
        confidence: 74,
        qualityScore: 80,
        patternScale: 'micro',
        patternSpanBars: 10,
        patternStartDate: bars[9]!.date,
        patternEndDate: bars[18]!.date,
        lifecycle: { stage: 'confirmed', asOfDate: bars[19]!.date },
      },
    });
    const terminalTarget = makeConfirmedBreakout(bars, 8, {
      scannerId: 'chart_double_bottom',
      scannerName: 'Double Bottom',
      chartPattern: {
        family: 'reversal',
        confidence: 76,
        qualityScore: 85,
        patternScale: 'micro',
        patternSpanBars: 8,
        patternStartDate: bars[1]!.date,
        patternEndDate: bars[8]!.date,
        lifecycle: { stage: 'target-reached', asOfDate: bars[19]!.date, outcomeDate: bars[12]!.date },
      },
    });
    const allThree = [developing, activeBreakout, terminalTarget];

    expect(
      applyToolbarChartPatternPreferences(allThree, bars, {
        ...DEFAULT_TOOLBAR_CHART_PATTERN_PREFERENCES,
        // P1: the default floor became Conservative (75+); this test covers the stage filters.
        sensitivity: 'aggressive',
        avoidOverlaps: false,
      }),
    ).toHaveLength(3);

    expect(
      applyToolbarChartPatternPreferences(allThree, bars, {
        ...DEFAULT_TOOLBAR_CHART_PATTERN_PREFERENCES,
        // P1: the default floor became Conservative (75+); this test covers the stage filters.
        sensitivity: 'aggressive',
        showDeveloping: false,
        avoidOverlaps: false,
      }).map((r) => r.scannerId).sort(),
    ).toEqual(['chart_bull_flag', 'chart_double_bottom']);

    expect(
      applyToolbarChartPatternPreferences(allThree, bars, {
        ...DEFAULT_TOOLBAR_CHART_PATTERN_PREFERENCES,
        // P1: the default floor became Conservative (75+); this test covers the stage filters.
        sensitivity: 'aggressive',
        lifecycleFilter: 'developing-only',
        avoidOverlaps: false,
      }).map((r) => r.scannerId),
    ).toEqual(['chart_ascending_triangle']);

    expect(
      applyToolbarChartPatternPreferences(allThree, bars, {
        ...DEFAULT_TOOLBAR_CHART_PATTERN_PREFERENCES,
        // P1: the default floor became Conservative (75+); this test covers the stage filters.
        sensitivity: 'aggressive',
        lifecycleFilter: 'active-and-developing',
        avoidOverlaps: false,
      }).map((r) => r.scannerId).sort(),
    ).toEqual(['chart_ascending_triangle', 'chart_bull_flag']);

    expect(
      applyToolbarChartPatternPreferences(allThree, bars, {
        ...DEFAULT_TOOLBAR_CHART_PATTERN_PREFERENCES,
        // P1: the default floor became Conservative (75+); this test covers the stage filters.
        sensitivity: 'aggressive',
        lifecycleFilter: 'confirmed-only',
        avoidOverlaps: false,
      }).map((r) => r.scannerId).sort(),
    ).toEqual(['chart_bull_flag', 'chart_double_bottom']);
  });
});
