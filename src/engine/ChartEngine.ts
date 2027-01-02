import { buildCompareSeriesMap, buildRenderableIndicators, getIndicatorCacheBucket, type RenderableOverlay, type RenderablePane } from './Indicators';
import { resolveExchangeProfile } from '@/plugins/exchangeProfiles';
import { computeCrosshair, drawCrosshair, formatVolume } from './Crosshair';
import { computeVolumeProfile } from './VolumeProfile';
import { drawHeatmap } from './Heatmap';
import { conflateBars, pickConflationFactor } from './DataConflation';
import { buildScaleX, buildScaleY, clampViewport, formatCrosshairLogicalDate, getAllowedFutureBars, niceXTicks, niceYTicks, panViewport, zoomViewport } from './ScaleManager';
import { classifyChartWheelAction } from './ChartWheelInput';
import { drawIntradaySeparators, intradaySeparators, type IntradaySeparator } from './IntradaySeparators';
import { changeReferenceOf, lastPriceColorReference } from './barChange';
import { timeOfBarIndex, type BarCalendar } from './barTimes';
import { isIntradayChartTimeframe } from './chartTimeframeKind';
import { fitPaneHeights, minimumPaneHeights, wantedPaneHeights } from './indicatorPaneLayout';
import {
  drawAxisValueTags,
  computeAxisValueTagsLayout,
  type AxisValueTag,
  type ResolvedAxisValueTag,
  drawArea,
  drawBackgroundZones,
  drawBollingerBand,
  drawIndicatorLine,
  drawBaseline,
  drawBars,
  drawCandles,
  drawRenkoBricks,
  drawDrawing,
  drawEventMarkers,
  drawEventTooltip,
  drawLegendTokens,
  drawGrid,
  drawMeasure,
  drawHistogram,
  drawHLCArea,
  drawLastPriceMarker,
  drawLine,
  drawMarkers,
  drawOverlayZones,
  drawVolumeProfile,
  type LegendToken,
  measureAxisLabelWidth,
  measurePaneTitleWidth,
  drawPaneTitle,
  drawPoints,
  drawReferenceLines,
  drawSignalMarkers,
  drawTimeTags,
  drawVolume,
  drawVerticalGrid,
  drawXAxis,
  drawYAxis,
  getPrecisionFromStep,
  getTextBoxBounds,
  formatSignedValue,
  formatIndicatorValue,
  formatPrice,
  priceText,
  resolveHighContrastText,
  resolveMutedChartText,
  type TextResizeHandle,
  type TextBoxBounds,
  GANN_FAN_LINES,
  getDrawingLabelBox,
  isDrawingLineShown,
  isFibonacciLevelShown,
  showsAnchorGuide,
} from './Renderer';
import { alignSecondPoint, DRAG_START_PX, DRAW_BY_DRAG_PX, resolveMagnetPrice, type MagnetStrength } from './drawingPointerRules';
import { isDrawingInView } from './drawingView';
import { scaleMarksOf, scaleTagColor, showsScaleTags, type TimeTag } from './drawingScaleTags';
import { newDrawingStyle } from './newDrawingStyle';
import { isTemporaryDrawing, layoutScannerLabelBoxes } from './ScannerLabelLayout';
import { evaluateSignalRules } from './Signals';
import { valueAt, type SeriesValues } from '@/indicators/seriesValues';
import { isDrawingVisibleOnTimeframe, resolveDrawingFillPresentationForSlot, resolveOwnLine } from './DrawingStyleSchema';
import { findRenkoAnchorIndex, markDrawingAnchorBars, renkoAnchorAhead, renkoAnchorOfBar } from './drawingAnchorBars';
import { getEffectiveDrawingExtendRight } from './DrawingCapabilities';
import {
  buildChannelLines,
  channelOffsetAtPrice,
  channelOffsetThrough,
  extendInfiniteLineToRect,
  extendSegmentHorizontally,
  isHorizontalRayHit,
  limitDrawingShift,
  rayToPaneEdge,
} from './DrawingGeometry';
import { calculateRegressionChannel, distanceToEllipseBoundary, GANN_BOX_LEVELS } from './DrawingAdvancedGeometry';
import {
  buildDisjointChannelSegments,
  buildFlatChannelSegments,
  getArcParameters,
  getRequiredMultiAnchorCount,
  getRotatedRectangleCorners,
  isAngleOnArc,
  isMultiAnchorDrawingTool,
  pointInPolygon as pointInDrawingPolygon,
  type MultiAnchorDrawingTool,
} from './DrawingMultiAnchorGeometry';
import { getPatternHitAreas, isPatternDrawing, type PatternDrawing } from './DrawingPatternGeometry';
import { buildD3BHitSegments, isD3BDrawingKind, PITCHFAN_LEVELS, pitchforkSideSlots, type PitchforkKind } from './DrawingD3BGeometry';
import { decimalsOfExchange, roundToScreen } from './priceDecimals';
import {
  buildF1BFibChannelLevels,
  buildF1BFibTimeZoneLevels,
  buildF1BRetracementLevels,
  buildF1BTrendFibExtensionLevels,
  buildF1BTrendFibTimeLevels,
} from './DrawingF1BGeometry';
import {
  buildF1CFibArcsGeometry,
  buildF1CFibCirclesGeometry,
  buildF1CFibWedgeGeometry,
  projectF1CFibWedgeGeometry,
  distanceToF1CFibWedgeLevel,
  isPointInsideF1CFibArcSweep,
} from './DrawingF1CGeometry';
import { resolveFibonacciLevels, resolveFibonacciOptions } from './DrawingF1BRuntime';

import {
  buildD3CHitSegments,
  buildPositionPixelGeometry,
  buildProjectionPixelGeometry,
  isD3CDrawingKind,
  movePositionAnchor,
  normalizePositionAnchors,
  placePositionAnchors,
} from './DrawingD3CGeometry';
import { createDefaultFibonacciSettings, FIB_CIRCLES_DEFAULT_VALUES, FIB_SPEED_RESISTANCE_ARCS_DEFAULT_VALUES, FIB_WEDGE_DEFAULT_VALUES } from './DrawingFibonacciDefaults';
import { isFibonacciToolKind, type FibonacciSpeedResistanceFanSettings } from './DrawingFibonacciContracts';
import { getNormalizedFibonacciSettings } from './DrawingFibonacciMigration';
import {
  buildF1DFibSpiralGeometry,
  buildF1DFibSpiralPerpBasis,
  projectF1DFibSpiralGeometry,
} from './DrawingF1DGeometry';
import {
  buildF1EFibSpeedResistanceFanGeometry,
  hitTestF1EFibSpeedResistanceFan,
} from './DrawingF1EGeometry';
import {
  type ChartTimeframe,
  type ChartCompareOverlay,
  type ChartType,
  type ChartSignalRule,
  ChartEventListener,
  type ChartMarkerEvent,
  type ChartPaneId,
  type CollapsedIndicatorPanes,
  DARK_THEME,
  DEFAULT_CHART_VISUAL_SETTINGS,
  type ChartDrawing,
  type DrawingAnchor,
  type ChartEngineConfig,
  type CrosshairState,
  type DrawingTool,
  type FutureMarginMode,
  type IndicatorPaneHeights,
  type OHLCBar,
  type OverlayIndicator,
  type PaneScaleOverrides,
  type PaneScaleRange,
  type RenkoDrawingAnchor,
  type ScaleX,
  type ScaleY,
  type Viewport,
  type BackgroundZone,
  type ChartTheme,
  type ChartVisualSettings,
  type ChartValueLabelSettings,
  normalizeChartVisualSettings,
} from './types';
import {
  DEFAULT_CHART_VALUE_LABEL_SETTINGS,
  hasPricePaneValueLabels,
  normalizeChartValueLabelSettings,
  setAllChartValueLabelVisibility,
} from './valueLabelSettings';

const FIB_RETRACEMENT_LEVELS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
const FIB_EXTENSION_LEVELS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.272, 1.618, 2.618];
const FIB_FAN_LEVELS = [0.236, 0.382, 0.5, 0.618, 0.786, 1];

export const PRICE_LEGEND_HEIGHT = 48;
export const PRICE_LEGEND_IN_PLOT_CLEARANCE = 34;

const COMPACT_VOLUME_PANES = new Set([
  'OBV', 'PVT', 'CVD', 'UP_DOWN_VOL', 'NET_VOLUME', 'VOLUME_DELTA', 'ADL',
]);

function getPaneReadoutHistogram(pane: RenderablePane, index: number): RenderablePane['histogram'] {
  const histogram = pane.histogram;
  const duplicateKey = histogram?.readoutDuplicateOf;
  if (histogram && duplicateKey && pane.lines.some((line) =>
    line.key === duplicateKey && typeof valueAt(line.values, index) === 'number'
    && valueAt(line.values, index) === valueAt(histogram.values, index)
  )) return undefined;
  return histogram;
}

function formatPaneValue(pane: RenderablePane, value: number, precision?: number): string {
  if (precision === undefined && typeof pane.decimals === 'number') return formatIndicatorValue(pane, value);
  const absolute = Math.abs(value);
  if (COMPACT_VOLUME_PANES.has(pane.indicator.kind) && absolute >= 1000) {
    return `${value < 0 ? '-' : ''}${formatVolume(absolute)}`;
  }
  return formatPrice(value, precision, precision);
}

/** A line that changes color by state shows its value in the color it has at that bar. */
function lineColorAt(line: RenderablePane['lines'][number], index: number): string {
  return line.colorValues?.[index] ?? line.color;
}
const INDICATOR_PANE_SCALE_PADDING = 0.12;
export const SHARED_AXIS_WIDTH = 80;
export const PRICE_AXIS_HEADER_HEIGHT = 34;
const DEFAULT_DRAWING_PREVIEW_COLOR = 'rgba(59, 130, 246, 0.9)';

export interface ChartLayout {
  axisWidth: number;
  leftAxisWidth: number;
  chartWidth: number;
  contentHeight: number;
  priceHeight: number;
  volumeHeight: number;
  paneHeight: number;
  paneHeights: number[];
  paneTops: number[];
  priceAxisGap: number;
}

interface DrawingHitTarget {
  drawing: ChartDrawing;
  mode: 'move' | 'start' | 'end' | 'anchor' | 'width' | TextResizeHandle;
  anchorOrdinal?: number;
  /** The pointer is inside the shape of a drawing that is not selected, on none of its lines. */
  inside?: boolean;
}

/** Counts the drags of all charts, so that a drag can be told from every other one. */
let lastDragId = 0;

interface DrawingDragState {
  dragId: number;
  drawingId: string;
  mode: 'move' | 'start' | 'end' | 'anchor' | 'width' | TextResizeHandle;
  anchorOrdinal?: number;
  /** The place of the press, on the page and on the chart. */
  pressX: number;
  pressY: number;
  anchorIndex: number;
  anchorPrice: number;
  /** False until the pointer has moved far enough to be no click. */
  started: boolean;
  /** The drawing as it was at the press, on the bars of this chart. */
  baseDrawing: ChartDrawing;
  /**
   * The drawing where the pointer has it now. It is painted on the upper canvas, and the list of drawings
   * gets it when the button is let go. Null until the pointer has moved.
   */
  shown: ChartDrawing | null;
}

interface AxisDragState {
  paneId: ChartPaneId;
  ratio: number;
  range: PaneScaleRange;
  startClientY: number;
  logScale: boolean;
}

interface PaneContext {
  id: ChartPaneId;
  title: string;
  top: number;
  height: number;
  plotHeight: number;
  legendHeight: number;
  collapsed: boolean;
  scaleY: ScaleY;
  kind: 'price' | 'indicator';
  occupiedRanges: Array<{ top: number; bottom: number }>;
}

interface RenderState {
  layout: ChartLayout;
  scaleX: ScaleX;
  xTicks: Array<{ index: number; label: string }>;
  /** IEOD-01 I6: day and session separators. Empty on day and longer time frames. */
  separators: IntradaySeparator[];
  latestVisibleBarIndex: number;
  priceScaleY: ScaleY;
  pricePane: PaneContext;
  panes: PaneContext[];
  compareRenderables: RenderableCompareOverlay[];
  overlayRenderables: RenderableOverlay[];
  indicatorPanes: Array<{ pane: RenderablePane; context: PaneContext }>;
}

interface RenderableCompareOverlay {
  overlay: ChartCompareOverlay;
  title: string;
  color: string;
  normalizedValues: Array<number | null>;
  percentValues: Array<number | null>;
}

interface PointerState {
  renderState: RenderState;
  layout: ChartLayout;
  scaleX: ScaleX;
  pane: PaneContext;
  isInAxis: boolean;
  isInPlot: boolean;
  /** From the left edge of the plot, without the price scale left of it. */
  chartX: number;
  clampedX: number;
  clampedY: number;
  localY: number;
  /** The bar a point is put on here: past the last bar too, in the empty part of the chart. */
  barIndex: number;
  price: number;
}

interface DrawingHitTestCandidateIndex {
  readonly drawingsRef: readonly ChartDrawing[];
  readonly drawingsLength: number;
  readonly firstDrawing: ChartDrawing | undefined;
  readonly lastDrawing: ChartDrawing | undefined;
  readonly timeframe: ChartTimeframe;
  readonly vlines: readonly ChartDrawing[];
  readonly byPane: ReadonlyMap<ChartPaneId, readonly ChartDrawing[]>;
}

export class ChartEngine {
  private readonly container: HTMLDivElement;
  private readonly baseCanvas: HTMLCanvasElement;
  private readonly overlayCanvas: HTMLCanvasElement;
  private readonly baseCtx: CanvasRenderingContext2D;
  private readonly overlayCtx: CanvasRenderingContext2D;
  private readonly listeners = new Set<ChartEventListener>();
  private readonly cleanupFns: Array<() => void> = [];

  private barCompressionEnabled = false;
  private rustIndicatorsInUse = false;
  private canvasPriceLegendEnabled = true;
  /** Merged bars for drawing, made when a zoom level first needs them and kept for these bars. */
  private conflationCache: { source: OHLCBar[]; signature: string; levels: Map<number, OHLCBar[]> } | null = null;
  private bars: OHLCBar[] = [];
  private compareOverlays: ChartCompareOverlay[] = [];
  private overlays: OverlayIndicator[] = [];
  private chartEvents: ChartMarkerEvent[] = [];
  private drawings: ChartDrawing[] = [];
  private drawingHitTestCandidateIndex: DrawingHitTestCandidateIndex | null = null;
  private scannerLabelBoxes = new Map<string, TextBoxBounds | null>();
  private selectedDrawingId: string | null = null;
  private drawingTool: DrawingTool = 'cursor';
  private symbol = '';
  private barCalendarSource: () => Omit<BarCalendar, 'timeframe'> = () => ({});
  private cachedSuppressPrevCloseExchange: string | null = null;
  private cachedSuppressPrevCloseFallback = false;
  private backgroundZones: BackgroundZone[] = [];
  private viewport: Viewport = { startIndex: 0, endIndex: 120 };
  /** The crosshair set for another chart's pointer. The pointer of this chart makes a new one. */
  private followedCrosshair: CrosshairState | null = null;
  private crosshair: CrosshairState = { visible: false, x: 0, y: 0, barIndex: -1, logicalIndex: -1, dateLabel: null, paneId: 'price', paneTop: 0, paneHeight: 0, value: 0, bar: null };
  private pendingAnchorStart: { paneId: ChartPaneId; index: number; price: number } | null = null;
  /** Where the last of these points was put, as a place under the pointer. */
  private lastPlaced: { index: number; price: number } | null = null;
  /** The press that put the first point. Released far from it, the second point is put there. */
  private drawPress: { x: number; y: number } | null = null;
  /** The press inside a shape. It selects the shape when it turns out to be a click. */
  private insidePress: { drawingId: string; x: number; y: number } | null = null;
  /** The keys that are held: Shift for straight lines, Ctrl or Cmd to turn the magnet round. */
  private keys = { shift: false, magnet: false };
  private volumeProfileConfig: import('./types').VolumeProfileConfig | null = null;
  private heatmapConfig: import('./types').HeatmapConfig | null = null;
  private pendingChannelBase: { paneId: ChartPaneId; startIndex: number; startPrice: number; endIndex: number; endPrice: number } | null = null;
  private pendingMultiAnchors: { paneId: ChartPaneId; anchors: DrawingAnchor[] } | null = null;
  private isDirty = true;
  private stopWatchingPixelRatio: () => void = () => undefined;
  private isOverlayDirty = true;
  private pendingViewportEmit = false;
  private baseRenderCount = 0;
  private overlayRenderCount = 0;
  private renderStateBuildCount = 0;
  private cachedRenderState: RenderState | null = null;
  private cachedRenderStateWidth = 0;
  private cachedRenderStateHeight = 0;
  private isPanning = false;
  private drawingDragState: DrawingDragState | null = null;
  private panStartX = 0;
  private panStartViewport: Viewport = { startIndex: 0, endIndex: 120 };
  private rafId: number | null = null;
  private renderLoopActive = false;
  private renderingFrame = false;
  private indicatorBundles = new WeakMap<OHLCBar[], {
    bucket: ReturnType<typeof getIndicatorCacheBucket>;
    signature: string;
    bundle: ReturnType<typeof buildRenderableIndicators>;
  }>();
  /** The same without hidden lines left out or lines moved, for the signal rules. */
  private calculatedIndicatorBundles: typeof this.indicatorBundles = new WeakMap();
  private axisWidth: number;
  private leftAxisWidth: number;
  private leftAxisMode: 'percentage' | 'absolute' | 'custom';
  private readonly xAxisHeight: number;
  private volumePct: number;
  private logScale = false;
  private showVolume = true;
  private invertPriceScale = false;
  private valueLabelSettings: ChartValueLabelSettings = DEFAULT_CHART_VALUE_LABEL_SETTINGS;
  private futureMarginMode: FutureMarginMode = 'normal';
  private paneHeightOverrides: IndicatorPaneHeights = {};
  private collapsedIndicatorPanes: CollapsedIndicatorPanes = {};
  private paneScaleOverrides: PaneScaleOverrides = {};
  private magnetEnabled = false;
  private magnetStrength: MagnetStrength = 'weak';
  private newDrawingStyler: (drawing: ChartDrawing) => ChartDrawing = (drawing) => drawing;
  private baseTheme: ChartTheme = DARK_THEME;
  private theme: ChartTheme = DARK_THEME;
  private visualSettings: ChartVisualSettings = DEFAULT_CHART_VISUAL_SETTINGS;
  private axisDragState: AxisDragState | null = null;
  private timeframe: ChartTimeframe;
  private chartType: ChartType;
  private signalRules: ChartSignalRule[] = [];
  private gannOverlayCallback: ((ctx: CanvasRenderingContext2D, scaleX: ScaleX, priceScaleY: ScaleY, width: number, height: number) => void) | null = null;
  private pluginOverlayCallbacks = new Map<string, (ctx: CanvasRenderingContext2D, scaleX: ScaleX, priceScaleY: ScaleY, width: number, height: number) => void>();

  registerPluginOverlay(
    id: string,
    callback: (ctx: CanvasRenderingContext2D, scaleX: ScaleX, priceScaleY: ScaleY, width: number, height: number) => void,
  ): () => void {
    this.pluginOverlayCallbacks.set(id, callback);
    this.markDirty();
    return () => this.unregisterPluginOverlay(id);
  }

  unregisterPluginOverlay(id: string): void {
    if (this.pluginOverlayCallbacks.delete(id)) {
      this.markDirty();
    }
  }

  setSignalRules(rules: ChartSignalRule[]): void {
    this.signalRules = rules ?? [];
    this.markDirty();
  }

  /**
   * Registers a callback invoked at the end of every overlay repaint cycle.
   * The callback receives the overlay canvas context and the current coordinate
   * projection functions so external code can draw on top of the chart without
   * needing access to private engine state.
   *
   * Pass `null` to remove a previously registered callback.
   */
  setGannOverlayCallback(
    callback: ((ctx: CanvasRenderingContext2D, scaleX: ScaleX, priceScaleY: ScaleY, width: number, height: number) => void) | null,
  ): void {
    this.gannOverlayCallback = callback;
    this.markDirty();
  }

  setSyncedCrosshairBarIndex(barIndex: number | null): void {
    if (barIndex === null || barIndex < 0 || barIndex >= this.bars.length) {
      if (this.crosshair.visible) {
        this.crosshair = {
          visible: false,
          x: 0,
          y: 0,
          barIndex: -1,
          logicalIndex: -1,
          dateLabel: null,
          paneId: 'price',
          paneTop: 0,
          paneHeight: 0,
          value: 0,
          bar: null,
        };
        this.markOverlayDirty();
      }
      return;
    }
    const bar = this.bars[barIndex];
    if (!bar) return;
    if (this.crosshair.visible && this.crosshair.barIndex === barIndex && this.crosshair.dateLabel === bar.date) return;
    // Its place on the screen is worked out at each draw, because the scales can change under it.
    this.crosshair = { visible: true, x: 0, y: 0, barIndex, logicalIndex: barIndex, dateLabel: bar.date, paneId: 'price', paneTop: 0, paneHeight: 0, value: bar.close, bar };
    this.followedCrosshair = this.crosshair;
    this.markOverlayDirty();
  }

  constructor(container: HTMLDivElement, config: ChartEngineConfig) {
    this.container = container;
    this.symbol = config.symbol ?? '';
    const initialExchange = this.symbol.includes(':') ? this.symbol.split(':', 2)[0] : '';
    this.syncExchangeProfilePolicy(initialExchange);
    this.baseTheme = config.theme;
    this.visualSettings = normalizeChartVisualSettings(config.visualSettings);
    this.theme = resolveChartTheme(this.baseTheme, this.visualSettings);
    this.axisWidth = config.axisWidth ?? SHARED_AXIS_WIDTH;
    this.leftAxisWidth = config.leftAxisWidth ?? 0;
    this.leftAxisMode = config.leftAxisMode ?? 'percentage';
    this.xAxisHeight = config.xAxisHeight ?? PRICE_AXIS_HEADER_HEIGHT;
    this.volumePct = config.volumePct ?? 0.14;
    this.timeframe = config.timeframe ?? 'D';
    this.chartType = config.chartType ?? 'candles';
    this.futureMarginMode = config.futureMarginMode ?? 'tight';
    this.volumeProfileConfig = config.volumeProfileConfig ?? { enabled: false };

    this.baseCanvas = document.createElement('canvas');
    this.overlayCanvas = document.createElement('canvas');
    this.baseCtx = mustGetContext(this.baseCanvas);
    this.overlayCtx = mustGetContext(this.overlayCanvas);

    [this.baseCanvas, this.overlayCanvas].forEach((canvas, index) => {
      canvas.style.position = 'absolute';
      canvas.style.inset = '0';
      canvas.style.width = '100%';
      canvas.style.height = '100%';
      canvas.style.zIndex = String(index + 1);
    });
    this.overlayCanvas.style.cursor = 'default';
  }

  mount(): void {
    this.container.style.position = 'relative';
    this.container.append(this.baseCanvas, this.overlayCanvas);
    this.attachListeners();
    this.resize();
    this.startRenderLoop();
  }

  unmount(): void {
    this.renderLoopActive = false;
    this.stopWatchingPixelRatio();
    this.pendingViewportEmit = false;
    this.indicatorBundles = new WeakMap();
    this.calculatedIndicatorBundles = new WeakMap();
    this.invalidateDrawingHitTestCandidateIndex();
    this.cleanupFns.splice(0).forEach((cleanup) => cleanup());
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.clearCachedRenderState();
    this.baseCanvas.width = 0;
    this.baseCanvas.height = 0;
    this.overlayCanvas.width = 0;
    this.overlayCanvas.height = 0;
    this.baseCanvas.remove();
    this.overlayCanvas.remove();
    this.listeners.clear();
  }

