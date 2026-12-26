// UX-26, step 2 of "several charts in one tab": what can be done with tabs and with the charts
// in a tab.
//
// Pure rules. Each takes the charts and tabs as they are and returns them as they are afterwards,
// or null when nothing changes. The result has been through `repairChartGroups`, so every chart is
// in one tab and the charts of a tab stand next to each other.

import { getChartLayoutPresetInfo, type ChartTilePreset } from '@/features/charts/chartLayoutPresets';
import { copyChartTab, createBlankChartTab } from '@/features/charts/chartTabWorkspaceService';
import {
  CHART_GROUP_LINK_KINDS,
  MAX_CHARTS_IN_TAB,
  normalizeChartGroupLinks,
  repairChartGroups,
  type ChartGroupGrid,
  type ChartGroupLinkKind,
  type ChartGroupLinks,
  type ChartGroupState,
} from '@/features/workspace/chartGroups';
import type { ChartTabState } from '@/store/chartStoreTypes';

export interface GroupedChartsInput {
  chartTabs: ChartTabState[];
  chartGroups?: readonly ChartGroupState[] | null;
  activeChartTabId: string;
}

export interface GroupedCharts {
  chartTabs: ChartTabState[];
  chartGroups: ChartGroupState[];
  activeChartTabId: string;
}

/** A tab with its charts, while an action works on it. */
interface Block {
  group: ChartGroupState;
  tabs: ChartTabState[];
}

/** The list of charts that a set of blocks was made from, so that an action that moves no chart gives the same list back. */
const chartsOfBlocks = new WeakMap<readonly Block[], ChartTabState[]>();

function toBlocks(state: GroupedChartsInput): Block[] {
  const repaired = repairChartGroups({ ...state, maximizedChartTabId: null });
  const blocks = repaired.chartGroups.map((group) => {
    const inGroup = new Set(group.chartIds);
    return { group, tabs: repaired.chartTabs.filter((tab) => inGroup.has(tab.id)) };
  });
  chartsOfBlocks.set(blocks, repaired.chartTabs);
  return blocks;
}

function fromBlocks(blocks: readonly Block[], activeChartTabId: string): GroupedCharts {
  const kept = blocks.filter((block) => block.tabs.length > 0);
  const flat = kept.flatMap((block) => block.tabs);
  // A rename or a link changes no chart: the list of charts stays the same object then.
  const given = chartsOfBlocks.get(blocks);
  const chartTabs = given && given.length === flat.length && given.every((tab, index) => tab === flat[index]) ? given : flat;
  const active = chartTabs.some((tab) => tab.id === activeChartTabId) ? activeChartTabId : chartTabs[0]?.id ?? '';
  const repaired = repairChartGroups({
    chartTabs,
    chartGroups: kept.map((block) => ({ ...block.group, chartIds: block.tabs.map((tab) => tab.id) })),
    activeChartTabId: active,
    maximizedChartTabId: null,
  });
  return { chartTabs: repaired.chartTabs, chartGroups: repaired.chartGroups, activeChartTabId: active };
}

function blockOfChart(blocks: readonly Block[], chartId: string): Block | null {
  return blocks.find((block) => block.tabs.some((tab) => tab.id === chartId)) ?? null;
}

function blockOfGroup(blocks: readonly Block[], groupId: string): Block | null {
  return blocks.find((block) => block.group.id === groupId) ?? null;
}

function chartCount(blocks: readonly Block[]): number {
  return blocks.reduce((sum, block) => sum + block.tabs.length, 0);
}

/** A new tab is named after its first chart, unless a tab has that name already. */
function newGroup(blocks: readonly Block[], firstChartId: string, grid: ChartGroupGrid = 'single'): ChartGroupState {
  const id = blocks.some((block) => block.group.id === firstChartId) ? crypto.randomUUID() : firstChartId;
  return { id, grid, activeChartId: firstChartId, chartIds: [firstChartId] };
}

/** The tabs and charts as they are, repaired. For a reader that may hold an unrepaired state. */
export function groupedCharts(state: GroupedChartsInput): GroupedCharts {
  return fromBlocks(toBlocks(state), state.activeChartTabId);
}

/** Selects a chart, and with it the tab of the chart. */
export function selectChart(state: GroupedChartsInput, chartId: string): GroupedCharts | null {
  if (!state.chartTabs.some((tab) => tab.id === chartId)) return null;
  return fromBlocks(toBlocks(state), chartId);
}

