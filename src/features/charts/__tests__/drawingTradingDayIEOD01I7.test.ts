import { beforeEach, describe, expect, it } from 'vitest';
import { anchorBarsMark, isIntradayBarSeries, markDrawingAnchorBars } from '@/engine/drawingAnchorBars';
import { isDrawingVisibleOnTimeframe } from '@/engine/DrawingStyleSchema';
import type { ChartDrawing, OHLCBar } from '@/engine/types';
import { buildAutoDrawItems, type AutoDrawAnalysis } from '@/features/autoDraw';
import { applyIntradayPageToTab, intradayChartKey, startIntradayLoadOnTab } from '@/features/charts/chartIntradayBarsService';
import { applyTimeframeToTab } from '@/features/charts/chartTabStateMutationService';
import { createBlankChartTab } from '@/features/charts/chartTabWorkspaceService';
import {
  drawingRemapOptionsForExchange,
  findDisplayBarIndexForTimestamp,
  remapDrawingsAcrossTimeframe,
  type DrawingRemapOptions,
} from '@/features/charts/drawingTimeframeAnchorService';
import { createIntradayBarMarker, createIntradayChartView } from '@/features/intraday/intradayChartView';
import { neutralIntradaySettings, type IntradaySettings } from '@/features/intraday/intradaySettings';
import { tradingDay } from '@/features/intraday/intradayTime';
import { loadIntradayViewSettings, resetIntradayViewSettings } from '@/features/intraday/intradayViewSettings';
import type { IntradaySettingsInput, IntradaySettingsResult, IntradaySettingsValues } from '@/platform';
import type { ChartTabState } from '@/store/chartStoreTypes';

// IEOD-01 I7: a drawing keeps its bars between daily and intraday charts.
//
// The first suite shifts its market 5 hours 30 minutes away from the host PC's
// time zone so the PC's calendar day and the market's trading day differ for a
// part of every day on both UTC CI runners and non-UTC local machines (e.g. IST).

const MS_PER_DAY = 86_400_000;
const MS_PER_HOUR = 3_600_000;
const MARKET_AHEAD = neutralIntradaySettings(330);

function dayNumber(year: number, month: number, day: number): number {
  return Date.UTC(year, month - 1, day) / MS_PER_DAY;
}

/** A daily bar as the chart builds it: its time is the start of the date on the PC's clock. */
function dailyBar(date: string): OHLCBar {
  const [year, month, day] = date.split('-').map(Number);
  return {
    date, timestamp: new Date(year, month - 1, day).getTime(),
    open: 100, high: 101, low: 99, close: 100, volume: 1,
  };
}

/** Intraday bars marked with their trading day as the chart marks them. */
function intradayBars(settings: IntradaySettings, firstStartMs: number, count: number, stepMs: number): OHLCBar[] {
  const mark = createIntradayBarMarker(createIntradayChartView(settings, { kind: 'utc' }, 0));
  return Array.from({ length: count }, (_, index) => {
    const startMs = firstStartMs + index * stepMs;
    const marks = mark(startMs * 1_000, (startMs + stepMs) * 1_000);
    return {
      date: marks.date, timestamp: startMs, dayKey: marks.dayKey, sessionKey: marks.sessionKey,
      open: 100, high: 101, low: 99, close: 100, volume: 1,
    };
  });
}

function optionsFor(settings: IntradaySettings): DrawingRemapOptions {
  return { tradingDayOf: (timestampMs) => tradingDay(settings, 0, timestampMs * 1_000).dayNumber };
}

function vline(barIndex: number): ChartDrawing {
  return { id: 'v', kind: 'vline', barIndex, color: '#fff' } as unknown as ChartDrawing;
}

function line(startIndex: number, endIndex: number): ChartDrawing {
  return {
    id: 'l', kind: 'trendline', startIndex, startPrice: 100, endIndex, endPrice: 101, color: '#fff',
  } as unknown as ChartDrawing;
}

