import { create } from 'zustand';
import { adjustmentKinds } from '@/features/charts/adjustmentKinds';
import { retainChartHover, setChartHover } from '@/features/charts/chartHoverStore';
import {
  ensureIndicatorPaneHeights,
  pruneCollapsedIndicatorPanes,
  prunePaneScaleOverrides,
} from '@/features/charts/chartIndicatorPaneService';
import {
  createChartSearchController,
} from '@/features/charts/chartSearchController';
import {
  applyCompareOverlaysTimeframe,
} from '@/features/charts/compareOverlayService';
import {
  CHART_HISTORY_PREVIEW_PAGE_SIZE,
  createInstrumentDataCache,
} from '@/features/charts/chartInstrumentHydrationService';
import {
  RENKO_BRICK_LIMIT_MESSAGE,
} from '@/features/charts/chartTypeTransformService';
import {
  createChartInstrumentCompareController,
} from '@/features/charts/chartInstrumentCompareController';
import { onIntradayImported } from '@/features/intraday/intradayImportEvents';
import { useRunningFeedStore } from '@/features/intraday/liveFeedStore';
import { finestStoredTimeFrameOf } from '@/features/charts/chartTimeFrameMenu';
import { createFallbackNotice, createTimeframeGate, dailyFallbackMessage } from '@/features/charts/timeframeGate';
import { isIntradayChartTimeframe } from '@/engine/chartTimeframeKind';
import { markDailyClosesChanged } from '@/features/watchlists/watchlistCloses';
import { createIntradayChartView } from '@/features/intraday/intradayChartView';
import {
  loadMarketHolidays,
  onMarketHolidaysChanged,
  placeDrawingsOutsideBarsAgain,
  resetMarketHolidays,
} from '@/features/charts/marketHolidaysService';
import {
  intradaySettingsForExchange,
  loadIntradayViewSettings,
  onBuiltDailyFilesChanged,
  onIntradayViewSettingsChanged,
  pcUtcOffsetMinutesNow,
  chartClockInUse,
  resetIntradayViewSettings,
  weekStartsFingerprint,
  whenIntradayViewSettingsRead,
} from '@/features/intraday/intradayViewSettings';
import {
  createChartIntradayController,
  needsCompareIntradayLoad,
  needsIntradayDailyCloses,
  needsIntradayLoad,
  wantsOlderIntradayBars,
} from '@/features/charts/chartIntradayBarsService';
import {
  addTabDrawing,
  addTabIndicator,
  addTabIndicatorCatalog,
  addTabCustomFormulaIndicator,
  applyTimeframeToTab,
  regroupWeekChartOnTab,
  clearTabDrawings,
  clearTabIndicators,
  deleteSelectedTabDrawing,
  deleteTabDrawing,
  fitAllTabPanes,
  moveTabIndicatorPane,
  nudgeTabViewport,
  orderTabDrawing,
  removeTabIndicator,
  resetTabIndicatorPaneHeights,
  resetTabViewport,
  scrollTabViewportToStart,
  selectTabDrawing,
  setTabChartType,
  setTabDrawingsLocked,
  setTabDrawingsVisible,
  setTabFutureMarginMode,
  setTabIndicatorPaneCollapsed,
  setTabIndicatorPaneHeight,
  setTabIndicatorPaneHeights,
  setTabInvertPriceScale,
  setTabLogScale,
  setTabPaneScaleOverride,
  setTabRenkoBrickSize,
  setTabRenkoSettings,
  setTabVisualSettings,
  setTabShowLeftAxis,
  setTabShowValueLabels,
  setTabShowVolume,
  setTabValueLabelSettings,
  setTabVisibleBarCount,
  syncTabViewport,
  toggleTabDrawingLock,
  updateTabDrawing,
  updateTabIndicator,
  zoomTabViewportByFactor,
} from '@/features/charts/chartTabStateMutationService';
import {
  createChartWorkspace,
  findTabWithDailyBars,
} from '@/features/charts/chartTabWorkspaceService';
import { updateActiveTab } from '@/features/charts/chartActiveTabUpdateService';
import {
  recordDrawingStep,
  recordIndicatorStep,
  redoChartStep,
  undoChartStep,
  type DrawingStepOptions,
} from '@/features/charts/chartHistoryService';
import { needsPriceFactors, readPriceFactors, withDrawingsOnPrices } from '@/features/charts/chartDrawingPrices';
import type { PriceFactors } from '@/features/charts/drawingPriceBasis';
import {
  closeSymbolDrawings,
  connectSymbolDrawings,
  emptySymbolDrawingsText,
  followDrawingChange,
  keepDrawingsOfCharts,
  openSymbolDrawings,
  separateDrawingsOfCharts,
  shareDrawingsOfCharts,
  symbolDrawingsPath,
  symbolDrawingsText,
} from '@/features/drawings/symbolDrawings';
import { isDrawingInProgress } from '@/features/charts/drawingActivity';
import { getDrawingToolLabel } from '@/features/charts/drawingToolLabels';
import { notifyDrawingsChanged } from '@/features/charts/drawingChangeEvents';
import { clearClosedChartTabs } from '@/features/charts/closedChartTabs';
import { notifyIndicatorsStepped } from '@/features/charts/indicatorStepEvents';
import {
  createChartTabSessionController,
} from '@/features/charts/chartTabSessionController';
import {
  resolveSelectedWatchlistId,
} from '@/features/watchlists/watchlistOrchestrationService';
import {
  createWatchlistStoreController,
} from '@/features/watchlists/watchlistStoreController';
import {
  getDesktopApi,
  getDesktopShellApi,
  type CorporateActionType,
  type InstrumentKey,
  type InstrumentSummary,
  type SnapshotOptions,
} from '@/platform';
import type {
  ChartMarkerEventType,
  ChartDrawing,
  ChartIndicator,
  OHLCBar,
  OverlayIndicator,
  Viewport,
} from '@/engine/types';
import { DEFAULT_CHART_EVENT_VISIBILITY } from '@/engine/types';
import { type IndicatorCatalogId } from '@/indicators/catalog';
import {
  createWorkspaceLayoutWriter,
  writeSymbolDrawingsSetting,
} from '@/features/workspace/workspaceService';
import { getUiPreferences, whenUiPreferencesHydrated } from '@/features/app/uiPreferences';
import type { ChartTilePreset } from '@/features/charts/chartLayoutPresets';
import {
  chartsOnScreen,
  findChartGroup,
  linkedChartIds,
  repairChartGroups,
  withRepairedChartGroups,
  type ChartGroupLinks,
} from '@/features/workspace/chartGroups';
import {
  createWorkspaceAutosaveQueue,
  WorkspaceSaveContextChangedError,
  type WorkspaceAutosaveQueue,
} from '@/features/workspace/workspaceAutosaveQueue';
import {
  readSavedDrawing,
  stringifyWorkspaceState,
} from '@/features/workspace/workspacePersistence';
import {
  createChartSnapshotHydrationController,
  type ChartSnapshotHydrationController,
} from '@/features/workspace/chartSnapshotHydrationService';
import { getUiStoreState } from '@/store/uiStore';
import { bindDatabaseLifecycle } from '@/features/workspace/databaseLifecycleService';
import {
  createChartRuntimeController,
  getVisibleHydratableChartTabIds,
} from '@/features/workspace/chartRuntimeController';
import type {
  ChartStoreState,
  ChartTabState,
  DownloadProgressState,
  LayoutMode,
  ProgressState,
  Sheet,
  Timeframe,
  ToastMessage,
  ToastType,
} from '@/store/chartStoreTypes';
import type { CustomFormulaIndicatorInput } from '@/modules/formulaEngine/customFormulaEngine';

