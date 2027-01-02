import { LineIcon } from '@/components/common/LineIcon';
import { useEffect, useRef, useState } from 'react';
import type { DrawingTool } from '@/engine/types';
import { buildAppMenuBar } from '@/features/app/appMenuModel';
import {
  PALETTE_DRAWING_TOOLS,
  PALETTE_PREFIX_HINT,
  PALETTE_RECENT_STORAGE_KEY,
  buildIndicatorItems,
  buildThemeItems,
  buildTimeframeItems,
  buildToolItems,
  flattenMenuCommands,
  paletteItemSuffix,
  parsePaletteQuery,
  pushRecentPaletteId,
  selectPaletteItems,
  typedTimeframeFirst,
  type PaletteSourceItem,
} from '@/features/app/commandPaletteSources';
import { applyAutoTileLayout } from '@/features/app/chartLayoutPresetActions';
import { isEditableKeyboardTarget } from '@/features/app/editableKeyboardTarget';
import { dispatchMenuCommand } from '@/features/app/menuCommandRouter';
import { reopenClosedTab } from '@/features/app/useReopenClosedTabShortcut';
import { APP_THEME_OPTIONS, APP_THEME_SELECT_OPTIONS, type AppThemeSelectionId } from '@/features/app/themeService';
import { useDialogFocus } from '@/features/app/useDialogFocus';
import { readChartTimeframePreferences } from '@/features/charts/chartTimeFrameMenu';
import { toggleRustIndicators } from '@/features/charts/rustIndicatorSwitch';
import { getUiPreferences, setUiPreferences } from '@/features/app/uiPreferences';
import { INDICATOR_CATALOG } from '@/indicators/catalog';
import { getDesktopApi, type InstrumentSummary } from '@/platform';
import { resolveExchangeProfile } from '@/plugins/exchangeProfiles';
import { pluginHost } from '@/plugins/hostRuntime';
import { getActiveChartTab, useChartStore } from '@/store/chartStore';
import { findChartGroup } from '@/features/workspace/chartGroups';
import { getUiStoreState, useUiStore } from '@/store/uiStore';
import { useDraggableFloatingWindow } from './common/useDraggableFloatingWindow';

interface SearchResult {
  type: 'command' | 'symbol';
  name: string;
  category?: string;
  icon?: string;
  description?: string;
  shortcut?: string;
  paletteId?: string;
  symbol?: InstrumentSummary;
  action: () => void;
}

type PaletteActionItem = PaletteSourceItem & { run: () => void };

