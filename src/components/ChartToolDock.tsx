import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { DrawingTool } from '@/engine/types';
import { useChartStore } from '@/store/chartStore';
import { redoStepLabel, undoStepLabel } from '@/features/charts/chartHistoryService';
import { useUiStore } from '@/store/uiStore';
import { isScannerOverlayDrawingId } from '@/components/ChartCanvas';
import { moveRovingFocus } from '@/features/app/rovingFocus';
import { shouldDockEscapeCancelDrawingTool } from '@/components/DrawingToolStatusChip';
import { DrawingToolIcon, ToolActionIcon } from '@/components/DrawingToolIcon';
import {
  DRAWING_TOOL_GROUPS,
  createDefaultDrawingToolGroupSelections,
  findDrawingToolGroup,
  isPointerTool,
  sanitizeDrawingToolGroupSelections,
  type DrawingToolGroupId,
  type DrawingToolGroupSelections,
} from '@/components/DrawingToolGroups';

// ─── Tool metadata ────────────────────────────────────────────────────────────

export interface DrawingToolMeta {
  id: DrawingTool;
  title: string;
  hint: string;
}

export const PRIMARY_DRAWING_TOOLS: DrawingToolMeta[] = [
  { id: 'cursor', title: 'Cursor / Select', hint: 'Drag to pan. Scroll to zoom. Shift+scroll to pan.' },
  { id: 'crosshair', title: 'Crosshair', hint: 'Inspect bars with the crosshair without selecting a drawing tool.' },
  { id: 'hline', title: 'Horizontal Line', hint: 'Click once to place a price level. Esc cancels.' },
  { id: 'vline', title: 'Vertical Line', hint: 'Click once to mark a date/bar. Esc cancels.' },
  { id: 'trendline', title: 'Trend Line', hint: 'Click two points to draw a trend line. Esc cancels.' },
];

export const ADVANCED_DRAWING_TOOLS: DrawingToolMeta[] = [
  { id: 'extendedLine', title: 'Extended Line', hint: 'Click two points to draw a line extended in both directions.' },
  { id: 'horizontalRay', title: 'Horizontal Ray', hint: 'Click once to extend a horizontal level to the right.' },
  { id: 'crossLine', title: 'Cross Line', hint: 'Click once to place a persistent horizontal and vertical cross.' },
  { id: 'infoLine', title: 'Info Line', hint: 'Click two points to show price, percent, bar, and date-span information.' },
  { id: 'trendAngle', title: 'Trend Angle', hint: 'Click two points to show slope per bar and the angle on the screen, which changes when you zoom.' },
  { id: 'priceRange', title: 'Price Range', hint: 'Click two price anchors to highlight and measure a price band.' },
  { id: 'dateRange', title: 'Date Range', hint: 'Click two bars to highlight and measure their exact time span.' },
  { id: 'regressionTrend', title: 'Regression Trend', hint: 'Click two bars to calculate a close-price linear regression channel with ±2σ bands.' },
  { id: 'fibTimeZone', title: 'Fib Time Zone', hint: 'Click two bars to project Fibonacci time intervals.' },
  { id: 'fibCircles', title: 'Fib Circles', hint: 'Click a center and radius point to draw Fibonacci concentric circles.' },
  { id: 'fibSpiral', title: 'Fib Spiral', hint: 'Click the spiral center, then a radius/phase point.' },
  { id: 'fibArcs', title: 'Fib Speed Resistance Arcs', hint: 'Click pivot and extent points to draw Fibonacci speed/resistance arcs.' },
  { id: 'gannBox', title: 'Gann Box', hint: 'Click two corners to draw a Gann price/time grid.' },
  { id: 'circle', title: 'Circle', hint: 'Click a center and an edge point. It stays round when you zoom, so it then covers other prices and bars.' },
  { id: 'ellipse', title: 'Ellipse', hint: 'Click two opposite bounding corners to draw an ellipse.' },
  { id: 'forecast', title: 'Forecast', hint: 'Click start and target points to draw a manual price/time projection.' },
  { id: 'arrowMarker', title: 'Arrow Marker', hint: 'Click once to place an outlined arrow marker.' },
  { id: 'arrowUp', title: 'Arrow Up', hint: 'Click once to place an upward arrow marker.' },
  { id: 'arrowDown', title: 'Arrow Down', hint: 'Click once to place a downward arrow marker.' },
  { id: 'flatChannel', title: 'Flat Top / Bottom', hint: 'Click three points: trend start, trend end, then flat level.' },
  { id: 'disjointChannel', title: 'Disjoint Channel', hint: 'Click four points to define two independent channel lines.' },
  { id: 'triangle', title: 'Triangle', hint: 'Click three vertices to draw a triangle.' },
  { id: 'rotatedRect', title: 'Rotated Rectangle', hint: 'Click an edge start, edge end, then a third point to set height. The corners stay square when you zoom, so it then covers other prices and bars.' },
  { id: 'arc', title: 'Arc', hint: 'Click center, radius point, then endpoint to draw an arc. It stays round when you zoom.' },
  { id: 'andrewsPitchfork', title: "Andrews' Pitchfork", hint: 'Click pivot and two swing points.' },
  { id: 'modifiedSchiffPitchfork', title: 'Schiff Pitchfork', hint: 'Click pivot and two swing points. The median starts half way to the second point in price.' },
  { id: 'schiffPitchfork', title: 'Modified Schiff Pitchfork', hint: 'Click pivot and two swing points. The median starts half way to the second point in price and time.' },
  { id: 'insidePitchfork', title: 'Inside Pitchfork', hint: 'Click pivot and two swing points. The median goes from half way between the first two through the third.' },
  { id: 'trendFibExtension', title: 'Trend-Based Fib Extension', hint: 'Click A, B, then C to project Fibonacci extension levels.' },
  { id: 'fibChannel', title: 'Fibonacci Channel', hint: 'Click baseline start, baseline end, then channel width point.' },
  { id: 'fibTimeExtension', title: 'Trend-Based Fib Time', hint: 'Click trend start, trend end, then projection origin.' },
  { id: 'fibWedge', title: 'Fib Wedge', hint: 'Click apex and two boundary points.' },
  { id: 'pitchfan', title: 'Pitchfan', hint: 'Click pivot and two swing points.' },
  { id: 'longPosition', title: 'Long Position', hint: 'Click the entry, then a target above it and a stop below it, in either order. Properties adds the quantity.' },
  { id: 'shortPosition', title: 'Short Position', hint: 'Click the entry, then a target below it and a stop above it, in either order. Properties adds the quantity.' },
  { id: 'projection', title: 'Projection', hint: 'Click A, B, then C to repeat the A-B move from C: in price, and on a log scale in percent.' },
  { id: 'xabcdPattern', title: 'XABCD Pattern', hint: 'Click X, A, B, C, then D. The four leg ratios are shown.' },
  { id: 'abcdPattern', title: 'ABCD Pattern', hint: 'Click A, B, C, then D.' },
  { id: 'elliottImpulse', title: 'Elliott Impulse', hint: 'Click the start, then the ends of waves 1 to 5.' },
  { id: 'elliottCorrection', title: 'Elliott Correction', hint: 'Click the start, then the ends of waves A, B and C.' },
  { id: 'measure', title: 'Measure', hint: 'Click two points to measure price and time differences.' },
  { id: 'ray', title: 'Ray', hint: 'Click two points to extend a ray forward. Esc cancels.' },
  { id: 'arrow', title: 'Arrow', hint: 'Click two points to draw an arrow. Esc cancels.' },
  { id: 'rect', title: 'Rectangle', hint: 'Click two corners to draw a box. Esc cancels.' },
  { id: 'text', title: 'Text', hint: 'Click to place a text marker. Edit from Properties.' },
  { id: 'channel', title: 'Parallel Channel', hint: 'Click start, end, then offset point. Drag the middle of the other line to change the width. Esc cancels.' },
  { id: 'fib', title: 'Fibonacci Retracement', hint: 'Click two points to project fib levels.' },
  { id: 'fibExtension', title: 'Fib Projection (Legacy)', hint: 'Legacy two-point EOD Fib projection. New work should use Fibonacci Retracement or Trend-Based Fib Extension.' },
  { id: 'fibFan', title: 'Fibonacci Fan', hint: 'Click two points to project Fibonacci fan rays.' },
  { id: 'gann', title: 'Gann Fan', hint: 'Click two points for the 1x1 line. The other lines rise 2, 3, 4 and 8 times slower or faster on the screen. Esc cancels.' },
];