export type {
  ChartStoreState,
  ChartTabState,
  DownloadProgressState,
  LayoutMode,
  ProgressState,
  Sheet,
  Timeframe,
  ToastMessage,
  ToastType,
  NotificationSource,
  ToastAction,
  ToastOptions,
} from '@/store/chartStoreTypes';
import {
  addNotification,
  clearNotificationHistory as clearNotificationHistoryState,
  createNotification,
  dismissToast,
  markAllNotificationsRead,
} from '@/features/app/notificationCenter';

let autosaveTimer: ReturnType<typeof setTimeout> | null = null;
let workspaceAutosaveQueue: WorkspaceAutosaveQueue | null = null;
/** H-21: saves the drawings of the symbols, beside the workspace. */
let symbolDrawingsQueue: WorkspaceAutosaveQueue | null = null;
let suppressDatabaseChangedEvent = false;
let chartSnapshotHydrationController: ChartSnapshotHydrationController | null = null;

function getApi() {
  return getDesktopApi();
}

export function getActiveChartTab(chartTabs: ChartTabState[], activeChartTabId: string): ChartTabState | null {
  return chartTabs.find((tab) => tab.id === activeChartTabId) ?? chartTabs[0] ?? null;
}

function resetChartInteractionUi(keepDrawingProperties = false) {
  getUiStoreState().resetDrawingInteraction(keepDrawingProperties);
}

function closeImportDialogUi() {
  getUiStoreState().closeImportDialog();
}

function clearWorkspaceAutosaveTimer() {
  if (autosaveTimer) {
    clearTimeout(autosaveTimer);
    autosaveTimer = null;
  }
}

function persistSheets(_sheets: Sheet[]) {
  void _sheets;
  if (false) {



    // Storage full or unavailable — sheets are lost on reload
  }
}

/**
 * The grid that was chosen before UX-26, a UI preference. It is read only for a layout saved
 * without tabs: it says which of its charts were on screen together. The screen no longer uses it.
 */
function getTilePreset(): ChartTilePreset {
  return getUiPreferences().tilePreset;
}

/**
 * UX-27: the two app-wide switches of before, "Link symbol across grid" and "Sync crosshairs
 * across charts". Each tab has its own links now. These are read only for a tab that was saved
 * without links: it takes them once, with the time frame link off.
 */
function getLinksBefore(): ChartGroupLinks {
  const { symbolLink, crosshairSync } = getUiPreferences();
  return { ...(symbolLink ? { symbol: true as const } : {}), ...(crosshairSync ? { crosshair: true as const } : {}) };
}

/**
 * The text of a save of the whole workspace: the autosave and Save. The tabs are saved with it.
 * It has no top-level tilePreset; each tab has its own grid.
 */
function stringifyWorkspaceForSave(
  state: Pick<ChartStoreState, 'chartTabs' | 'chartGroups' | 'activeChartTabId'>,
): string {
  return stringifyWorkspaceState({
    chartTabs: state.chartTabs,
    activeChartTabId: state.activeChartTabId,
    chartGroups: state.chartGroups,
  });
}

// Prices come faster than the workspace is saved. They are no change of it, and would put the save off for ever.
let applyingLiveBars = false;

function scheduleWorkspaceAutosave() {
  if (applyingLiveBars) return;
  if (chartSnapshotHydrationController?.isRestoringWorkspace()) {
    return;
  }

  const api = getApi();
  const state = useChartStore.getState();
  if (!api || !state.snapshot?.activeDatabasePath) {
    return;
  }

  clearWorkspaceAutosaveTimer();
  autosaveTimer = setTimeout(() => {
    autosaveTimer = null;
    const serialized = workspaceTextToAutosave();
    if (serialized === null) return;
    workspaceAutosaveQueue?.autosave(serialized);
    const drawings = symbolDrawingsTextToSave();
    if (drawings !== null) symbolDrawingsQueue?.autosave(drawings);
  }, 260);
}

/** The drawings of the symbols, with those that came on the charts another way than by drawing. Null when they are not in use. */
function symbolDrawingsTextToSave(): string | null {
  const { snapshot, chartTabs } = useChartStore.getState();
  if (symbolDrawingsPath() === null || symbolDrawingsPath() !== snapshot?.activeDatabasePath) return null;
  keepDrawingsOfCharts(chartTabs);
  return symbolDrawingsText();
}

/** The text of the workspace as it is now, or null when it may not be saved: no database, or a layout is being read. */
function workspaceTextToAutosave(): string | null {
  const state = useChartStore.getState();
  if (!getApi() || !state.snapshot?.activeDatabasePath || chartSnapshotHydrationController?.isRestoringWorkspace()) {
    return null;
  }
  return stringifyWorkspaceForSave(state);
}

/** The app waits no longer than this for the last save before it closes. */
const LAST_SAVE_WAIT_MS = 2_000;

/**
 * Saves a change that still waits for the autosave, now. The app calls it when it loses the focus
 * and before it closes: the autosave comes a quarter of a second after the last change, and a
 * window that closed sooner lost it. Before closing it also waits for a save that still runs, or
 * that failed and waits to be tried again. It never fails; a save that does is reported by the queue.
 */
export async function saveWaitingWorkspaceChange(isClosing = false): Promise<void> {
  if (!workspaceAutosaveQueue || (autosaveTimer === null && !isClosing)) return;
  clearWorkspaceAutosaveTimer();
  const serialized = workspaceTextToAutosave();
  if (serialized === null) return;
  const drawings = symbolDrawingsTextToSave();
  await Promise.race([
    Promise.all([
      workspaceAutosaveQueue.saveNow(serialized).catch(() => undefined),
      drawings === null ? undefined : symbolDrawingsQueue?.saveNow(drawings).catch(() => undefined),
    ]),
    new Promise<void>((resolve) => { setTimeout(resolve, LAST_SAVE_WAIT_MS); }),
  ]);
}

function toChartMutationErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) {
    return error.message;
  }

  return fallback;
}

function getDatabaseDisplayName(databasePath: string): string {
  const normalizedPath = databasePath.replace(/\\/g, '/');
  return normalizedPath.split('/').filter(Boolean).pop() ?? databasePath;
}

function getChartEventLabel(eventType: ChartMarkerEventType): string {
  if (eventType === 'SPLIT') {
    return 'Split';
  }
  if (eventType === 'BONUS') {
    return 'Bonus';
  }
  if (eventType === 'DIVIDEND') {
    return 'Dividend';
  }
  if (eventType === 'RIGHTS') {
    return 'Rights issue';
  }
  if (eventType === 'NAME_CHANGE') {
    return 'Name change';
  }
  return 'Symbol change';
}

/**
 * IEOD-01 I6: has the charts read their daily history again after daily prices
 * changed without a database event. Set when the store is built.
 */
let reloadDailyChartData: () => void = () => {};
let syncCompareIntradayBars: (tabId: string) => Promise<void> = async () => {};

/** UX-26: one message for the charts of a tab that go back to Daily together. */
const fallbackNotice = createFallbackNotice();

