// The last daily closes of the watchlist rows on screen (UX-08).
//
// A row used to show its change only when the symbol's daily bars were loaded
// already, by a chart. Now the rows on screen are read in one request, in the
// price mode of the charts. The rows further down are read when they are
// scrolled to. Nothing is stored on disk.

import { create } from 'zustand';
import type { DesktopApi, InstrumentKey } from '@/platform';
import { resolveExchangeProfile } from '@/plugins/exchangeProfiles';
import { WATCHLIST_SPARKLINE_POINTS } from './watchlistRowVisuals';

export interface WatchlistCloses {
  /** The day of the last close, or null when nothing is stored for the symbol. */
  lastDate: string | null;
  /** Oldest first. */
  closes: readonly number[];
  /** The state of the daily data that these were read from. */
  revision: number;
}

interface WatchlistClosesState {
  rows: ReadonlyMap<string, WatchlistCloses>;
  /** Goes up each time stored daily prices may have changed. */
  revision: number;
}

export interface WatchlistClosesRequest {
  databasePath: string | null;
  adjusted: boolean;
  includeDividendAdjustments: boolean;
  includeRightsAdjustments: boolean;
  /** The rows on screen. */
  items: readonly InstrumentKey[];
}

/** The most symbols that one request may name. */
const MAX_SYMBOLS_PER_READ = 200;
/** Lets a scroll come to rest first. */
const READ_DELAY_MS = 60;
/** A feed saves often. Rows that show a close already are read again at most this often. */
const REREAD_INTERVAL_MS = 3_000;

const NO_ROWS: ReadonlyMap<string, WatchlistCloses> = new Map();

export const useWatchlistClosesStore = create<WatchlistClosesState>(() => ({ rows: NO_ROWS, revision: 0 }));

export function watchlistClosesKey(exchange: string, symbol: string): string {
  return `${exchange.trim().toUpperCase()}:${symbol.trim().toUpperCase()}`;
}

/** Called when stored daily prices may have changed: an import, a sync, a feed's save, another database. */
export function markDailyClosesChanged(): void {
  useWatchlistClosesStore.setState((state) => ({ revision: state.revision + 1 }));
}

function scopeOf(request: WatchlistClosesRequest): string {
  return [
    request.databasePath ?? '',
    request.adjusted, request.includeDividendAdjustments, request.includeRightsAdjustments,
  ].join('|');
}

/** Reads the rows on screen, one request at a time. `want` says what is on screen now. */
export function createWatchlistClosesReader(getApi: () => Pick<DesktopApi, 'getLatestCloses'> | null) {
  let wanted: WatchlistClosesRequest | null = null;
  let scope = '';
  let timer: ReturnType<typeof setTimeout> | null = null;
  let reading = false;
  let lastReadAt = Number.NEGATIVE_INFINITY;

  const stopTimer = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };

  const outdated = (): InstrumentKey[] => {
    if (!wanted?.databasePath) return [];
    const { rows, revision } = useWatchlistClosesStore.getState();
    return wanted.items
      .filter((item) => rows.get(watchlistClosesKey(item.exchange, item.symbol))?.revision !== revision)
      .slice(0, MAX_SYMBOLS_PER_READ);
  };

  const plan = () => {
    stopTimer();
    if (reading) return;
    const items = outdated();
    if (items.length === 0) return;
    const { rows } = useWatchlistClosesStore.getState();
    const someAreEmpty = items.some((item) => !rows.has(watchlistClosesKey(item.exchange, item.symbol)));
    const wait = someAreEmpty ? READ_DELAY_MS : Math.max(READ_DELAY_MS, lastReadAt + REREAD_INTERVAL_MS - Date.now());
    timer = setTimeout(() => void read(), wait);
  };

  const read = async () => {
    timer = null;
    const api = getApi();
    const request = wanted;
    const items = outdated();
    if (typeof api?.getLatestCloses !== 'function' || !request || items.length === 0) return;
    const { revision } = useWatchlistClosesStore.getState();
    const readScope = scope;
    reading = true;
    let read: ReadonlyMap<string, Pick<WatchlistCloses, 'lastDate' | 'closes'>> = new Map();
    try {
      const result = await api.getLatestCloses({
        symbols: items.map(({ symbol, exchange }) => ({ symbol, exchange })),
        sessions: WATCHLIST_SPARKLINE_POINTS,
        adjusted: request.adjusted,
        includeDividendAdjustments: request.includeDividendAdjustments,
        includeRightsAdjustments: request.includeRightsAdjustments,
      });
      read = new Map(result.rows.map((row) => [watchlistClosesKey(row.exchange, row.symbol), row]));
    } catch {
      // The rows keep what they show. They are read again when the data changes next.
    }
    reading = false;
    lastReadAt = Date.now();
    if (scope === readScope) {
      useWatchlistClosesStore.setState((state) => {
        const rows = new Map(state.rows);
        for (const item of items) {
          const key = watchlistClosesKey(item.exchange, item.symbol);
          const row = read.get(key) ?? rows.get(key) ?? { lastDate: null, closes: [] };
          rows.set(key, { lastDate: row.lastDate, closes: row.closes, revision });
        }
        return { rows };
      });
    }
    plan();
  };

  return {
    /** Null when no watchlist row shows a price. */
    want(request: WatchlistClosesRequest | null): void {
      wanted = request;
      if (request) {
        const nextScope = scopeOf(request);
        if (nextScope !== scope) {
          // Prices of another database or price mode would read as a price move.
          scope = nextScope;
          useWatchlistClosesStore.setState({ rows: NO_ROWS });
        }
      }
      plan();
    },
    stop(): void {
      wanted = null;
      stopTimer();
    },
  };
}

/** A price for a narrow row, in the number style of its exchange and without a currency sign. */
export function formatWatchlistPrice(price: number | null | undefined, exchange: string): string {
  if (typeof price !== 'number' || !Number.isFinite(price)) return '';
  const size = Math.abs(price);
  const digits = size >= 1_000_000 ? 0 : size > 0 && size < 1 ? 4 : 2;
  const options = { minimumFractionDigits: digits, maximumFractionDigits: digits };
  try {
    return price.toLocaleString(resolveExchangeProfile(exchange).numberLocale ?? 'en-US', options);
  } catch {
    return price.toLocaleString('en-US', options);
  }
}
