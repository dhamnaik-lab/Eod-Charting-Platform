import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { dispatchMenuCommand } from '@/features/app/menuCommandRouter';
import { getUiStoreState } from '@/store/uiStore';
import type {
  BrokerFeedStatus,
  BrokerLoginStep,
  BrokerOverview,
  BrokerReview,
  BrokerRow,
  LiveFeedStatus,
} from '@/platform';
import { BrokerApprovalDialog, BrokerLoginContent } from '../BrokerDialogs';
import { BrokersPage } from '../BrokersPage';
import { brokerStatusLines, doneText, fingerprintText, logOutText, symbolsText, tradingHoursLines } from '../brokerTexts';

// The page as it is drawn. Clicks are not driven here: the login is in
// brokerLoginFlow.test.ts, and what the buttons do is tested in Rust, in
// crates/eod-broker-host and broker-plugins/sample-broker.

const MANIFEST = {
  id: 'sample', name: 'Sample broker', version: '1.1.0', publisher: 'Tests', contractVersion: 1,
  offers: ['symbols', 'livePrices'] as const,
};
const BROKER: BrokerRow = {
  id: 'sample', manifest: { ...MANIFEST, offers: [...MANIFEST.offers] }, fingerprint: 'ab'.repeat(32),
  enabled: true, problem: null, login: 'nothing', watchlist: null, maxSymbols: null,
};
const FEED: BrokerFeedStatus = {
  broker: 'sample', name: 'Sample broker', phase: 'connected', retryInSeconds: null, problem: null,
  symbolCount: 2, maxSymbols: 10, unknownCount: 0, unknown: [], removedCount: 0, removed: [],
  pricesLeftOut: 0, pricesRefused: 0, tradingHours: [], pricesOutsideHours: 0, savesAllToday: false, wrongLines: 0, sendsVolume: true, symbolsWithoutVolume: 0,
  volumeFell: 0, reconnects: 0, failures: 0, notes: [], loginNotSaved: null,
};
const LIVE: LiveFeedStatus = {
  version: 1, state: 'connected', feedName: 'Sample broker', symbolCount: 2, symbols: ['NSE:ABC', 'NSE:XYZ'],
  lastTradeTimeUs: new Date(2026, 11, 28, 11, 42, 7).getTime() * 1000, tradesReceived: 40, tradesLogged: 40,
  tradesJoined: 30, tradesStored: 30, tradesRecovered: 0, tradesRepeated: 0, tradesLate: 0, tradesRefused: 0,
  firstRefusal: null, gaps: 0, openGaps: 0, progressDone: 0, progressTotal: 0, saves: 1, saveNote: null,
  endNote: null, failed: false,
};

const draw = (overview?: Partial<BrokerOverview>) =>
  renderToStaticMarkup(
    <BrokersPage
      api={{} as never}
      initialOverview={{ on: true, savesLogins: true, brokers: [BROKER], liveBroker: null, feed: null, ...overview }}
    />,
  );
const tag = (markup: string, pattern: string) => new RegExp(pattern).exec(markup)?.[0] ?? 'not there';
const button = (markup: string, label: string) => tag(markup, `<button[^>]*>${label}</button>`);
const box = (markup: string, label: string) => tag(markup, `<input[^>]*aria-label="${label}"[^>]*>`);

