import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChartDrawing, OHLCBar, RenkoDrawingAnchor } from '@/engine/types';
import {
  applyTimeframeToTab,
  setTabChartType,
  setTabRenkoBrickSize,
  setTabRenkoSettings,
} from '@/features/charts/chartTabStateMutationService';
import { createBlankChartTab } from '@/features/charts/chartTabWorkspaceService';
import { DEFAULT_RENKO_SETTINGS } from '@/features/charts/chartTypeTransformService';
import { bindLoadedInstrumentDrawingScope } from '@/features/charts/drawingScopeService';
import { timeOfBarIndex } from '@/engine/barTimes';
import { renkoAnchorAhead } from '@/engine/drawingAnchorBars';
import { applyDrawingPropertiesToDrawing, createDrawingPropertiesState } from '@/features/drawings/drawingPropertiesForm';
import { remapDrawingsAcrossTimeframe } from '@/features/charts/drawingTimeframeAnchorService';
import { neutralIntradaySettings } from '@/features/intraday/intradaySettings';
import { tradingDay } from '@/features/intraday/intradayTime';
import { loadIntradayViewSettings, resetIntradayViewSettings } from '@/features/intraday/intradayViewSettings';
import type { IntradaySettingsInput, IntradaySettingsResult } from '@/platform';
import type { ChartTabState } from '@/store/chartStoreTypes';

// Where drawings stand after a change of the chart type to Renko, back, or of the box size.
// A drawing kept its bar number, so on Renko it stood on a brick of another day.

const SYMBOL = { exchange: 'XCH', symbol: 'ABC' };

/** Daily bars as the chart builds them: the time is the start of the date on the PC's clock. */
const CLOSES = [100, 102, 102.5, 103, 109, 109.5, 104, 104.5, 110, 110.2, 110.4, 110.6];
const days: OHLCBar[] = CLOSES.map((close, index) => {
  const at = new Date(2025, 2, 3 + index);
  return {
    date: `2025-03-${String(3 + index).padStart(2, '0')}`, timestamp: at.getTime(),
    open: close, high: close + 0.1, low: close - 0.1, close, volume: 100,
  };
});

/** The day of each brick, with a box of 2. Days 0, 2, 3, 5, 7 and 9 to 11 have none; day 4 has three. */
const BRICK_DAYS = [1, 4, 4, 4, 6, 8, 8];
const dayOfBrick = (brick: OHLCBar | undefined) => days.findIndex((day) => day.timestamp === brick?.renkoSourceTimestamp);

const BASE = { color: '#fff', lineWidth: 1, locked: false } as const;
const vline = (day: number, extra: object = {}) => ({
  ...BASE, id: 'point', kind: 'vline', barIndex: day, anchorTimestamp: days[day]?.timestamp, ...extra,
} as ChartDrawing);
const trendline = (start: number, end: number) => ({
  ...BASE, id: 'two', kind: 'trendline', startIndex: start, startPrice: 101, endIndex: end, endPrice: 108,
  startTimestamp: days[start].timestamp, endTimestamp: days[end].timestamp,
} as ChartDrawing);
const list = (kind: string, ...bars: number[]) => ({
  ...BASE, id: `list:${kind}`, kind,
  anchors: bars.map((bar) => ({ barIndex: bar, price: 105, ...(days[bar] ? { timestamp: days[bar].timestamp } : {}) })),
} as ChartDrawing);

/** The bar numbers a drawing stands on. */
function barsOf(drawing: ChartDrawing): number[] {
  if ('anchors' in drawing) return drawing.anchors.map((anchor) => anchor.barIndex);
  if ('startIndex' in drawing) return [drawing.startIndex, drawing.endIndex];
  return 'barIndex' in drawing ? [drawing.barIndex] : [];
}

function candleTab(drawings: ChartDrawing[], boxSize = 2): ChartTabState {
  return {
    ...createBlankChartTab(1), instrument: SYMBOL, timeframe: 'D', rawBars: days, displayBars: days, drawings,
    renkoBrickSize: boxSize,
    renkoSettings: { ...DEFAULT_RENKO_SETTINGS, boxSizeMode: 'traditional', boxSize },
  };
}