/** Selects a tab. The chart that was selected in it last is selected again. */
export function selectChartGroup(state: GroupedChartsInput, groupId: string): GroupedCharts | null {
  const blocks = toBlocks(state);
  const block = blockOfGroup(blocks, groupId);
  return block ? fromBlocks(blocks, block.group.activeChartId) : null;
}

/** Closes whole tabs. At least one tab stays open. */
export function closeChartGroups(state: GroupedChartsInput, groupIds: ReadonlySet<string>): GroupedCharts | null {
  const blocks = toBlocks(state);
  const kept = blocks.filter((block) => !groupIds.has(block.group.id));
  if (kept.length === blocks.length || kept.length === 0) return null;
  const activeIndex = blocks.findIndex((block) => block.tabs.some((tab) => tab.id === state.activeChartTabId));
  let activeChartTabId = state.activeChartTabId;
  if (activeIndex < 0 || groupIds.has(blocks[activeIndex]!.group.id)) {
    // The tab before the closed one is shown, as it always was; else the first one left.
    const before = blocks.slice(0, Math.max(activeIndex, 0)).reverse().find((block) => !groupIds.has(block.group.id));
    activeChartTabId = (before ?? kept[0]!).group.activeChartId;
  }
  return fromBlocks(kept, activeChartTabId);
}

/** Closes one chart. The last chart of a tab closes the tab. */
export function closeChart(state: GroupedChartsInput, chartId: string): GroupedCharts | null {
  const blocks = toBlocks(state);
  const block = blockOfChart(blocks, chartId);
  if (!block) return null;
  if (block.tabs.length <= 1) return closeChartGroups(state, new Set([block.group.id]));
  const index = block.tabs.findIndex((tab) => tab.id === chartId);
  block.tabs = block.tabs.filter((tab) => tab.id !== chartId);
  const neighbour = block.tabs[Math.max(index - 1, 0)]!.id;
  if (block.group.activeChartId === chartId) block.group = { ...block.group, activeChartId: neighbour };
  return fromBlocks(blocks, state.activeChartTabId === chartId ? neighbour : state.activeChartTabId);
}

/** Closes every tab but one. */
export function closeOtherChartGroups(state: GroupedChartsInput, groupId: string): GroupedCharts | null {
  const blocks = toBlocks(state);
  if (!blockOfGroup(blocks, groupId)) return null;
  return closeChartGroups(state, new Set(blocks.map((block) => block.group.id).filter((id) => id !== groupId)));
}

/** Closes the tabs to the right of one. */
export function closeChartGroupsToRight(state: GroupedChartsInput, groupId: string): GroupedCharts | null {
  const blocks = toBlocks(state);
  const index = blocks.findIndex((block) => block.group.id === groupId);
  if (index < 0) return null;
  const closing = new Set(blocks.slice(index + 1).map((block) => block.group.id));
  if (closing.size === 0) return null;
  const activeStays = blocks.slice(0, index + 1).some((block) => block.tabs.some((tab) => tab.id === state.activeChartTabId));
  const next = closeChartGroups(state, closing);
  // When the shown tab is closed, the tab that was clicked is shown.
  return next && !activeStays ? fromBlocks(toBlocks(next), blocks[index]!.group.activeChartId) : next;
}

/** Leaves one blank chart in a tab. The tab keeps its place and gives up its own name. */
export function resetChartGroup(state: GroupedChartsInput, groupId: string): GroupedCharts | null {
  const blocks = toBlocks(state);
  const index = blocks.findIndex((block) => block.group.id === groupId);
  if (index < 0) return null;
  const block = blocks[index]!;
  const wasActive = block.tabs.some((tab) => tab.id === state.activeChartTabId);
  const selected = block.tabs.find((tab) => tab.id === block.group.activeChartId) ?? block.tabs[0]!;
  const place = state.chartTabs.findIndex((tab) => tab.id === block.tabs[0]!.id);
  const blank: ChartTabState = { ...createBlankChartTab(place + 1), layoutMode: selected.layoutMode };
  blocks[index] = { group: { id: block.group.id, grid: 'single', activeChartId: blank.id, chartIds: [blank.id] }, tabs: [blank] };
  return fromBlocks(blocks, wasActive ? blank.id : state.activeChartTabId);
}

/** A new tab with one blank chart, at the end of the row. */
export function addBlankChartGroup(state: GroupedChartsInput, timeframe: ChartTabState['timeframe'] = 'D'): GroupedCharts {
  const blocks = toBlocks(state);
  const blank: ChartTabState = { ...createBlankChartTab(chartCount(blocks) + 1), timeframe };
  blocks.push({ group: newGroup(blocks, blank.id), tabs: [blank] });
  return fromBlocks(blocks, blank.id);
}

