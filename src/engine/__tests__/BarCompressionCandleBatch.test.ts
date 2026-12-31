import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChartEngine } from '../ChartEngine';
import { MAX_CONFLATION_FACTOR, conflateBars, pickConflationFactor } from '../DataConflation';
import * as Heatmap from '../Heatmap';
import * as Renderer from '../Renderer';
import { buildScaleX, buildScaleY } from '../ScaleManager';
import { DARK_THEME, DEFAULT_CHART_VISUAL_SETTINGS, type OHLCBar } from '../types';

function sampleBars(count: number): OHLCBar[] {
  return Array.from({ length: count }, (_, i) => {
    const open = 100 + (i % 50);
    // Every third bar falls.
    const close = i % 3 === 0 ? open - 2 : open + 2;
    return {
      date: `bar-${i}`, timestamp: 1_700_000_000_000 + i * 60_000,
      open, high: Math.max(open, close) + 1, low: Math.min(open, close) - 1, close, volume: 10 + i, prevClose: open - 1,
    };
  });
}

describe('candles that do not touch are drawn by direction, not one by one', () => {
  const LEFT_GUTTER = 8;
  /** Draws 300 candles of the given width in pixels and returns the calls. */
  function drawAtBarWidth(barWidth: number) {
    const bars = sampleBars(300);
    const viewport = { startIndex: 0, endIndex: 300 };
    const ctx = {
      beginPath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), stroke: vi.fn(),
      fillRect: vi.fn(), rect: vi.fn(), roundRect: vi.fn(), fill: vi.fn(),
    };
    const scaleX = buildScaleX(viewport, LEFT_GUTTER + 300 * barWidth);
    expect(scaleX.barWidth).toBeCloseTo(barWidth, 6);
    Renderer.drawCandles(
      ctx as unknown as CanvasRenderingContext2D, bars, viewport, scaleX, buildScaleY(bars, 0, 300, 600), DARK_THEME,
    );
    return ctx;
  }

  it('draws thin candles with two strokes and two fills', () => {
    const ctx = drawAtBarWidth(2.2);
    expect(ctx.stroke).toHaveBeenCalledTimes(2);
    expect(ctx.fill).toHaveBeenCalledTimes(2);
    expect(ctx.fillRect).not.toHaveBeenCalled();
    expect(ctx.roundRect).not.toHaveBeenCalled();
    expect(ctx.moveTo).toHaveBeenCalledTimes(300);
    expect(ctx.rect).toHaveBeenCalledTimes(300);
  });

  it('draws the wicks of wide candles with two strokes, and keeps one fill for each rounded body', () => {
    const ctx = drawAtBarWidth(12);
    expect(ctx.stroke).toHaveBeenCalledTimes(2);
    expect(ctx.fillRect).not.toHaveBeenCalled();
    expect(ctx.roundRect.mock.calls.length).toBeGreaterThan(0);
    expect(ctx.rect.mock.calls.length + ctx.roundRect.mock.calls.length).toBe(300);
    expect(ctx.fill).toHaveBeenCalledTimes(2 + ctx.roundRect.mock.calls.length);
  });

  it('keeps the order of the bars where candles can share a pixel column', () => {
    // Narrower than one pixel, and a body that rounds up to more than the width of a bar.
    for (const barWidth of [0.4, 1.7, 2.8]) {
      const ctx = drawAtBarWidth(barWidth);
      expect(ctx.stroke).toHaveBeenCalledTimes(300);
      expect(ctx.rect).not.toHaveBeenCalled();
      expect(ctx.fillRect.mock.calls.length + ctx.roundRect.mock.calls.length).toBe(300);
    }
  });

  it('draws nothing when no bar is in view', () => {
    const ctx = { beginPath: vi.fn(), stroke: vi.fn(), fill: vi.fn() };
    const viewport = { startIndex: 0, endIndex: 10 };
    Renderer.drawCandles(
      ctx as unknown as CanvasRenderingContext2D, [], viewport,
      buildScaleX(viewport, 1500), buildScaleY([], 0, 10, 600), DARK_THEME,
    );
    expect(ctx.stroke).not.toHaveBeenCalled();
    expect(ctx.fill).not.toHaveBeenCalled();
  });
});

