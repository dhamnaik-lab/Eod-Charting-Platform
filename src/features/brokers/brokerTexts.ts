// The texts of the page Settings > Brokers.

import type { BrokerLogOut, BrokerLoginKept, BrokerLoginStep, BrokerOffer } from '@/platform';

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
