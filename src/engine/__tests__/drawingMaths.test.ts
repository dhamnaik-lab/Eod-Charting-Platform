import { afterAll, describe, expect, it } from 'vitest';
import { getDrawingKindTitle } from '../DrawingMetadata';
import { buildPitchforkSegments, pitchforkSideSlots } from '../DrawingD3BGeometry';
import { normalizePositionAnchors, placePositionAnchors } from '../DrawingD3CGeometry';
import { buildChannelLines, channelOffsetAtPrice, channelOffsetThrough, rayToPaneEdge } from '../DrawingGeometry';
import { decimalsOfExchange, roundToScreen } from '../priceDecimals';
import { drawDrawing } from '../Renderer';
import { buildScaleX, buildScaleY } from '../ScaleManager';
import type { ChartDrawing, DrawingTool, OHLCBar } from '../types';
import { drawingOf, flatBars, HEIGHT, installPage, recordingContext, WIDTH, type Painting, type Point } from './engineHarness';

// What a drawing measures: the same on the screen and in its label, on a regular and on a log scale.

const page = installPage();
const bars = flatBars(120);
afterAll(() => page.uninstall());

const SCALES = [['regular', false], ['log', true]] as const;

/** A chart from 10 to 1000, so that a log scale differs much from a regular one. */
function chartOn(log: boolean, drawings: ChartDrawing[] = []) {
  const chart = page.mount(bars, drawings);
  chart.engine.setPaneScaleOverrides({ price: { min: 10, max: 1000 } });
  chart.engine.setLogScale(log);
  chart.engine.flushRenderFrame();
  const pointer = () => chart.inner.getPointerState(300, 200, WIDTH, HEIGHT);
  return {
    ...chart,
    pointer,
    /** The lines and the words of the drawing, as the chart paints them. */
    paint: (drawing: ChartDrawing, selected = false) => {
      const painting: Painting = { lines: [], areas: [] };
      const words: string[] = [];
      const context = new Proxy(recordingContext(painting), {
        get: (target, key) => (key === 'fillText' ? (text: string) => words.push(text) : Reflect.get(target, key)),
      });
      const { scaleX, renderState: { pricePane: pane }, layout } = pointer();
      drawDrawing(context, drawing, chart.inner.viewport, scaleX, pane.scaleY, layout.chartWidth, pane.plotHeight, selected, bars);
      return { ...painting, words };
    },
    draw: (tool: DrawingTool, clicks: Array<[number, number]>) => {
      chart.engine.setDrawingTool(tool);
      for (const [bar, price] of clicks) {
        const at = chart.at(bar, price);
        chart.move(at);
        chart.press(at);
        chart.release(at);
      }
      return chart.last('drawingComplete')!.drawing!;
    },
    drag: (from: Point, to: Point) => {
      chart.engine.setDrawingTool('cursor');
      chart.move(from);
      chart.press(from);
      chart.move({ x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 });
      chart.move(to);
      chart.release(to);
      return chart.last('drawingUpdate')!.drawing!;
    },
    priceAt: (at: Point): number => pointer().renderState.pricePane.scaleY.toPrice(at.y),
  };
}

/** How far a place is above or below a line that goes on in both directions. */
const offLine = (at: Point, [from, to]: Point[]) => at.y - (from.y + ((at.x - from.x) * (to.y - from.y)) / (to.x - from.x));
const slopeOf = ([from, to]: Point[]) => (to.y - from.y) / (to.x - from.x);
const place = (kind: string, more: object) => ({ ...drawingOf(kind), ...more }) as ChartDrawing;

