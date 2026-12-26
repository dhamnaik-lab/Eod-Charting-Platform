import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LatestClosesInput, LatestClosesResult } from '@/types/desktop';
import {
  createWatchlistClosesReader,
  formatWatchlistDate,
  formatWatchlistPrice,
  markDailyClosesChanged,
  pickWatchlistCloses,
  selectNewestDate,
  staleWatchlistDate,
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
    useWatchlistClosesStore.setState({ rows: new Map(), revision: 0, newestDates: new Map() });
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

  it('UX-22: keeps the newest day of each exchange that the read gives, and drops it with the prices', async () => {
    getLatestCloses.mockImplementation(async (input: LatestClosesInput) => ({
      rows: input.symbols.map((item) => ({ ...item, lastDate: item.symbol === 'OLD' ? '2026-03-12' : '2026-12-24', closes: [1, 2] })),
      newestDates: [{ exchange: 'xch', date: '2026-12-24' }],
    }));
    reader.want(request(['OLD', 'NEW']));
    await vi.advanceTimersByTimeAsync(100);
    // The count of data changes goes with the request, so the newest days are worked out once for each.
    expect(getLatestCloses.mock.calls[0][0].dataRevision).toBe(0);
    const state = useWatchlistClosesStore.getState();
    expect(selectNewestDate(state, ' xch ')).toBe('2026-12-24');
    expect(selectNewestDate(state, 'OTHER')).toBeNull();
    const dateOf = (symbol: string) => state.rows.get(`XCH:${symbol}`)?.lastDate;
    expect(staleWatchlistDate(dateOf('OLD'), selectNewestDate(state, 'XCH'))).toBe('2026-03-12');
    expect(staleWatchlistDate(dateOf('NEW'), selectNewestDate(state, 'XCH'))).toBeNull();

    // The same days again do not replace the map, so no row draws again for it.
    const before = useWatchlistClosesStore.getState().newestDates;
    markDailyClosesChanged();
    reader.want(request(['OLD', 'NEW']));
    await vi.advanceTimersByTimeAsync(4_000);
    expect(getLatestCloses.mock.calls[1][0].dataRevision).toBe(1);
    expect(useWatchlistClosesStore.getState().newestDates).toBe(before);

    reader.want(request(['OLD'], { databasePath: 'C:/other' }));
    expect(selectNewestDate(useWatchlistClosesStore.getState(), 'XCH')).toBeNull();
  });

  it('UX-22: a price is old only when both days are known and its day is the earlier one', () => {
    expect(staleWatchlistDate('2026-03-12', '2026-12-24')).toBe('2026-03-12');
    expect(staleWatchlistDate('2026-12-24', '2026-12-24')).toBeNull();
    // A feed can hold a later day than the stored files; that is not old.
    expect(staleWatchlistDate('2026-12-25', '2026-12-24')).toBeNull();
    // The newest day is not known: the row is shown as today.
    expect(staleWatchlistDate('2026-03-12', null)).toBeNull();
    expect(staleWatchlistDate('2026-03-12', undefined)).toBeNull();
    expect(staleWatchlistDate(null, '2026-12-24')).toBeNull();
    expect(staleWatchlistDate('12 Mar 2026', '2026-12-24')).toBeNull();
  });

  it('UX-22: a chart in a hidden tab that still has the bars from before an import does not make its row old', () => {
    const hiddenTab = { closes: [99, 100], lastDate: '2026-12-23' };
    const stored = { closes: [100, 105], lastDate: '2026-12-24', revision: 1 };
    const shown = pickWatchlistCloses(hiddenTab, stored);
    // The price, the change, the sparkline and the day are all those of the stored prices.
    expect(shown).toBe(stored);
    expect(staleWatchlistDate(shown.lastDate, '2026-12-24')).toBeNull();

    // A symbol that is really old says so, with a chart open or without.
    const old = { closes: [9, 10], lastDate: '2026-03-12' };
    expect(staleWatchlistDate(pickWatchlistCloses(old, { ...old, revision: 1 }).lastDate, '2026-12-24')).toBe('2026-03-12');
    expect(staleWatchlistDate(pickWatchlistCloses({ closes: [], lastDate: null }, { ...old, revision: 1 }).lastDate, '2026-12-24'))
      .toBe('2026-03-12');
  });

  it('UX-22: the closes of an open chart stay when the stored ones are not later', () => {
    const loaded = { closes: [99, 100], lastDate: '2026-12-24' };
    const read = (lastDate: string | null, closes = [1, 2]) => ({ closes, lastDate, revision: 1 });
    expect(pickWatchlistCloses(loaded, read('2026-12-24'))).toBe(loaded);
    expect(pickWatchlistCloses(loaded, read('2026-12-23'))).toBe(loaded);
    expect(pickWatchlistCloses(loaded, read(null))).toBe(loaded);
    expect(pickWatchlistCloses(loaded, undefined)).toBe(loaded);
    expect(pickWatchlistCloses({ closes: [99, 100], lastDate: null }, read('2026-12-24')).closes).toEqual([99, 100]);
    // One close draws no line and gives no change, so the stored ones are taken, as before.
    expect(pickWatchlistCloses({ closes: [100], lastDate: '2026-12-24' }, read('2026-12-23')).closes).toEqual([1, 2]);
    expect(pickWatchlistCloses({ closes: [100], lastDate: '2026-12-24' }, undefined)).toEqual({ closes: [100], lastDate: null });
  });

  it('UX-22: writes the day short for the row and in full for the tooltip', () => {
    expect(formatWatchlistDate('2026-03-12')).toBe('12 Mar 26');
    expect(formatWatchlistDate('2026-03-12', true)).toBe('12 Mar 2026');
    expect(formatWatchlistDate('2026-12-01')).toBe('1 Dec 26');
    expect(formatWatchlistDate('not a day')).toBe('not a day');
    expect(`Last price is from ${formatWatchlistDate('2026-03-12', true)}.`).toBe('Last price is from 12 Mar 2026.');
  });

  it('writes a price without a currency sign', () => {
    expect(formatWatchlistPrice(1234.5, 'XCH')).toBe('1,234.50');
    expect(formatWatchlistPrice(0.0312, 'XCH')).toBe('0.0312');
    expect(formatWatchlistPrice(12_345_678.9, 'XCH')).toBe('12,345,679');
    expect(formatWatchlistPrice(Number.NaN, 'XCH')).toBe('');
    expect(formatWatchlistPrice(undefined, 'XCH')).toBe('');
  });
});
