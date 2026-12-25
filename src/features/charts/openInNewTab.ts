// Opens a symbol in a chart tab of its own (UX-09). Takes a structural handle,
// which the chart store satisfies, so that it can be tested without the store.

import type { ChartTimeframe } from '@/engine/types';
import type { InstrumentKey, InstrumentSummary } from '@/platform';

export interface NewTabHandle {
  createChartTab(): void;
  setTimeframe(timeframe: ChartTimeframe): void;
  loadInstrument(instrument: InstrumentKey, matched?: InstrumentSummary | null): Promise<unknown>;
}

/** The new tab takes the time frame of the chart shown before, unless another is given. */
export function openInstrumentInNewTab(
  store: NewTabHandle,
  { exchange, symbol }: InstrumentKey,
  timeframe?: ChartTimeframe,
): Promise<unknown> {
  store.createChartTab();
  if (timeframe) store.setTimeframe(timeframe);
  return store.loadInstrument({ exchange, symbol }, null);
}

/** `EXCHANGE:SYMBOL`, as the live feed writes it. A symbol may hold a colon, an exchange name may not. */
export function instrumentKeyOf(text: string): InstrumentKey | null {
  const at = text.indexOf(':');
  if (at <= 0 || at === text.length - 1) return null;
  return { exchange: text.slice(0, at), symbol: text.slice(at + 1) };
}
