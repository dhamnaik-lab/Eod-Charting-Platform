import { describe, expect, it } from 'vitest';
import {
  chartPatternScannerDefinitions,
  runChartPatternScanner,
} from '@/features/chartPatterns';
import {
  CHART_PATTERN_HISTORY_WINDOW_BARS,
  evaluateChartPatterns,
  TOOLBAR_CHART_PATTERN_CONTEXT_BARS,
} from '@/features/chartPatterns/evaluation';
import { scoreChartPatternResult } from '@/features/chartPatterns/qualityScoring';
import type { EodBar } from '@/features/scanner/types';

function makeDate(index: number): string {
  return new Date(Date.UTC(2024, 0, 1 + index)).toISOString().slice(0, 10);
}

/**
 * Deterministic 340-bar Major Cup & Handle (cup ~312 bars, handle ~27 bars, breakout on bar 339).
 * Mirrored identically in Rust `native_scanner::parity` for 100% ACP-04C parity verification.
 */
export function makeMajorCupHandleBars(): EodBar[] {
  const total = 340;
  const cupLen = 312;
  const bars: EodBar[] = [];
  for (let i = 0; i < total; i += 1) {
    let close: number;
    if (i < cupLen) {
      const t = i / (cupLen - 1);
      // Smooth U-shaped cup: 100 -> 72 -> 100 (28% depth)
      close = 100 - 28 * Math.sin(Math.PI * t);
    } else if (i < total - 1) {
      // Gentle handle pullback from 100 -> 94 -> 99
      const h = (i - cupLen) / (total - 2 - cupLen);
      close = 100 - 6 * Math.sin(Math.PI * h);
    } else {
      // Breakout bar above rim (100) and handle high
      close = 104;
    }
    const open = i === total - 1 ? 99.5 : close - 0.3;
    const high = i === total - 1 ? 105 : close + 0.8;
    const low = i === total - 1 ? 99 : close - 0.8;
    bars.push({
      symbol: 'MAJOR',
      date: makeDate(i),
      open: Number(open.toFixed(4)),
      high: Number(high.toFixed(4)),
      low: Number(low.toFixed(4)),
      close: Number(close.toFixed(4)),
      volume: i === total - 1 ? 260_000 : 100_000,
    });
  }
  return bars;
}

/**
 * Deterministic 320-bar Major Double Bottom (bottom 1 at bar 50, peak at bar 170,
 * bottom 2 at bar 305, breakout on bar 319 -> 255-bar pivot span = `major` scale).
 */
export function makeMajorDoubleBottomBars(): EodBar[] {
  const total = 320;
  const bars: EodBar[] = [];
  for (let i = 0; i < total; i += 1) {
    let close: number;
    if (i <= 50) {
      // Decline from 120 down to 80
      close = 120 - (40 * i) / 50;
    } else if (i <= 170) {
      // Rally from 80 up to 112
      close = 80 + (32 * (i - 50)) / 120;
    } else if (i <= 305) {
      // Second decline from 112 down to 80.5
      close = 112 - (31.5 * (i - 170)) / 135;
    } else if (i < total - 1) {
      // Rebound from 80.5 toward neckline 112
      close = 80.5 + (30 * (i - 305)) / (total - 2 - 305);
    } else {
      // Breakout above neckline 112
      close = 115;
    }
    const open = i === total - 1 ? 111.5 : close - 0.25;
    const high = i === total - 1 ? 116 : close + 0.6;
    const low = i === total - 1 ? 111 : close - 0.6;
    bars.push({
      symbol: 'MAJOR',
      date: makeDate(i),
      open: Number(open.toFixed(4)),
      high: Number(high.toFixed(4)),
      low: Number(low.toFixed(4)),
      close: Number(close.toFixed(4)),
      volume: i === total - 1 ? 250_000 : 100_000,
    });
  }
  return bars;
}

