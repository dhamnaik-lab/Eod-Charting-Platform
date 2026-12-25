/**
 * ACP-10 — Persistent EOD pattern scan cache orchestration.
 *
 * Decides whether a scan may use the per-database cache, splits its targets into cached
 * hits and symbols that still need scanning, and writes fresh results back.
 *
 * Safety rules:
 * - The cache is consulted before any bars are read. The fingerprint returned then is the
 *   one stored afterwards, so data that changes during a scan can only cause a later miss.
 * - Anything uncertain is a miss or a skipped store: an unavailable cache, a cached list
 *   that does not look like scanner results, a run with errors that cannot be tied to a
 *   symbol, or a result whose symbol is not one of the scanned targets.
 * - Runs whose results depend on more than (bars, ruleset) are not eligible at all.
 */

import {
  NATIVE_SCAN_CONTRACT_VERSION,
  NATIVE_SUPPORTED_PATTERN_IDS,
  type NativePriceBasis,
} from '@/features/scanner/nativeScanContract';
import type { ScannerResult, ScannerRunTarget } from '@/features/scanner/types';
import type { EodAlertRule } from '@/features/alerts/eodAlerts';
import { coreOhlcvScannerDefinitions } from '@/plugins/scanner/coreOhlcvScanners';
import {
  lookupPatternScanCache,
  storePatternScanCache,
  type PatternScanCacheLookupResult,
  type PatternScanCacheScope,
  type PatternScanCacheStoreEntry,
  type PatternScanCacheStoreResult,
  type PatternScanCacheTarget,
} from '@/platform/patternScanCacheBridge';

/**
 * Bump this whenever pattern detection, developing-stage detection, quality scoring or
 * lifecycle evaluation changes what a scan returns for the same bars. A bump makes every
 * existing cache entry unreachable. `patternScanCacheACP10.test.ts` pins this value to a
 * hash of the parity fixtures so a detection change cannot land without it.
 *
 * History: 1 = ACP-10 initial; 2 = QS-1 quality-scoring rewrite (scores only, detection
 * unchanged); 3 = MED01 / MED02 medium Double/Triple pass and MW01 medium wedge pass (new
 * detections; the parity fixtures did not change, so the hash pin alone did not catch it); 4 = SCN-3 Cup and Handle, VCP and
 * Base on Base at any length in their range, and the drawing of the tested handle; 5 = Windows
 * check 12: VCP pullbacks run from a high to a later low, and every cup has to be round.
 */
export const PATTERN_SCAN_RULESET_VERSION = 5;

const CACHEABLE_SCANNER_IDS: ReadonlySet<string> = new Set<string>([
  ...NATIVE_SUPPORTED_PATTERN_IDS,
  ...coreOhlcvScannerDefinitions.map((definition) => definition.id),
]);

export interface PatternScanCacheRunInput {
  databasePath: string | null | undefined;
  scannerIds: readonly string[];
  selectedChartPatternIds: readonly string[];
  includeDeveloping: boolean;
  lookbackBars: number | null;
  evaluateHistory: boolean;
  toDate: string | null | undefined;
  priceBasis: NativePriceBasis;
  includeDividendAdjustments?: boolean;
  includeRightsAdjustments?: boolean;
  /** Whether the native backend was requested for this run. */
  nativeBackend: boolean;
  alertRules: readonly EodAlertRule[];
}

export interface PatternScanCacheEligibility {
  eligible: boolean;
  /** Why the cache is bypassed; shown to the user. */
  reason?: string;
}

/**
 * A run is cacheable only when its results are a pure function of each symbol's bars and
 * the ruleset. Alert rules are evaluated inside the scan for every target, so any enabled
 * rule bypasses the cache rather than risk a missed or duplicated alert.
 */
export function evaluatePatternScanCacheEligibility(
  input: PatternScanCacheRunInput,
): PatternScanCacheEligibility {
  if (!input.databasePath || input.databasePath.trim().length === 0) {
    return { eligible: false, reason: 'no database is open' };
  }
  if (input.scannerIds.length === 0) {
    return { eligible: false, reason: 'no scanners are selected' };
  }
  if (input.toDate && input.toDate.trim().length > 0) {
    return { eligible: false, reason: 'a To Date is set' };
  }
  if (input.scannerIds.some((id) => !CACHEABLE_SCANNER_IDS.has(id))) {
    return { eligible: false, reason: 'the selection includes scanners that are not cacheable' };
  }
  if (input.alertRules.some((rule) => rule.enabled)) {
    return { eligible: false, reason: 'alert rules are enabled' };
  }
  return { eligible: true };
}

export function buildPatternScanBasisKey(
  input: Pick<PatternScanCacheRunInput, 'priceBasis' | 'includeDividendAdjustments' | 'includeRightsAdjustments'>,
): string {
  if (input.priceBasis !== 'adjusted') return 'raw';
  const dividends = input.includeDividendAdjustments ?? false;
  const rights = input.includeRightsAdjustments ?? true;
  return `adjusted:d${dividends ? 1 : 0}:r${rights ? 1 : 0}`;
}

