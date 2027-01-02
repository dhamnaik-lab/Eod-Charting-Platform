import { getCompactIndicatorDisplayLabel } from './catalog';
import { NumberRow, type SeriesValues } from './seriesValues';
import type { ChartCompareOverlay, ChartIndicator, ChartTimeframe, DrawingLineStyle, IndicatorSource, OHLCBar, OverlayIndicator, PlotStyle } from '@/engine/types';

export interface RenderableLineSeries {
  key: string;
  label: string;
  values: SeriesValues;
  color: string;
  /** Optional per-bar colors for one logical line that changes color by state. */
  colorValues?: Array<string | null>;
  lineWidth?: number;
  lineStyle?: DrawingLineStyle;
  plotStyle?: PlotStyle;
  opacity?: number;
  offset?: number;
  /** False for a line that has no value to read, such as dots on the zero line. */
  readout?: false;
  /** Joins the values across bars that have none, as a line from swing to swing does. */
  connectGaps?: boolean;
}

export interface RenderableHistogramSeries {
  key: string;
  label: string;
  values: SeriesValues;
  positiveColor: string;
  negativeColor: string;
  /** A line with the same values that takes precedence for pane readouts. */
  readoutDuplicateOf?: string;
  /** Per-bar fill colors. When present, overrides positiveColor/negativeColor per bar. */
  colorValues?: Array<string | null>;
  opacity?: number;
}

export interface RenderableMarker {
  key: string;
  index: number;
  label: string;
  position: 'above' | 'below';
  color: string;
  title?: string;
}

export type RenderableZoneState = 'active' | 'mitigated' | 'inverted';

export interface RenderableZone {
  id: string;
  startIndex: number;
  endIndex: number;
  top: number;
  bottom: number;
  fillColor: string;
  borderColor?: string;
  midlinePrice?: number;
  midlineColor?: string;
  label?: string;
  state: RenderableZoneState;
}

/** What `indicatorPresentation.ts` adds to a calculated result. */
export interface RenderableReadoutSettings {
  /** Fixed decimals for the values that are shown. Omitted means automatic. */
  decimals?: number;
  /** False keeps the last value off the price scale. */
  scaleValue?: boolean;
}

export interface RenderableOverlay extends RenderableReadoutSettings {
  indicator: OverlayIndicator;
  title: string;
  lines: RenderableLineSeries[];
  markers?: RenderableMarker[];
  zones?: RenderableZone[];
  band?: {
    upper: SeriesValues;
    lower: SeriesValues;
    color: string;
    /** 0..1. Omitted means the renderer's own light fill. */
    opacity?: number;
    /** Where `lower` is above `upper`, as in a cloud. Omitted means one color for both. */
    downColor?: string;
    downOpacity?: number;
    visible?: boolean;
  };
  points?: {
    values: SeriesValues;
    color: string;
    radius: number;
  };
}

export interface RenderablePane extends RenderableReadoutSettings {
  indicator: OverlayIndicator;
  title: string;
  lines: RenderableLineSeries[];
  histogram?: RenderableHistogramSeries;
  referenceLines?: Array<number | RenderableReferenceLine>;
  /** A fill between two of the pane's levels. `color` holds its opacity. */
  levelFill?: { from: number; to: number; color: string };
  fixedRange?: {
    min: number;
    max: number;
  };
}

export interface RenderableReferenceLine {
  key: string;
  value: number;
  label?: string;
  color?: string;
  lineWidth?: number;
  lineStyle?: DrawingLineStyle;
}

export interface IndicatorCalculationDiagnostic {
  indicatorId: string;
  indicatorKind: string;
  severity: 'error' | 'unavailable';
  message: string;
}

export interface RenderableIndicatorBundle {
  overlays: RenderableOverlay[];
  panes: RenderablePane[];
  /** Present only when a visible indicator cannot produce an output. */
  diagnostics?: IndicatorCalculationDiagnostic[];
}

export interface IndicatorSources {
  highs: number[];
  lows: number[];
  closes: number[];
  volumes: number[];
  compareSeriesMap?: Map<string, OHLCBar[]>;
}

/**
 * Builds the optional compare-symbol bar map consumed by multi-symbol indicators
 * (such as `ICT_SMT_DIVERGENCE`) from active chart compare overlays.
 * Returns `undefined` when no overlay carries bars for the active timeframe.
 */
