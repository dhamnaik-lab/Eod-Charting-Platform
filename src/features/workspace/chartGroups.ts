// "Several charts in one tab": which charts belong together.
//
// A group is a tab. UX-25 (step 1) worked the groups out from what was on screen and saved them.
// Since UX-26 (step 2) the store keeps them, the tab row shows one entry for each, and the screen
// shows the charts of the active one. The list of charts stays flat; the charts of one tab stand
// next to each other in it.

import {
  getChartLayoutPresetInfo,
  getChartsOnScreen,
  normalizeTilePreset,
  type ChartTilePreset,
} from '@/features/charts/chartLayoutPresets';

/** The grid of a group: one chart, the automatic grid, or a fixed grid. */
export type ChartGroupGrid = 'single' | ChartTilePreset;

/**
 * UX-27: what the charts of one tab do together. A link that is off is left out.
 * - `symbol`: a symbol chosen on one chart is shown on every chart of the tab.
 * - `timeframe`: the same for a time frame.
 * - `crosshair`: the crosshair of one chart shows on the other charts of the tab.
 */
export interface ChartGroupLinks {
  symbol?: true;
  timeframe?: true;
  crosshair?: true;
}

export const CHART_GROUP_LINK_KINDS = ['symbol', 'timeframe', 'crosshair'] as const;
export type ChartGroupLinkKind = (typeof CHART_GROUP_LINK_KINDS)[number];

/** The links that are on, or undefined when none is. Anything that is not `true` is off. */
export function normalizeChartGroupLinks(value: unknown): ChartGroupLinks | undefined {
  if (!isRecord(value)) return undefined;
  const links: ChartGroupLinks = {};
  for (const kind of CHART_GROUP_LINK_KINDS) {
    if (value[kind] === true) links[kind] = true;
  }
  return Object.keys(links).length > 0 ? links : undefined;
}

function sameLinks(left: ChartGroupLinks | undefined, right: ChartGroupLinks | undefined): boolean {
  return CHART_GROUP_LINK_KINDS.every((kind) => (left?.[kind] === true) === (right?.[kind] === true));
}

export interface PersistedChartGroup {
  /** The id of the group's first chart, so that saving twice gives the same text. */
  id: string;
  /** A name the person gave. Absent while the group names itself. */
  title?: string;
  grid: ChartGroupGrid;
  /** The chart of the group that was selected last. */
  activeChartId: string;
  /**
   * UX-27: the links of the tab. In the saved text the field is there for every tab, empty when
   * no link is on. A tab saved before has no such field; it takes the two app-wide switches of
   * that time, once, when it is read. In the store the field is left out when no link is on.
   */
  links?: ChartGroupLinks;
}

export interface ChartGroupsInput {
  chartTabs: ReadonlyArray<{ id: string }>;
  activeChartTabId: string;
  /** `single`, or any of the tile modes. */
  layoutMode: string;
  /** The chosen grid. */
  tilePreset: ChartTilePreset;
}

export interface ChartGroups {
  /** In the order of each group's first chart. */
  groups: PersistedChartGroup[];
  /** The group of each chart, by the id of the chart. */
  groupIdByChartId: Map<string, string>;
}

/**
 * Works the groups out from what is on screen.
 * - One chart on screen: each chart is a group of its own.
 * - A grid: the charts in the grid are one group with that grid, and every other chart is a
 *   group of its own. A maximized chart does not change this; the grid is still the group.
 */
