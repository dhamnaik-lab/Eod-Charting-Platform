// UX-21: the chart tabs that were closed last, so that a closed tab can come back.
//
// A tab is kept in the form of a saved workspace: its symbol, time frame, drawings, indicators and
// sheets, and no price bars. The list lives in memory only, so a restart empties it.

import { create } from 'zustand';
import { createChartTabStateFromPersistedContent } from '@/features/charts/chartSheetWorkspaceService';
import { chartTabTimeframeLabel } from '@/features/charts/chartTimeFrameMenu';
import { serializeWorkspaceState, type PersistedChartTab } from '@/features/workspace/workspacePersistence';
import type { ChartTabState } from '@/store/chartStoreTypes';

/** The most closed tabs that are kept, over all entries. */
export const MAX_CLOSED_CHART_TABS = 20;

export const NO_CLOSED_CHART_TAB_MESSAGE = 'There is no closed tab to reopen.';

/** How the tabs were lost. A loaded layout and a reset leave other tabs in their place. */
export type ClosedChartTabsKind = 'close' | 'reset' | 'layout';

export interface ClosedChartTab {
  tab: PersistedChartTab;
  /** The place the tab had in the row. */
  index: number;
}

/** The tabs that one action closed. They come back together. */
export interface ClosedChartTabsEntry {
  id: string;
  /** For the message: "Closed NIFTY 5m". */
  message: string;
  tabs: ClosedChartTab[];
}

interface ClosedChartTabsState {
  /** Oldest first. */
  entries: readonly ClosedChartTabsEntry[];
}

export const useClosedChartTabsStore = create<ClosedChartTabsState>(() => ({ entries: [] }));

function describeTabs(tabs: readonly ClosedChartTab[]): string {
  if (tabs.length !== 1) return `${tabs.length} tabs`;
  const { tab } = tabs[0]!;
  return [tab.instrument?.symbol ?? tab.title, chartTabTimeframeLabel(tab)].filter(Boolean).join(' ');
}

function messageFor(kind: ClosedChartTabsKind, tabs: readonly ClosedChartTab[]): string {
  const what = describeTabs(tabs);
  if (kind === 'reset') return `Reset ${what} to blank`;
  return kind === 'layout' ? `The loaded layout replaced ${what}` : `Closed ${what}`;
}

/**
 * Keeps the tabs of `before` that `isClosed` names. A tab without a symbol is not kept.
 * Returns the new entry, or null when there was nothing to keep.
 */
export function rememberClosedChartTabs(
  before: readonly ChartTabState[],
  isClosed: (tab: ChartTabState) => boolean,
  kind: ClosedChartTabsKind = 'close',
): ClosedChartTabsEntry | null {
  const tabs: ClosedChartTab[] = [];
  before.forEach((tab, index) => {
    const instrument = tab.instrument ?? tab.requestedInstrument;
    if (!instrument || !isClosed(tab)) return;
    // The saved form takes the settings, drawings and sheets, and leaves the price bars behind.
    const [saved] = serializeWorkspaceState({ chartTabs: [{ ...tab, instrument }], activeChartTabId: tab.id }).chartTabs;
    if (saved) tabs.push({ tab: saved, index });
  });
  const kept = tabs.slice(-MAX_CLOSED_CHART_TABS);
  if (kept.length === 0) return null;

  const entry: ClosedChartTabsEntry = { id: crypto.randomUUID(), message: messageFor(kind, kept), tabs: kept };
  const entries = [...useClosedChartTabsStore.getState().entries, entry];
  let count = entries.reduce((sum, item) => sum + item.tabs.length, 0);
  while (count > MAX_CLOSED_CHART_TABS && entries.length > 1) {
    count -= entries.shift()!.tabs.length;
  }
  useClosedChartTabsStore.setState({ entries });
  return entry;
}

/** Takes the entry with the given id out of the list, or the newest one when no id is given. */
export function takeClosedChartTabs(entryId?: string): ClosedChartTabsEntry | null {
  const { entries } = useClosedChartTabsStore.getState();
  const entry = entryId === undefined ? entries[entries.length - 1] : entries.find((item) => item.id === entryId);
  if (!entry) return null;
  useClosedChartTabsStore.setState({ entries: entries.filter((item) => item !== entry) });
  return entry;
}

export function clearClosedChartTabs(): void {
  if (useClosedChartTabsStore.getState().entries.length > 0) useClosedChartTabsStore.setState({ entries: [] });
}

export interface RestoredChartTabs {
  chartTabs: ChartTabState[];
  /** The tabs that came back, in the order of the row. */
  restoredTabIds: string[];
}

/**
 * Puts the tabs of an entry back at their old places, beside the open tabs. Nothing open is
 * replaced. A tab whose id is in use gets a new one; the ids of its drawings stay, because alerts
 * are linked to them. The bars are read again afterwards.
 */
export function restoreClosedChartTabs(
  openTabs: readonly ChartTabState[],
  entry: ClosedChartTabsEntry,
): RestoredChartTabs {
  const chartTabs = [...openTabs];
  const usedIds = new Set(openTabs.map((tab) => tab.id));
  const restoredTabIds: string[] = [];
  for (const closed of [...entry.tabs].sort((left, right) => left.index - right.index)) {
    const id = usedIds.has(closed.tab.id) ? crypto.randomUUID() : closed.tab.id;
    usedIds.add(id);
    const index = Math.max(0, Math.min(closed.index, chartTabs.length));
    chartTabs.splice(index, 0, createChartTabStateFromPersistedContent(closed.tab, index, {
      id,
      sheets: closed.tab.sheets,
      activeSheetId: closed.tab.activeSheetId,
      layoutMode: closed.tab.layoutMode,
    }));
    restoredTabIds.push(id);
  }
  return { chartTabs, restoredTabIds };
}