export const DRAWING_TOOL_META_BY_ID = new Map<DrawingTool, DrawingToolMeta>(
  [...PRIMARY_DRAWING_TOOLS, ...ADVANCED_DRAWING_TOOLS].map((tool) => [tool.id, tool]),
);

export function getDrawingToolMeta(toolId: DrawingTool): DrawingToolMeta {
  const tool = DRAWING_TOOL_META_BY_ID.get(toolId);
  if (!tool) {
    throw new Error(`Missing drawing-tool metadata for ${toolId}`);
  }
  return tool;
}

const DOCK_COLLAPSED_KEY = 'eod-chart.chartToolDock.collapsed.v1';
const DOCK_GROUP_LAST_USED_KEY = 'eod-chart.chartToolDock.groupLastUsed.v1';

/** The lists that open beside the dock: one for each group of tools, and the magnet's. */
type DockFlyoutId = DrawingToolGroupId | 'magnet';

const MAGNET_CHOICES = [
  { strength: 'weak', title: 'Weak magnet', reach: 'a nearby' },
  { strength: 'strong', title: 'Strong magnet', reach: 'the nearest' },
] as const;

interface FlyoutPosition {
  right: number;
  top?: number;
  bottom?: number;
  maxHeight: number;
}

function loadDrawingToolGroupSelections(): DrawingToolGroupSelections {
  if (typeof window === 'undefined') return createDefaultDrawingToolGroupSelections();
  const raw = window.localStorage.getItem(DOCK_GROUP_LAST_USED_KEY);
  if (!raw) return createDefaultDrawingToolGroupSelections();
  try {
    return sanitizeDrawingToolGroupSelections(JSON.parse(raw));
  } catch {
    return createDefaultDrawingToolGroupSelections();
  }
}

// ─── Component ────────────────────────────────────────────────────────────────

const DOCK_SCROLL_BUTTON_HEIGHT = 16;

export interface DockScrollState {
  hasOverflow: boolean;
  canScrollUp: boolean;
  canScrollDown: boolean;
}

const NO_DOCK_SCROLL: DockScrollState = { hasOverflow: false, canScrollUp: false, canScrollDown: false };