describe.each(SCALES)('on a %s scale', (_name, log) => {
  const chart = chartOn(log);

  it('a ray and the 1x1 line of a Gann Fan go through both points, to the edge of the pane', () => {
    const points = { startIndex: 30, startPrice: 30, endIndex: 50, endPrice: 90 };
    const [start, end] = [chart.at(30, 30), chart.at(50, 90)];
    const { layout: { chartWidth } } = chart.pointer();
    const [ray] = chart.paint(place('ray', points)).lines;
    expect(offLine(end, ray)).toBeCloseTo(0, 6);
    expect(ray[1].x).toBe(chartWidth);

    const fan = chart.paint(place('gann', points)).lines.filter(([from]) => Math.abs(from.x - start.x) < 1e-6);
    const slopes = fan.map(slopeOf);
    const own = slopeOf([start, end]);
    for (const factor of [0.125, 0.25, 0.5, 1, 2, 4, 8]) {
      expect(slopes.some((slope) => Math.abs(slope / own - factor) < 1e-6)).toBe(true);
    }
  });

  it('a ray is clicked where it is painted, beyond its second point', () => {
    const drawing = place('ray', { startIndex: 30, startPrice: 30, endIndex: 50, endPrice: 90 });
    chart.engine.setDrawings([drawing]);
    const [line] = chart.paint(drawing).lines;
    const x = chart.at(65, 100).x;
    const y = line[0].y + (x - line[0].x) * slopeOf(line);
    const hit = (at: Point) => chart.inner.hitTestDrawing({ ...chart.pointer(), clampedX: at.x, localY: at.y });
    expect(hit({ x, y })?.mode).toBe('move');
    expect(hit({ x, y: y + 25 })).toBeNull();
  });

  it('the lines of a Parallel Channel are parallel, and the other one goes through the third click', () => {
    const drawing = chart.draw('channel', [[30, 30], [60, 90], [50, 200]]);
    const { lines } = chart.paint(drawing);
    expect(lines).toHaveLength(3);
    lines.forEach((line) => expect(slopeOf(line)).toBeCloseTo(slopeOf(lines[0]), 6));
    expect(Math.min(...lines.map((line) => Math.abs(offLine(chart.at(50, 200), line))))).toBeLessThan(0.3);
    expect(lines.filter((line) => Math.abs(offLine(chart.at(30, 30), line)) < 0.3)).toHaveLength(1);
  });

  it('a channel keeps its width on the screen when it, or its first point, is moved', () => {
    const drawing = place('channel', { startIndex: 40, startPrice: 60, endIndex: 80, endPrice: 90, offset: 60 });
    const widthOf = (channel: ChartDrawing) => {
      const { scaleX, renderState: { pricePane: { scaleY } } } = chart.pointer();
      const lines = buildChannelLines(channel as never, scaleX, scaleY, 1000);
      return lines.offset.start.y - lines.base.start.y;
    };
    chart.engine.setDrawings([drawing]);
    chart.engine.setSelectedDrawingId('d');
    const from = chart.at(40, 60);
    const byPoint = chart.drag(from, { x: from.x, y: from.y - 40 });
    expect(byPoint).toMatchObject({ endPrice: 90 });
    expect(Math.abs(widthOf(byPoint) - widthOf(drawing))).toBeLessThan(0.26);

    chart.engine.setDrawings([drawing]);
    const middle = { x: (from.x + chart.at(80, 90).x) / 2, y: (from.y + chart.at(80, 90).y) / 2 };
    const moved = chart.drag(middle, { x: middle.x, y: middle.y - 40 });
    expect((moved as { startPrice: number }).startPrice).toBeGreaterThan(60);
    expect(Math.abs(widthOf(moved) - widthOf(drawing))).toBeLessThan(0.26);
    if (!log) expect((moved as { offset: number }).offset).toBe(60);
  });

  it('the middle of the other line of a selected channel changes only its width', () => {
    const drawing = place('channel', { startIndex: 40, startPrice: 60, endIndex: 80, endPrice: 90, offset: 60 });
    const { scaleX, renderState: { pricePane: { scaleY } } } = chart.pointer();
    const { widthHandle, offset } = buildChannelLines(drawing as never, scaleX, scaleY, 1000);
    const hitThere = () => chart.inner.hitTestDrawing({ ...chart.pointer(), clampedX: widthHandle.x, localY: widthHandle.y })?.mode;
    chart.engine.setDrawings([drawing]);
    chart.engine.setSelectedDrawingId(null);
    expect(hitThere()).toBe('move');
    chart.engine.setSelectedDrawingId('d');
    expect(hitThere()).toBe('width');
    const to = { x: widthHandle.x + 3, y: widthHandle.y - 50 };
    const wider = chart.drag(widthHandle, to);
    expect(wider).toMatchObject({ startIndex: 40, startPrice: 60, endIndex: 80, endPrice: 90 });
    const lines = buildChannelLines(wider as never, scaleX, scaleY, 1000);
    expect(Math.abs(offLine(to, [lines.offset.start, lines.offset.end]))).toBeLessThan(0.26);
    expect(slopeOf([lines.offset.start, lines.offset.end])).toBeCloseTo(slopeOf([offset.start, offset.end]), 6);
  });

  it('the arrow of a Projection ends at the price in its label, with the percent of its own start', () => {
    const drawing = place('projection', { anchors: [{ barIndex: 20, price: 20 }, { barIndex: 40, price: 40 }, { barIndex: 60, price: 100 }] });
    const { lines, words } = chart.paint(drawing);
    const start = chart.at(60, 100);
    const arrow = lines.find(([from, to]) => Math.abs(from.x - start.x) < 1e-6 && Math.abs(from.y - start.y) < 1e-6 && to.x > from.x)!;
    // On a regular scale the same 20 rupees, on a log scale the same doubling.
    const target = log ? 200 : 120;
    expect(chart.priceAt(arrow[1])).toBeCloseTo(target, 6);
    expect(words).toContain(`Target ${target}.00 · +${log ? '100.00' : '20.00'}% · 20 bars`);
  });
});

