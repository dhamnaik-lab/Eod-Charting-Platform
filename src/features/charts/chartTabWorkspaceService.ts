import { DEFAULT_INDICATOR_PANE_HEIGHT } from '@/features/charts/chartIndicatorPaneService';
import type { ChartTabState } from '@/store/chartStoreTypes';
import {
  DEFAULT_RENKO_BRICK_SIZE,
  DEFAULT_RENKO_SETTINGS,
} from '@/features/charts/chartTypeTransformService';
import { DEFAULT_CHART_VALUE_LABEL_SETTINGS } from '@/engine/valueLabelSettings';
import { DEFAULT_CHART_VISUAL_SETTINGS } from '@/engine/types';
import { areDrawingsShared, belongsToSymbol } from '@/features/drawings/symbolDrawings';

export interface ChartWorkspaceState {
  chartTabs: ChartTabState[];
  activeChartTabId: string;
}

export function createBlankChartTab(index: number): ChartTabState {
  return {
    id: crypto.randomUUID(),
    title: `Chart ${index}`,
    instrument: null,
    instrumentMeta: null,
    requestedInstrument: null,
    rawBars: [],
    displayBars: [],
    events: [],
    compareOverlays: [],
    timeframe: 'D',
    chartType: 'candles',
    renkoBrickSize: DEFAULT_RENKO_BRICK_SIZE,
    renkoSettings: DEFAULT_RENKO_SETTINGS,
    visualSettings: DEFAULT_CHART_VISUAL_SETTINGS,
    viewport: { startIndex: 0, endIndex: 0 },
    hoverBar: null,
    visibleBarCount: 0,
    indicators: [],
    drawings: [],
    drawingScopes: {},
    selectedDrawingId: null,
    indicatorPaneHeight: DEFAULT_INDICATOR_PANE_HEIGHT,
    indicatorPaneHeights: {},
    collapsedIndicatorPanes: {},
    paneScaleOverrides: {},
    logScale: false,
    showVolume: true,
    invertPriceScale: false,
    showValueLabels: true,
    valueLabelSettings: DEFAULT_CHART_VALUE_LABEL_SETTINGS,
    showLeftAxis: false,
    futureMarginMode: 'normal',
    loadedAdjusted: null,
    loadedDividendAdjusted: null,
    loadedRightsAdjusted: null,
    sheets: [],
    activeSheetId: null,
    layoutMode: 'single',
  };
}

export function createChartWorkspace(): ChartWorkspaceState {
  const firstTab = createBlankChartTab(1);
  return {
    chartTabs: [firstTab],
    activeChartTabId: firstTab.id,
  };
}

/** UX-10: the new tab starts on the given time frame, that of the chart shown before. */
export function createChartTabWorkspaceState(
  chartTabs: ChartTabState[],
  timeframe: ChartTabState['timeframe'] = 'D',
): ChartWorkspaceState {
  const nextTab = { ...createBlankChartTab(chartTabs.length + 1), timeframe };
  return {
    chartTabs: [...chartTabs, nextTab],
    activeChartTabId: nextTab.id,
  };
}

/**
 * The minute bars that a copy takes over. A read that is still running belongs to the original and
 * never reaches the copy, so the copy must not wait for it: it reads its bars itself.
 */
function copyableIntraday(intraday: ChartTabState['intraday']): ChartTabState['intraday'] {
  if (!intraday || intraday.status === 'loading') return null;
  return intraday.loadingOlder ? { ...intraday, loadingOlder: false } : intraday;
}

/** What a chart, and each chart of a sheet saved with it, holds of its drawings. */
type DrawingsHolder = Partial<Pick<ChartTabState, 'drawings' | 'drawingScopes' | 'selectedDrawingId' | 'sheets'>>;

/**
 * Gives the drawings of a copy ids of their own, the same new id wherever a drawing is held: on the
 * chart, under its symbol and in its sheets. With the old ids, a line moved on the copy would move
 * the alert of the original.
 */
