import { useEffect, useRef, useState } from 'react';
import type { ChartType, OHLCBar } from '@/engine/types';
import type { LayoutMode } from '@/store/chartStoreTypes';
import { getDesktopApi } from '@/platform';
import { getActiveChartTab, useChartStore } from '@/store/chartStore';
import { useUiStore } from '@/store/uiStore';
import { chartPatternScannerDefinitions, runChartPatternScanner } from '@/features/chartPatterns';
import { detectDevelopingChartPatterns } from '@/features/chartPatterns/developingPatterns';
import {
  DEFAULT_TOOLBAR_CHART_PATTERN_IDS,
  resolveToolbarChartPatternSelection,
} from '@/features/chartPatterns/evaluation';
import {
  enrichPatternLifecycles,
  formatLifecycleStageLabel,
  isDevelopingLifecycleStage,
} from '@/features/chartPatterns/lifecycle';
import { enrichChartPatternResults } from '@/features/chartPatterns/qualityScoring';
import { loadCompleteChartHistory, scannerHistoryMatchesChart } from '@/features/chartPatterns/scanService';
import {
  buildToolbarChartPatternCacheKey,
  createToolbarChartPatternCache,
  type ToolbarChartPatternCache,
} from '@/features/chartPatterns/toolbarChartPatternCache';
import { runToolbarChartPatternEvaluation } from '@/features/chartPatterns/toolbarChartPatternService';
import {
  ALL_CHART_PATTERN_LIFECYCLE_STAGES,
  ALL_CHART_PATTERN_SCALES,
  applyToolbarChartPatternPreferences,
  CHART_PATTERN_SCALE_LABELS,
  CHART_PATTERN_STAGE_LABELS,
  DEFAULT_TOOLBAR_CHART_PATTERN_DRAWING_OPTIONS,
  DEFAULT_TOOLBAR_CHART_PATTERN_PREFERENCES,
  formatToolbarPatternAge,
  readStoredToolbarChartPatternPreferences,
  resolveToolbarChartPatternScanPlan,
  resolveVisibleStartDate,
  selectToolbarChartPatternView,
  SENSITIVITY_MIN_QUALITY,
  sliceBarsForToolbarScanPlan,
  TOOLBAR_CURRENT_SETUP_LOOKBACK_BARS,
  toolbarPreferencesForViewMode,
  writeStoredToolbarChartPatternPreferences,
  type ToolbarChartPatternDrawingOptions,
  type ToolbarChartPatternLifecycleFilter,
  type ToolbarChartPatternPreferences,
  type ToolbarChartPatternSensitivity,
  type ToolbarChartPatternTargetDisplay,
  type ToolbarChartPatternViewMode,
} from '@/features/chartPatterns/toolbarPreferences';
import type { ChartPatternLifecycleStage, ChartPatternScale } from '@/features/chartPatterns/types';
import {
  createChartPatternEvaluationExecutor,
  type ChartPatternEvaluationExecutor,
} from '@/features/chartPatterns/workerClient';
import { getLoadedScannerPriceBasis, sameScannerPriceBasis } from '@/features/scanner/scannerChartPriceBasis';
import { buildScannerTimeframeBars } from '@/features/scanner/scannerChartTimeframe';
import { buildScannerPatternMapEntries } from '@/features/scanner/scannerPatternMap';
import type { EodBar, ScannerResult } from '@/features/scanner/types';
import { detectPatterns, SUPPORTED_PATTERNS } from '@/engine/Patterns';
import { ChartHeader } from './ChartHeader';
import { CustomFormulaDialog } from './CustomFormulaDialog';
import { CompareOverlayDialog } from './CompareOverlayDialog';

export { DEFAULT_TOOLBAR_CHART_PATTERN_IDS };
export const AUTO_CHART_PATTERN_DEBOUNCE_MS = 150;

