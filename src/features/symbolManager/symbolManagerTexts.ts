// The words of the Symbol Manager. Pure rules, so tests need no window.

import type { BrokerListedSymbol, BrokerListInfo, ManagedSymbol, ManagedSymbolState } from '@/platform';

export function symbolName(symbol: { exchange: string; symbol: string }): string {
  return `${symbol.exchange}:${symbol.symbol}`;
}

/** What stands beside a symbol of the broker's list: the company, or the broker's name and the lot of a contract. */
export function aboutText(listed: BrokerListedSymbol): string {
  if (!listed.expiry) return listed.description ?? listed.name;
  return listed.lotSize ? `${listed.name} · lot ${listed.lotSize.toLocaleString('en-US')}` : listed.name;
}

/** A day such as `2026-12-29` as "29 December 2026", in every time zone. */
function dayText(day: string): string {
  return new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', {
    day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC',
  });
}

/** How a symbol of the database fits the broker's list, for the user. */
export function stateText(symbol: ManagedSymbol, broker: string): string {
  const { state } = symbol;
  if (!state) return 'Not compared yet. Load the list first.';
  switch (state.kind) {
    case 'known':
      return state.isinDiffers
        ? `Known as ${state.name}. The ISIN of ${broker} is another one, so check that it is the same share.`
        : `Known as ${state.name}`;
    case 'linked':
      return `Linked to ${state.name}`;
    case 'question':
      return questionText(symbolName(symbol), state, broker);
    case 'notTheSame':
      return `You said that ${broker} has another one. It gets no live prices.`;
    case 'gone':
      return `${state.name} is not in the list of ${broker} any more. It gets no live prices.`;
    case 'expired':
      return `Expired on ${dayText(state.on)}. Its prices stay, and it gets no new ones.`;
    case 'unknown':
      return `${broker} does not have it. It stays in the database and gets no live prices.`;
  }
}

function questionText(name: string, state: Extract<ManagedSymbolState, { kind: 'question' }>, broker: string): string {
  const { offered } = state;
  switch (state.reason) {
    case 'isAnIndex':
      return `Is ${name} the index ${offered.name} of ${broker}?`;
    case 'sameIsin':
      return `Is ${name} now ${offered.symbol}? ${broker} has the same ISIN under that name.`;
    case 'otherSigns':
      return `Is ${name} the share ${offered.symbol} of ${broker}?`;
  }
}

export function questionCount(symbols: readonly ManagedSymbol[]): number {
  return symbols.filter((symbol) => symbol.state?.kind === 'question').length;
}

const day = (time: Date) => `${time.getFullYear()}-${time.getMonth()}-${time.getDate()}`;

/** A broker makes a new list each day. */
export function isListOfToday(list: BrokerListInfo | null, now: Date): boolean {
  return list !== null && day(new Date(list.loadedAtMs)) === day(now);
}

export function listText(list: BrokerListInfo | null, now: Date): string {
  if (!list) return 'no list yet';
  const loaded = new Date(list.loadedAtMs);
  const time = loaded.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  const date = isListOfToday(list, now)
    ? 'today'
    : loaded.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
  return `${list.count.toLocaleString('en-US')} symbols, loaded ${date}, ${time}`;
}

function count(value: number, one: string, many: string): string {
  return `${value.toLocaleString('en-US')} ${value === 1 ? one : many}`;
}

export function addedText(
  result: { added: number; already: number; inWatchlist: number },
  watchlist: string | null,
): string {
  const parts = [`${count(result.added, 'symbol is', 'symbols are')} new in the database.`];
  if (result.already > 0) parts.push(`${count(result.already, 'was', 'were')} there before.`);
  if (watchlist !== null) parts.push(`${count(result.inWatchlist, 'symbol was', 'symbols were')} put into “${watchlist}”.`);
  return parts.join(' ');
}

/** The time of a live price on this PC's clock. */
export function priceTimeText(timeUs: number): string {
  return new Date(timeUs / 1000).toLocaleTimeString('en-GB');
}
