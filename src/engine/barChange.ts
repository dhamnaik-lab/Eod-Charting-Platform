// The price a bar's change is measured from (UX-01).
//
// A daily bar, and a bar of a longer time frame, is measured from its previous
// close, or from its own open when that is missing. An intraday bar is measured
// from the close of the trading day before it. One bar's own move is not the
// day's change, so without that close an intraday bar has no change to show.

import type { OHLCBar } from './types';

function isUsablePrice(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

/** The price the bar's change is measured from. Null when the change is not known. */
export function changeReferenceOf(
  bar: Pick<OHLCBar, 'open' | 'prevClose'>,
  { intraday, suppressOpenFallback }: { intraday: boolean; suppressOpenFallback: boolean },
): number | null {
  if (isUsablePrice(bar.prevClose)) return bar.prevClose;
  if (intraday || suppressOpenFallback) return null;
  return bar.prevClose ?? bar.open;
}

/**
 * The price that decides the colour of the last price. An intraday bar whose
 * previous day's close is not known goes by its own open.
 */
export function lastPriceColorReference(
  bar: Pick<OHLCBar, 'open' | 'prevClose'>,
  intraday: boolean,
): number | undefined {
  if (!intraday || isUsablePrice(bar.prevClose)) return bar.prevClose;
  return bar.open;
}