  /** On a screen with another scale the chart has the same size, but other pixels. */
  private watchPixelRatio(): void {
    this.stopWatchingPixelRatio();
    const screen = window.matchMedia?.(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
    if (!screen?.addEventListener) return;
    const onChange = () => this.resize();
    screen.addEventListener('change', onChange);
    this.stopWatchingPixelRatio = () => screen.removeEventListener('change', onChange);
  }

  resize(): void {
    const rect = this.container.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    this.watchPixelRatio();
    [this.baseCanvas, this.overlayCanvas].forEach((canvas) => {
      canvas.width = Math.max(1, Math.floor(rect.width * dpr));
      canvas.height = Math.max(1, Math.floor(rect.height * dpr));
      const ctx = mustGetContext(canvas);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    });
    this.markDirty();
  }

  loadBars(bars: OHLCBar[]): void {
    this.indicatorBundles = new WeakMap();
    this.calculatedIndicatorBundles = new WeakMap();
    this.keepPlacedPointsOnBars(bars);
    this.bars = bars;
    this.invalidateDrawingHitTestCandidateIndex();
    this.conflationCache = null;
    if (this.bars.length === 0) {
      this.viewport = { startIndex: 0, endIndex: 0 };
      this.markDirty();
      return;
    }

    const previousSpan = this.viewport.endIndex - this.viewport.startIndex;
    const span = previousSpan >= 5 ? previousSpan : Math.min(Math.max(this.bars.length, 5), 120);
    const endIndex = this.bars.length + getAllowedFutureBars(span, this.futureMarginMode);
    this.viewport = clampViewport(
      { startIndex: Math.max(endIndex - span, 0), endIndex },
      this.bars.length,
      5,
      this.futureMarginMode,
    );
    this.markDirty();
  }

  /**
   * The points of a drawing that is being placed or dragged, on other bars. When older bars came in
   * front, each stays on its bar. Points on bars that are gone are dropped.
   */
  private keepPlacedPointsOnBars(bars: readonly OHLCBar[]): void {
    if (bars === this.bars || !this.isDrawingInProgress()) return;
    const added = countBarsAddedInFront(this.bars, bars);
    if (added === null) {
      this.dropPlacedPoints();
    } else if (added !== 0) {
      const start = this.pendingAnchorStart;
      const base = this.pendingChannelBase;
      const points = this.pendingMultiAnchors;
      const drag = this.drawingDragState;
      this.pendingAnchorStart = start && { ...start, index: start.index + added };
      this.lastPlaced = this.lastPlaced && { ...this.lastPlaced, index: this.lastPlaced.index + added };
      this.pendingChannelBase = base && { ...base, startIndex: base.startIndex + added, endIndex: base.endIndex + added };
      this.pendingMultiAnchors = points && {
        ...points,
        anchors: points.anchors.map((anchor) => ({ ...anchor, barIndex: anchor.barIndex + added })),
      };
      this.drawingDragState = drag && {
        ...drag,
        anchorIndex: drag.anchorIndex + added,
        baseDrawing: shiftDrawing(drag.baseDrawing, added),
        shown: drag.shown && shiftDrawing(drag.shown, added),
      };
    }
  }

  /** The drawing that is being dragged, while the pointer has it. */
  private liftedDrawing(): ChartDrawing | null {
    return this.drawingDragState?.shown ?? null;
  }

  /** The drawings of the lower canvas: all but the one that is being dragged. */
  private restingDrawings(): ChartDrawing[] {
    const lifted = this.liftedDrawing();
    return lifted ? this.drawings.filter((drawing) => drawing.id !== lifted.id) : this.drawings;
  }

  /** Ends a drag: the drawing stays where the pointer has it, and the chart is told once. */
  private putDraggedDrawingDown(): void {
    const drag = this.drawingDragState;
    this.drawingDragState = null;
    if (!drag?.shown) return;
    const { shown } = drag;
    this.drawings = this.drawings.map((drawing) => (drawing.id === shown.id ? shown : drawing));
    this.invalidateDrawingHitTestCandidateIndex();
    this.markDirty();
    this.emit({ type: 'drawingUpdate', drawing: shown, dragId: drag.dragId });
  }

  /** Ends the drawing that is being placed, and a drag. */
  private dropPlacedPoints(): void {
    this.pendingAnchorStart = null;
    this.pendingChannelBase = null;
    this.pendingMultiAnchors = null;
    this.lastPlaced = null;
    this.drawPress = null;
    this.insidePress = null;
    // The lower canvas was painted without the drawing that is dragged.
    if (this.liftedDrawing()) this.markDirty();
    this.drawingDragState = null;
  }

  setSymbol(symbol: { symbol: string; exchange: string } | null): void {
    const next = symbol ? `${symbol.exchange}:${symbol.symbol}` : '';
    if (next !== this.symbol) this.dropPlacedPoints();
    this.symbol = next;
    this.syncExchangeProfilePolicy(symbol?.exchange ?? '');
    this.markDirty();
  }

  private syncExchangeProfilePolicy(exchange: string): void {
    this.cachedSuppressPrevCloseExchange = exchange;
    this.cachedSuppressPrevCloseFallback =
      resolveExchangeProfile(exchange).suppressPrevCloseFallback === true;
  }

  private shouldSuppressPrevCloseFallback(exchange: string): boolean {
    if (this.cachedSuppressPrevCloseExchange !== exchange) {
      this.syncExchangeProfilePolicy(exchange);
    }
    return this.cachedSuppressPrevCloseFallback;
  }

  /** Where the holidays and the first day of the week of this chart come from, for the places after the last bar. */
  setBarCalendarSource(source: () => Omit<BarCalendar, 'timeframe'>): void {
    this.barCalendarSource = source;
    this.markDirty();
  }

  setBackgroundZones(zones: BackgroundZone[]): void {
    this.backgroundZones = zones;
    this.markDirty();
  }

  setVolumeProfileConfig(config: import('./types').VolumeProfileConfig): void {
    this.volumeProfileConfig = config;
    this.markDirty();
  }

  setHeatmapConfig(config: import('./types').HeatmapConfig | null): void {
    this.heatmapConfig = config;
    this.markDirty();
  }

  setOverlays(overlays: OverlayIndicator[]): void {
    this.indicatorBundles = new WeakMap();
    this.calculatedIndicatorBundles = new WeakMap();
    this.overlays = overlays;
    this.markDirty();
  }

  setCompareOverlays(compareOverlays: ChartCompareOverlay[]): void {
    this.indicatorBundles = new WeakMap();
    this.calculatedIndicatorBundles = new WeakMap();
    this.compareOverlays = compareOverlays;
    this.markDirty();
  }

  setEvents(events: ChartMarkerEvent[]): void {
    this.chartEvents = events;
    this.markDirty();
  }

  setDrawings(drawings: ChartDrawing[]): void {
    const normalizedDrawings = drawings.map((drawing) =>
      drawing.kind === 'longPosition' || drawing.kind === 'shortPosition'
        ? { ...drawing, anchors: normalizePositionAnchors(drawing.kind, drawing.anchors) }
        : drawing,
    );
    this.drawings = this.chartType === 'renko'
      ? normalizedDrawings.map((drawing) => this.withMissingRenkoAnchors(drawing))
      : normalizedDrawings;
    this.invalidateDrawingHitTestCandidateIndex();
    const isGone = (drawingId: string) => !drawings.some((drawing) => drawing.id === drawingId);
    if (this.selectedDrawingId && isGone(this.selectedDrawingId)) this.selectedDrawingId = null;
    if (this.drawingDragState && isGone(this.drawingDragState.drawingId)) this.drawingDragState = null;
    this.markDirty();
  }

  setSelectedDrawingId(drawingId: string | null): void {
    this.selectedDrawingId = drawingId;
    this.markDirty();
  }

  /** True while a drawing is being dragged, or has some of its points but not all. */
  isDrawingInProgress(): boolean {
    return this.drawingDragState !== null
      || this.pendingAnchorStart !== null
      || this.pendingChannelBase !== null
      || this.pendingMultiAnchors !== null;
  }

  pickDrawingAt(offsetX: number, offsetY: number): ChartDrawing | null {
    const pointerState = this.getPointerState(offsetX, offsetY);
    if (!pointerState) {
      return null;
    }

    return this.hitTestDrawing(pointerState)?.drawing ?? null;
  }

  /** The same drawing once more, a little to the right and lower, so that both can be seen. */
  shiftedCopy(drawing: ChartDrawing, by = 18): ChartDrawing | null {
    const rect = this.container.getBoundingClientRect();
    if (!this.bars.length || rect.width <= 0 || rect.height <= 0) return null;
    const renderState = this.getCachedOrFreshRenderState(rect.width, rect.height);
    const { layout, scaleX, pricePane } = renderState;
    const pane = drawing.kind === 'vline' ? pricePane : this.findPaneContext(renderState, this.getDrawingPaneId(drawing));
    if (!pane || pane.collapsed) return null;
    // It is moved as by the pointer, so it goes as far on the screen on every scale. No key and no magnet counts.
    const across = Math.max(by, scaleX.barWidth);
    const middle = pane.plotHeight / 2;
    const { keys, magnetEnabled } = this;
    this.keys = { shift: false, magnet: false };
    this.magnetEnabled = false;
    const moved = this.buildUpdatedDrawingFromPointer(
      {
        dragId: 0,
        drawingId: drawing.id,
        mode: 'move',
        pressX: 0,
        pressY: 0,
        anchorIndex: scaleX.toIndex(0),
        anchorPrice: pane.scaleY.toPrice(middle),
        started: true,
        baseDrawing: drawing,
        shown: null,
      },
      {
        renderState,
        layout,
        scaleX,
        pane,
        isInAxis: false,
        isInPlot: true,
        chartX: across,
        clampedX: across,
        clampedY: pane.top + middle + by,
        localY: middle + by,
        barIndex: anchorIndexAt(scaleX.toIndex(across)),
        price: pane.scaleY.toPrice(middle + by),
      },
      { x: across, y: by },
    );
    this.keys = keys;
    this.magnetEnabled = magnetEnabled;
    return moved && { ...moved, id: crypto.randomUUID(), locked: false };
  }

  pickBarAt(offsetX: number, offsetY: number): OHLCBar | null {
    const pointerState = this.getPointerState(offsetX, offsetY);
    if (!pointerState || pointerState.isInAxis) {
      return null;
    }
    const idx = Math.round(pointerState.barIndex);
    if (idx < 0 || idx >= this.bars.length) {
      return null;
    }
    return this.bars[idx] ?? null;
  }

  setDrawingTool(tool: DrawingTool): void {
    // The points placed so far belong to the tool they were placed with.
    if (tool !== this.drawingTool) this.dropPlacedPoints();
    this.drawingTool = tool;
    this.overlayCanvas.style.cursor = resolvePointerCursor(tool);
    this.markOverlayDirty();
  }

  setIndicatorPaneHeights(heights: IndicatorPaneHeights): void {
    this.paneHeightOverrides = { ...heights };
    this.markDirty();
  }

  setCollapsedIndicatorPanes(collapsedIndicatorPanes: CollapsedIndicatorPanes): void {
    this.collapsedIndicatorPanes = { ...collapsedIndicatorPanes };
    this.markDirty();
  }

  setPaneScaleOverrides(overrides: PaneScaleOverrides): void {
    this.paneScaleOverrides = { ...overrides };
    this.markDirty();
  }

  setLogScale(enabled: boolean): void {
    this.logScale = enabled;
    this.markDirty();
  }

  setShowVolume(show: boolean): void {
    this.showVolume = show;
    this.markDirty();
  }

  setInvertPriceScale(enabled: boolean): void {
    this.invertPriceScale = enabled;
    this.markDirty();
  }

  setShowValueLabels(show: boolean): void {
    this.valueLabelSettings = setAllChartValueLabelVisibility(show, this.valueLabelSettings);
    this.markDirty();
  }

  setValueLabelSettings(settings: Partial<ChartValueLabelSettings>): void {
    this.valueLabelSettings = normalizeChartValueLabelSettings({
      ...this.valueLabelSettings,
      ...settings,
    });
    this.markDirty();
  }

  setLeftAxisWidth(width: number): void {
    if (this.leftAxisWidth === width) return;
    this.leftAxisWidth = width;
    this.markDirty();
  }

  setTimeframe(timeframe: ChartTimeframe): void {
    if (timeframe !== this.timeframe) this.dropPlacedPoints();
    this.timeframe = timeframe;
    this.invalidateDrawingHitTestCandidateIndex();
    this.markDirty();
  }

  /** App-wide "Bar compression": bars narrower than one pixel are drawn merged. Off by default. */
  setBarCompression(enabled: boolean): void {
    if (this.barCompressionEnabled === enabled) return;
    this.barCompressionEnabled = enabled;
    this.conflationCache = null;
    this.markDirty();
  }

  /** The formulas were changed for the ones in Rust or back. The results of the others are left out by the cache. */
  setRustIndicators(inUse: boolean): void {
    if (this.rustIndicatorsInUse === inUse) return;
    this.rustIndicatorsInUse = inUse;
    this.markDirty();
  }

  setChartType(chartType: ChartType): void {
    if (chartType !== this.chartType) this.dropPlacedPoints();
    this.chartType = chartType;
    if (chartType === 'renko') {
      this.drawings = this.drawings.map((drawing) => this.withMissingRenkoAnchors(drawing));
    }
    this.invalidateDrawingHitTestCandidateIndex();
    this.markDirty();
  }

  setFutureMarginMode(mode: FutureMarginMode): void {
    this.futureMarginMode = mode;
    this.viewport = clampViewport(this.viewport, this.bars.length, 5, this.futureMarginMode);
    this.markDirty();
  }

  setMagnet(enabled: boolean, strength: MagnetStrength): void {
    this.magnetEnabled = enabled;
    this.magnetStrength = strength;
    this.markDirty();
  }

  /** Gives the drawings that the user makes here, and their previews, the style they are to begin with. */
  setNewDrawingStyler(styler: (drawing: ChartDrawing) => ChartDrawing): void {
    this.newDrawingStyler = styler;
  }

  setCanvasPriceLegendEnabled(enabled: boolean): void {
    if (this.canvasPriceLegendEnabled === enabled) {
      return;
    }

    this.canvasPriceLegendEnabled = enabled;
    this.markDirty();
  }

  captureScreenshot(): HTMLCanvasElement {
    const screenshot = document.createElement('canvas');
    screenshot.width = this.baseCanvas.width;
    screenshot.height = this.baseCanvas.height;
    const context = mustGetContext(screenshot);

    context.drawImage(this.baseCanvas, 0, 0);
    context.drawImage(this.overlayCanvas, 0, 0);

    return screenshot;
  }

  setViewport(viewport: Viewport): void {
    const nextViewport = clampViewport(viewport, this.bars.length, 5, this.futureMarginMode);
    if (
      Math.abs(this.viewport.startIndex - nextViewport.startIndex) < 0.001 &&
      Math.abs(this.viewport.endIndex - nextViewport.endIndex) < 0.001
    ) {
      return;
    }

    this.viewport = nextViewport;
    this.markDirty();
  }

  setTheme(theme: ChartTheme): void {
    this.baseTheme = theme;
    this.theme = resolveChartTheme(this.baseTheme, this.visualSettings);
    this.markDirty();
  }

  setVisualSettings(settings: ChartVisualSettings): void {
    this.visualSettings = normalizeChartVisualSettings(settings);
    this.theme = resolveChartTheme(this.baseTheme, this.visualSettings);
    this.markDirty();
  }

  getAxisWidth(): number {
    return this.axisWidth;
  }

  on(listener: ChartEventListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private scheduleViewportChangeEmit(): void {
    this.pendingViewportEmit = true;
  }

  private flushPendingViewportEmit(): void {
    if (!this.pendingViewportEmit) {
      return;
    }
    this.pendingViewportEmit = false;
    this.emit({ type: 'viewportChange', viewport: this.viewport });
  }

  private attachListeners(): void {
    const resizeObserver = new ResizeObserver(() => this.resize());
    resizeObserver.observe(this.container);
    this.cleanupFns.push(() => resizeObserver.disconnect());

    let lastMove: { clientX: number; clientY: number } | null = null;

    /** The place of the pointer on the canvas. */
    const placeOf = (event: { clientX: number; clientY: number }) => {
      const { left, top } = this.overlayCanvas.getBoundingClientRect();
      return { x: event.clientX - left, y: event.clientY - top };
    };

    const onMouseMove = (event: Pick<MouseEvent, 'clientX' | 'clientY' | 'shiftKey' | 'ctrlKey' | 'metaKey'>) => {
      lastMove = { clientX: event.clientX, clientY: event.clientY };
      this.readKeys(event);
      const { x, y } = placeOf(event);
      const pointerState = this.getPointerState(x, y);
      if (!pointerState) {
        return;
      }

      this.crosshair = computeCrosshair(
        pointerState.chartX,
        pointerState.clampedY,
        this.bars,
        pointerState.scaleX,
        this.viewport,
        pointerState.layout.chartWidth,
        pointerState.layout.contentHeight,
        {
          paneId: pointerState.pane.id,
          paneTop: pointerState.pane.top,
          paneHeight: pointerState.pane.height,
          value: pointerState.price,
          timeframe: this.timeframe,
          marketDays: this.barCalendarSource(),
        },
      );

      if (!pointerState.isInPlot) {
        this.crosshair.visible = false;
      }

      this.emit({ type: 'crosshairMove', crosshair: this.crosshair });

      if (this.axisDragState) {
        const nextRange = this.buildAxisDraggedScaleRange(this.axisDragState, event.clientY);
        if (nextRange) {
          this.paneScaleOverrides = {
            ...this.paneScaleOverrides,
            [this.axisDragState.paneId]: nextRange,
          };
          this.emit({
            type: 'paneScaleChange',
            paneId: this.axisDragState.paneId,
            paneScaleRange: nextRange,
          });
        }
        this.overlayCanvas.style.cursor = 'ns-resize';
        this.markDirty();
        return;
      }

      const drag = this.drawingDragState;
      if (drag) {
        if (!drag.started && Math.hypot(x - drag.pressX, y - drag.pressY) < DRAG_START_PX) {
          this.markOverlayDirty();
          return;
        }
        drag.started = true;
        const wasLifted = drag.shown !== null;
        drag.shown = this.buildUpdatedDrawingFromPointer(drag, pointerState, { x: x - drag.pressX, y: y - drag.pressY }) ?? drag.shown;
        this.overlayCanvas.style.cursor = 'grabbing';
        // The candles are painted once more without the drawing. After that only the upper canvas changes.
        if (!wasLifted && drag.shown) this.markDirty();
        else this.markOverlayDirty();
        return;
      }

      if (this.insidePress) {
        if (Math.hypot(x - this.insidePress.x, y - this.insidePress.y) < DRAG_START_PX) {
          this.markOverlayDirty();
          return;
        }
        this.insidePress = null;
      }

      if (this.isPanning) {
        const scaleX = buildScaleX(this.panStartViewport, pointerState.layout.chartWidth);
        this.viewport = panViewport(
          this.panStartViewport,
          x - this.panStartX,
          scaleX,
          this.bars.length,
          this.futureMarginMode,
        );
        this.scheduleViewportChangeEmit();
        this.overlayCanvas.style.cursor = 'grabbing';
        this.markDirty();
        return;
      }

      if (pointerState.isInAxis && pointerState.isInPlot && this.canAdjustPaneScale(pointerState.renderState, pointerState.pane.id)) {
        this.overlayCanvas.style.cursor = 'ns-resize';
      } else {
        const hit = this.isPointing() ? this.hitTestDrawing(pointerState) : null;
        this.overlayCanvas.style.cursor = hit ? resolveDrawingHitCursor(hit) : resolvePointerCursor(this.drawingTool);
      }
      this.markOverlayDirty();
    };

    // Keep active pan, drawing, and Y-axis drags smooth when the pointer leaves the canvas.
    const onWindowMouseMove = (event: MouseEvent) => {
      if (!this.isPanning && !this.drawingDragState && !this.axisDragState) {
        return;
      }
      if (event.target === this.overlayCanvas) {
        return;
      }
      onMouseMove(event);
    };

    const onMouseDown = (event: MouseEvent) => {
      if (event.button !== 0) {
        return;
      }

      this.readKeys(event);
      // A release that never came, for example because another window took it.
      this.putDraggedDrawingDown();
      const { x, y } = placeOf(event);
      const pointerState = this.getPointerState(x, y);
      if (!pointerState) {
        return;
      }

      if (pointerState.isInAxis) {
        if (pointerState.isInPlot && this.canAdjustPaneScale(pointerState.renderState, pointerState.pane.id)) {
          const range = this.getPaneVisibleRange(pointerState.renderState, pointerState.pane.id);
          if (range) {
            const paneLogScale = pointerState.pane.id === 'price' && this.logScale;
            const paneInvertScale = pointerState.pane.id === 'price' && this.invertPriceScale;
            this.axisDragState = {
              paneId: pointerState.pane.id,
              ratio: this.getPaneScaleAnchorRatio(pointerState.localY, pointerState.pane.plotHeight, paneInvertScale),
              range,
              startClientY: event.clientY,
              logScale: paneLogScale,
            };
            this.overlayCanvas.style.cursor = 'ns-resize';
          }
        }
        return;
      }

      if (!this.isPointing()) {
        const isFirstPoint = !this.isDrawingInProgress();
        this.placePoint(x, y);
        this.drawPress = isFirstPoint && this.pendingAnchorStart ? { x, y } : null;
        return;
      }

      const hit = this.hitTestDrawing(pointerState);
      // Review item 9: a locked drawing cannot be moved, so pressing on one selects it and the
      // drag then pans the chart (before, the press was swallowed and nothing moved). This is
      // what lets the chart be dragged from inside an Auto Draw preview zone.
      const lockedHit = Boolean(hit?.drawing.locked && !hit.inside);
      if (hit?.inside) {
        // Inside a shape the chart is moved, as beside it. A click there selects the shape.
        this.insidePress = { drawingId: hit.drawing.id, x, y };
      } else if (hit && lockedHit) {
        this.selectedDrawingId = hit.drawing.id;
        this.emit({ type: 'drawingSelect', drawingId: hit.drawing.id });
        this.markDirty();
      } else if (hit) {
        this.selectedDrawingId = hit.drawing.id;
        lastDragId += 1;
        this.drawingDragState = {
          dragId: lastDragId,
          drawingId: hit.drawing.id,
          mode: hit.mode,
          anchorOrdinal: hit.anchorOrdinal,
          pressX: x,
          pressY: y,
          anchorIndex: pointerState.scaleX.toIndex(pointerState.clampedX),
          anchorPrice: pointerState.price,
          started: false,
          baseDrawing: hit.drawing,
          shown: null,
        };
        this.emit({ type: 'drawingSelect', drawingId: hit.drawing.id });
        this.markDirty();
        return;
      }

      if (!lockedHit && this.selectedDrawingId) {
        this.selectedDrawingId = null;
        this.emit({ type: 'drawingSelect', drawingId: null });
      }

      if (!pointerState.isInPlot) {
        return;
      }

      this.isPanning = true;
      this.panStartX = x;
      this.panStartViewport = this.viewport;
      this.overlayCanvas.style.cursor = 'grabbing';
    };

    /** Ends a pan or a drag, and gives the pointer its cursor back. */
    const endPress = () => {
      this.isPanning = false;
      this.putDraggedDrawingDown();
      this.insidePress = null;
      this.drawPress = null;
      this.axisDragState = null;
      this.flushPendingViewportEmit();
      this.overlayCanvas.style.cursor = resolvePointerCursor(this.drawingTool);
      this.markOverlayDirty();
    };

    const onMouseUp = (event: MouseEvent) => {
      const { drawPress, insidePress } = this;
      endPress();
      if (insidePress) {
        this.selectedDrawingId = insidePress.drawingId;
        this.emit({ type: 'drawingSelect', drawingId: insidePress.drawingId });
        this.markDirty();
      }
      if (drawPress) {
        const { x, y } = placeOf(event);
        if (Math.hypot(x - drawPress.x, y - drawPress.y) >= DRAW_BY_DRAG_PX) {
          this.readKeys(event);
          this.placePoint(x, y);
        }
      }
    };

    const onWindowBlur = () => {
      this.keys = { shift: false, magnet: false };
      if (this.isPanning || this.drawingDragState || this.axisDragState || this.drawPress) endPress();
    };

    /** Shift and Ctrl work at once, also while the pointer stands still. Esc gives up a drag. */
    const onKey = (event: KeyboardEvent) => {
      const drag = this.drawingDragState;
      if (event.key === 'Escape' && event.type === 'keydown' && drag) {
        event.preventDefault();
        event.stopImmediatePropagation();
        // The list of drawings still has it at its old place.
        if (drag.shown) this.markDirty();
        this.drawingDragState = null;
        endPress();
        return;
      }
      if (event.repeat || !['Shift', 'Control', 'Meta'].includes(event.key) || this.isPanning || this.axisDragState) return;
      if (lastMove && (drag?.started || (!this.isPointing() && this.crosshair.visible))) {
        const { shiftKey, ctrlKey, metaKey } = event;
        onMouseMove({ ...lastMove, shiftKey, ctrlKey, metaKey });
      }
    };

    const onMouseLeave = () => {
      lastMove = null;
      if (this.isPanning || this.drawingDragState || this.axisDragState) {
        return;
      }
      this.crosshair = { visible: false, x: 0, y: 0, barIndex: -1, logicalIndex: -1, dateLabel: null, paneId: 'price', paneTop: 0, paneHeight: 0, value: 0, bar: null };
      this.overlayCanvas.style.cursor = resolvePointerCursor(this.drawingTool);
      this.emit({ type: 'crosshairMove', crosshair: this.crosshair });
      this.markOverlayDirty();
    };

    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      if (!this.bars.length) {
        return;
      }

      const rect = this.overlayCanvas.getBoundingClientRect();
      const pointerState = this.getPointerState(event.clientX - rect.left, event.clientY - rect.top, rect.width, rect.height);
      if (!pointerState) {
        return;
      }

      const action = classifyChartWheelAction(event, rect.height, {
        isInAxis: pointerState.isInAxis,
      });
      if (action.kind === 'none') {
        return;
      }

      if (action.kind === 'pan') {
        this.viewport = panViewport(
          this.viewport,
          action.panDeltaPx,
          pointerState.scaleX,
          this.bars.length,
          this.futureMarginMode,
        );
      } else {
        const pivotIndex = (this.viewport.startIndex + this.viewport.endIndex) / 2;
        this.viewport = zoomViewport(
          this.viewport,
          pivotIndex,
          action.zoomFactor,
          this.bars.length,
          this.futureMarginMode,
        );
      }

      const nextScaleX = buildScaleX(this.viewport, pointerState.layout.chartWidth);
      this.crosshair = computeCrosshair(
        pointerState.clampedX,
        pointerState.clampedY,
        this.bars,
        nextScaleX,
        this.viewport,
        pointerState.layout.chartWidth,
        pointerState.layout.contentHeight,
        {
          paneId: pointerState.pane.id,
          paneTop: pointerState.pane.top,
          paneHeight: pointerState.pane.height,
          value: pointerState.price,
          timeframe: this.timeframe,
          marketDays: this.barCalendarSource(),
        },
      );

      if (!pointerState.isInPlot) {
        this.crosshair.visible = false;
      }

      this.emit({ type: 'crosshairMove', crosshair: this.crosshair });
      this.scheduleViewportChangeEmit();
      this.markDirty();
    };

    const onDoubleClick = (event: MouseEvent) => {
      const rect = this.overlayCanvas.getBoundingClientRect();
      const pointerState = this.getPointerState(event.clientX - rect.left, event.clientY - rect.top, rect.width, rect.height);
      if (!pointerState) {
        return;
      }

      // 1. Double-click on Price Axis or Indicator Axis -> Auto-fit / Reset vertical scale for that pane
      if (pointerState.isInAxis && this.canAdjustPaneScale(pointerState.renderState, pointerState.pane.id)) {
        if (this.paneScaleOverrides[pointerState.pane.id]) {
          const nextOverrides = { ...this.paneScaleOverrides };
          delete nextOverrides[pointerState.pane.id];
          this.paneScaleOverrides = nextOverrides;
        }
        this.emit({ type: 'paneScaleChange', paneId: pointerState.pane.id, paneScaleRange: null });
        this.markDirty();
        return;
      }

      // 2. Double-click on bottom Date/Time Axis -> Reset horizontal viewport
      const offsetY = event.clientY - rect.top;
      const offsetX = event.clientX - rect.left;
      const isBottomDateAxis =
        offsetY >= pointerState.layout.contentHeight &&
        offsetX >= pointerState.layout.leftAxisWidth &&
        offsetX <= pointerState.layout.leftAxisWidth + pointerState.layout.chartWidth;

      if (isBottomDateAxis) {
        const span = Math.min(Math.max(this.bars.length, 5), 120);
        const endIndex = Math.max(this.bars.length + getAllowedFutureBars(span, this.futureMarginMode), span);
        this.viewport = clampViewport(
          { startIndex: Math.max(endIndex - span, 0), endIndex },
          this.bars.length,
          5,
          this.futureMarginMode,
        );
        this.pendingViewportEmit = false;
        this.emit({ type: 'viewportChange', viewport: this.viewport });
        this.markDirty();
        return;
      }

      // 3. Double-click during drawing mode -> cancel pending anchors
      if (!this.isPointing()) {
        this.dropPlacedPoints();
        this.markDirty();
        return;
      }

      // 4. Double-click on Text drawing is handled by inline editor
      if (this.hitTestDrawing(pointerState)?.drawing.kind === 'text') {
        return;
      }

      // 5. Double-click on main chart body (candles / canvas) -> Do not reset viewport
    };

    this.overlayCanvas.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mousemove', onWindowMouseMove);
    this.overlayCanvas.addEventListener('mousedown', onMouseDown);
    window.addEventListener('mouseup', onMouseUp);
    window.addEventListener('blur', onWindowBlur);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('keyup', onKey, true);
    this.overlayCanvas.addEventListener('mouseleave', onMouseLeave);
    this.overlayCanvas.addEventListener('wheel', onWheel, { passive: false });
    this.overlayCanvas.addEventListener('dblclick', onDoubleClick);

    this.cleanupFns.push(() => this.overlayCanvas.removeEventListener('mousemove', onMouseMove));
    this.cleanupFns.push(() => window.removeEventListener('mousemove', onWindowMouseMove));
    this.cleanupFns.push(() => this.overlayCanvas.removeEventListener('mousedown', onMouseDown));
    this.cleanupFns.push(() => window.removeEventListener('mouseup', onMouseUp));
    this.cleanupFns.push(() => window.removeEventListener('blur', onWindowBlur));
    this.cleanupFns.push(() => window.removeEventListener('keydown', onKey, true));
    this.cleanupFns.push(() => window.removeEventListener('keyup', onKey, true));
    this.cleanupFns.push(() => this.overlayCanvas.removeEventListener('mouseleave', onMouseLeave));
    this.cleanupFns.push(() => this.overlayCanvas.removeEventListener('wheel', onWheel));
    this.cleanupFns.push(() => this.overlayCanvas.removeEventListener('dblclick', onDoubleClick));
  }

  private startRenderLoop(): void {
    this.renderLoopActive = true;
    this.scheduleRenderFrame();
  }

  private scheduleRenderFrame(): void {
    if (!this.renderLoopActive || this.renderingFrame || this.rafId !== null
      || (!this.isDirty && !this.isOverlayDirty)) return;
    this.rafId = requestAnimationFrame(() => {
      this.rafId = null;
      this.flushRenderFrame();
    });
  }

  /**
   * The bars to draw the price series and the volume with. With "Bar compression" on, bars
   * narrower than one pixel are drawn merged; everything else in the chart keeps the bars
   * themselves. Renko bricks are not bars of time and are never merged.
   */
  private getActiveConflation(barWidthPx: number): { bars: OHLCBar[]; factor: number } {
    if (!this.barCompressionEnabled || this.chartType === 'renko' || this.bars.length === 0) {
      return { bars: this.bars, factor: 1 };
    }
    const factor = pickConflationFactor(barWidthPx);
    if (factor === 1) return { bars: this.bars, factor: 1 };
    // The last bar can change in place while a feed runs.
    const last = this.bars[this.bars.length - 1];
    const signature = `${this.bars.length}:${last.timestamp}:${last.open}:${last.high}:${last.low}:${last.close}:${last.volume}`;
    if (this.conflationCache?.source !== this.bars || this.conflationCache.signature !== signature) {
      this.conflationCache = { source: this.bars, signature, levels: new Map() };
    }
    let bars = this.conflationCache.levels.get(factor);
    if (!bars) {
      bars = conflateBars(this.bars, factor);
      this.conflationCache.levels.set(factor, bars);
    }
    return { bars, factor };
  }

  private renderBase(): void {
    this.baseRenderCount += 1;
    this.scannerLabelBoxes.clear();
    this.invalidateDrawingHitTestCandidateIndex();
    const rect = this.container.getBoundingClientRect();
    const width = rect.width;
    const height = rect.height;
    this.baseCtx.clearRect(0, 0, width, height);
    this.baseCtx.fillStyle = this.theme.background;
    this.baseCtx.fillRect(0, 0, width, height);

    if (this.bars.length === 0) {
      this.clearCachedRenderState();
      const layout = computeChartLayout(
        width,
        height,
        this.axisWidth,
        this.leftAxisWidth,
        this.xAxisHeight,
        0,
        [],
      );
      const axisX = width - layout.axisWidth - layout.priceAxisGap;

      this.baseCtx.fillStyle = this.theme.axisBackground;
      this.baseCtx.fillRect(Math.floor(axisX), 0, Math.ceil(layout.axisWidth), layout.priceHeight);
      this.baseCtx.strokeStyle = this.theme.panelBorder;
      this.baseCtx.lineWidth = 1;
      this.baseCtx.beginPath();
      this.baseCtx.moveTo(Math.floor(axisX) + 0.5, 0);
      this.baseCtx.lineTo(Math.floor(axisX) + 0.5, layout.priceHeight);
      this.baseCtx.stroke();

      if (layout.leftAxisWidth > 0) {
        this.baseCtx.fillStyle = this.theme.axisBackground;
        this.baseCtx.fillRect(0, 0, Math.ceil(layout.leftAxisWidth), layout.priceHeight);
        this.baseCtx.beginPath();
        this.baseCtx.moveTo(Math.floor(layout.leftAxisWidth) - 0.5, 0);
        this.baseCtx.lineTo(Math.floor(layout.leftAxisWidth) - 0.5, layout.priceHeight);
        this.baseCtx.stroke();
      }

      drawXAxis(
        this.baseCtx,
        [],
        buildScaleX({ startIndex: 0, endIndex: 1 }, layout.chartWidth),
        width,
        height,
        this.theme,
        this.xAxisHeight,
      );

      const centerX = layout.leftAxisWidth + layout.chartWidth / 2;
      const centerY = layout.priceHeight / 2;

      this.baseCtx.fillStyle = '#546e7a';
      this.baseCtx.font = '12px "Segoe UI", sans-serif';
      this.baseCtx.textAlign = 'center';
      this.baseCtx.textBaseline = 'middle';
      this.baseCtx.fillText('No chart data loaded', centerX, centerY);
      this.baseCtx.textAlign = 'start';
      this.baseCtx.textBaseline = 'alphabetic';
      return;
    }

    const renderState = this.getRenderState(width, height);
    this.cacheRenderState(renderState, width, height);
    const { layout, scaleX, xTicks, separators, priceScaleY, pricePane, compareRenderables, overlayRenderables, indicatorPanes } = renderState;
    // Only the price series and the volume are drawn with these; all else keeps the bars themselves.
    const { bars: renderBars, factor: conflationFactor } = this.getActiveConflation(scaleX.barWidth);
    const renderViewport = {
      startIndex: this.viewport.startIndex / conflationFactor,
      endIndex: this.viewport.endIndex / conflationFactor,
    };

    const volumeOverlayHeight = Math.min(layout.volumeHeight, pricePane.plotHeight);
    const volumeOverlayTop = Math.max(pricePane.plotHeight - volumeOverlayHeight, 0);

    const axisX = width - layout.axisWidth - layout.priceAxisGap;

    // Draw Price Pane Axis Background (full height)
    this.baseCtx.fillStyle = this.theme.axisBackground;
    this.baseCtx.fillRect(Math.floor(axisX), 0, Math.ceil(layout.axisWidth), layout.priceHeight);
    this.baseCtx.strokeStyle = this.theme.panelBorder;
    this.baseCtx.lineWidth = 1;
    this.baseCtx.beginPath();
    this.baseCtx.moveTo(Math.floor(axisX) + 0.5, 0);
    this.baseCtx.lineTo(Math.floor(axisX) + 0.5, layout.priceHeight);
    this.baseCtx.stroke();

    if (layout.leftAxisWidth > 0) {
      this.baseCtx.fillStyle = this.theme.axisBackground;
      this.baseCtx.fillRect(0, 0, Math.ceil(layout.leftAxisWidth), layout.priceHeight);
      this.baseCtx.beginPath();
      this.baseCtx.moveTo(Math.floor(layout.leftAxisWidth) - 0.5, 0);
      this.baseCtx.lineTo(Math.floor(layout.leftAxisWidth) - 0.5, layout.priceHeight);
      this.baseCtx.stroke();
    }

    this.baseCtx.save();
    // Clip chart content to plot area
    this.baseCtx.save();
    this.baseCtx.translate(layout.leftAxisWidth, pricePane.legendHeight);
    this.baseCtx.beginPath();
    this.baseCtx.rect(0, 0, layout.chartWidth, pricePane.plotHeight);
    this.baseCtx.clip();

    const renderScaleX = buildScaleX(renderViewport, layout.chartWidth);

    // --- Background Zones (before grid) ---
    if (this.backgroundZones.length > 0) {
      drawBackgroundZones(this.baseCtx, this.backgroundZones, this.viewport, scaleX, pricePane.plotHeight);
    }

    drawGrid(this.baseCtx, layout.chartWidth, pricePane.plotHeight, priceScaleY, this.theme);
    drawVerticalGrid(this.baseCtx, xTicks, scaleX, pricePane.plotHeight, this.theme);
    drawIntradaySeparators(this.baseCtx, separators, scaleX, pricePane.plotHeight, this.theme);

    if (this.visualSettings.watermarkVisible && this.symbol) {
      this.drawWatermark(this.baseCtx, layout.chartWidth, pricePane.plotHeight);
    }
    
    // --- Volume Profile (before candles) ---
    if (this.volumeProfileConfig?.enabled) {
      const vpBuckets = computeVolumeProfile(
        this.bars,
        Math.floor(this.viewport.startIndex),
        Math.ceil(this.viewport.endIndex),
        this.volumeProfileConfig.bucketCount ?? 24,
      );
      drawVolumeProfile(
        this.baseCtx,
        vpBuckets,
        priceScaleY,
        layout.chartWidth,
        this.volumeProfileConfig,
      );
    }

    if (this.heatmapConfig && this.heatmapConfig.cells.length > 0) {
      // The cells are numbered by the bars themselves, not by merged bars.
      drawHeatmap(this.baseCtx, this.heatmapConfig.cells, this.viewport, scaleX, priceScaleY, this.heatmapConfig);
    }

    if (volumeOverlayHeight > 0) {
      drawVolume(this.baseCtx, renderBars, renderViewport, renderScaleX, volumeOverlayHeight, volumeOverlayTop, this.theme);
    }
    overlayRenderables.forEach((overlay) => {
      if (overlay.zones?.length) {
        drawOverlayZones(
          this.baseCtx,
          overlay.zones,
          this.viewport,
          scaleX,
          priceScaleY,
          layout.chartWidth,
          pricePane.plotHeight,
        );
      }
    });
    if (this.chartType === 'line') {
      drawLine(
        this.baseCtx,
        renderBars.map((b) => b.close),
        renderViewport,
        renderScaleX,
        priceScaleY,
        this.theme.candleUp,
        1.8,
      );
    } else if (this.chartType === 'area') {
      drawArea(
        this.baseCtx,
        renderBars.map((b) => b.close),
        renderViewport,
        renderScaleX,
        priceScaleY,
        this.theme.candleUp,
        'rgba(34, 197, 94, 0.25)',
        'rgba(34, 197, 94, 0.0)',
        1.8,
        pricePane.plotHeight,
      );
    } else if (this.chartType === 'bar') {
      drawBars(this.baseCtx, renderBars, renderViewport, renderScaleX, priceScaleY, this.theme);
    } else if (this.chartType === 'baseline') {
      const baselinePrice = this.bars[0]?.close ?? 0;
      drawBaseline(
        this.baseCtx,
        renderBars.map((b) => b.close),
        renderViewport,
        renderScaleX,
        priceScaleY,
        baselinePrice,
        'rgba(34, 197, 94, 0.15)',
        'rgba(239, 68, 68, 0.15)',
        1.8,
        pricePane.plotHeight,
      );
    } else if (this.chartType === 'hlcArea') {
      drawHLCArea(this.baseCtx, renderBars, renderViewport, renderScaleX, priceScaleY, this.theme);
    } else if (this.chartType === 'renko') {
      drawRenkoBricks(this.baseCtx, renderBars, renderViewport, renderScaleX, priceScaleY, this.theme);
    } else {
      drawCandles(this.baseCtx, renderBars, renderViewport, renderScaleX, priceScaleY, this.theme);
    }
    compareRenderables.forEach((compare) => {
      drawLine(
        this.baseCtx,
        compare.normalizedValues,
        this.viewport,
        scaleX,
        priceScaleY,
        compare.color,
        1.6,
      );
    });
    overlayRenderables.forEach((overlay) => {
      const band = overlay.band;
      if (band && band.visible !== false) {
        drawBollingerBand(
          this.baseCtx,
          band.upper,
          band.lower,
          this.viewport,
          scaleX,
          priceScaleY,
          band.color,
          band.opacity,
          band.downColor,
          band.downOpacity,
        );
      }
      overlay.lines.forEach((line) => {
        drawIndicatorLine(this.baseCtx, line, this.viewport, scaleX, priceScaleY, pricePane.plotHeight, 1.5);
      });
      if (overlay.points) {
        drawPoints(
          this.baseCtx,
          overlay.points.values,
          this.viewport,
          scaleX,
          priceScaleY,
          overlay.points.color,
          overlay.points.radius,
        );
      }
      if (overlay.markers?.length) {
        drawMarkers(
          this.baseCtx,
          overlay.markers,
          this.bars,
          this.viewport,
          scaleX,
          priceScaleY,
          pricePane.plotHeight,
          this.crosshair.visible ? this.crosshair.barIndex : null,
        );
      }
    });

    if (this.signalRules.length > 0) {
      // Rules read the calculated values, so moving or smoothing a line does not change a signal.
      // And the bars themselves, never merged ones: a merged bar would give another signal.
      const bundle = this.getIndicatorBundle(this.bars, false);
      const signalMarkers = evaluateSignalRules(this.bars, bundle, this.signalRules, this.overlays);
      if (signalMarkers.length > 0) {
        drawSignalMarkers(
          this.baseCtx,
          signalMarkers,
          (barIdx) => scaleX.toPixel(barIdx),
          (price) => priceScaleY.toPixel(price),
        );
      }
    }
    this.prepareScannerLabelBoxes(pricePane.id, scaleX, priceScaleY, layout.chartWidth, pricePane.plotHeight);
    const drawings = this.restingDrawings();
    drawings
      .filter((drawing) => this.shouldRenderDrawingInPane(drawing, pricePane.id))
      .forEach((drawing) => this.paintDrawing(this.baseCtx, drawing, scaleX, priceScaleY, layout.chartWidth, pricePane.plotHeight));
    drawEventMarkers(
      this.baseCtx,
      this.buildEventMarkers(scaleX, pricePane.plotHeight),
      pricePane.plotHeight,
      this.theme,
    );
    this.baseCtx.restore();

    this.baseCtx.save();
    this.baseCtx.translate(0, pricePane.legendHeight);
    drawLastPriceMarker(
      this.baseCtx,
      this.bars[this.bars.length - 1].close,
      lastPriceColorReference(this.bars[this.bars.length - 1], isIntradayChartTimeframe(this.timeframe)),
      priceScaleY,
      width,
      this.theme,
      layout.axisWidth,
    );

    const pricePaneTags = this.layoutPriceTags(renderState, layout.axisWidth);
    const priceOccupiedRanges = pricePaneTags.map((tag) => ({ top: tag.top, bottom: tag.top + tag.height }));

    drawYAxis(
      this.baseCtx,
      width,
      pricePane.plotHeight,
      priceScaleY,
      this.theme,
      layout.axisWidth,
      layout.priceAxisGap,
      0,
      Boolean(this.paneScaleOverrides.price),
      this.logScale,
      false, // drawBackground = false
      priceOccupiedRanges,
      'right',
      2,
    );

    if (layout.leftAxisWidth > 0) {
      drawYAxis(
        this.baseCtx,
        width,
        pricePane.plotHeight,
        priceScaleY,
        this.theme,
        layout.leftAxisWidth,
        0, // gap
        0,
        Boolean(this.paneScaleOverrides.price),
        this.logScale,
        false, // background drawn separately
        [], // no occupied ranges for left axis yet
        'left',
        2,
      );
    }

    drawAxisValueTags(this.baseCtx, pricePaneTags, width, layout.axisWidth, layout.priceAxisGap, this.theme.axisBackground);
    this.baseCtx.restore();
    this.baseCtx.restore();

    indicatorPanes.forEach(({ pane, context }) => {
      this.baseCtx.save();
      this.baseCtx.translate(0, context.top);
      if (context.collapsed) {
        this.drawCollapsedPaneChrome(this.baseCtx, width, layout, context);
        this.baseCtx.restore();
        return;
      }

      // Indicator Axis Background
      this.baseCtx.fillStyle = this.theme.axisBackground;
      this.baseCtx.fillRect(Math.floor(axisX), 0, Math.ceil(layout.axisWidth), context.height);
      this.baseCtx.strokeStyle = this.theme.panelBorder;
      this.baseCtx.lineWidth = 1;
      this.baseCtx.beginPath();
      this.baseCtx.moveTo(Math.floor(axisX) + 0.5, 0);
      this.baseCtx.lineTo(Math.floor(axisX) + 0.5, context.height);
      this.baseCtx.stroke();

      this.baseCtx.save();
      this.baseCtx.translate(layout.leftAxisWidth, context.legendHeight);
      this.baseCtx.beginPath();
      this.baseCtx.rect(0, 0, layout.chartWidth, context.plotHeight);
      this.baseCtx.clip();

      drawGrid(this.baseCtx, layout.chartWidth, context.plotHeight, context.scaleY, this.theme);
      drawVerticalGrid(this.baseCtx, xTicks, scaleX, context.plotHeight, this.theme);
      drawIntradaySeparators(this.baseCtx, separators, scaleX, context.plotHeight, this.theme);
      if (pane.levelFill) {
        const top = context.scaleY.toPixel(pane.levelFill.to);
        const bottom = context.scaleY.toPixel(pane.levelFill.from);
        this.baseCtx.fillStyle = pane.levelFill.color;
        this.baseCtx.fillRect(0, Math.min(top, bottom), layout.chartWidth, Math.abs(bottom - top));
      }
      if (pane.referenceLines?.length) {
        drawReferenceLines(this.baseCtx, pane.referenceLines, layout.chartWidth, context.scaleY, 'rgba(147, 163, 182, 0.35)');
      }
      if (pane.histogram) {
        drawHistogram(
          this.baseCtx,
          pane.histogram.values,
          this.viewport,
          scaleX,
          context.scaleY,
          pane.histogram.positiveColor,
          pane.histogram.negativeColor,
          pane.histogram.colorValues,
          pane.histogram.opacity,
        );
      }
      pane.lines.forEach((line) => {
        drawIndicatorLine(this.baseCtx, line, this.viewport, scaleX, context.scaleY, context.plotHeight, 1.4);
      });
      this.prepareScannerLabelBoxes(context.id, scaleX, context.scaleY, layout.chartWidth, context.plotHeight);
      drawings
        .filter((drawing) => this.shouldRenderDrawingInPane(drawing, context.id))
        .forEach((drawing) => this.paintDrawing(this.baseCtx, drawing, scaleX, context.scaleY, layout.chartWidth, context.plotHeight));
      this.baseCtx.restore();

      this.baseCtx.save();
      this.baseCtx.translate(0, context.legendHeight);

      const indicatorPaneTags = this.layoutIndicatorTags(pane, context, renderState.latestVisibleBarIndex, layout.axisWidth);
      const indicatorOccupiedRanges = indicatorPaneTags.map((tag) => ({ top: tag.top, bottom: tag.top + tag.height }));

      drawYAxis(
        this.baseCtx,
        width,
        context.plotHeight,
        context.scaleY,
        this.theme,
        layout.axisWidth,
        layout.priceAxisGap,
        0,
        Boolean(this.paneScaleOverrides[pane.indicator.id] ?? pane.fixedRange),
        false,
        false, // drawBackground = false
        indicatorOccupiedRanges,
        'right',
        0,
        (value, precision) => formatPaneValue(pane, value, precision),
      );

      drawAxisValueTags(this.baseCtx, indicatorPaneTags, width, layout.axisWidth, layout.priceAxisGap, this.theme.axisBackground);
      this.baseCtx.restore();
      drawPaneTitle(this.baseCtx, pane.title, layout.chartWidth, this.theme);
      this.baseCtx.restore();
    });

    this.baseCtx.save();
    this.clipToPanes(this.baseCtx, layout);
    drawings
      .filter((drawing) => drawing.kind === 'vline' && isDrawingVisibleOnTimeframe(drawing, this.timeframe))
      .forEach((drawing) => this.paintDrawing(this.baseCtx, drawing, scaleX, priceScaleY, layout.chartWidth, layout.contentHeight));
    this.baseCtx.restore();

    this.baseCtx.save();
    this.baseCtx.translate(layout.leftAxisWidth, 0);
    drawXAxis(
      this.baseCtx,
      xTicks,
      scaleX,
      layout.chartWidth,
      height,
      this.theme,
      this.xAxisHeight,
    );
    drawTimeTags(
      this.baseCtx,
      this.buildDrawingTimeTags(drawings, renderState),
      layout.chartWidth,
      height,
      this.xAxisHeight,
      this.theme.axisBackground,
    );
    this.baseCtx.restore();
  }

  private renderOverlay(): void {
    this.overlayRenderCount += 1;
    const rect = this.container.getBoundingClientRect();
    this.overlayCtx.clearRect(0, 0, rect.width, rect.height);
    if (!this.bars.length) {
      return;
    }

    const renderState = this.getCachedOrFreshRenderState(rect.width, rect.height);
    const { layout, scaleX, priceScaleY } = renderState;
    const followedBar = this.crosshair === this.followedCrosshair ? this.bars[this.crosshair.barIndex] : undefined;
    if (followedBar && this.crosshair.visible) {
      this.crosshair.x = scaleX.toPixel(this.crosshair.barIndex);
      this.crosshair.y = priceScaleY.toPixel(followedBar.close);
      this.crosshair.value = followedBar.close;
      this.crosshair.paneHeight = renderState.pricePane.height;
    }
    const activePane = this.findPaneContext(renderState, this.crosshair.paneId) ?? renderState.pricePane;
    const valueIndex = this.getActiveValueIndex(renderState);

    const liftedTags = this.paintLiftedDrawing(renderState, rect.width, rect.height);

    this.overlayCtx.save();
    this.overlayCtx.translate(layout.leftAxisWidth, 0);

    const shouldDrawCrosshair =
      this.visualSettings.crosshairVisible &&
      this.crosshair.visible &&
      this.drawingTool !== 'cursor' &&
      this.drawingTool !== 'hline';

    if (shouldDrawCrosshair) {
      drawCrosshair(
        this.overlayCtx,
        this.crosshair,
        layout.chartWidth + layout.axisWidth, // The crosshair will use this as width.
        rect.height,
        this.theme,
        layout.axisWidth,
        this.xAxisHeight,
        0, // Pass 0 to allow vertical line to span full height; legends will cover it.
        [...activePane.occupiedRanges, ...(liftedTags?.paneId === activePane.id ? liftedTags.ranges : [])],
        layout.leftAxisWidth
      );
    }

    if (this.crosshair.visible) {
      const hoveredMarkers = this.buildEventMarkers(scaleX, renderState.pricePane.plotHeight).filter(
        (marker) => marker.barIndex === this.crosshair.barIndex,
      );
      drawEventTooltip(
        this.overlayCtx,
        hoveredMarkers,
        layout.chartWidth,
        rect.height,
        this.xAxisHeight,
        this.theme,
      );
    }

    if (this.canvasPriceLegendEnabled) {
      this.drawPriceOverlayLegend(this.overlayCtx, renderState, valueIndex);
    }
    this.drawIndicatorPaneLegends(this.overlayCtx, renderState, valueIndex);

    /** The point under the pointer, as a click there puts it. Every preview is made from it. */
    const under = this.isPointing() || !this.crosshair.visible ? null : this.pointAt(
      this.drawingTool,
      this.crosshair.paneId,
      { index: this.crosshair.logicalIndex, price: this.crosshair.value },
      scaleX,
      activePane.scaleY,
      this.pendingAnchorStart,
    );

    if (this.drawingTool === 'hline' && under) {
      const preview = this.buildHorizontalLinePreview(under);
      if (preview) {
        this.drawDrawingInPane(this.overlayCtx, this.newDrawingStyler(preview), activePane, scaleX, layout);
      }
    }

    if (this.drawingTool === 'vline' && under) {
      this.overlayCtx.save();
      this.overlayCtx.beginPath();
      this.overlayCtx.rect(0, 0, layout.chartWidth, layout.contentHeight);
      this.overlayCtx.clip();
      drawDrawing(this.overlayCtx, this.newDrawingStyler(this.buildVerticalLinePreview(under)), this.viewport, scaleX, priceScaleY, layout.chartWidth, layout.contentHeight, false, this.bars);
      this.overlayCtx.restore();
    }

    if ((this.drawingTool === 'horizontalRay' || this.drawingTool === 'crossLine' || this.drawingTool === 'arrowMarker' || this.drawingTool === 'arrowUp' || this.drawingTool === 'arrowDown') && under) {
      const preview = this.buildPointDrawingPreview(this.drawingTool, under);
      if (preview) {
        const previewPane = this.findPaneContext(renderState, this.getDrawingPaneId(preview));
        if (previewPane) {
          this.drawDrawingInPane(this.overlayCtx, this.newDrawingStyler(preview), previewPane, scaleX, layout);
        }
      }
    }

    if (isTwoPointDrawingTool(this.drawingTool) && under) {
      const preview = this.buildAnchoredDrawingPreview(this.drawingTool as Extract<DrawingTool, 'trendline' | 'extendedLine' | 'infoLine' | 'trendAngle' | 'priceRange' | 'dateRange' | 'regressionTrend' | 'fibTimeZone' | 'fibCircles' | 'fibSpiral' | 'fibArcs' | 'gannBox' | 'circle' | 'ellipse' | 'forecast' | 'ray' | 'arrow' | 'rect' | 'fib' | 'fibExtension' | 'fibFan' | 'gann' | 'measure'>, under);
      if (preview) {
        const previewPane = this.findPaneContext(renderState, this.getDrawingPaneId(preview));
        if (previewPane) {
          this.drawDrawingInPane(this.overlayCtx, this.newDrawingStyler(preview), previewPane, scaleX, layout);
        }
      }
    }

    if (isMultiAnchorDrawingTool(this.drawingTool) && under) {
      const preview = this.buildMultiAnchorDrawingPreview(this.drawingTool, under);
      if (preview) {
        const previewPane = this.findPaneContext(renderState, this.getDrawingPaneId(preview));
        if (previewPane) {
          this.drawDrawingInPane(this.overlayCtx, this.newDrawingStyler(preview), previewPane, scaleX, layout);
        }
      }
    }

    if (this.drawingTool === 'channel' && under) {
      if (this.pendingChannelBase) {
        const previewPane = this.pendingChannelBase.paneId === this.crosshair.paneId
          ? this.findPaneContext(renderState, this.pendingChannelBase.paneId)
          : null;
        if (previewPane) {
          const preview = this.createChannelDrawing(
            this.pendingChannelBase.startIndex,
            this.pendingChannelBase.startPrice,
            this.pendingChannelBase.endIndex,
            this.pendingChannelBase.endPrice,
            channelOffsetThrough(
              this.pendingChannelBase,
              { x: scaleX.toPixel(under.barIndex), y: previewPane.scaleY.toPixel(under.price) },
              scaleX,
              previewPane.scaleY,
            ),
            this.pendingChannelBase.paneId,
            true,
          );
          this.drawDrawingInPane(this.overlayCtx, this.newDrawingStyler(preview), previewPane, scaleX, layout);
        }
      } else if (this.pendingAnchorStart && this.pendingAnchorStart.paneId === this.crosshair.paneId) {
        const preview = this.createAnchoredDrawing(
          'trendline',
          this.pendingAnchorStart.index,
          this.pendingAnchorStart.price,
          under.barIndex,
          under.price,
          this.pendingAnchorStart.paneId,
          true,
        );
        const previewPane = this.findPaneContext(renderState, this.pendingAnchorStart.paneId);
        if (previewPane) {
          this.drawDrawingInPane(this.overlayCtx, preview, previewPane, scaleX, layout);
        }
      }
    }

    if (this.gannOverlayCallback) {
      this.overlayCtx.save();
      this.overlayCtx.beginPath();
      this.overlayCtx.rect(0, 0, layout.chartWidth, renderState.pricePane.plotHeight);
      this.overlayCtx.clip();
      this.gannOverlayCallback(
        this.overlayCtx,
        scaleX,
        priceScaleY,
        layout.chartWidth,
        renderState.pricePane.plotHeight,
      );
      this.overlayCtx.restore();
    }
    if (this.pluginOverlayCallbacks.size > 0) {
      for (const callback of this.pluginOverlayCallbacks.values()) {
        this.overlayCtx.save();
        this.overlayCtx.beginPath();
        this.overlayCtx.rect(0, 0, layout.chartWidth, renderState.pricePane.plotHeight);
        this.overlayCtx.clip();
        callback(
          this.overlayCtx,
          scaleX,
          priceScaleY,
          layout.chartWidth,
          renderState.pricePane.plotHeight,
        );
        this.overlayCtx.restore();
      }
    }

    this.overlayCtx.restore();
  }

  /** Paints a drawing of the list in a pane, which begins at the origin of the canvas. */
  private paintDrawing(
    ctx: CanvasRenderingContext2D,
    drawing: ChartDrawing,
    scaleX: ScaleX,
    scaleY: ScaleY,
    width: number,
    height: number,
  ): void {
    const placed = this.resolveDrawingForCurrentChart(drawing);
    if (!isDrawingInView(placed, scaleX, scaleY, width, height)) return;
    drawDrawing(ctx, placed, this.viewport, scaleX, scaleY, width, height, drawing.id === this.selectedDrawingId, this.bars);
  }

  /**
   * The drawing that is being dragged, with its tags on the scales, over a chart that stays as it is.
   * Returns where its tags are on the price scale of its pane.
   */
  private paintLiftedDrawing(renderState: RenderState, width: number, height: number): { paneId: ChartPaneId; ranges: PaneContext['occupiedRanges'] } | null {
    const lifted = this.liftedDrawing();
    if (!lifted) return null;
    const paneId = this.getDrawingPaneId(lifted);
    let ranges: PaneContext['occupiedRanges'] = [];
    const { layout, scaleX, pricePane, priceScaleY, indicatorPanes } = renderState;
    const ctx = this.overlayCtx;
    if (lifted.kind === 'vline') {
      if (!isDrawingVisibleOnTimeframe(lifted, this.timeframe)) return null;
      ctx.save();
      this.clipToPanes(ctx, layout);
      this.paintDrawing(ctx, lifted, scaleX, priceScaleY, layout.chartWidth, layout.contentHeight);
      ctx.restore();
    } else {
      const pane = this.findPaneContext(renderState, paneId);
      if (!pane || pane.collapsed || !this.shouldRenderDrawingInPane(lifted, pane.id)) return null;
      ctx.save();
      ctx.translate(0, pane.top + pane.legendHeight);
      ctx.save();
      ctx.translate(layout.leftAxisWidth, 0);
      ctx.beginPath();
      ctx.rect(0, 0, layout.chartWidth, pane.plotHeight);
      ctx.clip();
      this.paintDrawing(ctx, lifted, scaleX, pane.scaleY, layout.chartWidth, pane.plotHeight);
      ctx.restore();
      const indicator = indicatorPanes.find(({ context }) => context.id === pane.id);
      const tags = this.buildDrawingValueTags([lifted], pane, (value) =>
        (indicator ? formatPaneValue(indicator.pane, value) : priceText(value, pricePane.scaleY)));
      const placed = computeAxisValueTagsLayout(tags, pane.plotHeight, layout.axisWidth, this.valueLabelSettings.noOverlappingLabels);
      ranges = placed.map((tag) => ({ top: tag.top, bottom: tag.top + tag.height }));
      drawAxisValueTags(ctx, placed, width, layout.axisWidth, layout.priceAxisGap, this.theme.axisBackground);
      ctx.restore();
    }
    ctx.save();
    ctx.translate(layout.leftAxisWidth, 0);
    drawTimeTags(ctx, this.buildDrawingTimeTags([lifted], renderState), layout.chartWidth, height, this.xAxisHeight, this.theme.axisBackground);
    ctx.restore();
    return { paneId, ranges };
  }

  private drawCollapsedPaneChrome(
    ctx: CanvasRenderingContext2D,
    width: number,
    layout: ChartLayout,
    context: PaneContext,
  ): void {
    const axisX = width - layout.axisWidth - layout.priceAxisGap;
    ctx.fillStyle = 'rgba(8, 14, 22, 0.34)';
    ctx.fillRect(0, 0, layout.chartWidth, context.height);
    ctx.fillStyle = this.theme.axisBackground;
    ctx.fillRect(axisX, 0, layout.axisWidth, context.height);
    ctx.strokeStyle = this.theme.panelBorder;
    ctx.beginPath();
    ctx.moveTo(axisX + 0.5, 0);
    ctx.lineTo(axisX + 0.5, context.height);
    ctx.moveTo(axisX, 0.5);
    ctx.lineTo(width, 0.5);
    ctx.moveTo(0, context.height - 0.5);
    ctx.lineTo(width, context.height - 0.5);
    ctx.stroke();
    drawPaneTitle(ctx, context.title, layout.chartWidth, this.theme);
  }

  private markDirty(): void {
    this.isDirty = true;
    this.isOverlayDirty = true;
    this.clearCachedRenderState();
    this.scheduleRenderFrame();
  }

  public markOverlayDirty(): void {
    this.isOverlayDirty = true;
    this.scheduleRenderFrame();
  }
  public flushRenderFrame(): void {
    if (this.renderingFrame) return;
    this.renderingFrame = true;
    try {
      // Clear before rendering so reentrant invalidation is not lost.
      if (this.isDirty) { this.isDirty = false; this.renderBase(); this.isOverlayDirty = true; }
      if (this.isOverlayDirty) { this.isOverlayDirty = false; this.renderOverlay(); }
      if (this.pendingViewportEmit) {
        this.flushPendingViewportEmit();
      }
    } finally {
      this.renderingFrame = false;
      this.scheduleRenderFrame();
    }
  }
  public getRenderDiagnostics() {
    return { baseRenderCount: this.baseRenderCount, overlayRenderCount: this.overlayRenderCount, renderStateBuildCount: this.renderStateBuildCount, isBaseDirty: this.isDirty, isOverlayDirty: this.isOverlayDirty };
  }

  private getCachedOrFreshRenderState(width: number, height: number): RenderState {
    if (
      this.cachedRenderState &&
      !this.isDirty &&
      this.cachedRenderStateWidth === width &&
      this.cachedRenderStateHeight === height
    ) {
      return this.cachedRenderState;
    }

    const renderState = this.getRenderState(width, height);
    this.cacheRenderState(renderState, width, height);
    return renderState;
  }

  private cacheRenderState(renderState: RenderState, width: number, height: number): void {
    this.cachedRenderState = renderState;
    this.cachedRenderStateWidth = width;
    this.cachedRenderStateHeight = height;
  }

  private clearCachedRenderState(): void {
    this.cachedRenderState = null;
    this.cachedRenderStateWidth = 0;
    this.cachedRenderStateHeight = 0;
  }

  private emit(event: {
    type: 'crosshairMove' | 'viewportChange' | 'drawingComplete' | 'drawingUpdate' | 'drawingSelect' | 'paneScaleChange' | 'axisWidthChange';
    crosshair?: CrosshairState;
    viewport?: Viewport;
    drawing?: ChartDrawing;
    drawingId?: string | null;
    dragId?: number;
    paneId?: ChartPaneId;
    paneScaleRange?: PaneScaleRange | null;
    axisWidth?: number;
  }): void {
    this.listeners.forEach((listener) => listener(event));
  }

  private getRenderState(width: number, height: number): RenderState {
    let nextAxisWidth = this.axisWidth;
    let renderState = this.buildRenderState(width, height, nextAxisWidth);

    for (let pass = 0; pass < 2; pass += 1) {
      const measuredAxisWidth = this.measureDynamicAxisWidth(renderState);
      if (measuredAxisWidth === nextAxisWidth) {
        break;
      }
      nextAxisWidth = measuredAxisWidth;
      renderState = this.buildRenderState(width, height, nextAxisWidth);
    }

    if (nextAxisWidth !== this.axisWidth) {
      this.axisWidth = nextAxisWidth;
      setTimeout(() => {
        this.emit({ type: 'axisWidthChange', axisWidth: nextAxisWidth });
      }, 0);
    }

    return renderState;
  }

  private getIndicatorBundle(bars: OHLCBar[], presented = true): ReturnType<typeof buildRenderableIndicators> {
    // Reuse the registry's mutation signatures rather than assuming immutable input arrays.
    const compareSeriesMap = buildCompareSeriesMap(this.compareOverlays);
    const bucket = getIndicatorCacheBucket(bars, this.overlays, compareSeriesMap);
    const bundles = presented ? this.indicatorBundles : this.calculatedIndicatorBundles;
    const cached = bundles.get(bars);
    const signature = `${this.timeframe}:${bucket.indicatorSetSignature}`;
    if (cached?.bucket === bucket && cached.signature === signature) return cached.bundle;
    const bundle = buildRenderableIndicators(bars, this.overlays, {
      presented,
      timeframe: this.timeframe,
      compareSeriesMap,
    });
    bundles.set(bars, { bucket, signature, bundle });
    return bundle;
  }

  private buildRenderState(width: number, height: number, axisWidth: number): RenderState {
    this.renderStateBuildCount += 1;
    const renderableIndicators = this.getIndicatorBundle(this.bars);
    const compareRenderables = this.buildCompareRenderables();
    const effectiveVolumePct = this.showVolume ? this.volumePct : 0;
    const layout = computeChartLayout(
      width,
      height,
      axisWidth,
      this.leftAxisWidth,
      this.xAxisHeight,
      effectiveVolumePct,
      renderableIndicators.panes.map((pane) => pane.indicator.id),
      this.paneHeightOverrides,
      this.collapsedIndicatorPanes,
    );
    const scaleX = buildScaleX(this.viewport, layout.chartWidth);
    const priceSeries = renderableIndicators.overlays.flatMap((overlay) => {
      const series: SeriesValues[] = overlay.lines.map((line) => line.values);
      const band = overlay.band;
      if (band && band.visible !== false) {
        series.push(band.upper, band.lower);
      }
      if (overlay.points) {
        series.push(overlay.points.values);
      }
      return series;
    });
    compareRenderables.forEach((compare) => {
      priceSeries.push(compare.normalizedValues);
    });
    const priceLegendHeight = this.canvasPriceLegendEnabled ? PRICE_LEGEND_HEIGHT : 0;
    const pricePlotHeight = Math.max(layout.priceHeight - priceLegendHeight, 1);
    const priceTopPad = this.canvasPriceLegendEnabled ? 0.05 : computePriceLegendTopPadding(pricePlotHeight);
    const priceScaleY: ScaleY = { decimals: decimalsOfExchange(this.symbol.split(':')[0]), ...buildScaleY(
      this.bars,
      this.viewport.startIndex,
      this.viewport.endIndex,
      pricePlotHeight,
      priceTopPad,
      0.05,
      priceSeries,
      this.paneScaleOverrides.price,
      this.logScale,
      Boolean(this.paneScaleOverrides.price),
      this.invertPriceScale,
      this.chartType === 'line',
    ) };
    const latestVisibleBarIndex = this.getLatestVisibleBarIndex();
    const pricePane: PaneContext = {
      id: 'price',
      title: 'Price',
      top: 0,
      height: layout.priceHeight,
      plotHeight: pricePlotHeight,
      legendHeight: priceLegendHeight,
      collapsed: false,
      scaleY: priceScaleY,
      kind: 'price',
      occupiedRanges: [],
    };

    const _renderStateTemp: RenderState = {
      layout,
      scaleX,
      xTicks: [],
      separators: [],
      latestVisibleBarIndex,
      priceScaleY,
      pricePane,
      panes: [],
      compareRenderables,
      overlayRenderables: renderableIndicators.overlays,
      indicatorPanes: [],
    };

    pricePane.occupiedRanges = this.layoutPriceTags(_renderStateTemp, axisWidth)
      .map(tag => ({ top: tag.top, bottom: tag.top + tag.height }));

    const indicatorPanes = renderableIndicators.panes.map((pane, paneIndex) => {
      const paneSeries: SeriesValues[] = pane.lines.map((line) => line.values);
      if (pane.histogram) {
        paneSeries.push(pane.histogram.values);
      }
      // As the values, they count while the view holds a bar.
      const holdsBar = Math.max(Math.floor(this.viewport.startIndex), 0)
        <= Math.min(Math.ceil(this.viewport.endIndex), this.bars.length - 1);
      const levels = holdsBar
        ? (pane.referenceLines ?? []).map((line) => (typeof line === 'number' ? line : line.value))
        : [];

      const isCollapsed = this.collapsedIndicatorPanes[pane.indicator.id] === true;
      const indicatorPaneHeight = layout.paneHeights[paneIndex] ?? layout.paneHeight;
      // The name and the values lie over the plot, as over the prices. No height is kept free for them.
      const indicatorPlotHeight = Math.max(indicatorPaneHeight, 1);
      const paneScaleOverride = this.paneScaleOverrides[pane.indicator.id];
      const paneScaleRange = paneScaleOverride ?? pane.fixedRange;

      const context: PaneContext = {
        id: pane.indicator.id,
        title: pane.title,
        top: layout.paneTops[paneIndex] ?? layout.priceHeight,
        height: indicatorPaneHeight,
        plotHeight: indicatorPlotHeight,
        legendHeight: 0,
        collapsed: isCollapsed,
        scaleY: buildScaleY(
          [],
          this.viewport.startIndex,
          this.viewport.endIndex,
          indicatorPlotHeight,
          INDICATOR_PANE_SCALE_PADDING,
          INDICATOR_PANE_SCALE_PADDING,
          paneSeries,
          paneScaleRange,
          false,
          Boolean(paneScaleOverride),
          false,
          false,
          levels,
        ),
        kind: 'indicator',
        occupiedRanges: [],
      };

      context.occupiedRanges = this.layoutIndicatorTags(pane, context, latestVisibleBarIndex, axisWidth)
        .map(tag => ({ top: tag.top, bottom: tag.top + tag.height }));

      return { pane, context };
    });

    return {
      layout,
      scaleX,
      xTicks: niceXTicks(this.bars, this.viewport, scaleX, layout.chartWidth, this.timeframe, 110, this.barCalendarSource()),
      separators: isIntradayChartTimeframe(this.timeframe)
        ? intradaySeparators(this.bars, this.viewport, layout.chartWidth)
        : [],
      latestVisibleBarIndex,
      priceScaleY,
      pricePane,
      panes: [pricePane, ...indicatorPanes.map((item) => item.context)],
      compareRenderables,
      overlayRenderables: renderableIndicators.overlays,
      indicatorPanes,
    };
  }

  private getLatestVisibleBarIndex(): number {
    if (!this.bars.length) {
      return -1;
    }

    const lastVisible = Math.min(this.bars.length, this.viewport.endIndex);
    return Math.max(0, Math.min(this.bars.length - 1, Math.ceil(lastVisible) - 1));
  }

  private getActiveValueIndex(renderState: RenderState): number {
    if (this.crosshair.visible && this.crosshair.barIndex >= 0) {
      return Math.max(0, Math.min(this.bars.length - 1, this.crosshair.barIndex));
    }

    return renderState.latestVisibleBarIndex;
  }

  private buildCompareRenderables(): RenderableCompareOverlay[] {
    if (!this.bars.length || !this.compareOverlays.length || this.chartType === 'renko') {
      return [];
    }

    const visibleStartIndex = Math.max(0, Math.floor(this.viewport.startIndex));
    const visibleEndIndex = Math.min(this.bars.length - 1, Math.max(visibleStartIndex, Math.ceil(this.viewport.endIndex) - 1));

    const useTimestamp = isIntradayChartTimeframe(this.timeframe);

    return this.compareOverlays.flatMap((overlay) => {
      if (!overlay.displayBars.length) {
        return [];
      }

      const compareCloseByKey = new Map<string | number, number>();
      overlay.displayBars.forEach((bar) => {
        if (useTimestamp) {
          if (Number.isFinite(bar.timestamp)) {
            compareCloseByKey.set(bar.timestamp, bar.close);
          }
        } else {
          compareCloseByKey.set(bar.date, bar.close);
        }
      });
      const lookupClose = (bar: OHLCBar) =>
        useTimestamp
          ? (Number.isFinite(bar.timestamp) ? compareCloseByKey.get(bar.timestamp) : undefined)
          : compareCloseByKey.get(bar.date);

      let referenceBaseClose: number | null = null;
      let referenceCompareClose: number | null = null;
      for (let index = visibleStartIndex; index <= visibleEndIndex; index += 1) {
        const baseBar = this.bars[index];
        const compareClose = lookupClose(baseBar);
        if (typeof compareClose === 'number' && Number.isFinite(compareClose) && compareClose !== 0) {
          referenceBaseClose = baseBar.close;
          referenceCompareClose = compareClose;
          break;
        }
      }

      if (
        referenceBaseClose === null ||
        referenceCompareClose === null ||
        !Number.isFinite(referenceBaseClose) ||
        !Number.isFinite(referenceCompareClose) ||
        referenceCompareClose === 0
      ) {
        return [];
      }

      const normalizedValues = this.bars.map((baseBar) => {
        const compareClose = lookupClose(baseBar);
        if (typeof compareClose !== 'number' || !Number.isFinite(compareClose)) {
          return null;
        }
        return referenceBaseClose! * (compareClose / referenceCompareClose!);
      });

      const percentValues = this.bars.map((baseBar) => {
        const compareClose = lookupClose(baseBar);
        if (typeof compareClose !== 'number' || !Number.isFinite(compareClose)) {
          return null;
        }
        return ((compareClose / referenceCompareClose!) - 1) * 100;
      });

      return [{
        overlay,
        title: overlay.instrument.symbol,
        color: overlay.color,
        normalizedValues,
        percentValues,
      }];
    });
  }

  private getPointerState(offsetX: number, offsetY: number, width?: number, height?: number): PointerState | null {
    if (!this.bars.length) {
      return null;
    }

    const rect = this.overlayCanvas.getBoundingClientRect();
    const renderState = this.getCachedOrFreshRenderState(width ?? rect.width, height ?? rect.height);
    const { layout, scaleX } = renderState;
    const chartOffsetX = offsetX - layout.leftAxisWidth;
    const isInAxis = offsetX >= layout.leftAxisWidth + layout.chartWidth + layout.priceAxisGap || offsetX < layout.leftAxisWidth;
    const clampedX = Math.min(Math.max(chartOffsetX, 0), layout.chartWidth);

    // Initial pass to find which pane the mouse is over
    const tempPane = this.resolvePaneFromY(renderState.panes, offsetY);
    const plotMinY = tempPane.top + tempPane.legendHeight;
    const plotMaxY = tempPane.top + tempPane.height;

    // Check if pointer is in the actual plot area after any reserved pane chrome.
    const isInPlot = offsetY >= plotMinY && offsetY < plotMaxY;

    // Clamp Y to the plot area of the resolved pane
    const clampedY = Math.min(Math.max(offsetY, plotMinY), plotMaxY - 1);
    const localPlotY = clampedY - plotMinY;

    return {
      renderState,
      layout,
      scaleX,
      pane: tempPane,
      isInAxis,
      isInPlot,
      chartX: chartOffsetX,
      clampedX,
      clampedY,
      localY: localPlotY,
      barIndex: anchorIndexAt(scaleX.toIndex(clampedX)),
      price: tempPane.scaleY.toPrice(localPlotY),
    };
  }

  private getPriceOverlayReservedTop(renderState: RenderState, valueIndex: number): number {
    const summary = this.buildTradingViewPriceSummary(valueIndex);
    const summaryBottom = summary.title || summary.tokens.length ? 28 : 0;
    const rowCount =
      this.buildOverlayLegendRows(renderState.overlayRenderables, valueIndex).length +
      this.buildCompareLegendRows(renderState.compareRenderables, valueIndex).length;
    if (rowCount === 0) {
      return summaryBottom;
    }

    const reservedBottom = summaryBottom + 6 + rowCount * 17;
    return Math.min(reservedBottom, Math.max(renderState.pricePane.height - 6, summaryBottom));
  }

  private canAdjustPaneScale(renderState: RenderState, paneId: ChartPaneId): boolean {
    if (paneId === 'price') {
      return true;
    }

    const paneEntry = renderState.indicatorPanes.find((entry) => entry.context.id === paneId);
    return Boolean(paneEntry && !paneEntry.context.collapsed && !paneEntry.pane.fixedRange);
  }

  private getPaneVisibleRange(renderState: RenderState, paneId: ChartPaneId): PaneScaleRange | null {
    const pane = this.findPaneContext(renderState, paneId);
    if (!pane) {
      return null;
    }

    return {
      min: pane.scaleY.min,
      max: pane.scaleY.max,
    };
  }

  private getPaneScaleAnchorRatio(localY: number, plotHeight: number, invertScale: boolean): number {
    const safeHeight = Math.max(plotHeight, 1);
    return invertScale ? localY / safeHeight : (safeHeight - localY) / safeHeight;
  }

  private buildAxisDraggedScaleRange(axisDragState: AxisDragState, currentClientY: number): PaneScaleRange | null {
    const deltaY = currentClientY - axisDragState.startClientY;
    const factor = Math.pow(1.01, deltaY);
    return this.scaleRangeAroundRatio(axisDragState.range, axisDragState.ratio, factor, axisDragState.logScale);
  }

  private scaleRangeAroundRatio(
    range: PaneScaleRange,
    ratio: number,
    factor: number,
    logScale: boolean,
  ): PaneScaleRange {
    const normalizedRatio = Math.min(Math.max(ratio, 0.02), 0.98);
    if (logScale && range.min > 0 && range.max > range.min) {
      const logMin = Math.log(range.min);
      const logMax = Math.log(range.max);
      const logRange = Math.max(logMax - logMin, 0.0001);
      const anchor = logMin + normalizedRatio * logRange;
      const nextLogRange = Math.max(logRange * factor, 0.0001);
      const nextLogMin = anchor - normalizedRatio * nextLogRange;
      const nextLogMax = nextLogMin + nextLogRange;
      return {
        min: Math.exp(nextLogMin),
        max: Math.exp(nextLogMax),
      };
    }

    const linearRange = Math.max(range.max - range.min, 0.0001);
    const anchor = range.min + normalizedRatio * linearRange;
    const nextLinearRange = Math.max(linearRange * factor, 0.0001);
    const nextMin = anchor - normalizedRatio * nextLinearRange;
    return {
      min: nextMin,
      max: nextMin + nextLinearRange,
    };
  }

  private resolvePaneFromY(panes: PaneContext[], y: number): PaneContext {
    for (const pane of panes) {
      const paneBottom = pane.top + pane.height;
      if (y >= pane.top && y < paneBottom) {
        return pane;
      }
    }

    return panes[panes.length - 1] ?? panes[0]!;
  }

  private findPaneContext(renderState: RenderState, paneId: ChartPaneId): PaneContext | null {
    return renderState.panes.find((pane) => pane.id === paneId) ?? null;
  }

  private getDrawingPaneId(drawing: ChartDrawing): ChartPaneId {
    if (drawing.kind === 'vline') {
      return 'price';
    }

    return drawing.paneId ?? 'price';
  }

  private shouldRenderDrawingInPane(drawing: ChartDrawing, paneId: ChartPaneId): boolean {
    return this.scannerLabelBoxes.get(drawing.id) !== null && drawing.kind !== 'vline' &&
      this.getDrawingPaneId(drawing) === paneId && isDrawingVisibleOnTimeframe(drawing, this.timeframe);
  }

  private drawWatermark(ctx: CanvasRenderingContext2D, chartWidth: number, plotHeight: number): void {
    ctx.save();
    ctx.fillStyle = this.visualSettings.watermarkColor;
    ctx.font = '700 42px "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(this.symbol, chartWidth / 2, plotHeight / 2);
    ctx.restore();
  }

  private createRenkoDrawingAnchor(index: number): RenkoDrawingAnchor | undefined {
    if (this.chartType !== 'renko' || !this.bars.length) {
      return undefined;
    }

    if (Math.round(index) >= this.bars.length) {
      return renkoAnchorAhead(this.bars, Math.round(index), this.getDrawingAnchorTimestamp(index), true);
    }
    return renkoAnchorOfBar(this.bars[Math.max(0, Math.round(index))]);
  }

  private resolveRenkoDrawingIndex(anchor: RenkoDrawingAnchor | undefined, fallbackIndex: number): number {
    if (this.chartType !== 'renko' || !anchor || !this.bars.length) {
      return fallbackIndex;
    }

    const index = findRenkoAnchorIndex(this.bars, anchor);
    if (index >= 0) return index;
    return anchor.ahead ? fallbackIndex : Math.max(0, Math.min(this.bars.length - 1, fallbackIndex));
  }

  private getDrawingAnchorTimestamp(index: number): number | undefined {
    return timeOfBarIndex(this.bars, index, this.barCalendar());
  }

  private barCalendar(): BarCalendar {
    return { ...this.barCalendarSource(), timeframe: this.timeframe };
  }

  private withCurrentTimelineAnchors(drawing: ChartDrawing): ChartDrawing {
    // IEOD-01 I7: the drawing also remembers whether these times come from
    // intraday bars, so that it finds the same bars on every time frame.
    if (isPointAnchoredDrawing(drawing)) {
      return markDrawingAnchorBars({
        ...drawing,
        anchorTimestamp: this.getDrawingAnchorTimestamp(drawing.barIndex),
      }, this.bars);
    }

    // IEOD-01 I7: every drawing that holds a list of anchors is stamped. Left
    // out, a moved pattern kept the times of its old place and went back there
    // at the next change of time frame.
    if (isMultiAnchorDrawing(drawing)) {
      return markDrawingAnchorBars({
        ...drawing,
        anchors: drawing.anchors.map((anchor) => ({
          ...anchor,
          timestamp: this.getDrawingAnchorTimestamp(anchor.barIndex),
        })),
      } as ChartDrawing, this.bars);
    }

    if (isAnchoredDrawing(drawing)) {
      return markDrawingAnchorBars({
        ...drawing,
        startTimestamp: this.getDrawingAnchorTimestamp(drawing.startIndex),
        endTimestamp: this.getDrawingAnchorTimestamp(drawing.endIndex),
      }, this.bars);
    }

    return drawing;
  }

  /**
   * The drawing with the times, and on Renko the bricks, of the bars it is on now. On another
   * chart type a remembered brick is dropped: the drawing was moved, so it is not its place any more.
   */
  private withCurrentRenkoAnchors(drawing: ChartDrawing): ChartDrawing {
    const timelineDrawing = this.withCurrentTimelineAnchors(drawing);
    if (isPointAnchoredDrawing(timelineDrawing)) {
      return {
        ...timelineDrawing,
        renkoAnchor: this.createRenkoDrawingAnchor(timelineDrawing.barIndex),
      };
    }

    if (isMultiAnchorDrawing(timelineDrawing)) {
      return {
        ...timelineDrawing,
        anchors: timelineDrawing.anchors.map((anchor) => ({
          ...anchor,
          renkoAnchor: this.createRenkoDrawingAnchor(anchor.barIndex),
        })),
      };
    }

    if (isAnchoredDrawing(timelineDrawing)) {
      return {
        ...timelineDrawing,
        startRenkoAnchor: this.createRenkoDrawingAnchor(timelineDrawing.startIndex),
        endRenkoAnchor: this.createRenkoDrawingAnchor(timelineDrawing.endIndex),
      };
    }

    return timelineDrawing;
  }

  private withMissingRenkoAnchors(drawing: ChartDrawing): ChartDrawing {
    // The bricks of a drawing before the loaded ones are not known; it is hidden until they are.
    if (this.chartType !== 'renko' || drawing.offLoadedBars) {
      return drawing;
    }

    if (isPointAnchoredDrawing(drawing) && !drawing.renkoAnchor) {
      return this.withCurrentRenkoAnchors(drawing);
    }

    if (isMultiAnchorDrawing(drawing) && drawing.anchors.some((anchor) => !anchor.renkoAnchor)) {
      return this.withCurrentRenkoAnchors(drawing);
    }

    if (isAnchoredDrawing(drawing) && (!drawing.startRenkoAnchor || !drawing.endRenkoAnchor)) {
      return this.withCurrentRenkoAnchors(drawing);
    }

    return drawing;
  }

  private resolveDrawingForCurrentChart(drawing: ChartDrawing): ChartDrawing {
    const resolved = this.resolveDrawingAnchorsForCurrentChart(drawing);
    const box = this.scannerLabelBoxes.get(drawing.id);
    return resolved.kind === 'text' && box ? { ...resolved, renderTextBox: box } : resolved;
  }

  private prepareScannerLabelBoxes(paneId: ChartPaneId, x: ScaleX, y: ScaleY, width: number, height: number): void {
    const drawings = this.drawings.filter((drawing) => this.shouldRenderDrawingInPane(drawing, paneId))
      .map((drawing) => this.resolveDrawingAnchorsForCurrentChart(drawing));
    for (const [id, box] of layoutScannerLabelBoxes(this.baseCtx, drawings, x, y, width, height)) {
      this.scannerLabelBoxes.set(id, box);
    }
  }

  private resolveDrawingAnchorsForCurrentChart(drawing: ChartDrawing): ChartDrawing {
    if (this.chartType !== 'renko') {
      return drawing;
    }

    if (isPointAnchoredDrawing(drawing)) {
      return {
        ...drawing,
        barIndex: this.resolveRenkoDrawingIndex(drawing.renkoAnchor, drawing.barIndex),
      };
    }

    if (isMultiAnchorDrawing(drawing)) {
      return {
        ...drawing,
        anchors: drawing.anchors.map((anchor) => ({
          ...anchor,
          barIndex: this.resolveRenkoDrawingIndex(anchor.renkoAnchor, anchor.barIndex),
        })),
      };
    }

    if (isAnchoredDrawing(drawing)) {
      return {
        ...drawing,
        startIndex: this.resolveRenkoDrawingIndex(drawing.startRenkoAnchor, drawing.startIndex),
        endIndex: this.resolveRenkoDrawingIndex(drawing.endRenkoAnchor, drawing.endIndex),
      };
    }

    return drawing;
  }

  /** Moves to the left edge of the plot and keeps what is drawn off the scales, over all panes. */
  private clipToPanes(ctx: CanvasRenderingContext2D, layout: ChartLayout): void {
    ctx.translate(layout.leftAxisWidth, 0);
    ctx.beginPath();
    ctx.rect(0, 0, layout.chartWidth, layout.contentHeight);
    ctx.clip();
  }

  /** Draws a preview in its pane, at the place and in the bounds of the saved drawing. */
  private drawDrawingInPane(
    ctx: CanvasRenderingContext2D,
    drawing: ChartDrawing,
    pane: PaneContext,
    scaleX: ScaleX,
    layout: ChartLayout,
    selected = false,
  ): void {
    if (pane.collapsed) {
      return;
    }

    ctx.save();
    ctx.translate(0, pane.top + pane.legendHeight);
    ctx.beginPath();
    ctx.rect(0, 0, layout.chartWidth, pane.plotHeight);
    ctx.clip();
    drawDrawing(ctx, this.withCurrentTimelineAnchors(drawing), this.viewport, scaleX, pane.scaleY, layout.chartWidth, pane.plotHeight, selected, this.bars);
    ctx.restore();
  }

  private drawPriceOverlayLegend(
    ctx: CanvasRenderingContext2D,
    renderState: RenderState,
    valueIndex: number,
  ): void {
    const headerBottom = this.drawTradingViewPriceSummaryLine(ctx, valueIndex);
    if (valueIndex < 0) {
      return;
    }
    const rows = [
      ...this.buildOverlayLegendRows(renderState.overlayRenderables, valueIndex),
      ...this.buildCompareLegendRows(renderState.compareRenderables, valueIndex),
    ];
    if (!rows.length) {
      return;
    }
    ctx.save();
    ctx.translate(0, 0);
    const maxWidth = Math.max(renderState.layout.chartWidth - 24, 0);
    let cursorY = headerBottom + 6;
    rows.forEach((row) => {
      cursorY = drawLegendTokens(ctx, row, 12, cursorY, maxWidth) + 2;
    });
    ctx.restore();
  }

  private drawPriceSummaryLine(ctx: CanvasRenderingContext2D, valueIndex: number): number {
    const tokens = this.buildPriceSummaryTokens(valueIndex);
    if (!tokens.length) {
      return 10;
    }

    ctx.save();
    ctx.translate(0, 0);
    const bottom = drawLegendTokens(ctx, tokens, 12, 10, Math.max(ctx.canvas.clientWidth - this.axisWidth - 24, 0));
    ctx.restore();
    return bottom;
  }

  private buildPriceSummaryTokens(valueIndex: number): LegendToken[] {
    const [exchange, symbol] = this.symbol.includes(':')
      ? this.symbol.split(':', 2)
      : ['', this.symbol];
    const titleParts = [symbol, this.timeframe, exchange].filter(Boolean);
    const tokens: LegendToken[] = [];

    if (titleParts.length) {
      tokens.push({ text: titleParts.join(' · '), color: '#eef6ff', gapAfter: 14 });
    }

    if (valueIndex < 0 || valueIndex >= this.bars.length) {
      return tokens;
    }

    const bar = this.bars[valueIndex];
    const knownReference = changeReferenceOf(bar, {
      intraday: isIntradayChartTimeframe(this.timeframe),
      suppressOpenFallback: this.shouldSuppressPrevCloseFallback(exchange),
    });
    const missingReference = knownReference === null;
    const referenceClose = knownReference ?? bar.open;
    const change = bar.close - referenceClose;
    const changePct = referenceClose !== 0 ? (change / referenceClose) * 100 : 0;
    const closeColor = missingReference ? '#dce8f4' : change >= 0 ? this.theme.candleUp : this.theme.candleDown;

    tokens.push({ text: bar.date, color: '#dce8f4', gapAfter: 12 });
    tokens.push({ text: 'O', color: '#91a8bd', gapAfter: 4 });
    tokens.push({ text: formatPrice(bar.open), color: '#dce8f4', gapAfter: 10 });
    tokens.push({ text: 'H', color: '#91a8bd', gapAfter: 4 });
    tokens.push({ text: formatPrice(bar.high), color: '#78e7a0', gapAfter: 10 });
    tokens.push({ text: 'L', color: '#91a8bd', gapAfter: 4 });
    tokens.push({ text: formatPrice(bar.low), color: '#ff9a9a', gapAfter: 10 });
    tokens.push({ text: 'C', color: '#91a8bd', gapAfter: 4 });
    tokens.push({ text: formatPrice(bar.close), color: closeColor, gapAfter: 10 });
    tokens.push({
      text: missingReference ? 'Change unavailable'
        : `${formatSignedValue(change, 2, 2)} (${formatSignedValue(changePct, 2, 2)}%)`,
      color: closeColor,
      gapAfter: 10,
    });

    return tokens;
  }

  private drawTradingViewPriceSummaryLine(ctx: CanvasRenderingContext2D, valueIndex: number): number {
    const summary = this.buildTradingViewPriceSummary(valueIndex);
    if (!summary.title && !summary.tokens.length) {
      return 10;
    }

    const left = 12;
    const top = 10;
    const maxWidth = Math.max(this.container.clientWidth - this.axisWidth - this.leftAxisWidth - 24, 0);

    ctx.save();
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';

    let cursorX = left;
    if (summary.title) {
      ctx.font = '700 14px "Segoe UI", sans-serif';
      ctx.fillStyle = this.getSummaryNeutralColor();
      ctx.fillText(summary.title, cursorX, top);
      cursorX += ctx.measureText(summary.title).width + 10;
    }

    let bottom = summary.title ? top + 18 : top;
    if (summary.tokens.length) {
      const remainingWidth = left + maxWidth - cursorX;
      if (summary.title && remainingWidth >= 260) {
        bottom = this.drawSummaryTokens(ctx, summary.tokens, cursorX, top + 1, remainingWidth);
      } else {
        bottom = this.drawSummaryTokens(ctx, summary.tokens, left, top + 20, maxWidth);
      }
    }

    ctx.restore();
    return Math.max(bottom, top + 18);
  }

  private buildTradingViewPriceSummary(valueIndex: number): {
    title: string;
    tokens: LegendToken[];
  } {
    const [exchange, symbol] = this.symbol.includes(':')
      ? this.symbol.split(':', 2)
      : ['', this.symbol];
    const title = [symbol, this.timeframe, exchange].filter(Boolean).join(' | ');
    const tokens: LegendToken[] = [];
    const neutralColor = this.getSummaryNeutralColor();

    if (valueIndex < 0 || valueIndex >= this.bars.length) {
      return {
        title,
        tokens,
      };
    }

    const bar = this.bars[valueIndex];
    const knownReference = changeReferenceOf(bar, {
      intraday: isIntradayChartTimeframe(this.timeframe),
      suppressOpenFallback: this.shouldSuppressPrevCloseFallback(exchange),
    });
    const missingReference = knownReference === null;
    const referenceClose = knownReference ?? bar.open;
    const change = bar.close - referenceClose;
    const changePct = referenceClose !== 0 ? (change / referenceClose) * 100 : 0;
    const closeColor = missingReference ? neutralColor : change >= 0 ? this.theme.candleUp : this.theme.candleDown;

    tokens.push({ text: bar.date, color: '#dce8f4', gapAfter: 12 });
    tokens.push({ text: 'O', color: neutralColor, gapAfter: 4 });
    tokens.push({ text: formatPrice(bar.open), color: closeColor, gapAfter: 10 });
    tokens.push({ text: 'H', color: neutralColor, gapAfter: 4 });
    tokens.push({ text: formatPrice(bar.high), color: closeColor, gapAfter: 10 });
    tokens.push({ text: 'L', color: neutralColor, gapAfter: 4 });
    tokens.push({ text: formatPrice(bar.low), color: closeColor, gapAfter: 10 });
    tokens.push({ text: 'C', color: neutralColor, gapAfter: 4 });
    tokens.push({ text: formatPrice(bar.close), color: closeColor, gapAfter: 10 });
    tokens.push({
      text: missingReference ? 'Change unavailable'
        : `${formatSignedValue(change, 2, 2)} (${formatSignedValue(changePct, 2, 2)}%)`,
      color: closeColor,
      gapAfter: 10,
    });

    return {
      title,
      tokens,
    };
  }

  private drawSummaryTokens(
    ctx: CanvasRenderingContext2D,
    tokens: LegendToken[],
    x: number,
    y: number,
    maxWidth: number,
  ): number {
    if (!tokens.length || maxWidth <= 0) {
      return y;
    }

    ctx.save();
    ctx.font = '600 14px "Segoe UI", sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';

    const rowHeight = 18;
    const wrapWidth = x + maxWidth;
    let cursorX = x;
    let cursorY = y;

    tokens.forEach((token) => {
      const textWidth = ctx.measureText(token.text).width;
      if (cursorX > x && cursorX + textWidth > wrapWidth) {
        cursorX = x;
        cursorY += rowHeight;
      }
      ctx.fillStyle = token.color;
      ctx.fillText(token.text, cursorX, cursorY);
      cursorX += textWidth + (token.gapAfter ?? 10);
    });

    ctx.restore();
    return cursorY + rowHeight;
  }

  private getSummaryNeutralColor(): string {
    return resolveHighContrastText(this.theme.background);
  }

  private drawIndicatorPaneLegends(
    ctx: CanvasRenderingContext2D,
    renderState: RenderState,
    valueIndex: number,
  ): void {
    if (valueIndex < 0) {
      return;
    }

    renderState.indicatorPanes.forEach(({ pane, context }) => {
      const tokens = this.buildPaneLegendTokens(pane, valueIndex);
      if (!tokens.length) {
        return;
      }

      ctx.save();
      ctx.translate(0, context.top);
      const legendX = 6 + measurePaneTitleWidth(ctx, pane.title, renderState.layout.chartWidth) + 14;
      ctx.beginPath();
      ctx.rect(0, 0, renderState.layout.chartWidth, context.height);
      ctx.clip();
      drawLegendTokens(
        ctx,
        tokens,
        legendX,
        7,
        Math.max(renderState.layout.chartWidth - legendX - 10, 0),
        this.theme.background,
      );
      ctx.restore();
    });
  }

  private buildOverlayLegendRows(
    overlays: RenderableOverlay[],
    valueIndex: number,
  ): LegendToken[][] {
    const rows: LegendToken[][] = [];
    overlays.forEach((overlay) => {
      const row: LegendToken[] = [{ text: overlay.title, color: '#91aac2', gapAfter: overlay.title ? 8 : 0 }];
      overlay.lines.forEach((line) => {
        const value = valueAt(line.values, valueIndex);
        if (typeof value !== 'number') {
          return;
        }
        if (line.label !== overlay.title) {
          row.push({ text: line.label, color: '#748da6', gapAfter: 4 });
        }
        row.push({ text: formatIndicatorValue(overlay, value), color: lineColorAt(line, valueIndex), gapAfter: 10 });
      });
      if (overlay.points) {
        const pointValue = valueAt(overlay.points.values, valueIndex);
        if (typeof pointValue === 'number') {
          row.push({ text: formatIndicatorValue(overlay, pointValue), color: overlay.points.color, gapAfter: 10 });
        }
      }
      if (row.length > 1) {
        rows.push(row);
      }
    });
    return rows;
  }

  private buildCompareLegendRows(
    compareRenderables: RenderableCompareOverlay[],
    valueIndex: number,
  ): LegendToken[][] {
    const rows: LegendToken[][] = [];
    compareRenderables.forEach((compare) => {
      const percentValue = compare.percentValues[valueIndex];
      if (typeof percentValue !== 'number' || !Number.isFinite(percentValue)) {
        return;
      }
      rows.push([
        { text: compare.title, color: compare.color, gapAfter: 6 },
        {
          text: `${formatSignedValue(percentValue, 2, 2)}%`,
          color: compare.color,
          gapAfter: 10,
        },
      ]);
    });
    return rows;
  }

  /** The tags of the price scale: the values that were chosen in the settings, and those of the drawings. */
  private layoutPriceTags(renderState: RenderState, axisWidth: number): ResolvedAxisValueTag[] {
    const { pricePane } = renderState;
    return computeAxisValueTagsLayout(
      [
        ...(hasPricePaneValueLabels(this.valueLabelSettings) ? this.buildPriceValueTags(renderState) : []),
        ...this.buildDrawingValueTags(this.restingDrawings(), pricePane, (price) => priceText(price, pricePane.scaleY)),
      ],
      pricePane.plotHeight,
      axisWidth,
      this.valueLabelSettings.noOverlappingLabels,
    );
  }

  private layoutIndicatorTags(
    pane: RenderablePane,
    context: PaneContext,
    valueIndex: number,
    axisWidth: number,
  ): ResolvedAxisValueTag[] {
    return computeAxisValueTagsLayout(
      [
        ...(this.valueLabelSettings.showIndicatorPaneValues ? this.buildIndicatorValueTags(pane, context, valueIndex) : []),
        ...this.buildDrawingValueTags(this.restingDrawings(), context, (value) => formatPaneValue(pane, value)),
      ],
      context.plotHeight,
      axisWidth,
      this.valueLabelSettings.noOverlappingLabels,
    );
  }

  /** What the scanner, Auto Draw or a backtest shows for a while has no tag: only the drawings of the user. */
  private hasScaleTags(drawing: ChartDrawing): boolean {
    return !isTemporaryDrawing(drawing) && showsScaleTags(drawing, drawing.id === this.selectedDrawingId);
  }

  private buildDrawingValueTags(drawings: readonly ChartDrawing[], pane: PaneContext, textOf: (value: number) => string): AxisValueTag[] {
    if (pane.collapsed) return [];
    return drawings
      .filter((drawing) => this.hasScaleTags(drawing) && this.shouldRenderDrawingInPane(drawing, pane.id))
      .flatMap((drawing) => {
        const color = scaleTagColor(drawing, 'price');
        return color === null ? [] : scaleMarksOf(drawing, false).prices.map((price) => ({
          y: pane.scaleY.toPixel(price),
          text: textOf(price),
          color,
          role: 'drawing' as const,
        }));
      })
      .filter(({ y }) => y >= 0 && y <= pane.plotHeight);
  }

  private buildDrawingTimeTags(drawings: readonly ChartDrawing[], { panes, scaleX }: RenderState): TimeTag[] {
    const shownPanes = panes.filter((pane) => !pane.collapsed);
    return drawings
      .filter((drawing) => this.hasScaleTags(drawing) && (drawing.kind === 'vline'
        ? isDrawingVisibleOnTimeframe(drawing, this.timeframe)
        : shownPanes.some((pane) => this.shouldRenderDrawingInPane(drawing, pane.id))))
      .flatMap((drawing) => {
        const color = scaleTagColor(drawing, 'time');
        const marks = scaleMarksOf(this.resolveDrawingForCurrentChart(drawing), drawing.id === this.selectedDrawingId);
        return color === null ? [] : marks.bars.map((barIndex) => ({
          x: scaleX.toPixel(barIndex),
          text: formatCrosshairLogicalDate(this.bars, barIndex, this.timeframe, this.barCalendarSource()) ?? '',
          color,
        }));
      })
      .filter(({ text }) => text !== '');
  }

  private buildPriceValueTags(renderState: RenderState): AxisValueTag[] {
    if (!this.bars.length) {
      return [];
    }

    const lastBarIndex = this.bars.length - 1;
    const compareTagIndex = Math.max(0, renderState.latestVisibleBarIndex);
    const lastBar = this.bars[lastBarIndex];
    const tags: AxisValueTag[] = [];
    const symbolName = this.getDisplaySymbolName();

    if (this.valueLabelSettings.showSymbolNameLabel || this.valueLabelSettings.showSymbolLastPrice) {
      const textParts: string[] = [];
      if (this.valueLabelSettings.showSymbolNameLabel && symbolName) {
        textParts.push(symbolName);
      }
      if (this.valueLabelSettings.showSymbolLastPrice) {
        textParts.push(formatPrice(lastBar.close, 2, 2));
      }
      tags.push({
        y: renderState.priceScaleY.toPixel(lastBar.close),
        text: textParts.join(' '),
        color: lastBar.close >= (lastPriceColorReference(lastBar, isIntradayChartTimeframe(this.timeframe)) ?? lastBar.close) ? this.theme.candleUp : this.theme.candleDown,
        role: 'price',
      });
    }

    if (this.valueLabelSettings.showSymbolPreviousClose && typeof lastBar.prevClose === 'number' && Number.isFinite(lastBar.prevClose)) {
      tags.push({
        y: renderState.priceScaleY.toPixel(lastBar.prevClose),
        text: `PC ${formatPrice(lastBar.prevClose, 2, 2)}`,
        color: 'rgba(154, 176, 200, 0.92)',
        role: 'overlay',
      });
    }

    if (this.valueLabelSettings.showHighLowPriceLabels) {
      const highLow = this.getVisibleHighLow();
      if (highLow) {
        tags.push({
          y: renderState.priceScaleY.toPixel(highLow.high),
          text: `H ${formatPrice(highLow.high, 2, 2)}`,
          color: '#78e7a0',
          role: 'overlay',
        });
        tags.push({
          y: renderState.priceScaleY.toPixel(highLow.low),
          text: `L ${formatPrice(highLow.low, 2, 2)}`,
          color: '#ff9a9a',
          role: 'overlay',
        });
      }
    }

    if (this.valueLabelSettings.showOverlayIndicatorValues) {
      renderState.overlayRenderables.forEach((overlay) => {
        if (overlay.scaleValue === false) return;
        overlay.lines.forEach((line) => {
          const value = valueAt(line.values, lastBarIndex);
          if (typeof value === 'number') {
            tags.push({
              y: renderState.priceScaleY.toPixel(value),
              text: this.formatIndicatorScaleLabel(line.label, formatIndicatorValue(overlay, value)),
              color: lineColorAt(line, lastBarIndex),
              role: 'overlay',
            });
          }
        });

        if (overlay.points) {
          const value = valueAt(overlay.points.values, lastBarIndex);
          if (typeof value === 'number') {
            tags.push({
              y: renderState.priceScaleY.toPixel(value),
              text: this.formatIndicatorScaleLabel(overlay.title, formatIndicatorValue(overlay, value)),
              color: overlay.points.color,
              role: 'overlay',
            });
          }
        }
      });
    }

    if (this.valueLabelSettings.showCompareValues) {
      renderState.compareRenderables.forEach((compare) => {
        const normalizedValue = compare.normalizedValues[compareTagIndex];
        const percentValue = compare.percentValues[compareTagIndex];
        if (
          typeof normalizedValue !== 'number' ||
          !Number.isFinite(normalizedValue) ||
          typeof percentValue !== 'number' ||
          !Number.isFinite(percentValue)
        ) {
          return;
        }

        tags.push({
          y: renderState.priceScaleY.toPixel(normalizedValue),
          text: `${compare.title} ${formatSignedValue(percentValue, 2, 2)}%`,
          color: compare.color,
          role: 'compare',
        });
      });
    }

    return tags;
  }

  private getDisplaySymbolName(): string {
    const [, symbol] = this.symbol.includes(':')
      ? this.symbol.split(':', 2)
      : ['', this.symbol];
    return symbol;
  }

  private getVisibleHighLow(): { high: number; low: number } | null {
    if (!this.bars.length) {
      return null;
    }
    const start = Math.max(0, Math.floor(this.viewport.startIndex));
    const end = Math.min(this.bars.length - 1, Math.ceil(this.viewport.endIndex));
    if (start > end) {
      return null;
    }

    let high = Number.NEGATIVE_INFINITY;
    let low = Number.POSITIVE_INFINITY;
    for (let index = start; index <= end; index += 1) {
      const bar = this.bars[index];
      high = Math.max(high, bar.high);
      low = Math.min(low, bar.low);
    }

    if (!Number.isFinite(high) || !Number.isFinite(low)) {
      return null;
    }
    return { high, low };
  }

  private formatIndicatorScaleLabel(label: string, formattedValue: string): string {
    if (!this.valueLabelSettings.showIndicatorNameLabels) {
      return formattedValue;
    }
    const compactLabel = label.trim();
    return compactLabel ? `${compactLabel} ${formattedValue}` : formattedValue;
  }

  private collectPricePaneLastValueSamples(renderState: RenderState): number[] {
    if (!this.bars.length) {
      return [];
    }

    const lastBarIndex = this.bars.length - 1;
    const samples: number[] = [this.bars[lastBarIndex].close];

    renderState.overlayRenderables.forEach((overlay) => {
      overlay.lines.forEach((line) => {
        const value = valueAt(line.values, lastBarIndex);
        if (typeof value === 'number') {
          samples.push(value);
        }
      });

      if (overlay.points) {
        const value = valueAt(overlay.points.values, lastBarIndex);
        if (typeof value === 'number') {
          samples.push(value);
        }
      }
    });

    renderState.compareRenderables.forEach((compare) => {
      const normalizedValue = compare.normalizedValues[renderState.latestVisibleBarIndex];
      if (typeof normalizedValue === 'number') {
        samples.push(normalizedValue);
      }
    });

    return samples;
  }

  private buildPaneLegendTokens(
    pane: RenderablePane,
    valueIndex: number,
  ): LegendToken[] {
    const tokens: LegendToken[] = [];
    const labelColor = resolveMutedChartText(this.theme.background);

    pane.lines.forEach((line) => {
      const value = valueAt(line.values, valueIndex);
      if (typeof value !== 'number' || line.readout === false) {
        return;
      }
      if (line.label) tokens.push({ text: line.label, color: labelColor, gapAfter: 4 });
      tokens.push({ text: formatPaneValue(pane, value), color: lineColorAt(line, valueIndex), gapAfter: 10 });
    });

    const histogram = getPaneReadoutHistogram(pane, valueIndex);
    if (histogram) {
      const histogramValue = valueAt(histogram.values, valueIndex);
      if (typeof histogramValue === 'number') {
        const histColor =
          histogram.colorValues?.[valueIndex] ??
          (histogramValue >= 0 ? histogram.positiveColor : histogram.negativeColor);
        tokens.push({ text: histogram.label, color: labelColor, gapAfter: 4 });
        tokens.push({
          text: formatPaneValue(pane, histogramValue),
          color: histColor,
          gapAfter: 10,
        });
      }
    }

    return tokens;
  }

  private buildIndicatorValueTags(
    pane: RenderablePane,
    context: PaneContext,
    valueIndex: number,
  ): AxisValueTag[] {
    if (valueIndex < 0 || pane.scaleValue === false) {
      return [];
    }

    const tags: AxisValueTag[] = [];
    pane.lines.forEach((line) => {
      const value = valueAt(line.values, valueIndex);
      if (typeof value === 'number' && line.readout !== false) {
        tags.push({
          y: context.scaleY.toPixel(value),
          text: this.formatIndicatorScaleLabel(line.label, formatPaneValue(pane, value)),
          color: lineColorAt(line, valueIndex),
          role: 'indicator',
        });
      }
    });

    const histogram = getPaneReadoutHistogram(pane, valueIndex);
    if (histogram) {
      const value = valueAt(histogram.values, valueIndex);
      if (typeof value === 'number') {
        const histColor =
          histogram.colorValues?.[valueIndex] ??
          (value >= 0 ? histogram.positiveColor : histogram.negativeColor);
        tags.push({
          y: context.scaleY.toPixel(value),
          text: this.formatIndicatorScaleLabel(histogram.label, formatPaneValue(pane, value)),
          color: histColor,
          role: 'indicator',
        });
      }
    }

    return tags;
  }

  private measureDynamicAxisWidth(renderState: RenderState): number {
    const priceTicks = niceYTicks(
      renderState.priceScaleY.min,
      renderState.priceScaleY.max,
      renderState.layout.priceHeight,
    );
    const pricePrecision = Math.max(getPrecisionFromStep(priceTicks.step), 2);
    const labels: string[] = priceTicks.ticks.map((tick: number) => formatPrice(tick, pricePrecision, pricePrecision));

    if (hasPricePaneValueLabels(this.valueLabelSettings)) {
      labels.push(...this.buildPriceValueTags(renderState).map((tag) => tag.text));
    }

    renderState.indicatorPanes.forEach(({ pane, context }) => {
      if (context.collapsed) return;
      const { ticks } = niceYTicks(context.scaleY.min, context.scaleY.max, context.plotHeight);
      labels.push(...ticks.map((tick) => formatPaneValue(pane, tick)));
      if (this.valueLabelSettings.showIndicatorPaneValues) {
        labels.push(...this.buildIndicatorValueTags(pane, context, renderState.latestVisibleBarIndex).map((tag) => tag.text));
      }
    });

    return measureAxisLabelWidth(this.baseCtx, labels, 58, 132);
  }

  private isDrawingToolAllowedInPane(tool: DrawingTool, paneId: ChartPaneId): boolean {
    if (paneId === 'price') {
      return true;
    }

    return (
      tool !== 'fib' &&
      tool !== 'fibExtension' &&
      tool !== 'fibFan' &&
      tool !== 'gann' &&
      tool !== 'regressionTrend' &&
      tool !== 'fibTimeZone' &&
      tool !== 'fibCircles' &&
      tool !== 'fibSpiral' &&
      tool !== 'fibArcs' &&
      tool !== 'gannBox' &&
      tool !== 'forecast' &&
      tool !== 'andrewsPitchfork' &&
      tool !== 'schiffPitchfork' &&
      tool !== 'modifiedSchiffPitchfork' &&
      tool !== 'insidePitchfork' &&
      tool !== 'trendFibExtension' &&
      tool !== 'fibChannel' &&
      tool !== 'fibTimeExtension' &&
      tool !== 'fibWedge' &&
      tool !== 'pitchfan' &&
      tool !== 'longPosition' &&
      tool !== 'shortPosition' &&
      tool !== 'projection'
    );
  }

  private invalidateDrawingHitTestCandidateIndex(): void {
    this.drawingHitTestCandidateIndex = null;
  }

  private getOrBuildDrawingHitTestCandidateIndex(): DrawingHitTestCandidateIndex {
    const drawings = this.drawings;
    const drawingsLength = drawings.length;
    const firstDrawing = drawings[0];
    const lastDrawing = drawingsLength > 0 ? drawings[drawingsLength - 1] : undefined;
    const timeframe = this.timeframe;
    const cached = this.drawingHitTestCandidateIndex;
    if (
      cached &&
      cached.drawingsRef === drawings &&
      cached.drawingsLength === drawingsLength &&
      cached.firstDrawing === firstDrawing &&
      cached.lastDrawing === lastDrawing &&
      cached.timeframe === timeframe
    ) {
      return cached;
    }

    const vlines: ChartDrawing[] = [];
    const byPane = new Map<ChartPaneId, ChartDrawing[]>();
    // Read from the end: first the drawings of the user, the top one first, then the live drawings of
    // the Scanner and Chart Patterns and the preview of Auto Draw. Those lie on top, and must not
    // cover the user's drawings.
    const ordered = [
      ...drawings.filter(isTemporaryDrawing),
      ...drawings.filter((drawing) => !isTemporaryDrawing(drawing)),
    ];

    for (let index = ordered.length - 1; index >= 0; index -= 1) {
      const drawing = ordered[index];
      if (!isDrawingVisibleOnTimeframe(drawing, timeframe)) {
        continue;
      }
      if (drawing.kind === 'vline') {
        vlines.push(drawing);
        byPane.forEach((paneCandidates) => {
          paneCandidates.push(drawing);
        });
        continue;
      }
      const paneId = this.getDrawingPaneId(drawing);
      let paneCandidates = byPane.get(paneId);
      if (!paneCandidates) {
        paneCandidates = vlines.slice();
        byPane.set(paneId, paneCandidates);
      }
      paneCandidates.push(drawing);
    }

    const nextIndex: DrawingHitTestCandidateIndex = {
      drawingsRef: drawings,
      drawingsLength,
      firstDrawing,
      lastDrawing,
      timeframe,
      vlines,
      byPane,
    };
    this.drawingHitTestCandidateIndex = nextIndex;
    return nextIndex;
  }

  private getHitTestDrawingCandidates(pointerState: PointerState): readonly ChartDrawing[] {
    const index = this.getOrBuildDrawingHitTestCandidateIndex();
    if (pointerState.pane.collapsed) {
      return index.vlines;
    }
    return index.byPane.get(pointerState.pane.id) ?? index.vlines;
  }

  /** With `withoutPoints` only the lines and areas are tried, not the points by which a drawing is changed. */
  private hitTestDrawing(
    pointerState: PointerState,
    candidates: readonly ChartDrawing[] = this.getHitTestDrawingCandidates(pointerState),
    withoutPoints = false,
  ): DrawingHitTarget | null {
    const tolerance = 8;
    // A shape covers a large area. So its inside, and the lines of a locked pattern, are only
    // taken when the pointer is on no line of another drawing. The temporary drawings (live ones and
    // the Auto Draw preview) are the last candidates: every drawing of the user, also a held one,
    // wins over them.
    let insideHit: DrawingHitTarget | null = null;
    let lockedPatternHit: DrawingHitTarget | null = null;
    for (let index = 0; index < candidates.length; index += 1) {
      const drawing = candidates[index];
      const held: DrawingHitTarget | null = lockedPatternHit ?? insideHit;
      const selected = drawing.id === this.selectedDrawingId;
      /** A point that is not painted now takes a click only where something else of the drawing is. */
      const canTakePoint = () => !withoutPoints && (showsAnchorGuide(drawing, selected)
        || (!hasPointsApart(drawing) && this.hitTestDrawing(pointerState, [drawing], true) !== null));
      /** Holds a pointer inside a shape. The inside of a shape without a fill is empty until it is selected. */
      const holdInside = (isInside: boolean, isFilled: boolean) => {
        if (isInside && (isFilled || selected)) insideHit ??= { drawing, mode: 'move', inside: !selected };
      };
      const { visible: hasBorder, opacity: borderOpacity } = resolveOwnLine(drawing);
      const borderShown = hasBorder && borderOpacity > 0;
      if (held && !isTemporaryDrawing(held.drawing) && isTemporaryDrawing(drawing)) break;
      if (this.scannerLabelBoxes.get(drawing.id) === null) continue;
      const renderDrawing = this.resolveDrawingForCurrentChart(drawing);

      if (drawing.kind === 'hline') {
        const y = pointerState.pane.scaleY.toPixel(drawing.price);
        if (Math.abs(pointerState.localY - y) <= tolerance) {
          return { drawing, mode: 'move' };
        }
        continue;
      }

      if (drawing.kind === 'vline') {
        const renderVline = renderDrawing.kind === 'vline' ? renderDrawing : drawing;
        const x = pointerState.scaleX.toPixel(renderVline.barIndex);
        if (Math.abs(pointerState.clampedX - x) <= tolerance) {
          return { drawing, mode: 'move' };
        }
        continue;
      }

      if (drawing.kind === 'horizontalRay' || drawing.kind === 'crossLine') {
        const renderPoint =
          renderDrawing.kind === 'horizontalRay' || renderDrawing.kind === 'crossLine'
            ? renderDrawing
            : drawing;
        const x = pointerState.scaleX.toPixel(renderPoint.barIndex);
        const y = pointerState.pane.scaleY.toPixel(renderPoint.price);
        if (distanceBetween(pointerState.clampedX, pointerState.localY, x, y) <= tolerance) {
          return { drawing, mode: 'move' };
        }
        if (drawing.kind === 'horizontalRay') {
          if (
            isHorizontalRayHit(
              { x: pointerState.clampedX, y: pointerState.localY },
              { x, y },
              tolerance,
              'right',
            )
          ) {
            return { drawing, mode: 'move' };
          }
        } else if (
          (Math.abs(pointerState.clampedX - x) <= tolerance && isDrawingLineShown(drawing, 'vertical')) ||
          (Math.abs(pointerState.localY - y) <= tolerance && isDrawingLineShown(drawing, 'horizontal'))
        ) {
          return { drawing, mode: 'move' };
        }
        continue;
      }

      if (drawing.kind === 'arrowMarker' || drawing.kind === 'arrowUp' || drawing.kind === 'arrowDown') {
        const renderPoint =
          renderDrawing.kind === 'arrowMarker' || renderDrawing.kind === 'arrowUp' || renderDrawing.kind === 'arrowDown'
            ? renderDrawing
            : drawing;
        const x = pointerState.scaleX.toPixel(renderPoint.barIndex);
        const y = pointerState.pane.scaleY.toPixel(renderPoint.price);
        const size = Math.max(12, (drawing.lineWidth ?? 1.4) * 8);
        const direction = drawing.kind === 'arrowDown' ? 'down' : 'up';
        const tipY = direction === 'up' ? y - size : y + size;
        const baseY = y;
        const halfBase = size * 0.55;
        const corners = [{ x, y: tipY }, { x: x - halfBase, y: baseY }, { x: x + halfBase, y: baseY }];
        const onBorder = () => borderShown && corners.some((corner, at) => {
          const next = corners[(at + 1) % corners.length];
          return distanceToSegment(pointerState.clampedX, pointerState.localY, corner.x, corner.y, next.x, next.y) <= tolerance;
        });
        if (distanceBetween(pointerState.clampedX, pointerState.localY, x, y) <= tolerance) return { drawing, mode: 'move' };
        // An Arrow Marker without its fill is a triangle of three lines.
        if (drawing.kind === 'arrowMarker' && !isFillShown(drawing, 'body') && !onBorder()) continue;
        if (isInBox(
          { x: pointerState.clampedX, y: pointerState.localY },
          { x: x - halfBase - tolerance / 2, y: tipY + Math.sign(tipY - baseY) * (tolerance / 2) },
          { x: x + halfBase + tolerance / 2, y: baseY - Math.sign(tipY - baseY) * tolerance },
        )) {
          return { drawing, mode: 'move' };
        }
        continue;
      }

      if (drawing.kind === 'text') {
        const renderText = renderDrawing.kind === 'text' ? renderDrawing : drawing;
        const box = getTextBoxBounds(renderText, pointerState.scaleX, pointerState.pane.scaleY);
        if (selected) {
          const resizeHandle = getTextResizeHandle(pointerState.clampedX, pointerState.localY, box, tolerance);
          if (resizeHandle) {
            return { drawing, mode: resizeHandle };
          }
        }
        const inside =
          pointerState.clampedX >= box.left - tolerance &&
          pointerState.clampedX <= box.left + box.width + tolerance &&
          pointerState.localY >= box.top - tolerance &&
          pointerState.localY <= box.top + box.height + tolerance;
        if (inside) {
          return { drawing, mode: 'move' };
        }
        continue;
      }

      if (isMultiAnchorDrawing(renderDrawing)) {
        const anchorPoints = renderDrawing.anchors.map((anchor) => ({
          x: pointerState.scaleX.toPixel(anchor.barIndex),
          y: pointerState.pane.scaleY.toPixel(anchor.price),
        }));
        if (isPatternDrawing(renderDrawing)) {
          const part = findPatternPart(
            renderDrawing,
            anchorPoints,
            { x: pointerState.clampedX, y: pointerState.localY },
            tolerance,
          );
          if (part === null) continue;
          const hit: DrawingHitTarget = typeof part === 'number'
            ? { drawing, mode: 'anchor', anchorOrdinal: part }
            : { drawing, mode: 'move' };
          if (part === 'fill') {
            holdInside(true, true);
          } else if (drawing.locked) {
            lockedPatternHit ??= hit;
          } else {
            return hit;
          }
          continue;
        }

        const guideShown = !hasPointsApart(drawing) || showsAnchorGuide(drawing, selected);
        const guideLineShown = () => guideShown && isDrawingLineShown(drawing, 'trend');
        const anchorOrdinal = anchorPoints.findIndex((place) =>
          distanceBetween(pointerState.clampedX, pointerState.localY, place.x, place.y) <= tolerance);
        if (anchorOrdinal >= 0 && canTakePoint()) return { drawing, mode: 'anchor', anchorOrdinal };

        const pointer = { x: pointerState.clampedX, y: pointerState.localY };
        if (drawing.kind === 'flatChannel') {
          const segments = buildFlatChannelSegments(
            anchorPoints,
            pointerState.layout.chartWidth,
            drawing.extendLeft === true,
            drawing.extendRight === true,
          );
          if (segments && segments.some((segment, index) => isDrawingLineShown(drawing, index ? 'flat' : 'trend') && distanceToSegment(pointer.x, pointer.y, segment.start.x, segment.start.y, segment.end.x, segment.end.y) <= tolerance)) {
            return { drawing, mode: 'move' };
          }
          if (segments) {
            const [trend, flat] = segments;
            holdInside(pointInDrawingPolygon(pointer, [trend.start, trend.end, flat.end, flat.start]), isFillShown(drawing, 'channel'));
          }
          continue;
        }
        if (drawing.kind === 'disjointChannel') {
          const segments = buildDisjointChannelSegments(
            anchorPoints,
            pointerState.layout.chartWidth,
            drawing.extendLeft === true,
            drawing.extendRight === true,
          );
          if (segments && segments.some((segment, index) => isDrawingLineShown(drawing, index ? 'second' : 'first') && distanceToSegment(pointer.x, pointer.y, segment.start.x, segment.start.y, segment.end.x, segment.end.y) <= tolerance)) {
            return { drawing, mode: 'move' };
          }
          if (anchorPoints.length >= 4) {
            holdInside(pointInDrawingPolygon(pointer, [anchorPoints[0], anchorPoints[1], anchorPoints[3], anchorPoints[2]]), isFillShown(drawing, 'channel'));
          }
          continue;
        }
        if (drawing.kind === 'triangle') {
          const edges = [[0, 1], [1, 2], [2, 0]] as const;
          if (borderShown && anchorPoints.length >= 3 && edges.some(([a, b]) => distanceToSegment(pointer.x, pointer.y, anchorPoints[a].x, anchorPoints[a].y, anchorPoints[b].x, anchorPoints[b].y) <= tolerance)) {
            return { drawing, mode: 'move' };
          }
          holdInside(pointInDrawingPolygon(pointer, anchorPoints.slice(0, 3)), isFillShown(drawing, 'body'));
          continue;
        }
        if (drawing.kind === 'rotatedRect') {
          const corners = getRotatedRectangleCorners(anchorPoints);
          if (corners) {
            if (borderShown && corners.some((corner, index) => {
              const next = corners[(index + 1) % corners.length];
              return distanceToSegment(pointer.x, pointer.y, corner.x, corner.y, next.x, next.y) <= tolerance;
            })) return { drawing, mode: 'move' };
            holdInside(pointInDrawingPolygon(pointer, corners), isFillShown(drawing, 'body'));
          }
          continue;
        }
        if (drawing.kind === 'arc') {
          const arc = getArcParameters(anchorPoints);
          if (arc) {
            const dx = pointer.x - arc.center.x;
            const dy = pointer.y - arc.center.y;
            const distance = Math.hypot(dx, dy);
            if (Math.abs(distance - arc.radius) <= tolerance && isAngleOnArc(Math.atan2(dy, dx), arc.startAngle, arc.endAngle)) {
              return { drawing, mode: 'move' };
            }
          }
          continue;
        }
        if (drawing.kind === 'trendFibExtension') {
          const levels = resolveFibonacciLevels(drawing, [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.272, 1.618, 2, 2.618]).filter((level) => isFibonacciLevelShown(drawing, level));
          const geometry = buildF1BTrendFibExtensionLevels(
            anchorPoints,
            renderDrawing.anchors.map((anchor) => anchor.price),
            pointerState.layout.chartWidth,
            levels,
            drawing.extendLeft === true,
            drawing.extendRight === true,
            resolveFibonacciOptions(drawing).reverse,
            resolveFibonacciOptions(drawing).logScaleLevels,
          );
          const onLevel = geometry.some((entry) => {
            const y = pointerState.pane.scaleY.toPixel(entry.price);
            return distanceToSegment(pointer.x, pointer.y, entry.segment.start.x, y, entry.segment.end.x, y) <= tolerance;
          });
          const onTrend = guideLineShown() && anchorPoints.slice(0, -1).some((point, index) => {
            const next = anchorPoints[index + 1];
            return distanceToSegment(pointer.x, pointer.y, point.x, point.y, next.x, next.y) <= tolerance;
          });
          if (onLevel || onTrend) return { drawing, mode: 'move' };
          continue;
        }
        if (drawing.kind === 'fibChannel') {
          const levels = resolveFibonacciLevels(drawing, [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.618, 2.618]).filter((level) => isFibonacciLevelShown(drawing, level));
          const geometry = buildF1BFibChannelLevels(
            anchorPoints,
            pointerState.layout.chartWidth,
            levels,
            drawing.extendLeft === true,
            drawing.extendRight === true,
          );
          if (geometry.some(({ segment }) => distanceToSegment(pointer.x, pointer.y, segment.start.x, segment.start.y, segment.end.x, segment.end.y) <= tolerance)) {
            return { drawing, mode: 'move' };
          }
          continue;
        }
        if (drawing.kind === 'fibTimeExtension') {
          const levels = resolveFibonacciLevels(drawing, [0, 0.382, 0.618, 1, 1.382, 1.618, 2, 2.382, 2.618, 3]).filter((level) => isFibonacciLevelShown(drawing, level));
          const geometry = buildF1BTrendFibTimeLevels(anchorPoints, levels);
          const onLevel = geometry.some(({ x }) =>
            x >= -tolerance && x <= pointerState.layout.chartWidth + tolerance && Math.abs(pointer.x - x) <= tolerance
          );
          const onTrend = guideLineShown() && anchorPoints.slice(0, -1).some((point, index) => {
            const next = anchorPoints[index + 1];
            return distanceToSegment(pointer.x, pointer.y, point.x, point.y, next.x, next.y) <= tolerance;
          });
          if (onLevel || onTrend) return { drawing, mode: 'move' };
          continue;
        }
        if (drawing.kind === 'fibWedge') {
          const levels = resolveFibonacciLevels(drawing, FIB_WEDGE_DEFAULT_VALUES).filter((level) => isFibonacciLevelShown(drawing, level));
          const dataAnchors = drawing.anchors.map((anchor) => ({ x: anchor.barIndex, y: anchor.price }));
          const dataGeometry = buildF1CFibWedgeGeometry(dataAnchors, levels);
          const geometry = dataGeometry
            ? projectF1CFibWedgeGeometry(dataGeometry, (point) => ({
                x: pointerState.scaleX.toPixel(point.x),
                y: pointerState.pane.scaleY.toPixel(point.y),
              }))
            : null;
          if (geometry) {
            const onBoundary = isDrawingLineShown(drawing, 'trend') && [geometry.firstBoundary, geometry.secondBoundary].some((segment) =>
              distanceToSegment(pointer.x, pointer.y, segment.start.x, segment.start.y, segment.end.x, segment.end.y) <= tolerance
            );
            const onArc = geometry.levels.some((entry) =>
              distanceToF1CFibWedgeLevel(pointer, entry) <= tolerance
            );
            if (onBoundary || onArc) return { drawing, mode: 'move' };
          }
          continue;
        }
        if (isD3BDrawingKind(drawing.kind)) {
          const slots = drawing.kind === 'pitchfan'
            ? PITCHFAN_LEVELS.map((level) => `ray:${level}`)
            : ['median', ...pitchforkSideSlots(drawing.kind as PitchforkKind, anchorPoints)];
          const segments = buildD3BHitSegments(
            drawing.kind,
            anchorPoints,
            pointerState.layout.chartWidth,
            pointerState.pane.plotHeight,
            drawing.extendLeft === true,
            drawing.extendRight === true,
          ).filter((_, index) => isDrawingLineShown(drawing, slots[index]));
          // The faint line over the points of a pitchfork, and over the last two of a Pitchfan.
          for (let ordinal = drawing.kind === 'pitchfan' ? 1 : 0; ordinal < anchorPoints.length - 1; ordinal += 1) {
            segments.push({ start: anchorPoints[ordinal], end: anchorPoints[ordinal + 1] });
          }
          if (segments.some((segment) => distanceToSegment(pointer.x, pointer.y, segment.start.x, segment.start.y, segment.end.x, segment.end.y) <= tolerance)) {
            return { drawing, mode: 'move' };
          }
          continue;
        }
        if (isD3CDrawingKind(drawing.kind)) {
          const parts = ['source', 'projection', 'connectors', 'connectors'];
          const segments = buildD3CHitSegments(drawing.kind, anchorPoints)
            .filter((_, index) => drawing.kind !== 'projection' || isDrawingLineShown(drawing, parts[index]));
          if (segments.some((segment) => distanceToSegment(pointer.x, pointer.y, segment.start.x, segment.start.y, segment.end.x, segment.end.y) <= tolerance)) {
            return { drawing, mode: 'move' };
          }
          if (drawing.kind === 'longPosition' || drawing.kind === 'shortPosition') {
            const geometry = buildPositionPixelGeometry(anchorPoints);
            for (const [fill, edgeY] of geometry ? [['reward', geometry.targetY], ['risk', geometry.stopY]] as const : []) {
              holdInside(isInBox(pointer, { x: geometry!.left, y: geometry!.entryY }, { x: geometry!.right, y: edgeY }), isFillShown(drawing, fill));
            }
          } else {
            const geometry = buildProjectionPixelGeometry(anchorPoints);
            holdInside(geometry !== null && isInBox(pointer, geometry.c, geometry.d), isFillShown(drawing, 'zone'));
          }
          continue;
        }
        // A kind with a list of points and no rule of its own above: the lines between its points.
        if (anchorPoints.slice(1).some((point, index) =>
          distanceToSegment(pointer.x, pointer.y, anchorPoints[index].x, anchorPoints[index].y, point.x, point.y) <= tolerance
        )) {
          return { drawing, mode: 'move' };
        }
        continue;
      }

      if (!isAnchoredDrawing(renderDrawing)) {
        continue;
      }
      const startX = pointerState.scaleX.toPixel(renderDrawing.startIndex);
      let startY = pointerState.pane.scaleY.toPixel(renderDrawing.startPrice);
      const endX = pointerState.scaleX.toPixel(renderDrawing.endIndex);
      let endY = pointerState.pane.scaleY.toPixel(renderDrawing.endPrice);
      if (drawing.kind === 'regressionTrend') {
        const regressionForAnchors = calculateRegressionChannel(this.bars, renderDrawing.startIndex, renderDrawing.endIndex, 2);
        if (regressionForAnchors) {
          startY = pointerState.pane.scaleY.toPixel(
            regressionForAnchors.intercept + regressionForAnchors.slopePerBar * renderDrawing.startIndex,
          );
          endY = pointerState.pane.scaleY.toPixel(
            regressionForAnchors.intercept + regressionForAnchors.slopePerBar * renderDrawing.endIndex,
          );
        }
      }
      // The points of a Date Range are painted at half the height of its pane, not at their prices.
      if (drawing.kind === 'dateRange') startY = endY = pointerState.pane.plotHeight / 2;
      if (drawing.kind === 'dateRange' && borderShown) {
        if (Math.abs(pointerState.clampedX - startX) <= tolerance) {
          return { drawing, mode: 'start' };
        }
        if (Math.abs(pointerState.clampedX - endX) <= tolerance) {
          return { drawing, mode: 'end' };
        }
      }
      const pointer = { x: pointerState.clampedX, y: pointerState.localY };
      const start = { x: startX, y: startY };
      const end = { x: endX, y: endY };
      const guideShown = !hasPointsApart(drawing) || showsAnchorGuide(drawing, selected);
      const guideLineShown = () => guideShown && isDrawingLineShown(drawing, drawing.kind === 'fibTimeZone' ? 'initial' : 'trend');
      if (distanceBetween(pointerState.clampedX, pointerState.localY, startX, startY) <= tolerance && canTakePoint()) {
        return { drawing, mode: 'start' };
      }
      if (distanceBetween(pointerState.clampedX, pointerState.localY, endX, endY) <= tolerance && canTakePoint()) {
        return { drawing, mode: 'end' };
      }

      if (drawing.kind === 'regressionTrend') {
        const regression = calculateRegressionChannel(this.bars, renderDrawing.startIndex, renderDrawing.endIndex, 2);
        if (regression) {
          const rx1 = pointerState.scaleX.toPixel(regression.startIndex);
          const rx2 = pointerState.scaleX.toPixel(regression.endIndex);
          const lines = [
            ['basis', regression.centerStart, regression.centerEnd],
            ['upper', regression.upperStart, regression.upperEnd],
            ['lower', regression.lowerStart, regression.lowerEnd],
          ] as const;
          if (
            lines.some(([slotId, price1, price2]) => {
              const segment = extendSegmentHorizontally(
                { x: rx1, y: pointerState.pane.scaleY.toPixel(price1) },
                { x: rx2, y: pointerState.pane.scaleY.toPixel(price2) },
                pointerState.layout.chartWidth,
                drawing.extendLeft === true,
                drawing.extendRight === true,
              );
              return isDrawingLineShown(drawing, slotId) && distanceToSegment(
                pointerState.clampedX,
                pointerState.localY,
                segment.start.x,
                segment.start.y,
                segment.end.x,
                segment.end.y,
              ) <= tolerance;
            })
          ) {
            return { drawing, mode: 'move' };
          }
        }
        continue;
      }

      if (drawing.kind === 'fibTimeZone') {
        const levels = resolveFibonacciLevels(drawing, [0, 1, 2, 3, 5, 8, 13, 21, 34, 55, 89]).filter((level) => isFibonacciLevelShown(drawing, level));
        const matchedZone = buildF1BFibTimeZoneLevels(renderDrawing.startIndex, renderDrawing.endIndex, levels).some(({ index }) => {
          if (index < this.viewport.startIndex - 1 || index > this.viewport.endIndex + 1) return false;
          const x = pointerState.scaleX.toPixel(index);
          return Math.abs(pointerState.clampedX - x) <= tolerance;
        });
        const initialLineHit = guideLineShown() && distanceToSegment(
          pointerState.clampedX,
          pointerState.localY,
          startX,
          startY,
          endX,
          endY,
        ) <= tolerance;
        if (matchedZone || initialLineHit) return { drawing, mode: 'move' };
        continue;
      }

      if (drawing.kind === 'fibCircles') {
        const levels = resolveFibonacciLevels(drawing, FIB_CIRCLES_DEFAULT_VALUES).filter((level) => isFibonacciLevelShown(drawing, level));
        const geometry = buildF1CFibCirclesGeometry(
          { x: startX, y: startY },
          { x: endX, y: endY },
          levels,
        );
        if (geometry) {
          const trendHit = guideLineShown() && distanceToSegment(
            pointerState.clampedX,
            pointerState.localY,
            geometry.trend.start.x,
            geometry.trend.start.y,
            geometry.trend.end.x,
            geometry.trend.end.y,
          ) <= tolerance;
          const circleHit = geometry.levels.some((entry) =>
            distanceToEllipseBoundary(
              { x: pointerState.clampedX, y: pointerState.localY },
              entry.center,
              Math.max(entry.radiusX, 0.5),
              Math.max(entry.radiusY, 0.5),
            ) <= tolerance
          );
          if (trendHit || circleHit) return { drawing, mode: 'move' };
        }
        continue;
      }

      if (drawing.kind === 'fibSpiral') {
        const settings = getNormalizedFibonacciSettings(drawing);
        const center = { x: renderDrawing.startIndex, y: renderDrawing.startPrice };
        const reference = { x: renderDrawing.endIndex, y: renderDrawing.endPrice };
        const basis = settings?.kind === 'fibSpiral' && settings.basisPerp
          ? settings.basisPerp
          : buildF1DFibSpiralPerpBasis(
              center,
              reference,
              (point) => ({ x: pointerState.scaleX.toPixel(point.x), y: pointerState.pane.scaleY.toPixel(point.y) }),
              (point) => ({ x: pointerState.scaleX.toIndex(point.x), y: pointerState.pane.scaleY.toPrice(point.y) }),
            );
        const dataGeometry = basis
          ? buildF1DFibSpiralGeometry(center, reference, basis, settings?.kind === 'fibSpiral' && settings.counterclockwise === true)
          : null;
        const geometry = dataGeometry
          ? projectF1DFibSpiralGeometry(dataGeometry, (point) => ({
              x: pointerState.scaleX.toPixel(point.x),
              y: pointerState.pane.scaleY.toPixel(point.y),
            }))
          : null;
        if (geometry && isDrawingLineShown(drawing, 'spiral') && geometry.points.slice(1).some((point, index) => {
          const previous = geometry.points[index];
          return distanceToSegment(pointerState.clampedX, pointerState.localY, previous.x, previous.y, point.x, point.y) <= tolerance;
        })) {
          return { drawing, mode: 'move' };
        }
        continue;
      }

      if (drawing.kind === 'fibArcs') {
        const settings = getNormalizedFibonacciSettings(drawing);
        const fullCircles = settings?.kind === 'fibArcs' && settings.fullCircles === true;
        const levels = resolveFibonacciLevels(drawing, FIB_SPEED_RESISTANCE_ARCS_DEFAULT_VALUES).filter((level) => isFibonacciLevelShown(drawing, level));
        const geometry = buildF1CFibArcsGeometry(
          { x: startX, y: startY },
          { x: endX, y: endY },
          levels,
          fullCircles,
        );
        if (geometry) {
          const trendHit = guideLineShown() && distanceToSegment(
            pointerState.clampedX,
            pointerState.localY,
            geometry.trend.start.x,
            geometry.trend.start.y,
            geometry.trend.end.x,
            geometry.trend.end.y,
          ) <= tolerance;
          const arcHit = geometry.levels.some((entry) => {
            const distance = Math.hypot(
              pointerState.clampedX - entry.center.x,
              pointerState.localY - entry.center.y,
            );
            return Math.abs(distance - entry.radius) <= tolerance && isPointInsideF1CFibArcSweep(
              { x: pointerState.clampedX, y: pointerState.localY },
              entry,
              tolerance,
            );
          });
          if (trendHit || arcHit) return { drawing, mode: 'move' };
        }
        continue;
      }

      if (drawing.kind === 'circle') {
        const radius = Math.hypot(endX - startX, endY - startY);
        const distance = Math.hypot(pointer.x - startX, pointer.y - startY);
        if (borderShown && Math.abs(distance - radius) <= tolerance) return { drawing, mode: 'move' };
        holdInside(distance < radius, isFillShown(drawing, 'body'));
        continue;
      }

      if (drawing.kind === 'ellipse') {
        const centerX = (startX + endX) / 2;
        const centerY = (startY + endY) / 2;
        const radiusX = Math.max(Math.abs(endX - startX) / 2, 1);
        const radiusY = Math.max(Math.abs(endY - startY) / 2, 1);
        if (borderShown && distanceToEllipseBoundary(pointer, { x: centerX, y: centerY }, radiusX, radiusY) <= tolerance) {
          return { drawing, mode: 'move' };
        }
        holdInside(((pointer.x - centerX) / radiusX) ** 2 + ((pointer.y - centerY) / radiusY) ** 2 < 1, isFillShown(drawing, 'body'));
        continue;
      }

      if (drawing.kind === 'gannBox') {
        const [left, right] = [Math.min(startX, endX), Math.max(startX, endX)];
        const [top, bottom] = [Math.min(startY, endY), Math.max(startY, endY)];
        const isNear = isInBox(pointer, { x: left - tolerance, y: top - tolerance }, { x: right + tolerance, y: bottom + tolerance });
        const onLine = isNear && GANN_BOX_LEVELS.some((level) => isDrawingLineShown(drawing, level % 1 ? `grid:${level}` : 'border') && (
          Math.abs(pointer.x - (left + (right - left) * level)) <= tolerance || Math.abs(pointer.y - (top + (bottom - top) * level)) <= tolerance));
        if (onLine || (isDrawingLineShown(drawing, 'diagonals') && (
          distanceToSegment(pointer.x, pointer.y, left, top, right, bottom) <= tolerance ||
          distanceToSegment(pointer.x, pointer.y, right, top, left, bottom) <= tolerance
        ))) {
          return { drawing, mode: 'move' };
        }
        holdInside(isInBox(pointer, start, end), isFillShown(drawing, 'box'));
        continue;
      }

      if (drawing.kind === 'forecast') {
        if (borderShown && (
          distanceToSegment(pointer.x, pointer.y, startX, startY, endX, startY) <= tolerance ||
          distanceToSegment(pointer.x, pointer.y, endX, startY, endX, endY) <= tolerance ||
          distanceToSegment(pointer.x, pointer.y, startX, startY, endX, endY) <= tolerance
        )) {
          return { drawing, mode: 'move' };
        }
        holdInside(isInBox(pointer, start, end), isFillShown(drawing, 'body'));
        continue;
      }

      if (drawing.kind === 'extendedLine') {
        const segment = extendInfiniteLineToRect(
          { x: startX, y: startY },
          { x: endX, y: endY },
          pointerState.layout.chartWidth,
          pointerState.pane.plotHeight,
        );
        if (
          segment &&
          distanceToSegment(
            pointerState.clampedX,
            pointerState.localY,
            segment.start.x,
            segment.start.y,
            segment.end.x,
            segment.end.y,
          ) <= tolerance
        ) {
          return { drawing, mode: 'move' };
        }
        continue;
      }

      if (drawing.kind === 'infoLine' || drawing.kind === 'trendAngle') {
        const segment = extendSegmentHorizontally(
          { x: startX, y: startY },
          { x: endX, y: endY },
          pointerState.layout.chartWidth,
          drawing.extendLeft === true,
          drawing.extendRight === true,
        );
        if (distanceToSegment(
          pointerState.clampedX,
          pointerState.localY,
          segment.start.x,
          segment.start.y,
          segment.end.x,
          segment.end.y,
        ) <= tolerance) {
          return { drawing, mode: 'move' };
        }
        if (this.isOnDrawingLabel(renderDrawing, pointerState)) return { drawing, mode: 'move' };
        continue;
      }

      if (drawing.kind === 'priceRange') {
        if (borderShown && (Math.abs(pointer.y - startY) <= tolerance || Math.abs(pointer.y - endY) <= tolerance)) {
          return { drawing, mode: 'move' };
        }
        holdInside(isInBox({ x: 0, y: pointer.y }, { x: 0, y: startY }, { x: 0, y: endY }), isFillShown(drawing, 'range'));
        continue;
      }

      if (drawing.kind === 'dateRange') {
        holdInside(isInBox({ x: pointer.x, y: 0 }, { x: startX, y: 0 }, { x: endX, y: 0 }), isFillShown(drawing, 'range'));
        continue;
      }

      if (drawing.kind === 'trendline') {
        const segment = extendSegmentHorizontally(
          { x: startX, y: startY },
          { x: endX, y: endY },
          pointerState.layout.chartWidth,
          drawing.extendLeft === true,
          drawing.extendRight === true,
        );
        if (distanceToSegment(
          pointerState.clampedX,
          pointerState.localY,
          segment.start.x,
          segment.start.y,
          segment.end.x,
          segment.end.y,
        ) <= tolerance) {
          return { drawing, mode: 'move' };
        }
        continue;
      }

      if (drawing.kind === 'arrow') {
        if (distanceToSegment(pointerState.clampedX, pointerState.localY, startX, startY, endX, endY) <= tolerance) {
          return { drawing, mode: 'move' };
        }
        continue;
      }

      if (drawing.kind === 'rect' || drawing.kind === 'measure') {
        const onEdge = borderShown && (
          distanceToSegment(pointer.x, pointer.y, startX, startY, endX, startY) <= tolerance ||
          distanceToSegment(pointer.x, pointer.y, endX, startY, endX, endY) <= tolerance ||
          distanceToSegment(pointer.x, pointer.y, endX, endY, startX, endY) <= tolerance ||
          distanceToSegment(pointer.x, pointer.y, startX, endY, startX, startY) <= tolerance);
        if (onEdge || this.isOnDrawingLabel(renderDrawing, pointerState)) {
          return { drawing, mode: 'move' };
        }
        holdInside(isInBox(pointer, start, end), isFillShown(drawing, drawing.kind === 'measure' ? 'range' : 'body'));
        continue;
      }

      if (drawing.kind === 'channel') {
        const { base, offset, center, widthHandle } = buildChannelLines(
          renderDrawing as typeof drawing,
          pointerState.scaleX,
          pointerState.pane.scaleY,
          pointerState.layout.chartWidth,
        );
        if (selected && distanceBetween(pointer.x, pointer.y, widthHandle.x, widthHandle.y) <= tolerance) {
          return { drawing, mode: 'width' };
        }
        const onLine = Object.entries({ base, offset, center }).some(([slotId, line]) =>
          isDrawingLineShown(drawing, slotId) &&
          distanceToSegment(pointer.x, pointer.y, line.start.x, line.start.y, line.end.x, line.end.y) <= tolerance);
        if (onLine) {
          return { drawing, mode: 'move' };
        }
        holdInside(pointInDrawingPolygon(pointer, [base.start, base.end, offset.end, offset.start]), isFillShown(drawing, 'channel'));
        continue;
      }

      if (drawing.kind === 'ray') {
        const ray = rayToPaneEdge({ x: startX, y: startY }, { x: endX, y: endY }, pointerState.scaleX, pointerState.layout.chartWidth);
        if (ray && distanceToSegment(pointer.x, pointer.y, startX, startY, ray.end.x, ray.end.y) <= tolerance) {
          return { drawing, mode: 'move' };
        }
        continue;
      }

      if (drawing.kind === 'fib') {
        if (guideLineShown() && distanceToSegment(pointerState.clampedX, pointerState.localY, startX, startY, endX, endY) <= tolerance) {
          return { drawing, mode: 'move' };
        }
        const levels = resolveFibonacciLevels(drawing, FIB_RETRACEMENT_LEVELS).filter((level) => isFibonacciLevelShown(drawing, level));
        const options = resolveFibonacciOptions(drawing);
        const geometry = buildF1BRetracementLevels(
          renderDrawing.startPrice,
          renderDrawing.endPrice,
          startX,
          endX,
          pointerState.layout.chartWidth,
          levels,
          drawing.extendLeft === true,
          getEffectiveDrawingExtendRight(drawing),
          options.reverse,
          options.logScaleLevels,
        );
        const matchedLevel = geometry.some((entry) => {
          if (pointerState.clampedX < entry.segment.start.x - tolerance || pointerState.clampedX > entry.segment.end.x + tolerance) {
            return false;
          }
          const levelY = pointerState.pane.scaleY.toPixel(entry.price);
          return Math.abs(pointerState.localY - levelY) <= tolerance;
        });
        if (matchedLevel) return { drawing, mode: 'move' };
        continue;
      }

      if (drawing.kind === 'fibExtension') {
        const priceDelta = renderDrawing.startPrice - renderDrawing.endPrice;
        if (guideLineShown() && distanceToSegment(pointerState.clampedX, pointerState.localY, startX, startY, endX, endY) <= tolerance) {
          return { drawing, mode: 'move' };
        }
        const boundaryX = pointerState.scaleX.toPixel(renderDrawing.endIndex >= renderDrawing.startIndex ? this.viewport.endIndex : this.viewport.startIndex);
        const baseLevelRange = { minX: Math.min(endX, boundaryX), maxX: Math.max(endX, boundaryX) };
        const levelRange = {
          minX: drawing.extendLeft === true ? 0 : baseLevelRange.minX,
          maxX: drawing.extendRight === true ? pointerState.layout.chartWidth : baseLevelRange.maxX,
        };
        if (pointerState.clampedX >= levelRange.minX - tolerance && pointerState.clampedX <= levelRange.maxX + tolerance) {
          const matchedLevel = FIB_EXTENSION_LEVELS.filter((level) => isDrawingLineShown(drawing, `level:${level}`)).some((level) => {
            const levelY = pointerState.pane.scaleY.toPixel(renderDrawing.endPrice + priceDelta * level);
            return Math.abs(pointerState.localY - levelY) <= tolerance;
          });
          if (matchedLevel) return { drawing, mode: 'move' };
        }
        continue;
      }

      if (drawing.kind === 'fibFan') {
        const fanSettings = getNormalizedFibonacciSettings(drawing);
        const settings =
          fanSettings && fanSettings.kind === 'fibFan'
            ? fanSettings
            : (createDefaultFibonacciSettings('fibFan') as FibonacciSpeedResistanceFanSettings);
        const geometry = buildF1EFibSpeedResistanceFanGeometry(
          renderDrawing.startIndex,
          renderDrawing.startPrice,
          renderDrawing.endIndex,
          renderDrawing.endPrice,
          settings,
          pointerState.scaleX,
          pointerState.pane.scaleY,
          pointerState.layout.chartWidth,
          pointerState.pane.plotHeight,
          this.viewport,
        );
        const shown = {
          ...geometry,
          priceRays: geometry.priceRays.filter((ray) => isDrawingLineShown(drawing, `price:${ray.level.id}`)),
          timeRays: geometry.timeRays.filter((ray) => isDrawingLineShown(drawing, `time:${ray.level.id}`)),
        };
        if (hitTestF1EFibSpeedResistanceFan({ x: pointerState.clampedX, y: pointerState.localY }, shown, tolerance, guideLineShown())) {
          return { drawing, mode: 'move' };
        }
        continue;
      }

      // Only the Gann Fan is left.
      if (drawing.kind !== 'gann') continue;
      const matchedFanLine = GANN_FAN_LINES.filter(({ label }) => isDrawingLineShown(drawing, `ray:${label}`)).some(({ factor }) => {
        const line = rayToPaneEdge({ x: startX, y: startY }, { x: endX, y: endY }, pointerState.scaleX, pointerState.layout.chartWidth, factor);
        return line !== null && distanceToSegment(pointer.x, pointer.y, startX, startY, line.end.x, line.end.y) <= tolerance;
      });
      if (matchedFanLine) {
        return { drawing, mode: 'move' };
      }
    }

    return lockedPatternHit ?? insideHit;
  }

  private isOnDrawingLabel(drawing: ChartDrawing, { scaleX, pane, layout, clampedX, localY }: PointerState): boolean {
    const box = getDrawingLabelBox(this.overlayCtx, drawing, scaleX, pane.scaleY, layout.chartWidth, this.bars);
    return box !== null && isInBox({ x: clampedX, y: localY }, { x: box.left - 5, y: box.top - 5 }, { x: box.left + box.width + 5, y: box.top + box.height + 5 });
  }

  /** The dragged drawing with the pointer at a new place. `moved` is how far the pointer is from the press. */
  private buildUpdatedDrawingFromPointer(
    { baseDrawing, mode, anchorOrdinal, anchorIndex, anchorPrice }: DrawingDragState,
    pointerState: PointerState,
    moved: { x: number; y: number },
  ): ChartDrawing | null {
    if (baseDrawing.kind !== 'vline' && this.getDrawingPaneId(baseDrawing) !== pointerState.pane.id) {
      return null;
    }

    const { scaleX, pane, barIndex } = pointerState;
    // On Renko the drawing is on other bars than it was saved with.
    const drawing = this.resolveDrawingAnchorsForCurrentChart(baseDrawing);
    if (drawing.kind === 'text' && isTextResizeHandle(mode)) {
      return this.withCurrentRenkoAnchors(this.resizeTextDrawing(drawing, mode, pointerState));
    }

    /** One point of the drawing follows the pointer. */
    const pointTo = (first: { index: number; price: number } | null) => this.pointAt(
      drawing.kind,
      pane.id,
      { index: scaleX.toIndex(pointerState.clampedX), price: pointerState.price },
      scaleX,
      pane.scaleY,
      first,
    );
    if (isMultiAnchorDrawing(drawing) && mode === 'anchor' && typeof anchorOrdinal === 'number') {
      const point = pointTo(null);
      const anchors = drawing.kind === 'longPosition' || drawing.kind === 'shortPosition'
        ? movePositionAnchor(drawing.kind, drawing.anchors, anchorOrdinal, point)
        : drawing.anchors.map((anchor, index) => (index === anchorOrdinal ? { ...anchor, ...point } : anchor));
      return this.withCurrentRenkoAnchors({ ...drawing, anchors });
    }
    if (isAnchoredDrawing(drawing) && (mode === 'start' || mode === 'end')) {
      const point = pointTo(mode === 'start'
        ? { index: drawing.endIndex, price: drawing.endPrice }
        : { index: drawing.startIndex, price: drawing.startPrice });
      const updated = mode === 'start'
        ? { ...drawing, startIndex: point.barIndex, startPrice: point.price, ...keepChannelWidth(drawing, point.price, pane.scaleY) }
        : { ...drawing, endIndex: point.barIndex, endPrice: point.price };
      return this.withCurrentRenkoAnchors(updated.kind === 'fibSpiral' ? this.withFibSpiralBasis(updated, scaleX, pane.scaleY) : updated);
    }

    if (drawing.kind === 'channel' && mode === 'width') {
      // A price that the magnet took lies on a bar. Else the line stays under the pointer.
      const barIndex = anchorIndexAt(scaleX.toIndex(pointerState.clampedX));
      const price = this.snapValue(barIndex, pointerState.price, pane.id, drawing.kind, pane.scaleY);
      const place = price === pointerState.price
        ? { x: pointerState.clampedX, y: pointerState.localY }
        : { x: scaleX.toPixel(barIndex), y: pane.scaleY.toPixel(price) };
      return this.withCurrentRenkoAnchors({ ...drawing, offset: channelOffsetThrough(drawing, place, scaleX, pane.scaleY) });
    }

    // The whole drawing goes as far as the pointer, with Shift only sideways or only up and down.
    const isLevel = this.keys.shift && Math.abs(moved.x) >= Math.abs(moved.y);
    const isUpright = this.keys.shift && !isLevel;
    const bars = isUpright ? 0 : Math.round(scaleX.toIndex(pointerState.clampedX) - anchorIndex);
    // Counted in pixels, so that its points stay where they are to each other on a log scale too.
    const isSameHeight = isLevel || moved.y === 0;
    const down = pointerState.localY - pane.scaleY.toPixel(anchorPrice);
    const shiftPrice = (price: number) => (isSameHeight ? price : roundToScreen(pane.scaleY.toPrice(pane.scaleY.toPixel(price) + down), pane.scaleY));
    if (isMultiAnchorDrawing(drawing)) {
      const shift = limitDrawingShift(drawing.anchors.map((anchor) => anchor.barIndex), bars);
      return this.withCurrentRenkoAnchors({
        ...drawing,
        anchors: drawing.anchors.map((anchor) => ({ ...anchor, barIndex: anchor.barIndex + shift, price: shiftPrice(anchor.price) })),
      });
    }
    if (isAnchoredDrawing(drawing)) {
      const shift = limitDrawingShift([drawing.startIndex, drawing.endIndex], bars);
      return this.withCurrentRenkoAnchors({
        ...drawing,
        startIndex: drawing.startIndex + shift,
        endIndex: drawing.endIndex + shift,
        startPrice: shiftPrice(drawing.startPrice),
        endPrice: shiftPrice(drawing.endPrice),
        ...keepChannelWidth(drawing, shiftPrice(drawing.startPrice), pane.scaleY),
      });
    }

    // A drawing with one point is a point too, so the magnet can take it.
    const index = 'barIndex' in drawing ? anchorIndexAt(drawing.barIndex + bars) : barIndex;
    if (drawing.kind === 'vline') return this.withCurrentRenkoAnchors({ ...drawing, barIndex: index });
    const shifted = shiftPrice(drawing.price);
    const price = isLevel ? shifted : this.snapValue(index, shifted, pane.id, drawing.kind, pane.scaleY);
    if (drawing.kind === 'hline') return { ...drawing, price };
    return this.withCurrentRenkoAnchors({ ...drawing, barIndex: index, price });
  }

  private withFibSpiralBasis(
    drawing: Extract<ChartDrawing, { kind: 'fibSpiral' }>,
    scaleX: ScaleX,
    scaleY: ScaleY,
  ): Extract<ChartDrawing, { kind: 'fibSpiral' }> {
    const basis = buildF1DFibSpiralPerpBasis(
      { x: drawing.startIndex, y: drawing.startPrice },
      { x: drawing.endIndex, y: drawing.endPrice },
      (point) => ({ x: scaleX.toPixel(point.x), y: scaleY.toPixel(point.y) }),
      (point) => ({ x: scaleX.toIndex(point.x), y: scaleY.toPrice(point.y) }),
    );
    if (!basis) return drawing;
    const settings = getNormalizedFibonacciSettings(drawing);
    const fibonacci = settings?.kind === 'fibSpiral'
      ? { ...settings, basisPerp: basis }
      : { ...createDefaultFibonacciSettings('fibSpiral'), basisPerp: basis };
    return {
      ...drawing,
      toolSettings: { ...drawing.toolSettings, fibonacci },
    };
  }

  private resizeTextDrawing(
    drawing: Extract<ChartDrawing, { kind: 'text' }>,
    handle: TextResizeHandle,
    pointerState: PointerState,
  ): Extract<ChartDrawing, { kind: 'text' }> {
    const renderedDrawing = this.resolveDrawingForCurrentChart(drawing);
    const renderedText = renderedDrawing.kind === 'text' ? renderedDrawing : drawing;
    const box = getTextBoxBounds(renderedText, pointerState.scaleX, pointerState.pane.scaleY);
    const minimumWidth = 60;
    const minimumHeight = Math.max(20, Math.min(drawing.fontSize ?? 13, 28) + 8);
    let left = box.left;
    let right = box.left + box.width;
    let top = box.top;
    let bottom = box.top + box.height;

    if (handle.includes('w')) left = Math.min(pointerState.clampedX, right - minimumWidth);
    if (handle.includes('e')) right = Math.max(pointerState.clampedX, left + minimumWidth);
    if (handle.includes('n')) top = Math.min(pointerState.localY, bottom - minimumHeight);
    if (handle.includes('s')) bottom = Math.max(pointerState.localY, top + minimumHeight);

    return {
      ...drawing,
      barIndex: handle.includes('w') ? Math.max(0, Math.round(pointerState.scaleX.toIndex(left - 2))) : drawing.barIndex,
      price: handle.includes('s') ? roundToScreen(pointerState.pane.scaleY.toPrice(bottom + 4), pointerState.pane.scaleY) : drawing.price,
      width: Math.round(right - left),
      height: Math.round(bottom - top),
    };
  }

  /** Whether the pointer selects and moves, with no tool that draws. */
  private isPointing(): boolean {
    return this.drawingTool === 'cursor' || this.drawingTool === 'crosshair';
  }

  private readKeys(event: Pick<MouseEvent, 'shiftKey' | 'ctrlKey' | 'metaKey'>): void {
    this.keys = { shift: event.shiftKey === true, magnet: event.ctrlKey === true || event.metaKey === true };
  }

  /** The point that a place on the chart gives: in line with the first point while Shift is held, else by the magnet. */
  private pointAt(
    kind: DrawingTool | ChartDrawing['kind'],
    paneId: ChartPaneId,
    place: { index: number; price: number },
    scaleX: ScaleX,
    scaleY: ScaleY,
    first: { index: number; price: number } | null,
  ): DrawingAnchor {
    const aligned = this.keys.shift && first
      ? alignSecondPoint(
        kind,
        { barIndex: first.index, price: first.price },
        { x: scaleX.toPixel(place.index), y: scaleY.toPixel(place.price) },
        scaleX,
        scaleY,
        (index) => normalizeAnchoredEndIndex(first.index, anchorIndexAt(index)),
      )
      : null;
    if (aligned) return { ...aligned, price: first && aligned.price === first.price ? first.price : roundToScreen(aligned.price, scaleY) };
    const barIndex = anchorIndexAt(place.index);
    const price = this.snapValue(barIndex, place.price, paneId, kind, scaleY);
    // A price of the bar, which the magnet took, stays as it is.
    return { barIndex, price: price === place.price ? roundToScreen(price, scaleY) : price };
  }

  /** Puts a point of the chosen tool at a place of the canvas. The last point completes the drawing. */
  private placePoint(offsetX: number, offsetY: number): void {
    const built = this.buildDrawingFromPointer(offsetX, offsetY);
    const drawing = built && this.newDrawingStyler(built);
    if (!this.isDrawingInProgress()) {
      this.lastPlaced = null;
      this.drawPress = null;
    }
    if (drawing) this.emit({ type: 'drawingComplete', drawing });
  }

  private buildDrawingFromPointer(offsetX: number, offsetY: number): ChartDrawing | null {
    const pointerState = this.getPointerState(offsetX, offsetY);
    if (!pointerState || pointerState.isInAxis || pointerState.pane.collapsed || !pointerState.isInPlot) {
      return null;
    }

    if (!this.isDrawingToolAllowedInPane(this.drawingTool, pointerState.pane.id)) {
      return null;
    }

    const { scaleX, pane } = pointerState;
    const pending = this.pendingAnchorStart ?? this.pendingChannelBase ?? this.pendingMultiAnchors;
    if (pending && pending.paneId !== pane.id) {
      return null;
    }
    const place = { index: scaleX.toIndex(pointerState.clampedX), price: pointerState.price };
    // The second press of a double click is no second point.
    if (this.lastPlaced && Math.hypot(
      scaleX.toPixel(this.lastPlaced.index) - pointerState.clampedX,
      pane.scaleY.toPixel(this.lastPlaced.price) - pointerState.localY,
    ) < DRAG_START_PX) {
      return null;
    }
    const { barIndex, price } = this.pointAt(this.drawingTool, pane.id, place, scaleX, pane.scaleY, this.pendingAnchorStart);
    this.lastPlaced = place;

    if (this.drawingTool === 'hline') {
      return {
        id: crypto.randomUUID(),
        kind: 'hline',
        paneId: pointerState.pane.id,
        price,
        ...newDrawingStyle('hline'),
      } as ChartDrawing;
    }

    if (this.drawingTool === 'vline') {
      return this.withCurrentRenkoAnchors({
        id: crypto.randomUUID(),
        kind: 'vline',
        barIndex,
        ...newDrawingStyle('vline'),
      } as ChartDrawing);
    }

    if (this.drawingTool === 'horizontalRay' || this.drawingTool === 'crossLine' || this.drawingTool === 'arrowMarker' || this.drawingTool === 'arrowUp' || this.drawingTool === 'arrowDown') {
      return this.withCurrentRenkoAnchors({
        id: crypto.randomUUID(),
        kind: this.drawingTool,
        paneId: pointerState.pane.id,
        barIndex,
        price,
        ...newDrawingStyle(this.drawingTool),
      } as ChartDrawing);
    }

    if (this.drawingTool === 'text') {
      return this.withCurrentRenkoAnchors(this.createTextDrawing(barIndex, price, pointerState.pane.id));
    }

    if (isMultiAnchorDrawingTool(this.drawingTool)) {
      const paneId = pointerState.pane.id;
      const nextAnchor: DrawingAnchor = { barIndex, price };
      if (!this.pendingMultiAnchors) {
        this.pendingMultiAnchors = { paneId, anchors: [nextAnchor] };
        this.markDirty();
        return null;
      }
      const anchors = [...this.pendingMultiAnchors.anchors, nextAnchor];
      const required = getRequiredMultiAnchorCount(this.drawingTool);
      if (anchors.length < required) {
        this.pendingMultiAnchors = { paneId, anchors };
        this.markDirty();
        return null;
      }
      const drawing = this.withCurrentRenkoAnchors(
        this.createMultiAnchorDrawing(this.drawingTool, anchors, paneId),
      );
      this.pendingMultiAnchors = null;
      this.markDirty();
      return drawing;
    }

    if (this.drawingTool === 'channel') {
      if (!this.pendingAnchorStart && !this.pendingChannelBase) {
        this.pendingAnchorStart = { paneId: pointerState.pane.id, index: barIndex, price };
        this.markDirty();
        return null;
      }

      if (this.pendingAnchorStart && !this.pendingChannelBase) {
        this.pendingChannelBase = {
          paneId: this.pendingAnchorStart.paneId,
          startIndex: this.pendingAnchorStart.index,
          startPrice: this.pendingAnchorStart.price,
          endIndex: normalizeAnchoredEndIndex(this.pendingAnchorStart.index, barIndex),
          endPrice: price,
        };
        this.pendingAnchorStart = null;
        this.markDirty();
        return null;
      }

      if (this.pendingChannelBase) {
        const drawing = this.withCurrentRenkoAnchors(this.createChannelDrawing(
          this.pendingChannelBase.startIndex,
          this.pendingChannelBase.startPrice,
          this.pendingChannelBase.endIndex,
          this.pendingChannelBase.endPrice,
          channelOffsetThrough(
            this.pendingChannelBase,
            { x: pointerState.scaleX.toPixel(barIndex), y: pointerState.pane.scaleY.toPixel(price) },
            pointerState.scaleX,
            pointerState.pane.scaleY,
          ),
          this.pendingChannelBase.paneId,
        ));
        this.pendingChannelBase = null;
        this.markDirty();
        return drawing;
      }
    }

    if (isTwoPointDrawingTool(this.drawingTool)) {
      if (!this.pendingAnchorStart) {
        this.pendingAnchorStart = { paneId: pointerState.pane.id, index: barIndex, price };
        this.markDirty();
        return null;
      }

      let drawing = this.withCurrentRenkoAnchors(this.createAnchoredDrawing(
        this.drawingTool as Extract<DrawingTool, 'trendline' | 'extendedLine' | 'infoLine' | 'trendAngle' | 'priceRange' | 'dateRange' | 'regressionTrend' | 'fibTimeZone' | 'fibCircles' | 'fibSpiral' | 'fibArcs' | 'gannBox' | 'circle' | 'ellipse' | 'forecast' | 'ray' | 'arrow' | 'rect' | 'fib' | 'fibExtension' | 'fibFan' | 'gann' | 'measure'>,
        this.pendingAnchorStart.index,
        this.pendingAnchorStart.price,
        barIndex,
        price,
        this.pendingAnchorStart.paneId,
      ));
      if (drawing.kind === 'fibSpiral') {
        drawing = this.withFibSpiralBasis(drawing, pointerState.scaleX, pointerState.pane.scaleY);
      }
      this.pendingAnchorStart = null;
      this.markDirty();
      return drawing;
    }

    return null;
  }

  private buildHorizontalLinePreview(under: DrawingAnchor): ChartDrawing | null {
    if (!this.isDrawingToolAllowedInPane('hline', this.crosshair.paneId)) {
      return null;
    }

    return {
      id: 'preview-hline',
      kind: 'hline',
      paneId: this.crosshair.paneId,
      price: under.price,
      ...newDrawingStyle('hline'),
      color: DEFAULT_DRAWING_PREVIEW_COLOR,
    } as ChartDrawing;
  }

  private buildVerticalLinePreview(under: DrawingAnchor): ChartDrawing {
    return {
      id: 'preview-vline',
      kind: 'vline',
      barIndex: under.barIndex,
      ...newDrawingStyle('vline'),
      color: DEFAULT_DRAWING_PREVIEW_COLOR,
    } as ChartDrawing;
  }

  private buildPointDrawingPreview(
    tool: Extract<DrawingTool, 'horizontalRay' | 'crossLine' | 'arrowMarker' | 'arrowUp' | 'arrowDown'>,
    under: DrawingAnchor,
  ): ChartDrawing | null {
    if (!this.isDrawingToolAllowedInPane(tool, this.crosshair.paneId)) {
      return null;
    }

    return {
      id: `preview-${tool}`,
      kind: tool,
      paneId: this.crosshair.paneId,
      ...under,
      ...newDrawingStyle(tool),
      color: DEFAULT_DRAWING_PREVIEW_COLOR,
    } as ChartDrawing;
  }

  private buildAnchoredDrawingPreview(
    tool: Extract<DrawingTool, 'trendline' | 'extendedLine' | 'infoLine' | 'trendAngle' | 'priceRange' | 'dateRange' | 'regressionTrend' | 'fibTimeZone' | 'fibCircles' | 'fibSpiral' | 'fibArcs' | 'gannBox' | 'circle' | 'ellipse' | 'forecast' | 'ray' | 'arrow' | 'rect' | 'fib' | 'fibExtension' | 'fibFan' | 'gann' | 'measure'>,
    under: DrawingAnchor,
  ): ChartDrawing | null {
    if (!this.pendingAnchorStart || this.pendingAnchorStart.paneId !== this.crosshair.paneId) {
      return null;
    }

    return this.createAnchoredDrawing(
      tool,
      this.pendingAnchorStart.index,
      this.pendingAnchorStart.price,
      under.barIndex,
      under.price,
      this.pendingAnchorStart.paneId,
      true,
    );
  }

  private buildMultiAnchorDrawingPreview(tool: MultiAnchorDrawingTool, under: DrawingAnchor): ChartDrawing | null {
    if (!this.pendingMultiAnchors || this.pendingMultiAnchors.paneId !== this.crosshair.paneId) {
      return null;
    }

    const paneId = this.pendingMultiAnchors.paneId;
    const required = getRequiredMultiAnchorCount(tool);
    const anchors = [...this.pendingMultiAnchors.anchors, under];
    while (anchors.length < required) {
      anchors.push({ ...under });
    }
    return this.createMultiAnchorDrawing(tool, anchors.slice(0, required), paneId, true);
  }

  private createMultiAnchorDrawing(
    kind: MultiAnchorDrawingTool,
    anchors: readonly DrawingAnchor[],
    paneId: ChartPaneId,
    preview = false,
  ): ChartDrawing {
    const required = getRequiredMultiAnchorCount(kind);
    let normalized = anchors.slice(0, required).map((anchor) => ({ ...anchor }));
    if (kind === 'longPosition' || kind === 'shortPosition') {
      normalized = placePositionAnchors(kind, normalized);
    }
    if (normalized.length !== required) {
      throw new Error(`Drawing ${kind} requires ${required} anchors.`);
    }
    return {
      id: preview ? `preview-${kind}` : crypto.randomUUID(),
      kind,
      paneId,
      anchors: normalized,
      ...newDrawingStyle(kind),
      ...(preview ? { color: DEFAULT_DRAWING_PREVIEW_COLOR } : {}),
      showLabel: true,
    } as ChartDrawing;
  }

  private snapValue(
    barIndex: number,
    rawPrice: number,
    paneId: ChartPaneId,
    drawingKind: DrawingTool | ChartDrawing['kind'],
    scaleY: ScaleY,
  ): number {
    const magnet = this.magnetEnabled !== this.keys.magnet ? this.magnetStrength : null;
    // After the last bar there is no price to snap to.
    return resolveMagnetPrice(magnet, drawingKind, paneId, this.bars[barIndex], rawPrice, (price) => scaleY.toPixel(price));
  }

  private createAnchoredDrawing(
    kind: Extract<DrawingTool, 'trendline' | 'extendedLine' | 'infoLine' | 'trendAngle' | 'priceRange' | 'dateRange' | 'regressionTrend' | 'fibTimeZone' | 'fibCircles' | 'fibSpiral' | 'fibArcs' | 'gannBox' | 'circle' | 'ellipse' | 'forecast' | 'ray' | 'arrow' | 'rect' | 'fib' | 'fibExtension' | 'fibFan' | 'gann' | 'measure'>,
    startIndex: number,
    startPrice: number,
    endIndex: number,
    endPrice: number,
    paneId: ChartPaneId,
    preview = false,
  ): ChartDrawing {
    return {
      id: preview ? `preview-${kind}` : crypto.randomUUID(),
      kind,
      paneId,
      startIndex,
      startPrice,
      endIndex: normalizeAnchoredEndIndex(startIndex, endIndex),
      endPrice,
      ...newDrawingStyle(kind),
      ...(preview ? { color: DEFAULT_DRAWING_PREVIEW_COLOR } : {}),
    } as ChartDrawing;
  }

  private createTextDrawing(barIndex: number, price: number, paneId: ChartPaneId): ChartDrawing {
    return { id: crypto.randomUUID(), kind: 'text', paneId, barIndex, price, text: 'Text', ...newDrawingStyle('text') } as ChartDrawing;
  }

  private createChannelDrawing(
    startIndex: number,
    startPrice: number,
    endIndex: number,
    endPrice: number,
    offset: number,
    paneId: ChartPaneId,
    preview = false,
  ): ChartDrawing {
    return {
      id: preview ? 'preview-channel' : crypto.randomUUID(),
      kind: 'channel',
      paneId,
      startIndex,
      startPrice,
      endIndex: normalizeAnchoredEndIndex(startIndex, endIndex),
      endPrice,
      offset,
      ...newDrawingStyle('channel'),
      ...(preview ? { color: DEFAULT_DRAWING_PREVIEW_COLOR } : {}),
    } as ChartDrawing;
  }

  private buildEventMarkers(scaleX: ScaleX, plotHeight: number) {
    const markerMap = new Map<number, ChartMarkerEvent[]>();
    this.chartEvents.forEach((event) => {
      const barIndex = this.findEventBarIndex(event.effectiveDate);
      if (barIndex < this.viewport.startIndex || barIndex > this.viewport.endIndex) {
        return;
      }
      const bucket = markerMap.get(barIndex) ?? [];
      bucket.push(event);
      markerMap.set(barIndex, bucket);
    });

    return [...markerMap.entries()].flatMap(([barIndex, events]) =>
      events.map((event, lane) => ({
        event,
        barIndex,
        x: scaleX.toPixel(barIndex),
        y: Math.max(6, plotHeight - 20 - lane * 18),
        lane,
      })),
    );
  }

  private findEventBarIndex(effectiveDate: string): number {
    if (!this.bars.length) {
      return -1;
    }

    const exactIndex = this.bars.findIndex((bar) => bar.date === effectiveDate);
    if (exactIndex >= 0) {
      return exactIndex;
    }

    const nextIndex = this.bars.findIndex((bar) => bar.date > effectiveDate);
    if (nextIndex >= 0) {
      return nextIndex;
    }

    return this.bars.length - 1;
  }
}

export function computeChartLayout(
  width: number,
  height: number,
  axisWidth: number,
  leftAxisWidth: number,
  xAxisHeight: number,
  volumePct: number,
  paneIds: string[],
  paneHeightOverrides: IndicatorPaneHeights = {},
  collapsedIndicatorPanes: CollapsedIndicatorPanes = {},
): ChartLayout {
  const chartWidth = Math.max(width - axisWidth - leftAxisWidth, 0);
  const contentHeight = Math.max(height - xAxisHeight, 0);
  const volumeHeight = volumePct > 0 ? Math.max(42, Math.min(64, Math.floor(contentHeight * volumePct))) : 0;
  const paneHeights = fitPaneHeights(
    wantedPaneHeights(paneIds, paneHeightOverrides, collapsedIndicatorPanes, contentHeight),
    minimumPaneHeights(paneIds, collapsedIndicatorPanes),
    contentHeight,
  );
  const occupiedAuxHeight = paneHeights.reduce((sum, paneHeight) => sum + paneHeight, 0);
  const priceHeight = Math.max(contentHeight - occupiedAuxHeight, 0);
  const paneTops: number[] = [];
  let paneTop = priceHeight;
  paneHeights.forEach((nextPaneHeight) => {
    paneTops.push(paneTop);
    paneTop += nextPaneHeight;
  });
  const priceAxisGap = 0;

  return {
    axisWidth,
    leftAxisWidth,
    chartWidth,
    contentHeight,
    priceHeight,
    volumeHeight,
    paneHeight: paneHeights[0] ?? 0,
    paneHeights,
    paneTops,
    priceAxisGap,
  };
}

function computePriceLegendTopPadding(plotHeight: number): number {
  const desiredClearance = Math.min(PRICE_LEGEND_IN_PLOT_CLEARANCE, Math.max(plotHeight * 0.16, 0));
  const bottomPad = 0.05;
  const topPad = (desiredClearance * (1 + bottomPad)) / Math.max(plotHeight - desiredClearance, 1);
  return Math.max(0.05, Math.min(0.18, topPad));
}

function distanceBetween(x1: number, y1: number, x2: number, y2: number): number {
  return Math.hypot(x2 - x1, y2 - y1);
}

function distanceToSegment(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  if (dx === 0 && dy === 0) {
    return distanceBetween(px, py, x1, y1);
  }

  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / (dx * dx + dy * dy)));
  const closestX = x1 + t * dx;
  const closestY = y1 + t * dy;
  return distanceBetween(px, py, closestX, closestY);
}

