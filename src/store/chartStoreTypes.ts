import type { IntradayDailyCloses } from '@/features/charts/intradayPreviousClose';
import type { IntradayChartNotes } from '@/features/intraday/intradayMaintenance';
import type {
  IndicatorCatalogId,
} from '@/indicators/catalog';
import type {
  RefreshSnapshotOptions,
} from '@/features/workspace/databaseSnapshotService';
import type {
  ChartType,
  ChartCompareOverlay,
  ChartDrawing,
  ChartDrawingScopes,
  ChartEventVisibility,
  ChartVisualSettings,
  ChartMarkerEventType,
  ChartIndicator,
  ChartValueLabelSettings,
  ChartMarkerEvent,
  ChartPaneId,
  CollapsedIndicatorPanes,
  FutureMarginMode,
  IndicatorPaneHeights,
  OHLCBar,
  OverlayIndicator,
  PaneScaleOverrides,
  PaneScaleRange,
  RenkoSettings,
  Viewport,
} from '@/engine/types';
import type {
  AppSnapshot,
  ImportResult,
  BrokerDaysInfo,
  LiveDayBar,
  InstrumentKey,
  InstrumentSummary,
  SymbolSeriesFilter,
} from '@/platform';
import type { SymbolExchangeFilter } from '@/types/desktop';
import type { ChartHistory, DrawingStepOptions } from '@/features/charts/chartHistoryService';
import type { PriceFactors } from '@/features/charts/drawingPriceBasis';
import type {
  WorkspaceLayoutMode,
  WorkspaceSheetLike,
  WorkspaceTimeframe,
} from '@/features/workspace/workspacePersistence';
import type { CustomFormulaIndicatorInput } from '@/modules/formulaEngine/customFormulaEngine';
import type { ChartTilePreset } from '@/features/charts/chartLayoutPresets';
import type { ChartGroupGrid, ChartGroupLinkKind, ChartGroupLinks, ChartGroupState } from '@/features/workspace/chartGroups';

export type Timeframe = WorkspaceTimeframe;
export type LayoutMode = WorkspaceLayoutMode;

export interface ProgressState {
  running: boolean;
  progress: number;
  message: string;
  result?: ImportResult | null;
  error?: string | null;
}

export interface DownloadProgressState {
  running: boolean;
  progress: number;
  message: string;
  error?: string | null;
}

export type ToastType = 'info' | 'success' | 'warning' | 'error';

/** Where a notification came from; used to filter the notification centre. */
export type NotificationSource = 'bhavcopy' | 'corporate-actions' | 'import' | 'system';

export interface ToastAction {
  label: string;
  commandId: string;
  payload?: unknown;
}

export interface ToastOptions {
  source?: NotificationSource;
  action?: ToastAction;
}

export interface ToastMessage {
  id: string;
  title?: string;
  message: string;
  /** Severity of the notification. */
  type: ToastType;
  source?: NotificationSource;
  timestamp?: number;
  action?: ToastAction;
}

export interface Sheet extends WorkspaceSheetLike {}

/**
 * IEOD-01 I6: the intraday bars a tab shows. `rawBars` stays the daily
 * history on every time frame; an intraday chart draws these bars instead.
 */
export interface ChartTabIntradayState {
  /** Exchange, symbol and time frame the bars belong to. Bars under another key are never drawn. */
  key: string;
  status: 'loading' | 'ready' | 'error';
  /** Oldest first, as the backend built them. */
  bars: OHLCBar[];
  /** The backend's cursor for the page before the oldest bar held. Null when no older bar is left. */
  nextBefore: string | null;
  /** 1t, 1m or null: the finest data the symbol has stored. */
  finestTimeFrame: string | null;
  /** What the chart says when it has no bars to draw. */
  message: string | null;
  loadingOlder: boolean;
  /** Where the view began when an older page could not be read. It is asked for again further back. */
  olderFailedAt?: number;
  /** Why no Renko bricks can be made of the bars. Another chart type shows them. */
  displayError?: string;
  /** IEOD-01: what the reads behind the loaded bars reported about the spike filter and stale bars. Left out when nothing. */
  notes?: IntradayChartNotes;
  /** UX-01: the previous closes on the bars, and the daily bars they came from. Left out until they are read. */
  dailyCloses?: IntradayDailyCloses;
}

