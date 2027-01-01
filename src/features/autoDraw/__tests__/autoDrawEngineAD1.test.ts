import { describe, expect, it } from 'vitest';
import {
  adaptiveSwings,
  analyzeAutoDraw,
  averageTrueRange,
  buildAutoDrawItems,
  describeAutoDraw,
  resolveAutoDrawRange,
  zigzag,
  type AutoDrawAnalysis,
  type AutoDrawBar,
} from '@/features/autoDraw';
import tcsDaily from '@/features/autoDraw/fixtures/tcsDailyAD1.v1.json';
import infyDaily from '@/features/autoDraw/fixtures/infyDailyAD1.v1.json';

// AD1: Auto Draw engine. Synthetic shapes check each rule; the real TCS and INFY daily
// bars (NSE, raw prices, 300 bars to 16 Dec 2026) check the 2026 view the owner tested.

function makeDate(index: number): string {
  return new Date(Date.UTC(2024, 0, 1 + index)).toISOString().slice(0, 10);
}

/** Straight-line closes between `[index, close]` waypoints; high/low = close +/- 0.6. */
function waypointBars(waypoints: Array<[number, number]>): AutoDrawBar[] {
  const lastIndex = waypoints[waypoints.length - 1]![0];
  const bars: AutoDrawBar[] = [];
  let segment = 0;
  for (let i = 0; i <= lastIndex; i += 1) {
    while (segment < waypoints.length - 2 && i > waypoints[segment + 1]![0]) segment += 1;
    const [startIndex, startClose] = waypoints[segment]!;
    const [endIndex, endClose] = waypoints[segment + 1]!;
    const close = startClose + ((endClose - startClose) * (i - startIndex)) / (endIndex - startIndex);
    bars.push({
      date: makeDate(i),
      timestamp: Date.UTC(2024, 0, 1 + i),
      open: Number((close - 0.25).toFixed(4)),
      high: Number((close + 0.6).toFixed(4)),
      low: Number((close - 0.6).toFixed(4)),
      close: Number(close.toFixed(4)),
    });
  }
  return bars;
}

function analyze(bars: readonly AutoDrawBar[], startIndex = 0, endIndex = bars.length - 1): AutoDrawAnalysis {
  const outcome = analyzeAutoDraw(bars, { startIndex, endIndex });
  if (!outcome.ok) throw new Error(`analysis failed: ${outcome.reason}`);
  return outcome.analysis;
}

const realIndexOf = (bars: readonly AutoDrawBar[], date: string) => bars.findIndex((bar) => bar.date >= date);

describe('AD1: visible range', () => {
  it('uses whole visible bars, at least 60 and at most 800, and needs 30 bars', () => {
    expect(resolveAutoDrawRange(100, { startIndex: 10.4, endIndex: 90.2 })).toEqual({ startIndex: 11, endIndex: 90 });
    expect(resolveAutoDrawRange(100, { startIndex: 80, endIndex: 99 })).toEqual({ startIndex: 40, endIndex: 99 });
    expect(resolveAutoDrawRange(200, { startIndex: 50, endIndex: 240 })).toEqual({ startIndex: 50, endIndex: 199 });
    expect(resolveAutoDrawRange(1000, { startIndex: 0, endIndex: 999 })).toEqual({ startIndex: 200, endIndex: 999 });
    expect(resolveAutoDrawRange(40, { startIndex: 20, endIndex: 39 })).toEqual({ startIndex: 0, endIndex: 39 });
    expect(resolveAutoDrawRange(20, { startIndex: 0, endIndex: 19 })).toBeNull();
    expect(analyzeAutoDraw(waypointBars([[0, 100], [19, 110]]), { startIndex: 0, endIndex: 19 })).toEqual({
      ok: false,
      reason: 'too-few-bars',
    });
  });
});

