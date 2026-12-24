import { describe, expect, it } from 'vitest';
import { getXabcdRatios, limitPatternShift } from '../DrawingPatternGeometry';
import { drawDrawing } from '../Renderer';
import type { ChartDrawing, ScaleX, ScaleY, Viewport } from '../types';

// Advanced Charting plan, step 0.5: the "Ratio Labels" style of an XABCD drawing was offered in
// the style list, but nothing drew it.

const points = (prices: number[]) => prices.map((price, index) => ({ x: index * 100, y: 1_000 - price }));
const anchors = (prices: number[]) => prices.map((price, index) => ({ barIndex: index * 10, price }));
const ratiosOf = (prices: number[]) => getXabcdRatios(anchors(prices), points(prices))
  .map(({ label, value }) => [label, Number(value.toFixed(3))]);

/** Draws one drawing and returns the texts and the strokes that reached the canvas. */
function draw(drawing: ChartDrawing) {
  const texts: Array<{ text: string; x: number; y: number; color: string; font: string; alpha: number }> = [];
  const strokes: Array<{ color: string; width: number; dash: number[]; path: number[][] }> = [];
  const state = { globalAlpha: 1, fillStyle: '', strokeStyle: '', lineWidth: 1, font: '', dash: [] as number[] };
  const stack: (typeof state)[] = [];
  let path: number[][] = [];
  const own: Record<string | symbol, unknown> = {
    save: () => stack.push({ ...state }),
    restore: () => Object.assign(state, stack.pop()),
    setLineDash: (dash: number[]) => { state.dash = dash; },
    measureText: (text: string) => ({ width: text.length * 6 }),
    beginPath: () => { path = []; },
    moveTo: (x: number, y: number) => path.push([x, y]),
    lineTo: (x: number, y: number) => path.push([x, y]),
    stroke: () => strokes.push({ color: state.strokeStyle, width: state.lineWidth, dash: state.dash, path }),
    fillText: (text: string, x: number, y: number) => texts.push({ text, x, y, color: state.fillStyle, font: state.font, alpha: state.globalAlpha }),
  };
  const ctx = new Proxy(own, {
    get: (target, key) => (key in target ? target[key] : key in state ? state[key as keyof typeof state] : () => undefined),
    set: (_target, key, value) => {
      Object.assign(state, { [key]: value });
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
  drawDrawing(
    ctx, drawing, { startIndex: 0, endIndex: 60 } as Viewport,
    { toPixel: (index: number) => index * 10 } as ScaleX, { toPixel: (price: number) => 1_000 - price } as ScaleY,
    800, 1_000,
  );
  return { ratios: texts.filter((entry) => entry.text.includes('/')), texts, strokes };
}

const xabcd = (prices: number[], extra: Partial<ChartDrawing> = {}) => ({
  id: 'x', kind: 'xabcdPattern', color: '#20d18b', lineWidth: 1.4, lineStyle: 'solid', locked: false,
  anchors: anchors(prices), ...extra,
}) as ChartDrawing;

describe('XABCD ratios', () => {
  it('compares AB with XA, BC with AB, CD with BC and AD with XA', () => {
    // XA 200, AB 100, BC 50, CD 125, AD 175.
    expect(ratiosOf([100, 300, 200, 250, 125])).toEqual([['AB/XA', 0.5], ['BC/AB', 0.5], ['CD/BC', 2.5], ['AD/XA', 0.875]]);
    // The same shape turned over gives the same ratios.
    expect(ratiosOf([300, 100, 200, 150, 275])).toEqual([['AB/XA', 0.5], ['BC/AB', 0.5], ['CD/BC', 2.5], ['AD/XA', 0.875]]);
  });

  it('leaves out a ratio with a leg of no height, and never divides by zero', () => {
    expect(ratiosOf([100, 100, 80, 90, 70])).toEqual([['BC/AB', 0.5], ['CD/BC', 2]]);
    expect(ratiosOf([100, 200, 200, 150, 120])).toEqual([['CD/BC', 0.6], ['AD/XA', 0.8]]);
    expect(ratiosOf([100, 100, 100, 100, 100])).toEqual([]);
  });

  it('shows a ratio while drawing only when its last point is placed', () => {
    const prices = [100, 300, 200, 200, 200];
    const waiting = points(prices).map((point, index) => (index > 2 ? points(prices)[2] : point));
    expect(getXabcdRatios(anchors(prices), waiting).map((ratio) => ratio.label)).toEqual(['AB/XA']);
  });

  it('draws the four labels, each in the middle of its line, with the Ratio Labels style', () => {
    const ratios = { color: '#ff8800', lineWidth: 3, lineStyle: 'dashed', opacity: 0.5, visible: true } as const;
    const { ratios: labels, strokes } = draw(xabcd([100, 300, 200, 250, 125], {
      presentation: { lines: { ratios }, labels: { fontSize: 14 } },
    } as Partial<ChartDrawing>));
    expect(labels.map((label) => label.text)).toEqual(['AB/XA 0.500', 'BC/AB 0.500', 'CD/BC 2.500', 'AD/XA 0.875']);
    // X(0,900) A(100,700) B(200,800) C(300,750) D(400,875)
    expect(labels.map(({ x, y }) => [x, y])).toEqual([[100, 850], [200, 725], [300, 837.5], [200, 887.5]]);
    expect(labels.every((label) => label.color === '#ff8800' && label.alpha === 0.5 && label.font.includes('14px'))).toBe(true);
    const lines = strokes.filter((stroke) => stroke.color === '#ff8800');
    expect(lines.map((line) => line.path)).toEqual([
      [[0, 900], [200, 800]], [[100, 700], [300, 750]], [[200, 800], [400, 875]], [[0, 900], [400, 875]],
    ]);
    expect(lines.every((line) => line.width === 3 && line.dash.length > 0)).toBe(true);
  });

  it('draws no ratio when the style is switched off, and none that is not a number', () => {
    const hidden = draw(xabcd([100, 300, 200, 250, 125], { presentation: { lines: { ratios: { visible: false } } } } as Partial<ChartDrawing>));
    expect(hidden.ratios).toEqual([]);
    expect(hidden.texts.map((entry) => entry.text)).toEqual(['X', 'A', 'B', 'C', 'D']);
    const flat = draw(xabcd([100, 100, 100, 100, 100]));
    expect(flat.texts.map((entry) => entry.text)).toEqual(['X', 'A', 'B', 'C', 'D']);
  });
});

describe('moving a whole pattern', () => {
  const at = (...indexes: number[]) => indexes.map((barIndex) => ({ barIndex }));

  it('stops at the first and the last bar as one shape', () => {
    expect(limitPatternShift(at(10, 20, 30), 5, 99)).toBe(5);
    expect(limitPatternShift(at(10, 20, 30), 200, 99)).toBe(69);
    expect(limitPatternShift(at(10, 20, 30), -50, 99)).toBe(-10);
  });

  it('does not pull points that lie ahead of the last bar back to it', () => {
    expect(limitPatternShift(at(80, 90, 104), 3, 99) + 0).toBe(0);
    expect(limitPatternShift(at(80, 90, 104), -3, 99)).toBe(-3);
  });
});