export const useChartStore = create<ChartStoreState>((rawSet, get, store) => {
  // UX-26: every change of the store goes through the one rule that keeps charts and tabs
  // together, whoever makes it. A change that leaves the list of charts alone passes untouched.
  const set: typeof rawSet = (partial, replace) => rawSet(
    (state) => withRepairedChartGroups(state, typeof partial === 'function' ? partial(state) : partial) as ChartStoreState,
    replace as false | undefined,
  );
  store.setState = set;
  const instrumentDataCache = createInstrumentDataCache();
  // AUD-E-02: every workspace write names the database whose layout was last
  // restored, so a late autosave cannot overwrite another database's layout.
  let workspaceDatabasePath: string | null = null;
  // UX-25: before the first save after a restore, the writer copies a stored layout that has no
  // chart groups. A copy that fails stops the save; the queue reports it and tries again.
  const layoutWriter = createWorkspaceLayoutWriter();
  const autosaveErrors = new Map<string, string>();
  const reportAutosave = (what: string) => ({
    onFailure: (error: unknown) => {
      // A refused write during a database switch is expected; the next restore resets the queue.
      if (error instanceof WorkspaceSaveContextChangedError || String(error).includes('WORKSPACE_DATABASE_CHANGED')) {
        return;
      }
      const message = toChartMutationErrorMessage(error, `${what} save failed.`);
      autosaveErrors.set(what, message);
      set({ workspaceAutosaveError: message });
      get().addToast(`${what} autosave failed; retrying automatically. ${message}`, 'error', what);
    },
    onRecovered: () => {
      autosaveErrors.delete(what);
      set({ workspaceAutosaveError: [...autosaveErrors.values()][0] ?? null });
    },
  });
  const saveQueue = createWorkspaceAutosaveQueue({
    write: (signature) => {
      if (!workspaceDatabasePath) {
        return Promise.reject(new WorkspaceSaveContextChangedError());
      }
      return layoutWriter.write(signature, workspaceDatabasePath);
    },
    ...reportAutosave('Workspace'),
  });
  workspaceAutosaveQueue = saveQueue;
  symbolDrawingsQueue = createWorkspaceAutosaveQueue({
    write: (text) => {
      const path = symbolDrawingsPath();
      return path ? writeSymbolDrawingsSetting(text, path) : Promise.reject(new WorkspaceSaveContextChangedError());
    },
    ...reportAutosave('Drawings'),
  });
  connectSymbolDrawings({ isShared: () => getUiStoreState().sharedDrawings, openCharts: () => get().chartTabs });
  const chartSnapshotHydration = createChartSnapshotHydrationController({
    getApi,
    getState: get,
    setState: set,
    instrumentDataCache,
    reportLoadError: (message) => get().addToast(message, 'error', 'Chart Load Failure'),
    clearWorkspaceAutosaveTimer,
    closeImportDialogUi,
    resetChartInteractionUi,
    resolveSelectedWatchlistId,
    setAutosaveSignature: (signature) => {
      workspaceDatabasePath = get().snapshot?.activeDatabasePath ?? null;
      layoutWriter.workspaceRestored();
      saveQueue.markRestored(signature);
    },
    getTilePreset,
    whenTilePresetReady: whenUiPreferencesHydrated,
    getLinksBefore,
    openDrawingsOfSymbols: (saved, { chartTabs, activeChartTabId }) => {
      const path = get().snapshot?.activeDatabasePath;
      if (!path) return chartTabs;
      try {
        if (!saved) throw new Error('The drawings of the symbols could not be read.');
        const tabs = openSymbolDrawings(path, saved.text, readSavedDrawing, chartTabs, activeChartTabId);
        symbolDrawingsQueue?.markRestored(saved.text ?? emptySymbolDrawingsText());
        return tabs;
      } catch {
        // The saved text stays as it is: nothing is written over it.
        closeSymbolDrawings();
        get().addToast(
          'The drawings kept for each symbol could not be read. Each chart has its own drawings only, until the database is opened again.',
          'warning',
          'Drawings',
        );
        return chartTabs;
      }
    },
  });
  chartSnapshotHydrationController = chartSnapshotHydration;

  const chartTabSession = createChartTabSessionController({
    getState: get,
    setState: set,
    resetChartInteractionUi,
    hydrateChartTabData: chartSnapshotHydration.hydrateChartTabData,
    onAdjustedModeLoaded: (adjusted) => get().addToast(
      adjusted ? `Capital adjustments loaded (${adjustmentKinds(get())}).` : 'Raw unadjusted prices loaded.',
      'info',
      'Adjusted Mode',
    ),
    // UX-21: the message carries Undo, which brings back just these tabs.
    onChartTabsClosed: (entry) => get().addToast(entry.message, 'info', undefined, {
      action: { label: 'Undo', commandId: 'menu:reopenClosedTab', payload: entry.id },
    }),
    getTilePreset,
    getLinksBefore,
  });

  const chartInstrumentCompare = createChartInstrumentCompareController({
    getApi,
    getState: get,
    setState: set,
    instrumentDataCache,
    addToast: (message, type, title) => {
      get().addToast(message, type, title);
    },
    historyPreviewPageSize: CHART_HISTORY_PREVIEW_PAGE_SIZE,
  });

  const chartIntraday = createChartIntradayController({
    getApi,
    getState: get,
    setState: set,
    whenViewReady: whenIntradayViewSettingsRead,
    getView: (exchange) => createIntradayChartView(
      intradaySettingsForExchange(exchange),
      chartClockInUse(),
      pcUtcOffsetMinutesNow(),
    ),
    // UX-26: a chart never stays on a time frame its symbol has no data for. This happens when
    // the symbol of an intraday chart changes, and with a tab copied or saved on such a time
    // frame. While a feed runs the chart waits instead, because the data is on its way.
    onNoDataForTimeframe: (tabId) => {
      const tab = get().chartTabs.find((candidate) => candidate.id === tabId);
      if (!tab?.instrument || !isIntradayChartTimeframe(tab.timeframe) || useRunningFeedStore.getState().feed) return;
      const stored = tab.intraday?.finestTimeFrame;
      const group = findChartGroup(get().chartGroups, tabId);
      const message = fallbackNotice(
        group && group.chartIds.length > 1 ? group.id : null,
        dailyFallbackMessage(tab.instrument.symbol, tab.timeframe, finestStoredTimeFrameOf(stored)),
      );
      set((state) => ({ ...updateActiveTab(state, (current) => applyTimeframeToTab(current, 'D'), tabId) }));
      if (message) get().addToast(message, 'info', 'Time frame');
    },
    getShownTabIds: () => new Set(chartsOnScreen(get()).map((tab) => tab.id)),
    usesFuturesVolume: () => getUiPreferences().indexFuturesVolume,
    whileLive: (apply) => {
      applyingLiveBars = true;
      try {
        apply();
      } finally {
        applyingLiveBars = false;
      }
    },
  });

  const chartSearch = createChartSearchController({
    getState: get,
    setState: set,
    addToast: (message, type, title) => {
      get().addToast(message, type, title);
    },
  });

  const watchlists = createWatchlistStoreController({
    getState: get,
    setState: set,
    addToast: (message, type, title) => {
      get().addToast(message, type, title);
    },
  });

  const runtime = createChartRuntimeController({
    getApi,
    getShellApi: getDesktopShellApi,
    getState: get,
    subscribe: store.subscribe,
    setState: set,
    applySnapshot: chartSnapshotHydration.applySnapshot,
    clearInstrumentDataCache: () => {
      instrumentDataCache.clear();
      markDailyClosesChanged();
    },
    shouldSuppressDatabaseChangedEvent: () => suppressDatabaseChangedEvent,
    getActiveSelectedDrawingId: () =>
      getActiveChartTab(get().chartTabs, get().activeChartTabId)?.selectedDrawingId ?? null,
    hydrateChartTabData: chartSnapshotHydration.hydrateChartTabData,
  });

  reloadDailyChartData = runtime.reloadChartData;
  syncCompareIntradayBars = chartIntraday.syncCompareIntradayBars;

  const db = bindDatabaseLifecycle({
    getApi,
    setSuppressEvent: (v) => { suppressDatabaseChangedEvent = v; },
    applySnapshot: chartSnapshotHydration.applySnapshot,
  });

  const runDatabaseAction = async (
    operation: () => Promise<void>,
    options: {
      busyMessage: string;
      duplicateMessage: string;
      failureMessage: string;
      successMessage?: (databasePath: string) => string;
    },
  ): Promise<void> => {
    const state = get();
    if (state.isDatabaseTransitioning) {
      state.addToast(options.duplicateMessage, 'info', 'Database');
      return;
    }

    const previousDatabasePath = state.snapshot?.activeDatabasePath ?? null;
    set({
      isDatabaseTransitioning: true,
      databaseTransitionMessage: options.busyMessage,
    });

    try {
      await operation();
      const nextDatabasePath = get().snapshot?.activeDatabasePath ?? null;
      if (options.successMessage && nextDatabasePath && nextDatabasePath !== previousDatabasePath) {
        get().addToast(options.successMessage(nextDatabasePath), 'success', 'Database');
      }
    } catch (error) {
      set({
        isDatabaseTransitioning: false,
        databaseTransitionMessage: null,
      });
      get().addToast(toChartMutationErrorMessage(error, options.failureMessage), 'error', 'Database');
    }
  };

  /** Every change the user makes to drawings goes through here, so that Undo can take it back. */
  const changeDrawings = (
    change: (tab: ChartTabState) => ChartTabState,
    tabId?: string | null,
    step?: DrawingStepOptions,
  ) => {
    const before = get();
    set((state) => ({
      ...updateActiveTab(state, (tab) => {
        // Both sides know on which prices they were set, so that Undo is right after a change of the prices too.
        const known = withDrawingsOnPrices(tab);
        return recordDrawingStep(known, withDrawingsOnPrices(change(known)), step);
      }, tabId),
    }));
    announceDrawings(before, tabId, false);
  };

  const announceDrawings = (before: ChartStoreState, tabId: string | null | undefined, byHistory: boolean) => {
    const id = tabId === undefined ? before.activeChartTabId : tabId;
    const { chartTabs } = get();
    const old = before.chartTabs.find((tab) => tab.id === id);
    const now = chartTabs.find((tab) => tab.id === id);
    if (!old || !now || old.drawings === now.drawings) return;
    const followed = followDrawingChange(old, now, chartTabs);
    if (followed !== chartTabs) {
      set({ chartTabs: [...followed] });
      closePropertiesOfGoneDrawing();
    }
    notifyDrawingsChanged({ before: old, after: now, chartTabs: get().chartTabs, byHistory });
  };

  /** Every change of the list of indicators goes through here, so that Undo can take it back. */
  const changeIndicators = (
    change: (tab: ChartTabState) => ChartTabState,
    tabId?: string | null,
    movedId?: string,
  ) =>
    set((state) => ({
      ...updateActiveTab(state, (tab) => recordIndicatorStep(tab, change(tab), movedId), tabId ?? undefined),
    }));

  const announceSteppedIndicators = (before: ChartStoreState) => {
    const old = getActiveChartTab(before.chartTabs, before.activeChartTabId);
    const now = getActiveChartTab(get().chartTabs, get().activeChartTabId);
    if (!old || !now || old.indicators === now.indicators) return;
    const same = new Set(old.indicators.filter((indicator) => now.indicators.includes(indicator)).map(({ id }) => id));
    const indicatorIds = new Set([...old.indicators, ...now.indicators].map(({ id }) => id).filter((id) => !same.has(id)));
    if (indicatorIds.size > 0) notifyIndicatorsStepped({ tabId: now.id, indicatorIds });
  };

  /** The drawing of the open Drawing Properties, and the chart it is on. */
  const drawingOfOpenProperties = () => {
    const { drawingPropertiesDrawingId, drawingPropertiesTabId } = getUiStoreState();
    if (!drawingPropertiesDrawingId) return null;
    const tab = getActiveChartTab(get().chartTabs, drawingPropertiesTabId ?? get().activeChartTabId);
    return { drawing: tab?.drawings.find((drawing) => drawing.id === drawingPropertiesDrawingId) };
  };

  const closePropertiesOfGoneDrawing = () => {
    const open = drawingOfOpenProperties();
    if (open && !open.drawing) getUiStoreState().closeDrawingProperties();
  };

  const stepHistory = (step: (tab: ChartTabState) => ChartTabState) => {
    if (isDrawingInProgress()) return;
    const shown = drawingOfOpenProperties()?.drawing;
    const before = get();
    set((state) => ({ ...updateActiveTab(state, step) }));
    announceDrawings(before, undefined, true);
    announceSteppedIndicators(before);
    // The open Drawing Properties hold the values from before the step; saving them would undo it again.
    const open = drawingOfOpenProperties();
    if (open && open.drawing !== shown) getUiStoreState().closeDrawingProperties();
  };

  const firstWorkspace = createChartWorkspace();
  return ({
  snapshot: null,
  ...firstWorkspace,
  chartGroups: repairChartGroups({ ...firstWorkspace, chartGroups: [] }).chartGroups,
  workspaceLayoutMode: 'single',
  maximizedChartTabId: null,
  isLoadingBars: false,
  adjustedMode: true,
  chartEventVisibility: { ...DEFAULT_CHART_EVENT_VISIBILITY },
  includeDividendAdjustments: false,
  includeRightsAdjustments: true,
  searchQuery: '',
  searchResults: [],
  symbolBrowserQuery: '',
  symbolExchangeFilter: 'all',
  symbolSeriesFilter: 'all',
  symbolBrowserItems: [],
  symbolBrowserLoadedDatabasePath: null,
  isSymbolBrowserLoading: false,
  selectedWatchlistId: null,
  isDatabaseTransitioning: false,
  databaseTransitionMessage: null,
  importProgress: {
    running: false,
    progress: 0,
    message: '',
    result: null,
    error: null,
  },
  downloadProgress: {
    running: false,
    progress: 0,
    message: '',
    error: null,
  },
  workspaceAutosaveError: null,
  toasts: [],
  notificationHistory: [],
  notificationUnreadCount: 0,
  // Auto-dismiss timing lives in ToastContainer (hover pauses it; errors persist until dismissed).
  addToast: (message, type = 'info', title, options) => {
    const toast = createNotification(crypto.randomUUID(), message, type, title, options);
    set((state) => addNotification(state, toast));
  },
  removeToast: (id) => set((state) => dismissToast(state, id)),
  markNotificationsRead: () => set((state) => markAllNotificationsRead(state)),
  clearNotificationHistory: () => set((state) => clearNotificationHistoryState(state)),
  setLayoutMode: chartTabSession.setLayoutMode,
  saveCurrentAsSheet: chartTabSession.saveCurrentAsSheet,
  loadSheet: chartTabSession.loadSheet,
  deleteSheet: chartTabSession.deleteSheet,
  renameSheet: chartTabSession.renameSheet,
  saveCurrentActiveDatabase: async () => {
    const api = getApi();
    const state = get();
    if (!api || !state.snapshot?.activeDatabasePath) {
      state.addToast('Open a database before saving.', 'warning', 'Save');
      return;
    }

    clearWorkspaceAutosaveTimer();
    try {
      const serialized = stringifyWorkspaceForSave(state);
      await saveQueue.saveNow(serialized);
      state.addToast('Current active database saved.', 'success', 'Save');
    } catch (error) {
      // Failed writes are reported once by the queue, which keeps retrying.
      if (error instanceof WorkspaceSaveContextChangedError) {
        state.addToast('Save canceled because the active workspace changed.', 'warning', 'Save');
      }
    }
  },
  setAdjustedMode: chartTabSession.setAdjustedMode,
  toggleChartEventVisibility: (eventType) => {
    const currentVisibility = get().chartEventVisibility[eventType] !== false;
    const nextVisibility = !currentVisibility;
    set((state) => ({
      chartEventVisibility: {
        ...state.chartEventVisibility,
        [eventType]: nextVisibility,
      },
    }));
    get().addToast(
      `${getChartEventLabel(eventType)} markers ${nextVisibility ? 'shown' : 'hidden'} on charts.`,
      'info',
      'Chart Events',
    );
  },
  setIncludeDividendAdjustments: chartTabSession.setIncludeDividendAdjustments,
  setIncludeRightsAdjustments: chartTabSession.setIncludeRightsAdjustments,
  toggleAdjustedMode: () => {
    get().setAdjustedMode(!get().adjustedMode);
  },
  init: runtime.init,
  refreshSnapshot: runtime.refreshSnapshot,
  createDatabaseInteractive: async () => {
    const before = get().snapshot?.activeDatabasePath ?? null;
    await runDatabaseAction(() => db.createDatabaseInteractive(), {
      busyMessage: 'Creating database...',
      duplicateMessage: 'A database operation is already running.',
      failureMessage: 'Database creation failed.',
      successMessage: (databasePath) => `Database ready: ${getDatabaseDisplayName(databasePath)}`,
    });
    // A new database is local. Here the user can choose a broker for it.
    const after = get().snapshot?.activeDatabasePath ?? null;
    if (after && after !== before) getUiStoreState().openDatabaseSettingsDialog();
  },
  openDatabaseInteractive: () =>
    runDatabaseAction(() => db.openDatabaseInteractive(), {
      busyMessage: 'Opening database...',
      duplicateMessage: 'A database open is already running.',
      failureMessage: 'Database open failed.',
      successMessage: (databasePath) => `Database opened: ${getDatabaseDisplayName(databasePath)}`,
    }),
  activateDatabasePath: (filePath) =>
    runDatabaseAction(() => db.activateDatabasePath(filePath), {
      busyMessage: 'Opening database...',
      duplicateMessage: 'A database open is already running.',
      failureMessage: 'Database open failed.',
      successMessage: (databasePath) => `Database opened: ${getDatabaseDisplayName(databasePath)}`,
    }),
  closeDatabase: () =>
    runDatabaseAction(() => db.closeDatabase(), {
      busyMessage: 'Closing database...',
      duplicateMessage: 'A database operation is already running.',
      failureMessage: 'Database close failed.',
    }),
  createChartTab: chartTabSession.createChartTab,
  duplicateChartTab: chartTabSession.duplicateChartTab,
  duplicateChartGroup: chartTabSession.duplicateChartGroup,
  addChartToGroup: chartTabSession.addChartToGroup,
  moveChartTab: chartTabSession.moveChartTab,
  moveChartInGroup: chartTabSession.moveChartInGroup,
  moveChartToNewGroup: chartTabSession.moveChartToNewGroup,
  moveChartToGroup: chartTabSession.moveChartToGroup,
  setChartGroupGrid: chartTabSession.setChartGroupGrid,
  renameChartGroup: chartTabSession.renameChartGroup,
  setChartGroupLinks: chartTabSession.setChartGroupLinks,
  openChartGroup: chartTabSession.openChartGroup,
  activateChartTab: chartTabSession.activateChartTab,
  toggleChartMaximize: chartTabSession.toggleChartMaximize,
  closeChartTab: chartTabSession.closeChartTab,
  closeChart: chartTabSession.closeChart,
  closeOtherChartTabs: chartTabSession.closeOtherChartTabs,
  closeChartTabsToRight: chartTabSession.closeChartTabsToRight,
  resetChartTab: chartTabSession.resetChartTab,
  reopenClosedChartTab: chartTabSession.reopenClosedChartTab,
  loadInstrument: chartInstrumentCompare.loadInstrument,
  reloadInstrumentTabs: async (key) => {
    instrumentDataCache.clear();
    markDailyClosesChanged();
    const matchKey = `${key.exchange}:${key.symbol}`.toUpperCase();
    get().reloadIntradayCharts(new Set([matchKey]));

    const state = get();
    const matchesTarget = (instrument: InstrumentKey | null | undefined) =>
      instrument !== null &&
      instrument !== undefined &&
      instrument.symbol === key.symbol &&
      instrument.exchange === key.exchange;

    const matchingTabIds = new Set(
      state.chartTabs
        .filter((tab) => matchesTarget(tab.instrument) || matchesTarget(tab.requestedInstrument))
        .map((tab) => tab.id),
    );
    if (matchingTabIds.size === 0) {
      return;
    }

    const visibleTabIds = new Set(getVisibleHydratableChartTabIds(state));
    const hydrateNow = Array.from(matchingTabIds).filter(
      (id) => visibleTabIds.has(id) || id === state.activeChartTabId,
    );

    set((current) => ({
      chartTabs: current.chartTabs.map((tab) =>
        matchingTabIds.has(tab.id)
          ? {
              ...tab,
              loadedAdjusted: null,
              loadedDividendAdjusted: null,
              loadedRightsAdjusted: null,
            }
          : tab,
      ),
    }));

    await Promise.all(
      hydrateNow.map((tabId) => chartSnapshotHydration.hydrateChartTabData(tabId)),
    );
  },
  navigateSymbol: chartInstrumentCompare.navigateSymbol,
  setTimeframe: (timeframe, keep) =>
    set((state) => {
      // UX-27: with the time frame link of the tab on, every chart of the tab follows, and no
      // chart of another tab.
      const targets = linkedChartIds(state.chartGroups, state.activeChartTabId, 'timeframe');
      if (targets.length <= 1) return { ...updateActiveTab(state, (tab) => applyTimeframeToTab(tab, timeframe)) };
      let changed = false;
      const chartTabs = state.chartTabs.map((tab) => {
        if (!targets.includes(tab.id) || keep?.has(tab.id)) return tab;
        const next = applyTimeframeToTab(tab, timeframe);
        if (next !== tab) changed = true;
        return next;
      });
      return changed ? { chartTabs } : {};
    }),
  requestTimeframe: createTimeframeGate({
    getApi,
    getState: get,
    getLinkedCharts: () => {
      const { activeChartTabId, chartGroups, chartTabs } = get();
      const linked = linkedChartIds(chartGroups, activeChartTabId, 'timeframe');
      return chartTabs.filter((tab) => tab.id !== activeChartTabId && linked.includes(tab.id));
    },
    setTimeframe: (timeframe, keep) => get().setTimeframe(timeframe, keep),
  }),
  ensureIntradayBars: chartIntraday.ensureIntradayBars,
  ensureIntradayDailyCloses: chartIntraday.ensureIntradayDailyCloses,
  loadOlderIntradayBars: chartIntraday.loadOlderIntradayBars,
  reloadIntradayCharts: chartIntraday.reloadIntradayCharts,
  refreshIntradayCharts: chartIntraday.refreshIntradayCharts,
  refreshMarkedIntradayChart: chartIntraday.refreshMarkedIntradayChart,
  followLiveCharts: chartIntraday.followLiveCharts,
  endLiveCharts: chartIntraday.endLiveCharts,
  setChartType: (chartType) => {
    try {
      set((state) => ({
        ...updateActiveTab(state, (tab) => setTabChartType(tab, chartType)),
      }));
    } catch (error) {
      get().addToast(
        toChartMutationErrorMessage(
          error,
          chartType === 'renko'
            ? RENKO_BRICK_LIMIT_MESSAGE
            : 'Unable to apply the selected chart type.',
        ),
        'warning',
        'Chart Type',
      );
    }
  },
  setRenkoBrickSize: (size) => {
    try {
      set((state) => ({
        ...updateActiveTab(state, (tab) => setTabRenkoBrickSize(tab, size)),
      }));
    } catch (error) {
      get().addToast(
        toChartMutationErrorMessage(error, RENKO_BRICK_LIMIT_MESSAGE),
        'warning',
        'Renko',
      );
    }
  },
  setRenkoSettings: (settings) => {
    try {
      set((state) => ({
        ...updateActiveTab(state, (tab) => setTabRenkoSettings(tab, settings)),
      }));
    } catch (error) {
      get().addToast(
        toChartMutationErrorMessage(error, RENKO_BRICK_LIMIT_MESSAGE),
        'warning',
        'Renko',
      );
    }
  },
  setChartVisualSettings: (settings) =>
    set((state) => ({
      ...updateActiveTab(state, (tab) => setTabVisualSettings(tab, settings)),
    })),
  applyChartSettingsDialog: (chartType, renkoSettings) => {
    try {
      set((state) => ({
        ...updateActiveTab(state, (tab) => {
          if (chartType !== 'renko') {
            return setTabChartType(tab, chartType);
          }

          return setTabChartType(
            setTabRenkoSettings(tab, renkoSettings),
            chartType,
            { fallbackToDefaultRenko: false },
          );
        }),
      }));
      return null;
    } catch (error) {
      return toChartMutationErrorMessage(
        error,
        chartType === 'renko'
          ? RENKO_BRICK_LIMIT_MESSAGE
          : 'Unable to apply the selected chart type.',
      );
    }
  },
  syncViewport: (viewport, tabId) =>
    set((state) => ({
      ...updateActiveTab(state, (tab) => syncTabViewport(tab, viewport), tabId),
    })),
  scrollToViewportStart: (startIndex, tabId) =>
    set((state) => ({
      ...updateActiveTab(state, (tab) => scrollTabViewportToStart(tab, startIndex), tabId),
    })),
  nudgeViewport: (deltaBars) =>
    set((state) => ({
      ...updateActiveTab(state, (tab) => nudgeTabViewport(tab, deltaBars)),
    })),
  zoomViewportByFactor: (factor, pivotIndex) =>
    set((state) => ({
      ...updateActiveTab(state, (tab) => zoomTabViewportByFactor(tab, factor, pivotIndex)),
    })),
  resetViewport: () =>
    set((state) => ({
      ...updateActiveTab(state, (tab) => resetTabViewport(tab)),
    })),
  setIndicatorPaneHeight: (height, paneId, tabId) =>
    set((state) => ({
      ...updateActiveTab(state, (tab) => setTabIndicatorPaneHeight(tab, height, paneId), tabId),
    })),
  setIndicatorPaneHeights: (heights, tabId) =>
    set((state) => ({
      ...updateActiveTab(state, (tab) => setTabIndicatorPaneHeights(tab, heights), tabId),
    })),
  resetIndicatorPaneHeights: () =>
    set((state) => ({
      ...updateActiveTab(state, (tab) => resetTabIndicatorPaneHeights(tab)),
    })),
  setIndicatorPaneCollapsed: (paneId, collapsed) =>
    set((state) => ({
      ...updateActiveTab(state, (tab) =>
        setTabIndicatorPaneCollapsed(tab, paneId, collapsed),
      ),
    })),
  setPaneScaleOverride: (paneId, range, tabId) =>
    set((state) => ({
      ...updateActiveTab(state, (tab) => setTabPaneScaleOverride(tab, paneId, range), tabId),
    })),
  fitAllPanes: () =>
    set((state) => ({
      ...updateActiveTab(state, (tab) => fitAllTabPanes(tab)),
    })),
  setLogScale: (enabled) => {
    const old = getActiveChartTab(get().chartTabs, get().activeChartTabId);
    set((state) => ({
      ...updateActiveTab(state, (tab) => setTabLogScale(tab, enabled)),
    }));
    const { chartTabs } = get();
    const now = chartTabs.find((tab) => tab.id === old?.id);
    if (old && now && old.logScale !== now.logScale) notifyDrawingsChanged({ before: old, after: now, chartTabs, byHistory: false });
  },
  setShowVolume: (show) =>
    set((state) => ({
      ...updateActiveTab(state, (tab) => setTabShowVolume(tab, show)),
    })),
  setInvertPriceScale: (enabled) =>
    set((state) => ({
      ...updateActiveTab(state, (tab) => setTabInvertPriceScale(tab, enabled)),
    })),
  setShowValueLabels: (show) =>
    set((state) => ({
      ...updateActiveTab(state, (tab) => setTabShowValueLabels(tab, show)),
    })),
  setValueLabelSettings: (settings) =>
    set((state) => ({
      ...updateActiveTab(state, (tab) => setTabValueLabelSettings(tab, settings)),
    })),
  setShowLeftAxis: (show) =>
    set((state) => ({
      ...updateActiveTab(state, (tab) => setTabShowLeftAxis(tab, show)),
    })),
  setFutureMarginMode: (mode) =>
    set((state) => ({
      ...updateActiveTab(state, (tab) => setTabFutureMarginMode(tab, mode)),
    })),
  addCompareOverlay: chartInstrumentCompare.addCompareOverlay,
  removeCompareOverlay: chartInstrumentCompare.removeCompareOverlay,
  setSearchQuery: chartSearch.setSearchQuery,
  runSearch: chartSearch.runSearch,
  clearSearch: chartSearch.clearSearch,
  setSymbolBrowserQuery: chartSearch.setSymbolBrowserQuery,
  setSymbolExchangeFilter: chartSearch.setSymbolExchangeFilter,
  setSymbolSeriesFilter: chartSearch.setSymbolSeriesFilter,
  refreshSymbolBrowser: chartSearch.refreshSymbolBrowser,
  peekCachedCloses: (exchange, symbol, maxCount) => {
    const limitCount = Math.max(0, Math.floor(maxCount));
    if (!symbol.trim() || limitCount === 0) return [];
    const { chartTabs, adjustedMode, includeDividendAdjustments, includeRightsAdjustments } = get();
    const mode = { adjusted: adjustedMode, includeDividendAdjustments, includeRightsAdjustments };
    // Smooth UI C1: already-loaded daily bars only (open tabs, then the instrument cache), and only in the
    // current price mode: an old mode's closes would show a split as a price move. Never fetches.
    const tab = findTabWithDailyBars(chartTabs, exchange, symbol, mode);
    if (tab) return tab.rawBars.slice(-limitCount).map((bar) => bar.close);
    return instrumentDataCache.peekLatestCloses?.(exchange, symbol, limitCount, mode) ?? [];
  },
  peekCachedLastCloseDate: (exchange, symbol) => {
    if (!symbol.trim()) return null;
    const { chartTabs, adjustedMode, includeDividendAdjustments, includeRightsAdjustments } = get();
    const mode = { adjusted: adjustedMode, includeDividendAdjustments, includeRightsAdjustments };
    // UX-22: the same bars that peekCachedCloses reads, so the day belongs to the close shown.
    const tab = findTabWithDailyBars(chartTabs, exchange, symbol, mode);
    if (tab) return tab.rawBars[tab.rawBars.length - 1]?.date ?? null;
    return instrumentDataCache.peekLatestBarDate?.(exchange, symbol, mode) ?? null;
  },
  setHoverBar: (bar, tabId) => {
    const state = get();
    const tab = state.chartTabs.find(value => value.id === (tabId ?? state.activeChartTabId));
    if (tab) setChartHover(tab, bar);
  },
  setVisibleBarCount: (count) =>
    set((state) => ({
      ...updateActiveTab(state, (tab) => setTabVisibleBarCount(tab, count)),
    })),
  setImportProgress: (patch) => set((state) => ({ importProgress: { ...state.importProgress, ...patch } })),
  setDownloadProgress: (patch) => set((state) => ({ downloadProgress: { ...state.downloadProgress, ...patch } })),
  loadWorkspaceFromLayout: chartTabSession.loadWorkspaceFromLayout,
  addIndicator: (kind) => changeIndicators((tab) => addTabIndicator(tab, kind)),
  addIndicatorCatalog: (catalogId) => changeIndicators((tab) => addTabIndicatorCatalog(tab, catalogId)),
  addCustomFormulaIndicator: (draft: CustomFormulaIndicatorInput) =>
    changeIndicators((tab) => addTabCustomFormulaIndicator(tab, draft)),
  updateIndicator: (indicator, tabId) => changeIndicators((tab) => updateTabIndicator(tab, indicator), tabId),
  removeIndicator: (indicatorId, tabId) => changeIndicators((tab) => removeTabIndicator(tab, indicatorId), tabId),
  clearIndicators: () => changeIndicators(clearTabIndicators),
  moveIndicatorPane: (indicatorId, direction) =>
    changeIndicators((tab) => moveTabIndicatorPane(tab, indicatorId, direction), undefined, indicatorId),
  selectDrawing: (drawingId, tabId) =>
    set((state) => ({
      ...updateActiveTab(state, (tab) => selectTabDrawing(tab, drawingId), tabId),
    })),
  addDrawing: (drawing, tabId, step) => changeDrawings((tab) => addTabDrawing(tab, drawing), tabId, step),
  addDrawings: (drawings, tabId, step) =>
    changeDrawings((tab) => drawings.reduce(addTabDrawing, tab), tabId, step),
  updateDrawing: (drawing, tabId, step) => changeDrawings((tab) => updateTabDrawing(tab, drawing), tabId, step),
  toggleDrawingLock: (drawingId) => changeDrawings((tab) => toggleTabDrawingLock(tab, drawingId)),
  deleteSelectedDrawing: (step) => {
    changeDrawings(deleteSelectedTabDrawing, undefined, step);
    closePropertiesOfGoneDrawing();
  },
  clearDrawings: () => {
    const drawingCount = () => getActiveChartTab(get().chartTabs, get().activeChartTabId)?.drawings.length ?? 0;
    const before = drawingCount();
    changeDrawings(clearTabDrawings);
    closePropertiesOfGoneDrawing();
    const locked = drawingCount();
    const cleared = before - locked;
    if (cleared > 0) {
      get().addToast(
        `Cleared ${cleared} drawing${cleared === 1 ? '' : 's'}.${locked > 0 ? ` ${locked} locked ${locked === 1 ? 'one stays' : 'ones stay'}.` : ''} Press Ctrl+Z to bring ${cleared === 1 ? 'it' : 'them'} back.`,
        'info',
      );
    } else if (locked > 0) {
      get().addToast('Every drawing on this chart is locked, so none was cleared.', 'info');
    }
  },
  removeDrawing: (drawingId, tabId) => {
    changeDrawings((tab) => deleteTabDrawing(tab, drawingId), tabId);
    closePropertiesOfGoneDrawing();
  },
  showDrawings: (isShown, drawingId, tabId) =>
    changeDrawings(
      (tab) => setTabDrawingsVisible(tab, isShown, drawingId),
      tabId,
      drawingId === undefined ? { label: `${isShown ? 'show' : 'hide'} all drawings` } : undefined,
    ),
  lockDrawings: (isLocked, tabId) =>
    changeDrawings((tab) => setTabDrawingsLocked(tab, isLocked), tabId, { label: `${isLocked ? 'lock' : 'unlock'} all drawings` }),
  toggleSharedDrawings: () => {
    const isOn = !getUiStoreState().sharedDrawings;
    getUiStoreState().setSharedDrawings(isOn);
    // While a layout is being read, its drawings are put on the charts by the way the switch stands then.
    if (chartSnapshotHydration.isRestoringWorkspace()) return;
    const { chartTabs, activeChartTabId } = get();
    set({ chartTabs: isOn ? shareDrawingsOfCharts(chartTabs, activeChartTabId) : separateDrawingsOfCharts(chartTabs, activeChartTabId) });
    closePropertiesOfGoneDrawing();
    get().addToast(
      isOn
        ? 'All charts of a symbol show the same drawings now. A change on one of them is made on all.'
        : 'Each chart has its own drawings again. It keeps the ones it shows now.',
      'info',
      'Drawings',
    );
  },
  orderDrawing: (drawingId, place, tabId) => {
    const tab = getActiveChartTab(get().chartTabs, tabId ?? get().activeChartTabId);
    const drawing = tab?.drawings.find((item) => item.id === drawingId);
    if (!drawing) return;
    changeDrawings(
      (current) => orderTabDrawing(current, drawingId, place),
      tabId,
      { label: `${place === 'front' ? 'bring' : 'send'} ${getDrawingToolLabel(drawing.kind)} to the ${place}` },
    );
  },
  undoChartChange: () => stepHistory(undoChartStep),
  redoChartChange: () => stepHistory(redoChartStep),
  createWatchlist: watchlists.createWatchlist,
  renameWatchlist: watchlists.renameWatchlist,
  deleteWatchlist: watchlists.deleteWatchlist,
  importOfficialWatchlists: watchlists.importOfficialWatchlists,
  updateOfficialWatchlist: watchlists.updateOfficialWatchlist,
  updateAllOfficialWatchlists: watchlists.updateAllOfficialWatchlists,
  selectWatchlist: watchlists.selectWatchlist,
  addToWatchlist: watchlists.addToWatchlist,
  removeFromWatchlist: watchlists.removeFromWatchlist,
  });
});

