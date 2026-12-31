// Past prices of the connected broker. The app loads those of the live symbols
// by itself; here the symbols of open charts are asked for too, and the charts
// read their bars again when some were stored.

import { create } from 'zustand';
import { asFutureOf } from '@/features/charts/indexFuturesVolume';
import { notifyIntradayImported } from '@/features/intraday/intradayImportEvents';
import type { DesktopApi, InstrumentKey, PastPricesStatus } from '@/platform';
import { isBrokerConnectedHere, useDataSourceStore } from './dataSourceStore';

export const usePastPricesStore = create<{ past: PastPricesStatus | null }>(() => ({ past: null }));

export interface ChartSymbols {
  /** The symbols of the charts on screen. */
  onScreen: () => readonly InstrumentKey[];
  /** The symbols of all charts. */
  all: () => readonly InstrumentKey[];
  subscribe: (changed: () => void) => () => void;
}

const nameOf = ({ exchange, symbol }: InstrumentKey) => `${exchange}:${symbol}`.toUpperCase();

/** Follows the loading from the start of the app. The returned function stops it. */
export function followPastPrices(api: Pick<DesktopApi, 'loadPastPrices' | 'onPastPrices'>, charts: ChartSymbols): () => void {
  /** Asked for since this connection was made. */
  const asked = new Set<string>();
  let changedAny = false;

  const look = () => {
    const connected = isBrokerConnectedHere()
      && useDataSourceStore.getState().brokers?.feed?.phase === 'connected';
    const databasePath = useDataSourceStore.getState().source?.database?.path;
    if (!connected || !databasePath) {
      if (!isBrokerConnectedHere()) asked.clear();
      return;
    }
    for (const instrument of charts.onScreen()) {
      const name = nameOf(instrument);
      if (asked.has(name)) continue;
      asked.add(name);
      const { exchange, symbol } = instrument;
      api.loadPastPrices({ databasePath, exchange, symbol }).catch(() => {
        // The chart shows what is stored. It is asked for again after the next Connect.
      });
    }
  };

  const hear = (past: PastPricesStatus) => {
    usePastPricesStore.setState({ past });
    // Another database can be open. Its charts have other prices.
    if (past.databasePath !== useDataSourceStore.getState().source?.database?.path) return;
    changedAny ||= past.changed.length > 0;
    const changed = new Set(past.changed.map(nameOf));
    // The chart of an index can show the volume of its future.
    const takesNew = (chart: InstrumentKey) => changed.has(nameOf(chart)) || past.changed.some((one) => asFutureOf(chart, one));
    const symbols = new Set(charts.all().filter(takesNew).map(nameOf));
    // At the end also without a chart, so that the lists of symbols are read again.
    const ended = !past.loading && changedAny;
    if (ended) changedAny = false;
    if (symbols.size > 0 || ended) notifyIntradayImported({ newestTicksOnly: false, symbols });
  };

  const stops = [charts.subscribe(look), useDataSourceStore.subscribe(look), api.onPastPrices(hear)];
  look();
  return () => stops.forEach((stop) => stop());
}
