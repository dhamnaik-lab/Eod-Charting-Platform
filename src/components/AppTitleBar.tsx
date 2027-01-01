import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getActiveChartTab, saveWaitingWorkspaceChange, useChartStore } from '@/store/chartStore';
import { findChartGroup } from '@/features/workspace/chartGroups';
import { useUiStore } from '@/store/uiStore';
import { pluginHost } from '@/plugins/registry';
import { getDesktopShellApi } from '@/platform/shell';
import { dispatchMenuCommand } from '@/features/app/menuCommandRouter';
import { moveRovingFocus } from '@/features/app/rovingFocus';
import { useUiPreference } from '@/features/app/uiPreferences';
import { TitleBarThemeSwitcher } from './TitleBarThemeSwitcher';
import {
  buildAppMenuBar,
  formatTitleBarContext,
  type AppMenuItem,
} from '@/features/app/appMenuModel';
import { menuItemShortcut } from '@/features/app/commandPaletteSources';
import { BrandMark } from '@/components/BrandMark';

export function AppTitleBar() {
  const activeTabTimeframe = useChartStore(
    (state) => getActiveChartTab(state.chartTabs, state.activeChartTabId)?.timeframe ?? 'D',
  );
  const activeTabChartType = useChartStore(
    (state) => getActiveChartTab(state.chartTabs, state.activeChartTabId)?.chartType ?? 'candles',
  );
  const adjustedMode = useChartStore((state) => state.adjustedMode);
  const includeDividendAdjustments = useChartStore((state) => state.includeDividendAdjustments);
  const includeRightsAdjustments = useChartStore((state) => state.includeRightsAdjustments);
  const workspaceLayoutMode = useChartStore((state) => state.workspaceLayoutMode);
  // UX-26: the grid of the tab shown; each tab has its own.
  const tilePreset = useChartStore((state) => findChartGroup(state.chartGroups, state.activeChartTabId)?.grid ?? 'single');
  const uiDensity = useUiPreference('uiDensity');
  const chartEventVisibility = useChartStore((state) => state.chartEventVisibility);

  const sidebarVisible = useUiStore((state) => state.uiFlags.sidebarVisible);
  const ohlcvBarVisible = useUiStore((state) => state.uiFlags.ohlcvBarVisible);
  const statusBarVisible = useUiStore((state) => state.uiFlags.statusBarVisible);
  const magnetEnabled = useUiStore((state) => state.magnetEnabled);
  const magnetStrength = useUiStore((state) => state.magnetStrength);
  const activeDrawingTool = useUiStore((state) => state.activeDrawingTool);
  const keepDrawing = useUiStore((state) => state.keepDrawing);
  const drawingsHidden = useUiStore((state) => state.drawingsHidden);
  const sharedDrawings = useUiStore((state) => state.sharedDrawings);
  const drawingBarVisible = useUiStore((state) => state.drawingBarVisible);

  const [pluginRevision, setPluginRevision] = useState(0);
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [openSubmenuId, setOpenSubmenuId] = useState<string | null>(null);
  // Window starts maximized per tauri.conf.json; live query reconciles immediately on mount.
  const [isMaximized, setIsMaximized] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const headerRef = useRef<HTMLElement>(null);

  useEffect(() => {
    return pluginHost.subscribe(() => {
      setPluginRevision((value) => value + 1);
    });
  }, []);

  useEffect(() => {
    const shell = getDesktopShellApi();
    if (!shell?.isWindowMaximized) {
      return;
    }

    let cancelled = false;
    let rafId: number | null = null;

    const refreshWindowState = () => {
      void shell
        .isWindowMaximized?.()
        .then((maximized) => {
          if (!cancelled) {
            setIsMaximized(maximized);
          }
        })
        .catch(() => {
          // Ignore transient window state lookup failures.
        });
    };

    refreshWindowState();

    const handleResize = () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        refreshWindowState();
      });
    };

    window.addEventListener('resize', handleResize);
    return () => {
      cancelled = true;
      window.removeEventListener('resize', handleResize);
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, []);

  const pluginMenus = useMemo(
    () => {
      void pluginRevision;
      return pluginHost.listMenuContributions();
    },
    [pluginRevision],
  );

  const menus = useMemo(
    () =>
      buildAppMenuBar(
        {
          timeframe: activeTabTimeframe,
          chartType: activeTabChartType,
          adjustedMode,
          includeDividendAdjustments,
          includeRightsAdjustments,
          layoutMode: workspaceLayoutMode,
          tilePreset,
          uiDensity,
          sidebarVisible,
          ohlcvBarVisible,
          statusBarVisible,
          magnetEnabled,
          magnetStrength,
          activeDrawingTool,
          keepDrawing,
          drawingsHidden,
          sharedDrawings,
          drawingBarVisible,
          showSplitEvents: chartEventVisibility.SPLIT !== false,
          showBonusEvents: chartEventVisibility.BONUS !== false,
          showDividendEvents: chartEventVisibility.DIVIDEND !== false,
          showRightsEvents: chartEventVisibility.RIGHTS !== false,
          showSymbolChangeEvents: chartEventVisibility.SYMBOL_CHANGE !== false,
          showNameChangeEvents: chartEventVisibility.NAME_CHANGE !== false,
          isFullscreen,
        },
        pluginMenus,
      ),
    [
      activeTabTimeframe,
      activeTabChartType,
      adjustedMode,
      includeDividendAdjustments,
      includeRightsAdjustments,
      workspaceLayoutMode,
      tilePreset,
      uiDensity,
      sidebarVisible,
      ohlcvBarVisible,
      statusBarVisible,
      magnetEnabled,
      magnetStrength,
      activeDrawingTool,
      keepDrawing,
      drawingsHidden,
      sharedDrawings,
      drawingBarVisible,
      chartEventVisibility,
      isFullscreen,
      pluginMenus,
    ],
  );

  const closeMenus = useCallback(() => {
    setOpenMenuId(null);
    setOpenSubmenuId(null);
  }, []);

  useEffect(() => {
    if (!openMenuId) {
      return;
    }

    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target;
      if (target instanceof Node && headerRef.current?.contains(target)) {
        return;
      }
      closeMenus();
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        const openIndex = menus.findIndex((menu) => menu.id === openMenuId);
        closeMenus();
        headerRef.current?.querySelectorAll<HTMLElement>('.app-menubar-trigger')[openIndex]?.focus();
        return;
      }
      if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
        const index = menus.findIndex((menu) => menu.id === openMenuId);
        if (index < 0) return;
        event.preventDefault();
        const delta = event.key === 'ArrowRight' ? 1 : -1;
        const nextMenu = menus[(index + delta + menus.length) % menus.length];
        if (nextMenu) {
          setOpenMenuId(nextMenu.id);
          setOpenSubmenuId(null);
        }
      }
    };

    const handleWindowBlur = () => {
      closeMenus();
    };

    window.addEventListener('mousedown', handlePointerDown, true);
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('blur', handleWindowBlur);
    return () => {
      window.removeEventListener('mousedown', handlePointerDown, true);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('blur', handleWindowBlur);
    };
  }, [openMenuId, menus, closeMenus]);

  const handleMinimize = useCallback(() => {
    closeMenus();
    void getDesktopShellApi()?.minimizeWindow?.().catch(() => undefined);
  }, [closeMenus]);

  const handleToggleMaximize = useCallback(() => {
    closeMenus();
    const shell = getDesktopShellApi();
    if (!shell?.toggleWindowMaximize) {
      return;
    }
    void shell
      .toggleWindowMaximize()
      .then((nextMaximized) => {
        setIsMaximized(nextMaximized);
      })
      .catch(() => undefined);
  }, [closeMenus]);

  const handleClose = useCallback(() => {
    closeMenus();
    const shell = getDesktopShellApi();
    if (shell?.closeWindow) {
      void saveWaitingWorkspaceChange(true).then(() => shell.closeWindow?.()).catch(() => undefined);
    } else if (typeof window !== 'undefined') {
      window.close();
    }
  }, [closeMenus]);

  const handleToggleFullscreen = useCallback(() => {
    closeMenus();
    const shell = getDesktopShellApi();
    if (shell?.toggleWindowFullscreen) {
      void shell
        .toggleWindowFullscreen()
        .then((nextFullscreen) => {
          setIsFullscreen(nextFullscreen);
        })
        .catch(() => undefined);
      return;
    }
    if (typeof document !== 'undefined') {
      if (document.fullscreenElement) {
        void document.exitFullscreen().then(() => setIsFullscreen(false)).catch(() => undefined);
      } else {
        void document.documentElement.requestFullscreen?.().then(() => setIsFullscreen(true)).catch(() => undefined);
      }
    }
  }, [closeMenus]);

  const handleDragMouseDown = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      if (event.button !== 0) {
        return;
      }
      if (openMenuId !== null) {
        closeMenus();
        return;
      }
      if (event.detail === 2) {
        event.preventDefault();
        handleToggleMaximize();
        return;
      }
      event.preventDefault();
      void getDesktopShellApi()?.startWindowDragging?.().catch(() => undefined);
    },
    [openMenuId, closeMenus, handleToggleMaximize],
  );

  const executeMenuItem = useCallback(
    (item: Exclude<AppMenuItem, { kind: 'separator' | 'submenu' }>) => {
      closeMenus();
      if (item.kind === 'plugin') {
        item.onTrigger();
        return;
      }
      if (item.kind === 'window-action') {
        if (item.action === 'close-window') {
          handleClose();
        } else if (item.action === 'toggle-fullscreen') {
          handleToggleFullscreen();
        }
        return;
      }
      const chartState = useChartStore.getState();
      dispatchMenuCommand(item.command, item.payload, {
        ...chartState,
        getActiveSelectedDrawingId: () =>
          getActiveChartTab(chartState.chartTabs, chartState.activeChartTabId)?.selectedDrawingId ?? null,
      });
    },
    [closeMenus, handleClose, handleToggleFullscreen],
  );

  const titleText = formatTitleBarContext();

  const renderMenuItems = (items: AppMenuItem[], isSubmenu = false) =>
    items.map((item) => {
      if (item.kind === 'separator') {
        return <div key={item.id} className="app-menu-separator" role="separator" />;
      }

      if (item.kind === 'submenu') {
        const submenuOpen = openSubmenuId === item.id;
        return (
          <div
            key={item.id}
            className="app-menu-submenu-wrap"
            onMouseEnter={() => setOpenSubmenuId(item.id)}
          >
            <button
              type="button"
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded={submenuOpen}
              className="app-menu-item"
              data-active={submenuOpen ? 'true' : undefined}
              onClick={(event) => {
                event.stopPropagation();
                setOpenSubmenuId((current) => (current === item.id ? null : item.id));
              }}
            >
              <span className="app-menu-check" aria-hidden="true" />
              <span className="app-menu-label">{item.label}</span>
              <span className="app-menu-chevron" aria-hidden="true">
                ▸
              </span>
            </button>
            {submenuOpen ? (
              <div className="app-menu-submenu" role="menu" aria-label={item.label}>
                {renderMenuItems(item.items, true)}
              </div>
            ) : null}
          </div>
        );
      }

      const isCheckable = item.kind !== 'plugin' && typeof item.checked === 'boolean';
      const isChecked = isCheckable && item.checked === true;

      return (
        <button
          key={item.id}
          type="button"
          role={isCheckable ? 'menuitemcheckbox' : 'menuitem'}
          aria-checked={isCheckable ? isChecked : undefined}
          className="app-menu-item"
          onMouseEnter={() => {
            if (!isSubmenu) {
              setOpenSubmenuId(null);
            }
          }}
          onClick={() => executeMenuItem(item)}
        >
          <span className="app-menu-check" aria-hidden="true">
            {isChecked ? '✓' : ''}
          </span>
          <span className="app-menu-label">{item.label}</span>
          {menuItemShortcut(item) ? <kbd className="app-menu-shortcut">{menuItemShortcut(item)}</kbd> : null}
        </button>
      );
    });

  return (
    <header ref={headerRef} className="app-titlebar" data-testid="app-titlebar">
      <div className="app-titlebar-left">
        <div
          className="app-titlebar-brand"
          onMouseDown={handleDragMouseDown}
          aria-hidden="true"
          title="TickAnvil"
        >
          <BrandMark size={18} />
        </div>

        <nav
          className="app-menubar"
          role="menubar"
          aria-label="Application menu"
          onKeyDown={(event) => {
            // While a menu is open the window handler owns Left/Right (switches menus).
            if (openMenuId === null) {
              moveRovingFocus(event, '.app-menubar-trigger', 'horizontal');
            }
          }}
        >
          {menus.map((menu) => {
            const isOpen = openMenuId === menu.id;
            return (
              <div key={menu.id} className="app-menubar-item">
                <button
                  type="button"
                  role="menuitem"
                  aria-haspopup="menu"
                  aria-expanded={isOpen}
                  className="app-menubar-trigger"
                  onClick={() => {
                    setOpenMenuId((current) => (current === menu.id ? null : menu.id));
                    setOpenSubmenuId(null);
                  }}
                  onMouseEnter={() => {
                    if (openMenuId !== null && openMenuId !== menu.id) {
                      setOpenMenuId(menu.id);
                      setOpenSubmenuId(null);
                    }
                  }}
                >
                  {menu.label}
                </button>
                {isOpen ? (
                  <div
                    className="app-menu-dropdown"
                    role="menu"
                    aria-label={menu.label}
                    onKeyDown={(event) => {
                      moveRovingFocus(
                        event,
                        ':scope > .app-menu-item, :scope > .app-menu-submenu-wrap > .app-menu-item',
                        'vertical',
                      );
                    }}
                  >
                    {renderMenuItems(menu.items)}
                  </div>
                ) : null}
              </div>
            );
          })}
        </nav>
      </div>

      <div
        className="app-titlebar-drag"
        data-testid="app-titlebar-drag"
        onMouseDown={handleDragMouseDown}
      />
      <span className="app-titlebar-title">{titleText}</span>

      <TitleBarThemeSwitcher />

      <div className="app-titlebar-controls" role="group" aria-label="Window controls">
        <button
          type="button"
          className="app-titlebar-control-btn"
          data-testid="window-control-minimize"
          onClick={handleMinimize}
          title="Minimize"
          aria-label="Minimize window"
        >
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
            <line x1="0.5" y1="5" x2="9.5" y2="5" stroke="currentColor" strokeWidth="1" />
          </svg>
        </button>

        <button
          type="button"
          className="app-titlebar-control-btn"
          data-testid="window-control-maximize"
          onClick={handleToggleMaximize}
          title={isMaximized ? 'Restore' : 'Maximize'}
          aria-label={isMaximized ? 'Restore window' : 'Maximize window'}
        >
          {isMaximized ? (
            <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
              <path
                d="M2.5 2.5V1H9V7.5H7.5"
                stroke="currentColor"
                strokeWidth="1"
              />
              <rect
                x="1"
                y="2.5"
                width="6.5"
                height="6.5"
                stroke="currentColor"
                strokeWidth="1"
              />
            </svg>
          ) : (
            <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
              <rect
                x="1"
                y="1"
                width="8"
                height="8"
                stroke="currentColor"
                strokeWidth="1"
              />
            </svg>
          )}
        </button>

        <button
          type="button"
          className="app-titlebar-control-btn app-titlebar-control-close"
          data-testid="window-control-close"
          onClick={handleClose}
          title="Close"
          aria-label="Close window"
        >
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
            <line x1="1" y1="1" x2="9" y2="9" stroke="currentColor" strokeWidth="1.1" />
            <line x1="9" y1="1" x2="1" y2="9" stroke="currentColor" strokeWidth="1.1" />
          </svg>
        </button>
      </div>
    </header>
  );
}
