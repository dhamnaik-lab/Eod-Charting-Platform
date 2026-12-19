import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChartEngine } from '../ChartEngine';
import { DARK_THEME, DEFAULT_CHART_VISUAL_SETTINGS, type ChartDrawing, type OHLCBar } from '../types';

// IEOD-01 I7: when a drawing is made or moved, the engine stamps each anchor
// with the time of its bar and notes whether the bars are intraday bars. The
// pattern kinds (XABCD, head and shoulders, Elliott and the like) were left
// out of the stamping: moved, they kept the times of their old place and went
// back there at the next change of time frame.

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

function dailyBars(count: number): OHLCBar[] {
  return Array.from({ length: count }, (_, index) => {
    const at = new Date(2026, 0, 1 + index);
    const date = `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`;
    return { date, timestamp: at.getTime(), open: 100, high: 102, low: 98, close: 101, volume: 1_000 };
  });
}

function minuteBars(count: number): OHLCBar[] {
  const first = Date.UTC(2026, 9, 5, 3, 45);
  return Array.from({ length: count }, (_, index) => {
    const at = new Date(first + index * 60_000);
    return {
      date: at.toISOString().slice(0, 19), timestamp: at.getTime(), dayKey: 20_731, sessionKey: 0,
      open: 100, high: 102, low: 98, close: 101, volume: 1_000,
    };
  });
}

type InternalEngine = Pick<ChartEngine, 'mount' | 'unmount' | 'loadBars' | 'flushRenderFrame'> & {
  withCurrentTimelineAnchors(drawing: ChartDrawing): ChartDrawing;
};

const PATTERN_KINDS = [
  'xabcdPattern', 'abcdPattern', 'headAndShouldersPattern', 'doubleTopBottomPattern', 'tripleTopBottomPattern',
  'elliottImpulse', 'elliottCorrection',
] as const;

describe('IEOD-01 I7: the engine stamps every drawing with the times of its bars', () => {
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

  function mount(timeframe: 'D' | '1m', bars: OHLCBar[]): InternalEngine {
    const engine = new ChartEngine(new MockNode() as unknown as HTMLDivElement, {
      theme: DARK_THEME,
      visualSettings: DEFAULT_CHART_VISUAL_SETTINGS,
      timeframe,
      chartType: 'candles',
    }) as unknown as InternalEngine;
    engine.mount();
    engine.loadBars(bars);
    engine.flushRenderFrame();
    return engine;
  }

  function pattern(kind: string, indexes: number[]): ChartDrawing {
    return {
      id: kind, kind, color: '#fff',
      anchors: indexes.map((barIndex) => ({ barIndex, price: 100, timestamp: 1 })),
    } as unknown as ChartDrawing;
  }

  it('stamps the anchors of every pattern kind from the bars they sit on now', () => {
    const bars = dailyBars(60);
    const engine = mount('D', bars);
    for (const kind of PATTERN_KINDS) {
      const stamped = engine.withCurrentTimelineAnchors(pattern(kind, [5, 12, 20, 31])) as unknown as {
        anchors: { barIndex: number; timestamp: number }[];
        intradayAnchors?: boolean;
      };
      expect(stamped.anchors.map((anchor) => anchor.timestamp), kind)
        .toEqual([bars[5].timestamp, bars[12].timestamp, bars[20].timestamp, bars[31].timestamp]);
      expect(stamped.intradayAnchors, kind).toBeUndefined();
    }
    engine.unmount();
  });

  it('marks a drawing made on intraday bars, and drops the mark when it is moved on a daily chart', () => {
    const minutes = minuteBars(60);
    const intradayEngine = mount('1m', minutes);
    const line = {
      id: 'l', kind: 'trendline', color: '#fff', startIndex: 3, startPrice: 100, endIndex: 9, endPrice: 101,
    } as unknown as ChartDrawing;
    const onIntraday = intradayEngine.withCurrentTimelineAnchors(line);
    expect(onIntraday).toMatchObject({
      startTimestamp: minutes[3].timestamp, endTimestamp: minutes[9].timestamp, intradayAnchors: true,
    });
    const mark = intradayEngine.withCurrentTimelineAnchors({ id: 'v', kind: 'vline', color: '#fff', barIndex: 4 } as unknown as ChartDrawing);
    expect(mark).toMatchObject({ anchorTimestamp: minutes[4].timestamp, intradayAnchors: true });
    const xabcd = intradayEngine.withCurrentTimelineAnchors(pattern('xabcdPattern', [1, 2, 3, 4, 5]));
    expect(xabcd.intradayAnchors).toBe(true);
    intradayEngine.unmount();

    const days = dailyBars(60);
    const dailyEngine = mount('D', days);
    const moved = dailyEngine.withCurrentTimelineAnchors({ ...onIntraday, offLoadedBars: true } as ChartDrawing);
    expect(moved).toMatchObject({ startTimestamp: days[3].timestamp, endTimestamp: days[9].timestamp });
    expect(moved.intradayAnchors).toBeUndefined();
    expect(moved.offLoadedBars).toBeUndefined();
    dailyEngine.unmount();
  });
});
