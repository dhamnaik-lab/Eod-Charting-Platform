import type { InstrumentSummary, SymbolExchangeFilter } from '@/platform';
import { resolveExchangeProfile } from '@/plugins/exchangeProfiles';

export interface SymbolExchangeCounts {
  total: number;
  byExchange: Record<string, number>;
}

export interface SymbolSeriesPreferences {
  visibleSeriesByExchange: Partial<Record<SymbolExchangeFilter, string[]>>;
  defaultSelectedSeriesByExchange: Partial<Record<SymbolExchangeFilter, string[]>>;
  selectedSeriesByExchange?: Partial<Record<SymbolExchangeFilter, string[]>>;
}

export interface SymbolSeriesSettingsDraft {
  visibleSeriesByExchange: Record<SymbolExchangeFilter, string[]>;
  defaultSelectedSeriesByExchange: Record<SymbolExchangeFilter, string[]>;
}

const INDEX_SUFFIX = '_INDEX';

export function normalizeSidebarExchangeOption(raw: string): string | null {
  const normalized = raw.trim().toUpperCase().replace(/-/g, '_');
  if (!normalized || normalized === 'ALL') {
    return null;
  }
  if (normalized.endsWith(INDEX_SUFFIX) && normalized.length > INDEX_SUFFIX.length) {
    return normalized.slice(0, -INDEX_SUFFIX.length);
  }
  return normalized;
}

export function normalizeSidebarExchangeList(exchanges: readonly string[] | null | undefined): string[] {
  if (!exchanges || exchanges.length === 0) {
    return [];
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of exchanges) {
    const normalized = normalizeSidebarExchangeOption(raw);
    if (normalized && !seen.has(normalized)) {
      seen.add(normalized);
      result.push(normalized);
    }
  }
  return result;
}

export function resolveActiveSidebarExchangeFilter(
  currentFilter: SymbolExchangeFilter,
  availableExchanges: readonly string[],
): SymbolExchangeFilter {
  if (currentFilter === 'all') {
    return 'all';
  }
  const normalizedCurrent = normalizeSidebarExchangeOption(currentFilter);
  if (normalizedCurrent && availableExchanges.includes(normalizedCurrent)) {
    return normalizedCurrent as SymbolExchangeFilter;
  }
  return 'all';
}

export function exchangeMatchesFilter(exchange: string, exchangeFilter: SymbolExchangeFilter): boolean {
  if (exchangeFilter === 'all') {
    return true;
  }
  const normalizedExchange = normalizeSidebarExchangeOption(exchange);
  const normalizedFilter = normalizeSidebarExchangeOption(exchangeFilter);
  if (!normalizedExchange || !normalizedFilter) {
    return false;
  }
  return normalizedExchange === normalizedFilter;
}

export function filterSymbolBrowserItemsByExchange(
  items: InstrumentSummary[],
  exchangeFilter: SymbolExchangeFilter,
): InstrumentSummary[] {
  if (exchangeFilter === 'all') {
    return items;
  }
  return items.filter((item) => exchangeMatchesFilter(item.exchange, exchangeFilter));
}

export function normalizeSeriesValue(series: string | null | undefined): string {
  const trimmed = series?.trim();
  return trimmed ? trimmed.toUpperCase() : 'NO_SERIES';
}

export function compareSeriesValues(left: string, right: string): number {
  if (left === 'NO_SERIES') {
    return 1;
  }
  if (right === 'NO_SERIES') {
    return -1;
  }
  return left.localeCompare(right);
}

export function normalizeSeriesList(values: readonly string[]): string[] {
  return Array.from(new Set(values.map((value) => normalizeSeriesValue(value)).filter(Boolean))).sort(compareSeriesValues);
}

export function getDefaultSeriesFiltersForExchange(exchange: SymbolExchangeFilter): string[] {
  if (exchange === 'all') {
    return [];
  }
  const normalized = normalizeSidebarExchangeOption(exchange);
  if (!normalized) {
    return [];
  }
  const profile = resolveExchangeProfile(normalized);
  return normalizeSeriesList(profile.defaultSeriesFilters ?? []);
}

export function createDefaultSeriesPreferences(
  exchanges: readonly SymbolExchangeFilter[] = [],
): SymbolSeriesPreferences {
  const defaultSelectedSeriesByExchange: Partial<Record<SymbolExchangeFilter, string[]>> = {
    all: [],
  };
  for (const exchange of exchanges) {
    if (exchange === 'all') {
      defaultSelectedSeriesByExchange.all = [];
      continue;
    }
    const normalized = normalizeSidebarExchangeOption(exchange);
    if (normalized) {
      defaultSelectedSeriesByExchange[normalized as SymbolExchangeFilter] =
        getDefaultSeriesFiltersForExchange(normalized);
    }
  }
  return {
    visibleSeriesByExchange: {},
    defaultSelectedSeriesByExchange,
  };
}

