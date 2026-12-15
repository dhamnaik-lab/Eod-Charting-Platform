import { describe, expect, it } from 'vitest';
import paletteData from '@/features/app/themePalettes.json';
import { APP_THEME_IDS, getChartTheme } from '@/features/app/themeService';
import {
  DARK_PATTERN_CARD_PALETTE,
  DARK_PATTERN_OVERLAY_PALETTE,
  LIGHT_PATTERN_OVERLAY_PALETTE,
  isLightBackground,
  parseCssColor,
  relativeLuminance,
  resolvePatternCardPalette,
  resolvePatternOverlayPalette,
} from '@/features/chartPatterns/overlayPalette';
import { buildMiniChartCardScene, resolveMiniCardLifecycleStyle } from '@/features/scanner/miniChartCardGeometry';
import type { EodBar, ScannerResult } from '@/features/scanner/types';

function contrastOnWhite(color: string): number {
  const luminance = relativeLuminance(parseCssColor(color)!);
  return 1.05 / (luminance + 0.05);
}

describe('OV-2 theme-aware pattern overlay colours', () => {
  it('classifies backgrounds as light or dark', () => {
    expect(isLightBackground('#ffffff')).toBe(true);
    expect(isLightBackground('#fff')).toBe(true);
    expect(isLightBackground('#f8fafc')).toBe(true);
    expect(isLightBackground('rgb(255, 255, 255)')).toBe(true);
    expect(isLightBackground('#071019')).toBe(false);
    expect(isLightBackground('#000000ff')).toBe(false);
    expect(isLightBackground('rgba(0, 0, 0, 0.5)')).toBe(false);
    // Unknown colours keep the previous (dark) behaviour.
    expect(isLightBackground('')).toBe(false);
    expect(isLightBackground(undefined)).toBe(false);
    expect(isLightBackground('var(--chart-bg)')).toBe(false);
  });

  it('follows each built-in theme mode', () => {
    const themes = paletteData.themes as Record<string, { mode: string }>;
    for (const id of APP_THEME_IDS) {
      const light = themes[id]!.mode === 'light';
      expect(isLightBackground(getChartTheme(id).background), id).toBe(light);
      expect(resolvePatternOverlayPalette(getChartTheme(id).background).neutral, id)
        .toBe(light ? '#b45309' : '#f0c34e');
    }
  });

  it('keeps the dark-theme colours exactly as before', () => {
    expect(resolvePatternOverlayPalette('#071019')).toEqual(DARK_PATTERN_OVERLAY_PALETTE);
    expect(resolvePatternCardPalette('#071019')).toEqual(DARK_PATTERN_CARD_PALETTE);
    expect(resolveMiniCardLifecycleStyle('bullish', 'confirmed').stroke).toBe('#10b981');
    expect(resolveMiniCardLifecycleStyle('neutral', 'developing').stroke).toBe('#f59e0b');
    expect(resolveMiniCardLifecycleStyle('bullish', 'failed').stroke).toBe('#a8646a');
  });

  it('uses light-theme colours that are readable as text on white (WCAG 4.5:1)', () => {
    for (const [name, color] of Object.entries(LIGHT_PATTERN_OVERLAY_PALETTE)) {
      expect(contrastOnWhite(color), name).toBeGreaterThanOrEqual(4.5);
    }
    // The old neutral yellow is what the owner could not read on white.
    expect(contrastOnWhite(DARK_PATTERN_OVERLAY_PALETTE.neutral)).toBeLessThan(2);
  });

  it('colours chart cards from the palette they are given', () => {
    const bars: EodBar[] = Array.from({ length: 30 }, (_, index) => ({
      symbol: 'OV2',
      date: `2028-07-${String(index + 1).padStart(2, '0')}`,
      open: 100, high: 104, low: 96, close: 101, volume: 1000,
    }));
    const result: ScannerResult = {
      symbol: 'OV2', exchange: 'NSE', scannerId: 'chart_fixture', scannerName: 'Fixture',
      categoryId: 'chart_patterns_structure', categoryName: 'Chart Patterns - Structures',
      date: bars[25]!.date, matched: true, direction: 'neutral', score: 70,
      generatedAt: '2028-07-26T00:00:00.000Z',
      chartPattern: {
        family: 'neutral-bilateral', confidence: 70,
        patternStartDate: bars[10]!.date, patternEndDate: bars[25]!.date,
        lifecycle: { stage: 'developing', asOfDate: bars[25]!.date },
        geometry: { family: 'range', zones: [{ id: 'z', role: 'base', startDate: bars[10]!.date, endDate: bars[25]!.date, low: 97, high: 103 }] },
      },
    };
    const light = buildMiniChartCardScene(bars, result, { palette: LIGHT_PATTERN_OVERLAY_PALETTE })!;
    expect(light.style.stroke).toBe('#b45309');
    expect(light.zones[0]!.stroke).toBe('#b45309');
    const dark = buildMiniChartCardScene(bars, result)!;
    expect(dark.style.stroke).toBe('#f59e0b');
  });
});
