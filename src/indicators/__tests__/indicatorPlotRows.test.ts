import { describe, expect, it } from 'vitest';
import { parseColor } from '@/engine/colorUtils';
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
import { listOf, type SeriesValues } from '@/indicators/seriesValues';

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
const ICT_BARS: OHLCBar[] = (() => {
  let seed = 20261232;
  const rand = () => {
    seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
    return seed / 4_294_967_296;
  };
  let close = 250;
  return Array.from({ length: 1200 }, (_, i) => {
    const date = new Date(Date.UTC(2024, 0, 1) + i * 86_400_000);
    const bodyGap = i % 13 === 0 ? 4 : i % 19 === 0 ? -4 : 0;
    const open = Math.max(50, close + bodyGap);
    const streak = i % 40;
    const jump =
      streak === 1 || streak === 2 || streak === 3
        ? 18
        : streak === 20 || streak === 21 || streak === 22
          ? -18
          : i % 17 === 0
            ? 20
            : i % 23 === 0
              ? -20
              : (rand() - 0.49) * 8;
    close = Math.max(50, open + jump);
    const wick = streak >= 1 && streak <= 3 ? 0.5 : streak >= 20 && streak <= 22 ? 0.5 : rand() * 3.5;
    return {
      date: date.toISOString().slice(0, 10),
      timestamp: date.getTime(),
      open,
      high: Math.max(open, close) + wick,
      low: Math.min(open, close) - wick,
      close,
      volume: 10_000 + (i % 13) * 1_000,
    };
  });
})();
const ICT_PEER_BARS: OHLCBar[] = ICT_BARS.map((bar, index) => {
  const wave = Math.sin(index / 7) * 35;
  return {
    ...bar,
    open: bar.open + wave,
    high: bar.high + wave,
    low: bar.low + wave,
    close: bar.close + wave,
  };
});
const SMT_COMPARE_MAP = new Map<string, OHLCBar[]>([['NSE:PEER', ICT_PEER_BARS]]);
const KINDS = INDICATOR_CATALOG.map((item) => item.kind);
const NEW_COLOR = '#123456';

type Built = RenderableOverlay & RenderablePane;

function build(indicator: OverlayIndicator, presented = true): Built {
  const bars = indicator.kind.startsWith('ICT_') ? ICT_BARS : BARS;
  const compareSeriesMap = indicator.kind === 'ICT_SMT_DIVERGENCE' ? SMT_COMPARE_MAP : undefined;
  const bundle = buildRenderableIndicators(bars, [indicator], { presented, compareSeriesMap });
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
  const values = (series: SeriesValues) => listOf(series).reduce((sum: number, value, index) => sum + (value ?? 0) * (index + 1), 0);
  return JSON.stringify({
    lines: result.lines.map((line) => [line.key, line.color, new Set(line.colorValues ?? []).size && [...new Set(line.colorValues)], line.lineWidth, line.lineStyle, line.plotStyle, values(line.values)]),
    histogram: result.histogram && [result.histogram.positiveColor, result.histogram.negativeColor, [...new Set(result.histogram.colorValues ?? [])], values(result.histogram.values)],
    band: result.band && result.band.visible !== false && [result.band.color, result.band.opacity, result.band.downColor, result.band.downOpacity, values(result.band.upper)],
    points: result.points && [result.points.color, result.points.radius, values(result.points.values)],
    markers: result.markers?.map((marker) => [marker.index, marker.color]),
    zones: result.zones?.map((zone) => [
      zone.id,
      zone.startIndex,
      zone.endIndex,
      parseColor(zone.fillColor).hex,
      zone.borderColor ? parseColor(zone.borderColor).hex : null,
      zone.midlineColor ? parseColor(zone.midlineColor).hex : null,
    ]),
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
      const row = rows.find((item) => item.type === 'markers' && item.colors.some((color) => color.value === marker.color));
      expect(row, `${kind} mark ${marker.color}`).toBeDefined();
      used.add(row!.id);
    }
    if (raw.zones?.length) {
      const zonesRow = rows.find((item) => item.type === 'zones');
      expect(zonesRow, `${kind} zones`).toBeDefined();
      used.add(zonesRow!.id);
      const zonePalette = new Set(zonesRow!.colors.map((color) => parseColor(color.value).hex));
      for (const zone of raw.zones) {
        expect(zonePalette.has(parseColor(zone.fillColor).hex), `${kind} zone fill ${zone.fillColor}`).toBe(true);
        if (zone.borderColor) {
          expect(zonePalette.has(parseColor(zone.borderColor).hex), `${kind} zone border ${zone.borderColor}`).toBe(true);
        }
        if (zone.midlineColor) {
          expect(zonePalette.has(parseColor(zone.midlineColor).hex), `${kind} zone midline ${zone.midlineColor}`).toBe(true);
        }
      }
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
        const raw = build(indicator, false);
        const colorHex = parseColor(color.value).hex;
        const drawnInZones = (raw.zones ?? []).some((zone) =>
          parseColor(zone.fillColor).hex === colorHex
          || (zone.borderColor !== undefined && parseColor(zone.borderColor).hex === colorHex)
          || (zone.midlineColor !== undefined && parseColor(zone.midlineColor).hex === colorHex));
        const drawn = row.type === 'zones'
          ? drawnInZones
          : row.type === 'markers'
            ? (raw.markers ?? []).some((marker) => marker.color === color.value)
            : JSON.stringify(raw).includes(JSON.stringify(color.value));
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
        expect(drawing(build(withPlot(indicator, row.id, { plotType: 'stepline' }))), `${kind} ${row.id} type`).not.toBe(shown);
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
