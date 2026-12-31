import { describe, expect, it } from 'vitest';
import { DRAWING_TOOL_META_BY_ID } from '@/components/ChartToolDock';
import { pcMidnightOfDay } from '@/engine/barTimes';
import type { ChartDrawing } from '@/engine/types';
import { drawingOf } from '@/engine/__tests__/engineHarness';
import { drawingsForChartPrices } from '@/features/charts/chartDrawingPrices';
import {
  PLAIN_PRICES,
  buildPriceFactors,
  drawingOnPrices,
  priceFactorAt,
  withReadablePriceBasis,
  type PriceBasisContext,
  type PriceFactors,
} from '@/features/charts/drawingPriceBasis';

const KINDS = [...DRAWING_TOOL_META_BY_ID.keys()].filter((kind) => kind !== 'cursor' && kind !== 'crosshair');
const DAY = 20_000;
const context: PriceBasisContext = { lastDay: DAY + 200, dayOf: (timestamp) => Math.round((timestamp - pcMidnightOfDay(0)) / 86_400_000) };
const dateOf = (day: number) => new Date(day * 86_400_000).toISOString().slice(0, 10);
const roundPrice = (price: number) => Math.round(price * 1e4) / 1e4;

/** The drawing with the time of its bars: bar 0 is DAY. */
function timed(kind: string): ChartDrawing {
  const drawing = drawingOf(kind) as unknown as Record<string, unknown>;
  const at = (bar: number) => pcMidnightOfDay(DAY + bar);
  if (Array.isArray(drawing.anchors)) {
    drawing.anchors = (drawing.anchors as Array<{ barIndex: number }>).map((anchor) => ({ ...anchor, timestamp: at(anchor.barIndex) }));
  } else if ('startIndex' in drawing) {
    drawing.startTimestamp = at(drawing.startIndex as number);
    drawing.endTimestamp = at(drawing.endIndex as number);
  } else if ('barIndex' in drawing) drawing.anchorTimestamp = at(drawing.barIndex as number);
  if (kind === 'fibSpiral') {
    const settings = drawing.toolSettings as { fibonacci: Record<string, unknown> };
    settings.fibonacci = { ...settings.fibonacci, basisPerp: { barDelta: 4, priceDelta: 6 } };
  }
  return drawing as unknown as ChartDrawing;
}

const pricesIn = (drawing: ChartDrawing): number[] => {
  const values = drawing as unknown as Record<string, number> & { anchors?: Array<{ price: number }>; toolSettings?: { fibonacci?: { basisPerp?: { priceDelta: number } } } };
  return [
    ...(values.anchors?.map(({ price }) => price) ?? []),
    ...['startPrice', 'endPrice', 'offset', 'price'].flatMap((key) => (typeof values[key] === 'number' ? [values[key]] : [])),
    ...(values.toolSettings?.fibonacci?.basisPerp ? [values.toolSettings.fibonacci.basisPerp.priceDelta] : []),
  ];
};
const withoutBasis = ({ priceBasis: _basis, ...drawing }: ChartDrawing) => drawing;

/** A 1:5 split on bar 60: earlier adjusted prices are a fifth of the plain ones. */
const SPLIT: PriceFactors = [{ fromDay: DAY - 500, factor: 5 }, { fromDay: DAY + 60, factor: 1 }];

