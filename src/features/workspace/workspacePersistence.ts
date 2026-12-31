import type {
  ChartTimeframe,
  ChartType,
  ChartVisualSettings,
  ChartValueLabelSettings,
  ChartDrawing,
  ChartDrawingScopes,
  CollapsedIndicatorPanes,
  DrawingTool,
  FutureMarginMode,
  IndicatorPaneHeights,
  OverlayIndicator,
  PaneScaleOverrides,
  PersistedCompareOverlay,
  RenkoSettings,
  Viewport,
} from '@/engine/types';
import { normalizeFibonacciDrawing } from '@/engine/DrawingFibonacciMigration';
import { isMultiAnchorDrawingTool } from '@/engine/DrawingMultiAnchorGeometry';
import {
  DEFAULT_CHART_VISUAL_SETTINGS,
  normalizeChartVisualSettings,
} from '@/engine/types';
import type { InstrumentKey, InstrumentSummary } from '@/platform';
import {
  DEFAULT_INDICATOR_PANE_HEIGHT,
  normalizeIndicatorPaneHeight,
} from '@/features/charts/chartIndicatorPaneService';
import {
  normalizeChartType,
  normalizeRenkoBrickSize,
  normalizeRenkoSettings,
} from '@/features/charts/chartTypeTransformService';
import {
  backupWorkspaceLayoutSetting,
  readWorkspaceLayoutSetting,
} from '@/features/workspace/workspaceService';
import { normalizeChartValueLabelSettings } from '@/engine/valueLabelSettings';
import { normalizeTilePreset, type ChartTilePreset } from '@/features/charts/chartLayoutPresets';
import { normalizeChartTimeframe } from '@/features/charts/chartTimeFrameMenu';
import { withReadablePriceBasis } from '@/features/charts/drawingPriceBasis';
import { getDrawingScopeKey, setScopedDrawings } from '@/features/charts/drawingScopeService';
import {
  deriveChartGroups,
  readChartGroups,
  repairChartGroups,
  toChartGroupStates,
  toPersistedChartGroups,
  type ChartGroupLinks,
  type ChartGroupState,
  type PersistedChartGroup,
} from '@/features/workspace/chartGroups';

export type { PersistedChartGroup } from '@/features/workspace/chartGroups';

export type WorkspaceTimeframe = ChartTimeframe;
export type WorkspaceLayoutMode = 'single' | 'tile' | 'tile-h' | 'tile-v' | 'tile-grid';

export interface PersistedChartContent {
  id: string;
  title: string;
  instrument: InstrumentKey | null;
  compareOverlays?: PersistedCompareOverlay[];
  timeframe: WorkspaceTimeframe;
  chartType?: ChartType;
  renkoBrickSize?: number;
  renkoSettings?: RenkoSettings;
  visualSettings?: Partial<ChartVisualSettings>;
  viewport: Viewport;
  indicators: OverlayIndicator[];
  drawings: ChartDrawing[];
  drawingScopes?: ChartDrawingScopes;
  indicatorPaneHeight: number;
  indicatorPaneHeights?: IndicatorPaneHeights;
  collapsedIndicatorPanes?: CollapsedIndicatorPanes;
  paneScaleOverrides?: PaneScaleOverrides;
  logScale?: boolean;
  showVolume?: boolean;
  invertPriceScale?: boolean;
  showValueLabels?: boolean;
  valueLabelSettings?: Partial<ChartValueLabelSettings>;
  showLeftAxis?: boolean;
  futureMarginMode?: FutureMarginMode;
}

export interface PersistedSheetWorkspace {
  version: 1;
  activeChartTabId: string;
  chartTabs: PersistedChartContent[];
  layoutMode: WorkspaceLayoutMode;
}

export interface PersistedSheet {
  id: string;
  name: string;
  createdAt: string;
  workspace: PersistedSheetWorkspace;
}

export interface PersistedChartTab extends PersistedChartContent {
  sheets: PersistedSheet[];
  activeSheetId: string | null;
  layoutMode: WorkspaceLayoutMode;
  /** UX-25: the group of the chart. Absent in workspaces saved before, and in sheets. */
  groupId?: string;
}

