import { detectPatterns, resolvePatternIds, SUPPORTED_PATTERNS, type PatternDirection, type SupportedPatternItem } from '@/engine/Patterns';
import type { OHLCBar, OverlayIndicator, RenderableMarker } from '@/engine/types';
import { getIndicatorCatalogItemByKind } from '@/indicators/catalog';

export type PatternDirectionFilter = 'all' | PatternDirection;

export const PATTERN_DIRECTION_FILTERS: ReadonlyArray<{ id: PatternDirectionFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'bullish', label: 'Bullish' },
  { id: 'bearish', label: 'Bearish' },
  { id: 'neutral', label: 'Neutral' },
];

/**
 * The patterns the chart draws for a saved list, under the names the settings tick. Lists saved
 * before the names changed, and the catalogue default, use short names such as `hammer`. No list
 * at all draws every pattern; an empty list draws none.
 */
export function drawnPatternIds(saved: readonly string[] | undefined): string[] {
  return saved ? [...resolvePatternIds([...saved])] : SUPPORTED_PATTERNS.map((pattern) => pattern.id);
}

/** The indicator as its settings window edits it. Only the names in a pattern list can differ. */
export function withDrawnPatternIds<T extends OverlayIndicator>(indicator: T): T {
  if (indicator.kind !== 'PATTERN') return indicator;
  const { patterns } = indicator as { patterns?: unknown };
  return { ...indicator, patterns: drawnPatternIds(Array.isArray(patterns) ? patterns : undefined) };
}

/** The patterns a new Candlestick Patterns indicator starts with. */
export function defaultPatternIds(): string[] {
  const indicator = getIndicatorCatalogItemByKind('PATTERN')?.indicator;
  return indicator?.kind === 'PATTERN' ? drawnPatternIds(indicator.patterns) : [];
}

/** The markers a new Candlestick Patterns indicator draws on the bars of a chart, oldest first. */
export function defaultPatternMarkers(bars: OHLCBar[]): RenderableMarker[] {
  return detectPatterns(bars, defaultPatternIds());
}

export function patternsForDirection(filter: PatternDirectionFilter): SupportedPatternItem[] {
  return filter === 'all' ? SUPPORTED_PATTERNS : SUPPORTED_PATTERNS.filter((pattern) => pattern.direction === filter);
}

/** The list with these patterns ticked or cleared. The others stay as they are. */
export function setPatternsTicked(current: readonly string[], ids: readonly string[], ticked: boolean): string[] {
  const next = new Set(current);
  for (const id of ids) {
    if (ticked) next.add(id);
    else next.delete(id);
  }
  return [...next];
}
