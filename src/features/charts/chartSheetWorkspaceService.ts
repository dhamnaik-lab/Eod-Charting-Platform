import { remapViewportAcrossTimeframe } from '@/features/charts/chartDataUtils';
import { normalizePersistedViewport } from '@/features/charts/chartInstrumentHydrationService';
import { withBarsOfHeldData } from '@/features/charts/chartIntradayBarsService';
import { createChartCompareOverlay, isSameInstrumentKey } from '@/features/charts/compareOverlayService';
import { withDrawingsOnPrices } from '@/features/charts/chartDrawingPrices';
import { DEFAULT_INDICATOR_PANE_HEIGHT } from '@/features/charts/chartIndicatorPaneService';
import {
  DEFAULT_RENKO_BRICK_SIZE,
  DEFAULT_RENKO_SETTINGS,
  normalizeChartType,
  normalizeRenkoBrickSize,
  normalizeRenkoSettings,
} from '@/features/charts/chartTypeTransformService';
import { createBlankChartTab, createChartWorkspace, type ChartWorkspaceState } from '@/features/charts/chartTabWorkspaceService';
import {
  DEFAULT_CHART_VISUAL_SETTINGS,
  normalizeChartVisualSettings,
  type FutureMarginMode,
} from '@/engine/types';
import {
  buildWorkspaceFromPersisted,
  getPrimarySheetContent,
  serializeWorkspaceState,
  type PersistedChartContent,
  type PersistedChartWorkspace,
  type PersistedSheetWorkspace,
} from '@/features/workspace/workspacePersistence';
import type { ChartTabState, LayoutMode, Sheet } from '@/store/chartStoreTypes';
import {
  DEFAULT_CHART_VALUE_LABEL_SETTINGS,
  normalizeChartValueLabelSettings,
} from '@/engine/valueLabelSettings';
import { getScopedDrawings, setScopedDrawings } from '@/features/charts/drawingScopeService';
import { drawingRemapOptionsForExchange, remapDrawingsAcrossTimeframe } from '@/features/charts/drawingTimeframeAnchorService';
import { withSharedDrawings } from '@/features/drawings/symbolDrawings';

export interface ChartTabStateFromPersistedOptions {
  id?: string;
  sheets?: Sheet[];
  activeSheetId?: string | null;
  layoutMode?: LayoutMode;
}

export interface LoadSheetStateResult extends ChartWorkspaceState {
  shouldHydrate: boolean;
}

function getLegacyRenkoBrickSizeForSettings(chartType: PersistedChartContent['chartType'], value: unknown): unknown {
  return normalizeChartType(chartType) === 'renko' ? value : undefined;
}

export function normalizeFutureMarginMode(mode: unknown): FutureMarginMode {
  return mode === 'tight' || mode === 'wide' ? mode : 'normal';
}

export function serializePersistedSheetWorkspace(tab: ChartTabState): PersistedSheetWorkspace {
  const serialized = serializeWorkspaceState({
    chartTabs: [tab],
    activeChartTabId: tab.id,
  });
  // A sheet holds the chart alone. The saved chart also names its sheets; kept here, each sheet
  // would hold every other sheet, and the saved text would grow with each switch of sheet.
  const { sheets: _sheets, activeSheetId: _activeSheetId, layoutMode: _layoutMode, ...content } = serialized.chartTabs[0];

  return {
    version: 1,
    activeChartTabId: tab.id,
    chartTabs: [content],
    layoutMode: tab.layoutMode,
  };
}

/**
 * A chart always shows a sheet. A chart without stored sheets shows its first sheet, "1". Nothing
 * is stored for that sheet until a second one is made or it gets a name of its own, so a chart
 * that never has a second sheet is saved as it always was.
 */
export const FIRST_SHEET_ID = 'first-sheet';
export const FIRST_SHEET_NAME = '1';

/** A sheet as the strip under a chart shows it. */
export type ShownSheet = Pick<Sheet, 'id' | 'name'>;

export interface ShownSheets {
  sheets: readonly ShownSheet[];
  /** The sheet the chart shows. Null only for a chart saved by an older version with sheets and none active. */
  activeSheetId: string | null;
  /** False for the only sheet: a chart always shows one. */
  canDelete: boolean;
}

