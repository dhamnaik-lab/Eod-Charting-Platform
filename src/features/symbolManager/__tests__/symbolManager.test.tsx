import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { dispatchMenuCommand } from '@/features/app/menuCommandRouter';
import type {
  BrokerListedSymbol,
  FoundBrokerSymbols,
  ManagedSymbol,
  ManagedSymbolState,
  SymbolManagerOverview,
  Watchlist,
} from '@/platform';
import { useChartStore } from '@/store/chartStore';
import { getUiStoreState } from '@/store/uiStore';
import { showChangedSymbols, SymbolManagerContent, type SymbolManagerContentProps } from '../SymbolManagerDialog';
import { aboutText, addedText, isListOfToday, listText, stateText } from '../symbolManagerTexts';

const NOW = new Date(2026, 11, 29, 10, 0, 0);
const listed = (symbol: string, exchange = 'NSE', name = `${symbol}-EQ`): BrokerListedSymbol => ({
  code: `${exchange}|${symbol}`, name, kind: exchange.endsWith('_INDEX') ? 'index' : 'share', exchange, symbol,
});
const managed = (symbol: string, state: ManagedSymbolState | null, more: Partial<ManagedSymbol> = {}): ManagedSymbol => ({
  exchange: 'NSE', symbol, live: false, added: false, state, ...more,
});
const QUESTION: ManagedSymbolState = {
  kind: 'question', reason: 'isAnIndex', offered: listed('BANKNIFTY', 'NSE_INDEX', 'Nifty Bank'),
};
const OVERVIEW: SymbolManagerOverview = {
  database: { path: 'E:\\Live', name: 'Live' },
  broker: 'definedge',
  brokerName: 'Definedge',
  list: { loadedAtMs: new Date(2026, 11, 29, 9, 5).getTime(), count: 9233, source: 'definedge' },
  exchanges: ['BSE', 'NSE', 'NSE_INDEX'],
  symbols: [
    managed('BAJAJ-AUTO', { kind: 'known', name: 'BAJAJ-AUTO-EQ', isinDiffers: false }, { live: true }),
    managed('BANKNIFTY', QUESTION),
    managed('BTCUSD', { kind: 'unknown' }, { exchange: 'CRYPTO' }),
  ],
  symbolsLeftOut: false,
};
const FOUND: FoundBrokerSymbols = {
  symbols: [
    { ...listed('RELIANCE'), appSymbol: 'RELIANCE', description: 'RELIANCE INDUSTRIES LTD', inDatabase: false },
    { ...listed('TCS'), appSymbol: 'TCS', inDatabase: true },
    { ...listed('INFY'), appSymbol: 'INFY', inDatabase: true },
  ],
  total: 3,
};
const OPTION: FoundBrokerSymbols['symbols'][number] = {
  code: 'NFO|41', name: 'NIFTY29DEC26C25000', kind: 'call', exchange: 'NFO', symbol: 'NIFTY', expiry: '2026-12-29',
  strike: '25000.00', lotSize: 65, appSymbol: 'NIFTY-29DEC2026-25000-CE', inDatabase: true,
};
const WATCHLISTS: Watchlist[] = [
  { id: 3, name: 'My Live', items: [{ symbol: 'TCS', exchange: 'NSE' } as Watchlist['items'][number]] },
];

const nothing = () => {};
const draw = (props: Partial<SymbolManagerContentProps> = {}) =>
  renderToStaticMarkup(
    <SymbolManagerContent
      overview={OVERVIEW}
      view="add"
      search={{ text: '', kind: null, exchange: null }}
      found={FOUND}
      chosen={new Set()}
      watchlists={WATCHLISTS}
      watchlistId={3}
      prices={[]}
      busy={false}
      error={null}
      note=""
      now={NOW}
      onView={nothing}
      onSearch={nothing}
      onChoose={nothing}
      onWatchlist={nothing}
      onAdd={nothing}
      onLoad={nothing}
      onDecide={nothing}
      onOpenDatabaseSettings={nothing}
      {...props}
    />,
  );
const tag = (markup: string, pattern: string) => new RegExp(pattern).exec(markup)?.[0] ?? 'not there';
const button = (markup: string, label: string) => tag(markup, `<button[^>]*>${label}</button>`);
const box = (markup: string, label: string) => tag(markup, `<input[^>]*aria-label="${label}"[^>]*>`);

