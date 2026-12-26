import { describe, expect, it } from 'vitest';
import type { EodDataResult } from '@/types/desktop';
import { createInstrumentDataCache } from '../chartInstrumentHydrationService';

const RAW = { adjusted: false, includeDividendAdjustments: false, includeRightsAdjustments: false };
const ADJUSTED = { ...RAW, adjusted: true };

function result(symbol: string, exchange: string, closes: number[], mode = RAW): EodDataResult {
  return {
    requestedSymbol: symbol,
    requestedExchange: exchange,
    ...mode,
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
    expect(cache.peekLatestCloses?.('nse', 'tcs', 3, RAW)).toEqual([3, 4, 5]);
  });

  it('UX-22: gives the day of the last close it would give', () => {
    const cache = createInstrumentDataCache(4);
    cache.write('db', { symbol: 'TCS', exchange: 'NSE' }, result('TCS', 'NSE', [1, 2, 3]));
    expect(cache.peekLatestBarDate?.('nse', 'tcs', RAW)).toBe('2026-01-03');
    expect(cache.peekLatestBarDate?.('NSE', 'TCS', ADJUSTED)).toBeNull();
    expect(cache.peekLatestBarDate?.('NSE', 'INFY', RAW)).toBeNull();
  });

  it('returns [] for an uncached symbol or a zero count', () => {
    const cache = createInstrumentDataCache(4);
    cache.write('db', { symbol: 'TCS', exchange: 'NSE' }, result('TCS', 'NSE', [1, 2]));
    expect(cache.peekLatestCloses?.('NSE', 'INFY', 30, RAW)).toEqual([]);
    expect(cache.peekLatestCloses?.('BSE', 'TCS', 30, RAW)).toEqual([]);
    expect(cache.peekLatestCloses?.('NSE', 'TCS', 0, RAW)).toEqual([]);
  });

  it('returns only closes loaded in the wanted price mode, whichever was cached last', () => {
    const cache = createInstrumentDataCache(4);
    cache.write('db', { symbol: 'SPLIT', exchange: 'NSE' }, result('SPLIT', 'NSE', [1000, 505]));
    expect(cache.peekLatestCloses?.('NSE', 'SPLIT', 30, ADJUSTED)).toEqual([]);
    cache.write('db', { symbol: 'SPLIT', exchange: 'NSE' }, result('SPLIT', 'NSE', [500, 505], ADJUSTED));
    expect(cache.peekLatestCloses?.('NSE', 'SPLIT', 30, ADJUSTED)).toEqual([500, 505]);
    expect(cache.peekLatestCloses?.('NSE', 'SPLIT', 30, RAW)).toEqual([1000, 505]);
    expect(cache.peekLatestCloses?.('NSE', 'SPLIT', 30, { ...ADJUSTED, includeDividendAdjustments: true })).toEqual([]);
    expect(cache.peekLatestCloses?.('NSE', 'SPLIT', 30, { ...RAW, includeDividendAdjustments: true })).toEqual([1000, 505]);
  });

  it('does not refresh LRU recency (eviction order is unchanged by peeks)', () => {
    const cache = createInstrumentDataCache(2);
    cache.write('db', { symbol: 'A', exchange: 'NSE' }, result('A', 'NSE', [1, 2]));
    cache.write('db', { symbol: 'B', exchange: 'NSE' }, result('B', 'NSE', [3, 4]));
    cache.peekLatestCloses?.('NSE', 'A', 2, RAW);
    cache.write('db', { symbol: 'C', exchange: 'NSE' }, result('C', 'NSE', [5, 6]));
    expect(cache.peekLatestCloses?.('NSE', 'A', 2, RAW)).toEqual([]);
    expect(cache.peekLatestCloses?.('NSE', 'B', 2, RAW)).toEqual([3, 4]);
  });
});
