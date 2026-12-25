/**
 * Smooth UI Phase 2 D1: applies a layout preset through existing chart store actions
 * (`createChartTab`, `activateChartTab`, `setLayoutMode`) plus the `eod.ui` tile preset preference.
 * The autosaved workspace still records only `single | tile`; a layout saved by name also keeps its
 * grid (UX-06).
 * Takes a structural handle (the chart store state satisfies it) to avoid a store import cycle.
 */
import { planChartLayoutPreset, type ChartLayoutPreset } from '@/features/charts/chartLayoutPresets';
import { parsePersistedWorkspace } from '@/features/workspace/workspacePersistence';
import { setUiPreferences } from './uiPreferences';

export interface ChartLayoutPresetHandle {
  chartTabs: readonly { id: string }[];
  activeChartTabId: string;
  createChartTab(): void;
  activateChartTab(tabId: string): void;
  setLayoutMode(mode: 'single' | 'tile'): void;
}

export function applyChartLayoutPreset(handle: ChartLayoutPresetHandle, id: ChartLayoutPreset): void {
  const plan = planChartLayoutPreset(id, handle.chartTabs.length);
  const originalActiveId = handle.activeChartTabId;
  for (let index = 0; index < plan.tabsToCreate; index += 1) handle.createChartTab();
  // createChartTab activates the new blank tab; keep the user's current chart in focus.
  if (plan.tabsToCreate > 0) handle.activateChartTab(originalActiveId);
  if (plan.tilePreset !== null) void setUiPreferences({ tilePreset: plan.tilePreset });
  handle.setLayoutMode(plan.layoutMode);
}

/** UX-06: brings back the grid a layout was saved with. One saved before that keeps the grid now chosen. */
export function restoreLayoutTilePreset(layoutData: string): void {
  const tilePreset = parsePersistedWorkspace(layoutData)?.tilePreset;
  if (tilePreset) void setUiPreferences({ tilePreset });
}

/** Auto-Tile command: clears any fixed preset so the automatic arrangement returns. */
export function applyAutoTileLayout(handle: Pick<ChartLayoutPresetHandle, 'setLayoutMode'>): void {
  void setUiPreferences({ tilePreset: 'auto' });
  handle.setLayoutMode('tile');
}
