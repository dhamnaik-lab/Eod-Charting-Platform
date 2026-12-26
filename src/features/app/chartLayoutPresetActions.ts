/**
 * Applies a layout preset from the menus, the command palette and Chart Layouts.
 *
 * UX-26: each tab has its own grid. A preset is the grid of the tab shown; a grid with more
 * places than the tab has charts is filled with blank charts in that tab. Single maximizes the
 * selected chart and closes nothing. The `tilePreset` preference is no longer used for the screen.
 * Takes a structural handle (the chart store state satisfies it) to avoid a store import cycle.
 */
import { getChartLayoutPresetInfo, type ChartLayoutPreset, type ChartTilePreset } from '@/features/charts/chartLayoutPresets';
import { chartGroupCanUseGrid } from '@/features/workspace/chartGroupActions';
import { findChartGroup, type ChartGroupState } from '@/features/workspace/chartGroups';

export interface ChartLayoutPresetHandle {
  chartGroups: readonly ChartGroupState[];
  activeChartTabId: string;
  setChartGroupGrid(groupId: string, grid: ChartTilePreset): void;
  setLayoutMode(mode: 'single' | 'tile'): void;
  addToast?(message: string, type?: 'info' | 'success' | 'warning' | 'error', title?: string): void;
}

export function hasLayoutPresetHandle(value: object): value is ChartLayoutPresetHandle {
  const handle = value as Partial<ChartLayoutPresetHandle>;
  return typeof handle.setChartGroupGrid === 'function' && Array.isArray(handle.chartGroups);
}

/** Why a grid cannot be chosen for a tab, or null when it can. */
export function chartGridUnavailableReason(chartCount: number, grid: ChartTilePreset): string | null {
  if (chartGroupCanUseGrid(chartCount, grid)) return null;
  const info = getChartLayoutPresetInfo(grid as ChartLayoutPreset);
  return `This tab has ${chartCount} charts, and ${info.label} has places for ${info.slots}.`;
}

function applyGrid(handle: ChartLayoutPresetHandle, grid: ChartTilePreset): void {
  const group = findChartGroup(handle.chartGroups, handle.activeChartTabId);
  if (!group) return;
  const reason = chartGridUnavailableReason(group.chartIds.length, grid);
  if (reason) {
    handle.addToast?.(reason, 'info', 'Layout');
    return;
  }
  // A maximized chart goes back among the others first, so the grid is seen.
  handle.setLayoutMode('tile');
  handle.setChartGroupGrid(group.id, grid);
}

export function applyChartLayoutPreset(handle: ChartLayoutPresetHandle, id: ChartLayoutPreset): void {
  if (id === 'single') handle.setLayoutMode('single');
  else applyGrid(handle, id);
}

/** Auto-Tile command: the tab shown arranges its charts by itself. */
export function applyAutoTileLayout(handle: ChartLayoutPresetHandle): void {
  applyGrid(handle, 'auto');
}
