import { describe, expect, it } from 'vitest';
import {
  ALL_CHART_PATTERN_LIFECYCLE_STAGES,
  DEFAULT_TOOLBAR_CHART_PATTERN_DRAWING_OPTIONS,
  DEFAULT_TOOLBAR_CHART_PATTERN_PREFERENCES,
  applyToolbarChartPatternPreferences,
  normalizeToolbarChartPatternPreferences,
} from '@/features/chartPatterns/toolbarPreferences';
import {
  classifyCausalMarketRegime,
  classifyCausalVolumeConfirmation,
  computePatternOutcomeStats,
  getInstrumentBarsKey,
} from '@/features/chartPatterns/outcomeStats';
import type { ChartPatternLifecycleStage } from '@/features/chartPatterns/types';
import type { EodBar, ScannerResult } from '@/features/scanner/types';

function makeBars(
  symbol: string,
  count: number,
  build?: (index: number) => Partial<Pick<EodBar, 'open' | 'high' | 'low' | 'close' | 'volume'>>,
): EodBar[] {
  return Array.from({ length: count }, (_, i) => {
    const date = new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10);
    const base: EodBar = {
      symbol,
      date,
      open: 100,
      high: 102,
      low: 98,
      close: 100,
      volume: 100_000,
    };
    return { ...base, ...(build ? build(i) : {}) };
  });
}

function makePatternResult(
  symbol: string,
  date: string,
  stage: ChartPatternLifecycleStage,
  overrides: Partial<ScannerResult> = {},
): ScannerResult {
  return {
    exchange: 'NSE',
    symbol,
    scannerId: 'chart_cup_handle',
    scannerName: 'Cup & Handle',
    categoryId: 'chart_patterns',
    categoryName: 'Chart Patterns',
    date,
    matched: true,
    direction: 'bullish',
    score: 82,
    generatedAt: '2026-03-01T00:00:00Z',
    chartPattern: {
      family: 'continuation',
      confidence: 80,
      qualityScore: 82,
      patternScale: 'medium',
      patternSpanBars: 25,
      patternStartDate: '2026-01-05',
      patternEndDate: date,
      breakoutLevel: 105,
      targetPrice: 120,
      stopLossPrice: 95,
      lifecycle: {
        stage,
        asOfDate: date,
      },
    },
    ...overrides,
  };
}

describe('ACP-05C: Recognizer Trading vs Study Mode, per-stage toggles & drawing options', () => {
  const bars = makeBars('PREFS', 40);

  it('normalizes legacy stored preferences cleanly without losing new defaults', () => {
    const legacy = normalizeToolbarChartPatternPreferences({
      displayMode: 'latest-only',
      sensitivity: 'balanced',
      avoidOverlaps: false,
      showDeveloping: false,
      lifecycleFilter: 'confirmed-only',
    });

    expect(legacy.displayMode).toBe('latest-only');
    expect(legacy.sensitivity).toBe('balanced');
    expect(legacy.recognizerMode).toBe('study');
    expect(legacy.enabledStages).toEqual([...ALL_CHART_PATTERN_LIFECYCLE_STAGES]);
    expect(legacy.targetDisplay).toBe('all');
    expect(legacy.drawingOptions).toEqual(DEFAULT_TOOLBAR_CHART_PATTERN_DRAWING_OPTIONS);
  });

  it('filters terminal outcomes in Trading Mode while preserving them in Study Mode', () => {
    const allStages: ChartPatternLifecycleStage[] = [
      'developing',
      'near-breakout',
      'breakout',
      'confirmed',
      'retest',
      'target-reached',
      'failed',
      'expired',
    ];
    const items = allStages.map((stage, idx) =>
      makePatternResult('PREFS', bars[10 + idx]!.date, stage, { scannerId: `chart_${stage}` }),
    );

    const studyFiltered = applyToolbarChartPatternPreferences(items, bars, {
      ...DEFAULT_TOOLBAR_CHART_PATTERN_PREFERENCES,
      recognizerMode: 'study',
      avoidOverlaps: false,
    });
    expect(studyFiltered).toHaveLength(8);

    const tradingFiltered = applyToolbarChartPatternPreferences(items, bars, {
      ...DEFAULT_TOOLBAR_CHART_PATTERN_PREFERENCES,
      recognizerMode: 'trading',
      avoidOverlaps: false,
    });
    expect(tradingFiltered.map((r) => r.chartPattern?.lifecycle?.stage)).toEqual([
      'developing',
      'near-breakout',
      'breakout',
      'confirmed',
      'retest',
    ]);
  });

  it('respects individual enabledStages checkboxes', () => {
    const items = [
      makePatternResult('PREFS', bars[12]!.date, 'confirmed', { scannerId: 'chart_a' }),
      makePatternResult('PREFS', bars[18]!.date, 'expired', { scannerId: 'chart_b' }),
      makePatternResult('PREFS', bars[24]!.date, 'failed', { scannerId: 'chart_c' }),
    ];

    const filtered = applyToolbarChartPatternPreferences(items, bars, {
      ...DEFAULT_TOOLBAR_CHART_PATTERN_PREFERENCES,
      enabledStages: ALL_CHART_PATTERN_LIFECYCLE_STAGES.filter((s) => s !== 'expired'),
      avoidOverlaps: false,
    });
    expect(filtered.map((r) => r.scannerId)).toEqual(['chart_a', 'chart_c']);
  });
});

