import { resolveExchangeProfile } from '@/plugins/exchangeProfiles';
import type { ScaleY } from './types';

/**
 * The decimals of the prices of an exchange. No database holds the tick size of an instrument, and its bars do not
 * tell it: prices that were adjusted for a split, bricks and Heikin Ashi candles have up to four decimals of their
 * own. Undefined for an exchange whose plugin gives none: a label then takes them from the size of its number.
 */
export function decimalsOfExchange(exchange: string): number | undefined {
  return resolveExchangeProfile(exchange).priceDecimals;
}

/**
 * A price that was taken from a place on the screen, without the digits that no one put there: with the
 * decimals of the instrument, or as many more as it takes to stay within a quarter of a pixel.
 */
export function roundToScreen(price: number, scaleY: Pick<ScaleY, 'toPixel' | 'toPrice' | 'decimals'>): number {
  const perPixel = Math.abs(scaleY.toPrice(scaleY.toPixel(price) + 1) - price);
  if (!Number.isFinite(price) || !(perPixel > 0)) return price;
  const digits = Math.max(scaleY.decimals ?? 0, Math.ceil(-Math.log10(perPixel / 2)));
  return Number(price.toFixed(Math.min(12, Math.max(0, digits))));
}
