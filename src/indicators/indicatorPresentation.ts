import type {
  IndicatorPlotSettings,
  IndicatorSmoothingType,
  OverlayIndicator,
} from '@/engine/types';
import { timeframeGroup } from '@/engine/chartTimeframeKind';
import { parseColor, serializeColor } from '@/engine/colorUtils';
import {
  applyOffset,
  type RenderableHistogramSeries,
  type RenderableLineSeries,
  type RenderableOverlay,
  type RenderablePane,
  type RenderableReferenceLine,
} from './base';
import { getCompactIndicatorDisplayLabel, getIndicatorLabel } from './catalog';
import { listOf, type SeriesValues } from './seriesValues';
import {
  canSmoothIndicator,
  indicatorLevelDefaults,
  indicatorLevelId,
  indicatorPlotRows,
  plotRowsFromLines,
  plotSettingsOf,
  SMOOTHING_ROW,
  type IndicatorPlotRow,
  type IndicatorPlotRowColor,
} from './indicatorPlotRows';

/**
 * How an indicator is drawn, applied to its finished result.
 *
 * The builders calculate with their own colors and know nothing of `presentation`, so a change of
 * style needs no new calculation, every indicator has the same settings, and a line that is hidden
 * can still be the source of another indicator.
 */

type Renderable = RenderableOverlay | RenderablePane;

/** Opacity of a fill whose color has none of its own. */
export const DEFAULT_BAND_FILL_OPACITY = 0.13;
export const DEFAULT_LEVEL_FILL_OPACITY = 0.08;
export const DEFAULT_LEVEL_COLOR = 'rgba(147, 163, 182, 0.35)';
export const MAX_INDICATOR_SHIFT = 500;

/**
 * The indicator as its builder gets it: without the settings that only change the drawing, and with
 * the builder's own color in every color field, so that the states of a plot can be told apart.
 */
export function calculationIndicatorOf(indicator: OverlayIndicator): OverlayIndicator {
  const { presentation: _presentation, ...rest } = indicator as OverlayIndicator & Record<string, unknown>;
  const calculation = rest as Record<string, unknown>;
  for (const row of indicatorPlotRows(indicator.kind) ?? []) {
    for (const color of row.colors) {
      if (color.key) calculation[color.key] = color.value;
    }
  }
  return calculation as unknown as OverlayIndicator;
}

function ownColor(indicator: OverlayIndicator, key: string | undefined): string | undefined {
  const value = key ? (indicator as unknown as Record<string, unknown>)[key] : undefined;
  return typeof value === 'string' && value ? value : undefined;
}

function halfStrength(color: string): string {
  const { hex, alpha } = parseColor(color);
  return serializeColor(hex, alpha * 0.5);
}

/** The color that was set for one state of a row, or undefined while it follows its default. */
function chosenPlotColor(
  indicator: OverlayIndicator,
  settings: IndicatorPlotSettings | undefined,
  color: IndicatorPlotRowColor,
): string | undefined {
  return (color.slot ? settings?.[color.slot] : undefined)
    || settings?.colors?.[color.id]
    || ownColor(indicator, color.key);
}

export function plotColorOf(
  indicator: OverlayIndicator,
  row: IndicatorPlotRow,
  color: IndicatorPlotRowColor = row.colors[0],
): string {
  const chosen = chosenPlotColor(indicator, plotSettingsOf(indicator, row), color);
  if (chosen) return chosen;
  const followed = color.fadeOf ? row.colors.find((item) => item.id === color.fadeOf) : undefined;
  return followed ? halfStrength(plotColorOf(indicator, row, followed)) : color.value;
}

export function isPlotRowShown(indicator: OverlayIndicator, row: IndicatorPlotRow): boolean {
  return plotSettingsOf(indicator, row)?.visible ?? !row.hidden;
}

/** The color that stands for the indicator in lists and in the legend: that of its first shown row. */
export function indicatorMainColor(indicator: OverlayIndicator): string | undefined {
  const rows = indicatorPlotRows(indicator.kind);
  if (!rows?.length) return ownColor(indicator, 'color') ?? ownColor(indicator, 'upColor');
  return plotColorOf(indicator, rows.find((row) => isPlotRowShown(indicator, row)) ?? rows[0]);
}

/** The opacity a fill is drawn with, and the opacity its setting shows. */
export function bandFillOpacity(settings: IndicatorPlotSettings | undefined, color: string): number {
  if (typeof settings?.fillOpacity === 'number') return Math.max(0, Math.min(1, settings.fillOpacity));
  const { alpha } = parseColor(color);
  return alpha < 1 ? alpha : DEFAULT_BAND_FILL_OPACITY;
}

export function fillColor(color: string, opacity: number): string {
  return serializeColor(parseColor(color).hex, opacity, 'rgba');
}

