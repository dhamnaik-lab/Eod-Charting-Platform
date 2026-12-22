import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InstrumentSummary } from '@/platform';
import {
  WATCHLIST_QUICK_ADD_DELAY_MS,
  WATCHLIST_QUICK_ADD_LIMIT,
  startWatchlistQuickAddSearch,
} from '../watchlistQuickAddSearch';

const item = (symbol: string) => ({ symbol, exchange: 'NSE' }) as InstrumentSummary;

describe('watchlist "Add symbol" search', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('searches once typing pauses and keeps the best matches', async () => {
    const search = vi.fn(async () => Array.from({ length: 9 }, (_, index) => item(`S${index}`)));
    const onMatches = vi.fn();
    startWatchlistQuickAddSearch(' choicein ', search, onMatches);
    expect(search).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(WATCHLIST_QUICK_ADD_DELAY_MS);
    expect(search).toHaveBeenCalledExactlyOnceWith('choicein');
    expect(onMatches.mock.calls[0][0]).toHaveLength(WATCHLIST_QUICK_ADD_LIMIT);
  });

  it('clears the matches for an empty box without searching', async () => {
    const search = vi.fn(async () => [item('TCS')]);
    const onMatches = vi.fn();
    startWatchlistQuickAddSearch('  ', search, onMatches);
    await vi.advanceTimersByTimeAsync(WATCHLIST_QUICK_ADD_DELAY_MS);
    expect(search).not.toHaveBeenCalled();
    expect(onMatches).toHaveBeenCalledExactlyOnceWith([]);
  });

  it('ignores a slow answer after the text has changed', async () => {
    let answer: (matches: InstrumentSummary[]) => void = () => undefined;
    const onMatches = vi.fn();
    const cancel = startWatchlistQuickAddSearch('T', () => new Promise((done) => { answer = done; }), onMatches);
    await vi.advanceTimersByTimeAsync(WATCHLIST_QUICK_ADD_DELAY_MS);
    cancel();
    answer([item('OLD')]);
    await vi.advanceTimersByTimeAsync(0);
    expect(onMatches).not.toHaveBeenCalled();
  });

  it('shows no matches when the search fails', async () => {
    const onMatches = vi.fn();
    startWatchlistQuickAddSearch('T', async () => { throw new Error('closed'); }, onMatches);
    await vi.advanceTimersByTimeAsync(WATCHLIST_QUICK_ADD_DELAY_MS);
    expect(onMatches).toHaveBeenCalledExactlyOnceWith([]);
  });

  it('is what the Sidebar uses, instead of the Symbols panel list', () => {
    const source = readFileSync(resolve(__dirname, '../../../components/Sidebar.tsx'), 'utf8');
    const start = source.indexOf('const [watchlistQuickAddMatches, setWatchlistQuickAddMatches]');
    expect(start).toBeGreaterThanOrEqual(0);
    const block = source.slice(start, source.indexOf('[activeDatabasePath, watchlistQuickAddQuery]', start));
    expect(block).toContain('startWatchlistQuickAddSearch(');
    expect(block).toContain('searchChartSymbols(activeDatabasePath, query)');
    expect(block).not.toContain('symbolBrowserItems');
  });
});