describe('bar compression: how many bars are drawn as one', () => {
  it('merges nothing while a bar is one pixel wide or more', () => {
    expect(pickConflationFactor(1)).toBe(1);
    expect(pickConflationFactor(6.5)).toBe(1);
    expect(pickConflationFactor(0)).toBe(1);
    expect(pickConflationFactor(Number.NaN)).toBe(1);
  });

  it('takes the smallest power of two that makes a merged bar one pixel wide', () => {
    expect(pickConflationFactor(0.99)).toBe(2);
    expect(pickConflationFactor(0.5)).toBe(2);
    expect(pickConflationFactor(0.3)).toBe(4);
    expect(pickConflationFactor(0.125)).toBe(8);
    expect(pickConflationFactor(0.00001)).toBe(MAX_CONFLATION_FACTOR);
  });

  it('merges runs of bars from the first bar, and keeps a shorter last run', () => {
    const bars = sampleBars(10);
    const merged = conflateBars(bars, 4);
    expect(merged).toHaveLength(3);
    expect(merged[0]).toEqual({
      date: 'bar-0', timestamp: bars[0].timestamp, open: bars[0].open,
      high: Math.max(...bars.slice(0, 4).map((b) => b.high)),
      low: Math.min(...bars.slice(0, 4).map((b) => b.low)),
      close: bars[3].close, volume: 10 + 11 + 12 + 13, prevClose: bars[0].prevClose,
    });
    expect(merged[2]).toMatchObject({ date: 'bar-8', open: bars[8].open, close: bars[9].close, volume: 18 + 19 });
    expect(conflateBars(bars, 1)).toBe(bars);
  });

  /** Bars of the given days, one price level for each day: any bar over two days shows as a tall one. */
  function daysOf(lengths: number[]): OHLCBar[] {
    return lengths.flatMap((length, day) => Array.from({ length }, (_, i) => ({
      date: `day ${day} bar ${i}`, timestamp: day * 86_400_000 + i * 60_000, dayKey: 20_000 + day,
      open: 1000 * (day + 1), high: 1000 * (day + 1) + 5, low: 1000 * (day + 1) - 5, close: 1000 * (day + 1) + 1, volume: 1,
    })));
  }

  it('does not merge the end of a day with the start of the next', () => {
    for (const lengths of [[375, 375, 375], [370, 13, 401], [3, 90, 90], [8, 8, 8], [100, 1]]) {
      const bars = daysOf(lengths);
      for (const factor of [2, 4, 8]) {
        const merged = conflateBars(bars, factor);
        expect(merged).toHaveLength(Math.ceil(bars.length / factor));
        expect(Math.max(...merged.map((bar) => bar.high - bar.low))).toBe(10);
        // No bar is lost or counted twice.
        expect(merged.reduce((sum, bar) => sum + bar.volume, 0)).toBe(bars.length);
      }
    }
  });

  it('merges whole days that are too narrow to tell apart, and daily bars as before', () => {
    const narrow = daysOf([3, 3, 3, 3, 3, 3]);
    const merged = conflateBars(narrow, 16);
    expect(merged.reduce((sum, bar) => sum + bar.volume, 0)).toBe(18);
    expect(Math.max(...merged.map((bar) => bar.high))).toBe(6005);
    expect(Math.min(...merged.map((bar) => bar.low))).toBe(995);
    expect(conflateBars(sampleBars(10), 4).map((bar) => bar.date)).toEqual(['bar-0', 'bar-4', 'bar-8']);
  });
});

describe('volume of bars narrower than half a pixel', () => {
  it('shows the largest volume of each pixel column, once', () => {
    const bars = sampleBars(1000).map((bar, i) => ({ ...bar, volume: i % 7 === 0 ? 700 : 10 }));
    const viewport = { startIndex: 0, endIndex: 1000 };
    const drawn: Array<{ x: number; width: number; height: number; color: string }> = [];
    const ctx = { fillStyle: '', fillRect(x: number, _y: number, width: number, height: number) { drawn.push({ x, width, height, color: this.fillStyle }); } };
    const scaleX = buildScaleX(viewport, 8 + 100);
    expect(scaleX.barWidth).toBeCloseTo(0.1, 6);
    Renderer.drawVolume(ctx as unknown as CanvasRenderingContext2D, bars, viewport, scaleX, 80, 600, DARK_THEME);
    expect(drawn.length).toBeGreaterThanOrEqual(100);
    expect(drawn.length).toBeLessThanOrEqual(101);
    expect(new Set(drawn.map((bar) => bar.x)).size).toBe(drawn.length);
    expect(drawn.every((bar) => bar.width === 1)).toBe(true);
    // Every column of ten bars holds a large one.
    expect(new Set(drawn.slice(1, -1).map((bar) => bar.height)).size).toBe(1);
    expect(drawn[1].height).toBeGreaterThan(40);
    expect(new Set(drawn.map((bar) => bar.color))).toEqual(new Set([DARK_THEME.volumeUp, DARK_THEME.volumeDown]));
  });
});

