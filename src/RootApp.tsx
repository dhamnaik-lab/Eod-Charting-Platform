import { lazy, useEffect, useRef, useState } from 'react';
import { AppTitleBar } from '@/components/AppTitleBar';
import { ChartCanvas } from '@/components/ChartCanvas';
import { discoverAndLoadExternalPlugins } from '@/plugins/pluginLoader';
import { pluginHost } from '@/plugins/registry';
import { getDesktopApi, onPluginEvent, syncPluginMenus, type InstrumentKey } from '@/platform';
import type { PluginEnabledMap } from '@/plugins/types';
import { TileHeader } from '@/components/TileHeader';
import { ChartGroupBar } from '@/components/ChartGroupBar';
import { ChartTile, buildChartTileProps } from '@/components/ChartTile';
import { seedFirstRunChartTimeframes } from '@/features/charts/chartTimeFrameMenu';
import { getPresetTileGeometry } from '@/features/charts/chartLayoutPresets';
import { chartsOnScreen, findChartGroup } from '@/features/workspace/chartGroups';
import { restoreKeptArrangementButtons } from '@/features/app/chartArrangementActions';
import { getUiPreferences, setUiPreferences, useUiPreference, whenUiPreferencesHydrated } from '@/features/app/uiPreferences';
import { startRustIndicators } from '@/features/charts/rustIndicatorSwitch';
import {
  WHATS_NEW_RELEASE_ID,
  getOnboardingCompletedSteps,
  getStartupOnboardingDecision,
} from '@/features/app/whatsNew';
import { WhatsNewDialog } from '@/components/WhatsNewDialog';
import { OnboardingChecklist } from '@/components/OnboardingChecklist';
import { startSavingOnLeave } from '@/features/workspace/saveOnLeave';
import { startDrawingAlertLinks } from '@/features/alerts/drawingAlertLinks';
import { applyUiDensityToElement } from '@/features/app/uiDensity';
import { useChartHistoryShortcuts } from '@/features/app/useChartHistoryShortcuts';
import { useReopenClosedTabShortcut } from '@/features/app/useReopenClosedTabShortcut';
import { ChartToolDock } from '@/components/ChartToolDock';
import { ChartTabs } from '@/components/ChartTabs';
import { SheetTabs } from '@/components/SheetTabs';
import { CommandPalette } from '@/components/CommandPalette';
import { ToastContainer } from '@/components/ToastContainer';
import { Sidebar } from '@/components/Sidebar';
import { SidebarRegionBoundary } from '@/components/SidebarRegionBoundary';
import { StatusBar } from '@/components/StatusBar';
import { Toolbar } from '@/components/Toolbar';
import { WindowTray } from '@/components/WindowTray';
import { FavoriteToolsToolbar } from '@/components/FavoriteToolsToolbar';
import { getActiveChartTab, saveWaitingWorkspaceChange, useChartStore } from '@/store/chartStore';
import { connectIntradayAlerts, playIntradayAlertSound } from '@/features/alerts/intradayAlertStore';
import { intradaySettingsForExchange } from '@/features/intraday/intradayViewSettings';
import { listenToIntradayScans } from '@/features/scanner/intradayScanStore';
import { followDataSource, followLiveWatchlist } from '@/features/dataSource/dataSourceStore';
import { followPastPrices } from '@/features/dataSource/pastPrices';
import { canTakeFuturesVolume } from '@/features/charts/indexFuturesVolume';
import { followLiveCharts } from '@/features/intraday/liveCharts';
import { followLiveFeed } from '@/features/intraday/liveFeedStore';
import { restoreSignalRules } from '@/features/signals/signalRules';
import { useUiStore } from '@/store/uiStore';
import { useWorkspaceStore } from '@/store/workspaceStore';
import {
  readAppSettings,
  subscribeAppSettingsChanges,
  type AppSettings,
} from '@/features/app/appSettingsService';
import {
  applyAppTheme,
  resolveAppTheme,
  SYSTEM_THEME_ID,
  type AppThemeSelectionId,
} from '@/features/app/themeService';

const LazyDatabaseToolsDialogs = lazy(async () => ({
  default: (await import('@/components/DatabaseToolsDialogs')).DatabaseToolsDialogs,
}));

const LazyImportCsvDialog = lazy(async () => ({
  default: (await import('@/components/ImportCsvDialog')).ImportCsvDialog,
}));

const LazyImportDataDialog = lazy(async () => ({
  default: (await import('@/components/ImportDataDialog')).ImportDataDialog,
}));
const LazyImportIntradayCsvDialog = lazy(async () => ({
  default: (await import('@/components/ImportIntradayCsvDialog')).ImportIntradayCsvDialog,
}));

