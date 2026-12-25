import { describe, expect, it } from 'vitest';
import {
  APP_THEME_IDS,
  APP_THEME_OPTIONS,
  DEFAULT_APP_THEME_ID,
  getChartTheme,
  getColorSafeCandles,
  normalizeAppThemeId,
} from './themeService';

describe('Classic Light Refined, which took in Classic Light (UX-14)', () => {
  it('leaves six themes', () => {
    expect(APP_THEME_IDS).toEqual([
      'midnight-slate-pro', 'amoled-black', 'classic-light-refined',
      'deep-light', 'refinitiv-dark', 'tos-charcoal',
    ]);
    expect(APP_THEME_OPTIONS.map(({ id }) => id)).toEqual([...APP_THEME_IDS]);
    expect(APP_THEME_OPTIONS.find(({ id }) => id === 'classic-light-refined')?.label)
      .toBe('Classic Light Refined');
  });

  it('preserves the old default and normalization fallback', () => {
    expect(DEFAULT_APP_THEME_ID).toBe('midnight-slate-pro');
    expect(normalizeAppThemeId('classic-light-refined')).toBe('classic-light-refined');
    // Whoever used the older theme gets the refined one.
    expect(normalizeAppThemeId('classic-light')).toBe('classic-light-refined');
    expect(normalizeAppThemeId('does-not-exist')).toBe(DEFAULT_APP_THEME_ID);
  });

  it('keeps the chart colors that both themes had', () => {
    expect(getChartTheme('classic-light-refined')).toMatchObject({
      background: '#ffffff', candleUp: '#059669', candleDown: '#dc2626', crosshair: '#2563eb', gridLine: 'rgba(203, 213, 225, 0.35)',
    });
  });

  it('offers candles that can be told apart without red and green, for dark and light charts', () => {
    expect(getColorSafeCandles('classic-light-refined')).toEqual({ up: '#1d4ed8', down: '#c2410c' });
    expect(getColorSafeCandles('midnight-slate-pro')).toEqual({ up: '#3b82f6', down: '#f97316' });
    expect(getChartTheme('deep-light').candleUp).toBe('#047857');
  });

  it('preserves chart custom-color overrides and their fallback behavior', () => {
    const original = getChartTheme('classic-light-refined');
    const modified = getChartTheme('classic-light-refined', {
      candleUp: '#12ab34', gridLine: '#1e2a3a', crosshair: '#5588aa',
    });
    expect(modified.candleUp).toBe('#12ab34');
    expect(modified.wickUp).toBe('#12ab34');
    expect(modified.gridLine).toBe(original.gridLine);
    expect(modified.crosshair).toBe(original.crosshair);
  });
});