export function buildCompareSeriesMap(
  compareOverlays: readonly ChartCompareOverlay[] | undefined,
): Map<string, OHLCBar[]> | undefined {
  if (!compareOverlays?.length) return undefined;
  const map = new Map<string, OHLCBar[]>();
  for (const overlay of compareOverlays) {
    if (!overlay.displayBars.length) continue;
    const key = `${overlay.instrument.exchange.toUpperCase()}:${overlay.instrument.symbol.toUpperCase()}`;
    map.set(key, overlay.displayBars);
  }
  return map.size > 0 ? map : undefined;
}

/** One trading day of an intraday chart: the bars `start` to `end - 1` and their high, low and last close. */
export interface TradingDayRun {
  dayKey: number;
  start: number;
  /** One past the day's last bar. */
  end: number;
  high: number;
  low: number;
  close: number;
  /** False for the oldest day when older bars exist that the chart has not loaded. */
  complete: boolean;
}

/**
 * IEOD-01 I7: the trading days of intraday bars, by the day each bar is marked
 * with (`dayKey`, which follows "Daily bars use" of the Intraday settings).
 * Null for daily and longer bars and for bars without day marks: an indicator
 * then works bar by bar, as it always has on a daily chart.
 */
export function tradingDayRuns(bars: readonly OHLCBar[]): TradingDayRun[] | null {
  if (bars.length === 0) return null;
  const runs: TradingDayRun[] = [];
  let run: TradingDayRun | null = null;
  for (let index = 0; index < bars.length; index++) {
    const bar = bars[index];
    const dayKey = bar.dayKey;
    if (typeof dayKey !== 'number' || !Number.isFinite(dayKey)) return null;
    if (!run || run.dayKey !== dayKey) {
      run = { dayKey, start: index, end: index + 1, high: bar.high, low: bar.low, close: bar.close, complete: true };
      runs.push(run);
    } else {
      run.end = index + 1;
      if (bar.high > run.high) run.high = bar.high;
      if (bar.low < run.low) run.low = bar.low;
      run.close = bar.close;
    }
  }
  if (bars[0].olderBarsNotLoaded === true) runs[0].complete = false;
  return runs;
}

export type IndicatorBuilder<T extends ChartIndicator = ChartIndicator> = (
  bars: OHLCBar[],
  indicator: OverlayIndicator & T,
  sources: IndicatorSources,
  sourceSeriesMap?: Map<string, Array<number | null>>,
) => RenderableOverlay | RenderablePane | null;

export const DEFAULT_LINE_COLORS = [
  '#5dafff',
  '#ff9f43',
  '#26a69a',
  '#ef5350',
  '#ab47bc',
  '#f4d35e',
  '#7bdff2',
  '#ff7b72',
  '#b084f5',
  '#9bf6ff',
];

export function padSeries(values: Array<number | null>, totalBars: number): Array<number | null> {
  if (values.length >= totalBars) {
    return values;
  }
  const padding = new Array(totalBars - values.length).fill(null);
  return [...padding, ...values];
}

export function applyOffset<T extends SeriesValues>(values: T, offset: number): T;
export function applyOffset(values: SeriesValues, offset: number): SeriesValues {
  if (!offset || offset === 0 || !values.length) {
    return values;
  }
  if (values instanceof NumberRow) {
    const row = NumberRow.empty(values.length);
    const from = values.numbers.subarray(Math.max(0, -offset), Math.max(0, values.length - Math.max(0, offset)));
    if (from.length) row.numbers.set(from, Math.max(0, offset));
    return row;
  }
  const result: Array<number | null> = new Array(values.length).fill(null);
  for (let i = 0; i < values.length; i++) {
    const targetIdx = i + offset;
    if (targetIdx >= 0 && targetIdx < values.length) {
      result[targetIdx] = values[i];
    }
  }
  return result;
}

export function getSourceValues(
  bars: OHLCBar[],
  source: IndicatorSource = 'close',
  sourceIndicatorId?: string,
  sourceSeriesMap?: Map<string, Array<number | null>>,
): number[] {
  if (sourceIndicatorId) {
    const customSeries = sourceSeriesMap?.get(sourceIndicatorId);
    if (!customSeries || customSeries.length !== bars.length) {
      throw new Error(`Source indicator "${sourceIndicatorId}" is unavailable or misaligned`);
    }
    return customSeries.map((value, index) => {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new Error(`Source indicator "${sourceIndicatorId}" is missing a value at bar ${index}`);
      }
      return value;
    });
  }

  switch (source) {
    case 'open':
      return bars.map((b) => b.open);
    case 'high':
      return bars.map((b) => b.high);
    case 'low':
      return bars.map((b) => b.low);
    case 'hl2':
      return bars.map((b) => (b.high + b.low) / 2);
    case 'hlc3':
      return bars.map((b) => (b.high + b.low + b.close) / 3);
    case 'ohlc4':
      return bars.map((b) => (b.open + b.high + b.low + b.close) / 4);
    case 'close':
    default:
      return bars.map((b) => b.close);
  }
}

