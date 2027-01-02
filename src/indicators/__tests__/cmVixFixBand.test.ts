import { describe, expect, it } from 'vitest';
import type { OHLCBar, OverlayIndicator } from '@/engine/types';
import { calculateCMVixFix } from '@/indicators/community/cm-vix-fix';
import { buildRenderableIndicators } from '@/indicators/registry';
import { listOf } from '@/indicators/seriesValues';

const LENGTH = 22;
const BAND = 20;
/** The first bar whose band covers only real values. */
const FIRST_BAND = LENGTH + BAND - 2;

function makeBars(count: number, flatFrom = count, flatTo = count): OHLCBar[] {
  let seed = 7;
  const random = () => {
    seed = (seed * 1_664_525 + 1_013_904_223) >>> 0;
    return seed / 4_294_967_296;
  };
  let price = 100;
  return Array.from({ length: count }, (_, index) => {
    const flat = index >= flatFrom && index < flatTo;
    const open = price;
    const close = flat ? open : open * (1 + (random() - 0.495) * 0.04);
    price = close;
    const timestamp = Date.UTC(2024, 0, 1 + index);
    return {
      date: new Date(timestamp).toISOString().slice(0, 10),
      timestamp,
      open,
      high: flat ? open : Math.max(open, close) * 1.004,
      low: flat ? open : Math.min(open, close) * 0.996,
      close,
      volume: 1_000,
    };
  });
}

/** The band by its definition, written apart from the code under test. */
function expectedBand(wvf: Array<number | null>, index: number): number {
  const window = wvf.slice(index - BAND + 1, index + 1) as number[];
  const mean = window.reduce((sum, value) => sum + value, 0) / BAND;
  const variance = window.reduce((sum, value) => sum + (value - mean) ** 2, 0) / BAND;
  return mean + 2 * Math.sqrt(variance);
}

function expectBandOnItsOwnBars(bars: OHLCBar[]): void {
  const { wvf, bbUpper } = calculateCMVixFix(bars);
  expect(bbUpper).toHaveLength(bars.length);
  expect(bbUpper.slice(0, FIRST_BAND).every((value) => value === null)).toBe(true);
  for (let index = FIRST_BAND; index < bars.length; index += 1) {
    expect(bbUpper[index]).toBeCloseTo(expectedBand(wvf, index), 9);
  }
}

describe('CM VIX Fix upper band', () => {
  it('stands on its own bar from the first full window to the newest bar', () => {
    expectBandOnItsOwnBars(makeBars(160));
  });

  it('stays in place after a long flat stretch, where every value is 0', () => {
    const bars = makeBars(260, 100, 160);
    const { wvf, bbUpper } = calculateCMVixFix(bars);
    // The stretch is long enough for whole windows of zeros.
    expect(wvf.slice(125, 160).every((value) => value === 0)).toBe(true);
    expect(bbUpper[150]).toBe(0);
    expectBandOnItsOwnBars(bars);
  });

  it('colours a bar only from values known on that bar', () => {
    const bars = makeBars(200);
    const whole = calculateCMVixFix(bars).colorValues;
    for (const cut of [60, 97, 141, 199]) {
      expect(calculateCMVixFix(bars.slice(0, cut)).colorValues).toEqual(whole.slice(0, cut));
    }
  });

  it('draws the band up to the newest bar in the pane', () => {
    const indicator = {
      id: 'vix', kind: 'CM_VIX_FIX', placement: 'pane', length: LENGTH, bbLen: BAND, bbMult: 2, lookbackPct: 50, pctHighest: 0.85,
    } as OverlayIndicator;
    const [pane] = buildRenderableIndicators(makeBars(120), [indicator]).panes;
    expect(listOf(pane.lines.find((line) => line.key === 'bb_upper')!.values).at(-1)).toEqual(expect.any(Number));
  });
});
