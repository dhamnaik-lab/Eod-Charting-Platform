/**
 * DS-1 — Daily Scan.
 *
 * One action that scans the chosen universe for chart patterns on the latest completed bar
 * (developing setups included) and checks every enabled alert rule in the same run. It is
 * a simpler front door onto the existing scan pipeline, not a second engine: this module
 * only decides which scanners that run uses and how its outcome is summarised.
 */

import type { LifecycleStageSummaryCounts } from '@/features/scanner/scannerChartPatternEnrichment';
import type { ScannerResult } from '@/features/scanner/types';
import {
  READY_MADE_PATTERN_SCREENS,
  resolveReadyMadeScreenScannerIds,
} from '@/features/scanner/patternScannerPresets';

/** Pattern set that runs every built-in chart pattern. */
export const DAILY_SCAN_ALL_CHART_PATTERNS = 'all-chart-patterns';
export const DEFAULT_DAILY_SCAN_PATTERN_SET = DAILY_SCAN_ALL_CHART_PATTERNS;

/** Bars loaded per symbol by a Daily Scan; the Scanner's long-standing default. */
export const DAILY_SCAN_LOOKBACK_BARS = 800;

export interface DailyScanPatternSetOption {
  id: string;
  label: string;
  description: string;
}

export const DAILY_SCAN_PATTERN_SET_OPTIONS: readonly DailyScanPatternSetOption[] = [
  {
    id: DAILY_SCAN_ALL_CHART_PATTERNS,
    label: 'All chart patterns',
    description: 'Every built-in chart pattern.',
  },
  ...READY_MADE_PATTERN_SCREENS.map((screen) => ({
    id: screen.id,
    label: screen.label,
    description: screen.description,
  })),
];

export function normalizeDailyScanPatternSet(value: unknown): string {
  return typeof value === 'string' && DAILY_SCAN_PATTERN_SET_OPTIONS.some((option) => option.id === value)
    ? value
    : DEFAULT_DAILY_SCAN_PATTERN_SET;
}

/**
 * Quality floor for the Daily Scan dashboard. A live run on 893 symbols returned 2,483
 * setups with no floor, which is too many to act on, so the default is strict. The floors
 * match the chart toolbar's Balanced and Conservative sensitivity levels.
 */
export interface DailyScanQualityOption {
  id: string;
  label: string;
  minQuality: number;
}

export const DAILY_SCAN_QUALITY_OPTIONS: readonly DailyScanQualityOption[] = [
  { id: 'strict', label: 'Best setups (quality 75+)', minQuality: 75 },
  { id: 'balanced', label: 'Balanced (quality 55+)', minQuality: 55 },
  { id: 'all', label: 'Everything', minQuality: 0 },
];
export const DEFAULT_DAILY_SCAN_QUALITY = 'strict';

export function normalizeDailyScanQuality(value: unknown): string {
  return typeof value === 'string' && DAILY_SCAN_QUALITY_OPTIONS.some((option) => option.id === value)
    ? value
    : DEFAULT_DAILY_SCAN_QUALITY;
}

export function resolveDailyScanMinQuality(quality: string): number {
  const id = normalizeDailyScanQuality(quality);
  return DAILY_SCAN_QUALITY_OPTIONS.find((option) => option.id === id)?.minQuality ?? 0;
}

/**
 * Hides chart-pattern setups below the quality floor. Results that are not chart patterns
 * (for example scanners added for alert rules) are always kept. This only affects what the
 * dashboard shows: alerts are evaluated, and the scan cache is written, before it is applied.
 */
export function filterDailyScanResults(
  results: readonly ScannerResult[],
  quality: string,
): { results: ScannerResult[]; hiddenCount: number } {
  const minQuality = resolveDailyScanMinQuality(quality);
  if (minQuality <= 0) return { results: [...results], hiddenCount: 0 };
  const kept = results.filter((result) => {
    if (!result.chartPattern) return true;
    return (result.chartPattern.qualityScore ?? result.score ?? 0) >= minQuality;
  });
  return { results: kept, hiddenCount: results.length - kept.length };
}

export interface DailyScanSelectionInput {
  patternSet: string;
  /** Every chart-pattern scanner id the application offers, in catalogue order. */
  chartPatternIds: readonly string[];
  /** Every scanner id the application offers. */
  availableScannerIds: ReadonlySet<string>;
  /** Scanners the enabled alert rules need so they can be checked in the same run. */
  alertScannerIds: readonly string[];
}

export interface DailyScanSelection {
  /** What the run scans: the pattern set first, then any extra scanners alerts need. */
  scannerIds: string[];
  /** The chart patterns among `scannerIds`; these get developing and lifecycle enrichment. */
  chartPatternIds: string[];
  /** Scanners included only because an enabled alert rule needs them. */
  addedForAlerts: string[];
}

export function resolveDailyScanSelection(input: DailyScanSelectionInput): DailyScanSelection {
  const patternSet = normalizeDailyScanPatternSet(input.patternSet);
  const patternIds =
    patternSet === DAILY_SCAN_ALL_CHART_PATTERNS
      ? input.chartPatternIds.filter((id) => input.availableScannerIds.has(id))
      : resolveReadyMadeScreenScannerIds(patternSet, input.availableScannerIds);

  const scannerIds: string[] = [];
  const seen = new Set<string>();
  for (const id of patternIds) {
    if (!seen.has(id)) {
      seen.add(id);
      scannerIds.push(id);
    }
  }
  const addedForAlerts: string[] = [];
  for (const id of input.alertScannerIds) {
    if (!seen.has(id) && input.availableScannerIds.has(id)) {
      seen.add(id);
      scannerIds.push(id);
      addedForAlerts.push(id);
    }
  }

  const chartPatternIdSet = new Set(input.chartPatternIds);
  return {
    scannerIds,
    chartPatternIds: scannerIds.filter((id) => chartPatternIdSet.has(id)),
    addedForAlerts,
  };
}

function plural(count: number, singular: string, pluralForm = `${singular}s`): string {
  return `${count.toLocaleString('en-IN')} ${count === 1 ? singular : pluralForm}`;
}

export interface DailyScanSummaryInput {
  symbolCount: number;
  stageCounts: LifecycleStageSummaryCounts;
  alertCount: number;
  cancelled?: boolean;
  /** Setups hidden by the quality floor. */
  hiddenCount?: number;
}

/** One line a trader can read at a glance after the run. */
export function formatDailyScanSummary(input: DailyScanSummaryInput): string {
  const { stageCounts } = input;
  const parts = [
    plural(input.symbolCount, 'symbol'),
    `${stageCounts.forming.toLocaleString('en-IN')} forming`,
    `${stageCounts.nearBreakout.toLocaleString('en-IN')} near breakout`,
    plural(stageCounts.freshBreakout, 'fresh breakout'),
    plural(input.alertCount, 'alert'),
  ];
  const prefix = input.cancelled ? 'Daily Scan cancelled' : 'Daily Scan';
  const hidden = input.hiddenCount && input.hiddenCount > 0
    ? ` ${plural(input.hiddenCount, 'lower-quality setup')} hidden.`
    : '';
  return `${prefix}: ${parts.join(', ')}.${hidden}`;
}