/** Which way the tools can scroll. The room of the shown buttons counts, or they would come and go at one height. */
export function computeDockScrollState(
  list: { scrollTop: number; scrollHeight: number; clientHeight: number },
  buttonsShown: boolean,
): DockScrollState {
  const room = list.clientHeight + (buttonsShown ? 2 * DOCK_SCROLL_BUTTON_HEIGHT : 0);
  if (list.clientHeight <= 0 || list.scrollHeight <= room + 1) return NO_DOCK_SCROLL;
  return {
    hasOverflow: true,
    canScrollUp: list.scrollTop > 1,
    canScrollDown: list.scrollTop < list.scrollHeight - list.clientHeight - 1,
  };
}

/** True when a button of the dock is no longer to be seen, so that its open list has nothing to stand beside. */
export function isScrolledOut(button: { top: number; bottom: number }, shown: { top: number; bottom: number }): boolean {
  return button.bottom <= shown.top + 2 || button.top >= shown.bottom - 2;
}

/** Half of the shown tools, and never less than three of them. */
export function dockScrollStep(clientHeight: number): number {
  return Math.max(90, Math.round(clientHeight / 2));
}

export function ChartToolDock() {
  const activeDrawingTool  = useUiStore((state) => state.activeDrawingTool);
  const chartTabs          = useChartStore((state) => state.chartTabs);
  const activeChartTabId   = useChartStore((state) => state.activeChartTabId);
  const pointerTool        = useUiStore((state) => state.pointerTool);
  const setDrawingTool     = useUiStore((state) => state.setDrawingTool);
  const releaseDrawingTool = useUiStore((state) => state.releaseDrawingTool);
  const magnetEnabled      = useUiStore((state) => state.magnetEnabled);
  const toggleMagnet       = useUiStore((state) => state.toggleMagnet);
  const magnetStrength     = useUiStore((state) => state.magnetStrength);
  const setMagnetStrength  = useUiStore((state) => state.setMagnetStrength);
  const selectDrawing      = useChartStore((state) => state.selectDrawing);
  const openDrawingProperties   = useUiStore((state) => state.openDrawingProperties);
  const toggleDrawingLock       = useChartStore((state) => state.toggleDrawingLock);
  const deleteSelectedDrawing   = useChartStore((state) => state.deleteSelectedDrawing);
  const clearDrawings           = useChartStore((state) => state.clearDrawings);
  const undoChartChange         = useChartStore((state) => state.undoChartChange);
  const redoChartChange         = useChartStore((state) => state.redoChartChange);
  const addIndicatorCatalog     = useChartStore((state) => state.addIndicatorCatalog);
  const removeIndicator         = useChartStore((state) => state.removeIndicator);
  const updateIndicator         = useChartStore((state) => state.updateIndicator);
  const resetIndicatorPaneHeights = useChartStore((state) => state.resetIndicatorPaneHeights);
  const clearScannerChartOverlay = useUiStore((state) => state.clearScannerChartOverlay);
  const favoriteDrawingTools = useUiStore((state) => state.favoriteDrawingTools);
  const favoriteToolbarVisible = useUiStore((state) => state.favoriteToolbarVisible);
  const toggleFavoriteDrawingTool = useUiStore((state) => state.toggleFavoriteDrawingTool);
  const toggleFavoriteToolbar = useUiStore((state) => state.toggleFavoriteToolbar);
  const keepDrawing = useUiStore((state) => state.keepDrawing);
  const toggleKeepDrawing = useUiStore((state) => state.toggleKeepDrawing);
  const drawingsHidden = useUiStore((state) => state.drawingsHidden);
  const setDrawingsHidden = useUiStore((state) => state.setDrawingsHidden);
  const drawingListOpen = useUiStore((state) => state.drawingListOpen);
  const openDrawingList = useUiStore((state) => state.openDrawingList);
  const closeDrawingList = useUiStore((state) => state.closeDrawingList);
  const lockDrawings = useChartStore((state) => state.lockDrawings);

  const dockRef = useRef<HTMLElement | null>(null);
  const toolListRef = useRef<HTMLDivElement | null>(null);
  const flyoutRef = useRef<HTMLDivElement | null>(null);
  const groupAnchorRefs = useRef<Partial<Record<DockFlyoutId, HTMLDivElement | null>>>({});
  const [collapsed, setCollapsed] = useState(() => {
    if (typeof window === 'undefined') return false;
    return window.localStorage.getItem(DOCK_COLLAPSED_KEY) === '1';
  });
  const [scrollState, setScrollState] = useState<DockScrollState>(NO_DOCK_SCROLL);
  const [openGroupId, setOpenGroupId] = useState<DockFlyoutId | null>(null);
  const [flyoutPosition, setFlyoutPosition] = useState<FlyoutPosition | null>(null);
  const [lastUsedByGroup, setLastUsedByGroup] = useState<DrawingToolGroupSelections>(
    loadDrawingToolGroupSelections,
  );

  const activeTab    = chartTabs.find((tab) => tab.id === activeChartTabId) ?? chartTabs[0] ?? null;
  const selectedDrawingId = activeTab?.selectedDrawingId ?? null;
  const hasScannerOverlaySelection = isScannerOverlayDrawingId(selectedDrawingId);
  const hasSelection = Boolean(selectedDrawingId);
  const selectedDrawing = activeTab?.drawings.find((d) => d.id === activeTab.selectedDrawingId) ?? null;
  const isLocked     = selectedDrawing?.locked ?? false;
  const canEditSelectedDrawing = hasSelection && !hasScannerOverlaySelection;
  const drawings = activeTab?.drawings ?? [];
  const allLocked = drawings.length > 0 && drawings.every((drawing) => drawing.locked);
  const undoLabel = undoStepLabel(activeTab);
  const redoLabel = redoStepLabel(activeTab);


  const handleDeleteSelection = () => {
    if (hasScannerOverlaySelection) {
      clearScannerChartOverlay();
      selectDrawing(null);
      return;
    }
    deleteSelectedDrawing();
  };

  const handleClearDrawings = () => {
    clearDrawings();
    clearScannerChartOverlay();
    selectDrawing(null);
  };

  useEffect(() => {
    if (typeof window === 'undefined') return;
    window.localStorage.setItem(DOCK_COLLAPSED_KEY, collapsed ? '1' : '0');
  }, [collapsed]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    window.localStorage.setItem(DOCK_GROUP_LAST_USED_KEY, JSON.stringify(lastUsedByGroup));
  }, [lastUsedByGroup]);

  useEffect(() => {
    if (activeDrawingTool !== 'cursor' || hasSelection) {
      setCollapsed(false);
    }
  }, [activeDrawingTool, hasSelection]);

  // UX-18: arrow buttons, as the chart tabs have, while the tools do not fit in the height.
  const updateScrollState = useCallback(() => {
    const list = toolListRef.current;
    setScrollState((current) => {
      const next = list ? computeDockScrollState(list, current.hasOverflow) : NO_DOCK_SCROLL;
      return current.hasOverflow === next.hasOverflow
        && current.canScrollUp === next.canScrollUp
        && current.canScrollDown === next.canScrollDown
        ? current
        : next;
    });
  }, []);

  useEffect(() => {
    updateScrollState();
    const list = toolListRef.current;
    if (!list) return;
    list.addEventListener('scroll', updateScrollState, { passive: true });
    window.addEventListener('resize', updateScrollState);
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => updateScrollState()) : null;
    observer?.observe(list);
    return () => {
      list.removeEventListener('scroll', updateScrollState);
      window.removeEventListener('resize', updateScrollState);
      observer?.disconnect();
    };
  }, [collapsed, updateScrollState]);

  const scrollToolsBy = (direction: -1 | 1) => {
    const list = toolListRef.current;
    list?.scrollBy({ top: dockScrollStep(list.clientHeight) * direction, behavior: 'smooth' });
  };

  useEffect(() => {
    const group = findDrawingToolGroup(activeDrawingTool);
    if (!group) return;
    setLastUsedByGroup((current) =>
      current[group.id] === activeDrawingTool
        ? current
        : { ...current, [group.id]: activeDrawingTool },
    );
  }, [activeDrawingTool]);

  useLayoutEffect(() => {
    if (!openGroupId || typeof window === 'undefined') {
      setFlyoutPosition(null);
      return;
    }

    const updatePosition = () => {
      const anchor = groupAnchorRefs.current[openGroupId];
      if (!anchor) return;
      const rect = anchor.getBoundingClientRect();
      const shown = toolListRef.current?.getBoundingClientRect();
      if (shown && isScrolledOut(rect, shown)) {
        setOpenGroupId(null);
        return;
      }
      const viewportHeight = window.innerHeight;
      const right = Math.max(8, window.innerWidth - rect.left + 6);
      if (rect.top > viewportHeight / 2) {
        const bottom = Math.max(8, viewportHeight - rect.bottom - 4);
        const maxHeight = Math.min(430, Math.max(120, Math.min(viewportHeight - 16, rect.bottom - 12)));
        setFlyoutPosition({ right, bottom, maxHeight });
      } else {
        const top = Math.max(8, rect.top - 4);
        const maxHeight = Math.min(430, Math.max(120, Math.min(viewportHeight - 16, viewportHeight - top - 12)));
        setFlyoutPosition({ right, top, maxHeight });
      }
    };

    updatePosition();
    const list = toolListRef.current;
    window.addEventListener('resize', updatePosition);
    list?.addEventListener('scroll', updatePosition, { passive: true });
    return () => {
      window.removeEventListener('resize', updatePosition);
      list?.removeEventListener('scroll', updatePosition);
    };
  }, [openGroupId]);

  useEffect(() => {
    if (!openGroupId || typeof document === 'undefined') return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!dockRef.current?.contains(target) && !flyoutRef.current?.contains(target)) {
        setOpenGroupId(null);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        const focused = document.activeElement;
        const focusInside =
          focused instanceof Node && (dockRef.current?.contains(focused) || flyoutRef.current?.contains(focused));
        setOpenGroupId(null);
        if (focusInside) {
          groupAnchorRefs.current[openGroupId]?.querySelector<HTMLElement>('.eod-dock-group-menu')?.focus();
        }
      }
    };
    document.addEventListener('pointerdown', handlePointerDown, true);
    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true);
      document.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [openGroupId]);

  const handleToolClick = (toolId: DrawingTool) => {
    setOpenGroupId(null);
    if (activeDrawingTool === toolId) {
      releaseDrawingTool();
      selectDrawing(null);
      return;
    }
    setDrawingTool(toolId);
    selectDrawing(null);
  };

  // UX-16: cursor and crosshair differ only in the guide lines, so one button is enough for both.
  const crosshairOn = pointerTool === 'crosshair';
  const pointing = isPointerTool(activeDrawingTool);
  const handlePointerClick = () => {
    setOpenGroupId(null);
    if (pointing) setDrawingTool(crosshairOn ? 'cursor' : 'crosshair');
    else releaseDrawingTool();
    selectDrawing(null);
  };

  const handleGroupToolSelect = (groupId: DrawingToolGroupId, toolId: DrawingTool) => {
    setLastUsedByGroup((current) => ({ ...current, [groupId]: toolId }));
    handleToolClick(toolId);
  };

  if (collapsed) {
    return (
      <aside ref={dockRef} data-tool-dock className="tab-strip-scroll" style={collapsedDockStyle}>
        <button
          type="button"
          style={collapseToggleStyle}
          onClick={() => setCollapsed(false)}
          title="Expand tool dock"
          aria-label="Expand tool dock"
          aria-expanded={false}
        >
          {'›'}
        </button>
      </aside>
    );
  }

  const magnetChoice = MAGNET_CHOICES.find(({ strength }) => strength === magnetStrength) ?? MAGNET_CHOICES[0];
  const openGroup = openGroupId ? DRAWING_TOOL_GROUPS.find((group) => group.id === openGroupId) ?? null : null;

  return (
    <aside
      ref={dockRef}
      data-tool-dock
      style={expandedDockStyle}
      onKeyDown={(event) => {
        if (shouldDockEscapeCancelDrawingTool(event.key, event.defaultPrevented, openGroupId !== null, activeDrawingTool)) {
          event.preventDefault();
          releaseDrawingTool();
          selectDrawing(null);
          return;
        }
        moveRovingFocus(event, '.eod-dock-btn', 'vertical');
      }}
    >
      {/* Collapse toggle */}
      <button
        type="button"
        style={collapseToggleStyle}
        onClick={() => {
          setOpenGroupId(null);
          setCollapsed(true);
        }}
        title="Collapse tool dock"
        aria-label="Collapse tool dock"
        aria-expanded={true}
      >
        {'‹'}
      </button>

      {scrollState.hasOverflow ? (
        <button
          type="button"
          className="eod-tab-strip-btn"
          style={dockScrollButtonStyle(!scrollState.canScrollUp)}
          disabled={!scrollState.canScrollUp}
          title="Scroll tools up"
          aria-label="Scroll tools up"
          onClick={() => scrollToolsBy(-1)}
        >
          <svg width="10" height="6" viewBox="0 0 10 6" aria-hidden="true" style={{ display: 'block' }}>
            <path d="M1.5 4.5L5 1.5L8.5 4.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      ) : null}

      <div ref={toolListRef} className="tab-strip-scroll" style={toolListStyle}>
        <div style={sectionStyle}>
          <ToolButton
            icon={<DrawingToolIcon tool={crosshairOn ? 'crosshair' : 'cursor'} />}
            title={!pointing
              ? 'Stop drawing (Esc)'
              : crosshairOn ? 'Crosshair. Click for the plain cursor (C)' : 'Cursor. Click for the crosshair (X)'}
            active={pointing}
            onClick={handlePointerClick}
          />
        </div>

        <div style={dividerStyle} />

        <div style={sectionStyle}>
          {DRAWING_TOOL_GROUPS.map((group) => {
            const groupActive = group.toolIds.includes(activeDrawingTool);
            const displayToolId = groupActive ? activeDrawingTool : lastUsedByGroup[group.id];
            const displayTool = getDrawingToolMeta(displayToolId);
            const groupOpen = openGroupId === group.id;
            return (
              <div
                key={group.id}
                ref={(element) => {
                  groupAnchorRefs.current[group.id] = element;
                }}
                style={groupToolsAnchorStyle}
              >
                <GroupToolButton
                  icon={<DrawingToolIcon tool={displayTool.id} />}
                  title={displayTool.title}
                  menuTitle={`${group.title} tools`}
                  menuLabel={`Choose ${group.title} tool`}
                  active={groupActive}
                  open={groupOpen}
                  onActivate={() => handleToolClick(displayTool.id)}
                  onToggleMenu={() => setOpenGroupId((current) => (current === group.id ? null : group.id))}
                />
              </div>
            );
          })}
        </div>

        <div style={dividerStyle} />

        {/* Selection actions */}
        <div style={sectionStyle}>
          <ToolButton
            icon={<ToolActionIcon name="properties" />}
            title="Drawing Properties"
            active={false}
            disabled={!canEditSelectedDrawing}
            onClick={() => openDrawingProperties(selectedDrawing?.id ?? null, activeTab?.id)}
          />
          <ToolButton
            icon={<LockIcon locked={isLocked} />}
            title={isLocked ? 'Unlock selected drawing' : 'Lock selected drawing'}
            active={isLocked}
            toggle
            disabled={!canEditSelectedDrawing}
            onClick={() => toggleDrawingLock()}
          />
          <ToolButton
            icon={<ToolActionIcon name="deselect" />}
            title="Deselect drawing"
            active={false}
            disabled={!hasSelection}
            onClick={() => selectDrawing(null)}
          />
          <ToolButton
            icon={<ToolActionIcon name="deleteSelected" />}
            title={
              hasScannerOverlaySelection
                ? 'Remove scanner overlay'
                : isLocked
                  ? 'Unlock the drawing before deleting it'
                  : 'Delete selected drawing'
            }
            active={false}
            disabled={!hasSelection || (isLocked && !hasScannerOverlaySelection)}
            onClick={handleDeleteSelection}
            danger
          />
        </div>

        <div style={dividerStyle} />

        {/* All drawings of the chart */}
        <div style={sectionStyle}>
          <ToolButton
            icon={<ToolActionIcon name="list" />}
            title="List of drawings"
            active={drawingListOpen}
            toggle
            onClick={() => (drawingListOpen ? closeDrawingList() : openDrawingList())}
          />
          <ToolButton
            icon={<ToolActionIcon name={drawingsHidden ? 'hidden' : 'shown'} />}
            title={drawingsHidden ? 'Show all drawings again' : 'Hide all drawings'}
            active={drawingsHidden}
            toggle
            onClick={() => setDrawingsHidden(!drawingsHidden)}
          />
          <ToolButton
            icon={<ToolActionIcon name="lockAll" />}
            title={allLocked ? 'Unlock all drawings' : 'Lock all drawings'}
            active={allLocked}
            toggle
            disabled={drawings.length === 0}
            onClick={() => lockDrawings(!allLocked)}
          />
          <ToolButton
            icon={<ToolActionIcon name="keepDrawing" />}
            title={keepDrawing ? 'Keep drawing: ON - the tool stays picked after a drawing. Esc puts it down' : 'Keep drawing: OFF'}
            active={keepDrawing}
            toggle
            onClick={toggleKeepDrawing}
          />
        </div>

        <div style={dividerStyle} />

        {/* Utility actions */}
        <div style={sectionStyle}>
          <ToolButton
            icon={<StarIcon filled={favoriteToolbarVisible} />}
            title={favoriteToolbarVisible ? 'Hide Favorites Toolbar' : 'Show Favorites Toolbar'}
            active={favoriteToolbarVisible}
            toggle
            onClick={() => toggleFavoriteToolbar()}
          />
          <ToolButton
            icon={<ToolActionIcon name="undo" />}
            title={undoLabel ? `Undo: ${undoLabel} (Ctrl+Z)` : 'Undo (Ctrl+Z)'}
            active={false}
            disabled={!undoLabel}
            onClick={() => undoChartChange()}
          />
          <ToolButton
            icon={<ToolActionIcon name="redo" />}
            title={redoLabel ? `Redo: ${redoLabel} (Ctrl+Y)` : 'Redo (Ctrl+Y)'}
            active={false}
            disabled={!redoLabel}
            onClick={() => redoChartChange()}
          />
          <div ref={(element) => { groupAnchorRefs.current.magnet = element; }} style={groupToolsAnchorStyle}>
            <GroupToolButton
              icon={<BarMagnetIcon active={magnetEnabled} />}
              title={`${magnetEnabled ? `Magnet: ON - a point goes to ${magnetChoice.reach} open, high, low or close` : 'Magnet: OFF'}\nHold Ctrl to turn it ${magnetEnabled ? 'off' : 'on'} for a moment`}
              menuTitle="Weak or strong magnet"
              menuLabel="Choose weak or strong magnet"
              active={magnetEnabled}
              open={openGroupId === 'magnet'}
              onActivate={() => toggleMagnet()}
              onToggleMenu={() => setOpenGroupId((current) => (current === 'magnet' ? null : 'magnet'))}
            />
          </div>
          <ToolButton
            icon={<ToolActionIcon name="clearAll" />}
            title="Clear all drawings"
            active={false}
            onClick={handleClearDrawings}
            danger
          />
          <ToolButton
            icon={<ToolActionIcon name="resetPanes" />}
            title="Reset indicator pane heights"
            active={false}
            onClick={() => resetIndicatorPaneHeights()}
          />
        </div>
      </div>

      {scrollState.hasOverflow ? (
        <button
          type="button"
          className="eod-tab-strip-btn"
          style={dockScrollButtonStyle(!scrollState.canScrollDown)}
          disabled={!scrollState.canScrollDown}
          title="Scroll tools down"
          aria-label="Scroll tools down"
          onClick={() => scrollToolsBy(1)}
        >
          <svg width="10" height="6" viewBox="0 0 10 6" aria-hidden="true" style={{ display: 'block' }}>
            <path d="M1.5 1.5L5 4.5L8.5 1.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      ) : null}

      {openGroupId && flyoutPosition && typeof document !== 'undefined' && document.body
        ? createPortal(
            <div
              ref={flyoutRef}
              style={{
                ...groupToolsFlyoutStyle,
                right: flyoutPosition.right,
                top: flyoutPosition.top,
                bottom: flyoutPosition.bottom,
                maxHeight: flyoutPosition.maxHeight,
              }}
              role="menu"
              aria-label={openGroup ? `${openGroup.title} drawing tools` : 'Weak or strong magnet'}
              onWheel={(event) => event.stopPropagation()}
            >
              <div style={groupToolsFlyoutHeaderStyle}>{openGroup?.title ?? 'Magnet'}</div>
              {openGroupId === 'magnet' ? MAGNET_CHOICES.map(({ strength, title, reach }) => (
                <FlyoutToolButton
                  key={strength}
                  icon={<BarMagnetIcon active={magnetEnabled && strength === magnetStrength} />}
                  title={title}
                  hint={`A point goes to ${reach} open, high, low or close`}
                  active={magnetEnabled && strength === magnetStrength}
                  onClick={() => {
                    setMagnetStrength(strength);
                    setOpenGroupId(null);
                  }}
                />
              )) : null}
              {openGroup?.toolIds.map((toolId) => {
                const tool = getDrawingToolMeta(toolId);
                return (
                  <FlyoutToolButton
                    key={tool.id}
                    icon={<DrawingToolIcon tool={tool.id} />}
                    title={tool.title}
                    hint={tool.hint}
                    active={activeDrawingTool === tool.id}
                    isFavorite={favoriteDrawingTools.includes(tool.id)}
                    onClick={() => handleGroupToolSelect(openGroup.id, tool.id)}
                    onToggleFavorite={() => toggleFavoriteDrawingTool(tool.id)}
                  />
                );
              })}
            </div>,
            document.body,
          )
        : null}
    </aside>
  );
}

// ─── Sub-components ───────────────────────────────────────────────────────────

interface ToolButtonProps {
  icon: ReactNode;
  title: string;
  active: boolean;
  toggle?: boolean;
  disabled?: boolean;
  danger?: boolean;
  onClick: () => void;
}

function ToolButton({ icon, title, active, toggle = false, disabled = false, danger = false, onClick }: ToolButtonProps) {
  return (
    <button
      type="button"
      className="eod-dock-btn"
      data-active={active ? 'true' : undefined}
      data-danger={danger ? 'true' : undefined}
      style={toolButtonStyle(active, disabled, danger)}
      onClick={disabled ? undefined : onClick}
      title={title}
      aria-label={title.split('\n')[0]}
      aria-pressed={toggle ? active : undefined}
      disabled={disabled}
    >
      {icon}
    </button>
  );
}

interface GroupToolButtonProps {
  icon: ReactNode;
  title: string;
  menuTitle: string;
  menuLabel: string;
  active: boolean;
  open: boolean;
  onActivate: () => void;
  onToggleMenu: () => void;
}

function GroupToolButton({
  icon,
  title,
  menuTitle,
  menuLabel,
  active,
  open,
  onActivate,
  onToggleMenu,
}: GroupToolButtonProps) {
  return (
    <div style={groupToolButtonShellStyle}>
      <button
        type="button"
        className="eod-dock-btn"
        data-active={active ? 'true' : undefined}
        style={groupMainButtonStyle(active)}
        onClick={onActivate}
        title={title}
        aria-label={title.split('\n')[0]}
        aria-pressed={active}
      >
        {icon}
      </button>
      <button
        type="button"
        className="eod-dock-group-menu"
        style={groupMenuButtonStyle(open, active)}
        onClick={onToggleMenu}
        title={menuTitle}
        aria-label={menuLabel}
        aria-expanded={open}
        aria-haspopup="menu"
      >
        <svg width="5" height="5" viewBox="0 0 6 6" aria-hidden="true" style={{ display: 'block' }}>
          <path d="M6 0V6H0Z" fill="currentColor" />
        </svg>
      </button>
    </div>
  );
}

interface FlyoutToolButtonProps {
  icon: ReactNode;
  title: string;
  /** The help of the entry, when its title does not say it all. */
  hint?: string;
  active: boolean;
  isFavorite?: boolean;
  onClick: () => void;
  /** Without it the entry has no star. */
  onToggleFavorite?: () => void;
}

function FlyoutToolButton({
  icon,
  title,
  hint = title,
  active,
  isFavorite = false,
  onClick,
  onToggleFavorite,
}: FlyoutToolButtonProps) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', width: '100%', position: 'relative' }}>
      <button
        type="button"
        role="menuitemradio"
        aria-checked={active}
        style={{ ...flyoutToolButtonStyle(active), flex: 1, paddingRight: 24 }}
        onClick={onClick}
        title={hint}
      >
        <span style={flyoutToolIconStyle}>{icon}</span>
        <span style={flyoutToolTitleStyle}>{title}</span>
      </button>
      {onToggleFavorite ? (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onToggleFavorite();
          }}
          aria-label={isFavorite ? `Remove ${title} from Favorites` : `Add ${title} to Favorites`}
          aria-pressed={isFavorite}
          title={isFavorite ? 'Remove from Favorites' : 'Add to Favorites'}
          style={{
            position: 'absolute',
            right: 4,
            background: 'transparent',
            border: 'none',
            cursor: 'pointer',
            padding: 2,
            fontSize: 12,
            color: isFavorite ? 'var(--accent)' : 'var(--text-dim)',
            opacity: isFavorite ? 1 : 0.4,
            lineHeight: 1,
          }}
        >
          <FavoriteStarIcon filled={isFavorite} />
        </button>
      ) : null}
    </div>
  );
}