export interface PersistedChartWorkspace {
  version: 1;
  activeChartTabId: string;
  chartTabs: PersistedChartTab[];
  /** Workspace-owned mode; absent in legacy v1 workspaces. */
  layoutMode?: WorkspaceLayoutMode;
  /** UX-06: the grid of a layout saved by name, such as 2x2. Absent in older ones and in the autosaved workspace. */
  tilePreset?: ChartTilePreset;
  /** UX-25: which charts belong together. Absent in workspaces saved before. Since UX-26 these are the tabs. */
  chartGroups?: PersistedChartGroup[];
}

export interface WorkspaceSheetLike {
  id: string;
  name: string;
  createdAt: string;
  workspace: PersistedSheetWorkspace;
}

export interface WorkspaceChartTabLike {
  id: string;
  title: string;
  instrument: InstrumentKey | null;
  compareOverlays?: PersistedCompareOverlay[];
  timeframe: WorkspaceTimeframe;
  chartType: ChartType;
  renkoBrickSize: number;
  renkoSettings: RenkoSettings;
  visualSettings: ChartVisualSettings;
  viewport: Viewport;
  indicators: OverlayIndicator[];
  drawings: ChartDrawing[];
  drawingScopes?: ChartDrawingScopes;
  indicatorPaneHeight: number;
  indicatorPaneHeights?: IndicatorPaneHeights;
  collapsedIndicatorPanes?: CollapsedIndicatorPanes;
  paneScaleOverrides?: PaneScaleOverrides;
  logScale?: boolean;
  showVolume?: boolean;
  invertPriceScale?: boolean;
  showValueLabels?: boolean;
  valueLabelSettings: ChartValueLabelSettings;
  showLeftAxis?: boolean;
  futureMarginMode?: FutureMarginMode;
  sheets: WorkspaceSheetLike[];
  activeSheetId: string | null;
  layoutMode: WorkspaceLayoutMode;
}

export interface WorkspaceStateLike {
  chartTabs: WorkspaceChartTabLike[];
  activeChartTabId: string;
  workspaceLayoutMode?: WorkspaceLayoutMode;
  tilePreset?: ChartTilePreset;
  /**
   * UX-25: the chosen grid, for a save of the whole workspace. When given, the groups are worked
   * out and saved. A sheet and a closed tab are saved without it, so they hold no groups.
   */
  chartGroupsGrid?: ChartTilePreset;
  /**
   * UX-26: the tabs of the store. When given, they are saved as they are, and the charts are
   * saved with those of one tab next to each other.
   */
  chartGroups?: readonly ChartGroupState[] | null;
}

let droppedWorkspaceItemCount = 0;
let workspaceRecoveryNotice: string | null = null;

/** True for a drawing or an indicator that has a text id and kind. */
function isWorkspaceItem(item: unknown): boolean {
  return isRecord(item) && typeof item.id === 'string' && typeof item.kind === 'string';
}

/** Keeps the drawings and indicators that can be read; counts the rest as dropped. */
function keepValidWorkspaceItems(items: unknown[]): unknown[] {
  const kept = items.filter(isWorkspaceItem);
  droppedWorkspaceItemCount += items.length - kept.length;
  return kept;
}

/**
 * True when the chart can draw this saved drawing. One without its points, or a text without its
 * words, used to stop the whole chart from drawing. A kind this version does not know is kept: a
 * newer version saved it.
 */
function isDrawable(item: unknown): boolean {
  if (!isRecord(item)) return false;
  if (item.kind === 'text') return typeof item.text === 'string';
  if (!isMultiAnchorDrawingTool(item.kind as DrawingTool)) return true;
  return Array.isArray(item.anchors) && item.anchors.every((anchor) =>
    isRecord(anchor) && Number.isFinite(anchor.barIndex) && Number.isFinite(anchor.price));
}

