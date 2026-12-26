import { getUiStoreState, type SettingsDialogSection } from '@/store/uiStore';
import type { DesktopShellApi } from '@/platform/types';
import type { ChartIndicator, ChartMarkerEventType, ChartTimeframe, ChartType, DrawingTool } from '@/engine/types';
import { pluginHost } from '@/plugins/hostRuntime';
import { OPEN_INTRADAY_ALERTS_COMMAND } from '@/features/alerts/intradayAlertStore';
import { normalizeChartTimeframe } from '@/features/charts/chartTimeFrameMenu';
import { isChartLayoutPreset } from '@/features/charts/chartLayoutPresets';
import { NO_CLOSED_CHART_TAB_MESSAGE } from '@/features/charts/closedChartTabs';
import { isChartArrangementId } from '@/features/charts/chartArrangement';
import { applyChartArrangement, hasArrangementHandle, restoreOwnArrangement } from './chartArrangementActions';
import { applyAutoTileLayout, applyChartLayoutPreset } from './chartLayoutPresetActions';
import { isUiDensity } from './uiDensity';
import { setUiPreferences } from './uiPreferences';

/**
 * Minimal chart store surface required by the menu command router.
 * This is intentionally a structural subset — the full ChartStoreState satisfies it.
 */
export interface MenuRouterChartHandle {
  createDatabaseInteractive(): Promise<void>;
  openDatabaseInteractive(): Promise<void>;
  closeDatabase(): Promise<void>;
  saveCurrentActiveDatabase(): Promise<void>;
  createChartTab(): void;
  /** UX-21; optional for minimal test handles. */
  reopenClosedChartTab?(entryId?: string): boolean;
  includeDividendAdjustments: boolean;
  includeRightsAdjustments: boolean;
  setAdjustedMode(adjusted: boolean): void;
  toggleAdjustedMode(): void;
  setChartType(chartType: ChartType): void;
  toggleChartEventVisibility(eventType: ChartMarkerEventType): void;
  setIncludeDividendAdjustments(enabled: boolean): void;
  setIncludeRightsAdjustments(enabled: boolean): void;
  selectDrawing(id: string | null): void;
  toggleDrawingLock(): void;
  deleteSelectedDrawing(): void;
  clearDrawings(): void;
  undoChartChange(): void;
  redoChartChange(): void;
  setTimeframe(tf: ChartTimeframe): void;
  /** UX-26: the gated choice; optional for minimal test handles. */
  requestTimeframe?(tf: ChartTimeframe): unknown;
  setLayoutMode(mode: 'single' | 'tile' | 'tile-h' | 'tile-v' | 'tile-grid'): void;
  /** D1 layout presets need the tab list to add blank tabs; optional for minimal test handles. */
  chartTabs?: readonly { id: string }[];
  activeChartTabId?: string;
  activateChartTab?(tabId: string): void;
  addIndicator(kind: ChartIndicator['kind']): void;
  clearIndicators(): void;
  addToast(message: string, type?: 'info' | 'success' | 'warning' | 'error', title?: string): void;
  getActiveSelectedDrawingId(): string | null;
}

function isSettingsDialogSection(payload: unknown): payload is SettingsDialogSection {
  return (
    payload === 'profile' ||
    payload === 'general' ||
    payload === 'database-defaults' ||
    payload === 'chart-colors' ||
    payload === 'plugins' ||
    payload === 'brokers' ||
    payload === 'maintenance'
  );
}

/**
 * Dispatches a single application menu command to the chart store, UI store, or
 * dynamically registered plugin menu handler. Shared by both the native menu bridge
 * and the custom integrated title/menu bar so command routing never drifts.
 */
