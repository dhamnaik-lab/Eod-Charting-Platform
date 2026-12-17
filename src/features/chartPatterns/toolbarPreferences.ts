import {
  isActiveLifecycleStage,
  isDevelopingLifecycleStage,
} from '@/features/chartPatterns/lifecycle';
import { resolveOverlappingChartPatterns } from '@/features/chartPatterns/overlapResolution';
import type {
  ChartPatternLifecycleStage,
  ChartPatternScale,
} from '@/features/chartPatterns/types';
import type { EodBar, ScannerResult } from '@/features/scanner/types';

/**
 * P1: v2 starts everyone on "Current setups" with pivot points off; a saved v1 value is
 * migrated once (see `readStoredToolbarChartPatternPreferences`).
 */
export const TOOLBAR_CHART_PATTERN_PREFS_STORAGE_KEY = 'eod-chart.toolbar-chart-patterns.prefs.v2';
export const LEGACY_TOOLBAR_CHART_PATTERN_PREFS_STORAGE_KEY = 'eod-chart.toolbar-chart-patterns.prefs.v1';

/**
 * P1 toolbar modes:
 * - `current`: the Daily Scan's latest-bar check (800 bars); only live setups are drawn.
 * - `latest-completed`: the most recent completed pattern in the visible range, with its age.
 * - `history`: every episode in the visible range (or the full history), for study.
 * - `visible` (VS2): the visible-range scan (VS1): several non-overlapping patterns across
 *   the bars on screen, each at its natural size, all drawn in full.
 */
export type ToolbarChartPatternViewMode = 'current' | 'latest-completed' | 'history' | 'visible';
/** Legacy display switch; superseded by `viewMode` and kept for stored settings. */
export type ToolbarChartPatternDisplayMode = 'all-visible' | 'latest-only';
export type ToolbarChartPatternRecognizerMode = 'study' | 'trading';
export type ToolbarChartPatternSensitivity = 'conservative' | 'balanced' | 'aggressive';
export type ToolbarChartPatternTargetDisplay = 'all' | 'awaiting' | 'reached' | 'none';
export type ToolbarChartPatternLifecycleFilter =
  | 'all'
  | 'active-and-developing'
  | 'developing-only'
  | 'confirmed-only';

export interface ToolbarChartPatternDrawingOptions {
  showBoundaries: boolean;
  showLabels: boolean;
  showBreakoutLevels: boolean;
  showNecklines: boolean;
  showInvalidationLevels: boolean;
  showPivotPoints: boolean;
}

export interface ToolbarChartPatternPreferences {
  viewMode: ToolbarChartPatternViewMode;
  /** History mode only: scan the whole history instead of the visible range. */
  fullHistory: boolean;
  /** VS2, Visible range mode only: also keep a pattern lying wholly inside a larger one. Absent means off. */
  visibleShowNested?: boolean;
  displayMode: ToolbarChartPatternDisplayMode;
  recognizerMode: ToolbarChartPatternRecognizerMode;
  enabledScales: ChartPatternScale[];
  enabledStages: ChartPatternLifecycleStage[];
  sensitivity: ToolbarChartPatternSensitivity;
  avoidOverlaps: boolean;
  showDeveloping: boolean;
  lifecycleFilter: ToolbarChartPatternLifecycleFilter;
  targetDisplay: ToolbarChartPatternTargetDisplay;
  drawingOptions: ToolbarChartPatternDrawingOptions;
  /**
   * P2: the pattern set the toolbar follows (built-in or saved in the profile). Absent means
   * Custom: the toolbar's own list of patterns.
   */
  patternSetId?: string;
}

export const ALL_CHART_PATTERN_SCALES: readonly ChartPatternScale[] = [
  'micro',
  'small',
  'medium',
  'large',
  'major',
] as const;

export const ALL_CHART_PATTERN_LIFECYCLE_STAGES: readonly ChartPatternLifecycleStage[] = [
  'developing',
  'near-breakout',
  'breakout',
  'confirmed',
  'retest',
  'target-reached',
  'failed',
  'expired',
] as const;

