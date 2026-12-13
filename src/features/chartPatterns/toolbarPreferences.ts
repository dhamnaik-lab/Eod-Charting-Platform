import { resolveOverlappingChartPatterns } from '@/features/chartPatterns/overlapResolution';
import type { ChartPatternScale } from '@/features/chartPatterns/types';
import type { EodBar, ScannerResult } from '@/features/scanner/types';

export const TOOLBAR_CHART_PATTERN_PREFS_STORAGE_KEY = 'eod-chart.toolbar-chart-patterns.prefs.v1';

export type ToolbarChartPatternDisplayMode = 'all-visible' | 'latest-only';
export type ToolbarChartPatternSensitivity = 'conservative' | 'balanced' | 'aggressive';

export interface ToolbarChartPatternPreferences {
  displayMode: ToolbarChartPatternDisplayMode;
  enabledScales: ChartPatternScale[];
  sensitivity: ToolbarChartPatternSensitivity;
  avoidOverlaps: boolean;
}

export const ALL_CHART_PATTERN_SCALES: readonly ChartPatternScale[] = [
  'micro',
  'small',
  'medium',
  'large',
  'major',
] as const;

export const CHART_PATTERN_SCALE_LABELS: Record<ChartPatternScale, string> = {
  micro: 'Micro (5–20)',
  small: 'Small (20–50)',
  medium: 'Medium (50–120)',
  large: 'Large (120–250)',
  major: 'Major (250+)',
};

export const SENSITIVITY_MIN_QUALITY: Record<ToolbarChartPatternSensitivity, number> = {
  conservative: 75,
  balanced: 55,
  aggressive: 0,
};

export const DEFAULT_TOOLBAR_CHART_PATTERN_PREFERENCES: ToolbarChartPatternPreferences = {
  displayMode: 'all-visible',
  enabledScales: [...ALL_CHART_PATTERN_SCALES],
  sensitivity: 'aggressive',
  avoidOverlaps: true,
};

export function normalizeToolbarChartPatternPreferences(
  value: unknown,
): ToolbarChartPatternPreferences {
  if (!value || typeof value !== 'object') {
    return {
      ...DEFAULT_TOOLBAR_CHART_PATTERN_PREFERENCES,
      enabledScales: [...DEFAULT_TOOLBAR_CHART_PATTERN_PREFERENCES.enabledScales],
    };
  }
  const raw = value as Record<string, unknown>;
  const displayMode: ToolbarChartPatternDisplayMode =
    raw.displayMode === 'latest-only' || raw.displayMode === 'all-visible'
      ? raw.displayMode
      : DEFAULT_TOOLBAR_CHART_PATTERN_PREFERENCES.displayMode;
  const sensitivity: ToolbarChartPatternSensitivity =
    raw.sensitivity === 'conservative' ||
    raw.sensitivity === 'balanced' ||
    raw.sensitivity === 'aggressive'
      ? raw.sensitivity
      : DEFAULT_TOOLBAR_CHART_PATTERN_PREFERENCES.sensitivity;
  const validScaleSet = new Set<string>(ALL_CHART_PATTERN_SCALES);
  const enabledScales: ChartPatternScale[] = Array.isArray(raw.enabledScales)
    ? ALL_CHART_PATTERN_SCALES.filter((scale) =>
        raw.enabledScales instanceof Array && raw.enabledScales.includes(scale) && validScaleSet.has(scale),
      )
    : [...DEFAULT_TOOLBAR_CHART_PATTERN_PREFERENCES.enabledScales];
  const avoidOverlaps =
    typeof raw.avoidOverlaps === 'boolean'
      ? raw.avoidOverlaps
      : DEFAULT_TOOLBAR_CHART_PATTERN_PREFERENCES.avoidOverlaps;

  return {
    displayMode,
    enabledScales,
    sensitivity,
    avoidOverlaps,
  };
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
    if (!raw) return normalizeToolbarChartPatternPreferences(null);
    return normalizeToolbarChartPatternPreferences(JSON.parse(raw));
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
    if (prefs === null) {
      storage.removeItem(TOOLBAR_CHART_PATTERN_PREFS_STORAGE_KEY);
    } else {
      storage.setItem(TOOLBAR_CHART_PATTERN_PREFS_STORAGE_KEY, JSON.stringify(prefs));
    }
  } catch {}
}

export function applyToolbarChartPatternPreferences(
  results: readonly ScannerResult[],
  bars: readonly EodBar[],
  prefs: ToolbarChartPatternPreferences,
): ScannerResult[] {
  const minQuality = SENSITIVITY_MIN_QUALITY[prefs.sensitivity];
  const enabledScaleSet = new Set<ChartPatternScale>(prefs.enabledScales);

  const filtered = results.filter((result) => {
    const quality = result.chartPattern?.qualityScore ?? result.score ?? 0;
    if (quality < minQuality) return false;
    const scale = result.chartPattern?.patternScale;
    if (scale && !enabledScaleSet.has(scale)) return false;
    return true;
  });

  return resolveOverlappingChartPatterns(filtered, bars, {
    avoidOverlap: prefs.avoidOverlaps,
  });
}