/** Copies one chart into a new tab, right of the tab of the chart. The copy is selected. */
export function copyChartToNewGroup(state: GroupedChartsInput, chartId: string): GroupedCharts | null {
  const blocks = toBlocks(state);
  const index = blocks.findIndex((block) => block.tabs.some((tab) => tab.id === chartId));
  if (index < 0) return null;
  const copy = copyChartTab(blocks[index]!.tabs.find((tab) => tab.id === chartId)!);
  blocks.splice(index + 1, 0, { group: newGroup(blocks, copy.id), tabs: [copy] });
  return fromBlocks(blocks, copy.id);
}

/** Copies a whole tab, with new ids for its charts, right of the tab. The copy is shown. */
export function copyChartGroup(state: GroupedChartsInput, groupId: string): GroupedCharts | null {
  const blocks = toBlocks(state);
  const index = blocks.findIndex((block) => block.group.id === groupId);
  if (index < 0) return null;
  const source = blocks[index]!;
  const copies = source.tabs.map(copyChartTab);
  const selected = copies[source.tabs.findIndex((tab) => tab.id === source.group.activeChartId)] ?? copies[0]!;
  const group: ChartGroupState = {
    ...newGroup(blocks, copies[0]!.id, source.group.grid),
    ...(source.group.title ? { title: source.group.title } : {}),
    ...(source.group.links ? { links: source.group.links } : {}),
    activeChartId: selected.id,
    chartIds: copies.map((tab) => tab.id),
  };
  blocks.splice(index + 1, 0, { group, tabs: copies });
  return fromBlocks(blocks, selected.id);
}

/** True while a tab has room for one more chart. */
export function chartGroupHasRoom(group: Pick<ChartGroupState, 'chartIds'> | null | undefined): boolean {
  return !!group && group.chartIds.length < MAX_CHARTS_IN_TAB;
}

/**
 * "Add chart": copies the selected chart of a tab into the same tab, as its last chart, and
 * selects the copy. Null at the limit. A full grid gives way to the automatic one.
 */
export function addChartToGroup(state: GroupedChartsInput, groupId: string): GroupedCharts | null {
  const blocks = toBlocks(state);
  const block = blockOfGroup(blocks, groupId);
  if (!block || !chartGroupHasRoom(block.group)) return null;
  const source = block.tabs.find((tab) => tab.id === block.group.activeChartId) ?? block.tabs[0]!;
  const copy = copyChartTab(source);
  block.tabs = [...block.tabs, copy];
  return fromBlocks(blocks, copy.id);
}

/** Puts a tab at a place in the row. The chart shown stays the same. */
export function moveChartGroup(state: GroupedChartsInput, groupId: string, toIndex: number): GroupedCharts | null {
  const blocks = toBlocks(state);
  const from = blocks.findIndex((block) => block.group.id === groupId);
  const to = Math.max(0, Math.min(blocks.length - 1, Math.trunc(toIndex)));
  if (from < 0 || from === to || !Number.isFinite(toIndex)) return null;
  blocks.splice(to, 0, ...blocks.splice(from, 1));
  return fromBlocks(blocks, state.activeChartTabId);
}

/** Moves a chart one place to the left (-1) or the right (1) in its tab. */
export function moveChartInGroup(state: GroupedChartsInput, chartId: string, step: -1 | 1): GroupedCharts | null {
  const blocks = toBlocks(state);
  const block = blockOfChart(blocks, chartId);
  if (!block) return null;
  const from = block.tabs.findIndex((tab) => tab.id === chartId);
  const to = from + step;
  if (to < 0 || to >= block.tabs.length) return null;
  const tabs = [...block.tabs];
  tabs.splice(to, 0, ...tabs.splice(from, 1));
  block.tabs = tabs;
  return fromBlocks(blocks, state.activeChartTabId);
}

/** Takes a chart out of its tab into a new tab right of it, and shows it. Null for the only chart of a tab. */
export function moveChartToNewGroup(state: GroupedChartsInput, chartId: string): GroupedCharts | null {
  const blocks = toBlocks(state);
  const index = blocks.findIndex((block) => block.tabs.some((tab) => tab.id === chartId));
  if (index < 0 || blocks[index]!.tabs.length <= 1) return null;
  const source = blocks[index]!;
  const chart = source.tabs.find((tab) => tab.id === chartId)!;
  source.tabs = source.tabs.filter((tab) => tab.id !== chartId);
  blocks.splice(index + 1, 0, { group: newGroup(blocks, chart.id), tabs: [chart] });
  return fromBlocks(blocks, chartId);
}

