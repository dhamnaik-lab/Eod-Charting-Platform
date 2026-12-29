// Charts and the Watchlist panel that move with each price of a running feed.
//
// A feed says up to four times a second that something came. Each time the charts on screen take in
// their newest bars, and once a second the Watchlist panel its prices. Without a feed nothing runs.

import { create } from 'zustand';
import { watchlistClosesKey } from '@/features/watchlists/watchlistCloses';
import type { DesktopApi } from '@/platform';

export interface LivePrice {
  price: number;
  /** The day of the price on this PC, as YYYY-MM-DD. */
  day: string;
}

const NO_PRICES: ReadonlyMap<string, LivePrice> = new Map();
const PRICES_EVERY_MS = 1_000;

/** The last price of each symbol of the running feed, by `EXCHANGE:SYMBOL`. */
export const useLivePricesStore = create<{ prices: ReadonlyMap<string, LivePrice> }>(() => ({ prices: NO_PRICES }));

function dayOf(timeMs: number): string {
  const time = new Date(timeMs);
  const two = (value: number) => String(value).padStart(2, '0');
  return `${time.getFullYear()}-${two(time.getMonth() + 1)}-${two(time.getDate())}`;
}

/** The closes of a watchlist row with the live price as the close of its day. */
export function withLivePrice<Row extends { closes: readonly number[]; lastDate: string | null }>(
  row: Row,
  live: LivePrice | undefined,
): Pick<Row, 'closes' | 'lastDate'> {
  if (!live || (row.lastDate === null && row.closes.length > 0) || (row.lastDate ?? '') > live.day) return row;
  const before = row.lastDate === live.day ? row.closes.slice(0, -1) : row.closes;
  return { closes: [...before, live.price], lastDate: live.day };
}

export interface LiveChartFollower {
  followLiveCharts: (isReplay?: boolean) => void;
  endLiveCharts: () => void;
}

/** Follows the feed from the start of the app. The returned function stops it. */
export function followLiveCharts(
  api: Pick<DesktopApi, 'onLiveFeedStatus' | 'getLiveSymbolPrices'>,
  charts: LiveChartFollower,
  now: () => number = Date.now,
): () => void {
  let askedAt = -PRICES_EVERY_MS;
  let asking = false;
  let runs = 0;
  const askPrices = () => {
    if (asking || now() - askedAt < PRICES_EVERY_MS) return;
    askedAt = now();
    asking = true;
    const run = runs;
    api.getLiveSymbolPrices().then(
      (found) => {
        if (run !== runs) return;
        const prices = found.map((one) => [
          watchlistClosesKey(one.exchange, one.symbol),
          { price: Number(one.price), day: dayOf(one.timeUs / 1_000) },
        ] as const);
        useLivePricesStore.setState({ prices: new Map(prices) });
      },
      () => {
        // The panel keeps what it shows. The next second asks again.
      },
    ).finally(() => { asking = false; });
  };
  const end = () => {
    runs += 1;
    charts.endLiveCharts();
    if (useLivePricesStore.getState().prices.size > 0) useLivePricesStore.setState({ prices: NO_PRICES });
  };
  const stop = api.onLiveFeedStatus((status) => {
    if (status.state === 'stopped') {
      end();
      return;
    }
    // Only a replay knows how many ticks it has.
    charts.followLiveCharts(status.progressTotal > 0);
    askPrices();
  });
  return () => {
    stop();
    end();
  };
}
