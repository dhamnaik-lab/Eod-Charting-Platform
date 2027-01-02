import { describe, expect, it } from 'vitest';
import { buildRenderableIndicator } from '@/engine/Indicators';
import type { OHLCBar, OverlayIndicator } from '@/engine/types';
import { tradingDayRuns } from '@/indicators/base';
import { calculateCPR } from '@/indicators/standard/special/cpr';
import { calculateADR, calculateIntradayADR } from '@/indicators/standard/volatility/adr';
import { calculateVWAP } from '@/indicators/standard/volume/vwap';
import { listOf } from '@/indicators/seriesValues';

// IEOD-01 I7: indicator values on intraday bars against values worked out by hand.
//
// The fixture is three trading days of three bars each. The first two days are
// marked with their day as the chart marks intraday bars; the numbers are small
// so that every expected value below can be checked with pen and paper.

type Row = [date: string, day: number, open: number, high: number, low: number, close: number, volume: number];

const ROWS: Row[] = [
  ['2026-10-05T09:15:00', 20_731, 100, 104, 98, 102, 10],
  ['2026-10-05T10:15:00', 20_731, 102, 108, 100, 106, 30],
  ['2026-10-05T11:15:00', 20_731, 106, 110, 104, 105, 20],
  ['2026-10-06T09:15:00', 20_732, 105, 109, 103, 107, 40],
  ['2026-10-06T10:15:00', 20_732, 107, 112, 106, 110, 10],
  ['2026-10-06T11:15:00', 20_732, 110, 111, 101, 102, 50],
  ['2026-10-07T09:15:00', 20_733, 102, 103, 99, 100, 20],
  ['2026-10-07T10:15:00', 20_733, 100, 106, 100, 104, 20],
  ['2026-10-07T11:15:00', 20_733, 104, 105, 97, 98, 60],
];

function bar([date, dayKey, open, high, low, close, volume]: Row, index: number): OHLCBar {
  return { date, timestamp: Date.UTC(2026, 9, 5) + index * 3_600_000, dayKey, sessionKey: 0, open, high, low, close, volume };
}

const INTRADAY: OHLCBar[] = ROWS.map(bar);
/** The same prices as daily bars: a date without a time and no day mark. */
const AS_DAILY: OHLCBar[] = ROWS.map(([, , open, high, low, close, volume], index) => ({
  date: `2026-01-${String(index + 1).padStart(2, '0')}`, timestamp: Date.UTC(2026, 0, index + 1), open, high, low, close, volume,
}));

function sourcesOf(bars: OHLCBar[]) {
  return {
    highs: bars.map((b) => b.high),
    lows: bars.map((b) => b.low),
    closes: bars.map((b) => b.close),
    volumes: bars.map((b) => b.volume),
  };
}

function lineValues(bars: OHLCBar[], indicator: OverlayIndicator, line = 0): Array<number | null> {
  const renderable = buildRenderableIndicator(bars, indicator, sourcesOf(bars));
  expect(renderable).not.toBeNull();
  return listOf(renderable!.lines[line].values);
}

function expectClose(actual: Array<number | null>, expected: Array<number | null>) {
  expect(actual).toHaveLength(expected.length);
  expected.forEach((value, index) => {
    if (value === null) expect(actual[index], `bar ${index}`).toBeNull();
    else expect(actual[index], `bar ${index}`).toBeCloseTo(value, 9);
  });
}

describe('IEOD-01 I7 the trading days of intraday bars', () => {
  it('groups bars by the day they are marked with', () => {
    expect(tradingDayRuns(INTRADAY)).toEqual([
      { dayKey: 20_731, start: 0, end: 3, high: 110, low: 98, close: 105, complete: true },
      { dayKey: 20_732, start: 3, end: 6, high: 112, low: 101, close: 102, complete: true },
      { dayKey: 20_733, start: 6, end: 9, high: 106, low: 97, close: 98, complete: true },
    ]);
  });

  it('has no days for daily bars, for no bars, and for bars with a missing day mark', () => {
    expect(tradingDayRuns(AS_DAILY)).toBeNull();
    expect(tradingDayRuns([])).toBeNull();
    const { dayKey: _day, ...unmarked } = INTRADAY[4];
    expect(tradingDayRuns([...INTRADAY.slice(0, 4), unmarked, ...INTRADAY.slice(5)])).toBeNull();
  });

  it('counts the oldest day as not whole while older bars are not loaded', () => {
    const cut = [{ ...INTRADAY[1], olderBarsNotLoaded: true }, ...INTRADAY.slice(2)];
    expect(tradingDayRuns(cut)!.map((day) => day.complete)).toEqual([false, true, true]);
  });
});

