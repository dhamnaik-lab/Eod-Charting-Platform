import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PRIMARY_DRAWING_TOOLS, ADVANCED_DRAWING_TOOLS } from '@/components/ChartToolDock';
import { pcDayNumber, timeOfBarIndex } from '../barTimes';
import { ChartEngine } from '../ChartEngine';
import { DARK_THEME, DEFAULT_CHART_VISUAL_SETTINGS, type ChartDrawing, type ChartTimeframe, type DrawingTool, type OHLCBar, type OverlayIndicator } from '../types';

// One rule puts a point on the chart: the preview under the pointer, the click and a drag all use it.
// Before, no point could sit right of the last candle, the preview jumped to the far left there, and
// with the left price scale on it was drawn beside the pointer.

/** Every drawing that was painted, with the corner of its pane and the clip it was painted in. */
const painted: Array<{ canvas: number; drawing: ChartDrawing; corner: [number, number]; clip: number[] | null }> = [];

vi.mock('../Renderer', async (original) => {
  const renderer = await original<typeof import('../Renderer')>();
  return {
    ...renderer,
    drawDrawing: (...args: Parameters<typeof renderer.drawDrawing>) => {
      const ctx = args[0] as unknown as { place: () => { canvas: number; corner: [number, number]; clip: number[] | null } };
      painted.push({ ...ctx.place(), drawing: args[1] });
      return renderer.drawDrawing(...args);
    },
  };
});

const WIDTH = 1200;
const HEIGHT = 800;

function makeCtx(canvas: number): CanvasRenderingContext2D {
  let now: { x: number; y: number; clip: number[] | null } = { x: 0, y: 0, clip: null };
  let rect: number[] | null = null;
  const saved: Array<typeof now> = [];
  const target: Record<string | symbol, unknown> = {
    measureText: (text: string) => ({ width: String(text).length * 7 }),
    createLinearGradient: () => ({ addColorStop: () => undefined }),
    save: () => { saved.push(now); },
    restore: () => { now = saved.pop() ?? now; },
    translate: (x: number, y: number) => { now = { ...now, x: now.x + x, y: now.y + y }; },
    beginPath: () => { rect = null; },
    rect: (x: number, y: number, width: number, height: number) => { rect = [now.x + x, now.y + y, width, height]; },
    clip: () => { now = { ...now, clip: rect }; },
    place: () => ({ canvas, corner: [now.x, now.y], clip: now.clip }),
  };
  return new Proxy(target, {
    get: (object, key) => (key in object ? object[key] : () => undefined),
  }) as unknown as CanvasRenderingContext2D;
}

class MockNode {
  style: Record<string, string> = {};
  width = WIDTH;
  height = HEIGHT;
  clientWidth = WIDTH;
  clientHeight = HEIGHT;
  handlers = new Map<string, Set<(e: unknown) => void>>();
  constructor(public ctx = makeCtx(-1)) {}
  getBoundingClientRect() {
    return { left: 0, top: 0, right: WIDTH, bottom: HEIGHT, width: WIDTH, height: HEIGHT, x: 0, y: 0 };
  }
  getContext() { return this.ctx; }
  append() {}
  remove() {}
  addEventListener(k: string, fn: (e: unknown) => void) {
    if (!this.handlers.has(k)) this.handlers.set(k, new Set());
    this.handlers.get(k)!.add(fn);
  }
  removeEventListener(k: string, fn: (e: unknown) => void) { this.handlers.get(k)?.delete(fn); }
  emit(k: string, ev: Record<string, unknown>) { this.handlers.get(k)?.forEach((fn) => fn(ev)); }
}

const BARS = 120;
const LAST = BARS - 1;

/** Weekdays up to Wednesday 21 January 2026. */
function dailyBars(count = BARS): OHLCBar[] {
  const bars: OHLCBar[] = [];
  for (let back = 0; bars.length < count; back += 1) {
    const at = new Date(2026, 0, 21 - back);
    if (at.getDay() % 6 === 0) continue;
    const date = `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`;
    const close = 100 + (bars.length % 7);
    bars.push({ date, timestamp: at.getTime(), open: 100, high: 130, low: 70, close, volume: 1_000 });
  }
  return bars.reverse();
}

