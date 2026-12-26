/**
 * Smooth UI Phase 2 D1: one-click layout presets: the grids, and how each lays its charts out.
 *
 * UX-26: each tab has its own grid, kept with the tab in the store and in the saved workspace
 * (`chartGroups.ts`). The `tilePreset` UI preference of the `eod.ui` bag is no longer used for
 * the screen. It is read once more for a workspace saved without tabs: with `getChartsOnScreen`
 * it says which of its charts were on screen together, and so become one tab.
 */
import { getAutoTileGeometry, getVisibleTileTabs, type AutoTileGeometry } from './chartAutoTileLayout';

export type ChartTilePreset = 'auto' | '2x1' | '1x2' | '2x2' | '1+2';
export type ChartLayoutPreset = 'single' | Exclude<ChartTilePreset, 'auto'>;

export const DEFAULT_TILE_PRESET: ChartTilePreset = 'auto';

export interface ChartLayoutPresetInfo {
  id: ChartLayoutPreset;
  label: string;
  description: string;
  columns: number;
  slots: number;
}

export const CHART_LAYOUT_PRESETS: readonly ChartLayoutPresetInfo[] = [
  { id: 'single', label: 'Single', description: 'One chart', columns: 1, slots: 1 },
  { id: '2x1', label: '2 × 1 (side by side)', description: 'Two charts side by side', columns: 2, slots: 2 },
  { id: '1x2', label: '1 × 2 (stacked)', description: 'Two charts stacked', columns: 1, slots: 2 },
  { id: '2x2', label: '2 × 2 grid', description: 'Four charts in a grid', columns: 2, slots: 4 },
  { id: '1+2', label: '1 + 2 (one large)', description: 'One large chart with two beside it', columns: 3, slots: 3 },
];

export function isChartLayoutPreset(value: unknown): value is ChartLayoutPreset {
  return CHART_LAYOUT_PRESETS.some((preset) => preset.id === value);
}

export function normalizeTilePreset(value: unknown): ChartTilePreset {
  return value === '2x1' || value === '1x2' || value === '2x2' || value === '1+2' ? value : DEFAULT_TILE_PRESET;
}

export function getChartLayoutPresetInfo(id: ChartLayoutPreset): ChartLayoutPresetInfo {
  return CHART_LAYOUT_PRESETS.find((preset) => preset.id === id) ?? CHART_LAYOUT_PRESETS[0];
}

export interface ChartLayoutPresetPlan {
  layoutMode: 'single' | 'tile';
  /** Null for Single: the last tile preset is kept so returning to tiles restores it. */
  tilePreset: ChartTilePreset | null;
  /** Blank chart tabs to add so every preset slot has a chart. */
  tabsToCreate: number;
}

export function planChartLayoutPreset(id: ChartLayoutPreset, openTabCount: number): ChartLayoutPresetPlan {
  if (id === 'single') return { layoutMode: 'single', tilePreset: null, tabsToCreate: 0 };
  const { slots } = getChartLayoutPresetInfo(id);
  return {
    layoutMode: 'tile',
    tilePreset: id,
    tabsToCreate: Math.max(0, slots - Math.max(0, Math.floor(openTabCount))),
  };
}

/** Visible tiles: Auto-Tile keeps its cap of six; a fixed preset shows its slot count, active tab included. */
export function getPresetVisibleTileTabs<T extends { id: string }>(
  tabs: readonly T[],
  activeTabId: string,
  preset: ChartTilePreset,
): T[] {
  if (preset === 'auto') return getVisibleTileTabs(tabs, activeTabId);
  const { slots } = getChartLayoutPresetInfo(preset);
  const visible = tabs.slice(0, slots);
  if (tabs.length > slots && !visible.some((tab) => tab.id === activeTabId)) {
    const selected = tabs.find((tab) => tab.id === activeTabId);
    if (selected) visible[slots - 1] = selected;
  }
  return visible;
}

export interface ChartsOnScreenInput<T extends { id: string }> {
  chartTabs: readonly T[];
  activeChartTabId: string;
  /** `single`, or any of the tile modes. */
  layoutMode: string;
  maximizedChartTabId: string | null;
  /** The chosen grid. */
  tilePreset: ChartTilePreset;
}

/**
 * UX-25: which charts were on screen under one chosen grid for all charts. Since UX-26 the screen
 * and the loaders use `chartsOnScreen` of `chartGroups.ts`; this rule only works the tabs out for
 * a workspace saved before the tabs.
 */
export function getChartsOnScreen<T extends { id: string }>(input: ChartsOnScreenInput<T>): T[] {
  const { chartTabs, activeChartTabId, maximizedChartTabId } = input;
  if (input.layoutMode !== 'single' && !maximizedChartTabId) {
    return getPresetVisibleTileTabs(chartTabs, activeChartTabId, input.tilePreset);
  }
  // One chart: the maximized one, else the active one, else the first.
  const shown = chartTabs.find((tab) => tab.id === (maximizedChartTabId ?? activeChartTabId))
    ?? (maximizedChartTabId ? undefined : chartTabs[0]);
  return shown ? [shown] : [];
}

export function getPresetTileGeometry(preset: ChartTilePreset, count: number, width: number): AutoTileGeometry {
  if (preset === 'auto') return getAutoTileGeometry(count, width);
  const n = Math.max(1, Math.floor(count));
  // UX-07: the first chart takes two of three columns and both rows. With fewer charts they stand side by side.
  if (preset === '1+2' && n >= 3) return { columns: 3, spans: [2, 1, 1], rowSpans: [2, 1, 1], minRowHeight: 0 };
  const { columns } = getChartLayoutPresetInfo(preset);
  const effectiveColumns = Math.min(columns, n);
  return { columns: effectiveColumns, spans: Array(n).fill(1), minRowHeight: 0 };
}

/** The checked preset in menus/dialogs for the current layout state. */
export function getActiveChartLayoutPreset(
  layoutMode: string,
  preset: ChartTilePreset,
): ChartLayoutPreset | 'auto' {
  if (layoutMode === 'single') return 'single';
  return preset;
}