function sortedUnique(values: readonly string[]): string[] {
  return [...new Set(values)].sort();
}

/** Everything besides the bars that decides what a scan returns, in a stable order. */
export function buildPatternScanRulesetDescriptor(input: PatternScanCacheRunInput): string {
  return JSON.stringify({
    rulesetVersion: PATTERN_SCAN_RULESET_VERSION,
    contract: NATIVE_SCAN_CONTRACT_VERSION,
    scannerIds: sortedUnique(input.scannerIds),
    chartPatternIds: sortedUnique(input.selectedChartPatternIds),
    includeDeveloping: input.includeDeveloping,
    lookbackBars: input.lookbackBars,
    evaluateHistory: input.evaluateHistory,
    nativeBackend: input.nativeBackend,
  });
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function buildPatternScanRulesetHash(input: PatternScanCacheRunInput): Promise<string> {
  return sha256Hex(buildPatternScanRulesetDescriptor(input));
}

export function patternScanTargetKey(target: { exchange: string; symbol: string }): string {
  return `${target.exchange.trim().toUpperCase()}:${target.symbol.trim().toUpperCase()}`;
}

function isScannerResultLike(value: unknown, targetKey: string): value is ScannerResult {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.scannerId === 'string' &&
    typeof record.scannerName === 'string' &&
    typeof record.date === 'string' &&
    typeof record.exchange === 'string' &&
    typeof record.symbol === 'string' &&
    patternScanTargetKey({ exchange: record.exchange, symbol: record.symbol }) === targetKey
  );
}

export interface PatternScanCacheBridge {
  lookup: (
    scope: PatternScanCacheScope,
    targets: readonly PatternScanCacheTarget[],
  ) => Promise<PatternScanCacheLookupResult>;
  store: (
    scope: PatternScanCacheScope,
    entries: readonly PatternScanCacheStoreEntry[],
  ) => Promise<PatternScanCacheStoreResult | null>;
}

const defaultBridge: PatternScanCacheBridge = {
  lookup: lookupPatternScanCache,
  store: storePatternScanCache,
};

export interface PatternScanCachePlan {
  /** `false` when the cache was bypassed or unavailable; every target must then be scanned. */
  active: boolean;
  bypassReason?: string;
  scope: PatternScanCacheScope | null;
  /** Results served from the cache, for the targets in `hitTargets`. */
  cachedResults: ScannerResult[];
  hitTargets: ScannerRunTarget[];
  /** Targets that still need scanning, in their original order. */
  missTargets: ScannerRunTarget[];
  /** Current fingerprint per miss target key; targets without one are never stored. */
  fingerprintByTargetKey: Map<string, string>;
  lookupMs: number;
}

function bypassedPlan(targets: readonly ScannerRunTarget[], reason: string): PatternScanCachePlan {
  return {
    active: false,
    bypassReason: reason,
    scope: null,
    cachedResults: [],
    hitTargets: [],
    missTargets: [...targets],
    fingerprintByTargetKey: new Map(),
    lookupMs: 0,
  };
}

/**
 * Consults the cache for `targets`. Must be awaited before any bars are read for this run.
 */
export async function planCachedPatternScan(
  input: PatternScanCacheRunInput,
  targets: readonly ScannerRunTarget[],
  bridge: PatternScanCacheBridge = defaultBridge,
): Promise<PatternScanCachePlan> {
  const eligibility = evaluatePatternScanCacheEligibility(input);
  if (!eligibility.eligible) {
    return bypassedPlan(targets, eligibility.reason ?? 'not eligible');
  }
  const keys = targets.map(patternScanTargetKey);
  if (new Set(keys).size !== keys.length) {
    return bypassedPlan(targets, 'the universe contains duplicate symbols');
  }

  const scope: PatternScanCacheScope = {
    databasePath: input.databasePath!,
    basisKey: buildPatternScanBasisKey(input),
    rulesetHash: await buildPatternScanRulesetHash(input),
    includeCorporateActions: input.priceBasis === 'adjusted',
  };
  const startedAt = Date.now();
  const lookup = await bridge.lookup(
    scope,
    targets.map((target) => ({ exchange: target.exchange, symbol: target.symbol })),
  );
  const lookupMs = Date.now() - startedAt;
  if (!lookup.available || lookup.entries.length !== targets.length) {
    return bypassedPlan(targets, 'the cache is unavailable');
  }

  const cachedResults: ScannerResult[] = [];
  const hitTargets: ScannerRunTarget[] = [];
  const missTargets: ScannerRunTarget[] = [];
  const fingerprintByTargetKey = new Map<string, string>();
  targets.forEach((target, index) => {
    const entry = lookup.entries[index]!;
    const key = keys[index]!;
    const cached = entry.results;
    if (cached && cached.every((item) => isScannerResultLike(item, key))) {
      cachedResults.push(...(cached as ScannerResult[]));
      hitTargets.push(target);
      return;
    }
    missTargets.push(target);
    if (entry.fingerprint) fingerprintByTargetKey.set(key, entry.fingerprint);
  });

  return {
    active: true,
    scope,
    cachedResults,
    hitTargets,
    missTargets,
    fingerprintByTargetKey,
    lookupMs,
  };
}

