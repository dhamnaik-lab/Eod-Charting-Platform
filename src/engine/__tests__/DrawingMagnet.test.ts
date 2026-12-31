import { describe, expect, it } from 'vitest';
import { resolveMagnetPrice } from '@/engine/drawingPointerRules';
import type { OHLCBar } from '@/engine/types';

const bar: OHLCBar = {
  date: '2026-07-13',
  timestamp: Date.parse('2026-07-13T00:00:00Z'),
  open: 100,
  high: 110,
  low: 90,
  close: 105,
  prevClose: 99,
  volume: 1000,
};
/** 20 pixels for each rupee. */
const toPixel = (price: number) => 4000 - price * 20;

describe('resolveMagnetPrice', () => {
  it('takes the nearest of open, high, low and close', () => {
    const strong = (price: number) => resolveMagnetPrice('strong', 'trendline', 'price', bar, price, toPixel);
    expect([101, 104, 108, 140, 92, 0].map(strong)).toEqual([100, 105, 110, 110, 90, 90]);
  });

  it('reaches 10 pixels when it is weak, and leaves every other point where it is', () => {
    const weak = (price: number) => resolveMagnetPrice('weak', 'rect', 'price', bar, price, toPixel);
    expect([100.5, 104.6, 109.5, 90.4].map(weak)).toEqual([100, 105, 110, 90]);
    expect([101, 102.5, 107, 95, 111, 80].map(weak)).toEqual([101, 102.5, 107, 95, 111, 80]);
  });

  it('counts the distance as it is seen, also on a log scale', () => {
    const wide = { ...bar, open: 100, close: 100, low: 100, high: 1000 };
    const log = (price: number) => -100 * Math.log10(price);
    expect(resolveMagnetPrice('strong', 'fib', 'price', wide, 400, toPixel)).toBe(100);
    expect(resolveMagnetPrice('strong', 'fib', 'price', wide, 400, log)).toBe(1000);
  });

  it('leaves a text, an indicator pane, a place without a bar and a magnet that is off alone', () => {
    expect(resolveMagnetPrice('strong', 'text', 'price', bar, 101, toPixel)).toBe(101);
    expect(resolveMagnetPrice('strong', 'infoLine', 'indicator:test', bar, 101, toPixel)).toBe(101);
    expect(resolveMagnetPrice('strong', 'trendline', 'price', undefined, 101, toPixel)).toBe(101);
    expect(resolveMagnetPrice(null, 'trendline', 'price', bar, 101, toPixel)).toBe(101);
  });
});