export const CHART_PATTERN_SCALE_LABELS: Record<ChartPatternScale, string> = {
  micro: 'Micro (5–20)',
  small: 'Small (20–50)',
  medium: 'Medium (50–120)',
  large: 'Large (120–250)',
  major: 'Major (250+)',
};

export const CHART_PATTERN_STAGE_LABELS: Record<ChartPatternLifecycleStage, string> = {
  developing: 'Developing',
  'near-breakout': 'Near Breakout',
  breakout: 'Breakout',
  confirmed: 'Confirmed',
  retest: 'Retest',
  'target-reached': 'Target Reached',
  failed: 'Failed',
  expired: 'Expired',
};

export const SENSITIVITY_MIN_QUALITY: Record<ToolbarChartPatternSensitivity, number> = {
  conservative: 75,
  balanced: 55,
  aggressive: 0,
};

export const DEFAULT_TOOLBAR_CHART_PATTERN_DRAWING_OPTIONS: ToolbarChartPatternDrawingOptions = {
  showBoundaries: true,
  showLabels: true,
  showBreakoutLevels: true,
  showNecklines: true,
  showInvalidationLevels: true,
  // P1: pivot dots off by default (they cluttered every historical episode).
  showPivotPoints: false,
};

export const DEFAULT_TOOLBAR_CHART_PATTERN_PREFERENCES: ToolbarChartPatternPreferences = {
  viewMode: 'current',
  fullHistory: false,
  displayMode: 'all-visible',
  recognizerMode: 'study',
  enabledScales: [...ALL_CHART_PATTERN_SCALES],
  enabledStages: [...ALL_CHART_PATTERN_LIFECYCLE_STAGES],
  // P1: Conservative (quality 75+) matches the Daily Scan's default "Best setups".
  sensitivity: 'conservative',
  avoidOverlaps: true,
  showDeveloping: true,
  lifecycleFilter: 'all',
  targetDisplay: 'all',
  drawingOptions: { ...DEFAULT_TOOLBAR_CHART_PATTERN_DRAWING_OPTIONS },
};

