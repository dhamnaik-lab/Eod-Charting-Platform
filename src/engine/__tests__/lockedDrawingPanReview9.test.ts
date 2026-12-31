import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChartEngine } from '../ChartEngine';
import {
  DARK_THEME,
  DEFAULT_CHART_VISUAL_SETTINGS,
  type ChartDrawing,
  type OHLCBar,
  type Viewport,
} from '../types';

// Review item 9 (17 December 2026): while the Auto Draw preview is open its zone boxes are
// locked drawings. Pressing on a locked drawing used to swallow the press, so the chart
// could not be dragged from inside a zone. A locked drawing still cannot be moved; the
// press now selects it and the drag pans the chart.

function makeCtx(): CanvasRenderingContext2D {
  const noop = vi.fn();
  return {
    font: '12px sans-serif',
    save: noop,
    restore: noop,
    scale: noop,
    setTransform: noop,
    clearRect: noop,
    fillRect: noop,
    strokeRect: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    arc: noop,
    ellipse: noop,
    rect: noop,
    roundRect: noop,
    quadraticCurveTo: noop,
    bezierCurveTo: noop,
    clip: noop,
    fill: noop,
    stroke: noop,
    fillText: noop,
    strokeText: noop,
    setLineDash: noop,
    translate: noop,
    drawImage: noop,
    createLinearGradient: vi.fn(() => ({ addColorStop: noop })),
    measureText: vi.fn((t: string) => ({ width: t.length * 7 })),
    canvas: { width: 1200, height: 800, clientWidth: 1200, clientHeight: 800 },
  } as unknown as CanvasRenderingContext2D;
}

class MockNode {
  style: Record<string, string> = {};
  width = 1200;
  height = 800;
  clientWidth = 1200;
  clientHeight = 800;
  handlers = new Map<string, Set<(e: unknown) => void>>();
  ctx = makeCtx();
  getBoundingClientRect() {
    return {
      left: 0,
      top: 0,
      right: this.clientWidth,
      bottom: this.clientHeight,
      width: this.clientWidth,
      height: this.clientHeight,
      x: 0,
      y: 0,
    };
  }
  getContext() {
    return this.ctx;
  }
  append() {}
  remove() {}
  addEventListener(k: string, fn: (e: unknown) => void) {
    if (!this.handlers.has(k)) this.handlers.set(k, new Set());
    this.handlers.get(k)!.add(fn);
  }
  removeEventListener(k: string, fn: (e: unknown) => void) {
    this.handlers.get(k)?.delete(fn);
  }
  emit(k: string, ev: Record<string, unknown>) {
    this.handlers.get(k)?.forEach((fn) => fn(ev));
  }
}