/** Smooth UI Phase 1 step 1.5: monochrome SVG star in place of the ★/☆ text glyphs. */
function FavoriteStarIcon({ filled }: { filled: boolean }) {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true" style={{ display: 'block' }}>
      <path
        d="M8 1.8l1.85 3.9 4.25.55-3.1 2.95.8 4.2L8 11.35 4.2 13.4l.8-4.2-3.1-2.95 4.25-.55z"
        fill={filled ? 'currentColor' : 'none'}
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function BarMagnetIcon({ active }: { active: boolean }) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      style={{ display: 'block', color: active ? 'var(--accent)' : 'currentColor', opacity: active ? 1 : 0.8 }}
    >
      <path
        d="M3.5 2.5v5.5a4.5 4.5 0 0 0 9 0V2.5"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
      <path d="M2.5 2.5h3M10.5 2.5h3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      <path d="M2.5 5h3M10.5 5h3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

function LockIcon({ locked }: { locked: boolean }) {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" fill="none" aria-hidden="true" style={{ display: 'block' }}>
      <rect x="3" y="7" width="10" height="7" rx="1.5" stroke="currentColor" strokeWidth="1.4" />
      <path
        d={locked ? 'M5.5 7V5a2.5 2.5 0 0 1 5 0v2' : 'M5.5 7V5a2.5 2.5 0 0 1 4.9-.7'}
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
    </svg>
  );
}