export function normalizeToolbarChartPatternPreferences(
  value: unknown,
): ToolbarChartPatternPreferences {
  if (!value || typeof value !== 'object') {
    return {
      ...DEFAULT_TOOLBAR_CHART_PATTERN_PREFERENCES,
      enabledScales: [...DEFAULT_TOOLBAR_CHART_PATTERN_PREFERENCES.enabledScales],
      enabledStages: [...DEFAULT_TOOLBAR_CHART_PATTERN_PREFERENCES.enabledStages],
      drawingOptions: { ...DEFAULT_TOOLBAR_CHART_PATTERN_DRAWING_OPTIONS },
    };
  }
  const raw = value as Record<string, unknown>;
  const viewMode: ToolbarChartPatternViewMode =
    raw.viewMode === 'current' ||
    raw.viewMode === 'latest-completed' ||
    raw.viewMode === 'history' ||
    raw.viewMode === 'visible'
      ? raw.viewMode
      : DEFAULT_TOOLBAR_CHART_PATTERN_PREFERENCES.viewMode;
  const fullHistory =
    typeof raw.fullHistory === 'boolean' ? raw.fullHistory : DEFAULT_TOOLBAR_CHART_PATTERN_PREFERENCES.fullHistory;
  const displayMode: ToolbarChartPatternDisplayMode =
    raw.displayMode === 'latest-only' || raw.displayMode === 'all-visible'
      ? raw.displayMode
      : DEFAULT_TOOLBAR_CHART_PATTERN_PREFERENCES.displayMode;
  const recognizerMode: ToolbarChartPatternRecognizerMode =
    raw.recognizerMode === 'trading' || raw.recognizerMode === 'study'
      ? raw.recognizerMode
      : DEFAULT_TOOLBAR_CHART_PATTERN_PREFERENCES.recognizerMode;
  const sensitivity: ToolbarChartPatternSensitivity =
    raw.sensitivity === 'conservative' ||
    raw.sensitivity === 'balanced' ||
    raw.sensitivity === 'aggressive'
      ? raw.sensitivity
      : DEFAULT_TOOLBAR_CHART_PATTERN_PREFERENCES.sensitivity;
  const validScaleSet = new Set<string>(ALL_CHART_PATTERN_SCALES);
  const enabledScales: ChartPatternScale[] = Array.isArray(raw.enabledScales)
    ? ALL_CHART_PATTERN_SCALES.filter(
        (scale) => raw.enabledScales instanceof Array && raw.enabledScales.includes(scale) && validScaleSet.has(scale),
      )
    : [...DEFAULT_TOOLBAR_CHART_PATTERN_PREFERENCES.enabledScales];
  const validStageSet = new Set<string>(ALL_CHART_PATTERN_LIFECYCLE_STAGES);
  const enabledStages: ChartPatternLifecycleStage[] = Array.isArray(raw.enabledStages)
    ? ALL_CHART_PATTERN_LIFECYCLE_STAGES.filter(
        (stage) => raw.enabledStages instanceof Array && raw.enabledStages.includes(stage) && validStageSet.has(stage),
      )
    : [...DEFAULT_TOOLBAR_CHART_PATTERN_PREFERENCES.enabledStages];
  const avoidOverlaps =
    typeof raw.avoidOverlaps === 'boolean'
      ? raw.avoidOverlaps
      : DEFAULT_TOOLBAR_CHART_PATTERN_PREFERENCES.avoidOverlaps;
  const showDeveloping =
    typeof raw.showDeveloping === 'boolean'
      ? raw.showDeveloping
      : DEFAULT_TOOLBAR_CHART_PATTERN_PREFERENCES.showDeveloping;
  const lifecycleFilter: ToolbarChartPatternLifecycleFilter =
    raw.lifecycleFilter === 'all' ||
    raw.lifecycleFilter === 'active-and-developing' ||
    raw.lifecycleFilter === 'developing-only' ||
    raw.lifecycleFilter === 'confirmed-only'
      ? raw.lifecycleFilter
      : DEFAULT_TOOLBAR_CHART_PATTERN_PREFERENCES.lifecycleFilter;
  const targetDisplay: ToolbarChartPatternTargetDisplay =
    raw.targetDisplay === 'all' ||
    raw.targetDisplay === 'awaiting' ||
    raw.targetDisplay === 'reached' ||
    raw.targetDisplay === 'none'
      ? raw.targetDisplay
      : DEFAULT_TOOLBAR_CHART_PATTERN_PREFERENCES.targetDisplay;

  const rawDrawing =
    raw.drawingOptions && typeof raw.drawingOptions === 'object'
      ? (raw.drawingOptions as Record<string, unknown>)
      : {};
  const drawingOptions: ToolbarChartPatternDrawingOptions = {
    showBoundaries:
      typeof rawDrawing.showBoundaries === 'boolean'
        ? rawDrawing.showBoundaries
        : DEFAULT_TOOLBAR_CHART_PATTERN_DRAWING_OPTIONS.showBoundaries,
    showLabels:
      typeof rawDrawing.showLabels === 'boolean'
        ? rawDrawing.showLabels
        : DEFAULT_TOOLBAR_CHART_PATTERN_DRAWING_OPTIONS.showLabels,
    showBreakoutLevels:
      typeof rawDrawing.showBreakoutLevels === 'boolean'
        ? rawDrawing.showBreakoutLevels
        : DEFAULT_TOOLBAR_CHART_PATTERN_DRAWING_OPTIONS.showBreakoutLevels,
    showNecklines:
      typeof rawDrawing.showNecklines === 'boolean'
        ? rawDrawing.showNecklines
        : DEFAULT_TOOLBAR_CHART_PATTERN_DRAWING_OPTIONS.showNecklines,
    showInvalidationLevels:
      typeof rawDrawing.showInvalidationLevels === 'boolean'
        ? rawDrawing.showInvalidationLevels
        : DEFAULT_TOOLBAR_CHART_PATTERN_DRAWING_OPTIONS.showInvalidationLevels,
    showPivotPoints:
      typeof rawDrawing.showPivotPoints === 'boolean'
        ? rawDrawing.showPivotPoints
        : DEFAULT_TOOLBAR_CHART_PATTERN_DRAWING_OPTIONS.showPivotPoints,
  };

  return {
    viewMode,
    fullHistory,
    displayMode,
    recognizerMode,
    enabledScales,
    enabledStages,
    sensitivity,
    avoidOverlaps,
    showDeveloping,
    lifecycleFilter,
    targetDisplay,
    drawingOptions,
    ...(raw.visibleShowNested === true ? { visibleShowNested: true } : {}),
    ...(typeof raw.patternSetId === 'string' && raw.patternSetId.trim()
      ? { patternSetId: raw.patternSetId.trim() }
      : {}),
  };
}