const LazyIntradaySettingsDialog = lazy(async () => ({
  default: (await import('@/components/IntradaySettingsDialog')).IntradaySettingsDialog,
}));

const LazyDatabaseSettingsDialog = lazy(async () => ({
  default: (await import('@/features/dataSource/DatabaseSettingsDialog')).DatabaseSettingsDialog,
}));

const LazySymbolManagerDialog = lazy(async () => ({
  default: (await import('@/features/symbolManager/SymbolManagerDialog')).SymbolManagerDialog,
}));

const LazyLiveWindow = lazy(async () => ({
  default: (await import('@/components/LiveWindow')).LiveWindow,
}));

const LazyDrawingListWindow = lazy(async () => ({
  default: (await import('@/components/DrawingListWindow')).DrawingListWindow,
}));

const LazyScannerWindow = lazy(async () => ({
  default: (await import('@/components/ScannerWindow')).ScannerWindow,
}));

const LazyBacktesterWindow = lazy(async () => ({
  default: (await import('@/components/BacktesterWindow')).BacktesterWindow,
}));

const LazyAlertManagerWindow = lazy(async () => ({
  default: (await import('@/components/AlertManagerWindow')).AlertManagerWindow,
}));

const LazyDeleteDatabaseDialog = lazy(async () => ({
  default: (await import('@/components/DeleteDatabaseDialog')).DeleteDatabaseDialog,
}));

const LazyRecentDatabasesDialog = lazy(async () => ({
  default: (await import('@/components/RecentDatabasesDialog')).RecentDatabasesDialog,
}));

const LazyLayoutManagerDialog = lazy(async () => ({
  // PW3: Chart Layouts opens as a full app window.
  default: (await import('@/components/LayoutManagerWindow')).LayoutManagerWindow,
}));

const LazyWatchlistManagerDialog = lazy(async () => ({
  default: (await import('@/components/WatchlistManagerDialog')).WatchlistManagerDialog,
}));

const LazyFAQDialog = lazy(async () => ({
  default: (await import('@/components/FAQDialog')).FAQDialog,
}));

const LazyKeyboardShortcutsDialog = lazy(async () => ({
  default: (await import('@/components/KeyboardShortcutsDialog')).KeyboardShortcutsDialog,
}));

const LazyAboutDialog = lazy(async () => ({
  default: (await import('@/components/AboutDialog')).AboutDialog,
}));

const LazyIndicatorPickerDialog = lazy(async () => ({
  default: (await import('@/components/IndicatorPickerDialog')).IndicatorPickerDialog,
}));

import { SettingsDialog } from '@/components/SettingsDialog';
import { CloseBlockedBySaveDialog } from '@/components/CloseBlockedBySaveDialog';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { LazyToolBoundary } from '@/components/LazyToolBoundary';