/** A drawing as the chart stores it after it was put on this brick. */
function onBrick(bricks: readonly OHLCBar[], barIndex: number, extra: object = {}): ChartDrawing {
  const brick = bricks[barIndex];
  const renkoAnchor: RenkoDrawingAnchor = {
    sourceTimestamp: brick.renkoSourceTimestamp!, sourceDate: brick.date, brickOrdinal: brick.renkoBrickOrdinal!,
    open: brick.open, close: brick.close, direction: brick.renkoDirection, complete: brick.renkoComplete !== false,
  };
  return vline(0, { barIndex, anchorTimestamp: brick.timestamp, renkoAnchor, ...extra });
}

describe('drawings and a change of the chart type to Renko', () => {
  // The market's clock is behind the PC's, so a moment just after the PC's midnight belongs to
  // the market's day before. A brick's time is such a moment.
  const pcOffsetMinutes = -new Date(2025, 2, 3).getTimezoneOffset();
  const marketOffset = Math.max(-720, pcOffsetMinutes - 330);
  const zone = `${marketOffset < 0 ? '-' : '+'}${String(Math.floor(Math.abs(marketOffset) / 60)).padStart(2, '0')}:${String(Math.abs(marketOffset) % 60).padStart(2, '0')}`;

  beforeEach(async () => {
    resetIntradayViewSettings();
    await loadIntradayViewSettings({
      getIntradaySettings: async (input: IntradaySettingsInput): Promise<IntradaySettingsResult> => ({
        version: 1, exchange: input.exchange ?? null, source: 'database', exchangesWithOwnSettings: [],
        pcUtcOffsetMinutes: pcOffsetMinutes,
        settings: {
          filtering: 'show24Hours', filterWeekends: false, daySessionStart: '00:00', daySessionEnd: '00:00',
          nightSessionStart: '00:00', nightSessionEnd: '00:00', dailyBarsUse: 'exchangeTime', firstDayOfWeek: 'monday',
          marketTimeZone: zone, dailyChartsRead: 'dailyFileWhenPresent', barTimeShows: 'start',
        },
      }),
    });
  });
  afterEach(() => resetIntradayViewSettings());

  it('has the bricks the tests count on', () => {
    expect(setTabChartType(candleTab([]), 'renko').displayBars.map(dayOfBrick)).toEqual(BRICK_DAYS);
  });

  it.each<[string, ChartDrawing, number[], number[]]>([
    ['one point, on a day with one brick', vline(6), [6], [4]],
    ['one point, on a day with several bricks: the first', vline(4), [4], [1]],
    ['one point, on a day without a brick: the last brick before it', vline(7), [7], [4]],
    ['one point, before the first brick', vline(0), [0], [0]],
    ['a text', { ...vline(8), kind: 'text', price: 105, text: 'A' } as ChartDrawing, [8], [5]],
    ['two points', trendline(4, 9), [4, 9], [1, 6]],
    ['a triangle', list('triangle', 1, 4, 8), [1, 4, 8], [0, 1, 5]],
    ['a pattern', list('elliottImpulse', 1, 3, 4, 6, 7, 11), [1, 3, 4, 6, 7, 11], [0, 0, 1, 4, 4, 6]],
    ['a Fibonacci channel', list('fibChannel', 3, 6, 8), [3, 6, 8], [0, 4, 5]],
  ])('%s: goes to the brick of its day, and back to its own bar', (_name, drawing, bars, bricks) => {
    const onRenko = setTabChartType(candleTab([drawing]), 'renko');
    expect(barsOf(onRenko.drawings[0])).toEqual(bricks);
    expect(onRenko.drawingScopes['XCH:ABC']).toEqual(onRenko.drawings);

    const back = setTabChartType(onRenko, 'candles');
    expect(barsOf(back.drawings[0])).toEqual(bars);
    expect(back.drawings[0]).toEqual(drawing);
    expect(back.drawingScopes['XCH:ABC']).toEqual(back.drawings);
  });

  it('places a drawing that has no times yet by the bar it stands on', () => {
    const drawing = vline(6, { anchorTimestamp: undefined });
    const onRenko = setTabChartType(candleTab([drawing]), 'renko');
    expect(barsOf(onRenko.drawings[0])).toEqual([4]);
    expect(barsOf(setTabChartType(onRenko, 'candles').drawings[0])).toEqual([6]);
  });

  it('goes to the right brick after a change of the box size, and back', () => {
    const drawings = [vline(3), trendline(4, 8), list('triangle', 2, 5, 9)];
    const boxOf2 = setTabChartType(candleTab(drawings), 'renko');
    // A smaller box gives bricks to days that had none; a larger one takes them away.
    for (const size of [0.5, 1, 3, 4]) {
      const changed = setTabRenkoBrickSize(boxOf2, size);
      const wanted = (day: number) => {
        const first = changed.displayBars.findIndex((brick) => dayOfBrick(brick) === day);
        if (first >= 0) return first;
        return Math.max(0, changed.displayBars.filter((brick) => dayOfBrick(brick) < day).length - 1);
      };
      expect(changed.drawings.map(barsOf), `box ${size}`).toEqual([[3], [4, 8], [2, 5, 9]].map((set) => set.map(wanted)));
      expect(changed.drawingScopes['XCH:ABC']).toEqual(changed.drawings);
      expect(setTabRenkoBrickSize(changed, 2).drawings).toEqual(boxOf2.drawings);
      expect(setTabChartType(changed, 'candles').drawings).toEqual(drawings);
    }
    expect(dayOfBrick(setTabRenkoBrickSize(boxOf2, 0.5).displayBars[barsOf(setTabRenkoBrickSize(boxOf2, 0.5).drawings[0])[0]])).toBe(3);
  });

  it('settings and chart type saved together, as the Chart Settings window does', () => {
    const tab = setTabChartType(setTabRenkoSettings(candleTab([vline(8)], 10), { boxSize: 2 }), 'renko');
    expect(tab.displayBars.map(dayOfBrick)).toEqual(BRICK_DAYS);
    expect(barsOf(tab.drawings[0])).toEqual([5]);
  });

  it('keeps a drawing that was put on a later brick of a day on that brick, and on that day', () => {
    const empty = setTabChartType(candleTab([]), 'renko');
    const moved = { ...empty, drawings: [onBrick(empty.displayBars, 3)] };

    const candles = setTabChartType(moved, 'candles');
    expect(barsOf(candles.drawings[0])).toEqual([4]);
    expect(barsOf(setTabChartType(candles, 'renko').drawings[0])).toEqual([3]);

    // With a box of 3, day 4 has two bricks. With a box of 6 it has one.
    for (const [size, ordinal] of [[1, 3], [3, 2], [6, 1]]) {
      const changed = setTabRenkoBrickSize(moved, size);
      const brick = changed.displayBars[barsOf(changed.drawings[0])[0]];
      expect([dayOfBrick(brick), brick.renkoBrickOrdinal], `box ${size}`).toEqual([4, ordinal]);
    }
  });

  it('the same for a drawing that has only the time of the brick, as Drawing Properties and Auto Draw store it', () => {
    const empty = setTabChartType(candleTab([]), 'renko');
    const stamped = { ...empty, drawings: [onBrick(empty.displayBars, 3, { renkoAnchor: undefined })] };
    const candles = setTabChartType(stamped, 'candles');
    expect(barsOf(candles.drawings[0])).toEqual([4]);
    expect(barsOf(setTabChartType(candles, 'renko').drawings[0])).toEqual([3]);
  });

  it('a drawing of another symbol, put on a brick, is on its day when that symbol is shown with candles', () => {
    const bricks = setTabChartType(candleTab([]), 'renko').displayBars;
    const bound = bindLoadedInstrumentDrawingScope(
      { instrument: SYMBOL, drawings: [onBrick(bricks, 3)], drawingScopes: {} }, SYMBOL, SYMBOL, days,
    );
    expect(barsOf(bound.drawings[0])).toEqual([4]);
  });

  it('forgets an old Renko position in a saved workspace when the drawing was moved on candles since', () => {
    const bricks = setTabChartType(candleTab([]), 'renko').displayBars;
    const { renkoAnchor } = onBrick(bricks, 0) as { renkoAnchor?: RenkoDrawingAnchor };
    const stale = [
      vline(8, { renkoAnchor }),
      { ...trendline(4, 8), startRenkoAnchor: renkoAnchor, endRenkoAnchor: renkoAnchor } as ChartDrawing,
      { ...list('triangle', 4, 6, 8), anchors: [4, 6, 8].map((bar) => ({ barIndex: bar, price: 105, timestamp: days[bar].timestamp, renkoAnchor })) } as ChartDrawing,
    ];
    const onRenko = setTabChartType(candleTab(stale), 'renko');
    expect(onRenko.drawings.map(barsOf)).toEqual([[5], [1, 5], [1, 4, 5]]);
    expect(JSON.stringify(onRenko.drawings)).not.toContain('enkoAnchor');
  });

  it('puts a drawing of the last day on the brick that still forms', () => {
    const tab = candleTab([vline(11)]);
    tab.renkoSettings = { ...tab.renkoSettings, includeIncompleteBrick: true };
    const onRenko = setTabChartType(tab, 'renko');
    const last = onRenko.displayBars.length - 1;
    expect(onRenko.displayBars[last].renkoComplete).toBe(false);
    expect(barsOf(onRenko.drawings[0])).toEqual([last]);
    expect(barsOf(setTabChartType(onRenko, 'candles').drawings[0])).toEqual([11]);
  });

  it('brings points ahead of the last bar back to where they were', () => {
    const pattern = list('headAndShouldersPattern', 1, 4, 6, 8, 11, 14, 14);
    const onRenko = setTabChartType(candleTab([pattern]), 'renko');
    expect(barsOf(onRenko.drawings[0])).toEqual([0, 1, 4, 5, 6, 9, 9]);
    // The two points ahead had no time yet: they got that of the day they are on.
    const back = setTabChartType(onRenko, 'candles').drawings[0];
    expect(barsOf(back)).toEqual(barsOf(pattern));
    const ahead = 'anchors' in back ? back.anchors.slice(5).map((anchor) => anchor.timestamp) : [];
    expect(ahead).toEqual([timeOfBarIndex(days, 14), timeOfBarIndex(days, 14)]);
    // Read again on the bricks, they are still three bricks after the newest one.
    const readAgain = remapDrawingsAcrossTimeframe(onRenko.drawings, onRenko.displayBars, onRenko.displayBars);
    expect(readAgain.map(barsOf)).toEqual([[0, 1, 4, 5, 6, 9, 9]]);

    // After a move in an earlier version these points carry the time of the last bar, and get that of their place. Here that bar has only the brick that still forms.
    const moved = {
      ...pattern,
      anchors: [1, 4, 6, 8, 11, 14, 14].map((bar) => ({ barIndex: bar, price: 105, timestamp: days[Math.min(bar, 11)].timestamp })),
    } as ChartDrawing;
    const tab = candleTab([moved]);
    tab.renkoSettings = { ...tab.renkoSettings, includeIncompleteBrick: true };
    const forming = setTabChartType(tab, 'renko');
    expect(barsOf(forming.drawings[0])).toEqual([0, 1, 4, 5, 7, 10, 10]);
    expect(setTabChartType(forming, 'candles').drawings).toEqual([back]);
  });

  it('leaves the drawings alone when neither chart is Renko', () => {
    const tab = candleTab([vline(4), list('headAndShouldersPattern', 1, 4, 6, 8, 11, 14, 14)]);
    for (const chartType of ['line', 'heikinAshi', 'bar'] as const) {
      expect(setTabChartType(tab, chartType).drawings).toBe(tab.drawings);
    }
    expect(setTabRenkoBrickSize(tab, 3).drawings).toBe(tab.drawings);
  });

  it('keeps the day through Renko and a change of the time frame', () => {
    const drawings = [vline(8), trendline(4, 9)];
    const weekly = applyTimeframeToTab(setTabChartType(candleTab(drawings), 'renko'), 'W');
    const back = setTabChartType(applyTimeframeToTab(weekly, 'D'), 'candles');
    expect(back.drawings).toEqual(drawings);
  });
});

