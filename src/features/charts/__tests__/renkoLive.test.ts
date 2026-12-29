import { describe, expect, it, vi } from 'vitest';
import { renkoNotes } from '@/components/ChartSettingsDialog';
import { buildChartPriceLegendSnapshot } from '@/components/ChartPriceLegendOverlay';
import { renkoAnchorOfBar } from '@/engine/drawingAnchorBars';
import type { ChartDrawing, OHLCBar, RenkoSettings } from '@/engine/types';
import {
  applyLiveDayToTab,
  createChartIntradayController,
  intradayKeyOfChart,
  needsIntradayLoad,
} from '@/features/charts/chartIntradayBarsService';
import { applyTimeframeToTab, setTabChartType, setTabRenkoSettings } from '@/features/charts/chartTabStateMutationService';
import { createBlankChartTab } from '@/features/charts/chartTabWorkspaceService';
import {
  buildChartDisplayBars,
  DEFAULT_RENKO_SETTINGS,
  normalizeRenkoSettings,
  RENKO_ATR_LIMIT_MESSAGE,
} from '@/features/charts/chartTypeTransformService';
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
        expect(pairs).toEqual(plainBricks(bars, () => boxSize));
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
  const store = { stored: [] as IntradayHistoryBar[], live: [] as IntradayHistoryBar[], isBricks: true };
  const answer = (bars: IntradayHistoryBar[]) => ({
    version: 1, bars: [...bars], finestTimeFrame: '1t', historyPage: { version: 1, nextBefore: null },
    ...(store.isBricks ? { renko: { boxSize: 10 } } : {}),
  }) as unknown as IntradayHistoryResult;
  const getIntradayHistory = vi.fn(async (_input: IntradayHistoryInput) => answer(store.stored));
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
