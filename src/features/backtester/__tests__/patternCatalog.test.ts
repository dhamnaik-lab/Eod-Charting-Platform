import { describe, expect, it } from 'vitest';
import { BACKTEST_BULLISH_PATTERNS, filterBacktestPatterns } from '@/features/backtester/patternCatalog';
import { NATIVE_SUPPORTED_PATTERN_IDS } from '@/features/scanner/nativeScanContract';

describe('backtester pattern catalog (phase B4)', () => {
  it('draws every pattern id from NATIVE_SUPPORTED_PATTERN_IDS and excludes bearish/neutral-only patterns', () => {
    const allowed = new Set<string>(NATIVE_SUPPORTED_PATTERN_IDS);
    expect(BACKTEST_BULLISH_PATTERNS.length).toBeGreaterThan(40);
    for (const option of BACKTEST_BULLISH_PATTERNS) {
      expect(allowed.has(option.id)).toBe(true);
      expect(option.name.length).toBeGreaterThan(0);
    }

    const ids = new Set(BACKTEST_BULLISH_PATTERNS.map(({ id }) => id));
    // Bullish chart, gap, bilateral, and candlestick patterns are present.
    expect(ids.has('chart_double_bottom')).toBe(true);
    expect(ids.has('chart_breakaway_gap')).toBe(true);
    expect(ids.has('chart_symmetrical_triangle')).toBe(true);
    expect(ids.has('candle_hammer_bullish')).toBe(true);

    // Bearish-only and neutral-only patterns are left out.
    expect(ids.has('chart_double_top')).toBe(false);
    expect(ids.has('chart_common_gap')).toBe(false);
    expect(ids.has('chart_exhaustion_gap')).toBe(false);
    expect(ids.has('chart_rectangle_range')).toBe(false);
    expect(ids.has('candle_doji')).toBe(false);
    expect(ids.has('candle_shooting_star_bearish')).toBe(false);
  });

  it('filters patterns by search text', () => {
    const matches = filterBacktestPatterns('double bottom');
    expect(matches.some(({ id }) => id === 'chart_double_bottom')).toBe(true);
    expect(matches.some(({ id }) => id === 'candle_hammer_bullish')).toBe(false);
  });
});