function isTwoPointDrawingTool(
  tool: DrawingTool,
): tool is Extract<DrawingTool, 'trendline' | 'extendedLine' | 'infoLine' | 'trendAngle' | 'priceRange' | 'dateRange' | 'regressionTrend' | 'fibTimeZone' | 'fibCircles' | 'fibSpiral' | 'fibArcs' | 'gannBox' | 'circle' | 'ellipse' | 'forecast' | 'ray' | 'arrow' | 'rect' | 'fib' | 'fibExtension' | 'fibFan' | 'gann' | 'measure'> {
  return (
    tool === 'trendline' ||
    tool === 'extendedLine' ||
    tool === 'infoLine' ||
    tool === 'trendAngle' ||
    tool === 'priceRange' ||
    tool === 'dateRange' ||
    tool === 'regressionTrend' ||
    tool === 'fibTimeZone' ||
    tool === 'fibCircles' ||
    tool === 'fibSpiral' ||
    tool === 'fibArcs' ||
    tool === 'gannBox' ||
    tool === 'circle' ||
    tool === 'ellipse' ||
    tool === 'forecast' ||
    tool === 'ray' ||
    tool === 'arrow' ||
    tool === 'rect' ||
    tool === 'fib' ||
    tool === 'fibExtension' ||
    tool === 'fibFan' ||
    tool === 'gann' ||
    tool === 'measure'
  );
}

