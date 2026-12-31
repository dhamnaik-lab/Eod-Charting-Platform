import { describe, expect, it, vi } from 'vitest';
import type { OHLCBar } from '@/engine/types';
import { createChartIntradayController } from '@/features/charts/chartIntradayBarsService';
import { createBlankChartTab } from '@/features/charts/chartTabWorkspaceService';
import { buildChartDisplayBars } from '@/features/charts/chartTypeTransformService';
import { formatCrosshairReadout } from '@/features/charts/crosshairDataPanel';
import {
  asFutureOf,
  canTakeFuturesVolume,
  createIndexFuturesList,
  nearestFuture,
  shortFutureName,
} from '@/features/charts/indexFuturesVolume';
import type {
  InstrumentKey, IntradayHistoryBar, IntradayHistoryInput, IntradayHistoryResult, SymbolManagerOverview,
} from '@/platform';
import { pluginHost } from '@/plugins/hostRuntime';
import type { ExchangeProfileContribution } from '@/plugins/types';
import type { ChartStoreState, ChartTabState } from '@/store/chartStoreTypes';

const NIFTY = { symbol: 'NIFTY', exchange: 'NSE_INDEX' };
const DEC = 'NIFTY-29DEC2026-FUT';
const JAN = 'NIFTY-25JAN2027-FUT';
const FEB = 'NIFTY-23FEB2027-FUT';
const MINUTE = 60_000;
/** 09:15 in India on these days of December 2026: the last day of the December contract, and the day after it. */
const TUESDAY = Date.UTC(2026, 11, 29, 3, 45);
const WEDNESDAY = Date.UTC(2026, 11, 30, 3, 45);
const dayOf = (timeMs: number) => Math.floor(timeMs / 86_400_000);

function bar(startMs: number, volume: number, close = 26_000, lengthMs = MINUTE): IntradayHistoryBar {
  return {
    startUs: startMs * 1_000, endUs: (startMs + lengthMs) * 1_000, open: 26_000, high: close + 5, low: 25_990, close,
    volume, openInterest: 0, tradeCount: 1, flags: 0,
  };
}
const minutes = (startMs: number, volumes: number[]) => volumes.map((volume, index) => bar(startMs + index * MINUTE, volume));
const answer = (bars: IntradayHistoryBar[], nextBefore: string | null = null) => ({
  version: 1, bars, finestTimeFrame: '1t', historyPage: { version: 1, nextBefore },
}) as unknown as IntradayHistoryResult;

/** A chart of one symbol over a store that cuts its answers by time and by page, as the backend does. */
function setup(
  stored: Record<string, IntradayHistoryBar[]>,
  { tab = {}, instrument = NIFTY, on = true, contracts = [DEC, JAN, FEB], exchange = 'NFO', pageBars = 4_096 }: {
    tab?: Partial<ChartTabState>; instrument?: InstrumentKey; on?: boolean; contracts?: string[]; exchange?: string; pageBars?: number;
  } = {},
) {
  const store = { stored, live: {} as Record<string, IntradayHistoryBar[] | null>, contracts, broken: new Set<string>(), on };
  const getIntradayHistory = vi.fn(async (input: IntradayHistoryInput) => {
    if (store.broken.has(input.symbol)) throw new Error('The store is busy.');
    const all = (store.stored[input.symbol] ?? []).filter((one) => one.startUs >= input.fromUs && one.startUs < input.toUs);
    const end = input.before === undefined ? all.length : Number(input.before);
    const start = Math.max(0, end - pageBars);
    return answer(all.slice(start, end), start === 0 ? null : String(start));
  });
  const getLiveChartBars = vi.fn(async ({ symbol }: InstrumentKey) => {
    if (store.broken.has(symbol)) throw new Error('The feed is busy.');
    const live = store.live[symbol];
    return live ? answer(live) : null;
  });
  const getSymbolManager = vi.fn(async () => ({
    symbols: [NIFTY, ...store.contracts.map((symbol) => ({ exchange, symbol }))],
  }) as unknown as SymbolManagerOverview);
  let state = {
    chartTabs: [{ ...createBlankChartTab(1), id: 'tab-1', instrument, timeframe: '1m', ...tab }],
    snapshot: { activeDatabasePath: 'E:\\Live' },
  } as unknown as ChartStoreState;
  const controller = createChartIntradayController({
    getApi: () => ({ getIntradayHistory, getLiveChartBars, getSymbolManager }),
    getState: () => state,
    setState: (updater) => { state = { ...state, ...updater(state) }; },
    usesFuturesVolume: () => store.on,
  });
  const settle = async () => { for (let turn = 0; turn < 120; turn += 1) await Promise.resolve(); };
  return {
    store, controller, getIntradayHistory, getLiveChartBars, getSymbolManager, settle,
    tab: () => state.chartTabs[0]!,
    setTab: (change: Partial<ChartTabState>) => { state = { ...state, chartTabs: [{ ...state.chartTabs[0]!, ...change }] }; },
    load: async () => { await controller.ensureIntradayBars('tab-1'); await settle(); },
    save: async () => { controller.refreshIntradayCharts(); await settle(); },
    price: async (live: Record<string, IntradayHistoryBar[] | null>) => {
      store.live = live;
      controller.followLiveCharts();
      await settle();
    },
    volumes: () => state.chartTabs[0]!.displayBars.map((one) => one.volume),
    from: () => state.chartTabs[0]!.displayBars.map((one) => one.volumeFrom),
  };
}