export function Toolbar() {
  const chartTabs = useChartStore((state) => state.chartTabs);
  const activeChartTabId = useChartStore((state) => state.activeChartTabId);
  const addIndicatorCatalog = useChartStore((state) => state.addIndicatorCatalog);
  const addCustomFormulaIndicator = useChartStore((state) => state.addCustomFormulaIndicator);
  const addCompareOverlay = useChartStore((state) => state.addCompareOverlay);
  const removeCompareOverlay = useChartStore((state) => state.removeCompareOverlay);
  const removeIndicator = useChartStore((state) => state.removeIndicator);
  const setShowVolume = useChartStore((state) => state.setShowVolume);
  const setChartType = useChartStore((state) => state.setChartType);
  const adjustedMode = useChartStore((state) => state.adjustedMode);
  const setAdjustedMode = useChartStore((state) => state.setAdjustedMode);
  const addToast = useChartStore((state) => state.addToast);
  const updateIndicator = useChartStore((state) => state.updateIndicator);
  const scrollToViewportStart = useChartStore((state) => state.scrollToViewportStart);
  const compareDialogOpen = useUiStore((state) => state.compareDialogOpen);
  const closeCompareDialog = useUiStore((state) => state.closeCompareDialog);
  const customFormulaCreateOpen = useUiStore((state) => state.customFormulaDialogOpen);
  const closeCustomFormulaDialog = useUiStore((state) => state.closeCustomFormulaDialog);
  const requestChartScreenshot = useUiStore((state) => state.requestChartScreenshot);
  const showScannerChartOverlay = useUiStore((state) => state.showScannerChartOverlay);
  const clearScannerChartOverlay = useUiStore((state) => state.clearScannerChartOverlay);
  const showScannerPatternMap = useUiStore((state) => state.showScannerPatternMap);
  const clearScannerPatternMap = useUiStore((state) => state.clearScannerPatternMap);
  const setScannerPatternMapVisibleGeometry = useUiStore((state) => state.setScannerPatternMapVisibleGeometry);
  const autoChartPatternsEnabled = useUiStore((state) => Boolean(state.autoChartPatternsEnabled));
  const setAutoChartPatternsEnabled = useUiStore((state) => state.setAutoChartPatternsEnabled);
  const openAlertManager = useUiStore((state) => state.openAlertManager);
  const openSignalSettingsDialog = useUiStore((state) => state.openSignalSettingsDialog);
  const openIndicatorPicker = useUiStore((state) => state.openIndicatorPicker);
  const setCommandPaletteOpen = useUiStore((state) => state.setCommandPaletteOpen);
  const signalRules = useUiStore((state) => state.signalRules);
  const signalSettingsDialogOpen = useUiStore((state) => state.signalSettingsDialogOpen);
  const [screenshotMenuOpen, setScreenshotMenuOpen] = useState(false);
  const [chartPatternScanRunning, setChartPatternScanRunning] = useState(false);
  const [chartPatternSettingsOpen, setChartPatternSettingsOpen] = useState(false);
  const [chartPatternSearch, setChartPatternSearch] = useState('');
  const [enabledChartPatternIds, setEnabledChartPatternIds] = useState<string[]>(() => readStoredToolbarChartPatternIds());
  const [chartPatternPrefs, setChartPatternPrefs] = useState<ToolbarChartPatternPreferences>(() =>
    readStoredToolbarChartPatternPreferences(),
  );
  const updateEnabledChartPatternIds = (nextIds: string[], isDefault = false) => {
    setEnabledChartPatternIds(nextIds);
    writeStoredToolbarChartPatternIds(isDefault ? null : nextIds);
  };
  const updateChartPatternPrefs = (nextPrefs: ToolbarChartPatternPreferences, isDefault = false) => {
    setChartPatternPrefs(nextPrefs);
    writeStoredToolbarChartPatternPreferences(isDefault ? null : nextPrefs);
  };
  const activeTab = getActiveChartTab(chartTabs, activeChartTabId);
  const activeDatabasePath = useChartStore((state) => state.snapshot?.activeDatabasePath ?? null);
  const isDatabaseTransitioning = useChartStore((state) => Boolean(state.isDatabaseTransitioning));
  const layoutMode = activeTab?.layoutMode ?? 'single';
  const showVolume = activeTab?.showVolume ?? true;
  const activeChartType = activeTab?.chartType ?? 'candles';
  const candlestickPatternIndicator = activeTab?.indicators.find((indicator) => indicator.kind === 'PATTERN') ?? null;
  const chartPatternExecutorRef = useRef<ChartPatternEvaluationExecutor | null>(null);
  const chartPatternScanRequestIdRef = useRef(0);
  const toolbarPatternCacheRef = useRef<ToolbarChartPatternCache | null>(null);
  const lastAutoScanRef = useRef<{ key: string; rawBars: readonly OHLCBar[] } | null>(null);
  const autoScanTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // CP-1: what a one-shot (manual) Chart Patterns click drew, and on which chart. Those drawings
  // are cleared when the chart changes symbol, timeframe or tab while auto-recognize is off.
  const oneShotDrawingRef = useRef<{
    context: string;
    overlayId: string | null;
    mapEntries: readonly unknown[] | null;
  } | null>(null);
  const handleRunChartPatternScanRef = useRef<
    ((options?: { forceRescan?: boolean; silent?: boolean; fromAutoEffect?: boolean }) => Promise<void>) | null
  >(null);

  const scannerChartOverlay = useUiStore((state) => state.scannerChartOverlay);
  const scannerPatternMap = useUiStore((state) => state.scannerPatternMap);
  const activeInstrument = activeTab?.instrument;
  const hasChartPatternDrawings = Boolean(
    activeInstrument &&
      ((scannerChartOverlay &&
        (!scannerChartOverlay.timeframe || scannerChartOverlay.timeframe === activeTab?.timeframe) &&
        scannerChartOverlay.instrument.exchange === activeInstrument.exchange &&
        scannerChartOverlay.instrument.symbol === activeInstrument.symbol) ||
        (scannerPatternMap?.entries &&
          scannerPatternMap.entries.length > 0 &&
          scannerPatternMap.entries.some(
            (e) =>
              (!e.timeframe || e.timeframe === activeTab?.timeframe) &&
              e.instrument.exchange === activeInstrument.exchange &&
              e.instrument.symbol === activeInstrument.symbol,
          )))
  );
  const isChartPatternActive = autoChartPatternsEnabled || hasChartPatternDrawings;

  const activeTabId = activeTab?.id ?? null;
  const activeInstrumentExchange = activeTab?.instrument?.exchange ?? null;
  const activeInstrumentSymbol = activeTab?.instrument?.symbol ?? null;
  const activeRequestedExchange = activeTab?.requestedInstrument?.exchange ?? null;
  const activeRequestedSymbol = activeTab?.requestedInstrument?.symbol ?? null;
  const activeTimeframe = activeTab?.timeframe ?? null;
  const activeRawBars = activeTab?.rawBars ?? null;
  const activeLoadedAdjusted = activeTab?.loadedAdjusted ?? null;
  const activeLoadedDividendAdjusted = activeTab?.loadedDividendAdjusted ?? null;
  const activeLoadedRightsAdjusted = activeTab?.loadedRightsAdjusted ?? null;
  const enabledChartPatternIdsKey = enabledChartPatternIds.join(',');
  const chartPatternPrefsKey = JSON.stringify(chartPatternPrefs);
  const activeChartContextKey = `${activeTabId ?? ''}|${activeInstrumentExchange ?? ''}|${activeInstrumentSymbol ?? ''}|${activeTimeframe ?? ''}`;
  const scannerChartOverlayRef = useRef(scannerChartOverlay);
  scannerChartOverlayRef.current = scannerChartOverlay;
  const scannerPatternMapRef = useRef(scannerPatternMap);
  scannerPatternMapRef.current = scannerPatternMap;

  // CP-1: a one-shot scan belongs to the chart it ran on. When that chart changes (symbol,
  // timeframe or tab) and auto-recognize is off, remove only the drawings that click made; an
  // overlay or Pattern Map put there since (for example by the Scanner window) is left alone.
  useEffect(() => {
    const drawn = oneShotDrawingRef.current;
    if (!drawn || drawn.context === activeChartContextKey) return;
    oneShotDrawingRef.current = null;
    if (autoChartPatternsEnabled) return;
    if (drawn.overlayId !== null && scannerChartOverlayRef.current?.id === drawn.overlayId) {
      clearScannerChartOverlay();
    }
    if (drawn.mapEntries !== null && scannerPatternMapRef.current?.entries === drawn.mapEntries) {
      clearScannerPatternMap();
    }
  }, [activeChartContextKey, autoChartPatternsEnabled, clearScannerChartOverlay, clearScannerPatternMap]);

  useEffect(() => {
    closeCustomFormulaDialog();
    setScreenshotMenuOpen(false);
  }, [activeChartTabId, closeCustomFormulaDialog]);

  useEffect(() => {
    toolbarPatternCacheRef.current?.clear();
    lastAutoScanRef.current = null;
  }, [activeDatabasePath]);

  useEffect(() => {
    chartPatternScanRequestIdRef.current += 1;
    chartPatternExecutorRef.current?.cancel();
    setChartPatternScanRunning((running) => (running ? false : running));
  }, [
    activeTabId,
    activeInstrumentExchange,
    activeInstrumentSymbol,
    activeRequestedExchange,
    activeRequestedSymbol,
    activeTimeframe,
    activeRawBars,
    activeLoadedAdjusted,
    activeLoadedDividendAdjusted,
    activeLoadedRightsAdjusted,
    activeDatabasePath,
    isDatabaseTransitioning,
  ]);

  useEffect(() => {
    if (autoScanTimerRef.current !== null) {
      clearTimeout(autoScanTimerRef.current);
      autoScanTimerRef.current = null;
    }

    if (!autoChartPatternsEnabled) {
      lastAutoScanRef.current = null;
      return;
    }

    if (
      chartPatternSettingsOpen ||
      isDatabaseTransitioning ||
      !activeTabId ||
      !activeInstrumentExchange ||
      !activeInstrumentSymbol ||
      !activeTimeframe ||
      !activeRawBars ||
      activeRawBars.length === 0 ||
      activeLoadedAdjusted === null ||
      activeLoadedDividendAdjusted === null ||
      activeLoadedRightsAdjusted === null
    ) {
      return;
    }

    // Wait while the active tab is mid-transition to a newly requested instrument.
    if (
      (activeRequestedExchange && activeRequestedExchange !== activeInstrumentExchange) ||
      (activeRequestedSymbol && activeRequestedSymbol !== activeInstrumentSymbol)
    ) {
      return;
    }

    const { scannerIds, minScore } = resolveToolbarChartPatternSelection();
    const contextKey = buildToolbarChartPatternCacheKey({
      databasePath: activeDatabasePath,
      exchange: activeInstrumentExchange,
      symbol: activeInstrumentSymbol,
      timeframe: activeTimeframe,
      priceBasis: {
        adjusted: activeLoadedAdjusted,
        includeDividendAdjustments: activeLoadedDividendAdjusted,
        includeRightsAdjustments: activeLoadedRightsAdjusted,
      },
      scannerIds,
      minScore,
      scope: resolveToolbarChartPatternScanPlan(chartPatternPrefs, resolveVisibleStartDate(activeTab)).scope,
    });
    const autoApplyKey = `${contextKey}|${chartPatternPrefsKey}`;

    if (
      lastAutoScanRef.current?.key === autoApplyKey &&
      lastAutoScanRef.current.rawBars === activeRawBars
    ) {
      return;
    }

    autoScanTimerRef.current = setTimeout(() => {
      autoScanTimerRef.current = null;
      void handleRunChartPatternScanRef.current?.({
        forceRescan: false,
        silent: true,
        fromAutoEffect: true,
      });
    }, AUTO_CHART_PATTERN_DEBOUNCE_MS);

    return () => {
      if (autoScanTimerRef.current !== null) {
        clearTimeout(autoScanTimerRef.current);
        autoScanTimerRef.current = null;
      }
    };
  }, [
    autoChartPatternsEnabled,
    chartPatternSettingsOpen,
    activeTabId,
    activeInstrumentExchange,
    activeInstrumentSymbol,
    activeRequestedExchange,
    activeRequestedSymbol,
    activeTimeframe,
    activeRawBars,
    activeLoadedAdjusted,
    activeLoadedDividendAdjusted,
    activeLoadedRightsAdjusted,
    activeDatabasePath,
    isDatabaseTransitioning,
    enabledChartPatternIdsKey,
    chartPatternPrefsKey,
  ]);

  useEffect(() => {
    return () => {
      if (autoScanTimerRef.current !== null) {
        clearTimeout(autoScanTimerRef.current);
        autoScanTimerRef.current = null;
      }
      chartPatternScanRequestIdRef.current += 1;
      chartPatternExecutorRef.current?.dispose();
      chartPatternExecutorRef.current = null;
      toolbarPatternCacheRef.current?.clear();
    };
  }, []);

  useEffect(() => {
    if (!screenshotMenuOpen) {
      return;
    }

    const closeMenu = () => setScreenshotMenuOpen(false);
    window.addEventListener('mousedown', closeMenu);
    window.addEventListener('blur', closeMenu);
    return () => {
      window.removeEventListener('mousedown', closeMenu);
      window.removeEventListener('blur', closeMenu);
    };
  }, [screenshotMenuOpen]);

  const handleRunChartPatternScan = async (options?: {
    forceRescan?: boolean;
    silent?: boolean;
    fromAutoEffect?: boolean;
  }) => {
    const forceRescan = options?.forceRescan === true;
    const silent = options?.silent === true;
    const fromAutoEffect = options?.fromAutoEffect === true;
    const instrument = activeTab?.instrument ?? activeTab?.requestedInstrument ?? null;
    if (!activeTab || !instrument) {
      if (!silent) {
        addToast('Open a chart before running chart-pattern scan.', 'warning', 'Scanner');
      }
      return;
    }

    // Toggle OFF if already active on this instrument or Auto mode is ON (unless explicitly rescanning or triggered by Auto mode)
    if (!forceRescan && !fromAutoEffect && isChartPatternActive) {
      if (autoScanTimerRef.current !== null) {
        clearTimeout(autoScanTimerRef.current);
        autoScanTimerRef.current = null;
      }
      chartPatternScanRequestIdRef.current += 1;
      chartPatternExecutorRef.current?.cancel();
      lastAutoScanRef.current = null;
      setAutoChartPatternsEnabled?.(false);
      setChartPatternScanRunning(false);
      clearScannerChartOverlay();
      clearScannerPatternMap();
      if (!silent) {
        addToast('Chart patterns removed from chart.', 'info', 'Scanner');
      }
      return;
    }

    const api = getDesktopApi();
    if (!api) {
      if (!silent) {
        addToast('Desktop API bridge is unavailable.', 'error', 'Scanner');
      }
      return;
    }

    const priceBasis = getLoadedScannerPriceBasis(activeTab);
    if (!priceBasis || activeTab.rawBars.length === 0 || useChartStore.getState().isDatabaseTransitioning) {
      chartPatternScanRequestIdRef.current += 1;
      chartPatternExecutorRef.current?.cancel();
      setChartPatternScanRunning(false);
      if (!silent) {
        addToast('Wait for the chart data to finish loading before scanning.', 'warning', 'Scanner');
      }
      return;
    }

    const databasePath = useChartStore.getState().snapshot?.activeDatabasePath ?? null;
    const { scannerIds, minScore } = resolveToolbarChartPatternSelection();
    // P1: Current setups use the Daily Scan's latest-bar check; Latest completed and History
    // scan the visible range (History can also scan the full history).
    const scanPlan = resolveToolbarChartPatternScanPlan(chartPatternPrefs, resolveVisibleStartDate(activeTab));
    const viewPrefs = toolbarPreferencesForViewMode(chartPatternPrefs);
    const cacheKey = buildToolbarChartPatternCacheKey({
      databasePath,
      exchange: instrument.exchange,
      symbol: instrument.symbol,
      timeframe: activeTab.timeframe,
      priceBasis,
      scannerIds,
      minScore,
      scope: scanPlan.scope,
    });
    const autoApplyKey = `${cacheKey}|${chartPatternPrefsKey}`;

    // CP-1: a click (or Scan Now) is a one-shot scan of this chart; it no longer turns on
    // auto-recognize. Auto mode is switched only by the settings checkbox.
    lastAutoScanRef.current = { key: autoApplyKey, rawBars: activeTab.rawBars };
    const scanContextKey = `${activeTab.id}|${activeTab.instrument?.exchange ?? ''}|${activeTab.instrument?.symbol ?? ''}|${activeTab.timeframe}`;

    const applyResults = (enrichedResults: ScannerResult[], bars: EodBar[]) => {
      const results = selectToolbarChartPatternView(
        applyToolbarChartPatternPreferences(enrichedResults, bars, viewPrefs),
        chartPatternPrefs,
        scanPlan.windowStartDate,
      );
      const definitionsMap = new Map(chartPatternScannerDefinitions.map((def) => [def.id, def]));
      const instrumentEntries = buildScannerPatternMapEntries(
        results.filter((r) => r.exchange === instrument.exchange && r.symbol === instrument.symbol),
        definitionsMap,
        { family: 'all', direction: 'all', priority: 'all', status: 'all' },
        {
          priceBasis,
          databasePath,
          contextBars: ACTIVE_CHART_PATTERN_CONTEXT_BARS,
          sourceBars: activeTab.rawBars,
          timeframe: activeTab.timeframe,
        },
      );

      const bestResult = selectBestChartPatternResult(results, bars);

      if (!bestResult && instrumentEntries.length === 0) {
        oneShotDrawingRef.current = null;
        clearScannerPatternMap();
        clearScannerChartOverlay();
        if (!silent) {
          // P1: say plainly when nothing is live instead of reaching back months.
          const floor = SENSITIVITY_MIN_QUALITY[chartPatternPrefs.sensitivity];
          const floorText = floor > 0 ? `, quality ${floor}+` : '';
          addToast(
            chartPatternPrefs.viewMode === 'current'
              ? `No current chart pattern on this ${activeTab.timeframe} chart (${instrument.exchange}:${instrument.symbol}${floorText}).`
              : chartPatternPrefs.viewMode === 'latest-completed'
                ? `No completed chart pattern in the visible range of ${instrument.exchange}:${instrument.symbol}.`
                : `No chart patterns matched ${instrument.exchange}:${instrument.symbol}.`,
            'info',
            'Scanner',
          );
        }
        return;
      }

      // ACP-01 / ACP-04B: draw the other episodes into the Pattern Map (P1: as faint
      // outlines), except in Latest completed, which draws one pattern.
      const mapEntries =
        chartPatternPrefs.viewMode === 'latest-completed'
          ? []
          : instrumentEntries.filter(
              (entry) => !bestResult || entry.date !== bestResult.date || entry.scannerId !== bestResult.scannerId,
            );
      if (mapEntries.length > 0) {
        showScannerPatternMap(mapEntries, {
          targetDisplay: chartPatternPrefs.targetDisplay,
          drawingOptions: chartPatternPrefs.drawingOptions,
          outlineOnly: true,
        });
        setScannerPatternMapVisibleGeometry(true);
      } else if (!forceRescan && scannerPatternMap) {
        clearScannerPatternMap();
      }

      // Display the single best, most prominent pattern cleanly as active overlay
      const overlayId = bestResult
        ? `${bestResult.exchange}:${bestResult.symbol}:${bestResult.scannerId}:${bestResult.date}:${Date.now()}`
        : null;
      oneShotDrawingRef.current = fromAutoEffect
        ? null
        : { context: scanContextKey, overlayId, mapEntries: mapEntries.length > 0 ? mapEntries : null };
      if (bestResult) {
        const bestStage = bestResult.chartPattern?.lifecycle?.stage;
        const bestDistancePct = bestResult.chartPattern?.lifecycle?.breakoutDistancePct;
        showScannerChartOverlay({
          id: overlayId!,
          instrument,
          date: bestResult.date,
          scannerName: bestResult.scannerName,
          scannerId: bestResult.scannerId,
          priceBasis,
          databasePath,
          contextBars: ACTIVE_CHART_PATTERN_CONTEXT_BARS,
          sourceBars: activeTab.rawBars,
          timeframe: activeTab.timeframe,
          direction: bestResult.direction,
          score: bestResult.score,
          ...(bestStage ? { lifecycleStage: bestStage } : {}),
          ...(typeof bestDistancePct === 'number' ? { breakoutDistancePct: bestDistancePct } : {}),
          targetDisplay: chartPatternPrefs.targetDisplay,
          drawingOptions: chartPatternPrefs.drawingOptions,
          levels: getScannerChartLevels(bestResult),
          geometry: bestResult.chartPattern?.geometry,
          editable: bestResult.chartPattern?.geometry?.family === 'range',
        });

        if (!silent) {
          const stageSuffix =
            bestStage && isDevelopingLifecycleStage(bestStage)
              ? ` [${formatLifecycleStageLabel(bestStage)}]`
              : '';
          const moreLabel = chartPatternPrefs.viewMode === 'current' ? 'more current' : 'historical';
          const age = formatToolbarPatternAge(bestResult.date, bars);
          addToast(
            chartPatternPrefs.viewMode === 'latest-completed'
              ? `${bestResult.scannerName} completed ${bestResult.date}${age ? ` (${age})` : ''} on ${activeTab.timeframe} chart. Click again to remove.`
              : `${bestResult.scannerName}${stageSuffix}${mapEntries.length > 0 ? ` (+${mapEntries.length} ${moreLabel})` : ''} recognized on ${activeTab.timeframe} chart. Click again to remove.`,
            'success',
            'Scanner',
          );
        }
      } else if (!silent) {
        addToast(
          `Found ${instrumentEntries.length} historical pattern milestone${instrumentEntries.length === 1 ? '' : 's'} across chart. Click again to remove.`,
          'success',
          'Scanner',
        );
      }
    };

    // ACP-03: serve automatic navigation hits instantaneously from the bounded
    // session cache when the exact rawBars reference and scan context match.
    // Manual clicks and forceRescan always perform a fresh scan.
    if (fromAutoEffect && !forceRescan) {
      const cachedResults = toolbarPatternCacheRef.current?.get(cacheKey, activeTab.rawBars) ?? null;
      if (cachedResults !== null) {
        const bars = buildScannerTimeframeBars(instrument.symbol, activeTab.rawBars, activeTab.timeframe);
        applyResults(cachedResults, bars);
        return;
      }
    }

    const scanRequestId = ++chartPatternScanRequestIdRef.current;
    chartPatternExecutorRef.current?.cancel();
    if (forceRescan) {
      clearScannerChartOverlay();
      clearScannerPatternMap();
    }
    setChartPatternScanRunning(true);
    try {
      const historyBars = await loadCompleteChartHistory(api, instrument, { ...priceBasis, databasePath });
      if (scanRequestId !== chartPatternScanRequestIdRef.current) {
        return;
      }
      const currentState = useChartStore.getState();
      const currentTab = getActiveChartTab(currentState.chartTabs, currentState.activeChartTabId);
      const currentPriceBasis = currentTab ? getLoadedScannerPriceBasis(currentTab) : null;
      if (currentState.isDatabaseTransitioning || currentState.activeChartTabId !== activeTab.id ||
        currentTab?.id !== activeTab.id || !currentPriceBasis || !sameScannerPriceBasis(priceBasis, currentPriceBasis) ||
        (currentTab.instrument?.exchange ?? null) !== (activeTab.instrument?.exchange ?? null) ||
        (currentTab.instrument?.symbol ?? null) !== (activeTab.instrument?.symbol ?? null) ||
        (currentTab.requestedInstrument?.exchange ?? null) !== (activeTab.requestedInstrument?.exchange ?? null) ||
        (currentTab.requestedInstrument?.symbol ?? null) !== (activeTab.requestedInstrument?.symbol ?? null) ||
        currentTab.rawBars !== activeTab.rawBars || currentTab.timeframe !== activeTab.timeframe ||
        (currentState.snapshot?.activeDatabasePath ?? null) !== databasePath) {
        if (!silent) {
          addToast('The chart changed while loading scan data. Run Chart Patterns again.', 'warning', 'Scanner');
        }
        return;
      }
      if (!scannerHistoryMatchesChart(historyBars, activeTab.rawBars)) {
        if (!silent) {
          addToast('Chart data differs from scan history. Reload the chart before scanning.', 'warning', 'Scanner');
        }
        return;
      }
      const bars = buildScannerTimeframeBars(instrument.symbol, activeTab.rawBars, activeTab.timeframe);
      if (bars.length < 20) {
        clearScannerPatternMap();
        clearScannerChartOverlay();
        if (!silent) {
          addToast(`Chart-pattern scan needs at least 20 ${activeTab.timeframe} bars.`, 'warning', 'Scanner');
        }
        return;
      }

      // P1: the evaluation sees only the plan's bars (the last 800, or the visible range
      // with its lead-in); the native backend reads the same window from the database.
      const scanBars = sliceBarsForToolbarScanPlan(bars, scanPlan);
      const evaluation = await runToolbarChartPatternEvaluation({
        target: { exchange: instrument.exchange, symbol: instrument.symbol },
        bars: scanBars,
        latestBarOnly: scanPlan.latestBarOnly,
        lookbackBars: scanPlan.latestBarOnly
          ? TOOLBAR_CURRENT_SETUP_LOOKBACK_BARS
          : scanPlan.windowStartDate
            ? scanBars.length
            : null,
        scannerIds,
        minScore,
        timeframe: activeTab.timeframe,
        priceBasis,
        databasePath,
        getActiveDatabasePath: () => useChartStore.getState().snapshot?.activeDatabasePath ?? null,
        executionMode: typeof Worker === 'undefined' ? 'responsive' : 'fast',
        getWorkerExecutor: () =>
          chartPatternExecutorRef.current ??
          (chartPatternExecutorRef.current = createChartPatternEvaluationExecutor()),
        shouldCancel: () => scanRequestId !== chartPatternScanRequestIdRef.current,
      });
      if (evaluation.cancelled || scanRequestId !== chartPatternScanRequestIdRef.current) {
        return;
      }
      const postEvalState = useChartStore.getState();
      const postEvalTab = getActiveChartTab(postEvalState.chartTabs, postEvalState.activeChartTabId);
      const postEvalPriceBasis = postEvalTab ? getLoadedScannerPriceBasis(postEvalTab) : null;
      if (postEvalState.isDatabaseTransitioning || postEvalState.activeChartTabId !== activeTab.id ||
        postEvalTab?.id !== activeTab.id || !postEvalPriceBasis || !sameScannerPriceBasis(priceBasis, postEvalPriceBasis) ||
        (postEvalTab.instrument?.exchange ?? null) !== (activeTab.instrument?.exchange ?? null) ||
        (postEvalTab.instrument?.symbol ?? null) !== (activeTab.instrument?.symbol ?? null) ||
        (postEvalTab.requestedInstrument?.exchange ?? null) !== (activeTab.requestedInstrument?.exchange ?? null) ||
        (postEvalTab.requestedInstrument?.symbol ?? null) !== (activeTab.requestedInstrument?.symbol ?? null) ||
        postEvalTab.rawBars !== activeTab.rawBars || postEvalTab.timeframe !== activeTab.timeframe ||
        (postEvalState.snapshot?.activeDatabasePath ?? null) !== databasePath) {
        if (!silent) {
          addToast('The chart changed while scanning. Run Chart Patterns again.', 'warning', 'Scanner');
        }
        return;
      }

      // ACP-04A + ACP-05A/B1: attach latest-bar developing/near-breakout candidates,
      // score all episodes causally, and compute post-breakout lifecycle states before
      // caching so preference/lifecycle filter toggles re-apply instantaneously.
      const developingResults = detectDevelopingChartPatterns({
        target: { exchange: instrument.exchange, symbol: instrument.symbol },
        bars: scanBars,
        scannerIds,
        existingConfirmed: evaluation.results,
      });
      const enrichedResults = enrichPatternLifecycles(
        enrichChartPatternResults([...evaluation.results, ...developingResults], scanBars),
        scanBars,
      );
      const cache =
        toolbarPatternCacheRef.current ??
        (toolbarPatternCacheRef.current = createToolbarChartPatternCache());
      cache.set(cacheKey, activeTab.rawBars, enrichedResults);
      applyResults(enrichedResults, bars);
    } catch (error) {
      if (scanRequestId !== chartPatternScanRequestIdRef.current) {
        return;
      }
      if (!silent) {
        addToast(
          `Failed to run chart-pattern scan: ${error instanceof Error ? error.message : String(error)}`,
          'error',
          'Scanner',
        );
      }
    } finally {
      if (scanRequestId === chartPatternScanRequestIdRef.current) {
        setChartPatternScanRunning(false);
      }
    }
  };
  handleRunChartPatternScanRef.current = handleRunChartPatternScan;

  const handleToggleCandlestickPatterns = () => {
    if (!activeTab) {
      addToast('Open a chart before running candlestick-pattern scan.', 'warning', 'Chart');
      return;
    }

    if (candlestickPatternIndicator) {
      removeIndicator(candlestickPatternIndicator.id);
      addToast('Removed candlestick patterns from chart.', 'info', 'Chart');
      return;
    }

    if (activeTab.rawBars.length < 5) {
      addToast('Candlestick-pattern scan needs more loaded bars on the active chart.', 'warning', 'Chart');
      return;
    }

    const allPatternIds = getAllCandlestickPatternIds();
    addIndicatorCatalog('patterns');

    const markers = detectPatterns(activeTab.rawBars, allPatternIds, '#2563eb');
    const latestMarker = markers[markers.length - 1] ?? null;
    if (latestMarker) {
      const markerDate = activeTab.rawBars[latestMarker.index]?.date;
      const barIndex = markerDate ? findBarIndexOnOrAfter(activeTab.displayBars, markerDate) : latestMarker.index;
      if (barIndex >= 0) {
        const span = Math.max(activeTab.visibleBarCount || 120, 20);
        scrollToViewportStart(Math.max(0, barIndex - Math.floor(span / 2)));
      }
      addToast(
        `${markers.length} candlestick pattern marker${markers.length === 1 ? '' : 's'} found; centered latest ${latestMarker.label}.`,
        'success',
        'Chart',
      );
      return;
    }

    addToast('Candlestick pattern detector added to chart.', 'success', 'Chart');
  };

  return (
    <div style={toolbarStyle}>
      <div style={toolbarControlsStyle}>
        <div style={toolbarClusterStyle}>
          <ChartHeader inline />
        </div>
        <div style={toolbarClusterStyle}>
          <select
            value={activeChartType}
            onChange={(event) => setChartType(event.target.value as ChartType)}
            style={toolbarSelectStyle}
            title="Chart type"
          >
            {CHART_TYPE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => setShowVolume(!showVolume)}
            aria-pressed={showVolume}
            style={showVolume ? activeActionButtonStyle : actionButtonStyle}
            title={showVolume ? 'Hide chart volume overlay' : 'Show chart volume overlay'}
          >
            Volume
          </button>
        </div>
        <div style={toolbarClusterStyle}>
          <button
            type="button"
            onClick={() => {
              const next = !adjustedMode;
              setAdjustedMode(next);
            }}
            aria-pressed={adjustedMode}
            style={adjustedMode ? activeActionButtonStyle : actionButtonStyle}
            title={activeTab?.instrument && activeTab.loadedAdjusted !== adjustedMode
              ? `Capital adjustment ${adjustedMode ? 'ON' : 'OFF'} requested. Chart data has not yet loaded in this mode. Click to change mode.`
              : adjustedMode ? 'Capital adjustment ON (Splits & Bonuses adjusted). Click to show raw prices.' : 'Capital adjustment OFF (Showing raw prices). Click to adjust for Splits & Bonuses.'}
          >
            Adj
          </button>
        </div>
        <div style={toolbarClusterStyle}>
          <button
            type="button"
            onClick={openIndicatorPicker}
            style={{ ...actionButtonStyle, minWidth: 80 }}
            title="Search and add indicators"
          >
            Indicators
          </button>
          <button
            type="button"
            onClick={openAlertManager}
            style={{ ...actionButtonStyle, minWidth: 52 }}
            title="Open Alert Manager"
          >
            Alerts
          </button>
          <button
            type="button"
            onClick={openSignalSettingsDialog}
            aria-haspopup="dialog"
            aria-expanded={signalSettingsDialogOpen}
            style={{ ...(signalRules.length > 0 ? activeActionButtonStyle : actionButtonStyle), minWidth: 58 }}
            title="Configure Visual Crossover Signals & Alerts"
          >
            Signals{signalRules.length > 0 ? ` (${signalRules.length})` : ''}
          </button>
        </div>
        <div style={toolbarClusterStyle}>
          <button
            type="button"
            onClick={() => {
              void handleRunChartPatternScan();
            }}
            aria-pressed={isChartPatternActive}
            disabled={chartPatternScanRunning}
            style={{ ...(isChartPatternActive ? activeActionButtonStyle : actionButtonStyle), minWidth: 104, opacity: chartPatternScanRunning ? 0.65 : 1 }}
            title={
              autoChartPatternsEnabled
                ? 'Auto Chart Patterns ON (updates on symbol/timeframe change). Click to turn off.'
                : isChartPatternActive
                  ? 'Remove chart patterns from chart'
                  : `Scan chart patterns once on this ${activeTab?.timeframe ?? 'D'} chart (auto-recognize is in the settings)`
            }
          >
            {chartPatternScanRunning ? 'Scanning...' : 'Chart Patterns'}
          </button>
          <button
            type="button"
            onClick={() => setChartPatternSettingsOpen((open) => !open)}
            style={{ ...(chartPatternSettingsOpen ? activeActionButtonStyle : actionButtonStyle), minWidth: 24, padding: '0 6px' }}
            title={`Configure which chart patterns to scan (${enabledChartPatternIds.length}/${chartPatternScannerDefinitions.length} enabled)`}
            aria-label="Configure toolbar chart patterns"
          >
            ⚙
          </button>
          <button
            type="button"
            onClick={handleToggleCandlestickPatterns}
            aria-pressed={Boolean(candlestickPatternIndicator)}
            style={{ ...(candlestickPatternIndicator ? activeActionButtonStyle : actionButtonStyle), minWidth: 64 }}
            title={candlestickPatternIndicator ? 'Remove candlestick patterns from chart' : 'Scan and plot candlestick patterns on chart'}
          >
            Candles
          </button>
        </div>
      </div>
      {chartPatternSettingsOpen ? (
        <ToolbarChartPatternSettingsModal
          enabledIds={enabledChartPatternIds}
          autoEnabled={autoChartPatternsEnabled}
          preferences={chartPatternPrefs}
          onChangePreferences={updateChartPatternPrefs}
          onToggleAuto={(nextEnabled) => {
            if (!nextEnabled) {
              if (autoScanTimerRef.current !== null) {
                clearTimeout(autoScanTimerRef.current);
                autoScanTimerRef.current = null;
              }
              chartPatternScanRequestIdRef.current += 1;
              chartPatternExecutorRef.current?.cancel();
              lastAutoScanRef.current = null;
              setAutoChartPatternsEnabled?.(false);
              setChartPatternScanRunning(false);
              clearScannerChartOverlay();
              clearScannerPatternMap();
            } else {
              lastAutoScanRef.current = null;
              setAutoChartPatternsEnabled?.(true);
            }
          }}
          search={chartPatternSearch}
          onSearchChange={setChartPatternSearch}
          onChangeIds={updateEnabledChartPatternIds}
          onClose={() => setChartPatternSettingsOpen(false)}
          onScanNow={() => {
            setChartPatternSettingsOpen(false);
            void handleRunChartPatternScan({ forceRescan: true });
          }}
        />
      ) : null}
      <button
        type="button"
        style={actionButtonStyle}
        onClick={() => setCommandPaletteOpen(true)}
        title="Open command palette (Ctrl+K)"
      >
        Commands
      </button>
      <div style={screenshotControlStyle} onMouseDown={(event) => event.stopPropagation()}>
        <button
          type="button"
          style={screenshotButtonStyle(screenshotMenuOpen)}
          onClick={() => setScreenshotMenuOpen((open) => !open)}
          aria-expanded={screenshotMenuOpen}
          aria-label="Take chart screenshot"
          title="Take chart screenshot"
        >
          📷
        </button>
        {screenshotMenuOpen ? (
          <div style={screenshotMenuStyle}>
            <button
              type="button"
              style={screenshotMenuItemStyle}
              onClick={() => {
                setScreenshotMenuOpen(false);
                requestChartScreenshot('save');
              }}
            >
              Save PNG
            </button>
            <button
              type="button"
              style={screenshotMenuItemStyle}
              onClick={() => {
                setScreenshotMenuOpen(false);
                requestChartScreenshot('copy');
              }}
            >
              Copy image
            </button>
          </div>
        ) : null}
      </div>

      {customFormulaCreateOpen ? (
        <CustomFormulaDialog
          onSubmit={(draft) => {
            addCustomFormulaIndicator(draft);
            closeCustomFormulaDialog();
          }}
          onClose={closeCustomFormulaDialog}
        />
      ) : null}

      {compareDialogOpen ? (
        <CompareOverlayDialog
          compareOverlays={activeTab?.compareOverlays ?? []}
          onAdd={(instrument) => void addCompareOverlay(instrument)}
          onRemove={removeCompareOverlay}
          onClose={closeCompareDialog}
        />
      ) : null}
    </div>
  );
}