describe('the size and the place of a position', () => {
  const chart = chartOn(false);
  const pricesOf = (drawing: ChartDrawing) => ('anchors' in drawing ? drawing.anchors.map(({ price }) => Math.round(price)) : []);

  it.each([
    ['longPosition', [90, 115], [100, 115, 90]],
    ['longPosition', [115, 90], [100, 115, 90]],
    ['longPosition', [120, 130], [100, 120, 70]],
    ['longPosition', [90, 80], [100, 120, 90]],
    ['shortPosition', [90, 115], [100, 90, 115]],
    ['shortPosition', [115, 90], [100, 90, 115]],
    ['shortPosition', [115, 130], [100, 70, 115]],
    ['longPosition', [100, 120], [100, 120, 100]],
    ['longPosition', [100, 80], [100, 100, 80]],
  ] as const)('%s with clicks at 100 and %j is %j', (kind, [first, second], prices) => {
    const drawing = chart.draw(kind, [[40, 100], [60, first], [70, second]]);
    expect(pricesOf(drawing)).toEqual(prices);
    expect('anchors' in drawing && drawing.anchors.map(({ barIndex }) => barIndex)).toEqual([40, 60, 60]);
  });

  it('a mirrored level ends in no digits that nobody typed, and a level on its side is never touched', () => {
    const at = (price: number) => ({ barIndex: 1, price });
    const pricesOfAll = (anchors: Array<{ price: number }>) => anchors.map(({ price }) => price);
    expect(pricesOfAll(placePositionAnchors('longPosition', [at(100.35), at(112.15), at(110.2)]))).toEqual([100.35, 112.15, 90.5]);
    expect(pricesOfAll(normalizePositionAnchors('longPosition', [at(100.35), at(112.15), at(90.45)]))).toEqual([100.35, 112.15, 90.45]);
    expect(pricesOfAll(normalizePositionAnchors('shortPosition', [at(100.35), at(112.15), at(90.45)]))).toEqual([100.35, 88.55, 110.25]);
  });

  it('a level that is dragged past the entry stops there, and the other keeps its price', () => {
    const position = place('longPosition', { anchors: [{ barIndex: 40, price: 400 }, { barIndex: 60, price: 600 }, { barIndex: 60, price: 300 }] });
    const dragged = (from: [number, number], to: [number, number]) => {
      chart.engine.setDrawings([position]);
      chart.engine.setSelectedDrawingId('d');
      return chart.drag(chart.at(...from), chart.at(...to));
    };
    expect(pricesOf(dragged([60, 600], [60, 350]))).toEqual([400, 400, 300]);
    expect(pricesOf(dragged([60, 300], [60, 500]))).toEqual([400, 600, 400]);
    expect(pricesOf(dragged([40, 400], [40, 700]))).toEqual([600, 600, 300]);
    expect(pricesOf(dragged([60, 600], [60, 800]))).toEqual([400, 800, 300]);
    // The two levels share their end.
    const wider = dragged([60, 300], [70, 250]);
    expect('anchors' in wider && wider.anchors.map(({ barIndex }) => barIndex)).toEqual([40, 70, 70]);
  });

  it('the label shows the quantity and the money only once the user has set them', () => {
    const position = place('longPosition', { anchors: [{ barIndex: 40, price: 400 }, { barIndex: 60, price: 600 }, { barIndex: 60, price: 300 }] });
    expect(chart.paint(position).words).toEqual(['Target 600.00  +50.00%', 'LONG · Entry 400.00 · R:R 2.00', 'Stop 300.00  -25.00%']);
    const sized = { ...position, toolSettings: { position: { accountSize: 100000, risk: 1, riskUnit: 'percent' } } } as ChartDrawing;
    expect(chart.paint(sized).words).toEqual(['Target 600.00  +50.00% · +₹2,000', 'LONG · Entry 400.00 · Qty 10 · R:R 2.00', 'Stop 300.00  -25.00% · -₹1,000']);
  });
});

