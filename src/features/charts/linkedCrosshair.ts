// The crosshair link of a tab (UX-27): what a chart does with the crosshair of another chart.
//
// Pure rules. The chart under the pointer puts its time into the store and takes it away when the
// pointer leaves; the other charts of its tab follow, each through its own engine.

import type { OHLCBar } from '@/engine/types';
import { findCrosshairBarIndex } from '@/features/charts/drawingTimeframeAnchorService';
import type { SyncedCrosshair } from '@/store/uiStore';

interface FollowingChart {
  tabId: string | null;
  /** The charts of its tab, with the crosshair link on. */
  linkedChartIds: readonly string[];
  bars: readonly OHLCBar[];
  /** True while the chart may show the line of another chart's crosshair. */
  follows: boolean;
}

export interface LinkedCrosshairStep {
  follows: boolean;
  /** The bar the line goes to, null to take the line away. Absent: the chart's crosshair is left alone. */
  barIndex?: number | null;
}

export function nextLinkedCrosshairStep(synced: SyncedCrosshair | null, chart: FollowingChart): LinkedCrosshairStep {
  // The chart under the pointer has its own crosshair, which nothing here may take away.
  if (synced && synced.tabId === chart.tabId) return { follows: false };
  // The pointer left the chart that was followed, or stands on a chart that is not linked with this one.
  if (!synced || synced.tabId === null || !chart.linkedChartIds.includes(synced.tabId)) {
    return chart.follows ? { follows: false, barIndex: null } : { follows: false };
  }
  // Without a bar for that time the line is taken away: a stale one would point at a wrong day.
  const barIndex = findCrosshairBarIndex(chart.bars, synced);
  return { follows: true, barIndex: barIndex >= 0 ? barIndex : null };
}