export function runActiveChartPatternScan(
  instrument: { exchange: string; symbol: string },
  bars: EodBar[],
): ScannerResult[] {
  // Evaluate user-selected chart patterns (or default 40 confirmed macro patterns when no custom selection is stored)
  let selectedIds: Set<string> | null = null;
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      const raw = window.localStorage.getItem('eod-chart.toolbar-chart-patterns.ids.v1');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          selectedIds = new Set(parsed.filter((id): id is string => typeof id === 'string'));
        }
      }
    } catch {}
  }
  const unconfirmedNeutralIds = new Set([
    'chart_rectangle_range',
    'chart_diamond_pattern',
    'chart_broadening_formation',
    'chart_coil_volatility_squeeze',
  ]);
  const macroDefinitions = chartPatternScannerDefinitions.filter((definition) => {
    const family = definition.chartPattern?.family;
    if (selectedIds) return selectedIds.has(definition.id);
    const isCandleMicro = definition.id.includes('mat_hold') || definition.id.includes('three_methods');
    return (
      family !== 'gap' &&
      definition.scannerType !== 'gap' &&
      !isCandleMicro &&
      !unconfirmedNeutralIds.has(definition.id)
    );
  });

  if (macroDefinitions.length === 0 || bars.length < ACTIVE_CHART_PATTERN_MIN_BARS) {
    return [];
  }

  const completedGroups: ScannerResult[] = [];
  const activeGroups = new Map<string, ScannerResult>();

  for (let endIndex = ACTIVE_CHART_PATTERN_MIN_BARS; endIndex <= bars.length; endIndex += 1) {
    const contextBars = bars.slice(Math.max(0, endIndex - ACTIVE_CHART_PATTERN_CONTEXT_BARS), endIndex);
    const activeKeys = new Set<string>();
    macroDefinitions.forEach((definition) => {
      const result = runChartPatternScanner(
        {
          symbol: instrument.symbol,
          exchange: instrument.exchange,
          instrument,
          bars: contextBars,
        },
        definition,
      );
      if (!result?.matched || !result.chartPattern) {
        return;
      }
      const key = `${result.scannerId}:${result.direction ?? ''}`;
      activeKeys.add(key);
      const active = activeGroups.get(key);
      if (active?.history) {
        active.history.lastMatchedDate = result.date;
        active.history.matchCount += 1;
        return;
      }
      activeGroups.set(key, {
        ...result,
        history: {
          firstMatchedDate: result.date,
          lastMatchedDate: result.date,
          matchCount: 1,
        },
      });
    });

    activeGroups.forEach((group, key) => {
      if (!activeKeys.has(key)) {
        completedGroups.push(group);
        activeGroups.delete(key);
      }
    });
  }

  completedGroups.push(...activeGroups.values());
  return completedGroups.sort(
    (first, second) =>
      second.date.localeCompare(first.date) ||
      first.scannerId.localeCompare(second.scannerId) ||
      (first.direction ?? '').localeCompare(second.direction ?? ''),
  );
}