it('the label of a Regression Trend tells how far its bands are from the middle', () => {
  const chart = chartOn(false);
  const wave = bars.map((bar, index) => ({ ...bar, close: index % 2 ? 105 : 95 }));
  chart.engine.loadBars(wave);
  chart.engine.flushRenderFrame();
  const { scaleX, renderState: { pricePane: { scaleY } } } = chart.pointer();
  const painting: Painting = { lines: [], areas: [] };
  const words: string[] = [];
  const context = new Proxy(recordingContext(painting), { get: (target, key) => (key === 'fillText' ? (text: string) => words.push(text) : Reflect.get(target, key)) });
  drawDrawing(context, place('regressionTrend', { startIndex: 30, endIndex: 69 }), chart.inner.viewport, scaleX, scaleY, 1000, 700, false, wave);
  const heights = painting.lines.filter((line) => line.length === 2).map(([from]) => scaleY.toPrice(from.y)).sort((a, b) => a - b);
  expect(words[0]).toContain(`2σ ${((heights.at(-1)! - heights[0]) / 2).toFixed(2)} `);
});

describe('pitchforks', () => {
  const points = [{ x: 0, y: 100 }, { x: 40, y: 20 }, { x: 80, y: 80 }];
  const startsOf = (kind: Parameters<typeof buildPitchforkSegments>[0]) => buildPitchforkSegments(kind, points, 400, false, false).map(({ start }) => start);

  it('the median of a Schiff starts half way in price, that of a Modified Schiff half way in price and time', () => {
    const titled = (title: string) => (['schiffPitchfork', 'modifiedSchiffPitchfork'] as const).find((kind) => getDrawingKindTitle(kind) === title)!;
    expect(startsOf('andrewsPitchfork')[0]).toEqual({ x: 0, y: 100 });
    expect(startsOf(titled('Schiff Pitchfork'))[0]).toEqual({ x: 0, y: 60 });
    expect(startsOf(titled('Modified Schiff Pitchfork'))[0]).toEqual({ x: 20, y: 60 });
  });

  it.each(['andrewsPitchfork', 'schiffPitchfork', 'modifiedSchiffPitchfork', 'insidePitchfork'] as const)('%s has three parallel lines', (kind) => {
    const slopes = buildPitchforkSegments(kind, points, 400).map(({ start, end }) => slopeOf([start, end]));
    slopes.forEach((slope) => expect(slope).toBeCloseTo(slopes[0], 9));
  });

  it('the median of an Inside Pitchfork goes from the middle of the first two points through the third', () => {
    const [median, first, second] = buildPitchforkSegments('insidePitchfork', points, 400, false, false);
    expect(median.start).toEqual({ x: 20, y: 60 });
    expect(offLine(points[2], [median.start, median.end])).toBeCloseTo(0, 9);
    expect([first.start, second.start]).toEqual(points.slice(0, 2));
    expect(pitchforkSideSlots('insidePitchfork', points)).toEqual(['lower', 'upper']);
  });
});

describe('the decimals of an instrument', () => {
  const barAt = (price: number): OHLCBar => ({ date: '2026-01-01', timestamp: 1, open: price, high: price, low: price, close: price, volume: 1 });

  it('come from its exchange, and not from bars that were adjusted or made into bricks', () => {
    expect(['NSE', 'NSE_INDEX', 'BSE', 'BSE_INDEX', 'NFO', 'BFO', 'MCX', 'CDS', 'OTHER'].map(decimalsOfExchange)).toEqual([2, 2, 2, 2, 2, 2, 2, 4, undefined]);
    // A database keeps an adjusted price with four decimals.
    const chart = page.mount(bars.map((bar) => ({ ...bar, close: 104.8317 })));
    const { renderState: { panes } } = chart.inner.getPointerState(300, 200, WIDTH, HEIGHT);
    expect(panes.map(({ id, scaleY }: { id: string; scaleY: { decimals?: number } }) => [id, scaleY.decimals])).toEqual([['price', 2], ['rsi', undefined]]);
  });

  it('a label shows them for a price above 10,000 and for a currency pair', () => {
    const scaleX = buildScaleX({ startIndex: 0, endIndex: 100 }, 1000);
    const measured = (low: number, high: number, decimals: number) => {
      const words: string[] = [];
      const context = new Proxy(recordingContext(), { get: (target, key) => (key === 'fillText' ? (text: string) => words.push(text) : Reflect.get(target, key)) });
      const scaleY = { ...buildScaleY([barAt(low), barAt(high)], 0, 1, 400), decimals };
      for (const kind of ['measure', 'infoLine', 'priceRange']) {
        drawDrawing(context, place(kind, { startIndex: 10, startPrice: low, endIndex: 20, endPrice: high }), { startIndex: 0, endIndex: 100 }, scaleX, scaleY, 1000, 400, false, []);
      }
      return words;
    };
    expect(measured(24850.35, 24900.4, 2)).toEqual([
      '+50.05 (+0.20%) • +10 bars',
      '24,850.35 → 24,900.40 · +50.05 (+0.20%) · 10 bars',
      '24,850.35 – 24,900.40 · Δ 50.05 (0.20%)',
    ]);
    expect(measured(83.2475, 83.35, 4)[0]).toBe('+0.1025 (+0.12%) • +10 bars');
  });
});