function isChannelDrawingTool(tool: DrawingTool): tool is 'channel' {
  return tool === 'channel';
}

function resolvePointerCursor(tool: DrawingTool): string {
  if (tool === 'cursor') {
    return 'default';
  }
  if (tool === 'crosshair') {
    return 'crosshair';
  }
  return 'copy';
}

function getTextResizeHandle(x: number, y: number, box: import('./Renderer').TextBoxBounds, tolerance: number): TextResizeHandle | null {
  const handles: Array<[TextResizeHandle, number, number]> = [
    ['text-nw', box.left, box.top],
    ['text-n', box.left + box.width / 2, box.top],
    ['text-ne', box.left + box.width, box.top],
    ['text-e', box.left + box.width, box.top + box.height / 2],
    ['text-se', box.left + box.width, box.top + box.height],
    ['text-s', box.left + box.width / 2, box.top + box.height],
    ['text-sw', box.left, box.top + box.height],
    ['text-w', box.left, box.top + box.height / 2],
  ];
  return handles.find(([, handleX, handleY]) => distanceBetween(x, y, handleX, handleY) <= tolerance)?.[0] ?? null;
}

function isTextResizeHandle(mode: DrawingHitTarget['mode']): mode is TextResizeHandle {
  return mode.startsWith('text-');
}

