// UX-25, step 1 of "several charts in one tab": which charts belong together.
//
// Later a tab will hold several charts. For now the groups are only worked out from what is on
// screen and saved beside the charts. Nothing on screen reads them, and the store does not keep
// them, so they cannot go out of date before step 2.

import {
  getChartsOnScreen,
  normalizeTilePreset,
  type ChartTilePreset,
} from '@/features/charts/chartLayoutPresets';

/** The grid of a group: one chart, the automatic grid, or a fixed grid. */
export type ChartGroupGrid = 'single' | ChartTilePreset;

export interface PersistedChartGroup {
  /** The id of the group's first chart, so that saving twice gives the same text. */
  id: string;
  /** A name the person gave. Absent while the group names itself. */
  title?: string;
  grid: ChartGroupGrid;
  /** The chart of the group that was selected last. */
  activeChartId: string;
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