describe('which future is that of an index', () => {
  it('takes only the exact name on the exchange of its futures', () => {
    expect(asFutureOf(NIFTY, { exchange: 'NFO', symbol: JAN })).toEqual({
      exchange: 'NFO', symbol: JAN, lastDay: Date.UTC(2027, 0, 25) / 86_400_000, firstDay: Date.UTC(2026, 11, 21) / 86_400_000,
    });
    for (const other of [
      { exchange: 'NFO', symbol: 'BANKNIFTY-25JAN2027-FUT' },
      { exchange: 'NFO', symbol: 'NIFTYNXT50-25JAN2027-FUT' },
      { exchange: 'NFO', symbol: 'NIFTY-25JAN2027-26000-CE' },
      { exchange: 'BFO', symbol: JAN },
      { exchange: 'NFO', symbol: 'NIFTY-25XXX2027-FUT' },
      NIFTY,
    ]) expect(asFutureOf(NIFTY, other), other.symbol).toBeNull();
    const sensex = { exchange: 'BSE_INDEX', symbol: 'SENSEX' };
    expect(asFutureOf(sensex, { exchange: 'BFO', symbol: 'SENSEX-28JAN2027-FUT' })).not.toBeNull();
  });

  it('knows the indices that an import put under NSE, and no share', () => {
    expect(canTakeFuturesVolume({ exchange: 'NSE', symbol: 'NIFTY' }, '5m')).toBe(true);
    // RELIANCE has futures too, and a volume of its own.
    expect(canTakeFuturesVolume({ exchange: 'NSE', symbol: 'RELIANCE' }, '5m')).toBe(false);
    expect(canTakeFuturesVolume({ exchange: 'MCX', symbol: 'GOLD' }, '5m')).toBe(false);
    expect(canTakeFuturesVolume(null, '5m')).toBe(false);
  });

  it('works on bars of the clock only', () => {
    expect(['1s', '30s', '1m', '5m', '1h'].every((one) => canTakeFuturesVolume(NIFTY, one))).toBe(true);
    expect(['1t', '100t', '10r', 'D', 'W'].some((one) => canTakeFuturesVolume(NIFTY, one))).toBe(false);
  });

  it('goes to the next contract on the day after the last day', () => {
    const futures = [FEB, JAN, DEC].map((symbol) => asFutureOf(NIFTY, { exchange: 'NFO', symbol })!);
    expect(nearestFuture(futures, dayOf(TUESDAY))?.symbol).toBe(DEC);
    expect(nearestFuture(futures, dayOf(WEDNESDAY))?.symbol).toBe(JAN);
    // Only a contract that is far away: its volume is not that of the nearest one.
    expect(nearestFuture([futures[0]], dayOf(WEDNESDAY))).toBeNull();
    expect(nearestFuture(futures, dayOf(Date.UTC(2027, 1, 24)))).toBeNull();
    expect(nearestFuture(futures, undefined)).toBeNull();
    expect(shortFutureName(JAN)).toBe('JAN FUT');
  });
});

