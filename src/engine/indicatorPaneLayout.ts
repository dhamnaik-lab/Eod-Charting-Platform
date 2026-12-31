// How tall the indicator panes are, and what a drag of the line above one does.
//
// A saved height is a share of the chart, so that a pane keeps its part of a small chart in a
// grid, of the same chart maximized, and of a larger window. It is written as the height the pane
// has on a chart of REFERENCE_CHART_HEIGHT pixels. Heights saved before 31 December 2026 were
// pixels, most often of a chart of about that size, so they are read as they are, and an older
// build can still read the new ones.
//
// A pane has no greatest height of its own. Only the room on the chart limits it: the price chart
// and the other panes keep their least heights.

import type { CollapsedIndicatorPanes, IndicatorPaneHeights } from './types';

/** The height of prices and panes together that a saved height is written for. */
export const REFERENCE_CHART_HEIGHT = 580;
/** The saved height of a pane that nobody has sized. */
export const DEFAULT_INDICATOR_PANE_HEIGHT = 104;
export const MIN_INDICATOR_PANE_HEIGHT = 40;
export const COLLAPSED_INDICATOR_PANE_HEIGHT = 32;
const MIN_PRICE_HEIGHT = 60;

/** The least height of each pane on the chart, in the order of `paneIds`. */
export function minimumPaneHeights(paneIds: string[], collapsed: CollapsedIndicatorPanes): number[] {
  return paneIds.map((paneId) => (collapsed[paneId] ? COLLAPSED_INDICATOR_PANE_HEIGHT : MIN_INDICATOR_PANE_HEIGHT));
}

/** The height to save for a pane that has `height` pixels on a chart of `contentHeight` pixels. */
export function savedPaneHeight(height: number, contentHeight: number): number {
  const saved = Math.round((height * REFERENCE_CHART_HEIGHT * 100) / contentHeight) / 100;
  // The default itself means "not sized", so a sized pane never has exactly that.
  return saved === DEFAULT_INDICATOR_PANE_HEIGHT ? saved + 0.01 : saved;
}

/**
 * The pixels each pane asks for. A sized pane asks for its share of the chart. The others start at
 * a fifth of the chart, up to 104 pixels, and lower when they would leave the price chart less
 * than about a third (up to 180 pixels).
 */
export function wantedPaneHeights(
  paneIds: string[],
  saved: IndicatorPaneHeights,
  collapsed: CollapsedIndicatorPanes,
  contentHeight: number,
): number[] {
  const sized = paneIds.map((paneId) => {
    if (collapsed[paneId]) return COLLAPSED_INDICATOR_PANE_HEIGHT;
    const height = saved[paneId] ?? DEFAULT_INDICATOR_PANE_HEIGHT;
    if (height === DEFAULT_INDICATOR_PANE_HEIGHT) return null;
    return Math.max(MIN_INDICATOR_PANE_HEIGHT, Math.round((height * contentHeight) / REFERENCE_CHART_HEIGHT));
  });
  const notSized = sized.filter((height) => height === null).length;
  const forPrices = Math.min(180, Math.max(72, Math.floor(contentHeight * 0.34)));
  const left = contentHeight - forPrices - sum(sized.map((height) => height ?? 0));
  const start = Math.max(
    MIN_INDICATOR_PANE_HEIGHT,
    Math.floor(Math.min(DEFAULT_INDICATOR_PANE_HEIGHT, contentHeight / 5, left / Math.max(notSized, 1))),
  );
  return sized.map((height) => height ?? start);
}

/**
 * The height the price chart keeps, whatever the panes ask for: 60 pixels. Many panes on a very
 * low chart may take more of it, but never all.
 */
export function minimumPriceHeight(contentHeight: number, paneMinimums: number[]): number {
  if (paneMinimums.length === 0) return contentHeight;
  const leftByPanes = contentHeight - sum(paneMinimums);
  return Math.max(
    Math.min(MIN_PRICE_HEIGHT, Math.floor(contentHeight * 0.34)),
    Math.min(MIN_PRICE_HEIGHT, leftByPanes),
  );
}

/**
 * The heights the panes get. Heights that fit stay as they are. Without room for all of them, the
 * tallest panes shrink first, to one common height, and no pane goes below its least height.
 */
export function fitPaneHeights(desired: number[], paneMinimums: number[], contentHeight: number): number[] {
  const room = Math.max(Math.floor(contentHeight - minimumPriceHeight(contentHeight, paneMinimums)), 0);
  if (sum(desired) <= room) return [...desired];

  const least = sum(paneMinimums);
  if (least >= room) return paneMinimums.map((minimum) => Math.floor((minimum * room) / least));

  const heightsBelow = (ceiling: number) =>
    desired.map((height, index) => Math.max(paneMinimums[index], Math.min(height, ceiling)));
  let low = 0;
  let high = room;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (sum(heightsBelow(middle)) <= room) low = middle;
    else high = middle - 1;
  }

  // The pixels left over by the rounding go to the panes that were cut, one each.
  const heights = heightsBelow(low);
  const next = heightsBelow(low + 1);
  let left = room - sum(heights);
  return heights.map((height, index) => {
    if (left <= 0 || next[index] === height) return height;
    left -= 1;
    return height + 1;
  });
}

export interface PaneEdgeDrag {
  /** How far the line really goes, in pixels. Down is positive. */
  delta: number;
  /** The heights to save after the drag, for all panes that are not collapsed. */
  heights: IndicatorPaneHeights;
}

/**
 * Moves the line above a pane by `delta` pixels, from the heights that are on the screen. The pane
 * trades height with the nearest pane above it that is not collapsed, or else with the price chart.
 * Nothing else changes its height, and the line stops where one of the two has its least height.
 */
export function dragPaneEdge(
  layout: { contentHeight: number; priceHeight: number; paneHeights: number[] },
  paneIds: string[],
  saved: IndicatorPaneHeights,
  collapsed: CollapsedIndicatorPanes,
  paneId: string,
  delta: number,
): PaneEdgeDrag | null {
  const index = paneIds.indexOf(paneId);
  if (index < 0 || collapsed[paneId] || layout.paneHeights.length !== paneIds.length) return null;

  const minimums = minimumPaneHeights(paneIds, collapsed);
  let above = index - 1;
  while (above >= 0 && collapsed[paneIds[above]]) above -= 1;

  const roomAbove = above >= 0
    ? layout.paneHeights[above] - minimums[above]
    : layout.priceHeight - minimumPriceHeight(layout.contentHeight, minimums);
  const roomBelow = layout.paneHeights[index] - minimums[index];
  const moved = Math.round(delta) < 0
    ? -Math.min(-Math.round(delta), Math.max(Math.floor(roomAbove), 0))
    : Math.min(Math.round(delta), Math.max(Math.floor(roomBelow), 0));

  const heights: IndicatorPaneHeights = {};
  paneIds.forEach((id, position) => {
    if (collapsed[id]) return;
    const change = position === index ? -moved : position === above ? moved : 0;
    // A line that is where it was leaves every pane as it was saved.
    heights[id] = moved === 0
      ? saved[id] ?? DEFAULT_INDICATOR_PANE_HEIGHT
      : savedPaneHeight(layout.paneHeights[position] + change, layout.contentHeight);
  });
  // `|| 0` turns -0 into 0.
  return { delta: moved || 0, heights };
}

function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0);
}