function clusterNearbyMacroResults(results: ScannerResult[], bars: EodBar[]): ScannerResult[] {
  if (results.length <= 1) return results;
  const sorted = [...results].sort((a, b) => a.date.localeCompare(b.date));
  const clustered: ScannerResult[] = [];

  for (const current of sorted) {
    const currentIdx = bars.findIndex((b) => b.date === current.date);
    const existingIndex = clustered.findIndex((c) => {
      if (c.scannerId !== current.scannerId && c.chartPattern?.family !== current.chartPattern?.family) return false;
      const cIdx = bars.findIndex((b) => b.date === c.date);
      return Math.abs(currentIdx - cIdx) <= 12;
    });

    if (existingIndex >= 0) {
      if ((current.score ?? 0) > (clustered[existingIndex].score ?? 0)) {
        clustered[existingIndex] = current;
      }
    } else {
      clustered.push(current);
    }
  }

  return clustered;
}

function getAllCandlestickPatternIds(): string[] {
  return SUPPORTED_PATTERNS.map((pattern) => pattern.id);
}

const ACTIVE_CHART_PATTERN_MIN_BARS = 20;
const ACTIVE_CHART_PATTERN_CONTEXT_BARS = 520;
const TOOLBAR_CHART_PATTERN_STORAGE_KEY = 'eod-chart.toolbar-chart-patterns.ids.v1';

