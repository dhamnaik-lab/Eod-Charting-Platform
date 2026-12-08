import type { DesktopApi, SymbolExchangeFilter } from './types';

/** Exchanges shown before (or instead of) active-database discovery. */
export const DEFAULT_EXCHANGE_IDS: readonly string[] = ['NSE', 'BSE'];

const MAX_EXCHANGE_IDENTIFIER_LENGTH = 16;
const EXCHANGE_IDENTIFIER_PATTERN = /^[A-Z0-9_]+$/;
const INDEX_EXCHANGE_IDS = new Set(['NSE_INDEX', 'BSE_INDEX']);

/**
 * Mirrors the backend exchange identifier contract: uppercase ASCII letters, digits and
 * underscores, at most 16 characters, with '-' treated as the display alias for '_'.
 * `ALL` is a filter value, never a concrete exchange.
 */
export function normalizeExchangeIdentifier(value: string | null | undefined): string | null {
  const normalized = (value ?? '').trim().toUpperCase().replace(/-/g, '_');
  if (
    normalized.length === 0 ||
    normalized.length > MAX_EXCHANGE_IDENTIFIER_LENGTH ||
    normalized === 'ALL' ||
    !EXCHANGE_IDENTIFIER_PATTERN.test(normalized)
  ) {
    return null;
  }
  return normalized;
}

/**
 * Always keeps NSE/BSE selectable, then appends normalized discovered exchanges in source
 * order without duplicates. Empty, malformed and unavailable discovery therefore degrades
 * to the historical Indian-market tabs.
 */
export function mergeExchangeOptions(values: readonly string[] | null | undefined): string[] {
  const merged = [...DEFAULT_EXCHANGE_IDS];
  const seen = new Set(merged);
  for (const value of values ?? []) {
    const exchange = normalizeExchangeIdentifier(value);
    if (exchange && !seen.has(exchange)) {
      seen.add(exchange);
      merged.push(exchange);
    }
  }
  return merged;
}

/**
 * Symbol Browser tabs: NSE/BSE already include their *_INDEX families, so those discovered
 * ids are not duplicated as separate tabs. `all` remains last so the historical tab order is
 * preserved.
 */
export function buildSymbolExchangeFilterOptions(
  values: readonly string[] | null | undefined,
): SymbolExchangeFilter[] {
  return [
    ...mergeExchangeOptions(values).filter((exchange) => !INDEX_EXCHANGE_IDS.has(exchange)),
    'all',
  ];
}

export type ExchangeListSource = Pick<DesktopApi, 'listExchanges'>;

/** Read-only active-database discovery with a deterministic NSE/BSE fallback. */
export async function loadAvailableExchanges(
  api: ExchangeListSource | null | undefined,
): Promise<string[]> {
  if (!api?.listExchanges) {
    return [...DEFAULT_EXCHANGE_IDS];
  }

  try {
    return mergeExchangeOptions(await api.listExchanges());
  } catch {
    return [...DEFAULT_EXCHANGE_IDS];
  }
}