export function deriveChartGroups(input: ChartGroupsInput): ChartGroups {
  const { chartTabs, activeChartTabId } = input;
  const inGrid = input.layoutMode === 'single'
    ? []
    : getChartsOnScreen({
        chartTabs, activeChartTabId, layoutMode: 'tile', maximizedChartTabId: null, tilePreset: input.tilePreset,
      });
  const gridChartIds = new Set(inGrid.map((tab) => tab.id));
  // The first chart of the row that is in the grid names the group.
  const gridGroupId = chartTabs.find((tab) => gridChartIds.has(tab.id))?.id ?? null;

  const groups: PersistedChartGroup[] = [];
  const groupIdByChartId = new Map<string, string>();
  for (const tab of chartTabs) {
    if (groupIdByChartId.has(tab.id)) continue;
    if (gridGroupId !== null && gridChartIds.has(tab.id)) {
      groupIdByChartId.set(tab.id, gridGroupId);
      if (tab.id === gridGroupId) {
        groups.push({
          id: gridGroupId,
          grid: input.tilePreset,
          activeChartId: gridChartIds.has(activeChartTabId) ? activeChartTabId : gridGroupId,
        });
      }
      continue;
    }
    groupIdByChartId.set(tab.id, tab.id);
    groups.push({ id: tab.id, grid: 'single', activeChartId: tab.id });
  }
  return { groups, groupIdByChartId };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function normalizeGrid(value: unknown, chartCount: number): ChartGroupGrid {
  if (value === 'single') return chartCount > 1 ? 'auto' : 'single';
  return normalizeTilePreset(value);
}

/**
 * Reads saved groups for the given charts and repairs what is damaged. It never fails and never
 * drops a chart: a chart with a missing or unknown group gets a group of its own, and a group
 * without charts is dropped. Returns null when the saved text has no groups at all.
 */
export function readChartGroups(
  rawGroups: unknown,
  charts: ReadonlyArray<{ id: string; groupId?: unknown }>,
): ChartGroups | null {
  if (!Array.isArray(rawGroups)) return null;

  const saved = new Map<string, Record<string, unknown>>();
  for (const group of rawGroups) {
    if (isRecord(group) && typeof group.id === 'string' && group.id && !saved.has(group.id)) {
      saved.set(group.id, group);
    }
  }

  // The charts of each group, in the order of the row.
  const chartIdsByGroupId = new Map<string, string[]>();
  const groupIdByChartId = new Map<string, string>();
  const ownGroupIds = new Set<string>();
  for (const chart of charts) {
    if (groupIdByChartId.has(chart.id)) continue;
    let groupId = typeof chart.groupId === 'string' && saved.has(chart.groupId) ? chart.groupId : null;
    if (groupId === null) {
      // A group of its own. Its id must not be that of a saved group of other charts.
      groupId = chart.id;
      while (saved.has(groupId) || ownGroupIds.has(groupId)) groupId = `${groupId}:own`;
      ownGroupIds.add(groupId);
    }
    groupIdByChartId.set(chart.id, groupId);
    chartIdsByGroupId.set(groupId, [...(chartIdsByGroupId.get(groupId) ?? []), chart.id]);
  }

  const groups: PersistedChartGroup[] = [];
  for (const [groupId, chartIds] of chartIdsByGroupId) {
    const group = saved.get(groupId);
    const title = typeof group?.title === 'string' && group.title.trim() ? group.title : undefined;
    groups.push({
      id: groupId,
      ...(title ? { title } : {}),
      grid: group ? normalizeGrid(group.grid, chartIds.length) : 'single',
      activeChartId: typeof group?.activeChartId === 'string' && chartIds.includes(group.activeChartId)
        ? group.activeChartId
        : chartIds[0]!,
      // UX-27: a saved field, also an empty or damaged one, says that the links of the tab were
      // decided. Without it the tab is from before the links.
      ...(group && 'links' in group ? { links: normalizeChartGroupLinks(group.links) ?? {} } : {}),
    });
  }
  return { groups, groupIdByChartId };
}

/** True when a stored workspace text already has the groups. Text that cannot be read has none. */
export function storedWorkspaceHasChartGroups(rawValue: string | null | undefined): boolean {
  if (!rawValue) return false;
  try {
    const parsed = JSON.parse(rawValue) as unknown;
    return isRecord(parsed) && Array.isArray(parsed.chartGroups);
  } catch {
    return false;
  }
}

/** The most charts one tab holds. UX-26 set it to 6, UX-28 to 10. */
export const MAX_CHARTS_IN_TAB = 10;

/** Why "Add chart" is greyed at the limit. */
export const TAB_FULL_MESSAGE = `A tab holds at most ${MAX_CHARTS_IN_TAB} charts.`;

/** UX-26: a tab as the store keeps it: the saved group, and its charts in the order of the row. */
export interface ChartGroupState extends PersistedChartGroup {
  chartIds: string[];
}

/** How many charts a grid has places for. The automatic grid takes every chart of a tab. */
export function chartGroupGridSlots(grid: ChartGroupGrid): number {
  if (grid === 'auto') return Number.POSITIVE_INFINITY;
  return getChartLayoutPresetInfo(grid).slots;
}

export interface ChartGroupsRepairInput<T extends { id: string }> {
  chartTabs: T[];
  chartGroups?: readonly ChartGroupState[] | null;
  activeChartTabId: string;
  maximizedChartTabId?: string | null;
}

export interface RepairedChartGroups<T extends { id: string }> {
  /** The charts with those of one tab next to each other. The given list when it was so already. */
  chartTabs: T[];
  /** In the order of the row. The given list when nothing had to be repaired. */
  chartGroups: ChartGroupState[];
  /** Null unless the maximized chart is one of several in the active tab. */
  maximizedChartTabId: string | null;
  /** `tile` while several charts of the active tab are on screen. */
  workspaceLayoutMode: 'single' | 'tile';
}

function sameGroup(left: ChartGroupState, right: ChartGroupState): boolean {
  return left.id === right.id
    && left.title === right.title
    && left.grid === right.grid
    && left.activeChartId === right.activeChartId
    && sameLinks(left.links, right.links)
    // An empty list of links is not the same as none: the store leaves the field out then.
    && (left.links === undefined) === (right.links === undefined)
    && left.chartIds.length === right.chartIds.length
    && left.chartIds.every((id, index) => id === right.chartIds[index]);
}

/**
 * UX-26: the one rule that keeps charts and tabs together. It runs after each change.
 * - Every chart is in exactly one tab: the first tab that names it, else a tab of its own.
 * - A tab without charts is dropped.
 * - The charts of a tab stand next to each other, and the tabs follow their first chart.
 * - A tab remembers its selected chart; the tab of the active chart selects that chart.
 * - One chart has the grid `single`. Several have a grid with a place for each, else the automatic one.
 * It never drops a chart, and it returns what it was given when nothing had to change.
 */
export function repairChartGroups<T extends { id: string }>(
  input: ChartGroupsRepairInput<T>,
): RepairedChartGroups<T> {
  const { chartTabs } = input;
  const given = input.chartGroups ?? [];
  const open = new Set(chartTabs.map((tab) => tab.id));

  const groupOfChart = new Map<string, ChartGroupState>();
  const takenGroupIds = new Set<string>();
  for (const group of given) {
    if (!isRecord(group) || typeof group.id !== 'string' || !group.id || takenGroupIds.has(group.id)) continue;
    let holdsChart = false;
    for (const chartId of Array.isArray(group.chartIds) ? group.chartIds : []) {
      if (open.has(chartId) && !groupOfChart.has(chartId)) {
        groupOfChart.set(chartId, group);
        holdsChart = true;
      }
    }
    if (holdsChart) takenGroupIds.add(group.id);
  }

  interface Built { source: ChartGroupState | null; id: string; tabs: T[] }
  const built: Built[] = [];
  const builtById = new Map<string, Built>();
  for (const tab of chartTabs) {
    const source = groupOfChart.get(tab.id) ?? null;
    let entry = builtById.get(source ? source.id : `\u0000own:${tab.id}`);
    if (!entry) {
      let id = source?.id ?? tab.id;
      if (!source) {
        while (takenGroupIds.has(id)) id = `${id}:own`;
        takenGroupIds.add(id);
      }
      entry = { source, id, tabs: [] };
      builtById.set(source ? source.id : `\u0000own:${tab.id}`, entry);
      built.push(entry);
    }
    entry.tabs.push(tab);
  }

  const ordered = built.flatMap((entry) => entry.tabs);
  const inOrder = ordered.every((tab, index) => tab === chartTabs[index]);
  // Without an active chart no tab is made to select another chart than it remembers.
  const activeId = open.has(input.activeChartTabId) ? input.activeChartTabId : null;

  const groups = built.map((entry): ChartGroupState => {
    const chartIds = [...new Set(entry.tabs.map((tab) => tab.id))];
    const source = entry.source;
    let grid: ChartGroupGrid = 'single';
    if (chartIds.length > 1) {
      grid = source?.grid === 'single' || source?.grid === undefined ? 'auto' : normalizeTilePreset(source.grid);
      if (chartGroupGridSlots(grid) < chartIds.length) grid = 'auto';
    }
    const activeChartId = activeId !== null && chartIds.includes(activeId)
      ? activeId
      : source && chartIds.includes(source.activeChartId) ? source.activeChartId : chartIds[0]!;
    const title = typeof source?.title === 'string' && source.title.trim() ? source.title.trim() : undefined;
    const links = normalizeChartGroupLinks(source?.links);
    const next: ChartGroupState = { id: entry.id, ...(title ? { title } : {}), grid, activeChartId, ...(links ? { links } : {}), chartIds };
    return source && sameGroup(source, next) ? source : next;
  });
  const unchanged = Array.isArray(input.chartGroups)
    && groups.length === given.length
    && groups.every((group, index) => group === given[index]);

  // As everywhere else, the first chart stands in for an active chart that is not open.
  const shownId = activeId ?? chartTabs[0]?.id ?? '';
  const activeGroup = groups.find((group) => group.chartIds.includes(shownId));
  const several = (activeGroup?.chartIds.length ?? 0) > 1;
  const maximizedChartTabId = several && input.maximizedChartTabId && activeGroup!.chartIds.includes(input.maximizedChartTabId)
    ? input.maximizedChartTabId
    : null;

  return {
    chartTabs: inOrder ? chartTabs : ordered,
    chartGroups: unchanged ? (input.chartGroups as ChartGroupState[]) : groups,
    maximizedChartTabId,
    workspaceLayoutMode: several && !maximizedChartTabId ? 'tile' : 'single',
  };
}

interface GroupedStateLike<T extends { id: string }> {
  chartTabs: T[];
  chartGroups?: readonly ChartGroupState[] | null;
  activeChartTabId: string;
  maximizedChartTabId?: string | null;
  workspaceLayoutMode?: string;
}

function sameChartIds(left: ReadonlyArray<{ id: string }>, right: ReadonlyArray<{ id: string }>): boolean {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index]!.id !== right[index]!.id) return false;
  }
  return true;
}

