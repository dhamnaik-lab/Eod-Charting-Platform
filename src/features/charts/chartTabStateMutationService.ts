import {
  createDefaultViewport,
  fitViewportToBarCount,
  remapViewportAcrossTimeframe,
} from '@/features/charts/chartDataUtils';
import {
  addPaneIndicator,
  ensureIndicatorPaneHeights,
  getPaneIndicatorIds,
  movePaneIndicator,
  normalizeIndicatorPaneHeight,
  pruneCollapsedIndicatorPanes,
  prunePaneScaleOverrides,
} from '@/features/charts/chartIndicatorPaneService';
import { normalizeFutureMarginMode } from '@/features/charts/chartSheetWorkspaceService';
import { applyCompareOverlaysTimeframe } from '@/features/charts/compareOverlayService';
import { chartSourceBars, drawingBarsOf } from '@/features/charts/chartIntradayBarsService';
import { weekStartsOnForExchange } from '@/features/intraday/intradayViewSettings';
import { chartTimeframeParts, isIntradayChartTimeframe } from '@/engine/chartTimeframeKind';
import {
  drawingRemapOptionsForExchange,
  remapDrawingsAcrossTimeframe,
} from '@/features/charts/drawingTimeframeAnchorService';
import { withDrawingsOnPrices } from '@/features/charts/chartDrawingPrices';
import { setScopedDrawings } from '@/features/charts/drawingScopeService';
import { isDrawingSwitchedOff } from '@/features/drawings/drawingList';
import {
  buildChartDisplayBars,
  DEFAULT_RENKO_SETTINGS,
  normalizeRenkoBrickSize,
  normalizeRenkoSettings,
  RENKO_BRICK_LIMIT_MESSAGE,
} from '@/features/charts/chartTypeTransformService';
import { clampViewport, zoomViewport } from '@/engine/ScaleManager';
import {
  createIndicatorFromCatalogId,
  createIndicatorFromKind,
  type IndicatorCatalogId,
} from '@/indicators/catalog';
import { withIndicatorDefault } from '@/indicators/indicatorTemplates';
import { isIndicatorOnChart } from '@/indicators/indicatorPresentation';
import {
  createCustomFormulaIndicator,
  type CustomFormulaIndicatorInput,
} from '@/modules/formulaEngine/customFormulaEngine';
import {
  hasAnyChartValueLabels,
  normalizeChartValueLabelSettings,
  setAllChartValueLabelVisibility,
} from '@/engine/valueLabelSettings';
import { normalizeChartVisualSettings } from '@/engine/types';
import type {
  ChartValueLabelSettings,
  ChartVisualSettings,
  ChartDrawing,
  ChartIndicator,
  ChartPaneId,
  IndicatorPaneHeights,
  OHLCBar,
  OverlayIndicator,
  PaneScaleOverrides,
  PaneScaleRange,
  RenkoSettings,
  Viewport,
} from '@/engine/types';
import type { ChartTabState } from '@/store/chartStoreTypes';

function withVisibleBarCount(tab: ChartTabState, viewport: Viewport): ChartTabState {
  return {
    ...tab,
    viewport,
    visibleBarCount: Math.max(0, Math.round(viewport.endIndex - viewport.startIndex)),
  };
}

function applyIndicatorState(
  tab: ChartTabState,
  indicators: OverlayIndicator[],
  paneScaleOverrides: PaneScaleOverrides = prunePaneScaleOverrides(
    indicators,
    tab.paneScaleOverrides,
  ),
): ChartTabState {
  return {
    ...tab,
    indicators,
    indicatorPaneHeights: ensureIndicatorPaneHeights(
      indicators,
      tab.indicatorPaneHeights,
      tab.indicatorPaneHeight,
    ),
    collapsedIndicatorPanes: pruneCollapsedIndicatorPanes(
      indicators,
      tab.collapsedIndicatorPanes,
    ),
    paneScaleOverrides,
  };
}

function isRenkoBrickLimitError(error: unknown): boolean {
  return error instanceof RangeError && error.message === RENKO_BRICK_LIMIT_MESSAGE;
}

/**
 * IEOD-01 I6: groups a week chart's daily bars again after "First day of week"
 * changed. The view stays on the newest bars it showed, and a tab whose bars
 * come out the same is returned as it is.
 */
