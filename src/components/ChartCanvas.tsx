import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { InstrumentKey, InstrumentSummary } from '@/platform';
import { getDesktopApi } from '@/platform';
import { isIntradayChartTimeframe } from '@/engine/chartTimeframeKind';
import { barCalendarForExchange, crosshairTimeOfBar } from '@/features/charts/drawingTimeframeAnchorService';
import {
  applyDrawingPropertiesToDrawing,
  previewDrawingProperties,
  withDraggedPlace,
  withMyDefaultStyle,
  savedAfterDrag,
  createDrawingPropertiesState,
  isDrawingPropertiesOfChart,
  mergeDrawingPropertiesEdits,
} from '@/features/drawings/drawingPropertiesForm';
import { barDatesOf } from '@/features/drawings/barDates';
import { nextLinkedCrosshairStep } from '@/features/charts/linkedCrosshair';
import { alertRefusalOnTimeframe } from '@/features/charts/intradayChartToolRules';
import { intradayChartHasNothingStored, intradayChartNotice, intradayKeyOfChart } from '@/features/charts/chartIntradayBarsService';
import { IntradayChartNotesBar } from '@/components/IntradayChartNotes';
import { dragPaneEdge } from '@/engine/indicatorPaneLayout';
import { ChartEngine, computeChartLayout, PRICE_AXIS_HEADER_HEIGHT, SHARED_AXIS_WIDTH } from '@/engine/ChartEngine';
import {
  computeChartScrollbarGeometry,
  consumeMatchingEngineViewportEcho,
  recordEngineEmittedViewport,
  thumbLeftToViewportStart,
  trackClickToViewportStart,
  type ChartScrollbarGeometry,
} from '@/features/charts/chartScrollbarModel';
import { getAllowedFutureBars } from '@/engine/ScaleManager';
import { INDICATOR_CATALOG } from '@/indicators/catalog';
import { SignalSettingsDialog } from '@/components/SignalSettingsDialog';
import { openChartIndicators } from '@/features/signals/signalIndicators';
import { saveSignalRules } from '@/features/signals/signalRules';
import {
  DEFAULT_RENKO_SETTINGS,
  normalizeRenkoSettings,
} from '@/features/charts/chartTypeTransformService';
import type {
  ChartType,
  ChartCompareOverlay,
  ChartDrawing,
  ChartVisualSettings,
  ChartMarkerEvent,
  CollapsedIndicatorPanes,
  DrawingTool,
  IndicatorPaneHeights,
  OHLCBar,
  OverlayIndicator,
  PaneScaleOverrides,
  RenkoSettings,
  Viewport,
} from '@/engine/types';
import {
  DEFAULT_CHART_VISUAL_SETTINGS,
  normalizeChartVisualSettings,
} from '@/engine/types';
import { getActiveChartTab, useChartStore } from '@/store/chartStore';
import { useUiStore, type ScannerChartOverlay } from '@/store/uiStore';
import { runAppCommand } from '@/features/app/appCommandDispatch';
import { useIsSymbolOfFeed } from '@/features/dataSource/firstPrices';
import { ChartEmptyState, ChartLoadingSkeleton } from './FeedbackStates';
import { IntradayChartNotice } from './FeedbackStates';
import { CrosshairDataPanel, type CrosshairDataPanelHandle } from './CrosshairDataPanel';
import { useUiPreference } from '@/features/app/uiPreferences';
import { useRustFormulasActive } from '@/indicators/rust/rustIndicators';
import { chartGroupLinkIsOn, findChartGroup } from '@/features/workspace/chartGroups';
import { registerDrawingActivity } from '@/features/charts/drawingActivity';
import { onIndicatorsStepped } from '@/features/charts/indicatorStepEvents';
import { getDrawingToolLabel } from '@/features/charts/drawingToolLabels';
import { isDrawingVisibleOnTimeframe } from '@/engine/DrawingStyleSchema';
import { buildDrawingRows, canBeOrdered, isDrawingSwitchedOff } from '@/features/drawings/drawingList';
import { hoveredBarAfterNewBars, type ShownChart } from '@/features/charts/hoveredBar';
import { buildScannerPatternDrawingOverlay, clusterScannerPatternMapEntries, type ScannerPatternMapEntry } from '@/features/scanner/scannerPatternMap';
import {
  buildExplorerScannerChartOverlay,
  buildHistoricalPatternEpisodes,
  computeCenteredViewportStart,
  EXPLORER_OVERLAY_ID_PREFIX,
  isOverlayInPatternMapEntries,
  matchesExplorerContext,
  resolveActiveEpisodeIndex,
  shouldShowHistoricalPatternExplorer,
  stepHistoricalPatternIndex,
  type HistoricalPatternExplorerContext,
  type HistoricalPatternStepDirection,
} from '@/features/scanner/historicalPatternExplorer';
import { getLoadedScannerPriceBasis, resolveScannerOverlayPriceBasis, type ScannerChartContext } from '@/features/scanner/scannerChartPriceBasis';
import { isBacktestMarkId, tradeMarks, type BacktestChartOverlay } from '@/features/backtester/tradeMarks';
import { buildKeptPatternDrawings, buildPatternListRows } from '@/features/chartPatterns/patternToDrawings';
import { getChartTheme } from '@/features/app/themeService';
import {
  resolvePatternOverlayPalette,
  type PatternOverlayPalette,
} from '@/features/chartPatterns/overlayPalette';
import {
  readAppSettings,
  subscribeAppSettingsChanges,
  writeAppSettings,
  type AppSettings,
} from '@/features/app/appSettingsService';
import { createDrawingAlertRule, createIndicatorAlertRule, isSupportedDrawingAlertDrawing } from '@/features/alerts/eodAlerts';
import { isOnLogScale, toAlertBars } from '@/features/alerts/drawingAlertLinks';
import { isInPricePane } from '@/features/charts/drawingPriceBasis';
import { getDefaultIndicatorAlertPresetForIndicator, getIndicatorAlertSourceUnsupportedReason } from '@/features/alerts/indicatorAlertContracts';
import { getCompactIndicatorDisplayLabel, type IndicatorCatalogId } from '@/indicators/catalog';
import {
  buildChartScreenshotFileName,
  copyCanvasPngToClipboard,
  downloadCanvasPng,
  pngBase64FromCanvas,
} from '@/features/charts/chartScreenshotService';
import { drawScreenshotPriceLegend } from '@/features/charts/chartScreenshotLegendRenderer';
import { DEFAULT_CHART_VALUE_LABEL_SETTINGS } from '@/engine/valueLabelSettings';
import { useChartDisplaySync } from '@/features/charts/useChartDisplaySync';
import { chartTakesKeysBack, shouldHandleChartViewportShortcut } from '@/features/charts/chartKeyboardFocusService';
import { chartTimeframeForShortcut } from '@/features/charts/chartTimeframeShortcutService';
import { ChartDateBar } from './ChartDateBar';
import { TypedTimeframeBox, useTypedTimeframe } from './TypedTimeframeBox';
import { ChartContextMenu, type ChartContextMenuRemoveItem, type ChartContextMenuState } from './ChartContextMenu';
import { DrawingBar } from './DrawingBar';
import { chartTimeframeParts } from '@/engine/chartTimeframeKind';
import { ChartSettingsWindow, chartSettingsWindowId } from './ChartSettingsWindow';
import { ChartSettingsMenu, resolveChartSettingsMenuWidth } from './ChartSettingsMenu';
import { ChartDrawingContextMenu, type DrawingContextMenuState } from './ChartDrawingContextMenu';
import { type DrawingPropertiesState } from './ChartDrawingPropertiesDialog';
import { DrawingPropertiesWindow, drawingPropertiesWindowId } from './DrawingPropertiesWindow';
import { raiseOpenWindow } from '@/store/windowStore';
import { indicatorSettingsWindowId } from './IndicatorSettingsWindow';
import { chartTabTimeframeLabel } from '@/features/charts/chartTimeFrameMenu';
import { isIndicatorOnChart } from '@/indicators/indicatorPresentation';
import { customFormulaWindowId } from './CustomFormulaWindow';
import { ChartPaneControlsOverlay } from './ChartPaneControlsOverlay';
import { buildChartPriceLegendSnapshot, ChartPriceLegendOverlay } from './ChartPriceLegendOverlay';
import { ChartLegendDataStatus } from './ChartDataStatusTag';
import { HistoricalPatternExplorer } from './HistoricalPatternExplorer';
import { AutoDrawPanel } from './AutoDrawPanel';
import { buildAutoDrawPreviewDrawings, type AutoDrawItem } from '@/features/autoDraw';
import { computeGannSetup, DEFAULT_GANN_OPTIONS } from '@/plugins/analysis/gannPriceTime/engine';
import { renderGannOverlay } from '@/plugins/analysis/gannPriceTime/canvasOverlay';
import { usePluginActive } from '@/plugins/hostRuntime';
import { pluginHost } from '@/plugins/registry';
import { isGannPriceTimeEnabled } from '@/plugins/analysis/gannPriceTime/gannPlugin';

const DEFAULT_VOLUME_PCT = 0.14;
const CHART_CONTEXT_MENU_WIDTH = 190;
const CHART_CONTEXT_MENU_EXPANDED_HEIGHT = 360;

/** Placing a new text and typing it are one step for Undo; cancelling it leaves none. */
const newTextStepKey = (drawingId: string) => `text:${drawingId}`;

interface InlineTextEditorState {
  drawingId: string;
  text: string;
  isNew: boolean;
  x: number;
  y: number;
}

interface ChartCanvasProps {
  tabId?: string | null;
  instrument: InstrumentKey | null;
  instrumentMeta?: InstrumentSummary | null;
  bars: OHLCBar[];
  chartType: ChartType;
  renkoBrickSize?: number;
  renkoSettings?: RenkoSettings;
  visualSettings?: ChartVisualSettings;
  events: ChartMarkerEvent[];
  compareOverlays: ChartCompareOverlay[];
  overlays: OverlayIndicator[];
  drawings: ChartDrawing[];
  selectedDrawingId: string | null;
  indicatorPaneHeight: number;
  indicatorPaneHeights: IndicatorPaneHeights;
  collapsedIndicatorPanes: CollapsedIndicatorPanes;
  paneScaleOverrides: PaneScaleOverrides;
  viewport: Viewport;
  scannerChartOverlay?: ScannerChartOverlay | null;
  backtestChartOverlay?: BacktestChartOverlay | null;
  loading: boolean;
  bottomBarStartContent?: ReactNode;
}

const ZOOM_BUTTON_STEP = 1.18;