describe('stored volume on the chart of an index', () => {
  it('takes each day from its nearest contract, and says from which', async () => {
    const chart = setup({
      NIFTY: [...minutes(TUESDAY, [0, 0, 0]), ...minutes(WEDNESDAY, [0, 0])],
      [DEC]: minutes(TUESDAY, [100, 200, 300]),
      [JAN]: [...minutes(TUESDAY, [7, 7, 7]), ...minutes(WEDNESDAY, [400, 500])],
    });
    await chart.load();
    expect(chart.volumes()).toEqual([100, 200, 300, 400, 500]);
    expect(chart.from()).toEqual([DEC, DEC, DEC, JAN, JAN]);
    expect(chart.tab().displayBars.map((one) => one.close)).toEqual(Array(5).fill(26_000));
    // Only the time that the contract is needed for is read.
    const reads = chart.getIntradayHistory.mock.calls.map(([input]) => input).filter((input) => input.symbol !== 'NIFTY');
    expect(reads.map(({ symbol, fromUs, toUs }) => [symbol, fromUs, toUs])).toEqual([
      [DEC, TUESDAY * 1_000, (TUESDAY + 3 * MINUTE) * 1_000],
      [JAN, WEDNESDAY * 1_000, (WEDNESDAY + 2 * MINUTE) * 1_000],
    ]);
  });

  it('shows 0 for a minute in which the future was not traded, and leaves a day without its bars alone', async () => {
    const chart = setup({
      NIFTY: [...minutes(TUESDAY, [0, 0]), ...minutes(WEDNESDAY, [0, 0, 0])],
      [JAN]: [bar(WEDNESDAY, 40), bar(WEDNESDAY + 2 * MINUTE, 60)],
    });
    await chart.load();
    expect(chart.volumes()).toEqual([0, 0, 40, 0, 60]);
    expect(chart.from()).toEqual([undefined, undefined, JAN, JAN, JAN]);
  });

  it('keeps a day on which the index came with a volume of its own', async () => {
    const chart = setup({
      NIFTY: [...minutes(TUESDAY, [9_000, 0]), ...minutes(WEDNESDAY, [0])],
      [DEC]: minutes(TUESDAY, [100, 200]),
      [JAN]: minutes(WEDNESDAY, [400]),
    });
    await chart.load();
    expect(chart.volumes()).toEqual([9_000, 0, 400]);
    expect(chart.from()).toEqual([undefined, undefined, JAN]);
  });

  it('reads all pages of the future, and older pages of the index with their volume', async () => {
    const count = 10;
    const volumes = Array.from({ length: count }, (_, index) => index + 1);
    const chart = setup(
      { NIFTY: minutes(WEDNESDAY, volumes.map(() => 0)), [JAN]: minutes(WEDNESDAY, volumes) },
      { pageBars: 4 },
    );
    await chart.load();
    expect(chart.volumes()).toEqual([7, 8, 9, 10]);
    await chart.controller.loadOlderIntradayBars('tab-1');
    expect(chart.volumes()).toEqual([3, 4, 5, 6, 7, 8, 9, 10]);
  });

  it('shows the prices without a volume when the future cannot be read, or none is there', async () => {
    const stored = { NIFTY: minutes(WEDNESDAY, [0, 0]), [JAN]: minutes(WEDNESDAY, [1, 2]) };
    const broken = setup(stored);
    broken.store.broken.add(JAN);
    await broken.load();
    expect(broken.tab().intraday?.status).toBe('ready');
    expect(broken.volumes()).toEqual([0, 0]);
    const none = setup(stored, { contracts: [] });
    await none.load();
    expect(none.volumes()).toEqual([0, 0]);
    expect(none.from()).toEqual([undefined, undefined]);
  });

  it('asks for nothing more when it is off, for a share, and for bricks made of every price', async () => {
    const stored = { NIFTY: minutes(WEDNESDAY, [0]), RELIANCE: minutes(WEDNESDAY, [0]), [JAN]: minutes(WEDNESDAY, [5]) };
    for (const chart of [
      setup(stored, { on: false }),
      setup(stored, { instrument: { exchange: 'NSE', symbol: 'RELIANCE' } }),
      setup(stored, { tab: { timeframe: '1s', chartType: 'renko' } }),
    ]) {
      await chart.load();
      expect(chart.getSymbolManager).not.toHaveBeenCalled();
      expect(chart.getIntradayHistory).toHaveBeenCalledTimes(1);
      expect(chart.tab().intraday?.bars.map((one) => [one.volume, one.volumeFrom])).toEqual([[0, undefined]]);
    }
  });

  it('takes a contract that was added later, after the charts read again', async () => {
    const chart = setup({ NIFTY: minutes(WEDNESDAY, [0]), [JAN]: minutes(WEDNESDAY, [5]) }, { contracts: [] });
    await chart.load();
    expect(chart.volumes()).toEqual([0]);
    chart.store.contracts = [JAN];
    chart.controller.reloadIntradayCharts(new Set(['NSE_INDEX:NIFTY']));
    await chart.load();
    expect(chart.volumes()).toEqual([5]);
  });
});

