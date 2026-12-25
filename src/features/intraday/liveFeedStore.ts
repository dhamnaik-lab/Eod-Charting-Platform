// The running live feed, as far as the charts need it (UX-03).
//
// A feed tells how it stands up to four times a second. What the charts show
// changes seldom, so only a change is passed on. Nothing is stored on disk.

import { create } from 'zustand';
import type { DesktopApi, LiveFeedState, LiveFeedStatus } from '@/platform';

export interface RunningFeed {
  state: Exclude<LiveFeedState, 'stopped'>;
  name: string | null;
  /** The first symbols of the feed, as `EXCHANGE:SYMBOL`. A large feed has more. */
  symbols: readonly string[];
  symbolCount: number;
  /** The database that was open when the feed was first heard. The feed saves into it. */
  databasePath: string | null;
}

export const useRunningFeedStore = create<{ feed: RunningFeed | null }>(() => ({ feed: null }));

/** The feed after one more report, or the same object when nothing the charts show has changed. */
export function runningFeedAfter(
  feed: RunningFeed | null,
  status: LiveFeedStatus | null,
  databasePath: string | null,
): RunningFeed | null {
  if (!status || status.state === 'stopped') return null;
  if (
    feed && feed.state === status.state && feed.name === status.feedName && feed.symbolCount === status.symbolCount
    && feed.symbols.length === status.symbols.length
    && feed.symbols.every((symbol, index) => symbol === status.symbols[index])
  ) return feed;
  return {
    state: status.state,
    name: status.feedName,
    symbols: status.symbols,
    symbolCount: status.symbolCount,
    databasePath: feed ? feed.databasePath : databasePath,
  };
}

/** Follows the feed from the start of the app. The returned function stops it. */
export function followLiveFeed(
  api: Pick<DesktopApi, 'getLiveFeed' | 'onLiveFeedStatus'>,
  openDatabasePath: () => string | null,
): () => void {
  let heard = false;
  let ended = false;
  const hear = (status: LiveFeedStatus | null) => {
    const { feed } = useRunningFeedStore.getState();
    const next = runningFeedAfter(feed, status, openDatabasePath());
    if (next !== feed) useRunningFeedStore.setState({ feed: next });
  };
  const stopListening = api.onLiveFeedStatus((status) => {
    heard = true;
    hear(status);
  });
  // A feed can run already when the window is loaded again.
  api.getLiveFeed({ version: 1 }).then(
    (overview) => {
      // A report is newer than the answer to this question.
      if (!heard && !ended) hear(overview.running ? overview.feed : null);
    },
    () => {
      // Without an answer no feed is shown until the first report.
    },
  );
  return () => {
    ended = true;
    stopListening();
  };
}