export function ChartCanvas({
  tabId = null,
  instrument,
  instrumentMeta = null,
  bars,
  chartType,
  renkoBrickSize,
  renkoSettings: tabRenkoSettings,
  visualSettings: tabVisualSettings,
  events,
  compareOverlays,
  overlays,
  drawings,
  selectedDrawingId,
  indicatorPaneHeight,
  indicatorPaneHeights,
  collapsedIndicatorPanes,
  paneScaleOverrides,
  viewport,
  scannerChartOverlay: requestedScannerChartOverlay = null,
  backtestChartOverlay = null,
  loading,
  bottomBarStartContent,
}: ChartCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<ChartEngine | null>(null);
  // The display sync hook needs a value that re-renders when the engine is
  // replaced; a ref alone left a new engine without the saved Log setting.
  const [displayEngine, setDisplayEngine] = useState<ChartEngine | null>(null);
  const chartViewportRef = useRef<HTMLDivElement | null>(null);
  const scaleSettingsButtonRef = useRef<HTMLButtonElement | null>(null);
  const scrollbarTrackRef = useRef<HTMLDivElement | null>(null);
  const scrollbarDragRef = useRef<{
    pointerId: number;
    startClientX: number;
    startThumbLeft: number;
  } | null>(null);
  const recentEngineViewportsRef = useRef<Viewport[]>([]);
  const [scrollbarThumbHovered, setScrollbarThumbHovered] = useState(false);
  const [scrollbarThumbDragging, setScrollbarThumbDragging] = useState(false);
  const latestViewportRef = useRef(viewport);
  const promotedScannerOverlayIdRef = useRef<string | null>(null);
  const retainedExplorerOverlayRef = useRef<{
    scopeKey: string;
    mapEntriesRef: readonly ScannerPatternMapEntry[] | null;
    overlay: ScannerChartOverlay;
  } | null>(null);
  const scannerPatternMapRef = useRef(useUiStore.getState().scannerPatternMap);
  const latestBarsRef = useRef<OHLCBar[]>(bars);
  const crosshairDataPanelRef = useRef<CrosshairDataPanelHandle | null>(null);
  const crosshairDataPanelEnabled = useUiPreference('crosshairDataPanel');
  const barCompression = useUiPreference('barCompression');
  const rustIndicators = useRustFormulasActive();
  const bhavcopyActive = usePluginActive('india-bhavcopy');
  const latestChartPointerRef = useRef<{ x: number; y: number } | null>(null);
  const inlineTextInputRef = useRef<HTMLTextAreaElement | null>(null);
  const inlineTextEditorCancelledRef = useRef(false);
  const handledScreenshotRequestRef = useRef(
    useUiStore.getState().chartScreenshotRequest?.requestCount ?? 0,
  );
  const latestHoverBarDateRef = useRef<string | null>(null);
  const [gannPluginEnabled, setGannPluginEnabled] = useState(false);
  const setHoverBar = useChartStore((state) => state.setHoverBar);
  const syncViewport = useChartStore((state) => state.syncViewport);
  const scrollToViewportStart = useChartStore((state) => state.scrollToViewportStart);
  const nudgeViewport = useChartStore((state) => state.nudgeViewport);
  const zoomViewportByFactor = useChartStore((state) => state.zoomViewportByFactor);
  const resetViewport = useChartStore((state) => state.resetViewport);
  const activeChartTabId = useChartStore((state) => state.activeChartTabId);
  const activateChartTab = useChartStore((state) => state.activateChartTab);
  const addIndicator = useChartStore((state) => state.addIndicator);
  const addIndicatorCatalog = useChartStore((state) => state.addIndicatorCatalog);
  const activeDrawingTool = useUiStore((state) => state.activeDrawingTool);
  const magnetEnabled = useUiStore((state) => state.magnetEnabled);
  const drawingsHidden = useUiStore((state) => state.drawingsHidden);
  const drawingBarVisible = useUiStore((state) => state.drawingBarVisible);
  const openDrawingList = useUiStore((state) => state.openDrawingList);
  const magnetStrength = useUiStore((state) => state.magnetStrength);
  const currentTheme = useUiStore((state) => state.currentTheme);
  const customChartColors = useUiStore((state) => state.customChartColors);
  const chartScreenshotRequest = useUiStore((state) => state.chartScreenshotRequest);
  const showPriceSummary = useUiStore((state) => state.uiFlags.ohlcvBarVisible);
  const setDrawingTool = useUiStore((state) => state.setDrawingTool);
  const releaseDrawingTool = useUiStore((state) => state.releaseDrawingTool);
  const selectDrawing = useChartStore((state) => state.selectDrawing);
  const drawingPropertiesDrawingId = useUiStore((state) => state.drawingPropertiesDrawingId);
  const drawingPropertiesTabId = useUiStore((state) => state.drawingPropertiesTabId);
  const drawingPropertiesOpenCount = useUiStore((state) => state.drawingPropertiesOpenCount);
  // Every chart of the tab sees the request; only the chart of the drawing acts on it.
  const ownsDrawingProperties = isDrawingPropertiesOfChart(
    { drawingPropertiesDrawingId, drawingPropertiesTabId },
    tabId,
    activeChartTabId,
  );
  const openDrawingPropertiesRequest = useUiStore((state) => state.openDrawingProperties);
  const openQuoteEditor = useUiStore((state) => state.openQuoteEditor);
  const closeDrawingProperties = useUiStore((state) => state.closeDrawingProperties);
  const clearScannerChartOverlay = useUiStore((state) => state.clearScannerChartOverlay);
  const scannerPatternMap = useUiStore((state) => state.scannerPatternMap);
  // AD2: Auto Draw preview (view-only until applied).
  const autoDrawPreview = useUiStore((state) => state.autoDrawPreview);
  const setAutoDrawPreviewGroups = useUiStore((state) => state.setAutoDrawPreviewGroups);
  const clearAutoDrawPreview = useUiStore((state) => state.clearAutoDrawPreview);
  const showScannerChartOverlay = useUiStore((state) => state.showScannerChartOverlay);
  const selectScannerPatternMapEntry = useUiStore((state) => state.selectScannerPatternMapEntry);
  const autoChartPatternsEnabled = useUiStore((state) => Boolean(state.autoChartPatternsEnabled));
  const signalRules = useUiStore((state) => state.signalRules);
  const signalSettingsDialogOpen = useUiStore((state) => state.signalSettingsDialogOpen);
  const closeSignalSettingsDialog = useUiStore((state) => state.closeSignalSettingsDialog);
  const setSyncedCrosshair = useUiStore((state) => state.setSyncedCrosshair);
  // UX-27: the crosshair link belongs to the tab. This is the list of charts that share a
  // crosshair with this one, or null while the link of its tab is off.
  const crosshairLinkedChartIds = useChartStore((state) => {
    const group = findChartGroup(state.chartGroups, tabId ?? state.activeChartTabId);
    return group?.links?.crosshair === true ? group.chartIds : null;
  });
  const addDrawing = useChartStore((state) => state.addDrawing);
  const addDrawings = useChartStore((state) => state.addDrawings);
  const updateDrawing = useChartStore((state) => state.updateDrawing);
  const toggleDrawingLock = useChartStore((state) => state.toggleDrawingLock);
  const showDrawings = useChartStore((state) => state.showDrawings);
  const orderDrawing = useChartStore((state) => state.orderDrawing);
  const deleteSelectedDrawing = useChartStore((state) => state.deleteSelectedDrawing);
  const clearDrawings = useChartStore((state) => state.clearDrawings);
  const setIndicatorPaneHeight = useChartStore((state) => state.setIndicatorPaneHeight);
  const setIndicatorPaneHeights = useChartStore((state) => state.setIndicatorPaneHeights);
  const setIndicatorPaneCollapsed = useChartStore((state) => state.setIndicatorPaneCollapsed);
  const moveIndicatorPane = useChartStore((state) => state.moveIndicatorPane);
  const setPaneScaleOverride = useChartStore((state) => state.setPaneScaleOverride);
  const fitAllPanes = useChartStore((state) => state.fitAllPanes);
  const adjustedMode = useChartStore((state) => state.adjustedMode);
  const chartEventVisibility = useChartStore((state) => state.chartEventVisibility);
  const includeDividendAdjustments = useChartStore((state) => state.includeDividendAdjustments);
  const includeRightsAdjustments = useChartStore((state) => state.includeRightsAdjustments);
  const setIncludeDividendAdjustments = useChartStore((state) => state.setIncludeDividendAdjustments);
  const setIncludeRightsAdjustments = useChartStore((state) => state.setIncludeRightsAdjustments);
  const setAdjustedMode = useChartStore((state) => state.setAdjustedMode);
  const toggleChartEventVisibility = useChartStore((state) => state.toggleChartEventVisibility);
  const setLogScale = useChartStore((state) => state.setLogScale);
  const applyChartSettingsDialog = useChartStore((state) => state.applyChartSettingsDialog);
  const setChartVisualSettings = useChartStore((state) => state.setChartVisualSettings);
  const chartTab = useChartStore((state) => tabId
    ? state.chartTabs.find((tab) => tab.id === tabId)
    : getActiveChartTab(state.chartTabs, state.activeChartTabId));
  const showVolume = chartTab?.showVolume ?? true;
  const setShowVolume = useChartStore((state) => state.setShowVolume);
  const setInvertPriceScale = useChartStore((state) => state.setInvertPriceScale);
  const setShowValueLabels = useChartStore((state) => state.setShowValueLabels);
  const setValueLabelSettings = useChartStore((state) => state.setValueLabelSettings);
  const setShowLeftAxis = useChartStore((state) => state.setShowLeftAxis);
  const setFutureMarginMode = useChartStore((state) => state.setFutureMarginMode);
  const logScale = chartTab?.logScale ?? false;
  const invertPriceScale = chartTab?.invertPriceScale ?? false;
  const valueLabelSettings = chartTab?.valueLabelSettings ?? DEFAULT_CHART_VALUE_LABEL_SETTINGS;
  const showLeftAxis = chartTab?.showLeftAxis ?? false;
  const futureMarginMode = chartTab?.futureMarginMode ?? 'normal';
  const timeframe = chartTab?.timeframe ?? 'D';
  // UX-26: a time frame typed or chosen by a key is ignored when the symbol has no data for it.
  const requestTimeframe = useChartStore((state) => state.requestTimeframe);
  const setTimeframe = useCallback((timeframe: Parameters<typeof requestTimeframe>[0]) => {
    void requestTimeframe(timeframe); }, [requestTimeframe]);
  const updateIndicator = useChartStore((state) => state.updateIndicator);
  const removeIndicator = useChartStore((state) => state.removeIndicator);
  const navigateSymbol = useChartStore((state) => state.navigateSymbol);
  const addToast = useChartStore((state) => state.addToast);
  const [dropActive, setDropActive] = useState(false);
  const [viewportSize, setViewportSize] = useState({ width: 0, height: 0 });
  const [scrollbarViewportWidth, setScrollbarViewportWidth] = useState(0);
  const [axisWidth, setAxisWidth] = useState(SHARED_AXIS_WIDTH);
  const [drawingContextMenu, setDrawingContextMenu] = useState<DrawingContextMenuState | null>(null);
  const [chartContextMenu, setChartContextMenu] = useState<ChartContextMenuState | null>(null);
  const [drawingProperties, setDrawingProperties] = useState<DrawingPropertiesState | null>(null);
  // The values as they were when the window opened, or when its drawing last changed: Save compares with them.
  const openedDrawingPropertiesRef = useRef<DrawingPropertiesState | null>(null);
  const [inlineTextEditor, setInlineTextEditor] = useState<InlineTextEditorState | null>(null);
  const [chartSettingsOpen, setChartSettingsOpen] = useState(false);
  const [volumeProfileEnabled, setVolumeProfileEnabled] = useState(false);
  const [chartSettingsDialogOpen, setChartSettingsDialogOpen] = useState(false);
  const [axisSettingsAnchorTop, setAxisSettingsAnchorTop] = useState(36);
  const [axisSettingsAnchorBottom, setAxisSettingsAnchorBottom] = useState<number | null>(null);
  const [axisSettingsAnchorOffset, setAxisSettingsAnchorOffset] = useState(8);
  const [settingsSide, setSettingsSide] = useState<'left' | 'right'>('right');
  const [axisSettingsDirection, setAxisSettingsDirection] = useState<'down' | 'up'>('down');
  const [resizeGhostY, setResizeGhostY] = useState<number | null>(null);
  const [legendBarIndex, setLegendBarIndex] = useState<number | null>(null);
  const [priceLegendExpanded, setPriceLegendExpanded] = useState(true);
  const intradayNotice = intradayChartNotice(chartTab);
  const isSymbolOfFeed = useIsSymbolOfFeed(instrument);
  // An intraday chart waits too, instead of asking for an import.
  const awaitsFirstBars = isSymbolOfFeed && intradayChartHasNothingStored(chartTab);
  // Set only by a completed read, so a tile still waiting for its bars never claims "No data".
  const historyLoaded = chartTab != null && chartTab.loadedAdjusted !== null;
  // IEOD-01: the notes belong to the bars shown, so only to the chart they were read for.
  const intradayNotesKey = chartTab?.instrument && chartTab.intraday
    && chartTab.intraday.key === intradayKeyOfChart(chartTab)
    && chartTab.intraday.bars.length > 0
    ? chartTab.intraday.key
    : null;
  const visibleEvents = useMemo(
    // IEOD-01 I6: corporate action markers belong to daily bars; an intraday chart shows none.
    () => (isIntradayChartTimeframe(timeframe) ? [] : events.filter((event) => chartEventVisibility[event.type] !== false)),
    [chartEventVisibility, events, timeframe],
  );
  const drawingContextMenuLocked = useMemo(
    () => (drawingContextMenu ? (drawings.find((drawing) => drawing.id === drawingContextMenu.drawingId)?.locked ?? false) : false),
    [drawingContextMenu, drawings],
  );
  const drawingContextMenuCanCreateAlert = useMemo(() => {
    const drawing = drawingContextMenu
      ? drawings.find((candidate) => candidate.id === drawingContextMenu.drawingId)
      : null;
    return Boolean(instrument && drawing && isDrawingAlertSupported(drawing));
  }, [drawingContextMenu, drawings, instrument]);

  const actualSpan = Math.max(1, viewport.endIndex - viewport.startIndex);
  const visibleSpan = useMemo(
    () => Math.max(1, Math.round(viewport.endIndex - viewport.startIndex)),
    [viewport.endIndex, viewport.startIndex],
  );
  const allowedFutureBars = useMemo(
    () => getAllowedFutureBars(visibleSpan, futureMarginMode),
    [futureMarginMode, visibleSpan],
  );
  const futureMarginBars = Math.max(0, viewport.endIndex - bars.length);
  const effectiveFutureBars = Math.max(futureMarginBars, allowedFutureBars);
  const maxScrollStart = Math.max(0, bars.length + effectiveFutureBars - actualSpan);
  const scrollValue = Math.max(0, Math.min(maxScrollStart, viewport.startIndex));
  const priceAutoFit = !paneScaleOverrides.price;
  const allPanesAutoFit = Object.keys(paneScaleOverrides).length === 0;
  const renkoSettings = useMemo(
    () => normalizeRenkoSettings(tabRenkoSettings ?? DEFAULT_RENKO_SETTINGS, renkoBrickSize),
    [renkoBrickSize, tabRenkoSettings],
  );
  const visualSettings = useMemo(
    () => normalizeChartVisualSettings(tabVisualSettings ?? DEFAULT_CHART_VISUAL_SETTINGS),
    [tabVisualSettings],
  );
  const chartTheme = useMemo(
    () => getChartTheme(currentTheme, customChartColors ?? undefined),
    [currentTheme, customChartColors],
  );
  // While an indicator's settings are open the chart draws them as they stand. They are saved with OK.
  const [indicatorPreview, setIndicatorPreview] = useState<{ tabKey: string | null; indicator: OverlayIndicator } | null>(null);
  const chartOverlays = useMemo(
    () => (indicatorPreview && indicatorPreview.tabKey === (tabId ?? null)
      ? overlays.map((indicator) => (indicator.id === indicatorPreview.indicator.id ? indicatorPreview.indicator : indicator))
      : overlays),
    [indicatorPreview, overlays, tabId],
  );
  // The same panes as the chart draws, so that their controls stand on them.
  const paneIndicators = useMemo(
    () => chartOverlays.filter((indicator) => indicator.placement === 'pane' && isIndicatorOnChart(indicator, timeframe)),
    [chartOverlays, timeframe],
  );
  const hiddenPaneIndicators = useMemo(
    () => chartOverlays.filter((indicator) => indicator.placement === 'pane' && !isIndicatorOnChart(indicator, timeframe)),
    [chartOverlays, timeframe],
  );
  const scannerSourceTab = chartTab;
  const scannerDatabasePath = useChartStore((state) => state.snapshot?.activeDatabasePath ?? null);
  const scannerChartContext = useMemo<ScannerChartContext | null>(() => {
    const priceBasis = scannerSourceTab ? getLoadedScannerPriceBasis(scannerSourceTab) : null;
    // IEOD-01 I6: scanner and chart-pattern overlays are made from daily
    // data, so an intraday chart draws none.
    return scannerSourceTab?.instrument && priceBasis && !isIntradayChartTimeframe(scannerSourceTab.timeframe)
      ? { instrument: scannerSourceTab.instrument, bars: scannerSourceTab.rawBars, priceBasis, databasePath: scannerDatabasePath, timeframe:scannerSourceTab.timeframe }
      : null;
  }, [scannerSourceTab?.instrument, scannerSourceTab?.rawBars, scannerSourceTab?.timeframe, scannerSourceTab?.loadedAdjusted,
    scannerSourceTab?.loadedDividendAdjusted, scannerSourceTab?.loadedRightsAdjusted, scannerDatabasePath]);
  const scannerChartOverlay = useMemo(
    () => resolveScannerOverlayPriceBasis(requestedScannerChartOverlay, scannerChartContext),
    [requestedScannerChartOverlay, scannerChartContext],
  );
  // OV-2: pattern overlay colours follow the chart background (darker shades on light themes).
  const scannerOverlayPalette = useMemo(
    () => resolvePatternOverlayPalette(chartTheme.background),
    [chartTheme.background],
  );
  // P3: once a pattern is kept as drawings, its live overlay stops drawing so it is not shown twice.
  const [keptScannerOverlayId, setKeptScannerOverlayId] = useState<string | null>(null);
  const scannerOverlayDrawings = useMemo(
    () => (scannerChartOverlay?.editable || (scannerChartOverlay && scannerChartOverlay.id === keptScannerOverlayId)
      ? []
      : buildScannerOverlayDrawings(scannerChartOverlay, instrument, bars, { palette: scannerOverlayPalette })),
    [scannerChartOverlay, keptScannerOverlayId, instrument?.exchange, instrument?.symbol, bars, scannerOverlayPalette],
  );
  const backtestMarkDrawings = useMemo(
    () => (backtestChartOverlay && chartTab
      ? tradeMarks(backtestChartOverlay, {
          instrument,
          databasePath: scannerDatabasePath,
          timeframe: chartTab.timeframe,
          chartType,
          loadedAdjusted: chartTab.loadedAdjusted,
          loadedDividendAdjusted: chartTab.loadedDividendAdjusted,
          loadedRightsAdjusted: chartTab.loadedRightsAdjusted,
          bars,
          rawBars: chartTab.rawBars,
        }).drawings
      : []),
    [backtestChartOverlay, instrument, scannerDatabasePath, chartTab?.timeframe, chartType, chartTab?.loadedAdjusted,
      chartTab?.loadedDividendAdjusted, chartTab?.loadedRightsAdjusted, bars, chartTab?.rawBars],
  );
  const scannerPatternMapMarkerDrawings = useMemo(
    () =>
      buildScannerPatternMapMarkerDrawings(
        (scannerPatternMap?.entries ?? []).filter(
          (entry) =>
            !isIntradayChartTimeframe(timeframe) &&
            (!entry.timeframe || entry.timeframe === timeframe) &&
            (entry.databasePath === undefined || entry.databasePath === scannerDatabasePath),
        ),
        instrument,
        bars,
        scannerOverlayPalette,
      ),
    [scannerPatternMap?.entries, timeframe, scannerDatabasePath, instrument?.exchange, instrument?.symbol, bars, scannerOverlayPalette],
  );
  const scannerPatternMapGeometryEntries = useMemo(() => {
    if (!scannerPatternMap?.showVisibleGeometry) return [];
    return scannerPatternMap.entries.flatMap((entry) => {
      const overlay = resolveScannerOverlayPriceBasis(buildScannerPatternDrawingOverlay(entry), scannerChartContext);
      return overlay ? [{ ...entry, geometry: overlay.geometry, levels: overlay.levels, score: overlay.score, direction: overlay.direction }] : [];
    });
  }, [scannerPatternMap?.entries, scannerPatternMap?.showVisibleGeometry, scannerChartContext]);
  const scannerPatternMapGeometryDrawings = useMemo(
    () =>
      scannerPatternMap?.showVisibleGeometry
        ? buildScannerPatternMapGeometryDrawings(scannerPatternMapGeometryEntries, instrument, bars, viewport, {
            targetDisplay: scannerPatternMap.targetDisplay,
            drawingOptions: scannerPatternMap.drawingOptions,
            palette: scannerOverlayPalette,
            ...(scannerPatternMap.outlineOnly ? { outlineOnly: true } : {}),
          })
        : [],
    [
      scannerPatternMapGeometryEntries,
      scannerPatternMap?.showVisibleGeometry,
      scannerPatternMap?.targetDisplay,
      scannerPatternMap?.drawingOptions,
      scannerPatternMap?.outlineOnly,
      instrument?.exchange,
      instrument?.symbol,
      bars,
      viewport,
      scannerOverlayPalette,
    ],
  );
  const explorerContext = useMemo<HistoricalPatternExplorerContext>(
    () => ({
      instrument,
      timeframe,
      databasePath: scannerDatabasePath,
    }),
    [instrument, timeframe, scannerDatabasePath],
  );
  const explorerScopeKey = `${instrument?.exchange ?? ''}:${instrument?.symbol ?? ''}|${timeframe}|${scannerDatabasePath ?? ''}`;
  const explorerMapEntriesRef = scannerPatternMap?.entries ?? null;
  const retainedPrimaryOverlay =
    requestedScannerChartOverlay !== null &&
    retainedExplorerOverlayRef.current &&
    retainedExplorerOverlayRef.current.scopeKey === explorerScopeKey &&
    retainedExplorerOverlayRef.current.mapEntriesRef === explorerMapEntriesRef
      ? retainedExplorerOverlayRef.current.overlay
      : null;

  useEffect(() => {
    if (requestedScannerChartOverlay === null) {
      retainedExplorerOverlayRef.current = null;
      return;
    }
    if (
      retainedExplorerOverlayRef.current &&
      (retainedExplorerOverlayRef.current.scopeKey !== explorerScopeKey ||
        retainedExplorerOverlayRef.current.mapEntriesRef !== explorerMapEntriesRef)
    ) {
      retainedExplorerOverlayRef.current = null;
    }
    if (!scannerChartOverlay || scannerChartOverlay.id.startsWith(EXPLORER_OVERLAY_ID_PREFIX)) {
      return;
    }
    if (
      matchesExplorerContext(scannerChartOverlay, explorerContext) &&
      !isOverlayInPatternMapEntries(scannerChartOverlay, scannerPatternMap?.entries ?? [], explorerContext)
    ) {
      retainedExplorerOverlayRef.current = {
        scopeKey: explorerScopeKey,
        mapEntriesRef: explorerMapEntriesRef,
        overlay: scannerChartOverlay,
      };
    }
  }, [
    explorerContext,
    explorerMapEntriesRef,
    explorerScopeKey,
    requestedScannerChartOverlay,
    scannerChartOverlay,
    scannerPatternMap?.entries,
  ]);

  const hasMatchingPatternMap = useMemo(
    () => Boolean(scannerPatternMap?.entries.some((entry) => matchesExplorerContext(entry, explorerContext))),
    [scannerPatternMap?.entries, explorerContext],
  );
  const explorerEpisodes = useMemo(
    () =>
      buildHistoricalPatternEpisodes({
        mapEntries: scannerPatternMap?.entries ?? [],
        primaryOverlay: retainedPrimaryOverlay,
        activeOverlay: scannerChartOverlay,
        context: explorerContext,
      }),
    [scannerPatternMap?.entries, retainedPrimaryOverlay, scannerChartOverlay, explorerContext],
  );
  const activeExplorerIndex = useMemo(
    () => resolveActiveEpisodeIndex(explorerEpisodes, scannerPatternMap?.selectedEntryId ?? null, scannerChartOverlay),
    [explorerEpisodes, scannerPatternMap?.selectedEntryId, scannerChartOverlay],
  );
  const showPatternExplorer = shouldShowHistoricalPatternExplorer({
    autoChartPatternsEnabled,
    hasMatchingPatternMap,
    episodeCount: explorerEpisodes.length,
  });
  // P3: shows one episode (centred and drawn); the stepper and the pattern list both use it.
  const showExplorerEpisode = useCallback(
    (nextIndex: number) => {
      const episode = nextIndex >= 0 ? explorerEpisodes[nextIndex] : undefined;
      if (!episode) {
        return;
      }
      if (tabId && tabId !== activeChartTabId) {
        activateChartTab(tabId);
      }
      if (scannerPatternMap) {
        selectScannerPatternMapEntry(episode.mapEntryId);
      }
      const nextStart = computeCenteredViewportStart(bars, episode, visibleSpan, maxScrollStart);
      if (nextStart !== null) {
        scrollToViewportStart(nextStart, tabId ?? undefined);
      }
      const inheritedTargetDisplay = scannerPatternMap?.targetDisplay ?? scannerChartOverlay?.targetDisplay;
      const inheritedDrawingOptions = scannerPatternMap?.drawingOptions ?? scannerChartOverlay?.drawingOptions;
      showScannerChartOverlay({
        ...buildExplorerScannerChartOverlay(episode),
        ...(inheritedTargetDisplay !== undefined ? { targetDisplay: inheritedTargetDisplay } : {}),
        ...(inheritedDrawingOptions !== undefined ? { drawingOptions: inheritedDrawingOptions } : {}),
      });
      selectDrawing(null, tabId ?? undefined);
    },
    [
      activateChartTab,
      activeChartTabId,
      bars,
      explorerEpisodes,
      maxScrollStart,
      scannerChartOverlay?.drawingOptions,
      scannerChartOverlay?.targetDisplay,
      scannerPatternMap,
      scrollToViewportStart,
      selectDrawing,
      selectScannerPatternMapEntry,
      showScannerChartOverlay,
      tabId,
      visibleSpan,
    ],
  );
  const handleExplorePattern = useCallback(
    (direction: HistoricalPatternStepDirection) => {
      showExplorerEpisode(stepHistoricalPatternIndex(activeExplorerIndex, explorerEpisodes.length, direction));
    },
    [activeExplorerIndex, explorerEpisodes.length, showExplorerEpisode],
  );
  // P3: the pattern list panel under the explorer pill. Rows are only built while it is open.
  const [patternListOpen, setPatternListOpen] = useState(false);
  const patternListVisible = patternListOpen && showPatternExplorer;
  const patternListRows = useMemo(
    () => (patternListVisible ? buildPatternListRows(explorerEpisodes, bars) : undefined),
    [patternListVisible, explorerEpisodes, bars],
  );
  useEffect(() => {
    if (!patternListVisible) {
      return;
    }
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Element && target.closest('[data-testid="historical-pattern-explorer"]')) {
        return;
      }
      setPatternListOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) {
        return;
      }
      event.preventDefault();
      setPatternListOpen(false);
    };
    document.addEventListener('pointerdown', handlePointerDown, true);
    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true);
      document.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [patternListVisible]);
  // P3: "Keep as drawing" turns one episode into normal, unlocked drawings saved with the chart.
  const handleKeepPattern = useCallback(
    (episodeIndex: number) => {
      const episode = explorerEpisodes[episodeIndex];
      if (!episode || !instrument || bars.length === 0) {
        return;
      }
      const overlay = resolveScannerOverlayPriceBasis(buildExplorerScannerChartOverlay(episode), scannerChartContext);
      const keptDrawings = overlay
        ? buildKeptPatternDrawings(overlay, bars, {
            idSeed: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
            palette: scannerOverlayPalette,
          })
        : [];
      if (keptDrawings.length === 0) {
        addToast(`${episode.scannerName} could not be placed on this chart.`, 'warning', 'Chart Patterns');
        return;
      }
      if (tabId && tabId !== activeChartTabId) {
        activateChartTab(tabId);
      }
      showNewDrawings();
      addDrawings(keptDrawings, tabId ?? undefined, { label: `keep ${episode.scannerName}` });
      const primary = keptDrawings.find((drawing) => drawing.kind !== 'text') ?? keptDrawings[0];
      selectDrawing(primary.id, tabId ?? undefined);
      releaseDrawingTool();
      const activeIndex =
        activeExplorerIndex >= 0 && activeExplorerIndex < explorerEpisodes.length
          ? activeExplorerIndex
          : explorerEpisodes.length - 1;
      if (episodeIndex === activeIndex && scannerChartOverlay) {
        setKeptScannerOverlayId(scannerChartOverlay.id);
      }
      addToast(`${episode.scannerName} kept as drawings.`, 'success', 'Chart Patterns');
    },
    [
      activateChartTab,
      activeChartTabId,
      activeExplorerIndex,
      addDrawings,
      addToast,
      bars,
      explorerEpisodes,
      instrument,
      scannerChartContext,
      scannerChartOverlay,
      scannerOverlayPalette,
      selectDrawing,
      releaseDrawingTool,
      tabId,
    ],
  );
  // AD2: the Auto Draw preview of this tab, drawn dashed and locked until applied.
  const autoDrawPreviewForTab = autoDrawPreview && tabId && autoDrawPreview.tabId === tabId ? autoDrawPreview : null;
  const autoDrawPreviewDrawings = useMemo(
    () => (autoDrawPreviewForTab ? buildAutoDrawPreviewDrawings(autoDrawPreviewForTab.items, autoDrawPreviewForTab.groups) : []),
    [autoDrawPreviewForTab],
  );
  // The preview belongs to the bars it was drawn on: another tab, new data, another timeframe
  // or price basis (a different bar array) closes it.
  useEffect(() => {
    if (!autoDrawPreview || !tabId || tabId !== activeChartTabId) return;
    if (autoDrawPreview.tabId !== activeChartTabId || autoDrawPreview.bars !== bars) clearAutoDrawPreview();
  }, [autoDrawPreview, tabId, activeChartTabId, bars, clearAutoDrawPreview]);
  const applyAutoDraw = useCallback(
    (items: AutoDrawItem[]) => {
      if (!autoDrawPreviewForTab || items.length === 0) return;
      showNewDrawings();
      addDrawings(items.map((item) => item.drawing), tabId ?? undefined, { label: 'Auto Draw' });
      clearAutoDrawPreview();
      addToast(
        // RF3: one Undo takes off everything applied from this preview.
        items.length === 1
          ? '1 Auto Draw drawing added.'
          : `${items.length} Auto Draw drawings added. One Undo removes them all.`,
        'success',
        'Auto Draw',
      );
    },
    [autoDrawPreviewForTab, addDrawings, tabId, clearAutoDrawPreview, addToast],
  );
  // While Drawing Properties is open the chart draws the drawing as the window shows it. It is saved with OK.
  const drawingPreview = useMemo(() => {
    const opened = openedDrawingPropertiesRef.current;
    if (!drawingProperties || !opened || opened.drawingId !== drawingProperties.drawingId) return null;
    const stored = drawings.find((drawing) => drawing.id === drawingProperties.drawingId);
    if (!stored || JSON.stringify(opened) === JSON.stringify(drawingProperties)) return null;
    const shown = previewDrawingProperties(stored, opened, drawingProperties, bars, barCalendarForExchange(instrument?.exchange, timeframe));
    return shown && { stored, shown };
  }, [bars, drawingProperties, drawings, instrument?.exchange, timeframe]);
  const drawingBarDates = useMemo(
    () => (drawingProperties ? barDatesOf(bars, barCalendarForExchange(instrument?.exchange, timeframe)) : null),
    [bars, drawingProperties?.drawingId, instrument?.exchange, timeframe],
  );
  const drawingPreviewRef = useRef(drawingPreview);
  drawingPreviewRef.current = drawingPreview;
  const renderDrawings = useMemo(
    () => [
      // First, so that a drawing of the user that lies on a mark can still be clicked.
      ...backtestMarkDrawings,
      ...(drawingsHidden
        ? []
        : drawingPreview ? drawings.map((drawing) => (drawing.id === drawingPreview.shown.id ? drawingPreview.shown : drawing)) : drawings),
      ...scannerOverlayDrawings,
      ...scannerPatternMapGeometryDrawings,
      ...scannerPatternMapMarkerDrawings,
      ...autoDrawPreviewDrawings,
    ],
    [backtestMarkDrawings, drawingPreview, drawings, drawingsHidden, scannerOverlayDrawings, scannerPatternMapGeometryDrawings, scannerPatternMapMarkerDrawings, autoDrawPreviewDrawings],
  );
  const contextMenuDrawingItems = useMemo(
    () =>
      // Every drawing of the user, a switched off one too, and the marks of the scanner, which can be taken off here.
      (chartContextMenu ? [scannerOverlayDrawings, drawings] : [])
        .flatMap((list) => buildDrawingRows(list, timeframe, instrument?.exchange, bars, barCalendarForExchange(instrument?.exchange, timeframe)))
        .sort((a, b) => Number(b.id === selectedDrawingId) - Number(a.id === selectedDrawingId))
        .map((row): ChartContextMenuRemoveItem => ({
          id: row.id,
          label: [row.name, row.detail, row.id === selectedDrawingId ? '(selected)' : '', row.isShown ? '' : '(hidden)']
            .filter(Boolean)
            .join(' '),
          ...(row.isLocked && !isScannerOverlayDrawingId(row.id) ? { refusal: 'Unlock the drawing before deleting it' } : {}),
        })),
    [bars, chartContextMenu, drawings, instrument?.exchange, scannerOverlayDrawings, selectedDrawingId, timeframe],
  );
  const contextMenuIndicatorItems = useMemo(
    () =>
      overlays.map((indicator) => ({
        id: indicator.id,
        label: getCompactIndicatorDisplayLabel(indicator),
      })),
    [overlays],
  );
  const contextMenuIndicatorAlertItems = useMemo(
    () =>
      overlays
        .filter((indicator) => getDefaultIndicatorAlertPresetForIndicator(indicator))
        .map((indicator) => ({
          id: indicator.id,
          label: getCompactIndicatorDisplayLabel(indicator),
        })),
    [overlays],
  );
  // Review item 3: an indicator's settings window belongs to the chart tab it was opened on.
  // In single-chart view this canvas shows whichever tab is active, so after a tab switch the
  // window keeps editing, and saves to, its own tab instead of following the new one.
  const [paneSettingsTarget, setPaneSettingsTarget] = useState<{ tabKey: string | null; indicatorId: string } | null>(null);
  const paneSettingsOnShownTab = paneSettingsTarget !== null && paneSettingsTarget.tabKey === (tabId ?? null);
  const paneSettingsOwnerTab = useChartStore((state) =>
    paneSettingsTarget && !paneSettingsOnShownTab && paneSettingsTarget.tabKey
      ? (state.chartTabs.find((tab) => tab.id === paneSettingsTarget.tabKey) ?? null)
      : null);
  const paneSettingsIndicators = paneSettingsOnShownTab ? overlays : (paneSettingsOwnerTab?.indicators ?? []);
  const paneSettingsIndicator = useMemo(
    () => (paneSettingsTarget ? (paneSettingsIndicators.find((o) => o.id === paneSettingsTarget.indicatorId) ?? null) : null),
    [paneSettingsTarget, paneSettingsIndicators],
  );
  const paneSettingsTabId = paneSettingsTarget?.tabKey ?? tabId ?? null;
  const paneSettingsCloseRequestRef = useRef<((afterClose?: () => void) => void) | null>(null);
  const paneSettingsSetVisibleRef = useRef<((visible: boolean) => void) | null>(null);
  const [paneSettingsOpenAt, setPaneSettingsOpenAt] = useState<{ x: number; y: number } | null>(null);
  const paneSettingsTab = paneSettingsOnShownTab ? chartTab : paneSettingsOwnerTab;
  const paneSettingsLabels = paneSettingsTab?.valueLabelSettings ?? DEFAULT_CHART_VALUE_LABEL_SETTINGS;
  /** The top left of this chart, under its title lines: over the oldest candles, not the newest. */
  const settingsWindowPlace = (): { x: number; y: number } | null => {
    const chart = containerRef.current?.getBoundingClientRect();
    return chart ? {
      x: Math.max(0, Math.round(chart.left + (showLeftAxis ? SHARED_AXIS_WIDTH : 0) + 12)),
      y: Math.max(0, Math.round(chart.top + 72)),
    } : null;
  };
  const openIndicatorSettings = (indicatorId: string) => {
    const indicator = overlays.find((o) => o.id === indicatorId);
    // Review item 4: choosing an open (or minimized) settings window again brings it back.
    if (
      paneSettingsTarget?.tabKey === (tabId ?? null) &&
      paneSettingsTarget.indicatorId === indicatorId &&
      raiseOpenWindow(
        indicator?.kind === 'CUSTOM'
          ? customFormulaWindowId(indicatorId, paneSettingsTarget.tabKey)
          : indicatorSettingsWindowId(indicatorId, paneSettingsTarget.tabKey),
      )
    ) {
      return;
    }
    const open = () => {
      setPaneSettingsOpenAt(settingsWindowPlace());
      setPaneSettingsTarget({ tabKey: tabId ?? null, indicatorId });
    };
    // One settings window at a time: the open one asks first when it holds unsaved changes.
    if (paneSettingsTarget && paneSettingsIndicator && paneSettingsIndicator.kind !== 'CUSTOM' && paneSettingsCloseRequestRef.current) {
      raiseOpenWindow(indicatorSettingsWindowId(paneSettingsTarget.indicatorId, paneSettingsTarget.tabKey));
      paneSettingsCloseRequestRef.current(open);
      return;
    }
    open();
  };
  const closeIndicatorSettings = () => setPaneSettingsTarget(null);
  // An indicator that left the chart, as with another sheet, does not bring its window back when it returns.
  useEffect(() => {
    if (paneSettingsTarget && !paneSettingsIndicator) setPaneSettingsTarget(null);
  }, [paneSettingsTarget, paneSettingsIndicator]);
  // The open settings hold the values from before an Undo or Redo; saving them would undo it again.
  useEffect(
    () => onIndicatorsStepped(({ tabId: steppedTabId, indicatorIds }) => {
      setPaneSettingsTarget((current) =>
        current?.tabKey === steppedTabId && indicatorIds.has(current.indicatorId) ? null : current);
    }),
    [],
  );
  const scrollbarGeometry: ChartScrollbarGeometry = useMemo(
    () =>
      computeChartScrollbarGeometry({
        trackWidth: scrollbarViewportWidth,
        totalBars: bars.length,
        visibleSpan: actualSpan,
        scrollValue,
        maxScrollStart,
      }),
    [scrollbarViewportWidth, bars.length, actualSpan, scrollValue, maxScrollStart],
  );
  const layout = useMemo(
    () =>
      computeChartLayout(
        viewportSize.width,
        viewportSize.height,
        axisWidth,
        showLeftAxis ? SHARED_AXIS_WIDTH : 0,
        30,
        0,
        paneIndicators.map((indicator) => indicator.id),
        indicatorPaneHeights,
        collapsedIndicatorPanes,
      ),
    [axisWidth, showLeftAxis, collapsedIndicatorPanes, indicatorPaneHeights, paneIndicators, viewportSize.height, viewportSize.width],
  );
  const chartSettingsMenuMaxHeight = useMemo(() => {
    const safeViewportGap = 12;
    const minUsableHeight = 180;
    const availableHeight =
      axisSettingsDirection === 'up'
        ? viewportSize.height - (axisSettingsAnchorBottom ?? 0) - safeViewportGap
        : viewportSize.height - axisSettingsAnchorTop - safeViewportGap;

    return Math.max(minUsableHeight, Math.floor(availableHeight));
  }, [axisSettingsAnchorBottom, axisSettingsAnchorTop, axisSettingsDirection, viewportSize.height]);
  const chartSettingsMenuWidth = useMemo(
    () => resolveChartSettingsMenuWidth(layout.axisWidth, layout.chartWidth),
    [layout.axisWidth, layout.chartWidth],
  );
  /** Takes off the selection and the open menus. A tool that is picked by a key needs no more than this. */
  const clearDrawingSelectionAndMenus = () => {
    selectDrawing(null);
    setChartContextMenu(null);
    setDrawingContextMenu(null);
  };
  /** The same, and Drawing Properties of this chart too. The window of another chart stays open. */
  const clearTransientDrawingUi = () => {
    clearDrawingSelectionAndMenus();
    if (ownsDrawingProperties) closeDrawingProperties();
  };

  useEffect(() => {
    scannerPatternMapRef.current = scannerPatternMap;
  }, [scannerPatternMap]);

  const runForChart = <T,>(action: () => T): T => {
    if (tabId && tabId !== activeChartTabId) {
      activateChartTab(tabId);
    }
    return action();
  };

  const deleteDrawingOrScannerOverlay = (drawingId: string | null) => {
    if (isScannerOverlayDrawingId(drawingId)) {
      clearScannerChartOverlay();
      clearTransientDrawingUi();
      return;
    }
    const drawing = drawings.find((item) => item.id === drawingId);
    if (!drawing || drawing.locked) {
      return;
    }
    deleteSelectedDrawing();
  };

  const cloneDrawing = (drawingId: string) => {
    const drawing = drawings.find((item) => item.id === drawingId);
    const clone = drawing && engineRef.current?.shiftedCopy(drawing);
    if (!clone) return;
    addDrawing(clone, tabId ?? undefined, { label: `clone ${getDrawingToolLabel(clone.kind)}` });
    selectDrawing(clone.id, tabId ?? undefined);
  };

  const paletteOpenings = useRef(0);
  /** A change that the bar makes to the selected drawing: the same change as OK in Drawing Properties. */
  const restyleDrawing = (drawing: ChartDrawing, patch: Partial<Pick<ChartDrawing, 'color' | 'lineWidth' | 'lineStyle'>>) => {
    if (patch.color === drawing.color) return;
    const form = createDrawingPropertiesState(drawing);
    const result = applyDrawingPropertiesToDrawing(drawing, form, { ...form, ...patch, lineWidth: String(patch.lineWidth ?? form.lineWidth) }, bars, barCalendarForExchange(instrument?.exchange, timeframe));
    // The colors that are tried while the palette is open are one step of Undo.
    if ('drawing' in result) {
      updateDrawing(result.drawing, tabId ?? undefined, 'color' in patch ? { mergeKey: `bar-color:${paletteOpenings.current}` } : undefined);
    }
    // After a choice from a list the keys belong to the chart again. The colors stay open for another try.
    if (!('color' in patch)) chartViewportRef.current?.focus({ preventScroll: true });
  };

  // A drawing that is not on the chart is not selected either, or Delete would take off one that nobody sees.
  const selectedIsUnseen = drawings.some((drawing) =>
    drawing.id === selectedDrawingId && (drawingsHidden || !isDrawingVisibleOnTimeframe(drawing, timeframe)));
  useEffect(() => {
    if (selectedIsUnseen) selectDrawing(null, tabId ?? undefined);
  }, [selectedIsUnseen, selectDrawing, tabId]);

  // The keys belong to the chart again when the text field, Drawing Properties or the scale settings close. A window
  // that was opened from a menu cannot give them back itself: the menu is gone. The button of the scale settings keeps
  // the focus after its click, and Delete would do nothing there.
  const takesKeys = drawingProperties !== null || inlineTextEditor !== null || chartSettingsOpen;
  const tookKeys = useRef(false);
  useEffect(() => {
    if (tookKeys.current && !takesKeys && chartTakesKeysBack(document.activeElement, document.body, scaleSettingsButtonRef.current)) {
      chartViewportRef.current?.focus({ preventScroll: true });
    }
    tookKeys.current = takesKeys;
  }, [takesKeys]);

  const isPointing = activeDrawingTool === 'cursor' || activeDrawingTool === 'crosshair';
  const barDrawing =
    drawingBarVisible && isPointing && !drawingsHidden && !drawingProperties && !inlineTextEditor && (!tabId || tabId === activeChartTabId)
      ? drawings.find((drawing) => drawing.id === selectedDrawingId && isDrawingVisibleOnTimeframe(drawing, timeframe)) ?? null
      : null;

  const createAlertForDrawing = async (drawingId: string) => {
    if (!instrument) {
      addToast('Load a chart symbol before creating a drawing alert.', 'error', 'Alerts');
      return;
    }
    const drawing = drawings.find((candidate) => candidate.id === drawingId);
    if (!drawing || !isDrawingAlertSupported(drawing)) {
      addToast('Drawing alerts are available for horizontal lines, trendlines, and rays in the price pane.', 'error', 'Alerts');
      return;
    }
    // IEOD-01 I7: a sloped line is read against daily bars when alerts are
    // checked, so its alert is made on a daily or longer chart.
    const drawingAlertRefusal = alertRefusalOnTimeframe(timeframe, { kind: 'drawing', drawing });
    if (drawingAlertRefusal) {
      addToast(drawingAlertRefusal, 'warning', 'Alerts');
      return;
    }

    const nextRule = createDrawingAlertRule(instrument, drawing, toAlertBars(instrument.symbol, bars), isOnLogScale(drawing, { logScale }));
    if (!nextRule) {
      addToast('Drawing alert could not be created for this drawing.', 'error', 'Alerts');
      return;
    }

    try {
      const settings = await readAppSettings();
      const existingRule = settings.eodAlertRules.find(
        (rule) =>
          rule.conditionType === 'drawing' &&
          rule.drawingId === drawing.id &&
          rule.exchange === instrument.exchange &&
          rule.symbol === instrument.symbol &&
          rule.drawingStatus !== 'missing',
      );
      if (existingRule) {
        addToast('Drawing alert already exists for this drawing.', 'error', 'Alerts');
        return;
      }
      await writeAppSettings({
        ...settings,
        eodAlertRules: [...settings.eodAlertRules, nextRule],
      });
      addToast('Drawing alert created.', 'success', 'Alerts');
    } catch (error) {
      addToast(error instanceof Error ? error.message : 'Failed to create drawing alert.', 'error', 'Alerts');
    }
  };

  const createAlertForIndicator = async (indicatorId: string) => {
    if (!instrument) {
      addToast('Load a chart symbol before creating an indicator alert.', 'error', 'Alerts');
      return;
    }
    const indicator = overlays.find((candidate) => candidate.id === indicatorId);
    if (!indicator) {
      addToast('Indicator was not found on this chart.', 'error', 'Alerts');
      return;
    }
    // IEOD-01 I7: an indicator alert is checked on daily bars, not on the
    // intraday bars this chart shows.
    const indicatorAlertRefusal = alertRefusalOnTimeframe(timeframe, { kind: 'indicator' });
    if (indicatorAlertRefusal) {
      addToast(indicatorAlertRefusal, 'warning', 'Alerts');
      return;
    }

    const unsupportedSource = getIndicatorAlertSourceUnsupportedReason(indicator);
    if (unsupportedSource) {
      addToast(unsupportedSource, 'error', 'Alerts');
      return;
    }

    const nextRule = createIndicatorAlertRule(instrument, indicator);
    if (!nextRule) {
      addToast('This indicator does not expose an alert preset yet.', 'error', 'Alerts');
      return;
    }

    try {
      const settings = await readAppSettings();
      const existingRule = settings.eodAlertRules.find(
        (rule) =>
          rule.conditionType === 'indicator' &&
          rule.exchange === instrument.exchange &&
          rule.symbol === instrument.symbol &&
          rule.indicatorLeft === nextRule.indicatorLeft &&
          (rule.indicatorRight ?? null) === (nextRule.indicatorRight ?? null) &&
          rule.indicatorOperator === nextRule.indicatorOperator &&
          (rule.indicatorValue ?? null) === (nextRule.indicatorValue ?? null),
      );
      if (existingRule) {
        addToast('Indicator alert already exists for this chart.', 'error', 'Alerts');
        return;
      }
      await writeAppSettings({
        ...settings,
        eodAlertRules: [...settings.eodAlertRules, nextRule],
      });
      addToast('Indicator alert created.', 'success', 'Alerts');
    } catch (error) {
      addToast(error instanceof Error ? error.message : 'Failed to create indicator alert.', 'error', 'Alerts');
    }
  };

  const captureChartScreenshotWithLegend = (engine: ChartEngine): HTMLCanvasElement => {
    const screenshot = engine.captureScreenshot();
    const cssWidth = containerRef.current?.clientWidth ?? screenshot.width;
    drawScreenshotPriceLegend(screenshot, {
      layout,
      cssWidth,
      snapshot: buildChartPriceLegendSnapshot({
        instrument,
        instrumentName: instrumentMeta?.name ?? null,
        timeframe,
        chartType,
        renkoSettings,
        bars,
        viewport,
        compareOverlays,
        overlays: chartOverlays,
        hoverBarIndex: legendBarIndex,
        showPriceSummary,
      }),
      secondaryLegendExpanded: priceLegendExpanded,
    });
    return screenshot;
  };

  const saveChartScreenshot = async () => {
    const engine = engineRef.current;
    if (!engine) {
      addToast('The chart is not ready to capture yet.', 'warning', 'Screenshot');
      return;
    }

    const fileName = buildChartScreenshotFileName(instrument, timeframe);
    const screenshot = captureChartScreenshotWithLegend(engine);
    const api = getDesktopApi();
    if (!api) {
      downloadCanvasPng(screenshot, fileName);
      addToast('Chart screenshot download started.', 'success', 'Screenshot');
      return;
    }

    try {
      const result = await api.saveChartImage({
        title: 'Save Chart Screenshot',
        suggestedFileName: fileName,
        pngBase64: pngBase64FromCanvas(screenshot),
      });
      if (result.success && result.filePath) {
        addToast(`Chart screenshot saved to ${result.filePath}.`, 'success', 'Screenshot');
      } else {
        addToast('Chart screenshot save cancelled.', 'info', 'Screenshot');
      }
    } catch (error) {
      addToast(error instanceof Error ? error.message : 'Failed to save chart screenshot.', 'error', 'Screenshot');
    }
  };

  const copyChartScreenshot = async () => {
    const engine = engineRef.current;
    if (!engine) {
      addToast('The chart is not ready to capture yet.', 'warning', 'Screenshot');
      return;
    }

    try {
      await copyCanvasPngToClipboard(captureChartScreenshotWithLegend(engine));
      addToast('Chart screenshot copied to the clipboard.', 'success', 'Screenshot');
    } catch (error) {
      addToast(error instanceof Error ? error.message : 'Failed to copy chart screenshot.', 'error', 'Screenshot');
    }
  };

  const discardNewInlineTextDrawing = (drawingId: string) => {
    selectDrawing(drawingId);
    deleteSelectedDrawing({ mergeKey: newTextStepKey(drawingId) });
  };

  const finishInlineTextEditor = (editor: InlineTextEditorState) => {
    const text = editor.text.trim();
    const drawing = drawings.find((candidate) => candidate.id === editor.drawingId);
    if (!drawing || drawing.kind !== 'text') {
      setInlineTextEditor(null);
      return;
    }

    if (!text) {
      if (editor.isNew) {
        discardNewInlineTextDrawing(editor.drawingId);
      }
      setInlineTextEditor(null);
      return;
    }

    updateDrawing({ ...drawing, text }, undefined, editor.isNew ? { mergeKey: newTextStepKey(drawing.id) } : undefined);
    selectDrawing(drawing.id);
    setInlineTextEditor(null);
  };

  const cancelInlineTextEditor = (editor: InlineTextEditorState) => {
    inlineTextEditorCancelledRef.current = true;
    if (editor.isNew) {
      discardNewInlineTextDrawing(editor.drawingId);
    }
    setInlineTextEditor(null);
  };

  useLayoutEffect(() => {
    if (!inlineTextEditor) {
      return;
    }

    inlineTextEditorCancelledRef.current = false;
    const input = inlineTextInputRef.current;
    input?.focus();
    if (!inlineTextEditor.isNew) {
      input?.select();
    }
    // Only when the field opens. At every letter it would select the text again, and the next letter would replace it.
  }, [inlineTextEditor?.drawingId]);

  useEffect(() => {
    if (
      !chartScreenshotRequest ||
      chartScreenshotRequest.requestCount === handledScreenshotRequestRef.current ||
      tabId !== activeChartTabId
    ) {
      return;
    }

    handledScreenshotRequestRef.current = chartScreenshotRequest.requestCount;
    if (chartScreenshotRequest.action === 'save') {
      void saveChartScreenshot();
      return;
    }
    void copyChartScreenshot();
  }, [activeChartTabId, chartScreenshotRequest, tabId]);

  latestViewportRef.current = viewport;
  latestBarsRef.current = bars;

  const togglePrimaryDrawingTool = (tool: Extract<DrawingTool, 'hline' | 'vline' | 'trendline'>) => {
    if (activeDrawingTool === tool) releaseDrawingTool();
    else setDrawingTool(tool);
    clearDrawingSelectionAndMenus();
  };

  useEffect(() => {
    let active = true;
    let receivedSettingsChange = false;

    const applyGannPluginSetting = (settings: AppSettings) => {
      if (!active) {
        return;
      }
      setGannPluginEnabled(isGannPriceTimeEnabled(settings.pluginEnabled));
    };

    const unsubscribe = subscribeAppSettingsChanges((settings) => {
      receivedSettingsChange = true;
      applyGannPluginSetting(settings);
    });
    void readAppSettings()
      .then((settings) => {
        if (!receivedSettingsChange) applyGannPluginSetting(settings);
      })
      .catch(() => {
        if (active && !receivedSettingsChange) {
          setGannPluginEnabled(false);
        }
      });

    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (!containerRef.current) {
      return;
    }

    const engine = new ChartEngine(containerRef.current, {
      volumePct: DEFAULT_VOLUME_PCT,
      // Known from the start: a view with more free bars than the engine allows would be moved.
      futureMarginMode,
      timeframe,
      chartType,
      leftAxisWidth: showLeftAxis ? SHARED_AXIS_WIDTH : 0,
      theme: chartTheme,
      visualSettings,
    });
    engineRef.current = engine;
    engine.setCanvasPriceLegendEnabled(false);
    setAxisWidth(engine.getAxisWidth());
    // The charts that follow this one lose the line when the pointer leaves it, or when it is closed.
    const releaseSyncedCrosshair = () => {
      if (useUiStore.getState().syncedCrosshair?.tabId === tabId) setSyncedCrosshair(null);
    };
    const offEvents = engine.on((event) => {
      if (event.type === 'crosshairMove') {
        const nextLegendBarIndex =
          event.crosshair?.visible && typeof event.crosshair.barIndex === 'number' && event.crosshair.barIndex >= 0
            ? event.crosshair.barIndex
            : null;
        setLegendBarIndex((current) => (current === nextLegendBarIndex ? current : nextLegendBarIndex));
        crosshairDataPanelRef.current?.update(event.crosshair);
        const nextHoverBar = event.crosshair?.visible ? event.crosshair.bar ?? null : null;
        const nextDate = nextHoverBar?.date ?? null;
        if (latestHoverBarDateRef.current !== nextDate) {
          latestHoverBarDateRef.current = nextDate;
          setHoverBar(nextHoverBar, tabId ?? undefined);
          const chartState = useChartStore.getState();
          const crosshairLinked = chartGroupLinkIsOn(chartState.chartGroups, tabId ?? chartState.activeChartTabId, 'crosshair');
          const time = nextHoverBar && crosshairLinked ? crosshairTimeOfBar(nextHoverBar) : null;
          if (time) setSyncedCrosshair({ ...time, tabId });
          else releaseSyncedCrosshair();
        }
      }
      if (event.type === 'viewportChange' && event.viewport) {
        recordEngineEmittedViewport(recentEngineViewportsRef.current, event.viewport);
        syncViewport(event.viewport, tabId ?? undefined);
      }
      if (event.type === 'axisWidthChange' && typeof event.axisWidth === 'number') {
        setAxisWidth(event.axisWidth);
      }
      if (event.type === 'drawingComplete' && event.drawing) {
        addDrawing(
          event.drawing,
          tabId ?? undefined,
          event.drawing.kind === 'text' ? { mergeKey: newTextStepKey(event.drawing.id) } : undefined,
        );
        if (!useUiStore.getState().keepDrawing) releaseDrawingTool();
        showNewDrawings();
        if (event.drawing.kind === 'text') {
          const pointer = latestChartPointerRef.current ?? { x: 12, y: 28 };
          selectDrawing(event.drawing.id, tabId ?? undefined);
          setInlineTextEditor({
            drawingId: event.drawing.id,
            text: '',
            isNew: true,
            x: pointer.x,
            y: pointer.y,
          });
        }
      }
      if (event.type === 'drawingUpdate' && event.drawing) {
        const preview = drawingPreviewRef.current;
        const dragged = event.drawing;
        const moved = preview?.stored.id === dragged.id ? savedAfterDrag(preview.stored, preview.shown, dragged) : dragged;
        if (preview?.stored.id === dragged.id) {
          setDrawingProperties((edited) => (edited?.drawingId === dragged.id ? withDraggedPlace(edited, preview.shown, dragged) : edited));
        }
        updateDrawing(moved, tabId ?? undefined, { mergeKey: `drag:${event.dragId}`, verb: 'move' });
      }
      if (event.type === 'drawingSelect') {
        // A mark of a backtest is only there to look at.
        if (isBacktestMarkId(event.drawingId)) {
          engine.setSelectedDrawingId(null);
          selectDrawing(null, tabId ?? undefined);
          return;
        }
        if (isScannerPatternMapMarkerDrawingId(event.drawingId)) {
          const map = scannerPatternMapRef.current;
          const cluster = map
            ? clusterScannerPatternMapEntries(map.entries).find((candidate) => candidate.id === event.drawingId)
            : null;
          const entry = cluster ? map?.entries.find((candidate) => candidate.id === cluster.representativeId) : null;
          if (entry) {
            selectScannerPatternMapEntry(entry.id);
            const entryBarIndex = findBarIndexOnOrAfter(latestBarsRef.current, entry.date);
            if (entryBarIndex >= 0) {
              const visibleSpan = Math.max(20, Math.round(latestViewportRef.current.endIndex - latestViewportRef.current.startIndex));
              scrollToViewportStart(Math.max(0, entryBarIndex - Math.floor(visibleSpan / 2)), tabId ?? undefined);
            }
            showScannerChartOverlay({
              id: `scanner-map-selection:${entry.id}:${Date.now()}`,
              instrument: entry.instrument,
              date: entry.date,
              scannerName: entry.scannerName,
              scannerId: entry.scannerId,
              ...(entry.priceBasis !== undefined ? { priceBasis: entry.priceBasis } : {}),
              ...(entry.databasePath !== undefined ? { databasePath: entry.databasePath } : {}),
              contextBars: entry.contextBars ?? 260,
              ...(entry.sourceBars !== undefined ? { sourceBars: entry.sourceBars } : {}),
              ...(entry.timeframe !== undefined ? { timeframe: entry.timeframe } : {}),
              direction: entry.direction,
              score: entry.score,
              ...(entry.lifecycleStage ? { lifecycleStage: entry.lifecycleStage } : {}),
              ...(typeof entry.breakoutDistancePct === 'number' ? { breakoutDistancePct: entry.breakoutDistancePct } : {}),
              ...(map?.targetDisplay !== undefined ? { targetDisplay: map.targetDisplay } : {}),
              ...(map?.drawingOptions !== undefined ? { drawingOptions: map.drawingOptions } : {}),
              levels: entry.levels,
              geometry: entry.geometry,
              editable: entry.editable,
            });
          }
          selectDrawing(null, tabId ?? undefined);
          return;
        }
        selectDrawing(event.drawingId ?? null, tabId ?? undefined);
      }
      if (event.type === 'paneScaleChange' && event.paneId) {
        setPaneScaleOverride(event.paneId, event.paneScaleRange ?? null, tabId ?? undefined);
      }
    });
    const offDrawingActivity = registerDrawingActivity(() => engine.isDrawingInProgress());
    engine.mount();
    engine.setNewDrawingStyler(withMyDefaultStyle);
    setDisplayEngine(engine);

    return () => {
      offEvents();
      releaseSyncedCrosshair();
      offDrawingActivity();
      engine.unmount();
      engineRef.current = null;
      setDisplayEngine(null);
    };
  }, [addDrawing, scrollToViewportStart, selectDrawing, selectScannerPatternMapEntry, releaseDrawingTool, setHoverBar, setPaneScaleOverride, setSyncedCrosshair, showScannerChartOverlay, syncViewport, tabId, updateDrawing]);

  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.setSymbol(instrument);
    engine.setBarCalendarSource(() => barCalendarForExchange(instrument?.exchange));
    engine.loadBars(bars);
    recentEngineViewportsRef.current.length = 0;
    engine.setViewport(latestViewportRef.current);
  }, [instrument, bars]);

  useEffect(() => {
    engineRef.current?.setDrawings(renderDrawings);
  }, [renderDrawings]);

  useEffect(() => {
    engineRef.current?.setOverlays(chartOverlays);
  }, [chartOverlays]);

  useEffect(() => {
    engineRef.current?.setEvents(visibleEvents);
  }, [visibleEvents]);

  useEffect(() => {
    engineRef.current?.setCompareOverlays(compareOverlays);
  }, [compareOverlays]);

  // These two are the same for every tab, so a new engine (another tab, a restored workspace) must be told them again.
  useEffect(() => {
    if (!displayEngine) return;
    displayEngine.setVolumeProfileConfig({ enabled: volumeProfileEnabled, bucketCount: 24, alignment: 'right' });
    displayEngine.setSignalRules(signalRules);
  }, [displayEngine, volumeProfileEnabled, signalRules]);

  // Gann Price-Time overlay — registered as a canvas callback on the engine
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine || !gannPluginEnabled || bars.length === 0) {
      engineRef.current?.setGannOverlayCallback(null);
      return;
    }

    const setup = computeGannSetup(bars);
    if (!setup) {
      engine.setGannOverlayCallback(null);
      return;
    }

    engine.setGannOverlayCallback((ctx, scaleX, priceScaleY, width, height) => {
      renderGannOverlay(
        ctx,
        setup,
        { timeToX: (i) => scaleX.toPixel(i), priceToY: (p) => priceScaleY.toPixel(p) },
        DEFAULT_GANN_OPTIONS,
        width,
        height,
      );
    });

    return () => {
      engineRef.current?.setGannOverlayCallback(null);
    };
  }, [bars, gannPluginEnabled]);

  useEffect(() => {
    const engine = engineRef.current;
    if (!engine || bars.length === 0) {
      engineRef.current?.unregisterPluginOverlay('__external_plugins__');
      return;
    }
    const syncOverlay = () => {
      const overlays = pluginHost.listChartOverlays();
      if (overlays.length === 0) {
        engine.unregisterPluginOverlay('__external_plugins__');
        return;
      }
      engine.registerPluginOverlay('__external_plugins__', (ctx, scaleX, priceScaleY, width, height) => {
        const mapper = { timeToX: (i: number) => scaleX.toPixel(i), priceToY: (p: number) => priceScaleY.toPixel(p) };
        for (const ov of overlays) {
          ctx.save();
          try {
            ov.render(ctx, bars, mapper, width, height);
          } finally {
            ctx.restore();
          }
        }
      });
    };
    syncOverlay();
    const unsub = pluginHost.subscribe(syncOverlay);
    return () => {
      unsub();
      engineRef.current?.unregisterPluginOverlay('__external_plugins__');
    };
  }, [bars]);

  // True while this chart may show the line of another chart's crosshair.
  const followsCrosshairRef = useRef(false);
  useEffect(() => {
    if (!crosshairLinkedChartIds) {
      // The link was switched off: the last followed line goes away with it.
      if (followsCrosshairRef.current) engineRef.current?.setSyncedCrosshairBarIndex(null);
      followsCrosshairRef.current = false;
      return;
    }
    if (!bars.length) {
      return;
    }
    // UX-28: the crosshair of another chart is followed without drawing this chart's React tree
    // again. Only the line of the crosshair moves, through the engine.
    const follow = (synced: ReturnType<typeof useUiStore.getState>['syncedCrosshair']) => {
      if (!engineRef.current) return;
      const step = nextLinkedCrosshairStep(synced, {
        tabId, linkedChartIds: crosshairLinkedChartIds, bars, follows: followsCrosshairRef.current,
      });
      followsCrosshairRef.current = step.follows;
      if (step.barIndex !== undefined) engineRef.current.setSyncedCrosshairBarIndex(step.barIndex);
    };
    follow(useUiStore.getState().syncedCrosshair);
    return useUiStore.subscribe((state, previous) => {
      if (state.syncedCrosshair !== previous.syncedCrosshair) follow(state.syncedCrosshair);
    });
  }, [crosshairLinkedChartIds, bars, tabId]);

  useEffect(() => {
    if (
      !scannerChartOverlay?.editable ||
      scannerChartOverlay.geometry?.family !== 'range' ||
      !instrument ||
      bars.length === 0 ||
      (tabId && tabId !== activeChartTabId) ||
      promotedScannerOverlayIdRef.current === scannerChartOverlay.id
    ) {
      return;
    }

    const editableDrawings = buildScannerOverlayDrawings(scannerChartOverlay, instrument, bars, { editable: true });
    if (!editableDrawings.length) {
      return;
    }

    promotedScannerOverlayIdRef.current = scannerChartOverlay.id;
    showNewDrawings();
    addDrawings(editableDrawings, undefined, { label: `add ${scannerChartOverlay.scannerName}` });
    selectDrawing(editableDrawings.find((drawing) => drawing.kind === 'rect')?.id ?? editableDrawings[0].id);
    releaseDrawingTool();
    clearScannerChartOverlay();
    addToast(`${scannerChartOverlay.scannerName} added as editable drawings.`, 'success', 'Scanner');
  }, [
    activeChartTabId,
    addDrawings,
    addToast,
    bars,
    clearScannerChartOverlay,
    instrument,
    scannerChartOverlay,
    selectDrawing,
    releaseDrawingTool,
    tabId,
  ]);

  // The title line stays with the bar under the pointer while live prices come in. Before the
  // browser draws, so that the newest bar is not in the title for a moment.
  const shownChartKey = `${instrument?.exchange}:${instrument?.symbol}|${timeframe}|${chartType}`;
  const shownChartRef = useRef<ShownChart>({ key: shownChartKey, bars, startIndex: viewport.startIndex });
  useLayoutEffect(() => {
    const before = shownChartRef.current;
    const now = { key: shownChartKey, bars, startIndex: viewport.startIndex };
    shownChartRef.current = now;
    setLegendBarIndex((current) => hoveredBarAfterNewBars(current, before, now));
  }, [shownChartKey, bars, viewport.startIndex]);

  useEffect(() => {
    if (consumeMatchingEngineViewportEcho(recentEngineViewportsRef.current, viewport)) {
      return;
    }
    engineRef.current?.setViewport(viewport);
  }, [viewport.startIndex, viewport.endIndex]);

  // Also for each new engine: the crosshair stays chosen when the tab changes.
  useEffect(() => {
    displayEngine?.setDrawingTool(activeDrawingTool);
  }, [displayEngine, activeDrawingTool]);

  useEffect(() => {
    engineRef.current?.setSelectedDrawingId(selectedDrawingId);
  }, [selectedDrawingId]);

  useEffect(() => {
    engineRef.current?.setIndicatorPaneHeights(indicatorPaneHeights);
  }, [indicatorPaneHeights]);

  useEffect(() => {
    engineRef.current?.setCollapsedIndicatorPanes(collapsedIndicatorPanes);
  }, [collapsedIndicatorPanes]);

  useEffect(() => {
    engineRef.current?.setPaneScaleOverrides(paneScaleOverrides);
  }, [paneScaleOverrides]);

  useChartDisplaySync(displayEngine, {
    theme: chartTheme,
    visualSettings,
    timeframe,
    chartType,
    showVolume,
    logScale,
    invertPriceScale,
    valueLabelSettings,
    showLeftAxis,
    futureMarginMode,
    magnetEnabled,
    magnetStrength,
    barCompression,
    rustIndicators,
  });

  useEffect(() => {
    setChartSettingsOpen(false);
    setChartSettingsDialogOpen(false);
  }, [instrument?.exchange, instrument?.symbol]);

  useEffect(() => {
    if (!chartViewportRef.current) {
      return;
    }

    const updateSize = () => {
      const rect = chartViewportRef.current?.getBoundingClientRect();
      if (!rect) {
        return;
      }
      setViewportSize({ width: rect.width, height: rect.height });
    };

    updateSize();
    const observer = new ResizeObserver(() => updateSize());
    observer.observe(chartViewportRef.current);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const track = scrollbarTrackRef.current;
    if (!track) {
      return;
    }

    const updateSize = () => {
      setScrollbarViewportWidth(scrollbarTrackRef.current?.clientWidth ?? 0);
    };

    updateSize();
    const observer = new ResizeObserver(() => updateSize());
    observer.observe(track);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    return () => {
      scrollbarDragRef.current = null;
      recentEngineViewportsRef.current.length = 0;
    };
  }, []);

  useEffect(() => {
    if (
      drawingContextMenu &&
      !isScannerOverlayDrawingId(drawingContextMenu.drawingId) &&
      !drawings.some((drawing) => drawing.id === drawingContextMenu.drawingId)
    ) {
      setDrawingContextMenu(null);
    }
  }, [drawings, drawingContextMenu]);

  useEffect(() => {
    if (drawingContextMenu && selectedDrawingId !== drawingContextMenu.drawingId) {
      setDrawingContextMenu(null);
    }
  }, [drawingContextMenu, selectedDrawingId]);

  useEffect(() => {
    if (!drawingContextMenu) {
      return;
    }

    const handlePointerDown = () => setDrawingContextMenu(null);
    window.addEventListener('mousedown', handlePointerDown);
    return () => window.removeEventListener('mousedown', handlePointerDown);
  }, [drawingContextMenu]);

  useEffect(() => {
    if (!chartContextMenu) {
      return;
    }

    const handlePointerDown = () => setChartContextMenu(null);
    window.addEventListener('mousedown', handlePointerDown);
    return () => window.removeEventListener('mousedown', handlePointerDown);
  }, [chartContextMenu]);

  useEffect(() => {
    const openedDrawing = ownsDrawingProperties
      ? drawings.find((item) => item.id === drawingPropertiesDrawingId)
      : undefined;
    if (!openedDrawing) {
      openedDrawingPropertiesRef.current = null;
      setDrawingProperties(null);
      if (ownsDrawingProperties) closeDrawingProperties();
      return;
    }

    const latest = createDrawingPropertiesState(openedDrawing);
    const opened = openedDrawingPropertiesRef.current;
    openedDrawingPropertiesRef.current = latest;
    // A new candle makes a new list of drawings. What was typed so far must outlive that.
    setDrawingProperties((edited) =>
      edited && opened?.drawingId === latest.drawingId ? mergeDrawingPropertiesEdits(opened, edited, latest) : latest);
  }, [closeDrawingProperties, drawingPropertiesDrawingId, drawings, ownsDrawingProperties]);

  useEffect(() => {
    if (!ownsDrawingProperties) return undefined;
    raiseOpenWindow(drawingPropertiesWindowId(tabId ?? 'main'));
    // The window goes with its chart: another tab, or another layout, does not bring it back later.
    return () => {
      const ui = useUiStore.getState();
      if (
        ui.drawingPropertiesDrawingId === drawingPropertiesDrawingId &&
        ui.drawingPropertiesTabId === drawingPropertiesTabId &&
        ui.drawingPropertiesOpenCount === drawingPropertiesOpenCount
      ) {
        ui.closeDrawingProperties();
      }
    };
  }, [drawingPropertiesDrawingId, drawingPropertiesOpenCount, drawingPropertiesTabId, ownsDrawingProperties, tabId]);

  const applyDrawingProperties = () => {
    const drawing = drawings.find((item) => item.id === drawingProperties?.drawingId);
    const opened = openedDrawingPropertiesRef.current;
    if (!drawingProperties || !drawing || !opened) {
      closeDrawingProperties();
      return;
    }
    const result = applyDrawingPropertiesToDrawing(drawing, opened, drawingProperties, bars, barCalendarForExchange(instrument?.exchange, timeframe));
    if ('error' in result) {
      addToast(result.error, 'warning', 'Drawing Properties');
      return;
    }
    updateDrawing(result.drawing, tabId ?? undefined);
    closeDrawingProperties();
  };

  const toggleIndicatorVisibility = (indicatorId: string, visible: boolean) => {
    const indicator = overlays.find((o) => o.id === indicatorId);
    if (indicator) {
      updateIndicator({ ...indicator, visible });
      // The eye shows what the open settings show, so a Visible that waits there for OK changes too.
      if (paneSettingsOnShownTab && paneSettingsTarget?.indicatorId === indicatorId) paneSettingsSetVisibleRef.current?.(visible);
    }
  };

  // Every step of a drag starts from the heights on the screen when the button went down.
  const dragPaneFromHere = (paneId: string, delta: number) =>
    dragPaneEdge(layout, paneIndicators.map((indicator) => indicator.id), indicatorPaneHeights, collapsedIndicatorPanes, paneId, delta);

  const startPaneSeparatorResize = (paneId: string, startY: number) => {
    const startTop = layout.paneTops[paneIndicators.findIndex((indicator) => indicator.id === paneId)];
    if (startTop === undefined) return;

    let lastDelta = 0;
    const onMove = (moveEvent: MouseEvent) => {
      const drag = dragPaneFromHere(paneId, moveEvent.clientY - startY);
      if (!drag || drag.delta === lastDelta) return;
      lastDelta = drag.delta;
      setIndicatorPaneHeights(drag.heights, tabId ?? undefined);
      setResizeGhostY(startTop + drag.delta);
    };
    const onUp = () => {
      setResizeGhostY(null);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };

    setResizeGhostY(startTop);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const { text: typedTimeframe, take: takeTypedTimeframe } = useTypedTimeframe(setTimeframe);

  const handleChartKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if ((tabId !== null && tabId !== activeChartTabId) || !shouldHandleChartViewportShortcut(event)) {
        return;
      }

      if (!event.metaKey && !event.ctrlKey && !event.altKey) {
        // UX-10: a digit starts a typed time frame, and the keys belong to it until Enter or Escape.
        if (takeTypedTimeframe(event.key)) {
          event.preventDefault();
          return;
        }
        const requestedTimeframe = chartTimeframeForShortcut(event.key);
        if (requestedTimeframe) {
          event.preventDefault();
          setTimeframe(requestedTimeframe);
          return;
        }
        const lowerKey = event.key.toLowerCase();
        if (lowerKey === 'x') {
          event.preventDefault();
          setDrawingTool(activeDrawingTool === 'crosshair' ? 'cursor' : 'crosshair');
          clearDrawingSelectionAndMenus();
          return;
        }
        if (lowerKey === 'h') {
          event.preventDefault();
          togglePrimaryDrawingTool('hline');
          return;
        }
        if (lowerKey === 'v') {
          event.preventDefault();
          togglePrimaryDrawingTool('vline');
          return;
        }
        if (lowerKey === 'l') {
          event.preventDefault();
          togglePrimaryDrawingTool('trendline');
          return;
        }
        if (lowerKey === 'c') {
          event.preventDefault();
          setDrawingTool('cursor');
          clearDrawingSelectionAndMenus();
          return;
        }
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        navigateSymbol('prev');
        return;
      }
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        navigateSymbol('next');
        return;
      }
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        nudgeViewport(-Math.max(1, Math.round(visibleSpan * 0.15)));
        return;
      }
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        nudgeViewport(Math.max(1, Math.round(visibleSpan * 0.15)));
        return;
      }
      if (event.key === '+' || event.key === '=') {
        event.preventDefault();
        zoomViewportByFactor(ZOOM_BUTTON_STEP);
        return;
      }
      if (event.key === '-') {
        event.preventDefault();
        zoomViewportByFactor(1 / ZOOM_BUTTON_STEP);
        return;
      }
      if (event.key === '0' || event.key === 'Home') {
        event.preventDefault();
        resetViewport();
        return;
      }
      if (event.key === 'End') {
        event.preventDefault();
        scrollToViewportStart(maxScrollStart);
        return;
      }
      if (event.key === 'Delete' || event.key === 'Backspace') {
        event.preventDefault();
        if (event.shiftKey) {
          if (drawingsHidden) {
            addToast('The drawings are hidden. Show them again before you clear them.', 'info', 'Drawings');
            return;
          }
          clearDrawings();
          if (scannerChartOverlay) {
            clearScannerChartOverlay();
            clearTransientDrawingUi();
          }
          return;
        }
        if (selectedDrawingId) {
          deleteDrawingOrScannerOverlay(selectedDrawingId);
        }
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        // Review item 8: with the chart focused, this handler takes Escape before the Auto Draw
        // panel's own listener sees it, so it closes the preview here. While a drawing tool is
        // picked, Escape only puts that tool down, as before, and the preview stays.
        if (autoDrawPreviewForTab && (activeDrawingTool === 'cursor' || activeDrawingTool === 'crosshair')) {
          clearAutoDrawPreview();
        }
        // From a drawing tool back to the cursor or the crosshair; from the crosshair to the cursor.
        if (activeDrawingTool === 'crosshair') setDrawingTool('cursor');
        else releaseDrawingTool();
        clearTransientDrawingUi();
        return;
      }
    },
    [
      tabId,
      activeChartTabId,
      autoDrawPreviewForTab,
      clearAutoDrawPreview,
      takeTypedTimeframe,
      setTimeframe,
      activeDrawingTool,
      releaseDrawingTool,
      setDrawingTool,
      clearDrawingSelectionAndMenus,
      clearTransientDrawingUi,
      togglePrimaryDrawingTool,
      navigateSymbol,
      nudgeViewport,
      visibleSpan,
      zoomViewportByFactor,
      resetViewport,
      scrollToViewportStart,
      maxScrollStart,
      clearDrawings,
      drawingsHidden,
      addToast,
      scannerChartOverlay,
      clearScannerChartOverlay,
      selectedDrawingId,
      deleteDrawingOrScannerOverlay,
    ],
  );

  return (
    <div style={chartWrapStyle}>
      <div
        ref={chartViewportRef}
        style={{
          ...chartViewportStyle,
          borderColor: dropActive ? 'var(--accent)' : 'var(--border)',
          boxShadow: dropActive ? 'inset 0 0 0 1px var(--accent)' : 'none',
        }}
        onDragOver={(event) => {
          if (
            event.dataTransfer.types.includes('application/x-eod-indicator-preset') ||
            event.dataTransfer.types.includes('application/x-eod-indicator-kind')
          ) {
            event.preventDefault();
            setDropActive(true);
          }
        }}
        onDragLeave={() => setDropActive(false)}
        onContextMenu={(event) => {
          event.preventDefault();
          const rect = chartViewportRef.current?.getBoundingClientRect();
          if (!rect) {
            return;
          }

          const localX = event.clientX - rect.left;
          const localY = event.clientY - rect.top;
          if (isWithinPriceScaleZone(localX, localY, rect.width, layout.priceHeight, layout.axisWidth, layout.leftAxisWidth)) {
            setDrawingContextMenu(null);
            const side = (layout.leftAxisWidth > 0 && localX <= layout.leftAxisWidth) ? 'left' : 'right';
            const offset = (side === 'left' ? layout.leftAxisWidth : layout.axisWidth) + 8;
            const availableDown = layout.priceHeight - localY;
            const availableUp = localY;
            const openUp = availableDown < 380 && availableUp > availableDown;

            if (openUp) {
              setAxisSettingsAnchorBottom(Math.max(PRICE_AXIS_HEADER_HEIGHT + 4, rect.height - localY));
              setAxisSettingsAnchorTop(0);
              setAxisSettingsDirection('up');
            } else {
              setAxisSettingsAnchorTop(clampAxisSettingsTop(localY, layout.priceHeight));
              setAxisSettingsAnchorBottom(null);
              setAxisSettingsDirection('down');
            }
            setAxisSettingsAnchorOffset(offset);
            setSettingsSide(side);
            setChartSettingsOpen(true);
            return;
          }

          const picked = engineRef.current?.pickDrawingAt(localX, localY);
          const drawing = isBacktestMarkId(picked?.id) ? null : picked;
          if (!drawing) {
            const pickedBar = engineRef.current?.pickBarAt(localX, localY) ?? null;
            setDrawingContextMenu(null);
            setChartSettingsOpen(false);
            runForChart(() => {
              setChartContextMenu({
                x: Math.min(localX, Math.max(rect.width - CHART_CONTEXT_MENU_WIDTH, 8)),
                y: Math.min(localY, Math.max(rect.height - CHART_CONTEXT_MENU_EXPANDED_HEIGHT, 8)),
                barDate: pickedBar?.date ?? null,
                barTimestampMs:
                  typeof pickedBar?.timestamp === 'number' && Number.isFinite(pickedBar.timestamp)
                    ? pickedBar.timestamp
                    : null,
              });
            });
            return;
          }

          setChartContextMenu(null);
          selectDrawing(drawing.id);
          releaseDrawingTool();
          setDrawingContextMenu({
            drawingId: drawing.id,
            x: event.clientX - rect.left,
            y: event.clientY - rect.top,
          });
        }}
        onMouseDownCapture={(event) => {
          if (isChartExternalOrDialogEvent(event.target, event.currentTarget)) {
            return;
          }
          if (tabId && tabId !== activeChartTabId) {
            activateChartTab(tabId);
          }
          chartViewportRef.current?.focus();
          // The Text tool opens its field in this same click, and the field takes the focus. Without
          // this the browser then gives the focus back to the chart, and the empty text is removed.
          if (event.button === 0 && activeDrawingTool === 'text') {
            event.preventDefault();
          }
          const rect = chartViewportRef.current?.getBoundingClientRect();
          if (!rect) {
            return;
          }
          latestChartPointerRef.current = {
            x: event.clientX - rect.left,
            y: event.clientY - rect.top,
          };
        }}
        onPointerDownCapture={(event) => {
          if (isChartExternalOrDialogEvent(event.target, event.currentTarget)) {
            return;
          }
          chartViewportRef.current?.focus();
        }}
        onDoubleClick={(event) => {
          if (isChartExternalOrDialogEvent(event.target, event.currentTarget)) {
            return;
          }
          if (activeDrawingTool !== 'cursor' && activeDrawingTool !== 'crosshair') {
            return;
          }
          const rect = chartViewportRef.current?.getBoundingClientRect();
          if (!rect) {
            return;
          }
          const x = event.clientX - rect.left;
          const y = event.clientY - rect.top;
          const drawing = engineRef.current?.pickDrawingAt(x, y);
          if (!drawing || drawing.kind !== 'text') {
            return;
          }

          event.preventDefault();
          event.stopPropagation();
          selectDrawing(drawing.id);
          setInlineTextEditor({ drawingId: drawing.id, text: drawing.text, isNew: false, x, y });
        }}
        onDrop={(event) => {
          event.preventDefault();
          setDropActive(false);
          const presetId = event.dataTransfer.getData('application/x-eod-indicator-preset') as IndicatorCatalogId;
          const kind = event.dataTransfer.getData('application/x-eod-indicator-kind') as OverlayIndicator['kind'];
          if (presetId) {
            addIndicatorCatalog(presetId);
            return;
          }
          if (
            kind === 'SMA' ||
            kind === 'EMA' ||
            kind === 'WMA' ||
            kind === 'WEMA' ||
            kind === 'BOLL' ||
            kind === 'PSAR' ||
            kind === 'RSI' ||
            kind === 'MACD' ||
            kind === 'STOCH' ||
            kind === 'ROC' ||
            kind === 'CCI' ||
            kind === 'WILLR' ||
            kind === 'ATR' ||
            kind === 'ADX' ||
            kind === 'MFI' ||
            kind === 'OBV'
          ) {
            addIndicator(kind);
          }
        }}
        tabIndex={0}
        onKeyDown={handleChartKeyDown}
      >
        <div ref={containerRef} style={{ width: '100%', height: '100%', position: 'relative', background: 'var(--chart-bg)' }} />
        <TypedTimeframeBox text={typedTimeframe} />
        {inlineTextEditor ? (
          <textarea
            ref={inlineTextInputRef}
            value={inlineTextEditor.text}
            rows={inlineTextEditor.text.split('\n').length}
            placeholder="Text (Shift+Enter: new line)"
            aria-label="Chart text"
            style={inlineTextEditorStyle(inlineTextEditor, viewportSize.width, viewportSize.height)}
            onMouseDown={(event) => event.stopPropagation()}
            onChange={(event) =>
              setInlineTextEditor((editor) => (editor ? { ...editor, text: event.target.value } : editor))
            }
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                finishInlineTextEditor(inlineTextEditor);
              }
              if (event.key === 'Escape') {
                event.preventDefault();
                cancelInlineTextEditor(inlineTextEditor);
              }
            }}
            onBlur={() => {
              if (inlineTextEditorCancelledRef.current) {
                inlineTextEditorCancelledRef.current = false;
                return;
              }
              finishInlineTextEditor(inlineTextEditor);
            }}
          />
        ) : null}
        {loading && instrument && bars.length === 0 && !intradayNotice ? (
          <ChartLoadingSkeleton
            label={`Loading ${instrument.exchange}:${instrument.symbol}...`}
          />
        ) : null}
        {!loading && instrument && bars.length === 0 && !intradayNotice && historyLoaded ? (
          <ChartEmptyState
            symbol={instrument.symbol}
            bhavcopyActive={bhavcopyActive}
            awaitsPrices={isSymbolOfFeed}
            onCommand={runAppCommand}
          />
        ) : null}
        {dropActive ? (
          <div style={dropHintStyle}>
            Drop indicator here
          </div>
        ) : null}
        {awaitsFirstBars && instrument ? (
          <ChartEmptyState symbol={instrument.symbol} bhavcopyActive={bhavcopyActive} awaitsPrices onCommand={runAppCommand} />
        ) : null}
        {intradayNotice && !awaitsFirstBars ? (
          <IntradayChartNotice
            text={intradayNotice}
          />
        ) : null}
        {intradayNotesKey !== null && instrument ? (
          <IntradayChartNotesBar
            notes={chartTab?.intraday?.notes}
            symbol={instrument.symbol}
            chartKey={intradayNotesKey}
          />
        ) : null}
        <ChartPriceLegendOverlay
          instrument={instrument}
          instrumentName={instrumentMeta?.name ?? null}
          timeframe={timeframe}
          chartType={chartType}
          renkoSettings={renkoSettings}
          bars={bars}
          viewport={viewport}
          compareOverlays={compareOverlays}
          overlays={chartOverlays}
          paneScaleOverrides={paneScaleOverrides}
          layout={layout}
          hoverBarIndex={legendBarIndex}
          showPriceSummary={showPriceSummary}
          titleTag={<ChartLegendDataStatus tab={chartTab} />}
          onSaveIndicator={(updated) => updateIndicator(updated)}
          onRemoveIndicator={(id) => {
            removeIndicator(id);
            if (paneSettingsOnShownTab && paneSettingsTarget?.indicatorId === id) closeIndicatorSettings();
          }}
          onToggleIndicatorVisibility={toggleIndicatorVisibility}
          onOpenIndicatorSettings={openIndicatorSettings}
          secondaryLegendExpanded={priceLegendExpanded}
          onSecondaryLegendExpandedChange={setPriceLegendExpanded}
        />
        {crosshairDataPanelEnabled ? (
          <CrosshairDataPanel
            ref={crosshairDataPanelRef}
            bars={bars}
            overlays={chartOverlays}
            axisWidth={layout.axisWidth}
            leftAxisWidth={layout.leftAxisWidth}
            timeframe={timeframe}
            intraday={isIntradayChartTimeframe(timeframe)}
          />
        ) : null}
        {showPatternExplorer ? (
          <HistoricalPatternExplorer
            episodes={explorerEpisodes}
            activeIndex={activeExplorerIndex}
            topOffset={8}
            rightOffset={layout.axisWidth + 10}
            onStep={handleExplorePattern}
            listOpen={patternListVisible}
            {...(patternListRows ? { listRows: patternListRows } : {})}
            onToggleList={() => setPatternListOpen((open) => !open)}
            onSelectEpisode={showExplorerEpisode}
            onKeep={handleKeepPattern}
          />
        ) : null}
        {autoDrawPreviewForTab ? (
          <AutoDrawPanel
            key={autoDrawPreviewForTab.id}
            summary={autoDrawPreviewForTab.summary}
            items={autoDrawPreviewForTab.items}
            groups={autoDrawPreviewForTab.groups}
            bottomOffset={PRICE_AXIS_HEADER_HEIGHT + 12}
            onChangeGroups={setAutoDrawPreviewGroups}
            onApply={applyAutoDraw}
            onCancel={clearAutoDrawPreview}
          />
        ) : null}
        <button
          ref={scaleSettingsButtonRef}
          type="button"
          style={axisScaleButtonStyle(
            chartSettingsOpen && settingsSide === 'right' && axisSettingsDirection === 'up',
            layout.axisWidth,
          )}
          onMouseDown={(event) => event.stopPropagation()}
          onClick={() => {
            setDrawingContextMenu(null);
            setAxisSettingsAnchorTop(0);
            setAxisSettingsAnchorBottom(PRICE_AXIS_HEADER_HEIGHT + 4);
            setAxisSettingsAnchorOffset(layout.axisWidth + 8);
            setAxisSettingsDirection('up');
            setSettingsSide('right');
            setChartSettingsOpen((open) => !open);
          }}
          aria-label="Scale settings"
          title="Scale settings"
        >
          ⚙
        </button>
        {chartSettingsOpen ? (
          <div style={chartSettingsAnchorStyle(axisSettingsAnchorTop, settingsSide, axisSettingsAnchorOffset, axisSettingsAnchorBottom)}>
            <ChartSettingsMenu
              placement="axis"
              side={settingsSide}
              direction={axisSettingsDirection}
              maxHeight={chartSettingsMenuMaxHeight}
              width={chartSettingsMenuWidth}
              priceAutoFit={priceAutoFit}
              allPanesAutoFit={allPanesAutoFit}
              logScale={logScale}
              invertPriceScale={invertPriceScale}
              adjustedMode={adjustedMode}
              includeDividendAdjustments={includeDividendAdjustments}
              includeRightsAdjustments={includeRightsAdjustments}
              valueLabelSettings={valueLabelSettings}
              showLeftAxis={showLeftAxis}
              futureMarginMode={futureMarginMode}
              volumeProfileEnabled={volumeProfileEnabled}
              onSetVolumeProfileEnabled={(enabled) => setVolumeProfileEnabled(enabled)}
              onAutoFitPriceScale={() => runForChart(() => setPaneScaleOverride('price', null))}
              onFitAllPanes={() => runForChart(fitAllPanes)}
              onSetIncludeDividendAdjustments={(enabled) => runForChart(() => setIncludeDividendAdjustments(enabled))}
              onSetIncludeRightsAdjustments={(enabled) => runForChart(() => setIncludeRightsAdjustments(enabled))}
              onSetLogScale={(enabled) => runForChart(() => setLogScale(enabled))}
              onSetInvertPriceScale={(enabled) => runForChart(() => setInvertPriceScale(enabled))}
              onSetShowValueLabels={(show) => runForChart(() => setShowValueLabels(show))}
              onSetValueLabelSettings={(settings) => runForChart(() => setValueLabelSettings(settings))}
              onSetShowLeftAxis={(show) => runForChart(() => setShowLeftAxis(show))}
              onSetFutureMarginMode={(mode) => runForChart(() => setFutureMarginMode(mode))}
              onClose={() => setChartSettingsOpen(false)}
            />
          </div>
        ) : null}
        <ChartContextMenu
          menu={chartContextMenu}
          drawingItems={contextMenuDrawingItems}
          indicatorItems={contextMenuIndicatorItems}
          indicatorAlertItems={contextMenuIndicatorAlertItems}
          onResetView={() => runForChart(resetViewport)}
          onOpenSettings={() => runForChart(() => {
            // Review item 4: an open (or minimized) Chart Settings window comes back to the front.
            raiseOpenWindow(chartSettingsWindowId(tabId ?? 'main'));
            setChartSettingsDialogOpen(true);
          })}
          onEditBarInQuoteEditor={
            instrument
              ? () => {
                  const parts = chartTimeframeParts(timeframe);
                  const store =
                    parts?.unit === 't'
                      ? 'ticks'
                      : parts?.unit === 's'
                        ? 'bars_1s'
                        : parts?.unit === 'm' || parts?.unit === 'h' || parts?.unit === 'r'
                          ? 'bars_1m'
                          : adjustedMode
                            ? 'daily_adj'
                            : 'daily_raw';
                  const isIntradayStore = store === 'bars_1m' || store === 'bars_1s' || store === 'ticks';
                  openQuoteEditor({
                    exchange: instrument.exchange,
                    symbol: instrument.symbol,
                    store,
                    targetDate: chartContextMenu?.barDate ?? undefined,
                    targetTimestampUs:
                      isIntradayStore && chartContextMenu?.barTimestampMs != null
                        ? Math.round(chartContextMenu.barTimestampMs * 1000)
                        : undefined,
                  });
                }
              : null
          }
          editBarLabel={
            chartContextMenu?.barDate
              ? `Edit Bar (${chartContextMenu.barDate}) in Quote Editor`
              : 'Edit Bar in Quote Editor'
          }
          onOpenDrawingList={() => runForChart(openDrawingList)}
          onShowHiddenDrawings={
            drawingsHidden || drawings.some(isDrawingSwitchedOff)
              ? () => {
                  // Those that were hidden one by one stay so while the others come back.
                  if (drawingsHidden) useUiStore.getState().setDrawingsHidden(false);
                  else showDrawings(true, undefined, tabId);
                }
              : undefined
          }
          onRemoveDrawing={(drawingId) =>
            runForChart(() => {
              selectDrawing(drawingId);
              deleteDrawingOrScannerOverlay(drawingId);
            })
          }
          onRemoveIndicator={(indicatorId) => runForChart(() => removeIndicator(indicatorId))}
          onCreateIndicatorAlert={(indicatorId) => void createAlertForIndicator(indicatorId)}
          onClose={() => setChartContextMenu(null)}
          onEscape={() => {
            setChartContextMenu(null);
            chartViewportRef.current?.focus({ preventScroll: true });
          }}
        />
        {chartSettingsDialogOpen ? (
          // PW2: a full app window, one per chart.
          <ChartSettingsWindow
            windowId={chartSettingsWindowId(tabId ?? 'main')}
            chartType={chartType}
            timeframe={timeframe}
            renkoSettings={renkoSettings}
            visualSettings={visualSettings}
            showVolume={showVolume}
            priceAutoFit={priceAutoFit}
            allPanesAutoFit={allPanesAutoFit}
            adjustedMode={adjustedMode}
            includeDividendAdjustments={includeDividendAdjustments}
            includeRightsAdjustments={includeRightsAdjustments}
            logScale={logScale}
            invertPriceScale={invertPriceScale}
            valueLabelSettings={valueLabelSettings}
            showLeftAxis={showLeftAxis}
            futureMarginMode={futureMarginMode}
            chartEventVisibility={chartEventVisibility}
            instrument={instrument}
            onSave={(nextChartType, nextRenkoSettings, changes) => {
              // Commit only the fields edited in this dialog, after chart/Renko
              // validation succeeds. Keep the target tile active for all writes.
              const error = runForChart(() => {
                const chartError = applyChartSettingsDialog(nextChartType, nextRenkoSettings);
                if (chartError) return chartError;

                if (changes.showVolume !== undefined) setShowVolume(changes.showVolume);
                if (changes.logScale !== undefined) setLogScale(changes.logScale);
                if (changes.invertPriceScale !== undefined) setInvertPriceScale(changes.invertPriceScale);
                if (changes.showLeftAxis !== undefined) setShowLeftAxis(changes.showLeftAxis);
                if (changes.futureMarginMode !== undefined) setFutureMarginMode(changes.futureMarginMode);
                if (changes.visualSettings) setChartVisualSettings(changes.visualSettings);
                if (changes.valueLabelSettings) setValueLabelSettings(changes.valueLabelSettings);
                for (const eventType of changes.chartEventVisibility ?? []) toggleChartEventVisibility(eventType);

                // Avoid redundant adjusted-price rehydrations when applying a
                // draft that also changes dividend/rights inclusion flags.
                if (changes.adjustedMode === false) setAdjustedMode(false);
                if (changes.includeDividendAdjustments !== undefined) {
                  setIncludeDividendAdjustments(changes.includeDividendAdjustments);
                }
                if (changes.includeRightsAdjustments !== undefined) {
                  setIncludeRightsAdjustments(changes.includeRightsAdjustments);
                }
                if (changes.adjustedMode === true) setAdjustedMode(true);
                return null;
              });
              if (error) return error;
              setChartSettingsDialogOpen(false);
              return null;
            }}
            onAutoFitPriceScale={() => runForChart(() => setPaneScaleOverride('price', null))}
            onFitAllPanes={() => runForChart(fitAllPanes)}
            onClose={() => setChartSettingsDialogOpen(false)}
          />
        ) : null}
        {signalSettingsDialogOpen ? (
          <SignalSettingsDialog
            rules={signalRules}
            allIndicators={overlays}
            onSaveRules={(rules) => {
              saveSignalRules(rules, openChartIndicators(useChartStore.getState())).catch((error) => {
                addToast(
                  `The signal rules work until the app closes, but could not be saved. ${error instanceof Error ? error.message : ''}`.trim(),
                  'error',
                  'Signals',
                );
              });
            }}
            onClose={() => closeSignalSettingsDialog()}
          />
        ) : null}
        <ChartPaneControlsOverlay
          paneIndicators={paneIndicators}
          hiddenPaneIndicators={hiddenPaneIndicators}
          allIndicators={overlays}
          sourceBars={bars}
          layout={layout}
          collapsedIndicatorPanes={collapsedIndicatorPanes}
          paneScaleOverrides={paneScaleOverrides}
          paneSettingsIndicator={paneSettingsIndicator}
          paneSettingsAllIndicators={paneSettingsOnShownTab ? overlays : paneSettingsIndicators}
          paneSettingsSourceBars={paneSettingsOnShownTab ? bars : (paneSettingsOwnerTab?.displayBars ?? [])}
          paneSettingsScaleOverrides={paneSettingsOnShownTab ? paneScaleOverrides : (paneSettingsOwnerTab?.paneScaleOverrides ?? {})}
          paneSettingsKey={paneSettingsTarget ? `${paneSettingsTarget.tabKey ?? 'main'}:${paneSettingsTarget.indicatorId}` : undefined}
          paneSettingsWindowScope={paneSettingsTarget?.tabKey ?? null}
          onStartPaneResize={startPaneSeparatorResize}
          onResizePane={(paneId, delta) => {
            const drag = dragPaneFromHere(paneId, delta);
            if (drag && drag.delta !== 0) setIndicatorPaneHeights(drag.heights, tabId ?? undefined);
          }}
          onResetPaneHeight={(paneId) => setIndicatorPaneHeight(indicatorPaneHeight, paneId, tabId ?? undefined)}
          onTogglePaneCollapsed={setIndicatorPaneCollapsed}
          onResetPaneScale={(paneId) => setPaneScaleOverride(paneId, null)}
          onMovePane={moveIndicatorPane}
          onOpenPaneSettings={openIndicatorSettings}
          onCreateAlert={(indicatorId) => void createAlertForIndicator(indicatorId)}
          onSaveIndicator={(updated) => {
            // Review item 3: Save goes to the tab the window was opened on.
            updateIndicator(updated, paneSettingsTabId);
            closeIndicatorSettings();
          }}
          onRemoveSettingsIndicator={(id) => {
            removeIndicator(id, paneSettingsTabId);
            closeIndicatorSettings();
          }}
          onRemoveIndicator={(id) => {
            removeIndicator(id);
            if (paneSettingsOnShownTab && paneSettingsTarget?.indicatorId === id) closeIndicatorSettings();
          }}
          onToggleIndicatorVisibility={toggleIndicatorVisibility}
          onClosePaneSettings={closeIndicatorSettings}
          onPreviewSettingsIndicator={(indicator) =>
            setIndicatorPreview(indicator ? { tabKey: paneSettingsTarget?.tabKey ?? null, indicator } : null)}
          paneSettingsCloseRequestRef={paneSettingsCloseRequestRef}
          paneSettingsSetVisibleRef={paneSettingsSetVisibleRef}
          paneSettingsScaleValuesShown={paneSettingsIndicator?.placement === 'pane'
            ? paneSettingsLabels.showIndicatorPaneValues
            : paneSettingsLabels.showOverlayIndicatorValues}
          paneSettingsSubtitle={paneSettingsTab?.instrument
            ? [paneSettingsTab.instrument.symbol, chartTabTimeframeLabel(paneSettingsTab)].filter(Boolean).join(', ')
            : undefined}
          paneSettingsOpenAt={paneSettingsOpenAt}
        />
        {resizeGhostY !== null ? (
          <div
            style={{
              position: 'absolute',
              top: resizeGhostY,
              left: layout.leftAxisWidth ?? 0,
              right: layout.axisWidth,
              height: 1,
              background: 'var(--accent)',
              zIndex: 20,
              pointerEvents: 'none',
            }}
          />
        ) : null}
        {barDrawing ? (
          <DrawingBar
            drawing={barDrawing}
            onOpenColors={() => { paletteOpenings.current += 1; }}
            onStyle={(patch) => restyleDrawing(barDrawing, patch)}
            onOpenProperties={() => openDrawingPropertiesRequest(barDrawing.id, tabId ?? activeChartTabId)}
            onClone={() => cloneDrawing(barDrawing.id)}
            onOrder={(place) => orderDrawing(barDrawing.id, place, tabId)}
            onToggleLock={() => toggleDrawingLock(barDrawing.id)}
            onHide={() => showDrawings(false, barDrawing.id, tabId)}
            onDelete={() => deleteDrawingOrScannerOverlay(barDrawing.id)}
          />
        ) : null}
        <ChartDrawingContextMenu
          drawingContextMenu={drawingContextMenu}
          locked={drawingContextMenuLocked}
          isOwnDrawing={drawings.some((drawing) => drawing.id === drawingContextMenu?.drawingId)}
          canOrder={drawings.some((drawing) => drawing.id === drawingContextMenu?.drawingId && canBeOrdered(drawing))}
          canCreateAlert={drawingContextMenuCanCreateAlert}
          onOpenProperties={(drawingId) => {
            openDrawingPropertiesRequest(drawingId, tabId ?? activeChartTabId);
            setDrawingContextMenu(null);
          }}
          onCreateAlert={(drawingId) => {
            void createAlertForDrawing(drawingId);
            setDrawingContextMenu(null);
          }}
          onClone={(drawingId) => {
            cloneDrawing(drawingId);
            setDrawingContextMenu(null);
          }}
          onOrder={(drawingId, place) => {
            orderDrawing(drawingId, place, tabId);
            setDrawingContextMenu(null);
          }}
          onToggleLock={(drawingId) => {
            toggleDrawingLock(drawingId);
            setDrawingContextMenu(null);
          }}
          onHide={(drawingId) => {
            showDrawings(false, drawingId, tabId);
            setDrawingContextMenu(null);
          }}
          onDelete={(drawingId) => {
            selectDrawing(drawingId);
            deleteDrawingOrScannerOverlay(drawingId);
            setDrawingContextMenu(null);
          }}
        />
        {drawingProperties ? (
          // PW2: a full app window, one per chart.
          <DrawingPropertiesWindow
            windowId={drawingPropertiesWindowId(tabId ?? 'main')}
            drawingProperties={drawingProperties}
            selectedDrawing={drawings.find((drawing) => drawing.id === drawingProperties.drawingId) ?? null}
            setDrawingProperties={setDrawingProperties}
            onClose={closeDrawingProperties}
            onDelete={(drawingId) => {
              const drawing = drawings.find((item) => item.id === drawingId);
              if (drawing?.locked) {
                return;
              }
              runForChart(() => {
                selectDrawing(drawingId);
                deleteSelectedDrawing();
              });
              closeDrawingProperties();
            }}
            onSave={applyDrawingProperties}
            barDates={drawingBarDates}
            subtitle={instrument ? [instrument.symbol, chartTab ? chartTabTimeframeLabel(chartTab) : null].filter(Boolean).join(', ') : undefined}
            openAt={settingsWindowPlace()}
          />
        ) : null}
      </div>

      <div
        className="eod-chart-bottom-bar"
        style={scrollbarWrapStyle}
        onWheel={(event) => event.stopPropagation()}
        onMouseDownCapture={() => {
          if (tabId && tabId !== activeChartTabId) {
            activateChartTab(tabId);
          }
        }}
      >
        {bottomBarStartContent ? <div style={bottomBarStartStyle}>{bottomBarStartContent}</div> : null}
        <div style={scrollbarControlsStyle}>
          {tabId ? (
            <ChartDateBar
              tabId={tabId}
              timeframe={timeframe}
              disabled={loading || bars.length === 0}
              buttonStyle={chartControlButtonStyle}
              runForChart={runForChart}
            />
          ) : null}
          <button type="button" style={chartControlButtonStyle} onClick={() => runForChart(resetViewport)} title="Reset zoom">
            0
          </button>
          <button
            type="button"
            style={chartControlButtonStyle}
            onClick={() => runForChart(() => zoomViewportByFactor(1 / ZOOM_BUTTON_STEP))}
            title="Zoom out"
          >
            -
          </button>
          <button
            type="button"
            style={chartControlButtonStyle}
            onClick={() => runForChart(() => zoomViewportByFactor(ZOOM_BUTTON_STEP))}
            title="Zoom in"
          >
            +
          </button>
          <button
            type="button"
            style={chartControlButtonStyle}
            onClick={() => runForChart(() => nudgeViewport(-Math.max(1, Math.round(visibleSpan * 0.2))))}
            title="Scroll left"
          >
            {'<'}
          </button>
          <div style={scrollbarViewportWrapStyle}>
            <div
              ref={scrollbarTrackRef}
              role="scrollbar"
              aria-label="Horizontal chart scroll"
              aria-orientation="horizontal"
              aria-valuemin={0}
              aria-valuemax={Math.round(maxScrollStart)}
              aria-valuenow={Math.round(scrollValue)}
              tabIndex={0}
              style={customScrollbarTrackStyle}
              title="Horizontal chart scroll"
              onPointerDown={(event) => {
                if (loading || !scrollbarGeometry.scrollable || event.button !== 0) {
                  return;
                }
                const track = event.currentTarget;
                const rect = track.getBoundingClientRect();
                const clickX = event.clientX - rect.left;
                const nextStart = trackClickToViewportStart(clickX, scrollbarGeometry, maxScrollStart);
                const nextThumbLeft = Math.max(
                  0,
                  Math.min(scrollbarGeometry.maxThumbLeft, clickX - scrollbarGeometry.thumbWidth / 2),
                );
                event.preventDefault();
                track.focus();
                scrollToViewportStart(nextStart, tabId ?? undefined);
                scrollbarDragRef.current = {
                  pointerId: event.pointerId,
                  startClientX: event.clientX,
                  startThumbLeft: nextThumbLeft,
                };
                setScrollbarThumbDragging(true);
                track.setPointerCapture?.(event.pointerId);
              }}
              onPointerMove={(event) => {
                const drag = scrollbarDragRef.current;
                if (!drag || drag.pointerId !== event.pointerId || loading || !scrollbarGeometry.scrollable) {
                  return;
                }
                const nextStart = thumbLeftToViewportStart(
                  drag.startThumbLeft + (event.clientX - drag.startClientX),
                  scrollbarGeometry.maxThumbLeft,
                  maxScrollStart,
                );
                scrollToViewportStart(nextStart, tabId ?? undefined);
              }}
              onPointerUp={(event) => {
                const drag = scrollbarDragRef.current;
                if (!drag || drag.pointerId !== event.pointerId) {
                  return;
                }
                scrollbarDragRef.current = null;
                setScrollbarThumbDragging(false);
                if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
                  event.currentTarget.releasePointerCapture?.(event.pointerId);
                }
              }}
              onPointerCancel={(event) => {
                const drag = scrollbarDragRef.current;
                if (!drag || drag.pointerId !== event.pointerId) {
                  return;
                }
                scrollbarDragRef.current = null;
                setScrollbarThumbDragging(false);
              }}
              onLostPointerCapture={() => {
                scrollbarDragRef.current = null;
                setScrollbarThumbDragging(false);
              }}
              onWheel={(event) => {
                event.preventDefault();
                event.stopPropagation();
                if (loading || !scrollbarGeometry.scrollable) {
                  return;
                }
                const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
                if (delta === 0) {
                  return;
                }
                const step = Math.max(1, Math.round(visibleSpan * 0.12));
                runForChart(() => nudgeViewport(delta > 0 ? step : -step));
              }}
              onKeyDown={(event) => {
                if (loading || !scrollbarGeometry.scrollable) {
                  return;
                }
                const step = Math.max(1, Math.round(visibleSpan * 0.15));
                const pageStep = Math.max(1, Math.round(visibleSpan * 0.8));
                if (event.key === 'ArrowLeft') {
                  event.preventDefault();
                  runForChart(() => nudgeViewport(-step));
                } else if (event.key === 'ArrowRight') {
                  event.preventDefault();
                  runForChart(() => nudgeViewport(step));
                } else if (event.key === 'PageUp') {
                  event.preventDefault();
                  runForChart(() => nudgeViewport(-pageStep));
                } else if (event.key === 'PageDown') {
                  event.preventDefault();
                  runForChart(() => nudgeViewport(pageStep));
                } else if (event.key === 'Home') {
                  event.preventDefault();
                  scrollToViewportStart(0, tabId ?? undefined);
                } else if (event.key === 'End') {
                  event.preventDefault();
                  scrollToViewportStart(maxScrollStart, tabId ?? undefined);
                }
              }}
            >
              <div
                style={customScrollbarThumbStyle(
                  scrollbarGeometry.thumbLeft,
                  scrollbarGeometry.thumbWidth,
                  scrollbarThumbHovered || scrollbarThumbDragging,
                  scrollbarGeometry.scrollable,
                )}
                onMouseEnter={() => setScrollbarThumbHovered(true)}
                onMouseLeave={() => setScrollbarThumbHovered(false)}
                onPointerDown={(event) => {
                  if (loading || !scrollbarGeometry.scrollable || event.button !== 0) {
                    return;
                  }
                  event.preventDefault();
                  event.stopPropagation();
                  const track = scrollbarTrackRef.current;
                  track?.focus();
                  scrollbarDragRef.current = {
                    pointerId: event.pointerId,
                    startClientX: event.clientX,
                    startThumbLeft: scrollbarGeometry.thumbLeft,
                  };
                  setScrollbarThumbDragging(true);
                  track?.setPointerCapture?.(event.pointerId);
                }}
              />
            </div>
          </div>
          <button
            type="button"
            style={chartControlButtonStyle}
            onClick={() => runForChart(() => nudgeViewport(Math.max(1, Math.round(visibleSpan * 0.2))))}
            title="Scroll right"
          >
            {'>'}
          </button>
        </div>
      </div>
    </div>
  );
}