/** The cursor says what a press does: select, move, or take hold of a point. */
function resolveDrawingHitCursor({ drawing, mode, inside }: DrawingHitTarget): string {
  if (inside || drawing.locked) return 'pointer';
  if (mode === 'text-n' || mode === 'text-s' || drawing.kind === 'hline') return 'ns-resize';
  if (mode === 'text-e' || mode === 'text-w' || drawing.kind === 'vline') return 'ew-resize';
  if (mode === 'text-nw' || mode === 'text-se') return 'nwse-resize';
  if (mode === 'text-ne' || mode === 'text-sw') return 'nesw-resize';
  if (mode === 'move') return 'move';
  return drawing.kind === 'dateRange' ? 'ew-resize' : 'grab';
}

export function resolveChartTheme(baseTheme: ChartTheme, settings: ChartVisualSettings): ChartTheme {
  return {
    ...baseTheme,
    // The legacy default is a chart-local fallback, not a deliberate override.
    // Let the application theme provide the canvas background until the user
    // selects a different color in Chart Settings.
    background:
      settings.backgroundColor === DEFAULT_CHART_VISUAL_SETTINGS.backgroundColor
        ? baseTheme.background
        : settings.backgroundColor,
    gridLine: settings.gridVisible
      ? (settings.gridColor === DEFAULT_CHART_VISUAL_SETTINGS.gridColor
          ? baseTheme.gridLine
          : settings.gridColor)
      : 'rgba(0, 0, 0, 0)',
    gridLineMajor: settings.gridVisible
      ? (settings.gridMajorColor === DEFAULT_CHART_VISUAL_SETTINGS.gridMajorColor
          ? baseTheme.gridLineMajor
          : settings.gridMajorColor)
      : 'rgba(0, 0, 0, 0)',
    sessionHighlight: settings.gridVisible ? baseTheme.sessionHighlight : undefined,
    crosshair:
      settings.crosshairColor === DEFAULT_CHART_VISUAL_SETTINGS.crosshairColor
        ? baseTheme.crosshair
        : settings.crosshairColor,
    renkoUp: settings.renkoUpColor,
    renkoDown: settings.renkoDownColor,
    renkoWickUp: settings.renkoWickUpColor,
    renkoWickDown: settings.renkoWickDownColor,
    renkoProjectionUp: settings.renkoProjectionUpColor,
    renkoProjectionDown: settings.renkoProjectionDownColor,
    renkoProjectionUpBorder: settings.renkoProjectionUpBorderColor,
    renkoProjectionDownBorder: settings.renkoProjectionDownBorderColor,
  };
}