const sourceRows = new WeakMap<IndicatorSources, Map<IndicatorSource, Float64Array>>();

/**
 * The same values as `getSourceValues`, as plain numbers. The indicators of one calculation share
 * them through `sources`, so do not change them.
 */
export function getSourceRow(
  bars: OHLCBar[],
  sources: IndicatorSources,
  source: IndicatorSource = 'close',
  sourceIndicatorId?: string,
  sourceSeriesMap?: Map<string, Array<number | null>>,
): Float64Array {
  if (sourceIndicatorId) return Float64Array.from(getSourceValues(bars, source, sourceIndicatorId, sourceSeriesMap));
  let rows = sourceRows.get(sources);
  if (!rows) {
    rows = new Map();
    sourceRows.set(sources, rows);
  }
  let row = rows.get(source);
  if (!row || row.length !== bars.length) {
    row = readSource(bars, source);
    rows.set(source, row);
  }
  return row;
}

function readSource(bars: OHLCBar[], source: IndicatorSource): Float64Array {
  const row = new Float64Array(bars.length);
  switch (source) {
    case 'open':
      for (let i = 0; i < row.length; i += 1) row[i] = bars[i].open;
      break;
    case 'high':
      for (let i = 0; i < row.length; i += 1) row[i] = bars[i].high;
      break;
    case 'low':
      for (let i = 0; i < row.length; i += 1) row[i] = bars[i].low;
      break;
    case 'hl2':
      for (let i = 0; i < row.length; i += 1) row[i] = (bars[i].high + bars[i].low) / 2;
      break;
    case 'hlc3':
      for (let i = 0; i < row.length; i += 1) row[i] = (bars[i].high + bars[i].low + bars[i].close) / 3;
      break;
    case 'ohlc4':
      for (let i = 0; i < row.length; i += 1) row[i] = (bars[i].open + bars[i].high + bars[i].low + bars[i].close) / 4;
      break;
    default:
      for (let i = 0; i < row.length; i += 1) row[i] = bars[i].close;
  }
  return row;
}

export function slidingWindowMax(values: number[], period: number): number[] {
  const result = new Array(values.length).fill(0);
  const deque: number[] = [];
  for (let i = 0; i < values.length; i++) {
    if (deque.length > 0 && deque[0] <= i - period) {
      deque.shift();
    }
    while (deque.length > 0 && values[deque[deque.length - 1]] <= values[i]) {
      deque.pop();
    }
    deque.push(i);
    result[i] = values[deque[0]];
  }
  return result;
}

export function slidingWindowMin(values: number[], period: number): number[] {
  const result = new Array(values.length).fill(0);
  const deque: number[] = [];
  for (let i = 0; i < values.length; i++) {
    if (deque.length > 0 && deque[0] <= i - period) {
      deque.shift();
    }
    while (deque.length > 0 && values[deque[deque.length - 1]] >= values[i]) {
      deque.pop();
    }
    deque.push(i);
    result[i] = values[deque[0]];
  }
  return result;
}

export function buildLineSeries(
  key: string,
  label: string,
  rawValues: SeriesValues,
  totalBars: number,
  fallbackColor: string,
  defaultLineWidth = 1.5,
  lineStyle?: DrawingLineStyle,
  plotStyle?: PlotStyle,
  opacity?: number,
  offset?: number,
): RenderableLineSeries {
  const padded = rawValues instanceof NumberRow ? rawValues : padSeries(rawValues, totalBars);
  const shifted = offset ? applyOffset(padded, offset) : padded;
  return {
    key,
    label,
    values: shifted,
    color: fallbackColor,
    lineWidth: defaultLineWidth,
    lineStyle,
    plotStyle,
    opacity,
    offset,
  };
}

export function getPlotSettings(indicator: OverlayIndicator, plotId: string) {
  return indicator.presentation?.plots?.[plotId];
}

export function isPlotVisible(indicator: OverlayIndicator, plotId: string, defaultVisible = true): boolean {
  const settings = getPlotSettings(indicator, plotId);
  return settings?.visible ?? defaultVisible;
}