export interface ChartTabState {
  id: string;
  title: string;
  instrument: InstrumentKey | null;
  instrumentMeta: InstrumentSummary | null;
  requestedInstrument: InstrumentKey | null;
  rawBars: OHLCBar[];
  displayBars: OHLCBar[];
  /**
   * The bars that the drawings are on, and their symbol, while other bars are read for another chart type or box size.
   */
  drawingsFrom?: { of: string; bars: OHLCBar[] } | null;
  /** IEOD-01 I6: set while the tab's time frame is a tick, second, minute or hour one. */
  intraday?: ChartTabIntradayState | null;
  /** The bar of today from a running feed, for daily and longer charts of this symbol, as `EXCHANGE:SYMBOL`. */
  liveDay?: { of: string; bar: LiveDayBar; isOver?: boolean } | null;
  events: ChartMarkerEvent[];
  compareOverlays: ChartCompareOverlay[];
  timeframe: Timeframe;
  chartType: ChartType;
  renkoBrickSize: number;
  renkoSettings: RenkoSettings;
  visualSettings: ChartVisualSettings;
  viewport: Viewport;
  hoverBar: OHLCBar | null;
  visibleBarCount: number;
  indicators: OverlayIndicator[];
  drawings: ChartDrawing[];
  drawingScopes: ChartDrawingScopes;
  selectedDrawingId: string | null;
  /** The changes to drawings and indicators that Undo and Redo walk through. In memory only, never saved. */
  history?: ChartHistory;
  indicatorPaneHeight: number;
  indicatorPaneHeights: IndicatorPaneHeights;
  collapsedIndicatorPanes: CollapsedIndicatorPanes;
  paneScaleOverrides: PaneScaleOverrides;
  logScale: boolean;
  showVolume: boolean;
  invertPriceScale: boolean;
  showValueLabels: boolean;
  valueLabelSettings: ChartValueLabelSettings;
  showLeftAxis: boolean;
  futureMarginMode: FutureMarginMode;
  loadedAdjusted: boolean | null;
  /** H-20: how the prices of `rawBars` differ from plain ones. Null while that is not known: it is read for a chart with drawings. */
  priceFactors?: PriceFactors | null;
  /** Whose daily bars these are, when they come from a broker. */
  brokerDays?: BrokerDaysInfo | null;
  loadedDividendAdjusted: boolean | null;
  loadedRightsAdjusted: boolean | null;
  sheets: Sheet[];
  activeSheetId: string | null;
  layoutMode: LayoutMode;
}