describe('IEOD-01 I7 a drawing goes to the bar of its trading day', () => {
  // Choose a market 5h30m shifted from the PC's clock on 6 October 2026 so the
  // PC's day and the market's trading day disagree for part of every day in
  // both UTC (CI) and non-UTC local time zones (e.g. IST +05:30).
  const pcOffsetMinutes = -new Date(2026, 9, 6).getTimezoneOffset();
  const shiftMinutes = pcOffsetMinutes <= 510 ? 330 : -330;
  const marketAheadOfPc = shiftMinutes > 0;
  const market = neutralIntradaySettings(pcOffsetMinutes + shiftMinutes);
  const marketDay5Start = Date.UTC(2026, 9, 5) - market.marketUtcOffsetMinutes * 60_000;
  const marketDay6Start = Date.UTC(2026, 9, 6) - market.marketUtcOffsetMinutes * 60_000;
  // Hourly bars covering the market's 5 October and 6 October, 24 bars each.
  const hourly = intradayBars(market, marketDay5Start, 48, MS_PER_HOUR);
  const daily = [dailyBar('2026-10-05'), dailyBar('2026-10-06')];
  const options = optionsFor(market);

  it('marks the bars of the fixture with the market\'s days', () => {
    expect(hourly[0].dayKey).toBe(dayNumber(2026, 10, 5));
    expect(hourly[23].dayKey).toBe(dayNumber(2026, 10, 5));
    expect(hourly[24].dayKey).toBe(dayNumber(2026, 10, 6));
    expect(hourly[24].timestamp).toBe(marketDay6Start);
  });

  it('puts a daily anchor on the first intraday bar of that trading day, not of the PC\'s day', () => {
    expect(findDisplayBarIndexForTimestamp(hourly, daily[1].timestamp, 0)).toBe(24);
    expect(findDisplayBarIndexForTimestamp(hourly, daily[0].timestamp, 7)).toBe(0);
  });

  it('puts an intraday anchor on the daily bar of its trading day', () => {
    // Pick an intraday bar where the market's trading day and the PC's calendar day differ.
    const moment = hourly[marketAheadOfPc ? 26 : 20].timestamp;
    expect(new Date(moment).getDate()).toBe(marketAheadOfPc ? 5 : 6);
    expect(findDisplayBarIndexForTimestamp(daily, moment, 0, options)).toBe(marketAheadOfPc ? 1 : 0);
    // Without the settings the PC's day is all there is to go by, as before phase I7.
    expect(findDisplayBarIndexForTimestamp(daily, moment, 0)).toBe(marketAheadOfPc ? 0 : 1);
  });

  it('carries a line from the daily chart to the intraday chart and back to the same bar', () => {
    const onIntraday = remapDrawingsAcrossTimeframe([vline(1)], daily, hourly, options)[0];
    expect(onIntraday).toMatchObject({ barIndex: 24, anchorTimestamp: daily[1].timestamp });
    expect(onIntraday.intradayAnchors).toBeUndefined();
    expect(onIntraday.offLoadedBars).toBeUndefined();
    const back = remapDrawingsAcrossTimeframe([onIntraday], hourly, daily, options)[0];
    expect(back).toEqual({ ...vline(1), anchorTimestamp: daily[1].timestamp });
  });

  it('carries a line from the intraday chart to the daily chart and back to the same bars', () => {
    const onDaily = remapDrawingsAcrossTimeframe([line(26, 30)], hourly, daily, options)[0];
    expect(onDaily).toMatchObject({
      startIndex: 1, endIndex: 1, intradayAnchors: true,
      startTimestamp: hourly[26].timestamp, endTimestamp: hourly[30].timestamp,
    });
    const back = remapDrawingsAcrossTimeframe([onDaily], daily, hourly, options)[0];
    expect(back).toMatchObject({ startIndex: 26, endIndex: 30, intradayAnchors: true });
    expect(back.offLoadedBars).toBeUndefined();
  });

  it('keeps an intraday anchor on its bar between intraday time frames', () => {
    const fourHourly = intradayBars(market, marketDay5Start, 12, 4 * MS_PER_HOUR);
    const stamped = remapDrawingsAcrossTimeframe([line(26, 30)], hourly, hourly, options)[0];
    const coarse = remapDrawingsAcrossTimeframe([stamped], [], fourHourly, options)[0];
    // Bars 26 and 30 start 26 and 30 hours after the first bar: 4-hour bars 6 and 7.
    expect(coarse).toMatchObject({ startIndex: 6, endIndex: 7 });
    const fine = remapDrawingsAcrossTimeframe([coarse], [], hourly, options)[0];
    expect(fine).toMatchObject({ startIndex: 26, endIndex: 30 });
  });

  it('does not take an intraday bar at the PC\'s midnight for a day of a daily chart', () => {
    // Half-hour bars reach the PC's midnight of 6 October while sitting inside the shifted market day.
    const halfHourly = intradayBars(market, marketDay5Start, 96, MS_PER_HOUR / 2);
    const expectedAtMidnight = marketAheadOfPc ? 59 : 37;
    const atMidnight = halfHourly.findIndex((bar) => bar.timestamp === daily[1].timestamp);
    expect(atMidnight).toBe(expectedAtMidnight);
    const stamped = remapDrawingsAcrossTimeframe([vline(atMidnight)], halfHourly, halfHourly, options)[0];
    expect(stamped).toMatchObject({ barIndex: expectedAtMidnight, intradayAnchors: true });
    // The same bars read again, as after a change of time frame or of the chart clock.
    expect(remapDrawingsAcrossTimeframe([stamped], [], halfHourly, options)[0]).toMatchObject({ barIndex: expectedAtMidnight });
    // The same time without the mark reads as the daily bar of 6 October: the first bar of that trading day.
    const { intradayAnchors: _mark, ...unmarked } = stamped;
    const firstOfDay = halfHourly.findIndex((bar) => bar.dayKey === dayNumber(2026, 10, 6));
    expect(firstOfDay).toBe(48);
    expect(remapDrawingsAcrossTimeframe([unmarked as ChartDrawing], [], halfHourly, options)[0])
      .toMatchObject({ barIndex: 48 });
  });

  it('takes the kind of a drawing without times from the bars it is stamped from', () => {
    expect(remapDrawingsAcrossTimeframe([vline(1)], daily, daily, options)[0].intradayAnchors).toBeUndefined();
    expect(remapDrawingsAcrossTimeframe([vline(3)], hourly, hourly, options)[0].intradayAnchors).toBe(true);
  });

  it('leaves daily, weekly and monthly charts as they were', () => {
    const days = ['2026-10-01', '2026-10-02', '2026-10-05', '2026-10-06', '2026-10-07'].map(dailyBar);
    const weeks = [dailyBar('2026-09-28'), dailyBar('2026-10-05')];
    const onWeeks = remapDrawingsAcrossTimeframe([line(1, 4)], days, weeks, options)[0];
    expect(onWeeks).toEqual({
      ...line(0, 1), startTimestamp: days[1].timestamp, endTimestamp: days[4].timestamp,
    });
    expect(remapDrawingsAcrossTimeframe([onWeeks], weeks, days, options)[0]).toMatchObject({ startIndex: 1, endIndex: 4 });
  });
});

