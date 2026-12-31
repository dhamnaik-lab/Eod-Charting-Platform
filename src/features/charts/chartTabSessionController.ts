import {
  buildDeleteSheetState,
  buildLoadSheetState,
  buildRenameSheetState,
  buildSaveCurrentAsSheetState,
  restoreWorkspaceState,
} from '@/features/charts/chartSheetWorkspaceService';
import { shouldHydrateChartTab } from '@/features/charts/chartTabWorkspaceService';
import type { ChartTilePreset } from '@/features/charts/chartLayoutPresets';
import { keepDrawingsOfClosed, withDrawingsOfLayout, withDrawingsOfReopened } from '@/features/drawings/symbolDrawings';
import {
  addBlankChartGroup,
  addChartToGroup,
  closeChart,
  closeChartGroups,
  closeChartGroupsToRight,
  closeOtherChartGroups,
  copyChartGroup,
  copyChartToNewGroup,
  groupedCharts,
  moveChartGroup,
  moveChartInGroup,
  moveChartToGroup,
  moveChartToNewGroup,
  openChartsAsNewGroup,
  renameChartGroup,
  resetChartGroup,
  setChartGroupGrid,
  setChartGroupLinks,
  type GroupedCharts,
} from '@/features/workspace/chartGroupActions';
import {
  chartsOnScreen,
  findChartGroup,
  withRepairedChartGroups,
  type ChartGroupGrid,
  type ChartGroupLinkKind,
  type ChartGroupLinks,
  type ChartGroupState,
} from '@/features/workspace/chartGroups';
import {
  rememberClosedChartTabs,
  restoreClosedChartTabs,
  takeClosedChartTabs,
  type ClosedChartTabsEntry,
  type ClosedChartTabsKind,
} from '@/features/charts/closedChartTabs';
import {
  chartGroupsOfPersistedWorkspace,
  parsePersistedWorkspace,
} from '@/features/workspace/workspacePersistence';
import type {
  ChartStoreState,
  ChartTabState,
  LayoutMode,
} from '@/store/chartStoreTypes';

type StoreStateUpdate =
  | Partial<ChartStoreState>
  | ((state: ChartStoreState) => Partial<ChartStoreState>);

/**
 * UX-26: a tab holds one or more charts. `tabId` in these names is the id of a chart, as it
 * always was; an action on a tab takes the id of any chart in it.
 */
export interface ChartTabSessionController {
  /** `single` maximizes the selected chart and closes nothing. Any other mode shows every chart of the tab again. */
  setLayoutMode: (mode: LayoutMode) => void;
  saveCurrentAsSheet: (tabId: string, name: string) => void;
  loadSheet: (tabId: string, sheetId: string) => void;
  deleteSheet: (tabId: string, sheetId: string) => void;
  renameSheet: (tabId: string, sheetId: string, newName: string) => void;
  setAdjustedMode: (adjusted: boolean) => void;
  setIncludeDividendAdjustments: (enabled: boolean) => void;
  setIncludeRightsAdjustments: (enabled: boolean) => void;
  /** A new tab with one blank chart. */
  createChartTab: () => void;
  /** Copies one chart into a new tab. */
  duplicateChartTab: (tabId: string) => void;
  /** UX-26: copies a whole tab, with new ids for its charts. */
  duplicateChartGroup: (groupId: string) => void;
  /** UX-26: "Add chart": copies the selected chart of a tab into the same tab. Nothing at the limit. */
  addChartToGroup: (groupId: string) => void;
  /** Puts the tab of a chart at a place in the row of tabs. The chart shown stays the same. */
  moveChartTab: (tabId: string, toIndex: number) => void;
  /** UX-26: moves a chart one place to the left (-1) or the right (1) in its tab. */
  moveChartInGroup: (tabId: string, step: -1 | 1) => void;
  /** UX-26: takes a chart out of its tab into a new tab. */
  moveChartToNewGroup: (tabId: string) => void;
  /** UX-26: moves a chart into another tab. Nothing when that tab is full. */
  moveChartToGroup: (tabId: string, groupId: string) => void;
  /** UX-26: the grid of a tab. A grid with more places is filled with blank charts in the tab. */
  setChartGroupGrid: (groupId: string, grid: ChartTilePreset) => void;
  /** UX-26: gives a tab a name of its own. An empty name brings the automatic one back. */
  renameChartGroup: (groupId: string, title: string) => void;
  /** UX-27: switches links of a tab on or off. The charts follow at the next symbol or time frame chosen. */
  setChartGroupLinks: (groupId: string, change: Partial<Record<ChartGroupLinkKind, boolean>>) => void;
  /** UX-26: opens the given charts as one new tab, and reads what they lack. */
  openChartGroup: (next: { charts: ChartTabState[]; grid: ChartGroupGrid; title?: string; links?: ChartGroupLinks }) => void;
  /** Selects a chart, and with it its tab. Every chart of the tab is read, the selected one first. */
  activateChartTab: (tabId: string) => void;
  toggleChartMaximize: (tabId: string) => void;
  /** Closes the whole tab of a chart. */
  closeChartTab: (tabId: string) => void;
  /** UX-26: closes one chart. The last chart of a tab closes the tab. */
  closeChart: (tabId: string) => void;
  closeOtherChartTabs: (tabId: string) => void;
  closeChartTabsToRight: (tabId: string) => void;
  /** Leaves one blank chart in the tab of a chart. */
  resetChartTab: (tabId: string) => void;
  /** UX-21: brings back the tabs closed last, or those of the given entry. False when there is nothing to bring back. */
  reopenClosedChartTab: (entryId?: string) => boolean;
  loadWorkspaceFromLayout: (layoutData: string) => void;
}

