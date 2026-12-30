import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { dispatchMenuCommand } from '@/features/app/menuCommandRouter';
import { chartClockInUse, resetIntradayViewSettings } from '@/features/intraday/intradayViewSettings';
import { useRunningFeedStore, type RunningFeed } from '@/features/intraday/liveFeedStore';
import { neutralIntradaySettings } from '@/features/intraday/intradaySettings';
import { intradaySettingsToValues } from '@/features/intraday/intradaySettingsValues';
import type {
  BrokerFeedStatus,
  BrokerOverview,
  BrokerRow,
  DataSourceOverview,
  LiveFeedStatus,
  Watchlist,
} from '@/platform';
import { getUiStoreState } from '@/store/uiStore';
import { DatabaseSettingsContent } from '../DatabaseSettingsDialog';
import {
  changeSavingHours,
  changeTimeZone,
  chooseDataSource,
  connectDataSource,
  followDataSource,
  followLiveWatchlist,
  readDataSource,
  saveAllPricesToday,
  useDataSourceStore,
  type DataSourceApi,
} from '../dataSourceStore';
import { DataSourceStatusItem } from '../DataSourceStatus';
import {
  FEED_ELSEWHERE_AMBER,
  databaseNameOf,
  dataSourceStatus,
  dataSourceToneColors,
  savingHoursRows,
  typedHours,
  typedMinute,
} from '../dataSourceTexts';
import { isSymbolOfFeed } from '../firstPrices';

const LIVE_DB = { path: 'E:\\Data\\Live One', name: 'Live One' };
const OTHER_DB = { path: 'E:\\Data\\Test Copy', name: 'Test Copy' };
const LOCAL: DataSourceOverview = {
  database: LIVE_DB, broker: null, brokerName: null, watchlist: null, confirmed: true, feedDatabase: null,
  savingHours: {}, timeZoneMinutes: null,
};
const CHOSEN: DataSourceOverview = {
  ...LOCAL, broker: 'sample', brokerName: 'Sample broker', watchlist: { id: 3, name: 'My Live' },
};
const BROKER: BrokerRow = {
  id: 'sample',
  manifest: {
    id: 'sample', name: 'Sample broker', version: '1.1.0', publisher: 'Tests', contractVersion: 1,
    offers: ['symbols', 'livePrices'],
  },
  fingerprint: 'ab'.repeat(32), enabled: true, problem: null, login: 'saved', watchlist: null, maxSymbols: 10,
  utcOffsetMinutes: null, tradingHours: [],
};
const INDIAN: BrokerRow = {
  ...BROKER,
  utcOffsetMinutes: 330,
  tradingHours: [
    { exchange: 'NSE', startMinute: 555, endMinute: 945 },
    { exchange: 'BSE', startMinute: 555, endMinute: 960 },
  ],
};
const ONLY_SYMBOLS: BrokerRow = {
  ...BROKER, id: 'names', manifest: { ...BROKER.manifest!, id: 'names', name: 'Only names', offers: ['symbols'] },
};
const OVERVIEW: BrokerOverview = {
  on: true, savesLogins: true, brokers: [BROKER, ONLY_SYMBOLS], liveBroker: null, feed: null,
};
const FEED: BrokerFeedStatus = {
  broker: 'sample', name: 'Sample broker', phase: 'connected', retryInSeconds: null, problem: null,
  symbolCount: 2, maxSymbols: 10, unknownCount: 0, unknown: [], removedCount: 0, removed: [],
  pricesLeftOut: 0, pricesRefused: 0, tradingHours: [], pricesOutsideHours: 0, savesAllToday: false, wrongLines: 0, sendsVolume: true, symbolsWithoutVolume: 0,
  volumeFell: 0, reconnects: 0, failures: 0, notes: [], loginNotSaved: null,
};
const LIVE: LiveFeedStatus = {
  version: 1, state: 'connected', feedName: 'Sample broker', symbolCount: 2, symbols: ['NSE:ABC', 'NSE:XYZ'],
  lastTradeTimeUs: new Date(2026, 11, 28, 11, 42, 7).getTime() * 1000, tradesReceived: 40, tradesLogged: 40,
  tradesJoined: 30, tradesStored: 30, tradesRecovered: 0, tradesRepeated: 0, tradesLate: 0, tradesRefused: 0,
  firstRefusal: null, gaps: 0, openGaps: 0, progressDone: 0, progressTotal: 0, saves: 1, saveNote: null,
  endNote: null, failed: false,
};
const item = (symbol: string) => ({ symbol, exchange: 'NSE' }) as Watchlist['items'][number];
const WATCHLISTS: Watchlist[] = [
  { id: 3, name: 'My Live', items: [item('ABC'), item('XYZ')] },
  { id: 4, name: 'Large', items: Array.from({ length: 12 }, (_, index) => item(`S${index}`)) },
  { id: 5, name: 'Empty', items: [] },
];
const RUNNING: RunningFeed = {
  state: 'connected', name: 'Sample broker', symbols: ['NSE:ABC'], symbolCount: 1, databasePath: LIVE_DB.path,
};