useChartStore.subscribe((state, previousState) => {
  if (state.chartTabs !== previousState.chartTabs) retainChartHover(state.chartTabs);
  const nextDatabasePath = state.snapshot?.activeDatabasePath ?? '';
  const previousDatabasePath = previousState.snapshot?.activeDatabasePath ?? '';

  // UX-21: closed tabs belong to the database that was open.
  if (nextDatabasePath !== previousDatabasePath) clearClosedChartTabs();
  // H-21: so do the drawings of the symbols. They are read with the layout.
  if (nextDatabasePath !== previousDatabasePath) {
    closeSymbolDrawings();
    symbolDrawingsQueue?.markRestored('');
  }

  if (!nextDatabasePath) {
    workspaceAutosaveQueue?.markRestored('');
    clearWorkspaceAutosaveTimer();
    return;
  }

  if (nextDatabasePath !== previousDatabasePath) {
    workspaceAutosaveQueue?.markRestored('');
    clearWorkspaceAutosaveTimer();
  }

  // Optimization: Do not perform expensive serialization during workspace restoration
  if (chartSnapshotHydrationController?.isRestoringWorkspace()) {
    return;
  }

  // Skip if basic state hasn't changed (shallow check)
  // We include chartTabs because viewport changes (which we want to persist eventually)
  // will change the chartTabs array reference via updateActiveTab.
  // The throttling in scheduleWorkspaceAutosave will handle the frequency.
  if (
    nextDatabasePath === previousDatabasePath &&
    state.chartTabs === previousState.chartTabs &&
    state.chartGroups === previousState.chartGroups &&
    state.activeChartTabId === previousState.activeChartTabId &&
    state.workspaceLayoutMode === previousState.workspaceLayoutMode &&
    state.adjustedMode === previousState.adjustedMode &&
    state.includeDividendAdjustments === previousState.includeDividendAdjustments &&
    state.includeRightsAdjustments === previousState.includeRightsAdjustments
  ) {
    return;
  }

  scheduleWorkspaceAutosave();
});