describe('IEOD-01 I7 a market with a day session', () => {
  // Day session 09:15 to 15:30 on a clock 5 hours 30 minutes ahead; the day follows the exchange's clock.
  const settings: IntradaySettings = {
    ...neutralIntradaySettings(330),
    filtering: 'daySessionOnly',
    daySession: { startMinute: 555, endMinute: 930 },
  };
  const options = optionsFor(settings);
  // Six hourly bars a day from 09:15 market time (03:45 UTC), on 5, 6 and 8 October; 7 October has none.
  const session = (day: number) => intradayBars(settings, Date.UTC(2026, 9, day, 3, 45), 6, MS_PER_HOUR);
  const bars = [...session(5), ...session(6), ...session(8)];
  const daily = ['2026-10-05', '2026-10-06', '2026-10-07', '2026-10-08'].map(dailyBar);

  it('puts each daily anchor on the first bar of its session', () => {
    expect(findDisplayBarIndexForTimestamp(bars, daily[0].timestamp, 0)).toBe(0);
    expect(findDisplayBarIndexForTimestamp(bars, daily[1].timestamp, 0)).toBe(6);
    expect(findDisplayBarIndexForTimestamp(bars, daily[3].timestamp, 0)).toBe(12);
  });

  it('puts the anchor of a day without intraday bars on the last bar before it, and still draws it', () => {
    const drawing = remapDrawingsAcrossTimeframe([vline(2)], daily, bars, options)[0];
    expect(drawing).toMatchObject({ barIndex: 11 });
    expect(drawing.offLoadedBars).toBeUndefined();
    expect(remapDrawingsAcrossTimeframe([drawing], bars, daily, options)[0]).toMatchObject({ barIndex: 2 });
  });

  it('maps every bar of a session back to its day', () => {
    for (const [index, expected] of [[0, 0], [5, 0], [6, 1], [11, 1], [12, 3], [17, 3]] as const) {
      expect(findDisplayBarIndexForTimestamp(daily, bars[index].timestamp, 0, options)).toBe(expected);
    }
  });
});