/** The sheets of a chart as the strip shows them: the stored ones, or the first sheet alone. */
export function shownSheets(tab: Pick<ChartTabState, 'sheets' | 'activeSheetId'>): ShownSheets {
  if (tab.sheets.length === 0) {
    return { sheets: [{ id: FIRST_SHEET_ID, name: FIRST_SHEET_NAME }], activeSheetId: FIRST_SHEET_ID, canDelete: false };
  }
  return { sheets: tab.sheets, activeSheetId: tab.activeSheetId, canDelete: tab.sheets.length > 1 };
}

/** The lowest number that no sheet has as its name, and that is not the name `taken`. */
function freeSheetNumberName(sheets: readonly Sheet[], taken: string): string {
  const used = new Set([...sheets.map((sheet) => sheet.name.trim()), taken.trim()]);
  let number = 1;
  while (used.has(`${number}`)) number += 1;
  return `${number}`;
}

/**
 * The sheets of a chart with what the chart shows put away, before another sheet takes its place.
 * It goes into the active sheet. With no active sheet it goes into a new sheet of its own, under
 * the lowest free number: that is the first sheet, "1", of a chart without stored sheets, and what
 * was left on a chart that an older version saved with sheets and none active. `takenName` is a
 * name the new sheet must not get.
 */
function sheetsWithChartPutAway(tab: ChartTabState, createdAt: string, takenName = ''): Sheet[] {
  const workspace = serializePersistedSheetWorkspace(tab);
  if (tab.sheets.some((sheet) => sheet.id === tab.activeSheetId)) {
    return tab.sheets.map((sheet) => (sheet.id === tab.activeSheetId ? { ...sheet, workspace } : sheet));
  }
  return [
    ...tab.sheets,
    { id: crypto.randomUUID(), name: freeSheetNumberName(tab.sheets, takenName), createdAt, workspace },
  ];
}

export function createPlainCandleSheetContent(tab: ChartTabState): PersistedChartContent {
  return {
    id: tab.id,
    title: tab.title,
    instrument: tab.instrument,
    compareOverlays: [],
    timeframe: tab.timeframe,
    chartType: 'candles',
    renkoBrickSize: DEFAULT_RENKO_BRICK_SIZE,
    renkoSettings: DEFAULT_RENKO_SETTINGS,
    visualSettings: DEFAULT_CHART_VISUAL_SETTINGS,
    viewport: { ...tab.viewport },
    indicators: [],
    drawings: [],
    drawingScopes: {},
    indicatorPaneHeight: DEFAULT_INDICATOR_PANE_HEIGHT,
    indicatorPaneHeights: {},
    collapsedIndicatorPanes: {},
    paneScaleOverrides: {},
    logScale: false,
    showVolume: true,
    invertPriceScale: false,
    showValueLabels: true,
    valueLabelSettings: DEFAULT_CHART_VALUE_LABEL_SETTINGS,
    showLeftAxis: tab.showLeftAxis ?? false,
    futureMarginMode: tab.futureMarginMode,
  };
}

export function createPlainCandleSheetWorkspace(tab: ChartTabState): PersistedSheetWorkspace {
  const content = createPlainCandleSheetContent(tab);
  return {
    version: 1,
    activeChartTabId: content.id,
    chartTabs: [content],
    layoutMode: 'single',
  };
}

/** What a chart shows after its chart type became candles. The bars of every type but these two are those of candles. */
function asPlainCandles(tab: ChartTabState): ChartTabState {
  if (tab.chartType !== 'renko' && tab.chartType !== 'heikinAshi') return { ...tab, chartType: 'candles' };
  const candles = withBarsOfHeldData({ ...tab, chartType: 'candles' });
  // Each bar has one Heikin Ashi bar. Bricks have places of their own, so the view goes to the same dates.
  return tab.chartType === 'renko'
    ? withViewport(candles, remapViewportAcrossTimeframe(tab.viewport, tab.displayBars, candles.displayBars, tab.futureMarginMode))
    : candles;
}

function withViewport(tab: ChartTabState, viewport: ChartTabState['viewport']): ChartTabState {
  return { ...tab, viewport, visibleBarCount: Math.max(0, Math.round(viewport.endIndex - viewport.startIndex)) };
}

export function applyPlainCandleSheetToTab(tab: ChartTabState, sheet: Sheet): ChartTabState {
  return {
    ...asPlainCandles(tab),
    compareOverlays: [],
    renkoBrickSize: DEFAULT_RENKO_BRICK_SIZE,
    renkoSettings: DEFAULT_RENKO_SETTINGS,
    visualSettings: DEFAULT_CHART_VISUAL_SETTINGS,
    hoverBar: null,
    indicators: [],
    drawings: [],
    drawingScopes: {},
    selectedDrawingId: null,
    // The steps belong to the drawings of the sheet that was just saved.
    history: undefined,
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
    sheets: [...tab.sheets, sheet],
    activeSheetId: sheet.id,
    layoutMode: 'single',
  };
}