function isPointAnchoredDrawing(
  drawing: ChartDrawing,
): drawing is Extract<ChartDrawing, { kind: 'vline' | 'text' | 'horizontalRay' | 'crossLine' | 'arrowMarker' | 'arrowUp' | 'arrowDown' }> {
  return (
    drawing.kind === 'vline' ||
    drawing.kind === 'text' ||
    drawing.kind === 'horizontalRay' ||
    drawing.kind === 'crossLine' ||
    drawing.kind === 'arrowMarker' ||
    drawing.kind === 'arrowUp' ||
    drawing.kind === 'arrowDown'
  );
}

/** Every kind that holds a list of points. It asks for the list, not for a kind, so no kind can be left out. */
function isMultiAnchorDrawing(
  drawing: ChartDrawing,
): drawing is Extract<ChartDrawing, { anchors: DrawingAnchor[] }> {
  return Array.isArray((drawing as { anchors?: unknown }).anchors);
}

/** What the pointer is on: the number of a point, a drawn line, the filled area, or nothing. */
function findPatternPart(
  drawing: PatternDrawing,
  points: readonly { x: number; y: number }[],
  pointer: { x: number; y: number },
  tolerance: number,
): number | 'line' | 'fill' | null {
  const point = points.findIndex(({ x, y }) => distanceBetween(pointer.x, pointer.y, x, y) <= tolerance);
  if (point >= 0) return point;
  const areas = getPatternHitAreas(drawing, points);
  if (areas.lines.some(({ start, end }) => distanceToSegment(pointer.x, pointer.y, start.x, start.y, end.x, end.y) <= tolerance)) {
    return 'line';
  }
  return areas.fills.some((polygon) => pointInDrawingPolygon(pointer, polygon)) ? 'fill' : null;
}

