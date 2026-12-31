import type { PluginMenuContribution, PluginMenuParent } from '@/plugins/types';
import type { ChartTimeframe, DrawingTool } from '@/engine/types';
import { DRAWING_TOOL_GROUPS } from '@/components/DrawingToolGroups';
import { getDrawingToolLabel } from '@/features/charts/drawingToolLabels';
import { CHART_ARRANGEMENTS } from '@/features/charts/chartArrangement';
import {
  chartTimeframeGroupId,
  chartTimeframeTooltip,
  normalizeChartTimeframe,
  sortChartTimeframes,
} from '@/features/charts/chartTimeFrameMenu';

export type AppMenuItem =
  | {
      kind: 'separator';
      id: string;
    }
  | {
      kind: 'command';
      id: string;
      label: string;
      command: string;
      payload?: unknown;
      checked?: boolean;
    }
  | {
      kind: 'plugin';
      id: string;
      label: string;
      onTrigger: () => void;
    }
  | {
      kind: 'window-action';
      id: string;
      label: string;
      action: 'close-window' | 'toggle-fullscreen';
      checked?: boolean;
    }
  | {
      kind: 'submenu';
      id: string;
      label: string;
      items: AppMenuItem[];
    };

export interface AppTopLevelMenu {
  id: string;
  label: string;
  items: AppMenuItem[];
}

export interface AppMenuBarState {
  timeframe: string;
  chartType: string;
  adjustedMode: boolean;
  includeDividendAdjustments: boolean;
  includeRightsAdjustments: boolean;
  layoutMode: string;
  /** UX-26: the grid of the tab shown; omitted or 'auto' means the Auto-Tile grid. */
  tilePreset?: string;
  /** D2 app-wide density (eod.ui preference); omitted means 'normal'. */
  uiDensity?: string;
  sidebarVisible: boolean;
  ohlcvBarVisible: boolean;
  statusBarVisible: boolean;
  magnetEnabled: boolean;
  /** Omitted means 'weak'. */
  magnetStrength?: string;
  /** UX-13: the tool that is picked now, ticked in the Draw menu. */
  activeDrawingTool?: string;
  /** The tool stays picked after a drawing. */
  keepDrawing?: boolean;
  drawingsHidden?: boolean;
  /** All charts of a symbol show the same drawings. */
  sharedDrawings?: boolean;
  /** The small bar with the actions of the selected drawing. Omitted means on. */
  drawingBarVisible?: boolean;
  showSplitEvents: boolean;
  showBonusEvents: boolean;
  showDividendEvents: boolean;
  showRightsEvents: boolean;
  showSymbolChangeEvents: boolean;
  showNameChangeEvents: boolean;
  isFullscreen?: boolean;
}

function appendPluginItems(
  items: AppMenuItem[],
  pluginMenus: readonly PluginMenuContribution[],
  parent: PluginMenuParent,
  leadingSeparator: boolean,
): AppMenuItem[] {
  const matching = pluginMenus.filter((entry) => entry.parentMenu === parent);
  if (matching.length === 0) {
    return items;
  }
  const result = [...items];
  if (leadingSeparator && result.length > 0) {
    result.push({ kind: 'separator', id: `sep-plugin-${parent.toLowerCase()}` });
  }
  for (const contribution of matching) {
    result.push({
      kind: 'plugin',
      id: `plugin-${contribution.id}`,
      label: contribution.label,
      onTrigger: () => contribution.onTrigger(),
    });
  }
  return result;
}

const MENU_DAILY_TIMEFRAMES: readonly ChartTimeframe[] = ['D', 'W', 'M', 'Q', 'Y'];
/** The intraday time frames of the Chart menu. The chart header's own menu has all of them. */
export const MENU_INTRADAY_TIMEFRAMES: readonly ChartTimeframe[] = ['1m', '3m', '5m', '15m', '30m', '1h', '4h'];

