import { describe, expect, it } from 'vitest';
import { computeChartLayout } from '@/engine/ChartEngine';
import {
  DEFAULT_INDICATOR_PANE_HEIGHT, dragPaneEdge, fitPaneHeights, minimumPriceHeight, savedPaneHeight,
} from '@/engine/indicatorPaneLayout';
import { niceYTicks } from '@/engine/ScaleManager';

const X_AXIS = 30;
// Prices and panes together, on a 1920 x 1080 screen at 125 %: one chart, and a chart in a 2 x 2 tab.
const ONE_CHART = 582;
const TILE = 244;
type Heights = Record<string, number>;
type Collapsed = Record<string, boolean>;

/** The layout of a chart whose panes and prices share `content` pixels. */
const layoutOf = (content: number, saved: Heights, collapsed: Collapsed = {}) =>
  computeChartLayout(1200, content + X_AXIS, 66, 0, X_AXIS, 0, Object.keys(saved), saved, collapsed);

/** What is saved when the panes have these pixels on a chart of `content` pixels. */
const sized = (content: number, pixels: Heights): Heights =>
  Object.fromEntries(Object.entries(pixels).map(([id, height]) => [id, savedPaneHeight(height, content)]));

/** Panes that nobody has sized. */
const notSized = (count: number): Heights =>
  Object.fromEntries(Array.from({ length: count }, (_, index) => [`p${index}`, DEFAULT_INDICATOR_PANE_HEIGHT]));

/** Drags the line above a pane and gives the layout that the chart draws after it. */
function drag(content: number, saved: Heights, paneId: string, delta: number, collapsed: Collapsed = {}) {
  const before = layoutOf(content, saved, collapsed);
  const result = dragPaneEdge(before, Object.keys(saved), saved, collapsed, paneId, delta)!;
  const after = layoutOf(content, { ...saved, ...result.heights }, collapsed);
  return { before, result, after };
}

describe('where a pane starts', () => {
  it('is a fifth of a low chart, and 104 pixels on a larger one', () => {
    for (const count of [1, 2, 3]) {
      expect(layoutOf(ONE_CHART, notSized(count)).paneHeights).toEqual(Array(count).fill(104));
      expect(layoutOf(900, notSized(count)).paneHeights).toEqual(Array(count).fill(104));
      expect(layoutOf(TILE, notSized(count)).paneHeights).toEqual(Array(count).fill(48));
    }
    expect([1, 2, 3].map((count) => layoutOf(TILE, notSized(count)).priceHeight)).toEqual([196, 148, 100]);
  });

  it('leaves the price chart about a third when many panes are added', () => {
    expect(layoutOf(ONE_CHART, notSized(5))).toMatchObject({ paneHeights: [80, 80, 80, 80, 80], priceHeight: 182 });
  });

  it('is the same for a pane without a saved height', () => {
    expect(computeChartLayout(1200, TILE + X_AXIS, 66, 0, X_AXIS, 0, ['rsi']).paneHeights).toEqual([48]);
  });
});

describe('a sized pane', () => {
  it('keeps its share of the chart in a grid, maximized and in a larger window', () => {
    const saved = sized(ONE_CHART, { rsi: 0.25 * ONE_CHART });
    expect(layoutOf(TILE, saved).paneHeights).toEqual([61]);
    expect(layoutOf(900, saved).paneHeights).toEqual([225]);
    const both = sized(TILE, { rsi: 61, macd: 73 });
    expect(layoutOf(ONE_CHART, both).paneHeights).toEqual([146, 174]);
  });

  it('comes back to the same pixel after another size of the chart', () => {
    for (const content of [131, TILE, 300.4, ONE_CHART, 583, 900, 1333]) {
      for (let height = 40; height <= content - 60; height += 1) {
        expect(layoutOf(content, sized(content, { rsi: height })).paneHeights).toEqual([height]);
      }
    }
  });

  it('is at least 40 pixels on a chart where its share is less', () => {
    expect(layoutOf(TILE, sized(900, { rsi: 60 })).paneHeights).toEqual([40]);
  });

  it('that was saved in pixels by an older build has the same height on a chart of the usual size', () => {
    expect(layoutOf(580, { rsi: 150 }).paneHeights).toEqual([150]);
    expect(layoutOf(TILE, { rsi: 150 }).paneHeights).toEqual([63]);
  });

  it('has no fixed limit: it gets all but 60 pixels for the prices', () => {
    expect(layoutOf(900, sized(900, { rsi: 500 }))).toMatchObject({ paneHeights: [500], priceHeight: 400 });
    expect(layoutOf(900, sized(900, { rsi: 5000 }))).toMatchObject({ paneHeights: [840], priceHeight: 60 });
    expect(layoutOf(TILE, sized(TILE, { rsi: 5000 }))).toMatchObject({ paneHeights: [184], priceHeight: 60 });
  });
});

