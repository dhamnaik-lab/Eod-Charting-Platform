// UX-21: the chart tabs that were closed last, so that a closed tab can come back.
//
// A chart is kept in the form of a saved workspace: its symbol, time frame, drawings, indicators
// and sheets, and no price bars. The list lives in memory only, so a restart empties it.
//
// UX-26: a tab can hold several charts. A closed tab comes back whole, with its charts, their
// order, its grid and its name. One chart closed out of a tab goes back into that tab.

import { create } from 'zustand';
import { createChartTabStateFromPersistedContent } from '@/features/charts/chartSheetWorkspaceService';
import { chartTabTimeframeLabel } from '@/features/charts/chartTimeFrameMenu';
import {
  MAX_CHARTS_IN_TAB,
  chartGroupAutoName,
  repairChartGroups,
  type ChartGroupGrid,
  type ChartGroupLinks,
  type ChartGroupState,
} from '@/features/workspace/chartGroups';
import { serializeWorkspaceState, type PersistedChartTab } from '@/features/workspace/workspacePersistence';
import type { ChartTabState } from '@/store/chartStoreTypes';

/** The most closed tabs that are kept, over all entries. */
export const MAX_CLOSED_CHART_TABS = 20;

/** UX-26: the most closed charts that are kept, over all entries. */
export const MAX_CLOSED_CHARTS = 100;

export const NO_CLOSED_CHART_TAB_MESSAGE = 'There is no closed tab to reopen.';

/** How the tabs were lost. A loaded layout and a reset leave other tabs in their place. */
export type ClosedChartTabsKind = 'close' | 'reset' | 'layout';

export interface ClosedChartTab {
  tab: PersistedChartTab;
  /** The place the chart had in the row. */
  index: number;
  /** UX-26: the tab the chart stood in. Absent in an entry kept without tabs. */
  groupId?: string;
}

/** UX-26: a tab that was closed whole. */
export interface ClosedChartGroup {
  id: string;
  title?: string;
  grid: ChartGroupGrid;
  activeChartId: string;
  /** UX-27: the links of the tab. */
  links?: ChartGroupLinks;
}

/** The charts that one action closed. They come back together. */
export interface ClosedChartTabsEntry {
  id: string;
  /** For the message: "Closed NIFTY 5m". */
  message: string;
  tabs: ClosedChartTab[];
  /** UX-26: the tabs among them that were closed whole. A chart of another tab was closed alone. */
  groups?: ClosedChartGroup[];
}

interface ClosedChartTabsState {
  /** Oldest first. */
  entries: readonly ClosedChartTabsEntry[];
}

export const useClosedChartTabsStore = create<ClosedChartTabsState>(() => ({ entries: [] }));

/** The charts of an entry by tab: a tab closed whole is one unit, and so is a chart closed alone. */
function unitsOf(entry: Pick<ClosedChartTabsEntry, 'tabs' | 'groups'>): ClosedChartTab[][] {
  const whole = new Set((entry.groups ?? []).map((group) => group.id));
  const units: ClosedChartTab[][] = [];
  const unitByGroupId = new Map<string, ClosedChartTab[]>();
  for (const closed of entry.tabs) {
    if (closed.groupId === undefined || !whole.has(closed.groupId)) {
      units.push([closed]);
      continue;
    }
    let unit = unitByGroupId.get(closed.groupId);
    if (!unit) {
      unit = [];
      unitByGroupId.set(closed.groupId, unit);
      units.push(unit);
    }
    unit.push(closed);
  }
  return units;
}

function describeChart({ tab }: ClosedChartTab): string {
  return [tab.instrument?.symbol ?? tab.title, chartTabTimeframeLabel(tab)].filter(Boolean).join(' ');
}