function geometryToMultiAnchorDrawing(
  overlay: ScannerChartOverlay,
  bars: OHLCBar[],
  color: string,
  locked: boolean,
  lineStyle: 'solid' | 'dashed' | 'dotted' = 'solid',
  lineWidth = 1.5,
): ChartDrawing | null {
  const geometry = overlay.geometry;
  if (!geometry) return null;

  const anchorFromPoint = (p: { date: string; price: number; index?: number }): { barIndex: number; price: number } | null => {
    if (!p || !isFinitePrice(p.price)) return null;
    const idx = findScannerGeometryPointIndex(bars, p);
    return idx < 0 ? null : { barIndex: idx, price: p.price };
  };

  switch (geometry.family) {
    case 'head-and-shoulders':
    case 'complex-head-and-shoulders': {
      const lsMarker = geometry.pivotMarkers?.find((p) => p.label === 'LS');
      const headMarker = geometry.pivotMarkers?.find((p) => p.label === 'H' || p.label === 'Head');
      const rsMarker = geometry.pivotMarkers?.find((p) => p.label === 'RS');
      const n1Marker = geometry.pivotMarkers?.find((p) => p.label === 'N1');
      const n2Marker = geometry.pivotMarkers?.find((p) => p.label === 'N2');

      if (!lsMarker || !headMarker || !rsMarker) return null;

      const pLS = anchorFromPoint(lsMarker);
      const pHead = anchorFromPoint(headMarker);
      const pRS = anchorFromPoint(rsMarker);
      if (!pLS || !pHead || !pRS) return null;

      const pN1 = n1Marker ? anchorFromPoint(n1Marker) : null;
      const pN2 = n2Marker ? anchorFromPoint(n2Marker) : null;
      if (!pN1 || !pN2) return null;
      if (!(pLS.barIndex < pN1.barIndex && pN1.barIndex < pHead.barIndex &&
        pHead.barIndex < pN2.barIndex && pN2.barIndex < pRS.barIndex)) return null;

      const anchors: Array<{ barIndex: number; price: number }> = [pLS, pN1, pHead, pN2, pRS];
      if (geometry.targetProjection && overlay.targetDisplay !== 'none') {
        const lastIdx = pRS.barIndex;
        if (isFinitePrice(geometry.targetProjection.targetPrice)) {
          anchors.push({ barIndex: lastIdx + 5, price: geometry.targetProjection.targetPrice });
        }
        if (overlay.drawingOptions?.showInvalidationLevels !== false && isFinitePrice(geometry.targetProjection.stopLossPrice)) {
          anchors.push({ barIndex: lastIdx + 5, price: geometry.targetProjection.stopLossPrice });
        }
      }

      return {
        id: `scanner-overlay:${overlay.id}:headAndShoulders`,
        kind: 'headAndShouldersPattern',
        anchors,
        color,
        lineWidth,
        lineStyle,
        locked,
      };
    }

    case 'double-top-bottom':
    case 'triple-top-bottom': {
      // WM01: a filled W / M through start → pivots and the peaks between them → end.
      // Same rules as `buildReversalShapeAnchors` in features/chartPatterns/patternToDrawings.ts
      // (kept inline so this function loads on its own in tests; a test checks they agree).
      const count = geometry.family === 'triple-top-bottom' ? 3 : 2;
      const pivots = (geometry.pivotMarkers ?? []).filter((p) => p.role !== 'breakout' && (p.kind === 'low' || p.kind === 'high'));
      if (pivots.length !== count || pivots.some((p) => p.kind !== pivots[0].kind)) return null;
      const isBottom = pivots[0].kind === 'low';
      const neckline = geometry.trendLines?.find((line) => line.id === 'confirmation-level')?.start.price;
      if (typeof neckline !== 'number' || !isFinitePrice(neckline)) return null;
      const pivotIdx = pivots.map((p) => (isFinitePrice(p.price) ? findScannerGeometryPointIndex(bars, p) : -1));
      if (pivotIdx.some((i) => i < 0)) return null;
      for (let i = 1; i < pivotIdx.length; i += 1) {
        if (!(pivotIdx[i - 1] < pivotIdx[i])) return null;
      }
      const lastPivotIdx = pivotIdx[count - 1];
      const endLimit = findBarIndexOnOrAfter(bars, overlay.date);
      if (endLimit <= lastPivotIdx) return null;
      // Highest high (W) or lowest low (M) in [from, to]; -1 when the range is empty.
      const extremeIn = (from: number, to: number): number => {
        let best = -1;
        for (let k = Math.max(0, from); k <= to && k < bars.length; k += 1) {
          const value = isBottom ? bars[k].high : bars[k].low;
          if (!isFinitePrice(value)) continue;
          if (best < 0 || (isBottom ? value > (bars[best].high) : value < (bars[best].low))) best = k;
        }
        return best;
      };
      const extremePrice = (k: number): number => (isBottom ? bars[k].high : bars[k].low);
      // VS3: look back at most half the gap between the first two pivots.
      const startIdx = extremeIn(
        pivotIdx[0] - Math.max(1, Math.floor((pivotIdx[1] - pivotIdx[0]) / 2)),
        pivotIdx[0] - 1,
      );
      if (startIdx < 0) return null;
      const anchors: Array<{ barIndex: number; price: number }> = [
        { barIndex: startIdx, price: extremePrice(startIdx) },
      ];
      for (let i = 0; i < count; i += 1) {
        anchors.push({ barIndex: pivotIdx[i], price: pivots[i].price });
        if (i < count - 1) {
          const peakIdx = extremeIn(pivotIdx[i] + 1, pivotIdx[i + 1] - 1);
          if (peakIdx < 0) return null;
          anchors.push({ barIndex: peakIdx, price: extremePrice(peakIdx) });
        }
      }
      // End: the first close beyond the neckline after the last pivot, at the neckline;
      // while still developing, the detection bar at its close.
      let endAnchor: { barIndex: number; price: number } = { barIndex: endLimit, price: bars[endLimit].close };
      for (let k = lastPivotIdx + 1; k <= endLimit; k += 1) {
        const close = bars[k].close;
        if (isFinitePrice(close) && (isBottom ? close > neckline : close < neckline)) {
          endAnchor = { barIndex: k, price: neckline };
          break;
        }
      }
      if (!isFinitePrice(endAnchor.price)) return null;
      anchors.push(endAnchor);

      return {
        id: `scanner-overlay:${overlay.id}:reversalShape`,
        kind: count === 3 ? 'tripleTopBottomPattern' : 'doubleTopBottomPattern',
        anchors,
        color,
        lineWidth,
        lineStyle,
        locked,
      };
    }

    case 'triangle':
    case 'wedge':
      // Independent boundaries need all four endpoints and their ray semantics.
      // The generic geometry path preserves these; a manual triangle cannot.
      return null;

    default:
      return null;
  }
}

