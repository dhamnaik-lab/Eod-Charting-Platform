import { afterEach, describe, expect, it, vi } from 'vitest';
import { chartDataStatus, type ChartDataStatusInput } from '@/features/intraday/chartDataStatus';
import { followLiveFeed, runningFeedAfter, useRunningFeedStore, type RunningFeed } from '@/features/intraday/liveFeedStore';
import type { LiveFeedOverview, LiveFeedStatus } from '@/platform';

const DATABASE = 'E:\\db\\made-up';
const FEED: RunningFeed = {
  state: 'connected', name: 'Sample feed', symbols: ['NSE:ABC', 'NSE:XYZ'], symbolCount: 2, databasePath: DATABASE,
};
const STATUS = {
  version: 1, state: 'connected', feedName: 'Sample feed', symbols: ['NSE:ABC', 'NSE:XYZ'], symbolCount: 2, saves: 0,
} as unknown as LiveFeedStatus;

function statusOf(part: Partial<ChartDataStatusInput> = {}) {
  return chartDataStatus({
    instrument: { symbol: 'ABC', exchange: 'NSE' },
    timeframe: '5m',
    bars: [{ date: '2026-12-24T10:40:00' }, { date: '2026-12-24T10:45:00' }],
    dailyBars: [{ date: '2026-12-23' }],
    feed: FEED,
    databasePath: DATABASE,
    today: '2026-12-24',
    ...part,
  });
}

describe('UX-03 how fresh the prices of a chart are', () => {
  it.each([
    ['connected', 'Live'], ['delayed', 'Delayed'], ['stale', 'Stale'], ['replaying', 'Replay'],
  ] as const)('says for a feed that is %s: %s', (state, label) => {
    const status = statusOf({ feed: { ...FEED, state } })!;
    expect(status).toMatchObject({ label, newest: '24 Dec 2026 10:45' });
    expect(status.explanation).toContain('Sample feed');
  });

  it.each(['1t', '100t', '30s', '1m', '5m', '7m', '1h', '4h', '10r'])('says it on %s', (timeframe) => {
    expect(statusOf({ timeframe })!.kind).toBe('live');
    expect(statusOf({ timeframe, feed: null })!.kind).toBe('stored');
  });

  it('never calls a replay live', () => {
    expect(statusOf({ feed: { ...FEED, state: 'replaying' } })!.explanation).toContain('not live prices');
  });

  it('says that prices are stored without a feed, for another symbol or exchange, and in another database', () => {
    expect(statusOf({ feed: null })).toMatchObject({ kind: 'stored', label: 'Stored', newest: '24 Dec 2026 10:45' });
    expect(statusOf({ instrument: { symbol: 'OTHER', exchange: 'NSE' } })!.kind).toBe('stored');
    expect(statusOf({ instrument: { symbol: 'ABC', exchange: 'BSE' } })!.kind).toBe('stored');
    expect(statusOf({ databasePath: 'E:\\db\\other' })!.kind).toBe('stored');
  });

  it('does not guess about a symbol that a large feed does not name', () => {
    const feed = { ...FEED, symbolCount: 50 };
    expect(statusOf({ feed })!.kind).toBe('live');
    expect(statusOf({ feed, instrument: { symbol: 'OTHER', exchange: 'NSE' } })).toMatchObject({ kind: 'unknownFeed', label: 'Feed on' });
    expect(statusOf({ feed, instrument: { symbol: 'OTHER', exchange: 'NSE' }, timeframe: 'D' })!.kind).toBe('endOfDay');
  });

  it.each(['D', 'W', 'M', 'Q', 'Y', '3D'])('says end of day on %s, with the newest day', (timeframe) => {
    expect(statusOf({ timeframe, bars: [{ date: '2026-12-01' }] }))
      .toMatchObject({ kind: 'endOfDay', label: 'End of day', newest: '23 Dec 2026' });
  });

  it('says on a daily chart that a feed builds the bar of today', () => {
    expect(statusOf({ timeframe: 'D', dailyBars: [{ date: '2026-12-24' }] })!.kind).toBe('live');
    expect(statusOf({ timeframe: 'D', feed: { ...FEED, state: 'replaying' } })!.kind).toBe('replay');
  });

  it('says nothing without a symbol or without prices', () => {
    expect(statusOf({ instrument: null })).toBeNull();
    expect(statusOf({ bars: [] })).toBeNull();
  });
});

describe('UX-03 the running feed', () => {
  afterEach(() => useRunningFeedStore.setState({ feed: null }));

  it('passes on a change only, and forgets a feed that stopped', () => {
    const first = runningFeedAfter(null, STATUS, DATABASE)!;
    expect(first).toEqual(FEED);
    expect(runningFeedAfter(first, { ...STATUS, saves: 4, lastTradeTimeUs: 5 }, DATABASE)).toBe(first);
    // The feed goes on saving into the database it began with.
    expect(runningFeedAfter(first, { ...STATUS, state: 'stale' }, 'E:\\db\\other')).toEqual({ ...FEED, state: 'stale' });
    expect(runningFeedAfter(first, { ...STATUS, state: 'stopped' }, DATABASE)).toBeNull();
    expect(runningFeedAfter(first, null, DATABASE)).toBeNull();
  });

  function follow(answer: Promise<LiveFeedOverview>) {
    let send: (status: LiveFeedStatus) => void = () => {};
    const stop = vi.fn();
    const stopFollowing = followLiveFeed({
      getLiveFeed: () => answer,
      onLiveFeedStatus: (callback) => { send = callback; return stop; },
    }, () => DATABASE);
    return { send: (status: LiveFeedStatus) => send(status), stop, stopFollowing };
  }
  const settle = async () => { for (let turn = 0; turn < 10; turn += 1) await Promise.resolve(); };

  it('is asked for at the start, and a report counts more than a late answer', async () => {
    follow(Promise.resolve({ version: 1, running: true, feed: STATUS, waitingLogs: 0, waitingLogBytes: 0 }));
    await settle();
    expect(useRunningFeedStore.getState().feed).toEqual(FEED);

    const late = follow(Promise.resolve({ version: 1, running: true, feed: STATUS, waitingLogs: 0, waitingLogBytes: 0 }));
    late.send({ ...STATUS, state: 'stopped' });
    await settle();
    expect(useRunningFeedStore.getState().feed).toBeNull();
    late.stopFollowing();
    expect(late.stop).toHaveBeenCalledTimes(1);
  });

  it('is none when the question fails or the last feed has ended', async () => {
    follow(Promise.reject(new Error('no backend')));
    follow(Promise.resolve({ version: 1, running: false, feed: STATUS, waitingLogs: 0, waitingLogBytes: 0 }));
    await settle();
    expect(useRunningFeedStore.getState().feed).toBeNull();
  });
});
