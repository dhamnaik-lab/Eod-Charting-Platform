import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IntradayScanMatch, IntradayScanReport, LiveScanEnd, LiveScanUpdate } from '@/platform';

// Scanner part 7b: what is kept of the scans while the Scanner window comes and goes.

const MINUTE = 60_000_000;
const RULES = {
  version: 1 as const, timeFrame: '5m' as const, rules: ['intraday_vwap_cross_up'],
  openingRangeMinutes: 15, volumeFactorPercent: 200, volumeAverageBars: 10,
};

function match(symbol: string, bar: number, exchange = 'X'): IntradayScanMatch {
  return {
    exchange, symbol, ruleId: 'intraday_vwap_cross_up', direction: 'bullish', timeFrame: '5m',
    barStartUs: bar * 5 * MINUTE, barEndUs: (bar + 1) * 5 * MINUTE, close: 1, volume: 1, level: 1, volumeRatio: null,
    fromTicks: true, spikeFiltered: false,
  };
}

function update(pass: number, part: Partial<LiveScanUpdate> = {}): LiveScanUpdate {
  return {
    version: 1, pass, first: pass === 1, last: false, saves: pass, timeFrame: '5m',
    exchanges: [{ exchange: 'X', tradingDay: '2026-10-01', lastBarEndUs: 0 }], added: [], withdrawn: [], standing: 0,
    targets: 2, scanned: 2, skipped: [], notEvaluated: [], failed: [], elapsedMs: 1, ...part,
  };
}

type ScanApi = Parameters<typeof import('@/features/scanner/intradayScanStore').connectIntradayScans>[0];

/** The backend, as far as the store sees it. */
function backend() {
  const hear: Record<string, Array<(value: never) => void>> = { progress: [], update: [], end: [], feed: [] };
  const listen = (name: string) => vi.fn((callback: (value: never) => void) => {
    hear[name]!.push(callback);
    return () => undefined;
  });
  const tell = (name: string) => (value: unknown) => hear[name]!.forEach((callback) => callback(value as never));
  const api = {
    runIntradayScan: vi.fn(),
    cancelIntradayScan: vi.fn(async () => ({ stopped: true })),
    startLiveScan: vi.fn(async () => undefined),
    stopLiveScan: vi.fn(async () => ({ stopped: true })),
    getLiveFeed: vi.fn(async () => ({ version: 1, running: false, feed: null, waitingLogs: 0, waitingLogBytes: 0 })),
    onIntradayScanProgress: listen('progress'),
    onLiveScanUpdate: listen('update'),
    onLiveScanEnd: listen('end'),
    onLiveFeedStatus: listen('feed'),
  };
  return {
    api: api as unknown as typeof api & ScanApi,
    tellUpdate: tell('update') as (value: LiveScanUpdate) => void,
    tellEnd: tell('end') as (value: LiveScanEnd) => void,
    tellProgress: tell('progress'),
    tellFeed: tell('feed'),
  };
}

let store: typeof import('@/features/scanner/intradayScanStore');
const live = () => store.useIntradayScanStore.getState().live;
const stored = () => store.useIntradayScanStore.getState().stored;
const rows = () => [...live().rows.values()].map((row) => `${row.match.exchange}:${row.match.symbol}@${row.match.barStartUs / 5 / MINUTE} ${row.state}`);

beforeEach(async () => {
  vi.resetModules();
  store = await import('@/features/scanner/intradayScanStore');
});
afterEach(() => vi.restoreAllMocks());

