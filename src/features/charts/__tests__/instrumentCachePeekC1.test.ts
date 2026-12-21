import { describe, expect, it } from 'vitest';
import type { EodDataResult } from '@/types/desktop';
import { createInstrumentDataCache } from '../chartInstrumentHydrationService';

function result(symbol: string, exchange: string, closes: number[]): EodDataResult {
  return {
    requestedSymbol: symbol,
    requestedExchange: exchange,
    adjusted: false,
    includeDividendAdjustments: false,
    includeRightsAdjustments: false,
    instrument: null,
    bars: closes.map((close, index) => ({
      date: `2026-01-${String(index + 1).padStart(2, '0')}`,
      open: close,
      high: close,
      low: close,
      close,
      volume: 1,
    })) as unknown as EodDataResult['bars'],
    events: [],
  };
}

describe('Smooth UI C1 instrument cache peek', () => {
  it('returns the latest closes for a cached symbol without fetching', () => {
    const cache = createInstrumentDataCache(4);
    cache.write('db', { symbol: 'TCS', exchange: 'NSE' }, result('TCS', 'NSE', [1, 2, 3, 4, 5]));
    expect(cache.peekLatestCloses?.('nse', 'tcs', 3)).toEqual([3, 4, 5]);
  });

  it('returns [] for an uncached symbol or a zero count', () => {
    const cache = createInstrumentDataCache(4);
    cache.write('db', { symbol: 'TCS', exchange: 'NSE' }, result('TCS', 'NSE', [1, 2]));
    expect(cache.peekLatestCloses?.('NSE', 'INFY', 30)).toEqual([]);
    expect(cache.peekLatestCloses?.('BSE', 'TCS', 30)).toEqual([]);
    expect(cache.peekLatestCloses?.('NSE', 'TCS', 0)).toEqual([]);
  });

  it('does not refresh LRU recency (eviction order is unchanged by peeks)', () => {
    const cache = createInstrumentDataCache(2);
    cache.write('db', { symbol: 'A', exchange: 'NSE' }, result('A', 'NSE', [1, 2]));
    cache.write('db', { symbol: 'B', exchange: 'NSE' }, result('B', 'NSE', [3, 4]));
    cache.peekLatestCloses?.('NSE', 'A', 2);
    cache.write('db', { symbol: 'C', exchange: 'NSE' }, result('C', 'NSE', [5, 6]));
    expect(cache.peekLatestCloses?.('NSE', 'A', 2)).toEqual([]);
    expect(cache.peekLatestCloses?.('NSE', 'B', 2)).toEqual([3, 4]);
  });
});
