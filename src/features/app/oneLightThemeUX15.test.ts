import { describe, expect, it } from 'vitest';
import {
  APP_THEME_IDS,
  APP_THEME_OPTIONS,
  DEFAULT_APP_THEME_ID,
  getChartTheme,
  getColorSafeCandles,
  normalizeAppThemeId,
  normalizeAppThemeSelection,
  resolveAppTheme,
} from './themeService';

describe('one light theme (UX-15)', () => {
  it('leaves four dark themes and Light', () => {
    expect(APP_THEME_IDS).toEqual([
      'midnight-slate-pro', 'amoled-black', 'deep-light', 'refinitiv-dark', 'tos-charcoal',
    ]);
    expect(APP_THEME_OPTIONS.map(({ id }) => id)).toEqual([...APP_THEME_IDS]);
    // The ID in saved settings did not change with the name.
    expect(APP_THEME_OPTIONS.find(({ id }) => id === 'deep-light')?.label).toBe('Light');
    expect(APP_THEME_OPTIONS.filter(({ label }) => /light/i.test(label))).toHaveLength(1);
  });

  it('gives it to whoever used another light theme, and to System on a light PC', () => {
    expect(normalizeAppThemeId('classic-light')).toBe('deep-light');
    expect(normalizeAppThemeId('classic-light-refined')).toBe('deep-light');
    expect(normalizeAppThemeSelection('classic-light-refined')).toBe('deep-light');
    expect(resolveAppTheme('system', false)).toBe('deep-light');
    expect(DEFAULT_APP_THEME_ID).toBe('midnight-slate-pro');
    expect(normalizeAppThemeId('does-not-exist')).toBe(DEFAULT_APP_THEME_ID);
  });

  it('keeps the colors that Deep Light had', () => {
    expect(getChartTheme('deep-light')).toMatchObject({
      background: '#f8fafc', candleUp: '#047857', candleDown: '#b91c1c', crosshair: '#1d4ed8', gridLine: 'rgba(203, 213, 225, 0.4)',
    });
  });

  it('offers candles that can be told apart without red and green, for dark and light charts', () => {
    expect(getColorSafeCandles('deep-light')).toEqual({ up: '#1d4ed8', down: '#c2410c' });
    expect(getColorSafeCandles('midnight-slate-pro')).toEqual({ up: '#3b82f6', down: '#f97316' });
  });

  it('preserves chart custom-color overrides and their fallback behavior', () => {
    const original = getChartTheme('deep-light');
    const modified = getChartTheme('deep-light', {
      candleUp: '#12ab34', gridLine: '#1e2a3a', crosshair: '#5588aa',
    });
    expect(modified.candleUp).toBe('#12ab34');
    expect(modified.wickUp).toBe('#12ab34');
    expect(modified.gridLine).toBe(original.gridLine);
    expect(modified.crosshair).toBe(original.crosshair);
  });
});
