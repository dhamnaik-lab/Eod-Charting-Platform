// Volume for the intraday chart of an index.
//
// Record: docs/changes/2026-12-31_IST_INDEX_VOLUME_FROM_FUTURE.md.
//
// Nobody trades an index, so no broker sends a volume for it. Its nearest future has one. A chart of an index in
// seconds, minutes or hours takes the volume of that future, bar by bar, and each such bar says so in `volumeFrom`.
//
// - It is joined only to the bars that a chart holds. Nothing is stored, and the index's own files stay as they are.
// - Only a day on which the index has no volume of its own takes it, so that one day never mixes two kinds of volume.
// - Only bars that begin at the same moment go together. Nothing is estimated.
// - Which exchange has the futures of an index, under which name, and how far apart its contracts end, is said by the
//   exchange profile of a market plugin. No market is named here, and none is assumed.

import { chartTimeframeParts } from '@/engine/chartTimeframeKind';
import type { OHLCBar } from '@/engine/types';
import type { DesktopApi, InstrumentKey, IntradayHistoryBar } from '@/platform';
import { normalizeExchangeCode, resolveExchangeProfile } from '@/plugins/exchangeProfiles';
import type { IndexFuturesSource } from '@/plugins/types';

const DAY_MS = 86_400_000;
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
/** The name of a future in the app, such as `NIFTY-29DEC2026-FUT`. */
const FUTURE_NAME = /^(.+)-(\d{2})([A-Z]{3})(\d{4})-FUT$/;
const PAGE_BARS = 4_096;
const MOST_PAGES = 64;
/** The list of contracts is read again after this time: one can be added while a chart is open. */
const LIST_IS_NEW_MS = 60_000;
const UNIT_US: Partial<Record<string, number>> = { s: 1_000_000, m: 60_000_000, h: 3_600_000_000 };

export interface IndexFuture extends InstrumentKey {
  /** Its last day, counted from 1 January 1970, as `dayKey` of a bar. */
  lastDay: number;
  /** Before this day it is not taken for the nearest one. Null without such a day. */
  firstDay: number | null;
}

const upper = (text: string) => text.trim().toUpperCase();

/** How long a bar of this time frame is, or null when its bars do not begin at a time on the clock. */
function barLengthUs(timeframe: string): number | null {
  const parts = chartTimeframeParts(timeframe);
  const unit = parts ? UNIT_US[parts.unit] : undefined;
  return parts && unit ? parts.count * unit : null;
}

/** Where the futures of this symbol are, or null when it is no index with futures. */
function futuresSourceOf(instrument: InstrumentKey): IndexFuturesSource | null {
  const futures = resolveExchangeProfile(instrument.exchange).indexFutures;
  if (!futures || (futures.onlySymbols && !futures.onlySymbols.includes(upper(instrument.symbol)))) return null;
  return futures;
}

/** True when a chart of this symbol and time frame can take the volume of a future. */
export function canTakeFuturesVolume(instrument: InstrumentKey | null, timeframe: string): boolean {
  return instrument !== null && barLengthUs(timeframe) !== null && futuresSourceOf(instrument) !== null;
}

/** This symbol as a future of the index, or null when it is something else. Only the exact name counts. */
export function asFutureOf(index: InstrumentKey, other: InstrumentKey): IndexFuture | null {
  const source = futuresSourceOf(index);
  if (!source || normalizeExchangeCode(other.exchange) !== normalizeExchangeCode(source.exchange)) return null;
  const [, underlying, day, month, year] = FUTURE_NAME.exec(upper(other.symbol)) ?? [];
  const wanted = source.underlyings?.[upper(index.symbol)] ?? index.symbol;
  if (underlying !== upper(wanted) || !MONTHS.includes(month)) return null;
  const lastDay = Date.UTC(Number(year), MONTHS.indexOf(month), Number(day)) / DAY_MS;
  const firstDay = source.mostDaysAhead === undefined ? null : lastDay - source.mostDaysAhead;
  return { exchange: other.exchange, symbol: other.symbol, lastDay, firstDay };
}

