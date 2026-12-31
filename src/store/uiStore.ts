import { create } from 'zustand';
import { raiseOpenWindow } from '@/store/windowStore';
import type { DrawingTool, ChartTheme, OHLCBar } from '@/engine/types';
import type { MagnetStrength } from '@/engine/drawingPointerRules';
import type { AppThemeId } from '@/features/app/themeService';
import { DEFAULT_APP_THEME_ID } from '@/features/app/themeService';
import type {
  ToolbarChartPatternDrawingOptions,
  ToolbarChartPatternTargetDisplay,
} from '@/features/chartPatterns/toolbarPreferences';
import type { ChartPatternGeometry, ChartPatternLifecycleStage } from '@/features/chartPatterns/types';
import type { InstrumentKey, QuoteEditorTarget } from '@/platform';
import type { ScannerPatternMapEntry } from '@/features/scanner/scannerPatternMap';
import type { ScannerChartPriceBasis } from '@/features/scanner/scannerChartPriceBasis';
import type { ScannerWorkspaceSection } from '@/features/scanner/scannerWorkspace';
import type { BacktestChartOverlay } from '@/features/backtester/tradeMarks';
import type { WorkspaceTimeframe } from '@/features/workspace/workspacePersistence';
import type { AutoDrawGroup, AutoDrawPreviewState } from '@/features/autoDraw';
import type { CrosshairTime } from '@/features/charts/drawingTimeframeAnchorService';

const MAGNET_ENABLED_KEY = 'eod-chart.magnet.enabled.v1';
const MAGNET_STRENGTH_KEY = 'eod-chart.magnet.strength.v1';
// CP-1: v2 so the auto-recognize setting saved by the old click-to-enable button starts off;
// it is now turned on only from the Chart Patterns settings checkbox.
const AUTO_CHART_PATTERNS_ENABLED_KEY = 'eod-chart.auto-chart-patterns.enabled.v2';
/** Of the window with the drawings of the active chart. */
export const DRAWING_LIST_WINDOW_ID = 'drawing-list';
const KEEP_DRAWING_KEY = 'eod-chart.keep-drawing.v1';
const SHARED_DRAWINGS_KEY = 'eod-chart.shared-drawings.v1';
const DRAWING_BAR_KEY = 'eod-chart.drawing-bar.visible.v1';
const FAVORITE_TOOLS_KEY = 'eod-chart.favorite-tools.v1';
const FAVORITE_TOOLBAR_VISIBLE_KEY = 'eod-chart.favorite-toolbar.visible.v1';
const FAVORITE_TOOLBAR_ORIENTATION_KEY = 'eod-chart.favorite-toolbar.orientation.v1';

export const DEFAULT_FAVORITE_TOOLS: DrawingTool[] = [
  'trendline',
  'horizontalRay',
  'fib',
  'rect',
  'longPosition',
  'arrow',
  'measure',
];

function readStoredSwitch(key: string, initial: boolean): boolean {
  const stored = typeof window === 'undefined' ? null : window.localStorage.getItem(key);
  return stored === null ? initial : stored === '1';
}

function writeStoredSwitch(key: string, isOn: boolean): void {
  if (typeof window !== 'undefined') window.localStorage.setItem(key, isOn ? '1' : '0');
}

function readStoredMagnetEnabled(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }

  return window.localStorage.getItem(MAGNET_ENABLED_KEY) === '1';
}

function writeStoredMagnetEnabled(enabled: boolean): void {
  if (typeof window === 'undefined') {
    return;
  }

  window.localStorage.setItem(MAGNET_ENABLED_KEY, enabled ? '1' : '0');
}

function readStoredMagnetStrength(): MagnetStrength {
  return typeof window !== 'undefined' && window.localStorage.getItem(MAGNET_STRENGTH_KEY) === 'strong' ? 'strong' : 'weak';
}

function readStoredAutoChartPatternsEnabled(): boolean {
  if (typeof window === 'undefined' || !window.localStorage) {
    return false;
  }
  try {
    return window.localStorage.getItem(AUTO_CHART_PATTERNS_ENABLED_KEY) === '1';
  } catch {
    return false;
  }
}

function writeStoredAutoChartPatternsEnabled(enabled: boolean): void {
  if (typeof window === 'undefined' || !window.localStorage) {
    return;
  }
  try {
    window.localStorage.setItem(AUTO_CHART_PATTERNS_ENABLED_KEY, enabled ? '1' : '0');
  } catch {}
}

function readStoredFavoriteTools(): DrawingTool[] {
  if (typeof window === 'undefined') return DEFAULT_FAVORITE_TOOLS;
  try {
    const raw = window.localStorage.getItem(FAVORITE_TOOLS_KEY);
    if (!raw) return DEFAULT_FAVORITE_TOOLS;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.length > 0 ? parsed : DEFAULT_FAVORITE_TOOLS;
  } catch {
    return DEFAULT_FAVORITE_TOOLS;
  }
}

function writeStoredFavoriteTools(tools: DrawingTool[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(FAVORITE_TOOLS_KEY, JSON.stringify(tools));
  } catch {}
}

function readStoredFavoriteToolbarVisible(): boolean {
  if (typeof window === 'undefined') return false;
  return window.localStorage.getItem(FAVORITE_TOOLBAR_VISIBLE_KEY) === '1';
}