describe('a change of the stored prices of a future', () => {
  const stored = () => ({ NIFTY: minutes(WEDNESDAY, [0, 0]), [JAN]: minutes(WEDNESDAY, [400, 500]) });
  /** What the Quotations Editor does after a commit, and the Symbol Manager after it deleted a symbol. */
  const changed = (chart: ReturnType<typeof setup>, ...names: string[]) => chart.controller.reloadIntradayCharts(new Set(names));

  it('has the chart of its index read again', async () => {
    const chart = setup(stored());
    await chart.load();
    chart.store.stored = { ...chart.store.stored, [JAN]: minutes(WEDNESDAY, [400, 750]) };
    changed(chart, `NFO:${JAN}`);
    await chart.load();
    expect(chart.volumes()).toEqual([400, 750]);
    // The future is deleted.
    chart.store.contracts = [DEC, FEB];
    changed(chart, `NFO:${JAN}`);
    await chart.load();
    expect(chart.volumes()).toEqual([0, 0]);
    expect(chart.from()).toEqual([undefined, undefined]);
  });

  it('also when the chart shows days at that moment, and goes back to minutes later', async () => {
    const chart = setup(stored());
    await chart.load();
    chart.setTab({ timeframe: 'D' });
    changed(chart, `NFO:${JAN}`);
    expect(chart.tab().intraday).toBeNull();
  });

  it('leaves every other chart as it is', async () => {
    const chart = setup(stored());
    await chart.load();
    const before = chart.tab();
    changed(chart, 'NFO:BANKNIFTY-25JAN2027-FUT', `BFO:${JAN}`, 'NFO:NIFTY-25JAN2027-26000-CE', 'NSE:RELIANCE');
    expect(chart.tab()).toBe(before);
    const share = setup({ RELIANCE: minutes(WEDNESDAY, [5]) }, { instrument: { exchange: 'NSE', symbol: 'RELIANCE' } });
    await share.load();
    const shown = share.tab();
    changed(share, `NFO:${JAN}`, 'NFO:RELIANCE-25JAN2027-FUT');
    expect(share.tab()).toBe(shown);
    const off = setup(stored(), { on: false });
    await off.load();
    const without = off.tab();
    changed(off, `NFO:${JAN}`);
    expect(off.tab()).toBe(without);
  });
});