export function createChartTabStateFromPersistedContent(
  persistedTab: PersistedChartContent,
  index: number,
  options?: ChartTabStateFromPersistedOptions,
): ChartTabState {
  const chartType = normalizeChartType(persistedTab.chartType);
  const legacyRenkoBrickSize = getLegacyRenkoBrickSizeForSettings(chartType, persistedTab.renkoBrickSize);

  return {
    ...createBlankChartTab(index + 1),
    id: options?.id ?? persistedTab.id,
    title: persistedTab.instrument
      ? `${persistedTab.instrument.exchange}:${persistedTab.instrument.symbol}`
      : persistedTab.title,
    instrument: persistedTab.instrument,
    requestedInstrument: persistedTab.instrument,
    compareOverlays: (persistedTab.compareOverlays ?? []).map((overlay) =>
      createChartCompareOverlay(
        overlay,
        persistedTab.timeframe,
        chartType,
        normalizeRenkoBrickSize(persistedTab.renkoBrickSize),
        normalizeRenkoSettings(persistedTab.renkoSettings, legacyRenkoBrickSize),
      ),
    ),
    timeframe: persistedTab.timeframe,
    chartType,
    renkoBrickSize: normalizeRenkoBrickSize(persistedTab.renkoBrickSize),
    renkoSettings: normalizeRenkoSettings(persistedTab.renkoSettings, legacyRenkoBrickSize),
    visualSettings: normalizeChartVisualSettings(persistedTab.visualSettings),
    viewport: persistedTab.viewport,
    visibleBarCount: Math.max(0, Math.round(persistedTab.viewport.endIndex - persistedTab.viewport.startIndex)),
    indicators: persistedTab.indicators,
    drawings: persistedTab.drawings,
    drawingScopes: persistedTab.drawingScopes ?? {},
    indicatorPaneHeight: persistedTab.indicatorPaneHeight,
    indicatorPaneHeights: persistedTab.indicatorPaneHeights ?? {},
    collapsedIndicatorPanes: persistedTab.collapsedIndicatorPanes ?? {},
    paneScaleOverrides: persistedTab.paneScaleOverrides ?? {},
    logScale: persistedTab.logScale ?? false,
    showVolume: persistedTab.showVolume !== false,
    invertPriceScale: persistedTab.invertPriceScale === true,
    showValueLabels: persistedTab.showValueLabels !== false,
    valueLabelSettings: normalizeChartValueLabelSettings(
      persistedTab.valueLabelSettings,
      persistedTab.showValueLabels !== false,
    ),
    showLeftAxis: persistedTab.showLeftAxis === true,
    futureMarginMode: normalizeFutureMarginMode(persistedTab.futureMarginMode),
    sheets: options?.sheets ?? [],
    activeSheetId: options?.activeSheetId ?? null,
    layoutMode: options?.layoutMode ?? 'single',
  };
}

export function restoreWorkspaceState(
  persisted: PersistedChartWorkspace | null,
): ChartWorkspaceState {
  return (
    buildWorkspaceFromPersisted<ChartTabState>(
      persisted,
      (persistedTab, index) =>
        createChartTabStateFromPersistedContent(persistedTab, index, {
          sheets: persistedTab.sheets,
          activeSheetId: persistedTab.activeSheetId,
          layoutMode: persistedTab.layoutMode,
        }),
    ) ?? createChartWorkspace()
  );
}

export function buildSaveCurrentAsSheetState(
  chartTabs: ChartTabState[],
  tabId: string,
  name: string,
): ChartWorkspaceState | null {
  const tabIndex = chartTabs.findIndex((tab) => tab.id === tabId);
  if (tabIndex === -1) {
    return null;
  }

  const targetTab = chartTabs[tabIndex];
  const createdAt = new Date().toISOString();
  // What the chart shows is put away before the new sheet takes its place. Without this,
  // drawings and settings changed since the last sheet switch are lost from the old sheet.
  const committedSheets = sheetsWithChartPutAway(targetTab, createdAt, name);
  const committedTab = { ...targetTab, sheets: committedSheets };
  const workspace = createPlainCandleSheetWorkspace(committedTab);
  const sheet: Sheet = {
    id: crypto.randomUUID(),
    name,
    createdAt,
    workspace,
  };

  return {
    chartTabs: chartTabs.map((tab, index) =>
      index === tabIndex ? withSharedDrawings(applyPlainCandleSheetToTab(committedTab, sheet)) : tab,
    ),
    activeChartTabId: tabId,
  };
}