/** The future that is the nearest one on this day. On its last day it still is. */
export function nearestFuture(futures: readonly IndexFuture[], dayKey: number | undefined): IndexFuture | null {
  if (dayKey === undefined) return null;
  let nearest: IndexFuture | null = null;
  for (const future of futures) {
    if (future.lastDay < dayKey || (future.firstDay !== null && future.firstDay > dayKey)) continue;
    if (!nearest || future.lastDay < nearest.lastDay) nearest = future;
  }
  return nearest;
}

/** `JAN FUT` for `NIFTY-25JAN2027-FUT`, for the small places of a chart. */
export function shortFutureName(symbol: string): string {
  const month = FUTURE_NAME.exec(upper(symbol))?.[3];
  return month ? `${month} FUT` : symbol;
}

/** The days on which the index has a volume of its own. */
function daysWithOwnVolume(bars: readonly OHLCBar[]): Set<number | undefined> {
  return new Set(bars.filter((bar) => bar.volume > 0 && bar.volumeFrom === undefined).map((bar) => bar.dayKey));
}

/**
 * The bars with the volume of this future, where it is the nearest one. With `isWhole`, a bar without trades of the
 * future has the volume 0 on each day that the future has bars. Without it, such a bar stays as it is.
 */
function joinVolume(
  bars: OHLCBar[],
  futures: readonly IndexFuture[],
  future: IndexFuture,
  ofFuture: readonly Pick<IntradayHistoryBar, 'startUs' | 'volume'>[],
  ownDays: ReadonlySet<number | undefined>,
  isWhole: boolean,
): OHLCBar[] {
  const volumes = new Map(ofFuture.map((bar) => [Math.floor(bar.startUs / 1_000), bar.volume]));
  const takes = (bar: OHLCBar) => !ownDays.has(bar.dayKey) && nearestFuture(futures, bar.dayKey) === future;
  const days = new Set(bars.filter((bar) => volumes.has(bar.timestamp) && takes(bar)).map((bar) => bar.dayKey));
  if (days.size === 0) return bars;
  return bars.map((bar) => {
    if (!days.has(bar.dayKey)) return bar;
    const volume = volumes.get(bar.timestamp);
    return volume === undefined && !isWhole ? bar : { ...bar, volume: volume ?? 0, volumeFrom: future.symbol };
  });
}

async function readFutureBars(
  api: Pick<DesktopApi, 'getIntradayHistory'>,
  future: IndexFuture,
  timeFrame: string,
  fromUs: number,
  toUs: number,
): Promise<IntradayHistoryBar[]> {
  const pages: IntradayHistoryBar[][] = [];
  let before: string | null = null;
  for (let read = 0; read < MOST_PAGES; read += 1) {
    const result: Awaited<ReturnType<DesktopApi['getIntradayHistory']>> = await api.getIntradayHistory({
      version: 1, symbol: future.symbol, exchange: future.exchange, timeFrame, fromUs, toUs, limit: PAGE_BARS,
      ...(before !== null ? { before } : {}),
    });
    pages.unshift(result.bars);
    before = result.historyPage.nextBefore;
    if (before === null) break;
  }
  return pages.flat();
}

/** Stored bars of an index with the stored volume of its futures. The same bars when there is none. */
export async function withStoredFuturesVolume(
  api: Pick<DesktopApi, 'getIntradayHistory'>,
  futures: readonly IndexFuture[],
  timeframe: string,
  bars: OHLCBar[],
): Promise<OHLCBar[]> {
  const lengthUs = barLengthUs(timeframe);
  if (lengthUs === null || futures.length === 0) return bars;
  const ownDays = daysWithOwnVolume(bars);
  const spans = new Map<IndexFuture, { fromUs: number; toUs: number }>();
  for (const bar of bars) {
    const future = ownDays.has(bar.dayKey) ? null : nearestFuture(futures, bar.dayKey);
    if (!future) continue;
    const startUs = bar.timestamp * 1_000;
    spans.set(future, { fromUs: spans.get(future)?.fromUs ?? startUs, toUs: startUs + lengthUs });
  }
  let joined = bars;
  for (const [future, { fromUs, toUs }] of spans) {
    try {
      const ofFuture = await readFutureBars(api, future, timeframe, fromUs, toUs);
      joined = joinVolume(joined, futures, future, ofFuture, ownDays, true);
    } catch {
      // The chart has its prices. The next read tries again.
    }
  }
  return joined;
}

