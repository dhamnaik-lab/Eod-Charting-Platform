import { describe, expect, it } from 'vitest';
import { computeChartLayout } from '@/engine/ChartEngine';
import { dragPaneEdge, fitPaneHeights, minimumPriceHeight } from '@/engine/indicatorPaneLayout';
import { niceYTicks } from '@/engine/ScaleManager';

const X_AXIS = 30;
type Heights = Record<string, number>;

/** The layout of a chart whose panes and prices share `content` pixels. */
const layoutOf = (content: number, heights: Heights, collapsed: Record<string, boolean> = {}) =>
  computeChartLayout(1200, content + X_AXIS, 66, 0, X_AXIS, 0, Object.keys(heights), heights, collapsed);

/** Drags the line above a pane and gives the layout that the chart draws after it. */
function drag(content: number, heights: Heights, paneId: string, delta: number, collapsed: Record<string, boolean> = {}) {
  const before = layoutOf(content, heights, collapsed);
  const result = dragPaneEdge(before, Object.keys(heights), collapsed, paneId, delta)!;
  return { before, result, after: layoutOf(content, { ...heights, ...result.heights }, collapsed) };
}

describe('how tall the indicator panes are', () => {
  it('has no fixed limit: a pane gets all but the least height of the price chart', () => {
    expect(layoutOf(900, { rsi: 500 })).toMatchObject({ paneHeights: [500], priceHeight: 400 });
    expect(layoutOf(900, { rsi: 5000 })).toMatchObject({ paneHeights: [720], priceHeight: 180 });
  });

  it('leaves panes that fit as they were', () => {
    expect(layoutOf(600, { rsi: 104, macd: 150 })).toMatchObject({ paneHeights: [104, 150], priceHeight: 346 });
  });

  it('shrinks the tallest panes first and keeps every pane at its least height or more', () => {
    // 720 pixels of room: the two low panes keep theirs.
    expect(layoutOf(900, { a: 900, b: 104, c: 60 }).paneHeights).toEqual([556, 104, 60]);
    // A pane that takes all the room does not press a new one below its least height.
    expect(layoutOf(300, { a: 5000, b: 40 }).paneHeights).toEqual([158, 40]);
  });

  it('uses every pixel of the room when it does not divide evenly', () => {
    const { paneHeights } = layoutOf(500, { a: 300, b: 300, c: 300 });
    expect(paneHeights).toEqual([110, 110, 110]);
    expect(fitPaneHeights([300, 300, 300], [40, 40, 40], 502)).toEqual([111, 111, 110]);
  });

  it('always keeps some of the price chart', () => {
    for (let content = 60; content <= 1300; content += 20) {
      for (let count = 1; count <= 12; count += 1) {
        const heights = Object.fromEntries(Array.from({ length: count }, (_, index) => [`p${index}`, 104 + index * 90]));
        const layout = layoutOf(content, heights);
        expect(layout.priceHeight).toBeGreaterThanOrEqual(Math.min(72, Math.floor(content * 0.34)));
        expect(layout.priceHeight + layout.paneHeights.reduce((total, height) => total + height, 0)).toBe(content);
      }
    }
  });

  it('gives the room of a collapsed pane to the others', () => {
    const layout = layoutOf(900, { a: 5000, b: 400 }, { b: true });
    expect(layout.paneHeights).toEqual([688, 32]);
  });

  it('gives all the height to the prices without a pane', () => {
    expect(layoutOf(500, {}).priceHeight).toBe(500);
    expect(minimumPriceHeight(500, [])).toBe(500);
  });
});

describe('a drag of the line above a pane', () => {
  it('trades height with the price chart for the top pane', () => {
    const { result, after } = drag(900, { rsi: 104, macd: 104 }, 'rsi', -300);
    expect(result.delta).toBe(-300);
    expect(after).toMatchObject({ paneHeights: [404, 104], priceHeight: 392 });
  });

  it('changes only the two panes beside a line between panes', () => {
    const { before, result, after } = drag(900, { a: 200, b: 200, c: 200 }, 'b', -70);
    expect(result.heights).toEqual({ a: 130, b: 270, c: 200 });
    expect(after.priceHeight).toBe(before.priceHeight);
    expect(after.paneTops[1] - before.paneTops[1]).toBe(-70);
    expect(after.paneTops[2]).toBe(before.paneTops[2]);
  });

  it('stops where one of the two has its least height, and says how far it went', () => {
    expect(drag(900, { a: 200, b: 200 }, 'b', -900).result).toEqual({ delta: -160, heights: { a: 40, b: 360 } });
    expect(drag(900, { a: 200, b: 200 }, 'b', 900).result).toEqual({ delta: 160, heights: { a: 360, b: 40 } });
    const top = drag(900, { rsi: 104 }, 'rsi', -5000);
    expect(top.result).toEqual({ delta: -616, heights: { rsi: 720 } });
    expect(top.after.priceHeight).toBe(180);
  });

  it('follows the pointer pixel for pixel on a chart too short for the saved heights', () => {
    // Saved 168 each, 88 on the screen. Before, 28 pixels of the mouse moved the pane by 8.
    const saved = { a: 168, b: 168, c: 168 };
    for (const [paneId, index] of [['a', 0], ['b', 1], ['c', 2]] as const) {
      for (const delta of [28, -28, 5, -1]) {
        const { before, result, after } = drag(400, saved, paneId, delta);
        expect(before.paneHeights).toEqual([88, 88, 88]);
        expect(after.paneTops[index] - before.paneTops[index]).toBe(result.delta || 0);
        // The prices already have their least height, so only the top line cannot go up.
        expect(result.delta).toBe(index === 0 && delta < 0 ? 0 : delta);
      }
    }
  });

  it('passes over a collapsed pane, and leaves its saved height alone', () => {
    const { result, after } = drag(900, { a: 200, b: 150, c: 200 }, 'c', -50, { b: true });
    expect(result.heights).toEqual({ a: 150, c: 250 });
    expect(after.paneHeights).toEqual([150, 32, 250]);
    // Nothing but collapsed panes above: the price chart gives the height.
    const top = drag(900, { b: 150, c: 200 }, 'c', -50, { b: true });
    expect(top.after.priceHeight).toBe(top.before.priceHeight - 50);
  });

  it('does not move a line on a chart too short for the least heights', () => {
    const { result } = drag(120, { a: 104, b: 104, c: 104, d: 104 }, 'b', -30);
    expect(result.delta).toBe(0);
  });

  it('gives nothing for a pane that is collapsed or not on the chart', () => {
    const layout = layoutOf(900, { a: 104 });
    expect(dragPaneEdge(layout, ['a'], { a: true }, 'a', -10)).toBeNull();
    expect(dragPaneEdge(layout, ['a'], {}, 'gone', -10)).toBeNull();
  });
});

describe('the labels of a low pane', () => {
  it('stand at least a text line apart at the least height', () => {
    for (let height = 40; height < 60; height += 1) {
      for (const [min, max] of [[0, 100], [-12, 112], [-3.7, 4.1], [0, 1]]) {
        const { step } = niceYTicks(min, max, height);
        expect((step / (max - min)) * height).toBeGreaterThanOrEqual(12);
      }
    }
  });

  it('are the same as before from 60 pixels on', () => {
    expect(niceYTicks(0, 100, 72).ticks).toEqual([0, 20, 40, 60, 80, 100]);
    expect(niceYTicks(0, 100, 60)).toEqual(niceYTicks(0, 100, 104));
  });
});