describe('IEOD-01 I7 VWAP on intraday bars', () => {
  // Typical price (high + low + close) / 3 of each bar:
  //   day 1: 304/3, 314/3, 319/3     day 2: 319/3, 328/3, 314/3     day 3: 302/3, 310/3, 300/3
  const day1 = [304 / 3, (304 * 10 + 314 * 30) / 3 / 40, (304 * 10 + 314 * 30 + 319 * 20) / 3 / 60];
  const day2 = [319 / 3, (319 * 40 + 328 * 10) / 3 / 50, (319 * 40 + 328 * 10 + 314 * 50) / 3 / 100];
  const day3 = [302 / 3, (302 * 20 + 310 * 20) / 3 / 40, (302 * 20 + 310 * 20 + 300 * 60) / 3 / 100];

  it('starts again with each trading day', () => {
    expectClose(calculateVWAP(INTRADAY), [...day1, ...day2, ...day3]);
    // The same in plain figures, to three decimals.
    expect(calculateVWAP(INTRADAY).map((value) => Number(value!.toFixed(3)))).toEqual([
      101.333, 103.833, 104.667, 106.333, 106.933, 105.8, 100.667, 102, 100.8,
    ]);
  });

  it('gives the same values through the indicator registry', () => {
    const indicator: OverlayIndicator = { id: 'vwap', kind: 'VWAP', placement: 'overlay', color: '#fff' };
    expectClose(lineValues(INTRADAY, indicator), [...day1, ...day2, ...day3]);
  });

  it('does not change with how far back the chart has loaded', () => {
    const newestTwoDays = INTRADAY.slice(3);
    expectClose(calculateVWAP(newestTwoDays), [...day2, ...day3]);
  });

  it('shows nothing for a day that may be loaded in part', () => {
    const cut = [{ ...INTRADAY[1], olderBarsNotLoaded: true }, ...INTRADAY.slice(2)];
    expectClose(calculateVWAP(cut), [null, null, ...day2, ...day3]);
  });

  it('runs from the first bar on daily bars, as before', () => {
    const values = calculateVWAP(AS_DAILY);
    expect(values[0]).toBeCloseTo(304 / 3, 9);
    expect(values[3]).toBeCloseTo((304 * 10 + 314 * 30 + 319 * 20 + 319 * 40) / 3 / 100, 9);
    expect(values[8]).toBeCloseTo(
      (304 * 10 + 314 * 30 + 319 * 20 + 319 * 40 + 328 * 10 + 314 * 50 + 302 * 20 + 310 * 20 + 300 * 60) / 3 / 260,
      9,
    );
  });
});

describe('IEOD-01 I7 the central pivot range on intraday bars', () => {
  // Day 1: high 110, low 98, close 105 -> pivot 313/3, middle 104, top 2 * 313/3 - 104.
  // Day 2: high 112, low 101, close 102 -> pivot 105, middle 106.5, other 103.5.
  it('takes each day\'s levels from the trading day before', () => {
    const { pivot, tc, bc } = calculateCPR(INTRADAY);
    expectClose(pivot, [null, null, null, 313 / 3, 313 / 3, 313 / 3, 105, 105, 105]);
    expectClose(tc, [null, null, null, 626 / 3 - 104, 626 / 3 - 104, 626 / 3 - 104, 106.5, 106.5, 106.5]);
    expectClose(bc, [null, null, null, 104, 104, 104, 103.5, 103.5, 103.5]);
  });

  it('gives the same values through the indicator registry', () => {
    const indicator: OverlayIndicator = {
      id: 'cpr', kind: 'CPR', placement: 'overlay', pivotColor: '#1', tcColor: '#2', bcColor: '#3',
    };
    expectClose(lineValues(INTRADAY, indicator, 0), [null, null, null, 313 / 3, 313 / 3, 313 / 3, 105, 105, 105]);
    expectClose(lineValues(INTRADAY, indicator, 2), [null, null, null, 104, 104, 104, 103.5, 103.5, 103.5]);
  });

  it('shows no levels for the day after a day that may be loaded in part', () => {
    const cut = [{ ...INTRADAY[1], olderBarsNotLoaded: true }, ...INTRADAY.slice(2)];
    expectClose(calculateCPR(cut).pivot, [null, null, null, null, null, 105, 105, 105]);
  });

  it('takes the levels from the bar before on daily bars, as before', () => {
    const { pivot, bc } = calculateCPR(AS_DAILY);
    expect(pivot[0]).toBeNull();
    expect(pivot[1]).toBeCloseTo(304 / 3, 9);
    expect(bc[1]).toBeCloseTo(101, 9);
    expect(pivot[8]).toBeCloseTo(310 / 3, 9);
  });
});