describe('a point after the newest brick', () => {
  const renkoTab = (includeIncompleteBrick = false) => {
    const tab = candleTab([]);
    tab.renkoSettings = { ...tab.renkoSettings, includeIncompleteBrick };
    return setTabChartType(tab, 'renko');
  };
  const daysOf = (drawing: ChartDrawing) => ('anchorTimestamp' in drawing ? drawing.anchorTimestamp : undefined);
  /** As the chart stores a line that was put this many bricks after the newest one. */
  const putAhead = (bricks: readonly OHLCBar[], ahead: number) => {
    const barIndex = bricks.length - 1 + ahead;
    const anchorTimestamp = timeOfBarIndex(bricks, barIndex, { timeframe: 'D' });
    return vline(0, { barIndex, anchorTimestamp, renkoAnchor: renkoAnchorAhead(bricks, barIndex, anchorTimestamp, true) });
  };

  it.each([false, true])('stays as many bricks after them while bricks come, also when one still forms: %s', (forming) => {
    const tab = renkoTab(forming);
    const place = tab.displayBars.length + 2;
    let drawing = putAhead(tab.displayBars, 3);
    let bars = days;
    for (const close of [111, 111.5, 113, 116.4, 117]) {
      const last = bars[bars.length - 1];
      const at = new Date(last.timestamp);
      at.setDate(at.getDate() + 1);
      bars = [...bars, { date: `2025-03-${String(at.getDate()).padStart(2, '0')}`, timestamp: at.getTime(), open: close, high: close, low: close, close, volume: 1 }];
      const bricks = setTabChartType({ ...candleTab([]), renkoSettings: tab.renkoSettings, rawBars: bars, displayBars: bars }, 'renko').displayBars;
      [drawing] = remapDrawingsAcrossTimeframe([drawing], tab.displayBars, bricks, { sourceTimeframe: 'D', targetTimeframe: 'D' });
      expect(barsOf(drawing)).toEqual([place]);
    }
  });

  it('goes as many candles after the last one, with the time of that place, and stays there', () => {
    const tab = renkoTab();
    // The newest brick is of day 8, so four trading days after it is not yet after the last candle.
    const drawing = putAhead(tab.displayBars, 4);
    expect(daysOf(drawing)).toBeLessThanOrEqual(days[11].timestamp + 3 * 86_400_000);
    const candles = setTabChartType({ ...tab, drawings: [drawing] }, 'candles');
    expect(barsOf(candles.drawings[0])).toEqual([15]);
    expect(daysOf(candles.drawings[0])).toBe(timeOfBarIndex(days, 15, { timeframe: 'D' }));
    expect(remapDrawingsAcrossTimeframe(candles.drawings, days, days).map(barsOf)).toEqual([[15]]);
  });

  it('goes to its own day when it was put on candles', () => {
    // This market trades every day, so three bars after Friday 14 March is Monday the 17th.
    const drawing = vline(14, { anchorTimestamp: timeOfBarIndex(days, 14, { timeframe: 'D' }) });
    const onRenko = setTabChartType(candleTab([drawing]), 'renko');
    expect(barsOf(onRenko.drawings[0])).toEqual([onRenko.displayBars.length + 2]);
    // On Renko two more bars come, without a brick. There were none for the weekend.
    const more = [17, 18].map((date): OHLCBar => ({ ...days[11], date: `2025-03-${date}`, timestamp: new Date(2025, 2, date).getTime() }));
    const back = setTabChartType({ ...onRenko, rawBars: [...days, ...more] }, 'candles');
    expect(barsOf(back.drawings[0]).map((bar) => back.displayBars[bar].date)).toEqual(['2025-03-17']);
    expect(JSON.stringify(back.drawings)).not.toContain('enkoAnchor');
  });

  it('can be typed in Drawing Properties', () => {
    const tab = renkoTab();
    const drawing = onBrick(tab.displayBars, 3);
    const opened = createDrawingPropertiesState(drawing);
    const result = applyDrawingPropertiesToDrawing(drawing, opened, { ...opened, barIndex: String(tab.displayBars.length + 4) }, tab.displayBars, { timeframe: 'D' });
    const saved = 'drawing' in result ? result.drawing : drawing;
    expect(barsOf(saved)).toEqual([tab.displayBars.length + 4]);
    expect(remapDrawingsAcrossTimeframe([saved], tab.displayBars, tab.displayBars).map(barsOf)).toEqual([[tab.displayBars.length + 4]]);
  });
});

