// The data source of the open database, for the window Database Settings and
// for the status bar. The choice itself is kept in the database.

import { create } from 'zustand';
import { messageOf } from '@/features/brokers/brokerLoginFlow';
import { useRunningFeedStore } from '@/features/intraday/liveFeedStore';
import type { BrokerOverview, BrokerWatchlistChoice, DataSourceOverview, DesktopApi } from '@/platform';

export type DataSourceApi = Pick<
  DesktopApi,
  'getDataSource' | 'setDataSource' | 'connectDataSource' | 'saveAllPricesToday' | 'disconnectBroker' | 'getBrokers'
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
  if (read === reads) useDataSourceStore.setState({ source, brokers });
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
  });
}

export function connectDataSource(api: DataSourceApi): Promise<boolean> {
  return run(api, async () => {
    await api.connectDataSource(shownPath());
  }, `Connecting ${brokerName()}…`);
}

/** For a special session, such as one on a Sunday. */
export function saveAllPricesToday(api: DataSourceApi): Promise<boolean> {
  return run(api, () => api.saveAllPricesToday(shownPath()));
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
