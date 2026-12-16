import type { OHLCBar } from '@/engine/types';
import type { ScannerChartPriceBasis } from '@/features/scanner/scannerChartPriceBasis';
import type { ScannerResult } from '@/features/scanner/types';
import type { WorkspaceTimeframe } from '@/features/workspace/workspacePersistence';

export const DEFAULT_TOOLBAR_CHART_PATTERN_CACHE_MAX_ENTRIES = 24;

export interface ToolbarChartPatternCacheKeyInput {
  databasePath: string | null;
  exchange: string;
  symbol: string;
  timeframe: WorkspaceTimeframe;
  priceBasis: ScannerChartPriceBasis;
  scannerIds: readonly string[];
  minScore: number;
  /** P1: scan scope (Current setups, or the History window), so modes never share results. */
  scope?: string;
}

interface CachedToolbarPatternEntry {
  sourceBars: readonly OHLCBar[];
  results: ScannerResult[];
}

export interface ToolbarChartPatternCache {
  get(key: string, sourceBars: readonly OHLCBar[]): ScannerResult[] | null;
  set(key: string, sourceBars: readonly OHLCBar[], results: ScannerResult[]): void;
  clear(): void;
  size(): number;
}

export function buildToolbarChartPatternCacheKey(input: ToolbarChartPatternCacheKeyInput): string {
  const normalizedIds = [...new Set(input.scannerIds)].sort().join(',');
  return [
    input.databasePath ?? '',
    input.exchange,
    input.symbol,
    input.timeframe,
    input.priceBasis.adjusted ? '1' : '0',
    input.priceBasis.includeDividendAdjustments ? '1' : '0',
    input.priceBasis.includeRightsAdjustments ? '1' : '0',
    String(input.minScore),
    normalizedIds,
    ...(input.scope ? [input.scope] : []),
  ].join('|');
}

/**
 * Bounded LRU in-memory cache for Auto Chart Patterns navigation.
 *
 * A cache hit requires BOTH a matching context key (database, instrument, timeframe,
 * price basis, selected pattern IDs, score floor) AND exact `sourceBars` array
 * reference identity, so any EOD data reload, quote edit, or corporate-action refresh
 * automatically invalidates the entry with zero risk of stale overlays.
 */
export function createToolbarChartPatternCache(
  maxEntries = DEFAULT_TOOLBAR_CHART_PATTERN_CACHE_MAX_ENTRIES,
): ToolbarChartPatternCache {
  const capacity = Math.max(1, Math.floor(maxEntries));
  const entries = new Map<string, CachedToolbarPatternEntry>();

  return {
    get(key, sourceBars) {
      const existing = entries.get(key);
      if (!existing) return null;
      if (existing.sourceBars !== sourceBars) {
        entries.delete(key);
        return null;
      }
      // Refresh LRU position
      entries.delete(key);
      entries.set(key, existing);
      return existing.results;
    },
    set(key, sourceBars, results) {
      if (entries.has(key)) {
        entries.delete(key);
      }
      entries.set(key, { sourceBars, results });
      while (entries.size > capacity) {
        const oldestKey = entries.keys().next().value;
        if (oldestKey === undefined) break;
        entries.delete(oldestKey);
      }
    },
    clear() {
      entries.clear();
    },
    size() {
      return entries.size;
    },
  };
}