describe('panes without room for all of them', () => {
  it('shrink from the tallest, and none goes below its least height', () => {
    // 840 pixels of room: the two low panes keep theirs.
    expect(layoutOf(900, sized(900, { a: 900, b: 105, c: 60 })).paneHeights).toEqual([675, 105, 60]);
    // A pane that takes all the room does not press a new one below its least height.
    expect(layoutOf(300, { ...sized(300, { a: 5000 }), b: DEFAULT_INDICATOR_PANE_HEIGHT }).paneHeights).toEqual([200, 40]);
  });

  it('use every pixel of the room when it does not divide evenly', () => {
    expect(fitPaneHeights([300, 300, 300], [40, 40, 40], 502)).toEqual([148, 147, 147]);
  });

  it('always leave some of the price chart', () => {
    for (let content = 60; content <= 1300; content += 20) {
      for (let count = 1; count <= 12; count += 1) {
        for (const saved of [notSized(count), Object.fromEntries(Array.from({ length: count }, (_, index) => [`p${index}`, 105 + index * 90]))]) {
          const layout = layoutOf(content, saved);
          expect(layout.priceHeight).toBeGreaterThanOrEqual(Math.min(60, Math.floor(content * 0.34)));
          expect(layout.priceHeight + layout.paneHeights.reduce((total, height) => total + height, 0)).toBe(content);
        }
      }
    }
  });

  it('get the room of a collapsed pane', () => {
    expect(layoutOf(900, { a: 5000, b: 400 }, { b: true }).paneHeights).toEqual([808, 32]);
  });

  it('are none: the prices have all the height', () => {
    expect(layoutOf(500, {}).priceHeight).toBe(500);
    expect(minimumPriceHeight(500, [])).toBe(500);
  });
});

describe('a drag of the line above a pane', () => {
  it('trades height with the price chart for the top pane', () => {
    const { result, after } = drag(900, notSized(2), 'p0', -300);
    expect(result.delta).toBe(-300);
    expect(after).toMatchObject({ paneHeights: [404, 104], priceHeight: 392 });
  });

  it('changes only the two panes beside a line between panes', () => {
    const { before, after } = drag(900, sized(900, { a: 200, b: 200, c: 200 }), 'b', -70);
    expect(after.paneHeights).toEqual([130, 270, 200]);
    expect(after.priceHeight).toBe(before.priceHeight);
    expect(after.paneTops[2]).toBe(before.paneTops[2]);
  });

  it('stops where one of the two has its least height, and says how far it went', () => {
    const two = sized(900, { a: 200, b: 200 });
    const up = drag(900, two, 'b', -900);
    expect([up.result.delta, up.after.paneHeights]).toEqual([-160, [40, 360]]);
    const down = drag(900, two, 'b', 900);
    expect([down.result.delta, down.after.paneHeights]).toEqual([160, [360, 40]]);
    // In a tile: 184, 144 and 104 pixels with one, two and three panes.
    for (const [count, highest] of [[1, 184], [2, 144], [3, 104]]) {
      let saved = notSized(count);
      // The other panes first go to their least height.
      for (let index = count - 1; index >= 0; index -= 1) {
        saved = { ...saved, ...drag(TILE, saved, `p${index}`, index === 0 ? -5000 : 5000).result.heights };
      }
      for (let index = 1; index < count; index += 1) {
        saved = { ...saved, ...drag(TILE, saved, `p${index}`, 5000).result.heights };
      }
      saved = { ...saved, ...drag(TILE, saved, 'p0', -5000).result.heights };
      const layout = layoutOf(TILE, saved);
      expect(layout.priceHeight).toBe(60);
      expect(Math.max(...layout.paneHeights)).toBe(highest);
    }
  });

  it('follows the pointer pixel for pixel on every size of chart, with panes sized, not sized and squeezed', () => {
    const starts: Heights[] = [
      notSized(3),
      { p0: 300, p1: 300, p2: 300 },
      { p0: 260, p1: DEFAULT_INDICATOR_PANE_HEIGHT, p2: 90 },
    ];
    // 580 is the size at which a pane that is not sized is saved with its own pixels.
    for (const content of [TILE, 300.4, 400, 580, ONE_CHART, 900]) {
      for (const saved of starts) {
        for (const index of [0, 1, 2]) {
          for (const delta of [28, -28, 5, -1, 300, -300]) {
            const { before, result, after } = drag(content, saved, `p${index}`, delta);
            expect(after.paneTops[index] - before.paneTops[index]).toBeCloseTo(result.delta, 6);
            expect(Math.abs(result.delta)).toBeLessThanOrEqual(Math.abs(delta));
            const others = [0, 1, 2].filter((position) => position !== index && position !== index - 1);
            expect(others.map((position) => after.paneHeights[position])).toEqual(others.map((position) => before.paneHeights[position]));
          }
        }
      }
    }
  });

  it('that ends where it began leaves the panes as they were saved', () => {
    const saved = { a: DEFAULT_INDICATOR_PANE_HEIGHT, b: 212.35 };
    expect(drag(TILE, saved, 'a', 0).result).toEqual({ delta: 0, heights: saved });
  });

  it('passes over a collapsed pane, and leaves its saved height alone', () => {
    const saved = sized(900, { a: 200, b: 150, c: 200 });
    const { result, after } = drag(900, saved, 'c', -50, { b: true });
    expect(Object.keys(result.heights)).toEqual(['a', 'c']);
    expect(after.paneHeights).toEqual([150, 32, 250]);
    // Nothing but collapsed panes above: the price chart gives the height.
    const top = drag(900, sized(900, { b: 150, c: 200 }), 'c', -50, { b: true });
    expect(top.after.priceHeight).toBe(top.before.priceHeight - 50);
  });

  it('does not move a line on a chart too short for the least heights', () => {
    expect(drag(120, notSized(4), 'p1', -30).result.delta).toBe(0);
  });

  it('gives nothing for a pane that is collapsed or not on the chart', () => {
    const layout = layoutOf(900, { a: 104 });
    expect(dragPaneEdge(layout, ['a'], {}, { a: true }, 'a', -10)).toBeNull();
    expect(dragPaneEdge(layout, ['a'], {}, {}, 'gone', -10)).toBeNull();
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