function buildScannerOverlayDrawings(
  overlay: ScannerChartOverlay | null,
  instrument: InstrumentKey | null,
  bars: OHLCBar[],
  options: { editable?: boolean; palette?: PatternOverlayPalette } = {},
): ChartDrawing[] {
  if (
    !overlay ||
    !instrument ||
    overlay.instrument.exchange !== instrument.exchange ||
    overlay.instrument.symbol !== instrument.symbol ||
    bars.length === 0
  ) {
    return [];
  }

  const barIndex = findBarIndexOnOrAfter(bars, overlay.date);
  if (barIndex < 0) {
    return [];
  }

  const bar = bars[barIndex];
  const editable = Boolean(options.editable);
  const stage = editable ? undefined : overlay.lifecycleStage;
  const showBoundaries = editable || overlay.drawingOptions?.showBoundaries !== false;
  const showLabels = !editable && overlay.drawingOptions?.showLabels !== false;
  const showBreakoutLevels = !editable && overlay.drawingOptions?.showBreakoutLevels !== false;
  const showNecklines = !editable && overlay.drawingOptions?.showNecklines !== false;
  const showInvalidationLevels = !editable && overlay.drawingOptions?.showInvalidationLevels !== false;
  const showPivotPoints = !editable && overlay.drawingOptions?.showPivotPoints !== false;
  const targetDisplay = editable ? 'none' : (overlay.targetDisplay ?? 'all');
  const showTargetPrice =
    targetDisplay === 'all' ||
    (targetDisplay === 'awaiting' && stage !== 'target-reached') ||
    (targetDisplay === 'reached' && stage === 'target-reached');
  const isDeveloping = stage === 'developing' || stage === 'near-breakout';
  const isTerminal = stage === 'target-reached' || stage === 'failed' || stage === 'expired';
  const primaryLineStyle: 'solid' | 'dashed' | 'dotted' = isDeveloping
    ? 'dashed'
    : stage === 'failed' || stage === 'expired'
      ? 'dotted'
      : 'solid';
  const primaryLineWidth = isTerminal ? 1.2 : isDeveloping ? 1.4 : 1.5;
  const zoneOpacityScale = isTerminal ? 0.55 : isDeveloping ? 0.7 : 1;
  const distanceLabel =
    typeof overlay.breakoutDistancePct === 'number' && Number.isFinite(overlay.breakoutDistancePct)
      ? ` · ${overlay.breakoutDistancePct.toFixed(1)}%`
      : '';
  const stageBadge =
    stage === 'near-breakout'
      ? `Near Breakout${distanceLabel}`
      : stage === 'developing'
        ? `Developing${distanceLabel}`
        : stage === 'breakout'
          ? 'Breakout'
          : stage === 'retest'
            ? 'Retest'
            : stage === 'target-reached'
              ? 'Target Reached'
              : stage === 'failed'
                ? 'Failed'
                : stage === 'expired'
                  ? 'Expired'
                  : '';
  const stageTag = stageBadge ? ` [${stageBadge}]` : '';
  const palette = options.palette;
  const color = editable ? '#3b82f6' : getScannerOverlayColor(overlay.direction, stage, palette);
  const targetColor = palette?.target ?? '#22c55e';
  const stopColor = palette?.stop ?? '#ef4444';
  const locked = !editable;
  const drawingIdPrefix = editable ? `scanner-drawing:${overlay.id}` : `scanner-overlay:${overlay.id}`;
  const markerPrice = Math.max(bar.high, bar.close, bar.open);
  const scoreLabel = typeof overlay.score === 'number' ? ` ${overlay.score}` : '';
  const geometry = overlay.geometry;

  // OV-1: display-only trigger / measured-target rules, the same as
  // `features/chartPatterns/overlayLevels.ts`. Kept inline so this function stays
  // self-contained for the tests that load it on its own; ScannerOverlayGeometry.test.ts
  // checks that the two agree. Nothing here is written back to the scan result.
  const levelValue = (label: string): number | null => {
    const found = overlay.levels.find(
      (level) => level.label === label && isFinitePrice(level.value) && level.value > 0,
    );
    return found ? found.value : null;
  };
  const upperBoundaryRoles: string[] = ['upper', 'resistance'];
  const lowerBoundaryRoles: string[] = ['lower', 'support'];
  const upperBoundaryLine = geometry?.trendLines?.find((line) => upperBoundaryRoles.includes(line.role));
  const lowerBoundaryLine = geometry?.trendLines?.find((line) => lowerBoundaryRoles.includes(line.role));
  const boundaryValueAt = (
    line: NonNullable<typeof upperBoundaryLine>,
    index: number,
  ): number | null => {
    if (!(line.start.price > 0) || !(line.end.price > 0)) return null;
    const lineStart = findBarIndexOnOrAfter(bars, line.start.date);
    const lineEnd = findBarIndexOnOrAfter(bars, line.end.date);
    if (lineStart < 0 || lineEnd < 0) return null;
    if (lineEnd === lineStart) return line.end.price;
    const value = line.start.price + ((line.end.price - line.start.price) / (lineEnd - lineStart)) * (index - lineStart);
    return Number.isFinite(value) && value > 0 ? value : null;
  };
  const isSlopedBoundary = (line: NonNullable<typeof upperBoundaryLine>): boolean =>
    Math.abs(line.end.price - line.start.price) /
      Math.max(Math.abs(line.start.price), Math.abs(line.end.price), 1e-9) > 0.002;
  const hasSlopedEnclosure = Boolean(
    upperBoundaryLine &&
      lowerBoundaryLine &&
      (isSlopedBoundary(upperBoundaryLine) || isSlopedBoundary(lowerBoundaryLine)),
  );
  const firstPatternZone = geometry?.zones?.find((zone) => isFinitePrice(zone.low) && isFinitePrice(zone.high));
  const developingTriggers: Array<{ side: 'up' | 'down'; price: number }> = [];
  if (!editable && isDeveloping) {
    const explicitTrigger = levelValue('Breakout') ?? levelValue('Neckline');
    if (explicitTrigger !== null) {
      developingTriggers.push({ side: overlay.direction === 'bearish' ? 'down' : 'up', price: explicitTrigger });
    } else {
      if (overlay.direction !== 'bearish') {
        const upper =
          (upperBoundaryLine ? boundaryValueAt(upperBoundaryLine, barIndex) : null) ??
          (firstPatternZone ? Math.max(firstPatternZone.low, firstPatternZone.high) : null) ??
          levelValue('Resistance');
        if (upper !== null) developingTriggers.push({ side: 'up', price: upper });
      }
      if (overlay.direction !== 'bullish') {
        const lower =
          (lowerBoundaryLine ? boundaryValueAt(lowerBoundaryLine, barIndex) : null) ??
          (firstPatternZone ? Math.min(firstPatternZone.low, firstPatternZone.high) : null) ??
          levelValue('Support');
        if (lower !== null) developingTriggers.push({ side: 'down', price: lower });
      }
    }
  }
  const resolvePatternHeight = (): number | null => {
    if (upperBoundaryLine && lowerBoundaryLine) {
      const starts = [
        findBarIndexOnOrAfter(bars, upperBoundaryLine.start.date),
        findBarIndexOnOrAfter(bars, lowerBoundaryLine.start.date),
      ].filter((index) => index >= 0);
      if (starts.length > 0) {
        const startIndex = Math.min(...starts);
        const top = boundaryValueAt(upperBoundaryLine, startIndex);
        const bottom = boundaryValueAt(lowerBoundaryLine, startIndex);
        if (top !== null && bottom !== null && top > bottom) return top - bottom;
      }
    }
    if (firstPatternZone && Math.abs(firstPatternZone.high - firstPatternZone.low) > 0) {
      return Math.abs(firstPatternZone.high - firstPatternZone.low);
    }
    const resistance = levelValue('Resistance');
    const support = levelValue('Support');
    return resistance !== null && support !== null && resistance > support ? resistance - support : null;
  };
  // The pattern's own extent: where its single label goes (above the top, at its first bar)
  // and where the trigger line starts (its last bar).
  const patternExtent = (() => {
    let left = Number.POSITIVE_INFINITY;
    let right = Number.NEGATIVE_INFINITY;
    let top = Number.NEGATIVE_INFINITY;
    let bottom = Number.POSITIVE_INFINITY;
    const include = (index: number, price: number) => {
      if (index < 0 || !isFinitePrice(price)) return;
      left = Math.min(left, index);
      right = Math.max(right, index);
      top = Math.max(top, price);
      bottom = Math.min(bottom, price);
    };
    geometry?.trendLines?.forEach((line) => {
      if (line.role === 'pole') return;
      include(findScannerGeometryPointIndex(bars, line.start), line.start.price);
      include(findScannerGeometryPointIndex(bars, line.end), line.end.price);
    });
    geometry?.zones?.forEach((zone) => {
      include(findBarIndexOnOrAfter(bars, zone.startDate), zone.high);
      include(findBarIndexOnOrAfter(bars, zone.endDate), zone.low);
    });
    if (!Number.isFinite(left) || !Number.isFinite(top)) return null;
    return { left, right: Math.min(right, barIndex), top, bottom };
  })();
  const triggerStartIndex = Math.max(
    0,
    Math.min(patternExtent ? patternExtent.right : barIndex - 3, barIndex - 1),
  );

  const hasDedicatedGeometryLabel = Boolean(geometry?.labels && geometry.labels.length > 0);
  const drawings: ChartDrawing[] = editable || hasDedicatedGeometryLabel || !showLabels
    ? []
    : [
        {
          id: `${drawingIdPrefix}:label`,
          kind: 'text',
          barIndex,
          price: markerPrice,
          text: `${overlay.scannerName}${stageTag}${scoreLabel}`,
          color,
          fontSize: 12,
          locked,
        },
      ];
  const multiDrawing = !editable && showBoundaries
    ? geometryToMultiAnchorDrawing(overlay, bars, color, locked, primaryLineStyle, primaryLineWidth)
    : null;
  const hasGeometry = Boolean(
    multiDrawing ||
      (geometry?.trendLines && geometry.trendLines.length > 0) ||
      (geometry?.zones && geometry.zones.length > 0),
  );

  const hasConfirmationLine = Boolean(
    geometry?.trendLines?.some(
      (line) => line.role === 'resistance' || line.role === 'support' || line.role === 'neckline',
    ),
  );

  if (!editable && showBreakoutLevels && !isDeveloping && !multiDrawing && !hasConfirmationLine && Array.isArray(overlay.levels) && overlay.levels.length > 0) {
    const hasBreakoutLevel = overlay.levels.some((l) => l.label === 'Breakout' && isFinitePrice(l.value));
    if (hasBreakoutLevel) {
      drawings.push({
        id: `${drawingIdPrefix}:breakout-marker`,
        kind: overlay.direction === 'bearish' ? 'arrowDown' : 'arrowUp',
        barIndex,
        price: overlay.direction === 'bearish' ? bar.high : bar.low,
        color,
        locked,
      });
    }
  }

  if (!editable && !multiDrawing) {
    overlay.levels.forEach((level, index) => {
      if (!isFinitePrice(level.value)) {
        return;
      }
      if (hasGeometry && (hasConfirmationLine || level.label !== 'Breakout')) {
        return;
      }
      if (level.label === 'Breakout' && !showBreakoutLevels) return;
      // OV-1: a developing setup's breakout is drawn once, as its BO trigger below.
      if (level.label === 'Breakout' && developingTriggers.length > 0) return;
      if (level.label === 'Neckline' && !showNecklines) return;
      if ((level.label === 'Resistance' || level.label === 'Support') && !showBoundaries) return;
      drawings.push({
        id: `${drawingIdPrefix}:level:${index}`,
        kind: 'ray',
        startIndex: Math.max(0, barIndex - (hasGeometry ? 3 : 15)),
        startPrice: level.value,
        endIndex: barIndex,
        endPrice: level.value,
        color,
        lineWidth: 1.2,
        lineStyle: 'dashed',
        locked,
      });
      if (showLabels) {
        drawings.push({
          id: `${drawingIdPrefix}:level-label:${index}`,
          kind: 'text',
          barIndex,
          price: level.value,
          // VS3: at most two decimals.
          text: `${level.label} ${Number(level.value.toFixed(2))}`,
          color,
          fontSize: 11,
          locked,
        });
      }
    });
  }

  // OV-1: forming / near-breakout setups show their breakout trigger(s) and, when the
  // pattern has no target of its own, a measured-move target (display only).
  if (!editable && isDeveloping && developingTriggers.length > 0) {
    const lastClose = bar.close;
    const formatMovePct = (price: number): string => {
      if (!(lastClose > 0)) return '';
      const pct = ((price - lastClose) / lastClose) * 100;
      return ` (${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%)`;
    };
    if (showBreakoutLevels) {
      developingTriggers.forEach((trigger) => {
        drawings.push({
          id: `${drawingIdPrefix}:trigger:${trigger.side}`,
          kind: 'ray',
          startIndex: triggerStartIndex,
          startPrice: trigger.price,
          endIndex: barIndex,
          endPrice: trigger.price,
          color,
          lineWidth: 1.2,
          lineStyle: 'dashed',
          locked,
        });
        if (showLabels) {
          const arrow = developingTriggers.length > 1 ? (trigger.side === 'up' ? '↑' : '↓') : '';
          drawings.push({
            id: `${drawingIdPrefix}:trigger-label:${trigger.side}`,
            kind: 'text',
            barIndex,
            price: trigger.price,
            text: `BO${arrow} ${trigger.price.toFixed(2)}${formatMovePct(trigger.price)}`,
            color,
            fontSize: 11,
            locked,
          });
        }
      });
    }
    const hasOwnTarget = Boolean(
      geometry?.targetProjection && isFinitePrice(geometry.targetProjection.targetPrice),
    );
    if (
      showTargetPrice &&
      !hasOwnTarget &&
      developingTriggers.length === 1 &&
      (overlay.direction === 'bullish' || overlay.direction === 'bearish')
    ) {
      const height = resolvePatternHeight();
      const trigger = developingTriggers[0];
      const measuredTarget = height === null
        ? null
        : trigger.side === 'up'
          ? trigger.price + height
          : trigger.price - height;
      if (measuredTarget !== null && measuredTarget > 0) {
        drawings.push({
          id: `${drawingIdPrefix}:measured-target`,
          kind: 'ray',
          startIndex: triggerStartIndex,
          startPrice: measuredTarget,
          endIndex: barIndex,
          endPrice: measuredTarget,
          color: targetColor,
          lineWidth: 1.2,
          lineStyle: 'dashed',
          locked,
        });
        if (showLabels) {
          drawings.push({
            id: `${drawingIdPrefix}:measured-target-label`,
            kind: 'text',
            barIndex,
            price: measuredTarget,
            text: `T ${measuredTarget.toFixed(2)} (measured${
              lastClose > 0
                ? `, ${measuredTarget >= lastClose ? '+' : ''}${(((measuredTarget - lastClose) / lastClose) * 100).toFixed(1)}%`
                : ''
            })`,
            color: targetColor,
            fontSize: 11,
            locked,
          });
        }
      }
    }
  }

  if (showBoundaries) {
    geometry?.zones?.forEach((zone) => {
      if (!isFinitePrice(zone.low) || !isFinitePrice(zone.high)) {
        return;
      }
      // OV-1: a flat base box contradicts sloped boundaries, so it is not drawn for them.
      if (zone.role === 'base' && hasSlopedEnclosure) {
        return;
      }
      // WM01: the filled W / M replaces the flat base box (its height still sets the target).
      if (
        zone.role === 'base' &&
        (multiDrawing?.kind === 'doubleTopBottomPattern' || multiDrawing?.kind === 'tripleTopBottomPattern')
      ) {
        return;
      }
      const startIndex = findBarIndexOnOrAfter(bars, zone.startDate);
      const endIndex = findBarIndexOnOrAfter(bars, zone.endDate);
      if (startIndex < 0 || endIndex < 0) {
        return;
      }
      const low = Math.min(zone.low, zone.high);
      const high = Math.max(zone.low, zone.high);
      const baseOpacity = typeof zone.fillOpacity === 'number'
        ? zone.fillOpacity
        : zone.role === 'base'
          ? 0.12
          : 0.1;
      drawings.push({
        id: `${drawingIdPrefix}:zone:${zone.id}`,
        presentation: {
          fills: {
            body: {
              visible: true,
              color,
              opacity: Number((baseOpacity * zoneOpacityScale).toFixed(4)),
            },
          },
        },
        kind: 'rect',
        startIndex: Math.min(startIndex, endIndex),
        startPrice: high,
        endIndex: Math.max(startIndex, endIndex),
        endPrice: low,
        color,
        lineWidth: isTerminal ? 0.9 : 1.1,
        lineStyle: isDeveloping ? 'dashed' : 'dotted',
        locked,
      });
      // OV-1: a single zone's descriptive label is dropped; several zones (VCP T1/T2/T3,
      // base-on-base) keep theirs because the labels tell them apart.
      if (!editable && zone.label && showLabels && (geometry?.zones?.length ?? 0) > 1) {
        drawings.push({
          id: `${drawingIdPrefix}:zone-label:${zone.id}`,
          kind: 'text',
          barIndex: Math.max(startIndex, endIndex),
          price: high,
          text: zone.label,
          color,
          fontSize: 11,
          locked,
        });
      }
    });
  }

  if (multiDrawing) {
    drawings.push(multiDrawing);
  } else {
    geometry?.trendLines?.forEach((line) => {
      if (!isFinitePrice(line.start.price) || !isFinitePrice(line.end.price)) {
        return;
      }
      if (line.role === 'neckline') {
        if (!showNecklines) return;
      } else if (!showBoundaries) {
        return;
      }
      const startIndex = findScannerGeometryPointIndex(bars, line.start);
      const endIndex = findScannerGeometryPointIndex(bars, line.end);
      if (startIndex < 0 || endIndex < 0 || startIndex === endIndex) {
        return;
      }
      const resolvedLineStyle: 'solid' | 'dashed' | 'dotted' = isDeveloping
        ? 'dashed'
        : stage === 'failed' || stage === 'expired'
          ? 'dotted'
          : line.role === 'neckline' || line.role === 'midline'
            ? 'dashed'
            : 'solid';
      drawings.push({
        id: `${drawingIdPrefix}:trend:${line.id}`,
        kind: line.extendRight ? 'ray' : 'trendline',
        startIndex,
        startPrice: line.start.price,
        endIndex,
        endPrice: line.end.price,
        color,
        lineWidth: primaryLineWidth,
        lineStyle: resolvedLineStyle,
        locked,
      });
      // OV-1: boundary lines carry no descriptive text; only a neckline keeps its label.
      if (!editable && line.label && showLabels && line.role === 'neckline') {
        drawings.push({
          id: `${drawingIdPrefix}:trend-label:${line.id}`,
          kind: 'text',
          barIndex: endIndex,
          price: line.end.price,
          text: line.label,
          color,
          fontSize: 11,
          locked,
        });
      }
    });

    if (!editable) {
      geometry?.pivotMarkers?.forEach((pivot) => {
        const breakoutPivotIndex = isFinitePrice(pivot.price) ? findScannerGeometryPointIndex(bars, pivot) : -1;
        if (showBreakoutLevels && !isDeveloping && breakoutPivotIndex >= 0 && pivot.role === 'breakout') {
          drawings.push({
            id: `${drawingIdPrefix}:pivot-marker:${pivot.id}`,
            kind: pivot.kind === 'low' || overlay.direction === 'bearish' ? 'arrowDown' : 'arrowUp',
            barIndex: breakoutPivotIndex,
            price: pivot.price,
            color,
            locked,
          });
        }
        const allowPivotText = pivot.role === 'breakout' ? showBreakoutLevels : showPivotPoints;
        if (!allowPivotText || !isFinitePrice(pivot.price)) {
          return;
        }
        const pivotIndex = findScannerGeometryPointIndex(bars, pivot);
        if (pivotIndex < 0) {
          return;
        }
        drawings.push({
          id: `${drawingIdPrefix}:pivot:${pivot.id}`,
          kind: 'text',
          barIndex: pivotIndex,
          price: pivot.price,
          text: pivot.label,
          color,
          fontSize: 11,
          locked,
        });
      });
    }
  }

  if (!editable && showLabels) {
    geometry?.labels?.forEach((label) => {
      if (!isFinitePrice(label.point.price)) {
        return;
      }
      const isPatternLabel = label.id === 'pattern';
      // OV-1: the one pattern label sits just above the pattern's top at its first bar,
      // clear of the latest candles, instead of on the detection bar's close.
      const anchor = isPatternLabel ? patternExtent : null;
      const labelIndex = anchor ? anchor.left : findScannerGeometryPointIndex(bars, label.point);
      if (labelIndex < 0) {
        return;
      }
      const labelPrice = anchor
        ? anchor.top + Math.max(anchor.top - anchor.bottom, 0) * 0.06
        : label.point.price;
      const qualityTag = isPatternLabel && typeof overlay.score === 'number' && Number.isFinite(overlay.score)
        ? ` · Q${Math.round(overlay.score)}`
        : '';
      const labelText = isPatternLabel ? `${label.text}${stageTag}${qualityTag}` : label.text;
      drawings.push({
        id: `${drawingIdPrefix}:geometry-label:${label.id}`,
        kind: 'text',
        barIndex: labelIndex,
        price: labelPrice,
        text: labelText,
        color,
        fontSize: 12,
        locked,
      });
    });
  }

  if (!editable && geometry?.targetProjection) {
    const targetProj = geometry.targetProjection;
    if (showTargetPrice && isFinitePrice(targetProj.targetPrice)) {
      drawings.push({
        id: `${drawingIdPrefix}:target-price`,
        kind: 'ray',
        startIndex: barIndex,
        startPrice: targetProj.targetPrice,
        endIndex: Math.min(bars.length - 1, barIndex + 5),
        endPrice: targetProj.targetPrice,
        color: targetColor,
        lineWidth: 1.5,
        lineStyle: 'dashed',
        locked,
      });
      if (showLabels) {
        const gainText = typeof targetProj.potentialGainPct === 'number' && Number.isFinite(targetProj.potentialGainPct)
          ? ` (${targetProj.potentialGainPct > 0 ? '+' : ''}${targetProj.potentialGainPct.toFixed(1)}%)`
          : '';
        drawings.push({
          id: `${drawingIdPrefix}:target-price-label`,
          kind: 'text',
          barIndex,
          price: targetProj.targetPrice,
          // RF3: two decimals, like the breakout label (the stored price has four).
          text: `Target ${targetProj.targetPrice.toFixed(2)}${gainText}`,
          color: targetColor,
          fontSize: 11,
          locked,
        });
      }
    }
    if (showInvalidationLevels && isFinitePrice(targetProj.stopLossPrice)) {
      drawings.push({
        id: `${drawingIdPrefix}:stop-price`,
        kind: 'ray',
        startIndex: barIndex,
        startPrice: targetProj.stopLossPrice,
        endIndex: Math.min(bars.length - 1, barIndex + 5),
        endPrice: targetProj.stopLossPrice,
        color: stopColor,
        lineWidth: 1.5,
        lineStyle: 'dashed',
        locked,
      });
      if (showLabels) {
        drawings.push({
          id: `${drawingIdPrefix}:stop-price-label`,
          kind: 'text',
          barIndex,
          price: targetProj.stopLossPrice,
          // RF3: two decimals (the stored price has four).
          text: `Stop Loss ${targetProj.stopLossPrice.toFixed(2)}`,
          color: stopColor,
          fontSize: 11,
          locked,
        });
      }
    }
    if (
      showTargetPrice &&
      targetProj.projectionLine &&
      isFinitePrice(targetProj.projectionLine.start.price) &&
      isFinitePrice(targetProj.projectionLine.end.price)
    ) {
      const startIndex = findScannerGeometryPointIndex(bars, targetProj.projectionLine.start);
      const endIndex = findScannerGeometryPointIndex(bars, targetProj.projectionLine.end);
      if (startIndex >= 0 && endIndex >= 0) {
        drawings.push({
          id: `${drawingIdPrefix}:projection-line`,
          kind: 'trendline',
          startIndex,
          startPrice: targetProj.projectionLine.start.price,
          endIndex,
          endPrice: targetProj.projectionLine.end.price,
          color: '#3b82f6',
          lineWidth: 1.5,
          lineStyle: 'dotted',
          locked,
        });
      }
    }
  }

  return drawings;
}