function readStoredRecentPaletteIds(): string[] {
  try {
    const raw = window.localStorage.getItem(PALETTE_RECENT_STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

function writeStoredRecentPaletteIds(ids: readonly string[]): void {
  try {
    window.localStorage.setItem(PALETTE_RECENT_STORAGE_KEY, JSON.stringify(ids));
  } catch {
    // Recent-command persistence is best effort.
  }
}

/** Menu, indicator, drawing-tool and theme items (A2); read from the stores at render time. */
function buildExpandedPaletteItems(legacyNames: readonly string[]): PaletteActionItem[] {
  const chartState = useChartStore.getState();
  const uiState = getUiStoreState();
  const activeTab = getActiveChartTab(chartState.chartTabs, chartState.activeChartTabId);
  const visibility = chartState.chartEventVisibility ?? {};
  const menus = buildAppMenuBar(
    {
      timeframe: activeTab?.timeframe ?? 'D',
      chartType: activeTab?.chartType ?? 'candles',
      adjustedMode: chartState.adjustedMode,
      includeDividendAdjustments: chartState.includeDividendAdjustments,
      includeRightsAdjustments: chartState.includeRightsAdjustments,
      layoutMode: chartState.workspaceLayoutMode,
      tilePreset: findChartGroup(chartState.chartGroups, chartState.activeChartTabId)?.grid ?? 'single',
      uiDensity: getUiPreferences().uiDensity,
      sidebarVisible: uiState.uiFlags.sidebarVisible,
      ohlcvBarVisible: uiState.uiFlags.ohlcvBarVisible,
      statusBarVisible: uiState.uiFlags.statusBarVisible,
      magnetEnabled: uiState.magnetEnabled,
      magnetStrength: uiState.magnetStrength,
      keepDrawing: uiState.keepDrawing,
      drawingsHidden: uiState.drawingsHidden,
      sharedDrawings: uiState.sharedDrawings,
      drawingBarVisible: uiState.drawingBarVisible,
      showSplitEvents: visibility.SPLIT !== false,
      showBonusEvents: visibility.BONUS !== false,
      showDividendEvents: visibility.DIVIDEND !== false,
      showRightsEvents: visibility.RIGHTS !== false,
      showSymbolChangeEvents: visibility.SYMBOL_CHANGE !== false,
      showNameChangeEvents: visibility.NAME_CHANGE !== false,
    },
    pluginHost.listMenuContributions(),
  );
  const menuItems: PaletteActionItem[] = flattenMenuCommands(menus, {
    excludeCommands: ['menu:addIndicator', 'menu:setDrawingTool', 'menu:setTimeframe'],
    excludeLabels: legacyNames,
  }).map((item) => ({
    ...item,
    run: () => {
      const state = useChartStore.getState();
      dispatchMenuCommand(item.command, item.payload, {
        ...state,
        getActiveSelectedDrawingId: () =>
          getActiveChartTab(state.chartTabs, state.activeChartTabId)?.selectedDrawingId ?? null,
      });
    },
  }));
  const timeframeItems: PaletteActionItem[] = buildTimeframeItems(readChartTimeframePreferences().custom).map((item) => ({
    ...item,
    // UX-26: ignored when the symbol has no data fine enough for it.
    run: () => void useChartStore.getState().requestTimeframe(item.timeframe),
  }));
  const indicatorItems: PaletteActionItem[] = buildIndicatorItems(INDICATOR_CATALOG).map((item) => ({
    ...item,
    run: () => useChartStore.getState().addIndicatorCatalog(paletteItemSuffix(item.id)),
  }));
  const toolItems: PaletteActionItem[] = buildToolItems(PALETTE_DRAWING_TOOLS).map((item) => ({
    ...item,
    run: () => {
      getUiStoreState().setDrawingTool(paletteItemSuffix(item.id) as DrawingTool);
      useChartStore.getState().selectDrawing(null);
    },
  }));
  const themeItems: PaletteActionItem[] = buildThemeItems(APP_THEME_OPTIONS, APP_THEME_SELECT_OPTIONS[0]).map(
    (item) => ({
      ...item,
      run: () => {
        void import('./TitleBarThemeSwitcher').then((module) =>
          module.applyAndPersistThemeSelection(
            paletteItemSuffix(item.id) as AppThemeSelectionId,
            getUiStoreState().setCurrentTheme,
          ),
        );
      },
    }),
  );
  return [...menuItems, ...timeframeItems, ...indicatorItems, ...toolItems, ...themeItems];
}

// ---------------------------------------------------------------------------
// Command registry — defined outside the component so it is never recreated on
// render. All actions use lazy store accessors (getState / getUiStoreState)
// rather than hooks, so they are safe at module scope.
// ---------------------------------------------------------------------------
interface PaletteCommand {
  name: string;
  category: string;
  icon: string;
  description?: string;
  action: () => void;
}

const PALETTE_COMMANDS: PaletteCommand[] = [
  { name: 'Scanner Window',               category: 'Tools',       icon: 'search', action: () => getUiStoreState().openScannerWindow() },
  { name: 'Daily Scan',                   category: 'Tools',       icon: 'calendar', action: () => getUiStoreState().openScannerWindow('daily') },
  { name: 'Backtester',                   category: 'Tools',       icon: 'bars', action: () => getUiStoreState().openBacktesterWindow() },
  { name: 'Alerts',                       category: 'Tools',       icon: 'bell', action: () => getUiStoreState().openAlertManager() },
  { name: 'Quote Editor',                 category: 'Data',        icon: 'edit', action: () => getUiStoreState().openQuoteEditor() },
  { name: 'Merge Symbols',                category: 'Data',        icon: 'merge', action: () => getUiStoreState().openMergeSymbols() },
  { name: 'Import Data...',               category: 'Data',        icon: 'import', action: () => getUiStoreState().openImportDataDialog() },
  { name: 'Live Feed and Replay...',     category: 'Data',        icon: 'signal', action: () => getUiStoreState().openLiveWindow() },
  { name: 'Intraday Settings...',         category: 'Data',        icon: 'clock', action: () => getUiStoreState().openIntradaySettingsDialog() },
  { name: 'Watchlist Manager...',         category: 'Watchlist',   icon: 'star', action: () => getUiStoreState().openWatchlistManagerDialog() },
  { name: 'Layout Manager...',            category: 'Workspace',   icon: 'layout', action: () => getUiStoreState().openLayoutManagerDialog() },
  { name: 'New Chart Tab',                category: 'Workspace',   icon: 'plus', action: () => useChartStore.getState().createChartTab() },
  { name: 'Reopen Closed Tab',            category: 'Workspace',   icon: 'plus', description: 'Ctrl+Shift+T', action: reopenClosedTab },
  { name: 'Single Chart Layout',         category: 'Workspace',   icon: 'single', action: () => useChartStore.getState().setLayoutMode('single') },
  { name: 'Auto-Tile Charts',            category: 'Workspace',   icon: 'grid', action: () => applyAutoTileLayout(useChartStore.getState()) },
  { name: 'Browse Indicators',           category: 'Chart',       icon: 'curve', action: () => getUiStoreState().openIndicatorPicker() },
  { name: 'Compare Symbols',             category: 'Chart',       icon: 'compare', action: () => getUiStoreState().openCompareDialog() },
  { name: 'Toggle OHLCV Values',          category: 'View',        icon: 'chart', action: () => getUiStoreState().toggleOhlcvBar() },
  { name: 'Toggle Crosshair Data Panel',  category: 'View',        icon: 'crosshair', description: 'Floating OHLCV / indicator readout at the cursor', action: () => setUiPreferences({ crosshairDataPanel: !getUiPreferences().crosshairDataPanel }) },
  { name: 'Toggle Sidebar',               category: 'View',        icon: 'sidebar', action: () => getUiStoreState().toggleSidebar() },
  { name: 'Toggle Status Bar',            category: 'View',        icon: 'statusbar', action: () => getUiStoreState().toggleStatusBar() },
  { name: 'Open Database...',             category: 'Database',    icon: 'folder', action: () => useChartStore.getState().openDatabaseInteractive() },
  { name: 'Create Database...',           category: 'Database',    icon: 'sparkle', action: () => useChartStore.getState().createDatabaseInteractive() },
  { name: 'Database Settings...',         category: 'Database',    icon: 'signal', action: () => getUiStoreState().openDatabaseSettingsDialog() },
  { name: 'Symbol Manager...',            category: 'Database',    icon: 'star', action: () => getUiStoreState().openSymbolManagerDialog() },
  { name: 'Recent Databases...',          category: 'Database',    icon: 'clock', action: () => getUiStoreState().openRecentDatabasesDialog() },
  { name: 'Save Active Database',         category: 'Database',    icon: 'save', action: () => useChartStore.getState().saveCurrentActiveDatabase() },
  { name: 'Close Active Database',        category: 'Database',    icon: 'close', action: () => useChartStore.getState().closeDatabase() },
  { name: 'Delete Database...',           category: 'Database',    icon: 'trash', action: () => getUiStoreState().openDeleteDatabaseDialog() },
  { name: 'Binary EOD Parity Tool',       category: 'Tools',       icon: 'scale', action: () => getUiStoreState().openBinaryEodParity() },
  { name: 'Toggle Rust Indicators (trial)', category: 'Trial',    icon: 'curve', description: 'SMA, EMA, RSI, MACD, ATR and Bollinger Bands in Rust or TypeScript, with the same values', action: () => toggleRustIndicators(useChartStore.getState().addToast) },
  { name: 'Application Settings',         category: 'Settings',    icon: 'settings', action: () => getUiStoreState().openSettingsDialog() },
  { name: 'Maintenance Settings',         category: 'Settings',    icon: 'settings', action: () => getUiStoreState().openSettingsDialog('maintenance') },
  { name: 'Keyboard Shortcuts',           category: 'Help',        icon: 'keyboard', action: () => getUiStoreState().openKeyboardShortcutsDialog() },
  { name: 'FAQ & Help',                   category: 'Help',        icon: 'help', action: () => getUiStoreState().openFaqDialog() },
    { name: "What's New",                   category: 'Help',        icon: 'sparkle', description: 'Highlights of this release', action: () => getUiStoreState().openWhatsNewDialog() },
    { name: 'Getting Started Checklist',    category: 'Help',        icon: 'check', description: 'Choose a database, update data, open a symbol', action: () => getUiStoreState().setOnboardingChecklistRequested(true) },
  { name: 'About Platform',               category: 'Help',        icon: 'info', action: () => getUiStoreState().openAboutDialog() },
];

const RECENT_SYMBOLS_STORAGE_KEY = 'eod-chart.sidebar.recentlyViewedSymbols.v1';

export function isSymbolExcludedFromSearch(
  symbol: Pick<InstrumentSummary, 'symbol' | 'exchange'>,
): boolean {
  const excludedSuffixes = resolveExchangeProfile(symbol.exchange).excludedSearchSymbolSuffixes ?? [];
  return excludedSuffixes.some((suffix) => suffix.length > 0 && symbol.symbol.endsWith(suffix));
}

function readStoredRecentSymbols(): InstrumentSummary[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(RECENT_SYMBOLS_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as InstrumentSummary[]) : [];
  } catch {
    return [];
  }
}

function appendRecentSymbol(symbol: InstrumentSummary): void {
  if (typeof window === 'undefined') return;
  try {
    const raw = window.localStorage.getItem(RECENT_SYMBOLS_STORAGE_KEY);
    const prev: InstrumentSummary[] = raw ? JSON.parse(raw) : [];
    const next = [symbol, ...prev.filter((item) => !(item.symbol === symbol.symbol && item.exchange === symbol.exchange))].slice(0, 10);
    window.localStorage.setItem(RECENT_SYMBOLS_STORAGE_KEY, JSON.stringify(next));
  } catch {}
}

export interface CommandPaletteTextEditState {
  query: string;
  caretIndex: number;
  selectionAll: boolean;
}

export interface CommandPaletteTextEditResult extends CommandPaletteTextEditState {
  handled: boolean;
}

export function sanitizeSearchPasteText(raw: string): string {
  return raw
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/ {2,}/g, ' ')
    .trim();
}

export function applyCommandPaletteTextEdit(
  state: CommandPaletteTextEditState,
  event: { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean },
): CommandPaletteTextEditResult {
  const caret = Math.max(0, Math.min(state.query.length, state.caretIndex));
  const hasModifier = event.ctrlKey || event.metaKey;

  if (hasModifier && event.key.toLowerCase() === 'a') {
    return {
      handled: true,
      query: state.query,
      caretIndex: state.query.length,
      selectionAll: state.query.length > 0,
    };
  }

  if (event.key === 'Backspace') {
    if (state.selectionAll) {
      return { handled: true, query: '', caretIndex: 0, selectionAll: false };
    }
    if (caret === 0) {
      return { handled: true, query: state.query, caretIndex: 0, selectionAll: false };
    }
    const before = state.query.slice(0, caret);
    const after = state.query.slice(caret);
    if (hasModifier) {
      const nextBefore = before.replace(/\s+$/, '').replace(/\S+$/, '');
      return { handled: true, query: nextBefore + after, caretIndex: nextBefore.length, selectionAll: false };
    }
    return { handled: true, query: before.slice(0, -1) + after, caretIndex: caret - 1, selectionAll: false };
  }

  if (event.key === 'Delete') {
    if (state.selectionAll) {
      return { handled: true, query: '', caretIndex: 0, selectionAll: false };
    }
    if (caret >= state.query.length) {
      return { handled: true, query: state.query, caretIndex: caret, selectionAll: false };
    }
    const before = state.query.slice(0, caret);
    const after = state.query.slice(caret);
    if (hasModifier) {
      const nextAfter = after.replace(/^\s+/, '').replace(/^\S+/, '');
      return { handled: true, query: before + nextAfter, caretIndex: caret, selectionAll: false };
    }
    return { handled: true, query: before + after.slice(1), caretIndex: caret, selectionAll: false };
  }

  if (event.key === 'ArrowLeft') {
    return {
      handled: true,
      query: state.query,
      caretIndex: state.selectionAll ? 0 : Math.max(0, caret - 1),
      selectionAll: false,
    };
  }

  if (event.key === 'ArrowRight') {
    return {
      handled: true,
      query: state.query,
      caretIndex: state.selectionAll ? state.query.length : Math.min(state.query.length, caret + 1),
      selectionAll: false,
    };
  }

  if (event.key === 'Home' && !hasModifier && state.query.length > 0) {
    return { handled: true, query: state.query, caretIndex: 0, selectionAll: false };
  }

  if (event.key === 'End' && !hasModifier && state.query.length > 0) {
    return { handled: true, query: state.query, caretIndex: state.query.length, selectionAll: false };
  }

  if (event.key.length === 1 && !hasModifier && !event.altKey) {
    if (state.selectionAll) {
      return { handled: true, query: event.key, caretIndex: 1, selectionAll: false };
    }
    const nextQuery = state.query.slice(0, caret) + event.key + state.query.slice(caret);
    return { handled: true, query: nextQuery, caretIndex: caret + 1, selectionAll: false };
  }

  return { handled: false, query: state.query, caretIndex: caret, selectionAll: state.selectionAll };
}

const DIALOG_WIDTH = 580;
const DIALOG_HEIGHT = 480;
const PAGE_STEP = 8;

export interface PointerPosition {
  x: number;
  y: number;
}

/**
 * True only when the mouse itself moved. Scrolling the list under a resting mouse also fires pointer
 * events, at an unchanged position; those must not take the selection from the arrow keys.
 */
export function didPointerMove(previous: PointerPosition | null, next: PointerPosition): boolean {
  return previous !== null && (previous.x !== next.x || previous.y !== next.y);
}

export function CommandPalette() {
  const open = useUiStore((state) => state.commandPaletteOpen);
  const mode = useUiStore((state) => state.commandPaletteMode);
  const setOpen = useUiStore((state) => state.setCommandPaletteOpen);
  const searchResults = useChartStore((state) => state.searchResults ?? []);
  const runSearch = useChartStore((state) => state.runSearch);
  const clearSearch = useChartStore((state) => state.clearSearch);
  const loadInstrument = useChartStore((state) => state.loadInstrument);

  const { position, handlePointerDown, isDragging } = useDraggableFloatingWindow({
    storageKey: 'eod-chart.command-palette.position.v1',
    width: DIALOG_WIDTH,
    height: DIALOG_HEIGHT,
  });

  const [query, setQuery] = useState('');
  const [caretIndex, setCaretIndex] = useState(0);
  const [selectionAll, setSelectionAll] = useState(false);
  const [searchFocused, setSearchFocused] = useState(false);
  const [availableExchanges, setAvailableExchanges] = useState<string[]>([]);
  const [exchangeFilter, setExchangeFilter] = useState<string>('all');
  const [recentSymbols, setRecentSymbols] = useState<InstrumentSummary[]>([]);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [, setPluginHostRevision] = useState(0);
  const [recentPaletteIds, setRecentPaletteIds] = useState<string[]>([]);
  const inputRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  useDialogFocus(dialogRef, () => setOpen(false), true, open);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const lastPointerRef = useRef<PointerPosition | null>(null);

  const isSymbolMode = mode === 'symbol';

  useEffect(() => {
    return pluginHost.subscribe(() => {
      setPluginHostRevision((value) => value + 1);
    });
  }, []);

  useEffect(() => {
    if (open) {
      setQuery('');
      setCaretIndex(0);
      setSelectionAll(false);
      setSelectedIndex(0);
      setExchangeFilter('all');
      setRecentSymbols(readStoredRecentSymbols());
      setRecentPaletteIds(readStoredRecentPaletteIds());
      itemRefs.current = [];
      lastPointerRef.current = null;
      clearSearch();
      const timer = setTimeout(() => inputRef.current?.focus(), 50);
      return () => clearTimeout(timer);
    }
  }, [open, clearSearch]);

  useEffect(() => {
    if (!open) return;
    let active = true;
    const api = getDesktopApi() as { listExchanges?: () => Promise<string[]> } | null;
    if (typeof api?.listExchanges === 'function') {
      void api.listExchanges()
        .then((exchanges) => {
          if (!active) return;
          const cleaned = Array.from(
            new Set(
              (exchanges ?? [])
                .map((item) => item.trim().toUpperCase())
                .filter(Boolean),
            ),
          );
          setAvailableExchanges(cleaned);
        })
        .catch(() => {
          if (active) setAvailableExchanges([]);
        });
    } else {
      setAvailableExchanges([]);
    }
    return () => {
      active = false;
    };
  }, [open]);

  useEffect(() => {
    if (itemRefs.current[selectedIndex]) {
      itemRefs.current[selectedIndex]?.scrollIntoView({ block: 'nearest' });
    }
  }, [selectedIndex]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'p') {
        e.preventDefault();
        getUiStoreState().toggleCommandPalette('all');
        return;
      }

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        getUiStoreState().toggleCommandPalette('all');
        return;
      }

      if (
        e.key.toLowerCase() === 's' &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        !getUiStoreState().commandPaletteOpen &&
        !isEditableKeyboardTarget(e.target)
      ) {
        e.preventDefault();
        getUiStoreState().setCommandPaletteOpen(true, 'symbol');
        return;
      }

      if (
        e.key === '/' &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        !getUiStoreState().commandPaletteOpen &&
        !isEditableKeyboardTarget(e.target)
      ) {
        e.preventDefault();
        getUiStoreState().setCommandPaletteOpen(true, 'all');
        return;
      }

      if (!e.defaultPrevented && e.key === 'Escape' && getUiStoreState().commandPaletteOpen) {
        getUiStoreState().setCommandPaletteOpen(false);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  useEffect(() => {
    if (!isSymbolMode && parsePaletteQuery(query).prefix) {
      clearSearch();
    } else if (query.trim().length >= 1) {
      const timer = setTimeout(() => {
        void runSearch(query.trim());
      }, 100);
      return () => clearTimeout(timer);
    } else {
      clearSearch();
    }
  }, [query, isSymbolMode, runSearch, clearSearch]);

  if (!open) return null;

  const parsedQuery = parsePaletteQuery(query);

  const pluginPaletteCommands: PaletteCommand[] = pluginHost
    .listCommandPaletteItems()
    .map((item) => ({
      name: item.name,
      category: item.category,
      icon: item.icon ?? 'plugin',
      description: item.description,
      action: item.action,
    }));

  const combinedPaletteCommands = [...PALETTE_COMMANDS, ...pluginPaletteCommands];

  let commands: SearchResult[] = [];
  if (!isSymbolMode) {
    const legacyItems: PaletteActionItem[] = combinedPaletteCommands.map((cmd) => ({
      id: `cmd:${cmd.name}`,
      kind: 'command',
      label: cmd.name,
      category: cmd.category,
      keywords: [cmd.category, ...(cmd.description ? [cmd.description] : [])],
      description: cmd.description,
      icon: cmd.icon,
      run: cmd.action,
    }));
    let expandedItems: PaletteActionItem[] = [];
    try {
      expandedItems = buildExpandedPaletteItems(combinedPaletteCommands.map((cmd) => cmd.name));
    } catch {
      // Expanded sources are additive; the legacy command list stays available.
      expandedItems = [];
    }
    commands = selectPaletteItems([...legacyItems, ...expandedItems], parsedQuery, {
      recentIds: recentPaletteIds,
      limit: 60,
    }).map((item) => ({
      type: 'command' as const,
      name: item.label,
      category: item.category,
      icon: item.icon,
      description: item.description,
      shortcut: item.shortcut,
      paletteId: item.id,
      action: item.run,
    }));
  }

  let rawSymbols: InstrumentSummary[] = [];
  let isRecentList = false;

  if (isSymbolMode && query.trim().length === 0) {
    rawSymbols = recentSymbols;
    isRecentList = true;
  } else {
    rawSymbols = searchResults ?? [];
  }

  // Keep normal search and recents consistent with the accepted settlement policy.
  rawSymbols = rawSymbols.filter((symbol) => !isSymbolExcludedFromSearch(symbol));

  if (exchangeFilter !== 'all') {
    rawSymbols = rawSymbols.filter((s) => s.exchange.toUpperCase() === exchangeFilter);
  }

  const symbolResults: SearchResult[] = rawSymbols.slice(0, isSymbolMode ? 35 : 10).map((result) => ({
    type: 'symbol',
    name: `${result.symbol} - ${result.exchange}`,
    category: isRecentList ? `${result.exchange} • Recent` : result.exchange,
    icon: isRecentList ? 'clock' : 'chart',
    description: result.name || '',
    symbol: result,
    action: () => {
      appendRecentSymbol(result);
      void loadInstrument({ symbol: result.symbol, exchange: result.exchange }, result);
      setOpen(false);
    },
  }));

  const allResults = isSymbolMode
    ? symbolResults
    : parsedQuery.prefix
      ? commands
      : typedTimeframeFirst(parsedQuery.term, symbolResults, commands);

  const handleSelect = (index: number) => {
    const selected = allResults[index];
    if (selected) {
      if (selected.paletteId) {
        const nextRecent = pushRecentPaletteId(recentPaletteIds, selected.paletteId);
        setRecentPaletteIds(nextRecent);
        writeStoredRecentPaletteIds(nextRecent);
      }
      selected.action();
      setOpen(false);
    }
  };

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const maxIndex = Math.max(0, allResults.length - 1);
    if (e.key === 'Escape') {
      e.preventDefault();
      setOpen(false);
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIndex((prev) => Math.min(prev + 1, maxIndex));
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIndex((prev) => Math.max(prev - 1, 0));
      return;
    }
    if (e.key === 'PageDown') {
      e.preventDefault();
      setSelectedIndex((prev) => Math.min(prev + PAGE_STEP, maxIndex));
      return;
    }
    if (e.key === 'PageUp') {
      e.preventDefault();
      setSelectedIndex((prev) => Math.max(prev - PAGE_STEP, 0));
      return;
    }
    if (e.key === 'Home' && (query.length === 0 || e.ctrlKey)) {
      e.preventDefault();
      setSelectedIndex(0);
      return;
    }
    if (e.key === 'End' && (query.length === 0 || e.ctrlKey)) {
      e.preventDefault();
      setSelectedIndex(maxIndex);
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      handleSelect(selectedIndex);
      return;
    }

    const lowerKey = e.key.toLowerCase();
    if ((e.ctrlKey || e.metaKey) && (lowerKey === 'v' || lowerKey === 'c' || lowerKey === 'x')) {
      return;
    }

    const edit = applyCommandPaletteTextEdit(
      { query, caretIndex, selectionAll },
      { key: e.key, ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey },
    );
    if (edit.handled) {
      e.preventDefault();
      e.stopPropagation();
      setCaretIndex(edit.caretIndex);
      setSelectionAll(edit.selectionAll);
      if (edit.query !== query) {
        setQuery(edit.query);
        setSelectedIndex(0);
      }
    }
  };

  const handleSearchPaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
    const cleaned = sanitizeSearchPasteText(e.clipboardData?.getData('text/plain') ?? '');
    if (!cleaned) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    const clampedCaret = Math.max(0, Math.min(query.length, caretIndex));
    const nextQuery = selectionAll
      ? cleaned
      : query.slice(0, clampedCaret) + cleaned + query.slice(clampedCaret);
    const nextCaret = selectionAll ? cleaned.length : clampedCaret + cleaned.length;
    setQuery(nextQuery);
    setCaretIndex(nextCaret);
    setSelectionAll(false);
    setSelectedIndex(0);
  };

  const handleSearchCopy = (e: React.ClipboardEvent<HTMLDivElement>) => {
    if (!selectionAll || !query) {
      return;
    }
    e.preventDefault();
    e.clipboardData?.setData('text/plain', query);
  };

  const handleSearchCut = (e: React.ClipboardEvent<HTMLDivElement>) => {
    if (!selectionAll || !query) {
      return;
    }
    e.preventDefault();
    e.clipboardData?.setData('text/plain', query);
    setQuery('');
    setCaretIndex(0);
    setSelectionAll(false);
    setSelectedIndex(0);
  };

  const clampedCaretIndex = Math.max(0, Math.min(query.length, caretIndex));
  const searchPlaceholder = isSymbolMode
    ? 'Type symbol ticker or company name... (e.g. RELIANCE, AAPL, BTCUSD)'
    : 'Type a symbol or command name... (e.g. AAPL, BTCUSD, Scanner, Settings)';

  return (
    <div style={overlayStyle} onMouseDown={() => setOpen(false)} onWheel={(e) => e.stopPropagation()}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        tabIndex={-1}
        style={{
          ...panelStyle,
          left: position.x,
          top: position.y,
          cursor: isDragging ? 'grabbing' : 'default',
        }}
        onMouseDown={(e) => e.stopPropagation()}
        onWheel={(e) => e.stopPropagation()}
      >
        {/* Header Titlebar */}
        <div
          style={{
            ...headerStyle,
            cursor: isDragging ? 'grabbing' : 'grab',
          }}
          onPointerDown={handlePointerDown}
          title="Click and drag to move window anywhere on chart"
        >
          <div style={headerTitleGroupStyle}>
            <LineIcon name={isSymbolMode ? 'chart' : 'search'} style={headerIconStyle} />
            <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
              <span style={headerTitleStyle}>{isSymbolMode ? 'Symbol Search' : 'Command Palette'}</span>
              <span style={headerSubtitleStyle}>
                {isSymbolMode
                  ? availableExchanges.length > 0
                    ? `${availableExchanges.join(' & ')} ticker search`
                    : 'Ticker search'
                  : 'Search symbols or launch platform commands'}
              </span>
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }} onPointerDown={(e) => e.stopPropagation()}>
            <button
              type="button"
              style={closeButtonStyle}
              onClick={() => setOpen(false)}
              title="Close (Esc)"
              aria-label="Close"
            >
              ✕
            </button>
          </div>
        </div>

        {/* Exchange Filter Pills for Symbol Mode */}
        {isSymbolMode ? (
          <div style={filterPillsContainerStyle}>
            <span style={filterPillsLabelStyle}>Filter:</span>
            {(['all', ...availableExchanges] as const).map((ex) => (
              <button
                key={ex}
                type="button"
                style={filterPillButtonStyle(exchangeFilter === ex)}
                onClick={() => {
                  setExchangeFilter(ex);
                  setSelectedIndex(0);
                  inputRef.current?.focus();
                }}
              >
                {ex === 'all' ? 'All Exchanges' : ex}
              </button>
            ))}
          </div>
        ) : null}

        {/* Non-TSF Search Box (avoids Windows hardware-keyboard text-suggestion bar) */}
        <div style={inputContainerStyle}>
          <LineIcon name="search" style={inputSearchIconStyle} />
          <div
            ref={inputRef}
            role="textbox"
            tabIndex={0}
            aria-label={isSymbolMode ? 'Search symbols' : 'Search symbols and commands'}
            aria-multiline={false}
            aria-autocomplete="list"
            style={searchTextboxStyle}
            onKeyDown={handleInputKeyDown}
            onFocus={() => setSearchFocused(true)}
            onBlur={() => {
              setSearchFocused(false);
              setSelectionAll(false);
            }}
            onMouseDown={() => {
              setSelectionAll(false);
              setCaretIndex(query.length);
            }}
            onPaste={handleSearchPaste}
            onCopy={handleSearchCopy}
            onCut={handleSearchCut}
          >
            {query.length === 0 ? (
              <>
                {searchFocused && !selectionAll ? <span aria-hidden="true" style={searchCaretStyle} /> : null}
                <span style={searchPlaceholderStyle}>{searchPlaceholder}</span>
              </>
            ) : selectionAll ? (
              <span style={searchSelectedTextStyle}>{query}</span>
            ) : (
              <>
                <span>{query.slice(0, clampedCaretIndex)}</span>
                {searchFocused ? <span aria-hidden="true" style={searchCaretStyle} /> : null}
                <span>{query.slice(clampedCaretIndex)}</span>
              </>
            )}
          </div>
          {query.length > 0 ? (
            <button
              type="button"
              style={clearQueryButtonStyle}
              onClick={() => {
                setQuery('');
                setCaretIndex(0);
                setSelectionAll(false);
                setSelectedIndex(0);
                inputRef.current?.focus();
              }}
              title="Clear Search"
            >
              ✕
            </button>
          ) : null}
        </div>

        {/* Results List */}
        <div style={listStyle}>
          {isSymbolMode && isRecentList && allResults.length > 0 ? (
            <div style={sectionDividerHeaderStyle}>Recently Viewed Symbols</div>
          ) : null}
          {allResults.length > 0 ? (
            allResults.map((item, i) => {
              const isSelected = i === selectedIndex;
              return (
                <button
                  key={item.name + '-' + i}
                  ref={(el) => {
                    itemRefs.current[i] = el;
                  }}
                  type="button"
                  style={{
                    ...itemStyle,
                    background: isSelected ? 'var(--control-bg-hover)' : 'transparent',
                    borderLeft: isSelected ? '3px solid var(--accent)' : '3px solid transparent',
                  }}
                  onClick={() => handleSelect(i)}
                  onMouseMove={(event) => {
                    const pointer = { x: event.clientX, y: event.clientY };
                    const moved = didPointerMove(lastPointerRef.current, pointer);
                    lastPointerRef.current = pointer;
                    if (moved) setSelectedIndex(i);
                  }}
                >
                  <span style={itemIconStyle}><LineIcon name={item.icon ?? (item.type === 'symbol' ? 'chart' : 'command')} /></span>
                  <div style={itemContentStyle}>
                    <div style={itemPrimaryRowStyle}>
                      <span style={{ ...itemNameStyle, color: isSelected ? 'var(--text)' : 'var(--text)' }}>
                        {item.type === 'symbol' ? item.symbol?.symbol : item.name}
                      </span>
                      {item.symbol?.series ? (
                        <span style={seriesBadgeStyle}>{item.symbol.series}</span>
                      ) : null}
                      {item.category ? (
                        <span
                          style={{
                            ...categoryBadgeStyle,
                            background: item.type === 'symbol' ? 'var(--accent-faint)' : 'var(--bg3)',
                            color: item.type === 'symbol' ? 'var(--accent-strong)' : 'var(--text-dim)',
                            border: item.type === 'symbol' ? '1px solid var(--accent-soft)' : '1px solid var(--border)',
                          }}
                        >
                          {item.category}
                        </span>
                      ) : null}
                    </div>
                    {item.description ? (
                      <span style={itemDescStyle}>{item.description}</span>
                    ) : item.type === 'command' ? (
                      <span style={itemDescStyle}>Execute action</span>
                    ) : null}
                  </div>
                  {item.shortcut ? (
                    <kbd style={kbdStyle} aria-label={`Shortcut ${item.shortcut}`}>
                      {item.shortcut}
                    </kbd>
                  ) : null}
                  {isSelected ? <span style={enterPromptStyle}>↵ Select</span> : null}
                </button>
              );
            })
          ) : query.trim().length > 0 ? (
            <div style={noResultsStyle}>
              <LineIcon name="search" size={20} />
              <span>
                {isSymbolMode
                  ? `No symbols found matching "${query}"${exchangeFilter !== 'all' ? ` in ${exchangeFilter}` : ''}`
                  : parsedQuery.prefix
                    ? `Nothing found matching "${parsedQuery.term}". Prefixes: ${PALETTE_PREFIX_HINT}`
                    : `No symbols or commands found matching "${query}"`}
              </span>
            </div>
          ) : (
            <div style={hintStyle}>
              {isSymbolMode
                ? availableExchanges.length > 0
                  ? `Type to search all instruments across ${availableExchanges.join(' & ')}...`
                  : 'Type to search all instruments...'
                : `Start typing to search stocks, indices, or platform commands. Prefixes: ${PALETTE_PREFIX_HINT}`}
            </div>
          )}
        </div>

        {/* Footer Bar */}
        <div style={footerStyle}>
          <div style={footerShortcutsStyle}>
            {isSymbolMode ? <span>Exchange: choose a filter button</span> : <span>{PALETTE_PREFIX_HINT}</span>}
            <span><kbd style={kbdStyle}>↑</kbd><kbd style={kbdStyle}>↓</kbd> Navigate</span>
            <span><kbd style={kbdStyle}>↵</kbd> Select</span>
            <span><kbd style={kbdStyle}>Esc</kbd> Close</span>
          </div>
          <span style={footerMetaStyle}>
            {allResults.length} {allResults.length === 1 ? (isSymbolMode ? 'symbol' : 'item') : (isSymbolMode ? 'symbols' : 'items')} available
          </span>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Styles: Crystal-Clear Transparent Overlay, Elevated Modern Dialog