/** P2: the same preferences following `patternSetId`, or Custom when it is null. */
export function withToolbarPatternSet(
  prefs: ToolbarChartPatternPreferences,
  patternSetId: string | null,
): ToolbarChartPatternPreferences {
  const { patternSetId: _previous, ...rest } = prefs;
  return patternSetId ? { ...rest, patternSetId } : rest;
}

export function readStoredToolbarChartPatternPreferences(
  storage: Pick<Storage, 'getItem'> | null =
    typeof window !== 'undefined' ? (window.localStorage ?? null) : null,
): ToolbarChartPatternPreferences {
  if (!storage) {
    return normalizeToolbarChartPatternPreferences(null);
  }
  try {
    const raw = storage.getItem(TOOLBAR_CHART_PATTERN_PREFS_STORAGE_KEY);
    if (raw) return normalizeToolbarChartPatternPreferences(JSON.parse(raw));
    const legacy = storage.getItem(LEGACY_TOOLBAR_CHART_PATTERN_PREFS_STORAGE_KEY);
    if (!legacy) return normalizeToolbarChartPatternPreferences(null);
    return migrateLegacyToolbarChartPatternPreferences(JSON.parse(legacy));
  } catch {
    return normalizeToolbarChartPatternPreferences(null);
  }
}

export function writeStoredToolbarChartPatternPreferences(
  prefs: ToolbarChartPatternPreferences | null,
  storage: Pick<Storage, 'setItem' | 'removeItem'> | null =
    typeof window !== 'undefined' ? (window.localStorage ?? null) : null,
): void {
  if (!storage) return;
  try {
    // P1: the v1 value has been migrated once it is read; drop it so it is not read again.
    storage.removeItem(LEGACY_TOOLBAR_CHART_PATTERN_PREFS_STORAGE_KEY);
    if (prefs === null) {
      storage.removeItem(TOOLBAR_CHART_PATTERN_PREFS_STORAGE_KEY);
    } else {
      storage.setItem(TOOLBAR_CHART_PATTERN_PREFS_STORAGE_KEY, JSON.stringify(prefs));
    }
  } catch {}
}

/**
 * P1: settings saved before the toolbar modes keep the user's choices but start on
 * "Current setups", Conservative and pivot points off.
 */
export function migrateLegacyToolbarChartPatternPreferences(value: unknown): ToolbarChartPatternPreferences {
  const prefs = normalizeToolbarChartPatternPreferences(value);
  return {
    ...prefs,
    viewMode: 'current',
    fullHistory: false,
    sensitivity: 'conservative',
    drawingOptions: { ...prefs.drawingOptions, showPivotPoints: false },
  };
}

/** Bars read by "Current setups": the Daily Scan's window. */
export const TOOLBAR_CURRENT_SETUP_LOOKBACK_BARS = 800;
/** Lead-in bars kept before the visible range so a pattern there has its 260-bar context. */
export const TOOLBAR_HISTORY_CONTEXT_BARS = 260;

