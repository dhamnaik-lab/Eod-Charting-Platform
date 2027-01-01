import {
  createChartWorkspace,
  shouldHydrateChartTab,
} from '@/features/charts/chartTabWorkspaceService';
import type { ChartTilePreset } from '@/features/charts/chartLayoutPresets';
import { chartsOnScreen, withRepairedChartGroups, type ChartGroupLinks } from '@/features/workspace/chartGroups';
import { beginChartRequest, invalidateChartRequests } from '@/features/charts/chartLoadGuard';
import { readLatestChartData } from '@/platform/chartRequestErrors';
import {
  restoreWorkspaceState,
} from '@/features/charts/chartSheetWorkspaceService';
import {
  applyEodResultToTab,
  buildHydrationFailureTab,
  hydrateChartTabPayload,
  type InstrumentDataCache,
} from '@/features/charts/chartInstrumentHydrationService';
import {
  loadDeferredDbStats,
  loadSnapshotHydrationDetails,
} from '@/features/workspace/databaseSnapshotService';
import {
  readDatabaseDefaultPriceMode,
} from '@/features/workspace/databaseSettingsService';
import {
  chartGroupsOfPersistedWorkspace,
  consumeWorkspaceRecoveryNotice,
  readPersistedWorkspace,
  stringifyWorkspaceState,
} from '@/features/workspace/workspacePersistence';
import { readSymbolDrawingsSetting } from '@/features/workspace/workspaceService';
import type {
  AppSnapshot,
  DesktopApi,
  Watchlist,
} from '@/platform';
import type {
  ChartStoreState,
  ChartTabState,
} from '@/store/chartStoreTypes';

type StoreStateUpdate =
  | Partial<ChartStoreState>
  | ((state: ChartStoreState) => Partial<ChartStoreState>);

export interface ChartSnapshotHydrationController {
  isRestoringWorkspace: () => boolean;
  hydrateChartTabData: (tabId: string, options?: HydrateChartTabDataOptions) => Promise<void>;
  applySnapshot: (snapshot: AppSnapshot) => Promise<void>;
}

interface ChartSnapshotHydrationControllerDeps {
  getApi: () => DesktopApi | null;
  getState: () => ChartStoreState;
  setState: (update: StoreStateUpdate) => void;
  instrumentDataCache: InstrumentDataCache;
  clearWorkspaceAutosaveTimer: () => void;
  closeImportDialogUi: () => void;
  resetChartInteractionUi: () => void;
  resolveSelectedWatchlistId: (watchlists: Watchlist[], selectedWatchlistId: number | null) => number | null;
  setAutosaveSignature: (signature: string) => void;
  reportLoadError?: (message: string) => void;
  /** The grid chosen before UX-26, for a workspace saved without tabs. The automatic grid when absent. */
  getTilePreset?: () => ChartTilePreset;
  /** Resolves once that grid was read from the settings. */
  whenTilePresetReady?: () => Promise<void>;
  /**
   * UX-27: the app-wide symbol link and crosshair sync of before, for tabs saved without links.
   * Read from the same settings as the grid, so it is ready when the grid is.
   */
  getLinksBefore?: () => ChartGroupLinks;
  /**
   * H-21: takes the saved drawings of the symbols, null when they could not be read, and returns the
   * charts of the layout with their drawings.
   */
  openDrawingsOfSymbols?: (saved: { text: string | null } | null, layout: Pick<ChartStoreState, 'chartTabs' | 'activeChartTabId'>) => ChartTabState[];
}

interface HydrateChartTabDataOptions {
  adjusted?: boolean;
  includeDividendAdjustments?: boolean;
  includeRightsAdjustments?: boolean;
  forceReload?: boolean;
  validateRestoredPriceScale?: boolean;
}

function getActiveChartTab(chartTabs: ChartTabState[], activeChartTabId: string): ChartTabState | null {
  return chartTabs.find((tab) => tab.id === activeChartTabId) ?? chartTabs[0] ?? null;
}

/**
 * A saved manual price range is valid at startup only if at least one visible
 * candle intersects it. A completely disjoint range would hide every candle.
 * Run this after the restored bars/viewport are ready, never on normal reloads.
 */
