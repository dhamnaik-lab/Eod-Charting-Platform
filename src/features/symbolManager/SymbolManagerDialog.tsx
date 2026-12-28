// Database > Symbol Manager: searching in the broker's list, adding symbols to
// the open database, and the questions about symbols with another name there.
//
// Plan: docs/plans/2026-12-28_IST_DATABASE_SETTINGS_AND_SYMBOL_MANAGER_PLAN.md,
// sections 3 to 5. Nothing is added or linked before the user says so.

import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { FloatingWindow } from '@/components/FloatingWindow';
import { buttonsStyle, buttonStyle, errorStyle, hintStyle, inputStyle, rowStyle } from '@/components/intradaySectionStyles';
import { messageOf } from '@/features/brokers/brokerLoginFlow';
import {
  isBrokerConnectedHere,
  readDataSource,
  renewLiveSymbols,
  useDataSourceStore,
} from '@/features/dataSource/dataSourceStore';
import {
  getDesktopApi,
  type BrokerSymbolKind,
  type FoundBrokerSymbols,
  type LiveSymbolPrice,
  type ManagedSymbol,
  type SymbolDecision,
  type SymbolManagerOverview,
  type Watchlist,
} from '@/platform';
import { useChartStore } from '@/store/chartStore';
import { useUiStore } from '@/store/uiStore';
import { useWindowStore } from '@/store/windowStore';
import {
  aboutText,
  addedText,
  isListOfToday,
  listText,
  priceTimeText,
  questionCount,
  stateText,
  symbolName,
} from './symbolManagerTexts';

export const SYMBOL_MANAGER_WINDOW_ID = 'symbol-manager';

const SEARCH_AFTER_MS = 200;
const PRICES_EVERY_MS = 2_000;
const NO_WATCHLISTS: Watchlist[] = [];

export type SymbolManagerView = 'add' | 'mine';

export interface SymbolSearch {
  text: string;
  kind: BrokerSymbolKind | null;
  exchange: string | null;
}

/** Watchlists and the Symbols panel are read again. The panel keeps the list it read first otherwise. */
export async function showChangedSymbols(): Promise<void> {
  await useChartStore.getState().refreshSnapshot();
  await useChartStore.getState().refreshSymbolBrowser();
}

