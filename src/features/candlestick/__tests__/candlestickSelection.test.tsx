import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { IndicatorSettingsDialog } from '@/components/IndicatorSettingsDialog';
import { detectCandlestickPatterns, detectPatterns, SUPPORTED_PATTERNS } from '@/engine/Patterns';
import type { OHLCBar, OverlayIndicator } from '@/engine/types';
import {
  defaultPatternIds,
  defaultPatternMarkers,
  drawnPatternIds,
  patternsForDirection,
  setPatternsTicked,
  withDrawnPatternIds,
} from '@/features/candlestick/candlestickSelection';
import { createIndicatorFromCatalogId } from '@/indicators/catalog';
import { buildRenderableIndicators } from '@/indicators/registry';

/** A walk long enough to hold many different patterns. */
function makeBars(count = 1_500): OHLCBar[] {
  let seed = 11;
  const random = () => {
    seed = (seed * 1_664_525 + 1_013_904_223) >>> 0;
    return seed / 4_294_967_296;
  };
  let price = 100;
  return Array.from({ length: count }, (_, index) => {
    const open = price * (1 + (random() - 0.5) * 0.01);
    const close = open * (1 + (random() - 0.5) * 0.04);
    price = close;
    const timestamp = Date.UTC(2020, 0, 1 + index);
    return {
      date: new Date(timestamp).toISOString().slice(0, 10),
      timestamp,
      open,
      high: Math.max(open, close) * (1 + random() * 0.02),
      low: Math.min(open, close) * (1 - random() * 0.02),
      close,
      volume: 1_000,
    };
  });
}

const allIds = SUPPORTED_PATTERNS.map((pattern) => pattern.id);
const pattern = (patterns?: string[]) =>
  ({ id: 'pat', kind: 'PATTERN', placement: 'overlay', ...(patterns ? { patterns } : {}) }) as unknown as OverlayIndicator;

function dialogMarkup(indicator: OverlayIndicator): string {
  return renderToStaticMarkup(createElement(IndicatorSettingsDialog, {
    indicator, onSave: () => undefined, onRemove: () => undefined, onClose: () => undefined,
  }));
}

function tickedLabels(markup: string): string[] {
  return [...markup.matchAll(/<input type="checkbox"([^>]*)\/><span title="[^"]*">([^<]*)<\/span>/g)]
    .filter(([, attributes]) => attributes.includes('checked'))
    .map(([, , label]) => label.replaceAll('&#x27;', "'").replaceAll('&amp;', '&'));
}

describe('which candlestick patterns are drawn', () => {
  it('draws nothing for an empty list and everything without a list', () => {
    const bars = makeBars();
    expect(detectCandlestickPatterns(bars, [])).toEqual([]);
    expect(detectPatterns(bars, [])).toEqual([]);
    expect(detectCandlestickPatterns(bars)).toEqual(detectCandlestickPatterns(bars, allIds));
    expect(detectCandlestickPatterns(bars).length).toBeGreaterThan(0);
  });

  it('keeps an indicator without a ticked pattern on the chart, with no marker and no error', () => {
    const bundle = buildRenderableIndicators(makeBars(200), [pattern([])]);
    expect(bundle.overlays).toHaveLength(1);
    expect(bundle.overlays[0].markers).toEqual([]);
    expect(bundle.diagnostics).toBeUndefined();
  });

  it('draws the same markers for the old names of a saved workspace and their present names', () => {
    const bars = makeBars();
    const saved = (createIndicatorFromCatalogId('patterns') as Extract<OverlayIndicator, { kind: 'PATTERN' }>).patterns;
    expect(saved).toContain('hammer');
    expect(detectPatterns(bars, drawnPatternIds(saved))).toEqual(detectPatterns(bars, saved));
  });

  it('counts for the toolbar message exactly what a new indicator draws', () => {
    const bars = makeBars();
    const counted = defaultPatternMarkers(bars);
    const [overlay] = buildRenderableIndicators(bars, [createIndicatorFromCatalogId('patterns') as OverlayIndicator]).overlays;
    expect(counted.map((marker) => marker.key)).toEqual(overlay.markers?.map((marker) => marker.key));
    expect(counted.length).toBeGreaterThan(0);
    expect(counted.length).toBeLessThan(detectPatterns(bars, allIds).length);
  });
});

describe('the pattern list in the indicator settings', () => {
  it('ticks every pattern the default indicator draws', () => {
    const labels = tickedLabels(dialogMarkup(createIndicatorFromCatalogId('patterns') as OverlayIndicator));
    const drawn = SUPPORTED_PATTERNS.filter((item) => defaultPatternIds().includes(item.id)).map((item) => item.label);
    expect(drawn).toHaveLength(16);
    expect([...labels].sort()).toEqual([...drawn].sort());
  });

  it('ticks all patterns when no list was saved, and says so when none is ticked', () => {
    expect(tickedLabels(dialogMarkup(pattern()))).toHaveLength(44);
    const none = dialogMarkup(pattern([]));
    expect(tickedLabels(none)).toEqual([]);
    expect(none).toContain('No pattern is ticked, so none is drawn.');
  });

  it('lets an old name be switched off', () => {
    const opened = withDrawnPatternIds(pattern(['hammer', 'engulfing'])) as Extract<OverlayIndicator, { kind: 'PATTERN' }>;
    expect(opened.patterns).toEqual(['hammer_bullish', 'engulfing_bullish', 'engulfing_bearish']);
    const label = (id: string) => SUPPORTED_PATTERNS.find((item) => item.id === id)!.label;
    const drawnTitles = (patterns: string[]) => new Set(detectPatterns(makeBars(), patterns).map((marker) => marker.title));
    expect(drawnTitles(opened.patterns).has(label('engulfing_bullish'))).toBe(true);
    const edited = setPatternsTicked(opened.patterns, ['hammer_bullish', 'engulfing_bullish'], false);
    expect(edited).toEqual(['engulfing_bearish']);
    expect(drawnTitles(edited)).toEqual(new Set([label('engulfing_bearish')]));
  });

  it('leaves other indicators and the saved object alone', () => {
    const rsi = createIndicatorFromCatalogId('rsi') as OverlayIndicator;
    expect(withDrawnPatternIds(rsi)).toBe(rsi);
    const saved = pattern(['hammer']);
    withDrawnPatternIds(saved);
    expect(saved).toEqual(pattern(['hammer']));
  });

  it('offers a direction filter whose parts add up to all patterns', () => {
    const parts = (['bullish', 'bearish', 'neutral'] as const).map((direction) => patternsForDirection(direction).length);
    expect(parts.every((count) => count > 0)).toBe(true);
    expect(parts.reduce((sum, count) => sum + count, 0)).toBe(patternsForDirection('all').length);
    const markup = dialogMarkup(pattern(['doji']));
    expect(markup).toMatch(/aria-pressed="true"[^>]*>All</);
    for (const label of ['Bullish', 'Bearish', 'Neutral']) expect(markup).toMatch(new RegExp(`aria-pressed="false"[^>]*>${label}<`));
    expect(markup).toContain('Use defaults');
  });
});