describe('AD1: swings', () => {
  it('alternates swing lows and highs and leaves the last extreme unconfirmed', () => {
    const bars = waypointBars([[0, 100], [20, 120], [40, 100], [60, 120], [80, 100]]);
    const swings = zigzag(bars, { startIndex: 0, endIndex: 80 }, 5);
    expect(swings.map((swing) => [swing.index, swing.kind, swing.confirmed])).toEqual([
      [0, 'low', true],
      [20, 'high', true],
      [40, 'low', true],
      [60, 'high', true],
      [80, 'low', false],
    ]);
  });

  it('picks bigger swings for a wide view and smaller ones for a narrow view', () => {
    const bars: AutoDrawBar[] = Array.from({ length: 400 }, (_, i) => {
      const close = 100 + 30 * Math.sin((2 * Math.PI * i) / 100) + 3 * Math.sin((2 * Math.PI * i) / 6);
      return { date: makeDate(i), open: close, high: close + 0.6, low: close - 0.6, close };
    });
    const wide = { startIndex: 0, endIndex: 399 };
    const narrow = { startIndex: 340, endIndex: 399 };
    const wideSwings = adaptiveSwings(bars, wide, averageTrueRange(bars, wide));
    const narrowSwings = adaptiveSwings(bars, narrow, averageTrueRange(bars, narrow));
    expect(wideSwings.multiplier).toBeGreaterThan(narrowSwings.multiplier);
    expect(wideSwings.swings.filter((swing) => swing.confirmed).length).toBeLessThanOrEqual(10);
    expect(narrowSwings.swings.filter((swing) => swing.confirmed).length).toBeLessThanOrEqual(10);
    const confirmed = wideSwings.swings.filter((swing) => swing.confirmed);
    const gaps = confirmed.slice(1).map((swing, index) => swing.index - confirmed[index]!.index);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(20);
  });
});

describe('AD1: zones, channel and Fibonacci', () => {
  it('marks repeated lows and highs of a range as support and resistance zones', () => {
    const bars = waypointBars([
      [0, 100], [15, 90], [30, 110], [45, 90], [60, 110], [75, 90], [90, 110], [105, 90], [120, 110], [125, 100],
    ]);
    const analysis = analyze(bars);
    const support = analysis.zones.find((zone) => zone.kind === 'support');
    const resistance = analysis.zones.find((zone) => zone.kind === 'resistance');
    expect(support?.touches).toBe(4);
    expect(support!.low).toBeLessThanOrEqual(89.4);
    expect(support!.high).toBeGreaterThanOrEqual(89.4);
    expect(resistance?.touches).toBe(4);
    expect(resistance!.low).toBeLessThanOrEqual(110.6);
    expect(resistance!.high).toBeGreaterThanOrEqual(110.6);
    expect(support!.endIndex).toBe(125);
  });

  it('draws a rising channel through higher lows and parallel highs', () => {
    const bars = waypointBars([
      [0, 100], [15, 120], [30, 105], [45, 125], [60, 110], [75, 130], [90, 115], [100, 125],
    ]);
    const analysis = analyze(bars);
    expect(analysis.channel).not.toBeNull();
    const { base, offset, oppositeTouches } = analysis.channel!;
    expect(base.side).toBe('support');
    expect([base.startIndex, base.endIndex]).toEqual([0, 90]);
    expect(base.touches).toBe(4);
    expect(offset).toBeCloseTo(18.7, 4);
    expect(oppositeTouches).toBe(3);
    // The channel's base line is not repeated as a separate trendline.
    expect(analysis.trendlines.find((line) => line.side === 'support')).toBeUndefined();
    expect(analysis.structure).toBe('higher-highs-higher-lows');
    expect(analysis.fib?.direction).toBe('up');
  });
});

