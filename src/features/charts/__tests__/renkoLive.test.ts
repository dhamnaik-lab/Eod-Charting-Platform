import { describe, expect, it, vi } from 'vitest';
import { renkoNotes } from '@/components/ChartSettingsDialog';
import { buildChartPriceLegendSnapshot } from '@/components/ChartPriceLegendOverlay';
import { renkoAnchorOfBar } from '@/engine/drawingAnchorBars';
import type { ChartDrawing, OHLCBar, RenkoSettings } from '@/engine/types';
import {
  applyLiveDayToTab,
  createChartIntradayController,
  intradayChartNotice,
  intradayKeyOfChart,
  needsIntradayLoad,
  wantsOlderIntradayBars,
} from '@/features/charts/chartIntradayBarsService';
import { applyTimeframeToTab, setTabChartType, setTabRenkoSettings } from '@/features/charts/chartTabStateMutationService';
import { createBlankChartTab } from '@/features/charts/chartTabWorkspaceService';
import {
  buildChartDisplayBars,
  DEFAULT_RENKO_SETTINGS,
  normalizeRenkoSettings,
  RENKO_ATR_LIMIT_MESSAGE,
  renkoNeedsOlderBars,
} from '@/features/charts/chartTypeTransformService';
import { hoveredBarAfterNewBars } from '@/features/charts/hoveredBar';
import type { DesktopApi, IntradayHistoryBar, IntradayHistoryInput, IntradayHistoryResult } from '@/platform';
import type { ChartStoreState, ChartTabState } from '@/store/chartStoreTypes';

const MINUTE = 60_000;
const DAY = 86_400_000;
const FIRST_DAY = Date.UTC(2026, 9, 1);

/** Numbers that look random and are the same in each run. */
function randomNumbers(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
}

/** 1-minute bars of some days, each of which begins away from the close before it. */
function minuteBars(seed: number, days: number, perDay: number): OHLCBar[] {
  const random = randomNumbers(seed);
  const cents = (value: number) => Math.round(value * 100) / 100;
  let price = 24_000;
  const bars: OHLCBar[] = [];
  for (let day = 0; day < days; day += 1) {
    price += (random() - 0.5) * 300;
    for (let index = 0; index < perDay; index += 1) {
      const open = price;
      price += (random() - 0.5) * 24;
      bars.push({
        date: '2026-10-01T09:15:00', timestamp: FIRST_DAY + day * DAY + index * MINUTE, dayKey: 20_000 + day,
        open: cents(open), close: cents(price), volume: 10,
        high: cents(Math.max(open, price) + random() * 6), low: cents(Math.min(open, price) - random() * 6),
      });
    }
  }
  return bars;
}

const settingsOf = (settings: Partial<RenkoSettings>): RenkoSettings => ({ ...DEFAULT_RENKO_SETTINGS, ...settings });
const bricksOf = (bars: OHLCBar[], settings: Partial<RenkoSettings>, timeframe: '1m' | '5s' = '1m') => (
  buildChartDisplayBars(bars, timeframe, 'renko', 10, settingsOf(settings)));
const shape = (brick: OHLCBar) => [brick.timestamp, brick.open, brick.close, brick.renkoBoxSize, brick.renkoComplete];

/** The bricks of closes, made in another way: with the two edges of the last brick, one brick at a time. */
function plainBricks(bars: OHLCBar[], sizeOf: (dayKey: number) => number): Array<[number, number]> {
  let edges: [number, number] | null = null;
  let isUp: boolean | null = null;
  let size = 0;
  const made: Array<[number, number]> = [];
  for (const bar of bars) {
    const daySize = sizeOf(bar.dayKey!);
    if (edges && daySize !== size) {
      const close: number = Math.round((isUp === false ? edges[0] : edges[1]) / daySize) * daySize;
      edges = isUp === null ? [close, close] : isUp ? [close - daySize, close] : [close, close + daySize];
    }
    size = daySize;
    if (!edges) {
      const first = Math.round(bar.close / size) * size;
      edges = [first, first];
    }
    while (bar.close >= edges[1] + size - 1e-6) {
      made.push([edges[1], edges[1] + size]);
      edges = [edges[1], edges[1] + size];
      isUp = true;
    }
    while (bar.close <= edges[0] - size + 1e-6) {
      made.push([edges[0], edges[0] - size]);
      edges = [edges[0] - size, edges[0]];
      isUp = false;
    }
  }
  return made.map(([open, close]) => [Number(open.toFixed(4)), Number(close.toFixed(4))]);
}