function StarIcon({ filled }: { filled: boolean }) {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true" style={{ display: 'block' }}>
      <path
        d="M8 1.8l1.9 3.9 4.3.6-3.1 3 .7 4.3L8 11.6l-3.8 2 .7-4.3-3.1-3 4.3-.6z"
        fill={filled ? 'currentColor' : 'none'}
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
    </svg>
  );
}

// ─── Styles ──────────────────────────────────────────────────────────────────

const BASE_DOCK: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  borderLeft: '1px solid var(--border)',
  background: 'var(--bg2)',
  flex: '0 0 auto',
  minHeight: 0,
};

const collapsedDockStyle: React.CSSProperties = {
  ...BASE_DOCK,
  overflow: 'hidden',
  width: 20,
  minWidth: 20,
  padding: '5px 2px',
  gap: 2,
};

const expandedDockStyle: React.CSSProperties = {
  ...BASE_DOCK,
  width: 40,
  minWidth: 40,
  padding: '4px 0 2px',
};

/** The part that scrolls: with the wheel, and with the arrow buttons above and below it. */
const toolListStyle: React.CSSProperties = {
  flex: '0 1 auto',
  minHeight: 0,
  width: '100%',
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  gap: 2,
  padding: '2px 4px',
  overflowY: 'auto',
  overflowX: 'hidden',
  overscrollBehavior: 'contain',
};

