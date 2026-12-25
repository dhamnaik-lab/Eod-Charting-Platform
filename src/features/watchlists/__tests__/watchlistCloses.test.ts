import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LatestClosesInput, LatestClosesResult } from '@/types/desktop';
import {
  createWatchlistClosesReader,
  formatWatchlistPrice,
  markDailyClosesChanged,
  useWatchlistClosesStore,
  type WatchlistClosesRequest,
} from '../watchlistCloses';

const rowsOf = (input: LatestClosesInput, close: number): LatestClosesResult => ({
  rows: input.symbols.map((item) => ({ ...item, lastDate: '2026-12-24', closes: [close - 1, close] })),
});

const request = (symbols: string[], over: Partial<WatchlistClosesRequest> = {}): WatchlistClosesRequest => ({
  databasePath: 'C:/data', adjusted: false, includeDividendAdjustments: false, includeRightsAdjustments: false,
  items: symbols.map((symbol) => ({ symbol, exchange: 'XCH' })), ...over,
});

const closeOf = (symbol: string) => useWatchlistClosesStore.getState().rows.get(`XCH:${symbol}`)?.closes.at(-1);

describe('UX-08: closes for the watchlist rows on screen', () => {
  let close = 100;
  const getLatestCloses = vi.fn(async (input: LatestClosesInput) => rowsOf(input, close));
  let reader: ReturnType<typeof createWatchlistClosesReader>;

  beforeEach(() => {
    vi.useFakeTimers();
    close = 100;
    getLatestCloses.mockClear();
    getLatestCloses.mockImplementation(async (input: LatestClosesInput) => rowsOf(input, close));
    useWatchlistClosesStore.setState({ rows: new Map(), revision: 0 });
    reader = createWatchlistClosesReader(() => ({ getLatestCloses }));
  });
  afterEach(() => {
    reader.stop();
    vi.useRealTimers();
  });

  it('reads all rows on screen in one request, and only the new ones after a scroll', async () => {
    reader.want(request(['AAA', 'BBB']));
    reader.want(request(['BBB', 'CCC']));
    await vi.advanceTimersByTimeAsync(100);
    expect(getLatestCloses).toHaveBeenCalledTimes(1);
    expect(getLatestCloses.mock.calls[0][0].symbols.map((item) => item.symbol)).toEqual(['BBB', 'CCC']);
    expect(closeOf('CCC')).toBe(100);

    reader.want(request(['CCC', 'DDD']));
    await vi.advanceTimersByTimeAsync(100);
    expect(getLatestCloses.mock.calls[1][0].symbols.map((item) => item.symbol)).toEqual(['DDD']);
    reader.want(request(['CCC', 'DDD']));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(getLatestCloses).toHaveBeenCalledTimes(2);
  });

  it('reads again after a save, not more than once in three seconds, and keeps the old price until then', async () => {
    reader.want(request(['AAA']));
    await vi.advanceTimersByTimeAsync(100);
    close = 105;
    for (let save = 0; save < 5; save += 1) {
      markDailyClosesChanged();
      reader.want(request(['AAA']));
      await vi.advanceTimersByTimeAsync(400);
    }
    expect(getLatestCloses).toHaveBeenCalledTimes(1);
    expect(closeOf('AAA')).toBe(100);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(getLatestCloses).toHaveBeenCalledTimes(2);
    expect(closeOf('AAA')).toBe(105);
  });

  it('drops the prices of another price mode or database at once', async () => {
    reader.want(request(['AAA']));
    await vi.advanceTimersByTimeAsync(100);
    reader.want(request(['AAA'], { adjusted: true }));
    expect(closeOf('AAA')).toBeUndefined();
    await vi.advanceTimersByTimeAsync(100);
    expect(getLatestCloses.mock.calls[1][0].adjusted).toBe(true);
    reader.want(request(['AAA'], { databasePath: null }));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(closeOf('AAA')).toBeUndefined();
    expect(getLatestCloses).toHaveBeenCalledTimes(2);
  });

  it('does not show an answer that belongs to the price mode before', async () => {
    let answer: (value: LatestClosesResult) => void = () => undefined;
    getLatestCloses.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    reader.want(request(['AAA']));
    await vi.advanceTimersByTimeAsync(100);
    reader.want(request(['AAA'], { adjusted: true }));
    answer({ rows: [{ symbol: 'AAA', exchange: 'XCH', lastDate: '2026-12-24', closes: [1, 2] }] });
    await vi.advanceTimersByTimeAsync(10);
    expect(closeOf('AAA')).toBeUndefined();
    await vi.advanceTimersByTimeAsync(100);
    expect(closeOf('AAA')).toBe(100);
  });

  it('does not ask again and again after a failed read', async () => {
    getLatestCloses.mockRejectedValueOnce(new Error('busy'));
    reader.want(request(['AAA']));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(getLatestCloses).toHaveBeenCalledTimes(1);
    markDailyClosesChanged();
    reader.want(request(['AAA']));
    await vi.advanceTimersByTimeAsync(100);
    expect(closeOf('AAA')).toBe(100);
  });

  it('writes a price without a currency sign', () => {
    expect(formatWatchlistPrice(1234.5, 'XCH')).toBe('1,234.50');
    expect(formatWatchlistPrice(0.0312, 'XCH')).toBe('0.0312');
    expect(formatWatchlistPrice(12_345_678.9, 'XCH')).toBe('12,345,679');
    expect(formatWatchlistPrice(Number.NaN, 'XCH')).toBe('');
    expect(formatWatchlistPrice(undefined, 'XCH')).toBe('');
  });
});
