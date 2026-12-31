import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isFibonacciToolKind } from '../DrawingFibonacciContracts';
import { getDrawingStyleSchema, getDrawingStyleSchemas, resolveOwnLine } from '../DrawingStyleSchema';
import { drawDrawing } from '../Renderer';
import type { ChartDrawing } from '../types';
import { drawingOf, flatBars, HEIGHT, installPage, recordingContext, WIDTH, type Painting, type Point } from './engineHarness';

const page = installPage();
const bars = flatBars(120);

const toSegment = (p: Point, a: Point, b: Point) => {
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const part = dx || dy ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy))) : 0;
  return Math.hypot(p.x - a.x - part * dx, p.y - a.y - part * dy);
};
const toLines = (p: Point, lines: Point[][]) => Math.min(Infinity, ...lines.flatMap((line) => line.slice(1).map((end, i) => toSegment(p, line[i], end))));
const within = (p: Point, area: Point[]) => area.reduce((inside, b, i) => {
  const a = area[(i || area.length) - 1];
  return (a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x ? !inside : inside;
}, false);

/** The names and numbers beside a shape, and the dots on its points: small closed shapes. */
const isLabel = (path: Point[]) => {
  const heights = path.map(({ y }) => y);
  return String(Object.values(path[0])) === String(Object.values(path.at(-1)!)) && Math.max(...heights) - Math.min(...heights) <= 34;
};
/** Labels that can be clicked as the line can. */
const WITH_LABEL = new Set(['infoLine', 'trendAngle', 'measure']);

/**
 * Every place that is painted, and every place that takes a click, on a grid over the pane.
 * `missed` can be seen and takes no click, `extra` takes a click and is empty.
 */
function compare(chart: ReturnType<typeof page.mount>, drawing: ChartDrawing, selected: boolean, step = 11) {
  chart.engine.setDrawings([drawing]);
  chart.engine.setSelectedDrawingId(selected ? 'd' : null);
  const pointer = chart.inner.getPointerState(300, 200, WIDTH, HEIGHT);
  const { scaleX, renderState: { pricePane: pane }, layout: { chartWidth } } = pointer;
  const painting: Painting = { lines: [], areas: [] };
  drawDrawing(recordingContext(painting), drawing, chart.inner.viewport, scaleX, pane.scaleY, chartWidth, pane.plotHeight, selected, bars);
  const points = selected && 'anchors' in drawing ? drawing.anchors.map((anchor) => chart.at(anchor.barIndex, anchor.price)) : [];
  const lines = painting.lines.filter((path) => WITH_LABEL.has(drawing.kind) || !isLabel(path));
  // The colours between the levels of a Fibonacci tool cover a great part of the chart. Its lines take the click.
  const areas = isFibonacciToolKind(drawing.kind) ? [] : painting.areas.filter((path) => !isLabel(path));
  const missed: string[] = [];
  const extra: string[] = [];
  for (let x = 5; x < chartWidth; x += step) {
    for (let y = 5; y < pane.plotHeight; y += step) {
      const at = { x, y };
      const near = toLines(at, lines);
      const inside = areas.some((area) => within(at, area));
      const hit = chart.inner.hitTestDrawing({ ...pointer, clampedX: x, localY: y });
      if (!hit && (near <= 4 || inside)) missed.push(`${x},${y}`);
      if (hit && !painting.areas.some((area) => within(at, area)) && Math.min(near, toLines(at, painting.lines), toLines(at, painting.areas), ...points.map((point) => Math.hypot(point.x - x, point.y - y))) > 12) extra.push(`${x},${y}`);
    }
  }
  return { missed, extra };
}

describe('where a drawing can be clicked', () => {
  let chart: ReturnType<typeof page.mount>;
  beforeAll(() => { chart = page.mount(bars); });
  afterAll(() => page.uninstall());

  it.each(getDrawingStyleSchemas().map(({ kind }) => kind))('%s: where it is seen, and nowhere else', (kind) => {
    const plain = compare(chart, drawingOf(kind), false);
    const selected = compare(chart, drawingOf(kind), true);
    expect([plain.missed, selected.missed]).toEqual([[], []]);
    // The letters of a Text are not kept by the canvas of this test. A selected Gann Box can be moved
    // from the empty places between its lines too.
    if (kind !== 'text') expect(plain.extra).toEqual([]);
    if (kind !== 'text' && kind !== 'gannBox') expect(selected.extra).toEqual([]);
    // A Fib Spiral has thousands of short lines. With all tests at once it needs more than 5 seconds.
  }, 20_000);

  // Lines that are straight on the screen only when they are worked out there.
  it.each(['ray', 'gann', 'channel', 'trendline', 'extendedLine', 'projection', 'insidePitchfork', 'longPosition'])('%s: also on a log scale', (kind) => {
    chart.engine.setPaneScaleOverrides({ price: { min: 20, max: 400 } });
    chart.engine.setLogScale(true);
    try {
      for (const selected of [false, true]) expect(compare(chart, drawingOf(kind), selected)).toEqual({ missed: [], extra: [] });
    } finally {
      chart.engine.setLogScale(false);
      chart.engine.setPaneScaleOverrides({});
    }
  }, 20_000);

  it('is not a point that is not painted, beside all else of the drawing', () => {
    const hidden = (lines: string[], fill: string) => ({ lines: Object.fromEntries(lines.map((id) => [id, { visible: false }])), fills: { [fill]: { visible: false } } });
    const grid = [0.25, 0.5, 0.75].map((level) => `grid:${level}`);
    for (const drawing of [
      { ...drawingOf('regressionTrend'), presentation: hidden(['basis'], 'channel') },
      { ...drawingOf('channel'), offset: 25, presentation: hidden(['base'], 'channel') },
      { ...drawingOf('gannBox'), presentation: hidden(['border', 'diagonals'], 'box') },
      { ...drawingOf('gannBox'), presentation: hidden(grid, 'box') },
      { ...drawingOf('rotatedRect'), anchors: [{ barIndex: 23, price: 102 }, { barIndex: 49, price: 84 }, { barIndex: 88, price: 121 }] },
    ]) expect(compare(chart, drawing as ChartDrawing, false), drawing.kind).toEqual({ missed: [], extra: [] });
  });

  it('changes a line by its end, and a channel by its corner, also before they are selected', () => {
    for (const [kind, bar, price] of [['trendline', 45, 88], ['channel', 65, 112], ['rect', 45, 88], ['flatChannel', 40, 85], ['longPosition', 40, 95]] as const) {
      chart.engine.setDrawings([drawingOf(kind)]);
      chart.engine.setSelectedDrawingId(null);
      const pointer = chart.inner.getPointerState(300, 200, WIDTH, HEIGHT);
      const { x, y } = chart.at(bar, price);
      expect(chart.inner.hitTestDrawing({ ...pointer, clampedX: x, localY: y })?.mode, kind).toMatch(/^(start|end|anchor)$/);
    }
  });

  // What is put out in the settings window is not painted, and takes no click.
  it.each(getDrawingStyleSchemas().filter(({ kind }) => kind !== 'text' && !kind.endsWith('Pattern')))('$kind: a line or a fill that is hidden takes no click', ({ kind, lines, fills }) => {
    const hide = (slots: ReadonlyArray<{ id: string }>) => Object.fromEntries(slots.map(({ id }) => [id, { visible: false }]));
    const presentations = [
      { lines: hide(lines.filter((_, index) => index % 2 === 1)) },
      { lines: hide(lines) },
      { fills: hide(fills) },
      { lines: hide(lines), fills: hide(fills) },
    ];
    for (const presentation of presentations) {
      const drawing = { ...drawingOf(kind), presentation } as ChartDrawing;
      expect(compare(chart, drawing, false, 22), JSON.stringify(presentation)).toEqual({ missed: [], extra: [] });
      // Selected, a shape can be moved from its inside also without a fill.
      if (fills.length === 0) expect(compare(chart, drawing, true, 22).extra, JSON.stringify(presentation)).toEqual([]);
    }
  });

  it.each(getDrawingStyleSchemas())('$kind: can still be selected when all of it is hidden', ({ kind, lines, fills }) => {
    const hide = (slots: ReadonlyArray<{ id: string }>) => Object.fromEntries(slots.map(({ id }) => [id, { visible: false }]));
    const drawing = { ...drawingOf(kind), presentation: { lines: hide(lines), fills: hide(fills) } } as ChartDrawing;
    // The settings window has a row for each level, the stored list can have more of them.
    const settings = drawing.toolSettings?.fibonacci;
    if (settings && 'levels' in settings) settings.levels.forEach((level) => { level.enabled = false; });
    chart.engine.setDrawings([drawing]);
    chart.engine.setSelectedDrawingId(null);
    const pointer = chart.inner.getPointerState(300, 200, WIDTH, HEIGHT);
    const found = Array.from({ length: 110 * 50 }, (_, index) => ({ clampedX: 5 + (index % 110) * 10, localY: 5 + Math.floor(index / 110) * 10 }))
      .some((place) => chart.inner.hitTestDrawing({ ...pointer, ...place }));
    expect(found).toBe(true);
  });

  it('follows a flat Ellipse, and a Parallel Channel on a log scale', () => {
    expect(compare(chart, { ...drawingOf('ellipse'), startIndex: 20, startPrice: 99, endIndex: 80, endPrice: 102 } as ChartDrawing, false)).toEqual({ missed: [], extra: [] });
    chart.engine.setLogScale(true);
    const channel = { ...drawingOf('channel'), startIndex: 20, startPrice: 72, endIndex: 60, endPrice: 76, offset: 48 } as ChartDrawing;
    expect(compare(chart, channel, false)).toEqual({ missed: [], extra: [] });
    chart.engine.setLogScale(false);
  });

  it('takes a Date Range without a border by the dots that are painted, not at its prices', () => {
    const chart = page.mount(bars);
    const drawing = { ...drawingOf('dateRange'), presentation: { lines: { primary: { visible: false } } } } as Extract<ChartDrawing, { kind: 'dateRange' }>;
    chart.engine.setDrawings([drawing]);
    chart.engine.setSelectedDrawingId('d');
    const pointer = chart.inner.getPointerState(300, 200, WIDTH, HEIGHT);
    const middle = pointer.renderState.pricePane.plotHeight / 2;
    const [start, end] = [chart.at(drawing.startIndex, drawing.startPrice), chart.at(drawing.endIndex, drawing.endPrice)];
    const mode = (x: number, y: number) => chart.inner.hitTestDrawing({ ...pointer, clampedX: x, localY: y })?.mode;
    expect(Math.abs(start.y - middle)).toBeGreaterThan(20);
    expect([mode(start.x - 5, middle), mode(end.x + 5, middle)]).toEqual(['start', 'end']);
    expect([mode(start.x - 5, start.y), mode(start.x + 5, start.y)]).toEqual([undefined, 'move']);
  });

  it('can be lost for no tool that is only a line: its least opacity can still be seen', () => {
    for (const kind of ['hline', 'vline', 'trendline', 'horizontalRay', 'arrow', 'arrowUp', 'infoLine'] as const) {
      const drawing = { ...drawingOf(kind), presentation: { lines: { [getDrawingStyleSchema(kind).lines[0].id]: { opacity: 0 } } } } as ChartDrawing;
      expect(resolveOwnLine(drawing), kind).toEqual({ visible: true, opacity: 0.05 });
    }
  });

  it('does not fail on a drawing that was saved without its points', () => {
    for (const { kind } of getDrawingStyleSchemas()) {
      const drawing = drawingOf(kind);
      if (!('anchors' in drawing)) continue;
      for (const count of [0, 1, 2]) {
        chart.engine.setDrawings([{ ...drawing, anchors: drawing.anchors.slice(0, count) } as ChartDrawing]);
        expect(() => chart.engine.pickDrawingAt(400, 300)).not.toThrow();
      }
    }
  });

  it('takes the line of a drawing below a filled shape, and the shape beside it', () => {
    const line = { ...drawingOf('trendline'), id: 'line' } as ChartDrawing;
    const circle = { ...drawingOf('circle'), id: 'circle' } as ChartDrawing;
    chart.engine.setDrawings([line, circle]);
    const pick = (bar: number, price: number) => chart.engine.pickDrawingAt(chart.at(bar, price).x, chart.at(bar, price).y)?.id;
    for (const selected of [null, 'circle']) {
      chart.engine.setSelectedDrawingId(selected);
      expect([pick(55, 100), pick(46, 94)]).toEqual(['line', 'circle']);
    }
  });
});