function renewDrawingIds<T extends DrawingsHolder>(holder: T, newIds: Map<string, string>): T {
  // H-21: while all charts of a symbol show the same drawings, those of the copy are the same ones.
  const areShared = areDrawingsShared();
  const newIdOf = (id: string): string => {
    const known = newIds.get(id);
    if (known) return known;
    const created = crypto.randomUUID();
    newIds.set(id, created);
    return created;
  };
  const renew = <D extends { id: string; paneId?: string }>(drawings: readonly D[]): D[] =>
    drawings.map((drawing) => (areShared && belongsToSymbol(drawing) ? drawing : { ...drawing, id: newIdOf(drawing.id) }));
  return {
    ...holder,
    ...(holder.drawings ? { drawings: renew(holder.drawings) } : {}),
    ...(holder.drawingScopes
      ? { drawingScopes: Object.fromEntries(Object.entries(holder.drawingScopes).map(([key, drawings]) => [key, renew(drawings)])) }
      : {}),
    // Something else can be selected, such as a Scanner result, which has an id of its own.
    ...(holder.selectedDrawingId ? { selectedDrawingId: newIds.get(holder.selectedDrawingId) ?? holder.selectedDrawingId } : {}),
    ...(holder.sheets
      ? {
          sheets: holder.sheets.map((sheet) => ({
            ...sheet,
            workspace: { ...sheet.workspace, chartTabs: sheet.workspace.chartTabs.map((chart) => renewDrawingIds(chart, newIds)) },
          })),
        }
      : {}),
  };
}

/** A copy of a chart with an id of its own, and with drawings of its own. */
export function copyChartTab(sourceTab: ChartTabState): ChartTabState {
  return {
    // Undo on the copy must not take back what was done on the original.
    ...renewDrawingIds(
      structuredClone({ ...sourceTab, history: undefined, intraday: copyableIntraday(sourceTab.intraday) }),
      new Map(),
    ),
    id: crypto.randomUUID(),
    title: sourceTab.title,
  };
}

export function duplicateChartTabWorkspaceState(
  chartTabs: ChartTabState[],
  tabId: string,
): ChartWorkspaceState | null {
  const sourceIndex = chartTabs.findIndex((tab) => tab.id === tabId);
  if (sourceIndex < 0) {
    return null;
  }

  const sourceTab = chartTabs[sourceIndex];
  const duplicateTab = copyChartTab(sourceTab);

  const nextTabs = [...chartTabs];
  nextTabs.splice(sourceIndex + 1, 0, duplicateTab);

  return {
    chartTabs: nextTabs,
    activeChartTabId: duplicateTab.id,
  };
}

/** The tabs with one moved to another place, or null when nothing changes. */
export function moveChartTabInList<T extends { id: string }>(tabs: readonly T[], tabId: string, toIndex: number): T[] | null {
  const from = tabs.findIndex((tab) => tab.id === tabId);
  const to = Math.max(0, Math.min(tabs.length - 1, Math.trunc(toIndex)));
  if (from < 0 || from === to || !Number.isFinite(toIndex)) return null;
  const next = [...tabs];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}

export function buildActivateChartTabState(
  state: ChartWorkspaceState,
  tabId: string,
): Pick<ChartWorkspaceState, 'activeChartTabId'> | null {
  if (!state.chartTabs.some((tab) => tab.id === tabId)) {
    return null;
  }

  return { activeChartTabId: tabId };
}

export function buildCloseChartTabState(
  state: ChartWorkspaceState,
  tabId: string,
): ChartWorkspaceState {
  if (state.chartTabs.length <= 1) {
    return state;
  }

  const index = state.chartTabs.findIndex((tab) => tab.id === tabId);
  if (index === -1) {
    return state;
  }

  const nextTabs = state.chartTabs.filter((tab) => tab.id !== tabId);
  const nextActiveTabId =
    state.activeChartTabId === tabId
      ? nextTabs[Math.max(index - 1, 0)]?.id ?? nextTabs[0].id
      : state.activeChartTabId;

  return {
    chartTabs: nextTabs,
    activeChartTabId: nextActiveTabId,
  };
}

