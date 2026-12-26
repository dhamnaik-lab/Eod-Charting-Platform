import {
  buildDeleteSheetState,
  buildLoadSheetState,
  buildRenameSheetState,
  buildSaveCurrentAsSheetState,
  restoreWorkspaceState,
} from '@/features/charts/chartSheetWorkspaceService';
import {
  buildActivateChartTabState,
  buildCloseChartTabState,
  buildCloseChartTabsToRightState,
  buildCloseOtherChartTabsState,
  buildResetChartTabState,
  createChartTabWorkspaceState,
  duplicateChartTabWorkspaceState,
  moveChartTabInList,
  shouldHydrateChartTab,
} from '@/features/charts/chartTabWorkspaceService';
import { getChartsOnScreen, type ChartTilePreset } from '@/features/charts/chartLayoutPresets';
import {
  rememberClosedChartTabs,
  restoreClosedChartTabs,
  takeClosedChartTabs,
  type ClosedChartTabsEntry,
  type ClosedChartTabsKind,
} from '@/features/charts/closedChartTabs';
import {
  parsePersistedWorkspace,
  resolveWorkspaceLayoutMode,
} from '@/features/workspace/workspacePersistence';
import type {
  ChartStoreState,
  ChartTabState,
  LayoutMode,
} from '@/store/chartStoreTypes';

type StoreStateUpdate =
  | Partial<ChartStoreState>
  | ((state: ChartStoreState) => Partial<ChartStoreState>);

export interface ChartTabSessionController {
  setLayoutMode: (mode: LayoutMode) => void;
  saveCurrentAsSheet: (tabId: string, name: string) => void;
  loadSheet: (tabId: string, sheetId: string) => void;
  deleteSheet: (tabId: string, sheetId: string) => void;
  renameSheet: (tabId: string, sheetId: string, newName: string) => void;
  setAdjustedMode: (adjusted: boolean) => void;
  setIncludeDividendAdjustments: (enabled: boolean) => void;
  setIncludeRightsAdjustments: (enabled: boolean) => void;
  createChartTab: () => void;
  duplicateChartTab: (tabId: string) => void;
  /** Puts a tab at a place in the row. The chart shown stays the same. */
  moveChartTab: (tabId: string, toIndex: number) => void;
  /** UX-07: shows the given tabs as one chart or as tiles, and reads what they lack. */
  arrangeCharts: (next: { chartTabs: ChartTabState[]; activeChartTabId: string; layoutMode: 'single' | 'tile' }) => void;
  activateChartTab: (tabId: string) => void;
  toggleChartMaximize: (tabId: string) => void;
  closeChartTab: (tabId: string) => void;
  closeOtherChartTabs: (tabId: string) => void;
  closeChartTabsToRight: (tabId: string) => void;
  resetChartTab: (tabId: string) => void;
  /** UX-21: brings back the tabs closed last, or those of the given entry. False when there is nothing to bring back. */
  reopenClosedChartTab: (entryId?: string) => boolean;
  loadWorkspaceFromLayout: (layoutData: string) => void;
  /** UX-25: after a change of grid, reads the charts that the new grid brought on screen. */
  loadChartsBroughtOnScreenByGrid: (previousTilePreset: ChartTilePreset) => void;
}

interface ChartTabSessionControllerDeps {
  getState: () => ChartStoreState;
  setState: (update: StoreStateUpdate) => void;
  resetChartInteractionUi: () => void;
  hydrateChartTabData: (tabId: string) => Promise<void>;
  onAdjustedModeLoaded?: (adjusted: boolean) => void;
  /** UX-21: tabs with a symbol were closed and can come back. */
  onChartTabsClosed?: (entry: ClosedChartTabsEntry) => void;
  /** UX-25: the chosen grid. The automatic grid when absent. */
  getTilePreset?: () => ChartTilePreset;
}

