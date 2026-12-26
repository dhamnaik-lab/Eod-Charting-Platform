// Applies the Daily and Intraday arrangements (UX-07).
//
// UX-26: an arrangement opens one new tab with its charts. It rearranges
// nothing and leaves the time frame buttons alone, so there is no way back to
// keep: closing the new tab is the way back.
// Takes a structural handle, which the chart store satisfies, to avoid a store
// import cycle.

import type { ChartTimeframe } from '@/engine/types';
import {
  CHART_ARRANGEMENTS,
  buildArrangementCharts,
  type ChartArrangementId,
} from '@/features/charts/chartArrangement';
import { readChartTimeframePreferences, writeChartTimeframePreferences } from '@/features/charts/chartTimeFrameMenu';
import type { ChartGroupGrid } from '@/features/workspace/chartGroups';
import type { ChartTabState } from '@/store/chartStoreTypes';

export interface ChartArrangementHandle {
  chartTabs: ChartTabState[];
  activeChartTabId: string;
  openChartGroup(next: { charts: ChartTabState[]; grid: ChartGroupGrid; title?: string }): void;
  addToast(message: string, type?: 'info' | 'success' | 'warning' | 'error', title?: string): void;
}

/**
 * Where an arrangement kept the person's own one before UX-26, so that "Back to My Arrangement"
 * could bring it back. Only read once more, by `restoreKeptArrangementButtons`.
 */
export const OWN_ARRANGEMENT_KEY = 'eod-chart.own-arrangement.v1';

export function hasArrangementHandle(value: object): value is ChartArrangementHandle {
  return typeof (value as Partial<ChartArrangementHandle>).openChartGroup === 'function';
}

export function applyChartArrangement(handle: ChartArrangementHandle, id: ChartArrangementId): void {
  const arrangement = CHART_ARRANGEMENTS.find((item) => item.id === id)!;
  const shown = handle.chartTabs.find((tab) => tab.id === handle.activeChartTabId);
  const charts = buildArrangementCharts(shown, arrangement.timeframes);
  if (!charts) {
    handle.addToast('Open a symbol first. The arrangement then shows its charts.', 'info', 'Arrangement');
    return;
  }
  handle.openChartGroup({ charts, grid: arrangement.tilePreset ?? 'single' });
}

/**
 * UX-26: an arrangement used to change the time frame buttons, and "Back to My Arrangement"
 * brought them back. That command is gone. When an arrangement was still applied at the last
 * close, its kept buttons are put back here, once, and the kept arrangement is deleted. The open
 * charts stay as they are. True when buttons were put back.
 */
export function restoreKeptArrangementButtons(): boolean {
  try {
    const raw = window.localStorage.getItem(OWN_ARRANGEMENT_KEY);
    if (raw === null) return false;
    window.localStorage.removeItem(OWN_ARRANGEMENT_KEY);
    const kept = JSON.parse(raw) as { buttons?: unknown } | null;
    const buttons = Array.isArray(kept?.buttons)
      ? kept.buttons.filter((item): item is string => typeof item === 'string')
      : [];
    if (buttons.length === 0) return false;
    // The buttons are checked again when they are written.
    writeChartTimeframePreferences({ ...readChartTimeframePreferences(), favorites: buttons as ChartTimeframe[] });
    return true;
  } catch {
    return false;
  }
}