export function buildLoadSheetState(
  chartTabs: ChartTabState[],
  tabId: string,
  sheetId: string,
): LoadSheetStateResult | null {
  const tabIndex = chartTabs.findIndex((tab) => tab.id === tabId);
  if (tabIndex === -1) {
    return null;
  }

  const targetTab = chartTabs[tabIndex];
  // The sheet that is shown, and the first sheet of a chart without stored sheets: there is nothing to load.
  if (sheetId === targetTab.activeSheetId || !targetTab.sheets.some((candidate) => candidate.id === sheetId)) {
    return null;
  }

  // COMMIT CURRENT STATE BEFORE SWITCHING
  // This ensures indicators/drawings/layout changes are not lost when switching away.
  const updatedSheets = sheetsWithChartPutAway(targetTab, new Date().toISOString());
  const sheet = updatedSheets.find((candidate) => candidate.id === sheetId)!;
  return showSheetOnChart(chartTabs, tabIndex, updatedSheets, sheet);
}

/** The chart with the bars of its time frame and chart type, and its drawings and view on them. */
function withBarsOfSheet(tab: ChartTabState, barsBefore: number): ChartTabState {
  const made = withBarsOfHeldData(tab);
  const { displayBars, instrument, timeframe } = made;
  // Without bars the drawings find their places when the bars are read.
  const drawings = remapDrawingsAcrossTimeframe(
    made.drawings, displayBars, displayBars, drawingRemapOptionsForExchange(instrument?.exchange, timeframe),
  );
  const placed = { ...made, drawings, drawingScopes: setScopedDrawings(made.drawingScopes, instrument, drawings) };
  // The view stays too, for the read to go by.
  return displayBars.length === 0
    ? placed
    : withViewport(placed, normalizePersistedViewport(made.viewport, displayBars.length, made.futureMarginMode, barsBefore));
}

/**
 * Puts a sheet on its chart in place of what the chart shows. What the chart shows is not put
 * away here; the caller does that first, or means it to go, as Delete does.
 */
