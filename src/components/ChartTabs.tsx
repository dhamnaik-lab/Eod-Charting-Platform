import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useChartStore } from '@/store/chartStore';
import { clampChartTabContextMenuPosition } from '@/features/charts/chartTabContextMenuLayout';
import { TIME_FRAME_TAB, buildArrangementCharts } from '@/features/charts/chartArrangement';
import type { ChartTimeframe } from '@/engine/types';
import {
  chartTabTimeframeLabel,
  chartTimeframeAvailability,
  chartTimeframeTooltip,
  normalizeChartTimeframe,
} from '@/features/charts/chartTimeFrameMenu';
import { readFinestStoredTimeFrame } from '@/features/charts/timeframeGate';
import { getDesktopApi } from '@/platform';
import { moveRovingFocus, nextRovingIndex } from '@/features/app/rovingFocus';
import { reopenClosedTab } from '@/features/app/useReopenClosedTabShortcut';
import { useClosedChartTabsStore } from '@/features/charts/closedChartTabs';
import { chartGroupHasRoom } from '@/features/workspace/chartGroupActions';
import {
  TAB_FULL_MESSAGE,
  chartGroupAutoName,
  findChartGroup,
  repairChartGroups,
  type ChartGroupState,
} from '@/features/workspace/chartGroups';
import { getUiStoreState } from '@/store/uiStore';

export function formatChartTabTooltip(tab: {
  title: string;
  instrument?: { symbol: string; exchange: string } | null;
  timeframe?: ChartTimeframe | string;
}): string {
  const symbolLabel = tab.instrument
    ? `${tab.instrument.exchange}:${tab.instrument.symbol}`
    : tab.title;
  if (!tab.timeframe) {
    return symbolLabel;
  }
  const normalized = normalizeChartTimeframe(tab.timeframe);
  const timeframeLabel = normalized ? chartTimeframeTooltip(normalized) : tab.timeframe;
  return `${symbolLabel} (${timeframeLabel})`;
}

const EXCHANGE_PREFIX = /^(NSE|BSE)(?:\s+INDEX)?:/i;

/** Compact tab label: drops the exchange prefix, re-adding it only when the short name is ambiguous among open tabs. */
export function formatCompactTabLabel(title: string, allTitles: readonly string[]): string {
  const match = EXCHANGE_PREFIX.exec(title);
  if (!match) return title;
  const short = title.slice(match[0].length);
  const duplicated = allTitles.some((other) => other !== title && other.replace(EXCHANGE_PREFIX, '') === short);
  return duplicated ? `${short} \u00b7 ${match[1].toUpperCase()}` : short;
}

export interface ChartTabScrollState {
  hasOverflow: boolean;
  canScrollLeft: boolean;
  canScrollRight: boolean;
}

export const EMPTY_CHART_TAB_SCROLL_STATE: ChartTabScrollState = {
  hasOverflow: false,
  canScrollLeft: false,
  canScrollRight: false,
};

export function computeChartTabScrollState(metrics: {
  scrollLeft: number;
  scrollWidth: number;
  clientWidth: number;
}): ChartTabScrollState {
  const { scrollLeft, scrollWidth, clientWidth } = metrics;
  if (!Number.isFinite(scrollWidth) || !Number.isFinite(clientWidth) || clientWidth <= 0) {
    return EMPTY_CHART_TAB_SCROLL_STATE;
  }
  const maxScrollLeft = scrollWidth - clientWidth;
  if (maxScrollLeft <= 1) {
    return EMPTY_CHART_TAB_SCROLL_STATE;
  }
  const normalizedLeft = Number.isFinite(scrollLeft) ? Math.max(0, scrollLeft) : 0;
  return {
    hasOverflow: true,
    canScrollLeft: normalizedLeft > 1,
    canScrollRight: normalizedLeft < maxScrollLeft - 1,
  };
}

export function computeChartTabScrollStep(clientWidth: number): number {
  if (!Number.isFinite(clientWidth) || clientWidth <= 0) {
    return 160;
  }
  return Math.max(140, Math.round(clientWidth * 0.5));
}

/** UX-13: the place of a dragged tab: after each other tab whose middle the pointer has passed. */
export function chartTabDropIndex(otherTabs: ReadonlyArray<{ left: number; width: number }>, pointerX: number): number {
  return otherTabs.filter((tab) => tab.left + tab.width / 2 < pointerX).length;
}