export function getPlotLabel(_indicator: OverlayIndicator, _plotId: string, fallback: string): string {
  return fallback;
}

export function getPlotColor(indicator: OverlayIndicator, plotId: string, fallbackColor: string): string {
  const settings = getPlotSettings(indicator, plotId);
  return settings?.color || fallbackColor;
}

export function getPlotSecondaryColor(indicator: OverlayIndicator, plotId: string, fallbackColor: string): string {
  const settings = getPlotSettings(indicator, plotId);
  return settings?.secondaryColor || fallbackColor;
}

export function getPlotLineWidth(indicator: OverlayIndicator, plotId: string, defaultWidth: number): number {
  const settings = getPlotSettings(indicator, plotId);
  return typeof settings?.lineWidth === 'number' ? settings.lineWidth : defaultWidth;
}

export function getPlotLineStyle(indicator: OverlayIndicator, plotId: string): DrawingLineStyle | undefined {
  return getPlotSettings(indicator, plotId)?.lineStyle;
}

export function getPlotStyle(indicator: OverlayIndicator, plotId: string): PlotStyle | undefined {
  return getPlotSettings(indicator, plotId)?.plotStyle;
}

export function getPlotOpacity(indicator: OverlayIndicator, plotId: string): number | undefined {
  return getPlotSettings(indicator, plotId)?.opacity;
}

export function getPlotOffset(indicator: OverlayIndicator, _plotId?: string): number | undefined {
  return indicator.offset;
}

export function getIndicatorReferenceLines(
  indicator: OverlayIndicator,
  defaults: Array<{ id: string; label: string; value: number }>,
): RenderableReferenceLine[] {
  if (!indicator.presentation?.levels?.length) {
    return defaults.map((level) => ({ key: level.id, ...level }));
  }

  const savedLevels = new Map(indicator.presentation.levels.map((level) => [level.id, level]));
  return defaults.reduce<RenderableReferenceLine[]>((lines, level) => {
    const saved = savedLevels.get(level.id);
    if (saved?.visible === false) {
      return lines;
    }

    lines.push({
      key: level.id,
      label: saved?.label ?? level.label,
      value: typeof saved?.value === 'number' ? saved.value : level.value,
      color: saved?.color,
      lineWidth: saved?.lineWidth,
      lineStyle: saved?.lineStyle,
    });
    return lines;
  }, []);
}

export function aggregateBarsToHTF(
  bars: OHLCBar[],
  timeframe: ChartTimeframe,
): { htfBars: OHLCBar[]; indexMap: number[] } {
  if (!bars.length || timeframe === 'D') {
    return { htfBars: bars, indexMap: bars.map((_, i) => i) };
  }

  const htfBars: OHLCBar[] = [];
  const indexMap: number[] = new Array(bars.length);

  let currentKey = '';
  let currentHTF: OHLCBar | null = null;

  for (let i = 0; i < bars.length; i++) {
    const bar = bars[i];
    const key = getHTFKey(bar.date, timeframe);

    if (key !== currentKey || !currentHTF) {
      currentKey = key;
      currentHTF = {
        date: bar.date,
        timestamp: bar.timestamp,
        open: bar.open,
        high: bar.high,
        low: bar.low,
        close: bar.close,
        volume: bar.volume,
      };
      htfBars.push(currentHTF);
    } else {
      currentHTF.high = Math.max(currentHTF.high, bar.high);
      currentHTF.low = Math.min(currentHTF.low, bar.low);
      currentHTF.close = bar.close;
      currentHTF.volume += bar.volume;
    }

    indexMap[i] = htfBars.length - 1;
  }

  return { htfBars, indexMap };
}

export function getHTFKey(dateStr: string, timeframe: ChartTimeframe): string {
  if (!dateStr) return '';
  const date = new Date(dateStr);
  const year = date.getFullYear();

  if (timeframe === 'W') {
    const jan1 = new Date(year, 0, 1);
    const dayOfYear = Math.floor((date.getTime() - jan1.getTime()) / 86400000);
    const weekNum = Math.ceil((dayOfYear + jan1.getDay() + 1) / 7);
    return `${year}-W${weekNum}`;
  }
  if (timeframe === 'M') {
    const month = String(date.getMonth() + 1).padStart(2, '0');
    return `${year}-${month}`;
  }
  if (timeframe === 'Q') {
    const quarter = Math.floor(date.getMonth() / 3) + 1;
    return `${year}-Q${quarter}`;
  }
  if (timeframe === 'Y') {
    return `${year}`;
  }
  return dateStr;
}
