import { describe, expect, it } from 'vitest';
import {
  AUTO_DRAW_ANALYSIS_MAX_BARS,
  AUTO_DRAW_ATR_MULTIPLIERS,
  AUTO_DRAW_MAX_RANGE_BARS,
  AUTO_DRAW_MAX_SWINGS,
  adaptiveSwings,
  analyzeAutoDraw,
  averageTrueRange,
  describeAutoDraw,
  resolveAutoDrawRange,
  type AutoDrawAnalysis,
  type AutoDrawBar,
} from '@/features/autoDraw';
import { scanVisibleChartPatterns } from '@/features/chartPatterns/visibleScan';
import type { EodBar } from '@/features/scanner/types';

// RF3 (17 December 2026 review, smaller issue): Auto Draw read only the right-most 800 bars
// of the view. It now reads every bar on screen. Views of up to 800 bars behave as before,
// and the Chart Patterns "Visible range" scan keeps its 800-bar cap.

const LARGEST_OLD_MULTIPLIER = AUTO_DRAW_ATR_MULTIPLIERS[AUTO_DRAW_ATR_MULTIPLIERS.length - 1]!;

function dateOf(index: number): string {
  return new Date(Date.UTC(2000, 0, 1 + index)).toISOString().slice(0, 10);
}

function barAt(index: number, open: number, close: number, wick = 0.2): AutoDrawBar {
  return {
    date: dateOf(index),
    timestamp: Date.UTC(2000, 0, 1 + index),
    open,
    high: Math.max(open, close) + wick,
    low: Math.min(open, close) - wick,
    close,
  };
}