function writeStoredFavoriteToolbarVisible(visible: boolean): void {
  if (typeof window === 'undefined') return;
  window.localStorage.setItem(FAVORITE_TOOLBAR_VISIBLE_KEY, visible ? '1' : '0');
}

function readStoredFavoriteToolbarOrientation(): 'horizontal' | 'vertical' {
  if (typeof window === 'undefined') return 'horizontal';
  return window.localStorage.getItem(FAVORITE_TOOLBAR_ORIENTATION_KEY) === 'vertical'
    ? 'vertical'
    : 'horizontal';
}

function writeStoredFavoriteToolbarOrientation(orientation: 'horizontal' | 'vertical'): void {
  if (typeof window === 'undefined') return;
  window.localStorage.setItem(FAVORITE_TOOLBAR_ORIENTATION_KEY, orientation);
}

export type SettingsDialogSection =
  | 'profile'
  | 'general'
  | 'database-defaults'
  | 'chart-colors'
  | 'plugins'
  | 'brokers'
  | 'maintenance';

export interface SyncedCrosshair extends CrosshairTime {
  /** The chart under the pointer; the other charts follow it. */
  tabId: string | null;
}

export interface UiFlagsState {
  sidebarVisible: boolean;
  ohlcvBarVisible: boolean;
  statusBarVisible: boolean;
}

export interface ImportDialogState {
  open: boolean;
  filePaths: string[];
  openRequestCount: number;
}

/** IEOD-01: the intraday CSV import dialog. It keeps its own files and settings. */
export interface IntradayImportDialogState {
  open: boolean;
  openRequestCount: number;
}

/** The one import screen, File > Import Data. It keeps its own picked files. */
export interface ImportDataDialogState {
  open: boolean;
  openRequestCount: number;
}

/** UX-12: the two lists of the Alerts window. */
export type AlertManagerView = 'daily' | 'intraday';

/** UX-09: the Live window. */
export interface LiveWindowState {
  open: boolean;
  openRequestCount: number;
}

/** Database > Database Settings. It reads the data source itself each time it opens. */
export interface DatabaseSettingsDialogState {
  open: boolean;
  openRequestCount: number;
}

/** Database > Symbol Manager. `query` is what to search for at once. */
export interface SymbolManagerDialogState {
  open: boolean;
  openRequestCount: number;
  query: string;
  /** The watchlist it was opened for, or null. */
  watchlistId: number | null;
}

/** IEOD-01 I6: the Intraday settings dialog. It reads the settings itself each time it opens. */
export interface IntradaySettingsDialogState {
  open: boolean;
  openRequestCount: number;
}

export interface PluginWindowState {
  open: boolean;
  openRequestCount: number;
  payload?: unknown;
}

export interface ScannerChartLevel {
  label: string;
  value: number;
}

export interface ScannerChartOverlay {
  id: string;
  instrument: InstrumentKey;
  date: string;
  scannerName: string;
  scannerId?: string;
  priceBasis?: ScannerChartPriceBasis;
  databasePath?: string | null;
  contextBars?: number;
  sourceBars?: readonly OHLCBar[];
  timeframe?: WorkspaceTimeframe;
  direction?: 'bullish' | 'bearish' | 'neutral';
  score?: number;
  lifecycleStage?: ChartPatternLifecycleStage;
  breakoutDistancePct?: number;
  targetDisplay?: ToolbarChartPatternTargetDisplay;
  drawingOptions?: ToolbarChartPatternDrawingOptions;
  levels: ScannerChartLevel[];
  geometry?: ChartPatternGeometry;
  editable?: boolean;
}

export interface ScannerPatternMapState {
  entries: ScannerPatternMapEntry[];
  selectedEntryId: string | null;
  showVisibleGeometry: boolean;
  targetDisplay?: ToolbarChartPatternTargetDisplay;
  drawingOptions?: ToolbarChartPatternDrawingOptions;
  /** P1: draw the map's episodes as faint outlines (no labels, dots, levels or targets). */
  outlineOnly?: boolean;
}

export type ChartScreenshotAction = 'save' | 'copy';

export interface ChartScreenshotRequest {
  action: ChartScreenshotAction;
  requestCount: number;
}

