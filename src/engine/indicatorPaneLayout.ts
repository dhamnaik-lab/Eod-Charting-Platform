// How tall the indicator panes are, and what a drag of the line above one does.
//
// A pane has no greatest height of its own. Only the room on the chart limits it:
// the price chart and the other panes keep their least heights.

import type { CollapsedIndicatorPanes, IndicatorPaneHeights } from './types';

export const MIN_INDICATOR_PANE_HEIGHT = 40;
export const COLLAPSED_INDICATOR_PANE_HEIGHT = 32;

/** The least height of each pane on the chart, in the order of `paneIds`. */
export function minimumPaneHeights(paneIds: string[], collapsed: CollapsedIndicatorPanes): number[] {
  return paneIds.map((paneId) => (collapsed[paneId] ? COLLAPSED_INDICATOR_PANE_HEIGHT : MIN_INDICATOR_PANE_HEIGHT));
}

/**
 * The height the price chart keeps, whatever the panes ask for: about a third of the chart, up to
 * 180 pixels. Many panes on a short chart may take more of it, but never all.
 */
export function minimumPriceHeight(contentHeight: number, paneMinimums: number[]): number {
  if (paneMinimums.length === 0) return contentHeight;
  const third = Math.floor(contentHeight * 0.34);
  const wanted = Math.min(180, Math.max(72, third));
  const leftByPanes = contentHeight - sum(paneMinimums);
  return Math.max(Math.min(72, third), Math.min(wanted, leftByPanes));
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
  /** The heights after the drag of all panes that are not collapsed. */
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
    heights[id] = layout.paneHeights[position] + change;
  });
  // `|| 0` turns -0 into 0.
  return { delta: moved || 0, heights };
}

function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0);
}