describe('Renko from the bars of an intraday chart', () => {
  it('sits at multiples of its size and goes on from day to day', () => {
    for (let seed = 1; seed <= 20; seed += 1) {
      const bars = minuteBars(seed, 4, 375);
      for (const boxSize of [5, 12.35, 25, 0.35]) {
        const bricks = bricksOf(bars, { boxSizeMode: 'traditional', boxSize });
        const pairs = bricks.map((brick) => [Number(brick.open.toFixed(4)), Number(brick.close.toFixed(4))]);
        // Half a million bricks in all: toEqual on the lists took more than half of the time limit.
        const plain = plainBricks(bars, () => boxSize);
        expect(pairs.length).toBe(plain.length);
        expect(pairs.findIndex(([open, close], index) => open !== plain[index]![0] || close !== plain[index]![1])).toBe(-1);
        expect(bricks.every((brick) => brick.renkoComplete === true)).toBe(true);
      }
    }
  });

  it('keeps one size for a whole day, from the whole day before', () => {
    const bars = minuteBars(3, 3, 375);
    const days = [0, 1, 2].map((day) => bars.slice(day * 375, (day + 1) * 375));
    const sizesOf = (bricks: OHLCBar[]) => days.map((day) => [...new Set(
      bricks.filter((brick) => day.some((bar) => bar.timestamp === brick.renkoSourceTimestamp)).map((brick) => brick.renkoBoxSize),
    )]);
    const short = (value: number) => Number(value.toPrecision(4));
    const percent = sizesOf(bricksOf(bars, { boxSizeMode: 'percent', percent: 0.1 }));
    expect(percent).toEqual([days[0][0], days[0][374], days[1][374]].map((bar) => [short(bar.close / 1_000)]));
    const range = (day: OHLCBar[]) => day.reduce((sum, bar, index) => {
      const closes = index > 0 ? [day[index - 1].close] : [];
      return sum + Math.max(bar.high, ...closes) - Math.min(bar.low, ...closes);
    }, 0) / day.length;
    const atr = sizesOf(bricksOf(bars, { boxSizeMode: 'atr', atrPeriod: 14 }));
    expect(atr).toEqual([[short(range(days[0].slice(0, 14)))], [short(range(days[0]))], [short(range(days[1]))]]);
    const plain = plainBricks(bars, (dayKey) => atr[dayKey - 20_000][0]!);
    const bricks = bricksOf(bars, { boxSizeMode: 'atr', atrPeriod: 14 });
    expect(bricks.map((brick) => [Number(brick.open.toFixed(4)), Number(brick.close.toFixed(4))])).toEqual(plain);
    expect(() => bricksOf(bars.slice(0, 10), { boxSizeMode: 'atr', atrPeriod: 14 })).toThrow(RENKO_ATR_LIMIT_MESSAGE);
  });

  it('shows only bricks that do not change when older bars are loaded', () => {
    let shown = 0;
    for (let seed = 1; seed <= 12; seed += 1) {
      const bars = minuteBars(seed, 6, 200);
      for (const settings of [
        { boxSizeMode: 'traditional', boxSize: 8 }, { boxSizeMode: 'traditional', boxSize: 30 },
        { boxSizeMode: 'percent', percent: 0.05 }, { boxSizeMode: 'atr' },
      ] as Partial<RenkoSettings>[]) {
        for (const priceSource of ['bar_close', 'high_low'] as const) {
          const all = bricksOf(bars, { ...settings, priceSource }).map(shape);
          // The first loaded day has only a part of its bars.
          for (const from of [150, 390, 555]) {
            const loaded = bars.slice(from);
            loaded[0] = { ...loaded[0], olderBarsNotLoaded: true };
            const some = bricksOf(loaded, { ...settings, priceSource }).map(shape);
            expect(some).toEqual(all.slice(all.length - some.length));
            shown += some.length;
          }
        }
      }
    }
    expect(shown).toBeGreaterThan(20_000);
  });

  it('has a size on charts with few bars in a day, and after a day without a move', () => {
    // 7 bars an hour on NSE, and an ATR of 14.
    const hours = minuteBars(5, 60, 7);
    const bricks = bricksOf(hours, { boxSizeMode: 'atr' });
    expect(bricks.length).toBeGreaterThan(100);
    expect(bricks[0].timestamp).toBeLessThan(FIRST_DAY + 2 * DAY);
    const bars = minuteBars(5, 5, 100);
    const quiet = bars.map((bar, index) => {
      if (Math.floor(index / 100) !== 2) return bar;
      return { ...bar, open: 24_000, high: 24_000, low: 24_000, close: 24_000 };
    });
    const sizeOn = (all: OHLCBar[], day: number) => bricksOf(all, { boxSizeMode: 'atr' })
      .find((brick) => brick.timestamp >= FIRST_DAY + day * DAY)?.renkoBoxSize;
    expect(sizeOn(quiet, 3)).toBe(sizeOn(quiet, 2));
    expect(sizeOn(quiet, 3)).toBe(sizeOn(bars, 2));
    expect(sizeOn(quiet, 4)).not.toBe(sizeOn(quiet, 3));
  });

  it('changes no finished brick when bars arrive, and draws those of an open bar as unfinished', () => {
    const bars = minuteBars(7, 2, 200);
    const settings: Partial<RenkoSettings> = { boxSizeMode: 'traditional', boxSize: 5 };
    let before: OHLCBar[] = [];
    let vanished = 0;
    for (let count = 190; count <= 400; count += 1) {
      const last = bars[count - 1];
      // The price of the open bar goes far away and comes back before the bar is over.
      const away = { ...last, close: last.close + 17, high: last.high + 17, unfinished: true };
      const open = bricksOf([...bars.slice(0, count - 1), away], settings);
      const finished = bricksOf(bars.slice(0, count), settings);
      const stay = open.filter((brick) => brick.renkoComplete);
      expect(stay).toEqual(before.length > 0 ? before : stay);
      expect(open.every((brick, index) => brick.renkoComplete === (index < stay.length))).toBe(true);
      expect(finished.slice(0, stay.length)).toEqual(stay);
      if (finished.length < open.length) vanished += 1;
      before = finished;
    }
    expect(vanished).toBeGreaterThan(100);
  });

  it('gives the open bar of a daily chart unfinished bricks too', () => {
    const day = (index: number, close: number): OHLCBar => (
      { date: `2026-10-${10 + index}`, timestamp: FIRST_DAY + index * DAY, open: close, high: close + 1, low: close - 1, close, volume: 1 }
    );
    const bars = [day(0, 100), day(1, 125), { ...day(2, 150), unfinished: true }];
    const settings = settingsOf({ boxSizeMode: 'traditional', boxSize: 10 });
    const bricks = buildChartDisplayBars(bars, 'D', 'renko', 10, settings);
    expect(bricks.map((brick) => brick.renkoComplete)).toEqual([true, true, false, false, false]);
    // The size does not follow the day that still changes.
    const atr = settingsOf({ atrPeriod: 2 });
    const [size] = buildChartDisplayBars(bars.slice(0, 2), 'D', 'renko', 10, atr).map((brick) => brick.renkoBoxSize);
    expect(buildChartDisplayBars(bars, 'D', 'renko', 10, atr).at(-1)?.renkoBoxSize).toBe(size);
    const week = buildChartDisplayBars(bars, 'W', 'renko', 10, settings);
    expect(week.every((brick) => brick.renkoComplete === false)).toBe(true);
  });
});