interface UiStoreState {
  uiFlags: UiFlagsState;
  importDialog: ImportDialogState;
  intradayImportDialog: IntradayImportDialogState;
  importDataDialog: ImportDataDialogState;
  intradaySettingsDialog: IntradaySettingsDialogState;
  databaseSettingsDialog: DatabaseSettingsDialogState;
  symbolManagerDialog: SymbolManagerDialogState;
  liveWindow: LiveWindowState;
  pluginWindows: Record<string, PluginWindowState>;
  currentTheme: AppThemeId;
  customChartColors: Partial<ChartTheme> | null;
  compareDialogOpen: boolean;
  customFormulaDialogOpen: boolean;
  chartScreenshotRequest: ChartScreenshotRequest | null;
  drawingPropertiesDrawingId: string | null;
  /** The chart whose drawing it is. Only that chart shows, saves and closes the window. */
  drawingPropertiesTabId: string | null;
  /** Goes up each time Drawing Properties is asked for, so that an open window comes to the front. */
  drawingPropertiesOpenCount: number;
  quoteEditorOpen: boolean;
  quoteEditorOpenRequestCount: number;
  quoteEditorTarget: QuoteEditorTarget | null;
  mergeSymbolsOpen: boolean;
  mergeSymbolsOpenRequestCount: number;
  scannerWindowOpen: boolean;
  scannerOpenRequestCount: number;
  /** The closed Scanner stays loaded while a scan runs, and until its results have been seen. */
  scannerKeptLoaded: boolean;
  setScannerKeptLoaded: (kept: boolean) => void;
  alertManagerOpen: boolean;
  alertManagerOpenRequestCount: number;
  backtesterWindowOpen: boolean;
  backtesterOpenRequestCount: number;
  scannerChartOverlay: ScannerChartOverlay | null;
  /** The trades of one symbol of the last backtest, shown on its chart. They are never saved. */
  backtestChartOverlay: BacktestChartOverlay | null;
  scannerPatternMap: ScannerPatternMapState | null;
  /** AD2: Auto Draw preview for one chart tab (not saved until applied). */
  autoDrawPreview: AutoDrawPreviewState | null;
  autoChartPatternsEnabled: boolean;
  deleteDatabaseDialogOpen: boolean;
  recentDatabasesDialogOpen: boolean;
  recentDatabasesOpenRequestCount: number;
  closeBlockedBySaveDialogOpen: boolean;
  layoutManagerDialogOpen: boolean;
  watchlistManagerDialogOpen: boolean;
  watchlistManagerOpenRequestCount: number;
  indicatorPickerOpen: boolean;
  indicatorPickerOpenRequestCount: number;
  settingsDialogOpen: boolean;
  settingsOpenRequestCount: number;
  settingsDialogRequestedSection: SettingsDialogSection | null;
  binaryEodParityOpen: boolean;
  binaryEodParityOpenRequestCount: number;
  faqDialogOpen: boolean;
  /** Smooth UI Phase 2 D3: What's new note (Help menu and once per release at startup). */
  whatsNewDialogOpen: boolean;
  /** D3: checklist reopened from the Help menu; shows it even when every step is complete. */
  onboardingChecklistRequested: boolean;
  faqOpenRequestCount: number;
  keyboardShortcutsDialogOpen: boolean;
  keyboardShortcutsOpenRequestCount: number;
  aboutDialogOpen: boolean;
  aboutOpenRequestCount: number;
  commandPaletteOpen: boolean;
  commandPaletteMode: 'all' | 'symbol';
  signalSettingsDialogOpen: boolean;
  signalRules: import('@/engine/types').ChartSignalRule[];
  openSignalSettingsDialog: () => void;
  closeSignalSettingsDialog: () => void;
  setSignalRules: (rules: import('@/engine/types').ChartSignalRule[]) => void;
  /** Where the crosshair stands and on which chart, while the crosshair link of that chart's tab is on (UX-27). */
  syncedCrosshair: SyncedCrosshair | null;
  setSyncedCrosshair: (crosshair: SyncedCrosshair | null) => void;
  activeDrawingTool: DrawingTool;
  /** UX-16: cursor or crosshair, whichever was used last. The chart goes back to it after a drawing. */
  pointerTool: 'cursor' | 'crosshair';
  magnetEnabled: boolean;
  magnetStrength: MagnetStrength;
  /** The tool stays picked after a drawing, for the next one. */
  keepDrawing: boolean;
  toggleKeepDrawing: () => void;
  /** All charts of a symbol show the same drawings. Change it with toggleSharedDrawings of the chart store. */
  sharedDrawings: boolean;
  setSharedDrawings: (isOn: boolean) => void;
  /**
   * The drawings of all charts are out of sight for now. Nothing in the drawings changes, and it is not
   * kept: after a start of the app they are there again.
   */
  drawingsHidden: boolean;
  setDrawingsHidden: (hidden: boolean) => void;
  /** The small bar over the chart with the actions of the selected drawing. */
  drawingBarVisible: boolean;
  toggleDrawingBar: () => void;
  drawingListOpen: boolean;
  openDrawingList: () => void;
  closeDrawingList: () => void;
  favoriteDrawingTools: DrawingTool[];
  favoriteToolbarVisible: boolean;
  favoriteToolbarOrientation: 'horizontal' | 'vertical';
  toggleFavoriteDrawingTool: (tool: DrawingTool) => void;
  setFavoriteDrawingTools: (tools: DrawingTool[]) => void;
  toggleFavoriteToolbar: () => void;
  setFavoriteToolbarVisible: (visible: boolean) => void;
  setFavoriteToolbarOrientation: (orientation: 'horizontal' | 'vertical') => void;
  toggleSidebar: () => void;
  toggleOhlcvBar: () => void;
  toggleStatusBar: () => void;
  setCurrentTheme: (theme: AppThemeId) => void;
  setCustomChartColors: (colors: Partial<ChartTheme> | null) => void;
  openPluginWindow: (windowId: string, payload?: unknown) => void;
  closePluginWindow: (windowId: string) => void;
  isPluginWindowOpen: (windowId: string) => boolean;
  openImportDialog: (filePaths?: string[] | null) => void;
  closeImportDialog: () => void;
  openIntradayImportDialog: () => void;
  closeIntradayImportDialog: () => void;
  openImportDataDialog: () => void;
  closeImportDataDialog: () => void;
  openIntradaySettingsDialog: () => void;
  openDatabaseSettingsDialog: () => void;
  closeDatabaseSettingsDialog: () => void;
  openSymbolManagerDialog: (query?: string, watchlistId?: number | null) => void;
  closeSymbolManagerDialog: () => void;
  closeIntradaySettingsDialog: () => void;
  openLiveWindow: () => void;
  closeLiveWindow: () => void;
  openQuoteEditor: (target?: QuoteEditorTarget | null) => void;
  clearQuoteEditorTarget: () => void;
  closeQuoteEditor: () => void;
  openMergeSymbols: () => void;
  closeMergeSymbols: () => void;
  scannerRequestedSection: ScannerWorkspaceSection | null;
  openScannerWindow: (section?: ScannerWorkspaceSection) => void;
  consumeScannerRequestedSection: () => void;
  closeScannerWindow: () => void;
  openBacktesterWindow: () => void;
  closeBacktesterWindow: () => void;
  /** UX-12: the list shown in the Alerts window. */
  alertManagerView: AlertManagerView;
  setAlertManagerView: (view: AlertManagerView) => void;
  /** Without a view, the window shows the list it showed last. */
  openAlertManager: (view?: AlertManagerView) => void;
  closeAlertManager: () => void;
  showScannerChartOverlay: (overlay: ScannerChartOverlay) => void;
  clearScannerChartOverlay: () => void;
  setBacktestChartOverlay: (overlay: BacktestChartOverlay | null) => void;
  showAutoDrawPreview: (preview: AutoDrawPreviewState) => void;
  setAutoDrawPreviewGroups: (groups: AutoDrawGroup[]) => void;
  clearAutoDrawPreview: () => void;
  showScannerPatternMap: (
    entries: ScannerPatternMapEntry[],
    displayOptions?: {
      targetDisplay?: ToolbarChartPatternTargetDisplay;
      drawingOptions?: ToolbarChartPatternDrawingOptions;
      outlineOnly?: boolean;
    },
  ) => void;
  clearScannerPatternMap: () => void;
  selectScannerPatternMapEntry: (entryId: string | null) => void;
  setScannerPatternMapVisibleGeometry: (visible: boolean) => void;
  setAutoChartPatternsEnabled: (enabled: boolean) => void;
  toggleAutoChartPatterns: () => void;
  openDeleteDatabaseDialog: () => void;
  closeDeleteDatabaseDialog: () => void;
  openRecentDatabasesDialog: () => void;
  closeRecentDatabasesDialog: () => void;
  openCloseBlockedBySaveDialog: () => void;
  closeCloseBlockedBySaveDialog: () => void;
  openLayoutManagerDialog: () => void;
  closeLayoutManagerDialog: () => void;
  openWatchlistManagerDialog: () => void;
  closeWatchlistManagerDialog: () => void;
  openIndicatorPicker: () => void;
  closeIndicatorPicker: () => void;
  openSettingsDialog: (section?: SettingsDialogSection | null) => void;
  closeSettingsDialog: () => void;
  openBinaryEodParity: () => void;
  closeBinaryEodParity: () => void;
  openFaqDialog: () => void;
  closeFaqDialog: () => void;
  openWhatsNewDialog: () => void;
  closeWhatsNewDialog: () => void;
  setOnboardingChecklistRequested: (requested: boolean) => void;
  openKeyboardShortcutsDialog: () => void;
  closeKeyboardShortcutsDialog: () => void;
  openAboutDialog: () => void;
  closeAboutDialog: () => void;
  openCompareDialog: () => void;
  closeCompareDialog: () => void;
  openCustomFormulaDialog: () => void;
  closeCustomFormulaDialog: () => void;
  requestChartScreenshot: (action: ChartScreenshotAction) => void;
  setCommandPaletteOpen: (open: boolean, mode?: 'all' | 'symbol') => void;
  toggleCommandPalette: (mode?: 'all' | 'symbol') => void;
  /** Picks a tool. Drawing Properties stays open with what was typed in it, also while another chart is drawn on. */
  setDrawingTool: (tool: DrawingTool) => void;
  /** Puts a drawing tool down, back to the cursor or the crosshair. */
  releaseDrawingTool: () => void;
  setMagnetEnabled: (enabled: boolean) => void;
  toggleMagnet: () => void;
  /** Chooses how far the magnet reaches, and turns it on. */
  setMagnetStrength: (strength: MagnetStrength) => void;
  /** `tabId` is the chart of the drawing. */
  openDrawingProperties: (drawingId: string | null, tabId?: string | null) => void;
  closeDrawingProperties: () => void;
  /** Puts the pointer back. Drawing Properties closes too, unless it is asked to stay with its chart. */
  resetDrawingInteraction: (keepDrawingProperties?: boolean) => void;
}

