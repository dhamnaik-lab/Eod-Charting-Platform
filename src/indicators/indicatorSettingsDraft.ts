import type {
  IndicatorLevelSettings,
  IndicatorPlotSettings,
  IndicatorPresentationSettings,
  IndicatorTimeframeGroup,
  OverlayIndicator,
} from '@/engine/types';
import { parseColor, serializeColor } from '@/engine/colorUtils';
import {
  indicatorLevelDefaults,
  plotSettingsOf,
  type IndicatorPlotRow,
  type IndicatorPlotRowColor,
} from './indicatorPlotRows';
import { bandFillOpacity, isCustomLevelId, nextCustomLevelId, plotColorOf } from './indicatorPresentation';

/**
 * The changes the settings window makes to its copy of an indicator. A setting that goes back to
 * its default is taken out again, so an indicator that was put back is the same as before.
 */

type Values = Record<string, unknown>;

function without<T extends object>(value: T): T | undefined {
  const entries = Object.entries(value).filter(([, item]) =>
    item !== undefined && !(typeof item === 'object' && item !== null && !Array.isArray(item) && Object.keys(item).length === 0)
    && !(Array.isArray(item) && item.length === 0));
  return entries.length ? (Object.fromEntries(entries) as T) : undefined;
}

export function withIndicatorValue(indicator: OverlayIndicator, key: string, value: unknown): OverlayIndicator {
  return { ...indicator, [key]: value } as OverlayIndicator;
}

export function withPresentationPatch(
  indicator: OverlayIndicator,
  patch: Partial<IndicatorPresentationSettings>,
): OverlayIndicator {
  const { presentation, ...rest } = indicator as OverlayIndicator & { presentation?: IndicatorPresentationSettings };
  const next = without({ ...presentation, ...patch });
  return (next ? { ...rest, presentation: next } : rest) as OverlayIndicator;
}

export function withPlotSettings(
  indicator: OverlayIndicator,
  row: IndicatorPlotRow,
  patch: Partial<IndicatorPlotSettings>,
): OverlayIndicator {
  const settings: IndicatorPlotSettings = { ...plotSettingsOf(indicator, row), ...patch };
  const defaults: Values = {
    visible: !row.hidden,
    lineWidth: row.lineWidth,
    lineStyle: row.lineStyle ?? 'solid',
    plotStyle: row.plotStyle ?? 'line',
  };
  for (const [key, value] of Object.entries(defaults)) {
    if ((settings as Values)[key] === value) delete (settings as Values)[key];
  }
  if (settings.colors) settings.colors = without(settings.colors);
  if (settings.plotStyle !== undefined) {
    settings.plotType = settings.plotStyle;
    delete settings.plotStyle;
  }
  const plots: Record<string, IndicatorPlotSettings | undefined> = { ...indicator.presentation?.plots, [row.id]: without(settings) };
  if (indicator.kind === 'SUPERTREND' && row.id === 'line') {
    // The oldest settings of the line move to its row with the first change.
    delete plots.up;
    delete plots.down;
  }
  return withPresentationPatch(indicator, { plots: without(plots) as Record<string, IndicatorPlotSettings> | undefined });
}

/** The color as the window shows it: with the opacity that an older window kept apart from it. */
export function shownPlotColor(indicator: OverlayIndicator, row: IndicatorPlotRow, color: IndicatorPlotRowColor = row.colors[0]): string {
  const value = plotColorOf(indicator, row, color);
  const opacity = row.type === 'band' ? undefined : plotSettingsOf(indicator, row)?.opacity;
  if (typeof opacity !== 'number' || opacity >= 1) return value;
  const { hex, alpha } = parseColor(value);
  return serializeColor(hex, alpha * opacity);
}

/**
 * Sets one color of a row. It goes into the indicator's own field where that field colors this row
 * alone, because lists and older versions read it there, and into the plot's settings otherwise.
 */
