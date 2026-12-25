// Applies the Daily and Intraday arrangements (UX-07) and goes back to the
// person's own one. What it was is kept on this PC until they go back.
// Takes a structural handle, which the chart store satisfies, to avoid a store
// import cycle.

import type { ChartTimeframe } from '@/engine/types';
import {
  CHART_ARRANGEMENTS,
  arrangeChartTabs,
  restoreChartTabs,
  type ChartArrangementId,
} from '@/features/charts/chartArrangement';
import { normalizeTilePreset, type ChartTilePreset } from '@/features/charts/chartLayoutPresets';
import { readChartTimeframePreferences, writeChartTimeframePreferences } from '@/features/charts/chartTimeFrameMenu';
import type { ChartTabState } from '@/store/chartStoreTypes';
import { getUiPreferences, setUiPreferences } from './uiPreferences';

export interface ChartArrangementHandle {
  chartTabs: ChartTabState[];
  activeChartTabId: string;
  workspaceLayoutMode: string;
  arrangeCharts(next: { chartTabs: ChartTabState[]; activeChartTabId: string; layoutMode: 'single' | 'tile' }): void;
  addToast(message: string, type?: 'info' | 'success' | 'warning' | 'error', title?: string): void;
}

export const OWN_ARRANGEMENT_KEY = 'eod-chart.own-arrangement.v1';

interface OwnArrangement {
  tabIds: string[];
  activeChartTabId: string;
  addedTabIds: string[];
  layoutMode: 'single' | 'tile';
  tilePreset: ChartTilePreset;
  buttons: ChartTimeframe[];
}

export function hasArrangementHandle(value: object): value is ChartArrangementHandle {
  return typeof (value as Partial<ChartArrangementHandle>).arrangeCharts === 'function';
}

function texts(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function readOwnArrangement(): OwnArrangement | null {
  try {
    const kept = JSON.parse(window.localStorage.getItem(OWN_ARRANGEMENT_KEY) ?? 'null') as Record<string, unknown> | null;
    if (!kept || typeof kept !== 'object') return null;
    return {
      tabIds: texts(kept.tabIds),
      activeChartTabId: typeof kept.activeChartTabId === 'string' ? kept.activeChartTabId : '',
      addedTabIds: texts(kept.addedTabIds),
      layoutMode: kept.layoutMode === 'tile' ? 'tile' : 'single',
      tilePreset: normalizeTilePreset(kept.tilePreset),
      // Checked again when they are written.
      buttons: texts(kept.buttons) as ChartTimeframe[],
    };
  } catch {
    return null;
  }
}

function keepOwnArrangement(own: OwnArrangement | null): void {
  try {
    if (own) window.localStorage.setItem(OWN_ARRANGEMENT_KEY, JSON.stringify(own));
    else window.localStorage.removeItem(OWN_ARRANGEMENT_KEY);
  } catch {
    // Without storage the arrangement still applies; only the way back is not kept.
  }
}

function showButtons(favorites: ChartTimeframe[]): void {
  writeChartTimeframePreferences({ ...readChartTimeframePreferences(), favorites });
}

export function applyChartArrangement(handle: ChartArrangementHandle, id: ChartArrangementId): void {
  const arrangement = CHART_ARRANGEMENTS.find((item) => item.id === id)!;
  const arranged = arrangeChartTabs(handle.chartTabs, handle.activeChartTabId, arrangement.timeframes);
  if (!arranged) {
    handle.addToast('Open a symbol first. The arrangement then shows its charts.', 'info', 'Arrangement');
    return;
  }
  // From one arrangement to the other, the way back still leads to the person's own.
  const own = readOwnArrangement();
  keepOwnArrangement(own
    ? { ...own, addedTabIds: [...own.addedTabIds, ...arranged.addedTabIds] }
    : {
        tabIds: handle.chartTabs.map((tab) => tab.id),
        activeChartTabId: handle.activeChartTabId,
        addedTabIds: arranged.addedTabIds,
        layoutMode: handle.workspaceLayoutMode === 'single' ? 'single' : 'tile',
        tilePreset: getUiPreferences().tilePreset,
        buttons: readChartTimeframePreferences().favorites,
      });
  if (arrangement.tilePreset) void setUiPreferences({ tilePreset: arrangement.tilePreset });
  showButtons([...arrangement.buttons]);
  handle.arrangeCharts({
    chartTabs: arranged.chartTabs,
    activeChartTabId: arranged.activeChartTabId,
    layoutMode: arrangement.tilePreset ? 'tile' : 'single',
  });
}

/** False when there is nothing to go back to. */
export function restoreOwnArrangement(handle: ChartArrangementHandle): boolean {
  const own = readOwnArrangement();
  if (!own) return false;
  void setUiPreferences({ tilePreset: own.tilePreset });
  showButtons(own.buttons);
  handle.arrangeCharts({ ...restoreChartTabs(handle.chartTabs, handle.activeChartTabId, own), layoutMode: own.layoutMode });
  keepOwnArrangement(null);
  return true;
}
