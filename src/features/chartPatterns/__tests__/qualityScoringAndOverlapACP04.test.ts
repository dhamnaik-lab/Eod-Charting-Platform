import { describe, expect, it } from 'vitest';
import {
  classifyChartPatternScale,
  enrichChartPatternResults,
  QUALITY_GATED_MAX_SCORE,
  scoreChartPatternResult,
} from '@/features/chartPatterns/qualityScoring';
import { resolveOverlappingChartPatterns } from '@/features/chartPatterns/overlapResolution';
import {
  applyToolbarChartPatternPreferences,
  DEFAULT_TOOLBAR_CHART_PATTERN_PREFERENCES,
  readStoredToolbarChartPatternPreferences,
  SENSITIVITY_MIN_QUALITY,
  TOOLBAR_CHART_PATTERN_PREFS_STORAGE_KEY,
  writeStoredToolbarChartPatternPreferences,
} from '@/features/chartPatterns/toolbarPreferences';
import type { EodBar, ScannerResult } from '@/features/scanner/types';

function makeDatedBars(
  count: number,
  build: (index: number) => { open: number; high: number; low: number; close: number; volume: number },
): EodBar[] {
  return Array.from({ length: count }, (_, index) => {
    const date = new Date(Date.UTC(2025, 0, index + 1)).toISOString().slice(0, 10);
    return {
      symbol: 'ACP04',
      date,
      ...build(index),
    };
  });
}

function makeTriangleResult(
  bars: EodBar[],
  startIdx: number,
  endIdx: number,
  overrides: Partial<ScannerResult> = {},
): ScannerResult {
  const startDate = bars[startIdx]!.date;
  const endDate = bars[endIdx]!.date;
  return {
    symbol: 'ACP04',
    exchange: 'NSE',
    scannerId: 'chart_ascending_triangle',
    scannerName: 'Ascending Triangle',
    categoryId: 'chart_patterns_structure',
    categoryName: 'Chart Patterns - Structures',
    date: endDate,
    matched: true,
    direction: 'bullish',
    score: 76,
    generatedAt: '2025-03-01T00:00:00.000Z',
    history: { firstMatchedDate: startDate, lastMatchedDate: endDate, matchCount: 1 },
    chartPattern: {
      family: 'continuation',
      confidence: 76,
      patternStartDate: startDate,
      patternEndDate: endDate,
      breakoutLevel: 110,
      resistanceLevel: 110,
      supportLevel: 100,
      pivots: [
        { index: startIdx + 2, date: bars[startIdx + 2]!.date, price: 100, kind: 'low' },
        { index: startIdx + 6, date: bars[startIdx + 6]!.date, price: 110, kind: 'high' },
        { index: startIdx + 12, date: bars[startIdx + 12]!.date, price: 104, kind: 'low' },
        { index: endIdx - 2, date: bars[endIdx - 2]!.date, price: 110, kind: 'high' },
      ],
      geometry: {
        family: 'triangle',
        trendLines: [
          {
            id: 'res',
            role: 'resistance',
            start: { date: startDate, price: 110 },
            end: { date: endDate, price: 110 },
          },
          {
            id: 'sup',
            role: 'lower',
            start: { date: startDate, price: 100 },
            end: { date: endDate, price: 108 },
          },
        ],
      },
    },
    ...overrides,
  };
}