describe('ACP-09B: Strictly causal Volume Confirmation & Market Regime outcome breakdowns', () => {
  it('classifies volume confirmation causally from values or 20-bar pre-breakout volume', () => {
    const bars = makeBars('VOL', 35, (i) => ({
      volume: i === 25 ? 220_000 : 100_000,
    }));

    const confirmedFromBars = makePatternResult('VOL', bars[25]!.date, 'confirmed');
    const unconfirmedFromBars = makePatternResult('VOL', bars[24]!.date, 'confirmed');
    const zeroVolBars = makeBars('INDEX', 35, () => ({ volume: 0 }));
    const indexResult = makePatternResult('INDEX', zeroVolBars[25]!.date, 'confirmed');

    expect(classifyCausalVolumeConfirmation(confirmedFromBars, bars, 25)).toBe('confirmed');
    expect(classifyCausalVolumeConfirmation(unconfirmedFromBars, bars, 24)).toBe('unconfirmed');
    expect(classifyCausalVolumeConfirmation(indexResult, zeroVolBars, 25)).toBe('unavailable');
  });

  it('classifies market regime causally using 50-bar SMA without future bar leakage', () => {
    // Uptrend bars: steady climb from 100 to 160 over 60 bars
    const upBars = makeBars('UP', 70, (i) => {
      const price = i < 60 ? 100 + i : 40; // dramatic crash AFTER bar 59 must not leak
      return { open: price, high: price + 1, low: price - 1, close: price };
    });
    expect(classifyCausalMarketRegime(upBars, 55)).toBe('uptrend');

    // Downtrend bars: steady decline from 200 to 140
    const downBars = makeBars('DOWN', 60, (i) => {
      const price = 200 - i;
      return { open: price, high: price + 1, low: price - 1, close: price };
    });
    expect(classifyCausalMarketRegime(downBars, 55)).toBe('downtrend');

    // Sideways bars
    const flatBars = makeBars('FLAT', 60, () => ({ open: 100, high: 101, low: 99, close: 100 }));
    expect(classifyCausalMarketRegime(flatBars, 55)).toBe('sideways');

    // Insufficient history (< 50 bars)
    expect(classifyCausalMarketRegime(flatBars, 20)).toBe('unknown');
  });

  it('aggregates win rates and returns separately across volume confirmation and market regime buckets', () => {
    const bars = makeBars('REG', 75, (i) => {
      const base = 100 + i * 0.8;
      // Bar 55 = breakout at 144 on 2.5x volume; reaches target 160 by bar 60
      if (i === 55) {
        return { open: 143, high: 146, low: 142, close: 145, volume: 250_000 };
      }
      if (i >= 60) {
        return { open: 161, high: 163, low: 160, close: 162, volume: 120_000 };
      }
      return { open: base, high: base + 1, low: base - 1, close: base, volume: 100_000 };
    });

    const winHighVol = makePatternResult('REG', bars[55]!.date, 'confirmed', {
      chartPattern: {
        family: 'continuation',
        confidence: 80,
        qualityScore: 86,
        patternStartDate: bars[40]!.date,
        patternEndDate: bars[55]!.date,
        breakoutLevel: 145,
        targetPrice: 160,
        stopLossPrice: 135,
      },
    });
    const lossLowVol = makePatternResult('REG', bars[52]!.date, 'failed', {
      scannerId: 'chart_double_bottom',
      scannerName: 'Double Bottom',
      values: { volume_ratio: 0.8 },
      chartPattern: {
        family: 'reversal',
        confidence: 75,
        qualityScore: 72,
        patternStartDate: bars[35]!.date,
        patternEndDate: bars[52]!.date,
        breakoutLevel: 142,
        targetPrice: 155,
        stopLossPrice: 135,
        lifecycle: {
          stage: 'failed',
          asOfDate: bars[70]!.date,
          outcomeDate: bars[54]!.date,
          barsToOutcome: 2,
        },
      },
    });

    const summary = computePatternOutcomeStats(
      [winHighVol, lossLowVol],
      new Map([[getInstrumentBarsKey('NSE', 'REG'), bars]]),
    );

    expect(summary.volumeBreakdowns).toHaveLength(2);
    const confirmedVol = summary.volumeBreakdowns.find((b) => b.bucket === 'confirmed')!;
    const unconfirmedVol = summary.volumeBreakdowns.find((b) => b.bucket === 'unconfirmed')!;
    expect(confirmedVol.targetReachedCount).toBe(1);
    expect(confirmedVol.winRatePct).toBe(100);
    expect(unconfirmedVol.failedCount).toBe(1);
    expect(unconfirmedVol.winRatePct).toBe(0);

    expect(summary.regimeBreakdowns).toHaveLength(1);
    expect(summary.regimeBreakdowns[0]!.regime).toBe('uptrend');
    expect(summary.regimeBreakdowns[0]!.totalEpisodes).toBe(2);
    expect(summary.regimeBreakdowns[0]!.winRatePct).toBe(50);
  });
});