function buildSampleBars(count = 140): OHLCBar[] {
  return Array.from({ length: count }, (_, i) => {
    const base = 100 + Math.sin(i * 0.15) * 20 + i * 0.4;
    const open = Number(base.toFixed(2));
    const close = Number((base + ((i % 5) - 2) * 1.8).toFixed(2));
    const high = Number((Math.max(open, close) + 3.5).toFixed(2));
    const low = Number((Math.min(open, close) - 3.2).toFixed(2));
    const day = (i % 28) + 1;
    const month = (Math.floor(i / 28) % 12) + 1;
    return {
      date: `2025-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
      timestamp: Date.UTC(2025, month - 1, day),
      open,
      high,
      low,
      close,
      volume: 15000 + (i % 17) * 1200,
      prevClose: i > 0 ? open : close,
    };
  });
}

type EngineEvent = { type: string; drawingId?: string | null; drawing?: ChartDrawing; viewport?: Viewport };

type InternalEngine = Pick<ChartEngine, 'mount' | 'unmount' | 'loadBars' | 'setDrawings' | 'on' | 'flushRenderFrame'> & {
  container: { clientWidth: number; clientHeight: number };
  viewport: Viewport;
  getPointerState(offsetX: number, offsetY: number, width?: number, height?: number): any;
};

describe('Review item 9: dragging the chart from inside a locked drawing', () => {
  const origWin = globalThis.window;
  const origDoc = globalThis.document;
  const origRO = globalThis.ResizeObserver;
  const origRaf = globalThis.requestAnimationFrame;
  const origCaf = globalThis.cancelAnimationFrame;
  let canvases: MockNode[] = [];
  let windowNode: MockNode;

  beforeEach(() => {
    canvases = [];
    windowNode = new MockNode();
    (globalThis as Record<string, unknown>).window = {
      devicePixelRatio: 2,
      addEventListener: (k: string, fn: (e: unknown) => void) => windowNode.addEventListener(k, fn),
      removeEventListener: (k: string, fn: (e: unknown) => void) => windowNode.removeEventListener(k, fn),
    };
    (globalThis as Record<string, unknown>).document = {
      createElement: (tag: string) => {
        const n = new MockNode();
        if (tag === 'canvas') canvases.push(n);
        return n;
      },
    };
    (globalThis as Record<string, unknown>).ResizeObserver = class {
      observe() {}
      disconnect() {}
    };
    (globalThis as Record<string, unknown>).requestAnimationFrame = () => 1;
    (globalThis as Record<string, unknown>).cancelAnimationFrame = () => {};
  });

  afterEach(() => {
    (globalThis as Record<string, unknown>).window = origWin;
    (globalThis as Record<string, unknown>).document = origDoc;
    (globalThis as Record<string, unknown>).ResizeObserver = origRO;
    (globalThis as Record<string, unknown>).requestAnimationFrame = origRaf;
    (globalThis as Record<string, unknown>).cancelAnimationFrame = origCaf;
  });

  /** A mounted chart with one zone-like box across the middle of the price pane. */
  function mountWithZone(locked: boolean) {
    const root = new MockNode();
    const startIdx = canvases.length;
    const engine = new ChartEngine(root as unknown as HTMLDivElement, {
      theme: DARK_THEME,
      visualSettings: DEFAULT_CHART_VISUAL_SETTINGS,
      timeframe: 'D',
      chartType: 'candles',
    }) as unknown as InternalEngine;
    engine.mount();
    engine.loadBars(buildSampleBars(140));
    engine.flushRenderFrame();
    const overlayCanvas = canvases[startIdx + 1]!;

    const probe = engine.getPointerState(300, 200, 1200, 800);
    const pane = probe.renderState.pricePane;
    const firstBar = Math.ceil(engine.viewport.startIndex) + 5;
    const lastBar = Math.floor(Math.min(engine.viewport.endIndex, 139)) - 5;
    const high = pane.scaleY.toPrice(pane.plotHeight * 0.3);
    const low = pane.scaleY.toPrice(pane.plotHeight * 0.7);
    const zone: ChartDrawing = {
      id: locked ? 'autodraw-preview:zone:0' : 'user-rect',
      kind: 'rect',
      startIndex: firstBar,
      startPrice: high,
      endIndex: lastBar,
      endPrice: low,
      color: '#38bdf8',
      locked,
      presentation: { fills: { body: { visible: true, color: '#38bdf8', opacity: 0.12 } } },
    };
    engine.setDrawings([zone]);
    engine.flushRenderFrame();

    // A point well inside the box, away from its edges and corner handles.
    const middleBar = Math.round((firstBar + lastBar) / 2);
    const x = probe.layout.leftAxisWidth + probe.scaleX.toPixel(middleBar);
    const y = pane.top + pane.legendHeight + pane.plotHeight * 0.5;

    const events: EngineEvent[] = [];
    engine.on((event) => events.push(event as EngineEvent));
    const press = () => overlayCanvas.emit('mousedown', { button: 0, offsetX: x, offsetY: y, clientX: x, clientY: y, shiftKey: false });
    const dragBy = (dx: number) => overlayCanvas.emit('mousemove', { clientX: x + dx, clientY: y, shiftKey: false });
    const release = () => windowNode.emit('mouseup', {});
    return { engine, zone, events, press, dragBy, release };
  }

  const selected = (events: EngineEvent[]) => events.filter((event) => event.type === 'drawingSelect').map((event) => event.drawingId);

  it.each([true, false])('pans the chart when the drag starts inside a box that is not selected (locked: %s)', (locked) => {
    const { engine, events, press, dragBy, release } = mountWithZone(locked);
    try {
      const before = { ...engine.viewport };
      press();
      dragBy(120);
      release();
      expect(events.some((event) => event.type === 'viewportChange')).toBe(true);
      // Dragging right shows earlier bars.
      expect(engine.viewport.startIndex).toBeLessThan(before.startIndex);
      expect(engine.viewport.endIndex - engine.viewport.startIndex).toBeCloseTo(before.endIndex - before.startIndex, 6);
      expect(events.some((event) => event.type === 'drawingUpdate')).toBe(false);
      expect(selected(events)).toEqual([]);
    } finally {
      engine.unmount();
    }
  });

  it.each([true, false])('selects the box on a click inside it (locked: %s)', (locked) => {
    const { engine, zone, events, press, dragBy, release } = mountWithZone(locked);
    try {
      press();
      dragBy(2);
      release();
      expect(selected(events)).toEqual([zone.id]);
      expect(events.some((event) => event.type === 'drawingUpdate')).toBe(false);
    } finally {
      engine.unmount();
    }
  });

  it('moves the box when it is selected, and pans when it is locked', () => {
    for (const locked of [false, true]) {
      const { engine, zone, events, press, dragBy, release } = mountWithZone(locked);
      try {
        const before = { ...engine.viewport };
        press();
        release();
        press();
        dragBy(120);
        release();
        const updates = events.filter((event) => event.type === 'drawingUpdate');
        expect(updates.map((event) => event.drawing!.id)).toEqual(locked ? [] : [zone.id]);
        expect(engine.viewport.startIndex < before.startIndex).toBe(locked);
        // The press on the locked box did not clear the selection.
        expect(selected(events)).toEqual([zone.id, zone.id]);
      } finally {
        engine.unmount();
      }
    }
  });
});