type Point = { barIndex: number; price?: number; timestamp?: number };
function pointsOf(drawing: ChartDrawing): Point[] {
  if ('anchors' in drawing) return drawing.anchors;
  if ('startIndex' in drawing) {
    return [
      { barIndex: drawing.startIndex, price: drawing.startPrice, timestamp: drawing.startTimestamp },
      { barIndex: drawing.endIndex, price: drawing.endPrice, timestamp: drawing.endTimestamp },
    ];
  }
  if ('barIndex' in drawing) return [{ barIndex: drawing.barIndex, price: 'price' in drawing ? drawing.price : undefined, timestamp: drawing.anchorTimestamp }];
  return [{ barIndex: 0, price: 'price' in drawing ? drawing.price : undefined }];
}
const barsOf = (drawing: ChartDrawing | undefined) => pointsOf(drawing!).map((point) => point.barIndex);

const TOOLS = [...PRIMARY_DRAWING_TOOLS, ...ADVANCED_DRAWING_TOOLS].map((tool) => tool.id)
  .filter((tool) => tool !== 'cursor' && tool !== 'crosshair');

describe('where a point is put', () => {
  const globals = globalThis as Record<string, unknown>;
  const names = ['window', 'document', 'ResizeObserver', 'requestAnimationFrame', 'cancelAnimationFrame'];
  const original = new Map<string, unknown>();
  let canvases: MockNode[] = [];
  let windowNode: MockNode;
  let mounted: ChartEngine[] = [];

  beforeEach(() => {
    painted.length = 0;
    canvases = [];
    mounted = [];
    windowNode = new MockNode();
    names.forEach((name) => original.set(name, globals[name]));
    globals.window = {
      devicePixelRatio: 1,
      addEventListener: (k: string, fn: (e: unknown) => void) => windowNode.addEventListener(k, fn),
      removeEventListener: (k: string, fn: (e: unknown) => void) => windowNode.removeEventListener(k, fn),
    };
    globals.document = {
      createElement: (tag: string) => {
        const node = new MockNode(makeCtx(canvases.length));
        if (tag === 'canvas') canvases.push(node);
        return node;
      },
    };
    globals.ResizeObserver = class { observe() {} disconnect() {} };
    globals.requestAnimationFrame = () => 1;
    globals.cancelAnimationFrame = vi.fn();
  });

  afterEach(() => {
    mounted.forEach((engine) => engine.unmount());
    names.forEach((name) => { globals[name] = original.get(name); });
  });

  function mount({ left = 0, bars = dailyBars(), timeframe = 'D' as ChartTimeframe, drawings = [] as ChartDrawing[] } = {}) {
    const engine = new ChartEngine(new MockNode() as unknown as HTMLDivElement, {
      theme: DARK_THEME, visualSettings: DEFAULT_CHART_VISUAL_SETTINGS, timeframe, chartType: 'candles', leftAxisWidth: left, futureMarginMode: 'wide',
    });
    engine.mount();
    mounted.push(engine);
    const canvas = canvases[canvases.length - 1];
    engine.setSymbol({ exchange: 'NSE', symbol: 'ABC' });
    engine.loadBars(bars);
    engine.setOverlays([{ id: 'rsi', kind: 'RSI', placement: 'pane', period: 14, color: '#112233' } as OverlayIndicator]);
    engine.setViewport({ startIndex: 20, endIndex: bars.length + 12 });
    engine.setDrawings(drawings);
    engine.flushRenderFrame();
    const events: Array<{ type: string; drawing?: ChartDrawing; crosshair?: { x: number; visible: boolean } }> = [];
    engine.on((event) => events.push(event as never));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const inner = engine as any;
    /** A place on the canvas: a bar number and a part of the height of a pane. */
    const at = (bar: number, part: number, pane = 'price') => {
      const { renderState, scaleX, layout } = inner.getPointerState(300, 200, WIDTH, HEIGHT);
      const context = pane === 'price' ? renderState.pricePane : renderState.indicatorPanes[0].context;
      return { x: layout.leftAxisWidth + scaleX.toPixel(bar), y: context.top + context.legendHeight + context.plotHeight * part };
    };
    const move = (place: { x: number; y: number }) => {
      canvas.emit('mousemove', { clientX: place.x, clientY: place.y, shiftKey: false });
      painted.length = 0;
      engine.flushRenderFrame();
      return painted.filter((entry) => entry.drawing.id.startsWith('preview-'));
    };
    const click = (place: { x: number; y: number }) => {
      canvas.emit('mousedown', { button: 0, offsetX: place.x, offsetY: place.y, clientX: place.x, clientY: place.y, shiftKey: false });
    };
    const finished = () => events.filter((event) => event.type === 'drawingComplete').map((event) => event.drawing!);
    const updated = () => events.filter((event) => event.type === 'drawingUpdate').map((event) => event.drawing!);
    const paintedAs = (drawing: ChartDrawing) => {
      engine.setDrawings([drawing]);
      painted.length = 0;
      engine.flushRenderFrame();
      return painted.filter((entry) => entry.drawing.id === drawing.id);
    };
    return { engine, inner, events, at, move, click, finished, updated, paintedAs, release: () => windowNode.emit('mouseup', {}) };
  }

  /** Three candles, then the empty part right of the last one. */
  const PLACES = [[LAST - 30, 0.3], [LAST + 2, 0.6], [LAST + 6, 0.45], [LAST + 9, 0.7], [LAST + 3, 0.2], [LAST + 11, 0.5], [LAST + 8, 0.35]] as const;

  describe.each([['price', 0], ['price', 68], ['indicator', 0], ['indicator', 68]] as const)('in the %s pane, with a left scale of %d', (pane, left) => {
    it.each(TOOLS)('%s: every click lands under the pointer, and the preview is the drawing', (tool) => {
      const chart = mount({ left });
      chart.engine.setDrawingTool(tool as DrawingTool);
      const first = chart.at(...PLACES[0], pane);
      const allowed = chart.inner.isDrawingToolAllowedInPane(tool, chart.inner.getPointerState(first.x, first.y).pane.id);
      let preview: ReturnType<typeof chart.move> = [];
      for (const [bar, part] of PLACES) {
        const place = chart.at(bar, part, pane);
        preview = chart.move(place);
        chart.click(place);
        if (chart.finished().length > 0) break;
        // From the second click on there is a preview, and its newest point is under the pointer.
        if (preview.length > 0) expect(barsOf(preview[0].drawing)).toContain(bar);
      }
      if (!allowed) {
        expect(chart.finished()).toEqual([]);
        return;
      }
      const [drawing] = chart.finished();
      expect(drawing, `${tool} was not finished`).toBeDefined();
      // Each tool starts with a plain line.
      expect([undefined, 'solid']).toContain('lineStyle' in drawing ? drawing.lineStyle : undefined);
      if (tool === 'text') return;
      expect(preview).toHaveLength(1);
      expect(pointsOf(preview[0].drawing).map(({ barIndex, price }) => [barIndex, price]))
        .toEqual(pointsOf(drawing).map(({ barIndex, price }) => [barIndex, price]));
      // Saved, it is painted where the preview was, and in the same bounds.
      const saved = chart.paintedAs(drawing);
      expect(saved).toHaveLength(1);
      expect([saved[0].corner, saved[0].clip]).toEqual([preview[0].corner, preview[0].clip]);
      expect(saved[0].corner[0]).toBe(left);
      if (tool === 'hline') return;
      const clicked = PLACES.map(([bar]) => bar);
      expect(barsOf(drawing).filter((bar) => !clicked.includes(bar as never))).toEqual([]);
    });
  });

  it('gives a point after the last candle the time of the trading day it stands on', () => {
    const bars = dailyBars();
    const { engine, at, click, finished } = mount({ bars });
    engine.setBarCalendarSource(() => ({ holidays: new Set([pcDayNumber(new Date(2026, 0, 26).getTime())]) }));
    engine.setDrawingTool('trendline');
    click(at(LAST - 10, 0.5));
    // Thursday, Friday, and Tuesday: Monday 26 January is a holiday.
    click(at(LAST + 3, 0.4));
    const [drawing] = finished() as Array<Extract<ChartDrawing, { kind: 'trendline' }>>;
    expect(drawing).toMatchObject({ startIndex: LAST - 10, startTimestamp: bars[LAST - 10].timestamp, endIndex: LAST + 3 });
    expect(new Date(drawing.endTimestamp!).toDateString()).toBe('Tue Jan 27 2026');
  });

  it('gives an indicator the whole height of its pane, with its name and values over the plot', () => {
    const { inner } = mount();
    const [{ context }] = inner.getPointerState(300, 200, WIDTH, HEIGHT).renderState.indicatorPanes;
    expect([context.legendHeight, context.plotHeight]).toEqual([0, context.height]);
    expect(inner.getPointerState(300, context.top + 3, WIDTH, HEIGHT)).toMatchObject({ isInPlot: true, pane: { id: 'rsi' } });
  });

  it('takes no click on the points and the guide of a Fibonacci tool before it is selected', () => {
    const fib = { id: 'fib', kind: 'fib', color: '#fff', locked: false, startIndex: 60, startPrice: 72, endIndex: 90, endPrice: 128 } as ChartDrawing;
    const { engine, inner } = mount({ drawings: [fib] });
    const { scaleX, renderState } = inner.getPointerState(300, 200, WIDTH, HEIGHT);
    const on = (bar: number, price: number) => inner.hitTestDrawing(inner.getPointerState(scaleX.toPixel(bar), renderState.pricePane.legendHeight + renderState.pricePane.scaleY.toPixel(price), WIDTH, HEIGHT))?.mode ?? null;
    // In the middle of the guide, between two levels.
    const guide = [73.2, 72 + 0.44 * 56] as const;
    const point = [60, 72] as const;
    expect([on(...guide), on(...point)]).toEqual([null, 'move']);
    engine.setSelectedDrawingId('fib');
    expect([on(...guide), on(...point)]).toEqual(['move', 'start']);
  });

  it('keeps a saved view that ends 8 bars after the last candle, when the engine is made with the free space of the chart', () => {
    // The test in the application of 31 December 2026: a chart saved with 8 free bars was drawn 4 bars
    // further right than its status bar said. ChartCanvas made the engine without the setting, the
    // engine began with "tight" (4 free bars), and the saved view was moved before the setting came.
    const viewOf = (futureMarginMode?: 'tight' | 'normal' | 'wide') => {
      const engine = new ChartEngine(new MockNode() as unknown as HTMLDivElement, {
        theme: DARK_THEME, visualSettings: DEFAULT_CHART_VISUAL_SETTINGS, timeframe: 'D', chartType: 'candles', ...(futureMarginMode ? { futureMarginMode } : {}),
      });
      engine.mount();
      mounted.push(engine);
      engine.loadBars(dailyBars());
      engine.setViewport({ startIndex: 20, endIndex: BARS + 8 });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return { ...(engine as any).viewport };
    };
    expect(viewOf('normal')).toEqual({ startIndex: 20, endIndex: BARS + 8 });
    expect(viewOf('wide')).toEqual({ startIndex: 20, endIndex: BARS + 8 });
    // Without the setting the same view is moved 4 bars: what the chart did before.
    expect(viewOf()).toEqual({ startIndex: 16, endIndex: BARS + 4 });
    expect(readFileSync(resolve(process.cwd(), 'src/components/ChartCanvas.tsx'), 'utf8'))
      .toMatch(/new ChartEngine\(containerRef\.current, \{[^}]*\bfutureMarginMode,/);
  });

  it('has the crosshair under the pointer beside a left scale, up to the right edge', () => {
    const { at, move, events } = mount({ left: 68 });
    for (const bar of [30, 70, LAST, LAST + 10]) {
      const place = at(bar, 0.5);
      move(place);
      const { crosshair } = events.filter((event) => event.type === 'crosshairMove').pop()!;
      expect(crosshair!.visible).toBe(true);
      expect(crosshair!.x + 68).toBeCloseTo(place.x, 6);
    }
  });

  it('does not snap a point after the last candle to the prices of that candle', () => {
    const bars = dailyBars();
    const { engine, at, click, finished } = mount({ bars });
    engine.setMagnet(true, 'strong');
    engine.setDrawingTool('horizontalRay');
    click(at(LAST, 0.5));
    click(at(LAST + 4, 0.55));
    const [onCandle, after] = finished() as Array<Extract<ChartDrawing, { kind: 'horizontalRay' }>>;
    expect([bars[LAST].open, bars[LAST].high, bars[LAST].low, bars[LAST].close]).toContain(onCandle.price);
    expect([bars[LAST].open, bars[LAST].high, bars[LAST].low, bars[LAST].close]).not.toContain(after.price);
  });

  describe('a drawing that is dragged', () => {
    const line = (startIndex: number, endIndex: number, kind = 'trendline') => ({
      id: 'line', kind, color: '#fff', lineWidth: 2, locked: false, startIndex, startPrice: 100, endIndex, endPrice: 100,
    } as ChartDrawing);
    const drag = (drawing: ChartDrawing, from: number, to: number) => {
      const chart = mount({ drawings: [drawing] });
      const y = chart.inner.getPointerState(300, 200).renderState.pricePane;
      const height = (y.scaleY.toPixel(100)) / y.plotHeight;
      chart.click(chart.at(from, height));
      chart.move(chart.at(to, height));
      chart.release();
      return chart.updated().pop();
    };

    it('goes past the last candle and keeps its length', () => {
      expect(barsOf(drag(line(60, 110), 85, 115))).toEqual([90, 140]);
    });

    it('stops as one at the first bar', () => {
      expect(barsOf(drag(line(24, 60), 40, 21))).toEqual([5, 41]);
      expect(barsOf(drag(line(4, 60), 40, 21))).toEqual([0, 56]);
      expect(barsOf(drag(line(-40, 60), 40, 21))).toEqual([-59, 41]);
    });

    it('can have one end after the last candle, with the time of that place', () => {
      const moved = drag(line(60, 110), 110, LAST + 5);
      expect(barsOf(moved)).toEqual([60, LAST + 5]);
      expect(pointsOf(moved!)[1].timestamp).toBe(timeOfBarIndex(dailyBars(), LAST + 5, { timeframe: 'D' }));
    });

    it.each(['channel', 'fib', 'rect', 'measure'])('%s keeps its shape too', (kind) => {
      const extra = kind === 'channel' ? { offset: 5 } : {};
      const drawing = { ...line(60, 110, kind), endPrice: 90, ...extra } as ChartDrawing;
      const chart = mount({ drawings: [drawing] });
      chart.inner.drawingDragState = { dragId: 1, drawingId: 'line', mode: 'move', anchorIndex: 80, anchorPrice: 95, baseDrawing: drawing, shown: null };
      chart.move(chart.at(LAST + 8, 0.5));
      chart.release();
      expect(barsOf(chart.updated().pop())).toEqual([60 + 47, 110 + 47]);
    });
  });

  describe('a half-placed drawing', () => {
    it.each([
      ['another tool', (engine: ChartEngine) => engine.setDrawingTool('ray')],
      ['another symbol', (engine: ChartEngine) => engine.setSymbol({ exchange: 'NSE', symbol: 'XYZ' })],
      ['another time frame', (engine: ChartEngine) => engine.setTimeframe('W')],
      ['another chart type', (engine: ChartEngine) => engine.setChartType('renko')],
      ['other bars', (engine: ChartEngine) => engine.loadBars(dailyBars().map((bar) => ({ ...bar, timestamp: bar.timestamp + 3_600_000 })))],
      ['no bars', (engine: ChartEngine) => engine.loadBars([])],
    ])('is dropped with %s', (_what, change) => {
      for (const tool of ['trendline', 'elliottImpulse', 'channel'] as const) {
        const { engine, at, click } = mount();
        engine.setDrawingTool(tool);
        click(at(40, 0.5));
        expect(engine.isDrawingInProgress()).toBe(true);
        change(engine);
        expect(engine.isDrawingInProgress()).toBe(false);
      }
    });

    it('does not lend its points to the next tool', () => {
      const { engine, at, click, finished } = mount();
      engine.setDrawingTool('elliottImpulse');
      [30, 40, 50, 60].forEach((bar) => click(at(bar, 0.5)));
      engine.setDrawingTool('triangle');
      click(at(70, 0.5));
      expect(finished()).toEqual([]);
    });

    it('stays when the same things are set again, as after each redraw of the page', () => {
      const { engine, at, click, finished } = mount();
      const bars = dailyBars();
      engine.setDrawingTool('trendline');
      click(at(40, 0.5));
      engine.setDrawingTool('trendline');
      engine.setSymbol({ exchange: 'NSE', symbol: 'ABC' });
      engine.setTimeframe('D');
      engine.setChartType('candles');
      // A price of a running feed, and then the next bar.
      engine.loadBars([...bars.slice(0, -1), { ...bars[LAST], close: 104 }]);
      engine.loadBars([...bars, { ...bars[LAST], timestamp: bars[LAST].timestamp + 86_400_000 }]);
      engine.setViewport({ startIndex: 20, endIndex: BARS + 12 });
      click(at(60, 0.4));
      expect(barsOf(finished()[0])).toEqual([40, 60]);
    });

    it.each(['trendline', 'channel', 'elliottCorrection'] as const)('%s: stays on its bars while older bars are loaded in front', (tool) => {
      const all = dailyBars(BARS + 200);
      const { engine, at, click, finished } = mount({ bars: all.slice(200) });
      engine.setDrawingTool(tool);
      click(at(20, 0.5));
      if (tool !== 'trendline') click(at(30, 0.4));
      engine.loadBars(all);
      engine.setViewport({ startIndex: 210, endIndex: all.length + 12 });
      [260, 270, 280].forEach((bar) => finished().length === 0 && click(at(bar, 0.6)));
      const expected = { trendline: [220, 260], channel: [220, 230], elliottCorrection: [220, 230, 260, 270] };
      expect(barsOf(finished()[0])).toEqual(expected[tool]);
    });

    it('a drag goes on with its drawing while older bars are loaded in front', () => {
      const all = dailyBars(BARS + 200);
      const drawing = { id: 'line', kind: 'vline', color: '#fff', lineWidth: 2, locked: false, barIndex: 50 } as ChartDrawing;
      const { engine, inner, at, move, release, updated } = mount({ bars: all.slice(200) });
      const base = { ...drawing, id: 'two', kind: 'trendline', startIndex: 50, startPrice: 100, endIndex: 70, endPrice: 100 } as unknown as ChartDrawing;
      inner.drawingDragState = { dragId: 1, drawingId: 'two', mode: 'move', anchorIndex: 60, anchorPrice: 100, started: true, baseDrawing: base, shown: null };
      move(at(63, 0.5));
      expect(barsOf(inner.liftedDrawing())).toEqual([53, 73]);
      engine.loadBars(all);
      expect(barsOf(inner.liftedDrawing())).toEqual([253, 273]);
      engine.setViewport({ startIndex: 210, endIndex: all.length + 12 });
      move(at(265, 0.5));
      release();
      expect(barsOf(updated().pop())).toEqual([255, 275]);
    });
  });
});