/** The pointer moves this far before a press on a tab is a drag. */
const TAB_DRAG_START_PX = 6;

export interface ChartTabContextMenuAvailability {
  canCloseTab: boolean;
  canCloseOtherTabs: boolean;
  canCloseTabsToRight: boolean;
  canResetTab: boolean;
}

export function getChartTabContextMenuAvailability(
  chartTabs: ReadonlyArray<{ id: string }>,
  tabId: string,
): ChartTabContextMenuAvailability {
  const index = chartTabs.findIndex((tab) => tab.id === tabId);
  const exists = index >= 0;
  return {
    canCloseTab: exists && chartTabs.length > 1,
    canCloseOtherTabs: exists && chartTabs.length > 1,
    canCloseTabsToRight: exists && index < chartTabs.length - 1,
    canResetTab: exists,
  };
}

/** UX-23: + copies the chart shown. A chart without a symbol has nothing to copy, so + opens a blank tab. */
export function newChartTabAction(
  tab: { instrument?: object | null; requestedInstrument?: object | null } | null | undefined,
): 'copy' | 'blank' {
  return tab && (tab.instrument ?? tab.requestedInstrument) ? 'copy' : 'blank';
}

/** UX-26: what a tab shows in the row. One chart shows as it always did; several show a name and no time frame. */
export interface ChartTabRowEntry {
  label: string;
  /** The time frame of a tab of one chart, or null. */
  timeframeLabel: string | null;
  tooltip: string;
}

type RowChart = { title: string; instrument?: { symbol: string; exchange: string } | null; timeframe?: ChartTimeframe | string };

/**
 * UX-26: the name of a tab. One chart: as before. Several: "NIFTY · 4 charts", with the symbol of
 * the first chart. A name the person gave wins over both.
 */
export function describeChartTabRowEntry(
  group: Pick<ChartGroupState, 'title' | 'chartIds'>,
  charts: readonly RowChart[],
  allSingleTitles: readonly string[],
): ChartTabRowEntry {
  const first = charts[0];
  if (!first) return { label: group.title ?? 'Chart', timeframeLabel: null, tooltip: group.title ?? 'Chart' };
  if (charts.length === 1) {
    const timeframeLabel = chartTabTimeframeLabel(first as Parameters<typeof chartTabTimeframeLabel>[0]) || null;
    const tooltip = formatChartTabTooltip(first);
    return {
      label: group.title ?? formatCompactTabLabel(first.title, allSingleTitles),
      timeframeLabel,
      tooltip: group.title ? `${group.title}: ${tooltip}` : tooltip,
    };
  }
  const label = group.title ?? chartGroupAutoName(group, first) ?? first.title;
  return { label, timeframeLabel: null, tooltip: `${label}: ${charts.map(formatChartTabTooltip).join(', ')}` };
}

interface TabContextMenuState {
  /** The id of the tab, which is a group of charts. */
  groupId: string;
  x: number;
  y: number;
}

