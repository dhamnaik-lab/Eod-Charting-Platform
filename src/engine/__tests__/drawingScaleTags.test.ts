import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DRAWING_TOOL_META_BY_ID } from '@/components/ChartToolDock';
import { createDefaultFibonacciSettings } from '../DrawingFibonacciDefaults';
import { hasOwnScaleTag, placeTimeTags, scaleMarksOf, scaleTagColor, showsScaleTags } from '../drawingScaleTags';
import { drawDrawing } from '../Renderer';
import type { ChartDrawing } from '../types';
import { HEIGHT, WIDTH, drawingOf, flatBars, installPage } from './engineHarness';

const KINDS = [...DRAWING_TOOL_META_BY_ID.keys()].filter((kind) => kind !== 'cursor' && kind !== 'crosshair');
const BARS = flatBars(120);

describe('the tags of a drawing on the scales', () => {
  it('show a place that is on a scale, for every kind', () => {
    for (const kind of KINDS) {
      const { prices, bars } = scaleMarksOf(drawingOf(kind), true);
      expect(prices.length + bars.length, kind).toBeGreaterThan(0);
      expect([...prices, ...bars].every(Number.isFinite), kind).toBe(true);
      expect(new Set(prices).size, kind).toBe(prices.length);
    }
    // The height of the points of these means nothing.
    for (const kind of ['vline', 'dateRange', 'fibTimeZone', 'fibTimeExtension', 'regressionTrend']) {
      expect(scaleMarksOf(drawingOf(kind), true).prices, kind).toEqual([]);
    }
    expect(scaleMarksOf(drawingOf('horizontalRay'), false).bars).toEqual([]);
    expect(scaleMarksOf(drawingOf('horizontalRay'), true).bars).toEqual([60]);
  });

  it('are always there for a level and a marked time, until they are switched off', () => {
    expect(KINDS.filter(hasOwnScaleTag).sort()).toEqual(['crossLine', 'hline', 'horizontalRay', 'vline']);
    const level = drawingOf('hline');
    expect(showsScaleTags(level, false)).toBe(true);
    expect(showsScaleTags({ ...level, scaleTag: false } as ChartDrawing, false)).toBe(false);
    expect(showsScaleTags({ ...level, scaleTag: false } as ChartDrawing, true)).toBe(true);
    expect(showsScaleTags(drawingOf('trendline'), false)).toBe(false);
    expect(showsScaleTags(drawingOf('trendline'), true)).toBe(true);
  });

  it('have the color of the line they belong to', () => {
    expect(scaleTagColor(drawingOf('hline'), 'price')).toBe('#20d18b');
    const lines = { horizontal: { color: '#ff0000' }, vertical: { visible: false } };
    const cross = { ...drawingOf('crossLine'), presentation: { lines } } as ChartDrawing;
    expect(scaleTagColor(cross, 'price')).toBe('#ff0000');
    expect(scaleTagColor(cross, 'time')).toBeNull();
  });

  it('stand beside each other on the time scale, inside the chart', () => {
    const tag = (x: number) => ({ x, text: 'x', color: '#fff' });
    const lefts = (xs: number[], width = 400) => placeTimeTags(xs.map(tag), width, () => 60).map(({ left }) => left);
    expect(lefts([200])).toEqual([170]);
    expect(lefts([10, 390])).toEqual([0, 340]);
    expect(lefts([200, 210])).toEqual([170, 232]);
    expect(lefts([395, 390, 385])).toEqual([216, 278, 340]);
    expect(lefts([-1, 401])).toEqual([]);
  });
});

describe('the tags in the chart', () => {
  let page: ReturnType<typeof installPage>;
  beforeEach(() => { page = installPage(); });
  afterEach(() => page.uninstall());

  const tagsOf = (drawings: ChartDrawing[], selected: string | null = null) => {
    const { engine, inner } = page.mount(BARS, drawings);
    engine.setSelectedDrawingId(selected);
    const state = inner.getRenderState(WIDTH, HEIGHT);
    return {
      prices: inner.layoutPriceTags(state, state.layout.axisWidth).filter((tag: { role?: string }) => tag.role === 'drawing').map((tag: { text: string }) => tag.text),
      times: inner.buildDrawingTimeTags(drawings, state).map((tag: { text: string }) => tag.text),
    };
  };

  it('show the price of a level and the date of a vertical line', () => {
    const { prices, times } = tagsOf([drawingOf('hline'), { ...drawingOf('vline'), id: 'v' } as ChartDrawing]);
    expect(prices).toEqual(['90.00']);
    expect(times).toHaveLength(1);
    expect(times[0]).toMatch(/2025/);
  });

  it('show both ends of a line only while it is selected', () => {
    const line = drawingOf('trendline');
    expect(tagsOf([line])).toEqual({ prices: [], times: [] });
    const { prices, times } = tagsOf([line], 'd');
    expect(prices.sort()).toEqual(['112.00', '88.00']);
    expect(times).toHaveLength(2);
  });

  it('show none for a hidden drawing, and none for a mark of the scanner', () => {
    expect(tagsOf([{ ...drawingOf('hline'), visibility: { visible: false } } as ChartDrawing], 'd').prices).toEqual([]);
    expect(tagsOf([{ ...drawingOf('hline'), id: 'scanner-overlay:1:x' } as ChartDrawing]).prices).toEqual([]);
  });

  it('show in the pane of an indicator, not beside the prices', () => {
    const { prices } = tagsOf([{ ...drawingOf('hline'), paneId: 'rsi' } as ChartDrawing]);
    expect(prices).toEqual([]);
  });
});