export function readStoredToolbarChartPatternIds(): string[] {
  if (typeof window === 'undefined' || !window.localStorage) {
    return DEFAULT_TOOLBAR_CHART_PATTERN_IDS;
  }
  try {
    const raw = window.localStorage.getItem(TOOLBAR_CHART_PATTERN_STORAGE_KEY);
    if (!raw) return DEFAULT_TOOLBAR_CHART_PATTERN_IDS;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return DEFAULT_TOOLBAR_CHART_PATTERN_IDS;
    const validIds = new Set(chartPatternScannerDefinitions.map((def) => def.id));
    return parsed.filter((id): id is string => typeof id === 'string' && validIds.has(id));
  } catch {
    return DEFAULT_TOOLBAR_CHART_PATTERN_IDS;
  }
}

export function writeStoredToolbarChartPatternIds(ids: string[] | null): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    if (ids === null) {
      window.localStorage.removeItem(TOOLBAR_CHART_PATTERN_STORAGE_KEY);
    } else {
      window.localStorage.setItem(TOOLBAR_CHART_PATTERN_STORAGE_KEY, JSON.stringify(ids));
    }
  } catch {}
}

interface ToolbarChartPatternSettingsModalProps {
  enabledIds: string[];
  autoEnabled: boolean;
  preferences: ToolbarChartPatternPreferences;
  onChangePreferences: (nextPrefs: ToolbarChartPatternPreferences, isDefault?: boolean) => void;
  onToggleAuto: (enabled: boolean) => void;
  search: string;
  onSearchChange: (value: string) => void;
  onChangeIds: (nextIds: string[], isDefault?: boolean) => void;
  onClose: () => void;
  onScanNow: () => void;
}