function describeUnits(units: readonly ClosedChartTab[][], groups: readonly ClosedChartGroup[]): string {
  if (units.length !== 1) return `${units.length} tabs`;
  const unit = units[0]!;
  if (unit.length === 1) return describeChart(unit[0]!);
  const title = groups.find((group) => group.id === unit[0]!.groupId)?.title;
  return title ?? chartGroupAutoName({ chartIds: unit.map(({ tab }) => tab.id) }, unit[0]!.tab) ?? `${unit.length} charts`;
}

function messageFor(kind: ClosedChartTabsKind, what: string): string {
  if (kind === 'reset') return `Reset ${what} to blank`;
  return kind === 'layout' ? `The loaded layout replaced ${what}` : `Closed ${what}`;
}

/**
 * Keeps the charts of `before` that `isClosed` names. A chart without a symbol is not kept.
 * `beforeGroups` are the tabs of `before`; without them each chart counts as a tab of its own.
 * Returns the new entry, or null when there was nothing to keep.
 */
export function rememberClosedChartTabs(
  before: readonly ChartTabState[],
  isClosed: (tab: ChartTabState) => boolean,
  kind: ClosedChartTabsKind = 'close',
  beforeGroups?: readonly ChartGroupState[] | null,
): ClosedChartTabsEntry | null {
  const groupOfChart = new Map<string, ChartGroupState>();
  for (const group of beforeGroups ?? []) {
    for (const chartId of group.chartIds) groupOfChart.set(chartId, group);
  }
  const closedIds = new Set(before.filter(isClosed).map((tab) => tab.id));
  const isWhole = (group: ChartGroupState) => group.chartIds.every((chartId) => closedIds.has(chartId));

  const closedTabs: ClosedChartTab[] = [];
  const wholeGroups = new Map<string, ClosedChartGroup>();
  before.forEach((tab, index) => {
    const instrument = tab.instrument ?? tab.requestedInstrument;
    if (!instrument || !closedIds.has(tab.id)) return;
    // The saved form takes the settings, drawings and sheets, and leaves the price bars behind.
    const [saved] = serializeWorkspaceState({ chartTabs: [{ ...tab, instrument }], activeChartTabId: tab.id }).chartTabs;
    if (!saved) return;
    const group = groupOfChart.get(tab.id);
    closedTabs.push({ tab: saved, index, ...(group ? { groupId: group.id } : {}) });
    if (group && isWhole(group) && !wholeGroups.has(group.id)) {
      wholeGroups.set(group.id, {
        id: group.id,
        ...(group.title ? { title: group.title } : {}),
        grid: group.grid,
        activeChartId: group.activeChartId,
        ...(group.links ? { links: group.links } : {}),
      });
    }
  });

  // The newest tabs of one action are kept, within both limits.
  const allGroups = [...wholeGroups.values()];
  let units = unitsOf({ tabs: closedTabs, groups: allGroups }).slice(-MAX_CLOSED_CHART_TABS);
  while (units.length > 1 && units.reduce((sum, unit) => sum + unit.length, 0) > MAX_CLOSED_CHARTS) units = units.slice(1);
  const kept = units.flat();
  if (kept.length === 0) return null;
  const keptGroups = allGroups.filter((group) => kept.some((closed) => closed.groupId === group.id));

  const entry: ClosedChartTabsEntry = {
    id: crypto.randomUUID(),
    message: messageFor(kind, describeUnits(units, keptGroups)),
    tabs: kept,
    ...(keptGroups.length > 0 ? { groups: keptGroups } : {}),
  };
  const entries = [...useClosedChartTabsStore.getState().entries, entry];
  const tabCount = () => entries.reduce((sum, item) => sum + unitsOf(item).length, 0);
  const chartCount = () => entries.reduce((sum, item) => sum + item.tabs.length, 0);
  while (entries.length > 1 && (tabCount() > MAX_CLOSED_CHART_TABS || chartCount() > MAX_CLOSED_CHARTS)) {
    entries.shift();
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
  /** UX-26: the tabs afterwards. */
  chartGroups: ChartGroupState[];
  /** The charts that came back, in the order of the row. */
  restoredTabIds: string[];
  /** UX-26: the tabs that came back whole. */
  restoredGroupIds: string[];
}

/**
 * Puts the charts of an entry back at their old places, beside the open ones. Nothing open is
 * replaced. A chart whose id is in use gets a new one; the ids of its drawings stay, because
 * alerts are linked to them. The bars are read again afterwards.
 *
 * UX-26: a tab that was closed whole comes back whole. A chart that was closed alone goes back
 * into its tab when that is open and has room, else into a tab of its own.
 */
export function restoreClosedChartTabs(
  openTabs: readonly ChartTabState[],
  entry: ClosedChartTabsEntry,
  openGroups?: readonly ChartGroupState[] | null,
): RestoredChartTabs {
  const open = repairChartGroups({
    chartTabs: [...openTabs], chartGroups: openGroups ?? null, activeChartTabId: '', maximizedChartTabId: null,
  });
  const chartTabs = [...open.chartTabs];
  const groups: ChartGroupState[] = open.chartGroups.map((group) => ({ ...group, chartIds: [...group.chartIds] }));
  const usedIds = new Set(chartTabs.map((tab) => tab.id));
  const closedGroups = new Map((entry.groups ?? []).map((group) => [group.id, group]));
  const restoredGroups = new Map<string, ChartGroupState>();
  const restoredTabIds: string[] = [];

  const placeOf = (chartId: string) => chartTabs.findIndex((tab) => tab.id === chartId);
  for (const closed of [...entry.tabs].sort((left, right) => left.index - right.index)) {
    const id = usedIds.has(closed.tab.id) ? crypto.randomUUID() : closed.tab.id;
    usedIds.add(id);
    const oldPlace = Math.max(0, Math.min(closed.index, chartTabs.length));
    let place = oldPlace;

    const whole = closed.groupId === undefined ? undefined : closedGroups.get(closed.groupId);
    const openGroup = whole || closed.groupId === undefined ? undefined : groups.find((group) => group.id === closed.groupId);
    if (whole) {
      let group = restoredGroups.get(whole.id);
      if (!group) {
        const groupId = groups.some((item) => item.id === whole.id) ? crypto.randomUUID() : whole.id;
        group = {
          id: groupId, ...(whole.title ? { title: whole.title } : {}), grid: whole.grid, activeChartId: id,
          ...(whole.links ? { links: whole.links } : {}), chartIds: [],
        };
        restoredGroups.set(whole.id, group);
        groups.push(group);
      } else {
        // After the charts of the tab that are back already, so the order stays.
        place = placeOf(group.chartIds[group.chartIds.length - 1]!) + 1;
      }
      group.chartIds.push(id);
      if (closed.tab.id === whole.activeChartId) group.activeChartId = id;
    } else if (openGroup && openGroup.chartIds.length < MAX_CHARTS_IN_TAB) {
      const places = openGroup.chartIds.map(placeOf).filter((index) => index >= 0);
      place = Math.max(Math.min(...places), Math.min(oldPlace, Math.max(...places) + 1));
      openGroup.chartIds.push(id);
    }

    chartTabs.splice(place, 0, createChartTabStateFromPersistedContent(closed.tab, place, {
      id,
      sheets: closed.tab.sheets,
      activeSheetId: closed.tab.activeSheetId,
      layoutMode: closed.tab.layoutMode,
    }));
    restoredTabIds.push(id);
  }

  const repaired = repairChartGroups({ chartTabs, chartGroups: groups, activeChartTabId: '', maximizedChartTabId: null });
  const restored = new Set(restoredTabIds);
  return {
    chartTabs: repaired.chartTabs,
    chartGroups: repaired.chartGroups,
    restoredTabIds: repaired.chartTabs.filter((tab) => restored.has(tab.id)).map((tab) => tab.id),
    restoredGroupIds: [...restoredGroups.values()].map((group) => group.id),
  };
}