export function regroupWeekChartOnTab(tab: ChartTabState): ChartTabState {
  if (chartTimeframeParts(tab.timeframe)?.unit !== 'W' || tab.rawBars.length === 0) return tab;
  const displayBars = buildChartDisplayBars(
    chartSourceBars(tab, tab.timeframe),
    tab.timeframe,
    tab.chartType,
    tab.renkoBrickSize,
    tab.renkoSettings,
    weekStartsOnForExchange(tab.instrument?.exchange),
  );
  const same = displayBars.length === tab.displayBars.length
    && displayBars.every((bar, index) => bar.timestamp === tab.displayBars[index]?.timestamp);
  const compareOverlays = applyCompareOverlaysTimeframe(
    tab.compareOverlays,
    tab.timeframe,
    tab.chartType,
    tab.renkoBrickSize,
    tab.renkoSettings,
  );
  if (same) {
    return tab.compareOverlays.length > 0 ? { ...tab, compareOverlays } : tab;
  }
  const added = displayBars.length - tab.displayBars.length;
  const viewport = clampViewport(
    { startIndex: tab.viewport.startIndex + added, endIndex: tab.viewport.endIndex + added },
    displayBars.length,
    5,
    tab.futureMarginMode,
  );
  const drawings = remapDrawingsAcrossTimeframe(
    tab.drawings,
    tab.displayBars,
    displayBars,
    drawingRemapOptionsForExchange(tab.instrument?.exchange, tab.timeframe),
  );
  return {
    ...tab,
    displayBars,
    compareOverlays,
    drawings,
    drawingScopes: setScopedDrawings(tab.drawingScopes, tab.instrument, drawings),
    viewport,
    visibleBarCount: Math.max(0, Math.round(viewport.endIndex - viewport.startIndex)),
    hoverBar: null,
  };
}

export function applyTimeframeToTab(
  current: ChartTabState,
  timeframe: ChartTabState['timeframe'],
): ChartTabState {
  // Bars that give no bricks are read again when the time frame comes back.
  const tab = current.intraday?.displayError ? { ...current, intraday: null } : current;
  const displayBars = buildChartDisplayBars(
    chartSourceBars(tab, timeframe),
    timeframe,
    tab.chartType,
    tab.renkoBrickSize,
    tab.renkoSettings,
    weekStartsOnForExchange(tab.instrument?.exchange),
  );
  const compareOverlays = applyCompareOverlaysTimeframe(
    tab.compareOverlays,
    timeframe,
    tab.chartType,
    tab.renkoBrickSize,
    tab.renkoSettings,
  );
  const viewport = createDefaultViewport(displayBars.length, tab.futureMarginMode);
  // IEOD-01 I6: an intraday chart starts empty and its bars arrive a moment
  // later. Stamp each drawing with the time it sits on now, so it finds its
  // bar again when they do.
  // IEOD-01 I7: an anchor goes to the bar of its trading day, by the Intraday
  // settings of the symbol's exchange name.
  const exchange = tab.instrument?.exchange;
  const from = drawingBarsOf(tab).bars;
  const drawings = displayBars.length === 0 && isIntradayChartTimeframe(timeframe)
    ? remapDrawingsAcrossTimeframe(tab.drawings, from, from, drawingRemapOptionsForExchange(exchange, tab.timeframe))
    : remapDrawingsAcrossTimeframe(tab.drawings, from, displayBars, drawingRemapOptionsForExchange(exchange, tab.timeframe, timeframe));
  return withDrawingsOnPrices({
    ...tab,
    ...(tab.drawingsFrom ? { drawingsFrom: null } : {}),
    timeframe,
    displayBars,
    compareOverlays,
    drawings,
    drawingScopes: setScopedDrawings(tab.drawingScopes, tab.instrument, drawings),
    viewport,
    visibleBarCount: Math.max(0, Math.round(viewport.endIndex - viewport.startIndex)),
    hoverBar: null,
  });
}

/**
 * The drawings of the tab, placed on the bars of the chart after a change to Renko, back, or of the box size. When the
 * new bars are not read yet, each drawing gets the time it sits on now, and the bars it is on are remembered, so it
 * finds its place when they arrive.
 */
