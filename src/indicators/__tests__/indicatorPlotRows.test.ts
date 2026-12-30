import { describe, expect, it } from 'vitest';
import type { IndicatorPlotSettings, IndicatorPresentationSettings, OHLCBar, OverlayIndicator } from '@/engine/types';
import type { RenderableOverlay, RenderablePane, RenderableReferenceLine } from '@/indicators/base';
import { createIndicatorFromKind, INDICATOR_CATALOG } from '@/indicators/catalog';
import {
  canSmoothIndicator,
  indicatorLevelDefaults,
  indicatorPlotRows,
  type IndicatorPlotRow,
} from '@/indicators/indicatorPlotRows';
import { plotColorOf } from '@/indicators/indicatorPresentation';
import { buildRenderableIndicators, INDICATOR_REGISTRY } from '@/indicators/registry';

function makeBars(count: number): OHLCBar[] {
  let seed = 7;
  const random = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  let price = 1500;
  return Array.from({ length: count }, (_, index) => {
    const open = price;
    price = Math.max(50, open + Math.sin(index / 11) * 9 + (random() - 0.48) * 34);
    const date = new Date(Date.UTC(2024, 0, 1) + index * 86_400_000);
    return {
      date: date.toISOString().slice(0, 10),
      timestamp: date.getTime(),
      open,
      high: Math.max(open, price) + random() * 14,
      low: Math.min(open, price) - random() * 14,
      close: price,
      volume: 1000 + Math.floor(random() * 90_000),
    };
  });
}

const BARS = makeBars(420);
const KINDS = INDICATOR_CATALOG.map((item) => item.kind);
const NEW_COLOR = '#123456';

type Built = RenderableOverlay & RenderablePane;

function build(indicator: OverlayIndicator, presented = true): Built {
  const bundle = buildRenderableIndicators(BARS, [indicator], { presented });
  const result = bundle.overlays[0] ?? bundle.panes[0];
  expect(result, `${indicator.kind} draws something`).toBeDefined();
  return result as Built;
}

function withPlot(indicator: OverlayIndicator, id: string, settings: IndicatorPlotSettings): OverlayIndicator {
  return { ...indicator, presentation: { plots: { [id]: { visible: true, ...settings } } } } as OverlayIndicator;
}

function withPresentation(indicator: OverlayIndicator, presentation: IndicatorPresentationSettings): OverlayIndicator {
  return { ...indicator, presentation } as OverlayIndicator;
}

/** What is drawn, without the parts that a style change does not touch. */
function drawing(result: Built): string {
  const values = (series: Array<number | null>) => series.reduce((sum: number, value, index) => sum + (value ?? 0) * (index + 1), 0);
  return JSON.stringify({
    lines: result.lines.map((line) => [line.key, line.color, new Set(line.colorValues ?? []).size && [...new Set(line.colorValues)], line.lineWidth, line.lineStyle, line.plotStyle, values(line.values)]),
    histogram: result.histogram && [result.histogram.positiveColor, result.histogram.negativeColor, [...new Set(result.histogram.colorValues ?? [])], values(result.histogram.values)],
    band: result.band && result.band.visible !== false && [result.band.color, result.band.opacity, result.band.downColor, result.band.downOpacity, values(result.band.upper)],
    points: result.points && [result.points.color, result.points.radius, values(result.points.values)],
    markers: result.markers?.map((marker) => [marker.index, marker.color]),
    levels: result.referenceLines,
    levelFill: result.levelFill,
  });
}

function rowsOf(kind: string): IndicatorPlotRow[] {
  return indicatorPlotRows(kind) ?? [];
}