function dockScrollButtonStyle(disabled: boolean): React.CSSProperties {
  return {
    width: '100%',
    height: DOCK_SCROLL_BUTTON_HEIGHT,
    flex: '0 0 auto',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    border: 'none',
    background: 'transparent',
    color: disabled ? 'var(--text-mute)' : 'var(--text-dim)',
    opacity: disabled ? 0.45 : 1,
    cursor: disabled ? 'default' : 'pointer',
    padding: 0,
  };
}

const collapseToggleStyle: React.CSSProperties = {
  width: 18,
  height: 16,
  border: '1px solid transparent',
  background: 'transparent',
  color: 'var(--text-dim)',
  borderRadius: 3,
  cursor: 'pointer',
  fontSize: 11,
  lineHeight: '14px',
  padding: 0,
  marginBottom: 2,
  flexShrink: 0,
};

const sectionStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  gap: 2,
  width: '100%',
  flexShrink: 0,
};

const dividerStyle: React.CSSProperties = {
  width: '80%',
  height: 1,
  background: 'var(--border2)',
  margin: '3px 0',
  flexShrink: 0,
};

const groupToolsAnchorStyle: React.CSSProperties = {
  position: 'relative',
  width: '100%',
  flexShrink: 0,
};

const groupToolButtonShellStyle: React.CSSProperties = {
  position: 'relative',
  width: '100%',
  minHeight: 28,
};

