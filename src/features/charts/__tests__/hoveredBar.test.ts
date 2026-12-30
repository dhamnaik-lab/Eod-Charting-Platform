import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { OHLCBar } from '@/engine/types';
import { hoveredBarAfterNewBars, type ShownChart } from '@/features/charts/hoveredBar';

const bars = (count: number) => Array.from({ length: count }, (_, index) => (
  { date: `${index}`, timestamp: index, open: 1, high: 1, low: 1, close: 1, volume: 0 } as OHLCBar));
const shown = (count: number, startIndex: number, key = 'NSE:A|5s|renko'): ShownChart => ({ key, bars: bars(count), startIndex });

describe('the bar in the title line, with the pointer kept still', () => {
  it('stays when a price changes only the newest bar', () => {
    expect(hoveredBarAfterNewBars(4, shown(10, 0), shown(10, 0))).toBe(4);
  });

  it('is the one that comes under the pointer when the view goes along with new bars', () => {
    expect(hoveredBarAfterNewBars(4, shown(10, 2.4), shown(12, 4.4))).toBe(6);
    // Older bars put in front move the view and the bar alike; a brick that went away moves both back.
    expect(hoveredBarAfterNewBars(4, shown(10, 0), shown(510, 500))).toBe(504);
    expect(hoveredBarAfterNewBars(4, shown(10, 2), shown(9, 1))).toBe(3);
  });

  it('stays when bars come in outside of a view that was scrolled back', () => {
    expect(hoveredBarAfterNewBars(4, shown(100, 0), shown(101, 0))).toBe(4);
  });

  it('is left alone when only the view moves, because the chart tells the pointer itself then', () => {
    const before = shown(100, 0);
    expect(hoveredBarAfterNewBars(4, before, { ...before, startIndex: 20 })).toBe(4);
  });

  it('is none without a pointer, without a bar there, and on another chart', () => {
    expect(hoveredBarAfterNewBars(null, shown(10, 0), shown(10, 0))).toBeNull();
    expect(hoveredBarAfterNewBars(9, shown(10, 0), shown(5, 0))).toBeNull();
    expect(hoveredBarAfterNewBars(0, shown(10, 3), shown(10, 1))).toBeNull();
    for (const key of ['NSE:B|5s|renko', 'NSE:A|1m|renko', 'NSE:A|5s|candles']) {
      expect(hoveredBarAfterNewBars(4, shown(10, 0), shown(10, 0, key))).toBeNull();
    }
  });

  it('is what the chart uses when its bars change', () => {
    const canvas = readFileSync('src/components/ChartCanvas.tsx', 'utf8').replace(/\r\n/g, '\n');
    expect(canvas).toContain('setLegendBarIndex((current) => hoveredBarAfterNewBars(current, before, now));');
    expect(canvas).not.toContain('setLegendBarIndex(null)');
  });
});