// Of `newest` only one day is loaded, and it may not be whole. So nobody knows how many bars a day has.
describe('IEOD-01 I7 a drawing before the loaded bars is not drawn while its distance is not known', () => {
  const settings = neutralIntradaySettings(0);
  const options = optionsFor(settings);
  const allBars = intradayBars(settings, Date.UTC(2026, 9, 5), 72, MS_PER_HOUR);
  const newest = allBars.slice(48);
  const daily = ['2026-10-05', '2026-10-06', '2026-10-07', '2026-10-08'].map(dailyBar);

  it('hides a daily anchor of a day before the loaded bars and shows it once they are loaded', () => {
    const hidden = remapDrawingsAcrossTimeframe([line(0, 2)], daily, newest, options)[0];
    expect(hidden).toMatchObject({ startIndex: -1, endIndex: 0, offLoadedBars: true });
    expect(isDrawingVisibleOnTimeframe(hidden, '1h')).toBe(false);
    // The older page arrives: the drawing is on its bars and is drawn.
    const shown = remapDrawingsAcrossTimeframe([hidden], newest, allBars, options)[0];
    expect(shown).toMatchObject({ startIndex: 0, endIndex: 48 });
    expect(shown.offLoadedBars).toBeUndefined();
    expect(isDrawingVisibleOnTimeframe(shown, '1h')).toBe(true);
  });

  it('puts a daily anchor of a day after the last intraday bar on the place of the first bar of that day', () => {
    const ahead = remapDrawingsAcrossTimeframe([vline(3)], daily, allBars, options)[0];
    expect(ahead).toMatchObject({ barIndex: 72 });
    expect(isDrawingVisibleOnTimeframe(ahead, '1h')).toBe(true);
    // On the daily chart it is where it was.
    expect(remapDrawingsAcrossTimeframe([ahead], allBars, daily, options)[0]).toMatchObject({ barIndex: 3 });
  });

  it('hides an intraday anchor older than the loaded bars and keeps its time', () => {
    const stamped = remapDrawingsAcrossTimeframe([vline(10)], allBars, allBars, options)[0];
    const hidden = remapDrawingsAcrossTimeframe([stamped], allBars, newest, options)[0];
    expect(hidden).toMatchObject({ barIndex: -1, offLoadedBars: true, anchorTimestamp: allBars[10].timestamp });
    expect(remapDrawingsAcrossTimeframe([hidden], newest, allBars, options)[0]).toMatchObject({ barIndex: 10 });
  });

  it('draws a drawing that has every anchor on loaded bars, or at a known distance from them', () => {
    const drawing = remapDrawingsAcrossTimeframe([line(2, 3)], daily, allBars, options)[0];
    expect(drawing).toMatchObject({ startIndex: 48, endIndex: 72 });
    expect(drawing.offLoadedBars).toBeUndefined();
    const inside = remapDrawingsAcrossTimeframe([line(1, 2)], daily, allBars, options)[0];
    expect(inside).toMatchObject({ startIndex: 24, endIndex: 48 });
    expect(inside.offLoadedBars).toBeUndefined();
  });
});