describe('drawings and Renko on an intraday chart', () => {
  // A market 5 hours 30 minutes behind the PC: its day runs over the PC's midnight.
  const pcOffsetMinutes = -new Date(2025, 2, 3).getTimezoneOffset();
  const market = neutralIntradaySettings(Math.max(-720, pcOffsetMinutes - 330));
  const dayOf = (timestampMs: number) => tradingDay(market, 0, timestampMs * 1_000).dayNumber;
  const options = { tradingDayOf: dayOf, sameLoadedBars: true };
  const start = Date.UTC(2025, 2, 3) - market.marketUtcOffsetMinutes * 60_000;
  // Hourly bars of the market's 3, 4 and 5 March. Every hour is one brick, but the first hour of a day is none.
  const hours: OHLCBar[] = Array.from({ length: 72 }, (_, index) => {
    const timestamp = start + index * 3_600_000;
    const close = 100 + (index - Math.floor(index / 24)) * 2;
    return {
      date: new Date(timestamp).toISOString().slice(0, 19), timestamp, dayKey: dayOf(timestamp),
      open: close, high: close, low: close, close, volume: 1,
    };
  });
  const bricks = setTabChartType({
    ...candleTab([]), timeframe: 'D', rawBars: hours, displayBars: hours,
  }, 'renko').displayBars;

  it('puts a drawing of the daily chart on the first brick of its trading day, and back on the first bar', () => {
    const daily = vline(1);
    const [onHours] = remapDrawingsAcrossTimeframe([daily], days, hours, options);
    expect(barsOf(onHours)).toEqual([24]);
    const [onBricks] = remapDrawingsAcrossTimeframe([onHours], hours, bricks, options);
    expect(bricks[barsOf(onBricks)[0]].renkoSourceTimestamp).toBe(hours[25].timestamp);
    expect(remapDrawingsAcrossTimeframe([onBricks], bricks, hours, options)).toEqual([onHours]);
  });

  it('puts a drawing of this chart on the brick of its hour, or the last one before it', () => {
    const at = (bar: number) => vline(0, { barIndex: bar, anchorTimestamp: hours[bar].timestamp, intradayAnchors: true });
    const placed = remapDrawingsAcrossTimeframe([at(30), at(48), at(0)], hours, bricks, options);
    expect(placed.map((drawing) => bricks[barsOf(drawing)[0]].renkoSourceTimestamp))
      .toEqual([hours[30].timestamp, hours[47].timestamp, hours[1].timestamp]);
    expect(placed.some((drawing) => drawing.offLoadedBars)).toBe(false);
    expect(remapDrawingsAcrossTimeframe(placed, bricks, hours, options).map(barsOf)).toEqual([[30], [48], [0]]);
  });

  it('hides a day before the bricks after a restart too', () => {
    const old = vline(0, { anchorTimestamp: new Date(2025, 0, 10).getTime() });
    const unmarked = bricks.map(({ dayKey: _day, ...brick }) => brick as OHLCBar);
    for (const read of [bricks, unmarked]) {
      const [placed] = remapDrawingsAcrossTimeframe([old], read, read, { tradingDayOf: dayOf });
      expect([barsOf(placed), placed.offLoadedBars]).toEqual([[-1], true]);
    }
  });

  it('hides a drawing before the loaded bars on the bricks, where nobody knows its distance', () => {
    const friday = vline(0, { barIndex: 0, anchorTimestamp: new Date(2025, 1, 28).getTime() });
    const [before] = remapDrawingsAcrossTimeframe([friday], [], hours, options);
    expect([barsOf(before), before.offLoadedBars]).toEqual([[-24], undefined]);
    const [onBricks] = remapDrawingsAcrossTimeframe([before], hours, bricks, options);
    expect(onBricks.offLoadedBars).toBe(true);
    const [back] = remapDrawingsAcrossTimeframe([onBricks], bricks, hours, options);
    expect([barsOf(back), back.offLoadedBars]).toEqual([[-24], undefined]);
  });
});