const BANK = { symbol: 'BANK', exchange: 'IDX' };
const EVERY_PRICE: Partial<ChartTabState> = {
  instrument: BANK, timeframe: '5s', chartType: 'renko',
  renkoSettings: settingsOf({ boxSizeMode: 'traditional', boxSize: 10, includeIncompleteBrick: true, showWicks: true }),
};

/** A brick of the backend: its day, its number in it, the seconds it begins and ends, and its open and close. */
function brick(day: number, number: number, [start, end]: [number, number], [open, close]: [number, number], unfinished = false): IntradayHistoryBar {
  const of = (second: number) => (FIRST_DAY + day * DAY + second * 1_000) * 1_000;
  return {
    startUs: of(start), endUs: of(end), open, close, high: Math.max(open, close), low: Math.min(open, close),
    volume: 3, openInterest: number, tradeCount: 2, flags: unfinished ? 1 + 65_536 : 1,
  };
}

function chartOf(tab: Partial<ChartTabState>) {
  const store = {
    stored: [] as IntradayHistoryBar[], live: [] as IntradayHistoryBar[], isBricks: true,
    nextBefore: null as string | null, older: async (): Promise<IntradayHistoryBar[]> => [],
  };
  const answer = (bars: IntradayHistoryBar[], nextBefore: string | null = null) => ({
    version: 1, bars: [...bars], finestTimeFrame: '1t', historyPage: { version: 1, nextBefore },
    ...(store.isBricks ? { renko: { boxSize: 10 } } : {}),
  }) as unknown as IntradayHistoryResult;
  const getIntradayHistory = vi.fn(async (input: IntradayHistoryInput) => (
    input.before === undefined ? answer(store.stored, store.nextBefore) : answer(await store.older())));
  const getLiveChartBars = vi.fn(async (_input: Parameters<DesktopApi['getLiveChartBars']>[0]) => answer(store.live));
  let state = {
    chartTabs: [{ ...createBlankChartTab(1), id: 'tab-1', ...tab }],
    snapshot: { activeDatabasePath: 'E:\\Live' },
  } as unknown as ChartStoreState;
  const controller = createChartIntradayController({
    getApi: () => ({ getIntradayHistory, getLiveChartBars }),
    getState: () => state,
    setState: (updater) => { state = { ...state, ...updater(state) }; },
  });
  const settle = async () => { for (let turn = 0; turn < 80; turn += 1) await Promise.resolve(); };
  return {
    store, controller, getIntradayHistory, getLiveChartBars, settle,
    tab: () => state.chartTabs[0]!,
    set: (next: ChartTabState) => { state = { ...state, chartTabs: [next] }; },
    load: async (stored: IntradayHistoryBar[]) => { store.stored = stored; await controller.ensureIntradayBars('tab-1'); },
    price: async (live: IntradayHistoryBar[], isReplay = false) => {
      store.live = live;
      controller.followLiveCharts(isReplay);
      await settle();
    },
    bricks: () => state.chartTabs[0]!.displayBars.map((one) => [one.open, one.close, one.renkoComplete]),
  };
}