function updateActiveTab(
  state: Pick<ChartStoreState, 'chartTabs' | 'activeChartTabId'>,
  updater: (tab: ChartTabState) => ChartTabState,
): Pick<ChartStoreState, 'chartTabs'> {
  return {
    chartTabs: state.chartTabs.map((tab) =>
      tab.id === state.activeChartTabId ? updater(tab) : tab,
    ),
  };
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
          try {
            await deps.hydrateChartTabData(tabId);
          } catch {
            // The read reports its own failure; the charts after it are still read.
          }
        }
      })();
    });
  };

  const getShownTabs = (
    state: ChartStoreState,
    tilePreset: ChartTilePreset = deps.getTilePreset?.() ?? 'auto',
  ): ChartTabState[] => getChartsOnScreen({
    chartTabs: state.chartTabs,
    activeChartTabId: state.activeChartTabId,
    layoutMode: state.workspaceLayoutMode,
    maximizedChartTabId: state.maximizedChartTabId,
    tilePreset,
  });

  /** Closing tabs can reveal a tab that was never loaded or went stale while hidden; load it. */
  const hydrateRevealedTabs = (before: ChartStoreState, tilePresetBefore?: ChartTilePreset) => {
    const alreadyShown = new Set(getShownTabs(before, tilePresetBefore).map((tab) => tab.id));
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
    const openIds = new Set(deps.getState().chartTabs.map((tab) => tab.id));
    const entry = rememberClosedChartTabs(before.chartTabs, isClosed ?? ((tab) => !openIds.has(tab.id)), kind);
    if (entry) deps.onChartTabsClosed?.(entry);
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

  return {
    setLayoutMode: (mode) => {
      // Old tile variants map to one workspace-owned Auto-Tile setting.
      const normalizedMode: LayoutMode = mode === 'single' ? 'single' : 'tile';
      deps.setState((state) => ({
        ...updateActiveTab(state, (tab) => ({ ...tab, layoutMode: normalizedMode })),
        workspaceLayoutMode: normalizedMode,
        maximizedChartTabId: null,
      }));
      if (normalizedMode !== 'single') {
        const state = deps.getState();
        const unhydratedTabIds = getShownTabs(state)
          .filter(
            (tab) =>
              (tab.requestedInstrument ?? tab.instrument) &&
              shouldHydrateChartTab(
                tab,
                state.adjustedMode,
                state.includeDividendAdjustments,
                state.includeRightsAdjustments,
              ),
          )
          .map((tab) => tab.id);
        if (unhydratedTabIds.length > 0) {
          queueSequentialTabHydration(unhydratedTabIds);
        }
      }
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
    deleteSheet: (tabId, sheetId) =>
      deps.setState((state) => buildDeleteSheetState(state.chartTabs, tabId, sheetId)),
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
      deps.setState((state) => {
        const shown = state.chartTabs.find((tab) => tab.id === state.activeChartTabId);
        return { ...createChartTabWorkspaceState(state.chartTabs, shown?.timeframe), maximizedChartTabId: null };
      });
      deps.resetChartInteractionUi();
    },
    duplicateChartTab: (tabId) => {
      const nextState = duplicateChartTabWorkspaceState(deps.getState().chartTabs, tabId);
      if (!nextState) {
        return;
      }

      deps.setState({ ...nextState, maximizedChartTabId: null });
      deps.resetChartInteractionUi();
    },
    moveChartTab: (tabId, toIndex) => {
      const current = deps.getState();
      const chartTabs = moveChartTabInList(current.chartTabs, tabId, toIndex);
      if (!chartTabs) return;
      deps.setState({ chartTabs });
      // UX-25: a move can bring a chart from outside the grid into it.
      hydrateRevealedTabs(current);
    },
    arrangeCharts: ({ chartTabs, activeChartTabId, layoutMode }) => {
      deps.setState({
        chartTabs: chartTabs.map((tab) => (tab.id === activeChartTabId ? { ...tab, layoutMode } : tab)),
        activeChartTabId,
        workspaceLayoutMode: layoutMode,
        maximizedChartTabId: null,
      });
      deps.resetChartInteractionUi();
      const state = deps.getState();
      const shown = getShownTabs(state);
      queueSequentialTabHydration(
        shown
          .filter((tab) => shouldHydrateChartTab(tab, state.adjustedMode, state.includeDividendAdjustments, state.includeRightsAdjustments))
          .map((tab) => tab.id),
      );
    },
    activateChartTab: (tabId) => {
      const currentState = deps.getState();
      const nextState = buildActivateChartTabState(currentState, tabId);
      if (!nextState) {
        return;
      }

      // Selecting a tab changes focus, never the workspace layout.
      deps.setState({
        ...nextState,
        maximizedChartTabId: currentState.maximizedChartTabId === tabId
          ? currentState.maximizedChartTabId : null,
      });
      deps.resetChartInteractionUi();

      const activeState = deps.getState();
      const nextTab = activeState.chartTabs.find((tab) => tab.id === tabId);
      if (
        shouldHydrateChartTab(
          nextTab,
          activeState.adjustedMode,
          activeState.includeDividendAdjustments,
          activeState.includeRightsAdjustments,
        )
      ) {
        void deps.hydrateChartTabData(tabId);
      }
    },
    toggleChartMaximize: (tabId) => {
      const state = deps.getState();
      if (!state.chartTabs.some((tab) => tab.id === tabId)) return;
      if (state.maximizedChartTabId === tabId) {
        deps.setState({ maximizedChartTabId: null });
        const unmaximizedState = deps.getState();
        if (unmaximizedState.workspaceLayoutMode !== 'single') {
          const staleVisibleTabIds = getShownTabs(unmaximizedState)
            .filter(
              (candidate) =>
                (candidate.requestedInstrument ?? candidate.instrument) &&
                shouldHydrateChartTab(
                  candidate,
                  unmaximizedState.adjustedMode,
                  unmaximizedState.includeDividendAdjustments,
                  unmaximizedState.includeRightsAdjustments,
                ),
            )
            .map((candidate) => candidate.id);
          if (staleVisibleTabIds.length > 0) {
            queueSequentialTabHydration(staleVisibleTabIds);
          }
        }
        return;
      }
      deps.setState({ activeChartTabId: tabId, maximizedChartTabId: tabId });
      deps.resetChartInteractionUi();
      const nextState = deps.getState();
      const tab = nextState.chartTabs.find((candidate) => candidate.id === tabId);
      if (shouldHydrateChartTab(tab, nextState.adjustedMode, nextState.includeDividendAdjustments, nextState.includeRightsAdjustments)) {
        void deps.hydrateChartTabData(tabId);
      }
    },
    closeChartTab: (tabId) => {
      const current = deps.getState();
      if (current.chartTabs.length <= 1) {
        return;
      }
      deps.setState((state) => ({ ...buildCloseChartTabState(state, tabId), maximizedChartTabId: null }));
      deps.resetChartInteractionUi();
      rememberClosedTabs(current);
      hydrateRevealedTabs(current);
    },
    closeOtherChartTabs: (tabId) => {
      const current = deps.getState();
      const nextState = buildCloseOtherChartTabsState(current, tabId);
      if (nextState === current) {
        return;
      }
      deps.setState({ ...nextState, maximizedChartTabId: null });
      deps.resetChartInteractionUi();
      rememberClosedTabs(current);
      hydrateRevealedTabs(current);
    },
    closeChartTabsToRight: (tabId) => {
      const current = deps.getState();
      const nextState = buildCloseChartTabsToRightState(current, tabId);
      if (nextState === current) {
        return;
      }
      deps.setState({ ...nextState, maximizedChartTabId: null });
      deps.resetChartInteractionUi();
      rememberClosedTabs(current);
      hydrateRevealedTabs(current);
    },
    resetChartTab: (tabId) => {
      const current = deps.getState();
      const nextState = buildResetChartTabState(current, tabId);
      if (nextState === current) {
        return;
      }
      deps.setState({ ...nextState, maximizedChartTabId: null });
      deps.resetChartInteractionUi();
      rememberClosedTabs(current, 'reset');
    },
    reopenClosedChartTab: (entryId) => {
      const entry = takeClosedChartTabs(entryId);
      if (!entry) {
        return false;
      }
      const current = deps.getState();
      const { chartTabs, restoredTabIds } = restoreClosedChartTabs(current.chartTabs, entry);
      deps.setState({
        chartTabs,
        // One tab comes back as the chart shown. Several come back beside the chart shown.
        activeChartTabId: restoredTabIds.length === 1 ? restoredTabIds[0]! : current.activeChartTabId,
        maximizedChartTabId: null,
      });
      deps.resetChartInteractionUi();
      // The bars were not kept. A tab that is not shown reads them when it is selected.
      hydrateRevealedTabs(current);
      return true;
    },
    loadChartsBroughtOnScreenByGrid: (previousTilePreset) => {
      // The state is the same before and after; only the grid differs.
      hydrateRevealedTabs(deps.getState(), previousTilePreset);
    },
    loadWorkspaceFromLayout: (layoutData) => {
      const persistedWorkspace = parsePersistedWorkspace(layoutData);
      if (!persistedWorkspace) {
        console.error('Failed to load workspace from layout: invalid layout payload');
        return;
      }

      const workspace = restoreWorkspaceState(persistedWorkspace);
      const current = deps.getState();
      deps.setState({
        chartTabs: workspace.chartTabs,
        activeChartTabId: workspace.activeChartTabId,
        workspaceLayoutMode: resolveWorkspaceLayoutMode(persistedWorkspace),
        maximizedChartTabId: null,
      });
      deps.resetChartInteractionUi();
      // UX-21: the layout replaces every open tab, so all of them are kept, as one entry.
      rememberClosedTabs(current, 'layout', () => true);
      // Loading a named layout changes the active workspace but does not yet
      // persist its autosave setting. Keep it dirty for the normal scheduler.
      workspace.chartTabs.forEach((tab) => {
        if (tab.instrument) {
          queueTabHydration(tab.id);
        }
      });
    },
  };
}
