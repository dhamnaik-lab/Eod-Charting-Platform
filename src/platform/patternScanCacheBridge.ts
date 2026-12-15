/**
 * ACP-10 — Persistent EOD pattern scan cache bridge.
 *
 * All `invoke` calls for the per-database pattern scan cache live here, inside the approved
 * platform boundary (`src/platform/*`).
 *
 * The cache is an optimisation, never a source of truth, so this module fails closed:
 * - any transport error, malformed reply or unparseable cached list is reported as a miss;
 * - a lookup that could not run returns `available: false`, and callers must then scan every
 *   target and must not store anything for that run;
 * - store and clear never throw, so a cache problem cannot fail a scan.
 */

import { getTauriCore } from './tauriDesktop';

export const PATTERN_SCAN_CACHE_LIMITS = {
  maxTargetsPerCall: 20_000,
  maxResultsJsonBytes: 256 * 1024,
  maxKeyLength: 128,
} as const;

const KEY_PATTERN = /^[A-Za-z0-9_.:-]+$/;
const FINGERPRINT_PATTERN = /^[0-9a-f]{64}$/;

export interface PatternScanCacheScope {
  /** The database the scan started on. Rust rejects the call if another one is active. */
  databasePath: string;
  /** Price basis key, e.g. `raw` or `adjusted:d0:r1`. */
  basisKey: string;
  /** Hash of everything that decides the results besides the bars. */
  rulesetHash: string;
  /** `true` for adjusted bases so corporate-action changes invalidate entries. */
  includeCorporateActions: boolean;
}

export interface PatternScanCacheTarget {
  exchange: string;
  symbol: string;
}

export interface PatternScanCacheLookupEntry extends PatternScanCacheTarget {
  /** Current data-state fingerprint; `null` means this target must not be cached. */
  fingerprint: string | null;
  /** Cached result list on a hit; `null` on a miss. An empty array is a cached "no match". */
  results: unknown[] | null;
  lastBarDate: string | null;
  storedAtUtc: string | null;
}

export interface PatternScanCacheLookupResult {
  /** `false` when the cache could not be consulted; every entry is then a miss. */
  available: boolean;
  entries: PatternScanCacheLookupEntry[];
  hits: number;
  misses: number;
}

export interface PatternScanCacheStoreEntry extends PatternScanCacheTarget {
  /** The fingerprint returned by the lookup made before the bars were read. */
  fingerprint: string;
  results: readonly unknown[];
  lastBarDate?: string | null;
}

export interface PatternScanCacheStoreResult {
  stored: number;
  skippedOversized: number;
  rulesetsEvicted: number;
}

interface RawLookupEntry {
  exchange?: unknown;
  symbol?: unknown;
  fingerprint?: unknown;
  resultsJson?: unknown;
  lastBarDate?: unknown;
  storedAtUtc?: unknown;
}

function isValidScope(scope: PatternScanCacheScope): boolean {
  return (
    scope.databasePath.trim().length > 0 &&
    scope.basisKey.length <= PATTERN_SCAN_CACHE_LIMITS.maxKeyLength &&
    scope.rulesetHash.length <= PATTERN_SCAN_CACHE_LIMITS.maxKeyLength &&
    KEY_PATTERN.test(scope.basisKey) &&
    KEY_PATTERN.test(scope.rulesetHash)
  );
}

function allMisses(targets: readonly PatternScanCacheTarget[]): PatternScanCacheLookupResult {
  return {
    available: false,
    entries: targets.map((target) => ({
      exchange: target.exchange,
      symbol: target.symbol,
      fingerprint: null,
      results: null,
      lastBarDate: null,
      storedAtUtc: null,
    })),
    hits: 0,
    misses: targets.length,
  };
}