// UX-28: a tab can hold 10 minute charts. They read their first bars one after another, the
// selected chart first, instead of all at once. A chart whose tab was closed, or is no longer
// shown, is passed over; it reads when it is on screen again.
const waitingFirstIntradayReads: string[] = [];
let readingFirstIntradayBars = false;

/** Queues the charts in the order given. One that waits already keeps its place, but the selected chart goes first. */
function queueFirstIntradayReads(tabIds: readonly string[], selectedId?: string): void {
  for (const tabId of tabIds) {
    if (!waitingFirstIntradayReads.includes(tabId)) waitingFirstIntradayReads.push(tabId);
  }
  const selectedPlace = selectedId === undefined ? -1 : waitingFirstIntradayReads.indexOf(selectedId);
  if (selectedPlace > 0) waitingFirstIntradayReads.unshift(...waitingFirstIntradayReads.splice(selectedPlace, 1));
  if (waitingFirstIntradayReads.length > 0 && !readingFirstIntradayBars) void readFirstIntradayBarsInTurn();
}

async function readFirstIntradayBarsInTurn(): Promise<void> {
  readingFirstIntradayBars = true;
  try {
    while (waitingFirstIntradayReads.length > 0) {
      const tabId = waitingFirstIntradayReads.shift()!;
      const state = useChartStore.getState();
      const tab = chartsOnScreen(state).find((item) => item.id === tabId);
      if (!tab || !needsIntradayLoad(tab)) continue;
      try {
        await state.ensureIntradayBars(tabId);
      } catch {
        // The read reports its own failure on the chart; the charts after it are still read.
      }
    }
  } finally {
    readingFirstIntradayBars = false;
  }
}