// ---------------------------------------------------------------------------

const overlayStyle: React.CSSProperties = {
  position: 'fixed',
  inset: 0,
  background: 'rgba(0, 0, 0, 0.25)',
  backdropFilter: 'none',
  zIndex: 1000,
};

const panelStyle: React.CSSProperties = {
  position: 'fixed',
  width: `min(${DIALOG_WIDTH}px, calc(100vw - 32px))`,
  height: `min(${DIALOG_HEIGHT}px, calc(100vh - 60px))`,
  background: 'var(--bg2)',
  border: '1px solid var(--border2)',
  borderRadius: 10,
  boxShadow: '0 20px 48px rgba(0, 0, 0, 0.55), 0 0 0 1px var(--border2)',
  overflow: 'hidden',
  display: 'flex',
  flexDirection: 'column',
  zIndex: 1001,
};

const headerStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  padding: '10px 14px',
  background: 'var(--bg3)',
  borderBottom: '1px solid var(--border)',
  userSelect: 'none',
};

const headerTitleGroupStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
};

const headerIconStyle: React.CSSProperties = {
  color: 'var(--text-dim)',
};

const headerTitleStyle: React.CSSProperties = {
  fontSize: 13,
  fontWeight: 600,
  color: 'var(--text)',
};

const headerSubtitleStyle: React.CSSProperties = {
  fontSize: 11,
  color: 'var(--text-mute)',
};