describe('a live scan', () => {
  it('tells what the day already held from what is new, and what was withdrawn', async () => {
    const { api, tellUpdate, tellEnd } = backend();
    store.connectIntradayScans(api);
    await store.startLiveScan(api, RULES, 'E:\\db');
    expect(live().status).toBe('running');
    tellUpdate(update(1, { added: [match('A', 1), match('B', 2)], standing: 2 }));
    tellUpdate(update(2, { added: [match('A', 3)], standing: 3 }));
    expect(rows()).toEqual(['X:A@1 start', 'X:B@2 start', 'X:A@3 new']);
    tellUpdate(update(3, { withdrawn: [match('B', 2)], standing: 2 }));
    expect(rows()).toEqual(['X:A@1 start', 'X:B@2 withdrawn', 'X:A@3 new']);
    // A match that was withdrawn can come back, and is news then.
    tellUpdate(update(4, { added: [match('B', 2)], standing: 3 }));
    expect(rows()[1]).toBe('X:B@2 new');
    expect(live()).toMatchObject({ incomplete: false, databasePath: 'E:\\db', latest: { pass: 4, last: false } });
    tellUpdate(update(5, { last: true, standing: 3 }));
    tellEnd({ error: null });
    expect(live()).toMatchObject({ status: 'ended', error: null, latest: { last: true } });
    expect(rows()).toHaveLength(3);
  });

  it('starts empty on a new trading day, for the exchange that has one', () => {
    const { api, tellUpdate } = backend();
    store.connectIntradayScans(api);
    const day = (exchange: string, tradingDay: string) => ({ exchange, tradingDay, lastBarEndUs: 0 });
    tellUpdate(update(1, {
      exchanges: [day('X', '2026-10-01'), day('Y', '2026-10-01')], added: [match('A', 1), match('B', 1), match('A', 1, 'Y')], standing: 3,
    }));
    tellUpdate(update(2, { exchanges: [day('X', '2026-10-01')], withdrawn: [match('B', 1)], standing: 2 }));
    // Y was not judged in pass 2. Its day is still known in pass 3.
    tellUpdate(update(3, { exchanges: [day('X', '2026-10-01'), day('Y', '2026-10-02')], added: [match('C', 300, 'Y')], standing: 2 }));
    expect(rows()).toEqual(['X:A@1 start', 'X:B@1 withdrawn', 'Y:C@300 new']);
    tellUpdate(update(4, { exchanges: [day('X', '2026-10-02'), day('Y', '2026-10-02')], standing: 1 }));
    expect(rows()).toEqual(['Y:C@300 new']);
    expect(live().incomplete).toBe(false);
  });

  it('is kept while the window is closed, and listened to only once', async () => {
    const { api, tellUpdate } = backend();
    // The section is shown, the scan starts, and the window is closed: nothing is unsubscribed.
    store.connectIntradayScans(api);
    await store.startLiveScan(api, RULES, null);
    tellUpdate(update(1, { added: [match('A', 1)], standing: 1 }));
    tellUpdate(update(2, { added: [match('B', 2)], standing: 2 }));
    // Opened again.
    store.connectIntradayScans(api);
    tellUpdate(update(3, { added: [match('C', 3)], standing: 3 }));
    expect(rows()).toEqual(['X:A@1 start', 'X:B@2 new', 'X:C@3 new']);
    expect(live().status).toBe('running');
    expect(api.onLiveScanUpdate).toHaveBeenCalledOnce();
    expect(api.onLiveScanEnd).toHaveBeenCalledOnce();
  });

  it('is heard from the start of the app, before the section was shown', async () => {
    const { api, tellUpdate } = backend();
    store.listenToIntradayScans(api);
    // Only the section asks for the feed.
    expect(api.getLiveFeed).not.toHaveBeenCalled();
    await store.startLiveScan(api, RULES, 'E:\\db');
    tellUpdate(update(1, { added: [match('A', 1)], standing: 1 }));
    expect(live()).toMatchObject({ status: 'running', databasePath: 'E:\\db', rules: RULES.rules });
    store.connectIntradayScans(api);
    expect(api.onLiveScanUpdate).toHaveBeenCalledOnce();
    expect(api.getLiveFeed).toHaveBeenCalledOnce();
  });

  it('says when a pass was not heard', () => {
    const { api, tellUpdate } = backend();
    store.connectIntradayScans(api);
    tellUpdate(update(4, { added: [match('C', 3)], standing: 7 }));
    expect(live()).toMatchObject({ incomplete: true, status: 'running' });
  });

  it('keeps the last results until the first pass of the next scan, and when a start is refused', async () => {
    const { api, tellUpdate, tellEnd } = backend();
    store.connectIntradayScans(api);
    await store.startLiveScan(api, RULES, 'E:\\one');
    tellUpdate(update(1, { added: [match('A', 1)], standing: 1 }));
    tellEnd({ error: null });
    api.startLiveScan.mockRejectedValueOnce('Start a live feed or a replay first.');
    await store.startLiveScan(api, RULES, 'E:\\two');
    expect(live()).toMatchObject({ status: 'ended', error: 'Start a live feed or a replay first.', databasePath: 'E:\\one' });
    expect(rows()).toEqual(['X:A@1 start']);
    await store.startLiveScan(api, RULES, 'E:\\two');
    expect(rows()).toEqual(['X:A@1 start']);
    tellUpdate(update(1, { added: [match('B', 1)], standing: 1 }));
    expect(rows()).toEqual(['X:B@1 start']);
    expect(live()).toMatchObject({ error: null, databasePath: 'E:\\two' });
  });

  it('waits for the end after a stop, and shows the error that ended a scan', async () => {
    const { api, tellUpdate, tellEnd } = backend();
    store.connectIntradayScans(api);
    await store.startLiveScan(api, RULES, null);
    await store.stopLiveScan(api);
    expect(live().status).toBe('stopping');
    // A pass that was already on its way does not start it again.
    tellUpdate(update(1));
    expect(live().status).toBe('stopping');
    tellEnd({ error: 'The database is gone.' });
    expect(live()).toMatchObject({ status: 'ended', error: 'The database is gone.' });
    api.stopLiveScan.mockResolvedValueOnce({ stopped: false });
    await store.stopLiveScan(api);
    expect(live().status).toBe('ended');
  });

  it('that ends before its start is answered stays ended', async () => {
    const { api, tellUpdate, tellEnd } = backend();
    store.connectIntradayScans(api);
    api.startLiveScan.mockImplementationOnce(async () => {
      tellUpdate(update(1, { last: true }));
      tellEnd({ error: null });
    });
    await store.startLiveScan(api, RULES, null);
    expect(live().status).toBe('ended');
  });
});