export function ChartTabs() {
  const chartTabs = useChartStore((state) => state.chartTabs);
  // UX-26: the row shows one entry for each tab. A tab is a group of one or more charts.
  const storedChartGroups = useChartStore((state) => state.chartGroups);
  const activeChartTabId = useChartStore((state) => state.activeChartTabId);
  // The store always has the tabs. Without them, each chart shows as a tab of its own.
  const chartGroups = useMemo(
    () => storedChartGroups ?? repairChartGroups({ chartTabs, chartGroups: null, activeChartTabId }).chartGroups,
    [storedChartGroups, chartTabs, activeChartTabId],
  );
  const activateChartTab = useChartStore((state) => state.activateChartTab);
  const closeChartTab = useChartStore((state) => state.closeChartTab);
  const closeOtherChartTabs = useChartStore((state) => state.closeOtherChartTabs);
  const closeChartTabsToRight = useChartStore((state) => state.closeChartTabsToRight);
  const resetChartTab = useChartStore((state) => state.resetChartTab);
  const createChartTab = useChartStore((state) => state.createChartTab);
  const duplicateChartTab = useChartStore((state) => state.duplicateChartTab);
  const duplicateChartGroup = useChartStore((state) => state.duplicateChartGroup);
  const openChartGroup = useChartStore((state) => state.openChartGroup);
  const addChartToGroup = useChartStore((state) => state.addChartToGroup);
  const renameChartGroup = useChartStore((state) => state.renameChartGroup);
  const moveChartTab = useChartStore((state) => state.moveChartTab);
  const [draggedTabId, setDraggedTabId] = useState<string | null>(null);
  const stopTabDrag = useRef<(() => void) | null>(null);
  useEffect(() => () => stopTabDrag.current?.(), []);
  const canCloseChartTab = chartGroups.length > 1;
  const activeGroupId = findChartGroup(chartGroups, activeChartTabId)?.id ?? chartGroups[0]?.id ?? null;
  const chartById = new Map(chartTabs.map((tab) => [tab.id, tab]));
  const chartsOfGroup = (group: ChartGroupState) => group.chartIds.flatMap((id) => chartById.get(id) ?? []);
  const singleTitles = chartGroups.flatMap((group) => (group.chartIds.length === 1 ? chartsOfGroup(group).map((tab) => tab.title) : []));
  const rowEntries = new Map(chartGroups.map((group) => [group.id, describeChartTabRowEntry(group, chartsOfGroup(group), singleTitles)]));
  // The name of a tab while it is typed, after a double click or "Rename tab".
  const [renaming, setRenaming] = useState<{ groupId: string; value: string } | null>(null);
  const commitRename = () => {
    if (renaming) renameChartGroup(renaming.groupId, renaming.value);
    setRenaming(null);
  };
  const startRename = (group: ChartGroupState) => setRenaming({ groupId: group.id, value: group.title ?? '' });
  const [contextMenu, setContextMenu] = useState<TabContextMenuState | null>(null);
  const canReopenClosedTab = useClosedChartTabsStore((state) => state.entries.length > 0);
  const activeTab = chartTabs.find((tab) => tab.id === activeChartTabId);
  const canCopyActiveTab = newChartTabAction(activeTab) === 'copy';
  const [newTabMenu, setNewTabMenu] = useState<{ x: number; y: number } | null>(null);
  const newTabMenuButtonRef = useRef<HTMLButtonElement | null>(null);
  const newTabMenuRef = useRef<HTMLDivElement | null>(null);
  const tabListRef = useRef<HTMLDivElement | null>(null);
  const [scrollState, setScrollState] = useState<ChartTabScrollState>(EMPTY_CHART_TAB_SCROLL_STATE);
  const tabsScrollSignature = chartGroups
    .map((group) => `${group.id}:${rowEntries.get(group.id)?.label}:${rowEntries.get(group.id)?.timeframeLabel}`)
    .join('|');

  const updateScrollState = useCallback(() => {
    const element = tabListRef.current;
    if (!element) {
      setScrollState((current) => (current.hasOverflow ? EMPTY_CHART_TAB_SCROLL_STATE : current));
      return;
    }
    const next = computeChartTabScrollState({
      scrollLeft: element.scrollLeft,
      scrollWidth: element.scrollWidth,
      clientWidth: element.clientWidth,
    });
    setScrollState((current) =>
      current.hasOverflow === next.hasOverflow
        && current.canScrollLeft === next.canScrollLeft
        && current.canScrollRight === next.canScrollRight
        ? current
        : next,
    );
  }, []);

  useEffect(() => {
    const element = tabListRef.current;
    updateScrollState();
    if (!element) {
      return;
    }
    element.addEventListener('scroll', updateScrollState, { passive: true });
    window.addEventListener('resize', updateScrollState);
    const resizeObserver = typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(() => updateScrollState())
      : null;
    resizeObserver?.observe(element);
    return () => {
      element.removeEventListener('scroll', updateScrollState);
      window.removeEventListener('resize', updateScrollState);
      resizeObserver?.disconnect();
    };
  }, [tabsScrollSignature, updateScrollState]);

  useEffect(() => {
    const element = tabListRef.current;
    if (!element) {
      return;
    }
    const activeTabButton = element.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    activeTabButton?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
    updateScrollState();
    const frame = typeof requestAnimationFrame === 'function'
      ? requestAnimationFrame(() => updateScrollState())
      : null;
    return () => {
      if (frame !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(frame);
      }
    };
  }, [activeGroupId, tabsScrollSignature, updateScrollState]);

  const scrollTabsBy = (direction: -1 | 1) => {
    const element = tabListRef.current;
    if (!element) {
      return;
    }
    const step = computeChartTabScrollStep(element.clientWidth) * direction;
    if (typeof element.scrollBy === 'function') {
      element.scrollBy({ left: step, behavior: 'smooth' });
    } else {
      element.scrollLeft += step;
    }
    updateScrollState();
  };

  useEffect(() => {
    if (!contextMenu) {
      return;
    }

    const closeMenu = () => setContextMenu(null);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setContextMenu(null);
        tabListRef.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus();
      }
    };
    window.addEventListener('mousedown', closeMenu);
    window.addEventListener('blur', closeMenu);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', closeMenu);
      window.removeEventListener('blur', closeMenu);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [contextMenu]);

  useEffect(() => {
    if (!newTabMenu) {
      return;
    }

    // Opened from the keyboard or the mouse, the first choice takes the keys.
    newTabMenuRef.current?.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus();
    const closeMenu = () => setNewTabMenu(null);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setNewTabMenu(null);
        newTabMenuButtonRef.current?.focus();
      } else if (event.key === 'Tab') {
        setNewTabMenu(null);
      }
    };
    window.addEventListener('mousedown', closeMenu);
    window.addEventListener('blur', closeMenu);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', closeMenu);
      window.removeEventListener('blur', closeMenu);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [newTabMenu]);

  const addSameOrBlankTab = () => {
    if (activeTab && canCopyActiveTab) duplicateChartTab(activeTab.id);
    else createChartTab();
  };

  const toggleNewTabMenu = () => {
    if (newTabMenu) {
      setNewTabMenu(null);
      return;
    }
    const rect = newTabMenuButtonRef.current?.getBoundingClientRect();
    setContextMenu(null);
    setNewTabMenu(clampChartTabContextMenuPosition(rect?.left ?? 0, rect?.bottom ?? 0, window.innerWidth, window.innerHeight));
  };

  // UX-27: the selected symbol on four time frames, in one new tab.
  const openTimeFrameTab = async () => {
    // UX-26: a symbol without minute data would only give four daily charts, so no tab is opened.
    const instrument = activeTab?.instrument;
    if (!instrument) return;
    const finest = await readFinestStoredTimeFrame(getDesktopApi(), instrument);
    const { reason } = chartTimeframeAvailability(TIME_FRAME_TAB.timeframes[0]!, finest, instrument.symbol);
    if (reason) {
      useChartStore.getState().addToast(`${reason}.`, 'info', 'Time frame');
      return;
    }
    const charts = buildArrangementCharts(activeTab, TIME_FRAME_TAB.timeframes);
    if (charts) openChartGroup({ charts, grid: TIME_FRAME_TAB.grid, links: TIME_FRAME_TAB.links });
  };

  const newTabMenuItems: Array<{ label: string; title?: string; disabled?: boolean; separatorBefore?: boolean; run: () => void }> = [
    { label: 'Same Chart', disabled: !canCopyActiveTab, run: addSameOrBlankTab },
    { label: 'Blank Chart', run: () => createChartTab() },
    {
      label: TIME_FRAME_TAB.label,
      title: activeTab?.instrument ? TIME_FRAME_TAB.description : 'Open a symbol first',
      disabled: !activeTab?.instrument,
      run: () => void openTimeFrameTab(),
    },
    { label: 'Reopen Closed Tab', disabled: !canReopenClosedTab, run: reopenClosedTab },
    { label: 'Scanner', separatorBefore: true, run: () => getUiStoreState().openScannerWindow() },
    { label: 'Backtester', run: () => getUiStoreState().openBacktesterWindow() },
  ];

  // Pointer events, because the window of the desktop app can take HTML drags for itself.
  const startTabDrag = (groupId: string, chartId: string, startX: number) => {
    stopTabDrag.current?.();
    let dragging = false;
    const onMove = (event: PointerEvent) => {
      if (!dragging && Math.abs(event.clientX - startX) < TAB_DRAG_START_PX) return;
      if (!dragging) {
        dragging = true;
        setDraggedTabId(groupId);
      }
      const others = [...(tabListRef.current?.querySelectorAll<HTMLElement>('[data-chart-group-id]') ?? [])]
        .filter((element) => element.dataset.chartGroupId !== groupId)
        .map((element) => element.getBoundingClientRect());
      // The whole tab moves, with every chart in it. Does nothing while the tab is at that place already.
      moveChartTab(chartId, chartTabDropIndex(others, event.clientX));
    };
    const stop = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', stop);
      window.removeEventListener('pointercancel', stop);
      window.removeEventListener('blur', stop);
      stopTabDrag.current = null;
      setDraggedTabId(null);
    };
    stopTabDrag.current = stop;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', stop);
    window.addEventListener('blur', stop);
  };

  const contextMenuIndex = contextMenu ? chartGroups.findIndex((group) => group.id === contextMenu.groupId) : -1;
  const contextMenuGroup = contextMenuIndex >= 0 ? chartGroups[contextMenuIndex]! : null;
  // The actions of the store take the id of a chart; any chart of the tab stands for the tab.
  const contextMenuChartId = contextMenuGroup?.activeChartId ?? '';
  const menuAvailability = contextMenu && contextMenuGroup
    ? getChartTabContextMenuAvailability(chartGroups, contextMenu.groupId)
    : null;

  return (
    <>
      <div style={tabStripStyle}>
        {scrollState.hasOverflow ? (
          <button
            type="button"
            className="eod-tab-strip-btn"
            style={scrollTabButtonStyle(!scrollState.canScrollLeft)}
            disabled={!scrollState.canScrollLeft}
            title="Scroll chart tabs left"
            aria-label="Scroll chart tabs left"
            onClick={() => scrollTabsBy(-1)}
          >
            ‹
          </button>
        ) : null}
        <div
          ref={tabListRef}
          style={tabListStyle}
          className="tab-strip-scroll"
          role="tablist"
          aria-label="Charts"
          onWheel={(event) => {
            const element = event.currentTarget;
            if (element.scrollWidth <= element.clientWidth) return;
            const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
            if (delta !== 0) {
              element.scrollLeft += delta;
            }
          }}
        >
          {chartGroups.map((group, groupIndex) => {
            const entry = rowEntries.get(group.id)!;
            const isActive = group.id === activeGroupId;
            const isRenaming = renaming?.groupId === group.id;
            return (
            <div
              key={group.id}
              className="eod-chart-tab"
              data-chart-group-id={group.id}
              data-chart-tab-id={group.activeChartId}
              data-chart-count={group.chartIds.length}
              data-active={isActive ? 'true' : undefined}
              style={tabContainerStyle(isActive, group.id === draggedTabId)}
              title={entry.tooltip}
              onPointerDown={(event) => {
                if (event.button !== 0 || chartGroups.length < 2 || isRenaming) return;
                if ((event.target as HTMLElement).closest('.eod-chart-tab-close')) return;
                startTabDrag(group.id, group.activeChartId, event.clientX);
              }}
              onMouseDown={(event) => {
                // Without this the middle button starts scrolling.
                if (event.button === 1) event.preventDefault();
              }}
              onAuxClick={(event) => {
                if (event.button !== 1 || !canCloseChartTab) return;
                event.preventDefault();
                closeChartTab(group.activeChartId);
              }}
              onDoubleClick={(event) => {
                if ((event.target as HTMLElement).closest('.eod-chart-tab-close')) return;
                startRename(group);
              }}
              onContextMenu={(event) => {
                event.preventDefault();
                activateChartTab(group.activeChartId);
                setContextMenu({
                  groupId: group.id,
                  ...clampChartTabContextMenuPosition(event.clientX, event.clientY, window.innerWidth, window.innerHeight),
                });
              }}
            >
              {isRenaming ? (
                <input
                  autoFocus
                  aria-label="Tab name"
                  placeholder={chartGroupAutoName(group, chartsOfGroup(group)[0]) ?? 'Tab name'}
                  value={renaming.value}
                  style={renameInputStyle}
                  onChange={(event) => setRenaming({ groupId: group.id, value: event.target.value })}
                  onFocus={(event) => event.currentTarget.select()}
                  onBlur={commitRename}
                  onPointerDown={(event) => event.stopPropagation()}
                  onKeyDown={(event) => {
                    event.stopPropagation();
                    if (event.key === 'Enter') commitRename();
                    else if (event.key === 'Escape') setRenaming(null);
                  }}
                />
              ) : (
              <button
              type="button"
              role="tab"
              aria-selected={isActive}
              tabIndex={isActive ? 0 : -1}
              aria-label={entry.tooltip}
              style={{ border: 0, background: 'transparent', padding: 0, minWidth: 0, flex: 1, cursor: 'pointer', display: 'flex', alignItems: 'baseline', gap: 6 }}
              onClick={() => activateChartTab(group.activeChartId)}
              onKeyDown={(event) => {
                if (event.key === 'F2') {
                  event.preventDefault();
                  startRename(group);
                  return;
                }
                const nextIndex = nextRovingIndex(groupIndex, event.key, chartGroups.length, 'horizontal');
                if (nextIndex !== null) {
                  event.preventDefault();
                  event.stopPropagation();
                  activateChartTab(chartGroups[nextIndex]!.activeChartId);
                  const nextButton = event.currentTarget.closest('[role="tablist"]')?.querySelectorAll<HTMLElement>('[role="tab"]')[nextIndex];
                  nextButton?.focus();
                  nextButton?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
                }
              }}
            >
                <span style={tabLabelStyle(isActive)}>{entry.label}</span>
                {entry.timeframeLabel ? (
                  <span data-tab-timeframe style={tabTimeframeStyle}>{entry.timeframeLabel}</span>
                ) : null}
              </button>
              )}
              {canCloseChartTab ? (
                <button
                  type="button"
                  className="eod-chart-tab-close"
                  style={closeTabButtonStyle}
                  onClick={(event) => {
                    event.stopPropagation();
                    closeChartTab(group.activeChartId);
                  }}
                  title={group.chartIds.length > 1 ? `Close tab (${group.chartIds.length} charts)` : 'Close tab'}
                  aria-label={`Close chart tab ${group.chartIds.length === 1 && !group.title ? chartsOfGroup(group)[0]?.title ?? entry.label : entry.label}`}
                >
                  <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" focusable="false">
                    <path d="M2 2l6 6M8 2l-6 6" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
                  </svg>
                </button>
              ) : null}
            </div>
            );
          })}
        </div>
        {scrollState.hasOverflow ? (
          <button
            type="button"
            className="eod-tab-strip-btn"
            style={scrollTabButtonStyle(!scrollState.canScrollRight)}
            disabled={!scrollState.canScrollRight}
            title="Scroll chart tabs right"
            aria-label="Scroll chart tabs right"
            onClick={() => scrollTabsBy(1)}
          >
            ›
          </button>
        ) : null}
        <button
          type="button"
          className="eod-tab-strip-btn"
          style={newTabButtonStyle}
          onClick={addSameOrBlankTab}
          title={canCopyActiveTab ? 'New tab with the same chart' : 'New blank chart tab'}
          aria-label="New chart tab"
        >
          +
        </button>
        <button
          ref={newTabMenuButtonRef}
          type="button"
          className="eod-tab-strip-btn"
          style={newTabMenuButtonStyle}
          onMouseDown={(event) => event.stopPropagation()}
          onClick={toggleNewTabMenu}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown' && !newTabMenu) {
              event.preventDefault();
              toggleNewTabMenu();
            }
          }}
          title="More ways to open a tab"
          aria-label="More ways to open a tab"
          aria-haspopup="menu"
          aria-expanded={newTabMenu !== null}
        >
          <svg width="8" height="8" viewBox="0 0 8 8" aria-hidden="true" focusable="false">
            <path d="M1 2.5l3 3 3-3" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      </div>
      {newTabMenu ? (
        <div
          ref={newTabMenuRef}
          style={contextMenuStyle(newTabMenu.x, newTabMenu.y)}
          role="menu"
          aria-label="New tab"
          onMouseDown={(event) => event.stopPropagation()}
          onKeyDown={(event) => moveRovingFocus(event, '[role="menuitem"]', 'vertical')}
        >
          {newTabMenuItems.map((item) => (
            <div key={item.label}>
              {item.separatorBefore ? <div role="separator" style={contextMenuDividerStyle} /> : null}
              <button
                type="button"
                style={contextMenuItemStyle(item.disabled)}
                role="menuitem"
                disabled={item.disabled}
                title={item.title}
                onClick={() => {
                  setNewTabMenu(null);
                  item.run();
                }}
              >
                {item.label}
              </button>
            </div>
          ))}
        </div>
      ) : null}
      {contextMenu && menuAvailability && contextMenuGroup ? (
        <div style={contextMenuStyle(contextMenu.x, contextMenu.y)} role="menu" onMouseDown={(event) => event.stopPropagation()}>
          <button
            type="button"
            style={contextMenuItemStyle(false)}
            role="menuitem"
            title="Copies the whole tab, with every chart in it"
            onClick={() => {
              duplicateChartGroup(contextMenu.groupId);
              setContextMenu(null);
            }}
          >
            Duplicate tab
          </button>
          <button
            type="button"
            style={contextMenuItemStyle(false)}
            role="menuitem"
            title="F2 or a double click. An empty name brings the automatic one back."
            onClick={() => {
              startRename(contextMenuGroup);
              setContextMenu(null);
            }}
          >
            Rename tab
          </button>
          <button
            type="button"
            style={contextMenuItemStyle(!chartGroupHasRoom(contextMenuGroup))}
            role="menuitem"
            disabled={!chartGroupHasRoom(contextMenuGroup)}
            title={chartGroupHasRoom(contextMenuGroup) ? 'Copies the selected chart into this tab' : TAB_FULL_MESSAGE}
            onClick={() => {
              addChartToGroup(contextMenu.groupId);
              setContextMenu(null);
            }}
          >
            Add chart
          </button>
          <button
            type="button"
            style={contextMenuItemStyle(!menuAvailability.canResetTab)}
            role="menuitem"
            disabled={!menuAvailability.canResetTab}
            onClick={() => {
              resetChartTab(contextMenuChartId);
              setContextMenu(null);
            }}
          >
            Reset tab to blank
          </button>
          <button
            type="button"
            style={contextMenuItemStyle(!canReopenClosedTab)}
            role="menuitem"
            disabled={!canReopenClosedTab}
            title="Ctrl+Shift+T"
            onClick={() => {
              reopenClosedTab();
              setContextMenu(null);
            }}
          >
            Reopen closed tab
          </button>
          <div role="separator" style={contextMenuDividerStyle} />
          {([[-1, 'Move tab left'], [1, 'Move tab right']] as const).map(([step, label]) => {
            const disabled = contextMenuIndex + step < 0 || contextMenuIndex + step >= chartGroups.length;
            return (
              <button
                key={label}
                type="button"
                style={contextMenuItemStyle(disabled)}
                role="menuitem"
                disabled={disabled}
                onClick={() => {
                  moveChartTab(contextMenuChartId, contextMenuIndex + step);
                  setContextMenu(null);
                }}
              >
                {label}
              </button>
            );
          })}
          <div role="separator" style={contextMenuDividerStyle} />
          <button
            type="button"
            style={contextMenuItemStyle(!menuAvailability.canCloseTab)}
            role="menuitem"
            disabled={!menuAvailability.canCloseTab}
            onClick={() => {
              closeChartTab(contextMenuChartId);
              setContextMenu(null);
            }}
          >
            Close tab
          </button>
          <button
            type="button"
            style={contextMenuItemStyle(!menuAvailability.canCloseOtherTabs)}
            role="menuitem"
            disabled={!menuAvailability.canCloseOtherTabs}
            onClick={() => {
              closeOtherChartTabs(contextMenuChartId);
              setContextMenu(null);
            }}
          >
            Close other tabs
          </button>
          <button
            type="button"
            style={contextMenuItemStyle(!menuAvailability.canCloseTabsToRight)}
            role="menuitem"
            disabled={!menuAvailability.canCloseTabsToRight}
            onClick={() => {
              closeChartTabsToRight(contextMenuChartId);
              setContextMenu(null);
            }}
          >
            Close tabs to the right
          </button>
        </div>
      ) : null}
    </>
  );
}

const tabStripStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 0,
  padding: '0 6px',
  background: 'var(--tab-strip-bg)',
  borderBottom: '1px solid var(--border)',
};

const tabListStyle: React.CSSProperties = {
  display: 'flex',
  gap: 1,
  minWidth: 0,
  overflowX: 'auto',
  overscrollBehavior: 'contain',
  scrollbarWidth: 'none',
  msOverflowStyle: 'none',
};

function tabContainerStyle(active: boolean, dragged = false): React.CSSProperties {
  return {
    opacity: dragged ? 0.6 : 1,
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    minWidth: 90,
    maxWidth: 190,
    height: 'var(--row-h)',
    padding: '0 8px',
    background: active ? 'var(--bg2)' : 'transparent',
    border: 'none',
    boxShadow: active ? 'inset 0 2px 0 var(--accent)' : 'none',
    borderRadius: 0,
    cursor: 'pointer',
    transition: 'background-color 0.1s ease',
  };
}

function tabLabelStyle(active: boolean): React.CSSProperties {
  return {
    color: active ? 'var(--text)' : 'var(--text-dim)',
    fontSize: 'calc(var(--chrome-font) + 0.5px)',
    fontWeight: active ? 600 : 500,
    fontVariantNumeric: 'tabular-nums',
    textAlign: 'left',
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    flex: '0 1 auto',
    minWidth: 0,
    lineHeight: 1.2,
  };
}