describe('Renko from every price', () => {
  it('asks the backend for bricks in ticks, seconds and ranges, and builds them from bars elsewhere', async () => {
    const chart = chartOf(EVERY_PRICE);
    await chart.load([brick(0, 0, [0, 4], [100, 110]), brick(0, 1, [4, 9], [110, 113], true)]);
    expect(chart.getIntradayHistory.mock.calls[0]![0].renko).toEqual({ size: 'points', value: '10' });
    expect(chart.bricks()).toEqual([[100, 110, true], [110, 113, false]]);
    expect(chart.tab().displayBars[0]).toMatchObject({
      timestamp: FIRST_DAY, renkoSourceTimestamp: FIRST_DAY, renkoBrickOrdinal: 1, renkoBoxSize: 10, renkoDirection: 'up',
    });
    const keys = (['5s', '100t', '10r', '1m', 'D'] as const).map((timeframe) => intradayKeyOfChart({ ...chart.tab(), timeframe }));
    expect(keys).toEqual([
      'IDX|BANK|5s|renko points 10', 'IDX|BANK|100t|renko points 10', 'IDX|BANK|10r|renko points 10', 'IDX|BANK|1m', 'IDX|BANK|D',
    ]);
    const asks = (settings: Partial<RenkoSettings>) => intradayKeyOfChart({ ...chart.tab(), renkoSettings: settingsOf(settings) });
    expect(asks({ boxSizeMode: 'percent', percent: 0.0001 })).toBe('IDX|BANK|5s|renko percent 0.0001');
    expect(asks({ boxSizeMode: 'atr', atrPeriod: 9 })).toBe('IDX|BANK|5s|renko atr ');
    expect(asks({ priceSource: 'bar_close' })).toBe('IDX|BANK|5s');
  });

  it('puts live bricks over the last ones, and a brick that is there stays', async () => {
    const chart = chartOf(EVERY_PRICE);
    await chart.load([brick(0, 0, [0, 4], [100, 110]), brick(0, 1, [4, 9], [110, 113], true)]);
    const first = chart.tab().displayBars[0];
    await chart.price([brick(0, 1, [4, 10], [110, 118], true)]);
    expect(chart.bricks()).toEqual([[100, 110, true], [110, 118, false]]);
    // A turn begins beside the brick that was not finished.
    await chart.price([brick(0, 1, [4, 12], [100, 90]), brick(0, 2, [12, 12], [90, 90], true)]);
    expect(chart.bricks()).toEqual([[100, 110, true], [100, 90, true]]);
    expect(chart.tab().displayBars[0]).toBe(first);
    expect(chart.getLiveChartBars.mock.calls[0]![0].renko).toEqual({ size: 'points', value: '10' });
    const before = chart.tab();
    await chart.price([brick(0, 1, [4, 12], [100, 90]), brick(0, 2, [12, 12], [90, 90], true)]);
    expect(chart.tab()).toBe(before);
  });

  it('keeps the brick under the pointer in the title line while prices come in', async () => {
    const chart = chartOf(EVERY_PRICE);
    const up = (number: number, end = number + 1, close = 110 + number * 10, unfinished = false) => (
      brick(0, number, [number, end], [100 + number * 10, close], unfinished));
    await chart.load([...Array.from({ length: 19 }, (_, number) => up(number)), up(19, 20, 293, true)]);
    chart.set({ ...chart.tab(), viewport: { startIndex: 10, endIndex: 21 } });
    let pointed: number | null = 14;
    const price = async (live: IntradayHistoryBar[]) => {
      const shown = () => ({ key: 'BANK 5s renko', bars: chart.tab().displayBars, startIndex: chart.tab().viewport.startIndex });
      const before = shown();
      await chart.price(live);
      expect(chart.tab().displayBars).not.toBe(before.bars);
      pointed = hoveredBarAfterNewBars(pointed, before, shown());
      return pointed === null ? null : [chart.tab().displayBars[pointed]!.open, chart.tab().displayBars[pointed]!.close];
    };
    // Prices that only move the last brick: the title stays with the brick, not with the newest one.
    expect(await price([up(19, 21, 296, true)])).toEqual([240, 250]);
    expect(await price([up(19, 22, 294, true)])).toEqual([240, 250]);
    // A new brick moves the view by one, and so the next brick comes under the pointer.
    const next = await price([up(19, 23), up(20, 24, 301, true)]);
    expect(chart.tab().viewport.startIndex).toBe(11);
    expect(next).toEqual([250, 260]);
  });

  it('takes in several bricks of one price, a new day, and no bricks with a hole before them', async () => {
    const chart = chartOf(EVERY_PRICE);
    await chart.load([brick(0, 0, [0, 4], [100, 110]), brick(0, 1, [4, 9], [110, 113], true)]);
    const jump = [
      brick(0, 1, [4, 10], [110, 120]), brick(0, 2, [10, 10], [120, 130]), brick(0, 3, [10, 10], [130, 140]),
      brick(0, 4, [10, 11], [140, 141], true),
    ];
    await chart.price(jump);
    expect(chart.bricks().map(([, close]) => close)).toEqual([110, 120, 130, 140, 141]);
    await chart.price([brick(0, 9, [30, 31], [190, 200])]);
    expect(chart.bricks()).toHaveLength(5);
    // The brick that the first day did not finish goes away.
    await chart.price([brick(1, 0, [0, 0], [140, 150]), brick(1, 1, [0, 3], [150, 152], true)]);
    expect(chart.bricks().map(([, close]) => close)).toEqual([110, 120, 130, 140, 150, 152]);
    // A finished brick that is another one now is read again with the next save.
    const anew = [brick(1, 0, [0, 1], [140, 130]), brick(1, 1, [1, 3], [130, 129], true)];
    await chart.price(anew);
    expect(chart.bricks().map(([, close]) => close)).toEqual([110, 120, 130, 140, 150, 152]);
    chart.store.stored = [...jump.slice(0, 3), ...anew];
    chart.controller.refreshIntradayCharts();
    await chart.settle();
    expect(chart.bricks().map(([, close]) => close)).toEqual([110, 120, 130, 140, 130, 129]);
  });

  it('puts no live brick of before on bricks that past prices gave other numbers', async () => {
    const chart = chartOf(EVERY_PRICE);
    const [first, last] = [brick(0, 0, [60, 64], [100, 110]), brick(0, 1, [64, 69], [110, 113], true)];
    await chart.load([first, last]);
    await chart.price([last]);
    // An answer with the old numbers is still under way when the chart reads its bars again.
    let answer = () => {};
    const usual = chart.getLiveChartBars.getMockImplementation()!;
    chart.getLiveChartBars.mockImplementationOnce(async (input) => {
      const old = await usual(input);
      await new Promise<void>((resolve) => { answer = resolve; });
      return old;
    });
    chart.controller.followLiveCharts();
    await chart.settle();
    // The broker's prices of the minute before make two bricks in front of these.
    const anew = [
      brick(0, 0, [0, 9], [80, 90]), brick(0, 1, [9, 20], [90, 100]), brick(0, 2, [60, 64], [100, 110]), brick(0, 3, [64, 70], [110, 114], true),
    ];
    chart.controller.reloadIntradayCharts(new Set(['IDX:BANK']));
    await chart.load(anew);
    const closes = () => chart.bricks().map(([, close]) => close);
    expect(closes()).toEqual([90, 100, 110, 114]);
    answer();
    await chart.settle();
    expect(closes()).toEqual([90, 100, 110, 114]);
    await chart.price([brick(0, 3, [64, 71], [110, 117], true)]);
    expect(closes()).toEqual([90, 100, 110, 117]);
  });

  it('keeps a drawing on its brick when the brick is finished and when bricks are read anew', async () => {
    const chart = chartOf(EVERY_PRICE);
    await chart.load([brick(0, 0, [0, 4], [100, 110]), brick(0, 1, [4, 9], [110, 113], true)]);
    const onLast = chart.tab().displayBars[1]!;
    const drawing = {
      id: 'line', kind: 'trendline', startIndex: 0, endIndex: 1, startPrice: 100, endPrice: 113,
      startTimestamp: FIRST_DAY, endTimestamp: onLast.timestamp, intradayAnchors: true,
      startRenkoAnchor: renkoAnchorOfBar(chart.tab().displayBars[0]!), endRenkoAnchor: renkoAnchorOfBar(onLast),
    } as unknown as ChartDrawing;
    chart.set({ ...chart.tab(), drawings: [drawing] });
    const place = () => {
      const [line] = chart.tab().drawings as unknown as Array<{ startIndex: number; endIndex: number }>;
      return [line!.startIndex, line!.endIndex];
    };
    await chart.price([
      brick(0, 1, [4, 10], [110, 120]), brick(0, 2, [10, 10], [120, 130]), brick(0, 3, [10, 11], [130, 131], true),
    ]);
    expect(place()).toEqual([0, 1]);
    // Another size and back: the bricks are read again.
    const other = setTabRenkoSettings(chart.tab(), { boxSize: 25 });
    expect(other.displayBars).toEqual([]);
    expect(needsIntradayLoad(other)).toBe(true);
    chart.set(setTabRenkoSettings(other, { boxSize: 10 }));
    chart.set({ ...chart.tab(), intraday: null });
    await chart.load([brick(0, 0, [0, 4], [100, 110]), brick(0, 1, [4, 10], [110, 120]), brick(0, 2, [10, 10], [120, 130])]);
    expect(place()).toEqual([0, 1]);
  });

  it('reads other bars when the chart type or the source changes', async () => {
    const chart = chartOf({ ...EVERY_PRICE, chartType: 'candles' });
    chart.store.isBricks = false;
    await chart.load([brick(0, 0, [0, 5], [100, 110])]);
    expect(chart.getIntradayHistory.mock.calls[0]![0].renko).toBeUndefined();
    const renko = setTabChartType(chart.tab(), 'renko');
    expect([renko.displayBars, needsIntradayLoad(renko)]).toEqual([[], true]);
    // From closes, the bars of the chart will do.
    const closes = setTabChartType(setTabRenkoSettings(chart.tab(), { priceSource: 'bar_close' }), 'renko');
    expect(needsIntradayLoad(closes)).toBe(false);
    expect(needsIntradayLoad(setTabRenkoSettings(closes, { priceSource: 'every_price' }))).toBe(true);
    // On minutes every price means every finished close.
    expect(needsIntradayLoad(applyTimeframeToTab(renko, '1m'))).toBe(true);
    expect(intradayKeyOfChart(applyTimeframeToTab(renko, '1m'))).toBe('IDX|BANK|1m');
  });

  it('keeps the end of a drawing ahead of the last bar, there and back', async () => {
    const chart = chartOf({ ...EVERY_PRICE, chartType: 'candles' });
    chart.store.isBricks = false;
    const candles = [0, 5, 10].map((second, index) => brick(0, 0, [second, second + 5], [100 + index, 101 + index]));
    await chart.load(candles);
    const drawing = {
      id: 'line', kind: 'trendline', startIndex: 0, endIndex: 12, startPrice: 100, endPrice: 113,
      startTimestamp: FIRST_DAY, endTimestamp: FIRST_DAY + 10_000, intradayAnchors: true,
    } as unknown as ChartDrawing;
    chart.set({ ...chart.tab(), drawings: [drawing] });
    const end = () => (chart.tab().drawings[0] as unknown as { endIndex: number }).endIndex;
    chart.set(setTabChartType(chart.tab(), 'renko'));
    // The type of the chart can change again before its bars are there.
    chart.set(setTabRenkoSettings(chart.tab(), { boxSize: 20 }));
    chart.store.isBricks = true;
    await chart.load([brick(0, 0, [0, 4], [100, 120]), brick(0, 1, [4, 9], [120, 140])]);
    expect([chart.tab().displayBars.length, end()]).toEqual([2, 11]);
    chart.set(setTabChartType(chart.tab(), 'candles'));
    chart.store.isBricks = false;
    await chart.load(candles);
    expect([chart.tab().displayBars.length, end()]).toEqual([3, 12]);
    expect(chart.tab().drawingsFrom ?? null).toBeNull();
  });

  it('does not ask again and again for an older page that cannot be read', async () => {
    const chart = chartOf(EVERY_PRICE);
    chart.store.nextBefore = 'older';
    chart.store.older = async () => { throw new Error('too many trades'); };
    await chart.load([brick(1, 0, [0, 4], [100, 110])]);
    expect(wantsOlderIntradayBars(chart.tab())).toBe(true);
    await chart.controller.loadOlderIntradayBars('tab-1');
    expect(chart.bricks()).toEqual([[100, 110, true]]);
    expect(wantsOlderIntradayBars(chart.tab())).toBe(false);
    const { viewport } = chart.tab();
    chart.set({ ...chart.tab(), viewport: { startIndex: viewport.startIndex - 1, endIndex: viewport.endIndex - 1 } });
    expect(wantsOlderIntradayBars(chart.tab())).toBe(true);
    chart.store.older = async () => [brick(0, 0, [0, 4], [90, 100])];
    await chart.controller.loadOlderIntradayBars('tab-1');
    expect(chart.bricks()).toEqual([[90, 100, true], [100, 110, true]]);
  });

  it('says so when no brick is finished yet', async () => {
    const chart = chartOf({ ...EVERY_PRICE, renkoSettings: settingsOf({}) });
    await chart.load([brick(0, 0, [0, 4], [100, 103], true)]);
    expect(chart.bricks()).toEqual([]);
    expect(intradayChartNotice(chart.tab())).toContain('has not finished a Renko brick');
    await chart.price([brick(0, 0, [0, 5], [100, 110])]);
    expect(chart.bricks()).toEqual([[100, 110, true]]);
    expect(intradayChartNotice(chart.tab())).toBeNull();
  });

  it('shows wicks and the unfinished brick as the chart is set', async () => {
    const chart = chartOf(EVERY_PRICE);
    const deep = { ...brick(0, 1, [4, 9], [110, 120]), low: 99, high: 120 };
    const small = { ...brick(0, 2, [9, 12], [120, 130]), low: 115 };
    await chart.load([brick(0, 0, [0, 4], [100, 110]), deep, small, brick(0, 3, [12, 13], [130, 126], true)]);
    const lows = () => chart.tab().displayBars.map((one) => one.low);
    // Only the first one went a whole brick back.
    expect(lows()).toEqual([100, 99, 120, 126]);
    chart.set(setTabRenkoSettings(chart.tab(), { wickMode: 'source_range' }));
    expect(lows()).toEqual([100, 99, 115, 126]);
    chart.set(setTabRenkoSettings(chart.tab(), { showWicks: false, includeIncompleteBrick: false }));
    expect(lows()).toEqual([100, 110, 120]);
    // Nothing was read for it.
    expect(chart.getIntradayHistory).toHaveBeenCalledTimes(1);
  });
});