/** Moves a chart into another tab, as its last chart, and shows it. Null when that tab is full. */
export function moveChartToGroup(state: GroupedChartsInput, chartId: string, groupId: string): GroupedCharts | null {
  const blocks = toBlocks(state);
  const source = blockOfChart(blocks, chartId);
  const target = blockOfGroup(blocks, groupId);
  if (!source || !target || source === target || !chartGroupHasRoom(target.group)) return null;
  const chart = source.tabs.find((tab) => tab.id === chartId)!;
  source.tabs = source.tabs.filter((tab) => tab.id !== chartId);
  target.tabs = [...target.tabs, chart];
  return fromBlocks(blocks, chartId);
}

/** True when a tab with this many charts can take the grid: it has a place for each chart. */
export function chartGroupCanUseGrid(chartCountInTab: number, grid: ChartTilePreset): boolean {
  return grid === 'auto' || getChartLayoutPresetInfo(grid).slots >= chartCountInTab;
}

/**
 * Gives a tab a grid. A grid with more places than the tab has charts is filled with blank charts
 * in this tab. Null for a grid with fewer places.
 */
export function setChartGroupGrid(state: GroupedChartsInput, groupId: string, grid: ChartTilePreset): GroupedCharts | null {
  const blocks = toBlocks(state);
  const block = blockOfGroup(blocks, groupId);
  if (!block || !chartGroupCanUseGrid(block.tabs.length, grid)) return null;
  if (grid !== 'auto') {
    const selected = block.tabs.find((tab) => tab.id === block.group.activeChartId) ?? block.tabs[0]!;
    const missing = getChartLayoutPresetInfo(grid).slots - block.tabs.length;
    const first = chartCount(blocks) + 1;
    const blanks = Array.from({ length: Math.max(0, missing) }, (_, index): ChartTabState => ({
      ...createBlankChartTab(first + index),
      timeframe: selected.timeframe,
    }));
    block.tabs = [...block.tabs, ...blanks];
  }
  if (block.group.grid === grid && block.tabs.length === block.group.chartIds.length) return null;
  block.group = { ...block.group, grid };
  return fromBlocks(blocks, state.activeChartTabId);
}

/** Gives a tab a name of its own. An empty name brings the automatic one back. */
export function renameChartGroup(state: GroupedChartsInput, groupId: string, title: string): GroupedCharts | null {
  const blocks = toBlocks(state);
  const block = blockOfGroup(blocks, groupId);
  if (!block) return null;
  const name = title.trim();
  if ((block.group.title ?? '') === name) return null;
  const { title: _old, ...rest } = block.group;
  block.group = name ? { ...rest, title: name } : rest;
  return fromBlocks(blocks, state.activeChartTabId);
}

/**
 * UX-27: switches links of a tab on or off. Nothing else changes: the charts follow at the next
 * symbol or time frame that is chosen. Null when the links are as asked already.
 */
export function setChartGroupLinks(
  state: GroupedChartsInput,
  groupId: string,
  change: Partial<Record<ChartGroupLinkKind, boolean>>,
): GroupedCharts | null {
  const blocks = toBlocks(state);
  const block = blockOfGroup(blocks, groupId);
  if (!block) return null;
  const wanted: Record<string, boolean> = {};
  for (const kind of CHART_GROUP_LINK_KINDS) wanted[kind] = change[kind] ?? block.group.links?.[kind] === true;
  if (CHART_GROUP_LINK_KINDS.every((kind) => wanted[kind] === (block.group.links?.[kind] === true))) return null;
  const { links: _old, ...rest } = block.group;
  const links = normalizeChartGroupLinks(wanted);
  block.group = links ? { ...rest, links } : rest;
  return fromBlocks(blocks, state.activeChartTabId);
}

/** Opens the given charts as one new tab at the end of the row, and shows it. Null without charts. */
export function openChartsAsNewGroup(
  state: GroupedChartsInput,
  charts: readonly ChartTabState[],
  grid: ChartGroupGrid,
  title?: string,
  links?: ChartGroupLinks,
): GroupedCharts | null {
  if (charts.length === 0) return null;
  const blocks = toBlocks(state);
  const group: ChartGroupState = {
    ...newGroup(blocks, charts[0]!.id, grid),
    ...(title?.trim() ? { title: title.trim() } : {}),
    ...(normalizeChartGroupLinks(links) ? { links: normalizeChartGroupLinks(links)! } : {}),
    chartIds: charts.map((tab) => tab.id),
  };
  blocks.push({ group, tabs: [...charts] });
  return fromBlocks(blocks, charts[0]!.id);
}