describe('ACP-04A: Strictly causal 7-factor dynamic quality scoring & 5-tier scale classification', () => {
  it('classifies all 5 pattern scales cleanly', () => {
    expect(classifyChartPatternScale(10)).toBe('micro');
    expect(classifyChartPatternScale(20)).toBe('micro');
    expect(classifyChartPatternScale(21)).toBe('small');
    expect(classifyChartPatternScale(50)).toBe('small');
    expect(classifyChartPatternScale(80)).toBe('medium');
    expect(classifyChartPatternScale(180)).toBe('large');
    expect(classifyChartPatternScale(300)).toBe('major');
  });

  it('has zero future-data leakage: appending arbitrary future bars after result.date never alters score or breakdown', () => {
    const baseBars = makeDatedBars(65, (i) => {
      if (i < 25) {
        const close = 80 + i * 0.8;
        return { open: close - 0.5, high: close + 1, low: close - 1, close, volume: 100_000 };
      }
      if (i < 64) {
        const floor = 100 + ((i - 25) / 39) * 8;
        const atTop = i % 5 === 0;
        const close = atTop ? 109.5 : floor + 1;
        return { open: close - 0.5, high: atTop ? 110 : close + 1, low: floor, close, volume: i > 45 ? 60_000 : 120_000 };
      }
      return { open: 109.5, high: 114, low: 109, close: 113.5, volume: 260_000 };
    });

    const match = makeTriangleResult(baseBars, 25, 64);
    const scoredAtDetection = scoreChartPatternResult(match, baseBars);

    const futureCrashBars = [
      ...baseBars,
      ...Array.from({ length: 40 }, (_, k) => {
        const date = new Date(Date.UTC(2025, 0, 66 + k)).toISOString().slice(0, 10);
        return { symbol: 'ACP04', date, open: 40, high: 45, low: 35, close: 38, volume: 9_000_000 };
      }),
    ];
    const scoredWithFuture = scoreChartPatternResult(match, futureCrashBars);

    expect(scoredWithFuture.score).toBe(scoredAtDetection.score);
    expect(scoredWithFuture.chartPattern?.qualityScore).toBe(scoredAtDetection.chartPattern?.qualityScore);
    expect(scoredWithFuture.chartPattern?.qualityBreakdown).toEqual(scoredAtDetection.chartPattern?.qualityBreakdown);
    expect(scoredWithFuture.chartPattern?.patternScale).toBe('small');
    expect(scoredWithFuture.chartPattern?.patternSpanBars).toBe(40);
    // Detector confidence remains untouched while dynamic qualityScore updates result.score (Option 1)
    expect(scoredAtDetection.chartPattern?.confidence).toBe(76);
    expect(scoredAtDetection.score).toBe(scoredAtDetection.chartPattern?.qualityScore);
  });

  it('scores a clean high-volume breakout meaningfully higher than a noisy weak-volume structure of the same pattern type', () => {
    const cleanBars = makeDatedBars(65, (i) => {
      if (i < 25) {
        const close = 80 + i * 0.85;
        return { open: close - 0.4, high: close + 1, low: close - 1, close, volume: 100_000 };
      }
      if (i < 64) {
        const floor = 100 + ((i - 25) / 39) * 8;
        const atTop = i % 6 === 0;
        const close = atTop ? 109.4 : floor + 0.8;
        return { open: close - 0.4, high: atTop ? 110 : close + 1, low: floor, close, volume: i > 45 ? 55_000 : 120_000 };
      }
      return { open: 109.5, high: 115, low: 109, close: 114.5, volume: 320_000 };
    });

    const noisyBars = makeDatedBars(65, (i) => {
      if (i < 25) {
        // Counter-trend prior decline for a bullish continuation
        const close = 135 - i * 1.1;
        return { open: close + 0.5, high: close + 2, low: close - 2, close, volume: 100_000 };
      }
      if (i < 64) {
        // Repeatedly violates upper/lower bounds with noisy closes
        const erratic = i % 2 === 0 ? 114 : 94;
        return { open: erratic, high: erratic + 2, low: erratic - 2, close: erratic, volume: 140_000 };
      }
      // Weak red close barely above breakout on tiny volume
      return { open: 111.5, high: 112, low: 109.5, close: 110.1, volume: 40_000 };
    });

    const cleanScored = scoreChartPatternResult(makeTriangleResult(cleanBars, 25, 64), cleanBars);
    const noisyScored = scoreChartPatternResult(makeTriangleResult(noisyBars, 25, 64), noisyBars);

    expect(cleanScored.chartPattern!.qualityScore!).toBeGreaterThan(noisyScored.chartPattern!.qualityScore! + 20);
    expect(cleanScored.chartPattern!.qualityBreakdown!.volumeBehavior).toBeGreaterThan(
      noisyScored.chartPattern!.qualityBreakdown!.volumeBehavior,
    );
    expect(cleanScored.chartPattern!.qualityBreakdown!.priorTrend).toBeGreaterThan(
      noisyScored.chartPattern!.qualityBreakdown!.priorTrend,
    );
    // QS-1: a clean, confirmed setup clears the 75 floor; a structure whose closes ignore
    // its own boundaries is held under the weakest-link cap and well below the 55 floor.
    expect(cleanScored.chartPattern!.qualityScore!).toBeGreaterThanOrEqual(75);
    expect(noisyScored.chartPattern!.qualityScore!).toBeLessThan(55);
    expect(noisyScored.chartPattern!.qualityScore!).toBeLessThanOrEqual(QUALITY_GATED_MAX_SCORE);
  });

  it('handles zero-volume indices gracefully without NaN or volume penalties', () => {
    const indexBars = makeDatedBars(50, (i) => ({
      open: 22000 + i * 5,
      high: 22050 + i * 5,
      low: 21950 + i * 5,
      close: 22020 + i * 5,
      volume: 0,
    }));
    const scored = scoreChartPatternResult(makeTriangleResult(indexBars, 10, 49), indexBars);
    expect(Number.isFinite(scored.score)).toBe(true);
    // QS-1: zero-volume series score the neutral 50 (was 60).
    expect(scored.chartPattern?.qualityBreakdown?.volumeBehavior).toBe(50);
  });
});