function drawingsOnDisplayBars(
  tab: ChartTabState,
  newBars: readonly OHLCBar[],
): Pick<ChartTabState, 'drawings' | 'drawingScopes' | 'drawingsFrom'> {
  const { instrument } = tab;
  const from = drawingBarsOf(tab).bars;
  const isWaiting = newBars.length === 0 && instrument !== null && isIntradayChartTimeframe(tab.timeframe);
  const drawings = remapDrawingsAcrossTimeframe(tab.drawings, from, isWaiting ? from : newBars, {
    ...drawingRemapOptionsForExchange(instrument?.exchange, tab.timeframe),
    sameLoadedBars: true,
  });
  return {
    drawings,
    drawingScopes: setScopedDrawings(tab.drawingScopes, instrument, drawings),
    ...(isWaiting && from.length > 0
      ? { drawingsFrom: { of: `${instrument.exchange}:${instrument.symbol}`, bars: from } }
      : tab.drawingsFrom && !isWaiting ? { drawingsFrom: null } : {}),
  };
}

/** The bars of the chart can be drawn again. */
function withoutDisplayError(tab: ChartTabState): Pick<ChartTabState, 'intraday'> {
  if (!tab.intraday?.displayError) return {};
  const { displayError: _error, ...intraday } = tab.intraday;
  return { intraday };
}

export function setTabChartType(
  tab: ChartTabState,
  chartType: ChartTabState['chartType'],
  options: { fallbackToDefaultRenko?: boolean } = {},
): ChartTabState {
  let renkoBrickSize = tab.renkoBrickSize;
  let renkoSettings = tab.renkoSettings;
  let displayBars;
  let compareOverlays;

  try {
    displayBars = buildChartDisplayBars(
      chartSourceBars({ ...tab, chartType }, tab.timeframe),
      tab.timeframe,
      chartType,
      renkoBrickSize,
      renkoSettings,
      weekStartsOnForExchange(tab.instrument?.exchange),
    );
    compareOverlays = applyCompareOverlaysTimeframe(
      tab.compareOverlays,
      tab.timeframe,
      chartType,
      renkoBrickSize,
      renkoSettings,
    );
  } catch (error) {
    if (
      chartType !== 'renko' ||
      tab.chartType === 'renko' ||
      !isRenkoBrickLimitError(error) ||
      options.fallbackToDefaultRenko === false
    ) {
      throw error;
    }

    renkoSettings = DEFAULT_RENKO_SETTINGS;
    renkoBrickSize = normalizeRenkoBrickSize(renkoSettings.boxSize);
    displayBars = buildChartDisplayBars(
      chartSourceBars({ ...tab, chartType, renkoSettings }, tab.timeframe),
      tab.timeframe,
      chartType,
      renkoBrickSize,
      renkoSettings,
      weekStartsOnForExchange(tab.instrument?.exchange),
    );
    compareOverlays = applyCompareOverlaysTimeframe(
      tab.compareOverlays,
      tab.timeframe,
      chartType,
      renkoBrickSize,
      renkoSettings,
    );
  }
  const barsAreNew = chartType === 'renko' || tab.chartType === 'renko';
  const viewport =
    barsAreNew
      ? remapViewportAcrossTimeframe(
          tab.viewport,
          tab.displayBars,
          displayBars,
          tab.futureMarginMode,
        )
      : clampViewport(
          tab.viewport,
          displayBars.length,
          5,
          tab.futureMarginMode,
        );

  return {
    ...tab,
    ...(barsAreNew ? drawingsOnDisplayBars(tab, displayBars) : {}),
    ...withoutDisplayError(tab),
    chartType,
    renkoBrickSize,
    renkoSettings,
    displayBars,
    compareOverlays,
    viewport,
    visibleBarCount: Math.max(0, Math.round(viewport.endIndex - viewport.startIndex)),
    hoverBar: null,
  };
}

export function setTabRenkoBrickSize(
  tab: ChartTabState,
  size: number,
): ChartTabState {
  const renkoBrickSize = normalizeRenkoBrickSize(size);
  return setTabRenkoSettings(tab, {
    boxSizeMode: 'traditional',
    boxSize: renkoBrickSize,
  });
}

