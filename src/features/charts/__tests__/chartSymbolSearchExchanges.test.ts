import { describe, expect, it } from 'vitest';

import { parseSymbolBrowserQuery } from '../chartSymbolSearchService';

describe('chart symbol search exchange prefixes', () => {
  it('keeps the historical NSE/BSE prefix behavior', () => {
    expect(parseSymbolBrowserQuery('NSE: INFY', 'all')).toEqual({
      query: 'INFY',
      exchangeFilter: 'NSE',
    });
    expect(parseSymbolBrowserQuery('bse:500209', 'NSE')).toEqual({
      query: '500209',
      exchangeFilter: 'BSE',
    });
  });

  it('discovers non-Indian exchange prefixes from active-database exchanges', () => {
    expect(parseSymbolBrowserQuery('NASDAQ: AAPL', 'all')).toEqual({
      query: 'AAPL',
      exchangeFilter: 'NASDAQ',
    });
    expect(parseSymbolBrowserQuery('crypto-spot: BTC', 'NSE')).toEqual({
      query: 'BTC',
      exchangeFilter: 'CRYPTO_SPOT',
    });
  });

  it('leaves plain queries and filter-only values untouched', () => {
    expect(parseSymbolBrowserQuery('RELIANCE', 'NSE')).toEqual({
      query: 'RELIANCE',
      exchangeFilter: 'NSE',
    });
    expect(parseSymbolBrowserQuery('ALL: INFY', 'all')).toEqual({
      query: 'ALL: INFY',
      exchangeFilter: 'all',
    });
  });
});