/**
 * UX-26: a change of the store with the tabs repaired. `state` is the repaired state before the
 * change. Returns `patch` itself when it leaves the tabs as they are, which is so for a scroll, a
 * drawing or new bars: those change a chart and not the list.
 */
export function withRepairedChartGroups<T extends { id: string }, S extends GroupedStateLike<T>>(
  state: S,
  patch: Partial<S>,
): Partial<S> {
  if ((patch as unknown) === state) return patch;
  const touches = 'chartTabs' in patch || 'chartGroups' in patch || 'activeChartTabId' in patch
    || 'maximizedChartTabId' in patch || 'workspaceLayoutMode' in patch;
  if (!touches) return patch;

  const chartTabs = patch.chartTabs ?? state.chartTabs;
  const chartGroups = 'chartGroups' in patch ? patch.chartGroups : state.chartGroups;
  const activeChartTabId = patch.activeChartTabId ?? state.activeChartTabId;
  const maximizedChartTabId = 'maximizedChartTabId' in patch ? patch.maximizedChartTabId ?? null : state.maximizedChartTabId ?? null;
  const layoutModeGiven = patch.workspaceLayoutMode ?? state.workspaceLayoutMode;

  if (
    Array.isArray(state.chartGroups)
    && chartGroups === state.chartGroups
    && activeChartTabId === state.activeChartTabId
    && maximizedChartTabId === (state.maximizedChartTabId ?? null)
    && layoutModeGiven === state.workspaceLayoutMode
    && sameChartIds(chartTabs, state.chartTabs)
  ) {
    return patch;
  }

  const repaired = repairChartGroups({ chartTabs, chartGroups, activeChartTabId, maximizedChartTabId });
  const extra: Record<string, unknown> = {};
  if (repaired.chartTabs !== chartTabs) extra.chartTabs = repaired.chartTabs;
  if (repaired.chartGroups !== chartGroups) extra.chartGroups = repaired.chartGroups;
  if (repaired.maximizedChartTabId !== ('maximizedChartTabId' in patch ? patch.maximizedChartTabId : state.maximizedChartTabId)) {
    extra.maximizedChartTabId = repaired.maximizedChartTabId;
  }
  if (repaired.workspaceLayoutMode !== layoutModeGiven) extra.workspaceLayoutMode = repaired.workspaceLayoutMode;
  return Object.keys(extra).length === 0 ? patch : { ...patch, ...(extra as Partial<S>) };
}