const renameInputStyle: React.CSSProperties = {
  flex: 1,
  minWidth: 0,
  width: '100%',
  height: 20,
  padding: '0 4px',
  border: '1px solid var(--accent)',
  borderRadius: 3,
  background: 'var(--control-bg)',
  color: 'var(--text)',
  fontSize: 'var(--chrome-font)',
  outline: 'none',
};

/** The time frame keeps its place: a long symbol is cut first. */
const tabTimeframeStyle: React.CSSProperties = {
  flex: '0 0 auto',
  color: 'var(--text-dim)',
  fontSize: 'var(--chrome-font)',
  fontWeight: 600,
  lineHeight: 1.2,
  whiteSpace: 'nowrap',
};

const closeTabButtonStyle: React.CSSProperties = {
  width: 22,
  height: 22,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  border: 'none',
  background: 'transparent',
  color: 'var(--text-mute)',
  borderRadius: 4,
  cursor: 'pointer',
  fontSize: 'var(--chrome-font)',
  lineHeight: 1,
  padding: 0,
  flex: '0 0 auto',
};

const newTabButtonStyle: React.CSSProperties = {
  width: 26,
  height: 24,
  margin: '2px 0 2px 4px',
  border: 'none',
  background: 'transparent',
  color: 'var(--text-dim)',
  borderRadius: 4,
  cursor: 'pointer',
  flex: '0 0 auto',
  fontSize: 14,
  lineHeight: 1,
  padding: 0,
};