export function setTabRenkoSettings(
  tab: ChartTabState,
  patch: Partial<RenkoSettings>,
): ChartTabState {
  const renkoSettings = normalizeRenkoSettings({
    ...tab.renkoSettings,
    ...patch,
  }, tab.renkoBrickSize);
  const renkoBrickSize = normalizeRenkoBrickSize(renkoSettings.boxSize);
  const displayBars = buildChartDisplayBars(
    chartSourceBars({ ...tab, renkoSettings }, tab.timeframe),
    tab.timeframe,
    tab.chartType,
    renkoBrickSize,
    renkoSettings,
    weekStartsOnForExchange(tab.instrument?.exchange),
  );
  const compareOverlays = applyCompareOverlaysTimeframe(
    tab.compareOverlays,
    tab.timeframe,
    tab.chartType,
    renkoBrickSize,
    renkoSettings,
  );
  const viewport = remapViewportAcrossTimeframe(
    tab.viewport,
    tab.displayBars,
    displayBars,
    tab.futureMarginMode,
  );

  return {
    ...tab,
    ...(tab.chartType === 'renko' ? drawingsOnDisplayBars(tab, displayBars) : {}),
    ...withoutDisplayError(tab),
    renkoBrickSize,
    renkoSettings,
    displayBars,
    compareOverlays,
    viewport,
    visibleBarCount: Math.max(0, Math.round(viewport.endIndex - viewport.startIndex)),
    hoverBar: null,
  };
}

export function setTabVisualSettings(
  tab: ChartTabState,
  settings: Partial<ChartVisualSettings>,
): ChartTabState {
  return {
    ...tab,
    visualSettings: normalizeChartVisualSettings({
      ...tab.visualSettings,
      ...settings,
    }),
  };
}

export function syncTabViewport(tab: ChartTabState, viewport: Viewport): ChartTabState {
  return withVisibleBarCount(tab, viewport);
}

export function scrollTabViewportToStart(
  tab: ChartTabState,
  startIndex: number,
): ChartTabState {
  const span = Math.max(tab.viewport.endIndex - tab.viewport.startIndex, 1);
  const nextViewport = clampViewport(
    {
      startIndex,
      endIndex: startIndex + span,
    },
    tab.displayBars.length,
    5,
    tab.futureMarginMode,
  );
  return withVisibleBarCount(tab, nextViewport);
}

export function nudgeTabViewport(
  tab: ChartTabState,
  deltaBars: number,
): ChartTabState {
  const span = Math.max(tab.viewport.endIndex - tab.viewport.startIndex, 1);
  const nextViewport = clampViewport(
    {
      startIndex: tab.viewport.startIndex + deltaBars,
      endIndex: tab.viewport.startIndex + deltaBars + span,
    },
    tab.displayBars.length,
    5,
    tab.futureMarginMode,
  );
  return withVisibleBarCount(tab, nextViewport);
}

export function zoomTabViewportByFactor(
  tab: ChartTabState,
  factor: number,
  pivotIndex?: number,
): ChartTabState {
  const maxPivotIndex = Math.max(tab.displayBars.length - 1, 0);
  const nextPivotIndex =
    typeof pivotIndex === 'number' && Number.isFinite(pivotIndex)
      ? Math.max(0, Math.min(pivotIndex, maxPivotIndex))
      : (tab.viewport.startIndex + tab.viewport.endIndex) / 2;
  const nextViewport = zoomViewport(
    tab.viewport,
    nextPivotIndex,
    factor,
    tab.displayBars.length,
    tab.futureMarginMode,
  );
  return withVisibleBarCount(tab, nextViewport);
}

export function resetTabViewport(tab: ChartTabState): ChartTabState {
  const nextViewport = createDefaultViewport(
    tab.displayBars.length,
    tab.futureMarginMode,
  );
  return withVisibleBarCount(tab, nextViewport);
}

export function setTabIndicatorPaneHeight(
  tab: ChartTabState,
  height: number,
  paneId?: string | null,
): ChartTabState {
  const nextHeight = normalizeIndicatorPaneHeight(height);
  if (paneId) {
    return {
      ...tab,
      indicatorPaneHeights: {
        ...ensureIndicatorPaneHeights(
          tab.indicators,
          tab.indicatorPaneHeights,
          tab.indicatorPaneHeight,
        ),
        [paneId]: nextHeight,
      },
    };
  }

  const nextIndicatorPaneHeights = Object.fromEntries(
    getPaneIndicatorIds(tab.indicators).map((id) => [id, nextHeight]),
  ) as IndicatorPaneHeights;
  return {
    ...tab,
    indicatorPaneHeight: nextHeight,
    indicatorPaneHeights: nextIndicatorPaneHeights,
  };
}