function ToolbarChartPatternSettingsModal({
  enabledIds,
  autoEnabled,
  preferences,
  onChangePreferences,
  onToggleAuto,
  search,
  onSearchChange,
  onChangeIds,
  onClose,
  onScanNow,
}: ToolbarChartPatternSettingsModalProps) {
  const enabledSet = new Set(enabledIds);
  const enabledScaleSet = new Set<ChartPatternScale>(preferences.enabledScales);
  const enabledStageSet = new Set<ChartPatternLifecycleStage>(
    preferences.enabledStages ?? ALL_CHART_PATTERN_LIFECYCLE_STAGES,
  );
  const drawingOpts = preferences.drawingOptions ?? DEFAULT_TOOLBAR_CHART_PATTERN_DRAWING_OPTIONS;
  const query = search.trim().toLowerCase();
  const categories = Array.from(
    chartPatternScannerDefinitions.reduce((map, def) => {
      if (query && !def.name.toLowerCase().includes(query) && !def.categoryName.toLowerCase().includes(query)) {
        return map;
      }
      const list = map.get(def.categoryName) ?? [];
      list.push(def);
      map.set(def.categoryName, list);
      return map;
    }, new Map<string, typeof chartPatternScannerDefinitions>()),
  );

  const togglePattern = (id: string) => {
    const next = new Set(enabledSet);
    if (next.has(id)) {
      next.delete(id);
    } else {
      next.add(id);
    }
    onChangeIds(chartPatternScannerDefinitions.map((d) => d.id).filter((dId) => next.has(dId)));
  };

  const toggleCategory = (defs: typeof chartPatternScannerDefinitions) => {
    const allChecked = defs.every((d) => enabledSet.has(d.id));
    const next = new Set(enabledSet);
    defs.forEach((d) => {
      if (allChecked) {
        next.delete(d.id);
      } else {
        next.add(d.id);
      }
    });
    onChangeIds(chartPatternScannerDefinitions.map((d) => d.id).filter((dId) => next.has(dId)));
  };

  const toggleScale = (scale: ChartPatternScale) => {
    const next = new Set(enabledScaleSet);
    if (next.has(scale)) {
      next.delete(scale);
    } else {
      next.add(scale);
    }
    onChangePreferences({
      ...preferences,
      enabledScales: ALL_CHART_PATTERN_SCALES.filter((s) => next.has(s)),
    });
  };

  const toggleStage = (stage: ChartPatternLifecycleStage) => {
    const next = new Set(enabledStageSet);
    if (next.has(stage)) {
      next.delete(stage);
    } else {
      next.add(stage);
    }
    onChangePreferences({
      ...preferences,
      enabledStages: ALL_CHART_PATTERN_LIFECYCLE_STAGES.filter((s) => next.has(s)),
    });
  };

  const toggleDrawingOption = (key: keyof ToolbarChartPatternDrawingOptions) => {
    onChangePreferences({
      ...preferences,
      drawingOptions: {
        ...drawingOpts,
        [key]: !drawingOpts[key],
      },
    });
  };

  return (
    <div
      role="dialog"
      aria-label="Chart Patterns Settings"
      onMouseDown={(e) => e.stopPropagation()}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 999,
        background: 'rgba(0, 0, 0, 0.45)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
      onClick={onClose}
    >
      <div
        style={{
          width: 620,
          maxWidth: '94vw',
          maxHeight: '86vh',
          display: 'flex',
          flexDirection: 'column',
          background: 'var(--bg2)',
          border: '1px solid var(--border2)',
          borderRadius: 6,
          boxShadow: 'var(--shadow-lg)',
          color: 'var(--text)',
          overflow: 'hidden',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '10px 14px',
            borderBottom: '1px solid var(--border)',
            background: 'var(--bg3)',
          }}
        >
          <div style={{ fontWeight: 700, fontSize: 13 }}>
            Toolbar Chart Patterns Settings ({enabledIds.length} / {chartPatternScannerDefinitions.length} enabled)
          </div>
          <button type="button" onClick={onClose} style={{ ...actionButtonStyle, minWidth: 24, padding: '0 6px' }}>
            ✕
          </button>
        </div>

        <div
          style={{
            display: 'grid',
            gap: 8,
            padding: '8px 14px',
            borderBottom: '1px solid var(--border)',
            background: 'var(--bg2)',
            fontSize: 11.5,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={autoEnabled}
                onChange={(event) => onToggleAuto(event.target.checked)}
              />
              Auto-recognize on symbol &amp; timeframe changes
            </label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={preferences.avoidOverlaps}
                onChange={(event) =>
                  onChangePreferences({ ...preferences, avoidOverlaps: event.target.checked })
                }
              />
              Avoid overlapping drawings (keep nested)
            </label>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={preferences.showDeveloping}
                onChange={(event) =>
                  onChangePreferences({ ...preferences, showDeveloping: event.target.checked })
                }
              />
              Show developing / near-breakout patterns
            </label>
            {/* P1: one Mode switch replaces Study/Trading and All visible/Latest only. */}
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <span style={{ color: 'var(--text-dim)', fontWeight: 600 }}>Mode</span>
              <select
                data-testid="toolbar-chart-pattern-view-mode"
                value={preferences.viewMode}
                onChange={(event) =>
                  onChangePreferences({
                    ...preferences,
                    viewMode: event.target.value as ToolbarChartPatternViewMode,
                  })
                }
                style={toolbarSelectStyle}
                title="Current setups: the Daily Scan's latest-bar check. Latest completed: the most recent completed pattern in the visible range. History: every episode, for study."
              >
                <option value="current">Current setups</option>
                <option value="latest-completed">Latest completed</option>
                <option value="history">History (study)</option>
              </select>
            </label>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            {preferences.viewMode === 'history' ? (
              <label
                style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}
                title="Off: patterns ending in the visible range. On: the whole history."
              >
                <input
                  type="checkbox"
                  data-testid="toolbar-chart-pattern-full-history"
                  checked={preferences.fullHistory}
                  onChange={(event) =>
                    onChangePreferences({ ...preferences, fullHistory: event.target.checked })
                  }
                />
                Full history
              </label>
            ) : null}
            <label
              style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
              title={preferences.viewMode === 'history' ? undefined : 'Lifecycle applies to History mode.'}
            >
              <span style={{ color: 'var(--text-dim)', fontWeight: 600 }}>Lifecycle</span>
              <select
                disabled={preferences.viewMode !== 'history'}
                value={preferences.lifecycleFilter}
                onChange={(event) =>
                  onChangePreferences({
                    ...preferences,
                    lifecycleFilter: event.target.value as ToolbarChartPatternLifecycleFilter,
                  })
                }
                style={toolbarSelectStyle}
              >
                <option value="all">All stages</option>
                <option value="active-and-developing">Active &amp; Developing</option>
                <option value="developing-only">Developing only</option>
                <option value="confirmed-only">Confirmed only</option>
              </select>
            </label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <span style={{ color: 'var(--text-dim)', fontWeight: 600 }}>Targets</span>
              <select
                value={preferences.targetDisplay}
                onChange={(event) =>
                  onChangePreferences({
                    ...preferences,
                    targetDisplay: event.target.value as ToolbarChartPatternTargetDisplay,
                  })
                }
                style={toolbarSelectStyle}
              >
                <option value="all">All targets</option>
                <option value="awaiting">Awaiting targets</option>
                <option value="reached">Reached targets</option>
                <option value="none">Hide targets</option>
              </select>
            </label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <span style={{ color: 'var(--text-dim)', fontWeight: 600 }}>Sensitivity</span>
              <select
                value={preferences.sensitivity}
                onChange={(event) =>
                  onChangePreferences({
                    ...preferences,
                    sensitivity: event.target.value as ToolbarChartPatternSensitivity,
                  })
                }
                style={toolbarSelectStyle}
              >
                <option value="conservative">Conservative (75+)</option>
                <option value="balanced">Balanced (55+)</option>
                <option value="aggressive">Aggressive (All)</option>
              </select>
            </label>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span style={{ color: 'var(--text-dim)', fontWeight: 600 }}>Pattern Status:</span>
            {ALL_CHART_PATTERN_LIFECYCLE_STAGES.map((stage) => (
              <label key={stage} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={enabledStageSet.has(stage)}
                  onChange={() => toggleStage(stage)}
                />
                <span>{CHART_PATTERN_STAGE_LABELS[stage]}</span>
              </label>
            ))}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span style={{ color: 'var(--text-dim)', fontWeight: 600 }}>Pattern Size:</span>
            {ALL_CHART_PATTERN_SCALES.map((scale) => (
              <label key={scale} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={enabledScaleSet.has(scale)}
                  onChange={() => toggleScale(scale)}
                />
                <span>{CHART_PATTERN_SCALE_LABELS[scale]}</span>
              </label>
            ))}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span style={{ color: 'var(--text-dim)', fontWeight: 600 }}>Drawing Options:</span>
            {(
              [
                ['showBoundaries', 'Boundaries'],
                ['showLabels', 'Pattern names'],
                ['showBreakoutLevels', 'Breakout levels'],
                ['showNecklines', 'Necklines'],
                ['showInvalidationLevels', 'Invalidation levels'],
                ['showPivotPoints', 'Pivot points'],
              ] as const
            ).map(([key, label]) => (
              <label key={key} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={drawingOpts[key]}
                  onChange={() => toggleDrawingOption(key)}
                />
                <span>{label}</span>
              </label>
            ))}
          </div>
        </div>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            padding: '8px 14px',
            borderBottom: '1px solid var(--border)',
            flexWrap: 'wrap',
          }}
        >
          <input
            type="text"
            value={search}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Filter chart patterns..."
            style={{
              flex: 1,
              minWidth: 160,
              height: 26,
              padding: '0 8px',
              borderRadius: 4,
              border: '1px solid var(--border2)',
              background: 'var(--bg3)',
              color: 'var(--text)',
              fontSize: 12,
            }}
          />
          <button
            type="button"
            style={actionButtonStyle}
            onClick={() => {
              onChangeIds(DEFAULT_TOOLBAR_CHART_PATTERN_IDS, true);
              onChangePreferences(
                {
                  ...DEFAULT_TOOLBAR_CHART_PATTERN_PREFERENCES,
                  enabledScales: [...DEFAULT_TOOLBAR_CHART_PATTERN_PREFERENCES.enabledScales],
                  enabledStages: [...DEFAULT_TOOLBAR_CHART_PATTERN_PREFERENCES.enabledStages],
                  drawingOptions: { ...DEFAULT_TOOLBAR_CHART_PATTERN_DRAWING_OPTIONS },
                },
                true,
              );
            }}
            title="Restore default 40 confirmed macro patterns and display settings"
          >
            Reset Defaults
          </button>
          <button
            type="button"
            style={actionButtonStyle}
            onClick={() => onChangeIds(chartPatternScannerDefinitions.map((d) => d.id))}
          >
            Select All ({chartPatternScannerDefinitions.length})
          </button>
          <button type="button" style={actionButtonStyle} onClick={() => onChangeIds([])}>
            Clear All
          </button>
        </div>

        <div style={{ flex: 1, overflowY: 'auto', padding: '10px 14px', display: 'grid', gap: 12 }}>
          {categories.map(([categoryName, defs]) => {
            const checkedCount = defs.filter((d) => enabledSet.has(d.id)).length;
            const allChecked = checkedCount === defs.length && defs.length > 0;
            return (
              <div
                key={categoryName}
                style={{
                  border: '1px solid var(--border)',
                  borderRadius: 5,
                  padding: '8px 10px',
                  background: 'var(--bg3)',
                }}
              >
                <label
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    fontWeight: 700,
                    fontSize: 12,
                    marginBottom: 8,
                    cursor: 'pointer',
                  }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <input
                      type="checkbox"
                      checked={allChecked}
                      onChange={() => toggleCategory(defs)}
                    />
                    {categoryName}
                  </span>
                  <span style={{ fontSize: 11, color: 'var(--text-dim)', fontWeight: 500 }}>
                    {checkedCount} / {defs.length}
                  </span>
                </label>
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))',
                    gap: '5px 10px',
                  }}
                >
                  {defs.map((def) => {
                    const checked = enabledSet.has(def.id);
                    const dir = def.chartPattern?.signalDirection ?? 'neutral';
                    const badgeColor =
                      dir === 'bullish' ? '#20d18b' : dir === 'bearish' ? '#ff5757' : '#f0c34e';
                    return (
                      <label
                        key={def.id}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 6,
                          fontSize: 11.5,
                          padding: '3px 6px',
                          borderRadius: 4,
                          cursor: 'pointer',
                          background: checked ? 'var(--accent-soft)' : 'transparent',
                        }}
                      >
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => togglePattern(def.id)}
                          />
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {def.name}
                          </span>
                        </span>
                        <span style={{ fontSize: 10, color: badgeColor, fontWeight: 600, flexShrink: 0 }}>
                          {dir === 'bullish' ? 'Bull' : dir === 'bearish' ? 'Bear' : 'Neut'}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'flex-end',
            gap: 8,
            padding: '8px 14px',
            borderTop: '1px solid var(--border)',
            background: 'var(--bg3)',
          }}
        >
          <button type="button" style={actionButtonStyle} onClick={onClose}>
            Close
          </button>
          <button
            type="button"
            style={{ ...activeActionButtonStyle, minWidth: 120 }}
            disabled={enabledIds.length === 0}
            onClick={onScanNow}
          >
            Scan Active Chart
          </button>
        </div>
      </div>
    </div>
  );
}