describe('IEOD-01 I7 the average daily range on intraday bars', () => {
  // Day ranges: day 1 = 110 - 98 = 12, day 2 = 112 - 101 = 11, day 3 = 106 - 97 = 9.
  it('averages the ranges of the trading days before', () => {
    expectClose(calculateIntradayADR(INTRADAY, 1)!, [null, null, null, 12, 12, 12, 11, 11, 11]);
    expectClose(calculateIntradayADR(INTRADAY, 2)!, [null, null, null, null, null, null, 11.5, 11.5, 11.5]);
    expectClose(calculateIntradayADR(INTRADAY, 3)!, new Array(9).fill(null));
  });

  it('gives the same values through the indicator registry', () => {
    const indicator: OverlayIndicator = { id: 'adr', kind: 'ADR', placement: 'pane', period: 2, color: '#fff' };
    expectClose(lineValues(INTRADAY, indicator), [null, null, null, null, null, null, 11.5, 11.5, 11.5]);
  });

  it('leaves out a day that may be loaded in part', () => {
    const cut = [{ ...INTRADAY[1], olderBarsNotLoaded: true }, ...INTRADAY.slice(2)];
    expectClose(calculateIntradayADR(cut, 1)!, [null, null, null, null, null, 11, 11, 11]);
  });

  it('is the average bar range on daily bars, as before', () => {
    expect(calculateIntradayADR(AS_DAILY, 2)).toBeNull();
    const indicator: OverlayIndicator = { id: 'adr', kind: 'ADR', placement: 'pane', period: 2, color: '#fff' };
    const daily = lineValues(AS_DAILY, indicator);
    expectClose(daily, calculateADR(AS_DAILY.map((b) => b.high), AS_DAILY.map((b) => b.low), 2));
    expect(daily[1]).toBeCloseTo((6 + 8) / 2, 9);
  });
});

describe('IEOD-01 I7 indicators that work bar by bar give the same values on intraday bars', () => {
  it('a simple moving average of the close, against hand-worked values', () => {
    const indicator = { id: 'sma', kind: 'SMA', placement: 'overlay', period: 3, color: '#fff' } as unknown as OverlayIndicator;
    // Closes: 102 106 105 107 110 102 100 104 98.
    const expected = [null, null, 313 / 3, 318 / 3, 322 / 3, 319 / 3, 312 / 3, 306 / 3, 302 / 3];
    expectClose(lineValues(INTRADAY, indicator), expected);
    expectClose(lineValues(AS_DAILY, indicator), expected);
  });

  it('EMA, RSI and ATR do not depend on the date of a bar', () => {
    const kinds: Array<Record<string, unknown>> = [
      { id: 'ema', kind: 'EMA', placement: 'overlay', period: 3, color: '#fff' },
      { id: 'rsi', kind: 'RSI', placement: 'pane', period: 3, color: '#fff' },
      { id: 'atr', kind: 'ATR', placement: 'pane', period: 3, color: '#fff' },
    ];
    for (const indicator of kinds) {
      const onIntraday = buildRenderableIndicator(INTRADAY, indicator as unknown as OverlayIndicator, sourcesOf(INTRADAY));
      const onDaily = buildRenderableIndicator(AS_DAILY, indicator as unknown as OverlayIndicator, sourcesOf(AS_DAILY));
      expect(onIntraday, String(indicator.kind)).not.toBeNull();
      expect(onIntraday!.lines.map((line) => line.values), String(indicator.kind))
        .toEqual(onDaily!.lines.map((line) => line.values));
      expect(listOf(onIntraday!.lines[0].values).some((value) => value !== null), String(indicator.kind)).toBe(true);
    }
  });
});
