import { afterEach, expect, it, vi } from 'vitest';
import { buildScaleY } from '@/engine/ScaleManager';
import { drawLine } from '@/engine/Renderer';
import { evaluateSignalRules } from '@/engine/Signals';
import type { ChartIndicator, ChartSignalRule, OHLCBar, OverlayIndicator, ScaleX, ScaleY } from '@/engine/types';
import { applyOffset, getSourceRow, getSourceValues, type IndicatorSources } from '@/indicators/base';
import { createIndicatorFromKind } from '@/indicators/catalog';
import { buildRenderableIndicators } from '@/indicators/registry';
import { listOf, NumberRow, valueAt, type SeriesValues } from '@/indicators/seriesValues';

const LIST = [null, null, 3, 0, -1.5, null, 7];
const rowOf = (list: Array<number | null>) => new NumberRow(Float64Array.from(list, (value) => value ?? NaN));
const BOTH: Array<[string, SeriesValues]> = [['a list', LIST], ['a row', rowOf(LIST)]];

const bars: OHLCBar[] = Array.from({ length: 80 }, (_, index) => {
  const close = 100 + Math.sin(index / 5) * 8;
  const timestamp = Date.UTC(2026, 0, 1) + index * 86_400_000;
  return { date: new Date(timestamp).toISOString().slice(0, 10), timestamp, open: close - 1, high: close + 2, low: close - 3, close, volume: 10 };
});

const indicator = (kind: ChartIndicator['kind'], more: object = {}) =>
  ({ ...createIndicatorFromKind(kind), id: kind, ...more }) as OverlayIndicator;

afterEach(() => vi.restoreAllMocks());

it.each(BOTH)('reads %s bar by bar, with null for a gap and outside the chart', (_name, values) => {
  expect(values).toHaveLength(7);
  expect([-1, 0, 2, 3, 4, 5, 6, 7].map((index) => valueAt(values, index))).toEqual([null, null, 3, 0, -1.5, null, 7, null]);
  expect(listOf(values)).toEqual(LIST);
});

it.each([-9, -7, -3, -1, 0, 1, 3, 7, 9])('moves a row by %s bars as it moves a list', (shift) => {
  const row = rowOf(LIST);
  expect(listOf(applyOffset(row, shift))).toEqual(applyOffset(LIST, shift));
  expect(listOf(row)).toEqual(LIST);
});

it.each(BOTH)('scales and draws %s, and breaks the line at a gap', (_name, values) => {
  const scale = buildScaleY([], 0, 6, 100, 0, 0, [values]);
  expect([scale.toPixel(7), scale.toPixel(-1.5)]).toEqual([expect.closeTo(0, 6), expect.closeTo(100, 6)]);
  const steps: string[] = [];
  const ctx = {
    save() {}, restore() {}, setLineDash() {}, beginPath() {},
    stroke: () => steps.push('stroke'),
    moveTo: (x: number, y: number) => steps.push(`move ${x} ${y}`),
    lineTo: (x: number, y: number) => steps.push(`line ${x} ${y}`),
  } as unknown as CanvasRenderingContext2D;
  const plain = { toPixel: (value: number) => value };
  drawLine(ctx, values, { startIndex: 0, endIndex: 6 } as never, plain as ScaleX, plain as ScaleY, '#fff');
  expect(steps).toEqual(['move 2 3', 'line 3 0', 'line 4 -1.5', 'stroke', 'move 6 7', 'stroke']);
});

it('counts the levels of a pane in its scale as a value of every bar', () => {
  const asSeries = buildScaleY([], 0, 6, 100, 0.1, 0.1, [LIST, new Array(7).fill(30), new Array(7).fill(-20)]);
  const asLevels = buildScaleY([], 0, 6, 100, 0.1, 0.1, [LIST], undefined, false, false, false, false, [30, -20, NaN]);
  expect([0, 30, -20].map(asLevels.toPixel)).toEqual([0, 30, -20].map(asSeries.toPixel));
});

it('gives the prices of a source as plain numbers, and shares them in one calculation', () => {
  const sources: IndicatorSources = { highs: [], lows: [], closes: [], volumes: [] };
  for (const source of ['open', 'high', 'low', 'close', 'hl2', 'hlc3', 'ohlc4'] as const) {
    const row = getSourceRow(bars, sources, source);
    expect(Array.from(row)).toEqual(getSourceValues(bars, source));
    expect(getSourceRow(bars, sources, source)).toBe(row);
  }
  expect(getSourceRow(bars, { ...sources }, 'close')).not.toBe(getSourceRow(bars, sources, 'close'));
});

it('keeps the values of live indicators as rows, and leaves the shared prices alone', () => {
  const kinds = ['SMA', 'EMA', 'RSI', 'MACD', 'ATR', 'BOLL'] as const;
  const together = buildRenderableIndicators(bars, kinds.map((kind) => indicator(kind)));
  const results = [...together.overlays, ...together.panes];
  expect(results).toHaveLength(6);
  for (const result of results) {
    for (const line of result.lines) expect(line.values).toBeInstanceOf(NumberRow);
    const alone = buildRenderableIndicators(bars.slice(), [result.indicator]);
    expect([...alone.overlays, ...alone.panes][0].lines).toEqual(result.lines);
  }
});

it('finds a cross of two indicators whose values are rows', () => {
  const fast = indicator('SMA', { id: 'fast', period: 3 });
  const slow = indicator('SMA', { id: 'slow', period: 12 });
  const bundle = buildRenderableIndicators(bars, [fast, slow]);
  const [a, b] = bundle.overlays.map((overlay) => listOf(overlay.lines[0].values));
  const expected = bars.flatMap((_, i) => (i > 0 && a[i - 1] !== null && b[i - 1] !== null && a[i - 1]! <= b[i - 1]! && a[i]! > b[i]! ? [i] : []));
  const rule = {
    id: 'r', label: 'cross', enabled: true, conditionType: 'crosses_above',
    seriesA: { indicatorId: 'fast' }, seriesB: { indicatorId: 'slow' },
  } as ChartSignalRule;
  expect(expected.length).toBeGreaterThan(1);
  expect(evaluateSignalRules(bars, bundle, [rule], [fast, slow]).map((marker) => marker.barIndex)).toEqual(expected);
});
