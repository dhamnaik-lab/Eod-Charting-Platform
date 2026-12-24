import { BollingerBands } from 'technicalindicators';
import { describe, expect, it } from 'vitest';
import type { ChartIndicator, OHLCBar, OverlayIndicator } from '@/engine/types';
import type { RenderableOverlay, RenderablePane } from '@/indicators/base';
import { createIndicatorFromKind } from '@/indicators/catalog';
import { buildRenderableIndicators } from '@/indicators/registry';

const PERIOD = 20;

/** A repeatable walk. Bars from `quietFrom` to `quietTo` have no volume. */
function makeBars(count: number, quietFrom = count, quietTo = count): OHLCBar[] {
  let seed = 5;
  const random = () => {
    seed = (seed * 1_664_525 + 1_013_904_223) >>> 0;
    return seed / 4_294_967_296;
  };
  let price = 100;
  return Array.from({ length: count }, (_, index) => {
    const open = price * (1 + (random() - 0.5) * 0.01);
    const close = open * (1 + (random() - 0.5) * 0.04);
    price = close;
    const timestamp = Date.UTC(2024, 0, 1 + index);
    return {
      date: new Date(timestamp).toISOString().slice(0, 10),
      timestamp,
      open,
      high: Math.max(open, close) * (1 + random() * 0.01),
      low: Math.min(open, close) * (1 - random() * 0.01),
      close,
      volume: index >= quietFrom && index < quietTo ? 0 : 1_000,
    };
  });
}

function build(bars: OHLCBar[], indicators: OverlayIndicator[], id: string): RenderableOverlay | RenderablePane {
  const bundle = buildRenderableIndicators(bars, indicators);
  const found = [...bundle.overlays, ...bundle.panes].find((item) => item.indicator.id === id);
  if (!found) throw new Error(JSON.stringify(bundle.diagnostics));
  return found;
}

const indicator = (kind: ChartIndicator['kind'], id: string, more: object = {}) =>
  ({ ...createIndicatorFromKind(kind), id, ...more }) as OverlayIndicator;

const bandOf = (item: RenderableOverlay | RenderablePane) => (item as RenderableOverlay).band!;

describe('Keltner Channel', () => {
  /** The channel by its definition: the average price plus and minus the average true range of the same bar. */
  function expectedChannel(bars: OHLCBar[], multiplier: number) {
    const average = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
    let middle = average(bars.slice(0, PERIOD).map((bar) => bar.close));
    let range = 0;
    return bars.map((bar, index) => {
      if (index >= PERIOD) middle += (bar.close - middle) * (2 / (PERIOD + 1));
      const trueRange = (at: number) => Math.max(
        bars[at].high - bars[at].low,
        Math.abs(bars[at].high - bars[at - 1].close),
        Math.abs(bars[at].low - bars[at - 1].close),
      );
      if (index < PERIOD) return null;
      range = index === PERIOD
        ? average(Array.from({ length: PERIOD }, (_, step) => trueRange(step + 1)))
        : range + (trueRange(index) - range) / PERIOD;
      return { upper: middle + range * multiplier, lower: middle - range * multiplier };
    });
  }

  it('uses the average range of its own bar, up to the newest bar', () => {
    const bars = makeBars(90);
    const { upper, lower } = bandOf(build(bars, [indicator('KELTNER', 'k', { period: PERIOD, multiplier: 2 })], 'k'));
    expectedChannel(bars, 2).forEach((expected, index) => {
      if (!expected) {
        expect([upper[index], lower[index]]).toEqual([null, null]);
        return;
      }
      expect(upper[index]).toBeCloseTo(expected.upper, 8);
      expect(lower[index]).toBeCloseTo(expected.lower, 8);
    });
    expect(upper.at(-1)).toEqual(expect.any(Number));
  });

  it('draws no channel when there are too few bars', () => {
    const { upper } = bandOf(build(makeBars(PERIOD), [indicator('KELTNER', 'k', { period: PERIOD, multiplier: 2 })], 'k'));
    expect(upper.every((value) => value === null)).toBe(true);
  });
});

describe('Bollinger Bands', () => {
  const boll = (more: object = {}) => indicator('BOLL', 'b', { period: PERIOD, stdDev: 2, ...more });

  it('keeps every value on prices', () => {
    const bars = makeBars(300);
    const library = BollingerBands.calculate({ values: bars.map((bar) => bar.close), period: PERIOD, stdDev: 2 });
    const padding = Array<null>(PERIOD - 1).fill(null);
    const { upper, lower } = bandOf(build(bars, [boll()], 'b'));
    expect(upper).toEqual([...padding, ...library.map((band) => band.upper)]);
    expect(lower).toEqual([...padding, ...library.map((band) => band.lower)]);
  });

  /** Every band against its definition, on the first plot of another study. */
  function expectBandsOf(bars: OHLCBar[]): number {
    const study = indicator('CVD', 's');
    const source = build(bars, [study, boll({ sourceIndicatorId: 's' })], 's').lines[0].values as number[];
    const { upper, lower } = bandOf(build(bars, [study, boll({ sourceIndicatorId: 's' })], 'b'));
    let zeroAverages = 0;
    for (let index = PERIOD - 1; index < bars.length; index += 1) {
      const window = source.slice(index - PERIOD + 1, index + 1);
      const mean = window.reduce((sum, value) => sum + value, 0) / PERIOD;
      const spread = 2 * Math.sqrt(window.reduce((sum, value) => sum + (value - mean) ** 2, 0) / PERIOD);
      if (mean === 0) zeroAverages += 1;
      expect(upper[index]).toBeCloseTo(mean + spread, 6);
      expect(lower[index]).toBeCloseTo(mean - spread, 6);
    }
    return zeroAverages;
  }

  it('stands on its own bar on a study that starts with zeros', () => {
    expect(expectBandsOf(makeBars(120, 0, 45))).toBeGreaterThan(20);
  });

  it('follows a study that holds zeros and windows whose average is 0', () => {
    // Equal volumes give whole numbers, so the study comes back to exactly 0 now and then.
    expect(expectBandsOf(makeBars(400))).toBeGreaterThan(0);
  });

  it('draws a flat band on a study that is always 0', () => {
    const bars = makeBars(60, 0, 60);
    const { upper } = bandOf(build(bars, [indicator('CVD', 's'), boll({ sourceIndicatorId: 's' })], 'b'));
    expect(upper.slice(PERIOD - 1).every((value) => value === 0)).toBe(true);
  });
});
