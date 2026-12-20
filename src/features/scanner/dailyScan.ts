/**
 * DS-1 — Daily Scan.
 *
 * One action that scans the chosen universe for chart patterns on the latest completed bar
 * (developing setups included) and checks every enabled alert rule in the same run. It is
 * a simpler front door onto the existing scan pipeline, not a second engine: this module
 * only decides which scanners that run uses and how its outcome is summarised.
 */

import type { DesktopApi } from '@/platform';
import { resolveExchangeProfile } from '@/plugins/exchangeProfiles';
import {
  ALL_CHART_PATTERNS_SET_ID,
  isKnownPatternSetId,
  resolvePatternSetScannerIds,
  SAVED_PATTERN_SET_ID_PREFIX,
  type SavedPatternSet,
} from '@/features/scanner/patternSets';
import { NATIVE_SCAN_LIMITS } from '@/platform/nativeScanContract';
import type { LifecycleStageSummaryCounts } from '@/features/scanner/scannerChartPatternEnrichment';
import type { ScannerResult, ScannerRunTarget } from '@/features/scanner/types';
import {
  READY_MADE_PATTERN_SCREENS,
} from '@/features/scanner/patternScannerPresets';

/** Pattern set that runs every built-in chart pattern. */
export const DAILY_SCAN_ALL_CHART_PATTERNS = ALL_CHART_PATTERNS_SET_ID;
export const DEFAULT_DAILY_SCAN_PATTERN_SET = DAILY_SCAN_ALL_CHART_PATTERNS;

/** Bars loaded per symbol by a Daily Scan; the Scanner's long-standing default. */
export const DAILY_SCAN_LOOKBACK_BARS = 800;

/**
 * SL-1: a "Whole exchange" Daily Scan covers every listed symbol, not the Run tab's
 * "Max symbols" setting (which used to cut NSE's ~3,300 equities at the first 500, A to
 * about B). The ceiling is the native backend's explicit-target limit.
 */
export const DAILY_SCAN_MAX_SYMBOLS = NATIVE_SCAN_LIMITS.maxExplicitTargets;
/** Requested from the symbol list so the full count is known; the database caps it at 50,000. */
export const DAILY_SCAN_SYMBOL_LIST_LIMIT = 50_000;

export interface DailyScanTargetCap<T> {
  targets: T[];
  /** Symbols the exchange listing returned before the cap. */
  totalAvailable: number;
  truncated: boolean;
}

/** Label for the Daily Scan "Whole exchange" option; `count` is null while it is unknown. */
export function formatDailyWholeExchangeLabel(count: number | null): string {
  if (count === null || !Number.isFinite(count)) return 'Whole exchange (all symbols)';
  if (count > DAILY_SCAN_MAX_SYMBOLS) {
    return `Whole exchange (first ${DAILY_SCAN_MAX_SYMBOLS.toLocaleString('en-IN')} of ${count.toLocaleString('en-IN')} symbols)`;
  }
  return `Whole exchange (${count.toLocaleString('en-IN')} symbols)`;
}

export function capDailyScanTargets<T>(
  listed: readonly T[],
  cap: number = DAILY_SCAN_MAX_SYMBOLS,
): DailyScanTargetCap<T> {
  const limit = Math.max(1, Math.floor(cap));
  return {
    targets: listed.slice(0, limit),
    totalAvailable: listed.length,
    truncated: listed.length > limit,
  };
}

/**
 * SL-2: a whole-exchange Daily Scan covers only symbols with a bar in the last 10 trading
 * sessions of their exchange (suspended and delisted names drop out; indices stay when they
 * trade). Watchlists and the active chart are not filtered.
 */
export const DAILY_SCAN_ACTIVE_SESSIONS = 10;

export interface DailyScanUniverse {
  targets: ScannerRunTarget[];
  /** Symbols the exchange listing returned before the recent-trading filter. */
  listedCount: number;
  /** Symbols left out because their last bar is older than the cutoff. */
  inactiveCount: number;
  /** Oldest last-bar date still scanned for the selected exchange; null when nothing was cut. */
  activeSince: string | null;
}

/** The whole-exchange Daily Scan universe: every symbol traded in the last 10 sessions. */
export async function listDailyScanUniverse(
  api: Pick<DesktopApi, 'listRecentlyTradedSymbols'>,
  exchange: string,
): Promise<DailyScanUniverse> {
  if (!exchange.trim()) throw new Error('Select an exchange before running this scan.');
  const listing = await api.listRecentlyTradedSymbols({
    exchange,
    seriesFilter: resolveExchangeProfile(exchange).defaultScannerSeriesFilter ?? 'all',
    sessions: DAILY_SCAN_ACTIVE_SESSIONS,
    limit: DAILY_SCAN_SYMBOL_LIST_LIMIT,
  });
  const cutoff =
    listing.cutoffs.find((item) => item.exchange === exchange && item.cutoffDate) ??
    listing.cutoffs.find((item) => item.cutoffDate);
  return {
    targets: listing.symbols.map((item) => ({
      symbol: item.symbol,
      exchange: item.exchange,
      name: item.name,
    })),
    listedCount: listing.listedCount,
    inactiveCount: listing.excludedCount,
    activeSince: cutoff?.cutoffDate ?? null,
  };
}

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "2026-11-30" -> "30 Nov 2026"; other text is returned unchanged. */
export function formatDailyScanDate(isoDate: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  const month = match ? SHORT_MONTHS[Number(match[2]) - 1] : undefined;
  return match && month ? `${Number(match[3])} ${month} ${match[1]}` : isoDate;
}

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