/** The tab that holds a chart. */
export function findChartGroup(
  chartGroups: readonly ChartGroupState[] | null | undefined,
  chartId: string | null | undefined,
): ChartGroupState | null {
  if (!chartId) return null;
  return (chartGroups ?? []).find((group) => group.chartIds.includes(chartId)) ?? null;
}

interface ChartsOnScreenOfTabsInput<T extends { id: string }> {
  chartTabs: readonly T[];
  chartGroups?: readonly ChartGroupState[] | null;
  activeChartTabId: string;
  maximizedChartTabId?: string | null;
}

/**
 * UX-26: the one rule for which charts are on screen. Every chart of the active tab, or only the
 * maximized one. The screen draws these charts, and the loaders read the bars of these charts.
 */
export function chartsOnScreen<T extends { id: string }>(input: ChartsOnScreenOfTabsInput<T>): T[] {
  const { chartTabs } = input;
  const active = chartTabs.find((tab) => tab.id === input.activeChartTabId) ?? chartTabs[0];
  if (!active) return [];
  const group = findChartGroup(input.chartGroups, active.id);
  if (!group || group.chartIds.length <= 1) return [active];
  if (input.maximizedChartTabId && group.chartIds.includes(input.maximizedChartTabId)) {
    const maximized = chartTabs.find((tab) => tab.id === input.maximizedChartTabId);
    if (maximized) return [maximized];
  }
  const inGroup = new Set(group.chartIds);
  return chartTabs.filter((tab) => inGroup.has(tab.id));
}