describe('the Symbol Manager', () => {
  it('needs a database with a broker', () => {
    expect(draw({ overview: null })).toContain('Reading…');
    expect(draw({ overview: { ...OVERVIEW, database: null } })).toContain('No database is open.');
    const local = draw({ overview: { ...OVERVIEW, broker: null, brokerName: null, list: null } });
    expect(local).toContain('is a local database');
    expect(button(local, 'Database Settings…')).not.toBe('not there');
    expect(draw({ overview: { ...OVERVIEW, brokerName: null } })).toContain('definedge is not installed on this PC.');
  });

  it('asks for the list before a search', () => {
    const markup = draw({ overview: { ...OVERVIEW, list: null }, found: null });
    expect(markup).toContain('no list yet');
    expect(button(markup, 'Load the list')).not.toContain('disabled');
    expect(box(markup, 'Search in the broker&#x27;s list')).toBe('not there');
  });

  it('shows what can be added, and what is there already', () => {
    const markup = draw();
    expect(markup).toContain('9,233 symbols, loaded today, 09:05');
    expect(markup).toContain('RELIANCE INDUSTRIES LTD');
    expect(box(markup, 'Choose NSE:RELIANCE')).not.toContain('disabled');
    // In the watchlist already.
    expect(box(markup, 'Choose NSE:TCS')).toContain('disabled');
    // In the database, and it can still go into the watchlist.
    expect(box(markup, 'Choose NSE:INFY')).not.toContain('disabled');
    expect(box(draw({ watchlistId: null }), 'Choose NSE:INFY')).toContain('disabled');
    expect(button(markup, 'Add selected')).toContain('disabled');
    expect(button(draw({ chosen: new Set(['NSE|RELIANCE']) }), 'Add 1 selected')).not.toContain('disabled');
    expect(draw({ found: { symbols: [], total: 0 } })).toContain('Definedge has no symbol that fits.');
    expect(draw({ found: { ...FOUND, total: 4000 } })).toContain('The first 3 of 4,000.');
  });

  it('asks about a symbol with another name, first of all', () => {
    expect(draw()).toContain('1 symbol has another name at Definedge and needs your answer.');
    const markup = draw({ view: 'mine' });
    expect(markup).toContain('Is NSE:BANKNIFTY the index Nifty Bank of Definedge?');
    expect(markup.indexOf('BANKNIFTY')).toBeLessThan(markup.indexOf('BAJAJ-AUTO'));
    expect(tag(markup, '<button[^>]*aria-label="Yes: NSE:BANKNIFTY"[^>]*>')).not.toMatch(/disabled|not there/);
    expect(tag(markup, '<button[^>]*aria-label="No: NSE:BANKNIFTY"[^>]*>')).not.toBe('not there');
    expect(markup).toContain('It stays in the database and gets no live prices.');
    expect(markup).toContain('A link changes no name and no stored price.');
  });

  it('takes out only what was added here and is not live', () => {
    const known: ManagedSymbolState = { kind: 'known', name: 'X', isinDiffers: false };
    const markup = draw({
      view: 'mine',
      overview: {
        ...OVERVIEW,
        symbols: [
          managed('ADDED', known, { added: true }),
          managed('LIVE', known, { added: true, live: true }),
          managed('DAILY', known),
          managed('LINKED', { kind: 'linked', name: 'Y' }),
        ],
      },
    });
    const remove = (symbol: string) => tag(markup, `<button[^>]*aria-label="Remove: NSE:${symbol}"[^>]*>`);
    expect(remove('ADDED')).not.toBe('not there');
    expect([remove('LIVE'), remove('DAILY')]).toEqual(['not there', 'not there']);
    expect(markup).toContain('aria-label="Undo link: NSE:LINKED"');
  });

  it('shows the last live price', () => {
    const timeUs = new Date(2026, 11, 29, 9, 59, 58).getTime() * 1000;
    const markup = draw({ view: 'mine', prices: [{ exchange: 'NSE', symbol: 'BAJAJ-AUTO', price: '9120.5', timeUs }] });
    expect(markup).toContain('9120.5');
    expect(markup).toContain('09:59:58');
  });

  it('is opened by the menu, and with a search from a watchlist', () => {
    dispatchMenuCommand('menu:openSymbolManager', undefined, {} as never);
    expect(getUiStoreState().symbolManagerDialog).toMatchObject({ open: true, query: '' });
    getUiStoreState().openSymbolManagerDialog(' reliance ');
    expect(getUiStoreState().symbolManagerDialog.query).toBe('reliance');
  });
});