const nothing = () => {};
const draw = (
  source: DataSourceOverview | null,
  brokers: Partial<BrokerOverview> = {},
  live: LiveFeedStatus | null = null,
  busy = false,
) =>
  renderToStaticMarkup(
    <DatabaseSettingsContent
      source={source}
      brokers={{ ...OVERVIEW, ...brokers }}
      watchlists={WATCHLISTS}
      live={live}
      busy={busy}
      error={null}
      note=""
      onChoose={nothing}
      onConnect={nothing}
      onDisconnect={nothing}
      onSaveAllToday={nothing}
      onHours={nothing}
      onTimeZone={nothing}
      onLogIn={nothing}
      onOpenBrokers={nothing}
      onOpenSymbolManager={nothing}
      onOpenIntradaySettings={nothing}
    />,
  );
const tag = (markup: string, pattern: string) => new RegExp(pattern).exec(markup)?.[0] ?? 'not there';
const button = (markup: string, label: string) => tag(markup, `<button[^>]*>${label}</button>`);
const select = (markup: string, label: string) => tag(markup, `<select[^>]*aria-label="${label}"[^>]*>`);

describe('Database Settings', () => {
  it('names the database, and a local one needs no broker', () => {
    const markup = draw(LOCAL);
    expect(markup).toContain('>Live One</strong>');
    expect(markup).toContain('<option value="" selected="">Local (no live prices)</option>');
    expect(markup).toContain('>Sample broker</option>');
    // A broker without live prices is no data source.
    expect(markup).not.toContain('Only names');
    expect(markup).toContain('gets no live prices');
    expect(button(markup, 'Connect')).toBe('not there');
    expect(select(markup, 'Watchlist of the live symbols')).toBe('not there');
    expect(draw(LOCAL, { brokers: [] })).toContain('Add a broker…');
    expect(draw({ ...LOCAL, database: null })).toContain('No database is open.');
  });

  it('connects only with a watchlist that fits', () => {
    const ready = draw(CHOSEN);
    expect(ready).toContain('<span>2 of 10 allowed</span>');
    expect(button(ready, 'Connect')).not.toContain('disabled');
    expect(button(ready, 'Disconnect')).toContain('disabled');

    for (const [watchlist, text] of [
      [null, 'Pick a watchlist…'],
      [{ id: 4, name: 'Large' }, 'Pick one with at most 10 symbols.'],
      [{ id: 5, name: 'Empty' }, 'This watchlist has no symbols.'],
      [{ id: 3, name: 'Old name' }, '“Old name” is not there any more.'],
    ] as const) {
      const markup = draw({ ...CHOSEN, watchlist });
      expect(markup).toContain(text);
      expect(button(markup, 'Connect')).toContain('disabled');
    }
    expect(button(draw(CHOSEN, {}, null, true), 'Connect')).toContain('disabled');
  });

  it('asks before a copied database is used', () => {
    const markup = draw({ ...CHOSEN, confirmed: false });
    expect(markup).toContain('This database was copied or moved.');
    expect(button(markup, 'Yes, use Sample broker here')).not.toContain('disabled');
    expect(button(markup, 'No, make it local')).not.toContain('disabled');
    expect(button(markup, 'Connect')).toContain('disabled');
  });

  it('shows a connected broker, and changes nothing meanwhile', () => {
    const markup = draw({ ...CHOSEN, feedDatabase: LIVE_DB }, { feed: FEED }, LIVE);
    expect(markup).toContain('Connected · last price 11:42:07');
    expect(markup).toContain('Live prices are saved into this database.');
    expect(select(markup, 'Data source')).toContain('disabled');
    expect(select(markup, 'Watchlist of the live symbols')).toContain('disabled');
    expect(button(markup, 'Connect')).toContain('disabled');
    expect(button(markup, 'Disconnect')).not.toContain('disabled');
    expect(button(markup, 'Log in…')).toContain('disabled');

    const unknown = draw(
      { ...CHOSEN, feedDatabase: LIVE_DB },
      { feed: { ...FEED, unknownCount: 8, unknown: ['NSE:AAA', 'NSE:BBB'] } },
    );
    expect(unknown).toContain('NSE:AAA, NSE:BBB and 6 more');

    const ended = draw(CHOSEN, { feed: { ...FEED, phase: 'ended', problem: 'The login has ended.' } });
    expect(ended).toContain('The login has ended.');
    expect(button(ended, 'Connect')).not.toContain('disabled');
  });

  it('offers to save a special session', () => {
    const here = { ...CHOSEN, feedDatabase: LIVE_DB };
    expect(button(draw(here, { feed: FEED }, LIVE), 'Save today’s prices anyway')).toBe('not there');
    const outside = draw(here, { feed: { ...FEED, pricesOutsideHours: 212 } }, LIVE);
    expect(outside).toContain('212 prices outside today’s trading hours were left out.');
    expect(button(outside, 'Save today’s prices anyway')).not.toContain('disabled');
    const saving = draw(here, { feed: { ...FEED, pricesOutsideHours: 212, savesAllToday: true } }, LIVE);
    expect(saving).toContain('Every price of today is saved now');
    expect(button(saving, 'Save today’s prices anyway')).toBe('not there');
    // Nothing is offered after Disconnect.
    const ended = draw(CHOSEN, { feed: { ...FEED, phase: 'ended', pricesOutsideHours: 212, savesAllToday: true } });
    expect(ended).not.toContain('is saved now');
    expect(button(ended, 'Save today’s prices anyway')).toBe('not there');
  });

  it('has the hours beside each exchange, also while connected and after Disconnect', () => {
    const field = (markup: string, label: string) =>
      /value="([^"]*)"/.exec(tag(markup, `<input[^>]*aria-label="${label}"[^>]*>`))?.[1];
    const zoned = { ...CHOSEN, timeZoneMinutes: 330 };
    for (const source of [zoned, { ...zoned, feedDatabase: LIVE_DB }]) {
      const markup = draw(source, { brokers: [INDIAN], feed: source.feedDatabase ? FEED : null }, LIVE);
      expect([field(markup, 'NSE from'), field(markup, 'NSE to')]).toEqual(['09:15', '15:45']);
      expect(tag(markup, '<input[^>]*aria-label="NSE to"[^>]*>')).not.toContain('disabled');
      // No line for an exchange that has no live symbol.
      expect(markup).not.toContain('aria-label="BSE from"');
      expect(markup).not.toContain('>changed<');
      expect(markup).not.toContain('on the clock of');
    }
    const typed = draw({ ...zoned, savingHours: { NSE: { startMinute: 555, endMinute: 990 } } }, { brokers: [INDIAN] });
    expect(field(typed, 'NSE to')).toBe('16:30');
    expect(button(typed, 'Use 09:15 to 15:45')).not.toBe('not there');
    // Its program has not run yet.
    const unknown = draw(CHOSEN);
    expect(field(unknown, 'NSE from')).toBe('');
    expect(unknown).toContain('Sample broker fills in its hours after Log in or Connect.');
    expect(draw(LOCAL)).not.toContain('Save prices');
    expect(tag(draw({ ...zoned, confirmed: false }, { brokers: [INDIAN] }), '<input[^>]*aria-label="NSE to"[^>]*>')).toContain('disabled');
  });

  it('has one time zone, that of the broker unless another was chosen', () => {
    const zone = 'Time zone of the database';
    const same = draw({ ...CHOSEN, timeZoneMinutes: 330 }, { brokers: [INDIAN] });
    expect(select(same, zone)).not.toContain('disabled');
    expect(same).toContain('<option value="330" selected="">India (UTC+05:30)</option>');
    expect(same).toContain('as Sample broker');
    // The hours stay on the clock of the broker, so no price is lost.
    const other = draw({ ...CHOSEN, timeZoneMinutes: 0 }, { brokers: [INDIAN] });
    expect(other).toContain('<option value="0" selected="">UTC</option>');
    expect(button(other, 'Use India \\(UTC\\+05:30\\)')).not.toBe('not there');
    expect(other).toContain('These hours are on the clock of Sample broker, India (UTC+05:30).');
    expect(draw(CHOSEN)).toContain('Sample broker fills it in');
    expect(select(draw(LOCAL), zone)).toBe('not there');
  });

  it('names the other database that gets the prices', () => {
    for (const source of [LOCAL, CHOSEN]) {
      const markup = draw({ ...source, feedDatabase: OTHER_DB }, { feed: FEED }, LIVE);
      expect(markup).toContain('saves into another database: Test Copy.');
      expect(markup).not.toContain('Connected · last price');
      expect(button(markup, 'Disconnect')).not.toContain('disabled');
      expect(select(markup, 'Data source')).not.toContain('disabled');
    }
    expect(button(draw({ ...CHOSEN, feedDatabase: OTHER_DB }, { feed: FEED }), 'Connect')).toContain('disabled');
    const replay = draw({ ...CHOSEN, feedDatabase: OTHER_DB });
    expect(replay).toContain('A replay is running and saves into another database: Test Copy.');
    expect(button(replay, 'Connect')).toContain('disabled');
  });

  it('says when the broker is missing or cannot be used', () => {
    const missing = draw({ ...CHOSEN, brokerName: null }, { brokers: [] });
    expect(missing).toContain('sample (not installed)');
    expect(button(missing, 'Connect')).toContain('disabled');
    const changed = draw(CHOSEN, { brokers: [{ ...BROKER, problem: 'Its files have changed.' }] });
    expect(changed).toContain('Its files have changed.');
    expect(button(changed, 'Connect')).toContain('disabled');
    // One that was switched off in an earlier version is usable.
    const off = draw(CHOSEN, { on: false, brokers: [{ ...BROKER, enabled: false }] });
    expect(button(off, 'Connect')).not.toContain('disabled');
  });

  it('is opened by the menu', () => {
    dispatchMenuCommand('menu:openDatabaseSettings', undefined, {} as never);
    expect(getUiStoreState().databaseSettingsDialog.open).toBe(true);
  });
});