export interface ToolbarChartPatternScanPlan {
  latestBarOnly: boolean;
  /** First date whose episodes are reported (the visible range); null reports every date. */
  windowStartDate: string | null;
  /** Cache-key scope so one mode's results are never reused for another. */
  scope: string;
}

/** Date of the first bar visible on the chart, or null when the viewport is unknown. */
export function resolveVisibleStartDate(
  tab: {
    viewport?: { startIndex: number; endIndex: number } | null;
    displayBars?: readonly { date: string }[] | null;
  } | null | undefined,
): string | null {
  const bars = tab?.displayBars;
  const viewport = tab?.viewport;
  if (!bars || bars.length === 0 || !viewport || !(viewport.endIndex > viewport.startIndex)) return null;
  const index = Math.min(bars.length - 1, Math.max(0, Math.floor(viewport.startIndex)));
  return bars[index]?.date ?? null;
}

/**
 * VS2: first and last visible dates (`start:end`), so a pan or zoom changes the
 * Visible range scan's key. Empty when the viewport or bars are unknown.
 */
export function resolveVisibleRangeKey(
  tab: {
    viewport?: { startIndex: number; endIndex: number } | null;
    displayBars?: readonly { date: string }[] | null;
  } | null | undefined,
): string {
  const bars = tab?.displayBars;
  const viewport = tab?.viewport;
  if (!bars || bars.length === 0 || !viewport || !(viewport.endIndex > viewport.startIndex)) return '';
  const start = Math.min(bars.length - 1, Math.max(0, Math.ceil(viewport.startIndex)));
  const end = Math.min(bars.length - 1, Math.max(0, Math.floor(viewport.endIndex)));
  return `${bars[start]?.date ?? ''}:${bars[end]?.date ?? ''}`;
}

export function resolveToolbarChartPatternScanPlan(
  prefs: Pick<ToolbarChartPatternPreferences, 'viewMode' | 'fullHistory'>,
  visibleStartDate: string | null,
  visibleRangeKey = '',
): ToolbarChartPatternScanPlan {
  if (prefs.viewMode === 'current') {
    return { latestBarOnly: true, windowStartDate: null, scope: 'current' };
  }
  if (prefs.viewMode === 'visible') {
    // VS2: runs on the chart's own bars; the scope follows the visible range.
    return { latestBarOnly: false, windowStartDate: visibleStartDate, scope: `visible:${visibleRangeKey}` };
  }
  // Full history applies to History only; Latest completed always uses the visible range.
  const windowStartDate = prefs.viewMode === 'history' && prefs.fullHistory ? null : visibleStartDate;
  return { latestBarOnly: false, windowStartDate, scope: `history:${windowStartDate ?? 'all'}` };
}

/**
 * Bars handed to the evaluation for a plan: the last 800 for "Current setups"; for the
 * other modes, the visible range plus 260 lead-in bars (all bars when no range is known).
 */
export function sliceBarsForToolbarScanPlan<T extends { date: string }>(
  bars: readonly T[],
  plan: ToolbarChartPatternScanPlan,
): T[] {
  if (plan.latestBarOnly) return bars.slice(-TOOLBAR_CURRENT_SETUP_LOOKBACK_BARS);
  if (!plan.windowStartDate) return [...bars];
  const firstVisible = bars.findIndex((bar) => bar.date >= plan.windowStartDate!);
  if (firstVisible < 0) return [...bars];
  return bars.slice(Math.max(0, firstVisible - TOOLBAR_HISTORY_CONTEXT_BARS));
}

/**
 * The preferences actually applied in a mode: the Lifecycle filter and the old
 * Study/Trading switch only apply to History; Current and Latest completed define their
 * own stages.
 */
