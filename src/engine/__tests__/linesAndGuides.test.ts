import { describe, expect, it } from 'vitest';
import { ADVANCED_DRAWING_TOOLS, PRIMARY_DRAWING_TOOLS } from '@/components/ChartToolDock';
import { LINE_STYLE_OPTIONS } from '@/components/common/CompactSettings';
import { INDICATOR_PLOT_ROWS } from '@/indicators/indicatorPlotRows';
import { createDefaultFibonacciSettings } from '../DrawingFibonacciDefaults';
import { isFibonacciToolKind } from '../DrawingFibonacciContracts';
import { getRequiredMultiAnchorCount, isMultiAnchorDrawingTool } from '../DrawingMultiAnchorGeometry';
import { getDrawingStyleSchemas } from '../DrawingStyleSchema';
import { drawDrawing } from '../Renderer';
import type { ChartDrawing, ScaleX, ScaleY } from '../types';

const scaleX: ScaleX = { barWidth: 10, barGap: 0, bodyWidth: 8, toPixel: (index) => index * 10, toIndex: (pixel) => pixel / 10 };
const scaleY: ScaleY = { min: 0, max: 100, toPixel: (price: number) => 400 - price * 4, toPrice: (pixel: number) => (400 - pixel) / 4 } as unknown as ScaleY;

type Painted = { strokes: Array<{ points: Array<[number, number]>; dash: number[] }>; dots: Array<[number, number]>; texts: Array<{ font: string; shadow: number; color: string }> };

/** What is painted: every line with its points and dashes, every dot, and every text with its font. */
function paint(drawing: ChartDrawing, selected: boolean): Painted {
  const painted: Painted = { strokes: [], dots: [], texts: [] };
  let state = { dash: [] as number[], font: '', shadowBlur: 0, shadowColor: 'transparent' };
  const saved: Array<typeof state> = [];
  let points: Array<[number, number]> = [];
  const target: Record<string | symbol, unknown> = {
    canvas: { width: 1000, height: 400 },
    globalAlpha: 1,
    measureText: (text: string) => ({ width: String(text).length * 6 }),
    save: () => { saved.push({ ...state }); },
    restore: () => { state = saved.pop() ?? state; },
    setLineDash: (dash: number[]) => { state.dash = [...dash]; },
    beginPath: () => { points = []; },
    moveTo: (x: number, y: number) => { points.push([x, y]); },
    lineTo: (x: number, y: number) => { points.push([x, y]); },
    arc: (x: number, y: number, radius: number) => { if (radius <= 4) painted.dots.push([x, y]); },
    stroke: () => { painted.strokes.push({ points, dash: state.dash }); },
    fillText: () => { painted.texts.push({ font: state.font, shadow: state.shadowColor === 'transparent' ? 0 : state.shadowBlur, color: '' }); },
  };
  const ctx = new Proxy(target, {
    get: (object, key) => (key in object ? object[key] : key in state ? state[key as keyof typeof state] : () => undefined),
    set: (object, key, value) => {
      if (key === 'font' || key === 'shadowBlur' || key === 'shadowColor') Object.assign(state, { [key]: value });
      else object[key] = value;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
  drawDrawing(ctx, drawing, { startIndex: 0, endIndex: 100 }, scaleX, scaleY, 1000, 400, selected);
  return painted;
}

const ANCHORS = [{ barIndex: 10, price: 30 }, { barIndex: 25, price: 62 }, { barIndex: 40, price: 47 }];
function fibonacci(kind: ChartDrawing['kind'], id = 'd'): ChartDrawing {
  const common = { id, kind, color: '#20d18b', lineWidth: 1.4, lineStyle: 'solid', locked: false, ...(isFibonacciToolKind(kind) ? { toolSettings: { fibonacci: createDefaultFibonacciSettings(kind) } } : {}) };
  return (isMultiAnchorDrawingTool(kind as never)
    ? { ...common, anchors: ANCHORS.slice(0, getRequiredMultiAnchorCount(kind as never)) }
    : { ...common, startIndex: 10, startPrice: 30, endIndex: 25, endPrice: 62 }) as unknown as ChartDrawing;
}
const FIRST: [number, number] = [100, 280];
const SECOND: [number, number] = [250, 152];
const joins = (painted: Painted) => painted.strokes.some(({ points }) => String(points.slice(0, 2)) === String([FIRST, SECOND]));

describe('the line from anchor to anchor of a Fibonacci or Gann tool', () => {
  it.each(['fib', 'fibExtension', 'trendFibExtension', 'fibTimeExtension', 'fibTimeZone', 'fibCircles', 'fibArcs', 'gann'] as const)('%s shows it while it is placed and when it is selected, not otherwise', (kind) => {
    expect(joins(paint(fibonacci(kind), false))).toBe(false);
    expect(joins(paint(fibonacci(kind), true))).toBe(true);
    expect(joins(paint(fibonacci(kind, `preview-${kind}`), false))).toBe(true);
  });

  it.each(['fib', 'fibExtension', 'trendFibExtension', 'fibChannel', 'fibTimeExtension', 'fibTimeZone', 'fibCircles', 'fibSpiral', 'fibArcs', 'fibFan', 'fibWedge', 'gann'] as const)('%s has no dots on its anchors before it is selected', (kind) => {
    expect(paint(fibonacci(kind), false).dots).toEqual([]);
    expect(paint(fibonacci(kind), true).dots.length).toBeGreaterThan(0);
  });
});

it('a Fibonacci tool with all levels off keeps its line and dots, so that it can be found again', () => {
  const settings = createDefaultFibonacciSettings('fib') as unknown as { levels: object[] };
  const fib = { ...fibonacci('fib'), toolSettings: { fibonacci: { ...settings, levels: settings.levels.map((level) => ({ ...level, enabled: false, visible: false })) } } } as unknown as ChartDrawing;
  expect(joins(paint(fib, false))).toBe(true);
  expect(paint(fib, false).dots.length).toBe(2);
});

describe('the labels of the levels', () => {
  it.each([false, true])('are thin and have no shadow (selected: %s)', (selected) => {
    const { texts } = paint(fibonacci('fib'), selected);
    expect(texts.length).toBeGreaterThan(3);
    expect(new Set(texts.map(({ font, shadow }) => `${font.split(' ')[0]} ${shadow}`))).toEqual(new Set(['400 0']));
  });
});

describe('line types', () => {
  it('are led by a plain line, and each one is drawn differently', () => {
    expect(LINE_STYLE_OPTIONS[0]).toEqual({ value: 'solid', label: 'Line' });
    const dashes = LINE_STYLE_OPTIONS.map(({ value }) => String(paint({ id: 'h', kind: 'hline', price: 50, color: '#fff', lineStyle: value } as ChartDrawing, false).strokes[0].dash));
    expect(dashes[0]).toBe('');
    expect(new Set(dashes).size).toBe(LINE_STYLE_OPTIONS.length);
  });

  it('start as a plain line for every drawing tool and every plot of an indicator', () => {
    expect(PRIMARY_DRAWING_TOOLS.length + ADVANCED_DRAWING_TOOLS.length).toBeGreaterThan(50);
    expect(getDrawingStyleSchemas().flatMap(({ kind, lines }) => lines.filter((line) => line.defaultLineStyle && line.defaultLineStyle !== 'solid').map((line) => `${kind} ${line.id}`))).toEqual([]);
    expect(Object.entries(INDICATOR_PLOT_ROWS).flatMap(([kind, rows]) => rows!.filter((row) => row.lineStyle && row.lineStyle !== 'solid').map((row) => `${kind} ${row.id}`))).toEqual([]);
  });
});