function selectBestChartPatternResult(results: ScannerResult[], bars?: EodBar[]): ScannerResult | null {
  const candidates = results.filter(isDrawableBoundaryPattern);
  if (candidates.length === 0) return null;

  const recentDates = bars && bars.length > 0 ? new Set(bars.slice(-30).map((bar) => bar.date)) : null;

  return candidates.sort((a, b) => {
    // 1. Recency bonus: active patterns on recent bars (within last 30 bars of data) should ALWAYS win over patterns from months ago
    if (recentDates) {
      const aIsRecent = recentDates.has(a.date);
      const bIsRecent = recentDates.has(b.date);
      if (bIsRecent && !aIsRecent) return 1;
      if (aIsRecent && !bIsRecent) return -1;
    }

    // 2. Sort by date descending (most recent first)
    const dateDelta = b.date.localeCompare(a.date);
    if (dateDelta !== 0) return dateDelta;

    // 3. Geometry completeness
    const geometryDelta = getChartPatternGeometryRank(b) - getChartPatternGeometryRank(a);
    if (geometryDelta !== 0) return geometryDelta;

    // 4. Dynamic quality score (fallback to detector score)
    return (b.chartPattern?.qualityScore ?? b.score ?? 0) - (a.chartPattern?.qualityScore ?? a.score ?? 0);
  })[0] ?? null;
}