describe('IEOD-01 I7 the mark on a drawing', () => {
  const daily = [dailyBar('2026-10-05'), dailyBar('2026-10-06')];
  const hourly = intradayBars(neutralIntradaySettings(0), Date.UTC(2026, 9, 5), 4, MS_PER_HOUR);

  it('tells intraday bars from daily bars by the time in their date', () => {
    expect(isIntradayBarSeries(hourly)).toBe(true);
    expect(isIntradayBarSeries(daily)).toBe(false);
    expect(isIntradayBarSeries([])).toBe(false);
  });

  it('sets the mark for intraday bars, drops it for daily bars and shows the drawing again', () => {
    const marked = markDrawingAnchorBars(vline(1), hourly);
    expect(marked.intradayAnchors).toBe(true);
    expect(markDrawingAnchorBars({ ...marked, offLoadedBars: true }, hourly)).toEqual(marked);
    expect(markDrawingAnchorBars(marked, daily)).toEqual(vline(1));
    const plain = vline(1);
    expect(markDrawingAnchorBars(plain, daily)).toBe(plain);
    expect(markDrawingAnchorBars(plain, [])).toBe(plain);
  });

  it('gives the marks for anchors set by hand', () => {
    expect(anchorBarsMark(hourly)).toEqual({ intradayAnchors: true, offLoadedBars: undefined });
    expect(anchorBarsMark(daily)).toEqual({ intradayAnchors: undefined, offLoadedBars: undefined });
  });

  it('marks what Auto Draw draws on intraday bars', () => {
    const analysis = {
      trendlines: [{ side: 'support', startIndex: 0, startPrice: 99, endIndex: 3, endPrice: 100, touches: 3 }],
      channel: null, levels: [], keyLevels: [], zones: [], fib: null, structure: 'range',
    } as unknown as AutoDrawAnalysis;
    const onIntraday = buildAutoDrawItems(analysis, hourly, { idSeed: 's' });
    const onDaily = buildAutoDrawItems(analysis, daily, { idSeed: 's' });
    expect(onIntraday.length).toBeGreaterThan(0);
    expect(onIntraday.every((item) => item.drawing.intradayAnchors === true)).toBe(true);
    expect(onDaily.every((item) => item.drawing.intradayAnchors === undefined)).toBe(true);
  });
});

describe('IEOD-01 I7 the trading day comes from the Intraday settings of the exchange name', () => {
  const NEUTRAL: IntradaySettingsValues = {
    filtering: 'show24Hours', filterWeekends: false,
    daySessionStart: '00:00', daySessionEnd: '00:00', nightSessionStart: '00:00', nightSessionEnd: '00:00',
    dailyBarsUse: 'exchangeTime', firstDayOfWeek: 'monday', marketTimeZone: '+00:00',
    dailyChartsRead: 'dailyFileWhenPresent', barTimeShows: 'start',
  };

  beforeEach(() => resetIntradayViewSettings());

  it('uses the database\'s settings, and an exchange name\'s own copy for that name', async () => {
    const own: Record<string, Partial<IntradaySettingsValues>> = { AHEAD: { marketTimeZone: '+05:30' } };
    await loadIntradayViewSettings({
      getIntradaySettings: async (input: IntradaySettingsInput): Promise<IntradaySettingsResult> => ({
        version: 1,
        exchange: input.exchange ?? null,
        source: input.exchange && own[input.exchange] ? 'exchange' : 'database',
        settings: { ...NEUTRAL, ...(input.exchange ? own[input.exchange] : undefined) },
        exchangesWithOwnSettings: Object.keys(own),
        pcUtcOffsetMinutes: 0,
      }),
    });
    const moment = Date.UTC(2026, 9, 5, 20, 30);
    expect(drawingRemapOptionsForExchange('PLAIN').tradingDayOf?.(moment)).toBe(dayNumber(2026, 10, 5));
    expect(drawingRemapOptionsForExchange('AHEAD').tradingDayOf?.(moment)).toBe(dayNumber(2026, 10, 6));
    expect(drawingRemapOptionsForExchange(null).tradingDayOf?.(moment)).toBe(dayNumber(2026, 10, 5));
  });

  it('answers with no day for a time that is no number, so the anchor falls back to the PC\'s day', () => {
    expect(Number.isNaN(drawingRemapOptionsForExchange('PLAIN').tradingDayOf?.(Number.NaN))).toBe(true);
  });
});