describe('QS-1: quality score discriminates between individual occurrences', () => {
  /**
   * An ordinary pre-breakout setup: a 12-bar rectangle only about 1.5 ATR tall, flat
   * volume, no prior trend, closing below its trigger. Under the first scoring version a
   * shape like this cleared 75 because the structural components saturated.
   */
  function makeOrdinaryMicroRectangle(): { bars: EodBar[]; result: ScannerResult } {
    const bars = makeDatedBars(60, (i) => {
      if (i < 48) {
        const close = i % 2 === 0 ? 100.5 : 99.5;
        return { open: i % 2 === 0 ? 99.5 : 100.5, high: close + 1, low: close - 1, close, volume: 100_000 };
      }
      if (i === 59) return { open: 99.5, high: 101, low: 99, close: 100, volume: 100_000 };
      return i % 2 === 0
        ? { open: 99, high: 103, low: 98.5, close: 100.5, volume: 100_000 }
        : { open: 100.5, high: 101.5, low: 97, close: 99, volume: 100_000 };
    });
    const startDate = bars[48]!.date;
    const endDate = bars[59]!.date;
    const result: ScannerResult = {
      symbol: 'ACP04',
      exchange: 'NSE',
      scannerId: 'chart_rectangle_range',
      scannerName: 'Rectangle Range',
      categoryId: 'chart_patterns_structure',
      categoryName: 'Chart Patterns - Structures',
      date: endDate,
      matched: true,
      direction: 'bullish',
      score: 68,
      generatedAt: '2025-03-01T00:00:00.000Z',
      chartPattern: {
        family: 'continuation',
        confidence: 68,
        patternStartDate: startDate,
        patternEndDate: endDate,
        breakoutLevel: 103,
        resistanceLevel: 103,
        supportLevel: 97,
        pivots: [
          { index: 48, date: bars[48]!.date, price: 103, kind: 'high' },
          { index: 49, date: bars[49]!.date, price: 97, kind: 'low' },
          { index: 56, date: bars[56]!.date, price: 103, kind: 'high' },
          { index: 57, date: bars[57]!.date, price: 97, kind: 'low' },
        ],
        geometry: {
          family: 'range',
          trendLines: [
            { id: 'res', role: 'resistance', start: { date: startDate, price: 103 }, end: { date: endDate, price: 103 } },
            { id: 'sup', role: 'support', start: { date: startDate, price: 97 }, end: { date: endDate, price: 97 } },
          ],
        },
      },
    };
    return { bars, result };
  }

  it('keeps an ordinary micro setup below the 75 floor while its clean structure is not gated', () => {
    const { bars, result } = makeOrdinaryMicroRectangle();
    const scored = scoreChartPatternResult(result, bars);
    const quality = scored.chartPattern!.qualityScore!;
    expect(quality).toBeLessThan(75);
    expect(quality).toBeGreaterThan(40);
    expect(scored.chartPattern?.patternScale).toBe('micro');
    // Clean boundaries still score well; the short span and flat context pull it down.
    expect(scored.chartPattern!.qualityBreakdown!.trendlineFit).toBeGreaterThanOrEqual(90);
    expect(scored.chartPattern!.qualityBreakdown!.proportions).toBeLessThan(40);
  });

  it('ignores the detector fixed confidence', () => {
    const { bars, result } = makeOrdinaryMicroRectangle();
    const low = scoreChartPatternResult(
      { ...result, score: 40, chartPattern: { ...result.chartPattern!, confidence: 40 } },
      bars,
    );
    const high = scoreChartPatternResult(
      { ...result, score: 95, chartPattern: { ...result.chartPattern!, confidence: 95 } },
      bars,
    );
    expect(low.chartPattern?.qualityScore).toBe(high.chartPattern?.qualityScore);
    expect(low.chartPattern?.confidence).toBe(40);
  });
});