export function dispatchMenuCommand(
  command: string,
  payload: unknown,
  cs: MenuRouterChartHandle,
  afterDispatch?: () => void,
): void {
  const ui = getUiStoreState();
  let handledCoreCommand = true;

  if (command === 'menu:createDatabaseInteractive') void cs.createDatabaseInteractive();
  else if (command === 'menu:openDatabaseInteractive') void cs.openDatabaseInteractive();
  else if (command === 'menu:closeDatabase') void cs.closeDatabase();
  else if (command === 'menu:saveDatabase') void cs.saveCurrentActiveDatabase();
  else if (command === 'menu:openRecentDatabases') ui.openRecentDatabasesDialog();
  else if (command === 'menu:closeBlockedBySave') ui.openCloseBlockedBySaveDialog();
  else if (command === 'menu:newChart') cs.createChartTab();
  else if (command === 'menu:reopenClosedTab') {
    // The Undo of a message names its own tabs; the menu and the shortcut take the newest.
    const reopened = cs.reopenClosedChartTab?.(typeof payload === 'string' ? payload : undefined);
    if (reopened === false) cs.addToast(NO_CLOSED_CHART_TAB_MESSAGE, 'info', 'Chart tabs');
  }
  else if (command === 'menu:toggleSidebar') ui.toggleSidebar();
  else if (command === 'menu:toggleOhlcvBar') ui.toggleOhlcvBar();
  else if (command === 'menu:toggleStatusBar') ui.toggleStatusBar();
  else if (command === 'menu:openCompareDialog') ui.openCompareDialog();
  else if (command === 'menu:openCustomFormulaDialog') ui.openCustomFormulaDialog();
  else if (command === 'menu:openScannerWindow') ui.openScannerWindow();
  else if (command === 'menu:openBacktesterWindow') ui.openBacktesterWindow();
  else if (command === OPEN_INTRADAY_ALERTS_COMMAND) {
    ui.openAlertManager('intraday');
  } else if (command === 'menu:openAlertManager') ui.openAlertManager();
  else if (command === 'menu:setAdjustedMode' && payload === 'raw') cs.setAdjustedMode(false);
  else if (command === 'menu:setAdjustedMode' && payload === 'adjusted') cs.setAdjustedMode(true);
  else if (command === 'menu:toggleAdjusted') cs.toggleAdjustedMode();
  else if (command === 'menu:toggleDividendAdjustments') {
    cs.setIncludeDividendAdjustments(!cs.includeDividendAdjustments);
  } else if (command === 'menu:toggleRightsAdjustments') {
    cs.setIncludeRightsAdjustments(!cs.includeRightsAdjustments);
  } else if (
    command === 'menu:toggleChartEventVisibility' &&
    (
      payload === 'SPLIT' ||
      payload === 'BONUS' ||
      payload === 'DIVIDEND' ||
      payload === 'RIGHTS' ||
      payload === 'NAME_CHANGE' ||
      payload === 'SYMBOL_CHANGE'
    )
  ) {
    cs.toggleChartEventVisibility(payload as ChartMarkerEventType);
  } else if (
    command === 'menu:setDrawingTool' &&
    (
      payload === 'cursor' ||
      payload === 'hline' ||
      payload === 'vline' ||
      payload === 'trendline' ||
      payload === 'ray' ||
      payload === 'arrow' ||
      payload === 'rect' ||
      payload === 'text' ||
      payload === 'channel' ||
      payload === 'fib' ||
      payload === 'gann'
    )
  ) {
    if (payload !== 'cursor') cs.selectDrawing(null);
    ui.setDrawingTool(payload as DrawingTool);
  } else if (command === 'menu:toggleMagnet') ui.toggleMagnet();
  else if (command === 'menu:openDrawingProperties') {
    ui.openDrawingProperties(cs.getActiveSelectedDrawingId());
  } else if (command === 'menu:toggleDrawingLock') cs.toggleDrawingLock();
  else if (command === 'menu:deleteSelectedDrawing') cs.deleteSelectedDrawing();
  else if (command === 'menu:clearDrawings') cs.clearDrawings();
  else if (command === 'menu:undoDrawing') cs.undoChartChange();
  else if (command === 'menu:redoDrawing') cs.redoChartChange();
  else if (command === 'menu:importData') ui.openImportDataDialog();
  else if (command === 'menu:importCsv') ui.openImportDialog();
  else if (command === 'menu:importIntradayCsv') ui.openIntradayImportDialog();
  else if (command === 'menu:openIntradaySettings') ui.openIntradaySettingsDialog();
  else if (command === 'menu:openLiveWindow') ui.openLiveWindow();
  else if (command === 'menu:openWatchlistManager') ui.openWatchlistManagerDialog();
  else if (command === 'menu:openSettings') {
    ui.openSettingsDialog(isSettingsDialogSection(payload) ? payload : null);
  }
  else if (command === 'menu:openDeleteDatabase') ui.openDeleteDatabaseDialog();
  else if (command === 'menu:openLayoutManager') ui.openLayoutManagerDialog();
  else if (command === 'menu:openBinaryParityAudit') ui.openBinaryEodParity();
  else if (command === 'menu:openFaq') ui.openFaqDialog();
  else if (command === 'menu:openKeyboardShortcuts') ui.openKeyboardShortcutsDialog();
  else if (command === 'menu:openWhatsNew') ui.openWhatsNewDialog();
  else if (command === 'menu:openOnboarding') ui.setOnboardingChecklistRequested(true);
  else if (command === 'menu:about') ui.openAboutDialog();
  else if (command === 'menu:openQuoteEditor') ui.openQuoteEditor();
  else if (command === 'menu:openMergeSymbols') ui.openMergeSymbols();
  else if (command === 'menu:setTimeframe' && normalizeChartTimeframe(payload) !== null) {
    // UX-26: a time frame the symbol has no data for is ignored.
    const timeframe = normalizeChartTimeframe(payload)!;
    if (cs.requestTimeframe) void cs.requestTimeframe(timeframe);
    else cs.setTimeframe(timeframe);
  } else if (
    command === 'menu:setLayoutMode' &&
    (
      payload === 'single' ||
      payload === 'tile' ||
      payload === 'tile-h' ||
      payload === 'tile-v' ||
      payload === 'tile-grid'
    )
  ) {
    if (payload === 'single') cs.setLayoutMode(payload);
    else applyAutoTileLayout(cs);
  } else if (command === 'menu:applyLayoutPreset' && isChartLayoutPreset(payload)) {
    if (cs.chartTabs && cs.activeChartTabId !== undefined && cs.activateChartTab) {
      applyChartLayoutPreset(
        {
          chartTabs: cs.chartTabs,
          activeChartTabId: cs.activeChartTabId,
          createChartTab: () => cs.createChartTab(),
          activateChartTab: (tabId) => cs.activateChartTab?.(tabId),
          setLayoutMode: (mode) => cs.setLayoutMode(mode),
        },
        payload,
      );
    } else {
      cs.setLayoutMode(payload === 'single' ? 'single' : 'tile');
    }
  } else if (command === 'menu:applyArrangement' && isChartArrangementId(payload)) {
    if (hasArrangementHandle(cs)) applyChartArrangement(cs, payload);
  } else if (command === 'menu:restoreArrangement') {
    if (hasArrangementHandle(cs) && !restoreOwnArrangement(cs)) {
      cs.addToast('No arrangement was chosen before, so there is nothing to go back to.', 'info', 'Arrangement');
    }
  } else if (command === 'menu:setUiDensity' && isUiDensity(payload)) {
    void setUiPreferences({ uiDensity: payload });
  } else if (
    command === 'menu:addIndicator' &&
    (
      payload === 'SMA' ||
      payload === 'EMA' ||
      payload === 'WMA' ||
      payload === 'WEMA' ||
      payload === 'BOLL' ||
      payload === 'PSAR' ||
      payload === 'RSI' ||
      payload === 'MACD' ||
      payload === 'STOCH' ||
      payload === 'ROC' ||
      payload === 'CCI' ||
      payload === 'WILLR' ||
      payload === 'ATR' ||
      payload === 'ADX' ||
      payload === 'MFI' ||
      payload === 'OBV'
    )
  ) {
    cs.addIndicator(payload);
  } else if (
    command === 'menu:setChartType' &&
    (
      payload === 'candles' ||
      payload === 'line' ||
      payload === 'area' ||
      payload === 'bar' ||
      payload === 'baseline' ||
      payload === 'hlcArea' ||
      payload === 'heikinAshi' ||
      payload === 'renko'
    )
  ) {
    cs.setChartType(payload as ChartType);
  } else if (command === 'menu:clearIndicators') cs.clearIndicators();
  else {
    handledCoreCommand = false;
  }

  if (!handledCoreCommand) {
    pluginHost.dispatchMenuCommand(command, payload);
  }

  afterDispatch?.();
}

/**
 * Registers the native menu command bridge listener and routes each command
 * to the appropriate store, UI action, or dynamically registered plugin menu.
 *
 * Extracted from chartStore.init() so that init() stays focused on bootstrap
 * sequencing rather than owning the full dispatch table.
 */
export function registerMenuCommandRouter(
  shellApi: DesktopShellApi,
  getHandle: () => MenuRouterChartHandle,
  afterDispatch?: () => void,
): void {
  shellApi.onMenuCommand((command, payload) => {
    dispatchMenuCommand(command, payload, getHandle(), afterDispatch);
  });
}
