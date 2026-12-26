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
  /** UX-22: the newest stored day of each exchange, by its name in capitals. An exchange that is not here is not known. */
  newestDates: ReadonlyMap<string, string>;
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
const NO_DATES: ReadonlyMap<string, string> = new Map();

export const useWatchlistClosesStore = create<WatchlistClosesState>(() => ({
  rows: NO_ROWS, revision: 0, newestDates: NO_DATES,
}));

export function watchlistClosesKey(exchange: string, symbol: string): string {
  return `${exchange.trim().toUpperCase()}:${symbol.trim().toUpperCase()}`;
}

function exchangeKey(exchange: string): string {
  return exchange.trim().toUpperCase();
}

const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * UX-22: the day of a row's last price when it is older than the newest day stored for its
 * exchange, else null. When either day is not known the price is shown as today's.
 */
export function staleWatchlistDate(
  lastDate: string | null | undefined,
  newestDate: string | null | undefined,
): string | null {
  if (!lastDate || !newestDate || !ISO_DAY.test(lastDate) || !ISO_DAY.test(newestDate)) return null;
  return lastDate < newestDate ? lastDate : null;
}

/**
 * UX-22: the closes a row shows, and the day of the last of them. An open chart has them at once.
 * A chart in a hidden tab keeps its old bars after an import until it is shown again, so closes
 * read from the stored prices win when their day is later.
 */
export function pickWatchlistCloses(
  loaded: Pick<WatchlistCloses, 'lastDate' | 'closes'>,
  read: Pick<WatchlistCloses, 'lastDate' | 'closes'> | undefined,
): Pick<WatchlistCloses, 'lastDate' | 'closes'> {
  if (loaded.closes.length < 2) return read ?? { closes: loaded.closes, lastDate: null };
  const readIsLater = read !== undefined && read.closes.length >= 2
    && read.lastDate !== null && loaded.lastDate !== null
    && ISO_DAY.test(read.lastDate) && ISO_DAY.test(loaded.lastDate)
    && read.lastDate > loaded.lastDate;
  return readIsLater ? read : loaded;
}

/** The newest stored day of an exchange, or null when it is not known. */
export function selectNewestDate(state: Pick<WatchlistClosesState, 'newestDates'>, exchange: string): string | null {
  return state.newestDates.get(exchangeKey(exchange)) ?? null;
}

/** "2026-03-12" as "12 Mar 26" for a narrow row, or as "12 Mar 2026" for a tooltip. */
export function formatWatchlistDate(date: string, fullYear = false): string {
  const parts = ISO_DAY.exec(date);
  const month = parts ? MONTHS[Number(parts[2]) - 1] : undefined;
  if (!parts || !month) return date;
  return `${Number(parts[3])} ${month} ${fullYear ? parts[1] : parts[1]!.slice(2)}`;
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
    let newestDates: Array<{ exchange: string; date: string }> = [];
    try {
      const result = await api.getLatestCloses({
        symbols: items.map(({ symbol, exchange }) => ({ symbol, exchange })),
        sessions: WATCHLIST_SPARKLINE_POINTS,
        adjusted: request.adjusted,
        includeDividendAdjustments: request.includeDividendAdjustments,
        includeRightsAdjustments: request.includeRightsAdjustments,
        dataRevision: revision,
      });
      read = new Map(result.rows.map((row) => [watchlistClosesKey(row.exchange, row.symbol), row]));
      newestDates = result.newestDates ?? [];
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
        // Mostly the same days again; the map is replaced only when a day changes, so no row draws again.
        const changed = newestDates.filter(({ exchange, date }) => state.newestDates.get(exchangeKey(exchange)) !== date);
        if (changed.length === 0) return { rows };
        const dates = new Map(state.newestDates);
        for (const { exchange, date } of changed) dates.set(exchangeKey(exchange), date);
        return { rows, newestDates: dates };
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
          useWatchlistClosesStore.setState({ rows: NO_ROWS, newestDates: NO_DATES });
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