/** The future whose live volume a chart takes now, by the newest bar that it holds. */
export function liveFutureOf(futures: readonly IndexFuture[], held: readonly OHLCBar[]): IndexFuture | null {
  return nearestFuture(futures, held[held.length - 1]?.dayKey);
}

/** The newest bars of an index with those of its future. A bar that the future has none for stays without a volume. */
export function withLiveFuturesVolume(
  bars: OHLCBar[],
  held: readonly OHLCBar[],
  futures: readonly IndexFuture[],
  future: IndexFuture,
  ofFuture: readonly IntradayHistoryBar[],
): OHLCBar[] {
  const firstDay = bars[0]?.dayKey;
  let first = held.length;
  while (first > 0 && firstDay !== undefined && (held[first - 1].dayKey ?? 0) >= firstDay) first -= 1;
  const ownDays = daysWithOwnVolume([...held.slice(first), ...bars]);
  return joinVolume(bars, futures, future, ofFuture, ownDays, false);
}

/**
 * Newest bars that came without a volume keep the one of the future that the chart holds for them: a read of the future
 * can fail, and after a save its newest trades can still be only in memory. The read then has a 0 where the chart
 * already shows a volume.
 */
export function keepFuturesVolume(held: readonly OHLCBar[], from: number, bars: OHLCBar[]): OHLCBar[] {
  if (!bars.some((bar) => bar.volume === 0)) return bars;
  const known = new Map<number, OHLCBar>();
  for (let index = from; index < held.length; index += 1) {
    if (held[index].volumeFrom !== undefined) known.set(held[index].timestamp, held[index]);
  }
  if (known.size === 0) return bars;
  return bars.map((bar) => {
    const before = bar.volume === 0 ? known.get(bar.timestamp) : undefined;
    // A 0 of another future is news: the chart goes by another contract now.
    if (!before || (bar.volumeFrom !== undefined && bar.volumeFrom !== before.volumeFrom)) return bar;
    return { ...bar, volume: before.volume, volumeFrom: before.volumeFrom };
  });
}

/** Knows which futures of an index the open database has. */
export function createIndexFuturesList(
  getApi: () => Partial<Pick<DesktopApi, 'getSymbolManager'>> | null,
  getDatabasePath: () => string | null,
  now: () => number = Date.now,
) {
  let list: { databasePath: string | null; at: number; symbols: Promise<readonly InstrumentKey[]> } | null = null;
  let read: { databasePath: string | null; symbols: readonly InstrumentKey[] } | null = null;
  /** By list and index: a chart asks with each live price, and a list can have thousands of symbols. */
  const found = new WeakMap<readonly InstrumentKey[], Map<string, IndexFuture[]>>();
  const futuresIn = (index: InstrumentKey, symbols: readonly InstrumentKey[]): IndexFuture[] => {
    const ofList = found.get(symbols) ?? new Map<string, IndexFuture[]>();
    found.set(symbols, ofList);
    const name = `${index.exchange}:${index.symbol}`;
    const futures = ofList.get(name) ?? symbols.flatMap((symbol) => asFutureOf(index, symbol) ?? []);
    ofList.set(name, futures);
    return futures;
  };
  return {
    /** Reads the list when it is not new any more. */
    of: async (index: InstrumentKey): Promise<IndexFuture[]> => {
      const api = getApi();
      const databasePath = getDatabasePath();
      if (typeof api?.getSymbolManager !== 'function') return [];
      if (!list || list.databasePath !== databasePath || now() - list.at >= LIST_IS_NEW_MS) {
        const mine = { databasePath, at: now(), symbols: Promise.resolve<readonly InstrumentKey[]>([]) };
        mine.symbols = api.getSymbolManager().then(
          ({ symbols }) => {
            if (list === mine) read = { databasePath, symbols };
            return symbols;
          },
          () => {
            if (list === mine) list = null;
            return [];
          },
        );
        list = mine;
      }
      return futuresIn(index, await list.symbols);
    },
    /** What was read last, without waiting. */
    known: (index: InstrumentKey): IndexFuture[] =>
      (read && read.databasePath === getDatabasePath() ? futuresIn(index, read.symbols) : []),
    forget: () => { list = null; },
  };
}