describe('the scale of adjusted prices', () => {
  it('has one step for each split, bonus or dividend, whatever the rounding', () => {
    // A dividend that takes 1.2 % on day 1000, a 1:5 split on day 2000 and a 1:20 split on day 2500 of a share that then costs a few rupees.
    const factorOn = (day: number) => (day < 2500 ? 20 : 1) * (day < 2000 ? 5 : 1) * (day < 1000 ? 1.0123 : 1);
    const plain = Array.from({ length: 3000 }, (_, day) => {
      const traded = (3 + Math.sin(day / 40) + (day % 7) * 0.05) * factorOn(day);
      return { date: dateOf(DAY + day), close: Math.round(traded * 20) / 20 };
    });
    const shown = plain.map(({ date, close }, day) => ({ date, close: roundPrice(close / factorOn(day)) }));
    const factors = buildPriceFactors(shown, plain)!;
    expect(factors.map(({ fromDay }) => fromDay - DAY)).toEqual([0, 1000, 2000, 2500]);
    factors.forEach(({ factor }, index) => expect(factor / [101.23, 100, 20, 1][index]).toBeCloseTo(1, 4));
  });

  it('has no steps without an adjustment, and leaves out days that one side does not have', () => {
    const plain = [{ date: '2026-01-01', close: 100 }, { date: '2026-01-02', close: 110 }];
    expect(buildPriceFactors(plain, plain)).toEqual(PLAIN_PRICES);
    expect(buildPriceFactors([{ date: '2026-01-01', close: 20 }, { date: '2026-01-02', close: 0 }, { date: '2026-01-05', close: 21 }], plain))
      .toEqual([{ fromDay: Date.UTC(2026, 0, 1) / 86_400_000, factor: 5 }]);
    expect([priceFactorAt(SPLIT, DAY), priceFactorAt(SPLIT, DAY + 59), priceFactorAt(SPLIT, DAY + 60), priceFactorAt(SPLIT, DAY - 9_000)]).toEqual([5, 5, 1, 5]);
  });
});