function clearDisjointRestoredPriceScale(tab: ChartTabState): ChartTabState {
  const savedRange = tab.paneScaleOverrides.price;
  if (!savedRange || tab.displayBars.length === 0) return tab;

  const start = Math.max(0, Math.floor(tab.viewport.startIndex));
  const end = Math.min(tab.displayBars.length, Math.ceil(tab.viewport.endIndex));
  let hasValidVisibleBar = false;

  for (let index = start; index < end; index += 1) {
    const bar = tab.displayBars[index];
    if (!Number.isFinite(bar.low) || !Number.isFinite(bar.high)) continue;
    hasValidVisibleBar = true;
    if (bar.low <= savedRange.max && bar.high >= savedRange.min) return tab;
  }

  if (!hasValidVisibleBar) return tab;

  const { price: _staleRange, ...otherPaneOverrides } = tab.paneScaleOverrides;
  return { ...tab, paneScaleOverrides: otherPaneOverrides };
}

export function createChartSnapshotHydrationController(
  deps: ChartSnapshotHydrationControllerDeps,
): ChartSnapshotHydrationController {
  let restoringWorkspace = false;
  let snapshotHydrationToken = 0;

  /** UX-26: a restored workspace goes through the one rule that keeps charts and tabs together. */
  const setRestoredState = (patch: Partial<ChartStoreState>) =>
    deps.setState((state) => withRepairedChartGroups(state, patch));

  const setRestoreCompleteState = () => ({
    isDatabaseTransitioning: false,
    databaseTransitionMessage: null,
    isLoadingBars: false,
  });

  const hydrateChartTabData = async (
    tabId: string,
    options?: HydrateChartTabDataOptions,
  ) => {
    const api = deps.getApi();
    if (!api) {
      return;
    }

    const tab = deps.getState().chartTabs.find((candidate) => candidate.id === tabId);
    const targetInstrument = tab?.requestedInstrument ?? tab?.instrument;
    if (!tab || !targetInstrument) {
      return;
    }

    const request = beginChartRequest(deps.instrumentDataCache, [tabId]);
    const startState = deps.getState();
    const databasePath = startState.snapshot?.activeDatabasePath ?? null;
    const canApply = (state: ChartStoreState) => {
      const current = state.chartTabs.find((candidate) => candidate.id === tabId);
      const instrument = current?.requestedInstrument ?? current?.instrument;
      return request.isCurrent(tabId)
        && (state.snapshot?.activeDatabasePath ?? null) === databasePath
        && state.adjustedMode === startState.adjustedMode
        && state.includeDividendAdjustments === startState.includeDividendAdjustments
        && state.includeRightsAdjustments === startState.includeRightsAdjustments
        && instrument?.symbol === targetInstrument.symbol && instrument.exchange === targetInstrument.exchange;
    };
    if (deps.getState().activeChartTabId === tabId) {
      deps.setState({ isLoadingBars: true });
    }

    try {
      const state = deps.getState();
      const currentTab = state.chartTabs.find((candidate) => candidate.id === tabId);
      if (!currentTab) {
        return;
      }

      const adjusted =
        options?.adjusted ?? state.adjustedMode;
      const includeDividendAdjustments =
        options?.includeDividendAdjustments ?? state.includeDividendAdjustments;
      const includeRightsAdjustments =
        options?.includeRightsAdjustments ?? state.includeRightsAdjustments;

      const { result, compareOverlays: hydratedCompareOverlays } = await readLatestChartData((retry) => hydrateChartTabPayload({
        api,
        databasePath,
        tab: currentTab,
        targetInstrument,
        adjusted,
        includeDividendAdjustments,
        includeRightsAdjustments,
        instrumentDataCache: deps.instrumentDataCache,
        forceReload: retry ? false : options?.forceReload,
      }), () => canApply(deps.getState()));

      deps.setState((nextState) => !canApply(nextState) ? {} : ({
        isLoadingBars: nextState.activeChartTabId === tabId ? false : nextState.isLoadingBars,
        chartTabs: nextState.chartTabs.map((candidate) => {
          if (candidate.id !== tabId) return candidate;
          const hydrated = applyEodResultToTab(
            {
              ...candidate,
              // A sheet can have given the chart other compare symbols since the read began: those of the chart count.
              compareOverlays: candidate.compareOverlays.map(
                (overlay) => hydratedCompareOverlays.find(({ id }) => id === overlay.id) ?? overlay,
              ),
            },
            targetInstrument,
            result,
            candidate.viewport.endIndex > candidate.viewport.startIndex,
          );
          return options?.validateRestoredPriceScale
            ? clearDisjointRestoredPriceScale(hydrated)
            : hydrated;
        }),
      }));
    } catch (error) {
      if (!canApply(deps.getState())) return;
      const adjustedMode = options?.adjusted ?? deps.getState().adjustedMode;
      const includeDividendAdjustments =
        options?.includeDividendAdjustments ?? deps.getState().includeDividendAdjustments;
      const includeRightsAdjustments =
        options?.includeRightsAdjustments ?? deps.getState().includeRightsAdjustments;
      deps.setState((state) => ({
        isLoadingBars: state.activeChartTabId === tabId ? false : state.isLoadingBars,
        chartTabs: state.chartTabs.map((candidate) =>
          candidate.id === tabId
            ? buildHydrationFailureTab(
              candidate,
              targetInstrument,
              adjustedMode,
              includeDividendAdjustments,
              includeRightsAdjustments,
            )
            : candidate,
        ),
      }));
      const backgroundTab = deps.getState().activeChartTabId !== tabId ? ' background chart tab' : '';
      deps.reportLoadError?.(`Failed to load${backgroundTab} ${targetInstrument.exchange}:${targetInstrument.symbol}. ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const applySnapshot = async (snapshot: AppSnapshot) => {
    const hydrationToken = ++snapshotHydrationToken;
    const previousSnapshot = deps.getState().snapshot;
    const databaseChanged = snapshot.activeDatabasePath !== previousSnapshot?.activeDatabasePath;
    invalidateChartRequests(deps.instrumentDataCache);
    deps.instrumentDataCache.clear();

    restoringWorkspace = true;
    deps.clearWorkspaceAutosaveTimer();
    deps.closeImportDialogUi();
    deps.resetChartInteractionUi();

    if (!snapshot.activeDatabasePath) {
      setRestoredState({
        snapshot,
        selectedWatchlistId: deps.resolveSelectedWatchlistId(
          snapshot.watchlists,
          deps.getState().selectedWatchlistId,
        ),
        searchQuery: '',
        searchResults: [],
        symbolBrowserQuery: '',
        symbolBrowserItems: [],
        symbolBrowserLoadedDatabasePath: null,
        isSymbolBrowserLoading: false,
        ...setRestoreCompleteState(),
        ...createChartWorkspace(),
        chartGroups: [],
        workspaceLayoutMode: 'single',
        maximizedChartTabId: null,
      });
      deps.setAutosaveSignature('');
      restoringWorkspace = false;
      return;
    }

    deps.setState((state) => ({
      snapshot: {
        ...snapshot,
        watchlists: databaseChanged ? [] : snapshot.watchlists,
        dbStats: databaseChanged ? null : snapshot.dbStats,
      },
      selectedWatchlistId: null,
      searchQuery: '',
      searchResults: [],
      symbolBrowserQuery: '',
      symbolBrowserItems: [],
      symbolBrowserLoadedDatabasePath: null,
      isSymbolBrowserLoading: false,
      isDatabaseTransitioning: true,
      databaseTransitionMessage: 'Opening database...',
      isLoadingBars: false,
      chartTabs: state.chartTabs,
      activeChartTabId: state.activeChartTabId,
    }));

    void (async () => {
      const api = deps.getApi();
      if (!api) {
        if (hydrationToken === snapshotHydrationToken) {
          restoringWorkspace = false;
          deps.setState(setRestoreCompleteState());
        }
        return;
      }

      try {
        // A workspace saved before UX-26 has no tabs. The grid chosen then says which of its
        // charts were on screen together, so it is waited for. When it cannot be read, the
        // automatic grid is used.
        let tilePresetRead = true;
        const [persistedWorkspace, defaultPriceMode, savedDrawings] = await Promise.all([
          readPersistedWorkspace(),
          readDatabaseDefaultPriceMode(),
          readSymbolDrawingsSetting().then((text) => ({ text }), () => null),
          (deps.whenTilePresetReady?.() ?? Promise.resolve()).catch(() => {
            tilePresetRead = false;
          }),
        ]);
        if (hydrationToken !== snapshotHydrationToken) {
          return;
        }
        const tilePreset: ChartTilePreset = tilePresetRead ? deps.getTilePreset?.() ?? 'auto' : 'auto';

        const recoveryNotice = consumeWorkspaceRecoveryNotice();
        if (recoveryNotice) {
          deps.getState().addToast(recoveryNotice, 'warning', 'Saved layout');
        }
        const restored = restoreWorkspaceState(persistedWorkspace);
        const workspace = { ...restored, chartTabs: deps.openDrawingsOfSymbols?.(savedDrawings, restored) ?? restored.chartTabs };
        const chartGroups = chartGroupsOfPersistedWorkspace(
          persistedWorkspace, tilePreset, tilePresetRead ? deps.getLinksBefore?.() : undefined,
        );
        const startupAdjustedMode = defaultPriceMode === 'adjusted';
        const startupDividendAdjustments = deps.getState().includeDividendAdjustments;
        const startupRightsAdjustments = deps.getState().includeRightsAdjustments;
        setRestoredState({
          adjustedMode: startupAdjustedMode,
          chartTabs: workspace.chartTabs,
          activeChartTabId: workspace.activeChartTabId,
          chartGroups,
          maximizedChartTabId: null,
          isDatabaseTransitioning: false,
          databaseTransitionMessage: null,
        });
        deps.resetChartInteractionUi();
        // The text that a save gives now, so that opening a database alone writes nothing.
        deps.setAutosaveSignature(stringifyWorkspaceState({ ...workspace, chartGroups }));

        const activeTab = getActiveChartTab(workspace.chartTabs, workspace.activeChartTabId);
        // A tab can show several charts at once. Load the other charts on screen after
        // the active chart, one at a time; charts of other tabs load when their tab is selected.
        const backgroundTileIds = chartsOnScreen({
          chartTabs: workspace.chartTabs,
          activeChartTabId: workspace.activeChartTabId,
          chartGroups,
          maximizedChartTabId: null,
        })
          .filter((tab) => tab.id !== workspace.activeChartTabId && (tab.requestedInstrument ?? tab.instrument))
          .map((tab) => tab.id);
        if (activeTab?.instrument || backgroundTileIds.length > 0) {
          window.setTimeout(() => {
            if (hydrationToken !== snapshotHydrationToken) return;
            void (async () => {
              if (activeTab?.instrument) {
                await hydrateChartTabData(workspace.activeChartTabId, {
                  adjusted: startupAdjustedMode,
                  includeDividendAdjustments: startupDividendAdjustments,
                  includeRightsAdjustments: startupRightsAdjustments,
                  forceReload: true,
                  validateRestoredPriceScale: true,
                });
              }
              for (const tabId of backgroundTileIds) {
                if (hydrationToken !== snapshotHydrationToken) return;
                const state = deps.getState();
                const tab = state.chartTabs.find((candidate) => candidate.id === tabId);
                // Skipped when the chart is no longer on screen: its tab reads it when it is selected.
                if (!chartsOnScreen(state).some((shown) => shown.id === tabId) || !shouldHydrateChartTab(
                  tab, state.adjustedMode, state.includeDividendAdjustments, state.includeRightsAdjustments,
                )) {
                  continue;
                }
                await hydrateChartTabData(tabId, { validateRestoredPriceScale: true });
              }
            })();
          }, 40);
        }

        window.setTimeout(() => {
          if (hydrationToken !== snapshotHydrationToken) {
            return;
          }

          void loadSnapshotHydrationDetails(api, snapshot).then(({ watchlists }) => {
            if (hydrationToken !== snapshotHydrationToken) {
              return;
            }

            deps.setState((state) => ({
              snapshot: state.snapshot
                ? {
                    ...state.snapshot,
                    watchlists,
                  }
                : state.snapshot,
              selectedWatchlistId: deps.resolveSelectedWatchlistId(
                watchlists,
                state.selectedWatchlistId,
              ),
            }));
          });
        }, 60);

        window.setTimeout(() => {
          if (hydrationToken !== snapshotHydrationToken) {
            return;
          }

          void loadDeferredDbStats(api, snapshot).then((dbStats) => {
            if (hydrationToken !== snapshotHydrationToken) {
              return;
            }

            deps.setState((state) => ({
              snapshot: state.snapshot
                ? {
                    ...state.snapshot,
                    dbStats,
                  }
                : state.snapshot,
            }));
          });
        }, 900);
      } catch {
        if (hydrationToken === snapshotHydrationToken) {
          deps.setAutosaveSignature('');
        }
      } finally {
        if (hydrationToken === snapshotHydrationToken) {
          restoringWorkspace = false;
          deps.setState(setRestoreCompleteState());
        }
      }
    })();
  };

  return {
    isRestoringWorkspace: () => restoringWorkspace,
    hydrateChartTabData,
    applySnapshot,
  };
}