interface ChartTabSessionControllerDeps {
  getState: () => ChartStoreState;
  setState: (update: StoreStateUpdate) => void;
  resetChartInteractionUi: (keepDrawingProperties?: boolean) => void;
  hydrateChartTabData: (tabId: string) => Promise<void>;
  onAdjustedModeLoaded?: (adjusted: boolean) => void;
  /** UX-21: tabs with a symbol were closed and can come back. */
  onChartTabsClosed?: (entry: ClosedChartTabsEntry) => void;
  /** The grid chosen before UX-26, for a layout saved without tabs. The automatic grid when absent. */
  getTilePreset?: () => ChartTilePreset;
  /** UX-27: the app-wide symbol link and crosshair sync of before, for a layout saved without links. */
  getLinksBefore?: () => ChartGroupLinks;
}

export function createChartTabSessionController(
  deps: ChartTabSessionControllerDeps,
): ChartTabSessionController {
  let priceModeHydrationRevision = 0;
  // UX-25: the charts that wait for their read. One action can ask for the same chart in two
  // ways, such as a new grid together with a new layout mode; the chart is then read once.
  const queuedTabIds = new Set<string>();

  const takeUnqueued = (tabIds: readonly string[]): string[] => {
    const taken = [...new Set(tabIds)].filter((tabId) => !queuedTabIds.has(tabId));
    taken.forEach((tabId) => queuedTabIds.add(tabId));
    return taken;
  };

  const queueTabHydration = (tabId: string) => {
    if (takeUnqueued([tabId]).length === 0) return;
    queueMicrotask(() => {
      queuedTabIds.delete(tabId);
      void deps.hydrateChartTabData(tabId);
    });
  };

  const queueSequentialTabHydration = (tabIds: string[]) => {
    const taken = takeUnqueued(tabIds);
    if (taken.length === 0) return;
    queueMicrotask(() => {
      void (async () => {
        for (const tabId of taken) {
          queuedTabIds.delete(tabId);
          // UX-28: the charts are read one after another. When the tab was closed meanwhile, or
          // another tab is shown, the rest is not read now: a chart reads when it is on screen.
          if (!getShownTabs(deps.getState()).some((tab) => tab.id === tabId)) continue;
          try {
            await deps.hydrateChartTabData(tabId);
          } catch {
            // The read reports its own failure; the charts after it are still read.
          }
        }
      })();
    });
  };

  /** Every change of the tabs goes through the one rule that keeps charts and tabs together. */
  const setState = (update: StoreStateUpdate) => deps.setState((state) =>
    withRepairedChartGroups(state, typeof update === 'function' ? update(state) : update));

  /** UX-26: the charts on screen are those of the active tab, or the maximized one. */
  const getShownTabs = (state: ChartStoreState): ChartTabState[] => chartsOnScreen(state);

  const groupsOf = (state: ChartStoreState): ChartGroupState[] => groupedCharts(state).chartGroups;

  /** A change of tab or of a tab's charts can show a chart that was never loaded or went stale while hidden; load it. */
  const hydrateRevealedTabs = (before: ChartStoreState) => {
    const alreadyShown = new Set(getShownTabs(before).map((tab) => tab.id));
    const state = deps.getState();
    const revealed = getShownTabs(state)
      .filter((tab) => !alreadyShown.has(tab.id) && shouldHydrateChartTab(
        tab, state.adjustedMode, state.includeDividendAdjustments, state.includeRightsAdjustments,
      ))
      // The active chart first, so it is not kept waiting behind other tiles.
      .sort((left, right) => Number(right.id === state.activeChartTabId) - Number(left.id === state.activeChartTabId))
      .map((tab) => tab.id);
    if (revealed.length > 0) {
      queueSequentialTabHydration(revealed);
    }
  };

  /** UX-21: keeps the tabs of `before` that are no longer open, so that they can come back. */
  const rememberClosedTabs = (
    before: ChartStoreState,
    kind: ClosedChartTabsKind = 'close',
    isClosed?: (tab: ChartTabState) => boolean,
  ) => {
    const open = deps.getState().chartTabs;
    const openIds = new Set(open.map((tab) => tab.id));
    const isGone = isClosed ?? ((tab: ChartTabState) => !openIds.has(tab.id));
    keepDrawingsOfClosed(before.chartTabs.filter(isGone), open);
    const entry = rememberClosedChartTabs(before.chartTabs, isGone, kind, groupsOf(before));
    if (entry) deps.onChartTabsClosed?.(entry);
  };

  /** Applies a change of the tabs, and reads the charts it brought on screen. False when nothing changed. */
  const applyTabs = (
    before: ChartStoreState,
    next: GroupedCharts | null,
    options: { keepMaximized?: boolean; closed?: ClosedChartTabsKind } = {},
  ): boolean => {
    if (!next) return false;
    setState({ ...next, ...(options.keepMaximized ? {} : { maximizedChartTabId: null }) });
    deps.resetChartInteractionUi();
    if (options.closed) rememberClosedTabs(before, options.closed);
    hydrateRevealedTabs(before);
    return true;
  };

  const rehydrateInstrumentTabs = (onLoaded?: () => void) => {
    const revision = ++priceModeHydrationRevision;
    const requested = deps.getState();
    const isCurrent = () => {
      const state = deps.getState();
      return revision === priceModeHydrationRevision
        && state.snapshot?.activeDatabasePath === requested.snapshot?.activeDatabasePath
        && state.adjustedMode === requested.adjustedMode
        && state.includeDividendAdjustments === requested.includeDividendAdjustments
        && state.includeRightsAdjustments === requested.includeRightsAdjustments;
    };
    const tabsToHydrate = requested
      .chartTabs.filter((tab) => tab.requestedInstrument ?? tab.instrument)
      .sort((left, right) => Number(right.id === requested.activeChartTabId) - Number(left.id === requested.activeChartTabId))
      .map((tab) => tab.id);
    queueMicrotask(() => {
      void (async () => {
        for (const tabId of tabsToHydrate) {
          if (!isCurrent()) return;
          const state = deps.getState();
          const tab = state.chartTabs.find((candidate) => candidate.id === tabId);
          if (tab && shouldHydrateChartTab(tab, state.adjustedMode, state.includeDividendAdjustments, state.includeRightsAdjustments)) {
            await deps.hydrateChartTabData(tabId);
          }
        }
        if (!isCurrent()) return;
        const state = deps.getState();
        const loaded = state.chartTabs.filter((tab) => tab.requestedInstrument ?? tab.instrument)
          .every((tab) => !shouldHydrateChartTab(tab, state.adjustedMode, state.includeDividendAdjustments, state.includeRightsAdjustments));
        if (loaded) onLoaded?.();
      })();
    });
  };

  const toggleChartMaximize = (tabId: string) => {
    const state = deps.getState();
    if (!state.chartTabs.some((tab) => tab.id === tabId)) return;
    if (state.maximizedChartTabId === tabId) {
      setState({ maximizedChartTabId: null });
      // The other charts of the tab are on screen again.
      hydrateRevealedTabs(state);
      return;
    }
    // One chart alone in its tab fills the screen already.
    if ((findChartGroup(groupsOf(state), tabId)?.chartIds.length ?? 0) <= 1) return;
    setState({ activeChartTabId: tabId, maximizedChartTabId: tabId });
    deps.resetChartInteractionUi();
    const nextState = deps.getState();
    const tab = nextState.chartTabs.find((candidate) => candidate.id === tabId);
    if (shouldHydrateChartTab(tab, nextState.adjustedMode, nextState.includeDividendAdjustments, nextState.includeRightsAdjustments)) {
      void deps.hydrateChartTabData(tabId);
    }
  };

  return {
    setLayoutMode: (mode) => {
      const state = deps.getState();
      if (mode === 'single') {
        // UX-26: Single maximizes the selected chart and closes nothing.
        if (state.maximizedChartTabId !== state.activeChartTabId) toggleChartMaximize(state.activeChartTabId);
        return;
      }
      if (state.maximizedChartTabId) toggleChartMaximize(state.maximizedChartTabId);
    },
    saveCurrentAsSheet: (tabId, name) => {
      const nextState = buildSaveCurrentAsSheetState(deps.getState().chartTabs, tabId, name);
      if (!nextState) {
        return;
      }

      deps.setState(nextState);
      deps.resetChartInteractionUi();
    },
    loadSheet: (tabId, sheetId) => {
      const nextState = buildLoadSheetState(deps.getState().chartTabs, tabId, sheetId);
      if (!nextState) {
        return;
      }

      deps.setState({
        chartTabs: nextState.chartTabs,
        activeChartTabId: nextState.activeChartTabId,
      });
      deps.resetChartInteractionUi();

      if (nextState.shouldHydrate) {
        queueTabHydration(tabId);
      }
    },
    deleteSheet: (tabId, sheetId) => {
      // Nothing for the last sheet: a chart always shows a sheet.
      const nextState = buildDeleteSheetState(deps.getState().chartTabs, tabId, sheetId);
      if (!nextState) {
        return;
      }

      deps.setState({
        chartTabs: nextState.chartTabs,
        activeChartTabId: nextState.activeChartTabId,
      });
      deps.resetChartInteractionUi();

      // The sheet next to the deleted one is shown; it can have another time frame or chart type.
      if (nextState.shouldHydrate) {
        queueTabHydration(tabId);
      }
    },
    renameSheet: (tabId, sheetId, newName) =>
      deps.setState((state) => buildRenameSheetState(state.chartTabs, tabId, sheetId, newName)),
    setAdjustedMode: (adjusted) => {
      const currentState = deps.getState();
      if (currentState.adjustedMode === adjusted) {
        return;
      }

      // The switch lasts until the database is opened again. The default price
      // mode of a database is changed only in Settings.
      deps.setState({ adjustedMode: adjusted });
      rehydrateInstrumentTabs(() => deps.onAdjustedModeLoaded?.(adjusted));
    },
    setIncludeDividendAdjustments: (enabled) => {
      if (deps.getState().includeDividendAdjustments === enabled) {
        return;
      }

      deps.setState({ includeDividendAdjustments: enabled });
      if (deps.getState().adjustedMode) {
        rehydrateInstrumentTabs();
      }
    },
    setIncludeRightsAdjustments: (enabled) => {
      if (deps.getState().includeRightsAdjustments === enabled) {
        return;
      }

      deps.setState({ includeRightsAdjustments: enabled });
      if (deps.getState().adjustedMode) {
        rehydrateInstrumentTabs();
      }
    },
    createChartTab: () => {
      setState((state) => {
        const shown = state.chartTabs.find((tab) => tab.id === state.activeChartTabId);
        return { ...addBlankChartGroup(state, shown?.timeframe), maximizedChartTabId: null };
      });
      deps.resetChartInteractionUi();
    },
    duplicateChartTab: (tabId) => {
      const current = deps.getState();
      applyTabs(current, copyChartToNewGroup(current, tabId));
    },
    duplicateChartGroup: (groupId) => {
      const current = deps.getState();
      applyTabs(current, copyChartGroup(current, groupId));
    },
    addChartToGroup: (groupId) => {
      const current = deps.getState();
      applyTabs(current, addChartToGroup(current, groupId));
    },
    moveChartTab: (tabId, toIndex) => {
      const current = deps.getState();
      const group = findChartGroup(groupsOf(current), tabId);
      const next = group ? moveChartGroup(current, group.id, toIndex) : null;
      // The charts on screen stay the same, so nothing is read and nothing is reset.
      if (next) setState(next);
    },
    moveChartInGroup: (tabId, step) => {
      const current = deps.getState();
      const next = moveChartInGroup(current, tabId, step);
      if (next) setState(next);
    },
    moveChartToNewGroup: (tabId) => {
      const current = deps.getState();
      applyTabs(current, moveChartToNewGroup(current, tabId));
    },
    moveChartToGroup: (tabId, groupId) => {
      const current = deps.getState();
      applyTabs(current, moveChartToGroup(current, tabId, groupId));
    },
    setChartGroupGrid: (groupId, grid) => {
      const current = deps.getState();
      applyTabs(current, setChartGroupGrid(current, groupId, grid));
    },
    renameChartGroup: (groupId, title) => {
      const next = renameChartGroup(deps.getState(), groupId, title);
      if (next) setState(next);
    },
    setChartGroupLinks: (groupId, change) => {
      // Only the links change: no chart is read, moved or reset.
      const next = setChartGroupLinks(deps.getState(), groupId, change);
      if (next) setState(next);
    },
    openChartGroup: ({ charts, grid, title, links }) => {
      const current = deps.getState();
      applyTabs(current, openChartsAsNewGroup(current, charts, grid, title, links));
    },
    activateChartTab: (tabId) => {
      const currentState = deps.getState();
      if (!currentState.chartTabs.some((tab) => tab.id === tabId)) {
        return;
      }

      // Selecting a chart changes focus, never the grid of its tab.
      setState({
        activeChartTabId: tabId,
        maximizedChartTabId: currentState.maximizedChartTabId === tabId
          ? currentState.maximizedChartTabId : null,
      });
      // Drawing Properties stays with its chart, and closes by itself when that chart leaves the screen.
      deps.resetChartInteractionUi(true);

      const activeState = deps.getState();
      const nextTab = activeState.chartTabs.find((tab) => tab.id === tabId);
      const selectedNeedsRead = shouldHydrateChartTab(
        nextTab,
        activeState.adjustedMode,
        activeState.includeDividendAdjustments,
        activeState.includeRightsAdjustments,
      );
      // UX-26: every chart of the tab is read, the selected one first.
      if (selectedNeedsRead) {
        void deps.hydrateChartTabData(tabId);
      }
      const alreadyShown = new Set(getShownTabs(currentState).map((tab) => tab.id));
      const others = getShownTabs(activeState)
        .filter((tab) => tab.id !== tabId && !alreadyShown.has(tab.id) && shouldHydrateChartTab(
          tab, activeState.adjustedMode, activeState.includeDividendAdjustments, activeState.includeRightsAdjustments,
        ))
        .map((tab) => tab.id);
      if (others.length > 0) {
        queueSequentialTabHydration(others);
      }
    },
    toggleChartMaximize,
    closeChartTab: (tabId) => {
      const current = deps.getState();
      const group = findChartGroup(groupsOf(current), tabId);
      applyTabs(current, group ? closeChartGroups(current, new Set([group.id])) : null, { closed: 'close' });
    },
    closeChart: (tabId) => {
      const current = deps.getState();
      applyTabs(current, closeChart(current, tabId), { closed: 'close', keepMaximized: current.maximizedChartTabId !== tabId });
    },
    closeOtherChartTabs: (tabId) => {
      const current = deps.getState();
      const group = findChartGroup(groupsOf(current), tabId);
      applyTabs(current, group ? closeOtherChartGroups(current, group.id) : null, { closed: 'close' });
    },
    closeChartTabsToRight: (tabId) => {
      const current = deps.getState();
      const group = findChartGroup(groupsOf(current), tabId);
      applyTabs(current, group ? closeChartGroupsToRight(current, group.id) : null, { closed: 'close' });
    },
    resetChartTab: (tabId) => {
      const current = deps.getState();
      const group = findChartGroup(groupsOf(current), tabId);
      applyTabs(current, group ? resetChartGroup(current, group.id) : null, { closed: 'reset' });
    },
    reopenClosedChartTab: (entryId) => {
      const entry = takeClosedChartTabs(entryId);
      if (!entry) {
        return false;
      }
      const current = deps.getState();
      const restored = restoreClosedChartTabs(current.chartTabs, entry, groupsOf(current));
      const chartTabs = withDrawingsOfReopened(restored.chartTabs, restored.restoredTabIds);
      // One tab or one chart comes back as what is shown. Several tabs come back beside the chart shown.
      const oneTab = restored.restoredGroupIds.length === 1
        ? restored.chartGroups.find((group) => group.id === restored.restoredGroupIds[0])
        : undefined;
      const shown = restored.restoredTabIds.length === 1
        ? restored.restoredTabIds[0]!
        : oneTab && restored.restoredTabIds.every((id) => oneTab.chartIds.includes(id))
          ? oneTab.activeChartId
          : current.activeChartTabId;
      setState({
        chartTabs,
        chartGroups: restored.chartGroups,
        activeChartTabId: shown,
        maximizedChartTabId: null,
      });
      deps.resetChartInteractionUi();
      // The bars were not kept. A chart that is not on screen reads them when its tab is selected.
      hydrateRevealedTabs(current);
      return true;
    },
    loadWorkspaceFromLayout: (layoutData) => {
      const persistedWorkspace = parsePersistedWorkspace(layoutData);
      if (!persistedWorkspace) {
        console.error('Failed to load workspace from layout: invalid layout payload');
        return;
      }

      const workspace = restoreWorkspaceState(persistedWorkspace);
      const current = deps.getState();
      setState({
        chartTabs: withDrawingsOfLayout(workspace.chartTabs, workspace.activeChartTabId),
        activeChartTabId: workspace.activeChartTabId,
        // UX-26: the tabs of the layout. One saved before has none; its grid, else the grid
        // chosen then, says which charts were on screen together.
        // UX-27: tabs saved without links take the two app-wide switches of before, once.
        chartGroups: chartGroupsOfPersistedWorkspace(
          persistedWorkspace, deps.getTilePreset?.() ?? 'auto', deps.getLinksBefore?.(),
        ),
        maximizedChartTabId: null,
      });
      deps.resetChartInteractionUi();
      // UX-21: the layout replaces every open tab, so all of them are kept, as one entry.
      rememberClosedTabs(current, 'layout', () => true);
      // Loading a named layout changes the active workspace but does not yet
      // persist its autosave setting. Keep it dirty for the normal scheduler.
      // As at startup: the charts of the tab shown are read one after another, the selected one
      // first. The charts of the other tabs are read when their tab is selected.
      const loaded = deps.getState();
      queueSequentialTabHydration(getShownTabs(loaded)
        .filter((tab) => tab.instrument)
        .sort((left, right) => Number(right.id === loaded.activeChartTabId) - Number(left.id === loaded.activeChartTabId))
        .map((tab) => tab.id));
    },
  };
}
