/**
 * Smooth UI Phase 2 D1: applies a layout preset through existing chart store actions
 * (`createChartTab`, `activateChartTab`, `setLayoutMode`) plus the `eod.ui` tile preset preference.
 * No workspace format change: saved workspaces still record only `single | tile`.
 * Takes a structural handle (the chart store state satisfies it) to avoid a store import cycle.
 */
import { planChartLayoutPreset, type ChartLayoutPreset } from '@/features/charts/chartLayoutPresets';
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

/** Auto-Tile command: clears any fixed preset so the automatic arrangement returns. */
export function applyAutoTileLayout(handle: Pick<ChartLayoutPresetHandle, 'setLayoutMode'>): void {
  void setUiPreferences({ tilePreset: 'auto' });
  handle.setLayoutMode('tile');
}