describe('the clone of a drawing', () => {
  let page: ReturnType<typeof installPage>;
  beforeEach(() => { page = installPage(); });
  afterEach(() => page.uninstall());

  it.each([['linear', false], ['log', true]])('is the same drawing, moved as far for every kind, on a %s scale', (_name, isLog) => {
    const { engine, inner } = page.mount(BARS);
    engine.setLogScale(isLog);
    const { scaleX, pricePane } = inner.getRenderState(WIDTH, HEIGHT);
    for (const kind of KINDS) {
      const drawing = { ...drawingOf(kind), locked: true } as ChartDrawing;
      const copy = engine.shiftedCopy(drawing)!;
      expect(copy.id, kind).not.toBe(drawing.id);
      expect(copy).toMatchObject({ kind, color: drawing.color, locked: false });
      const from = scaleMarksOf(drawing, true);
      const to = scaleMarksOf(copy, true);
      expect(to.prices.length, kind).toBe(from.prices.length);
      from.prices.forEach((price, index) => {
        expect(pricePane.scaleY.toPixel(to.prices[index]) - pricePane.scaleY.toPixel(price), kind).toBeCloseTo(18, 0);
      });
      from.bars.forEach((bar, index) => {
        expect(scaleX.toPixel(to.bars[index]) - scaleX.toPixel(bar), kind).toBeGreaterThanOrEqual(9);
        expect(scaleX.toPixel(to.bars[index]) - scaleX.toPixel(bar), kind).toBeLessThanOrEqual(30);
      });
      expect(drawing.id).toBe('d');
    }
  });

  it('is moved by a held key or a magnet no further', () => {
    const { engine, inner } = page.mount(BARS);
    engine.setMagnet(true, 'strong');
    inner.keys = { shift: true, magnet: true };
    const plain = scaleMarksOf(engine.shiftedCopy(drawingOf('trendline'))!, true);
    expect(inner.keys).toEqual({ shift: true, magnet: true });
    expect(inner.magnetEnabled).toBe(true);
    const other = page.mount(BARS).engine;
    expect(scaleMarksOf(other.shiftedCopy(drawingOf('trendline'))!, true)).toEqual(plain);
  });
});

describe('the grid of a Fib Fan', () => {
  it('has the color of a level that was given one', () => {
    const colors: string[] = [];
    const strokes = new Proxy({} as Record<string | symbol, unknown>, {
      get: (target, key) => (key === 'measureText' ? () => ({ width: 10 }) : key in target ? target[key] : () => undefined),
      set: (target, key, value) => { if (key === 'strokeStyle') colors.push(String(value)); target[key] = value; return true; },
    }) as unknown as CanvasRenderingContext2D;
    const settings = createDefaultFibonacciSettings('fibFan') as { priceLevels: Array<{ id: string }> };
    const scale = { toPixel: (value: number) => value * 4, toIndex: (value: number) => value / 4, toPrice: (value: number) => value / 4, barWidth: 4 };
    const countOf = (lines: Record<string, { color: string }>) => {
      colors.length = 0;
      const fan = { ...drawingOf('fibFan'), presentation: { lines } } as ChartDrawing;
      drawDrawing(strokes, fan, { startIndex: 0, endIndex: 100 }, scale as never, scale as never, 400, 400, false, BARS);
      return colors.filter((color) => /ff0000|255, ?0, ?0/.test(color)).length;
    };
    expect(countOf({})).toBe(0);
    // Its ray, and its line in the grid.
    expect(countOf({ [`price:${settings.priceLevels[1].id}`]: { color: '#ff0000' } })).toBe(2);
    // The color of the grid stays with the others.
    expect(countOf({ grid: { color: '#ff0000' } })).toBeGreaterThan(8);
  });
});
