import { describe, expect, it } from 'vitest';
import { buildZIGZAG } from '@/indicators/standard/special/zigzag';
import type { RenderableOverlay } from '@/indicators/base';
import { drawBollingerBand, drawHistogram, drawIndicatorLine, drawLine, formatIndicatorValue } from '../Renderer';
import type { OHLCBar, ScaleX, ScaleY } from '../types';
import { listOf } from '@/indicators/seriesValues';

interface Drawn {
  kind: 'stroke' | 'fill' | 'rect' | 'arc';
  style: string;
  alpha: number;
  points: Array<[number, number]>;
}

function recorder() {
  const drawn: Drawn[] = [];
  let points: Array<[number, number]> = [];
  const stack: number[] = [];
  const ctx = {
    fillStyle: '', strokeStyle: '', lineWidth: 1, globalAlpha: 1,
    save() { stack.push(this.globalAlpha); },
    restore() { this.globalAlpha = stack.pop() ?? 1; },
    setLineDash() {},
    beginPath() { points = []; },
    closePath() {},
    moveTo(x: number, y: number) { points.push([x, y]); },
    lineTo(x: number, y: number) { points.push([x, y]); },
    arc(x: number, y: number) { drawn.push({ kind: 'arc', style: this.fillStyle, alpha: this.globalAlpha, points: [[x, y]] }); },
    stroke() { if (points.length > 1) drawn.push({ kind: 'stroke', style: this.strokeStyle, alpha: this.globalAlpha, points: [...points] }); },
    fill() { if (points.length > 1) drawn.push({ kind: 'fill', style: this.fillStyle, alpha: this.globalAlpha, points: [...points] }); },
    fillRect(x: number, y: number, width: number, height: number) {
      drawn.push({ kind: 'rect', style: this.fillStyle, alpha: this.globalAlpha, points: [[x, y], [width, height]] });
    },
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, drawn };
}

const scaleX = { toPixel: (index: number) => index * 10, bodyWidth: 6 } as unknown as ScaleX;
const scaleY = { toPixel: (value: number) => 100 - value } as unknown as ScaleY;
const view = (startIndex: number, endIndex: number) => ({ startIndex, endIndex });