/** False when the indicator is set to stay away from this time frame. It is still calculated there. */
export function isIndicatorShownOnTimeframe(indicator: OverlayIndicator, timeframe: string | undefined): boolean {
  const groups = indicator.presentation?.timeframes;
  if (!groups || !timeframe) return true;
  const group = timeframeGroup(timeframe);
  return group === null || groups[group] !== false;
}

/** True when the chart draws it: neither hidden by the user nor left out on this time frame. */
export function isIndicatorOnChart(indicator: OverlayIndicator, timeframe: string | undefined): boolean {
  return indicator.visible !== false && isIndicatorShownOnTimeframe(indicator, timeframe);
}

/** The legend title with the parts that are switched on: `RSI(14)`, `RSI`, `14`, or nothing. */
export function indicatorLegendTitle(indicator: OverlayIndicator, title = getCompactIndicatorDisplayLabel(indicator)): string {
  const showName = indicator.presentation?.legendName !== false;
  const showInputs = indicator.presentation?.legendInputs !== false;
  if (showName && showInputs) return title;
  const name = compact(getIndicatorLabel(indicator));
  const inputs = title.startsWith(name) ? title.slice(name.length).replace(/^\((.*)\)$/, '$1') : '';
  if (showName) return title.startsWith(name) ? name : title;
  return showInputs ? inputs : '';
}

function compact(label: string): string {
  return label.replace(/\s+\(/g, '(').replace(/,\s*/g, ',').replace(/\s+/g, ' ').trim();
}

export function movingAverageOf(series: SeriesValues, type: IndicatorSmoothingType, length: number): Array<number | null> {
  const values = listOf(series);
  const period = Math.max(1, Math.round(length));
  const result: Array<number | null> = new Array(values.length).fill(null);
  let runStart = -1;
  let sum = 0;
  let previous = 0;
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index];
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      runStart = -1;
      continue;
    }
    if (runStart < 0) {
      runStart = index;
      sum = 0;
    }
    const count = index - runStart + 1;
    sum += value;
    if (count > period) sum -= values[index - period] as number;
    if (count < period) continue;
    if (type === 'WMA') {
      let weighted = 0;
      for (let step = 0; step < period; step += 1) {
        weighted += (values[index - period + 1 + step] as number) * (step + 1);
      }
      previous = weighted / ((period * (period + 1)) / 2);
    } else if (type === 'EMA' && count > period) {
      previous += (value - previous) * (2 / (period + 1));
    } else {
      previous = sum / period;
    }
    result[index] = previous;
  }
  return result;
}

function rowOfLine(rows: IndicatorPlotRow[], line: RenderableLineSeries): IndicatorPlotRow | undefined {
  return rows.find((row) => row.type === 'line' && (row.key.endsWith('*')
    ? line.key.startsWith(row.key.slice(0, -1)) && row.colors.some((color) => color.value === line.color)
    : row.key === line.key));
}

/**
 * The line that a signal rule means when it names an indicator and no line of it: the last one that
 * the chart shows. A line that starts hidden never takes its place, nor do dots without a value.
 */
export function signalLineKeyOf(indicator: OverlayIndicator, lines: readonly RenderableLineSeries[]): string | undefined {
  const rows = indicatorPlotRows(indicator.kind) ?? [];
  const readable = lines.filter((line) => line.readout !== false);
  const last = (isShown: (row: IndicatorPlotRow) => boolean) => readable.filter((line) => {
    const row = rowOfLine(rows, line);
    return !row || isShown(row);
  }).at(-1)?.key;
  return last((row) => isPlotRowShown(indicator, row)) ?? last((row) => !row.hidden) ?? readable.at(-1)?.key;
}

function recolored(
  indicator: OverlayIndicator,
  row: IndicatorPlotRow,
  values: Array<string | null> | undefined,
): Array<string | null> | undefined {
  if (!values) return undefined;
  const colorOf = new Map(row.colors.map((color) => [color.value, plotColorOf(indicator, row, color)]));
  if (row.colors.every((color) => colorOf.get(color.value) === color.value)) return values;
  return values.map((value) => (value === null ? null : colorOf.get(value) ?? value));
}

function presentLine(
  indicator: OverlayIndicator,
  row: IndicatorPlotRow,
  line: RenderableLineSeries,
  title: string,
  rawTitle: string,
): RenderableLineSeries {
  const settings = plotSettingsOf(indicator, row);
  return {
    ...line,
    label: line.label === rawTitle ? title : line.label,
    color: plotColorOf(indicator, row),
    colorValues: recolored(indicator, row, line.colorValues),
    lineWidth: typeof settings?.lineWidth === 'number' ? settings.lineWidth : line.lineWidth,
    lineStyle: settings?.lineStyle ?? line.lineStyle,
    plotStyle: settings?.plotStyle ?? line.plotStyle,
    opacity: settings?.opacity ?? line.opacity,
  };
}