describe('Renko from closes while a feed runs', () => {
  const minute = (index: number, close: number): IntradayHistoryBar => {
    const startUs = (Math.floor(Date.now() / MINUTE) * MINUTE + index * MINUTE) * 1_000;
    return { startUs, endUs: startUs + MINUTE * 1_000, open: close, high: close, low: close, close, volume: 1, openInterest: 0, tradeCount: 1, flags: 1 };
  };
  const tab: Partial<ChartTabState> = { ...EVERY_PRICE, timeframe: '1m', renkoSettings: settingsOf({ boxSizeMode: 'traditional', boxSize: 10 }) };

  it('draws the bricks of the minute that runs as unfinished until it is over', async () => {
    const chart = chartOf(tab);
    chart.store.isBricks = false;
    await chart.load([minute(-3, 100), minute(-2, 110)]);
    expect(chart.bricks()).toEqual([[100, 110, true]]);
    await chart.price([minute(-2, 110), minute(-1, 120), minute(0, 141)]);
    expect(chart.bricks()).toEqual([[100, 110, true], [110, 120, true], [120, 130, false], [130, 140, false]]);
    await chart.price([minute(-2, 110), minute(-1, 120), minute(0, 131)]);
    expect(chart.bricks()).toEqual([[100, 110, true], [110, 120, true], [120, 130, false]]);
    chart.controller.endLiveCharts();
    expect(chart.bricks().at(-1)).toEqual([120, 130, true]);
    expect(chart.tab().intraday?.bars.some((bar) => bar.unfinished)).toBe(false);
  });

  it('keeps the bars when no bricks can be made of them, and says why', async () => {
    const chart = chartOf({ ...tab, renkoSettings: settingsOf({ boxSizeMode: 'atr' }) });
    chart.store.isBricks = false;
    await chart.load([minute(-3, 100), minute(-2, 110)]);
    expect(chart.bricks()).toEqual([]);
    expect(intradayChartNotice(chart.tab())).toBe(RENKO_ATR_LIMIT_MESSAGE);
    expect(wantsOlderIntradayBars(chart.tab())).toBe(false);
    // Another chart type or size draws them, without another read.
    const candles = setTabChartType(chart.tab(), 'candles');
    expect(candles.displayBars).toHaveLength(2);
    expect(intradayChartNotice(candles)).toBeNull();
    const points = setTabRenkoSettings(chart.tab(), { boxSizeMode: 'traditional', boxSize: 5 });
    expect(points.displayBars).toHaveLength(2);
    // Another time frame and back: they are read again.
    expect(needsIntradayLoad(applyTimeframeToTab(applyTimeframeToTab(chart.tab(), 'D'), '1m'))).toBe(true);
    // The bricks come with the bars that were missing.
    const more = Array.from({ length: 16 }, (_, index) => minute(index - 18, 100 + index * 3));
    chart.store.stored = more;
    await chart.price([minute(-2, 110)]);
    chart.controller.refreshIntradayCharts();
    await chart.settle();
    expect(chart.bricks().length).toBeGreaterThan(3);
    expect(intradayChartNotice(chart.tab())).toBeNull();
  });

  it('reads older days until the size of the bricks is certain', () => {
    const bars = minuteBars(4, 3, 200);
    const wants = (from: number, settings: Partial<RenkoSettings>, hasOlder = true) => {
      const loaded = bars.slice(from);
      if (hasOlder) loaded[0] = { ...loaded[0], olderBarsNotLoaded: true };
      return renkoNeedsOlderBars(loaded, settingsOf(settings));
    };
    const [points, percent, atr] = (['traditional', 'percent', 'atr'] as const).map((boxSizeMode) => ({ boxSizeMode }));
    expect([wants(450, points!), wants(450, percent!), wants(450, atr!)]).toEqual([false, true, true]);
    expect([wants(350, percent!), wants(350, atr!), wants(150, atr!)]).toEqual([false, true, false]);
    expect(wants(450, atr!, false)).toBe(false);
  });

  it('finishes the last minute with the save that comes after the feed', async () => {
    const chart = chartOf(tab);
    chart.store.isBricks = false;
    await chart.load([minute(-3, 100), minute(-2, 110)]);
    await chart.price([minute(-2, 110), minute(0, 120)]);
    expect(chart.bricks().at(-1)).toEqual([110, 120, false]);
    // While the feed runs, stored bars are no more finished than live ones.
    chart.store.stored = [minute(-3, 100), minute(-2, 110), minute(0, 121)];
    chart.controller.refreshIntradayCharts();
    await chart.settle();
    expect(chart.bricks().at(-1)).toEqual([110, 120, false]);
    chart.controller.endLiveCharts();
    chart.controller.refreshIntradayCharts();
    await chart.settle();
    expect(chart.bricks().at(-1)).toEqual([110, 120, true]);
  });

  it('takes the last bar of a replay for unfinished, whatever the clock says', async () => {
    const chart = chartOf(tab);
    chart.store.isBricks = false;
    await chart.load([minute(-9, 100), minute(-8, 110)]);
    await chart.price([minute(-8, 110), minute(-7, 120)], true);
    expect(chart.bricks()).toEqual([[100, 110, true], [110, 120, false]]);
    await chart.price([minute(-7, 120), minute(-6, 121)], true);
    expect(chart.bricks()).toEqual([[100, 110, true], [110, 120, true]]);
  });

  it('finishes the day of a daily chart with the end of the feed', () => {
    const day = (date: string, close: number): OHLCBar => (
      { date, timestamp: Date.parse(`${date}T00:00:00Z`), open: close, high: close, low: close, close, volume: 1 }
    );
    const daily = applyTimeframeToTab({
      ...createBlankChartTab(1), id: 'tab-1', instrument: BANK, chartType: 'renko', renkoSettings: tab.renkoSettings!,
      rawBars: [day('2026-12-24', 100), day('2026-12-28', 110)],
    } as ChartTabState, 'D');
    const chart = chartOf({});
    chart.set(applyLiveDayToTab(daily, 'IDX:BANK', { date: '2026-12-29', open: 111, high: 131, low: 111, close: 130, volume: 5, hasDailyFile: true }));
    expect(chart.bricks()).toEqual([[100, 110, true], [110, 120, false], [120, 130, false]]);
    chart.controller.endLiveCharts();
    expect(chart.bricks()).toEqual([[100, 110, true], [110, 120, true], [120, 130, true]]);
  });
});