export function normalizeSeriesRecord(
  value: Partial<Record<SymbolExchangeFilter, string[]>> | undefined,
  fallback: Partial<Record<SymbolExchangeFilter, string[]>>,
): Partial<Record<SymbolExchangeFilter, string[]>> {
  const safeValue = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const next: Partial<Record<SymbolExchangeFilter, string[]>> = {};
  const keys = new Set<SymbolExchangeFilter>([
    ...(Object.keys(fallback) as SymbolExchangeFilter[]),
    ...(Object.keys(safeValue) as SymbolExchangeFilter[]),
  ]);
  keys.forEach((exchange) => {
    const candidate = safeValue[exchange];
    const fallbackValues = fallback[exchange];
    const rawValues = Array.isArray(candidate) ? candidate : Array.isArray(fallbackValues) ? fallbackValues : null;
    if (rawValues) {
      next[exchange] = normalizeSeriesList(rawValues);
    }
  });
  return next;
}

export function normalizeSeriesPreferences(
  value: Partial<SymbolSeriesPreferences> | null | undefined,
): SymbolSeriesPreferences {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return createDefaultSeriesPreferences();
  }
  return {
    visibleSeriesByExchange: normalizeSeriesRecord(value.visibleSeriesByExchange, {}),
    defaultSelectedSeriesByExchange: normalizeSeriesRecord(value.defaultSelectedSeriesByExchange, { all: [] }),
    selectedSeriesByExchange: value.selectedSeriesByExchange
      ? normalizeSeriesRecord(value.selectedSeriesByExchange, {})
      : undefined,
  };
}

export function buildInitialSelectedSeriesFilters(
  preferences: SymbolSeriesPreferences,
): Record<SymbolExchangeFilter, string[]> {
  const selected = preferences.selectedSeriesByExchange;
  const result: Record<SymbolExchangeFilter, string[]> = {
    all: normalizeSeriesList(selected?.all ?? preferences.defaultSelectedSeriesByExchange.all ?? []),
  };
  const extraKeys = new Set<SymbolExchangeFilter>([
    ...(Object.keys(preferences.defaultSelectedSeriesByExchange) as SymbolExchangeFilter[]),
    ...(Object.keys(selected ?? {}) as SymbolExchangeFilter[]),
  ]);
  extraKeys.forEach((exchange) => {
    if (!(exchange in result)) {
      result[exchange] = normalizeSeriesList(
        selected?.[exchange] ?? preferences.defaultSelectedSeriesByExchange[exchange] ?? [],
      );
    }
  });
  return result;
}

export function resolveSelectedSeriesFiltersForExchange(
  selectedByExchange: Partial<Record<SymbolExchangeFilter, string[]>>,
  preferences: SymbolSeriesPreferences,
  exchange: SymbolExchangeFilter,
): string[] {
  if (Object.prototype.hasOwnProperty.call(selectedByExchange, exchange)) {
    return selectedByExchange[exchange] ?? [];
  }
  if (Object.prototype.hasOwnProperty.call(preferences.defaultSelectedSeriesByExchange, exchange)) {
    return preferences.defaultSelectedSeriesByExchange[exchange] ?? [];
  }
  return getDefaultSeriesFiltersForExchange(exchange);
}

export function collectSeriesForExchange(items: InstrumentSummary[], exchange: SymbolExchangeFilter): string[] {
  const values = new Set<string>();
  filterSymbolBrowserItemsByExchange(items, exchange).forEach((item) => {
    values.add(normalizeSeriesValue(item.series));
  });
  getDefaultSeriesFiltersForExchange(exchange).forEach((series) => values.add(series));
  return Array.from(values).sort(compareSeriesValues);
}

export function buildDraftVisibleSeries(
  preferences: SymbolSeriesPreferences,
  items: InstrumentSummary[],
  exchange: SymbolExchangeFilter,
): string[] {
  const knownSeries = collectSeriesForExchange(items, exchange);
  const configured = preferences.visibleSeriesByExchange[exchange];
  if (configured && configured.length > 0) {
    return normalizeSeriesList([
      ...configured,
      ...(preferences.defaultSelectedSeriesByExchange[exchange] ?? []),
      ...knownSeries,
    ]);
  }
  return knownSeries;
}