it('the texts say what it means for live prices', () => {
  const text = (state: ManagedSymbolState | null) => stateText(managed('M-M', state), 'Definedge');
  expect(text(null)).toContain('Load the list first');
  expect(text({ kind: 'known', name: 'A', isinDiffers: true })).toContain('check that it is the same share');
  expect(text({ kind: 'linked', name: 'Nifty Bank' })).toBe('Linked to Nifty Bank');
  expect(text({ kind: 'question', reason: 'otherSigns', offered: listed('M&M') })).toBe('Is NSE:M-M the share M&M of Definedge?');
  expect(text({ kind: 'question', reason: 'sameIsin', offered: listed('NEW') })).toContain('Is NSE:M-M now NEW?');
  for (const state of [{ kind: 'notTheSame' }, { kind: 'gone', name: 'A' }, { kind: 'unknown' }] as const) {
    expect(text(state)).toContain('gets no live prices');
  }
  const { list } = OVERVIEW;
  expect(isListOfToday(list, NOW)).toBe(true);
  expect(isListOfToday(list, new Date(2026, 11, 30))).toBe(false);
  expect(isListOfToday(null, NOW)).toBe(false);
  expect(listText(list, new Date(2026, 11, 30))).toContain('29 December 2026');
  expect(addedText({ added: 1, already: 2, inWatchlist: 3 }, 'My Live')).toBe(
    '1 symbol is new in the database. 2 were there before. 3 symbols were put into “My Live”.',
  );
  expect(addedText({ added: 2, already: 0, inWatchlist: 0 }, null)).toBe('2 symbols are new in the database.');
});

describe('faults of the first test in the application', () => {
  const { refreshSnapshot, refreshSymbolBrowser } = useChartStore.getState();
  afterEach(() => useChartStore.setState({ refreshSnapshot, refreshSymbolBrowser }));

  it('reads the Symbols panel again after symbols were added or removed', async () => {
    const calls: string[] = [];
    useChartStore.setState({
      refreshSnapshot: vi.fn(async () => void calls.push('snapshot')),
      refreshSymbolBrowser: vi.fn(async () => void calls.push('symbols')),
    });
    await showChangedSymbols();
    expect(calls).toEqual(['snapshot', 'symbols']);
  });

  it('remembers the watchlist it was opened for, and forgets it the next time', () => {
    getUiStoreState().openSymbolManagerDialog('infy', 3);
    expect(getUiStoreState().symbolManagerDialog).toMatchObject({ query: 'infy', watchlistId: 3 });
    getUiStoreState().openSymbolManagerDialog();
    expect(getUiStoreState().symbolManagerDialog.watchlistId).toBeNull();
  });

  it('keeps the text of its buttons on one line', () => {
    const linked = managed('NIFTY', { kind: 'linked', name: 'Nifty 50' });
    const button = /<button[^>]*>Undo link<\/button>/.exec(draw({ view: 'mine', overview: { ...OVERVIEW, symbols: [linked] } }))?.[0];
    expect(button).toContain('white-space:nowrap');
  });
});

describe('futures and options', () => {
  it('are shown and compared by their own name, and not by that of the underlying', () => {
    const watchlist = (symbol: string): Watchlist[] => [
      { id: 3, name: 'My Live', items: [{ symbol, exchange: 'NFO' } as Watchlist['items'][number]] },
    ];
    const found = { symbols: [OPTION], total: 1 };
    const there = draw({ found, watchlists: watchlist('NIFTY-29DEC2026-25000-CE') });
    expect(there).toContain('<strong>NIFTY-29DEC2026-25000-CE</strong>');
    expect(there).toContain('NIFTY29DEC26C25000 · lot 65');
    expect(there).toContain('in the watchlist');
    expect(draw({ found, watchlists: watchlist('NIFTY') })).not.toContain('in the watchlist');
    for (const type of ['Futures', 'Call options', 'Put options']) expect(there).toContain(`>${type}</option>`);
    expect(aboutText(listed('TCS'))).toBe('TCS-EQ');
  });

  it('say when they have expired', () => {
    const over = managed('NIFTY-29DEC2026-FUT', { kind: 'expired', on: '2026-12-29' }, { exchange: 'NFO', added: true });
    expect(stateText(over, 'Definedge')).toBe('Expired on 29 December 2026. Its prices stay, and it gets no new ones.');
  });
});