describe('the status bar', () => {
  it('says nothing for a local database', () => {
    expect(dataSourceStatus(null, null)).toBeNull();
    expect(dataSourceStatus(LOCAL, null)).toBeNull();
    expect(dataSourceStatus(CHOSEN, null)?.text).toBe('Sample broker: not connected');
    expect(dataSourceStatus({ ...CHOSEN, brokerName: null }, null)?.text).toBe('sample: not connected');
  });

  it('always names the database of a feed', () => {
    const here = dataSourceStatus({ ...CHOSEN, feedDatabase: LIVE_DB }, RUNNING);
    expect(here).toMatchObject({ text: 'Sample broker: connected > Live One', tone: 'good', running: true });
    const elsewhere = dataSourceStatus({ ...LOCAL, feedDatabase: OTHER_DB }, RUNNING);
    expect(elsewhere).toMatchObject({
      text: 'Sample broker: connected, saving into Test Copy (not open)', tone: 'elsewhere', running: true,
    });
    expect(elsewhere?.explanation).toContain('This is not the open database.');
    expect(elsewhere?.explanation).toContain('The feed goes on until Disconnect.');
    // Before the answer of the app is there.
    expect(dataSourceStatus(null, RUNNING)?.text).toBe('Sample broker: connected > Live One');
    expect(dataSourceStatus(null, { ...RUNNING, state: 'stale' })?.tone).toBe('bad');
    expect(databaseNameOf('/home/me/Live/')).toBe('Live');
  });

  it('keeps the colour of a fault for a feed that is not well, also when it saves elsewhere', () => {
    const source = { ...LOCAL, feedDatabase: OTHER_DB };
    expect(dataSourceStatus(source, { ...RUNNING, state: 'delayed' })).toMatchObject({
      text: 'Sample broker: delayed, saving into Test Copy (not open)', tone: 'warning',
    });
    expect(dataSourceStatus(source, { ...RUNNING, state: 'stale' })?.tone).toBe('bad');
  });

  it('gives a feed that saves elsewhere an amber of its own, not the warning colour of the theme', () => {
    const amber = dataSourceToneColors('elsewhere');
    expect(amber).toEqual({
      dot: FEED_ELSEWHERE_AMBER, text: 'var(--text)', background: 'rgba(245, 158, 11, 0.22)', border: 'rgba(217, 119, 6, 0.75)',
    });
    expect(FEED_ELSEWHERE_AMBER).toBe('#f59e0b');
    expect(JSON.stringify(amber)).not.toMatch(/yellow-text|red-text/);
    const others = { good: 'var(--green-text)', warning: 'var(--yellow-text)', bad: 'var(--red-text)', quiet: 'var(--text-dim)' } as const;
    for (const [tone, color] of Object.entries(others)) {
      expect(dataSourceToneColors(tone as keyof typeof others), tone).toEqual({
        dot: color, text: color, background: 'transparent', border: 'transparent',
      });
    }
  });

  it('draws that amber and the words in the status bar', () => {
    const item = (source: DataSourceOverview) =>
      renderToStaticMarkup(<DataSourceStatusItem status={dataSourceStatus(source, RUNNING)!} loading="" open={false} />);
    const elsewhere = item({ ...LOCAL, feedDatabase: OTHER_DB });
    expect(elsewhere).toContain('data-tone="elsewhere"');
    expect(elsewhere).toContain('Sample broker: connected, saving into Test Copy (not open)');
    expect(elsewhere).toContain('background:rgba(245, 158, 11, 0.22)');
    expect(elsewhere).toContain('border:1px solid rgba(217, 119, 6, 0.75)');
    expect(elsewhere).toContain('color:var(--text)');
    expect(elsewhere).not.toContain('var(--yellow-text)');
    expect(elsewhere).toContain('This is not the open database. The feed goes on until Disconnect.');

    const here = item({ ...CHOSEN, feedDatabase: LIVE_DB });
    expect(here).toContain('data-tone="good"');
    expect(here).toContain('Sample broker: connected &gt; Live One');
    expect(here).toContain('background:transparent');
    expect(here).toContain('color:var(--green-text)');
  });
});