function showSheetOnChart(
  chartTabs: ChartTabState[],
  tabIndex: number,
  updatedSheets: Sheet[],
  sheet: Sheet,
): LoadSheetStateResult | null {
  const targetTab = chartTabs[tabIndex];
  const tabId = targetTab.id;
  const sheetId = sheet.id;

  const primaryChart = getPrimarySheetContent(sheet.workspace);
  if (!primaryChart) {
    return null;
  }

  const nextTab = createChartTabStateFromPersistedContent(primaryChart, tabIndex, {
    id: targetTab.id,
    sheets: updatedSheets,
    activeSheetId: sheetId,
    layoutMode: sheet.workspace.layoutMode,
  });

  // Preserve the current tab's symbol identity. Sheets are layout/indicator contexts only.
  nextTab.title = targetTab.title;
  nextTab.instrument = targetTab.instrument;
  nextTab.requestedInstrument = targetTab.requestedInstrument;
  nextTab.instrumentMeta = targetTab.instrumentMeta;
  nextTab.loadedAdjusted = targetTab.loadedAdjusted;
  nextTab.loadedDividendAdjusted = targetTab.loadedDividendAdjusted;
  nextTab.loadedRightsAdjusted = targetTab.loadedRightsAdjusted;
  nextTab.drawings = getScopedDrawings(nextTab.drawingScopes, targetTab.instrument);
  nextTab.selectedDrawingId = null;
  // A price scale set by hand fits the symbol it was set for. On another one the candles can be out of view.
  if (nextTab.paneScaleOverrides.price && !isSameInstrumentKey(primaryChart.instrument, targetTab.instrument)) {
    const { price: _otherSymbol, ...otherPanes } = nextTab.paneScaleOverrides;
    nextTab.paneScaleOverrides = otherPanes;
  }

  // Always preserve current tab's data arrays from targetTab.
  // This prevents target sheet's old symbol data from appearing while we wait for rehydration.
  nextTab.rawBars = targetTab.rawBars;
  // IEOD-01 I6: the intraday bars are the symbol's too; they are keyed by time frame.
  nextTab.intraday = targetTab.intraday;
  nextTab.liveDay = targetTab.liveDay;
  nextTab.displayBars = targetTab.displayBars;
  nextTab.events = targetTab.events;
  nextTab.priceFactors = targetTab.priceFactors;

  // Check if current data is compatible with target sheet's chart settings.
  const isDataCompatible =
    nextTab.timeframe === targetTab.timeframe &&
    nextTab.chartType === targetTab.chartType &&
    JSON.stringify(nextTab.renkoSettings) === JSON.stringify(targetTab.renkoSettings);

  const currentViewportSpan = Math.round(targetTab.viewport.endIndex - targetTab.viewport.startIndex);
  const hasMeaningfulCurrentViewport =
    Number.isFinite(targetTab.viewport.startIndex) &&
    Number.isFinite(targetTab.viewport.endIndex) &&
    currentViewportSpan > 0;

  if (hasMeaningfulCurrentViewport) {
    // Sheets are primarily used for switching indicator layouts and drawing contexts.
    // To provide a seamless AmiBroker-like experience, we preserve the current viewport,
    // visible bar count, and future margin mode across sheet switches so the user doesn't lose their place.
    nextTab.viewport = { ...targetTab.viewport };
    nextTab.visibleBarCount =
      targetTab.visibleBarCount > 0 ? targetTab.visibleBarCount : currentViewportSpan;
    nextTab.futureMarginMode = targetTab.futureMarginMode;
  }

  // The read asked for below leaves an intraday chart as it is, so the bars of the sheet are made here.
  const shownTab = isDataCompatible ? nextTab : withBarsOfSheet(nextTab, targetTab.displayBars.length);

  return {
    chartTabs: chartTabs.map((tab, index) => (index === tabIndex ? withDrawingsOnPrices(withSharedDrawings(shownTab)) : tab)),
    activeChartTabId: tabId,
    // A sheet is saved with its compare symbols, but without their bars.
    shouldHydrate: Boolean(nextTab.instrument) && (!isDataCompatible || nextTab.compareOverlays.length > 0),
  };
}

/**
 * Deletes a sheet. Null when nothing changes: the last sheet of a chart stays, because a chart
 * always shows a sheet. When the deleted sheet is the one shown, what the chart shows goes with
 * it, and the sheet before it is shown, else the one after it.
 */
export function buildDeleteSheetState(
  chartTabs: ChartTabState[],
  tabId: string,
  sheetId: string,
): LoadSheetStateResult | null {
  const tabIndex = chartTabs.findIndex((tab) => tab.id === tabId);
  if (tabIndex === -1) {
    return null;
  }

  const targetTab = chartTabs[tabIndex];
  const sheetIndex = targetTab.sheets.findIndex((sheet) => sheet.id === sheetId);
  if (sheetIndex === -1 || targetTab.sheets.length <= 1) {
    return null;
  }

  const sheets = targetTab.sheets.filter((sheet) => sheet.id !== sheetId);
  if (targetTab.activeSheetId !== sheetId) {
    return {
      chartTabs: chartTabs.map((tab, index) => (index === tabIndex ? { ...tab, sheets } : tab)),
      activeChartTabId: tabId,
      shouldHydrate: false,
    };
  }

  return showSheetOnChart(chartTabs, tabIndex, sheets, sheets[Math.max(sheetIndex - 1, 0)]);
}

export function buildRenameSheetState(
  chartTabs: ChartTabState[],
  tabId: string,
  sheetId: string,
  newName: string,
): ChartWorkspaceState {
  return {
    chartTabs: chartTabs.map((tab) => {
      if (tab.id !== tabId) {
        return tab;
      }
      // The first sheet of a chart without stored sheets gets a name of its own: from now on it
      // is stored, with what the chart shows.
      if (tab.sheets.length === 0 && sheetId === FIRST_SHEET_ID) {
        const firstSheet: Sheet = {
          id: crypto.randomUUID(),
          name: newName,
          createdAt: new Date().toISOString(),
          workspace: serializePersistedSheetWorkspace(tab),
        };
        return { ...tab, sheets: [firstSheet], activeSheetId: firstSheet.id };
      }
      return {
        ...tab,
        sheets: tab.sheets.map((sheet) =>
          sheet.id === sheetId ? { ...sheet, name: newName } : sheet,
        ),
      };
    }),
    activeChartTabId: tabId,
  };
}