describe('a scan of stored bars', () => {
  const report = (matches: IntradayScanMatch[]) => ({ version: 1, matches, cancelled: false }) as unknown as IntradayScanReport;

  it('goes on without the window, moves its count and keeps the report before until it ends', async () => {
    const { api, tellProgress } = backend();
    store.connectIntradayScans(api);
    let finish!: (value: IntradayScanReport) => void;
    api.runIntradayScan.mockResolvedValueOnce(report([match('A', 1)]));
    await store.runStoredScan(api, RULES, 'E:\\db');
    api.runIntradayScan.mockImplementationOnce(() => new Promise((done) => { finish = done; }));
    const second = store.runStoredScan(api, RULES, 'E:\\db');
    tellProgress({ version: 1, done: 3, total: 9 });
    expect(stored()).toMatchObject({ running: true, progress: { done: 3, total: 9 } });
    expect(stored().report!.matches).toHaveLength(1);
    // A second click does not start another one.
    await store.runStoredScan(api, RULES, 'E:\\db');
    expect(api.runIntradayScan).toHaveBeenCalledTimes(2);
    await store.cancelStoredScan(api);
    expect(stored().stopping).toBe(true);
    finish(report([match('A', 1), match('B', 1)]));
    await second;
    expect(stored()).toMatchObject({ running: false, stopping: false, progress: null, error: null, databasePath: 'E:\\db' });
    expect(stored().report!.matches).toHaveLength(2);
  });

  it('keeps the report before when it fails', async () => {
    const { api } = backend();
    store.connectIntradayScans(api);
    api.runIntradayScan.mockResolvedValueOnce(report([match('A', 1)])).mockRejectedValueOnce('Open a database before scanning.');
    await store.runStoredScan(api, RULES, null);
    await store.runStoredScan(api, RULES, null);
    expect(stored()).toMatchObject({ running: false, error: 'Open a database before scanning.' });
    expect(stored().report!.matches).toHaveLength(1);
  });
});

describe('the feed', () => {
  const status = (state: string, symbolCount = 2, saves = 0) => ({ state, feedName: 'Replay', symbolCount, saves });

  it('is asked for once and then followed, without a change for every tick', async () => {
    const { api, tellFeed } = backend();
    api.getLiveFeed.mockResolvedValueOnce({ version: 1, running: true, feed: status('replaying') } as never);
    store.connectIntradayScans(api);
    await vi.waitFor(() => expect(store.useIntradayScanStore.getState().feed).toEqual(
      { running: true, state: 'replaying', name: 'Replay', symbolCount: 2 }));
    const changed = vi.fn();
    store.useIntradayScanStore.subscribe(changed);
    tellFeed(status('replaying', 2, 1));
    tellFeed(status('replaying', 2, 2));
    expect(changed).not.toHaveBeenCalled();
    tellFeed(status('stopped'));
    expect(store.useIntradayScanStore.getState().feed).toMatchObject({ running: false, state: 'stopped' });
  });

  it('news wins over an older answer', async () => {
    const { api, tellFeed } = backend();
    let answer!: (value: unknown) => void;
    api.getLiveFeed.mockImplementationOnce(() => new Promise((done) => { answer = done as never; }));
    store.connectIntradayScans(api);
    tellFeed(status('replaying'));
    answer({ version: 1, running: false, feed: null });
    await Promise.resolve();
    await Promise.resolve();
    expect(store.useIntradayScanStore.getState().feed).toMatchObject({ running: true });
  });
});