describe('the data source store', () => {
  const makeApi = (source: DataSourceOverview = CHOSEN) => ({
    getDataSource: vi.fn(async () => source),
    setDataSource: vi.fn(async () => source),
    connectDataSource: vi.fn(async () => ({}) as never),
    saveAllPricesToday: vi.fn(async () => undefined),
    disconnectBroker: vi.fn(async () => undefined),
    getBrokers: vi.fn(async () => OVERVIEW),
    renewLiveSymbols: vi.fn(async () => true),
    setSavingHours: vi.fn(async () => source),
    setDatabaseTimeZone: vi.fn(async (): Promise<string | null> => null),
    getIntradaySettings: vi.fn(async () => ({
      version: 1 as const, exchange: null, source: 'database' as const, exchangesWithOwnSettings: [],
      pcUtcOffsetMinutes: 330,
      settings: intradaySettingsToValues(neutralIntradaySettings(source.timeZoneMinutes ?? 0)),
    })),
  }) satisfies DataSourceApi;

  beforeEach(() => {
    useDataSourceStore.setState({ source: null, brokers: null, busy: false, error: null, note: '' });
    useRunningFeedStore.setState({ feed: null });
  });

  it('sends the database that the user saw along', async () => {
    const api = makeApi();
    await readDataSource(api);
    expect(await connectDataSource(api)).toBe(true);
    expect(api.connectDataSource).toHaveBeenCalledWith(LIVE_DB.path);
    expect(await saveAllPricesToday(api)).toBe(true);
    expect(api.saveAllPricesToday).toHaveBeenCalledWith(LIVE_DB.path);
    await chooseDataSource(api, null, null);
    expect(api.setDataSource).toHaveBeenCalledWith({ databasePath: LIVE_DB.path, broker: null, watchlist: null });
  });

  it('keeps typed hours, and the charts follow the time zone of a database with a broker', async () => {
    resetIntradayViewSettings();
    const api = makeApi({ ...CHOSEN, timeZoneMinutes: 345 });
    await readDataSource(api);
    const hours = { startMinute: 555, endMinute: 990 };
    expect(await changeSavingHours(api, 'NSE', hours)).toBe(true);
    expect(api.setSavingHours).toHaveBeenCalledWith({ databasePath: LIVE_DB.path, exchange: 'NSE', hours });
    api.setDatabaseTimeZone.mockResolvedValueOnce('A file is in use.');
    expect(await changeTimeZone(api, 345)).toBe(true);
    expect(api.setDatabaseTimeZone).toHaveBeenCalledWith(LIVE_DB.path, 345);
    expect(useDataSourceStore.getState().note).toContain('A file is in use.');
    expect(chartClockInUse(null)).toEqual({ kind: 'offset', minutes: 345 });
    // Without a chosen zone, and in a local database, the clock is as before.
    for (const source of [CHOSEN, { ...LOCAL, timeZoneMinutes: 345 }]) {
      await readDataSource(makeApi(source));
      expect(chartClockInUse(null)).toEqual({ kind: 'pcLocal' });
    }
  });

  it('keeps hours that were typed while the broker connects', async () => {
    const api = makeApi();
    await readDataSource(api);
    let connected = nothing;
    api.connectDataSource.mockImplementationOnce(() => new Promise((resolve) => { connected = () => resolve({} as never); }));
    const connecting = connectDataSource(api);
    const hours = { startMinute: 555, endMinute: 990 };
    const both = [changeSavingHours(api, 'NSE', hours), changeSavingHours(api, 'BSE', null)];
    await Promise.resolve();
    expect(api.setSavingHours).not.toHaveBeenCalled();
    connected();
    expect(await connecting).toBe(true);
    expect(await Promise.all(both)).toEqual([true, true]);
    expect(api.setSavingHours).toHaveBeenCalledTimes(2);
  });

  it('keeps the reason when something did not work, and does one thing at a time', async () => {
    const api = makeApi();
    expect(await connectDataSource(api)).toBe(false);
    expect(useDataSourceStore.getState().error).toBe('Open a database first.');
    expect(api.connectDataSource).not.toHaveBeenCalled();
    api.connectDataSource.mockRejectedValueOnce('Choose Log in… first.');
    expect(await connectDataSource(api)).toBe(false);
    expect(useDataSourceStore.getState()).toMatchObject({ error: 'Choose Log in… first.', busy: false });
    const first = connectDataSource(api);
    expect(await connectDataSource(api)).toBe(false);
    expect(await first).toBe(true);
    expect(api.connectDataSource).toHaveBeenCalledTimes(2);
  });

  it('lets an older answer not replace a newer one', async () => {
    const api = makeApi();
    let answerFirst: (source: DataSourceOverview) => void = nothing;
    api.getDataSource.mockImplementationOnce(() => new Promise((resolve) => { answerFirst = resolve; }));
    const first = readDataSource(api);
    await readDataSource(api);
    answerFirst(LOCAL);
    await first;
    expect(useDataSourceStore.getState().source).toEqual(CHOSEN);
  });

  it('reads again for another database and when a feed changes, until it is stopped', async () => {
    const api = makeApi();
    let path: string | null = LIVE_DB.path;
    let changed = nothing;
    const stop = followDataSource(api, {
      path: () => path,
      subscribe: (listener) => {
        changed = listener;
        return () => { changed = nothing; };
      },
    });
    await vi.waitFor(() => expect(useDataSourceStore.getState().source).toEqual(CHOSEN));
    changed();
    expect(api.getDataSource).toHaveBeenCalledTimes(1);
    path = OTHER_DB.path;
    changed();
    // What belonged to the first database is not shown for the second.
    expect(useDataSourceStore.getState().source).toBeNull();
    useRunningFeedStore.setState({ feed: RUNNING });
    expect(api.getDataSource).toHaveBeenCalledTimes(3);
    stop();
    useRunningFeedStore.setState({ feed: null });
    expect(api.getDataSource).toHaveBeenCalledTimes(3);
  });
});

