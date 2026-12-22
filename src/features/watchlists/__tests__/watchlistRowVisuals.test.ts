import { describe, expect, it } from 'vitest';
import {
  DEFAULT_WATCHLIST_DENSITY,
  WATCHLIST_ROW_HEIGHTS,
  buildSparklinePath,
  computeChangeBarWidth,
  computeChangePct,
  formatChangePct,
  getWatchlistRowHeight,
  getWatchlistTrailingMode,
  normalizeWatchlistDensity,
  reorderList,
} from '../watchlistRowVisuals';

describe('Smooth UI C1 watchlist density', () => {
  it('defaults to comfortable and normalizes unknown values', () => {
    expect(DEFAULT_WATCHLIST_DENSITY).toBe('comfortable');
    expect(normalizeWatchlistDensity('compact')).toBe('compact');
    expect(normalizeWatchlistDensity('huge')).toBe('comfortable');
    expect(normalizeWatchlistDensity(undefined)).toBe('comfortable');
  });

  it('keeps comfortable at the existing 30px row and compact smaller', () => {
    expect(getWatchlistRowHeight('comfortable')).toBe(30);
    expect(getWatchlistRowHeight('compact')).toBe(WATCHLIST_ROW_HEIGHTS.compact);
    expect(WATCHLIST_ROW_HEIGHTS.compact).toBeLessThan(30);
  });
});

describe('Smooth UI C1 sparkline path builder', () => {
  it('returns empty for fewer than two finite closes', () => {
    expect(buildSparklinePath([], 44, 14)).toBe('');
    expect(buildSparklinePath([10], 44, 14)).toBe('');
    expect(buildSparklinePath([10, Number.NaN], 44, 14)).toBe('');
  });

  it('scales the range into the box with a 1px inset (high close at top)', () => {
    expect(buildSparklinePath([10, 20, 15], 40, 12)).toBe('M0 11 L20 1 L40 6');
  });

  it('draws a flat line through the middle when the range is zero', () => {
    expect(buildSparklinePath([5, 5, 5], 10, 14)).toBe('M0 7 L5 7 L10 7');
  });

  it('skips non-finite closes', () => {
    expect(buildSparklinePath([1, Number.POSITIVE_INFINITY, 3], 10, 12)).toBe('M0 11 L10 1');
  });
});

describe('Smooth UI C1 % change bar maths', () => {
  it('computes % change from the last two closes', () => {
    expect(computeChangePct([100, 110])).toBeCloseTo(10);
    expect(computeChangePct([100, 110, 99])).toBeCloseTo(-10);
    expect(computeChangePct([100])).toBeNull();
    expect(computeChangePct([0, 5])).toBeNull();
  });

  it('scales the bar width proportionally, clamped to the max', () => {
    expect(computeChangeBarWidth(2.5, 5, 28)).toBe(14);
    expect(computeChangeBarWidth(-2.5, 5, 28)).toBe(14);
    expect(computeChangeBarWidth(12, 5, 28)).toBe(28);
    expect(computeChangeBarWidth(0.01, 5, 28)).toBe(1);
    expect(computeChangeBarWidth(0, 5, 28)).toBe(0);
    expect(computeChangeBarWidth(null, 5, 28)).toBe(0);
    expect(computeChangeBarWidth(3, 0, 28)).toBe(0);
  });

  it('formats signed percentages with a typographic minus', () => {
    expect(formatChangePct(1.234)).toBe('+1.23%');
    expect(formatChangePct(-0.5)).toBe('−0.50%');
    expect(formatChangePct(0)).toBe('0.00%');
    expect(formatChangePct(null)).toBe('');
  });
});

describe('watchlist trailing visuals in a narrow sidebar', () => {
  it('drops the sparkline first and then the % as the sidebar narrows', () => {
    expect(getWatchlistTrailingMode(320)).toBe('full');
    expect(getWatchlistTrailingMode(270)).toBe('full');
    expect(getWatchlistTrailingMode(269)).toBe('percent');
    expect(getWatchlistTrailingMode(240)).toBe('percent');
    expect(getWatchlistTrailingMode(239)).toBe('none');
    expect(getWatchlistTrailingMode(200)).toBe('none');
  });
});

describe('Smooth UI C1 reorder reducer', () => {
  it('moves an item forward and backward', () => {
    expect(reorderList(['a', 'b', 'c', 'd'], 0, 2)).toEqual(['b', 'c', 'a', 'd']);
    expect(reorderList(['a', 'b', 'c', 'd'], 3, 1)).toEqual(['a', 'd', 'b', 'c']);
  });

  it('returns the original array for no-op or invalid moves', () => {
    const list = ['a', 'b'];
    expect(reorderList(list, 1, 1)).toBe(list);
    expect(reorderList(list, -1, 0)).toBe(list);
    expect(reorderList(list, 0, 2)).toBe(list);
    expect(reorderList(list, 0.5, 1)).toBe(list);
  });

  it('does not mutate the input', () => {
    const list = ['a', 'b', 'c'];
    reorderList(list, 0, 2);
    expect(list).toEqual(['a', 'b', 'c']);
  });
});
