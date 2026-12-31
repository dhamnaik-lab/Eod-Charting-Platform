import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isFibonacciToolKind } from '../DrawingFibonacciContracts';
import { getDrawingStyleSchemas } from '../DrawingStyleSchema';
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
function compare(chart: ReturnType<typeof page.mount>, drawing: ChartDrawing, selected: boolean) {
  chart.engine.setDrawings([drawing]);
  chart.engine.setSelectedDrawingId(selected ? 'd' : null);
  const pointer = chart.inner.getPointerState(300, 200, WIDTH, HEIGHT);
  const { scaleX, renderState: { pricePane: pane }, layout: { chartWidth } } = pointer;
  const painting: Painting = { lines: [], areas: [] };
  drawDrawing(recordingContext(painting), drawing, chart.inner.viewport, scaleX, pane.scaleY, chartWidth, pane.plotHeight, selected, bars);
  const points = 'anchors' in drawing ? drawing.anchors.map((anchor) => chart.at(anchor.barIndex, anchor.price)) : [];
  const lines = painting.lines.filter((path) => WITH_LABEL.has(drawing.kind) || !isLabel(path));
  // The colours between the levels of a Fibonacci tool cover a great part of the chart. Its lines take the click.
  const areas = isFibonacciToolKind(drawing.kind) ? [] : painting.areas.filter((path) => !isLabel(path));
  const missed: string[] = [];
  const extra: string[] = [];
  for (let x = 5; x < chartWidth; x += 11) {
    for (let y = 5; y < pane.plotHeight; y += 11) {
      const at = { x, y };
      const near = toLines(at, lines);
      const inside = areas.some((area) => within(at, area));
      const hit = chart.inner.hitTestDrawing({ ...pointer, clampedX: x, localY: y });
      if (!hit && (near <= 4 || inside)) missed.push(`${x},${y}`);
      if (hit && !painting.areas.some((area) => within(at, area)) && Math.min(near, toLines(at, painting.areas), ...points.map((point) => Math.hypot(point.x - x, point.y - y))) > 12) extra.push(`${x},${y}`);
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
  });

  // Every second line of the settings window is put out. What is not painted takes no click.
  it.each(getDrawingStyleSchemas().filter(({ kind, lines }) => lines.length > 1 && !kind.endsWith('Pattern')))('$kind: a line that is hidden takes no click', ({ kind, lines }) => {
    const hidden = Object.fromEntries(lines.filter((_, index) => index % 2 === 1).map(({ id }) => [id, { visible: false }]));
    const drawing = { ...drawingOf(kind), presentation: { lines: hidden } } as ChartDrawing;
    expect(compare(chart, drawing, false).extra).toEqual([]);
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