export function toolbarPreferencesForViewMode(
  prefs: ToolbarChartPatternPreferences,
): ToolbarChartPatternPreferences {
  if (prefs.viewMode === 'history') return { ...prefs, recognizerMode: 'study' };
  return { ...prefs, recognizerMode: 'study', lifecycleFilter: 'all' };
}

/**
 * Results drawn in a mode, best first is left to the caller:
 * - current: live stages only (developing, near breakout, breakout, confirmed, retest);
 * - latest-completed: the single most recent pattern past its breakout;
 * - history: every episode on or after the visible range start.
 */
export function selectToolbarChartPatternView(
  results: readonly ScannerResult[],
  prefs: Pick<ToolbarChartPatternPreferences, 'viewMode'>,
  windowStartDate: string | null,
): ScannerResult[] {
  const inWindow = windowStartDate ? results.filter((result) => result.date >= windowStartDate) : [...results];
  if (prefs.viewMode === 'current') {
    return inWindow.filter((result) => {
      const stage = result.chartPattern?.lifecycle?.stage;
      return !stage || isActiveLifecycleStage(stage);
    });
  }
  if (prefs.viewMode === 'latest-completed') {
    const completed = inWindow.filter(
      (result) => !isDevelopingLifecycleStage(result.chartPattern?.lifecycle?.stage),
    );
    const latest = completed.reduce<ScannerResult | null>((best, result) => {
      if (!best) return result;
      const dateDelta = result.date.localeCompare(best.date);
      if (dateDelta !== 0) return dateDelta > 0 ? result : best;
      const quality = result.chartPattern?.qualityScore ?? result.score ?? 0;
      const bestQuality = best.chartPattern?.qualityScore ?? best.score ?? 0;
      return quality > bestQuality ? result : best;
    }, null);
    return latest ? [latest] : [];
  }
  return inWindow;
}

/** "56 bars ago" for a result date against the scanned bars ("on the latest bar" at 0). */
export function formatToolbarPatternAge(date: string, bars: readonly { date: string }[]): string {
  const index = bars.findIndex((bar) => bar.date >= date);
  if (index < 0) return '';
  const age = bars.length - 1 - index;
  if (age <= 0) return 'on the latest bar';
  return `${age} bar${age === 1 ? '' : 's'} ago`;
}

export function applyToolbarChartPatternPreferences(
  results: readonly ScannerResult[],
  bars: readonly EodBar[],
  prefs: ToolbarChartPatternPreferences,
): ScannerResult[] {
  const minQuality = SENSITIVITY_MIN_QUALITY[prefs.sensitivity];
  const enabledScaleSet = new Set<ChartPatternScale>(prefs.enabledScales);
  const enabledStageSet = new Set<ChartPatternLifecycleStage>(
    prefs.enabledStages ?? ALL_CHART_PATTERN_LIFECYCLE_STAGES,
  );
  const tradingMode = prefs.recognizerMode === 'trading';

  const filtered = results.filter((result) => {
    const quality = result.chartPattern?.qualityScore ?? result.score ?? 0;
    if (quality < minQuality) return false;
    const scale = result.chartPattern?.patternScale;
    if (scale && !enabledScaleSet.has(scale)) return false;

    const stage = result.chartPattern?.lifecycle?.stage;
    if (stage) {
      if (!enabledStageSet.has(stage)) return false;
      if (tradingMode && !isActiveLifecycleStage(stage)) return false;
    }

    const isDeveloping = isDevelopingLifecycleStage(stage);
    if (!prefs.showDeveloping && isDeveloping) return false;
    if (prefs.lifecycleFilter === 'developing-only' && !isDeveloping) return false;
    if (prefs.lifecycleFilter === 'confirmed-only' && isDeveloping) return false;
    if (prefs.lifecycleFilter === 'active-and-developing' && stage && !isActiveLifecycleStage(stage)) {
      return false;
    }
    return true;
  });

  return resolveOverlappingChartPatterns(filtered, bars, {
    avoidOverlap: prefs.avoidOverlaps,
  });
}
