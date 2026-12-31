import { vi } from 'vitest';
import { ChartEngine } from '../ChartEngine';
import { isFibonacciToolKind } from '../DrawingFibonacciContracts';
import { createDefaultFibonacciSettings } from '../DrawingFibonacciDefaults';
import { getRequiredMultiAnchorCount } from '../DrawingMultiAnchorGeometry';
import { DARK_THEME, DEFAULT_CHART_VISUAL_SETTINGS, type ChartDrawing, type OHLCBar, type OverlayIndicator } from '../types';

// A chart engine on a page without a browser: the mouse and the keys are sent by the test, and what
// is painted can be read back as lines and areas.

export const WIDTH = 1200;
export const HEIGHT = 800;

export interface Point { x: number; y: number }
/** What was painted on a canvas: every line, and every area that is not fully clear. */
export interface Painting { lines: Point[][]; areas: Point[][] }

const CORNERS = [[0, 0], [1, 0], [1, 1], [0, 1]] as const;

/** A canvas that keeps the shapes painted on it. Texts and pictures are left out. */
export function recordingContext(painting: Painting = { lines: [], areas: [] }): CanvasRenderingContext2D {
  type State = { a: number; b: number; c: number; d: number; e: number; f: number; alpha: number; fill: unknown; stroke: unknown };
  let state: State = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0, alpha: 1, fill: '#000', stroke: '#000' };
  const saved: State[] = [];
  let paths: Point[][] = [];
  const place = (x: number, y: number): Point => ({ x: state.a * x + state.c * y + state.e, y: state.b * x + state.d * y + state.f });
  const seen = (color: unknown) => state.alpha > 0 && !(typeof color === 'string' && (color === 'transparent' || /,\s*0(\.0+)?\)$/.test(color)));
  const line = (x: number, y: number) => {
    if (paths.length === 0) paths.push([]);
    paths[paths.length - 1].push(place(x, y));
  };
  const box = (x: number, y: number, width: number, height: number) => {
    const corners = CORNERS.map(([right, down]) => place(x + right * width, y + down * height));
    return [...corners, corners[0]];
  };
  const curve = (at: (part: number) => Point) => { for (let step = 0; step <= 60; step += 1) { const point = at(step / 60); line(point.x, point.y); } };
  const last = () => paths[paths.length - 1]?.at(-1) ?? { x: 0, y: 0 };
  const target: Record<string | symbol, unknown> = {
    measureText: (text: string) => ({ width: String(text).length * 6 }),
    createLinearGradient: () => ({ addColorStop: () => undefined }),
    save: () => { saved.push({ ...state }); },
    restore: () => { state = saved.pop() ?? state; },
    translate: (x: number, y: number) => { const at = place(x, y); state = { ...state, e: at.x, f: at.y }; },
    rotate: (angle: number) => {
      const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
      state = { ...state, a: state.a * cos + state.c * sin, b: state.b * cos + state.d * sin, c: state.c * cos - state.a * sin, d: state.d * cos - state.b * sin };
    },
    beginPath: () => { paths = []; },
    closePath: () => { const path = paths[paths.length - 1]; if (path?.length) { path.push(path[0]); paths.push([path[0]]); } },
    moveTo: (x: number, y: number) => { paths.push([place(x, y)]); },
    lineTo: line,
    arc: (x: number, y: number, radius: number, from: number, to: number, back = false) => {
      const turn = back ? (to > from ? to - 2 * Math.PI : to) : (to < from ? to + 2 * Math.PI : to);
      curve((part) => ({ x: x + radius * Math.cos(from + (turn - from) * part), y: y + radius * Math.sin(from + (turn - from) * part) }));
    },
    ellipse: (x: number, y: number, radiusX: number, radiusY: number, _turn: number, from: number, to: number) => {
      curve((part) => ({ x: x + radiusX * Math.cos(from + (to - from) * part), y: y + radiusY * Math.sin(from + (to - from) * part) }));
    },
    quadraticCurveTo: (cx: number, cy: number, x: number, y: number) => {
      const start = last();
      const [control, end] = [place(cx, cy), place(x, y)];
      for (let step = 1; step <= 30; step += 1) {
        const part = step / 30;
        const mix = (a: number, b: number, c: number) => (1 - part) ** 2 * a + 2 * (1 - part) * part * b + part ** 2 * c;
        paths[paths.length - 1].push({ x: mix(start.x, control.x, end.x), y: mix(start.y, control.y, end.y) });
      }
    },
    rect: (x: number, y: number, width: number, height: number) => { paths.push(box(x, y, width, height)); },
    roundRect: (x: number, y: number, width: number, height: number) => { paths.push(box(x, y, width, height)); },
    stroke: () => { if (seen(state.stroke)) painting.lines.push(...paths.filter((path) => path.length > 1)); },
    fill: () => { if (seen(state.fill)) painting.areas.push(...paths.filter((path) => path.length > 2)); },
    strokeRect: (x: number, y: number, width: number, height: number) => { if (seen(state.stroke)) painting.lines.push(box(x, y, width, height)); },
    fillRect: (x: number, y: number, width: number, height: number) => { if (seen(state.fill)) painting.areas.push(box(x, y, width, height)); },
  };
  return new Proxy(target, {
    get: (object, key) => (key in object ? object[key] : key === 'globalAlpha' ? state.alpha : key === 'fillStyle' ? state.fill : key === 'strokeStyle' ? state.stroke : () => undefined),
    set: (object, key, value) => {
      if (key === 'globalAlpha') state.alpha = value;
      else if (key === 'fillStyle') state.fill = value;
      else if (key === 'strokeStyle') state.stroke = value;
      else object[key] = value;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
}

type Handler = (event: unknown) => void;

class PageNode {
  style: Record<string, string> = {};
  width = WIDTH;
  height = HEIGHT;
  clientWidth = WIDTH;
  clientHeight = HEIGHT;
  private readonly handlers = new Map<string, Set<Handler>>();
  private readonly ctx = recordingContext();
  getBoundingClientRect() { return { left: 0, top: 0, right: WIDTH, bottom: HEIGHT, width: WIDTH, height: HEIGHT, x: 0, y: 0 }; }
  getContext() { return this.ctx; }
  append() {}
  remove() {}
  addEventListener(name: string, handler: Handler) { this.handlers.set(name, (this.handlers.get(name) ?? new Set()).add(handler)); }
  removeEventListener(name: string, handler: Handler) { this.handlers.get(name)?.delete(handler); }
  send(name: string, event: Record<string, unknown>) { [...(this.handlers.get(name) ?? [])].forEach((handler) => handler(event)); }
}

export interface Keys { shiftKey?: boolean; ctrlKey?: boolean }

/** Puts a page around the engine. Returns the function that takes it away again. */
export function installPage() {
  const globals = globalThis as Record<string, unknown>;
  const names = ['window', 'document', 'ResizeObserver', 'requestAnimationFrame', 'cancelAnimationFrame'];
  const original = names.map((name) => globals[name]);
  const page = new PageNode();
  const canvases: PageNode[] = [];
  const engines: ChartEngine[] = [];
  globals.window = {
    devicePixelRatio: 1,
    addEventListener: (name: string, handler: Handler) => page.addEventListener(name, handler),
    removeEventListener: (name: string, handler: Handler) => page.removeEventListener(name, handler),
  };
  globals.document = {
    createElement: (tag: string) => {
      const node = new PageNode();
      if (tag === 'canvas') canvases.push(node);
      return node;
    },
  };
  globals.ResizeObserver = class { observe() {} disconnect() {} };
  globals.requestAnimationFrame = () => 1;
  globals.cancelAnimationFrame = vi.fn();

  function mount(bars: OHLCBar[], drawings: ChartDrawing[] = []) {
    const engine = new ChartEngine(new PageNode() as unknown as HTMLDivElement, {
      theme: DARK_THEME, visualSettings: DEFAULT_CHART_VISUAL_SETTINGS, timeframe: 'D', chartType: 'candles', futureMarginMode: 'wide',
    });
    engine.mount();
    engines.push(engine);
    const canvas = canvases[canvases.length - 1];
    engine.setCanvasPriceLegendEnabled(false);
    engine.setSymbol({ exchange: 'NSE', symbol: 'ABC' });
    engine.loadBars(bars);
    engine.setOverlays([{ id: 'rsi', kind: 'RSI', placement: 'pane', period: 14, color: '#112233' } as OverlayIndicator]);
    engine.setViewport({ startIndex: 0, endIndex: bars.length });
    engine.setDrawings(drawings);
    engine.flushRenderFrame();
    const events: Array<{ type: string; drawing?: ChartDrawing; drawingId?: string | null; dragId?: number }> = [];
    engine.on((event) => events.push(event as never));
    const send = (name: string, at: Point, keys: Keys = {}) => canvas.send(name, {
      button: 0, offsetX: at.x, offsetY: at.y, clientX: at.x, clientY: at.y, shiftKey: false, ctrlKey: false, ...keys, preventDefault: () => undefined,
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const inner = engine as any;
    return {
      engine,
      inner,
      events,
      move: (at: Point, keys?: Keys) => send('mousemove', at, keys),
      press: (at: Point, keys?: Keys) => send('mousedown', at, keys),
      doubleClick: (at: Point) => send('dblclick', at),
      release: (at?: Point) => page.send('mouseup', at ? { clientX: at.x, clientY: at.y } : {}),
      key: (name: 'keydown' | 'keyup', event: Record<string, unknown>) => page.send(name, { type: name, preventDefault: () => undefined, stopImmediatePropagation: () => undefined, ...event }),
      cursor: () => canvas.style.cursor,
      /** The place of a bar number and a price in the price pane. */
      at: (bar: number, price: number): Point => {
        const { renderState, scaleX } = inner.getPointerState(300, 200, WIDTH, HEIGHT);
        return { x: scaleX.toPixel(bar), y: renderState.pricePane.scaleY.toPixel(price) };
      },
      last: (type: string) => events.filter((event) => event.type === type).pop(),
    };
  }

  const uninstall = () => {
    engines.forEach((engine) => engine.unmount());
    names.forEach((name, index) => { globals[name] = original[index]; });
  };
  return { mount, uninstall };
}

/** Weekdays, each with a low of 70, an open of 95, a close of 105 and a high of 130. */
export function flatBars(count: number): OHLCBar[] {
  const bars: OHLCBar[] = [];
  for (let back = 0; bars.length < count; back += 1) {
    const at = new Date(2026, 0, 21 - back);
    if (at.getDay() % 6 === 0) continue;
    const date = `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`;
    bars.push({ date, timestamp: at.getTime(), open: 95, high: 130, low: 70, close: 105, volume: 1_000 });
  }
  return bars.reverse();
}

export const ONE_POINT_KINDS = ['horizontalRay', 'crossLine', 'arrowMarker', 'arrowUp', 'arrowDown', 'text'];

/** One drawing of a kind, in the middle of 120 flat bars. */
export function drawingOf(kind: string): ChartDrawing {
  const common = {
    id: 'd', kind, color: '#20d18b', lineWidth: 1.4, lineStyle: 'solid', locked: false, showLabel: true,
    ...(isFibonacciToolKind(kind) ? { toolSettings: { fibonacci: createDefaultFibonacciSettings(kind) } } : {}),
  };
  if (kind === 'hline') return { ...common, price: 90 } as unknown as ChartDrawing;
  if (kind === 'vline') return { ...common, barIndex: 60 } as unknown as ChartDrawing;
  if (ONE_POINT_KINDS.includes(kind)) return { ...common, barIndex: 60, price: 95, text: 'A note' } as unknown as ChartDrawing;
  let count = 0;
  try { count = getRequiredMultiAnchorCount(kind as never) ?? 0; } catch { count = 0; }
  if (kind === 'headAndShouldersPattern' || kind === 'tripleTopBottomPattern') count = 7;
  if (kind === 'doubleTopBottomPattern') count = 5;
  const prices = kind === 'longPosition' ? [95, 115, 85] : kind === 'shortPosition' ? [95, 85, 115] : [85, 115, 95, 120, 90, 110, 88, 105];
  if (count) return { ...common, anchors: Array.from({ length: count }, (_, i) => ({ barIndex: 40 + i * 9, price: prices[i] })) } as unknown as ChartDrawing;
  return { ...common, startIndex: 45, startPrice: 88, endIndex: 65, endPrice: 112, ...(kind === 'channel' ? { offset: 9 } : {}) } as unknown as ChartDrawing;
}
