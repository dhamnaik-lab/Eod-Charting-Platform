import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AUTO_DRAW_PREVIEW_ID_PREFIX } from '@/features/autoDraw';
import { ChartEngine } from '../ChartEngine';
import {
  DARK_THEME,
  DEFAULT_CHART_VISUAL_SETTINGS,
  type ChartDrawing,
  type ChartType,
  type OHLCBar,
} from '../types';

// Advanced Charting plan, step 0.5. The seven pattern kinds were left out of the list that the
// chart looked at to find a drawing under the mouse, so they could not be selected or dragged,
// not even exactly on a point. The Scanner and Chart Patterns draw the same kinds on top of the
// chart as locked drawings: those must not get in the way of the chart or of the user's drawings.

function makeCtx(): CanvasRenderingContext2D {
  const target: Record<string | symbol, unknown> = {
    measureText: (text: string) => ({ width: text.length * 7 }),
    createLinearGradient: () => ({ addColorStop: () => undefined }),
  };
  return new Proxy(target, {
    get: (object, key) => (key in object ? object[key] : () => undefined),
  }) as unknown as CanvasRenderingContext2D;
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
    return { left: 0, top: 0, right: 1200, bottom: 800, width: 1200, height: 800, x: 0, y: 0 };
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

const BAR_COUNT = 120;
const LAST_BAR = BAR_COUNT - 1;

function dailyBars(): OHLCBar[] {
  return Array.from({ length: BAR_COUNT }, (_, index) => {
    const at = new Date(2026, 0, 1 + index);
    const date = `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`;
    return { date, timestamp: at.getTime(), open: 100, high: 130, low: 70, close: 101, volume: 1_000 };
  });
}

type Anchor = { barIndex: number; price: number; timestamp?: number; renkoAnchor?: { sourceTimestamp: number } };
type AnchorDrawing = Extract<ChartDrawing, { anchors: unknown[] }>;
type EngineEvent = { type: string; drawingId?: string | null; drawing?: ChartDrawing; dragId?: number };
type InternalEngine = Pick<
  ChartEngine,
  | 'mount' | 'unmount' | 'loadBars' | 'setViewport' | 'setDrawings' | 'flushRenderFrame' | 'on' | 'pickDrawingAt'
  | 'setDrawingTool' | 'isDrawingInProgress'
> & {
  viewport: { startIndex: number; endIndex: number };
  drawings: ChartDrawing[];
  getPointerState(offsetX: number, offsetY: number, width?: number, height?: number): any;
};

/** One drawing of each kind: [bar, price] for every point, and a place in its filled area away from all lines. */
const PATTERNS: ReadonlyArray<{ kind: AnchorDrawing['kind']; points: [number, number][]; inside?: [number, number] }> = [
  { kind: 'xabcdPattern', points: [[30, 85], [42, 118], [54, 98], [66, 112], [80, 88]], inside: [42, 106] },
  { kind: 'abcdPattern', points: [[30, 85], [45, 115], [60, 95], [78, 122]] },
  {
    kind: 'headAndShouldersPattern',
    points: [[30, 105], [38, 92], [48, 122], [58, 92], [66, 105], [72, 76], [72, 124]],
    inside: [48, 111],
  },
  { kind: 'doubleTopBottomPattern', points: [[30, 115], [42, 80], [54, 104], [66, 80], [78, 104]], inside: [43, 98] },
  {
    kind: 'tripleTopBottomPattern',
    points: [[30, 115], [40, 80], [50, 102], [60, 80], [70, 105], [80, 80], [90, 105]],
    inside: [41, 97],
  },
  { kind: 'elliottImpulse', points: [[30, 82], [38, 96], [44, 88], [58, 114], [66, 104], [78, 124]] },
  { kind: 'elliottCorrection', points: [[30, 120], [44, 92], [56, 108], [72, 80]] },
];

function pattern(entry: (typeof PATTERNS)[number], extra: Partial<ChartDrawing> = {}): AnchorDrawing {
  return {
    id: 'user-pattern',
    kind: entry.kind,
    color: '#20d18b',
    locked: false,
    anchors: entry.points.map(([barIndex, price]) => ({ barIndex, price })),
    ...extra,
  } as AnchorDrawing;
}

const middle = ([a, b]: readonly [number, number][]): [number, number] => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
const anchorsOf = (drawing: ChartDrawing | undefined) => (drawing as AnchorDrawing).anchors as Anchor[];
const pairs = (drawing: ChartDrawing | undefined) => anchorsOf(drawing).map((anchor) => [anchor.barIndex, anchor.price]);

describe('pattern drawings and the mouse', () => {
  const globals = globalThis as Record<string, unknown>;
  const names = ['window', 'document', 'ResizeObserver', 'requestAnimationFrame', 'cancelAnimationFrame'];
  const original = new Map<string, unknown>();
  let canvases: MockNode[] = [];
  let windowNode: MockNode;
  let mounted: InternalEngine[] = [];

  beforeEach(() => {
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
        const node = new MockNode();
        if (tag === 'canvas') canvases.push(node);
        return node;
      },
    };
    globals.ResizeObserver = class {
      observe() {}
      disconnect() {}
    };
    globals.requestAnimationFrame = () => 1;
    globals.cancelAnimationFrame = vi.fn();
  });

  afterEach(() => {
    mounted.forEach((engine) => engine.unmount());
    names.forEach((name) => {
      globals[name] = original.get(name);
    });
  });

  function mount(drawings: ChartDrawing[], chartType: ChartType = 'candles') {
    const engine = new ChartEngine(new MockNode() as unknown as HTMLDivElement, {
      theme: DARK_THEME,
      visualSettings: DEFAULT_CHART_VISUAL_SETTINGS,
      timeframe: 'D',
      chartType,
    }) as unknown as InternalEngine;
    engine.mount();
    mounted.push(engine);
    const canvas = canvases[canvases.length - 1]!;
    engine.loadBars(dailyBars());
    engine.setViewport({ startIndex: 0, endIndex: BAR_COUNT + 10 });
    engine.setDrawings(drawings);
    engine.flushRenderFrame();

    const events: EngineEvent[] = [];
    engine.on((event) => events.push(event as EngineEvent));
    const screen = ([bar, price]: readonly [number, number]) => {
      const { layout, scaleX, renderState } = engine.getPointerState(300, 200, 1200, 800);
      const pane = renderState.pricePane;
      return {
        x: layout.leftAxisWidth + scaleX.toPixel(bar),
        y: pane.top + pane.legendHeight + pane.scaleY.toPixel(price),
      };
    };
    const pick = (at: readonly [number, number]) => {
      const { x, y } = screen(at);
      return engine.pickDrawingAt(x, y)?.id ?? null;
    };
    const press = (at: readonly [number, number]) => {
      const { x, y } = screen(at);
      canvas.emit('mousedown', { button: 0, offsetX: x, offsetY: y, clientX: x, clientY: y, shiftKey: false });
    };
    const release = () => windowNode.emit('mouseup', {});
    const drag = (from: readonly [number, number], to: readonly [number, number]) => {
      const b = screen(to);
      press(from);
      canvas.emit('mousemove', { clientX: b.x, clientY: b.y, shiftKey: false });
      release();
      return events.filter((event) => event.type === 'drawingUpdate').pop()?.drawing;
    };
    return { engine, events, pick, press, release, drag };
  }

  describe.each(PATTERNS)('$kind', (entry) => {
    it('is found on every point and on every line between them, and not beside them', () => {
      const { pick } = mount([pattern(entry)]);
      expect(entry.points.map(pick)).toEqual(entry.points.map(() => 'user-pattern'));
      entry.points.slice(1).forEach((point, index) => {
        expect(pick(middle([entry.points[index], point]))).toBe('user-pattern');
      });
      expect(pick([10, 100])).toBeNull();
      expect(pick([100, 100])).toBeNull();
    });

    it('is selected and moved as a whole, with the times of its new bars', () => {
      const { events, drag } = mount([pattern(entry)]);
      const grab = middle([entry.points[0], entry.points[1]]);
      const moved = drag(grab, [grab[0] + 7, grab[1]]);
      expect(events.filter((event) => event.type === 'drawingSelect').map((event) => event.drawingId)).toEqual(['user-pattern']);
      const bars = dailyBars();
      anchorsOf(moved).forEach((anchor, index) => {
        expect(anchor.barIndex).toBe(entry.points[index][0] + 7);
        expect(anchor.price).toBeCloseTo(entry.points[index][1], 6);
        expect(anchor.timestamp).toBe(bars[anchor.barIndex].timestamp);
      });
    });

    it('moves one point and leaves the others', () => {
      const { drag } = mount([pattern(entry)]);
      const [bar, price] = entry.points[2];
      const moved = pairs(drag([bar, price], [bar + 3, price + 4]));
      entry.points.forEach(([otherBar, otherPrice], index) => {
        expect(moved[index][0]).toBe(index === 2 ? bar + 3 : otherBar);
        expect(moved[index][1]).toBeCloseTo(index === 2 ? price + 4 : otherPrice, 6);
      });
    });

    it('locked: a press selects it and the drag moves the chart, not the drawing', () => {
      const { engine, events, drag } = mount([pattern(entry, { locked: true })]);
      engine.setViewport({ startIndex: 20, endIndex: 100 });
      const before = { ...engine.viewport };
      expect(drag(entry.points[1], [entry.points[1][0] + 10, entry.points[1][1]])).toBeUndefined();
      expect(events.some((event) => event.type === 'drawingSelect' && event.drawingId === 'user-pattern')).toBe(true);
      expect(engine.viewport.startIndex).toBeLessThan(before.startIndex);
    });

    it('gets a Renko position for every point, as the other drawings do', () => {
      const { engine, drag } = mount([pattern(entry)], 'renko');
      expect(anchorsOf(engine.drawings[0]).every((anchor) => anchor.renkoAnchor)).toBe(true);
      const grab = middle([entry.points[0], entry.points[1]]);
      const moved = anchorsOf(drag(grab, [grab[0] + 5, grab[1]]));
      const bars = dailyBars();
      moved.forEach((anchor, index) => {
        expect(anchor.barIndex).toBe(entry.points[index][0] + 5);
        expect(anchor.renkoAnchor?.sourceTimestamp).toBe(bars[anchor.barIndex].timestamp);
      });
    });
  });

  it.each(PATTERNS.filter((entry) => entry.inside))('$kind is found in its filled area only while the fill is shown', (entry) => {
    const slot = entry.kind === 'headAndShouldersPattern' ? 'shoulders' : 'pattern';
    expect(mount([pattern(entry)]).pick(entry.inside!)).toBe('user-pattern');
    const hidden = { presentation: { fills: { [slot]: { visible: false } } } } as Partial<ChartDrawing>;
    expect(mount([pattern(entry, hidden)]).pick(entry.inside!)).toBeNull();
  });

  // A drawing that was put on a Renko brick keeps that place for the next change to Renko. When it
  // is moved on a candle chart since, the old place is no longer its own.
  const oldBar = dailyBars()[10];
  const old = { sourceTimestamp: oldBar.timestamp, sourceDate: oldBar.date, brickOrdinal: 1, open: oldBar.open, close: oldBar.close };
  it.each<[string, ChartDrawing, [number, number]]>([
    ['one point', { id: 'user-pattern', kind: 'vline', barIndex: 40, color: '#fff', renkoAnchor: old }, [40, 100]],
    ['two points', {
      id: 'user-pattern', kind: 'trendline', color: '#fff', startIndex: 30, startPrice: 90, endIndex: 50, endPrice: 110,
      startRenkoAnchor: old, endRenkoAnchor: { ...old },
    }, [40, 100]],
    ['a list of points', {
      ...pattern(PATTERNS[1]), anchors: PATTERNS[1].points.map(([barIndex, price]) => ({ barIndex, price, renkoAnchor: old })),
    } as ChartDrawing, middle([PATTERNS[1].points[0], PATTERNS[1].points[1]])],
  ])('moved on candles does not go back to an old Renko place: %s', (_name, drawing, grab) => {
    const target: [number, number] = [grab[0] + 20, grab[1]];
    const moved = mount([drawing]).drag(grab, target)!;
    expect(JSON.stringify(moved)).not.toContain('enkoAnchor');

    const { pick } = mount([moved], 'renko');
    expect(pick(target)).toBe('user-pattern');
    expect(pick([10, grab[1]])).toBeNull();
  });

  // Undo joins the updates of one drag into one step by this number.
  it('gives every drag a number of its own, the same on all its updates and on every chart', () => {
    const entry = PATTERNS[0];
    const dragIds = (chart: ReturnType<typeof mount>) =>
      chart.events.filter((event) => event.type === 'drawingUpdate').map((event) => event.dragId);
    const first = mount([pattern(entry)]);
    first.drag(entry.points[1], [50, 110]);
    first.drag(entry.points[1], [52, 108]);
    const second = mount([pattern(entry)]);
    second.drag(entry.points[1], [50, 110]);
    const seen = [...dragIds(first), ...dragIds(second)];
    expect(seen).toHaveLength(3);
    expect(new Set(seen).size).toBe(3);
    expect(seen.every((dragId) => typeof dragId === 'number')).toBe(true);
  });

  it('says that a drawing is in progress while it is dragged or half placed', () => {
    const { engine, press, release } = mount([pattern(PATTERNS[0])]);
    expect(engine.isDrawingInProgress()).toBe(false);
    press(PATTERNS[0].points[1]);
    expect(engine.isDrawingInProgress()).toBe(true);
    release();
    expect(engine.isDrawingInProgress()).toBe(false);

    engine.setDrawingTool('trendline');
    press([20, 100]);
    expect(engine.isDrawingInProgress()).toBe(true);
    engine.setDrawingTool('cursor');
    expect(engine.isDrawingInProgress()).toBe(false);

    engine.setDrawingTool('xabcdPattern');
    press([20, 100]);
    expect(engine.isDrawingInProgress()).toBe(true);
    engine.setDrawingTool('cursor');
    expect(engine.isDrawingInProgress()).toBe(false);
  });

  it('finds the neckline where it is drawn apart from the outline', () => {
    const headAndShoulders = PATTERNS.find((entry) => entry.kind === 'headAndShouldersPattern')!;
    const triple = PATTERNS.find((entry) => entry.kind === 'tripleTopBottomPattern')!;
    const noFill = { presentation: { fills: { shoulders: { visible: false }, pattern: { visible: false } } } } as Partial<ChartDrawing>;
    expect(mount([pattern(headAndShoulders, noFill)]).pick([48, 92])).toBe('user-pattern');
    // Level with the highest inner peak (105), from the first peak to the end.
    expect(mount([pattern(triple, noFill)]).pick([60, 105])).toBe('user-pattern');
    const noNeckline = { presentation: { ...noFill.presentation, lines: { neckline: { visible: false } } } } as Partial<ChartDrawing>;
    expect(mount([pattern(headAndShoulders, noNeckline)]).pick([48, 92])).toBeNull();
  });

  it('keeps its shape at the end of the chart, and goes past the last bar', () => {
    const entry = PATTERNS.find((candidate) => candidate.kind === 'headAndShouldersPattern')!;
    const late = entry.points.map(([bar, price]): [number, number] => [bar + (LAST_BAR - 68), price]);
    expect(late[5][0]).toBe(LAST_BAR + 4);
    const drawing = pattern({ ...entry, points: late });
    const grab = middle([late[1], late[2]]);
    const lowered = pairs(mount([drawing]).drag(grab, [grab[0], grab[1] - 5]));
    expect(lowered.map(([bar]) => bar)).toEqual(late.map(([bar]) => bar));
    const left = pairs(mount([drawing]).drag(grab, [grab[0] - 6, grab[1]]));
    expect(left.map(([bar]) => bar)).toEqual(late.map(([bar]) => bar - 6));

    const xabcd = PATTERNS[0];
    const from = middle([xabcd.points[0], xabcd.points[1]]);
    const pushed = pairs(mount([pattern(xabcd)]).drag(from, [LAST_BAR, from[1]]));
    expect(pushed.map(([bar]) => bar)).toEqual(xabcd.points.map(([bar]) => bar + (LAST_BAR - from[0])));
  });

  describe('a pattern drawn by the Scanner or Chart Patterns', () => {
    const entry = PATTERNS.find((candidate) => candidate.kind === 'doubleTopBottomPattern')!;
    const overlay = pattern(entry, { id: 'scanner-overlay:live:reversalShape', locked: true });

    it.each([
      ['its filled area', entry.inside!],
      ['its outline', middle([entry.points[0], entry.points[1]])],
      ['one of its points', entry.points[1]],
    ] as const)('lets the chart be dragged from %s, and is never changed', (_place, from) => {
      const { engine, events, drag } = mount([overlay]);
      engine.setViewport({ startIndex: 20, endIndex: 100 });
      const before = { ...engine.viewport };
      drag(from, [from[0] + 12, from[1]]);
      expect(engine.viewport.startIndex).toBeLessThan(before.startIndex);
      expect(engine.viewport.endIndex - engine.viewport.startIndex).toBeCloseTo(before.endIndex - before.startIndex, 6);
      expect(events.some((event) => event.type === 'drawingUpdate' || event.type === 'drawingComplete')).toBe(false);
      expect(engine.drawings).toEqual([overlay]);
    });

    it('does not cover the drawings of the user, whether lines, points or a kept copy of itself', () => {
      const line = {
        id: 'user-line', kind: 'trendline', color: '#fff', startIndex: 42, startPrice: 80, endIndex: 66, endPrice: 80,
      } as ChartDrawing;
      const withLine = mount([line, overlay]);
      expect(withLine.pick([54, 80])).toBe('user-line');
      expect(withLine.pick(entry.points[1])).toBe('user-line');
      expect(withLine.pick([43, 98])).toBe(overlay.id);

      const kept = mount([pattern(entry), overlay]);
      expect(kept.pick(entry.points[1])).toBe('user-pattern');
      expect(kept.pick(middle([entry.points[0], entry.points[1]]))).toBe('user-pattern');
      expect(kept.pick(entry.inside!)).toBe('user-pattern');
    });
  });

  // The Scanner and Chart Patterns also draw boxes, level lines, trend lines, labels and markers.
  // They lie on top of the chart as locked drawings. A drawing of the user below them could not be
  // selected: across a live Rectangle, a trend line gave way at every place along it.
  describe('the other live drawings', () => {
    const live = (id: string, rest: Record<string, unknown>) =>
      ({ id: `scanner-overlay:live:${id}`, color: '#3b82f6', locked: true, ...rest }) as unknown as ChartDrawing;
    const box = live('zone:range', {
      kind: 'rect', startIndex: 30, startPrice: 115, endIndex: 80, endPrice: 85,
      presentation: { fills: { body: { visible: true, color: '#3b82f6', opacity: 0.12 } } },
    });
    const level = live('level:0', { kind: 'ray', startIndex: 30, startPrice: 100, endIndex: 60, endPrice: 100 });
    const boundary = live('trend:upper', { kind: 'trendline', startIndex: 30, startPrice: 100, endIndex: 80, endPrice: 100 });
    const label = live('label', { kind: 'text', barIndex: 55, price: 100, text: 'Rectangle', fontSize: 12 });
    const arrow = live('breakout-marker', { kind: 'arrowUp', barIndex: 55, price: 100 });
    const marker = {
      id: 'scanner-map-marker:NSE:ABC:2026-02-25', kind: 'text', barIndex: 55, price: 100, text: '◆', color: '#3b82f6',
      fontSize: 12, locked: true,
    } as ChartDrawing;
    const line = {
      id: 'user-line', kind: 'trendline', color: '#fff', startIndex: 20, startPrice: 100, endIndex: 90, endPrice: 100,
    } as ChartDrawing;

    it('a trend line across a live box, level, boundary, label and marker is found at every place along it', () => {
      const { pick } = mount([line, box, level, boundary, label, arrow, marker]);
      const places = Array.from({ length: 71 }, (_, index): [number, number] => [20 + index, 100]);
      expect(places.map(pick)).toEqual(places.map(() => 'user-line'));
      expect(pick([40, 108])).toBe(box.id);
    });

    it.each([box, level, boundary, label, arrow, marker])('a live $kind ($id) is found only beside the drawing of the user', (drawing) => {
      expect(mount([drawing]).pick([55, 100])).toBe(drawing.id);
      expect(mount([line, drawing]).pick([55, 100])).toBe('user-line');
      expect(mount([{ ...line, locked: true } as ChartDrawing, drawing]).pick([55, 100])).toBe('user-line');
    });

    it.each<[string, ChartDrawing, [number, number]]>([
      ['horizontal line', { id: 'user', kind: 'hline', price: 100, color: '#fff' }, [55, 100]],
      ['vertical line', { id: 'user', kind: 'vline', barIndex: 55, color: '#fff' }, [55, 108]],
      ['text', { id: 'user', kind: 'text', barIndex: 55, price: 100, text: 'Note', color: '#fff' }, [55, 100]],
      ['box', { ...box, id: 'user', locked: false } as ChartDrawing, [40, 108]],
      ['filled area of a pattern', pattern(PATTERNS[3], { id: 'user' }), PATTERNS[3].inside!],
      ['locked pattern', pattern(PATTERNS[3], { id: 'user', locked: true }), PATTERNS[3].inside!],
    ])('gives way to a %s of the user', (_name, drawing, at) => {
      expect(mount([drawing, box, marker]).pick(at)).toBe('user');
    });

    it('a locked pattern of the user wins over a live pattern on top of it', () => {
      const own = pattern(PATTERNS[3], { locked: true });
      const { pick } = mount([own, pattern(PATTERNS[3], { id: 'scanner-overlay:live:reversalShape', locked: true })]);
      expect(pick(PATTERNS[3].inside!)).toBe('user-pattern');
    });

    it('the drawing of the user is moved, not the chart', () => {
      const { engine, events, drag } = mount([line, box, marker]);
      const before = { ...engine.viewport };
      const moved = drag([45, 100], [50, 100]) as Extract<ChartDrawing, { kind: 'trendline' }>;
      expect([moved.id, moved.startIndex, moved.endIndex]).toEqual(['user-line', 25, 95]);
      expect(events.filter((event) => event.type === 'drawingSelect').map((event) => event.drawingId)).toEqual(['user-line']);
      expect(engine.viewport).toEqual(before);
    });

    it.each([box, marker])('a drag from $id beside the drawings of the user moves the chart', (drawing) => {
      const { engine, events, drag } = mount([{ ...line, startPrice: 75, endPrice: 75 } as ChartDrawing, box, marker]);
      engine.setViewport({ startIndex: 20, endIndex: 100 });
      const before = { ...engine.viewport };
      const from: [number, number] = drawing === marker ? [55, 100] : [40, 108];
      expect(drag(from, [from[0] + 10, from[1]])).toBeUndefined();
      // The marker is pressed itself. Inside the box the chart is dragged as beside it.
      expect(events.filter((event) => event.type === 'drawingSelect').map((event) => event.drawingId)).toEqual(drawing === marker ? [marker.id] : []);
      expect(engine.viewport.startIndex).toBeLessThan(before.startIndex);
    });

    it('a marker still wins over the live pattern and box below it', () => {
      const shape = pattern(PATTERNS[3], { id: 'scanner-overlay:live:reversalShape', locked: true });
      expect(mount([box, shape, marker]).pick([55, 100])).toBe(marker.id);
    });

    // The preview of Auto Draw is a third group on top of the chart: locked and dashed, until it is
    // applied or cancelled.
    const preview = { ...box, id: `${AUTO_DRAW_PREVIEW_ID_PREFIX}autodraw:run:zone`, lineStyle: 'dashed' } as ChartDrawing;

    it('the preview of Auto Draw gives way to the drawings of the user at every place', () => {
      const { pick } = mount([line, preview]);
      const places = Array.from({ length: 71 }, (_, index): [number, number] => [20 + index, 100]);
      expect(places.map(pick)).toEqual(places.map(() => 'user-line'));
      expect(pick([40, 108])).toBe(preview.id);
      expect(mount([pattern(PATTERNS[3]), preview]).pick(PATTERNS[3].inside!)).toBe('user-pattern');
      expect(mount([pattern(PATTERNS[3], { locked: true }), preview]).pick(PATTERNS[3].inside!)).toBe('user-pattern');
    });

    it('the preview of Auto Draw still wins over the live drawings below it', () => {
      expect(mount([box, marker, preview]).pick([40, 108])).toBe(preview.id);
    });

    it('a drawing that Auto Draw has added is one of the user', () => {
      const added = { ...preview, id: 'autodraw:run:zone', locked: false } as ChartDrawing;
      expect(mount([line, added, preview, marker]).pick([40, 108])).toBe(added.id);
    });

    it('keeps the order among the drawings of the user, also locked ones', () => {
      const own = { ...box, id: 'user-box' } as ChartDrawing;
      // Where the line crosses the edge of the box, the upper one is taken. Inside the box it is the line.
      expect(mount([line, own, box]).pick([30, 100])).toBe('user-box');
      expect(mount([own, line, box]).pick([30, 100])).toBe('user-line');
      expect(mount([line, own, box]).pick([55, 100])).toBe('user-line');
    });
  });

  it('gives way to a drawing under its filled area', () => {
    const line = {
      id: 'user-line', kind: 'trendline', color: '#fff', startIndex: 36, startPrice: 98, endIndex: 50, endPrice: 98,
    } as ChartDrawing;
    const entry = PATTERNS.find((candidate) => candidate.kind === 'doubleTopBottomPattern')!;
    expect(mount([line, pattern(entry)]).pick(entry.inside!)).toBe('user-line');
  });

  it('finds a kind with a list of points that has no rule of its own on the lines between its points', () => {
    const later = pattern(PATTERNS[1], { id: 'later', kind: 'addedLater' } as unknown as Partial<ChartDrawing>);
    const { pick } = mount([later]);
    expect(pick([45, 115])).toBe('later');
    expect(pick(middle([[30, 85], [45, 115]]))).toBe('later');
    expect(pick([45, 95])).toBeNull();
  });
});
