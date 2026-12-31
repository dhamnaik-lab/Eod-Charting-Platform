import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDrawingStyleSchemas } from '../DrawingStyleSchema';
import type { ChartDrawing, DrawingTool } from '../types';
import { drawingOf, flatBars, HEIGHT, installPage, ONE_POINT_KINDS, WIDTH, type Point } from './engineHarness';

type Place = [bar: number, price: number];
type Line = Extract<ChartDrawing, { kind: 'trendline' }>;

const page = installPage();
const bars = flatBars(120);
const KINDS = getDrawingStyleSchemas().map(({ kind }) => kind);
/** The points of a drawing. A Horizontal Line has no bar and a Vertical Line no price. */
const pointsOf = (drawing: ChartDrawing): Place[] => {
  if ('anchors' in drawing) return drawing.anchors.map((anchor) => [anchor.barIndex, anchor.price]);
  if ('startIndex' in drawing) return [[drawing.startIndex, drawing.startPrice], [drawing.endIndex, drawing.endPrice]];
  return [['barIndex' in drawing ? drawing.barIndex : 0, 'price' in drawing ? drawing.price : 0]];
};
const plus = (at: Point, x: number, y: number): Point => ({ x: at.x + x, y: at.y + y });
const line = (rest: Partial<Line> = {}) => ({ ...drawingOf('trendline'), startIndex: 40, startPrice: 90, endIndex: 60, endPrice: 110, ...rest }) as Line;

