// The data source of the open database, for the window Database Settings and
// for the status bar. The choice itself is kept in the database.

import { create } from 'zustand';
import { messageOf } from '@/features/brokers/brokerLoginFlow';
import {
  applySavedIntradaySettings,
  loadIntradayViewSettings,
  setChartsShowDatabaseZone,
} from '@/features/intraday/intradayViewSettings';
import { useRunningFeedStore } from '@/features/intraday/liveFeedStore';
import type {
  BrokerOverview,
  BrokerWatchlistChoice,
  DataSourceOverview,
  DesktopApi,
  TradingSession,
  Watchlist,
} from '@/platform';

export type DataSourceApi = Pick<
  DesktopApi,
  | 'getDataSource' | 'setDataSource' | 'connectDataSource' | 'saveAllPricesToday' | 'disconnectBroker' | 'getBrokers'
  | 'renewLiveSymbols' | 'setSavingHours' | 'setDatabaseTimeZone' | 'getIntradaySettings'
>;

export interface DataSourceState {
  source: DataSourceOverview | null;
  brokers: BrokerOverview | null;
  busy: boolean;
  error: string | null;
  note: string;
}

export const useDataSourceStore = create<DataSourceState>(() => ({
  source: null,
  brokers: null,
  busy: false,
  error: null,
  note: '',
}));

let reads = 0;

/** Reads the choice and the brokers again. An older answer never replaces a newer one. */
export async function readDataSource(api: DataSourceApi): Promise<void> {
  const read = ++reads;
  const [source, brokers] = await Promise.all([api.getDataSource(), api.getBrokers()]);
  if (read !== reads) return;
  useDataSourceStore.setState({ source, brokers });
  setChartsShowDatabaseZone(source.broker !== null && source.timeZoneMinutes !== null);
}

/** Does one thing at a time, and reads again whether it worked or not. False when it did not work. */
async function run(api: DataSourceApi, work: () => Promise<string | void>, meanwhile = ''): Promise<boolean> {
  if (useDataSourceStore.getState().busy) return false;
  useDataSourceStore.setState({ busy: true, error: null, note: meanwhile });
  let error: string | null = null;
  let note = '';
  try {
    note = (await work()) ?? '';
  } catch (reason) {
    error = messageOf(reason);
  }
  try {
    await readDataSource(api);
  } catch (reason) {
    error ??= messageOf(reason);
  }
  useDataSourceStore.setState({ busy: false, error, note });
  return error === null;
}

/** The path the user saw goes along, so that a database opened meanwhile is never changed or connected. */
function shownPath(): string {
  const path = useDataSourceStore.getState().source?.database?.path;
  if (!path) throw new Error('Open a database first.');
  return path;
}

function brokerName(): string {
  const { source } = useDataSourceStore.getState();
  return source?.brokerName ?? source?.broker ?? 'the broker';
}

export function chooseDataSource(
  api: DataSourceApi,
  broker: string | null,
  watchlist: BrokerWatchlistChoice | null,
): Promise<boolean> {
  return run(api, async () => {
    await api.setDataSource({ databasePath: shownPath(), broker, watchlist });
    // The broker gives a database without a time zone its own.
    await loadIntradayViewSettings(api);
  });
}

export function connectDataSource(api: DataSourceApi): Promise<boolean> {
  return run(api, async () => {
    await api.connectDataSource(shownPath());
    await loadIntradayViewSettings(api);
  }, `Connecting ${brokerName()}…`);
}

/** True while a broker saves its prices into the open database. */
export function isBrokerConnectedHere(): boolean {
  const { source, brokers } = useDataSourceStore.getState();
  const here = source?.database != null && source.feedDatabase?.path === source.database.path;
  return here && brokers?.feed != null && brokers.feed.phase !== 'ended';
}

/** A connected broker goes on with the watchlist as it is now, and with the links to its list. */
export async function renewLiveSymbols(api: DataSourceApi, linksChanged: boolean): Promise<boolean> {
  while (useDataSourceStore.getState().busy) await whenIdle();
  if (!isBrokerConnectedHere()) return true;
  return run(api, async () => {
    const renewed = await api.renewLiveSymbols(shownPath(), linksChanged);
    return renewed ? 'The live symbols are those of the watchlist now.' : '';
  });
}