/** P2: a saved pattern set from the profile is accepted as well as the built-in options. */
export function normalizeDailyScanPatternSet(
  value: unknown,
  savedPatternSets: readonly SavedPatternSet[] = [],
): string {
  return isKnownPatternSetId(value, savedPatternSets) ? value : DEFAULT_DAILY_SCAN_PATTERN_SET;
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

/**
 * LA-1: card order. Chart-pattern setups come first, best quality first; results from
 * other scanners (for example 52-Week High rules added for alerts) follow. Ties keep the
 * incoming order, so the sort is stable.
 */
export function sortResultsForCards(results: readonly ScannerResult[]): ScannerResult[] {
  const rank = (result: ScannerResult): number =>
    result.chartPattern ? result.chartPattern.qualityScore ?? result.score ?? 0 : -1;
  return results
    .map((result, index) => ({ result, index, isPattern: Boolean(result.chartPattern), score: rank(result) }))
    .sort((a, b) => {
      if (a.isPattern !== b.isPattern) return a.isPattern ? -1 : 1;
      if (a.isPattern && b.score !== a.score) return b.score - a.score;
      return a.index - b.index;
    })
    .map((entry) => entry.result);
}

/** LA-1: card size presets for the Chart Cards grid (minimum card width in pixels). */
export type PatternCardSize = 'small' | 'medium' | 'large';
export const PATTERN_CARD_MIN_WIDTH: Readonly<Record<PatternCardSize, number>> = {
  small: 240,
  medium: 300,
  large: 380,
};
export const DEFAULT_PATTERN_CARD_SIZE: PatternCardSize = 'medium';

export function normalizePatternCardSize(value: unknown): PatternCardSize {
  return value === 'small' || value === 'medium' || value === 'large' ? value : DEFAULT_PATTERN_CARD_SIZE;
}

export interface DailyScanSelectionInput {
  patternSet: string;
  /** Every chart-pattern scanner id the application offers, in catalogue order. */
  chartPatternIds: readonly string[];
  /** Every scanner id the application offers. */
  availableScannerIds: ReadonlySet<string>;
  /** Scanners the enabled alert rules need so they can be checked in the same run. */
  alertScannerIds: readonly string[];
  /** P2: the profile's saved pattern sets. */
  savedPatternSets?: readonly SavedPatternSet[];
}

export interface DailyScanSelection {
  /** What the run scans: the pattern set first, then any extra scanners alerts need. */
  scannerIds: string[];
  /** The chart patterns among `scannerIds`; these get developing and lifecycle enrichment. */
  chartPatternIds: string[];
  /** Scanners included only because an enabled alert rule needs them. */
  addedForAlerts: string[];
  /** P2: the chosen saved set no longer exists, so all chart patterns were used. */
  missingPatternSet?: boolean;
}

export function resolveDailyScanSelection(input: DailyScanSelectionInput): DailyScanSelection {
  const savedPatternSets = input.savedPatternSets ?? [];
  const patternSet = normalizeDailyScanPatternSet(input.patternSet, savedPatternSets);
  const missingPatternSet = patternSet !== input.patternSet &&
    typeof input.patternSet === 'string' && input.patternSet.startsWith(SAVED_PATTERN_SET_ID_PREFIX);
  // Saved sets hold chart patterns only; ready-made screens keep their other scanners.
  const patternIds =
    resolvePatternSetScannerIds(patternSet, savedPatternSets, {
      chartPatternIds: input.chartPatternIds,
      availableScannerIds: input.availableScannerIds,
    }) ?? [];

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
    ...(missingPatternSet ? { missingPatternSet } : {}),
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
  /** SL-1: symbols the universe listed; when larger than `symbolCount` the scan was cut short. */
  totalSymbols?: number;
  /** SL-2: symbols left out of a whole-exchange scan because they have not traded recently. */
  inactiveCount?: number;
  /** SL-2: oldest last-bar date still scanned. */
  activeSince?: string | null;
}

/** One line a trader can read at a glance after the run. */
export function formatDailyScanSummary(input: DailyScanSummaryInput): string {
  const { stageCounts } = input;
  const truncated =
    typeof input.totalSymbols === 'number' && input.totalSymbols > input.symbolCount;
  const parts = [
    truncated
      ? `${input.symbolCount.toLocaleString('en-IN')} of ${plural(input.totalSymbols!, 'symbol')}`
      : plural(input.symbolCount, 'symbol'),
    `${stageCounts.forming.toLocaleString('en-IN')} forming`,
    `${stageCounts.nearBreakout.toLocaleString('en-IN')} near breakout`,
    plural(stageCounts.freshBreakout, 'fresh breakout'),
    plural(input.alertCount, 'alert'),
  ];
  const prefix = input.cancelled ? 'Daily Scan cancelled' : 'Daily Scan';
  const hidden = input.hiddenCount && input.hiddenCount > 0
    ? ` ${plural(input.hiddenCount, 'lower-quality setup')} hidden.`
    : '';
  const cutShort = truncated
    ? ` Scanned only the first ${input.symbolCount.toLocaleString('en-IN')} of ${input.totalSymbols!.toLocaleString('en-IN')} symbols (alphabetical); use a watchlist to scan the rest.`
    : '';
  const inactive = input.inactiveCount && input.inactiveCount > 0
    ? ` Left out ${plural(input.inactiveCount, 'symbol')} not traded in the last ${DAILY_SCAN_ACTIVE_SESSIONS} sessions${input.activeSince ? ` (no bar since ${formatDailyScanDate(input.activeSince)})` : ''}.`
    : '';
  return `${prefix}: ${parts.join(', ')}.${hidden}${cutShort}${inactive}`;
}