/**
 * The saved form of the tabs: without the list of charts, which each saved chart names itself.
 * UX-27: the links are written for every tab, empty when none is on, so that a tab saved now is
 * told apart from one saved before the links.
 */
export function toPersistedChartGroups(chartGroups: readonly ChartGroupState[]): PersistedChartGroup[] {
  return chartGroups.map((group) => ({
    id: group.id,
    ...(group.title ? { title: group.title } : {}),
    grid: group.grid,
    activeChartId: group.activeChartId,
    links: normalizeChartGroupLinks(group.links) ?? {},
  }));
}

/**
 * The tabs of the store from what was read or worked out.
 * UX-27: a tab without saved links takes `linksBefore`, the two app-wide switches of the time
 * before the links, with the time frame link off. A tab with saved links keeps them.
 */
export function toChartGroupStates(
  groups: readonly PersistedChartGroup[],
  groupIdByChartId: ReadonlyMap<string, string>,
  chartTabs: ReadonlyArray<{ id: string }>,
  linksBefore?: ChartGroupLinks | null,
): ChartGroupState[] {
  return groups.map((group) => {
    const { links: saved, ...rest } = group;
    const links = normalizeChartGroupLinks('links' in group ? saved : linksBefore);
    return {
      ...rest,
      ...(links ? { links } : {}),
      chartIds: chartTabs.filter((tab) => groupIdByChartId.get(tab.id) === group.id).map((tab) => tab.id),
    };
  });
}

/** True when a link of the tab that holds the chart is on. */
export function chartGroupLinkIsOn(
  chartGroups: readonly ChartGroupState[] | null | undefined,
  chartId: string | null | undefined,
  kind: ChartGroupLinkKind,
): boolean {
  return findChartGroup(chartGroups, chartId)?.links?.[kind] === true;
}

/**
 * UX-27: the charts that follow a chart for one kind of link: every chart of its tab when the
 * link is on, else the chart alone. No chart of another tab ever follows.
 */
export function linkedChartIds(
  chartGroups: readonly ChartGroupState[] | null | undefined,
  chartId: string,
  kind: ChartGroupLinkKind,
): string[] {
  const group = findChartGroup(chartGroups, chartId);
  return group?.links?.[kind] === true ? [...group.chartIds] : [chartId];
}

/**
 * The name a tab gives itself, or null for a tab of one chart, which shows its chart as before.
 * Several charts: "NIFTY · 4 charts", with the symbol of the first chart.
 */
export function chartGroupAutoName(
  group: Pick<ChartGroupState, 'chartIds'>,
  firstChart: { title: string; instrument?: { symbol: string } | null } | null | undefined,
): string | null {
  if (group.chartIds.length <= 1) return null;
  return `${firstChart?.instrument?.symbol ?? firstChart?.title ?? 'Charts'} \u00b7 ${group.chartIds.length} charts`;
}