export function SymbolManagerDialog() {
  const dialog = useUiStore((state) => state.symbolManagerDialog);
  const closeDialog = useUiStore((state) => state.closeSymbolManagerDialog);
  const openDatabaseSettings = useUiStore((state) => state.openDatabaseSettingsDialog);
  const registerWindow = useWindowStore((state) => state.registerWindow);
  const openWindow = useWindowStore((state) => state.openWindow);
  const focusWindow = useWindowStore((state) => state.focusWindow);
  const closeWindow = useWindowStore((state) => state.closeWindow);
  const databasePath = useChartStore((state) => state.snapshot?.activeDatabasePath ?? null);
  const watchlists = useChartStore((state) => state.snapshot?.watchlists ?? NO_WATCHLISTS);
  const [overview, setOverview] = useState<SymbolManagerOverview | null>(null);
  const [view, setView] = useState<SymbolManagerView>('add');
  const [search, setSearch] = useState<SymbolSearch>({ text: '', kind: null, exchange: null });
  const [found, setFound] = useState<FoundBrokerSymbols | null>(null);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [watchlistId, setWatchlistId] = useState<number | null>(null);
  const [prices, setPrices] = useState<LiveSymbolPrice[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState('');
  // An answer for a database that was closed meanwhile is thrown away.
  const reading = useRef(0);
  const working = useRef(false);
  const api = getDesktopApi();

  useEffect(() => {
    registerWindow({
      id: SYMBOL_MANAGER_WINDOW_ID,
      title: 'Symbol Manager',
      bounds: { x: 200, y: 80, width: 720, height: 600 },
      minWidth: 520,
      minHeight: 380,
    });
  }, [registerWindow]);

  useEffect(() => {
    if (!dialog.open || dialog.openRequestCount === 0) return;
    openWindow(SYMBOL_MANAGER_WINDOW_ID);
    focusWindow(SYMBOL_MANAGER_WINDOW_ID);
    if (dialog.query) {
      setView('add');
      setSearch({ text: dialog.query, kind: null, exchange: null });
    }
  }, [dialog.open, dialog.openRequestCount, dialog.query, openWindow, focusWindow]);

  /** Does one thing at a time. What went wrong is shown, and the window goes on. */
  const run = useCallback(async (work: () => Promise<string | void>, meanwhile = '') => {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setError(null);
    setNote(meanwhile);
    try {
      setNote((await work()) ?? '');
    } catch (reason) {
      setNote('');
      setError(messageOf(reason));
    } finally {
      working.current = false;
      setBusy(false);
    }
  }, []);

  const load = useCallback((path: string, broker: string) => {
    if (!api) return;
    const read = reading.current;
    void run(async () => {
      const next = await api.loadBrokerSymbols(path);
      if (read === reading.current) setOverview(next);
    }, `Loading the list of ${broker}…`);
  }, [api, run]);

  // Reads again for another database and each time the window is opened. A list
  // of an earlier day is loaded anew by itself.
  useEffect(() => {
    if (!api || !dialog.open) return;
    const read = ++reading.current;
    setOverview(null);
    setFound(null);
    setChosen(new Set());
    setError(null);
    setNote('');
    api.getSymbolManager().then(
      (next) => {
        if (read !== reading.current) return;
        setOverview(next);
        if (next.database && next.broker && next.brokerName && !isListOfToday(next.list, new Date())) {
          load(next.database.path, next.brokerName);
        }
      },
      (reason: unknown) => {
        if (read === reading.current) setError(messageOf(reason));
      },
    );
  }, [api, dialog.open, dialog.openRequestCount, databasePath, load]);

  // The first watchlist to offer is the one the window was opened for, then the one of the live symbols.
  useEffect(() => {
    if (!api || !dialog.open) return;
    if (dialog.watchlistId !== null) {
      setWatchlistId(dialog.watchlistId);
      return;
    }
    let shown = true;
    api.getDataSource().then(
      (source) => {
        if (shown) setWatchlistId(source.watchlist?.id ?? null);
      },
      () => {
        // Then the user picks one.
      },
    );
    return () => {
      shown = false;
    };
  }, [api, dialog.open, dialog.openRequestCount, dialog.watchlistId, databasePath]);

  const path = overview?.database?.path ?? null;
  const loadedAt = overview?.list?.loadedAtMs ?? null;
  useEffect(() => {
    if (!api || !path || loadedAt === null || view !== 'add') return;
    let shown = true;
    const timer = window.setTimeout(() => {
      api.searchBrokerSymbols({ databasePath: path, ...search }).then(
        (next) => {
          if (shown) setFound(next);
        },
        (reason: unknown) => {
          if (shown) setError(messageOf(reason));
        },
      );
    }, SEARCH_AFTER_MS);
    return () => {
      shown = false;
      window.clearTimeout(timer);
    };
  }, [api, path, loadedAt, search, view]);

  useEffect(() => {
    if (!api || !dialog.open || view !== 'mine') return;
    let shown = true;
    const read = () => {
      api.getLiveSymbolPrices().then(
        (next) => {
          if (shown) setPrices(next);
        },
        () => {
          // The next question may be answered.
        },
      );
    };
    read();
    const timer = window.setInterval(read, PRICES_EVERY_MS);
    return () => {
      shown = false;
      window.clearInterval(timer);
    };
  }, [api, dialog.open, databasePath, view]);

  if (!dialog.open) return null;

  const add = () => {
    if (!api || !path) return;
    const watchlist = watchlists.find((one) => one.id === watchlistId) ?? null;
    const read = reading.current;
    void run(async () => {
      const result = await api.addBrokerSymbols({
        databasePath: path,
        codes: [...chosen],
        watchlistId: watchlist?.id ?? null,
      });
      // The Symbols and Watchlist panels show them too.
      await showChangedSymbols();
      const [next, nextFound] = await Promise.all([
        api.getSymbolManager(),
        api.searchBrokerSymbols({ databasePath: path, ...search }),
      ]);
      if (read === reading.current) {
        setOverview(next);
        setFound(nextFound);
        setChosen(new Set());
      }
      if (result.refused.length > 0) setError(`Not added: ${result.refused.join('; ')}`);
      const isLive = watchlist !== null && useDataSourceStore.getState().source?.watchlist?.id === watchlist.id;
      const starts = isLive && result.inWatchlist > 0 && isBrokerConnectedHere();
      return `${addedText(result, watchlist?.name ?? null)}${starts ? ' Live prices start in a few seconds.' : ''}`;
    }, 'Adding…');
  };

  const decide = (symbol: ManagedSymbol, decision: SymbolDecision) => {
    if (!api || !path) return;
    const read = reading.current;
    const code = decision === 'yes' && symbol.state?.kind === 'question' ? symbol.state.offered.code : null;
    void run(async () => {
      const next = await api.decideBrokerSymbol({
        databasePath: path, exchange: symbol.exchange, symbol: symbol.symbol, decision, code,
      });
      if (read === reading.current) setOverview(next);
      if (decision === 'remove') await showChangedSymbols();
      await readDataSource(api);
      if (decision === 'remove' || !symbol.live || !isBrokerConnectedHere()) return '';
      if (!await renewLiveSymbols(api, true)) throw new Error(useDataSourceStore.getState().error ?? 'The live prices were not changed.');
      return 'The live prices go by this now.';
    });
  };

  return (
    <FloatingWindow
      id={SYMBOL_MANAGER_WINDOW_ID}
      onClose={() => {
        closeWindow(SYMBOL_MANAGER_WINDOW_ID);
        closeDialog();
      }}
    >
      {api ? (
        <SymbolManagerContent
          overview={overview}
          view={view}
          search={search}
          found={found}
          chosen={chosen}
          watchlists={watchlists}
          watchlistId={watchlistId}
          prices={prices}
          busy={busy}
          error={error}
          note={note}
          now={new Date()}
          onView={setView}
          onSearch={setSearch}
          onChoose={setChosen}
          onWatchlist={setWatchlistId}
          onAdd={add}
          onLoad={() => {
            if (path && overview?.brokerName) load(path, overview.brokerName);
          }}
          onDecide={decide}
          onOpenDatabaseSettings={openDatabaseSettings}
        />
      ) : (
        <div style={{ ...bodyStyle, ...hintStyle }}>The Symbol Manager needs the desktop app.</div>
      )}
    </FloatingWindow>
  );
}

export interface SymbolManagerContentProps {
  overview: SymbolManagerOverview | null;
  view: SymbolManagerView;
  search: SymbolSearch;
  found: FoundBrokerSymbols | null;
  /** The broker's codes of the marked lines. */
  chosen: ReadonlySet<string>;
  watchlists: Watchlist[];
  watchlistId: number | null;
  prices: LiveSymbolPrice[];
  busy: boolean;
  error: string | null;
  note: string;
  now: Date;
  onView: (view: SymbolManagerView) => void;
  onSearch: (search: SymbolSearch) => void;
  onChoose: (chosen: ReadonlySet<string>) => void;
  onWatchlist: (id: number | null) => void;
  onAdd: () => void;
  onLoad: () => void;
  onDecide: (symbol: ManagedSymbol, decision: SymbolDecision) => void;
  onOpenDatabaseSettings: () => void;
}

/** The window without its connections, so that tests can draw every state. */
export function SymbolManagerContent(props: SymbolManagerContentProps) {
  const { overview, view, busy, error, note, now, onView, onLoad, onOpenDatabaseSettings } = props;
  const problem = error ? <div style={errorStyle} role="alert">{error}</div> : null;
  if (!overview || !overview.database) {
    return (
      <div style={bodyStyle}>
        {problem}
        <div>{overview ? 'No database is open.' : 'Reading…'}</div>
      </div>
    );
  }
  if (overview.broker === null) {
    return (
      <div style={bodyStyle}>
        {problem}
        <div>
          <strong>{overview.database.name}</strong> is a local database. To search for symbols, choose a broker as its
          data source first. Import Data works without one.
        </div>
        <div><button type="button" style={buttonStyle} onClick={onOpenDatabaseSettings}>Database Settings…</button></div>
      </div>
    );
  }

  const broker = overview.brokerName ?? overview.broker;
  const questions = questionCount(overview.symbols);
  return (
    <div style={bodyStyle}>
      <div style={rowStyle}>
        <span>
          <strong>{overview.database.name}</strong>
          <span style={hintStyle}> · {broker}: {listText(overview.list, now)}</span>
        </span>
        <button type="button" style={buttonStyle} disabled={busy || overview.brokerName === null} onClick={onLoad}>
          {overview.list ? 'Load again' : 'Load the list'}
        </button>
      </div>
      {overview.brokerName === null ? (
        <div style={errorStyle} role="alert">{broker} is not installed on this PC. Add it in Settings &gt; Brokers.</div>
      ) : null}

      <div role="tablist" aria-label="Symbol Manager" style={buttonsStyle}>
        {([['add', 'Add symbols'], ['mine', `In this database (${overview.symbols.length.toLocaleString('en-US')})`]] as const).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={view === id}
            style={view === id ? { ...buttonStyle, ...tabOnStyle } : buttonStyle}
            onClick={() => onView(id)}
          >
            {label}
          </button>
        ))}
      </div>
      {questions > 0 && view === 'add' ? (
        <div style={noticeStyle} role="status">
          <span>
            {questions === 1 ? '1 symbol has' : `${questions.toLocaleString('en-US')} symbols have`} another name at {broker} and
            {questions === 1 ? ' needs' : ' need'} your answer.
          </span>
          <button type="button" style={buttonStyle} onClick={() => onView('mine')}>Show</button>
        </div>
      ) : null}
      {problem}
      {view === 'add' ? <AddSymbols {...props} broker={broker} overview={overview} /> : <MySymbols {...props} broker={broker} overview={overview} />}
      <div role="status" aria-live="polite" style={hintStyle}>{note}</div>
    </div>
  );
}

