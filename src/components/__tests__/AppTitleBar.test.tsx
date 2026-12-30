import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { AppTitleBar } from '@/components/AppTitleBar';
import {
  buildAppMenuBar,
  formatTitleBarContext,
  type AppMenuBarState,
  type AppMenuItem,
} from '@/features/app/appMenuModel';
import { dispatchMenuCommand, type MenuRouterChartHandle } from '@/features/app/menuCommandRouter';
import type { PluginMenuContribution } from '@/plugins/types';

const read = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');

const BASE_MENU_STATE: AppMenuBarState = {
  timeframe: 'W',
  chartType: 'heikinAshi',
  adjustedMode: true,
  includeDividendAdjustments: true,
  includeRightsAdjustments: false,
  layoutMode: 'tile',
  sidebarVisible: true,
  ohlcvBarVisible: false,
  statusBarVisible: true,
  magnetEnabled: true,
  showSplitEvents: true,
  showBonusEvents: false,
  showDividendEvents: true,
  showRightsEvents: true,
  showSymbolChangeEvents: true,
  showNameChangeEvents: false,
  isFullscreen: false,
};

function findItemById(items: AppMenuItem[], id: string): AppMenuItem | null {
  for (const item of items) {
    if (item.id === id) return item;
    if (item.kind === 'submenu') {
      const found = findItemById(item.items, id);
      if (found) return found;
    }
  }
  return null;
}

describe('Custom frameless title bar & integrated menu bar', () => {
  it('disables native OS window decorations in Tauri config', () => {
    const config = JSON.parse(read('src-tauri-shell/tauri.conf.json')) as {
      app: { windows: Array<{ label: string; decorations?: boolean }> };
    };
    const mainWindow = config.app.windows.find((win) => win.label === 'main');
    expect(mainWindow?.decorations).toBe(false);
  });

  it('mounts AppTitleBar in RootApp and keeps maximized FloatingWindows below it', () => {
    expect(read('src/RootApp.tsx')).toContain('<AppTitleBar />');
    const floatingWindow = read('src/components/FloatingWindow.tsx');
    expect(floatingWindow).toContain("top: isMaximized ? 'var(--app-titlebar-height, 0px)' : bounds.y");
    expect(floatingWindow).toContain(
      "height: isMaximized ? 'calc(100vh - var(--app-titlebar-height, 0px))' : autoHeight ? 'auto' : bounds.height",
    );
  });

  it('builds all top-level menus, reflects checked states, and injects plugin menu items', () => {
    const withoutTools = buildAppMenuBar(BASE_MENU_STATE, []);
    expect(withoutTools.map((m) => m.label)).toEqual([
      'File',
      'Database',
      'Watchlist',
      'Chart',
      'Draw',
      'View',
      'Settings',
      'Help',
    ]);

    const triggerDownload = vi.fn();
    const triggerCa = vi.fn();
    const triggerTool = vi.fn();
    const pluginMenus: PluginMenuContribution[] = [
      {
        parentMenu: 'File',
        id: 'india_bhavcopy_download',
        label: 'Download Bhavcopy',
        commandEvent: 'menu:openBhavcopyWindow',
        onTrigger: triggerDownload,
      },
      {
        parentMenu: 'Database',
        id: 'open_corporate_action',
        label: 'Corporate Actions / Identity',
        commandEvent: 'menu:openCorporateAction',
        onTrigger: triggerCa,
      },
      {
        parentMenu: 'Tools',
        id: 'custom_audit_tool',
        label: 'Custom Audit Tool',
        onTrigger: triggerTool,
      },
    ];

    const withPlugins = buildAppMenuBar(BASE_MENU_STATE, pluginMenus);
    expect(withPlugins.map((m) => m.label)).toEqual([
      'File',
      'Database',
      'Watchlist',
      'Chart',
      'Draw',
      'View',
      'Tools',
      'Settings',
      'Help',
    ]);

    const fileMenu = withPlugins.find((m) => m.id === 'file')!;
    const bhavcopyItem = findItemById(fileMenu.items, 'plugin-india_bhavcopy_download');
    expect(bhavcopyItem?.kind).toBe('plugin');
    if (bhavcopyItem?.kind === 'plugin') {
      bhavcopyItem.onTrigger();
    }
    expect(triggerDownload).toHaveBeenCalledTimes(1);

    const chartMenu = withPlugins.find((m) => m.id === 'chart')!;
    expect(findItemById(chartMenu.items, 'tf-w')).toMatchObject({ kind: 'command', checked: true });
    expect(findItemById(chartMenu.items, 'tf-d')).toMatchObject({ kind: 'command', checked: false });
    expect(findItemById(chartMenu.items, 'ct-heikin-ashi')).toMatchObject({
      kind: 'command',
      checked: true,
    });
    expect(findItemById(chartMenu.items, 'pm-adjusted')).toMatchObject({
      kind: 'command',
      checked: true,
    });
    expect(findItemById(chartMenu.items, 'adj-dividend')).toMatchObject({
      kind: 'command',
      checked: true,
    });
    expect(findItemById(chartMenu.items, 'ev-bonus')).toMatchObject({
      kind: 'command',
      checked: false,
    });

    const viewMenu = withPlugins.find((m) => m.id === 'view')!;
    expect(findItemById(viewMenu.items, 'view-sidebar')).toMatchObject({ checked: true });
    expect(findItemById(viewMenu.items, 'view-ohlcv')).toMatchObject({ checked: false });
    expect(findItemById(viewMenu.items, 'layout-tile')).toMatchObject({ checked: true });
  });

  it('returns only TickAnvil without appending a database folder name', () => {
    expect(formatTitleBarContext(null)).toBe('TickAnvil');
    expect(formatTitleBarContext('C:\\Data\\EOD DATABASE\\')).toBe('TickAnvil');
    expect(formatTitleBarContext('/srv/eod/NSE_2026')).toBe('TickAnvil');
  });

  it('renders left menu bar, centered title, drag region, and right minimize/maximize/close buttons', () => {
    const markup = renderToStaticMarkup(<AppTitleBar />);
    expect(markup).toContain('data-testid="app-titlebar"');
    expect(markup).toContain('role="menubar"');
    expect(markup).toContain('>File<');
    expect(markup).toContain('>Database<');
    expect(markup).toContain('>Chart<');
    expect(markup).toContain('>Help<');
    expect(markup).toContain('>TickAnvil<');
    expect(markup).not.toContain('—');
    expect(markup).toContain('data-testid="app-titlebar-drag"');
    expect(markup).toContain('data-testid="window-control-minimize"');
    expect(markup).toContain('data-testid="window-control-maximize"');
    expect(markup).toContain('data-testid="window-control-close"');

    const css = read('src/styles/global.css');
    expect(css).toContain('left: 50%;');
    expect(css).toContain('transform: translate(-50%, -50%);');
  });

  it('routes dispatched commands through the shared menuCommandRouter', () => {
    const setTimeframe = vi.fn();
    const setChartType = vi.fn();
    const afterDispatch = vi.fn();
    const handle = {
      setTimeframe,
      setChartType,
      getActiveSelectedDrawingId: () => null,
    } as unknown as MenuRouterChartHandle;

    dispatchMenuCommand('menu:setTimeframe', 'W', handle, afterDispatch);
    dispatchMenuCommand('menu:setChartType', 'renko', handle, afterDispatch);

    expect(setTimeframe).toHaveBeenCalledWith('W');
    expect(setChartType).toHaveBeenCalledWith('renko');
    expect(afterDispatch).toHaveBeenCalledTimes(2);
  });
});