export interface ChartStoreState {
  snapshot: AppSnapshot | null;
  /** Every open chart, in one flat list. The charts of one tab stand next to each other. */
  chartTabs: ChartTabState[];
  /**
   * UX-26: the tabs, in the order of the row. Each holds one or more charts and has its own grid.
   * The store repairs them after each change: every chart is in exactly one tab.
   */
  chartGroups: ChartGroupState[];
  /** The selected chart. The active tab is the tab of this chart. */
  activeChartTabId: string;
  /** Worked out from the tabs: `tile` while several charts of the active tab are on screen. */
  workspaceLayoutMode: LayoutMode;
  /** A chart of the active tab that alone fills the screen, or null. */
  maximizedChartTabId: string | null;
  isLoadingBars: boolean;
  adjustedMode: boolean;
  chartEventVisibility: ChartEventVisibility;
  includeDividendAdjustments: boolean;
  includeRightsAdjustments: boolean;
  searchQuery: string;
  searchResults: InstrumentSummary[];
  symbolBrowserQuery: string;
  symbolExchangeFilter: SymbolExchangeFilter;
  symbolSeriesFilter: SymbolSeriesFilter;
  symbolBrowserItems: InstrumentSummary[];
  symbolBrowserLoadedDatabasePath: string | null;
  isSymbolBrowserLoading: boolean;
  selectedWatchlistId: number | null;
  isDatabaseTransitioning: boolean;
  databaseTransitionMessage: string | null;
  importProgress: ProgressState;
  downloadProgress: DownloadProgressState;
  /** Persistent background autosave error; null after a confirmed recovery. */
  workspaceAutosaveError: string | null;
  setLayoutMode: (mode: LayoutMode) => void;
  saveCurrentAsSheet: (tabId: string, name: string) => void;
  loadSheet: (tabId: string, sheetId: string) => void;
  deleteSheet: (tabId: string, sheetId: string) => void;
  renameSheet: (tabId: string, sheetId: string, newName: string) => void;
  saveCurrentActiveDatabase: () => Promise<void>;
  toasts: ToastMessage[];
  addToast: (message: string, type?: ToastType, title?: string, options?: ToastOptions) => void;
  removeToast: (id: string) => void;
  /** In-memory notification history, newest first, capped at 100. Never persisted. */
  notificationHistory: ToastMessage[];
  notificationUnreadCount: number;
  markNotificationsRead: () => void;
  clearNotificationHistory: () => void;
  setAdjustedMode: (adjusted: boolean) => void;
  toggleChartEventVisibility: (eventType: ChartMarkerEventType) => void;
  setIncludeDividendAdjustments: (enabled: boolean) => void;
  setIncludeRightsAdjustments: (enabled: boolean) => void;
  toggleAdjustedMode: () => void;
  init: () => Promise<void>;
  refreshSnapshot: (options?: RefreshSnapshotOptions) => Promise<void>;
  createDatabaseInteractive: (requestedMode?: 'hybrid' | 'binary') => Promise<void>;
  openDatabaseInteractive: () => Promise<void>;
  activateDatabasePath: (filePath: string) => Promise<void>;
  closeDatabase: () => Promise<void>;
  /** A new tab with one blank chart. */
  createChartTab: () => void;
  /** Copies one chart into a new tab. */
  duplicateChartTab: (tabId: string) => void;
  /** UX-26: copies a whole tab, with new ids for its charts. */
  duplicateChartGroup: (groupId: string) => void;
  /** UX-26: "Add chart": copies the selected chart of a tab into the same tab. Nothing at the limit. */
  addChartToGroup: (groupId: string) => void;
  /** Puts the tab of a chart at a place in the row of tabs. */
  moveChartTab: (tabId: string, toIndex: number) => void;
  /** UX-26: moves a chart one place to the left (-1) or the right (1) in its tab. */
  moveChartInGroup: (tabId: string, step: -1 | 1) => void;
  /** UX-26: takes a chart out of its tab into a new tab. */
  moveChartToNewGroup: (tabId: string) => void;
  /** UX-26: moves a chart into another tab. Nothing when that tab is full. */
  moveChartToGroup: (tabId: string, groupId: string) => void;
  /** UX-26: the grid of a tab. */
  setChartGroupGrid: (groupId: string, grid: ChartTilePreset) => void;
  /** UX-26: gives a tab a name of its own. An empty name brings the automatic one back. */
  renameChartGroup: (groupId: string, title: string) => void;
  /** UX-27: switches links of a tab on or off: symbol, time frame, crosshair. */
  setChartGroupLinks: (groupId: string, change: Partial<Record<ChartGroupLinkKind, boolean>>) => void;
  /** UX-26: opens the given charts as one new tab. */
  openChartGroup: (next: { charts: ChartTabState[]; grid: ChartGroupGrid; title?: string; links?: ChartGroupLinks }) => void;
  /** Selects a chart, and with it its tab. */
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
  /** UX-21: brings back the tabs closed last, or those of the given entry. */
  reopenClosedChartTab: (entryId?: string) => boolean;
  loadInstrument: (
    key: InstrumentKey,
    meta?: InstrumentSummary | null,
    options?: { forceReload?: boolean; preserveViewport?: boolean },
  ) => Promise<void>;
  reloadInstrumentTabs: (
    key: InstrumentKey,
    options?: { forceReload?: boolean; preserveViewport?: boolean },
  ) => Promise<void>;
  navigateSymbol: (direction: 'next' | 'prev') => void;
  /**
   * Sets the time frame of the selected chart without asking. For the app's own steps. UX-27: of
   * every chart of its tab when the tab links the time frame, but for those in `keep`.
   */
  setTimeframe: (timeframe: Timeframe, keep?: ReadonlySet<string>) => void;
  /**
   * UX-26: the time frame a person chose. It is applied only when the symbol has data fine enough
   * for it; otherwise nothing happens. Resolves to whether the chart changed. UX-27: a linked chart
   * of the tab whose own symbol lacks the data keeps its time frame.
   */
  requestTimeframe: (timeframe: Timeframe) => Promise<boolean>;
  /** IEOD-01 I6: loads the newest intraday bars of a tab when it shows an intraday time frame and holds none. */
  ensureIntradayBars: (tabId: string) => Promise<void>;
  /** UX-01: puts the previous trading day's close on a tab's intraday bars. */
  ensureIntradayDailyCloses: (tabId: string) => Promise<void>;
  /** IEOD-01 I6: loads the page of intraday bars before the oldest one a tab holds. */
  loadOlderIntradayBars: (tabId: string) => Promise<void>;
  /** IEOD-01 I6: drops loaded intraday bars so open intraday charts read again, after an import. */
  reloadIntradayCharts: (symbols?: ReadonlySet<string>) => void;
  /**
   * UX-02: open intraday charts take in the newest bars and keep their place, zoom and older bars.
   * UX-26: only the charts on screen read now; the others are marked and read when their tab is shown.
   */
  refreshIntradayCharts: () => void;
  /** UX-26: reads the newest bars of a chart that was marked while it was not on screen. */
  refreshMarkedIntradayChart: (tabId: string) => void;
  /** The charts on screen take in the newest prices of the running feed. */
  followLiveCharts: (isReplay?: boolean) => void;
  endLiveCharts: () => void;
  setChartType: (chartType: ChartType) => void;
  setRenkoBrickSize: (size: number) => void;
  setRenkoSettings: (settings: Partial<RenkoSettings>) => void;
  setChartVisualSettings: (settings: Partial<ChartVisualSettings>) => void;
  applyChartSettingsDialog: (chartType: ChartType, renkoSettings: RenkoSettings) => string | null;
  syncViewport: (viewport: Viewport, tabId?: string | null) => void;
  scrollToViewportStart: (startIndex: number, tabId?: string | null) => void;
  nudgeViewport: (deltaBars: number) => void;
  zoomViewportByFactor: (factor: number, pivotIndex?: number) => void;
  resetViewport: () => void;
  setIndicatorPaneHeight: (height: number, paneId?: string | null, tabId?: string | null) => void;
  setIndicatorPaneHeights: (heights: IndicatorPaneHeights, tabId?: string | null) => void;
  resetIndicatorPaneHeights: () => void;
  setIndicatorPaneCollapsed: (paneId: string, collapsed?: boolean) => void;
  moveIndicatorPane: (indicatorId: string, direction: 'up' | 'down') => void;
  setPaneScaleOverride: (paneId: ChartPaneId, range: PaneScaleRange | null, tabId?: string | null) => void;
  fitAllPanes: () => void;
  setLogScale: (enabled: boolean) => void;
  setShowVolume: (show: boolean) => void;
  setInvertPriceScale: (enabled: boolean) => void;
  setShowValueLabels: (show: boolean) => void;
  setValueLabelSettings: (settings: Partial<ChartValueLabelSettings>) => void;
  setShowLeftAxis: (show: boolean) => void;
  setFutureMarginMode: (mode: FutureMarginMode) => void;
  setSearchQuery: (query: string) => void;
  runSearch: (query: string) => Promise<void>;
  clearSearch: () => void;
  addCompareOverlay: (instrument: InstrumentSummary) => Promise<void>;
  removeCompareOverlay: (compareId: string) => void;
  setSymbolBrowserQuery: (query: string) => void;
  setSymbolExchangeFilter: (filter: SymbolExchangeFilter) => void;
  setSymbolSeriesFilter: (filter: SymbolSeriesFilter) => void;
  refreshSymbolBrowser: (query?: string) => Promise<void>;
  setHoverBar: (bar: OHLCBar | null, tabId?: string | null) => void;
  /** Smooth UI C1: last `maxCount` already-loaded daily closes in the current price mode, or [] (no IPC). */
  peekCachedCloses: (exchange: string, symbol: string, maxCount: number) => number[];
  /** UX-22: the day of the last close that `peekCachedCloses` gives, or null when no bars are loaded. */
  peekCachedLastCloseDate: (exchange: string, symbol: string) => string | null;
  setVisibleBarCount: (count: number) => void;
  setImportProgress: (patch: Partial<ProgressState>) => void;
  setDownloadProgress: (patch: Partial<DownloadProgressState>) => void;
  loadWorkspaceFromLayout: (layoutData: string) => void;
  addIndicator: (kind: ChartIndicator['kind']) => void;
  addIndicatorCatalog: (catalogId: IndicatorCatalogId) => void;
  addCustomFormulaIndicator: (draft: CustomFormulaIndicatorInput) => void;
  /** Review item 3: `tabId` targets that tab (the active tab when omitted). */
  updateIndicator: (indicator: OverlayIndicator, tabId?: string | null) => void;
  removeIndicator: (indicatorId: string, tabId?: string | null) => void;
  clearIndicators: () => void;
  selectDrawing: (drawingId: string | null, tabId?: string | null) => void;
  addDrawing: (drawing: ChartDrawing, tabId?: string | null, step?: DrawingStepOptions) => void;
  /** Adds a group of drawings that one Undo takes off together. */
  addDrawings: (drawings: readonly ChartDrawing[], tabId?: string | null, step?: DrawingStepOptions) => void;
  updateDrawing: (drawing: ChartDrawing, tabId?: string | null, step?: DrawingStepOptions) => void;
  toggleDrawingLock: (drawingId?: string | null) => void;
  deleteSelectedDrawing: (step?: DrawingStepOptions) => void;
  clearDrawings: () => void;
  /** Deletes one drawing, selected or not. A locked one stays. */
  removeDrawing: (drawingId: string, tabId?: string | null) => void;
  /** Switches one drawing on or off, or every drawing of the chart when no id is given. */
  showDrawings: (isShown: boolean, drawingId?: string, tabId?: string | null) => void;
  lockDrawings: (isLocked: boolean, tabId?: string | null) => void;
  /** H-21: whether all charts of a symbol show the same drawings, or each chart its own. */
  toggleSharedDrawings: () => void;
  orderDrawing: (drawingId: string, place: 'front' | 'back', tabId?: string | null) => void;
  /** Takes back the last change to a drawing or an indicator on the active chart. */
  undoChartChange: () => void;
  /** Brings back the change that was taken back last on the active chart. */
  redoChartChange: () => void;
  createWatchlist: (name: string) => Promise<void>;
  renameWatchlist: (watchlistId: number, name: string) => Promise<void>;
  deleteWatchlist: (watchlistId: number) => Promise<void>;
  importOfficialWatchlists: (
    sourceId: string,
    groupIds: string[],
  ) => Promise<void>;
  updateOfficialWatchlist: (watchlistId: number) => Promise<void>;
  updateAllOfficialWatchlists: () => Promise<void>;
  selectWatchlist: (watchlistId: number | null) => void;
  addToWatchlist: (watchlistId: number, instrument: InstrumentKey) => Promise<void>;
  removeFromWatchlist: (watchlistId: number, instrument: InstrumentKey) => Promise<void>;
}
