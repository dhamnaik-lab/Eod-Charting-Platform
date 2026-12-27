import { describe, expect, it } from 'vitest';
import {
  defaultSeriesForExchange,
  describeScope,
  EXCHANGE_SERIES_WARNING,
  EXCHANGE_STOPPED_INCLUDED_WARNING,
  EXCHANGE_STOPPED_WARNING,
  LIST_STUDY_WARNING,
  parseSeriesInput,
  resolveWatchlistTargets,
  scopeWarnings,
  WATCHLIST_SURVIVORSHIP_WARNING,
} from '@/features/backtester/runScope';
import type { Watchlist } from '@/platform';

const list = (id: number, name: string, items: Array<[string, string]>): Watchlist => ({
  id,
  name,
  items: items.map(([exchange, symbol]) => ({ exchange, symbol, name: symbol })),
});

describe('watchlist target resolution', () => {
  it('joins watchlists across NSE and BSE, preserves order, and removes case-insensitive duplicates', () => {
    const watchlists = [
      list(1, 'Core', [['NSE', 'TCS'], ['BSE', '500180'], ['NSE', 'INFY']]),
      list(2, 'Extra', [['nse', 'tcs'], ['BSE', '500325'], ['BSE', '500180']]),
    ];
    expect(resolveWatchlistTargets(watchlists, [1, 2])).toEqual({
      names: ['Core', 'Extra'],
      targets: [
        { exchange: 'NSE', symbol: 'TCS' },
        { exchange: 'BSE', symbol: '500180' },
        { exchange: 'NSE', symbol: 'INFY' },
        { exchange: 'BSE', symbol: '500325' },
      ],
    });
  });
});

describe('exchange defaults and series parsing', () => {
  it('uses the default series of NSE and BSE from exchange profiles (decision E2)', () => {
    expect(defaultSeriesForExchange('NSE')).toEqual(['EQ', 'BE', 'BZ', 'SM', 'ST', 'SZ']);
    expect(defaultSeriesForExchange('BSE')).toEqual(['A', 'B', 'EQ', 'M', 'MT', 'T', 'X', 'XT']);
    expect(defaultSeriesForExchange('UNKNOWN')).toEqual([]);
  });

  it('parses and deduplicates typed series lists', () => {
    expect(parseSeriesInput('eq, be bz, EQ')).toEqual(['EQ', 'BE', 'BZ']);
    expect(parseSeriesInput('  ')).toEqual([]);
  });
});

describe('scope warnings and descriptions (plan section 4.5)', () => {
  it('returns no list warnings for a single-symbol chart run', () => {
    expect(scopeWarnings({ kind: 'chart', target: { exchange: 'NSE', symbol: 'TCS' } })).toEqual([]);
  });

  it('returns the exact required warnings for watchlists and exchange runs', () => {
    expect(scopeWarnings({
      kind: 'watchlists',
      watchlistIds: [1],
      watchlistNames: ['Leaders'],
      targets: [{ exchange: 'NSE', symbol: 'TCS' }],
    })).toEqual([LIST_STUDY_WARNING, WATCHLIST_SURVIVORSHIP_WARNING]);

    expect(scopeWarnings({ kind: 'exchange', exchange: 'NSE', seriesIn: null })).toEqual([
      LIST_STUDY_WARNING,
      EXCHANGE_STOPPED_WARNING,
    ]);

    expect(scopeWarnings({ kind: 'exchange', exchange: 'NSE', seriesIn: ['EQ'] })).toEqual([
      LIST_STUDY_WARNING,
      EXCHANGE_STOPPED_WARNING,
      EXCHANGE_SERIES_WARNING,
    ]);

    expect(scopeWarnings({ kind: 'exchange', exchange: 'NSE', seriesIn: ['EQ'], includeInactive: true })).toEqual([
      LIST_STUDY_WARNING,
      EXCHANGE_STOPPED_INCLUDED_WARNING,
      EXCHANGE_SERIES_WARNING,
    ]);
  });

  it('describes each scope cleanly', () => {
    expect(describeScope({ kind: 'chart', target: { exchange: 'NSE', symbol: 'TCS' } })).toBe('NSE:TCS');
    expect(describeScope({ kind: 'watchlists', watchlistIds: [1], watchlistNames: ['Core', 'Mid'], targets: [] })).toBe('watchlists (Core, Mid)');
    expect(describeScope({ kind: 'exchange', exchange: 'NSE', seriesIn: ['EQ', 'BE'] })).toBe('NSE (EQ, BE)');
    expect(describeScope({ kind: 'exchange', exchange: 'NSE', seriesIn: ['EQ'], includeInactive: true })).toBe('NSE (EQ, including stopped)');
    expect(describeScope({ kind: 'exchange', exchange: 'BSE', seriesIn: null })).toBe('BSE (all series)');
  });
});