describe('AD1: drawings', () => {
  it('turns an analysis into unlocked app drawings with timestamps and unique ids', () => {
    const bars = waypointBars([
      [0, 100], [15, 120], [30, 105], [45, 125], [60, 110], [75, 130], [90, 115], [100, 125],
    ]);
    const analysis = analyze(bars);
    const items = buildAutoDrawItems(analysis, bars, { idSeed: 'seed', formatPrice: (price) => price.toFixed(2) });
    expect(items.length).toBeGreaterThan(0);
    expect(new Set(items.map((item) => item.drawing.id)).size).toBe(items.length);
    for (const item of items) {
      expect(item.drawing.id.startsWith('autodraw:seed:')).toBe(true);
      expect(item.drawing.locked).toBe(false);
    }
    const channel = items.find((item) => item.group === 'channel')!.drawing;
    expect(channel.kind).toBe('channel');
    if (channel.kind === 'channel') {
      expect(channel.startTimestamp).toBe(bars[0]!.timestamp);
      expect(channel.endTimestamp).toBe(bars[90]!.timestamp);
      expect(channel.offset).toBeCloseTo(18.7, 4);
    }
    const fib = items.find((item) => item.group === 'fib')!.drawing;
    expect(fib.kind).toBe('fib');
    expect(describeAutoDraw(analysis, (price) => price.toFixed(2))).toContain('higher highs and higher lows');
  });
});

describe('AD1: real NSE daily bars, 2026 view', () => {
  it('TCS: swing lows on 1 Jul and 29 Sep 2026', () => {
    const bars = tcsDaily as AutoDrawBar[];
    expect(bars).toHaveLength(300);
    const analysis = analyze(bars, realIndexOf(bars, '2026-01-01'));
    expect(analysis.range.endIndex).toBe(299);
    expect(analysis.thresholdMultiplier).toBe(4);
    const lows = analysis.swings.filter((swing) => swing.kind === 'low').map((swing) => [bars[swing.index]!.date, swing.price]);
    expect(lows).toEqual(expect.arrayContaining([['2026-07-01', 1976.8], ['2026-09-29', 2032.4]]));
  });

  it('INFY: the two ~981 lows form the nearest support level', () => {
    const bars = infyDaily as AutoDrawBar[];
    const analysis = analyze(bars, realIndexOf(bars, '2026-01-01'));
    const lows = analysis.swings.filter((swing) => swing.kind === 'low').map((swing) => bars[swing.index]!.date);
    expect(lows).toEqual(expect.arrayContaining(['2026-07-01', '2026-09-29']));
    const support = analysis.levels.find((level) => level.side === 'support');
    expect(support?.touches).toBe(2);
    expect(support!.price).toBeCloseTo(981.4, 1);
  });
});

describe('a channel on a log scale', () => {
  /** A price that swings between two lines that both rise by the same percent a bar. */
  const steps = Array.from({ length: 11 }, (_, at): [number, number] => [at * 12, 300 * 2 ** (at / 10) * (at % 2 ? 1.2 : 1)]);
  const bars = waypointBars(steps);

  it('is found with lines that are straight there, and touches its swings', () => {
    const outcome = analyzeAutoDraw(bars, { startIndex: 0, endIndex: bars.length - 1 }, true);
    if (!outcome.ok || !outcome.analysis.channel) throw new Error('no channel');
    const { base, offset, oppositeTouches } = outcome.analysis.channel;
    expect([base.touches, oppositeTouches].every((touches) => touches >= 4)).toBe(true);
    // The chart keeps the lines the same percent apart, as the offset is at the first point.
    const upper = (index: number) => base.startPrice * (base.endPrice / base.startPrice) ** ((index - base.startIndex) / (base.endIndex - base.startIndex)) * (1 + offset / base.startPrice);
    for (const [index, close] of steps.filter(([, ], at) => at % 2 === 1 && at > 1)) expect(Math.abs(upper(index) / (close + 0.6) - 1)).toBeLessThan(0.01);
  });

  it('is what it was before on a regular scale', () => {
    expect(analyzeAutoDraw(bars, { startIndex: 0, endIndex: bars.length - 1 }, false)).toEqual(analyzeAutoDraw(bars, { startIndex: 0, endIndex: bars.length - 1 }));
  });
});