function groupMainButtonStyle(active: boolean): React.CSSProperties {
  return {
    ...toolButtonStyle(active),
    minHeight: 28,
  };
}

// Corner-triangle flyout trigger overlaid on the tool tile (keeps its own button for a11y).
function groupMenuButtonStyle(open: boolean, active: boolean): React.CSSProperties {
  return {
    position: 'absolute',
    right: 0,
    bottom: 0,
    width: 12,
    height: 12,
    display: 'flex',
    alignItems: 'flex-end',
    justifyContent: 'flex-end',
    border: 'none',
    background: 'transparent',
    color: open || active ? 'var(--accent)' : 'var(--text-mute)',
    borderRadius: 2,
    cursor: 'pointer',
    padding: 1,
  };
}

const groupToolsFlyoutStyle: React.CSSProperties = {
  position: 'fixed',
  zIndex: 2000,
  width: 218,
  overflowY: 'auto',
  overscrollBehavior: 'contain',
  padding: 6,
  border: '1px solid var(--border2)',
  borderRadius: 'var(--panel-radius)',
  background: 'var(--bg2)',
  boxShadow: 'var(--shadow-lg)',
};

const groupToolsFlyoutHeaderStyle: React.CSSProperties = {
  padding: '3px 6px 6px',
  color: 'var(--text-dim)',
  fontSize: 10,
  fontWeight: 700,
  letterSpacing: '0.02em',
  borderBottom: '1px solid var(--border2)',
  marginBottom: 4,
};