describe('ACP-04B: Nest-aware overlap resolution and Toolbar preferences', () => {
  const bars = makeDatedBars(150, (i) => ({
    open: 100 + i * 0.2,
    high: 115 + i * 0.2,
    low: 95 + i * 0.2,
    close: 105 + i * 0.2,
    volume: 100_000,
  }));

  it('suppresses same-scale overlapping duplicates (keeping higher quality) while preserving nested formations and opposite turns', () => {
    // 1. Large Rising Channel spanning 0..120 (121 bars)
    const largeChannel = makeTriangleResult(bars, 0, 120, {
      scannerId: 'chart_rising_channel',
      scannerName: 'Rising Channel',
      score: 78,
      chartPattern: {
        family: 'continuation',
        confidence: 66,
        qualityScore: 78,
        patternScale: 'large',
        patternSpanBars: 121,
        patternStartDate: bars[0]!.date,
        patternEndDate: bars[120]!.date,
        supportLevel: 95,
        resistanceLevel: 135,
        geometry: { family: 'channel' },
      },
    });

    // 2. Nested Small Bull Flag spanning 85..110 (26 bars, spanRatio = 26/121 = 0.21 <= 0.45) -> MUST BE KEPT
    const nestedFlag = makeTriangleResult(bars, 85, 110, {
      scannerId: 'chart_bull_flag',
      scannerName: 'Bull Flag',
      score: 84,
      chartPattern: {
        family: 'continuation',
        confidence: 74,
        qualityScore: 84,
        patternScale: 'small',
        patternSpanBars: 26,
        patternStartDate: bars[85]!.date,
        patternEndDate: bars[110]!.date,
        supportLevel: 110,
        resistanceLevel: 122,
        geometry: { family: 'flag' },
      },
    });

    // 3. Same-scale duplicate Ascending Triangle spanning 83..111 (29 bars, high IoU with Bull Flag, lower quality 70) -> MUST BE SUPPRESSED
    const duplicateTriangle = makeTriangleResult(bars, 83, 111, {
      scannerId: 'chart_ascending_triangle',
      scannerName: 'Ascending Triangle',
      score: 70,
      chartPattern: {
        family: 'continuation',
        confidence: 76,
        qualityScore: 70,
        patternScale: 'small',
        patternSpanBars: 29,
        patternStartDate: bars[83]!.date,
        patternEndDate: bars[111]!.date,
        supportLevel: 111,
        resistanceLevel: 123,
        geometry: { family: 'triangle' },
      },
    });

    // 4. Opposite-direction bearish H&S over 88..116 -> MUST BE KEPT
    const bearishReversal = makeTriangleResult(bars, 88, 116, {
      scannerId: 'chart_head_shoulders',
      scannerName: 'Head and Shoulders',
      direction: 'bearish',
      score: 80,
      chartPattern: {
        family: 'reversal',
        confidence: 80,
        qualityScore: 80,
        patternScale: 'small',
        patternSpanBars: 29,
        patternStartDate: bars[88]!.date,
        patternEndDate: bars[116]!.date,
        supportLevel: 110,
        resistanceLevel: 126,
        geometry: { family: 'head-and-shoulders' },
      },
    });

    const resolved = resolveOverlappingChartPatterns(
      [largeChannel, nestedFlag, duplicateTriangle, bearishReversal],
      bars,
      { avoidOverlap: true },
    );
    const ids = resolved.map((r) => r.scannerId).sort();
    expect(ids).toEqual(['chart_bull_flag', 'chart_head_shoulders', 'chart_rising_channel']);

    // When avoidOverlap is false, all 4 remain
    const unfiltered = resolveOverlappingChartPatterns(
      [largeChannel, nestedFlag, duplicateTriangle, bearishReversal],
      bars,
      { avoidOverlap: false },
    );
    expect(unfiltered).toHaveLength(4);
  });

  it('persists Toolbar preferences and filters by sensitivity and pattern scale', () => {
    const store = new Map<string, string>();
    const mockStorage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
    };

    expect(readStoredToolbarChartPatternPreferences(mockStorage)).toEqual(
      DEFAULT_TOOLBAR_CHART_PATTERN_PREFERENCES,
    );

    const customPrefs = {
      ...DEFAULT_TOOLBAR_CHART_PATTERN_PREFERENCES,
      displayMode: 'latest-only' as const,
      enabledScales: ['small', 'medium', 'large', 'major'] as const,
      sensitivity: 'conservative' as const,
      avoidOverlaps: true,
      showDeveloping: true,
      lifecycleFilter: 'all' as const,
    };
    writeStoredToolbarChartPatternPreferences(
      {
        ...customPrefs,
        enabledScales: [...customPrefs.enabledScales],
        enabledStages: [...customPrefs.enabledStages],
        drawingOptions: { ...customPrefs.drawingOptions },
      },
      mockStorage,
    );
    expect(store.has(TOOLBAR_CHART_PATTERN_PREFS_STORAGE_KEY)).toBe(true);
    expect(readStoredToolbarChartPatternPreferences(mockStorage)).toEqual(customPrefs);
    expect(SENSITIVITY_MIN_QUALITY.conservative).toBe(75);
    expect(SENSITIVITY_MIN_QUALITY.balanced).toBe(55);
    expect(SENSITIVITY_MIN_QUALITY.aggressive).toBe(0);

    const microHigh = makeTriangleResult(bars, 10, 22, {
      scannerId: 'chart_bull_flag',
      score: 90,
      chartPattern: {
        family: 'continuation',
        confidence: 74,
        qualityScore: 90,
        patternScale: 'micro',
        patternSpanBars: 13,
        patternStartDate: bars[10]!.date,
        patternEndDate: bars[22]!.date,
      },
    });
    const smallLow = makeTriangleResult(bars, 40, 70, {
      scannerId: 'chart_ascending_triangle',
      score: 60,
      chartPattern: {
        family: 'continuation',
        confidence: 76,
        qualityScore: 60,
        patternScale: 'small',
        patternSpanBars: 31,
        patternStartDate: bars[40]!.date,
        patternEndDate: bars[70]!.date,
      },
    });
    const mediumHigh = makeTriangleResult(bars, 50, 120, {
      scannerId: 'chart_double_bottom',
      score: 82,
      chartPattern: {
        family: 'reversal',
        confidence: 76,
        qualityScore: 82,
        patternScale: 'medium',
        patternSpanBars: 71,
        patternStartDate: bars[50]!.date,
        patternEndDate: bars[120]!.date,
      },
    });

    const filtered = applyToolbarChartPatternPreferences(
      [microHigh, smallLow, mediumHigh],
      bars,
      {
        ...customPrefs,
        enabledScales: [...customPrefs.enabledScales],
        enabledStages: [...customPrefs.enabledStages],
        drawingOptions: { ...customPrefs.drawingOptions },
      },
    );
    expect(filtered.map((r) => r.scannerId)).toEqual(['chart_double_bottom']);

    // enrichChartPatternResults smoke
    expect(enrichChartPatternResults([mediumHigh], bars)[0]!.chartPattern?.qualityBreakdown).toBeDefined();
  });
});