describe('a market that is not Indian', () => {
  const SPX = { symbol: 'SPX', exchange: 'CBOE_INDEX' };
  const ES_DEC = 'ES-18DEC2026-FUT';
  const ES_MAR = 'ES-19MAR2027-FUT';
  /** 09:30 in New York on 30 December 2026. */
  const OPEN = Date.UTC(2026, 11, 30, 14, 30);

  async function withProfile(indexFutures: ExchangeProfileContribution['indexFutures'], run: () => Promise<void>) {
    pluginHost.register({
      manifest: {
        id: 'us-index-futures-test', name: 'US test', version: '1.0.0', type: 'ui-window', status: 'bundled',
        description: 'Where the futures of US indices are', capabilities: [],
      },
      externalLoadingSupported: false,
      defaultEnabled: true,
      instance: {
        onload: (context) => { context.registerExchangeProfile({ exchange: 'CBOE_INDEX', label: 'US indices', indexFutures }); },
      },
    });
    await pluginHost.startPlugin('us-index-futures-test');
    try {
      await run();
    } finally {
      await pluginHost.unregister('us-index-futures-test');
    }
  }

  it('has quarterly futures under another name, from its own plugin alone', async () => {
    await withProfile({ exchange: 'CME', underlyings: { SPX: 'ES' }, mostDaysAhead: 98 }, async () => {
      expect(asFutureOf(SPX, { exchange: 'CME', symbol: 'SPX-19MAR2027-FUT' })).toBeNull();
      expect(asFutureOf(SPX, { exchange: 'NFO', symbol: ES_MAR })).toBeNull();
      const chart = setup(
        { SPX: minutes(OPEN, [0, 0]), [ES_MAR]: minutes(OPEN, [1_200, 900]) },
        { instrument: SPX, contracts: [ES_DEC, ES_MAR], exchange: 'CME' },
      );
      await chart.load();
      expect(chart.volumes()).toEqual([1_200, 900]);
      expect(chart.from()).toEqual([ES_MAR, ES_MAR]);
      await chart.price({ SPX: minutes(OPEN + MINUTE, [0, 0]), [ES_MAR]: minutes(OPEN + MINUTE, [950, 40]) });
      expect(chart.volumes()).toEqual([1_200, 950, 40]);
    });
  });

  it('takes the nearest contract that is there when its profile names no most days', async () => {
    await withProfile({ exchange: 'CME', underlyings: { SPX: 'ES' } }, async () => {
      const futures = [ES_MAR, ES_DEC].map((symbol) => asFutureOf(SPX, { exchange: 'CME', symbol })!);
      expect(nearestFuture(futures, dayOf(OPEN))?.symbol).toBe(ES_MAR);
      expect(nearestFuture(futures, dayOf(Date.UTC(2026, 11, 18)))?.symbol).toBe(ES_DEC);
    });
  });

  it('is left alone when no plugin names its futures', async () => {
    expect(canTakeFuturesVolume(SPX, '1m')).toBe(false);
    expect(canTakeFuturesVolume({ symbol: 'BTCUSD', exchange: 'CRYPTO' }, '1m')).toBe(false);
    const chart = setup({ SPX: minutes(OPEN, [0]) }, { instrument: SPX, contracts: [ES_MAR], exchange: 'CME' });
    await chart.load();
    expect(chart.volumes()).toEqual([0]);
    expect(chart.getSymbolManager).not.toHaveBeenCalled();
  });
});