/** A saved drawing, or null when it cannot be drawn. */
export function readSavedDrawing(item: unknown): ChartDrawing | null {
  return isWorkspaceItem(item) && isDrawable(item) ? withReadablePriceBasis(normalizeFibonacciDrawing(item as ChartDrawing)) : null;
}

function readDrawings(items: unknown[]): ChartDrawing[] {
  const drawings = items.flatMap((item) => readSavedDrawing(item) ?? []);
  droppedWorkspaceItemCount += items.length - drawings.length;
  return drawings;
}

/** Returns the one-time warning left by the last saved-layout read, then clears it. */
export function consumeWorkspaceRecoveryNotice(): string | null {
  const notice = workspaceRecoveryNotice;
  workspaceRecoveryNotice = null;
  return notice;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function normalizeTimeframe(value: unknown): WorkspaceTimeframe {
  // IEOD-01 I6: the five letters load as before; the text forms of the time
  // frame model (5m, 100t, 3D) load too. Anything else is a daily chart.
  return normalizeChartTimeframe(value) ?? 'D';
}

function normalizeLayoutMode(value: unknown): WorkspaceLayoutMode {
  return value === 'tile' || value === 'tile-h' || value === 'tile-v' || value === 'tile-grid'
    ? value
    : 'single';
}

function normalizeFutureMarginMode(value: unknown): FutureMarginMode {
  return value === 'tight' || value === 'wide' ? value : 'normal';
}

function getLegacyRenkoBrickSizeForSettings(chartType: ChartType, value: unknown): unknown {
  return chartType === 'renko' ? value : undefined;
}

function serializePersistedChartContent(
  tab: Pick<
    WorkspaceChartTabLike,
    | 'id'
    | 'title'
    | 'instrument'
    | 'compareOverlays'
    | 'timeframe'
    | 'chartType'
    | 'renkoBrickSize'
    | 'renkoSettings'
    | 'visualSettings'
    | 'viewport'
    | 'indicators'
    | 'drawings'
    | 'drawingScopes'
    | 'indicatorPaneHeight'
    | 'indicatorPaneHeights'
    | 'collapsedIndicatorPanes'
    | 'paneScaleOverrides'
    | 'logScale'
    | 'showVolume'
    | 'invertPriceScale'
    | 'showValueLabels'
    | 'valueLabelSettings'
    | 'showLeftAxis'
    | 'futureMarginMode'
  >,
): PersistedChartContent {
  return {
    id: tab.id,
    title: tab.title,
    instrument: tab.instrument,
    compareOverlays: (tab.compareOverlays ?? []).map((overlay) => ({
      id: overlay.id,
      instrument: overlay.instrument,
      instrumentMeta: overlay.instrumentMeta ?? null,
      color: overlay.color,
    })),
    timeframe: tab.timeframe,
    chartType: tab.chartType,
    renkoBrickSize: tab.renkoBrickSize,
    renkoSettings: tab.renkoSettings,
    visualSettings: tab.visualSettings,
    viewport: tab.viewport,
    indicators: tab.indicators,
    drawings: tab.drawings,
    drawingScopes: setScopedDrawings(tab.drawingScopes ?? {}, tab.instrument, tab.drawings),
    indicatorPaneHeight: tab.indicatorPaneHeight,
    indicatorPaneHeights: tab.indicatorPaneHeights ?? {},
    collapsedIndicatorPanes: tab.collapsedIndicatorPanes ?? {},
    paneScaleOverrides: tab.paneScaleOverrides ?? {},
    logScale: tab.logScale,
    showVolume: tab.showVolume,
    invertPriceScale: tab.invertPriceScale,
    showValueLabels: tab.showValueLabels,
    valueLabelSettings: tab.valueLabelSettings,
    showLeftAxis: tab.showLeftAxis,
    futureMarginMode: tab.futureMarginMode,
  };
}

function serializePersistedSheet(sheet: WorkspaceSheetLike): PersistedSheet {
  return {
    id: sheet.id,
    name: sheet.name,
    createdAt: sheet.createdAt,
    workspace: sheet.workspace,
  };
}

function serializePersistedChartTab(tab: WorkspaceChartTabLike): PersistedChartTab {
  const content = serializePersistedChartContent(tab);

  // Commit current tab state to the active sheet's workspace if it exists.
  // This ensures indicators/drawings/layout are persisted for the current sheet even if no switch occurred.
  const sheets = tab.sheets.map((sheet) => {
    if (sheet.id === tab.activeSheetId) {
      return {
        ...sheet,
        workspace: {
          version: 1 as const,
          activeChartTabId: tab.id,
          chartTabs: [content],
          layoutMode: tab.layoutMode,
        },
      };
    }
    return serializePersistedSheet(sheet);
  });

  return {
    ...content,
    sheets,
    activeSheetId: tab.activeSheetId,
    layoutMode: tab.layoutMode,
  };
}

export function serializeWorkspaceState(state: WorkspaceStateLike): PersistedChartWorkspace {
  if (Array.isArray(state.chartGroups) && state.chartTabs.length > 0) return serializeWorkspaceWithTabs(state);

  const activeChartTabId = state.chartTabs.some((tab) => tab.id === state.activeChartTabId)
    ? state.activeChartTabId
    : state.chartTabs[0]?.id ?? crypto.randomUUID();

  const layoutMode = state.workspaceLayoutMode ?? state.chartTabs.find((tab) => tab.id === activeChartTabId)?.layoutMode ?? 'single';
  // The groups are worked out anew at each save. They come last, so the fields before them
  // stand as they always did.
  const chartGroups = state.chartGroupsGrid && state.chartTabs.length > 0
    ? deriveChartGroups({
        chartTabs: state.chartTabs,
        activeChartTabId,
        layoutMode,
        tilePreset: state.chartGroupsGrid,
      })
    : null;

  return {
    version: 1,
    activeChartTabId,
    chartTabs: state.chartTabs.map((tab) => {
      const saved = serializePersistedChartTab(tab);
      const groupId = chartGroups?.groupIdByChartId.get(tab.id);
      return groupId ? { ...saved, groupId } : saved;
    }),
    layoutMode,
    ...(state.tilePreset ? { tilePreset: state.tilePreset } : {}),
    ...(chartGroups ? { chartGroups: chartGroups.groups } : {}),
  };
}

/**
 * UX-26: the saved form of a workspace whose tabs the store keeps. The fields are those of
 * UX-25 and stand in the same order, so an older version still opens every chart.
 */
function serializeWorkspaceWithTabs(state: WorkspaceStateLike): PersistedChartWorkspace {
  const activeChartTabId = state.chartTabs.some((tab) => tab.id === state.activeChartTabId)
    ? state.activeChartTabId
    : state.chartTabs[0]!.id;
  const repaired = repairChartGroups({
    chartTabs: state.chartTabs, chartGroups: state.chartGroups, activeChartTabId, maximizedChartTabId: null,
  });
  const groupIdByChartId = new Map<string, string>();
  for (const group of repaired.chartGroups) {
    for (const chartId of group.chartIds) groupIdByChartId.set(chartId, group.id);
  }
  return {
    version: 1,
    activeChartTabId,
    chartTabs: repaired.chartTabs.map((tab) => ({ ...serializePersistedChartTab(tab), groupId: groupIdByChartId.get(tab.id) ?? tab.id })),
    // Several charts in the tab shown. A maximized chart does not change what is saved.
    layoutMode: repaired.workspaceLayoutMode,
    ...(state.tilePreset ? { tilePreset: state.tilePreset } : {}),
    chartGroups: toPersistedChartGroups(repaired.chartGroups),
  };
}

/**
 * UX-26: the tabs of a workspace that was read. Its saved tabs when it has them. One saved before
 * has none: the charts that were on screen become one tab, and every other chart gets a tab of
 * its own. The grid is the one saved in the layout, else the chosen one.
 *
 * UX-27: a tab without saved links takes `linksBefore` once: the app-wide symbol link and
 * crosshair sync of the time before the links. A tab saved with links keeps its own.
 */
export function chartGroupsOfPersistedWorkspace(
  persisted: PersistedChartWorkspace | null,
  chosenTilePreset: ChartTilePreset,
  linksBefore?: ChartGroupLinks | null,
): ChartGroupState[] {
  if (!persisted) return [];
  if (persisted.chartGroups) {
    return toChartGroupStates(
      persisted.chartGroups,
      new Map(persisted.chartTabs.map((tab) => [tab.id, tab.groupId ?? tab.id])),
      persisted.chartTabs,
      linksBefore,
    );
  }
  const derived = deriveChartGroups({
    chartTabs: persisted.chartTabs,
    activeChartTabId: persisted.activeChartTabId,
    layoutMode: resolveWorkspaceLayoutMode(persisted),
    tilePreset: persisted.tilePreset ?? chosenTilePreset,
  });
  return toChartGroupStates(derived.groups, derived.groupIdByChartId, persisted.chartTabs, linksBefore);
}

export function stringifyWorkspaceState(state: WorkspaceStateLike): string {
  return JSON.stringify(serializeWorkspaceState(state));
}

function sanitizePersistedChartContent(value: unknown, index: number): PersistedChartContent | null {
  if (!isRecord(value)) {
    return null;
  }

  const instrumentValue = value.instrument;
  const instrument = sanitizeInstrumentKey(instrumentValue);

  const viewportValue = value.viewport;
  const viewport =
    isRecord(viewportValue) &&
    typeof viewportValue.startIndex === 'number' &&
    typeof viewportValue.endIndex === 'number'
      ? {
          startIndex: viewportValue.startIndex,
          endIndex: viewportValue.endIndex,
        }
      : { startIndex: 0, endIndex: 0 };

  const indicators = Array.isArray(value.indicators)
    ? keepValidWorkspaceItems(value.indicators) as OverlayIndicator[]
    : [];
  const compareOverlays = sanitizeCompareOverlays(value.compareOverlays);
  const indicatorPaneHeight =
    typeof value.indicatorPaneHeight === 'number'
      ? normalizeIndicatorPaneHeight(value.indicatorPaneHeight)
      : DEFAULT_INDICATOR_PANE_HEIGHT;
  const indicatorPaneHeights = sanitizeIndicatorPaneHeights(
    value.indicatorPaneHeights,
    indicators,
    indicatorPaneHeight,
  );
  const collapsedIndicatorPanes = sanitizeCollapsedIndicatorPanes(
    value.collapsedIndicatorPanes,
    indicators,
  );
  const paneScaleOverrides = sanitizePaneScaleOverrides(value.paneScaleOverrides, indicators);
  const drawings = Array.isArray(value.drawings)
    ? readDrawings(value.drawings)
    : [];
  const drawingScopes: ChartDrawingScopes = {};
  if (isRecord(value.drawingScopes)) {
    Object.entries(value.drawingScopes).forEach(([key, scopedDrawings]) => {
      if (Array.isArray(scopedDrawings)) {
        drawingScopes[key] = readDrawings(scopedDrawings);
      }
    });
  }
  const activeDrawingScopeKey = getDrawingScopeKey(instrument);
  if (activeDrawingScopeKey && drawingScopes[activeDrawingScopeKey] === undefined && drawings.length) {
    drawingScopes[activeDrawingScopeKey] = [...drawings];
  }

  const chartType = normalizeChartType(value.chartType);
  const legacyRenkoBrickSize = getLegacyRenkoBrickSizeForSettings(chartType, value.renkoBrickSize);

  return {
    id: typeof value.id === 'string' && value.id ? value.id : crypto.randomUUID(),
    title: typeof value.title === 'string' && value.title ? value.title : `Chart ${index}`,
    instrument,
    compareOverlays,
    timeframe: normalizeTimeframe(value.timeframe),
    chartType,
    renkoBrickSize: normalizeRenkoBrickSize(value.renkoBrickSize),
    renkoSettings: normalizeRenkoSettings(value.renkoSettings, legacyRenkoBrickSize),
    visualSettings: normalizeChartVisualSettings(value.visualSettings ?? DEFAULT_CHART_VISUAL_SETTINGS),
    viewport,
    indicators,
    drawings,
    drawingScopes,
    indicatorPaneHeight,
    indicatorPaneHeights,
    collapsedIndicatorPanes,
    paneScaleOverrides,
    logScale: value.logScale === true,
    showVolume: value.showVolume !== false,
    invertPriceScale: value.invertPriceScale === true,
    showValueLabels: value.showValueLabels !== false,
    valueLabelSettings: normalizeChartValueLabelSettings(value.valueLabelSettings, value.showValueLabels !== false),
    showLeftAxis: value.showLeftAxis === true,
    futureMarginMode: normalizeFutureMarginMode(value.futureMarginMode),
  };
}

function sanitizeInstrumentKey(value: unknown): InstrumentKey | null {
  if (!isRecord(value) || typeof value.symbol !== 'string' || typeof value.exchange !== 'string') {
    return null;
  }

  return {
    symbol: value.symbol,
    exchange: value.exchange,
  };
}

function sanitizeInstrumentSummary(value: unknown): InstrumentSummary | null {
  const instrument = sanitizeInstrumentKey(value);
  if (!instrument || !isRecord(value)) {
    return null;
  }

  return {
    ...instrument,
    name: typeof value.name === 'string' ? value.name : null,
    series: typeof value.series === 'string' ? value.series : null,
    isin: typeof value.isin === 'string' ? value.isin : null,
    resolvedFromAlias: value.resolvedFromAlias === true,
    matchedSymbol: typeof value.matchedSymbol === 'string' ? value.matchedSymbol : null,
    matchedName: typeof value.matchedName === 'string' ? value.matchedName : null,
  };
}

function sanitizeCompareOverlays(value: unknown): PersistedCompareOverlay[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value.flatMap((overlay) => {
    if (!isRecord(overlay) || typeof overlay.id !== 'string' || !overlay.id.trim()) {
      return [];
    }

    const instrument = sanitizeInstrumentKey(overlay.instrument);
    if (!instrument) {
      return [];
    }

    return [{
      id: overlay.id,
      instrument,
      instrumentMeta: sanitizeInstrumentSummary(overlay.instrumentMeta),
      color: typeof overlay.color === 'string' && overlay.color.trim() ? overlay.color : '#6a9bcc',
    }];
  });
}

function sanitizeIndicatorPaneHeights(
  value: unknown,
  indicators: OverlayIndicator[],
  fallbackHeight: number,
): IndicatorPaneHeights {
  const next: IndicatorPaneHeights = {};
  if (isRecord(value)) {
    Object.entries(value).forEach(([paneId, height]) => {
      if (typeof height === 'number' && Number.isFinite(height)) {
        next[paneId] = normalizeIndicatorPaneHeight(height);
      }
    });
  }

  indicators.forEach((indicator) => {
    if (indicator.placement === 'pane' && !next[indicator.id]) {
      next[indicator.id] = fallbackHeight;
    }
  });

  return next;
}

function sanitizeCollapsedIndicatorPanes(
  value: unknown,
  indicators: OverlayIndicator[],
): CollapsedIndicatorPanes {
  const allowedPaneIds = new Set<string>(
    indicators.filter((indicator) => indicator.placement === 'pane').map((indicator) => indicator.id),
  );
  const next: CollapsedIndicatorPanes = {};
  if (!isRecord(value)) {
    return next;
  }

  Object.entries(value).forEach(([paneId, collapsed]) => {
    if (allowedPaneIds.has(paneId) && collapsed === true) {
      next[paneId] = true;
    }
  });

  return next;
}

function sanitizePaneScaleOverrides(
  value: unknown,
  indicators: OverlayIndicator[],
): PaneScaleOverrides {
  const allowedPaneIds = new Set<string>([
    'price',
    ...indicators.filter((indicator) => indicator.placement === 'pane').map((indicator) => indicator.id),
  ]);
  const next: PaneScaleOverrides = {};
  if (!isRecord(value)) {
    return next;
  }

  Object.entries(value).forEach(([paneId, range]) => {
    if (!allowedPaneIds.has(paneId) || !isRecord(range)) {
      return;
    }
    if (
      typeof range.min === 'number' &&
      typeof range.max === 'number' &&
      Number.isFinite(range.min) &&
      Number.isFinite(range.max) &&
      range.max > range.min
    ) {
      next[paneId] = {
        min: range.min,
        max: range.max,
      };
    }
  });

  return next;
}

function sanitizePersistedSheetWorkspace(value: unknown): PersistedSheetWorkspace | null {
  if (!isRecord(value) || value.version !== 1 || !Array.isArray(value.chartTabs)) {
    return null;
  }

  const chartTabs = value.chartTabs
    .map((tab, index) => sanitizePersistedChartContent(tab, index + 1))
    .filter((tab): tab is PersistedChartContent => Boolean(tab));

  if (!chartTabs.length) {
    return null;
  }

  const activeChartTabId =
    typeof value.activeChartTabId === 'string' &&
    chartTabs.some((tab) => tab.id === value.activeChartTabId)
      ? value.activeChartTabId
      : chartTabs[0].id;

  return {
    version: 1,
    activeChartTabId,
    chartTabs,
    layoutMode: normalizeLayoutMode(value.layoutMode),
  };
}

function sanitizePersistedSheet(value: unknown, index: number): PersistedSheet | null {
  if (!isRecord(value)) {
    return null;
  }

  const workspace = sanitizePersistedSheetWorkspace(value.workspace);
  if (!workspace) {
    return null;
  }

  return {
    id: typeof value.id === 'string' && value.id ? value.id : crypto.randomUUID(),
    name: typeof value.name === 'string' && value.name.trim() ? value.name : `${index}`,
    createdAt: typeof value.createdAt === 'string' ? value.createdAt : new Date().toISOString(),
    workspace,
  };
}

function sanitizePersistedChartTab(value: unknown, index: number): PersistedChartTab | null {
  const content = sanitizePersistedChartContent(value, index);
  if (!content || !isRecord(value)) {
    return null;
  }

  const sheets = Array.isArray(value.sheets)
    ? value.sheets
        .map((sheet, sheetIndex) => sanitizePersistedSheet(sheet, sheetIndex + 1))
        .filter((sheet): sheet is PersistedSheet => Boolean(sheet))
    : [];

  const activeSheetId =
    typeof value.activeSheetId === 'string' && sheets.some((sheet) => sheet.id === value.activeSheetId)
      ? value.activeSheetId
      : null;

  return {
    ...content,
    sheets,
    activeSheetId,
    layoutMode: normalizeLayoutMode(value.layoutMode),
  };
}

/**
 * UX-25: puts the saved groups on the charts that were read. Damaged group data is repaired or
 * left out; it never costs a chart, a drawing or a sheet. A workspace saved before has no groups,
 * and reads as it always did.
 */
function readPersistedChartGroups(
  rawGroups: unknown,
  rawChartTabs: unknown[],
  chartTabs: PersistedChartTab[],
): Pick<PersistedChartWorkspace, 'chartTabs' | 'chartGroups'> {
  try {
    // The group of a chart is named in its saved text. A chart whose text had no id got a new one.
    const savedGroupIdByChartId = new Map<string, unknown>();
    for (const raw of rawChartTabs) {
      if (isRecord(raw) && typeof raw.id === 'string') savedGroupIdByChartId.set(raw.id, raw.groupId);
    }
    const read = readChartGroups(
      rawGroups,
      chartTabs.map((tab) => ({ id: tab.id, groupId: savedGroupIdByChartId.get(tab.id) })),
    );
    if (!read) return { chartTabs };
    return {
      chartTabs: chartTabs.map((tab) => ({ ...tab, groupId: read.groupIdByChartId.get(tab.id) ?? tab.id })),
      chartGroups: read.groups,
    };
  } catch {
    return { chartTabs };
  }
}

export function parsePersistedWorkspace(rawValue: string | null): PersistedChartWorkspace | null {
  if (!rawValue) {
    return null;
  }

  try {
    const parsed = JSON.parse(rawValue) as unknown;
    if (!isRecord(parsed) || parsed.version !== 1 || !Array.isArray(parsed.chartTabs)) {
      return null;
    }

    const chartTabs = parsed.chartTabs
      .map((tab, index) => sanitizePersistedChartTab(tab, index + 1))
      .filter((tab): tab is PersistedChartTab => Boolean(tab));

    if (!chartTabs.length) {
      return null;
    }

    const activeChartTabId =
      typeof parsed.activeChartTabId === 'string' &&
      chartTabs.some((tab) => tab.id === parsed.activeChartTabId)
        ? parsed.activeChartTabId
        : chartTabs[0].id;

    return {
      version: 1,
      activeChartTabId,
      ...readPersistedChartGroups(parsed.chartGroups, parsed.chartTabs, chartTabs),
      layoutMode: typeof parsed.layoutMode === 'string' ? normalizeLayoutMode(parsed.layoutMode) : undefined,
      ...(typeof parsed.tilePreset === 'string' ? { tilePreset: normalizeTilePreset(parsed.tilePreset) } : {}),
    };
  } catch {
    return null;
  }
}

/** Legacy v1 active-tab layouts migrate to the workspace's Single / Auto-Tile setting. */
export function resolveWorkspaceLayoutMode(persisted: PersistedChartWorkspace | null): WorkspaceLayoutMode {
  if (!persisted) return 'single';
  const active = persisted.chartTabs.find((tab) => tab.id === persisted.activeChartTabId);
  const legacy = active?.layoutMode ?? persisted.chartTabs[0]?.layoutMode;
  return normalizeLayoutMode(persisted.layoutMode ?? legacy) === 'single' ? 'single' : 'tile';
}

export async function readPersistedWorkspace(): Promise<PersistedChartWorkspace | null> {
  const rawValue = await readWorkspaceLayoutSetting();
  droppedWorkspaceItemCount = 0;
  workspaceRecoveryNotice = null;
  const workspace = parsePersistedWorkspace(rawValue);
  if (rawValue && !workspace) {
    // Unreadable or newer-version layout: keep the raw text before any autosave replaces it.
    let kept = true;
    try {
      await backupWorkspaceLayoutSetting(rawValue);
    } catch {
      kept = false;
    }
    workspaceRecoveryNotice = kept
      ? 'The saved chart layout could not be read. A copy was kept in the database settings, and a new layout was started.'
      : 'The saved chart layout could not be read, and a copy could not be kept. A new layout was started.';
  } else if (workspace && droppedWorkspaceItemCount > 0) {
    try {
      await backupWorkspaceLayoutSetting(rawValue as string);
    } catch {
      // The layout still opens; the warning below stays accurate.
    }
    workspaceRecoveryNotice = `${droppedWorkspaceItemCount} damaged drawing or indicator entries were skipped. Other tabs and items were kept.`;
  }
  return workspace;
}

export function buildWorkspaceFromPersisted<T extends { id: string }>(
  persisted: PersistedChartWorkspace | null,
  buildChartTab: (persistedTab: PersistedChartTab, index: number) => T,
): { chartTabs: T[]; activeChartTabId: string } | null {
  if (!persisted) {
    return null;
  }

  const chartTabs = persisted.chartTabs.map((persistedTab, index) =>
    buildChartTab(persistedTab, index),
  );

  if (!chartTabs.length) {
    return null;
  }

  const activeChartTabId = chartTabs.some((tab) => tab.id === persisted.activeChartTabId)
    ? persisted.activeChartTabId
    : chartTabs[0].id;

  return {
    chartTabs,
    activeChartTabId,
  };
}

export function getPrimarySheetContent(workspace: PersistedSheetWorkspace): PersistedChartContent | null {
  return workspace.chartTabs.find((tab) => tab.id === workspace.activeChartTabId) ?? workspace.chartTabs[0] ?? null;
}
