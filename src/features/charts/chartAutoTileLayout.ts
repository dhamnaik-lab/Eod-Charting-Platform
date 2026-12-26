/**
 * Before UX-26 at most six charts were visible in Auto-Tile, and extra chart tabs stayed open.
 * This is still how a workspace saved before the tabs is read: these six became one tab.
 */
export function getVisibleTileTabs<T extends { id: string }>(
  tabs: readonly T[],
  activeTabId: string,
): T[] {
  const visible = tabs.slice(0, 6);
  if (tabs.length > 6 && !visible.some((tab) => tab.id === activeTabId)) {
    const selected = tabs.find((tab) => tab.id === activeTabId);
    if (selected) visible[5] = selected;
  }
  return visible;
}

export interface AutoTileGeometry {
  columns: number;
  spans: number[];
  /** Rows a chart stands across. One each when absent. */
  rowSpans?: number[];
  minRowHeight: number;
}

/** UX-28: the most charts the automatic grid lays out, which is the most a tab holds. */
export const MAX_AUTO_TILE_CHARTS = 10;

/** UX-28: a chart is not made narrower than this. A grid takes fewer columns instead. */
export const MIN_TILE_WIDTH = 240;

/** UX-28: with many charts a row is not made lower than this. The grid scrolls instead. */
export const MIN_TILE_ROW_HEIGHT = 200;

export function getAutoTileGeometry(count: number, width: number): AutoTileGeometry {
  const n = Math.max(1, Math.min(MAX_AUTO_TILE_CHARTS, Math.floor(count)));
  const available = Number.isFinite(width) ? Math.max(0, width) : 1200;
  // UX-28: from seven charts on, the rows keep a height that can be read, and the grid scrolls.
  const minRowHeight = n > 6 ? MIN_TILE_ROW_HEIGHT : 0;
  if (available < 700) {
    return { columns: 1, spans: Array(n).fill(1), minRowHeight: 225 };
  }
  if (available < 1200) {
    if (n === 1) return { columns: 1, spans: [1], minRowHeight: 0 };
    // An odd chart out takes the whole last row.
    if (n % 2 === 1) return { columns: 2, spans: [...Array(n - 1).fill(1), 2], minRowHeight };
    return { columns: 2, spans: Array(n).fill(1), minRowHeight };
  }
  if (n === 5) return { columns: 6, spans: [2, 2, 2, 3, 3], minRowHeight: 0 };
  // Seven: four above and three below, each row filled.
  if (n === 7) return { columns: 12, spans: [3, 3, 3, 3, 4, 4, 4], minRowHeight };
  const columns = n <= 3 ? n : n === 4 ? 2 : n <= 6 || n === 9 ? 3 : n === 8 ? 4 : 5;
  return { columns, spans: Array(n).fill(1), minRowHeight };
}