describe('the geometry behind them', () => {
  const scaleX = { toPixel: (bar: number) => bar * 10 };

  it('a ray with both points on one bar counts the second as one bar further, as after a change to a longer time frame', () => {
    expect(rayToPaneEdge({ x: 50, y: 200 }, { x: 50, y: 200 }, scaleX, 1000)?.end).toEqual({ x: 1000, y: 200 });
    expect(rayToPaneEdge({ x: 50, y: 200 }, { x: 50, y: 210 }, scaleX, 1000)?.end).toEqual({ x: 1000, y: 1150 });
    expect(rayToPaneEdge({ x: 100, y: 200 }, { x: 50, y: 300 }, scaleX, 1000)?.end).toEqual({ x: 0, y: 400 });
  });

  it('a ray that begins past the edge is not drawn', () => {
    expect(rayToPaneEdge({ x: 1100, y: 200 }, { x: 1200, y: 300 }, scaleX, 1000)).toBeNull();
  });

  it('the offset of a channel is a clean number', () => {
    const scaleY = buildScaleY([], 0, 0, 731, 0.05, 0.05, [], { min: 23000, max: 26000 });
    const base = { startIndex: 3, startPrice: 24850.35, endIndex: 40, endPrice: 25010.1 };
    const at = { x: scaleX.toPixel(3), y: scaleY.toPixel(24900.35) };
    expect(channelOffsetThrough(base, at, scaleX, { ...scaleY, decimals: 2 })).toBe(50);
    // One that was typed is not rounded when the channel is moved.
    expect(channelOffsetAtPrice({ ...base, offset: 50.1234 }, 24851.2, scaleY)).toBe(50.1234);
  });

  it.each([
    // The height of the pane, the least and the greatest price, the decimals, a price, and what is kept of it.
    [400, 23000, 26000, 2, 24850.350001234, 24850.35],
    [400, 23000, 26000, undefined, 24850.350001234, 24850],
    [400, 0.8, 0.9, 2, 0.845612345, 0.8456],
    [400, 83, 84, 4, 83.24761234, 83.2476],
    [120, 0, 100, undefined, 62.3456789, 62.3],
  ])('a price of a pane %i high, from %d to %d with %s decimals, is kept as it would be typed', (height, min, max, decimals, price, kept) => {
    for (const log of [false, true]) {
      const scaleY = { ...buildScaleY([], 0, 0, height, 0, 0, [], { min, max }, log), decimals };
      expect(roundToScreen(price, scaleY)).toBe(kept);
      expect(Math.abs(scaleY.toPixel(kept) - scaleY.toPixel(price))).toBeLessThan(0.26);
    }
  });

  it('a click keeps a price as it would be typed, and the magnet the price of the bar', () => {
    const chart = page.mount(bars.map((bar) => ({ ...bar, high: 130.123456 })));
    chart.engine.setDrawingTool('hline');
    const at = { ...chart.at(60, 101.23456789) };
    chart.press(at);
    expect(chart.last('drawingComplete')?.drawing).toMatchObject({ price: 101.23 });
    chart.engine.setDrawingTool('hline');
    chart.engine.setMagnet(true, 'weak');
    chart.press(chart.at(60, 130));
    expect(chart.last('drawingComplete')?.drawing).toMatchObject({ price: 130.123456 });
  });

  it('a Date Range over a million bars is drawn', () => {
    const many = Array.from({ length: 1_000_000 }, (): OHLCBar => bars[0]);
    const scaleY = buildScaleY(bars, 0, 10, 400);
    const draw = () => drawDrawing(
      recordingContext(), place('dateRange', { startIndex: 0, endIndex: many.length - 1 }), { startIndex: 0, endIndex: many.length },
      buildScaleX({ startIndex: 0, endIndex: many.length }, 1000), scaleY, 1000, 400, false, many,
    );
    expect(draw).not.toThrow();
  });
});