export function buildCloseOtherChartTabsState(
  state: ChartWorkspaceState,
  tabId: string,
): ChartWorkspaceState {
  const target = state.chartTabs.find((tab) => tab.id === tabId);
  if (!target || state.chartTabs.length <= 1) {
    return state;
  }

  return {
    chartTabs: [target],
    activeChartTabId: target.id,
  };
}

export function buildCloseChartTabsToRightState(
  state: ChartWorkspaceState,
  tabId: string,
): ChartWorkspaceState {
  const index = state.chartTabs.findIndex((tab) => tab.id === tabId);
  if (index < 0 || index >= state.chartTabs.length - 1) {
    return state;
  }

  const nextTabs = state.chartTabs.slice(0, index + 1);
  const activeStillPresent = nextTabs.some((tab) => tab.id === state.activeChartTabId);
  return {
    chartTabs: nextTabs,
    activeChartTabId: activeStillPresent ? state.activeChartTabId : state.chartTabs[index].id,
  };
}

export function buildResetChartTabState(
  state: ChartWorkspaceState,
  tabId: string,
): ChartWorkspaceState {
  const index = state.chartTabs.findIndex((tab) => tab.id === tabId);
  if (index < 0) {
    return state;
  }

  const resetTab: ChartTabState = {
    ...createBlankChartTab(index + 1),
    layoutMode: state.chartTabs[index].layoutMode,
  };
  const nextTabs = state.chartTabs.map((tab, tabIndex) => (tabIndex === index ? resetTab : tab));
  return {
    chartTabs: nextTabs,
    activeChartTabId: state.activeChartTabId === tabId ? resetTab.id : state.activeChartTabId,
  };
}

/** The price adjustments selected in the app, or the ones a set of bars was loaded with. */
export interface PriceMode {
  adjusted: boolean;
  includeDividendAdjustments: boolean;
  includeRightsAdjustments: boolean;
}

/** Dividend and rights choices only change adjusted prices, so they are ignored in raw mode. */
export function isSamePriceMode(loaded: PriceMode, wanted: PriceMode): boolean {
  return loaded.adjusted === wanted.adjusted
    && (!wanted.adjusted
      || (loaded.includeDividendAdjustments === wanted.includeDividendAdjustments
        && loaded.includeRightsAdjustments === wanted.includeRightsAdjustments));
}

/**
 * The first open tab holding daily bars for the symbol in the wanted price mode. A tab without a
 * recorded mode still counts: it is showing a preview of the current mode, or was only marked for a refresh.
 */
export function findTabWithDailyBars(
  tabs: readonly ChartTabState[],
  exchange: string,
  symbol: string,
  mode: PriceMode,
): ChartTabState | null {
  const wantedSymbol = symbol.trim().toUpperCase();
  const wantedExchange = exchange.trim().toUpperCase();
  return tabs.find((tab) =>
    !tab.intraday
    && tab.rawBars.length > 0
    && tab.instrument?.symbol.toUpperCase() === wantedSymbol
    && tab.instrument.exchange.toUpperCase() === wantedExchange
    && (tab.loadedAdjusted === null || isSamePriceMode({
      adjusted: tab.loadedAdjusted,
      includeDividendAdjustments: tab.loadedDividendAdjusted ?? false,
      includeRightsAdjustments: tab.loadedRightsAdjusted ?? false,
    }, mode))) ?? null;
}

export function shouldHydrateChartTab(
  tab: ChartTabState | null | undefined,
  adjustedMode: boolean,
  includeDividendAdjustments: boolean,
  includeRightsAdjustments: boolean,
): boolean {
  if (!tab || !(tab.requestedInstrument ?? tab.instrument)) {
    return false;
  }

  return (
    tab.rawBars.length === 0 ||
    tab.loadedAdjusted !== adjustedMode ||
    (adjustedMode &&
      (
        tab.loadedDividendAdjusted !== includeDividendAdjustments ||
        tab.loadedRightsAdjusted !== includeRightsAdjustments
      )) ||
    tab.compareOverlays.some((overlay) => overlay.rawBars.length === 0)
  );
}