/** The daily bars whose scale was asked for. A read that failed is not made again for the same bars. */
const askedForPriceFactors = new WeakSet<OHLCBar[]>();
const waitingForPriceFactors = new WeakSet<OHLCBar[]>();
/** Charts of one symbol wait for one read of its scale. */
const priceFactorReads = new Map<string, Promise<PriceFactors | null>>();
/** A chart that is only passed, symbol after symbol, needs no scale. */
const PASSING_CHART_MS = 250;

/** H-20: reads the scale of adjusted prices, before the first drawing is made on them. */
async function readPriceFactorsOfTab(tab: ChartTabState): Promise<void> {
  const { instrument, rawBars } = tab;
  if (!instrument || askedForPriceFactors.has(rawBars)) return;
  if (tab.drawings.length === 0) {
    if (waitingForPriceFactors.has(rawBars)) return;
    waitingForPriceFactors.add(rawBars);
    await new Promise<void>((resolve) => { setTimeout(resolve, PASSING_CHART_MS); });
    const isShown = useChartStore.getState().chartTabs.some((shown) => shown.rawBars === rawBars);
    if (!isShown || askedForPriceFactors.has(rawBars)) return;
  }
  askedForPriceFactors.add(rawBars);
  const databasePath = useChartStore.getState().snapshot?.activeDatabasePath ?? null;
  const last = rawBars[rawBars.length - 1]!;
  const key = JSON.stringify([
    databasePath, instrument.exchange, instrument.symbol, tab.loadedDividendAdjusted, tab.loadedRightsAdjusted, rawBars.length, last.date, last.close,
  ]);
  const read = priceFactorReads.get(key)
    ?? readPriceFactors(getApi(), instrument, databasePath, rawBars, tab.instrumentMeta?.isActive === false ? false : undefined)
      .finally(() => priceFactorReads.delete(key));
  priceFactorReads.set(key, read);
  const priceFactors = await read;
  if (!priceFactors) return;
  useChartStore.setState((state) => ({
    chartTabs: state.chartTabs.map((shown) => (shown.rawBars === rawBars ? withDrawingsOnPrices({ ...shown, priceFactors }) : shown)),
  }));
}

