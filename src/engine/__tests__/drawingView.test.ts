import { describe, expect, it } from 'vitest';
import { DRAWING_TOOL_META_BY_ID } from '@/components/ChartToolDock';
import { drawingSupportsExtension } from '../DrawingCapabilities';
import { isDrawingInView } from '../drawingView';
import { drawDrawing } from '../Renderer';
import { buildScaleX, buildScaleY } from '../ScaleManager';
import type { ChartDrawing } from '../types';
import { drawingOf, flatBars, recordingContext, type Painting, type Point } from './engineHarness';

const KINDS = [...DRAWING_TOOL_META_BY_ID.keys()].filter((kind) => kind !== 'cursor' && kind !== 'crosshair');
const BARS = flatBars(120);
const [WIDTH, HEIGHT] = [900, 420];

const scalesAt = (firstBar: number, count: number, min: number, max: number, isLog: boolean) => {
  const viewport = { startIndex: firstBar, endIndex: firstBar + count };
  return { viewport, x: buildScaleX(viewport, WIDTH), y: buildScaleY(BARS, 0, BARS.length - 1, HEIGHT, 0, 0, [], { min, max }, isLog) };
};
type Scales = ReturnType<typeof scalesAt>;

/** Whether a line, an area or a text is painted anywhere on the pane. */
function isSeen(drawing: ChartDrawing, { viewport, x, y }: Scales, selected: boolean): boolean {
  const painting: Painting = { lines: [], areas: [] };
  const context = recordingContext(painting);
  const texts: Point[][] = [];
  const withTexts = new Proxy(context, {
    get: (target, key) => (key === 'fillText'
      ? (text: string, left: number, top: number) => texts.push([{ x: left - text.length * 8, y: top - 16 }, { x: left + text.length * 8, y: top + 16 }])
      : Reflect.get(target, key)),
  });
  drawDrawing(withTexts, drawing, viewport, x, y, WIDTH, HEIGHT, selected, BARS);
  const pieces = [...painting.lines, ...painting.areas].flatMap((path) => path.slice(1).map((point, index) => [path[index], point]));
  return [...pieces, ...texts].some(([a, b]) =>
    Math.max(a.x, b.x) > 0.5 && Math.min(a.x, b.x) < WIDTH - 0.5 && Math.max(a.y, b.y) > 0.5 && Math.min(a.y, b.y) < HEIGHT - 0.5);
}

/** The place of the first bar, how many bars, and the prices of the pane. The drawings are at bars 40 to 100 and prices 85 to 120. */
const VIEWS: Scales[] = [];
for (const [firstBar, count] of [[-900, 120], [-140, 120], [-60, 90], [30, 60], [105, 60], [130, 120], [1500, 300], [70, 6]]) {
  for (const [min, max] of [[80, 125], [2, 30], [118, 124], [126, 140], [900, 1000], [60, 4000]]) {
    for (const isLog of [false, true]) VIEWS.push(scalesAt(firstBar, count, min, max, isLog));
  }
}

const variantsOf = (kind: string): ChartDrawing[] => {
  const plain = drawingOf(kind);
  const variants = [plain, { ...plain, lineWidth: 8 }];
  if (drawingSupportsExtension(plain.kind)) {
    variants.push({ ...plain, extendLeft: true }, { ...plain, extendRight: true }, { ...plain, extendLeft: true, extendRight: true });
  }
  if (kind === 'text') {
    const note = plain as Extract<ChartDrawing, { kind: 'text' }>;
    variants.push({ ...note, text: 'A long note about the week. '.repeat(12) }, { ...note, text: 'a\n'.repeat(40), fontSize: 40 }, { ...note, width: 700, height: 300 });
  }
  return variants as ChartDrawing[];
};

describe('a drawing outside of the chart', () => {
  it.each(KINDS)('%s: is left out only where nothing of it can be seen', (kind) => {
    const wronglyLeftOut: string[] = [];
    for (const drawing of variantsOf(kind)) {
      for (const view of VIEWS) {
        if (isDrawingInView(drawing, view.x, view.y, WIDTH, HEIGHT)) continue;
        if ([false, true].some((selected) => isSeen(drawing, view, selected))) wronglyLeftOut.push(`bars from ${view.viewport.startIndex}, 100 at ${Math.round(view.y.toPixel(100))}, ${Object.keys(drawing).slice(-2)}`);
      }
    }
    expect(wronglyLeftOut).toEqual([]);
  });

  it('is left out far to the left, to the right, above and below, when it has an end there', () => {
    const [left, right, above, below] = [scalesAt(1500, 100, 80, 125, false), scalesAt(-900, 100, 80, 125, false), scalesAt(40, 60, 1, 5, false), scalesAt(40, 60, 900, 905, false)];
    const leftOut = (view: Scales) => KINDS.filter((kind) => !isDrawingInView(drawingOf(kind), view.x, view.y, WIDTH, HEIGHT));
    expect(leftOut(left)).toEqual(expect.arrayContaining(['trendline', 'rect', 'channel', 'regressionTrend', 'text', 'xabcdPattern', 'longPosition']));
    // The levels of a Fib Retracement go on to the right edge.
    expect(leftOut(right).filter((kind) => !leftOut(left).includes(kind))).toEqual(['fib']);
    expect(leftOut(above)).toEqual(expect.arrayContaining(['trendline', 'rect', 'channel', 'text', 'xabcdPattern', 'longPosition']));
    expect(leftOut(below)).toEqual(leftOut(above));
    // These go on to the edge of the chart, or have levels far from their points.
    for (const kind of ['hline', 'vline', 'crossLine', 'horizontalRay', 'ray', 'extendedLine', 'pitchfork', 'gann', 'fibExtension', 'priceRange']) {
      expect([left, right, above, below].flatMap(leftOut), kind).not.toContain(kind);
    }
  });

  // Before, the labels of its levels were left at the edge of the chart.
  it('leaves no label behind at the edge of the chart', () => {
    const views = [scalesAt(1500, 100, 80, 125, false), scalesAt(-900, 100, 80, 125, false), scalesAt(110, 100, 80, 125, false)];
    const ends = KINDS.filter((kind) => ['fib', 'fibChannel', 'fibWedge', 'fibArcs', 'fibCircles', 'trendFibExtension', 'projection', 'measure', 'trendAngle'].includes(kind));
    expect(ends).toHaveLength(9);
    for (const kind of ends) {
      const drawing = drawingOf(kind);
      const isLeftOf = kind === 'fibWedge' || kind === 'fibArcs' || kind === 'fibCircles' ? views.slice(0, 2) : views;
      expect(isLeftOf.map((view) => isSeen({ ...drawing, extendLeft: false, extendRight: false } as ChartDrawing, view, false)), kind).toEqual(isLeftOf.map(() => false));
    }
  });

  it('is painted when a place of it is no number', () => {
    const view = scalesAt(0, 100, 80, 125, false);
    expect(isDrawingInView({ ...drawingOf('trendline'), startPrice: Number.NaN } as ChartDrawing, view.x, view.y, WIDTH, HEIGHT)).toBe(true);
  });
});