describe('ACP-04C: 520-bar window & causal multi-scale Major base detection', () => {
  it('expands rolling chart-pattern context window to 520 bars', () => {
    expect(CHART_PATTERN_HISTORY_WINDOW_BARS).toBe(520);
    expect(TOOLBAR_CHART_PATTERN_CONTEXT_BARS).toBe(520);
  });

  it('detects a 340-bar Major Cup & Handle with major scale and strict causality', () => {
    const def = chartPatternScannerDefinitions.find((d) => d.id === 'chart_cup_handle')!;
    const bars = makeMajorCupHandleBars();
    const res = runChartPatternScanner(
      { symbol: 'MAJOR', exchange: 'NSE', instrument: { exchange: 'NSE', symbol: 'MAJOR' }, bars },
      def,
    );

    expect(res?.matched).toBe(true);
    expect(res?.chartPattern?.patternStartDate).toBe(bars[0]!.date);
    expect(res?.chartPattern?.patternEndDate).toBe(bars[bars.length - 1]!.date);
    expect(res?.chartPattern?.breakoutLevel).toBeCloseTo(100, 1);

    const scored = scoreChartPatternResult(res!, bars);
    expect(scored.chartPattern?.patternScale).toBe('major');
    expect(scored.chartPattern?.patternSpanBars).toBe(340);

    // Causality: appending future bars after breakout never alters the breakout bar detection/score
    const withFuture: EodBar[] = [
      ...bars,
      { symbol: 'MAJOR', date: makeDate(340), open: 104, high: 120, low: 60, close: 65, volume: 900_000 },
    ];
    const scoredWithFuture = scoreChartPatternResult(res!, withFuture);
    expect(scoredWithFuture.chartPattern?.qualityScore).toBe(scored.chartPattern?.qualityScore);
    expect(scoredWithFuture.chartPattern?.patternScale).toBe('major');
  });

  it('detects a 320-bar Major Double Bottom (>250-bar pivot span) via causal multi-scale ZigZag', () => {
    const def = chartPatternScannerDefinitions.find((d) => d.id === 'chart_double_bottom')!;
    const bars = makeMajorDoubleBottomBars();
    const res = runChartPatternScanner(
      { symbol: 'MAJOR', exchange: 'NSE', instrument: { exchange: 'NSE', symbol: 'MAJOR' }, bars },
      def,
    );

    expect(res?.matched).toBe(true);
    expect(res?.chartPattern?.pivots).toHaveLength(2);
    const [p1, p2] = res!.chartPattern!.pivots!;
    expect(p2!.index - p1!.index).toBeGreaterThanOrEqual(250);

    const scored = scoreChartPatternResult(res!, bars);
    expect(scored.chartPattern?.patternScale).toBe('major');
  });

  it('benchmarks a single-symbol 5,000-bar historical scan with 520-bar window without responsiveness regression', async () => {
    const bars: EodBar[] = Array.from({ length: 5000 }, (_, i) => {
      const close = 100 + i * 0.01 + Math.sin(i / 29) * 12 + Math.cos(i / 97) * 8;
      const open = close - Math.cos(i / 11) * 0.8;
      return {
        symbol: 'BENCH',
        date: makeDate(i),
        open: Number(open.toFixed(2)),
        high: Number((Math.max(open, close) + 1.2).toFixed(2)),
        low: Number((Math.min(open, close) - 1.2).toFixed(2)),
        close: Number(close.toFixed(2)),
        volume: 100_000,
      };
    });

    const start = performance.now();
    const output = await evaluateChartPatterns({
      target: { exchange: 'NSE', symbol: 'BENCH' },
      bars,
      scannerIds: ['chart_double_bottom', 'chart_cup_handle', 'chart_ascending_triangle'],
      evaluateHistory: true,
      executionMode: 'fast',
    });
    const elapsedMs = Number((performance.now() - start).toFixed(2));
    console.log(
      `ACP04C_5000BAR_BENCHMARK ${JSON.stringify({
        bars: bars.length,
        windowBars: CHART_PATTERN_HISTORY_WINDOW_BARS,
        scanners: 3,
        historicalMatches: output.historicalResults.length,
        elapsedMs,
      })}`,
    );
    expect(output.cancelled).toBe(false);
    expect(elapsedMs).toBeLessThan(30_000);
  }, 35_000);
});
