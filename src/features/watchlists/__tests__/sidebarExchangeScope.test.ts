import { describe, expect, it } from 'vitest';
import type { InstrumentSummary } from '@/platform';
import { useChartStore } from '@/store/chartStore';
import {
  buildInitialSelectedSeriesFilters,
  countSymbolsByExchange,
  createDefaultSeriesPreferences,
  exchangeMatchesFilter,
  formatSymbolBrowserCount,
  getDefaultSeriesFiltersForExchange,
  normalizeSeriesPreferences,
  normalizeSidebarExchangeList,
  normalizeSidebarExchangeOption,
  orderSymbolBrowserItems,
  resolveActiveSidebarExchangeFilter,
  resolveSelectedSeriesFiltersForExchange,
} from '../sidebarExchangeScope';

function makeItem(symbol: string, exchange: string, series = ''): InstrumentSummary {
  return {
    symbol,
    exchange,
    series,
  };
}

describe('sidebarExchangeScope and chartStore defaults', () => {
  it('initializes chartStore symbol filters to market-agnostic all defaults', () => {
    const initial = useChartStore.getInitialState();
    expect(initial.symbolExchangeFilter).toBe('all');
    expect(initial.symbolSeriesFilter).toBe('all');
  });

  it('normalizes dynamic exchange lists without injecting ghost NSE/BSE tabs', () => {
    expect(normalizeSidebarExchangeList(['CRYPTO'])).toEqual(['CRYPTO']);
    expect(normalizeSidebarExchangeList(['nasdaq', 'NASDAQ_INDEX', 'all', ''])).toEqual(['NASDAQ']);
    expect(normalizeSidebarExchangeList([])).toEqual([]);

    expect(resolveActiveSidebarExchangeFilter('NSE', ['CRYPTO'])).toBe('all');
    expect(resolveActiveSidebarExchangeFilter('NSE', ['NSE', 'BSE'])).toBe('NSE');
    expect(resolveActiveSidebarExchangeFilter('NASDAQ_INDEX', ['NASDAQ'])).toBe('NASDAQ');
    expect(resolveActiveSidebarExchangeFilter('all', ['CRYPTO'])).toBe('all');
  });

  it('groups *_INDEX suffixes generically under their parent exchange family', () => {
    expect(normalizeSidebarExchangeOption('NSE_INDEX')).toBe('NSE');
    expect(normalizeSidebarExchangeOption('BSE_INDEX')).toBe('BSE');
    expect(normalizeSidebarExchangeOption('NASDAQ_INDEX')).toBe('NASDAQ');
    expect(normalizeSidebarExchangeOption('NASDAQ-INDEX')).toBe('NASDAQ');
    expect(normalizeSidebarExchangeOption('CRYPTO')).toBe('CRYPTO');
    expect(normalizeSidebarExchangeOption('ALL')).toBeNull();
    expect(normalizeSidebarExchangeOption('_INDEX')).toBe('_INDEX');

    expect(exchangeMatchesFilter('NSE_INDEX', 'NSE')).toBe(true);
    expect(exchangeMatchesFilter('BSE_INDEX', 'BSE')).toBe(true);
    expect(exchangeMatchesFilter('NASDAQ_INDEX', 'NASDAQ')).toBe(true);
    expect(exchangeMatchesFilter('CRYPTO', 'NASDAQ')).toBe(false);
    expect(exchangeMatchesFilter('CRYPTO', 'all')).toBe(true);
  });

  it('counts, formats, and orders symbols dynamically without hardcoded NSE/BSE fallbacks', () => {
    const emptyCounts = countSymbolsByExchange([]);
    expect(emptyCounts).toEqual({ total: 0, byExchange: {} });
    expect(formatSymbolBrowserCount(emptyCounts, 'all', ['CRYPTO'])).toBe('0 symbols');
    expect(formatSymbolBrowserCount(emptyCounts, 'all', [])).toBe('0 symbols');

    const cryptoItems = [makeItem('ETH', 'CRYPTO'), makeItem('BTC', 'CRYPTO')];
    const cryptoCounts = countSymbolsByExchange(cryptoItems);
    expect(cryptoCounts).toEqual({ total: 2, byExchange: { CRYPTO: 2 } });
    expect(formatSymbolBrowserCount(cryptoCounts, 'all', ['CRYPTO'])).toBe('CRYPTO 2');
    expect(formatSymbolBrowserCount(cryptoCounts, 'CRYPTO', ['CRYPTO'])).toBe('2 CRYPTO rows');

    const mixedItems = [
      makeItem('MSFT', 'NASDAQ'),
      makeItem('NDX', 'NASDAQ_INDEX'),
      makeItem('RELIANCE', 'NSE'),
      makeItem('NIFTY', 'NSE_INDEX'),
      makeItem('ETH', 'CRYPTO'),
      makeItem('TCS', 'BSE'),
    ];
    const mixedCounts = countSymbolsByExchange(mixedItems);
    expect(mixedCounts).toEqual({
      total: 6,
      byExchange: { NASDAQ: 2, NSE: 2, CRYPTO: 1, BSE: 1 },
    });
    expect(formatSymbolBrowserCount(mixedCounts, 'all', ['CRYPTO', 'NASDAQ', 'NSE'])).toBe(
      'CRYPTO 1 | NASDAQ 2 | NSE 2 | BSE 1',
    );

    const ordered = orderSymbolBrowserItems(mixedItems, 'all', ['CRYPTO', 'NASDAQ']);
    expect(ordered.map((item) => `${item.exchange}:${item.symbol}`)).toEqual([
      'CRYPTO:ETH',
      'NASDAQ:MSFT',
      'NASDAQ_INDEX:NDX',
      'BSE:TCS',
      'NSE:RELIANCE',
      'NSE_INDEX:NIFTY',
    ]);

    expect(orderSymbolBrowserItems(cryptoItems, 'CRYPTO', ['CRYPTO'])).toBe(cryptoItems);
  });

  it('derives default series filters from ExchangeProfile and handles legacy localStorage cleanly', () => {
    expect(getDefaultSeriesFiltersForExchange('NSE')).toEqual(['BE', 'BZ', 'EQ', 'SM', 'ST', 'SZ']);
    expect(getDefaultSeriesFiltersForExchange('BSE')).toEqual(['A', 'B', 'EQ', 'M', 'MT', 'T', 'X', 'XT']);
    expect(getDefaultSeriesFiltersForExchange('CRYPTO')).toEqual([]);
    expect(getDefaultSeriesFiltersForExchange('NASDAQ')).toEqual([]);
    expect(getDefaultSeriesFiltersForExchange('all')).toEqual([]);

    const freshPrefs = createDefaultSeriesPreferences();
    expect(freshPrefs.defaultSelectedSeriesByExchange).toEqual({ all: [] });
    expect(resolveSelectedSeriesFiltersForExchange({}, freshPrefs, 'NSE')).toEqual([
      'BE',
      'BZ',
      'EQ',
      'SM',
      'ST',
      'SZ',
    ]);
    expect(resolveSelectedSeriesFiltersForExchange({}, freshPrefs, 'BSE')).toEqual([
      'A',
      'B',
      'EQ',
      'M',
      'MT',
      'T',
      'X',
      'XT',
    ]);
    expect(resolveSelectedSeriesFiltersForExchange({}, freshPrefs, 'CRYPTO')).toEqual([]);

    // Explicit Clear ([]) stays empty instead of falling back to profile defaults.
    expect(resolveSelectedSeriesFiltersForExchange({ NSE: [] }, freshPrefs, 'NSE')).toEqual([]);

    // Legacy persisted preferences with arbitrary or malformed entries normalize cleanly.
    const normalized = normalizeSeriesPreferences({
      visibleSeriesByExchange: {
        NSE: ['eq', 'be'],
        CRYPTO: ['SPOT'],
        BAD: 'not-an-array' as unknown as string[],
      },
      defaultSelectedSeriesByExchange: {
        NSE: ['eq'],
      },
      selectedSeriesByExchange: {
        CRYPTO: [],
      },
    });
    expect(normalized.visibleSeriesByExchange).toEqual({
      NSE: ['BE', 'EQ'],
      CRYPTO: ['SPOT'],
    });
    expect(normalized.defaultSelectedSeriesByExchange).toEqual({
      all: [],
      NSE: ['EQ'],
    });
    expect(buildInitialSelectedSeriesFilters(normalized)).toEqual({
      all: [],
      NSE: ['EQ'],
      CRYPTO: [],
    });

    // Null/non-object payloads never throw.
    expect(normalizeSeriesPreferences(null)).toEqual(createDefaultSeriesPreferences());
  });
});