type PartProps = SymbolManagerContentProps & { broker: string; overview: SymbolManagerOverview };

function AddSymbols({
  overview, broker, search, found, chosen, watchlists, watchlistId, busy,
  onSearch, onChoose, onWatchlist, onAdd,
}: PartProps) {
  if (!overview.list) {
    return <div style={hintStyle}>The list of {broker} is needed for a search. It is kept on this PC, outside your database.</div>;
  }
  const watchlist = watchlists.find((one) => one.id === watchlistId) ?? null;
  const inWatchlist = new Set((watchlist?.items ?? []).map(symbolName));
  // A symbol that is there already can still go into the watchlist.
  const nameOf = (row: FoundBrokerSymbols['symbols'][number]) => symbolName({ exchange: row.exchange, symbol: row.appSymbol });
  const isDone = (row: FoundBrokerSymbols['symbols'][number]) =>
    row.inDatabase && (watchlist === null || inWatchlist.has(nameOf(row)));
  return (
    <>
      <div style={{ ...buttonsStyle, alignItems: 'center' }}>
        <input
          type="search"
          aria-label="Search in the broker's list"
          placeholder="Such as reliance, nifty bank or nifty 29dec 25000 ce"
          autoFocus
          spellCheck={false}
          style={{ ...inputStyle, flex: '1 1 220px' }}
          value={search.text}
          onChange={(event) => onSearch({ ...search, text: event.target.value })}
        />
        <select
          aria-label="Type"
          style={inputStyle}
          value={search.kind ?? ''}
          onChange={(event) => onSearch({ ...search, kind: (event.target.value || null) as BrokerSymbolKind | null })}
        >
          <option value="">All types</option>
          <option value="share">Shares</option>
          <option value="index">Indices</option>
          <option value="future">Futures</option>
          <option value="call">Call options</option>
          <option value="put">Put options</option>
        </select>
        <select
          aria-label="Exchange"
          style={inputStyle}
          value={search.exchange ?? ''}
          onChange={(event) => onSearch({ ...search, exchange: event.target.value || null })}
        >
          <option value="">All exchanges</option>
          {overview.exchanges.map((one) => <option key={one} value={one}>{one}</option>)}
        </select>
      </div>
      <div style={listStyle}>
        {found && found.symbols.length === 0 ? (
          <div style={{ ...hintStyle, padding: 10 }}>{broker} has no symbol that fits.</div>
        ) : null}
        <table style={tableStyle}>
          <tbody>
            {(found?.symbols ?? []).map((row) => {
              const done = isDone(row);
              return (
                <tr key={row.code}>
                  <td style={{ ...cellStyle, width: 24 }}>
                    <input
                      type="checkbox"
                      aria-label={`Choose ${nameOf(row)}`}
                      checked={chosen.has(row.code)}
                      disabled={done || busy}
                      onChange={(event) => {
                        const next = new Set(chosen);
                        if (event.target.checked) next.add(row.code);
                        else next.delete(row.code);
                        onChoose(next);
                      }}
                    />
                  </td>
                  <td style={cellStyle}><strong>{row.appSymbol}</strong></td>
                  <td style={{ ...cellStyle, ...hintStyle }}>{row.exchange}</td>
                  <td style={cellStyle}>{aboutText(row)}</td>
                  <td style={{ ...cellStyle, ...hintStyle }}>
                    {done && watchlist ? 'in the watchlist' : row.inDatabase ? 'in the database' : ''}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {found && found.total > found.symbols.length ? (
        <div style={hintStyle}>
          The first {found.symbols.length.toLocaleString('en-US')} of {found.total.toLocaleString('en-US')}. Type more to see fewer.
        </div>
      ) : null}
      <div style={rowStyle}>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          Add to
          <select
            aria-label="Watchlist to add to"
            style={{ ...inputStyle, maxWidth: 240 }}
            value={watchlist !== null ? String(watchlist.id) : ''}
            onChange={(event) => onWatchlist(event.target.value ? Number(event.target.value) : null)}
          >
            <option value="">The database only</option>
            {watchlists.map((one) => <option key={one.id} value={String(one.id)}>{one.name}</option>)}
          </select>
        </label>
        <button type="button" style={buttonStyle} disabled={busy || chosen.size === 0} onClick={onAdd}>
          {chosen.size === 0 ? 'Add selected' : `Add ${chosen.size.toLocaleString('en-US')} selected`}
        </button>
      </div>
    </>
  );
}

function MySymbols({ overview, broker, prices, busy, onDecide }: PartProps) {
  const priceOf = new Map(prices.map((price) => [symbolName(price), price]));
  const rank = (symbol: ManagedSymbol) => (symbol.state?.kind === 'question' ? 0 : 1);
  const rows = [...overview.symbols].sort((left, right) => rank(left) - rank(right));
  if (rows.length === 0) {
    return <div style={hintStyle}>No live, added or intraday symbol is in this database yet. Add some from the list.</div>;
  }
  const button = (symbol: ManagedSymbol, decision: SymbolDecision, label: string) => (
    <button
      type="button"
      style={{ ...buttonStyle, whiteSpace: 'nowrap' }}
      aria-label={`${label}: ${symbolName(symbol)}`}
      disabled={busy}
      onClick={() => onDecide(symbol, decision)}
    >
      {label}
    </button>
  );
  return (
    <>
      <div style={listStyle}>
        <table style={tableStyle}>
          <tbody>
            {rows.map((symbol) => {
              const kind = symbol.state?.kind;
              const price = priceOf.get(symbolName(symbol));
              return (
                <tr key={symbolName(symbol)}>
                  <td style={cellStyle}>
                    <strong>{symbol.symbol}</strong> <span style={hintStyle}>{symbol.exchange}</span>
                    {symbol.live ? <span style={liveTagStyle}>live symbol</span> : null}
                  </td>
                  <td style={cellStyle}>{stateText(symbol, broker)}</td>
                  <td style={{ ...cellStyle, whiteSpace: 'nowrap' }}>
                    {price ? <>{price.price} <span style={hintStyle}>{priceTimeText(price.timeUs)}</span></> : null}
                  </td>
                  <td style={cellStyle}>
                    <span style={{ ...buttonsStyle, flexWrap: 'nowrap' }}>
                      {kind === 'question' ? <>{button(symbol, 'yes', 'Yes')}{button(symbol, 'no', 'No')}</> : null}
                      {kind === 'linked' || kind === 'gone' ? button(symbol, 'undo', 'Undo link') : null}
                      {kind === 'notTheSame' ? button(symbol, 'undo', 'Ask again') : null}
                      {symbol.added && !symbol.live ? button(symbol, 'remove', 'Remove') : null}
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div style={hintStyle}>
        A link changes no name and no stored price. It only says where live prices come from.
        {overview.symbolsLeftOut ? ' This database has more symbols than are shown here.' : ''}
      </div>
    </>
  );
}

const bodyStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 10,
  padding: 14,
  height: '100%',
  boxSizing: 'border-box',
  overflowY: 'auto',
};

const listStyle: CSSProperties = {
  flex: '1 1 160px',
  minHeight: 120,
  overflow: 'auto',
  border: '1px solid var(--border2)',
  borderRadius: 4,
};

const tableStyle: CSSProperties = { width: '100%', borderCollapse: 'collapse' };
const cellStyle: CSSProperties = { padding: '5px 8px', borderBottom: '1px solid var(--border)', textAlign: 'left' };
const tabOnStyle: CSSProperties = { borderColor: 'var(--accent)', color: 'var(--accent-text)', fontWeight: 600 };
const liveTagStyle: CSSProperties = { marginLeft: 8, color: 'var(--accent-text)', fontSize: 11 };
const noticeStyle: CSSProperties = {
  ...rowStyle,
  padding: 8,
  borderRadius: 4,
  border: '1px solid var(--accent)',
  background: 'var(--accent-faint)',
};
