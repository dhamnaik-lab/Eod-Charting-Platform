// H-20: drawings and prices that are adjusted for splits, bonuses, rights and dividends.
//
// An adjusted daily chart shows a price of before a 1:5 split as a fifth of it, the plain chart shows
// it as it was traded, and an intraday chart is always plain. A drawing remembers the prices the user
// set and on which of these scales, so that it stays on its candles when the scale changes: by the
// switch "Adjusted", by another time frame, or by a new split. The prices that were set are never
// rewritten: what is shown is worked out from them each time.

import type { ChartDrawing, DrawingPriceBasis } from '@/engine/types';

/** From this day on (days since 1 January 1970) a plain price is the shown price times the factor. */
export interface PriceFactorStep {
  fromDay: number;
  factor: number;
}

/** Oldest first. Without steps the chart shows plain prices. */
export type PriceFactors = readonly PriceFactorStep[];

export const PLAIN_PRICES: PriceFactors = [];

const MS_PER_DAY = 86_400_000;

/** Prices are rounded to 4 decimals, so the same factor comes out a little different from day to day. */
const sameFactor = (a: number, b: number) => Math.abs(a - b) <= 2e-4 * Math.max(a, b);

/**
 * The steps between shown and plain prices, from the closes of both. A day that is missing in one
 * of them is left out. Null when they have no day in common.
 */
export function buildPriceFactors(
  shown: ReadonlyArray<{ date: string; close: number }>,
  plain: ReadonlyArray<{ date: string; close: number }>,
): PriceFactors | null {
  const plainCloses = new Map(plain.map((row) => [row.date, row.close]));
  const steps: PriceFactorStep[] = [];
  let bestClose = 0;
  for (const { date, close } of shown) {
    const plainClose = plainCloses.get(date);
    const fromDay = Date.parse(`${date.slice(0, 10)}T00:00:00Z`) / MS_PER_DAY;
    if (!plainClose || !(plainClose > 0) || !(close > 0) || !Number.isFinite(fromDay)) continue;
    const factor = plainClose / close;
    const last = steps[steps.length - 1];
    // How far rounding can move the factor of this day. A cheap share after a big split has few digits left.
    const doubt = 0.6e-4 / close + 0.6e-4 / Math.max(bestClose, close);
    if (last && (sameFactor(last.factor, factor) || Math.abs(last.factor - factor) <= doubt * factor)) {
      // The highest price of a stretch gives its factor best.
      if (close > bestClose) {
        last.factor = factor;
        bestClose = close;
      }
      continue;
    }
    steps.push({ fromDay, factor });
    bestClose = close;
  }
  if (steps.length === 0) return null;
  return steps.every(({ factor }) => sameFactor(factor, 1)) ? PLAIN_PRICES : steps;
}

export function priceFactorAt(factors: PriceFactors, day: number): number {
  let found = factors[0]?.factor ?? 1;
  for (const { fromDay, factor } of factors) {
    if (fromDay > day) break;
    found = factor;
  }
  return found;
}

/** Drawings in the pane of an indicator are set on its values, not on prices. */
export function isInPricePane({ paneId }: { paneId?: string }): boolean {
  return paneId === undefined || paneId === 'price';
}

interface PriceSlot {
  price: number;
  /** The time of its point. Null for a level, which has none. */
  timestamp: number | null | undefined;
}

/** Every price of a drawing with the time it belongs to. A distance in prices goes with the first point. */
function pricesOf(drawing: ChartDrawing): PriceSlot[] {
  if ('anchors' in drawing) return drawing.anchors.map(({ price, timestamp }) => ({ price, timestamp }));
  if ('startIndex' in drawing) {
    const settings = drawing.toolSettings?.fibonacci;
    return [
      { price: drawing.startPrice, timestamp: drawing.startTimestamp },
      { price: drawing.endPrice, timestamp: drawing.endTimestamp },
      ...(drawing.kind === 'channel' ? [{ price: drawing.offset, timestamp: drawing.startTimestamp }] : []),
      ...(settings?.kind === 'fibSpiral' && settings.basisPerp ? [{ price: settings.basisPerp.priceDelta, timestamp: drawing.startTimestamp }] : []),
    ];
  }
  if (drawing.kind === 'hline') return [{ price: drawing.price, timestamp: null }];
  return drawing.kind === 'vline' ? [] : [{ price: drawing.price, timestamp: drawing.anchorTimestamp }];
}