function flyoutToolButtonStyle(active: boolean): React.CSSProperties {
  return {
    display: 'grid',
    gridTemplateColumns: '28px 1fr',
    alignItems: 'center',
    width: '100%',
    minHeight: 28,
    border: `1px solid ${active ? 'var(--accent)' : 'transparent'}`,
    background: active ? 'var(--blue-dim)' : 'transparent',
    color: 'var(--text)',
    borderRadius: 4,
    cursor: 'pointer',
    padding: '2px 5px 2px 2px',
    textAlign: 'left',
  };
}

const flyoutToolIconStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  minWidth: 24,
  fontSize: 12,
  color: 'var(--text)',
};

const flyoutToolTitleStyle: React.CSSProperties = {
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  fontSize: 11,
  lineHeight: '18px',
};

function toolButtonStyle(active: boolean, disabled = false, danger = false): React.CSSProperties {
  let bg    = 'transparent';
  let color = 'var(--text)';

  if (active) {
    bg    = 'var(--accent-soft)';
    color = 'var(--accent-text)';
  } else if (disabled) {
    color = 'var(--text-dim)';
  } else if (danger) {
    color = 'var(--red)';
  }

  return {
    width: '100%',
    minHeight: 28,
    border: 'none',
    background: bg,
    color,
    borderRadius: 6,
    cursor: disabled ? 'default' : 'pointer',
    fontSize: 13,
    lineHeight: '24px',
    opacity: disabled ? 0.4 : 1,
    padding: '0 2px',
    textAlign: 'center',
    transition: 'background 0.1s, color 0.1s',
    flexShrink: 0,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
  };
}