const RENEW_AFTER_MS = 1_500;

/**
 * Symbols that are put into the live watchlist, or taken out, count at once while a broker is connected, from wherever
 * they are changed. Several changes in a row are one. The returned function stops it.
 */
export function followLiveWatchlist(
  api: DataSourceApi,
  charts: { watchlists: () => readonly Watchlist[]; subscribe: (changed: () => void) => () => void },
  failed: (problem: string) => void,
): () => void {
  let seen: string | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const wanted = (): string | null => {
    const picked = useDataSourceStore.getState().source?.watchlist;
    if (!picked || !isBrokerConnectedHere()) return null;
    const list = charts.watchlists().find((one) => one.id === picked.id && one.name === picked.name);
    return list ? JSON.stringify([list.id, ...list.items.map((one) => `${one.exchange}:${one.symbol}`).sort()]) : null;
  };
  const look = () => {
    const next = wanted();
    if (next === seen) return;
    seen = next;
    clearTimeout(timer);
    if (next === null) return;
    // The app compares it with what the broker was asked for, so also a change during a new connection is found.
    timer = setTimeout(() => {
      void renewLiveSymbols(api, false).then((worked) => {
        const { error } = useDataSourceStore.getState();
        if (!worked && error) failed(error);
      });
    }, RENEW_AFTER_MS);
  };
  const stops = [charts.subscribe(look), useDataSourceStore.subscribe(look)];
  look();
  return () => {
    clearTimeout(timer);
    stops.forEach((stop) => stop());
  };
}

/** For a special session, such as one on a Sunday. */
export function saveAllPricesToday(api: DataSourceApi): Promise<boolean> {
  return run(api, () => api.saveAllPricesToday(shownPath()));
}

/** Resolves when the work that is under way has ended. */
function whenIdle(): Promise<void> {
  return new Promise((resolve) => {
    if (!useDataSourceStore.getState().busy) return resolve();
    const stop = useDataSourceStore.subscribe((state) => {
      if (state.busy) return;
      stop();
      resolve();
    });
  });
}

/** The hours that the user typed for an exchange, or `null` for those of the broker. */
export async function changeSavingHours(
  api: DataSourceApi,
  exchange: string,
  hours: TradingSession | null,
): Promise<boolean> {
  const seen = useDataSourceStore.getState().source?.database?.path;
  // What was typed while the broker connects is not lost.
  while (useDataSourceStore.getState().busy) await whenIdle();
  if (seen !== useDataSourceStore.getState().source?.database?.path) return false;
  return run(api, async () => {
    await api.setSavingHours({ databasePath: shownPath(), exchange, hours });
  });
}

export function changeTimeZone(api: DataSourceApi, utcOffsetMinutes: number): Promise<boolean> {
  return run(api, async () => {
    const pending = await api.setDatabaseTimeZone(shownPath(), utcOffsetMinutes);
    await applySavedIntradaySettings(api);
    if (pending) return `The daily files built from intraday data could not follow now: ${pending}`;
  }, 'Changing the time zone…');
}

export function disconnectDataSource(api: DataSourceApi): Promise<boolean> {
  return run(api, () => api.disconnectBroker(), 'Disconnecting…');
}

/**
 * Reads again when another database is opened, and when a feed starts, ends or
 * changes how it stands. The returned function stops it.
 */
export function followDataSource(
  api: DataSourceApi,
  database: { path: () => string | null; subscribe: (changed: () => void) => () => void },
): () => void {
  const read = () => void readDataSource(api).catch(() => {
    // The window says what is wrong when it is opened.
  });
  let path = database.path();
  read();
  const stopDatabase = database.subscribe(() => {
    const next = database.path();
    if (next === path) return;
    path = next;
    useDataSourceStore.setState({ source: null, error: null, note: '' });
    read();
  });
  const stopFeed = useRunningFeedStore.subscribe(read);
  return () => {
    stopDatabase();
    stopFeed();
  };
}