/** The heights of several panes at once, as a drag of the line between two panes gives them. */
export function setTabIndicatorPaneHeights(tab: ChartTabState, heights: IndicatorPaneHeights): ChartTabState {
  return {
    ...tab,
    indicatorPaneHeights: ensureIndicatorPaneHeights(
      tab.indicators,
      { ...tab.indicatorPaneHeights, ...heights },
      tab.indicatorPaneHeight,
    ),
  };
}

export function resetTabIndicatorPaneHeights(tab: ChartTabState): ChartTabState {
  return {
    ...tab,
    indicatorPaneHeights: Object.fromEntries(
      getPaneIndicatorIds(tab.indicators).map((id) => [id, tab.indicatorPaneHeight]),
    ) as IndicatorPaneHeights,
  };
}

export function setTabIndicatorPaneCollapsed(
  tab: ChartTabState,
  paneId: string,
  collapsed?: boolean,
): ChartTabState {
  const paneIds = getPaneIndicatorIds(tab.indicators);
  if (!paneIds.includes(paneId)) {
    return tab;
  }

  const nextCollapsedIndicatorPanes = {
    ...pruneCollapsedIndicatorPanes(tab.indicators, tab.collapsedIndicatorPanes),
  };
  const shouldCollapse = collapsed ?? !nextCollapsedIndicatorPanes[paneId];
  if (shouldCollapse) {
    nextCollapsedIndicatorPanes[paneId] = true;
  } else {
    delete nextCollapsedIndicatorPanes[paneId];
  }

  return {
    ...tab,
    collapsedIndicatorPanes: nextCollapsedIndicatorPanes,
  };
}

export function setTabPaneScaleOverride(
  tab: ChartTabState,
  paneId: ChartPaneId,
  range: PaneScaleRange | null,
): ChartTabState {
  const nextPaneScaleOverrides = {
    ...prunePaneScaleOverrides(tab.indicators, tab.paneScaleOverrides),
  };
  if (!range) {
    delete nextPaneScaleOverrides[paneId];
  } else {
    nextPaneScaleOverrides[paneId] = range;
  }
  return {
    ...tab,
    paneScaleOverrides: nextPaneScaleOverrides,
  };
}

export function fitAllTabPanes(tab: ChartTabState): ChartTabState {
  return {
    ...tab,
    paneScaleOverrides: {},
  };
}

export function setTabLogScale(
  tab: ChartTabState,
  enabled: boolean,
): ChartTabState {
  return {
    ...tab,
    logScale: enabled,
  };
}

export function setTabShowVolume(
  tab: ChartTabState,
  show: boolean,
): ChartTabState {
  return {
    ...tab,
    showVolume: show,
  };
}

export function setTabInvertPriceScale(
  tab: ChartTabState,
  enabled: boolean,
): ChartTabState {
  return {
    ...tab,
    invertPriceScale: enabled,
  };
}

export function setTabShowValueLabels(
  tab: ChartTabState,
  show: boolean,
): ChartTabState {
  return {
    ...tab,
    showValueLabels: show,
    valueLabelSettings: setAllChartValueLabelVisibility(show, tab.valueLabelSettings),
  };
}

export function setTabValueLabelSettings(
  tab: ChartTabState,
  settings: Partial<ChartValueLabelSettings>,
): ChartTabState {
  const valueLabelSettings = normalizeChartValueLabelSettings({
    ...tab.valueLabelSettings,
    ...settings,
  });

  return {
    ...tab,
    showValueLabels: hasAnyChartValueLabels(valueLabelSettings),
    valueLabelSettings,
  };
}

export function setTabShowLeftAxis(
  tab: ChartTabState,
  show: boolean,
): ChartTabState {
  return {
    ...tab,
    showLeftAxis: show,
  };
}

export function setTabFutureMarginMode(
  tab: ChartTabState,
  mode: ChartTabState['futureMarginMode'],
): ChartTabState {
  const nextMode = normalizeFutureMarginMode(mode);
  if (tab.futureMarginMode === nextMode) {
    return tab;
  }

  const nextViewport =
    tab.displayBars.length > 0
      ? clampViewport(tab.viewport, tab.displayBars.length, 5, nextMode)
      : tab.viewport;
  return {
    ...tab,
    futureMarginMode: nextMode,
    viewport: nextViewport,
    visibleBarCount: Math.max(0, Math.round(nextViewport.endIndex - nextViewport.startIndex)),
  };
}