describe('the switch in Chart Settings', () => {
  it('is kept with OK only, so Cancel leaves it as it was', () => {
    const dialog = readFileSync(resolve(process.cwd(), 'src/components/ChartSettingsDialog.tsx'), 'utf8').replace(/\r\n/g, '\n');
    expect(dialog).toContain('onChange={onSetBarCompression}');
    expect(dialog).toContain('onSetBarCompression={setDraftBarCompression}');
    // The switch for the volume of an index is kept in the same way, and in the same write.
    expect(dialog).toContain('onChange={onSetIndexFuturesVolume}');
    expect(dialog).toContain('onSetIndexFuturesVolume={setDraftIndexFuturesVolume}');
    expect(dialog.match(/setUiPreferences\(\{[^}]*indexFuturesVolume/g)).toHaveLength(1);
    // One place writes it, and only the two ways through applyDraft call that place, after the check for an error.
    expect(dialog.match(/setUiPreferences\(\{ barCompression/g)).toHaveLength(1);
    expect(dialog.match(/saveForAllCharts\(\);/g)).toHaveLength(2);
    expect(dialog.match(/setValueError\(error\);\n\s+return;\n\s+\}\n\s+saveForAllCharts\(\);/g)).toHaveLength(2);
  });
});

function makeCtx(): CanvasRenderingContext2D {
  const noop = vi.fn();
  return {
    save: noop, restore: noop, scale: noop, setTransform: noop, clearRect: noop,
    fillRect: noop, strokeRect: noop, beginPath: noop, closePath: noop, moveTo: noop,
    lineTo: noop, arc: noop, ellipse: noop, rect: noop, roundRect: noop,
    quadraticCurveTo: noop, clip: noop, fill: noop, stroke: noop, fillText: noop,
    strokeText: noop, setLineDash: noop, translate: noop, drawImage: noop,
    createLinearGradient: vi.fn(() => ({ addColorStop: noop })),
    measureText: vi.fn((t: string) => ({ width: t.length * 7 })),
    canvas: { width: 1200, height: 700, clientWidth: 1200, clientHeight: 700 },
  } as unknown as CanvasRenderingContext2D;
}

class MockNode {
  style: Record<string, string> = {};
  width = 1200; height = 700; clientWidth = 1200; clientHeight = 700;
  ctx = makeCtx();
  getBoundingClientRect() { return { left: 0, top: 0, right: 1200, bottom: 700, width: 1200, height: 700, x: 0, y: 0 }; }
  getContext() { return this.ctx; }
  append() {}
  remove() {}
  addEventListener() {}
  removeEventListener() {}
}

describe('bar compression in the chart', () => {
  const saved = {
    window: globalThis.window, document: globalThis.document, ResizeObserver: globalThis.ResizeObserver,
    requestAnimationFrame: globalThis.requestAnimationFrame, cancelAnimationFrame: globalThis.cancelAnimationFrame,
  };
  const BAR_COUNT = 6000;

  beforeEach(() => {
    const globals = globalThis as Record<string, unknown>;
    globals.window = { devicePixelRatio: 1, addEventListener: vi.fn(), removeEventListener: vi.fn() };
    globals.document = { createElement: () => new MockNode() };
    globals.ResizeObserver = class { observe() {} disconnect() {} };
    globals.requestAnimationFrame = () => 1;
    globals.cancelAnimationFrame = () => {};
  });

  afterEach(() => {
    Object.assign(globalThis as Record<string, unknown>, saved);
    vi.restoreAllMocks();
  });

  function mountChart(chartType: 'candles' | 'renko' = 'candles') {
    const engine = new ChartEngine(new MockNode() as unknown as HTMLDivElement, {
      theme: DARK_THEME, visualSettings: DEFAULT_CHART_VISUAL_SETTINGS, timeframe: 'D', chartType,
    });
    engine.mount();
    const bars = sampleBars(BAR_COUNT);
    engine.loadBars(bars);
    engine.setViewport({ startIndex: 0, endIndex: BAR_COUNT });
    const inner = engine as unknown as {
      viewport: { startIndex: number; endIndex: number };
      cachedRenderState: { scaleX: { barWidth: number } };
    };
    return { engine, bars, inner };
  }

  it('is off by default: every bar is drawn, also when bars are narrower than one pixel', () => {
    const drawCandles = vi.spyOn(Renderer, 'drawCandles');
    const { engine, bars, inner } = mountChart();
    engine.flushRenderFrame();
    expect(inner.cachedRenderState.scaleX.barWidth).toBeLessThan(1);
    expect(drawCandles).toHaveBeenCalledTimes(1);
    expect(drawCandles.mock.calls[0][1]).toBe(bars);
    expect(drawCandles.mock.calls[0][2]).toEqual(inner.viewport);
    engine.unmount();
  });

  it('draws merged bars when on, keeps them between draws, and makes them anew for new bars', () => {
    const drawCandles = vi.spyOn(Renderer, 'drawCandles');
    const { engine, bars, inner } = mountChart();
    engine.setBarCompression(true);
    engine.flushRenderFrame();
    const factor = pickConflationFactor(inner.cachedRenderState.scaleX.barWidth);
    expect(factor).toBeGreaterThan(1);
    const drawn = drawCandles.mock.calls[0][1];
    expect(drawn).toEqual(conflateBars(bars, factor));
    expect(drawCandles.mock.calls[0][2]).toEqual({
      startIndex: inner.viewport.startIndex / factor,
      endIndex: inner.viewport.endIndex / factor,
    });

    // The same zoom again: the merged bars are not made again.
    engine.setViewport({ startIndex: 1, endIndex: BAR_COUNT });
    engine.flushRenderFrame();
    expect(drawCandles.mock.calls[1][1]).toBe(drawn);

    // The last bar changed in place, as a feed does.
    bars[bars.length - 1].close += 5;
    engine.setViewport({ startIndex: 0, endIndex: BAR_COUNT });
    engine.flushRenderFrame();
    const afterChange = drawCandles.mock.calls[2][1];
    expect(afterChange).not.toBe(drawn);
    expect(afterChange[afterChange.length - 1].close).toBe(bars[bars.length - 1].close);

    // Zoomed in to bars wider than one pixel: the bars themselves.
    engine.setViewport({ startIndex: BAR_COUNT - 200, endIndex: BAR_COUNT });
    engine.flushRenderFrame();
    expect(drawCandles.mock.calls[3][1]).toBe(bars);

    engine.setBarCompression(false);
    engine.setViewport({ startIndex: 0, endIndex: BAR_COUNT });
    engine.flushRenderFrame();
    expect(drawCandles.mock.calls[4][1]).toBe(bars);
    engine.unmount();
  });

  it('never merges Renko bricks', () => {
    const drawRenkoBricks = vi.spyOn(Renderer, 'drawRenkoBricks');
    const { engine, bars } = mountChart('renko');
    engine.setBarCompression(true);
    engine.flushRenderFrame();
    expect(drawRenkoBricks).toHaveBeenCalled();
    expect(drawRenkoBricks.mock.calls[0][1]).toBe(bars);
    engine.unmount();
  });

  it('places heatmap cells and background zones by the bars themselves', () => {
    const drawHeatmap = vi.spyOn(Heatmap, 'drawHeatmap');
    const drawBackgroundZones = vi.spyOn(Renderer, 'drawBackgroundZones');
    const { engine, inner } = mountChart();
    engine.setBarCompression(true);
    engine.setHeatmapConfig({ cells: [{ barIndex: 5000, price: 120, value: 1 }] } as unknown as Parameters<ChartEngine['setHeatmapConfig']>[0]);
    engine.setBackgroundZones([{ startIndex: 4000, endIndex: 5000, color: '#123456' }] as unknown as Parameters<ChartEngine['setBackgroundZones']>[0]);
    engine.flushRenderFrame();
    expect(pickConflationFactor(inner.cachedRenderState.scaleX.barWidth)).toBeGreaterThan(1);
    expect(drawHeatmap.mock.calls[0][2]).toEqual(inner.viewport);
    expect(drawBackgroundZones.mock.calls[0][2]).toEqual(inner.viewport);
    engine.unmount();
  });
});