describe('IEOD-01 I7 a drawing on a chart tab, through a change of time frame and back', () => {
  const NEUTRAL: IntradaySettingsValues = {
    filtering: 'show24Hours', filterWeekends: false,
    daySessionStart: '00:00', daySessionEnd: '00:00', nightSessionStart: '00:00', nightSessionEnd: '00:00',
    dailyBarsUse: 'exchangeTime', firstDayOfWeek: 'monday', marketTimeZone: '+05:30',
    dailyChartsRead: 'dailyFileWhenPresent', barTimeShows: 'start',
  };
  const SYMBOL = { symbol: 'ABC', exchange: 'AHEAD' };
  const daily = ['2026-10-05', '2026-10-06'].map(dailyBar);
  const hourly = intradayBars(MARKET_AHEAD, Date.UTC(2026, 9, 4, 18, 30), 48, MS_PER_HOUR);

  beforeEach(async () => {
    resetIntradayViewSettings();
    await loadIntradayViewSettings({
      getIntradaySettings: async (input: IntradaySettingsInput): Promise<IntradaySettingsResult> => ({
        version: 1, exchange: input.exchange ?? null, source: 'database', settings: NEUTRAL,
        exchangesWithOwnSettings: [], pcUtcOffsetMinutes: 0,
      }),
    });
  });

  function dailyTab(drawings: ChartDrawing[]): ChartTabState {
    return {
      ...createBlankChartTab(1), id: 'tab-1', instrument: SYMBOL, timeframe: 'D',
      rawBars: daily, displayBars: daily, drawings,
    };
  }

  function toHourly(tab: ChartTabState): ChartTabState {
    const key = intradayChartKey(SYMBOL, '1h');
    const switched = startIntradayLoadOnTab(applyTimeframeToTab(tab, '1h'), key);
    return applyIntradayPageToTab(switched, key, { bars: hourly, nextBefore: null, finestTimeFrame: '1m' }, 'first');
  }

  it('takes a daily line to the first bar of its trading day and brings it back', () => {
    const onHourly = toHourly(dailyTab([vline(1)]));
    expect(onHourly.displayBars).toHaveLength(48);
    expect(onHourly.drawings[0]).toMatchObject({ barIndex: 24, anchorTimestamp: daily[1].timestamp });
    const back = applyTimeframeToTab(onHourly, 'D');
    expect(back.drawings[0]).toMatchObject({ barIndex: 1 });
    expect(back.drawings[0].intradayAnchors).toBeUndefined();
    expect(back.drawingScopes?.['AHEAD:ABC']).toEqual(back.drawings);
  });

  it('takes a line made on the hourly chart to the daily bars of its trading days and brings it back', () => {
    const onHourly = toHourly(dailyTab([]));
    // 5 October 20:30 UTC and 6 October 02:30 UTC: both in the market's 6 October.
    const made = { ...onHourly, drawings: [line(26, 32)] };
    const onDaily = applyTimeframeToTab(made, 'D');
    expect(onDaily.drawings[0]).toMatchObject({ startIndex: 1, endIndex: 1, intradayAnchors: true });
    const again = toHourly(onDaily);
    expect(again.drawings[0]).toMatchObject({ startIndex: 26, endIndex: 32 });
    expect(again.drawings[0].offLoadedBars).toBeUndefined();
  });

  it('keeps a line made on the hourly chart on its bars on a four-hour chart and back', () => {
    const onHourly = toHourly(dailyTab([]));
    const made = { ...onHourly, drawings: [line(26, 32)] };
    const fourHourly = intradayBars(MARKET_AHEAD, Date.UTC(2026, 9, 4, 18, 30), 12, 4 * MS_PER_HOUR);
    const key = intradayChartKey(SYMBOL, '4h');
    const switched = startIntradayLoadOnTab(applyTimeframeToTab(made, '4h'), key);
    const onFourHourly = applyIntradayPageToTab(switched, key, { bars: fourHourly, nextBefore: null, finestTimeFrame: '1m' }, 'first');
    expect(onFourHourly.drawings[0]).toMatchObject({ startIndex: 6, endIndex: 8 });
    const hourKey = intradayChartKey(SYMBOL, '1h');
    const backSwitch = startIntradayLoadOnTab(applyTimeframeToTab(onFourHourly, '1h'), hourKey);
    const backOnHourly = applyIntradayPageToTab(backSwitch, hourKey, { bars: hourly, nextBefore: null, finestTimeFrame: '1m' }, 'first');
    expect(backOnHourly.drawings[0]).toMatchObject({ startIndex: 26, endIndex: 32 });
  });
});