describe('the rows of the settings window and what is drawn', () => {
  it('has rows for every indicator of the registry', () => {
    for (const kind of Object.keys(INDICATOR_REGISTRY)) {
      expect(rowsOf(kind).length, kind).toBeGreaterThan(0);
      expect(new Set(rowsOf(kind).map((row) => row.id)).size, kind).toBe(rowsOf(kind).length);
    }
  });

  it.each(KINDS)('%s: every drawn part has its row, and every row stands for a drawn part', (kind) => {
    const raw = build(createIndicatorFromKind(kind), false);
    const rows = rowsOf(kind);
    const used = new Set<string>();
    for (const line of raw.lines) {
      const row = rows.find((item) => item.type === 'line' && (item.key.endsWith('*')
        ? line.key.startsWith(item.key.slice(0, -1)) && item.colors[0].value === line.color
        : item.key === line.key));
      expect(row, `${kind} line ${line.key}`).toBeDefined();
      used.add(row!.id);
      const palette = new Set(row!.colors.map((color) => color.value));
      expect(palette.has(line.color), `${kind} ${line.key} color`).toBe(true);
      expect([row!.lineWidth, row!.lineStyle ?? 'solid', row!.plotStyle ?? 'line'], `${kind} ${line.key} look`)
        .toEqual([line.lineWidth, line.lineStyle ?? 'solid', line.plotStyle ?? 'line']);
      for (const color of new Set(line.colorValues ?? [])) if (color) expect(palette.has(color), `${kind} ${line.key} ${color}`).toBe(true);
    }
    if (raw.histogram) {
      const row = rows.find((item) => item.type === 'histogram' && item.key === raw.histogram!.key);
      expect(row, `${kind} columns`).toBeDefined();
      used.add(row!.id);
      const palette = new Set(row!.colors.map((color) => color.value));
      const drawn = new Set((raw.histogram.colorValues ?? [raw.histogram.positiveColor, raw.histogram.negativeColor]).filter(Boolean) as string[]);
      for (const color of drawn) expect(palette.has(color), `${kind} column color ${color}`).toBe(true);
    }
    if (raw.band) used.add(rows.find((item) => item.type === 'band')!.id);
    if (raw.points) used.add(rows.find((item) => item.type === 'points')!.id);
    for (const marker of raw.markers ?? []) {
      const row = rows.find((item) => item.type === 'markers' && item.colors[0].value === marker.color);
      expect(row, `${kind} mark ${marker.color}`).toBeDefined();
      used.add(row!.id);
    }
    expect([...used].sort()).toEqual(rows.map((row) => row.id).sort());
    for (const row of rows) {
      expect(new Set(row.colors.map((color) => color.value)).size, `${kind} ${row.id} states`).toBe(row.colors.length);
    }
  });

  it.each(KINDS)('%s: every control of every row changes the drawing', (kind) => {
    const indicator = createIndicatorFromKind(kind);
    for (const row of rowsOf(kind)) {
      const shown = drawing(build(withPlot(indicator, row.id, {})));
      expect(drawing(build(withPlot(indicator, row.id, { visible: false }))), `${kind} ${row.id} hidden`).not.toBe(shown);
      for (const color of row.colors) {
        // The scanner of 9 states does not always meet all of them in the sample bars.
        const drawn = JSON.stringify(build(indicator, false)).includes(JSON.stringify(color.value));
        if (!drawn) continue;
        const settings: IndicatorPlotSettings = color.slot ? { [color.slot]: NEW_COLOR } : { colors: { [color.id]: NEW_COLOR } };
        expect(drawing(build(withPlot(indicator, row.id, settings))), `${kind} ${row.id} ${color.id}`).toContain(NEW_COLOR);
        if (color.key) {
          const own = withPlot({ ...indicator, [color.key]: NEW_COLOR } as OverlayIndicator, row.id, {});
          expect(plotColorOf(own, row, color), `${kind} ${color.key}`).toBe(NEW_COLOR);
          expect(drawing(build(own)), `${kind} ${color.key} drawn`).toContain(NEW_COLOR);
        }
      }
      if (row.type === 'line' || row.type === 'points') {
        expect(drawing(build(withPlot(indicator, row.id, { lineWidth: 3.7 }))), `${kind} ${row.id} width`).not.toBe(shown);
      }
      if (row.type === 'line') {
        const otherStyle = row.lineStyle === 'dotted' ? 'dashed' : 'dotted';
        expect(drawing(build(withPlot(indicator, row.id, { lineStyle: otherStyle }))), `${kind} ${row.id} style`).not.toBe(shown);
        expect(drawing(build(withPlot(indicator, row.id, { plotStyle: 'stepline' }))), `${kind} ${row.id} type`).not.toBe(shown);
      }
      if (row.type === 'band') {
        expect(drawing(build(withPlot(indicator, row.id, { fillOpacity: 0.55 }))), `${kind} ${row.id} opacity`).not.toBe(shown);
      }
    }
  });

  it.each(KINDS)('%s: the levels in the window are the levels on the chart', (kind) => {
    const indicator = createIndicatorFromKind(kind);
    const raw = build(indicator, false);
    const defaults = indicatorLevelDefaults(indicator);
    expect(defaults.map((level) => level.value)).toEqual((raw.referenceLines ?? []).map((line) => (typeof line === 'number' ? line : line.value)));
    for (const level of defaults) {
      const moved = build(withPresentation(indicator, { levels: [{ id: level.id, value: level.value + 1.25, color: NEW_COLOR }] }));
      expect(moved.referenceLines).toContainEqual(expect.objectContaining({ value: level.value + 1.25, color: NEW_COLOR }));
      const removed = build(withPresentation(indicator, { levels: [{ id: level.id, removed: true }] }));
      expect(removed.referenceLines).toHaveLength(defaults.length - 1);
    }
    if (indicator.placement === 'pane') {
      const added = build(withPresentation(indicator, { levels: [{ id: 'custom-1', value: 12.5, lineStyle: 'dotted' }] }));
      expect(added.referenceLines).toHaveLength(defaults.length + 1);
      expect((added.referenceLines as RenderableReferenceLine[]).at(-1)).toMatchObject({ value: 12.5, lineStyle: 'dotted' });
    }
  });

  it('draws an untouched indicator in its own colors', () => {
    for (const kind of KINDS) {
      const indicator = createIndicatorFromKind(kind);
      const own = indicator as unknown as Record<string, unknown>;
      for (const row of rowsOf(kind)) {
        for (const color of row.colors) {
          if (color.key && own[color.key]) expect(plotColorOf(indicator, row, color), `${kind} ${color.key}`).toBe(own[color.key]);
          else if (!color.fadeOf) expect(plotColorOf(indicator, row, color), `${kind} ${row.id}`).toBe(color.value);
        }
      }
    }
  });

  it('offers an average only for one line in a pane of its own', () => {
    expect(KINDS.filter((kind) => canSmoothIndicator(createIndicatorFromKind(kind)))).toContain('RSI');
    for (const kind of ['MACD', 'SMA', 'BOLL', 'AO', 'CVD'] as const) expect(canSmoothIndicator(createIndicatorFromKind(kind))).toBe(false);
  });
});