describe('live volume on the chart of an index', () => {
  const stored = () => ({ NIFTY: minutes(WEDNESDAY, [0, 0]), [JAN]: minutes(WEDNESDAY, [400, 500]) });

  it('moves with the trades of the future', async () => {
    const chart = setup(stored());
    await chart.load();
    const older = chart.tab().displayBars[0];
    await chart.price({ NIFTY: minutes(WEDNESDAY + MINUTE, [0, 0]), [JAN]: minutes(WEDNESDAY + MINUTE, [550, 20]) });
    expect(chart.volumes()).toEqual([400, 550, 20]);
    expect(chart.from()).toEqual([JAN, JAN, JAN]);
    expect(chart.tab().displayBars[0]).toBe(older);
    // The price of the index stands still, and the future is traded.
    await chart.price({ NIFTY: minutes(WEDNESDAY + MINUTE, [0, 0]), [JAN]: minutes(WEDNESDAY + MINUTE, [550, 35]) });
    expect(chart.volumes()).toEqual([400, 550, 35]);
    // Without news it is not drawn again.
    const before = chart.tab();
    await chart.price({ NIFTY: minutes(WEDNESDAY + MINUTE, [0, 0]), [JAN]: minutes(WEDNESDAY + MINUTE, [550, 35]) });
    expect(chart.tab()).toBe(before);
  });

  it('keeps the volume that is there when the future has no news, no feed or no answer', async () => {
    const chart = setup(stored());
    await chart.load();
    const index = minutes(WEDNESDAY, [0, 0, 0]);
    await chart.price({ NIFTY: index, [JAN]: [bar(WEDNESDAY + 2 * MINUTE, 30)] });
    expect(chart.volumes()).toEqual([400, 500, 30]);
    await chart.price({ NIFTY: index, [JAN]: null });
    expect(chart.volumes()).toEqual([400, 500, 30]);
    chart.store.broken.add(JAN);
    await chart.price({ NIFTY: index });
    expect(chart.volumes()).toEqual([400, 500, 30]);
    // A save while the future cannot be read.
    chart.store.stored = { ...chart.store.stored, NIFTY: index };
    await chart.save();
    expect(chart.volumes()).toEqual([400, 500, 30]);
    expect(chart.from()).toEqual([JAN, JAN, JAN]);
  });

  it('does not fall to 0 after a save that has the newest minute of the index, and not yet that of the future', async () => {
    const chart = setup(stored());
    await chart.load();
    await chart.price({ NIFTY: minutes(WEDNESDAY + MINUTE, [0, 0]), [JAN]: minutes(WEDNESDAY + MINUTE, [550, 20]) });
    // The last live answer is too old to be put on the chart again.
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5_000);
    try {
      chart.store.stored = { NIFTY: minutes(WEDNESDAY, [0, 0, 0]), [JAN]: minutes(WEDNESDAY, [400, 550]) };
      await chart.save();
      expect(chart.volumes()).toEqual([400, 550, 20]);
      expect(chart.from()).toEqual([JAN, JAN, JAN]);
      // The next save has it, and counts.
      chart.store.stored = { ...chart.store.stored, [JAN]: minutes(WEDNESDAY, [400, 550, 45]) };
      await chart.save();
      expect(chart.volumes()).toEqual([400, 550, 45]);
    } finally {
      clock.mockRestore();
    }
  });

  describe('when it is turned off while a feed runs', () => {
    const live = () => ({ NIFTY: minutes(WEDNESDAY + MINUTE, [0, 0]), [JAN]: minutes(WEDNESDAY + MINUTE, [550, 20]) });
    /** What Chart Settings does with OK. */
    const turn = (chart: ReturnType<typeof setup>, on: boolean) => {
      chart.store.on = on;
      chart.controller.reloadIntradayCharts(new Set(['NSE_INDEX:NIFTY']));
    };
    const expectNoVolume = (chart: ReturnType<typeof setup>) => {
      expect(chart.tab().displayBars.length).toBeGreaterThan(0);
      expect(chart.volumes().every((volume) => volume === 0)).toBe(true);
      expect(chart.from().every((from) => from === undefined)).toBe(true);
    };

    it('leaves no volume of the future on any bar, and brings it back when it is turned on', async () => {
      const chart = setup(stored());
      await chart.load();
      await chart.price(live());
      expect(chart.volumes()).toEqual([400, 550, 20]);
      turn(chart, false);
      await chart.load();
      expectNoVolume(chart);
      await chart.price(live());
      expect(chart.volumes()).toEqual([0, 0, 0]);
      expectNoVolume(chart);
      chart.store.stored = { ...chart.store.stored, NIFTY: minutes(WEDNESDAY, [0, 0, 0]) };
      await chart.save();
      expectNoVolume(chart);
      turn(chart, true);
      await chart.load();
      await chart.price(live());
      expect(chart.volumes()).toEqual([400, 550, 20]);
    });

    it('takes no volume from an answer of the feed that was still out', async () => {
      const chart = setup(stored());
      await chart.load();
      let answerNow = () => {};
      const isOut = new Promise<void>((resolve) => { answerNow = resolve; });
      const { NIFTY: ofIndex, [JAN]: ofFuture } = live();
      chart.getLiveChartBars.mockImplementation(async ({ symbol }: InstrumentKey) => {
        await isOut;
        return answer(symbol === JAN ? ofFuture : ofIndex);
      });
      chart.controller.followLiveCharts();
      turn(chart, false);
      await chart.load();
      answerNow();
      await chart.settle();
      expect(chart.volumes()).toEqual([0, 0, 0]);
      expectNoVolume(chart);
    });

    it('takes no volume from a read of the future that was still out', async () => {
      const chart = setup(stored());
      const read = chart.getIntradayHistory.getMockImplementation()!;
      let answerNow = () => {};
      const isOut = new Promise<void>((resolve) => { answerNow = resolve; });
      chart.getIntradayHistory.mockImplementation(async (input) => {
        if (input.symbol === JAN) await isOut;
        return read(input);
      });
      const first = chart.controller.ensureIntradayBars('tab-1');
      await chart.settle();
      turn(chart, false);
      await chart.load();
      answerNow();
      await first;
      expect(chart.volumes()).toEqual([0, 0]);
      expectNoVolume(chart);
    });
  });

  it('does not mix the day of an index that has a volume of its own', async () => {
    const chart = setup({ NIFTY: minutes(WEDNESDAY, [8_000, 9_000]), [JAN]: minutes(WEDNESDAY, [400, 500]) });
    await chart.load();
    await chart.price({ NIFTY: [bar(WEDNESDAY + 2 * MINUTE, 0)], [JAN]: [bar(WEDNESDAY + 2 * MINUTE, 30)] });
    expect(chart.volumes()).toEqual([8_000, 9_000, 0]);
  });

  it('asks the feed for one symbol only when no future is known', async () => {
    const chart = setup(stored(), { contracts: [] });
    await chart.load();
    await chart.price({ NIFTY: minutes(WEDNESDAY + MINUTE, [0]) });
    expect(chart.getLiveChartBars).toHaveBeenCalledTimes(1);
  });
});