function isDrawableBoundaryPattern(result: ScannerResult): boolean {
  const geo = result.chartPattern?.geometry;
  if (!geo) return false;
  if (geo.family === 'head-and-shoulders' || geo.family === 'complex-head-and-shoulders') return true;
  if ((geo.trendLines?.length ?? 0) >= 1) return true;
  if ((geo.zones?.length ?? 0) >= 1) return true;
  return false;
}

function getChartPatternGeometryRank(result: ScannerResult): number {
  const geometry = result.chartPattern?.geometry;
  if (!geometry) return 0;

  const trendLineCount = geometry.trendLines?.length ?? 0;
  const pivotMarkerCount = geometry.pivotMarkers?.length ?? 0;
  const zoneCount = geometry.zones?.length ?? 0;
  if (trendLineCount >= 2) return 4;
  if (trendLineCount === 1 && pivotMarkerCount > 0) return 3;
  if (trendLineCount === 1) return 2;
  if (pivotMarkerCount > 0 || zoneCount > 0) return 1;
  return 0;
}

function getScannerChartLevels(result: ScannerResult) {
  const pattern = result.chartPattern;
  if (!pattern) return [];
  return [
    { label: 'Breakout', value: pattern.breakoutLevel },
    { label: 'Support', value: pattern.supportLevel },
    { label: 'Resistance', value: pattern.resistanceLevel },
    { label: 'Neckline', value: pattern.necklineLevel },
  ].filter((level): level is { label: string; value: number } =>
    typeof level.value === 'number' && Number.isFinite(level.value),
  );
}

function findBarIndexOnOrAfter(bars: { date: string }[], date: string): number {
  const exactIndex = bars.findIndex((bar) => bar.date === date);
  if (exactIndex >= 0) return exactIndex;
  const nextIndex = bars.findIndex((bar) => bar.date > date);
  if (nextIndex >= 0) return nextIndex;
  return bars.length - 1;
}

const CHART_TYPE_OPTIONS: Array<{ value: ChartType; label: string }> = [
  { value: 'candles', label: 'Candles' },
  { value: 'line', label: 'Line' },
  { value: 'area', label: 'Area' },
  { value: 'bar', label: 'Bar (OHLC)' },
  { value: 'baseline', label: 'Baseline' },
  { value: 'hlcArea', label: 'HLC Area' },
  { value: 'heikinAshi', label: 'Heikin Ashi' },
  { value: 'renko', label: 'Renko' },
];

const toolbarStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  padding: '4px 8px',
  minHeight: 32,
  borderTop: '1px solid var(--border)',
  background: 'transparent',
  flexWrap: 'nowrap',
  position: 'relative',
};

const toolbarControlsStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  flex: 1,
  minWidth: 0,
  flexWrap: 'nowrap',
  justifyContent: 'flex-start',
  overflowX: 'auto',
};

const screenshotControlStyle: React.CSSProperties = {
  position: 'relative',
  marginLeft: 'auto',
  flex: '0 0 auto',
  zIndex: 14,
};

const screenshotButtonStyle = (open: boolean): React.CSSProperties => ({
  ...actionButtonStyle,
  height: 24,
  minWidth: 28,
  padding: '0 6px',
  fontSize: 13,
  borderColor: open ? 'var(--accent)' : 'var(--border2)',
  background: open ? 'var(--accent-soft)' : 'var(--bg3)',
});

const screenshotMenuStyle: React.CSSProperties = {
  position: 'absolute',
  top: 30,
  right: 0,
  minWidth: 120,
  display: 'grid',
  gap: 2,
  padding: 4,
  border: '1px solid var(--border2)',
  borderRadius: 5,
  background: 'var(--bg2)',
  boxShadow: 'var(--shadow-lg)',
};

const screenshotMenuItemStyle: React.CSSProperties = {
  border: 0,
  borderRadius: 3,
  padding: '6px 8px',
  background: 'transparent',
  color: 'var(--text)',
  cursor: 'pointer',
  fontSize: 11,
  textAlign: 'left',
};

const toolbarClusterStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 3,
  padding: '2px 4px',
  borderRadius: 'var(--control-radius)',
  border: '1px solid var(--border)',
  background: 'var(--bg2)',
  boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.03)',
};

const actionButtonStyle: React.CSSProperties = {
  height: 24,
  minWidth: 24,
  padding: '0 8px',
  border: '1px solid var(--border2)',
  background: 'var(--bg3)',
  color: 'var(--text)',
  borderRadius: 'calc(var(--control-radius) - 1px)',
  cursor: 'pointer',
  fontSize: 11,
  fontWeight: 600,
  lineHeight: '22px',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  transition: 'background 0.15s, border-color 0.15s, color 0.15s',
};

const activeActionButtonStyle: React.CSSProperties = {
  ...actionButtonStyle,
  border: '1px solid var(--accent)',
  background: 'var(--accent-soft)',
  color: 'var(--text)',
};

const toolbarSelectStyle: React.CSSProperties = {
  height: 24,
  minWidth: 86,
  padding: '0 20px 0 8px',
  border: '1px solid var(--border2)',
  background: 'var(--bg3)',
  color: 'var(--text)',
  borderRadius: 'calc(var(--control-radius) - 1px)',
  fontSize: 11,
  fontWeight: 600,
  outline: 'none',
  cursor: 'pointer',
};