function presentHistogram(
  indicator: OverlayIndicator,
  row: IndicatorPlotRow,
  histogram: RenderableHistogramSeries,
): RenderableHistogramSeries {
  const colorOf = (raw: string) => {
    const color = row.colors.find((item) => item.value === raw);
    return color ? plotColorOf(indicator, row, color) : raw;
  };
  return {
    ...histogram,
    positiveColor: colorOf(histogram.positiveColor),
    negativeColor: colorOf(histogram.negativeColor),
    colorValues: recolored(indicator, row, histogram.colorValues),
    opacity: plotSettingsOf(indicator, row)?.opacity,
  };
}

/** The levels of a pane after what the user changed, took away and added. */
export function presentedLevels(
  indicator: OverlayIndicator,
  raw: ReadonlyArray<number | RenderableReferenceLine> = [],
): Array<number | RenderableReferenceLine> {
  const defaults = indicatorLevelDefaults(indicator);
  const saved = indicator.presentation?.levels ?? [];
  const lines: Array<number | RenderableReferenceLine> = [];
  const push = (id: string, own: number | RenderableReferenceLine, value: number, label: string | undefined) => {
    const level = saved.find((item) => item.id === id);
    if (!level) {
      lines.push(own);
      return;
    }
    if (level.removed || level.visible === false) return;
    lines.push({
      key: id,
      label: level.label ?? label,
      value: typeof level.value === 'number' && Number.isFinite(level.value) ? level.value : value,
      color: level.color,
      lineWidth: level.lineWidth,
      lineStyle: level.lineStyle,
    });
  };
  raw.forEach((line, index) => {
    if (typeof line === 'number') push(defaults[index]?.id ?? indicatorLevelId(index), line, line, defaults[index]?.label || undefined);
    else push(line.key, line, line.value, line.label);
  });
  for (const level of saved) {
    if (isCustomLevelId(level.id) && typeof level.value === 'number') push(level.id, level.value, level.value, undefined);
  }
  return lines;
}

const CUSTOM_LEVEL_PREFIX = 'custom-';

export function isCustomLevelId(id: string): boolean {
  return id.startsWith(CUSTOM_LEVEL_PREFIX);
}

/** An id for a level that the user adds. */
export function nextCustomLevelId(levels: ReadonlyArray<{ id: string }>): string {
  const used = levels
    .filter((level) => isCustomLevelId(level.id))
    .map((level) => Number(level.id.slice(CUSTOM_LEVEL_PREFIX.length)) || 0);
  return `${CUSTOM_LEVEL_PREFIX}${Math.max(0, ...used) + 1}`;
}

/** Values or colors, moved by a number of bars. */
function shifted<T extends SeriesValues | Array<string | null>>(values: T, shift: number): T {
  return applyOffset(values as SeriesValues, shift) as T;
}

function shiftOf(indicator: OverlayIndicator): number {
  const shift = indicator.presentation?.shift;
  return typeof shift === 'number' && Number.isFinite(shift)
    ? Math.max(-MAX_INDICATOR_SHIFT, Math.min(MAX_INDICATOR_SHIFT, Math.round(shift)))
    : 0;
}