const newTabMenuButtonStyle: React.CSSProperties = {
  ...newTabButtonStyle,
  width: 16,
  margin: '2px 0',
};

function scrollTabButtonStyle(disabled: boolean): React.CSSProperties {
  return {
    width: 22,
    height: 'var(--row-h)',
    flex: '0 0 auto',
    border: 'none',
    borderRadius: 0,
    background: 'transparent',
    color: disabled ? 'var(--text-mute)' : 'var(--text-dim)',
    opacity: disabled ? 0.45 : 1,
    cursor: disabled ? 'default' : 'pointer',
    fontSize: 14,
    lineHeight: 1,
    padding: 0,
  };
}

const contextMenuStyle = (x: number, y: number): React.CSSProperties => ({
  position: 'fixed',
  left: x,
  top: y,
  zIndex: 100,
  minWidth: 156,
  padding: 4,
  border: '1px solid var(--border2)',
  borderRadius: 'var(--control-radius)',
  background: 'var(--bg2)',
  boxShadow: 'var(--shadow-lg)',
});

const contextMenuDividerStyle: React.CSSProperties = {
  height: 1,
  margin: '4px 6px',
  background: 'var(--border)',
};

function contextMenuItemStyle(disabled = false): React.CSSProperties {
  return {
    width: '100%',
    minHeight: 28,
    padding: '0 10px',
    border: 'none',
    borderRadius: 'var(--control-radius)',
    background: 'transparent',
    color: disabled ? 'var(--text-mute)' : 'var(--text)',
    opacity: disabled ? 0.5 : 1,
    cursor: disabled ? 'default' : 'pointer',
    fontSize: 'var(--chrome-font)',
    fontWeight: 600,
    textAlign: 'left',
    whiteSpace: 'nowrap',
  };
}