describe('Settings > Brokers', () => {
  it('is empty at first', () => {
    const markup = draw({ on: false, brokers: [] });
    expect(markup).toContain('No broker is installed.');
    expect(button(markup, 'Add broker plugin…')).not.toContain('disabled');
    expect(markup).not.toContain('Log in');
  });

  it('shows a broker, and the Trading API off and locked', () => {
    const markup = draw();
    expect(markup).toContain('Sample broker');
    expect(markup).toContain('Symbol search, live prices');
    expect(markup).toContain('Not logged in');
    expect(button(markup, 'Log in…')).not.toContain('disabled');
    expect(button(markup, 'Log out')).toBe('not there');
    const trading = box(markup, 'Trading API of Sample broker');
    expect(trading).toContain('disabled');
    expect(trading).not.toContain('checked');
    expect(markup).toContain('Not available in this version');
    // What a database uses is not chosen here.
    expect(markup).toContain('Database &gt; Database Settings');
    expect(markup).not.toMatch(/>Connect<|>Disconnect<|Pick a watchlist|aria-label="Enable|<select/);
  });

  it('lets nobody log in or out while the broker is connected, but forget a login', () => {
    const brokers = [{ ...BROKER, login: 'saved' as const }];
    const markup = draw({ brokers, feed: FEED });
    expect(button(markup, 'Log in…')).toContain('disabled');
    expect(button(markup, 'Log out')).toContain('disabled');
    expect(button(markup, 'Forget login…')).not.toContain('disabled');
    expect(markup).toContain('encrypted for your Windows user');
    for (const feed of [null, { ...FEED, phase: 'ended' as const }, { ...FEED, broker: 'another' }]) {
      expect(button(draw({ brokers, feed }), 'Log in…')).not.toContain('disabled');
    }
  });

  it('needs no switch: a broker of before that was off can be used', () => {
    expect(button(draw({ on: false, brokers: [{ ...BROKER, enabled: false }] }), 'Log in…')).not.toContain('disabled');
  });

  it('names a problem, and such a broker can only be removed', () => {
    const markup = draw({ brokers: [{ ...BROKER, manifest: null, enabled: false, problem: 'Its files have changed.' }] });
    expect(markup).toContain('role="alert">Its files have changed.</div>');
    expect(button(markup, 'Log in…')).toContain('disabled');
    expect(button(markup, 'Remove…')).not.toContain('disabled');
  });

  it('says where a login is not saved', () => {
    expect(draw()).not.toContain('a login is not saved');
    expect(draw({ savesLogins: false })).toContain('a login is not saved');
  });

  it('is opened by the menu', () => {
    dispatchMenuCommand('menu:openSettings', 'brokers', {} as never);
    expect(getUiStoreState().settingsDialogRequestedSection).toBe('brokers');
  });
});

describe('the approval window', () => {
  const REVIEW: BrokerReview = { manifest: BROKER.manifest!, fingerprint: '0123456789abcdef', files: 2, replaces: null };
  const approval = (review: BrokerReview) =>
    renderToStaticMarkup(<BrokerApprovalDialog review={review} busy={false} onApprove={() => {}} onClose={() => {}} />);

  it('shows what is approved, and warns', () => {
    const markup = approval(REVIEW);
    for (const text of ['Sample broker', '1.1.0', 'Tests', 'Symbol search, live prices', '01234567 89abcdef']) {
      expect(markup).toContain(text);
    }
    expect(markup).toContain('same rights on this PC as you have');
    expect(markup).not.toContain('takes the place');
  });

  it('says that new files get the login that is kept', () => {
    const replaces = { manifest: BROKER.manifest, sameFiles: false, login: 'saved' as const };
    expect(approval({ ...REVIEW, replaces })).toMatch(/takes the place of Sample broker 1\.1\.0 by Tests.*gets the login/);
    expect(approval({ ...REVIEW, replaces: { ...replaces, login: 'nothing' } })).not.toContain('gets the login');
    expect(approval({ ...REVIEW, replaces: { ...replaces, sameFiles: true } })).toContain('approved before');
  });
});

describe('the login window', () => {
  const content = (step: BrokerLoginStep | null, more = {}) =>
    renderToStaticMarkup(
      <BrokerLoginContent view={{ busy: false, step, notes: [], over: null, ...more }} onAnswer={() => {}} onClose={() => {}} />,
    );
  const fields = [
    { name: 'user', label: 'User name', secret: false },
    { name: 'pin', label: 'PIN', secret: true },
  ];

  it('draws the fields of the broker, and hides a secret one', () => {
    const markup = content({ kind: 'form', fields, help: 'Any PIN.', problem: 'Wrong PIN.' });
    expect(markup).toMatch(/User name<\/span><input type="text"[^>]*autoComplete="off"/i);
    expect(markup).toMatch(/PIN<\/span><input type="password"/);
    expect(markup).toContain('Any PIN.');
    expect(markup).toContain('role="alert">Wrong PIN.</div>');
    expect(button(markup, 'Log in')).toContain('type="submit"');
  });

  it('asks, waits for the browser, and ends', () => {
    expect(content({ kind: 'question', fields: [fields[1]] })).toContain('>Continue</button>');
    expect(content({ kind: 'browser', host: 'login.example.com' }, { busy: true })).toContain('login.example.com');
    expect(content({ kind: 'form', fields: [], help: '', problem: 'No.' })).toContain('>Try again</button>');
    const over = content(null, { over: 'The program has ended.' });
    expect(over).toContain('role="alert">The program has ended.</div>');
    expect(over).toContain('>Close</button>');
  });
});

describe('the status of a connected broker', () => {
  const first = (feed: Partial<BrokerFeedStatus>, live: Partial<LiveFeedStatus> | null = {}) =>
    brokerStatusLines({ ...FEED, ...feed }, live === null ? null : { ...LIVE, ...live });

  it('names the state in plain words', () => {
    expect(first({ phase: 'connecting' }, null)[0]).toBe('Connecting…');
    expect(first({})[0]).toBe('Connected · last price 11:42:07');
    expect(first({}, { lastTradeTimeUs: null })[0]).toBe('Connected · no price yet');
    expect(first({}, { state: 'stale' })[0]).toBe('Stale: Sample broker gives no sign of life · last price 11:42:07');
    expect(first({}, { state: 'delayed' })[0]).toContain('Delayed: prices arrive late');
    expect(first({ phase: 'waiting', problem: 'The broker closed the line.', retryInSeconds: 15 }, { state: 'stale' })[0])
      .toBe('Connection lost. The broker closed the line. The next try starts in 15 seconds.');
    expect(first({ phase: 'ended' }, null)).toEqual(['Not connected']);
    expect(first({ phase: 'ended', problem: 'Sample broker failed 5 times within 10 minutes.' }, null)[0])
      .toBe('Sample broker failed 5 times within 10 minutes.');
  });

  it('names no volume, a gap, prices left out and symbols without prices', () => {
    const lines = first(
      {
        symbolsWithoutVolume: 1, pricesLeftOut: 12, pricesRefused: 1, volumeFell: 2, removedCount: 3,
        removed: [{ symbol: 'NSE:ABC', reason: 'It is not traded any more.' }],
        notes: ['an older word', 'These prices are made up.'], loginNotSaved: 'The disk is full.',
      },
      { gaps: 2, tradesRefused: 1, firstRefusal: 'A price was zero.', saveNote: 'Waiting for another import.' },
    );
    expect(lines).toEqual([
      'Connected · last price 11:42:07',
      'Prices for 2 symbols.',
      'No volume for 1 symbol, such as an index.',
      'Gap: the connection was lost 2 times. Prices of that time are missing, and the minute before and after can be incomplete.',
      '12 prices were left out by the broker’s program, because it could not keep up.',
      '1 price could not be used.',
      'A day’s total volume became smaller 2 times. The count went on from the new total.',
      'NSE:ABC: no more prices. It is not traded any more.',
      '2 more symbols get no more prices.',
      '40 ticks in the live log, 30 of them saved to the day files.',
      '1 tick could not be stored. A price was zero.',
      'Waiting for another import.',
      'A new key of the broker could not be saved. The disk is full.',
      'Sample broker said: These prices are made up.',
    ]);
    expect(first({ sendsVolume: false }).join(' ')).toContain('No volume: this broker sends none');
  });

  it('names the trading hours and what was left out', () => {
    const day = { startMinute: 555, endMinute: 945 };
    expect(tradingHoursLines([])).toEqual(['None are set, so every price is saved.']);
    expect(tradingHoursLines([
      { exchange: 'NSE', utcOffsetMinutes: 330, sessions: [day], own: false },
      { exchange: 'MCX', utcOffsetMinutes: 330, sessions: [day, { startMinute: 1020, endMinute: 1435 }], own: true },
      { exchange: 'BSE', utcOffsetMinutes: 330, sessions: [day], own: false },
    ])).toEqual([
      'NSE, BSE: 09:15 to 15:45',
      'MCX: 09:15 to 15:45 and 17:00 to 23:55 (UTC+05:30), from Intraday Settings',
    ]);
    expect(first({ pricesOutsideHours: 1 })).toContain('1 price outside today’s trading hours was left out.');
  });

  it('says how many symbols fit', () => {
    expect(symbolsText(412, 500)).toBe('412 of 500 allowed');
    expect(symbolsText(1, null)).toBe('1 symbol');
    expect(symbolsText(2412, null)).toBe('2,412 symbols');
  });
});

it('the texts say what is kept', () => {
  expect(doneText({ kind: 'done', endsAtUs: null, kept: 'nothing', problem: null })).toContain('will ask again');
  expect(doneText({ kind: 'done', endsAtUs: null, kept: 'nothing', problem: 'Not saved.' })).toBe('You are logged in.');
  expect(logOutText('X', { wasLoggedIn: true, kept: 'nothing', problem: null })).toBe('You are logged out of X.');
  expect(logOutText('X', { wasLoggedIn: false, kept: 'saved', problem: null })).toContain('Forget login');
  expect(fingerprintText('')).toBe('');
});