describe('Renko settings', () => {
  it('takes the source that was saved as the default before for the new default', () => {
    const sourceOf = (priceSource: unknown) => normalizeRenkoSettings({ priceSource }).priceSource;
    expect([undefined, 'close', 'every_price', 'bar_close', 'high_low'].map(sourceOf))
      .toEqual(['every_price', 'every_price', 'every_price', 'bar_close', 'high_low']);
  });

  it('says what they mean on the chart', () => {
    const notes = (priceSource: RenkoSettings['priceSource'], timeframe: '5s' | '1m' | 'D') => renkoNotes({ priceSource, boxSizeMode: 'atr' }, timeframe);
    expect(notes('every_price', '5s').source).toContain('it stays');
    expect(notes('every_price', '1m').source).toContain('when its bar is finished');
    expect(notes('bar_close', '5s').source).toContain('when its bar is finished');
    expect(notes('every_price', '5s').size).toContain('1-minute bars of the whole day before');
    expect(notes('every_price', 'D').size).toBeNull();
    const title = (timeframe: '5s' | 'D') => buildChartPriceLegendSnapshot({
      instrument: BANK, instrumentName: null, timeframe, chartType: 'renko', renkoSettings: DEFAULT_RENKO_SETTINGS,
      bars: [], viewport: { startIndex: 0, endIndex: 1 }, compareOverlays: [], overlays: [], hoverBarIndex: null,
    }).title;
    expect(title('5s')).toContain('Renko [ATR, ');
    expect(title('D')).toContain('Renko [ATR(14), ');
  });
});