const closeButtonStyle: React.CSSProperties = {
  width: 24,
  height: 24,
  display: 'grid',
  placeItems: 'center',
  background: 'transparent',
  border: 'none',
  borderRadius: 4,
  color: 'var(--text-dim)',
  fontSize: 14,
  cursor: 'pointer',
};

const inputContainerStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 10,
  padding: '10px 14px',
  borderBottom: '1px solid var(--border)',
  background: 'var(--bg)',
};

const inputSearchIconStyle: React.CSSProperties = {
  color: 'var(--text-dim)',
};

const inputStyle: React.CSSProperties = {
  flex: 1,
  minWidth: 0,
  border: 'none',
  background: 'transparent',
  fontSize: 14,
  color: 'var(--text)',
  outline: 'none',
  fontFamily: 'inherit',
};

const searchTextboxStyle: React.CSSProperties = {
  ...inputStyle,
  display: 'flex',
  alignItems: 'center',
  minHeight: 20,
  cursor: 'text',
  whiteSpace: 'pre',
  overflow: 'hidden',
  userSelect: 'none',
};

const searchCaretStyle: React.CSSProperties = {
  display: 'inline-block',
  width: 1.5,
  height: 16,
  background: 'var(--text)',
  verticalAlign: 'middle',
  flexShrink: 0,
};