const NO_DRAWING_PROPERTIES = { drawingPropertiesDrawingId: null, drawingPropertiesTabId: null } as const;

function createInitialUiFlags(): UiFlagsState {
  return {
    sidebarVisible: true,
    ohlcvBarVisible: true,
    statusBarVisible: true,
  };
}

function createInitialImportDialog(): ImportDialogState {
  return {
    open: false,
    filePaths: [],
    openRequestCount: 0,
  };
}

/**
 * Window ids of the PW3 windows this store opens. Literal here so the store does not import
 * the window components; `reviewFixesItems1to6.test.ts` checks they match the components.
 */
export const UI_STORE_WINDOW_IDS = {
  compare: 'compare-overlay',
  customFormulaNew: 'custom-formula:new',
  layoutManager: 'layout-manager',
} as const;

export const useUiStore = create<UiStoreState>((set, get) => ({
  uiFlags: createInitialUiFlags(),
  importDialog: createInitialImportDialog(),
  intradayImportDialog: { open: false, openRequestCount: 0 },
  importDataDialog: { open: false, openRequestCount: 0 },
  intradaySettingsDialog: { open: false, openRequestCount: 0 },
  databaseSettingsDialog: { open: false, openRequestCount: 0 },
  symbolManagerDialog: { open: false, openRequestCount: 0, query: '', watchlistId: null },
  liveWindow: { open: false, openRequestCount: 0 },
  pluginWindows: {},
  currentTheme: DEFAULT_APP_THEME_ID,
  customChartColors: null,
  compareDialogOpen: false,
  customFormulaDialogOpen: false,
  chartScreenshotRequest: null,
  drawingPropertiesDrawingId: null,
  drawingPropertiesTabId: null,
  drawingPropertiesOpenCount: 0,
  quoteEditorOpen: false,
  quoteEditorOpenRequestCount: 0,
  quoteEditorTarget: null,
  mergeSymbolsOpen: false,
  mergeSymbolsOpenRequestCount: 0,
  scannerWindowOpen: false,
  scannerOpenRequestCount: 0,
  scannerKeptLoaded: false,
  setScannerKeptLoaded: (kept) => set({ scannerKeptLoaded: kept }),
  scannerRequestedSection: null,
  alertManagerOpen: false,
  alertManagerOpenRequestCount: 0,
  backtesterWindowOpen: false,
  backtesterOpenRequestCount: 0,
  scannerChartOverlay: null,
  backtestChartOverlay: null,
  scannerPatternMap: null,
  autoDrawPreview: null,
  autoChartPatternsEnabled: readStoredAutoChartPatternsEnabled(),
  deleteDatabaseDialogOpen: false,
  recentDatabasesDialogOpen: false,
  closeBlockedBySaveDialogOpen: false,
  recentDatabasesOpenRequestCount: 0,
  layoutManagerDialogOpen: false,
  watchlistManagerDialogOpen: false,
  watchlistManagerOpenRequestCount: 0,
  indicatorPickerOpen: false,
  indicatorPickerOpenRequestCount: 0,
  settingsDialogOpen: false,
  settingsOpenRequestCount: 0,
  settingsDialogRequestedSection: null,
  binaryEodParityOpen: false,
  binaryEodParityOpenRequestCount: 0,
  faqDialogOpen: false,
  whatsNewDialogOpen: false,
  onboardingChecklistRequested: false,
  faqOpenRequestCount: 0,
  keyboardShortcutsDialogOpen: false,
  keyboardShortcutsOpenRequestCount: 0,
  aboutDialogOpen: false,
  aboutOpenRequestCount: 0,
  commandPaletteOpen: false,
  commandPaletteMode: 'all',
  signalSettingsDialogOpen: false,
  signalRules: [],
  openSignalSettingsDialog: () => set({ signalSettingsDialogOpen: true }),
  closeSignalSettingsDialog: () => set({ signalSettingsDialogOpen: false }),
  setSignalRules: (rules) => set({ signalRules: rules }),
  syncedCrosshair: null,
  setSyncedCrosshair: (crosshair) => set({ syncedCrosshair: crosshair }),
  activeDrawingTool: 'cursor',
  pointerTool: 'cursor',
  magnetEnabled: readStoredMagnetEnabled(),
  magnetStrength: readStoredMagnetStrength(),
  toggleSidebar: () =>
    set((state) => ({ uiFlags: { ...state.uiFlags, sidebarVisible: !state.uiFlags.sidebarVisible } })),
  toggleOhlcvBar: () =>
    set((state) => ({ uiFlags: { ...state.uiFlags, ohlcvBarVisible: !state.uiFlags.ohlcvBarVisible } })),
  toggleStatusBar: () =>
    set((state) => ({ uiFlags: { ...state.uiFlags, statusBarVisible: !state.uiFlags.statusBarVisible } })),
  setCurrentTheme: (theme) => set({ currentTheme: theme }),
  setCustomChartColors: (colors) => set({ customChartColors: colors }),
  openPluginWindow: (windowId, payload) => {
    const normalizedId = windowId.trim();
    if (!normalizedId) return;
    set((state) => {
      const existing = state.pluginWindows[normalizedId];
      return {
        pluginWindows: {
          ...state.pluginWindows,
          [normalizedId]: {
            open: true,
            openRequestCount: (existing?.openRequestCount ?? 0) + 1,
            payload: payload !== undefined ? payload : existing?.payload,
          },
        },
      };
    });
  },
  closePluginWindow: (windowId) => {
    const normalizedId = windowId.trim();
    if (!normalizedId) return;
    set((state) => {
      const existing = state.pluginWindows[normalizedId];
      if (!existing || !existing.open) return state;
      return {
        pluginWindows: {
          ...state.pluginWindows,
          [normalizedId]: {
            ...existing,
            open: false,
          },
        },
      };
    });
  },
  isPluginWindowOpen: (windowId) => Boolean(get().pluginWindows[windowId.trim()]?.open),
  openImportDialog: (filePaths) =>
    set((state) => ({
      importDialog: {
        open: true,
        filePaths: filePaths ?? state.importDialog.filePaths,
        openRequestCount: state.importDialog.openRequestCount + 1,
      },
    })),
  closeImportDialog: () => set((state) => ({
    importDialog: {
      ...state.importDialog,
      open: false,
    }
  })),
  openIntradayImportDialog: () =>
    set((state) => ({
      intradayImportDialog: {
        open: true,
        openRequestCount: state.intradayImportDialog.openRequestCount + 1,
      },
    })),
  closeIntradayImportDialog: () =>
    set((state) => ({
      intradayImportDialog: { ...state.intradayImportDialog, open: false },
    })),
  openImportDataDialog: () =>
    set((state) => ({
      importDataDialog: {
        open: true,
        openRequestCount: state.importDataDialog.openRequestCount + 1,
      },
    })),
  closeImportDataDialog: () =>
    set((state) => ({
      importDataDialog: { ...state.importDataDialog, open: false },
    })),
  openIntradaySettingsDialog: () =>
    set((state) => ({
      intradaySettingsDialog: {
        open: true,
        openRequestCount: state.intradaySettingsDialog.openRequestCount + 1,
      },
    })),
  closeIntradaySettingsDialog: () =>
    set((state) => ({
      intradaySettingsDialog: { ...state.intradaySettingsDialog, open: false },
    })),
  openDatabaseSettingsDialog: () =>
    set((state) => ({
      databaseSettingsDialog: { open: true, openRequestCount: state.databaseSettingsDialog.openRequestCount + 1 },
    })),
  closeDatabaseSettingsDialog: () =>
    set((state) => ({ databaseSettingsDialog: { ...state.databaseSettingsDialog, open: false } })),
  openSymbolManagerDialog: (query, watchlistId) =>
    set((state) => ({
      symbolManagerDialog: {
        open: true,
        openRequestCount: state.symbolManagerDialog.openRequestCount + 1,
        query: typeof query === 'string' ? query.trim() : '',
        watchlistId: watchlistId ?? null,
      },
    })),
  closeSymbolManagerDialog: () =>
    set((state) => ({ symbolManagerDialog: { ...state.symbolManagerDialog, open: false } })),
  openLiveWindow: () =>
    set((state) => ({ liveWindow: { open: true, openRequestCount: state.liveWindow.openRequestCount + 1 } })),
  closeLiveWindow: () => set((state) => ({ liveWindow: { ...state.liveWindow, open: false } })),
  openQuoteEditor: (target) =>
    set((state) => ({
      quoteEditorOpen: true,
      quoteEditorOpenRequestCount: state.quoteEditorOpenRequestCount + 1,
      quoteEditorTarget: target ?? null,
    })),
  clearQuoteEditorTarget: () => set({ quoteEditorTarget: null }),
  closeQuoteEditor: () => set({ quoteEditorOpen: false, quoteEditorTarget: null }),
  openMergeSymbols: () => set((state) => ({ mergeSymbolsOpen: true, mergeSymbolsOpenRequestCount: state.mergeSymbolsOpenRequestCount + 1 })),
  closeMergeSymbols: () => set({ mergeSymbolsOpen: false }),
  openScannerWindow: (section) =>
    set((state) => ({
      scannerWindowOpen: true,
      scannerOpenRequestCount: state.scannerOpenRequestCount + 1,
      scannerRequestedSection: section ?? null,
    })),
  consumeScannerRequestedSection: () => set({ scannerRequestedSection: null }),
  closeScannerWindow: () => set({ scannerWindowOpen: false }),
  openBacktesterWindow: () =>
    set((state) => ({ backtesterWindowOpen: true, backtesterOpenRequestCount: state.backtesterOpenRequestCount + 1 })),
  closeBacktesterWindow: () => set({ backtesterWindowOpen: false }),
  alertManagerView: 'daily',
  setAlertManagerView: (alertManagerView) => set({ alertManagerView }),
  openAlertManager: (view) =>
    set((state) => ({
      alertManagerView: view ?? state.alertManagerView,
      alertManagerOpen: true,
      alertManagerOpenRequestCount: state.alertManagerOpenRequestCount + 1,
    })),
  closeAlertManager: () => set({ alertManagerOpen: false }),
  showScannerChartOverlay: (overlay) => set({ scannerChartOverlay: overlay }),
  clearScannerChartOverlay: () => set({ scannerChartOverlay: null }),
  setBacktestChartOverlay: (overlay) => set({ backtestChartOverlay: overlay }),
  showAutoDrawPreview: (preview) => set({ autoDrawPreview: preview }),
  setAutoDrawPreviewGroups: (groups) =>
    set((state) => (state.autoDrawPreview ? { autoDrawPreview: { ...state.autoDrawPreview, groups } } : {})),
  clearAutoDrawPreview: () => set({ autoDrawPreview: null }),
  showScannerPatternMap: (entries, displayOptions) =>
    set((state) => ({
      scannerPatternMap: {
        entries,
        selectedEntryId: state.scannerPatternMap?.selectedEntryId && entries.some((entry) => entry.id === state.scannerPatternMap?.selectedEntryId)
          ? state.scannerPatternMap.selectedEntryId
          : null,
        showVisibleGeometry: false,
        ...(displayOptions?.targetDisplay !== undefined ? { targetDisplay: displayOptions.targetDisplay } : {}),
        ...(displayOptions?.drawingOptions !== undefined ? { drawingOptions: displayOptions.drawingOptions } : {}),
        ...(displayOptions?.outlineOnly ? { outlineOnly: true } : {}),
      },
    })),
  clearScannerPatternMap: () => set({ scannerPatternMap: null }),
  selectScannerPatternMapEntry: (entryId) =>
    set((state) => ({
      scannerPatternMap: state.scannerPatternMap ? { ...state.scannerPatternMap, selectedEntryId: entryId } : null,
    })),
  setScannerPatternMapVisibleGeometry: (visible) =>
    set((state) => ({
      scannerPatternMap: state.scannerPatternMap ? { ...state.scannerPatternMap, showVisibleGeometry: visible } : null,
    })),
  setAutoChartPatternsEnabled: (enabled) => {
    writeStoredAutoChartPatternsEnabled(enabled);
    set({ autoChartPatternsEnabled: enabled });
  },
  toggleAutoChartPatterns: () => {
    const nextEnabled = !get().autoChartPatternsEnabled;
    writeStoredAutoChartPatternsEnabled(nextEnabled);
    set({ autoChartPatternsEnabled: nextEnabled });
  },
  openDeleteDatabaseDialog: () => set({ deleteDatabaseDialogOpen: true }),
  closeDeleteDatabaseDialog: () => set({ deleteDatabaseDialogOpen: false }),
  openRecentDatabasesDialog: () =>
    set((state) => ({
      recentDatabasesDialogOpen: true,
      recentDatabasesOpenRequestCount: state.recentDatabasesOpenRequestCount + 1,
    })),
  closeRecentDatabasesDialog: () => set({ recentDatabasesDialogOpen: false }),
  openCloseBlockedBySaveDialog: () => set({ closeBlockedBySaveDialogOpen: true }),
  closeCloseBlockedBySaveDialog: () => set({ closeBlockedBySaveDialogOpen: false }),
  openLayoutManagerDialog: () => {
    // Review item 4: choosing an open window again brings it back (the PW3 window ids).
    raiseOpenWindow(UI_STORE_WINDOW_IDS.layoutManager);
    set({ layoutManagerDialogOpen: true });
  },
  closeLayoutManagerDialog: () => set({ layoutManagerDialogOpen: false }),
  openWatchlistManagerDialog: () =>
    set((state) => ({
      watchlistManagerDialogOpen: true,
      watchlistManagerOpenRequestCount: state.watchlistManagerOpenRequestCount + 1,
    })),
  closeWatchlistManagerDialog: () => set({ watchlistManagerDialogOpen: false }),
  openIndicatorPicker: () =>
    set((state) => ({
      indicatorPickerOpen: true,
      indicatorPickerOpenRequestCount: state.indicatorPickerOpenRequestCount + 1,
    })),
  closeIndicatorPicker: () => set({ indicatorPickerOpen: false }),
  openSettingsDialog: (section = null) =>
    set((state) => ({
      settingsDialogOpen: true,
      settingsOpenRequestCount: state.settingsOpenRequestCount + 1,
      settingsDialogRequestedSection: section,
    })),
  closeSettingsDialog: () =>
    set({
      settingsDialogOpen: false,
      settingsDialogRequestedSection: null,
    }),
  openBinaryEodParity: () => set((state) => ({ binaryEodParityOpen: true, binaryEodParityOpenRequestCount: state.binaryEodParityOpenRequestCount + 1 })),
  closeBinaryEodParity: () => set({ binaryEodParityOpen: false }),
  openFaqDialog: () => set((state) => ({ faqDialogOpen: true, faqOpenRequestCount: state.faqOpenRequestCount + 1 })),
  closeFaqDialog: () => set({ faqDialogOpen: false }),
  openWhatsNewDialog: () => set({ whatsNewDialogOpen: true }),
  closeWhatsNewDialog: () => set({ whatsNewDialogOpen: false }),
  setOnboardingChecklistRequested: (requested) => set({ onboardingChecklistRequested: requested }),
  openKeyboardShortcutsDialog: () =>
    set((state) => ({
      keyboardShortcutsDialogOpen: true,
      keyboardShortcutsOpenRequestCount: state.keyboardShortcutsOpenRequestCount + 1,
    })),
  closeKeyboardShortcutsDialog: () => set({ keyboardShortcutsDialogOpen: false }),
  openAboutDialog: () => set((state) => ({ aboutDialogOpen: true, aboutOpenRequestCount: state.aboutOpenRequestCount + 1 })),
  closeAboutDialog: () => set({ aboutDialogOpen: false }),
  openCompareDialog: () => {
    raiseOpenWindow(UI_STORE_WINDOW_IDS.compare);
    set({ compareDialogOpen: true });
  },
  closeCompareDialog: () => set({ compareDialogOpen: false }),
  openCustomFormulaDialog: () => {
    raiseOpenWindow(UI_STORE_WINDOW_IDS.customFormulaNew);
    set({ customFormulaDialogOpen: true });
  },
  closeCustomFormulaDialog: () => set({ customFormulaDialogOpen: false }),
  requestChartScreenshot: (action) =>
    set((state) => ({
      chartScreenshotRequest: {
        action,
        requestCount: (state.chartScreenshotRequest?.requestCount ?? 0) + 1,
      },
    })),
  setCommandPaletteOpen: (open, mode = 'all') =>
    set({
      commandPaletteOpen: open,
      commandPaletteMode: mode,
    }),
  toggleCommandPalette: (mode = 'all') =>
    set((state) => ({
      commandPaletteOpen: !state.commandPaletteOpen,
      commandPaletteMode: mode,
    })),
  setDrawingTool: (tool) =>
    set({
      activeDrawingTool: tool,
      ...(tool === 'cursor' || tool === 'crosshair' ? { pointerTool: tool } : {}),
    }),
  releaseDrawingTool: () => get().setDrawingTool(get().pointerTool),
  setMagnetEnabled: (enabled) => {
    writeStoredMagnetEnabled(enabled);
    set({ magnetEnabled: enabled });
  },
  toggleMagnet: () => {
    const nextEnabled = !get().magnetEnabled;
    writeStoredMagnetEnabled(nextEnabled);
    set({ magnetEnabled: nextEnabled });
  },
  setMagnetStrength: (strength) => {
    if (typeof window !== 'undefined') window.localStorage.setItem(MAGNET_STRENGTH_KEY, strength);
    get().setMagnetEnabled(true);
    set({ magnetStrength: strength });
  },
  keepDrawing: readStoredSwitch(KEEP_DRAWING_KEY, false),
  toggleKeepDrawing: () => {
    const keepDrawing = !get().keepDrawing;
    writeStoredSwitch(KEEP_DRAWING_KEY, keepDrawing);
    set({ keepDrawing });
  },
  sharedDrawings: readStoredSwitch(SHARED_DRAWINGS_KEY, false),
  setSharedDrawings: (sharedDrawings) => {
    writeStoredSwitch(SHARED_DRAWINGS_KEY, sharedDrawings);
    set({ sharedDrawings });
  },
  drawingsHidden: false,
  setDrawingsHidden: (drawingsHidden) => set({ drawingsHidden }),
  drawingBarVisible: readStoredSwitch(DRAWING_BAR_KEY, true),
  toggleDrawingBar: () => {
    const drawingBarVisible = !get().drawingBarVisible;
    writeStoredSwitch(DRAWING_BAR_KEY, drawingBarVisible);
    set({ drawingBarVisible });
  },
  drawingListOpen: false,
  openDrawingList: () => {
    raiseOpenWindow(DRAWING_LIST_WINDOW_ID);
    set({ drawingListOpen: true });
  },
  closeDrawingList: () => set({ drawingListOpen: false }),
  favoriteDrawingTools: readStoredFavoriteTools(),
  favoriteToolbarVisible: readStoredFavoriteToolbarVisible(),
  favoriteToolbarOrientation: readStoredFavoriteToolbarOrientation(),
  toggleFavoriteDrawingTool: (tool) => {
    const current = get().favoriteDrawingTools;
    const next = current.includes(tool)
      ? current.filter((t) => t !== tool)
      : [...current, tool];
    writeStoredFavoriteTools(next);
    set({ favoriteDrawingTools: next });
  },
  setFavoriteDrawingTools: (tools) => {
    writeStoredFavoriteTools(tools);
    set({ favoriteDrawingTools: tools });
  },
  toggleFavoriteToolbar: () => {
    const next = !get().favoriteToolbarVisible;
    writeStoredFavoriteToolbarVisible(next);
    set({ favoriteToolbarVisible: next });
  },
  setFavoriteToolbarVisible: (visible) => {
    writeStoredFavoriteToolbarVisible(visible);
    set({ favoriteToolbarVisible: visible });
  },
  setFavoriteToolbarOrientation: (orientation) => {
    writeStoredFavoriteToolbarOrientation(orientation);
    set({ favoriteToolbarOrientation: orientation });
  },
  openDrawingProperties: (drawingId, tabId = null) =>
    set((state) => ({
      drawingPropertiesDrawingId: drawingId,
      drawingPropertiesTabId: drawingId ? tabId : null,
      drawingPropertiesOpenCount: state.drawingPropertiesOpenCount + 1,
    })),
  closeDrawingProperties: () => set(NO_DRAWING_PROPERTIES),
  resetDrawingInteraction: (keepDrawingProperties = false) =>
    set((state) => ({
      activeDrawingTool: state.pointerTool,
      ...(keepDrawingProperties ? {} : NO_DRAWING_PROPERTIES),
    })),
}));

export function getUiStoreState(): UiStoreState {
  return useUiStore.getState();
}