export function setTabHoverBar(
  tab: ChartTabState,
  bar: OHLCBar | null,
): ChartTabState {
  if (tab.hoverBar === bar) {
    return tab;
  }
  if (tab.hoverBar && bar && tab.hoverBar.date === bar.date && tab.hoverBar.close === bar.close) {
    return tab;
  }
  return {
    ...tab,
    hoverBar: bar,
  };
}

export function setTabVisibleBarCount(
  tab: ChartTabState,
  count: number,
): ChartTabState {
  return {
    ...tab,
    visibleBarCount: Math.max(0, Math.round(count)),
  };
}

export function addTabIndicator(
  tab: ChartTabState,
  kind: ChartIndicator['kind'],
): ChartTabState {
  const nextIndicators = addPaneIndicator(
    tab.indicators,
    withIndicatorDefault(createIndicatorFromKind(kind)),
  );
  return applyIndicatorState(tab, nextIndicators);
}

export function addTabIndicatorCatalog(
  tab: ChartTabState,
  catalogId: IndicatorCatalogId,
): ChartTabState {
  const nextIndicators = addPaneIndicator(
    tab.indicators,
    withIndicatorDefault(createIndicatorFromCatalogId(catalogId)),
  );
  return applyIndicatorState(tab, nextIndicators);
}

export function addTabCustomFormulaIndicator(
  tab: ChartTabState,
  draft: CustomFormulaIndicatorInput,
): ChartTabState {
  const nextIndicators = addPaneIndicator(
    tab.indicators,
    createCustomFormulaIndicator(draft),
  );
  return applyIndicatorState(tab, nextIndicators);
}

export function updateTabIndicator(
  tab: ChartTabState,
  indicator: OverlayIndicator,
): ChartTabState {
  const nextIndicators = tab.indicators.map((item) =>
    item.id === indicator.id ? indicator : item,
  );
  return applyIndicatorState(tab, nextIndicators);
}

export function removeTabIndicator(
  tab: ChartTabState,
  indicatorId: string,
): ChartTabState {
  const nextIndicators = tab.indicators.filter(
    (indicator) => indicator.id !== indicatorId,
  );
  const nextPaneScaleOverrides = {
    ...prunePaneScaleOverrides(nextIndicators, tab.paneScaleOverrides),
  };
  delete nextPaneScaleOverrides[indicatorId];
  return applyIndicatorState(tab, nextIndicators, nextPaneScaleOverrides);
}

export function clearTabIndicators(tab: ChartTabState): ChartTabState {
  return {
    ...tab,
    indicators: [],
    indicatorPaneHeights: {},
    collapsedIndicatorPanes: {},
    paneScaleOverrides: tab.paneScaleOverrides.price
      ? ({ price: tab.paneScaleOverrides.price } as PaneScaleOverrides)
      : {},
  };
}

export function moveTabIndicatorPane(
  tab: ChartTabState,
  indicatorId: string,
  direction: 'up' | 'down',
): ChartTabState {
  const nextIndicators = movePaneIndicator(tab.indicators, indicatorId, direction,
    (indicator) => isIndicatorOnChart(indicator, tab.timeframe));
  if (nextIndicators === tab.indicators) {
    return tab;
  }
  return applyIndicatorState(tab, nextIndicators);
}

export function selectTabDrawing(
  tab: ChartTabState,
  drawingId: string | null,
): ChartTabState {
  return {
    ...tab,
    selectedDrawingId: drawingId,
  };
}

export function addTabDrawing(
  tab: ChartTabState,
  drawing: ChartDrawing,
): ChartTabState {
  const drawings = [...tab.drawings, drawing];
  return {
    ...tab,
    drawings,
    drawingScopes: setScopedDrawings(tab.drawingScopes, tab.instrument, drawings),
    selectedDrawingId: drawing.id,
  };
}

export function updateTabDrawing(
  tab: ChartTabState,
  drawing: ChartDrawing,
): ChartTabState {
  const drawings = tab.drawings.map((item) => (item.id === drawing.id ? drawing : item));
  return {
    ...tab,
    drawings,
    drawingScopes: setScopedDrawings(tab.drawingScopes, tab.instrument, drawings),
    selectedDrawingId: drawing.id,
  };
}

