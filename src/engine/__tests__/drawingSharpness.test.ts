import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DRAWING_TOOL_META_BY_ID } from '@/components/ChartToolDock';
import { calculateRegressionChannel } from '../DrawingAdvancedGeometry';
import { getDrawingStyleSchemaForDrawing, leastLineOpacity } from '../DrawingStyleSchema';
import { drawDrawing, sharpSegment } from '../Renderer';
import { buildScaleX, buildScaleY } from '../ScaleManager';
import type { ChartDrawing } from '../types';
import { drawingOf, flatBars, installPage, recordingContext, type Painting } from './engineHarness';

const KINDS = [...DRAWING_TOOL_META_BY_ID.keys()].filter((kind) => kind !== 'cursor' && kind !== 'crosshair');
const BARS = flatBars(120);
const [WIDTH, HEIGHT] = [900, 420];
const viewport = { startIndex: 0, endIndex: 120 };
const x = buildScaleX(viewport, WIDTH);
const y = buildScaleY(BARS, 0, 119, HEIGHT, 0, 0, [], { min: 70, max: 130 });

/** A canvas on a screen with this scale, moved to a pane that begins at `top`. It keeps what is stroked, in pixels of the screen. */
function screenContext(dpr: number, top: number) {
  const strokes: Array<{ width: number; from: [number, number]; to: [number, number] }> = [];
  let path: Array<[number, number][]> = [];
  const toScreen = (left: number, down: number): [number, number] => [left * dpr, (down + top) * dpr];
  const target: Record<string | symbol, unknown> = {
    lineWidth: 1,
    getTransform: () => ({ a: dpr, b: 0, c: 0, d: dpr, e: 0, f: top * dpr }),
    measureText: () => ({ width: 40 }),
    beginPath: () => { path = []; },
    moveTo: (left: number, down: number) => { path.push([toScreen(left, down)]); },
    lineTo: (left: number, down: number) => { path[path.length - 1].push(toScreen(left, down)); },
    rect: (left: number, down: number, width: number, height: number) => {
      path.push([toScreen(left, down), toScreen(left + width, down), toScreen(left + width, down + height), toScreen(left, down + height), toScreen(left, down)]);
    },
    stroke: () => path.forEach((points) => points.slice(1).forEach((to, index) => strokes.push({ width: (target.lineWidth as number) * dpr, from: points[index], to }))),
  };
  const ctx = new Proxy(target, {
    get: (object, key) => (key in object ? object[key] : () => undefined),
    set: (object, key, value) => { object[key] = value; return true; },
  }) as unknown as CanvasRenderingContext2D;
  return { ctx, strokes };
}

const isWhole = (value: number) => Math.abs(value - Math.round(value)) < 1e-6;

describe('level and upright lines', () => {
  it.each([1, 1.25, 1.5, 1.75, 2, 3])('cover whole pixels of a screen with scale %s, close to their place', (dpr) => {
    for (const lineWidth of [1, 1.4, 2, 3]) {
      for (const top of [0, 0.4, 211.3]) {
        for (const kind of ['hline', 'vline', 'horizontalRay', 'crossLine', 'rect', 'priceRange', 'dateRange', 'gannBox', 'fibTimeZone', 'forecast', 'longPosition', 'trendline', 'extendedLine', 'ray', 'arrow']) {
          const { ctx, strokes } = screenContext(dpr, top);
          const level = ['trendline', 'extendedLine', 'ray', 'arrow'].includes(kind) ? { startPrice: 100.3, endPrice: 100.3 } : {};
          drawDrawing(ctx, { ...drawingOf(kind), ...level, lineWidth, showLabel: false } as ChartDrawing, viewport, x, y, WIDTH, HEIGHT, false, BARS);
          const straight = strokes.filter(({ from, to }) => (from[0] === to[0]) !== (from[1] === to[1]));
          expect(straight.length, kind).toBeGreaterThan(0);
          for (const { width, from, to } of straight) {
            const across = from[0] === to[0] ? from[0] : from[1];
            expect([isWhole(width), isWhole(across - width / 2)], `${kind} ${lineWidth} ${JSON.stringify([width, from, to])}`).toEqual([true, true]);
            expect(width).toBeGreaterThanOrEqual(1);
          }
        }
      }
    }
    const { ctx } = screenContext(dpr, 0);
    for (let place = 10; place < 12; place += 0.07) {
      const { start, end } = sharpSegment(ctx, { start: { x: 0, y: place }, end: { x: 50, y: place } });
      expect(Math.abs(start.y - place) * dpr).toBeLessThanOrEqual(0.5 + 1e-9);
      expect([start.x, end.x, end.y]).toEqual([0, 50, start.y]);
    }
  });

  it('leaves a sloped line, a single point and a turned canvas as they are', () => {
    const { ctx } = screenContext(1.25, 0);
    ctx.lineWidth = 1.4;
    for (const segment of [{ start: { x: 0, y: 10.3 }, end: { x: 50, y: 11 } }, { start: { x: 5, y: 10.3 }, end: { x: 5, y: 10.3 } }]) {
      expect(sharpSegment(ctx, segment)).toBe(segment);
    }
    const turned = { lineWidth: 1.4, getTransform: () => ({ a: 0.7, b: 0.7, c: -0.7, d: 0.7, e: 0, f: 0 }) } as unknown as CanvasRenderingContext2D;
    const level = { start: { x: 0, y: 10.3 }, end: { x: 50, y: 10.3 } };
    expect(sharpSegment(turned, level)).toBe(level);
    expect([ctx.lineWidth, turned.lineWidth]).toEqual([1.4, 1.4]);
  });
});