export default function RootApp() {
  const init = useChartStore((state) => state.init);
  const uiFlags = useUiStore((state) => state.uiFlags);
  const setCurrentTheme = useUiStore((state) => state.setCurrentTheme);
  const setCustomChartColors = useUiStore((state) => state.setCustomChartColors);
  const pluginWindows = useUiStore((state) => state.pluginWindows);
  const closePluginWindow = useUiStore((state) => state.closePluginWindow);
  const importDialogOpen = useUiStore((state) => state.importDialog.open);
  const intradayImportDialogOpen = useUiStore((state) => state.intradayImportDialog.open);
  const importDataDialogOpen = useUiStore((state) => state.importDataDialog.open);
  const intradaySettingsDialogOpen = useUiStore((state) => state.intradaySettingsDialog.open);
  const databaseSettingsDialogOpen = useUiStore((state) => state.databaseSettingsDialog.open);
  const symbolManagerDialogOpen = useUiStore((state) => state.symbolManagerDialog.open);
  const liveWindowOpen = useUiStore((state) => state.liveWindow.open);
  const scannerLoaded = useUiStore((state) => state.scannerWindowOpen || state.scannerKeptLoaded);
  const drawingListOpen = useUiStore((state) => state.drawingListOpen);
  const alertManagerOpen = useUiStore((state) => state.alertManagerOpen);
  const scannerChartOverlay = useUiStore((state) => state.scannerChartOverlay);
  const backtesterWindowOpen = useUiStore((state) => state.backtesterWindowOpen);
  const backtestChartOverlay = useUiStore((state) => state.backtestChartOverlay);
  const quoteEditorOpen = useUiStore((state) => state.quoteEditorOpen);
  const mergeSymbolsOpen = useUiStore((state) => state.mergeSymbolsOpen);
  const deleteDatabaseDialogOpen = useUiStore((state) => state.deleteDatabaseDialogOpen);
  const closeDeleteDatabaseDialog = useUiStore((state) => state.closeDeleteDatabaseDialog);
  const recentDatabasesDialogOpen = useUiStore((state) => state.recentDatabasesDialogOpen);
  const closeRecentDatabasesDialog = useUiStore((state) => state.closeRecentDatabasesDialog);
  const closeBlockedBySaveDialogOpen = useUiStore((state) => state.closeBlockedBySaveDialogOpen);
  const closeCloseBlockedBySaveDialog = useUiStore((state) => state.closeCloseBlockedBySaveDialog);
  const layoutManagerDialogOpen = useUiStore((state) => state.layoutManagerDialogOpen);
  const closeLayoutManagerDialog = useUiStore((state) => state.closeLayoutManagerDialog);
  const watchlistManagerDialogOpen = useUiStore((state) => state.watchlistManagerDialogOpen);
  const closeWatchlistManagerDialog = useUiStore((state) => state.closeWatchlistManagerDialog);
  const faqDialogOpen = useUiStore((state) => state.faqDialogOpen);
  const keyboardShortcutsDialogOpen = useUiStore((state) => state.keyboardShortcutsDialogOpen);
  const aboutDialogOpen = useUiStore((state) => state.aboutDialogOpen);
  const indicatorPickerOpen = useUiStore((state) => state.indicatorPickerOpen);
  const closeIndicatorPicker = useUiStore((state) => state.closeIndicatorPicker);
  const settingsDialogOpen = useUiStore((state) => state.settingsDialogOpen);
  const binaryEodParityOpen = useUiStore((state) => state.binaryEodParityOpen);
  const chartTabs = useChartStore((state) => state.chartTabs);
  const chartGroups = useChartStore((state) => state.chartGroups);
  const activeChartTabId = useChartStore((state) => state.activeChartTabId);
  const activateChartTab = useChartStore((state) => state.activateChartTab);
  const maximizedChartTabId = useChartStore((state) => state.maximizedChartTabId);
  const isLoadingBars = useChartStore((state) => state.isLoadingBars);
  const sidebarWidth = useWorkspaceStore((state) => state.sidebarWidth);
  const setSidebarWidth = useWorkspaceStore((state) => state.setSidebarWidth);
  const sidebarCollapsed = useWorkspaceStore((state) => state.sidebarCollapsed);
  const setSidebarCollapsed = useWorkspaceStore((state) => state.setSidebarCollapsed);
  const toggleSidebarCollapsed = useWorkspaceStore((state) => state.toggleSidebarCollapsed);
  const sidebarPinned = useWorkspaceStore((state) => state.sidebarPinned);
  const toggleSidebarPinned = useWorkspaceStore((state) => state.toggleSidebarPinned);
  const [initStatus, setInitStatus] = useState<'starting' | 'ready' | 'error'>('starting');
  const [initError, setInitError] = useState<string | null>(null);
  const [, setPluginHostRevision] = useState(0);
  const activeTab = getActiveChartTab(chartTabs, activeChartTabId);
  const tileContainerRef = useRef<HTMLDivElement>(null);
  const [tileContainerWidth, setTileContainerWidth] = useState(1200);
  // UX-26: the screen shows the tab of the selected chart: every chart of it, in the grid of the
  // tab. It is the same rule that the loaders use, so every chart drawn here has its bars read.
  const activeGroup = findChartGroup(chartGroups, activeTab?.id);
  const tileTabs = chartsOnScreen({ chartTabs, chartGroups, activeChartTabId, maximizedChartTabId: null });
  const tileGrid = !activeGroup || activeGroup.grid === 'single' ? 'auto' : activeGroup.grid;
  const tileGeometry = getPresetTileGeometry(tileGrid, tileTabs.length, tileContainerWidth);
  const severalCharts = tileTabs.length > 1;
  const showTiled = severalCharts && maximizedChartTabId === null;
  const uiDensity = useUiPreference('uiDensity');
  useChartHistoryShortcuts();
  useReopenClosedTabShortcut();
  useEffect(() => startDrawingAlertLinks(), []);
  useEffect(() => {
    void startRustIndicators(useChartStore.getState().addToast);
  }, []);
  useEffect(() => startSavingOnLeave(saveWaitingWorkspaceChange), []);
  // UX-26: an arrangement no longer changes the time frame buttons. Buttons that an older
  // version kept for "Back to My Arrangement" are put back once.
  useEffect(() => {
    restoreKeptArrangementButtons();
  }, []);

  useEffect(() => {
    applyUiDensityToElement(document.documentElement, uiDensity);
  }, [uiDensity]);

  // D3: once startup is ready and eod.ui is hydrated, decide checklist vs What's New exactly once.
  const [onboardingGateReady, setOnboardingGateReady] = useState(false);
  const [onboardingAutoShow, setOnboardingAutoShow] = useState(false);
  const onboardingGateRanRef = useRef(false);
  useEffect(() => {
    if (initStatus !== 'ready' || onboardingGateRanRef.current) return;
    onboardingGateRanRef.current = true;
    void whenUiPreferencesHydrated().then(() => {
      const prefs = getUiPreferences();
      const chart = useChartStore.getState();
      const completed = getOnboardingCompletedSteps(prefs.onboardingCompletedSteps, {
        hasDatabase: Boolean(chart.snapshot?.activeDatabasePath),
        hasData: (chart.snapshot?.dbStats?.barCount ?? 0) > 0,
        hasSymbol: chart.chartTabs.some((tab) => tab.instrument != null),
      });
      const decision = getStartupOnboardingDecision({
        dismissed: prefs.onboardingDismissed,
        completed,
        hasDatabase: Boolean(chart.snapshot?.activeDatabasePath),
        lastSeenReleaseId: prefs.whatsNewLastSeenVersion,
      });
      if (decision.whatsNew === 'show') useUiStore.getState().openWhatsNewDialog();
      else if (decision.whatsNew === 'mark-seen') void setUiPreferences({ whatsNewLastSeenVersion: WHATS_NEW_RELEASE_ID });
      if (decision.autoShowChecklist) seedFirstRunChartTimeframes();
      setOnboardingAutoShow(decision.autoShowChecklist);
      setOnboardingGateReady(true);
    });
  }, [initStatus]);

  useEffect(() => {
    const unsubscribe = onPluginEvent<string>('core', 'provider-degraded', id => {
      pluginHost.markBackendUnavailable(id);
    });
    let previous = '';
    const sync = () => {
      const active = pluginHost.listRuntimeInfos().filter(info => info.state === 'active').map(info => info.pluginId);
      const signature = JSON.stringify(active);
      if (previous === signature) return;
      previous = signature;
      void syncPluginMenus(active).catch(error => {
        previous = '';
        console.error('Unable to sync native plugin menus', error);
      });
    };
    sync();
    const stop = pluginHost.subscribe(() => {
      setPluginHostRevision((value) => value + 1);
      sync();
    });
    return () => { stop(); unsubscribe(); };
  }, []);

  useEffect(() => {
    const element = tileContainerRef.current;
    if (!element) return;
    const update = () => setTileContainerWidth(element.clientWidth);
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const sidebarOpen = !sidebarCollapsed;
  const databaseToolsDialogOpen =
    quoteEditorOpen ||
    mergeSymbolsOpen ||
    binaryEodParityOpen;
  const openPluginWindows = pluginHost
    .listRegisteredWindows()
    .filter((entry) => Boolean(pluginWindows[entry.registration.id]?.open));

  useEffect(() => {
    let cancelled = false;
    let currentSelection = useUiStore.getState().currentTheme as AppThemeSelectionId;

    const applyAppSettingsToUi = (settings: AppSettings) => {
      currentSelection = settings.theme;
      setCurrentTheme(resolveAppTheme(settings.theme));
      applyAppTheme(settings.theme);
      // `false` means the stored colours are untouched theme defaults; passing
      // null lets the curated per-theme chart palette win.
      setCustomChartColors(
        settings.chartColorsCustomized === false
          ? null
          : {
              candleUp: settings.candleUpColor,
              candleDown: settings.candleDownColor,
              wickUp: settings.candleUpColor,
              wickDown: settings.candleDownColor,
              gridLine: settings.gridColor,
              crosshair: settings.crosshairColor,
            },
      );
    };

    // A `system` selection must react to OS appearance changes without a restart.
    const systemThemeQuery =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-color-scheme: dark)')
        : null;
    const handleSystemThemeChange = () => {
      if (!cancelled && currentSelection === SYSTEM_THEME_ID) {
        setCurrentTheme(resolveAppTheme(SYSTEM_THEME_ID, systemThemeQuery?.matches));
      }
    };
    systemThemeQuery?.addEventListener('change', handleSystemThemeChange);

    const unsubscribe = subscribeAppSettingsChanges((settings) => {
      if (cancelled) {
        return;
      }
      applyAppSettingsToUi(settings);
    });

    void readAppSettings()
      .then((settings) => {
        if (cancelled) {
          return;
        }
        applyAppSettingsToUi(settings);
      })
      .catch(() => {
        // Keep the default in-memory theme if application-profile settings are unavailable.
      });

    return () => {
      cancelled = true;
      systemThemeQuery?.removeEventListener('change', handleSystemThemeChange);
      unsubscribe();
    };
  }, [setCurrentTheme, setCustomChartColors]);

  useEffect(() => {
    restoreSignalRules().catch(() => undefined);
  }, []);

  // UX-03: the charts say whether their prices are live.
  useEffect(() => {
    const api = getDesktopApi();
    if (!api) return;
    return followLiveFeed(api, () => useChartStore.getState().snapshot?.activeDatabasePath ?? null);
  }, []);

  // The status bar names the data source, and the database a feed saves into.
  useEffect(() => {
    const api = getDesktopApi();
    if (!api) return;
    return followDataSource(api, {
      path: () => useChartStore.getState().snapshot?.activeDatabasePath ?? null,
      subscribe: (changed) => useChartStore.subscribe(changed),
    });
  }, []);

  // A symbol that is put into the live watchlist gets its prices without a new Connect.
  useEffect(() => {
    const api = getDesktopApi();
    if (!api) return;
    return followLiveWatchlist(api, {
      watchlists: () => useChartStore.getState().snapshot?.watchlists ?? [],
      subscribe: (changed) => useChartStore.subscribe(changed),
    }, (problem) => useChartStore.getState().addToast(problem, 'error', 'Live prices'));
  }, []);

  // The charts on screen and the Watchlist panel move with each price of a feed.
  useEffect(() => {
    const api = getDesktopApi();
    return api ? followLiveCharts(api, useChartStore.getState()) : undefined;
  }, []);

  // The switch for the volume of an index, in Chart Settings: only the charts that it changes read their bars again.
  const indexFuturesVolume = useUiPreference('indexFuturesVolume');
  const shownFuturesVolume = useRef(indexFuturesVolume);
  useEffect(() => {
    if (shownFuturesVolume.current === indexFuturesVolume) return;
    shownFuturesVolume.current = indexFuturesVolume;
    const { chartTabs, reloadIntradayCharts } = useChartStore.getState();
    const names = chartTabs.flatMap(({ instrument, timeframe }) => (instrument && canTakeFuturesVolume(instrument, timeframe)
      ? [`${instrument.exchange}:${instrument.symbol}`.toUpperCase()]
      : []));
    if (names.length > 0) reloadIntradayCharts(new Set(names));
  }, [indexFuturesVolume]);

  // The past prices of a connected broker, also for a chart whose symbol is not in its watchlist.
  useEffect(() => {
    const api = getDesktopApi();
    if (!api) return;
    const symbolsOf = (tabs: readonly { instrument: InstrumentKey | null }[]) =>
      tabs.flatMap((tab) => (tab.instrument ? [tab.instrument] : []));
    return followPastPrices(api, {
      onScreen: () => symbolsOf(chartsOnScreen(useChartStore.getState())),
      all: () => symbolsOf(useChartStore.getState().chartTabs),
      subscribe: (changed) => useChartStore.subscribe(changed),
    });
  }, []);

  // A live scan and its alerts go on while the Scanner is closed.
  useEffect(() => {
    const api = getDesktopApi();
    if (!api) return;
    listenToIntradayScans(api);
    connectIntradayAlerts({
      api,
      addToast: (...toast) => useChartStore.getState().addToast(...toast),
      watchlists: () => {
        const { snapshot } = useChartStore.getState();
        return { databasePath: snapshot?.activeDatabasePath ?? null, watchlists: snapshot?.watchlists ?? [] };
      },
      marketOffsetOf: (exchange) => intradaySettingsForExchange(exchange).marketUtcOffsetMinutes,
      playSound: playIntradayAlertSound,
    });
  }, []);

  useEffect(() => {
    let disposed = false;
    let receivedSettingsChange = false;
    let pending: Promise<void> = discoverAndLoadExternalPlugins().then(() => undefined).catch(() => undefined);
    const syncPlugins = (enabled: PluginEnabledMap | null | undefined) => {
      pending = pending.then(async () => {
        if (!disposed) await pluginHost.syncEnabledPlugins(enabled);
      }).catch((error) => console.error('Unable to sync plugin settings', error));
    };
    const unsubscribe = subscribeAppSettingsChanges((settings) => {
      receivedSettingsChange = true;
      syncPlugins(settings.pluginEnabled);
    });
    void readAppSettings().then((settings) => {
      if (!disposed && !receivedSettingsChange) syncPlugins(settings.pluginEnabled);
    }).catch(() => undefined);

    return () => {
      disposed = true;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    let cancelled = false;

    const run = async () => {
      setInitStatus('starting');
      setInitError(null);
      try {
        await init();
        if (!cancelled) {
          setInitStatus('ready');
        }
      } catch (error) {
        if (!cancelled) {
          setInitStatus('error');
          setInitError(error instanceof Error ? error.message : 'App initialization failed.');
        }
      }
    };

    void run();

    return () => {
      cancelled = true;
    };
  }, [init]);

  useEffect(() => {
    const suppressContextMenu = (event: MouseEvent) => {
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable || Boolean(target.closest('input, textarea, select, [contenteditable="true"]')))
      ) {
        return; // Preserve native Copy/Paste/Select All in editable controls.
      }
      event.preventDefault();
    };


    window.addEventListener('contextmenu', suppressContextMenu);
    return () => {
      window.removeEventListener('contextmenu', suppressContextMenu);
    };
  }, []);

  const retryInit = () => {
    setInitStatus('starting');
    setInitError(null);
    void init()
      .then(() => {
        setInitStatus('ready');
      })
      .catch((error) => {
        setInitStatus('error');
        setInitError(error instanceof Error ? error.message : 'App initialization failed.');
      });
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, minWidth: 0, overflow: 'hidden', position: 'relative' }}>
      <AppTitleBar />
      <div style={{ display: 'flex', flex: 1, minHeight: 0, minWidth: 0, overflow: 'hidden' }}>
        {uiFlags.sidebarVisible ? (
          <>
            <SidebarRegionBoundary width={sidebarWidth} collapsed={sidebarCollapsed}>
              <Sidebar
                width={sidebarWidth}
                collapsed={sidebarCollapsed}
                pinned={sidebarPinned}
                onToggleCollapse={toggleSidebarCollapsed}
                onTogglePin={toggleSidebarPinned}
              />
            </SidebarRegionBoundary>
            {sidebarOpen ? (
              <div
                style={sidebarResizeHandleStyle}
                onMouseDown={(event) => {
                  event.preventDefault();
                  const startX = event.clientX;
                  const startWidth = sidebarWidth;
                  const onMove = (moveEvent: MouseEvent) => {
                    setSidebarWidth(startWidth + (moveEvent.clientX - startX));
                  };
                  const onUp = () => {
                    window.removeEventListener('mousemove', onMove);
                    window.removeEventListener('mouseup', onUp);
                  };
                  window.addEventListener('mousemove', onMove);
                  window.addEventListener('mouseup', onUp);
                }}
                onDoubleClick={() => setSidebarCollapsed(true)}
                title="Drag to resize sidebar"
              />
            ) : null}
          </>
        ) : null}
        <main
          style={{ flex: 1, minHeight: 0, minWidth: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}
          onMouseDownCapture={(event) => {
            const target = event.target;
            if (!(target instanceof Node) || !event.currentTarget.contains(target)) return;
            if (!sidebarPinned && sidebarOpen) {
              setSidebarCollapsed(true);
            }
          }}
        >
          <ChartTabs />
          <div style={chartChromeStyle}>
            <Toolbar />
          </div>
          <div style={chartWorkspaceShellStyle}>
            <div style={chartContentRowStyle}>
              <div ref={tileContainerRef} style={chartContentColumnStyle}>
                {severalCharts && activeGroup ? <ChartGroupBar group={activeGroup} /> : null}
                {showTiled ? (
                  <div style={getTileGridStyle(tileGeometry.columns, tileGeometry.minRowHeight)}>
                    {tileTabs.map((tab, index) => (
                      // UX-28: a chart is drawn again only when something it shows has changed.
                      <ChartTile
                        key={tab.id}
                        {...buildChartTileProps({
                          tab, index, activeChartTabId, isLoadingBars, scannerChartOverlay, geometry: tileGeometry,
                          onActivate: activateChartTab,
                        })}
                        backtestChartOverlay={backtestChartOverlay}
                      />
                    ))}
                  </div>
                ) : (
                  <>
                  {maximizedChartTabId && activeTab ? (
                    <TileHeader tab={activeTab} isActive isMaximized />
                  ) : null}
                  <ChartCanvas
                    tabId={activeTab?.id ?? null}
                    instrument={activeTab?.instrument ?? null}
                    instrumentMeta={activeTab?.instrumentMeta ?? null}
                    bars={activeTab?.displayBars ?? []}
                    chartType={activeTab?.chartType ?? 'candles'}
                    renkoBrickSize={activeTab?.renkoBrickSize}
                    renkoSettings={activeTab?.renkoSettings}
                    visualSettings={activeTab?.visualSettings}
                    events={activeTab?.events ?? []}
                    compareOverlays={activeTab?.compareOverlays ?? []}
                    overlays={activeTab?.indicators ?? []}
                    drawings={activeTab?.drawings ?? []}
                    selectedDrawingId={activeTab?.selectedDrawingId ?? null}
                    indicatorPaneHeight={activeTab?.indicatorPaneHeight ?? 104}
                    indicatorPaneHeights={activeTab?.indicatorPaneHeights ?? {}}
                    collapsedIndicatorPanes={activeTab?.collapsedIndicatorPanes ?? {}}
                    paneScaleOverrides={activeTab?.paneScaleOverrides ?? {}}
                    viewport={activeTab?.viewport ?? { startIndex: 0, endIndex: 0 }}
                    scannerChartOverlay={isScannerOverlayForTab(scannerChartOverlay, activeTab?.instrument ?? null) ? scannerChartOverlay : null}
                    backtestChartOverlay={backtestChartOverlay}
                    loading={isLoadingBars}
                    bottomBarStartContent={activeTab?.id ? <SheetTabs tabId={activeTab.id} inline /> : null}
                  />
                  </>
                )}
              </div>
              <ChartToolDock />
            </div>
          </div>
        </main>
      </div>
      {uiFlags.statusBarVisible ? <StatusBar /> : null}
      {scannerLoaded ? (
        <LazyToolBoundary name="Scanner">
          <LazyScannerWindow />
        </LazyToolBoundary>
      ) : null}
      {backtesterWindowOpen ? (
        <LazyToolBoundary name="Backtester">
          <LazyBacktesterWindow />
        </LazyToolBoundary>
      ) : null}
      {alertManagerOpen ? (
        <LazyToolBoundary name="Alert manager">
          <LazyAlertManagerWindow />
        </LazyToolBoundary>
      ) : null}
      {drawingListOpen ? (
        <LazyToolBoundary name="List of drawings">
          <LazyDrawingListWindow />
        </LazyToolBoundary>
      ) : null}
      {deleteDatabaseDialogOpen ? (
        <LazyToolBoundary name="Delete database">
          <LazyDeleteDatabaseDialog onClose={closeDeleteDatabaseDialog} />
        </LazyToolBoundary>
      ) : null}
      {recentDatabasesDialogOpen ? (
        <LazyToolBoundary name="Recent databases">
          <LazyRecentDatabasesDialog onClose={closeRecentDatabasesDialog} />
        </LazyToolBoundary>
      ) : null}
      {closeBlockedBySaveDialogOpen ? (
        <CloseBlockedBySaveDialog onClose={closeCloseBlockedBySaveDialog} />
      ) : null}
      {layoutManagerDialogOpen ? (
        <LazyToolBoundary name="Layout manager">
          <LazyLayoutManagerDialog onClose={closeLayoutManagerDialog} />
        </LazyToolBoundary>
      ) : null}
      {watchlistManagerDialogOpen ? (
        <LazyToolBoundary name="Watchlist manager">
          <LazyWatchlistManagerDialog onClose={closeWatchlistManagerDialog} />
        </LazyToolBoundary>
      ) : null}
      {faqDialogOpen ? (
        <LazyToolBoundary name="FAQ">
          <LazyFAQDialog />
        </LazyToolBoundary>
      ) : null}
      {keyboardShortcutsDialogOpen ? (
        <LazyToolBoundary name="Keyboard shortcuts">
          <LazyKeyboardShortcutsDialog />
        </LazyToolBoundary>
      ) : null}
      {aboutDialogOpen ? (
        <LazyToolBoundary name="About">
          <LazyAboutDialog />
        </LazyToolBoundary>
      ) : null}
      {settingsDialogOpen ? <SettingsDialog /> : null}
      <ErrorBoundary name="WhatsNew">
        <WhatsNewDialog />
      </ErrorBoundary>
      <ErrorBoundary name="OnboardingChecklist">
        <OnboardingChecklist ready={onboardingGateReady} autoShow={onboardingAutoShow} />
      </ErrorBoundary>
      <ErrorBoundary name="CommandPalette">
        <CommandPalette />
      </ErrorBoundary>
      {importDialogOpen ? (
        <LazyToolBoundary name="Import CSV">
          <LazyImportCsvDialog />
        </LazyToolBoundary>
      ) : null}
      {intradayImportDialogOpen ? (
        <LazyToolBoundary name="Import intraday CSV">
          <LazyImportIntradayCsvDialog />
        </LazyToolBoundary>
      ) : null}
      {importDataDialogOpen ? (
        <LazyToolBoundary name="Import data">
          <LazyImportDataDialog />
        </LazyToolBoundary>
      ) : null}
      {intradaySettingsDialogOpen ? (
        <LazyToolBoundary name="Intraday settings">
          <LazyIntradaySettingsDialog />
        </LazyToolBoundary>
      ) : null}
      {databaseSettingsDialogOpen ? (
        <LazyToolBoundary name="Database settings">
          <LazyDatabaseSettingsDialog />
        </LazyToolBoundary>
      ) : null}
      {symbolManagerDialogOpen ? (
        <LazyToolBoundary name="Symbol Manager">
          <LazySymbolManagerDialog />
        </LazyToolBoundary>
      ) : null}
      {liveWindowOpen ? (
        <LazyToolBoundary name="Live">
          <LazyLiveWindow />
        </LazyToolBoundary>
      ) : null}
      {databaseToolsDialogOpen ? (
        <LazyToolBoundary name="Database tools">
          <LazyDatabaseToolsDialogs />
        </LazyToolBoundary>
      ) : null}
      {indicatorPickerOpen ? (
        <LazyToolBoundary name="Indicator picker">
          <LazyIndicatorPickerDialog onClose={closeIndicatorPicker} />
        </LazyToolBoundary>
      ) : null}
      {openPluginWindows.map((entry) => {
        const WindowComponent = entry.registration.component;
        const winState = pluginWindows[entry.registration.id];
        return (
          <LazyToolBoundary
            key={`${entry.pluginId}:${entry.registration.id}`}
            name={entry.registration.title}
          >
            <WindowComponent
              windowId={entry.registration.id}
              payload={winState?.payload}
              onClose={() => closePluginWindow(entry.registration.id)}
            />
          </LazyToolBoundary>
        );
      })}
      <FavoriteToolsToolbar />
      <WindowTray />
      <ToastContainer />
      {initStatus !== 'ready' ? (
        <div style={initOverlayStyle}>
          <div style={initPanelStyle}>
            <div style={initTitleStyle}>{initStatus === 'error' ? 'Startup Error' : 'Starting TickAnvil'}</div>
            <div style={initBodyStyle}>
              {initStatus === 'error'
                ? initError ?? 'The app could not finish loading.'
                : 'Loading database state, workspace, and symbols...'}
            </div>
            {initStatus === 'error' ? (
              <div style={initButtonRowStyle}>
                <button type="button" style={initActionButtonStyle} onClick={() => window.location.reload()}>
                  Reload
                </button>
                <button
                  type="button"
                  style={{ ...initActionButtonStyle, borderColor: 'var(--accent)', color: 'var(--text)' }}
                  onClick={() => retryInit()}
                >
                  Retry
                </button>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function isScannerOverlayForTab(
  overlay: ReturnType<typeof useUiStore.getState>['scannerChartOverlay'],
  instrument: { exchange: string; symbol: string } | null | undefined,
): boolean {
  return Boolean(
    overlay &&
      instrument &&
      overlay.instrument.exchange === instrument.exchange &&
      overlay.instrument.symbol === instrument.symbol,
  );
}

const sidebarResizeHandleStyle: React.CSSProperties = {
  width: 4,
  cursor: 'col-resize',
  background: 'linear-gradient(180deg, var(--accent-faint), var(--accent-soft), var(--accent-faint))',
  flex: '0 0 auto',
};

const chartWorkspaceShellStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  flex: 1,
  minWidth: 0,
  minHeight: 0,
  overflow: 'hidden',
  background: 'var(--workspace-bg)',
};

const chartContentRowStyle: React.CSSProperties = {
  display: 'flex',
  flex: 1,
  minWidth: 0,
  minHeight: 0,
  overflow: 'hidden',
};

const chartContentColumnStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  flex: 1,
  minWidth: 0,
  minHeight: 0,
  overflow: 'hidden',
};

function getTileGridStyle(columns: number, minRowHeight: number): React.CSSProperties {
  return {
    display: 'grid',
    gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
    gridAutoRows: `minmax(${minRowHeight}px, 1fr)`,
    gap: 0,
    flex: 1,
    minWidth: 0,
    minHeight: 0,
    overflow: 'auto',
    overscrollBehavior: 'contain',
    padding: 0,
  };
}

const chartChromeStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 0,
  background:
    'var(--chrome-bg)',
  borderBottom: '1px solid var(--border)',
  boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.03)',
};

const initOverlayStyle: React.CSSProperties = {
  position: 'absolute',
  top: 'var(--app-titlebar-height, 32px)',
  left: 0,
  right: 0,
  bottom: 0,
  display: 'grid',
  placeItems: 'center',
  background: 'var(--overlay-bg)',
  zIndex: 30,
};

const initPanelStyle: React.CSSProperties = {
  width: 360,
  maxWidth: 'calc(100vw - 32px)',
  padding: 18,
  border: '1px solid var(--border2)',
  borderRadius: 8,
  background: 'var(--bg2)',
  boxShadow: 'var(--shadow-lg)',
};

const initTitleStyle: React.CSSProperties = {
  color: 'var(--text)',
  fontSize: 15,
  fontWeight: 600,
  marginBottom: 10,
};

const initBodyStyle: React.CSSProperties = {
  color: 'var(--text-dim)',
  fontSize: 12,
  lineHeight: 1.45,
};

const initButtonRowStyle: React.CSSProperties = {
  display: 'flex',
  justifyContent: 'flex-end',
  gap: 8,
  marginTop: 16,
};

const initActionButtonStyle: React.CSSProperties = {
  minWidth: 86,
  height: 30,
  border: '1px solid var(--border2)',
  borderRadius: 4,
  background: 'var(--bg3)',
  color: 'var(--text)',
  cursor: 'pointer',
};