export function withPlotColor(
  indicator: OverlayIndicator,
  row: IndicatorPlotRow,
  color: IndicatorPlotRowColor,
  value: string,
): OverlayIndicator {
  // An opacity of the whole plot now lives in its colors, so the other colors take it along.
  let next = indicator;
  const patch: Partial<IndicatorPlotSettings> = {};
  const opacity = row.type === 'band' ? undefined : plotSettingsOf(indicator, row)?.opacity;
  if (typeof opacity === 'number') {
    patch.opacity = undefined;
    for (const other of row.colors) {
      if (other.id !== color.id) next = withPlotColor(withPlotSettings(next, row, { opacity: undefined }), row, other, shownPlotColor(indicator, row, other));
    }
  }
  const settings = plotSettingsOf(next, row);
  if (row.type === 'band' && settings?.fillOpacity === undefined) {
    // The opacity may come from the color that goes, so it is kept beside the new one.
    const before = bandFillOpacity(settings, plotColorOf(indicator, row, color));
    if (bandFillOpacity(settings, value) !== before) patch.fillOpacity = before;
  }
  const colors = { ...settings?.colors };
  delete colors[color.id];
  if (color.slot) patch[color.slot] = undefined;
  if (color.key && !row.shared) {
    next = withIndicatorValue(next, color.key, value);
  } else if (color.slot) {
    patch[color.slot] = value;
  } else {
    colors[color.id] = value;
  }
  return withPlotSettings(next, row, { ...patch, colors });
}

export interface ShownIndicatorLevel extends IndicatorLevelSettings {
  value: number;
  label: string;
  isOwn: boolean;
}

/** The levels of the window: those of the indicator that were not taken away, then the added ones, highest first. */
export function shownIndicatorLevels(indicator: OverlayIndicator): ShownIndicatorLevel[] {
  const saved = indicator.presentation?.levels ?? [];
  const levels: ShownIndicatorLevel[] = [];
  for (const level of indicatorLevelDefaults(indicator)) {
    const settings = saved.find((item) => item.id === level.id);
    if (settings?.removed) continue;
    levels.push({ ...settings, id: level.id, label: settings?.label ?? level.label, value: settings?.value ?? level.value, isOwn: false });
  }
  for (const level of saved) {
    if (isCustomLevelId(level.id) && typeof level.value === 'number') {
      levels.push({ ...level, label: level.label ?? '', value: level.value, isOwn: true });
    }
  }
  return levels.sort((a, b) => b.value - a.value);
}

export function withLevelSettings(
  indicator: OverlayIndicator,
  levelId: string,
  patch: Partial<IndicatorLevelSettings>,
): OverlayIndicator {
  const saved = indicator.presentation?.levels ?? [];
  const own = indicatorLevelDefaults(indicator).find((level) => level.id === levelId);
  let next = indicator;
  const { value, ...rest } = patch;
  const merged: IndicatorLevelSettings = { ...saved.find((level) => level.id === levelId), ...rest, id: levelId };
  if (value !== undefined) {
    if (own?.key) {
      next = withIndicatorValue(next, own.key, value);
      delete merged.value;
    } else {
      merged.value = value;
    }
  }
  if (merged.visible === true) delete merged.visible;
  if (own && merged.value === own.value) delete merged.value;
  const cleaned = Object.fromEntries(Object.entries(merged).filter(([, item]) => item !== undefined)) as unknown as IndicatorLevelSettings;
  const isEmpty = own !== undefined && Object.keys(cleaned).every((key) => key === 'id' || key === 'label');
  const levels = saved.some((level) => level.id === levelId)
    ? saved.flatMap((level) => (level.id !== levelId ? [level] : isEmpty ? [] : [cleaned]))
    : isEmpty ? saved : [...saved, cleaned];
  return withPresentationPatch(next, { levels });
}

export function withoutLevel(indicator: OverlayIndicator, levelId: string): OverlayIndicator {
  if (!isCustomLevelId(levelId)) return withLevelSettings(indicator, levelId, { removed: true });
  return withPresentationPatch(indicator, {
    levels: (indicator.presentation?.levels ?? []).filter((level) => level.id !== levelId),
  });
}

/** Adds a level halfway between the highest and the lowest one, or at 0 when there is none. */
export function withAddedLevel(indicator: OverlayIndicator): OverlayIndicator {
  const values = shownIndicatorLevels(indicator).map((level) => level.value);
  const middle = values.length ? (Math.max(...values) + Math.min(...values)) / 2 : 0;
  const levels = indicator.presentation?.levels ?? [];
  return withPresentationPatch(indicator, {
    levels: [...levels, { id: nextCustomLevelId(levels), value: Math.round(middle * 100) / 100 }],
  });
}

export function withTimeframeShown(indicator: OverlayIndicator, group: IndicatorTimeframeGroup, shown: boolean): OverlayIndicator {
  const timeframes = { ...indicator.presentation?.timeframes };
  if (shown) delete timeframes[group];
  else timeframes[group] = false;
  return withPresentationPatch(indicator, { timeframes });
}