/** Whether a place is in the box between two corners. */
/** Tools whose points take a click only while they can be seen. Another place of these moves the drawing. */
function hasPointsApart({ kind }: ChartDrawing): boolean {
  return isFibonacciToolKind(kind) || kind === 'gann' || kind === 'circle' || kind === 'ellipse';
}

function isInBox(place: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }): boolean {
  return place.x >= Math.min(a.x, b.x) && place.x <= Math.max(a.x, b.x) && place.y >= Math.min(a.y, b.y) && place.y <= Math.max(a.y, b.y);
}

function isFillShown(drawing: ChartDrawing, slotId: string): boolean {
  const fill = resolveDrawingFillPresentationForSlot(drawing, slotId);
  return fill.visible && fill.opacity > 0;
}

function isAnchoredDrawing(drawing: ChartDrawing): drawing is Extract<ChartDrawing, { startIndex: number }> {
  return (
    drawing.kind === 'trendline' ||
    drawing.kind === 'extendedLine' ||
    drawing.kind === 'infoLine' ||
    drawing.kind === 'trendAngle' ||
    drawing.kind === 'priceRange' ||
    drawing.kind === 'dateRange' ||
    drawing.kind === 'regressionTrend' ||
    drawing.kind === 'fibTimeZone' ||
    drawing.kind === 'fibCircles' ||
    drawing.kind === 'fibSpiral' ||
    drawing.kind === 'fibArcs' ||
    drawing.kind === 'gannBox' ||
    drawing.kind === 'circle' ||
    drawing.kind === 'ellipse' ||
    drawing.kind === 'forecast' ||
    drawing.kind === 'ray' ||
    drawing.kind === 'arrow' ||
    drawing.kind === 'rect' ||
    drawing.kind === 'channel' ||
    drawing.kind === 'fib' ||
    drawing.kind === 'fibExtension' ||
    drawing.kind === 'fibFan' ||
    drawing.kind === 'gann' ||
    drawing.kind === 'measure'
  );
}

