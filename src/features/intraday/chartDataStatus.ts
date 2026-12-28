// How fresh the prices of a chart are (UX-03): live, late, replayed, stored or
// end of day. Pure rules; ChartDataStatusTag.tsx draws them.

import { isIntradayChartTimeframe, isTradeBuiltChartTimeframe } from '@/engine/chartTimeframeKind';
import { formatIntradayDateTime } from '@/engine/IntradayTimeAxis';
import type { OHLCBar } from '@/engine/types';
import type { BrokerDaysInfo } from '@/platform';
import type { RunningFeed } from '@/features/intraday/liveFeedStore';

export type ChartDataStatusKind = 'live' | 'delayed' | 'stale' | 'replay' | 'unknownFeed' | 'stored' | 'endOfDay';

export interface ChartDataStatus {
  kind: ChartDataStatusKind;
  label: string;
  /** The time of the newest bar, as the chart writes it. */
  newest: string;
  explanation: string;
}

export interface ChartDataStatusInput {
  instrument: { symbol: string; exchange: string } | null;
  timeframe: string;
  /** The bars on the chart. */
  bars: readonly Pick<OHLCBar, 'date'>[];
  /** The daily history of the symbol. */
  dailyBars: readonly Pick<OHLCBar, 'date'>[];
  feed: RunningFeed | null;
  databasePath: string | null;
  /** Whose daily bars these are, when they come from a broker. */
  brokerDays?: BrokerDaysInfo | null;
  /** Today on the clock of the symbol's exchange, as `YYYY-MM-DD`. */
  today: string;
}

const LABELS: Record<ChartDataStatusKind, string> = {
  live: 'Live',
  delayed: 'Delayed',
  stale: 'Stale',
  replay: 'Replay',
  unknownFeed: 'Feed on',
  stored: 'Stored',
  endOfDay: 'End of day',
};

function explanationOf(kind: ChartDataStatusKind, feed: RunningFeed | null): string {
  const name = feed?.name ?? 'the live feed';
  switch (kind) {
    case 'live':
      return `Live prices from ${name}.`;
    case 'delayed':
      return `Prices from ${name} arrive late.`;
    case 'stale':
      return `No sign of life from ${name}. Prices may be out of date.`;
    case 'replay':
      return `${feed?.name ?? 'A replay'} plays stored trades again. These are not live prices.`;
    case 'unknownFeed':
      return `A feed of ${feed?.symbolCount ?? 0} symbols runs. The app cannot tell whether this symbol is one of them.`;
    case 'stored':
      return 'Stored prices. No live feed runs for this symbol.';
    case 'endOfDay':
      return 'End of day prices.';
  }
}

/** What the running feed says about this symbol. Null when it does not feed it. */
function feedKind(input: ChartDataStatusInput): Exclude<ChartDataStatusKind, 'stored' | 'endOfDay'> | null {
  const { feed, instrument } = input;
  if (!feed || !instrument || feed.databasePath !== input.databasePath) return null;
  const wanted = `${instrument.exchange}:${instrument.symbol}`.toUpperCase();
  if (!feed.symbols.some((symbol) => symbol.toUpperCase() === wanted)) {
    // A large feed names only its first symbols.
    return feed.symbolCount > feed.symbols.length ? 'unknownFeed' : null;
  }
  switch (feed.state) {
    case 'connected':
      return 'live';
    case 'replaying':
      return 'replay';
    default:
      return feed.state;
  }
}

/** The status of a chart, or null while it has no prices to speak of. */
export function chartDataStatus(input: ChartDataStatusInput): ChartDataStatus | null {
  const { instrument, timeframe, bars, dailyBars, feed } = input;
  if (!instrument || bars.length === 0) return null;
  const say = (kind: ChartDataStatusKind, date: string, withSeconds = false): ChartDataStatus => ({
    kind,
    label: LABELS[kind],
    newest: formatIntradayDateTime(date, withSeconds),
    explanation: explanationOf(kind, feed),
  });
  const fromFeed = feedKind(input);
  if (isIntradayChartTimeframe(timeframe)) {
    return say(fromFeed ?? 'stored', bars[bars.length - 1].date, isTradeBuiltChartTimeframe(timeframe));
  }
  // A longer bar carries its first day, so the newest day comes from the daily bars.
  const newestDay = (dailyBars[dailyBars.length - 1] ?? bars[bars.length - 1]).date;
  // Daily bars come from a feed only when they are built from its ticks: those
  // of a replay, or a bar of today.
  const builtByFeed = fromFeed === 'replay'
    || (fromFeed !== null && fromFeed !== 'unknownFeed' && newestDay === input.today);
  const status = say(builtByFeed ? fromFeed : 'endOfDay', newestDay);
  const { brokerDays } = input;
  if (!brokerDays) return status;
  const adjusted = brokerDays.adjusted ? ', adjusted for splits and bonuses' : ', not adjusted';
  return {
    ...status,
    label: builtByFeed ? status.label : `Daily bars of ${brokerDays.brokerName}${brokerDays.adjusted ? ', adjusted' : ''}`,
    explanation: `${builtByFeed ? `${status.explanation} ` : ''}Daily bars of ${brokerDays.brokerName}${adjusted}.`,
  };
}