describe('drawing the plots of an indicator', () => {
  it('joins the turning points of a ZigZag across the bars between them and past the edges of the view', () => {
    const bars = [10, 12, 15, 20, 16, 12, 9, 12, 16, 19, 15, 11].map((close, index) => ({
      date: `2026-01-${String(index + 1).padStart(2, '0')}`, timestamp: index, open: close, high: close, low: close, close, volume: 1,
    })) as OHLCBar[];
    const zigzag = buildZIGZAG(bars, { id: 'z', kind: 'ZIGZAG', placement: 'overlay', deviation: 5, color: '#f00' } as never, {} as never) as RenderableOverlay;
    const line = zigzag.lines[0];
    expect(listOf(line.values).filter((value) => value !== null).length).toBeGreaterThan(3);
    const full = recorder();
    drawIndicatorLine(full.ctx, line, view(0, 12), scaleX, scaleY, 100, 1.5);
    expect(full.drawn).toHaveLength(1);
    expect(full.drawn[0].points).toHaveLength(listOf(line.values).filter((value) => value !== null).length);
    // Only bars 4 and 5 are in view, and no turning point is on them.
    const part = recorder();
    drawIndicatorLine(part.ctx, line, view(4, 5), scaleX, scaleY, 100, 1.5);
    expect(part.drawn[0].points).toEqual([[30, 80], [60, 91]]);
  });

  it('breaks any other line at a bar without a value', () => {
    const { ctx, drawn } = recorder();
    drawLine(ctx, [1, 2, null, 3, 4], view(0, 5), scaleX, scaleY, '#00f');
    expect(drawn.map((item) => item.points.length)).toEqual([2, 2]);
  });

  it('draws columns from zero, or from the edge of the plot when zero is out of view', () => {
    const line = { key: 'a', label: 'a', values: [20, null, -10], color: '#0f0', plotStyle: 'histogram' as const, colorValues: ['#111111', null, null] };
    const near = recorder();
    drawIndicatorLine(near.ctx, line, view(0, 3), scaleX, { toPixel: (value: number) => 50 - value } as unknown as ScaleY, 100, 1.5);
    expect(near.drawn).toEqual([
      { kind: 'rect', style: '#111111', alpha: 1, points: [[-3, 30], [6, 20]] },
      { kind: 'rect', style: '#0f0', alpha: 1, points: [[17, 50], [6, 10]] },
    ]);
    const price = recorder();
    drawIndicatorLine(price.ctx, { ...line, values: [1500], colorValues: undefined }, view(0, 1), scaleX, { toPixel: (value: number) => 1540 - value } as unknown as ScaleY, 100, 1.5);
    expect(price.drawn[0].points).toEqual([[-3, 40], [6, 60]]);
  });

  it('draws an area as a light fill under its line, once for each run of values', () => {
    const { ctx, drawn } = recorder();
    drawIndicatorLine(ctx, { key: 'a', label: 'a', values: [5, 6, null, 7, 8], color: '#0f0', plotStyle: 'area' }, view(0, 5), scaleX, scaleY, 120, 1.5);
    const fills = drawn.filter((item) => item.kind === 'fill');
    expect(fills).toHaveLength(2);
    expect(fills[0]).toMatchObject({ style: '#0f0', alpha: 0.18, points: [[0, 95], [10, 94], [10, 100], [0, 100]] });
    expect(drawn.filter((item) => item.kind === 'stroke')).toHaveLength(2);
    expect(ctx.globalAlpha).toBe(1);
  });

  it('fills the area under a line that joins its swings, also from a swing outside the view', () => {
    const { ctx, drawn } = recorder();
    const line = { key: 'z', label: 'z', values: [5, null, null, 9, null, null, 3], color: '#0f0', plotStyle: 'area' as const, connectGaps: true };
    drawIndicatorLine(ctx, line, view(1, 5), scaleX, scaleY, 120, 1.5);
    const fills = drawn.filter((item) => item.kind === 'fill');
    expect(fills).toHaveLength(1);
    expect(fills[0].points).toEqual([[0, 95], [30, 91], [60, 97], [60, 100], [0, 100]]);
  });

  it('fills a band in its own color, whatever form the color has', () => {
    const fillOf = (color: string, opacity?: number) => {
      const { ctx, drawn } = recorder();
      drawBollingerBand(ctx, [5, 6], [1, 2], view(0, 2), scaleX, scaleY, color, opacity);
      return drawn[0].style;
    };
    expect(fillOf('#ef5350')).toBe('rgba(239, 83, 80, 0.133)');
    expect(fillOf('rgba(38, 166, 154, 0.2)')).toBe('rgba(38, 166, 154, 0.2)');
    expect(fillOf('#ef5350', 0.5)).toBe('rgba(239, 83, 80, 0.5)');
  });

  it('changes the color of a cloud exactly where its lines cross', () => {
    const { ctx, drawn } = recorder();
    drawBollingerBand(ctx, [10, 10, 10], [0, 30, 30], view(0, 3), scaleX, scaleY, '#00ff00', 0.2, '#ff0000', 0.3);
    expect(drawn.map((item) => item.style)).toEqual(['rgba(0, 255, 0, 0.2)', 'rgba(255, 0, 0, 0.3)']);
    for (const point of [drawn[0].points[1], drawn[1].points[0]]) {
      expect(point[0]).toBeCloseTo(10 / 3, 8);
      expect(point[1]).toBe(90);
    }
  });

  it('gives the columns of a histogram their opacity and leaves the canvas as it was', () => {
    const { ctx, drawn } = recorder();
    drawHistogram(ctx, [1, -1], view(0, 2), scaleX, scaleY, '#0f0', '#f00', undefined, 0.4);
    expect(drawn.map((item) => [item.style, item.alpha])).toEqual([['#0f0', 0.4], ['#f00', 0.4]]);
    expect(ctx.globalAlpha).toBe(1);
  });

  it('writes values with the chosen decimals', () => {
    expect(formatIndicatorValue({ decimals: 0 }, 55.678)).toBe('56');
    expect(formatIndicatorValue({ decimals: 3 }, 55.6)).toBe('55.600');
    expect(formatIndicatorValue({}, 55.678)).toBe('55.68');
  });
});