const searchPlaceholderStyle: React.CSSProperties = {
  color: 'var(--text-mute)',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
};

const searchSelectedTextStyle: React.CSSProperties = {
  background: 'var(--accent-soft)',
  borderRadius: 2,
};

const clearQueryButtonStyle: React.CSSProperties = {
  background: 'transparent',
  border: 'none',
  color: 'var(--text-dim)',
  fontSize: 12,
  cursor: 'pointer',
  padding: 4,
  borderRadius: 4,
};

const listStyle: React.CSSProperties = {
  flex: 1,
  minHeight: 0,
  display: 'flex',
  flexDirection: 'column',
  overflowY: 'auto',
  overscrollBehavior: 'contain',
  scrollbarGutter: 'stable',
  padding: '4px 0',
};

const itemStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 12,
  // The list is a flex column: without this, long lists squash two-line rows to minHeight and they overlap.
  flexShrink: 0,
  minHeight: 'var(--row-h)',
  padding: '6px 14px',
  border: 'none',
  cursor: 'pointer',
  textAlign: 'left',
  width: '100%',
  color: 'var(--text)',
  transition: 'background 0.1s ease',
};

const itemIconStyle: React.CSSProperties = {
  color: 'var(--text-dim)',
  fontSize: 14,
  width: 22,
  textAlign: 'center',
  flexShrink: 0,
};

const itemContentStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 2,
  flex: 1,
  minWidth: 0,
};

const itemPrimaryRowStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
};

const itemNameStyle: React.CSSProperties = {
  fontSize: 'var(--ui-font-size)',
  fontWeight: 600,
};

const categoryBadgeStyle: React.CSSProperties = {
  fontSize: 10,
  fontWeight: 600,
  padding: '1px 6px',
  borderRadius: 3,
  textTransform: 'uppercase',
  letterSpacing: '0.4px',
};

const itemDescStyle: React.CSSProperties = {
  fontSize: 11,
  color: 'var(--text-dim)',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  overflow: 'hidden',
};

const enterPromptStyle: React.CSSProperties = {
  fontSize: 11,
  color: 'var(--accent-strong)',
  fontFamily: 'var(--font-mono)',
  flexShrink: 0,
};

const noResultsStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  gap: 8,
  padding: '28px 16px',
  textAlign: 'center',
  color: 'var(--text-dim)',
  fontSize: 13,
};

const hintStyle: React.CSSProperties = {
  padding: '24px 16px',
  textAlign: 'center',
  color: 'var(--text-dim)',
  fontSize: 12,
};

const footerStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  padding: '8px 14px',
  borderTop: '1px solid var(--border)',
  background: 'var(--bg3)',
  fontSize: 11,
  color: 'var(--text-dim)',
};

const footerShortcutsStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 12,
};

const footerMetaStyle: React.CSSProperties = {
  fontSize: 11,
  color: 'var(--text-mute)',
};

const kbdStyle: React.CSSProperties = {
  padding: '1px 4px',
  borderRadius: 3,
  background: 'var(--bg2)',
  border: '1px solid var(--border)',
  color: 'var(--text-dim)',
  fontFamily: 'var(--font-mono)',
  fontSize: 10,
  marginRight: 4,
};

const filterPillsContainerStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  padding: '6px 14px',
  background: 'var(--bg3)',
  borderBottom: '1px solid var(--border)',
};

const filterPillsLabelStyle: React.CSSProperties = {
  fontSize: 11,
  color: 'var(--text-mute)',
  marginRight: 2,
};

const filterPillButtonStyle = (active: boolean): React.CSSProperties => ({
  fontSize: 11,
  fontWeight: active ? 600 : 400,
  padding: '2px 8px',
  borderRadius: 4,
  border: active ? '1px solid var(--accent)' : '1px solid var(--border)',
  background: active ? 'var(--accent-faint)' : 'transparent',
  color: active ? 'var(--accent-strong)' : 'var(--text-dim)',
  cursor: 'pointer',
  transition: 'all 0.1s ease',
});

const sectionDividerHeaderStyle: React.CSSProperties = {
  fontSize: 10,
  fontWeight: 600,
  textTransform: 'uppercase',
  letterSpacing: '0.5px',
  color: 'var(--text-mute)',
  padding: '6px 14px 2px 14px',
};

const seriesBadgeStyle: React.CSSProperties = {
  fontSize: 10,
  fontWeight: 500,
  padding: '1px 4px',
  borderRadius: 3,
  background: 'var(--bg3)',
  border: '1px solid var(--border)',
  color: 'var(--text-dim)',
  fontFamily: 'var(--font-mono)',
};