// IEOD-01 I6: a tab on an intraday time frame reads its bars from the backend,
// a page at a time, and reads an older page when the view nears the oldest bar
// it holds. Bars of another database are dropped when the database changes.
useChartStore.subscribe((state, previousState) => {
  const databasePath = state.snapshot?.activeDatabasePath ?? '';
  if (databasePath !== (previousState.snapshot?.activeDatabasePath ?? '')) {
    // The Intraday settings belong to the database, so they are read again.
    resetIntradayViewSettings();
    if (databasePath) void loadIntradayViewSettings(getApi());
    resetMarketHolidays();
    if (databasePath) void readMarketHolidays();
    state.reloadIntradayCharts();
    return;
  }
  if (state.isDatabaseTransitioning) return;
  if (
    state.chartTabs === previousState.chartTabs &&
    state.chartGroups === previousState.chartGroups &&
    state.activeChartTabId === previousState.activeChartTabId &&
    state.maximizedChartTabId === previousState.maximizedChartTabId &&
    state.isDatabaseTransitioning === previousState.isDatabaseTransitioning
  ) {
    return;
  }
  // UX-26: only the charts on screen read their bars. A chart in another tab keeps needing them,
  // which marks it, and reads them here when its tab is shown.
  const firstReads: string[] = [];
  for (const tab of chartsOnScreen(state)) {
    if (needsIntradayLoad(tab)) {
      // UX-28: first bars are read one after another, the selected chart first.
      firstReads.push(tab.id);
    } else if (wantsOlderIntradayBars(tab)) {
      void state.loadOlderIntradayBars(tab.id);
    }
    if (needsPriceFactors(tab)) void readPriceFactorsOfTab(tab);
    if (needsIntradayDailyCloses(tab)) void state.ensureIntradayDailyCloses(tab.id);
    if (needsCompareIntradayLoad(tab)) void syncCompareIntradayBars(tab.id);
    state.refreshMarkedIntradayChart(tab.id);
  }
  queueFirstIntradayReads(firstReads, state.activeChartTabId);
});