describe('the points of a drawing', () => {
  /** Dots are the only round areas of these sizes. */
  const dotsOf = (drawing: ChartDrawing, selected: boolean) => {
    const painting: Painting = { lines: [], areas: [] };
    drawDrawing(recordingContext(painting), { ...drawing, showLabel: false } as ChartDrawing, viewport, x, y, WIDTH, HEIGHT, selected, BARS);
    return painting.areas.filter((path) => {
      const [left, right] = [Math.min(...path.map((point) => point.x)), Math.max(...path.map((point) => point.x))];
      const [top, bottom] = [Math.min(...path.map((point) => point.y)), Math.max(...path.map((point) => point.y))];
      return path.length > 50 && Math.abs(right - left - (bottom - top)) < 0.1 && right - left <= 8.1;
    }).length;
  };
  const withPoints = KINDS.filter((kind) => kind !== 'hline' && kind !== 'vline' && !kind.endsWith('Pattern'));

  it.each(withPoints)('%s: show while it is selected, and not when it is at rest', (kind) => {
    expect(dotsOf(drawingOf(kind), false)).toBe(0);
    expect(dotsOf(drawingOf(kind), true)).toBeGreaterThan(0);
    expect(dotsOf({ ...drawingOf(kind), id: `preview-${kind}` } as ChartDrawing, false)).toBeGreaterThan(0);
  });

  // A tool that is only a line is never put out in full.
  it.each(withPoints.filter((kind) => leastLineOpacity(kind as ChartDrawing['kind']) === 0 && kind !== 'text'))('%s: show when all else of it is off, so that it can be found again', (kind) => {
    const drawing = drawingOf(kind);
    const { lines, fills } = getDrawingStyleSchemaForDrawing(drawing);
    const hide = (slots: ReadonlyArray<{ id: string }>) => Object.fromEntries(slots.map(({ id }) => [id, { visible: false }]));
    const settings = drawing.toolSettings?.fibonacci;
    if (settings) [...('levels' in settings ? settings.levels : []), ...('priceLevels' in settings ? [...settings.priceLevels, ...settings.timeLevels] : [])].forEach((level) => { level.enabled = false; });
    const hidden = { ...drawing, presentation: { lines: hide(lines), fills: hide(fills) } } as ChartDrawing;
    expect(dotsOf(hidden, false)).toBeGreaterThan(0);
    // One part that is left shows where it is.
    if (fills.length > 0 && lines.length > 0 && !settings) {
      expect(dotsOf({ ...hidden, presentation: { lines: hide(lines), fills: { [fills[0].id]: { visible: true, opacity: 0.3 } } } } as ChartDrawing, false)).toBe(0);
    }
  });
});

describe('the tint of a selected rectangle', () => {
  it.each(['#20d18b', 'rgb(32, 209, 139)', 'hsl(156 73% 47%)'])('is as clear with the color %s', (color) => {
    const fills: Array<[unknown, unknown]> = [];
    const ctx = new Proxy({ globalAlpha: 1 } as Record<string | symbol, unknown>, {
      get: (target, key) => (key === 'fillRect' ? () => fills.push([target.fillStyle, target.globalAlpha]) : key === 'measureText' ? () => ({ width: 10 }) : key in target ? target[key] : () => undefined),
      set: (target, key, value) => { target[key] = value; return true; },
    }) as unknown as CanvasRenderingContext2D;
    drawDrawing(ctx, { ...drawingOf('rect'), color } as ChartDrawing, viewport, x, y, WIDTH, HEIGHT, true, BARS);
    expect(fills).toContainEqual([color, 0.13]);
  });
});

describe('the regression of a Regression Trend', () => {
  it('is worked out once for the same bars, and again for others', () => {
    let reads = 0;
    const counted = (bars: typeof BARS) => new Proxy(bars, { get: (target, key, self) => { if (key === '50') reads += 1; return Reflect.get(target, key, self); } });
    const bars = counted(BARS);
    const first = calculateRegressionChannel(bars, 40, 80, 2);
    const after = reads;
    expect(after).toBeGreaterThan(0);
    expect(calculateRegressionChannel(bars, 40, 80, 2)).toBe(first);
    expect(reads).toBe(after);
    expect(calculateRegressionChannel(bars, 40, 81, 2)).not.toBe(first);
    const changed = BARS.map((bar, index) => (index === 60 ? { ...bar, close: 125 } : bar));
    expect(calculateRegressionChannel(changed, 40, 80, 2)!.intercept).not.toBe(first!.intercept);
  });
});

describe('a screen with another scale', () => {
  let page: ReturnType<typeof installPage>;
  beforeEach(() => { page = installPage(); });
  afterEach(() => page.uninstall());

  it('gives the chart its pixels at once, and is not listened to after the chart is closed', () => {
    const listeners = new Map<string, Set<() => void>>();
    const win = window as unknown as { devicePixelRatio: number; matchMedia: unknown };
    win.matchMedia = (query: string) => ({
      addEventListener: (_name: string, handler: () => void) => listeners.set(query, (listeners.get(query) ?? new Set()).add(handler)),
      removeEventListener: (_name: string, handler: () => void) => listeners.get(query)?.delete(handler),
    });
    const { engine, inner } = page.mount(BARS);
    const width = inner.baseCanvas.width;
    const count = () => [...listeners.values()].reduce((sum, set) => sum + set.size, 0);
    expect(count()).toBe(1);
    win.devicePixelRatio = 1.5;
    [...listeners.get('(resolution: 1dppx)')!].forEach((handler) => handler());
    expect(inner.baseCanvas.width).toBe(width * 1.5);
    expect([count(), listeners.get('(resolution: 1.5dppx)')?.size]).toEqual([1, 1]);
    engine.unmount();
    expect(count()).toBe(0);
  });
});