export interface PatternScanCacheStoreOutcome {
  stored: number;
  /** Why nothing, or less than everything, was stored. */
  skippedReason?: string;
}

/**
 * The error lines for `storeScannedPatternResults` after a scan. Every skipped or failed native
 * target has its own line, which keeps only that target out of the cache. Should the counts not
 * agree with the named targets, one line without a symbol keeps the whole run out.
 */
export function cacheErrorsOfRun(
  output: {
    unreadTargets?: readonly unknown[];
    nativeCounts?: { skipped: number; failed: number };
  },
  errors: readonly string[],
): readonly string[] {
  const { nativeCounts } = output;
  if (!nativeCounts || nativeCounts.failed === 0) return errors;
  return nativeCounts.failed + nativeCounts.skipped === (output.unreadTargets?.length ?? 0)
    ? errors
    : [...errors, 'Native backend reported failed targets.'];
}

/**
 * Stores the final (enriched) results of the scanned miss targets. A target with no result
 * is stored as an empty list, i.e. a cached "no match".
 *
 * `errors` are the run's error lines. A target named in one is not stored; an error that
 * names no scanned target makes the whole store unsafe and is skipped.
 */
export async function storeScannedPatternResults(
  plan: PatternScanCachePlan,
  freshResults: readonly ScannerResult[],
  errors: readonly string[],
  bridge: PatternScanCacheBridge = defaultBridge,
): Promise<PatternScanCacheStoreOutcome> {
  if (!plan.active || !plan.scope || plan.missTargets.length === 0) {
    return { stored: 0 };
  }
  const missKeys = plan.missTargets.map(patternScanTargetKey);
  const missKeySet = new Set(missKeys);

  const failedKeys = new Set<string>();
  for (const error of errors) {
    const upper = error.toUpperCase();
    const named = missKeys.filter((key) => upper.startsWith(`${key}:`) || upper.startsWith(`${key} `));
    if (named.length === 0) {
      return { stored: 0, skippedReason: 'the scan reported an error that names no symbol' };
    }
    named.forEach((key) => failedKeys.add(key));
  }

  const resultsByKey = new Map<string, ScannerResult[]>();
  for (const result of freshResults) {
    const key = patternScanTargetKey(result);
    if (!missKeySet.has(key)) {
      // A result under another symbol (for example a renamed instrument) cannot be paired
      // with the target that produced it, so nothing from this run is stored.
      return { stored: 0, skippedReason: 'a result does not belong to a scanned symbol' };
    }
    const list = resultsByKey.get(key) ?? [];
    list.push(result);
    resultsByKey.set(key, list);
  }

  const entries: PatternScanCacheStoreEntry[] = [];
  for (const [index, target] of plan.missTargets.entries()) {
    const key = missKeys[index]!;
    const fingerprint = plan.fingerprintByTargetKey.get(key);
    if (!fingerprint || failedKeys.has(key)) continue;
    entries.push({
      exchange: target.exchange,
      symbol: target.symbol,
      fingerprint,
      results: resultsByKey.get(key) ?? [],
    });
  }
  if (entries.length === 0) return { stored: 0 };
  const outcome = await bridge.store(plan.scope, entries);
  if (!outcome) return { stored: 0, skippedReason: 'the cache could not be written' };
  return { stored: outcome.stored };
}

/** Same ordering the scanner applies to enriched results. */
export function mergeCachedAndFreshResults(
  cachedResults: readonly ScannerResult[],
  freshResults: readonly ScannerResult[],
): ScannerResult[] {
  return [...cachedResults, ...freshResults].sort(
    (first, second) =>
      second.date.localeCompare(first.date) || first.scannerName.localeCompare(second.scannerName),
  );
}

export function formatPatternScanCacheStatus(
  plan: PatternScanCachePlan,
  store?: PatternScanCacheStoreOutcome,
): string {
  if (!plan.active) {
    return plan.bypassReason ? `Scan cache not used: ${plan.bypassReason}.` : '';
  }
  const reused = plan.hitTargets.length;
  const rescanned = plan.missTargets.length;
  const parts = [
    `Scan cache: ${reused} symbol${reused === 1 ? '' : 's'} reused, ${rescanned} rescanned (check ${plan.lookupMs} ms)`,
  ];
  if (store?.skippedReason) parts.push(`not saved: ${store.skippedReason}`);
  return `${parts.join('; ')}.`;
}