/** An alert compares the closing price with the drawing, so it has to be in the pane of the prices. */
function isDrawingAlertSupported(drawing: ChartDrawing): boolean {
  return isInPricePane(drawing) && isSupportedDrawingAlertDrawing(drawing);
}

function findBarIndexOnOrAfter(bars: OHLCBar[], date: string): number {
  const exactIndex = bars.findIndex((bar) => bar.date === date);
  if (exactIndex >= 0) return exactIndex;
  const nextIndex = bars.findIndex((bar) => bar.date > date);
  if (nextIndex >= 0) return nextIndex;
  return bars.length - 1;
}

function findScannerGeometryPointIndex(
  bars: OHLCBar[],
  point: { date: string; index?: number },
): number {
  const exactIndex = bars.findIndex((bar) => bar.date === point.date);
  if (exactIndex >= 0) {
    return exactIndex;
  }
  return findBarIndexOnOrAfter(bars, point.date);
}

function buildScannerPatternMapMarkerDrawings(
  entries: ScannerPatternMapEntry[],
  instrument: InstrumentKey | null,
  bars: OHLCBar[],
  palette?: PatternOverlayPalette,
): ChartDrawing[] {
  if (!instrument || bars.length === 0) return [];
  const visibleEntries = entries.filter(
    (entry) => entry.instrument.exchange === instrument.exchange && entry.instrument.symbol === instrument.symbol,
  );
  return clusterScannerPatternMapEntries(visibleEntries).flatMap((cluster) => {
    const barIndex = findBarIndexOnOrAfter(bars, cluster.date);
    if (barIndex < 0) return [];
    const representative = visibleEntries.find((entry) => entry.id === cluster.representativeId);
    const bar = bars[barIndex];
    if (!representative || !bar) return [];
    return [{
      id: cluster.id,
      kind: 'text' as const,
      barIndex,
      price: Math.max(bar.high, bar.close, bar.open),
      text: cluster.count > 1 ? `+${cluster.count}` : '◆',
      color: getScannerOverlayColor(representative.direction, representative.lifecycleStage, palette),
      fontSize: 12,
      locked: true,
    }];
  });
}