export function buildDraftDefaultSeries(
  preferences: SymbolSeriesPreferences,
  exchange: SymbolExchangeFilter,
): string[] {
  const defaults =
    preferences.defaultSelectedSeriesByExchange[exchange] ??
    getDefaultSeriesFiltersForExchange(exchange);
  return normalizeSeriesList(defaults);
}

export function createSeriesSettingsDraft(
  preferences: SymbolSeriesPreferences,
  items: InstrumentSummary[],
  exchanges: readonly SymbolExchangeFilter[] = ['all'],
): SymbolSeriesSettingsDraft {
  const visibleSeriesByExchange: Record<SymbolExchangeFilter, string[]> = {
    all: buildDraftVisibleSeries(preferences, items, 'all'),
  };
  const defaultSelectedSeriesByExchange: Record<SymbolExchangeFilter, string[]> = {
    all: buildDraftDefaultSeries(preferences, 'all'),
  };
  exchanges.forEach((exchange) => {
    visibleSeriesByExchange[exchange] = buildDraftVisibleSeries(preferences, items, exchange);
    defaultSelectedSeriesByExchange[exchange] = buildDraftDefaultSeries(preferences, exchange);
  });
  return {
    visibleSeriesByExchange,
    defaultSelectedSeriesByExchange,
  };
}

export function countSymbolsByExchange(items: InstrumentSummary[]): SymbolExchangeCounts {
  return items.reduce<SymbolExchangeCounts>(
    (counts, item) => {
      const bucket = normalizeSidebarExchangeOption(item.exchange) ?? item.exchange.trim().toUpperCase();
      counts.byExchange[bucket] = (counts.byExchange[bucket] ?? 0) + 1;
      counts.total += 1;
      return counts;
    },
    { total: 0, byExchange: {} },
  );
}

function buildExchangeOrderMap(orderedExchanges: readonly string[]): Map<string, number> {
  const order = new Map<string, number>();
  orderedExchanges.forEach((exchange) => {
    const normalized = normalizeSidebarExchangeOption(exchange);
    if (normalized && !order.has(normalized)) {
      order.set(normalized, order.size);
    }
  });
  return order;
}

export function formatSymbolBrowserCount(
  counts: SymbolExchangeCounts,
  exchangeFilter: SymbolExchangeFilter,
  orderedExchanges: readonly string[] = [],
): string {
  if (exchangeFilter === 'all') {
    const orderMap = buildExchangeOrderMap(orderedExchanges);
    const entries = Object.entries(counts.byExchange)
      .filter(([, count]) => count > 0)
      .sort(([left], [right]) => {
        const leftOrder = orderMap.get(left);
        const rightOrder = orderMap.get(right);
        if (leftOrder !== undefined && rightOrder !== undefined) {
          return leftOrder - rightOrder;
        }
        if (leftOrder !== undefined) {
          return -1;
        }
        if (rightOrder !== undefined) {
          return 1;
        }
        return left.localeCompare(right);
      });
    if (entries.length === 0) {
      return '0 symbols';
    }
    return entries.map(([exchange, count]) => `${exchange} ${count.toLocaleString()}`).join(' | ');
  }
  return `${counts.total.toLocaleString()} ${exchangeFilter} rows`;
}

export function orderSymbolBrowserItems(
  items: InstrumentSummary[],
  exchangeFilter: SymbolExchangeFilter,
  orderedExchanges: readonly string[] = [],
): InstrumentSummary[] {
  if (exchangeFilter !== 'all') {
    return items;
  }

  const orderMap = buildExchangeOrderMap(orderedExchanges);
  return [...items].sort((left, right) => {
    const leftFamily = normalizeSidebarExchangeOption(left.exchange) ?? left.exchange.trim().toUpperCase();
    const rightFamily = normalizeSidebarExchangeOption(right.exchange) ?? right.exchange.trim().toUpperCase();
    const leftOrder = orderMap.get(leftFamily);
    const rightOrder = orderMap.get(rightFamily);
    if (leftOrder !== undefined && rightOrder !== undefined && leftOrder !== rightOrder) {
      return leftOrder - rightOrder;
    }
    if (leftOrder !== undefined && rightOrder === undefined) {
      return -1;
    }
    if (leftOrder === undefined && rightOrder !== undefined) {
      return 1;
    }
    const familyCompare = leftFamily.localeCompare(rightFamily);
    if (familyCompare !== 0) {
      return familyCompare;
    }
    const exchangeCompare = left.exchange.localeCompare(right.exchange);
    if (exchangeCompare !== 0) {
      return exchangeCompare;
    }
    return left.symbol.localeCompare(right.symbol);
  });
}