/** A channel whose first point gets another price stays as wide as it was on the screen. */
function keepChannelWidth(drawing: ChartDrawing, startPrice: number, scaleY: ScaleY): { offset?: number } {
  return drawing.kind === 'channel' ? { offset: channelOffsetAtPrice(drawing, startPrice, scaleY) } : {};
}

/** Two points on one bar would give a line without a length: the second goes to the next bar. */
function normalizeAnchoredEndIndex(startIndex: number, endIndex: number): number {
  return startIndex === endIndex ? endIndex + 1 : endIndex;
}

/** The bar number a point gets at a place of the time axis. It can lie past the last bar. */
function anchorIndexAt(logicalIndex: number): number {
  return Math.max(0, Math.round(logicalIndex));
}

/** How many bars came in front of the bars that were shown, or null when these are other bars. */
function countBarsAddedInFront(before: readonly OHLCBar[], after: readonly OHLCBar[]): number | null {
  if (!before.length || !after.length) return null;
  // The newest bars can still change, and several bars of ticks can have one time.
  const time = before[before.length >> 1].timestamp;
  const added = after.findIndex((bar) => bar.timestamp === time) - before.findIndex((bar) => bar.timestamp === time);
  const [old, now] = added >= 0 ? [before[0], after[added]] : [before[-added], after[0]];
  const isKnown = after.some((bar) => bar.timestamp === time) && old !== undefined && old.timestamp === now?.timestamp;
  return isKnown ? added : null;
}

/** The drawing on bars whose numbers all changed by the same count. */
function shiftDrawing(drawing: ChartDrawing, by: number): ChartDrawing {
  if (isMultiAnchorDrawing(drawing)) {
    return { ...drawing, anchors: drawing.anchors.map((anchor) => ({ ...anchor, barIndex: anchor.barIndex + by })) } as ChartDrawing;
  }
  if (isAnchoredDrawing(drawing)) return { ...drawing, startIndex: drawing.startIndex + by, endIndex: drawing.endIndex + by };
  return isPointAnchoredDrawing(drawing) ? { ...drawing, barIndex: drawing.barIndex + by } : drawing;
}

function approximateTextWidth(text: string, fontSize: number): number {
  return Math.max(24, Math.round(text.length * fontSize * 0.58));
}

function mustGetContext(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const context = canvas.getContext('2d');
  if (!context) {
    throw new Error('Unable to acquire 2D canvas context.');
  }
  return context;
}