function buildScannerPatternMapGeometryDrawings(
  entries: ScannerPatternMapEntry[],
  instrument: InstrumentKey | null,
  bars: OHLCBar[],
  viewport: Viewport,
  displayOptions?: {
    targetDisplay?: ScannerChartOverlay['targetDisplay'];
    drawingOptions?: ScannerChartOverlay['drawingOptions'];
    palette?: PatternOverlayPalette;
    /** P1: faint outlines only; the selected episode is drawn in full by the overlay. */
    outlineOnly?: boolean;
  },
): ChartDrawing[] {
  if (!instrument || bars.length === 0) return [];
  const outlineOnly = displayOptions?.outlineOnly === true;
  const targetDisplay = outlineOnly ? 'none' : displayOptions?.targetDisplay;
  const drawingOptions = outlineOnly
    ? {
        showBoundaries: displayOptions?.drawingOptions?.showBoundaries !== false,
        showLabels: false,
        showBreakoutLevels: false,
        showNecklines: displayOptions?.drawingOptions?.showNecklines !== false,
        showInvalidationLevels: false,
        showPivotPoints: false,
      }
    : displayOptions?.drawingOptions;
  const visibleStart = Math.max(0, Math.floor(viewport.startIndex));
  const visibleEnd = Math.min(bars.length - 1, Math.ceil(viewport.endIndex));
  return entries.flatMap((entry) => {
    if (entry.instrument.exchange !== instrument.exchange || entry.instrument.symbol !== instrument.symbol) return [];
    const entryIndex = findBarIndexOnOrAfter(bars, entry.date);
    // ACP-01: keep a historical episode drawable while any part of its span
    // intersects the viewport, not only while its final bar does.
    const rawStartIndex = entry.patternStartDate ? findBarIndexOnOrAfter(bars, entry.patternStartDate) : entryIndex;
    const spanStart = Math.min(rawStartIndex, entryIndex);
    const spanEnd = Math.max(rawStartIndex, entryIndex);
    if (spanEnd < visibleStart || spanStart > visibleEnd) return [];
    const drawings = buildScannerOverlayDrawings(
      {
        id: `scanner-map-visible:${entry.id}`,
        instrument: entry.instrument,
        date: entry.date,
        scannerName: entry.scannerName,
        direction: entry.direction,
        score: entry.score,
        ...(entry.lifecycleStage ? { lifecycleStage: entry.lifecycleStage } : {}),
        ...(typeof entry.breakoutDistancePct === 'number' ? { breakoutDistancePct: entry.breakoutDistancePct } : {}),
        ...(targetDisplay !== undefined ? { targetDisplay } : {}),
        ...(drawingOptions !== undefined ? { drawingOptions } : {}),
        levels: entry.levels,
        geometry: entry.geometry,
        editable: false,
      },
      instrument,
      bars,
      displayOptions?.palette ? { palette: displayOptions.palette } : {},
    );
    if (!outlineOnly) return drawings;
    return drawings
      .filter((drawing) => drawing.kind !== 'text')
      .map((drawing) => ({ ...drawing, lineWidth: 1, lineStyle: 'dotted' as const }));
  });
}