describe('the live watchlist while a broker is connected', () => {
  it('is followed: several changes are one, and nothing is done without a connection', async () => {
    vi.useFakeTimers();
    try {
      const here = { ...CHOSEN, feedDatabase: LIVE_DB };
      const renew = vi.fn(async () => true);
      const api = {
        getDataSource: async () => here, getBrokers: async () => ({ ...OVERVIEW, feed: FEED }), renewLiveSymbols: renew,
      } as unknown as DataSourceApi;
      let lists = WATCHLISTS;
      let changed = nothing;
      const failed = vi.fn();
      useDataSourceStore.setState({ source: CHOSEN, brokers: OVERVIEW, busy: false, error: null, note: '' });
      const stop = followLiveWatchlist(api, {
        watchlists: () => lists,
        subscribe: (listener) => { changed = listener; return () => { changed = nothing; }; },
      }, failed);
      const put = (...symbols: string[]) => {
        lists = [{ id: 3, name: 'My Live', items: symbols.map(item) }, ...WATCHLISTS.slice(1)];
        changed();
      };
      put('ABC');
      await vi.advanceTimersByTimeAsync(5_000);
      expect(renew).not.toHaveBeenCalled();

      useDataSourceStore.setState({ source: here, brokers: { ...OVERVIEW, feed: FEED } });
      await vi.advanceTimersByTimeAsync(5_000);
      expect(renew).toHaveBeenCalledTimes(1);
      put('ABC', 'NEW');
      put('ABC', 'NEW', 'OTHER');
      // Another order is no change, and another list neither.
      put('OTHER', 'NEW', 'ABC');
      await vi.advanceTimersByTimeAsync(5_000);
      expect(renew).toHaveBeenCalledTimes(2);
      expect(renew).toHaveBeenLastCalledWith(LIVE_DB.path, false);

      renew.mockRejectedValueOnce('Too many symbols.');
      put('ABC');
      await vi.advanceTimersByTimeAsync(5_000);
      expect(failed).toHaveBeenCalledWith('Too many symbols.');
      stop();
      put('LAST');
      await vi.advanceTimersByTimeAsync(5_000);
      expect(renew).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('typed hours', () => {
  const NSE = { startMinute: 555, endMinute: 945 };
  const [row] = savingHoursRows(['NSE', 'NSE'], {}, INDIAN.tradingHours);

  it('are read as people write them', () => {
    for (const text of ['9:15', '09:15', '0915', ' 9.15 ']) expect(typedMinute(text)).toBe(555);
    for (const text of ['', '9', '24:00', '09:60', '9-15', 'nine']) expect(typedMinute(text)).toBeNull();
  });

  it('are a change only when they differ from the broker', () => {
    expect(row).toMatchObject({ exchange: 'NSE', hours: NSE, own: false, ofBroker: '09:15 to 15:45' });
    expect(typedHours(row, '9:15', '15:45')).toEqual({ kind: 'same' });
    expect(typedHours(row, '9:15', '16:30')).toEqual({ kind: 'save', hours: { startMinute: 555, endMinute: 990 } });
    expect(typedHours(row, '9:15', '')).toMatchObject({ kind: 'wrong' });
    expect(typedHours(row, '9:15', '9:15')).toMatchObject({ kind: 'wrong' });
    expect(typedHours(row, '', '')).toEqual({ kind: 'same' });

    const [own] = savingHoursRows([], { NSE: { startMinute: 555, endMinute: 990 } }, INDIAN.tradingHours);
    expect(own).toMatchObject({ exchange: 'NSE', own: true, ofBroker: '09:15 to 15:45' });
    // The hours of the broker again, typed or left empty.
    expect(typedHours(own, '09:15', '15:45')).toEqual({ kind: 'save', hours: null });
    expect(typedHours(own, '', '')).toEqual({ kind: 'save', hours: null });
  });

  it('show two sessions of a broker as text', () => {
    const evening = { exchange: 'NSE', startMinute: 1020, endMinute: 1435 };
    const [two] = savingHoursRows(['NSE'], {}, [{ exchange: 'NSE', ...NSE }, evening]);
    expect(two).toMatchObject({ hours: null, ofBroker: '09:15 to 15:45 and 17:00 to 23:55' });
    expect(typedHours(two, '', '')).toEqual({ kind: 'same' });
  });
});

describe('faults of the first test in the application', () => {
  it('keeps Connect and Disconnect out of the part that scrolls', () => {
    const markup = draw({ ...CHOSEN, feedDatabase: LIVE_DB }, { feed: FEED }, LIVE);
    const scrolling = markup.indexOf('overflow-y:auto');
    let depth = 0;
    let end = -1;
    for (const found of markup.slice(markup.lastIndexOf('<div', scrolling)).matchAll(/<(\/?)div/g)) {
      depth += found[1] ? -1 : 1;
      if (depth === 0) {
        end = markup.lastIndexOf('<div', scrolling) + found.index;
        break;
      }
    }
    expect(end).toBeGreaterThan(markup.indexOf('Status'));
    expect(markup.indexOf('>Disconnect</button>')).toBeGreaterThan(end);
  });

  it('knows whether a symbol without data waits for the first prices of the feed', () => {
    const here = { ...CHOSEN, feedDatabase: LIVE_DB };
    const abc = { exchange: 'NSE', symbol: 'ABC' };
    const xyz = { exchange: 'NSE', symbol: 'XYZ' };
    expect(isSymbolOfFeed(abc, RUNNING, here, FEED, WATCHLISTS)).toBe(true);
    expect(isSymbolOfFeed(xyz, RUNNING, here, FEED, WATCHLISTS)).toBe(false);
    // A large feed names only its first symbols: then the watchlist tells.
    const large = { ...RUNNING, symbolCount: 2 };
    expect(isSymbolOfFeed(xyz, large, here, FEED, WATCHLISTS)).toBe(true);
    expect(isSymbolOfFeed(xyz, large, here, { ...FEED, unknownCount: 1, unknown: ['NSE:XYZ'] }, WATCHLISTS)).toBe(false);
    expect(isSymbolOfFeed({ exchange: 'BSE', symbol: 'XYZ' }, large, here, FEED, WATCHLISTS)).toBe(false);
    // No feed, or one that saves into another database.
    expect(isSymbolOfFeed(abc, null, here, null, WATCHLISTS)).toBe(false);
    expect(isSymbolOfFeed(abc, RUNNING, { ...here, feedDatabase: OTHER_DB }, FEED, WATCHLISTS)).toBe(false);
  });
});