describe('a drawing on other prices', () => {
  it.each(KINDS)('%s: goes with its candles from adjusted to plain prices and comes back exactly', (kind) => {
    const drawing = timed(kind);
    const known = drawingOnPrices(drawing, SPLIT, context);
    expect(withoutBasis(known)).toEqual(drawing);
    if (kind === 'vline') {
      expect(known).toBe(drawing);
      return;
    }
    const plain = drawingOnPrices(known, PLAIN_PRICES, context);
    const factors = known.priceBasis!.factors;
    pricesIn(plain).forEach((price, index) => expect(price).toBeCloseTo(pricesIn(drawing)[index] * factors[index], 3));
    // Each point has the factor of its own day.
    const bars = 'anchors' in drawing ? drawing.anchors.map(({ barIndex }) => barIndex)
      : 'startIndex' in drawing ? [drawing.startIndex, drawing.endIndex, drawing.startIndex] : 'barIndex' in drawing ? [drawing.barIndex] : [200];
    expect(factors).toEqual(factors.map((_, index) => (bars[index] < 60 ? 5 : 1)));

    const back = drawingOnPrices(plain, SPLIT, context);
    expect(back).toEqual(known);
    // A hundred changes lose nothing.
    let turned = known;
    for (let turn = 0; turn < 100; turn += 1) turned = drawingOnPrices(turned, turn % 2 ? SPLIT : PLAIN_PRICES, context);
    expect(turned).toEqual(known);
    // The same object when there is nothing to do.
    expect(drawingOnPrices(known, SPLIT, context)).toBe(known);
    expect(drawingOnPrices(plain, PLAIN_PRICES, context)).toBe(plain);
  });

  it('goes with its candles after a new split', () => {
    const line = drawingOnPrices(timed('trendline'), PLAIN_PRICES, context);
    const level = drawingOnPrices(timed('hline'), PLAIN_PRICES, context);
    const NEW_SPLIT: PriceFactors = [{ fromDay: DAY - 500, factor: 10 }, { fromDay: DAY + 300, factor: 1 }];
    expect(drawingOnPrices(line, NEW_SPLIT, context)).toMatchObject({ startPrice: 8.8, endPrice: 11.2 });
    // A level belongs to the prices of the day it was set on.
    expect(drawingOnPrices(level, NEW_SPLIT, { ...context, lastDay: DAY + 400 })).toMatchObject({ price: 9 });
    // One that is set after the split is right on both.
    const later = drawingOnPrices({ ...timed('hline'), id: 'later' } as ChartDrawing, NEW_SPLIT, { ...context, lastDay: DAY + 400 });
    expect(drawingOnPrices(later, PLAIN_PRICES, { ...context, lastDay: DAY + 400 })).toBe(later);
  });

  it('remembers the prices of the chart it is changed on', () => {
    const plain = drawingOnPrices(drawingOnPrices(timed('trendline'), SPLIT, context), PLAIN_PRICES, context) as Extract<ChartDrawing, { startPrice: number }>;
    expect(plain.startPrice).toBe(440);
    const moved = drawingOnPrices({ ...plain, startPrice: 450 } as ChartDrawing, PLAIN_PRICES, context);
    expect(moved.priceBasis).toEqual({ days: [DAY + 45, DAY + 65], factors: [1, 1], prices: [450, 112] });
    expect(drawingOnPrices(moved, SPLIT, context)).toMatchObject({ startPrice: 90, endPrice: 112 });
    // Moved sideways over the split, at the same price.
    const later = { ...plain, startTimestamp: pcMidnightOfDay(DAY + 62) } as ChartDrawing;
    expect(drawingOnPrices(drawingOnPrices(later, PLAIN_PRICES, context), SPLIT, context)).toMatchObject({ startPrice: 440 });
    // A new color is no new price.
    const colored = { ...plain, color: '#fff' } as ChartDrawing;
    expect(drawingOnPrices(colored, PLAIN_PRICES, context)).toBe(colored);
  });

  it('keeps the memory of a point when only another one was changed', () => {
    const line = drawingOnPrices(timed('trendline'), PLAIN_PRICES, context) as Extract<ChartDrawing, { startPrice: number }>;
    // A point ahead of the last brick gets another day on candles, before the scale changes.
    const later = { ...line, endTimestamp: pcMidnightOfDay(DAY + 70) } as ChartDrawing;
    expect(drawingOnPrices(later, SPLIT, context)).toMatchObject({ startPrice: 17.6, endPrice: 112, priceBasis: { days: [DAY + 45, DAY + 70] } });
  });

  it('is left alone in the pane of an indicator', () => {
    const line = { ...timed('trendline'), paneId: 'rsi-1' } as ChartDrawing;
    expect(drawingOnPrices(line, SPLIT, context)).toBe(line);
    const inPrices = { ...timed('trendline'), paneId: 'price' } as ChartDrawing;
    expect(drawingOnPrices(inPrices, SPLIT, context).priceBasis).toBeDefined();
  });

  it('counts the live bar of today as the day of a level', () => {
    const bar = (day: number) => ({ date: dateOf(day), timestamp: pcMidnightOfDay(day), open: 200, high: 200, low: 200, close: 200, volume: 1 });
    const rawBars = [bar(DAY), bar(DAY + 1)];
    const chart = { instrument: { symbol: 'AAA', exchange: 'NSE' }, timeframe: 'D' as const, loadedAdjusted: true, priceFactors: PLAIN_PRICES };
    const [live] = drawingsForChartPrices({ ...chart, rawBars, displayBars: [...rawBars, bar(DAY + 2)] }, [timed('hline')]);
    expect(live!.priceBasis!.days).toEqual([DAY + 2]);
    // A bar of a week has the day it begins, and the daily bars go on after it.
    const [onWeeks] = drawingsForChartPrices({ ...chart, timeframe: 'W', rawBars, displayBars: [bar(DAY)] }, [timed('hline')]);
    expect(onWeeks!.priceBasis!.days).toEqual([DAY + 1]);
  });

  it('is left alone without a time on its points, or without a bar for the day of a level', () => {
    const line = drawingOf('trendline');
    expect(drawingOnPrices(line, SPLIT, context)).toBe(line);
    const level = drawingOf('hline');
    expect(drawingOnPrices(level, SPLIT, { ...context, lastDay: null })).toBe(level);
  });
});

describe('the memory of a drawing in a saved layout', () => {
  it('is read back, and left out when it cannot be right', () => {
    const known = drawingOnPrices(timed('trendline'), SPLIT, context);
    const read = JSON.parse(JSON.stringify(known)) as ChartDrawing;
    expect(withReadablePriceBasis(read)).toBe(read);
    expect(drawingOnPrices(read, SPLIT, context)).toBe(read);
    for (const priceBasis of [null, 7, {}, { days: [1], factors: [1], prices: [1] }, { ...known.priceBasis, factors: [0, 1] }, { ...known.priceBasis, prices: ['1', 2] }, { ...known.priceBasis, shown: [1] }]) {
      expect(withReadablePriceBasis({ ...known, priceBasis } as unknown as ChartDrawing)).toEqual(withoutBasis(known));
    }
  });
});