// IEOD-01 I6: after an intraday import, open intraday charts read their bars
// again, and the symbol list and the daily charts pick up what is new.
onIntradayImported(({ newestTicksOnly, symbols }) => {
  const state = useChartStore.getState();
  // UX-02: a feed that saved its newest ticks does not move a chart.
  if (newestTicksOnly) state.refreshIntradayCharts();
  else state.reloadIntradayCharts(symbols);
  // A symbol without a daily file of its own has its daily bars built from the import.
  reloadDailyChartData();
  // The side panel's symbol list was read before the import: a new symbol, or
  // a symbol's newer last date, shows only once the list is read again. A
  // list that was never read for this database is read when it is first shown.
  const databasePath = state.snapshot?.activeDatabasePath ?? null;
  if (databasePath !== null && state.symbolBrowserLoadedDatabasePath === databasePath) {
    void state.refreshSymbolBrowser();
  }
  // The first intraday import sets the market time zone of a new database.
  void loadIntradayViewSettings(getApi());
});

/** The holidays of the open database. A point after the last bar goes by its time, so it is placed again when they are known. */
async function readMarketHolidays(): Promise<void> {
  if (!(await loadMarketHolidays(getApi()))) return;
  useChartStore.setState((current) => {
    const chartTabs = current.chartTabs.map(placeDrawingsOutsideBarsAgain);
    return chartTabs.some((tab, index) => tab !== current.chartTabs[index]) ? { chartTabs } : {};
  });
}

onMarketHolidaysChanged(() => void readMarketHolidays());

// A change of settings can build the daily bars of such a symbol again, or choose other daily bars.
onBuiltDailyFilesChanged(() => reloadDailyChartData());

// IEOD-01 I6: when the Intraday settings or the chart clock change, intraday
// charts read their bars again, and week charts are grouped again by "First
// day of week". Day, month, quarter and year charts do not depend on either.
let appliedWeekStarts = weekStartsFingerprint();
onIntradayViewSettingsChanged(() => {
  const state = useChartStore.getState();
  state.reloadIntradayCharts();
  const weekStarts = weekStartsFingerprint();
  if (weekStarts === appliedWeekStarts) return;
  appliedWeekStarts = weekStarts;
  useChartStore.setState((current) => {
    let changed = false;
    const chartTabs = current.chartTabs.map((tab) => {
      const next = regroupWeekChartOnTab(tab);
      if (next !== tab) changed = true;
      return next;
    });
    return changed ? { chartTabs } : {};
  });
});