function isFinitePrice(value: number): boolean {
  return Number.isFinite(value);
}

function getScannerOverlayColor(
  direction: ScannerChartOverlay['direction'],
  lifecycleStage?: ScannerChartOverlay['lifecycleStage'],
  // OV-2: theme-aware colours; without a palette the dark-theme values apply.
  palette?: PatternOverlayPalette,
): string {
  if (lifecycleStage === 'target-reached') return palette?.targetReached ?? '#5a9e82';
  if (lifecycleStage === 'failed') return palette?.failed ?? '#a8646a';
  if (lifecycleStage === 'expired') return palette?.expired ?? '#7f8a99';
  if (direction === 'bearish') return palette?.bearish ?? '#ff5757';
  if (direction === 'neutral') return palette?.neutral ?? '#f0c34e';
  return palette?.bullish ?? '#20d18b';
}

/** What was just added is to be seen, and the other drawings with it. */
function showNewDrawings(): void {
  if (useUiStore.getState().drawingsHidden) useUiStore.getState().setDrawingsHidden(false);
}

export function isScannerOverlayDrawingId(drawingId: string | null | undefined): boolean {
  return Boolean(drawingId?.startsWith('scanner-overlay:') || drawingId?.startsWith('scanner-multi:'));
}

function isScannerPatternMapMarkerDrawingId(drawingId: string | null | undefined): boolean {
  return Boolean(drawingId?.startsWith('scanner-map-marker:'));
}

const chartWrapStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  flex: 1,
  minWidth: 0,
  minHeight: 0,
  padding: '3px 3px 2px',
  gap: 3,
  background: 'var(--chart-wrap-bg)',
};

const chartViewportStyle: React.CSSProperties = {
  position: 'relative',
  flex: 1,
  minWidth: 0,
  minHeight: 0,
  overflow: 'hidden',
  background: 'var(--chart-viewport-bg)',
  border: '1px solid var(--border)',
  borderRadius: 'var(--panel-radius)',
  boxShadow: 'var(--shadow-lg), inset 0 1px 0 rgba(255,255,255,0.04)',
  outline: 'none',
};

const scrollbarWrapStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 4,
  minHeight: 24,
  padding: '0 4px',
  background: 'var(--bg2)',
  border: '1px solid var(--border)',
  borderRadius: 'var(--panel-radius)',
};

const bottomBarStartStyle: React.CSSProperties = {
  flex: '0 1 auto',
  minWidth: 0,
  display: 'flex',
  alignItems: 'stretch',
};

const scrollbarControlsStyle: React.CSSProperties = {
  flex: 1,
  minWidth: 0,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'flex-end',
  gap: 4,
};

const scrollbarViewportWrapStyle: React.CSSProperties = {
  flex: '0 1 50%',
  maxWidth: '50%',
  minWidth: 0,
};

const customScrollbarTrackStyle: React.CSSProperties = {
  position: 'relative',
  width: '100%',
  height: 12,
  borderRadius: 999,
  background: 'transparent',
  outline: 'none',
  touchAction: 'none',
  userSelect: 'none',
  cursor: 'pointer',
};

function customScrollbarThumbStyle(
  left: number,
  width: number,
  active: boolean,
  scrollable: boolean,
): React.CSSProperties {
  return {
    position: 'absolute',
    top: 1,
    left: 0,
    height: 10,
    width,
    transform: `translate3d(${left}px, 0, 0)`,
    willChange: 'transform, width',
    borderRadius: 999,
    background: active ? 'var(--scrollbar-thumb-hover)' : 'var(--scrollbar-thumb)',
    opacity: scrollable ? 1 : 0.45,
    cursor: scrollable ? (active ? 'grabbing' : 'grab') : 'default',
  };
}

const chartControlButtonStyle: React.CSSProperties = {
  height: 'calc(var(--control-h) - 4px)',
  minWidth: 22,
  padding: '0 5px',
  border: '1px solid var(--border2)',
  background: 'var(--bg3)',
  color: 'var(--text)',
  borderRadius: 4,
  cursor: 'pointer',
  fontSize: 'var(--chrome-font)',
  fontWeight: 600,
};

const dropHintStyle: React.CSSProperties = {
  position: 'absolute',
  right: 12,
  top: 12,
  padding: '6px 10px',
  border: '1px solid var(--accent)',
  background: 'var(--bg2)',
  color: 'var(--text)',
  borderRadius: 4,
  fontSize: 11,
};

const inlineTextEditorStyle = (
  { x, y, text }: InlineTextEditorState,
  viewportWidth: number,
  viewportHeight: number,
): React.CSSProperties => {
  // The field grows upward, as the text on the chart does: its last line stays over the point.
  const height = text.split('\n').length * INLINE_TEXT_LINE_HEIGHT + 8;
  return {
    ...inlineTextFieldStyle,
    left: Math.max(6, Math.min(x + 4, Math.max(6, viewportWidth - 210))),
    top: Math.max(6, Math.min(y - 4 - height, Math.max(6, viewportHeight - height - 6))),
    height,
  };
};

const INLINE_TEXT_LINE_HEIGHT = 17;

const inlineTextFieldStyle: React.CSSProperties = {
  position: 'absolute',
  zIndex: 20,
  width: 200,
  boxSizing: 'border-box',
  padding: '3px 6px',
  lineHeight: `${INLINE_TEXT_LINE_HEIGHT}px`,
  resize: 'none',
  overflow: 'hidden',
  whiteSpace: 'pre',
  border: '1px solid var(--accent)',
  borderRadius: 3,
  outline: 'none',
  background: 'var(--bg2)',
  color: 'var(--text)',
  fontSize: 13,
  fontFamily: '"Segoe UI", sans-serif',
  boxShadow: 'var(--shadow-lg)',
};

const hoverReadoutCardStyle: React.CSSProperties = {
  position: 'absolute',
  top: 12,
  right: 80,
  minWidth: 236,
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
  padding: '8px 10px',
  border: '1px solid var(--border)',
  borderRadius: 'var(--panel-radius)',
  background: 'var(--bg2)',
  boxShadow: 'var(--shadow-lg)',
  backdropFilter: 'blur(10px)',
  zIndex: 8,
};

const chartSettingsAnchorStyle = (
  top: number,
  side: 'left' | 'right' = 'right',
  offset = 8,
  bottom: number | null = null,
): React.CSSProperties => ({
  position: 'absolute',
  top: bottom === null ? top : 'auto',
  bottom: bottom ?? 'auto',
  right: side === 'right' ? offset : 'auto',
  left: side === 'left' ? offset : 'auto',
  zIndex: 12,
});

const axisScaleButtonStyle = (active: boolean, axisWidth: number): React.CSSProperties => ({
  position: 'absolute',
  right: 0,
  bottom: 0,
  zIndex: 12,
  width: axisWidth,
  height: PRICE_AXIS_HEADER_HEIGHT,
  padding: 0,
  border: `1px solid ${active ? 'var(--accent)' : 'var(--border)'}`,
  borderRadius: 0,
  background: active ? 'var(--accent-soft)' : 'var(--bg3)',
  color: active ? 'var(--text)' : 'var(--text-dim)',
  cursor: 'pointer',
  fontSize: 14,
  fontWeight: 700,
  textAlign: 'center',
  lineHeight: '20px',
  boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.04), 0 8px 18px rgba(0, 0, 0, 0.18)',
});

function isWithinPriceScaleZone(
  localX: number,
  localY: number,
  width: number,
  priceHeight: number,
  axisWidth: number,
  leftAxisWidth = 0,
): boolean {
  if (localY < 0 || localY > priceHeight) {
    return false;
  }

  return localX >= width - axisWidth || (leftAxisWidth > 0 && localX <= leftAxisWidth);
}

function clampAxisSettingsTop(localY: number, priceHeight: number): number {
  const buttonHalfHeight = 11;
  const minTop = 10;
  const maxTop = Math.max(minTop, priceHeight - 32);
  return Math.max(minTop, Math.min(maxTop, localY - buttonHalfHeight));
}

function isChartExternalOrDialogEvent(
  eventTarget: EventTarget | null,
  viewportElement: HTMLDivElement,
): boolean {
  if (typeof Node === 'undefined' || !(eventTarget instanceof Node)) {
    return false;
  }
  if (!viewportElement.contains(eventTarget)) {
    return true;
  }
  const element =
    typeof Element !== 'undefined' && eventTarget instanceof Element
      ? eventTarget
      : eventTarget.parentElement;
  return Boolean(element?.closest('[role="dialog"]'));
}