function withPrices(drawing: ChartDrawing, prices: readonly number[]): ChartDrawing {
  if ('anchors' in drawing) {
    return { ...drawing, anchors: drawing.anchors.map((anchor, index) => ({ ...anchor, price: prices[index] })) } as ChartDrawing;
  }
  if ('startIndex' in drawing) {
    const moved = { ...drawing, startPrice: prices[0], endPrice: prices[1] } as Extract<ChartDrawing, { startIndex: number }>;
    if (moved.kind === 'channel') return { ...moved, offset: prices[2] };
    const settings = moved.toolSettings?.fibonacci;
    if (settings?.kind === 'fibSpiral' && settings.basisPerp) {
      return { ...moved, toolSettings: { ...moved.toolSettings, fibonacci: { ...settings, basisPerp: { ...settings.basisPerp, priceDelta: prices[2] } } } } as ChartDrawing;
    }
    return moved;
  }
  return drawing.kind === 'vline' ? drawing : ({ ...drawing, price: prices[0] } as ChartDrawing);
}

export interface PriceBasisContext {
  /** The day of the newest bar, for a level: it belongs to the prices of the day it is set on. */
  lastDay: number | null;
  /** The day of a point. */
  dayOf: (timestamp: number, drawing: ChartDrawing) => number;
}

const isSame = (a: readonly unknown[], b: readonly unknown[]) => a.length === b.length && a.every((value, index) => value === b[index]);

function tidy(price: number): number {
  const digits = Math.abs(price) >= 1 ? 1e4 : 1e6;
  return Math.round(price * digits) / digits;
}

/**
 * The drawing with its prices on the scale of the chart. A point that has no memory of its scale, or whose
 * price or day was changed since, is taken to be right as it is, and remembers this scale.
 */
export function drawingOnPrices(drawing: ChartDrawing, factors: PriceFactors, { lastDay, dayOf }: PriceBasisContext): ChartDrawing {
  const slots = isInPricePane(drawing) ? pricesOf(drawing) : [];
  if (slots.length === 0) return drawing;
  const { priceBasis } = drawing;
  const known = priceBasis?.prices.length === slots.length ? priceBasis : null;
  const points = slots.map(({ price, timestamp }, index) => {
    const day = timestamp === null ? lastDay : typeof timestamp === 'number' ? dayOf(timestamp, drawing) : null;
    if (known && (known.shown ?? known.prices)[index] === price && (typeof timestamp !== 'number' || known.days[index] === day)) {
      return { day: known.days[index], factor: known.factors[index], price: known.prices[index], isKept: true };
    }
    return { day, factor: priceFactorAt(factors, day ?? 0), price, isKept: false };
  });

  // A point without a time has not been on any bars yet.
  if (points.some(({ day }) => day === null || !Number.isFinite(day))) {
    if (!priceBasis) return drawing;
    const { priceBasis: _old, ...rest } = drawing;
    return rest as ChartDrawing;
  }
  const shown = points.map(({ day, factor, price }) => {
    const now = priceFactorAt(factors, day!);
    return sameFactor(factor, now) ? price : tidy((price * factor) / now);
  });
  const isOnThem = isSame(shown, slots.map(({ price }) => price));
  if (isOnThem && points.every(({ isKept }) => isKept)) return drawing;
  const prices = points.map(({ price }) => price);
  const basis: DrawingPriceBasis = { days: points.map(({ day }) => day!), factors: points.map(({ factor }) => factor), prices };
  return {
    ...(isOnThem ? drawing : withPrices(drawing, shown)),
    priceBasis: { ...basis, ...(isSame(shown, prices) ? {} : { shown }) },
  };
}

/** The drawing with the prices as they were traded, to compare two that were set on other scales. */
export function drawingOnPlainPrices(drawing: ChartDrawing): ChartDrawing {
  const { priceBasis, ...rest } = drawing;
  if (!priceBasis) return drawing;
  return withPrices(rest as ChartDrawing, priceBasis.prices.map((price, index) => tidy(price * priceBasis.factors[index])));
}

/** The same list when no drawing changed. */
export function drawingsOnPrices(drawings: ChartDrawing[], factors: PriceFactors, context: PriceBasisContext): ChartDrawing[] {
  const placed = drawings.map((drawing) => drawingOnPrices(drawing, factors, context));
  return placed.every((drawing, index) => drawing === drawings[index]) ? drawings : placed;
}

/** A drawing from a saved layout. A memory that cannot be right is left out. */
export function withReadablePriceBasis(drawing: ChartDrawing): ChartDrawing {
  const { priceBasis, ...rest } = drawing;
  if (priceBasis === undefined) return drawing;
  const count = pricesOf(drawing).length;
  const isList = (list: unknown, least = Number.NEGATIVE_INFINITY) =>
    Array.isArray(list) && list.length === count && list.every((value) => typeof value === 'number' && Number.isFinite(value) && value > least);
  const isReadable = typeof priceBasis === 'object' && priceBasis !== null && count > 0
    && isList(priceBasis.days) && isList(priceBasis.factors, 0) && isList(priceBasis.prices)
    && (priceBasis.shown === undefined || isList(priceBasis.shown));
  return isReadable ? drawing : (rest as ChartDrawing);
}