describe('the pointer and the drawings', () => {
  let chart: ReturnType<typeof page.mount>;
  /** Bar numbers and prices to pixels. */
  let barWidth: number;
  let priceHeight: number;
  afterAll(() => page.uninstall());
  beforeEach(() => {
    chart = page.mount(bars);
    const [from, to] = [chart.at(0, 100), chart.at(1, 101)];
    barWidth = to.x - from.x;
    priceHeight = from.y - to.y;
  });

  const updates = () => chart.events.filter((event) => event.type === 'drawingUpdate').map((event) => event.drawing!);
  /** The drawing where the pointer has it, before the button is let go. */
  const held = (): ChartDrawing => chart.inner.liftedDrawing();
  const finished = () => chart.events.filter((event) => event.type === 'drawingComplete').map((event) => event.drawing!);
  const selections = () => chart.events.filter((event) => event.type === 'drawingSelect').map((event) => event.drawingId);
  const show = (drawing: ChartDrawing, selected = false) => {
    chart.engine.setDrawings([drawing]);
    chart.engine.setSelectedDrawingId(selected ? drawing.id : null);
  };
  /** Places on the drawing where a press takes hold of all of it, some way from each other. */
  const holds = (count: number): Point[] => {
    const pointer = chart.inner.getPointerState(300, 200, WIDTH, HEIGHT);
    const found: Point[] = [];
    for (let x = 6; x < pointer.layout.chartWidth - barWidth * 6 && found.length < count; x += 7) {
      for (let y = 60; y < pointer.renderState.pricePane.plotHeight - 60; y += 7) {
        if (found.some((place) => Math.hypot(place.x - x, place.y - y) < 60)) continue;
        const hit = chart.inner.hitTestDrawing({ ...pointer, pane: pointer.renderState.pricePane, clampedX: x, localY: y });
        if (hit?.mode === 'move') { found.push({ x, y }); break; }
      }
    }
    return found;
  };

  describe.each(KINDS)('%s', (kind) => {
    it('is not changed by a click, also when the hand shakes', () => {
      show(drawingOf(kind));
      const drawing: ChartDrawing = chart.inner.drawings[0];
      // The points of a Regression Trend are bars; its lines are somewhere else.
      const points = kind === 'regressionTrend' ? [] : pointsOf(drawing).map(([bar, price]) => chart.at(bar, price || 100));
      for (const at of [...holds(6), ...points]) {
        for (const selected of [false, true]) {
          chart.engine.setSelectedDrawingId(selected ? drawing.id : null);
          chart.press(at);
          chart.move(plus(at, 2, -2));
          chart.move(plus(at, -3, 1));
          chart.release(plus(at, -3, 1));
          expect(selections().at(-1)).toBe(drawing.id);
        }
      }
      expect(updates()).toEqual([]);
    });

    it('goes as far as the pointer when it is dragged, from every place on it', () => {
      show(drawingOf(kind), true);
      const drawing: ChartDrawing = chart.inner.drawings[0];
      const places = holds(4);
      expect(places.length).toBeGreaterThan(0);
      for (const at of places) {
        show(drawing, true);
        chart.press(at);
        chart.move(plus(at, barWidth * 3, priceHeight * 2));
        chart.move(plus(at, barWidth * 5, -priceHeight * 4));
        chart.release();
        const moved = pointsOf(chart.last('drawingUpdate')!.drawing!);
        pointsOf(drawing).forEach(([bar, price], index) => {
          if (kind !== 'hline') expect(moved[index][0]).toBe(bar + 5);
          if (kind !== 'vline') expect(moved[index][1]).toBeCloseTo(price + 4, 6);
        });
      }
    });
  });

  it('starts a drag after 4 pixels, and then follows the pointer from the place of the press', () => {
    show(line());
    const at = chart.at(50, 100);
    chart.press(at);
    chart.move(plus(at, 3, 2));
    expect(held()).toBeNull();
    chart.move(plus(at, 0, 5));
    expect(held()).toMatchObject({ startIndex: 40, endIndex: 60 });
    // Back near the press it is still a drag.
    const before = held();
    chart.move(plus(at, 0, 1));
    expect(held()).not.toEqual(before);
    // The chart is told once, when the button is let go.
    expect(updates()).toEqual([]);
    const last = held();
    chart.release();
    expect(updates()).toEqual([last]);
    expect([held(), chart.inner.drawings]).toEqual([null, [last]]);
  });

  it('does not paint the candles again while a drawing is dragged', () => {
    show(line());
    const at = chart.at(50, 100);
    chart.press(at);
    chart.engine.flushRenderFrame();
    const count = () => chart.engine.getRenderDiagnostics().baseRenderCount;
    const before = count();
    for (let step = 1; step <= 40; step += 1) {
      chart.move(plus(at, step * 4, step * 2));
      chart.engine.flushRenderFrame();
    }
    // Once, to take the drawing off the lower canvas.
    expect(count()).toBe(before + 1);
    chart.release();
    chart.engine.flushRenderFrame();
    expect(count()).toBe(before + 2);
  });

  it('paints a drawing that is dragged once, in its pane, and its tags beside it', () => {
    const pointer = chart.inner.getPointerState(300, 200, WIDTH, HEIGHT);
    const { pricePane, indicatorPanes: [{ context: rsi }] } = pointer.renderState;
    for (const [drawing, pane, place] of [
      [line(), pricePane, chart.at(50, 100)],
      [{ ...drawingOf('hline'), price: 50, paneId: 'rsi' } as ChartDrawing, rsi, { x: 300, y: rsi.top + rsi.scaleY.toPixel(50) }],
    ] as const) {
      show(drawing, true);
      chart.press(place);
      chart.move(plus(place, 0, 20));
      const painted = vi.spyOn(chart.inner, 'paintDrawing');
      const tagged = vi.spyOn(chart.inner, 'buildDrawingValueTags');
      chart.inner.markDirty();
      chart.engine.flushRenderFrame();
      const calls = painted.mock.calls as Array<[CanvasRenderingContext2D, ChartDrawing, unknown, unknown, number, number]>;
      expect(calls.map(([ctx, { id }]) => [ctx === chart.inner.overlayCtx, id])).toEqual([[true, drawing.id]]);
      expect(calls[0][5]).toBe(pane.plotHeight);
      const withTags = tagged.mock.results.map(({ value }) => value.length).filter(Boolean);
      expect(withTags).toEqual([drawing.kind === 'hline' ? 1 : 2]);
      painted.mockRestore();
      tagged.mockRestore();
      chart.release();
    }
  });

  it('keeps the price label of the crosshair off the tag of the dragged level', () => {
    chart.engine.setDrawingTool('crosshair');
    show({ ...drawingOf('hline'), price: 100 } as ChartDrawing);
    const at = chart.at(50, 100);
    // Pressed a little below the line: the label shows the price of the pointer, the tag that of the line.
    chart.press(plus(at, 0, 5));
    chart.move(plus(at, 0, 45));
    const labels: number[] = [];
    const plain = chart.inner.overlayCtx;
    chart.inner.overlayCtx = new Proxy(plain, {
      get: (target, key) => (key === 'fillRect' ? (_x: number, y: number, _w: number, h: number) => { if (h === 20) labels.push(y); } : Reflect.get(target, key)),
      set: (target, key, value) => Reflect.set(target, key, value),
    });
    const tags = vi.spyOn(chart.inner, 'buildDrawingValueTags');
    chart.inner.markDirty();
    chart.engine.flushRenderFrame();
    const { y } = tags.mock.results.flatMap(({ value }) => value).at(-1);
    chart.inner.overlayCtx = plain;
    tags.mockRestore();
    expect(labels[0] + 20 <= y - 9 || labels[0] >= y + 9).toBe(true);
  });

  it('paints a dragged drawing again when the tool is changed, and keeps it when the release was lost', () => {
    show(line());
    const at = chart.at(55, 105);
    chart.press(at);
    chart.move(plus(at, 0, 60));
    chart.engine.flushRenderFrame();
    const painted = vi.spyOn(chart.inner, 'paintDrawing');
    chart.engine.setDrawingTool('crosshair');
    chart.engine.flushRenderFrame();
    expect(painted).toHaveBeenCalled();
    painted.mockRestore();
    chart.release();
    expect(updates()).toEqual([]);

    chart.press(at);
    chart.move(plus(at, 0, 60));
    const last = held();
    chart.press(plus(at, 300, 200));
    expect(updates()).toEqual([last]);
    chart.release();
    expect(updates()).toHaveLength(1);
  });

  it('ends a drag of a drawing that is taken away', () => {
    show(line());
    const at = chart.at(50, 100);
    chart.press(at);
    chart.move(plus(at, 30, 30));
    chart.engine.setDrawings([]);
    chart.engine.flushRenderFrame();
    chart.release();
    expect([updates(), chart.inner.drawings]).toEqual([[], []]);
  });

  it('keeps the prices of a drawing that goes only sideways, to the last digit', () => {
    show(line({ startPrice: 90.05, endPrice: 110.15 }));
    const at = chart.at(50, 100.1);
    chart.press(at);
    chart.move(plus(at, barWidth * 7, 0));
    expect(held()).toMatchObject({ startIndex: 47, startPrice: 90.05, endIndex: 67, endPrice: 110.15 });
  });

  it('keeps the look of a drawing on a log scale', () => {
    chart.engine.setLogScale(true);
    show(line());
    const [from, to] = [chart.at(40, 90), chart.at(60, 110)];
    const at = chart.at(50, Math.sqrt(90 * 110));
    chart.press(at);
    chart.move(plus(at, 0, -60));
    const [start, end] = pointsOf(held()).map((point) => chart.at(...point));
    // A price is kept as it would be typed, which is less than a quarter of a pixel away.
    expect(Math.abs(start.y - (from.y - 60))).toBeLessThan(0.26);
    expect(Math.abs(end.y - (to.y - 60))).toBeLessThan(0.26);
  });

  describe('Esc during a drag', () => {
    const escape = () => {
      let taken = false;
      chart.key('keydown', { key: 'Escape', preventDefault: () => { taken = true; } });
      return taken;
    };

    it('puts the drawing back, and the chart hears nothing of it', () => {
      const drawing = line();
      show(drawing);
      const at = chart.at(50, 100);
      chart.press(at);
      chart.move(plus(at, 80, 40));
      expect(escape()).toBe(true);
      expect([held(), chart.inner.drawings]).toEqual([null, [drawing]]);
      chart.move(plus(at, 120, 40));
      chart.release();
      expect(updates()).toEqual([]);
    });

    it('leaves no undo step on Renko either', () => {
      const drawing = line();
      chart.engine.setChartType('renko');
      show(drawing);
      const [at] = holds(1);
      chart.press(at);
      chart.move(plus(at, 40, 30));
      const base = chart.inner.drawings;
      expect(held()).not.toBeNull();
      escape();
      expect(updates()).toEqual([]);
      expect([held(), chart.inner.drawings]).toEqual([null, base]);
    });

    it('is left to the page while no drawing is dragged', () => {
      show(line());
      expect(escape()).toBe(false);
    });
  });

  describe('Shift', () => {
    const shift = { shiftKey: true };

    it('moves a drawing only sideways, or only up and down', () => {
      show(line());
      const at = chart.at(50, 100);
      chart.press(at);
      chart.move(plus(at, barWidth * 6, priceHeight * 3), shift);
      expect(held()).toMatchObject({ startIndex: 46, startPrice: 90, endIndex: 66, endPrice: 110 });
      chart.move(plus(at, barWidth, priceHeight * 9), shift);
      const last = held() as Line;
      expect([last.startIndex, last.endIndex]).toEqual([40, 60]);
      expect(last.startPrice).toBeCloseTo(81, 6);
    });

    const draw = (tool: DrawingTool, from: Place, to: Point) => {
      chart.engine.setDrawingTool(tool);
      chart.press(chart.at(...from));
      chart.move(to, shift);
      chart.press(to, shift);
      return finished().at(-1)!;
    };

    it.each(['trendline', 'extendedLine', 'infoLine', 'trendAngle', 'ray', 'arrow'] as const)('%s: is level near level, and rises at 45 degrees when steeper', (tool) => {
      const start = chart.at(40, 100);
      expect(pointsOf(draw(tool, [40, 100], plus(start, barWidth * 20, 30)))).toEqual([[40, 100], [60, 100]]);
      const [, end] = pointsOf(draw(tool, [40, 100], plus(start, barWidth * 20, -barWidth * 14)));
      const place = chart.at(...end);
      expect(end[0]).toBe(57);
      expect(Math.abs(start.y - place.y - (place.x - start.x))).toBeLessThan(0.26);
    });

    it.each(['rect', 'ellipse', 'gannBox', 'fibCircles'] as const)('%s: is as wide as it is high', (tool) => {
      const start = chart.at(40, 100);
      const [, end] = pointsOf(draw(tool, [40, 100], plus(start, barWidth * 20, 60)));
      const place = chart.at(...end);
      expect(Math.abs(place.y - start.y - (place.x - start.x))).toBeLessThan(0.26);
    });

    it('keeps the base of a Parallel Channel level, and its third point free', () => {
      chart.engine.setDrawingTool('channel');
      const start = chart.at(40, 100);
      chart.press(start);
      chart.press(plus(start, barWidth * 20, 25), shift);
      chart.press(chart.at(50, 112), shift);
      expect(finished()[0]).toMatchObject({ startPrice: 100, endPrice: 100 });
      expect((finished()[0] as Extract<ChartDrawing, { kind: 'channel' }>).offset).toBeCloseTo(12, 6);
    });

    it('works on an end that is dragged too', () => {
      show(line());
      chart.press(chart.at(60, 110));
      chart.move(plus(chart.at(70, 90), 0, 20), shift);
      expect(held()).toMatchObject({ startIndex: 40, startPrice: 90, endIndex: 70, endPrice: 90 });
    });

    // The preview is the last drawing with a name of its own that is painted.
    const preview = (): ChartDrawing => {
      const painted = vi.spyOn(chart.inner, 'drawDrawingInPane');
      chart.engine.flushRenderFrame();
      const drawing = painted.mock.calls.map((call) => call[1] as ChartDrawing).filter(({ id }) => id.startsWith('preview-')).pop()!;
      painted.mockRestore();
      return drawing;
    };

    it('changes the preview at once, while the pointer stands still', () => {
      chart.engine.setDrawingTool('trendline');
      const [start, to] = [chart.at(40, 100), plus(chart.at(60, 100), 0, 30)];
      chart.press(start);
      chart.move(to);
      const end = () => (preview() as Line).endPrice;
      expect(end()).not.toBe(100);
      chart.key('keydown', { key: 'Shift', shiftKey: true });
      expect(end()).toBe(100);
      chart.key('keyup', { key: 'Shift', shiftKey: false });
      expect(end()).not.toBe(100);
    });

    it.each(['trendline', 'rect', 'fib', 'fibCircles', 'measure', 'channel'] as const)('%s: a click puts what the preview shows, with every key and magnet', (tool) => {
      for (const magnet of [null, 'weak', 'strong'] as const) {
        for (const keys of [{}, { shiftKey: true }, { ctrlKey: true }]) {
          chart.engine.setMagnet(magnet !== null, magnet ?? 'weak');
          chart.engine.setDrawingTool(tool);
          chart.press(chart.at(40, 104));
          const to = plus(chart.at(60, 109), 0, 5);
          chart.move(to, keys);
          const [, shown] = pointsOf(preview());
          chart.press(to, keys);
          const base = chart.inner.pendingChannelBase;
          const [, put] = tool === 'channel' ? [null, [base.endIndex, base.endPrice]] : pointsOf(finished().at(-1)!);
          expect(put).toEqual(shown);
          chart.engine.setDrawingTool('cursor');
        }
      }
    });
  });

  describe('the magnet', () => {
    // Every bar has a low of 70, an open of 95, a close of 105 and a high of 130.
    const priceOf = (tool: DrawingTool, at: Point, keys = {}) => {
      chart.engine.setDrawingTool(tool);
      chart.press(at, keys);
      return pointsOf(finished().at(-1)!)[0][1];
    };

    it('weak takes a point beside a price of the bar and leaves the others, strong takes every point', () => {
      const [near, far] = [plus(chart.at(50, 105), 0, 8), chart.at(50, 100)];
      chart.engine.setMagnet(true, 'weak');
      expect(priceOf('horizontalRay', near)).toBe(105);
      expect(priceOf('horizontalRay', far)).toBeCloseTo(100, 6);
      chart.engine.setMagnet(true, 'strong');
      expect(priceOf('horizontalRay', plus(far, 0, -4))).toBe(105);
      expect(priceOf('horizontalRay', plus(far, 0, 4))).toBe(95);
    });

    it.each(['ctrlKey', 'metaKey'])('is turned off or on while %s is held', (key) => {
      const at = plus(chart.at(50, 105), 0, 8);
      chart.engine.setMagnet(true, 'strong');
      expect(priceOf('hline', at, { [key]: true })).not.toBe(105);
      chart.engine.setMagnet(false, 'strong');
      expect(priceOf('hline', at, { [key]: true })).toBe(105);
      expect(priceOf('hline', at)).not.toBe(105);
    });

    it('takes the end of a line that is dragged, and never the prices of a whole drawing', () => {
      chart.engine.setMagnet(true, 'strong');
      show(line());
      chart.press(chart.at(60, 110));
      chart.move(plus(chart.at(65, 128), 0, 0));
      chart.release();
      expect(updates().at(-1)).toMatchObject({ endIndex: 65, endPrice: 130 });
      show(line());
      const at = chart.at(50, 100);
      chart.press(at);
      chart.move(plus(at, barWidth * 4, priceHeight * 3));
      const { startPrice, endPrice } = held() as Line;
      expect(startPrice).toBeCloseTo(87, 6);
      expect(endPrice).toBeCloseTo(107, 6);
    });

    it.each(ONE_POINT_KINDS.filter((kind) => kind !== 'text'))('%s: takes the point of a drawing that has only one', (kind) => {
      chart.engine.setMagnet(true, 'weak');
      show(drawingOf(kind));
      const at = holds(1)[0];
      chart.press(at);
      chart.move(plus(at, barWidth * 5, -priceHeight * 9.6));
      expect(held()).toMatchObject({ barIndex: 65, price: 105 });
    });
  });

  describe('drawing by press, drag and release', () => {
    it.each(['trendline', 'rect', 'fib', 'measure'] as const)('%s: ends where the button is released', (tool) => {
      chart.engine.setDrawingTool(tool);
      chart.press(chart.at(40, 90));
      chart.move(chart.at(55, 110));
      chart.release(chart.at(60, 112));
      expect(finished()).toHaveLength(1);
      const [start, end] = pointsOf(finished()[0]);
      expect([start[0], end[0]]).toEqual([40, 60]);
      expect(end[1]).toBeCloseTo(112, 6);
    });

    it('puts the first two points of a Parallel Channel, and the third with a click', () => {
      chart.engine.setDrawingTool('channel');
      chart.press(chart.at(40, 90));
      chart.release(chart.at(60, 110));
      expect(finished()).toEqual([]);
      chart.press(chart.at(50, 115));
      expect(finished()[0]).toMatchObject({ kind: 'channel', startIndex: 40, endIndex: 60 });
    });

    it('is not started by a click with a small move, nor by the second click', () => {
      chart.engine.setDrawingTool('trendline');
      chart.press(chart.at(40, 90));
      chart.release(plus(chart.at(40, 90), 9, 4));
      expect(finished()).toEqual([]);
      chart.press(chart.at(60, 110));
      chart.release(chart.at(80, 110));
      expect(finished()).toHaveLength(1);
      expect(finished()[0]).toMatchObject({ startIndex: 40, endIndex: 60 });
    });

    it('takes no second point from the same place, so that a double click draws nothing', () => {
      for (const tool of ['trendline', 'rect', 'channel', 'elliottImpulse'] as const) {
        chart.engine.setDrawingTool(tool);
        const at = chart.at(40, 90);
        chart.press(at);
        chart.release(at);
        chart.press(plus(at, 2, 1));
        chart.release(plus(at, 2, 1));
        expect(chart.engine.isDrawingInProgress()).toBe(true);
        expect(chart.inner.pendingChannelBase).toBeNull();
        expect(chart.inner.pendingMultiAnchors?.anchors.length ?? 1).toBe(1);
        chart.doubleClick(at);
        expect(chart.engine.isDrawingInProgress()).toBe(false);
      }
      expect(finished()).toEqual([]);
    });

    it('goes on with clicks when the button is released beside the chart', () => {
      chart.engine.setDrawingTool('trendline');
      chart.press(chart.at(40, 90));
      chart.release({ x: WIDTH - 5, y: 200 });
      expect(finished()).toEqual([]);
      chart.press(chart.at(60, 110));
      expect(finished()[0]).toMatchObject({ startIndex: 40, endIndex: 60 });
    });
  });

  it('forgets a press inside a shape when the tool or the symbol changes before the release', () => {
    for (const change of [() => chart.engine.setDrawingTool('trendline'), () => chart.engine.setSymbol({ exchange: 'NSE', symbol: 'XYZ' })]) {
      chart.engine.setDrawingTool('cursor');
      show(drawingOf('circle'));
      chart.press(chart.at(46, 94));
      change();
      chart.release(chart.at(46, 94));
    }
    expect(selections()).toEqual([]);
  });

  it('keeps the place of the first point when a click in another pane is refused', () => {
    chart.engine.setDrawingTool('trendline');
    const at = chart.at(40, 90);
    chart.press(at);
    chart.press({ x: at.x, y: HEIGHT - 70 });
    chart.press(at);
    expect(finished()).toEqual([]);
    expect(chart.inner.pendingAnchorStart).toMatchObject({ paneId: 'price', index: 40 });
  });

  it('drags the price scale while a drawing tool is chosen, and puts no point there', () => {
    chart.engine.setDrawingTool('trendline');
    const at = { x: WIDTH - 5, y: 200 };
    chart.move(at);
    expect(chart.cursor()).toBe('ns-resize');
    chart.press(at);
    chart.move(plus(at, 0, 60));
    chart.release();
    expect(chart.last('paneScaleChange')).toBeDefined();
    expect(chart.engine.isDrawingInProgress()).toBe(false);
  });

  describe('the cursor', () => {
    const over = (drawing: ChartDrawing, at: Point, selected = false) => {
      show(drawing, selected);
      chart.move(at);
      return chart.cursor();
    };

    it('says what a press does', () => {
      expect(over(line(), chart.at(50, 100))).toBe('move');
      expect(over(line(), chart.at(60, 110))).toBe('grab');
      expect(over({ ...line(), locked: true }, chart.at(50, 100))).toBe('pointer');
      expect(over(drawingOf('hline'), chart.at(30, 90))).toBe('ns-resize');
      expect(over(drawingOf('vline'), chart.at(60, 80))).toBe('ew-resize');
      expect(over(drawingOf('dateRange'), chart.at(45, 80))).toBe('ew-resize');
      expect(over(line(), chart.at(20, 80))).toBe('default');
    });

    it('is a pointer inside a filled shape, and moves it once it is selected', () => {
      expect(over(drawingOf('circle'), chart.at(46, 89))).toBe('pointer');
      expect(over(drawingOf('circle'), chart.at(46, 89), true)).toBe('move');
      // A Rectangle has no fill by itself, so inside it is the chart.
      expect(over(drawingOf('rect'), chart.at(55, 100))).toBe('default');
      expect(over(drawingOf('rect'), chart.at(55, 100), true)).toBe('move');
    });
  });
});