/** A fixed pseudo-random sequence, so the long series is the same on every run. */
function sequence(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

/** A drifting random walk with a slow cycle: years of daily-like bars. */
function walkBars(count: number, seed: number): AutoDrawBar[] {
  const next = sequence(seed);
  const bars: AutoDrawBar[] = [];
  let close = 100;
  for (let i = 0; i < count; i += 1) {
    const noise = (next() + next() + next() + next() - 2) / 0.5774;
    const open = close;
    close = Math.max(1, close * (1 + 0.0004 + 0.014 * noise + 0.004 * Math.sin(i / 90)));
    bars.push(barAt(i, open, close, close * 0.003));
  }
  return bars;
}

/** A triangle wave: `period` bars per cycle, one point per bar, so about `period / 2` ATRs high. */
function triangleBars(count: number, period: number): AutoDrawBar[] {
  const bars: AutoDrawBar[] = [];
  let close = 500;
  for (let i = 0; i < count; i += 1) {
    const open = close;
    close += Math.floor(i / (period / 2)) % 2 === 0 ? 1 : -1;
    bars.push(barAt(i, open, close));
  }
  return bars;
}

/** Straight-line closes between `[index, close]` waypoints. */
function waypointBars(waypoints: Array<[number, number]>): AutoDrawBar[] {
  const lastIndex = waypoints[waypoints.length - 1]![0];
  const bars: AutoDrawBar[] = [];
  let segment = 0;
  let previous = waypoints[0]![1];
  for (let i = 0; i <= lastIndex; i += 1) {
    while (segment < waypoints.length - 2 && i > waypoints[segment + 1]![0]) segment += 1;
    const [startIndex, startClose] = waypoints[segment]!;
    const [endIndex, endClose] = waypoints[segment + 1]!;
    const close = startClose + ((endClose - startClose) * (i - startIndex)) / (endIndex - startIndex);
    bars.push(barAt(i, previous, close, 0.6));
    previous = close;
  }
  return bars;
}

function analyze(bars: readonly AutoDrawBar[], startIndex = 0, endIndex = bars.length - 1): AutoDrawAnalysis {
  const outcome = analyzeAutoDraw(bars, { startIndex, endIndex });
  if (!outcome.ok) throw new Error(`analysis failed: ${outcome.reason}`);
  return outcome.analysis;
}

const confirmedCount = (analysis: AutoDrawAnalysis) => analysis.swings.filter((swing) => swing.confirmed).length;

describe('RF3: Auto Draw reads every bar on screen', () => {
  it('keeps the 800-bar default cap of the range helper and lets a caller pass a larger one', () => {
    expect(AUTO_DRAW_MAX_RANGE_BARS).toBe(800);
    expect(resolveAutoDrawRange(3000, { startIndex: 0, endIndex: 2999 })).toEqual({ startIndex: 2200, endIndex: 2999 });
    expect(resolveAutoDrawRange(3000, { startIndex: 0, endIndex: 2999 }, AUTO_DRAW_ANALYSIS_MAX_BARS))
      .toEqual({ startIndex: 0, endIndex: 2999 });
    // The minimum (60 bars, extended back) and the 30-bar floor do not depend on the cap.
    expect(resolveAutoDrawRange(100, { startIndex: 80, endIndex: 99 }, AUTO_DRAW_ANALYSIS_MAX_BARS))
      .toEqual({ startIndex: 40, endIndex: 99 });
    expect(resolveAutoDrawRange(20, { startIndex: 0, endIndex: 19 }, AUTO_DRAW_ANALYSIS_MAX_BARS)).toBeNull();
    expect(resolveAutoDrawRange(60_000, { startIndex: 0, endIndex: 59_999 }, AUTO_DRAW_ANALYSIS_MAX_BARS))
      .toEqual({ startIndex: 10_000, endIndex: 59_999 });
  });

  it('analyses a 3,000-bar view from its first bar and says so in the summary', () => {
    const bars = walkBars(3000, 3);
    const analysis = analyze(bars);
    expect(analysis.range).toEqual({ startIndex: 0, endIndex: 2999 });
    expect(describeAutoDraw(analysis).startsWith('3000 bars, ')).toBe(true);
    // Swings are found left of the old 800-bar window (bars 2200-2999) as well.
    expect(analysis.swings.some((swing) => swing.index < 2200)).toBe(true);
    expect(confirmedCount(analysis)).toBeLessThanOrEqual(AUTO_DRAW_MAX_SWINGS);
  });

  it('finds the range high when it lies left of the last 800 bars', () => {
    // Peak at bar 300 of 2,000; the last 800 bars (1200-1999) never get near it.
    const bars = waypointBars([[0, 100], [300, 400], [900, 150], [1400, 220], [1700, 170], [1999, 210]]);
    const analysis = analyze(bars);
    const rangeHigh = analysis.keyLevels.find((level) => level.role === 'rangeHigh');
    expect(rangeHigh?.index).toBe(300);
    expect(rangeHigh?.price).toBeCloseTo(400.6, 6);
    // Fibonacci runs between the range low and high of the whole view.
    expect(analysis.fib).not.toBeNull();
    expect(Math.min(analysis.fib!.startIndex, analysis.fib!.endIndex)).toBeLessThan(1200);
  });

  it('a partly visible long history is analysed over exactly the visible bars', () => {
    const bars = walkBars(5000, 4);
    const analysis = analyze(bars, 1000.4, 3499.7);
    expect(analysis.range).toEqual({ startIndex: 1001, endIndex: 3499 });
    expect(analysis.swings.every((swing) => swing.index >= 1001 && swing.index <= 3499)).toBe(true);
  });

  it('picks a larger swing size on a long view, so the drawing does not fill with small swings', () => {
    for (const [count, seed] of [[3000, 3], [8000, 5], [8000, 6], [20000, 7]] as const) {
      const analysis = analyze(walkBars(count, seed));
      expect(confirmedCount(analysis)).toBeLessThanOrEqual(AUTO_DRAW_MAX_SWINGS);
      expect(analysis.thresholdMultiplier).toBeGreaterThan(LARGEST_OLD_MULTIPLIER);
    }
  });

  it('keeps the eight swing sizes for a view of up to 800 bars and goes past 16 x ATR only on a longer one', () => {
    // 60 bars per cycle at one point per bar: about 30 ATRs per swing, so 16 x ATR still
    // leaves a swing every half cycle.
    const short = triangleBars(800, 60);
    const shortRange = { startIndex: 0, endIndex: 799 };
    const shortResult = adaptiveSwings(short, shortRange, averageTrueRange(short, shortRange));
    expect(shortResult.multiplier).toBe(LARGEST_OLD_MULTIPLIER);
    expect(shortResult.swings.filter((swing) => swing.confirmed).length).toBeGreaterThan(AUTO_DRAW_MAX_SWINGS);

    const long = triangleBars(1600, 60);
    const longRange = { startIndex: 0, endIndex: 1599 };
    const longResult = adaptiveSwings(long, longRange, averageTrueRange(long, longRange));
    expect(longResult.multiplier).toBeGreaterThan(LARGEST_OLD_MULTIPLIER);
    expect(longResult.swings.filter((swing) => swing.confirmed).length).toBeLessThanOrEqual(AUTO_DRAW_MAX_SWINGS);
  });

  it('gives the same analysis for an 800-bar view whether or not older bars exist', () => {
    const bars = walkBars(3000, 9);
    const windowed = analyze(bars, 2200, 2999);
    const alone = analyze(bars.slice(2200));
    expect(windowed.range).toEqual({ startIndex: 2200, endIndex: 2999 });
    expect(windowed.thresholdMultiplier).toBe(alone.thresholdMultiplier);
    expect(AUTO_DRAW_ATR_MULTIPLIERS as readonly number[]).toContain(windowed.thresholdMultiplier);
    expect(windowed.swings.map((swing) => [swing.index - 2200, swing.price, swing.kind]))
      .toEqual(alone.swings.map((swing) => [swing.index, swing.price, swing.kind]));
  });

  it('leaves the Chart Patterns "Visible range" scan on its 800-bar cap', () => {
    const bars: EodBar[] = walkBars(1500, 2).map((bar) => ({ ...bar, symbol: 'TEST', volume: 100_000 }));
    const output = scanVisibleChartPatterns({ exchange: 'NSE', symbol: 'TEST' }, bars, { startIndex: 0, endIndex: 1499 });
    expect(output?.range).toEqual({ startIndex: 700, endIndex: 1499 });
  });
});
