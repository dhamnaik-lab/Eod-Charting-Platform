import { getDesktopApi, type InstrumentSummary } from '@/platform';
import type { SymbolExchangeFilter, SymbolSeriesFilter } from '@/types/desktop';

const SYMBOL_EXCHANGE_PREFIX_PATTERN = /^([A-Za-z][A-Za-z0-9_-]{0,15})\s*:\s*/;

export interface SymbolBrowserStatePatch {
  symbolBrowserItems: InstrumentSummary[];
  symbolBrowserLoadedDatabasePath: string | null;
  isSymbolBrowserLoading: boolean;
}

export interface SymbolBrowserLoadResult {
  requestedDatabasePath: string;
  state: SymbolBrowserStatePatch;
}

export function buildEmptySearchResultsState(): Pick<{ searchResults: InstrumentSummary[] }, 'searchResults'> {
  return { searchResults: [] };
}

export function buildEmptySymbolBrowserState(): SymbolBrowserStatePatch {
  return {
    symbolBrowserItems: [],
    symbolBrowserLoadedDatabasePath: null,
    isSymbolBrowserLoading: false,
  };
}

export async function searchChartSymbols(
  activeDatabasePath: string | null,
  query: string,
  exchange?: string | null,
  seriesValues?: string[],
): Promise<InstrumentSummary[]> {
  const api = getDesktopApi();
  if (!api || !activeDatabasePath) {
    return [];
  }

  return api.searchSymbols({
    query,
    exchange: exchange && exchange.trim().toLowerCase() !== 'all' ? exchange.trim() : null,
    seriesValues: seriesValues && seriesValues.length > 0 ? seriesValues : undefined,
    includeIntradayOnly: true,
  });
}

export async function loadSymbolBrowserState(
  activeDatabasePath: string | null,
  query: string,
  exchangeFilter: SymbolExchangeFilter,
  seriesValues?: string[],
  seriesFilter: SymbolSeriesFilter = 'all',
): Promise<SymbolBrowserLoadResult | null> {
  const api = getDesktopApi();
  if (!api || !activeDatabasePath) {
    return null;
  }

  const parsedQuery = parseSymbolBrowserQuery(query, exchangeFilter);
  const symbolBrowserItems = await api.listSymbols({
    query: parsedQuery.query,
    exchange: parsedQuery.exchangeFilter === 'all' ? null : parsedQuery.exchangeFilter,
    limit: 50000,
    seriesFilter,
    seriesValues: seriesValues && seriesValues.length > 0 ? seriesValues : undefined,
    includeInactive: true,
    includeIntradayOnly: true,
  });

  return {
    requestedDatabasePath: activeDatabasePath,
    state: {
      symbolBrowserItems,
      symbolBrowserLoadedDatabasePath: activeDatabasePath,
      isSymbolBrowserLoading: false,
    },
  };
}

export function parseSymbolBrowserQuery(
  query: string,
  exchangeFilter: SymbolExchangeFilter,
): { query: string; exchangeFilter: SymbolExchangeFilter } {
  const match = query.match(SYMBOL_EXCHANGE_PREFIX_PATTERN);
  if (!match) {
    return { query, exchangeFilter };
  }

  return {
    query: query.slice(match[0].length).trimStart(),
    exchangeFilter: match[1].toUpperCase().replace(/-/g, '_'),
  };
}