/** Daily and longer, then intraday. The time frame of the chart is always there and ticked. */
function buildTimeframeMenuItems(activeTimeframe: string): AppMenuItem[] {
  const active = normalizeChartTimeframe(activeTimeframe);
  const activeIsDaily = active !== null && chartTimeframeGroupId(active) === 'days';
  const entriesOf = (listed: readonly ChartTimeframe[], holdsActive: boolean): AppMenuItem[] =>
    sortChartTimeframes(holdsActive && active !== null && !listed.includes(active) ? [...listed, active] : listed)
      .map((timeframe) => ({
        kind: 'command',
        // The short text itself, because 1m and 1M are not the same.
        id: MENU_DAILY_TIMEFRAMES.includes(timeframe) ? `tf-${timeframe.toLowerCase()}` : `tf-${timeframe}`,
        label: chartTimeframeTooltip(timeframe),
        command: 'menu:setTimeframe',
        payload: timeframe,
        checked: timeframe === active,
      }));
  return [
    ...entriesOf(MENU_DAILY_TIMEFRAMES, activeIsDaily),
    { kind: 'separator', id: 'sep-tf-intraday' },
    ...entriesOf(MENU_INTRADAY_TIMEFRAMES, active !== null && !activeIsDaily),
  ];
}

export function buildAppMenuBar(
  state: AppMenuBarState,
  pluginMenus: readonly PluginMenuContribution[],
): AppTopLevelMenu[] {
  const fileItems = appendPluginItems(
    [
      { kind: 'command', id: 'import-data', label: 'Import Data', command: 'menu:importData' },
      {
        kind: 'command',
        id: 'intraday-settings',
        label: 'Intraday Settings',
        command: 'menu:openIntradaySettings',
      },
    ],
    pluginMenus,
    'File',
    true,
  );
  fileItems.push(
    { kind: 'separator', id: 'sep-file-close' },
    { kind: 'window-action', id: 'close-window', label: 'Close Window', action: 'close-window' },
  );

  const dataToolsSubmenu: AppMenuItem = {
    kind: 'submenu',
    id: 'data-tools',
    label: 'Data Tools',
    items: [
      { kind: 'command', id: 'quote-editor', label: 'Quote Editor', command: 'menu:openQuoteEditor' },
      { kind: 'command', id: 'merge-symbols', label: 'Merge Symbols', command: 'menu:openMergeSymbols' },
      { kind: 'separator', id: 'sep-data-tools' },
      {
        kind: 'command',
        id: 'binary-parity-audit',
        label: 'Binary EOD Parity Audit',
        command: 'menu:openBinaryParityAudit',
      },
    ],
  };

  const databaseItems = appendPluginItems(
    [
      {
        kind: 'command',
        id: 'create-database',
        label: 'New Database',
        command: 'menu:createDatabaseInteractive',
      },
      {
        kind: 'command',
        id: 'open-database',
        label: 'Open Database',
        command: 'menu:openDatabaseInteractive',
      },
      {
        kind: 'command',
        id: 'recent-databases',
        label: 'Recent Databases',
        command: 'menu:openRecentDatabases',
      },
      {
        kind: 'command',
        id: 'database-settings',
        label: 'Database Settings',
        command: 'menu:openDatabaseSettings',
      },
      { kind: 'command', id: 'symbol-manager', label: 'Symbol Manager', command: 'menu:openSymbolManager' },
      {
        kind: 'command',
        id: 'save-database',
        label: 'Save Active Database',
        command: 'menu:saveDatabase',
      },
      { kind: 'command', id: 'close-database', label: 'Close Database', command: 'menu:closeDatabase' },
      { kind: 'separator', id: 'sep-db-delete' },
      {
        kind: 'command',
        id: 'delete-database',
        label: 'Delete Database',
        command: 'menu:openDeleteDatabase',
      },
      { kind: 'separator', id: 'sep-db-tools' },
      dataToolsSubmenu,
    ],
    pluginMenus,
    'Database',
    true,
  );

  const watchlistItems = appendPluginItems(
    [
      {
        kind: 'command',
        id: 'manage-watchlists',
        label: 'Manage Watchlists',
        command: 'menu:openWatchlistManager',
      },
    ],
    pluginMenus,
    'Watchlist',
    true,
  );

  const chartItems: AppMenuItem[] = [
    { kind: 'command', id: 'new-chart', label: 'New Chart', command: 'menu:newChart' },
    { kind: 'command', id: 'chart-layouts', label: 'Chart Layouts', command: 'menu:openLayoutManager' },
    { kind: 'separator', id: 'sep-chart-main' },
    {
      kind: 'submenu',
      id: 'timeframe',
      label: 'Timeframe',
      items: buildTimeframeMenuItems(state.timeframe),
    },
    {
      kind: 'submenu',
      id: 'chart-type',
      label: 'Chart Type',
      items: [
        { kind: 'command', id: 'ct-candles', label: 'Candles', command: 'menu:setChartType', payload: 'candles', checked: state.chartType === 'candles' },
        { kind: 'command', id: 'ct-line', label: 'Line', command: 'menu:setChartType', payload: 'line', checked: state.chartType === 'line' },
        { kind: 'command', id: 'ct-area', label: 'Area', command: 'menu:setChartType', payload: 'area', checked: state.chartType === 'area' },
        { kind: 'command', id: 'ct-bar', label: 'Bar (OHLC)', command: 'menu:setChartType', payload: 'bar', checked: state.chartType === 'bar' },
        { kind: 'command', id: 'ct-baseline', label: 'Baseline', command: 'menu:setChartType', payload: 'baseline', checked: state.chartType === 'baseline' },
        { kind: 'command', id: 'ct-hlc-area', label: 'HLC Area', command: 'menu:setChartType', payload: 'hlcArea', checked: state.chartType === 'hlcArea' },
        { kind: 'command', id: 'ct-heikin-ashi', label: 'Heikin Ashi', command: 'menu:setChartType', payload: 'heikinAshi', checked: state.chartType === 'heikinAshi' },
        { kind: 'command', id: 'ct-renko', label: 'Renko', command: 'menu:setChartType', payload: 'renko', checked: state.chartType === 'renko' },
      ],
    },
    {
      kind: 'submenu',
      id: 'price-mode',
      label: 'Price Mode',
      items: [
        { kind: 'command', id: 'pm-raw', label: 'Raw', command: 'menu:setAdjustedMode', payload: 'raw', checked: !state.adjustedMode },
        { kind: 'command', id: 'pm-adjusted', label: 'Adjusted', command: 'menu:setAdjustedMode', payload: 'adjusted', checked: state.adjustedMode },
      ],
    },
    {
      kind: 'submenu',
      id: 'adjustments',
      label: 'Adjustments',
      items: [
        {
          kind: 'command',
          id: 'adj-dividend',
          label: 'Dividend Adjustments',
          command: 'menu:toggleDividendAdjustments',
          checked: state.includeDividendAdjustments,
        },
        {
          kind: 'command',
          id: 'adj-rights',
          label: 'Rights Adjustments',
          command: 'menu:toggleRightsAdjustments',
          checked: state.includeRightsAdjustments,
        },
      ],
    },
    {
      kind: 'submenu',
      id: 'events',
      label: 'Events',
      items: [
        { kind: 'command', id: 'ev-split', label: 'Splits', command: 'menu:toggleChartEventVisibility', payload: 'SPLIT', checked: state.showSplitEvents },
        { kind: 'command', id: 'ev-bonus', label: 'Bonus', command: 'menu:toggleChartEventVisibility', payload: 'BONUS', checked: state.showBonusEvents },
        { kind: 'command', id: 'ev-dividend', label: 'Dividend', command: 'menu:toggleChartEventVisibility', payload: 'DIVIDEND', checked: state.showDividendEvents },
        { kind: 'command', id: 'ev-rights', label: 'Rights Issue', command: 'menu:toggleChartEventVisibility', payload: 'RIGHTS', checked: state.showRightsEvents },
        { kind: 'separator', id: 'sep-events' },
        { kind: 'command', id: 'ev-symbol', label: 'Symbol Changes', command: 'menu:toggleChartEventVisibility', payload: 'SYMBOL_CHANGE', checked: state.showSymbolChangeEvents },
        { kind: 'command', id: 'ev-name', label: 'Name Changes', command: 'menu:toggleChartEventVisibility', payload: 'NAME_CHANGE', checked: state.showNameChangeEvents },
      ],
    },
    { kind: 'command', id: 'compare', label: 'Compare...', command: 'menu:openCompareDialog' },
    { kind: 'command', id: 'live-window', label: 'Live Feed and Replay...', command: 'menu:openLiveWindow' },
    { kind: 'command', id: 'scanner', label: 'Scanner', command: 'menu:openScannerWindow' },
    { kind: 'command', id: 'backtester', label: 'Backtester', command: 'menu:openBacktesterWindow' },
    { kind: 'command', id: 'alert-manager', label: 'Alerts', command: 'menu:openAlertManager' },
    { kind: 'separator', id: 'sep-chart-indicators' },
    {
      kind: 'submenu',
      id: 'indicators',
      label: 'Indicators',
      items: [
        { kind: 'command', id: 'ind-sma', label: 'Simple Moving Average', command: 'menu:addIndicator', payload: 'SMA' },
        { kind: 'command', id: 'ind-ema', label: 'Exponential Moving Average', command: 'menu:addIndicator', payload: 'EMA' },
        { kind: 'command', id: 'ind-wma', label: 'Weighted Moving Average', command: 'menu:addIndicator', payload: 'WMA' },
        { kind: 'command', id: 'ind-wema', label: 'Wilder Moving Average', command: 'menu:addIndicator', payload: 'WEMA' },
        { kind: 'separator', id: 'sep-ind-bands' },
        { kind: 'command', id: 'ind-boll', label: 'Bollinger Bands', command: 'menu:addIndicator', payload: 'BOLL' },
        { kind: 'command', id: 'ind-psar', label: 'Parabolic SAR', command: 'menu:addIndicator', payload: 'PSAR' },
        { kind: 'separator', id: 'sep-ind-osc' },
        { kind: 'command', id: 'ind-rsi', label: 'RSI', command: 'menu:addIndicator', payload: 'RSI' },
        { kind: 'command', id: 'ind-macd', label: 'MACD', command: 'menu:addIndicator', payload: 'MACD' },
        { kind: 'command', id: 'ind-stoch', label: 'Stochastic', command: 'menu:addIndicator', payload: 'STOCH' },
        { kind: 'command', id: 'ind-roc', label: 'ROC', command: 'menu:addIndicator', payload: 'ROC' },
        { kind: 'command', id: 'ind-cci', label: 'CCI', command: 'menu:addIndicator', payload: 'CCI' },
        { kind: 'command', id: 'ind-willr', label: 'Williams %R', command: 'menu:addIndicator', payload: 'WILLR' },
        { kind: 'command', id: 'ind-atr', label: 'ATR', command: 'menu:addIndicator', payload: 'ATR' },
        { kind: 'command', id: 'ind-adx', label: 'ADX', command: 'menu:addIndicator', payload: 'ADX' },
        { kind: 'command', id: 'ind-mfi', label: 'MFI', command: 'menu:addIndicator', payload: 'MFI' },
        { kind: 'command', id: 'ind-obv', label: 'OBV', command: 'menu:addIndicator', payload: 'OBV' },
        { kind: 'separator', id: 'sep-ind-custom' },
        { kind: 'command', id: 'ind-custom', label: 'Custom Formula...', command: 'menu:openCustomFormulaDialog' },
      ],
    },
    { kind: 'command', id: 'clear-indicators', label: 'Clear Indicators', command: 'menu:clearIndicators' },
  ];

  const drawToolItem = (tool: DrawingTool): AppMenuItem => ({
    kind: 'command',
    id: `draw-${tool}`,
    label: getDrawingToolLabel(tool),
    command: 'menu:setDrawingTool',
    payload: tool,
    ...(state.activeDrawingTool === undefined ? {} : { checked: tool === state.activeDrawingTool }),
  });
  const drawItems: AppMenuItem[] = [
    drawToolItem('cursor'),
    // The same groups as in the tool dock, so that no tool can be missing here.
    ...DRAWING_TOOL_GROUPS.map((group): AppMenuItem => (group.toolIds.length === 1
      ? drawToolItem(group.toolIds[0])
      : { kind: 'submenu', id: `draw-group-${group.id}`, label: group.title, items: group.toolIds.map(drawToolItem) })),
    { kind: 'separator', id: 'sep-draw-magnet' },
    { kind: 'command', id: 'draw-magnet', label: 'Magnet', command: 'menu:toggleMagnet', checked: state.magnetEnabled },
    { kind: 'command', id: 'draw-magnet-weak', label: 'Weak Magnet', command: 'menu:setMagnetStrength', payload: 'weak', checked: state.magnetEnabled && state.magnetStrength !== 'strong' },
    { kind: 'command', id: 'draw-magnet-strong', label: 'Strong Magnet', command: 'menu:setMagnetStrength', payload: 'strong', checked: state.magnetEnabled && state.magnetStrength === 'strong' },
    { kind: 'command', id: 'draw-keep', label: 'Keep Drawing', command: 'menu:toggleKeepDrawing', checked: state.keepDrawing === true },
    { kind: 'separator', id: 'sep-draw-list' },
    { kind: 'command', id: 'draw-list', label: 'List of Drawings...', command: 'menu:openDrawingList' },
    {
      kind: 'submenu',
      id: 'draw-all',
      label: 'All Drawings',
      items: [
        { kind: 'command', id: 'draw-hide-all', label: 'Hide All Drawings', command: 'menu:toggleDrawingsHidden', checked: state.drawingsHidden === true },
        { kind: 'command', id: 'draw-show-hidden', label: 'Show Hidden Drawings', command: 'menu:showHiddenDrawings' },
        { kind: 'separator', id: 'sep-draw-all-lock' },
        { kind: 'command', id: 'draw-lock-all', label: 'Lock All Drawings', command: 'menu:lockAllDrawings', payload: true },
        { kind: 'command', id: 'draw-unlock-all', label: 'Unlock All Drawings', command: 'menu:lockAllDrawings', payload: false },
        { kind: 'separator', id: 'sep-draw-all-shared' },
        { kind: 'command', id: 'draw-shared', label: 'Same on All Charts of a Symbol', command: 'menu:toggleSharedDrawings', checked: state.sharedDrawings === true },
      ],
    },
    {
      kind: 'submenu',
      id: 'draw-selected',
      label: 'Selected Drawing',
      items: [
        { kind: 'command', id: 'draw-props', label: 'Properties', command: 'menu:openDrawingProperties' },
        { kind: 'command', id: 'draw-front', label: 'Bring to Front', command: 'menu:orderDrawing', payload: 'front' },
        { kind: 'command', id: 'draw-back', label: 'Send to Back', command: 'menu:orderDrawing', payload: 'back' },
        { kind: 'command', id: 'draw-lock', label: 'Lock / Unlock Drawing', command: 'menu:toggleDrawingLock' },
        { kind: 'command', id: 'draw-hide', label: 'Hide Selected Drawing', command: 'menu:hideSelectedDrawing' },
        { kind: 'command', id: 'draw-delete', label: 'Delete Selected Drawing', command: 'menu:deleteSelectedDrawing' },
        { kind: 'separator', id: 'sep-draw-bar' },
        { kind: 'command', id: 'draw-bar', label: 'Show Its Bar on the Chart', command: 'menu:toggleDrawingBar', checked: state.drawingBarVisible !== false },
      ],
    },
    { kind: 'separator', id: 'sep-draw-undo' },
    { kind: 'command', id: 'draw-undo', label: 'Undo', command: 'menu:undoDrawing' },
    { kind: 'command', id: 'draw-redo', label: 'Redo', command: 'menu:redoDrawing' },
    { kind: 'command', id: 'draw-clear', label: 'Clear Drawings', command: 'menu:clearDrawings' },
  ];

  const viewItems: AppMenuItem[] = [
    { kind: 'command', id: 'view-sidebar', label: 'Sidebar', command: 'menu:toggleSidebar', checked: state.sidebarVisible },
    { kind: 'command', id: 'view-ohlcv', label: 'OHLCV Bar', command: 'menu:toggleOhlcvBar', checked: state.ohlcvBarVisible },
    { kind: 'command', id: 'view-status', label: 'Status Bar', command: 'menu:toggleStatusBar', checked: state.statusBarVisible },
    { kind: 'separator', id: 'sep-view-layout' },
    {
      kind: 'submenu',
      id: 'layout-mode',
      label: 'Layout Mode',
      items: [
        { kind: 'command', id: 'layout-single', label: 'Single', command: 'menu:setLayoutMode', payload: 'single', checked: state.layoutMode === 'single' },
        { kind: 'command', id: 'layout-tile', label: 'Auto-Tile', command: 'menu:setLayoutMode', payload: 'tile', checked: state.layoutMode === 'tile' && (state.tilePreset ?? 'auto') === 'auto' },
        { kind: 'separator', id: 'sep-layout-presets' },
        { kind: 'command', id: 'layout-preset-2x1', label: 'Preset: 2 × 1 (side by side)', command: 'menu:applyLayoutPreset', payload: '2x1', checked: state.layoutMode === 'tile' && state.tilePreset === '2x1' },
        { kind: 'command', id: 'layout-preset-1x2', label: 'Preset: 1 × 2 (stacked)', command: 'menu:applyLayoutPreset', payload: '1x2', checked: state.layoutMode === 'tile' && state.tilePreset === '1x2' },
        { kind: 'command', id: 'layout-preset-2x2', label: 'Preset: 2 × 2 grid', command: 'menu:applyLayoutPreset', payload: '2x2', checked: state.layoutMode === 'tile' && state.tilePreset === '2x2' },
        { kind: 'command', id: 'layout-preset-1+2', label: 'Preset: 1 + 2 (one large)', command: 'menu:applyLayoutPreset', payload: '1+2', checked: state.layoutMode === 'tile' && state.tilePreset === '1+2' },
        // UX-28: the grids for 6 to 10 charts.
        ...(['3x2', '4x2', '3x3', '5x2'] as const).map((grid): AppMenuItem => ({
          kind: 'command', id: `layout-preset-${grid}`, label: `Preset: ${grid.replace('x', ' × ')} grid`, command: 'menu:applyLayoutPreset', payload: grid, checked: state.layoutMode === 'tile' && state.tilePreset === grid,
        })),
      ],
    },
    {
      kind: 'submenu',
      id: 'arrangement',
      label: 'Arrangement',
      items: [
        ...CHART_ARRANGEMENTS.map((arrangement): AppMenuItem => ({
          kind: 'command', id: `arrangement-${arrangement.id}`, label: `${arrangement.label} Arrangement`, command: 'menu:applyArrangement', payload: arrangement.id,
        })),
      ],
    },
    {
      kind: 'submenu',
      id: 'ui-density',
      label: 'UI Density',
      items: [
        { kind: 'command', id: 'ui-density-compact', label: 'Compact', command: 'menu:setUiDensity', payload: 'compact', checked: state.uiDensity === 'compact' },
        { kind: 'command', id: 'ui-density-normal', label: 'Normal', command: 'menu:setUiDensity', payload: 'normal', checked: (state.uiDensity ?? 'normal') === 'normal' },
        { kind: 'command', id: 'ui-density-large', label: 'Large', command: 'menu:setUiDensity', payload: 'large', checked: state.uiDensity === 'large' },
      ],
    },
    { kind: 'separator', id: 'sep-view-fullscreen' },
    {
      kind: 'window-action',
      id: 'toggle-fullscreen',
      label: 'Toggle Fullscreen',
      action: 'toggle-fullscreen',
      checked: state.isFullscreen === true,
    },
  ];

  const toolsItems = appendPluginItems([], pluginMenus, 'Tools', false);

  const settingsItems: AppMenuItem[] = [
    { kind: 'command', id: 'settings-app', label: 'Application Settings...', command: 'menu:openSettings' },
    { kind: 'separator', id: 'sep-settings' },
    { kind: 'command', id: 'settings-general', label: 'General Preferences...', command: 'menu:openSettings', payload: 'general' },
    { kind: 'command', id: 'settings-profile', label: 'Application Profile Folder...', command: 'menu:openSettings', payload: 'profile' },
    { kind: 'command', id: 'settings-db-defaults', label: 'Active Database Defaults...', command: 'menu:openSettings', payload: 'database-defaults' },
    { kind: 'command', id: 'settings-colors', label: 'Chart Colors...', command: 'menu:openSettings', payload: 'chart-colors' },
    { kind: 'command', id: 'settings-plugins', label: 'Plugins...', command: 'menu:openSettings', payload: 'plugins' },
    { kind: 'command', id: 'settings-brokers', label: 'Brokers...', command: 'menu:openSettings', payload: 'brokers' },
  ];

  const helpItems: AppMenuItem[] = [
    { kind: 'command', id: 'help-faq', label: 'FAQ', command: 'menu:openFaq' },
    { kind: 'command', id: 'help-shortcuts', label: 'Keyboard Shortcuts', command: 'menu:openKeyboardShortcuts' },
    { kind: 'command', id: 'help-whats-new', label: "What's New", command: 'menu:openWhatsNew' },
    { kind: 'command', id: 'help-getting-started', label: 'Getting Started Checklist', command: 'menu:openOnboarding' },
    { kind: 'separator', id: 'sep-help-about' },
    { kind: 'command', id: 'help-about', label: 'About TickAnvil', command: 'menu:about' },
  ];

  const menus: AppTopLevelMenu[] = [
    { id: 'file', label: 'File', items: fileItems },
    { id: 'database', label: 'Database', items: databaseItems },
    { id: 'watchlist', label: 'Watchlist', items: watchlistItems },
    { id: 'chart', label: 'Chart', items: chartItems },
    { id: 'draw', label: 'Draw', items: drawItems },
    { id: 'view', label: 'View', items: viewItems },
  ];

  if (toolsItems.length > 0) {
    menus.push({ id: 'tools', label: 'Tools', items: toolsItems });
  }

  menus.push(
    { id: 'settings', label: 'Settings', items: settingsItems },
    { id: 'help', label: 'Help', items: helpItems },
  );

  return menus;
}

export function formatTitleBarContext(_activeDatabasePath?: string | null): string {
  return 'TickAnvil';
}
