// A symbol that was only just added has nothing stored yet. While its feed
// runs, its chart waits for the first prices: the live log is saved to the day
// files about once a minute, and charts read those.

import { useRunningFeedStore, type RunningFeed } from '@/features/intraday/liveFeedStore';
import type { BrokerFeedStatus, DataSourceOverview, InstrumentKey, Watchlist } from '@/platform';
import { useChartStore } from '@/store/chartStore';
import { useDataSourceStore } from './dataSourceStore';

/** True when the running feed saves the prices of this symbol into the open database. */
export function isSymbolOfFeed(
  instrument: InstrumentKey | null | undefined,
  feed: RunningFeed | null,
  source: DataSourceOverview | null,
  brokerFeed: BrokerFeedStatus | null,
  watchlists: readonly Watchlist[],
): boolean {
  if (!instrument || !feed || !source?.database || source.feedDatabase?.path !== source.database.path) return false;
  const name = `${instrument.exchange}:${instrument.symbol}`;
  if (feed.symbols.includes(name)) return true;
  // A large feed names only its first symbols. The others are in the watchlist of the live symbols.
  if (feed.state === 'replaying' || feed.symbolCount <= feed.symbols.length) return false;
  if (brokerFeed?.unknown.includes(name)) return false;
  const picked = source.watchlist;
  const live = watchlists.find((one) => one.id === picked?.id && one.name === picked.name);
  return live?.items.some((one) => one.exchange === instrument.exchange && one.symbol === instrument.symbol) ?? false;
}

export function useIsSymbolOfFeed(instrument: InstrumentKey | null | undefined): boolean {
  const feed = useRunningFeedStore((state) => state.feed);
  const source = useDataSourceStore((state) => state.source);
  const brokerFeed = useDataSourceStore((state) => state.brokers?.feed ?? null);
  const watchlists = useChartStore((state) => state.snapshot?.watchlists);
  return isSymbolOfFeed(instrument, feed, source, brokerFeed, watchlists ?? []);
}
