// The texts of the page Settings > Brokers.

import { formatSessionMinute, formatUtcOffset } from '@/features/intraday/intradaySettings';
import type {
  BrokerFeedHours,
  BrokerFeedStatus,
  BrokerLogOut,
  BrokerLoginKept,
  BrokerLoginStep,
  BrokerOffer,
  LiveFeedStatus,
} from '@/platform';

const OFFERS: Record<BrokerOffer, string> = {
  symbols: 'symbol search',
  livePrices: 'live prices',
  history: 'price history',
  trading: 'trading',
};

/** Such as "Symbol search, live prices, price history". */
export function offersText(offers: BrokerOffer[]): string {
  const text = offers.map((offer) => OFFERS[offer] ?? offer).join(', ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Eight signs at a time, so that two fingerprints can be compared by eye. */
export function fingerprintText(fingerprint: string): string {
  return fingerprint.match(/.{1,8}/g)?.join(' ') ?? '';
}

export function loginText(login: BrokerLoginKept): string {
  switch (login) {
    case 'saved':
      return 'Saved on this PC, encrypted for your Windows user';
    case 'untilClosed':
      return 'Kept until you close the app';
    case 'nothing':
      return 'Not logged in';
  }
}

export function doneText(step: Extract<BrokerLoginStep, { kind: 'done' }>): string {
  const ends = step.endsAtUs === null
    ? ''
    : ` The login ends on ${new Date(step.endsAtUs / 1000).toLocaleString()}.`;
  const kept = step.kept === 'saved'
    ? ' The login is saved on this PC, encrypted for your Windows user.'
    : step.kept === 'untilClosed'
      ? ' The login is kept until you close the app.'
      : ' The broker keeps nothing for the next time, so it will ask again.';
  return `You are logged in.${ends}${step.problem === null ? kept : ''}`;
}

export function logOutText(name: string, out: BrokerLogOut): string {
  const first = out.wasLoggedIn
    ? out.problem === null
      ? `You are logged out of ${name}.`
      : `${name} answered: ${out.problem}`
    : `${name} had ended this login already.`;
  return out.kept === 'nothing'
    ? first
    : `${first} A part of the login is still kept. Forget login deletes it.`;
}

function count(value: number, one: string, many: string): string {
  return `${value.toLocaleString('en-US')} ${value === 1 ? one : many}`;
}

/** Such as "412 of 500 allowed". `allowed` is not known before the broker's program ran once. */
export function symbolsText(symbols: number, allowed: number | null): string {
  return allowed === null
    ? count(symbols, 'symbol', 'symbols')
    : `${symbols.toLocaleString('en-US')} of ${allowed.toLocaleString('en-US')} allowed`;
}

/**
 * The trading hours of a feed, one line for all exchanges that have the same.
 * Hours of the user name their clock, because the settings have one of their own.
 */
export function tradingHoursLines(hours: BrokerFeedHours[]): string[] {
  if (hours.length === 0) return ['None are set, so every price is saved.'];
  const exchanges = new Map<string, string[]>();
  for (const one of hours) {
    const times = one.sessions
      .map((session) => `${formatSessionMinute(session.startMinute)} to ${formatSessionMinute(session.endMinute)}`)
      .join(' and ');
    const from = one.own ? ` (UTC${formatUtcOffset(one.utcOffsetMinutes)}), from Intraday Settings` : '';
    const text = `${times}${from}`;
    exchanges.set(text, [...(exchanges.get(text) ?? []), one.exchange]);
  }
  return [...exchanges].map(([text, names]) => `${names.join(', ')}: ${text}`);
}

/** The time of the last price on this PC's clock, such as 11:42:07. */
function clockText(timeUs: number): string {
  const time = new Date(timeUs / 1000);
  const two = (value: number) => String(value).padStart(2, '0');
  return `${two(time.getHours())}:${two(time.getMinutes())}:${two(time.getSeconds())}`;
}

/**
 * How a broker's connection stands, in plain words. The first line is the
 * state; the others name what the user should know. `live` is the live feed
 * of this broker, or `null` when another feed or none runs.
 */
export function brokerStatusLines(feed: BrokerFeedStatus, live: LiveFeedStatus | null): string[] {
  const lines: string[] = [];
  const lastPrice = live !== null && live.lastTradeTimeUs !== null ? ` · last price ${clockText(live.lastTradeTimeUs)}` : '';
  switch (feed.phase) {
    case 'connecting':
      lines.push('Connecting…');
      break;
    case 'connected':
      if (live?.state === 'stale') {
        lines.push(`Stale: ${feed.name} gives no sign of life${lastPrice}`);
      } else if (live?.state === 'delayed') {
        lines.push(`Delayed: prices arrive late, or faster than they can be saved${lastPrice}`);
      } else {
        lines.push(`Connected${lastPrice === '' ? ' · no price yet' : lastPrice}`);
      }
      break;
    case 'waiting':
      lines.push(
        `Connection lost. ${feed.problem ?? ''} The next try starts in ${count(feed.retryInSeconds ?? 0, 'second', 'seconds')}.`
          .replace('  ', ' '),
      );
      break;
    case 'ended':
      lines.push(feed.problem ?? 'Not connected');
      break;
  }
  if (feed.phase !== 'ended' || live !== null) {
    lines.push(`Prices for ${count(feed.symbolCount, 'symbol', 'symbols')}.`);
  }
  if (feed.unknownCount > 0) {
    lines.push(`${count(feed.unknownCount, 'symbol is', 'symbols are')} not known to this broker and ${feed.unknownCount === 1 ? 'gets' : 'get'} no prices.`);
  }
  if (!feed.sendsVolume) {
    lines.push('No volume: this broker sends none, so the rules for volume spike and VWAP cannot work.');
  } else if (feed.symbolsWithoutVolume > 0) {
    lines.push(`No volume for ${count(feed.symbolsWithoutVolume, 'symbol', 'symbols')}, such as an index.`);
  }
  if (live !== null && live.gaps > 0) {
    lines.push(
      `Gap: the connection was lost ${count(live.gaps, 'time', 'times')}. Prices of that time are missing, and the minute before and after can be incomplete.`,
    );
  }
  if (feed.pricesOutsideHours > 0) {
    lines.push(`${count(feed.pricesOutsideHours, 'price', 'prices')} outside today’s trading hours ${feed.pricesOutsideHours === 1 ? 'was' : 'were'} left out.`);
  }
  if (feed.savesAllToday && feed.phase !== 'ended') {
    lines.push('Every price of today is saved now, also outside the trading hours. This ends with the day.');
  }
  if (feed.pricesLeftOut > 0) {
    lines.push(`${count(feed.pricesLeftOut, 'price was', 'prices were')} left out by the broker’s program, because it could not keep up.`);
  }
  if (feed.pricesRefused > 0) {
    lines.push(`${count(feed.pricesRefused, 'price', 'prices')} could not be used.`);
  }
  if (feed.volumeFell > 0) {
    lines.push(`A day’s total volume became smaller ${count(feed.volumeFell, 'time', 'times')}. The count went on from the new total.`);
  }
  for (const removed of feed.removed) {
    lines.push(`${removed.symbol}: no more prices. ${removed.reason}`.trimEnd());
  }
  if (feed.removedCount > feed.removed.length) {
    lines.push(`${count(feed.removedCount - feed.removed.length, 'more symbol gets', 'more symbols get')} no more prices.`);
  }
  if (live !== null && live.tradesLogged > 0) {
    lines.push(
      `${count(live.tradesLogged, 'tick', 'ticks')} in the live log, ${live.tradesJoined.toLocaleString('en-US')} of them saved to the day files.`,
    );
  }
  if (live !== null && live.tradesRefused > 0) {
    lines.push(`${count(live.tradesRefused, 'tick', 'ticks')} could not be stored. ${live.firstRefusal ?? ''}`.trimEnd());
  }
  if (live !== null && live.saveNote !== null) lines.push(live.saveNote);
  if (live !== null && live.failed && live.endNote !== null && feed.problem === null) lines.push(live.endNote);
  if (feed.loginNotSaved !== null) lines.push(`A new key of the broker could not be saved. ${feed.loginNotSaved}`);
  if (feed.notes.length > 0) lines.push(`${feed.name} said: ${feed.notes[feed.notes.length - 1]}`);
  return lines;
}