/** One indicator's calculated result as the chart draws it. The calculated result is not changed. */
export function presentIndicator(raw: Renderable, indicator: OverlayIndicator): Renderable {
  const rows = indicatorPlotRows(indicator.kind) ?? plotRowsFromLines(raw.lines);
  const presentation = indicator.presentation;
  const title = indicatorLegendTitle(indicator, raw.title);
  const shift = shiftOf(indicator);
  const move = <T extends SeriesValues | Array<string | null>>(values: T): T => (shift ? shifted(values, shift) : values);

  let lines = raw.lines.flatMap((line) => {
    const row = rowOfLine(rows, line);
    if (!row) return [line];
    return isPlotRowShown(indicator, row) ? [presentLine(indicator, row, line, title, raw.title)] : [];
  });
  const smoothing = presentation?.smoothing;
  if (smoothing && raw.lines.length === 1 && canSmoothIndicator(indicator) && isPlotRowShown(indicator, SMOOTHING_ROW)) {
    lines.push(presentLine(indicator, SMOOTHING_ROW, {
      key: SMOOTHING_ROW.key,
      label: `${smoothing.type} ${Math.max(1, Math.round(smoothing.length))}`,
      values: movingAverageOf(raw.lines[0].values, smoothing.type, smoothing.length),
      color: SMOOTHING_ROW.colors[0].value,
      lineWidth: SMOOTHING_ROW.lineWidth,
    }, title, raw.title));
  }
  if (shift) {
    lines = lines.map((line) => ({
      ...line,
      values: move(line.values),
      colorValues: line.colorValues ? move(line.colorValues) : undefined,
    }));
  }

  const shared = {
    indicator,
    title,
    lines,
    decimals: presentation?.decimals,
    scaleValue: presentation?.scaleValue,
  };

  if (indicator.placement === 'overlay') {
    const overlay = raw as RenderableOverlay;
    const bandRow = rows.find((row) => row.type === 'band');
    const pointsRow = rows.find((row) => row.type === 'points');
    const result: RenderableOverlay = { ...overlay, ...shared };
    if (overlay.band && bandRow) {
      const settings = plotSettingsOf(indicator, bandRow);
      const color = plotColorOf(indicator, bandRow);
      const downColor = bandRow.colors[1] ? plotColorOf(indicator, bandRow, bandRow.colors[1]) : undefined;
      // One color was all the old window offered for the cloud, so a saved one still fills all of it.
      const oneColor = downColor !== undefined && settings?.color && !settings.secondaryColor;
      result.band = {
        ...overlay.band,
        upper: move(overlay.band.upper),
        lower: move(overlay.band.lower),
        color,
        opacity: bandFillOpacity(settings, color),
        downColor: oneColor ? color : downColor,
        downOpacity: downColor === undefined ? undefined : bandFillOpacity(settings, oneColor ? color : downColor),
        visible: isPlotRowShown(indicator, bandRow),
      };
    }
    if (overlay.points && pointsRow) {
      result.points = isPlotRowShown(indicator, pointsRow)
        ? {
            values: move(overlay.points.values),
            color: plotColorOf(indicator, pointsRow),
            radius: plotSettingsOf(indicator, pointsRow)?.lineWidth ?? overlay.points.radius,
          }
        : undefined;
    }
    if (overlay.markers) {
      const markerRows = rows.filter((row) => row.type === 'markers');
      const entryOfColor = new Map<string, { row: IndicatorPlotRow; color: IndicatorPlotRowColor }>();
      for (const row of markerRows) {
        for (const color of row.colors) {
          entryOfColor.set(color.value, { row, color });
        }
      }
      result.markers = overlay.markers.flatMap((marker) => {
        const entry = entryOfColor.get(marker.color);
        if (entry && !isPlotRowShown(indicator, entry.row)) return [];
        const index = marker.index + shift;
        return [{ ...marker, index, color: entry ? plotColorOf(indicator, entry.row, entry.color) : marker.color }];
      });
    }
    if (overlay.zones) {
      const zonesRow = rows.find((row) => row.type === 'zones');
      if (zonesRow && !isPlotRowShown(indicator, zonesRow)) {
        result.zones = [];
      } else if (zonesRow) {
        const colorByHex = new Map(
          zonesRow.colors.map((color) => [parseColor(color.value).hex, color]),
        );
        const recolorZone = (rawColor: string | undefined): string | undefined => {
          if (!rawColor) return rawColor;
          const parsed = parseColor(rawColor);
          const matched = colorByHex.get(parsed.hex);
          if (!matched) return rawColor;
          const chosen = plotColorOf(indicator, zonesRow, matched);
          if (chosen === matched.value) return rawColor;
          const next = parseColor(chosen);
          return serializeColor(next.hex, parsed.alpha * next.alpha, parsed.isRgba ? 'rgba' : 'auto', parsed.isRgba);
        };
        result.zones = overlay.zones.map((zone) => ({
          ...zone,
          startIndex: zone.startIndex + shift,
          endIndex: zone.endIndex + shift,
          fillColor: recolorZone(zone.fillColor) ?? zone.fillColor,
          borderColor: recolorZone(zone.borderColor),
          midlineColor: recolorZone(zone.midlineColor),
        }));
      }
    }
    return result;
  }

  const pane = raw as RenderablePane;
  const histogramRow = rows.find((row) => row.type === 'histogram' && row.key === pane.histogram?.key);
  const levels = presentedLevels(indicator, pane.referenceLines);
  const result: RenderablePane = {
    ...pane,
    ...shared,
    referenceLines: levels.length || pane.referenceLines ? levels : undefined,
  };
  if (pane.histogram && histogramRow) {
    const histogram = isPlotRowShown(indicator, histogramRow)
      ? presentHistogram(indicator, histogramRow, pane.histogram)
      : undefined;
    result.histogram = histogram && shift
      ? { ...histogram, values: move(histogram.values), colorValues: histogram.colorValues ? move(histogram.colorValues) : undefined }
      : histogram;
  }
  const levelFill = presentation?.levelFill;
  if (levelFill?.visible && levels.length > 1) {
    const values = levels.map((level) => (typeof level === 'number' ? level : level.value));
    result.levelFill = {
      from: Math.min(...values),
      to: Math.max(...values),
      color: fillColor(levelFill.color ?? plotColorOf(indicator, rows[0]), levelFill.opacity ?? DEFAULT_LEVEL_FILL_OPACITY),
    };
  }
  return result;
}
