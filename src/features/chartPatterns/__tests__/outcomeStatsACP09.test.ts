import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  computePatternOutcomeStats,
  formatOutcomePct,
  getInstrumentBarsKey,
} from '@/features/chartPatterns/outcomeStats';
import type { ChartPatternLifecycleStage } from '@/features/chartPatterns/types';
import type { EodBar, ScannerResult } from '@/features/scanner/types';

function makeBars(
  symbol: string,
  count: number,
  overrides: Record<number, Partial<Pick<EodBar, 'open' | 'high' | 'low' | 'close' | 'volume'>>> = {},
): EodBar[] {
  return Array.from({ length: count }, (_, i) => {
    const month = Math.floor(i / 28) + 1;
    const day = (i % 28) + 1;
    const date = `2026-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    const base: EodBar = {
      symbol,
      date,
      open: 100,
      high: 101,
      low: 99,
      close: 100,
      volume: 100_000,
    };
    return { ...base, ...(overrides[i] ?? {}) };
  });
}

function makePatternResult(
  overrides: Partial<ScannerResult> & {
    lifecycleStage?: ChartPatternLifecycleStage;
    lifecycleAsOfDate?: string;
    barsToOutcome?: number;
    targetPrice?: number;
    stopLossPrice?: number;
    breakoutLevel?: number;
    patternSpanBars?: number;
  } = {},
): ScannerResult {
  const {
    lifecycleStage,
    lifecycleAsOfDate,
    barsToOutcome,
    targetPrice = 112,
    stopLossPrice = 94,
    breakoutLevel = 100,
    patternSpanBars = 20,
    ...rest
  } = overrides;
  return {
    exchange: 'NSE',
    symbol: 'TEST',
    scannerId: 'chart_cup_handle',
    scannerName: 'Cup & Handle',
    categoryId: 'chart_patterns',
    categoryName: 'Chart Patterns',
    date: '2026-01-11',
    matched: true,
    direction: 'bullish',
    score: 82,
    generatedAt: '2026-01-11T00:00:00Z',
    chartPattern: {
      family: 'continuation',
      confidence: 80,
      qualityScore: 82,
      patternSpanBars,
      patternStartDate: '2026-01-01',
      patternEndDate: rest.date ?? '2026-01-11',
      breakoutLevel,
      targetPrice,
      stopLossPrice,
      ...(lifecycleStage
        ? {
            lifecycle: {
              stage: lifecycleStage,
              asOfDate: lifecycleAsOfDate ?? rest.date ?? '2026-01-11',
              ...(typeof barsToOutcome === 'number' ? { barsToOutcome } : {}),
            },
          }
        : {}),
    },
    ...rest,
  };
}

describe('ACP-09 Strictly Causal Pattern Outcome Statistics', () => {
  it('enforces zero future leakage across asOfDate truncation vs extended bars', () => {
    const baseBars = makeBars('ALPHA', 30, {
      10: { open: 99, high: 101, low: 98, close: 100 }, // 2026-01-11 breakout
      13: { high: 104, low: 97, close: 102 },
      15: { high: 106, low: 101, close: 105 }, // +5d -> +5%
      18: { high: 108, low: 103, close: 107 },
      // Post-cutoff (bars 20..29) dramatic swings that must NOT leak when asOfDate = 2026-01-20 (index 19)
      20: { high: 150, low: 60, close: 145 },
      25: { high: 180, low: 40, close: 50 },
    });
    const cutoffDate = baseBars[19]!.date; // 2026-01-20
    const truncatedBars = baseBars.slice(0, 20);

    const results: ScannerResult[] = [
      makePatternResult({ symbol: 'ALPHA', date: baseBars[10]!.date }),
      // Future pattern dated after asOfDate must be excluded completely
      makePatternResult({ symbol: 'ALPHA', date: baseBars[22]!.date }),
    ];

    const fromTruncated = computePatternOutcomeStats(
      results,
      new Map([[getInstrumentBarsKey('NSE', 'ALPHA'), truncatedBars]]),
      { asOfDate: cutoffDate },
    );
    const fromExtended = computePatternOutcomeStats(
      results,
      new Map([[getInstrumentBarsKey('NSE', 'ALPHA'), baseBars]]),
      { asOfDate: cutoffDate },
    );

    expect(fromExtended).toEqual(fromTruncated);
    expect(fromExtended.totals.totalEpisodes).toBe(1);
    expect(fromExtended.rows[0]?.activeCount).toBe(1);
    expect(fromExtended.rows[0]?.forwardReturns[5]).toEqual({ horizonBars: 5, meanPct: 5, count: 1 });
    expect(fromExtended.rows[0]?.forwardReturns[10]).toEqual({ horizonBars: 10, meanPct: null, count: 0 });
    expect(fromExtended.rows[0]?.avgMfePct).toBe(8);
    expect(fromExtended.rows[0]?.avgMaePct).toBe(-3);

    // Even without bars, future-dated attached lifecycles cannot leak past asOfDate
    const noBarFutureLifecycle = computePatternOutcomeStats(
      [
        makePatternResult({
          symbol: 'NOBARS',
          date: baseBars[10]!.date,
          lifecycleStage: 'target-reached',
          lifecycleAsOfDate: baseBars[25]!.date,
          barsToOutcome: 15,
        }),
      ],
      undefined,
      { asOfDate: cutoffDate },
    );
    expect(noBarFutureLifecycle.totals.unknownCount).toBe(1);
    expect(noBarFutureLifecycle.totals.targetReachedCount).toBe(0);
    expect(noBarFutureLifecycle.totals.avgBarsToOutcome).toBeNull();
  });

  it('computes exact bullish forward returns, MFE/MAE bounded at outcomeDate, and excludes incomplete windows', () => {
    // Index 10 = entryClose 100. Target 112 reached on index 22 (+12 bars).
    // Index 25 (after outcomeDate) spikes to 150/70 and must not alter MFE/MAE.
    // Series ends at index 24 (14 bars post-breakout) or 26 (16 bars post-breakout): 20d/60d remain excluded.
    const bars = makeBars('BULL', 27, {
      10: { open: 99, high: 101, low: 99, close: 100 },
      13: { high: 103, low: 97, close: 101 }, // MAE -3%
      15: { high: 107, low: 102, close: 106 }, // +5d close = 106 (+6%)
      20: { high: 111, low: 105, close: 110 }, // +10d close = 110 (+10%)
      22: { high: 113, low: 109, close: 112 }, // target 112 hit (+12 bars), MFE = +13%
      25: { high: 150, low: 70, close: 75 },   // post-outcome swing ignored for MFE/MAE
    });

    const summary = computePatternOutcomeStats(
      [makePatternResult({ symbol: 'BULL', date: bars[10]!.date })],
      new Map([[getInstrumentBarsKey('NSE', 'BULL'), bars]]),
    );

    const row = summary.rows[0]!;
    expect(row.targetReachedCount).toBe(1);
    expect(row.resolvedCount).toBe(1);
    expect(row.winRatePct).toBe(100);
    expect(row.avgBarsToOutcome).toBe(12);
    expect(row.forwardReturns[5]).toEqual({ horizonBars: 5, meanPct: 6, count: 1 });
    expect(row.forwardReturns[10]).toEqual({ horizonBars: 10, meanPct: 10, count: 1 });
    expect(row.forwardReturns[20]).toEqual({ horizonBars: 20, meanPct: null, count: 0 });
    expect(row.forwardReturns[60]).toEqual({ horizonBars: 60, meanPct: null, count: 0 });
    expect(row.avgMfePct).toBe(13);
    expect(row.avgMaePct).toBe(-3);
    expect(row.excursionCount).toBe(1);
  });

  it('computes exact bearish directional returns, MFE/MAE, and stop failure', () => {
    const bars = makeBars('BEAR', 22, {
      10: { open: 101, high: 101, low: 99, close: 100 }, // bearish entryClose = 100
      12: { high: 102, low: 98, close: 99 },
      15: { high: 100, low: 95, close: 96 }, // +5d return = +4%, favorable low 95 -> +5% MFE
      18: { high: 106, low: 97, close: 106 }, // stop 105 breached on close (+8 bars) -> failed, MAE = -6%
    });

    const summary = computePatternOutcomeStats(
      [
        makePatternResult({
          symbol: 'BEAR',
          scannerId: 'chart_head_shoulders',
          scannerName: 'Head & Shoulders',
          direction: 'bearish',
          date: bars[10]!.date,
          breakoutLevel: 100,
          targetPrice: 90,
          stopLossPrice: 105,
        }),
      ],
      new Map([[getInstrumentBarsKey('NSE', 'BEAR'), bars]]),
    );

    const row = summary.rows[0]!;
    expect(row.failedCount).toBe(1);
    expect(row.resolvedCount).toBe(1);
    expect(row.winRatePct).toBe(0);
    expect(row.avgBarsToOutcome).toBe(8);
    expect(row.forwardReturns[5]).toEqual({ horizonBars: 5, meanPct: 4, count: 1 });
    expect(row.forwardReturns[10]).toEqual({ horizonBars: 10, meanPct: 0, count: 1 });
    expect(row.avgMfePct).toBe(5);
    expect(row.avgMaePct).toBe(-6);
  });

  it('honestly separates expired and unresolved episodes from resolved win rate', () => {
    const results: ScannerResult[] = [
      makePatternResult({ date: '2026-01-02', lifecycleStage: 'target-reached', barsToOutcome: 10 }),
      makePatternResult({ date: '2026-01-03', lifecycleStage: 'failed', barsToOutcome: 6 }),
      makePatternResult({ date: '2026-01-04', lifecycleStage: 'expired', barsToOutcome: 61 }),
      makePatternResult({ date: '2026-01-05', lifecycleStage: 'expired', barsToOutcome: 65 }),
      makePatternResult({ date: '2026-01-06', lifecycleStage: 'confirmed' }),
      makePatternResult({ date: '2026-01-07', lifecycleStage: 'near-breakout' }),
      makePatternResult({ date: '2026-01-08' }), // unknown (no bars, no lifecycle)
    ];

    const summary = computePatternOutcomeStats(results);
    const row = summary.rows[0]!;
    expect(row.totalEpisodes).toBe(7);
    expect(row.targetReachedCount).toBe(1);
    expect(row.failedCount).toBe(1);
    expect(row.resolvedCount).toBe(2);
    expect(row.winRatePct).toBe(50);
    expect(row.expiredCount).toBe(2);
    expect(row.activeCount).toBe(1);
    expect(row.developingCount).toBe(1);
    expect(row.unknownCount).toBe(1);
    expect(row.unresolvedCount).toBe(3);
    expect(row.avgBarsToOutcome).toBe(35.5); // (10 + 6 + 61 + 65) / 4
    expect(row.barsToOutcomeCount).toBe(4);
  });

  it('excludes zero-bar latest episodes from MFE/MAE and forward windows instead of imputing 0', () => {
    const bars = makeBars('LATEST', 15);
    const latestDate = bars[14]!.date;

    const summary = computePatternOutcomeStats(
      [makePatternResult({ symbol: 'LATEST', date: latestDate })],
      new Map([[getInstrumentBarsKey('NSE', 'LATEST'), bars]]),
    );

    const row = summary.rows[0]!;
    expect(row.activeCount).toBe(1);
    expect(row.excursionCount).toBe(0);
    expect(row.avgMfePct).toBeNull();
    expect(row.avgMaePct).toBeNull();
    expect(row.forwardReturns[5]).toEqual({ horizonBars: 5, meanPct: null, count: 0 });
    expect(row.forwardReturns[10]).toEqual({ horizonBars: 10, meanPct: null, count: 0 });
    expect(row.forwardReturns[20]).toEqual({ horizonBars: 20, meanPct: null, count: 0 });
    expect(row.forwardReturns[60]).toEqual({ horizonBars: 60, meanPct: null, count: 0 });
  });

  it('aggregates multiple pattern types accurately, formats metrics cleanly, and wires ScannerWindow', () => {
    const summary = computePatternOutcomeStats([
      makePatternResult({
        scannerId: 'chart_flag',
        scannerName: 'Bull Flag',
        lifecycleStage: 'target-reached',
        barsToOutcome: 5,
      }),
      makePatternResult({
        scannerId: 'chart_cup_handle',
        scannerName: 'Cup & Handle',
        lifecycleStage: 'target-reached',
        barsToOutcome: 15,
      }),
      makePatternResult({
        scannerId: 'chart_cup_handle',
        scannerName: 'Cup & Handle',
        lifecycleStage: 'failed',
        barsToOutcome: 5,
      }),
    ]);

    expect(summary.rows.map((r) => r.scannerName)).toEqual(['Cup & Handle', 'Bull Flag']);
    expect(summary.totals.totalEpisodes).toBe(3);
    expect(summary.totals.targetReachedCount).toBe(2);
    expect(summary.totals.failedCount).toBe(1);
    expect(summary.totals.resolvedCount).toBe(3);
    expect(summary.totals.winRatePct).toBe(66.7);
    expect(summary.totals.avgBarsToOutcome).toBe(8.3);

    expect(formatOutcomePct(null)).toBe('—');
    expect(formatOutcomePct(6.25, true, 1)).toBe('+6.3%');
    expect(formatOutcomePct(-3.4, true, 1)).toBe('-3.4%');
    expect(formatOutcomePct(50, false, 1)).toBe('50.0%');

    const scannerSource = readFileSync(resolve(process.cwd(), 'src/components/ScannerWindow.tsx'), 'utf8');
    expect(scannerSource).toContain('computePatternOutcomeStats');
    expect(scannerSource).toContain('data-testid="scanner-pattern-outcome-stats"');
  });
});
