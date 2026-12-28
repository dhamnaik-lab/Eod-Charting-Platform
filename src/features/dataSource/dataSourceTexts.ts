// What the status bar says about the data source of the open database, and
// about a feed that saves into another one. Pure rules, so tests need no window.

import type { RunningFeed } from '@/features/intraday/liveFeedStore';
import type { DataSourceOverview } from '@/platform';

export type DataSourceTone = 'good' | 'warning' | 'bad' | 'quiet';

export interface DataSourceStatusText {
  text: string;
  tone: DataSourceTone;
  explanation: string;
  running: boolean;
}

const WORDS: Record<RunningFeed['state'], { word: string; tone: DataSourceTone }> = {
  connected: { word: 'connected', tone: 'good' },
  delayed: { word: 'delayed', tone: 'warning' },
  stale: { word: 'no sign of life', tone: 'bad' },
  replaying: { word: 'replaying', tone: 'good' },
};

/** The name of a database is the name of its folder. */
export function databaseNameOf(path: string): string {
  return path.replace(/\\/g, '/').split('/').filter(Boolean).pop() ?? path;
}

/** Null for a local database while no feed runs. The database of a feed is always named. */
export function dataSourceStatus(
  source: DataSourceOverview | null,
  feed: RunningFeed | null,
): DataSourceStatusText | null {
  if (feed) {
    const { word, tone } = WORDS[feed.state];
    const target = source?.feedDatabase ?? null;
    const name = target?.name ?? (feed.databasePath ? databaseNameOf(feed.databasePath) : 'its database');
    const elsewhere = target !== null && target.path !== source?.database?.path;
    return {
      text: `${feed.name ?? 'Live feed'}: ${word} > ${name}`,
      tone: elsewhere && tone === 'good' ? 'warning' : tone,
      explanation: `The prices are saved into ${name}.${elsewhere ? ' This is not the open database.' : ''}`,
      running: true,
    };
  }
  if (!source?.broker) return null;
  return {
    text: `${source.brokerName ?? source.broker}: not connected`,
    tone: 'quiet',
    explanation: `The data source of ${source.database?.name ?? 'this database'}. It gets live prices after Connect.`,
    running: false,
  };
}