function parseCachedResults(value: unknown): unknown[] | null {
  if (typeof value !== 'string') return null;
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Reads current fingerprints and any still-valid cached result lists for `targets`.
 * Call this before reading bars: the returned fingerprint is what a later store must carry.
 */
export async function lookupPatternScanCache(
  scope: PatternScanCacheScope,
  targets: readonly PatternScanCacheTarget[],
): Promise<PatternScanCacheLookupResult> {
  if (
    targets.length === 0 ||
    targets.length > PATTERN_SCAN_CACHE_LIMITS.maxTargetsPerCall ||
    !isValidScope(scope)
  ) {
    return allMisses(targets);
  }
  try {
    const { invoke } = await getTauriCore();
    const raw = await invoke<{ entries?: unknown }>('pattern_scan_cache_lookup', {
      input: {
        expectedDatabasePath: scope.databasePath,
        basisKey: scope.basisKey,
        rulesetHash: scope.rulesetHash,
        includeCorporateActions: scope.includeCorporateActions,
        targets: targets.map((target) => ({ exchange: target.exchange, symbol: target.symbol })),
      },
    });
    const rawEntries = raw?.entries;
    if (!Array.isArray(rawEntries) || rawEntries.length !== targets.length) {
      return allMisses(targets);
    }
    const entries: PatternScanCacheLookupEntry[] = [];
    let hits = 0;
    for (let index = 0; index < targets.length; index += 1) {
      const target = targets[index]!;
      const item = rawEntries[index] as RawLookupEntry | null;
      // The reply must be in request order; anything else cannot be paired safely.
      if (!item || item.exchange !== target.exchange || item.symbol !== target.symbol) {
        return allMisses(targets);
      }
      const fingerprint =
        typeof item.fingerprint === 'string' && FINGERPRINT_PATTERN.test(item.fingerprint)
          ? item.fingerprint
          : null;
      const results = fingerprint ? parseCachedResults(item.resultsJson) : null;
      if (results) hits += 1;
      entries.push({
        exchange: target.exchange,
        symbol: target.symbol,
        fingerprint,
        results,
        lastBarDate: results && typeof item.lastBarDate === 'string' ? item.lastBarDate : null,
        storedAtUtc: results && typeof item.storedAtUtc === 'string' ? item.storedAtUtc : null,
      });
    }
    return { available: true, entries, hits, misses: targets.length - hits };
  } catch {
    return allMisses(targets);
  }
}

/**
 * Stores freshly scanned result lists. Entries without a valid fingerprint are dropped, and
 * a failure returns `null` instead of throwing.
 */
export async function storePatternScanCache(
  scope: PatternScanCacheScope,
  entries: readonly PatternScanCacheStoreEntry[],
): Promise<PatternScanCacheStoreResult | null> {
  if (!isValidScope(scope)) return null;
  const payload = entries
    .filter((entry) => FINGERPRINT_PATTERN.test(entry.fingerprint))
    .slice(0, PATTERN_SCAN_CACHE_LIMITS.maxTargetsPerCall)
    .map((entry) => ({
      exchange: entry.exchange,
      symbol: entry.symbol,
      fingerprint: entry.fingerprint,
      resultsJson: JSON.stringify(entry.results),
      lastBarDate: entry.lastBarDate ?? null,
    }));
  if (payload.length === 0) return { stored: 0, skippedOversized: 0, rulesetsEvicted: 0 };
  try {
    const { invoke } = await getTauriCore();
    const raw = await invoke<Partial<PatternScanCacheStoreResult>>('pattern_scan_cache_store', {
      input: {
        expectedDatabasePath: scope.databasePath,
        basisKey: scope.basisKey,
        rulesetHash: scope.rulesetHash,
        entries: payload,
      },
    });
    return {
      stored: Number.isInteger(raw?.stored) ? raw.stored! : 0,
      skippedOversized: Number.isInteger(raw?.skippedOversized) ? raw.skippedOversized! : 0,
      rulesetsEvicted: Number.isInteger(raw?.rulesetsEvicted) ? raw.rulesetsEvicted! : 0,
    };
  } catch {
    return null;
  }
}

/** Removes every cached entry for the database. Returns the number removed, or `null` on failure. */
export async function clearPatternScanCache(databasePath: string): Promise<number | null> {
  if (databasePath.trim().length === 0) return null;
  try {
    const { invoke } = await getTauriCore();
    const raw = await invoke<{ removed?: unknown }>('pattern_scan_cache_clear', {
      input: { expectedDatabasePath: databasePath },
    });
    return typeof raw?.removed === 'number' && Number.isInteger(raw.removed) ? raw.removed : 0;
  } catch {
    return null;
  }
}