describe('the list of futures', () => {
  it('is read once for many charts, again after a minute, and for another database', async () => {
    let now = 0;
    let path = 'E:\\One';
    const getSymbolManager = vi.fn(async () => ({ symbols: [{ exchange: 'NFO', symbol: JAN }] }) as unknown as SymbolManagerOverview);
    const list = createIndexFuturesList(() => ({ getSymbolManager }), () => path, () => now);
    expect(list.known(NIFTY)).toEqual([]);
    await Promise.all([list.of(NIFTY), list.of(NIFTY), list.of({ exchange: 'NSE_INDEX', symbol: 'BANKNIFTY' })]);
    expect(getSymbolManager).toHaveBeenCalledTimes(1);
    expect(list.known(NIFTY).map((one) => one.symbol)).toEqual([JAN]);
    // It is not searched again with each live price.
    expect(list.known(NIFTY)).toBe(list.known(NIFTY));
    now = 60_000;
    await list.of(NIFTY);
    expect(getSymbolManager).toHaveBeenCalledTimes(2);
    path = 'E:\\Two';
    expect(list.known(NIFTY)).toEqual([]);
    await list.of(NIFTY);
    expect(getSymbolManager).toHaveBeenCalledTimes(3);
  });

  it('tries again after a failure', async () => {
    const getSymbolManager = vi.fn(async (): Promise<SymbolManagerOverview> => { throw new Error('Busy.'); });
    const list = createIndexFuturesList(() => ({ getSymbolManager }), () => 'E:\\One', () => 0);
    expect(await list.of(NIFTY)).toEqual([]);
    expect(await list.of(NIFTY)).toEqual([]);
    expect(getSymbolManager).toHaveBeenCalledTimes(2);
  });
});

describe('the name of the future', () => {
  const chartBar = (index: number): OHLCBar => ({
    date: `2026-12-30T09:${15 + index}:00`, timestamp: WEDNESDAY + index * MINUTE, dayKey: dayOf(WEDNESDAY), sessionKey: 0,
    open: 26_000 + index * 30, high: 26_030 + index * 30, low: 26_000 + index * 30, close: 26_030 + index * 30,
    volume: 100, volumeFrom: JAN,
  });

  it('stays on Heikin Ashi bars and on Renko bricks made of the bars', () => {
    const bars = [0, 1, 2, 3].map(chartBar);
    for (const type of ['heikinAshi', 'renko'] as const) {
      const shown = buildChartDisplayBars(bars, '1m', type, 10);
      expect(shown.length).toBeGreaterThan(0);
      expect(new Set(shown.map((one) => one.volumeFrom))).toEqual(new Set([JAN]));
    }
  });

  it('stands beside the volume in the data panel', () => {
    const labels = (one: OHLCBar) => formatCrosshairReadout(one, null)!.rows.map((row) => row.label);
    expect(labels(chartBar(0))).toContain('V (JAN FUT)');
    expect(labels({ ...chartBar(0), volumeFrom: undefined })).toContain('V');
  });
});