export function toggleTabDrawingLock(
  tab: ChartTabState,
  drawingId?: string | null,
): ChartTabState {
  const targetId = drawingId ?? tab.selectedDrawingId;
  if (!targetId) {
    return tab;
  }

  const drawings = tab.drawings.map((drawing) =>
    drawing.id === targetId
      ? {
          ...drawing,
          locked: !drawing.locked,
        }
      : drawing,
  );
  return {
    ...tab,
    drawings,
    drawingScopes: setScopedDrawings(tab.drawingScopes, tab.instrument, drawings),
    selectedDrawingId: targetId,
  };
}

/** Takes off the selected drawing. Nothing is selected after it, so Delete pressed twice, or held, takes off one. */
export function deleteSelectedTabDrawing(tab: ChartTabState): ChartTabState {
  if (!tab.selectedDrawingId) {
    return tab;
  }

  const selected = tab.drawings.find((drawing) => drawing.id === tab.selectedDrawingId);
  if (!selected || selected.locked) {
    return tab;
  }

  const drawings = tab.drawings.filter(
    (drawing) => drawing.id !== tab.selectedDrawingId,
  );
  return {
    ...tab,
    drawings,
    drawingScopes: setScopedDrawings(tab.drawingScopes, tab.instrument, drawings),
    selectedDrawingId: null,
  };
}

/** The tab with another list of drawings. A drawing that is gone or hidden is no longer selected. */
function withDrawings(tab: ChartTabState, drawings: ChartDrawing[]): ChartTabState {
  const selected = drawings.find((drawing) => drawing.id === tab.selectedDrawingId);
  return {
    ...tab,
    drawings,
    drawingScopes: setScopedDrawings(tab.drawingScopes, tab.instrument, drawings),
    selectedDrawingId: selected && !isDrawingSwitchedOff(selected) ? selected.id : null,
  };
}

/** Deletes one drawing, selected or not. A locked one stays. */
export function deleteTabDrawing(tab: ChartTabState, drawingId: string): ChartTabState {
  const drawings = tab.drawings.filter((drawing) => drawing.id !== drawingId || drawing.locked);
  return drawings.length === tab.drawings.length ? tab : withDrawings(tab, drawings);
}

function switchDrawing(drawing: ChartDrawing, isShown: boolean): ChartDrawing {
  return isDrawingSwitchedOff(drawing) !== isShown ? drawing : { ...drawing, visibility: { ...drawing.visibility, visible: isShown } };
}

/** Shows or hides one drawing, or every drawing of the chart when no id is given. */
export function setTabDrawingsVisible(tab: ChartTabState, isShown: boolean, drawingId?: string): ChartTabState {
  const drawings = tab.drawings.map((drawing) =>
    drawingId === undefined || drawing.id === drawingId ? switchDrawing(drawing, isShown) : drawing);
  return drawings.every((drawing, index) => drawing === tab.drawings[index]) ? tab : withDrawings(tab, drawings);
}

export function setTabDrawingsLocked(tab: ChartTabState, isLocked: boolean): ChartTabState {
  if (tab.drawings.every((drawing) => Boolean(drawing.locked) === isLocked)) return tab;
  return withDrawings(tab, tab.drawings.map((drawing) =>
    Boolean(drawing.locked) === isLocked ? drawing : { ...drawing, locked: isLocked }));
}

/** The drawings are painted in the order of the list, so the last one lies in front. */
export function orderTabDrawing(tab: ChartTabState, drawingId: string, place: 'front' | 'back'): ChartTabState {
  const drawing = tab.drawings.find((item) => item.id === drawingId);
  const at = place === 'front' ? tab.drawings.length - 1 : 0;
  if (!drawing || tab.drawings[at] === drawing) return tab;
  const others = tab.drawings.filter((item) => item !== drawing);
  return withDrawings(tab, place === 'front' ? [...others, drawing] : [drawing, ...others]);
}

export function clearTabDrawings(tab: ChartTabState): ChartTabState {
  const drawings = tab.drawings.filter((drawing) => drawing.locked);
  return {
    ...tab,
    drawings,
    drawingScopes: setScopedDrawings(tab.drawingScopes, tab.instrument, drawings),
    selectedDrawingId: drawings.some((drawing) => drawing.id === tab.selectedDrawingId)
      ? tab.selectedDrawingId
      : null,
  };
}
