// What the status bar says about the data source of the open database, and
// about a feed that saves into another one, and the hours for saving. Pure
// rules, so tests need no window.

import type { RunningFeed } from '@/features/intraday/liveFeedStore';
import { formatSessionMinute, MINUTES_PER_DAY } from '@/features/intraday/intradaySettings';
import { utcOffsetLabel } from '@/features/intraday/intradaySettingsForm';
import type { BrokerRow, DataSourceOverview, PastPricesStatus, TradingSession } from '@/platform';

/** `elsewhere`: a feed that is well, and saves into a database that is not the open one. */
export type DataSourceTone = 'good' | 'warning' | 'bad' | 'quiet' | 'elsewhere';

export interface DataSourceToneColors {
  dot: string;
  text: string;
  /** Of the whole item. Transparent for every tone but `elsewhere`. */
  background: string;
  border: string;
}

const TONE_TEXT: Record<Exclude<DataSourceTone, 'elsewhere'>, string> = {
  good: 'var(--green-text)',
  warning: 'var(--yellow-text)',
  bad: 'var(--red-text)',
  quiet: 'var(--text-dim)',
};

/**
 * A feed that saves elsewhere is no fault, so it must not look like one. The warning colour of the
 * light theme is a red-brown close to its red; this status has an amber of its own, the same in
 * every theme, behind text in the colour of the theme.
 */
export const FEED_ELSEWHERE_AMBER = '#f59e0b';

export function dataSourceToneColors(tone: DataSourceTone): DataSourceToneColors {
  if (tone === 'elsewhere') {
    return {
      dot: FEED_ELSEWHERE_AMBER,
      text: 'var(--text)',
      background: 'rgba(245, 158, 11, 0.22)',
      border: 'rgba(217, 119, 6, 0.75)',
    };
  }
  return { dot: TONE_TEXT[tone], text: TONE_TEXT[tone], background: 'transparent', border: 'transparent' };
}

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
    const feedName = feed.name ?? 'Live feed';
    return {
      // The feed goes on when another database is opened, and the line must say so in words.
      text: elsewhere ? `${feedName}: ${word}, saving into ${name} (not open)` : `${feedName}: ${word} > ${name}`,
      tone: elsewhere && tone === 'good' ? 'elsewhere' : tone,
      explanation: `The prices are saved into ${name}.${
        elsewhere ? ' This is not the open database. The feed goes on until Disconnect.' : ''
      }`,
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

/** How the past prices stand, for the line below the status. Empty when there is nothing to say. */
export function pastPricesText(past: PastPricesStatus | null, databasePath: string | null): string {
  if (!past || past.databasePath !== databasePath || past.symbolsTotal === 0) return '';
  if (past.loading) return `Loading past data: ${past.symbolsDone} of ${past.symbolsTotal} symbols`;
  if (past.problemCount === 0) return 'Past data is loaded.';
  return `Past data: ${past.problemCount} ${past.problemCount === 1 ? 'problem' : 'problems'}. It is tried again at the next Connect.`;
}

export interface SavingHoursRow {
  exchange: string;
  /** What counts now. Null when every price of the day is saved, or the broker has more than one session. */
  hours: TradingSession | null;
  /** The user has typed them. */
  own: boolean;
  /** The hours of the broker, such as "09:15 to 15:45". Empty for none. */
  ofBroker: string;
  /** Those hours, when it is one session. Typing the same is no change of the user. */
  brokerSession: TradingSession | null;
}

/** India has one offset all year, so it can be named. Others change with the summer. */
export function timeZoneText(minutes: number): string {
  return minutes === 330 ? `India (${utcOffsetLabel(minutes)})` : utcOffsetLabel(minutes);
}

export function sessionText({ startMinute, endMinute }: TradingSession): string {
  return `${formatSessionMinute(startMinute)} to ${formatSessionMinute(endMinute)}`;
}

/** One line for each exchange of the live symbols, and for each that the user has typed hours for. */
export function savingHoursRows(
  exchanges: readonly string[],
  savingHours: DataSourceOverview['savingHours'],
  tradingHours: BrokerRow['tradingHours'],
): SavingHoursRow[] {
  return [...new Set([...exchanges, ...Object.keys(savingHours)])].sort().map((exchange) => {
    const own = savingHours[exchange] ?? null;
    const sessions = tradingHours.filter((one) => one.exchange === exchange);
    const brokerSession = sessions.length === 1
      ? { startMinute: sessions[0].startMinute, endMinute: sessions[0].endMinute }
      : null;
    return {
      exchange,
      hours: own ?? brokerSession,
      own: own !== null,
      ofBroker: sessions.map(sessionText).join(' and '),
      brokerSession,
    };
  });
}

/** Reads a time as people type it: `9:15`, `09.15` or `0915`. Null for anything else. */
export function typedMinute(text: string): number | null {
  const match = /^([0-9]{1,2})[:.]?([0-9]{2})$/.exec(text.trim());
  if (!match) return null;
  const minute = Number(match[1]) * 60 + Number(match[2]);
  return Number(match[2]) < 60 && minute < MINUTES_PER_DAY ? minute : null;
}

export type TypedHours =
  | { kind: 'same' }
  | { kind: 'save'; hours: TradingSession | null }
  | { kind: 'wrong'; message: string };

/** What the two typed times of a line mean. Both empty is back to the hours of the broker. */
export function typedHours(row: SavingHoursRow, start: string, end: string): TypedHours {
  if (!start.trim() && !end.trim()) return row.own ? { kind: 'save', hours: null } : { kind: 'same' };
  const startMinute = typedMinute(start);
  const endMinute = typedMinute(end);
  if (startMinute === null || endMinute === null) return { kind: 'wrong', message: 'Type both times, such as 09:15.' };
  if (startMinute === endMinute) return { kind: 'wrong', message: 'The two times must be different.' };
  const is = (session: TradingSession | null) =>
    session !== null && session.startMinute === startMinute && session.endMinute === endMinute;
  if (is(row.hours)) return { kind: 'same' };
  return { kind: 'save', hours: is(row.brokerSession) ? null : { startMinute, endMinute } };
}
