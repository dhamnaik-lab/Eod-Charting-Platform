import { describe, expect, it, vi } from 'vitest';
import { ChartEngine } from '@/engine/ChartEngine';
import { isTimeBasedIntradayTimeframe } from '@/engine/chartTimeframeKind';
import { buildCompareSeriesMap, buildRenderableIndicators } from '@/engine/Indicators';
import type { ChartCompareOverlay, OHLCBar, OverlayIndicator } from '@/engine/types';
import {
  applyIntradayPageToTab,
  createChartIntradayController,
  intradayChartKey,
  needsCompareIntradayLoad,
} from '@/features/charts/chartIntradayBarsService';
import { createChartInstrumentCompareController } from '@/features/charts/chartInstrumentCompareController';
import { createInstrumentDataCache } from '@/features/charts/chartInstrumentHydrationService';
import { applyTimeframeToTab } from '@/features/charts/chartTabStateMutationService';
import { createBlankChartTab } from '@/features/charts/chartTabWorkspaceService';
import {
  compareIntradayKey,
  compareIntradayWindowFromBars,
} from '@/features/charts/compareOverlayService';
import { intradayCompareNote } from '@/features/charts/intradayChartToolRules';
import { createIndicatorFromCatalogId } from '@/indicators/catalog';
import type {
  DesktopApi,
  EodDataResult,
  IntradayHistoryBar,
  IntradayHistoryInput,
  IntradayHistoryResult,
} from '@/platform';
import type { ChartStoreState, ChartTabState } from '@/store/chartStoreTypes';

const NIFTY = { symbol: 'NIFTY', exchange: 'NSE_INDEX' };
const BANKNIFTY = { symbol: 'BANKNIFTY', exchange: 'NSE_INDEX' };

function makeDailyBar(date: string, close: number): OHLCBar {
  const [year, month, day] = date.split('-').map(Number);
  return {
    date,
    timestamp: Date.UTC(year, month - 1, day),
    open: close - 1,
    high: close + 2,
    low: close - 3,
    close,
    volume: 1000,
  };
}

function makeIntradayBar(
  startMs: number,
  open: number,
  high: number,
  low: number,
  close: number,
  dateOverride?: string,
): OHLCBar {
  const iso = new Date(startMs).toISOString().slice(0, 19);
  return {
    date: dateOverride ?? iso,
    timestamp: startMs,
    open,
    high,
    low,
    close,
    volume: 100,
    dayKey: Math.floor(startMs / 86_400_000),
    sessionKey: 1,
  };
}

function historyBar(startMs: number, close: number): IntradayHistoryBar {
  const startUs = startMs * 1_000;
  return {
    startUs,
    endUs: startUs + 300_000_000,
    open: close,
    high: close + 1,
    low: close - 1,
    close,
    volume: 50,
    openInterest: 0,
    tradeCount: 1,
    flags: 0,
  } as IntradayHistoryBar;
}

function historyResult(
  bars: IntradayHistoryBar[],
  nextBefore: string | null = null,
  finest: string | null = '1m',
): IntradayHistoryResult {
  return {
    version: 1,
    bars,
    finestTimeFrame: finest,
    historyPage: { version: 1, nextBefore, stoppedBy: nextBefore === null ? 'end' : 'bars' },
  } as unknown as IntradayHistoryResult;
}

function createOverlay(dailyBars: OHLCBar[] = []): ChartCompareOverlay {
  return {
    id: 'cmp-banknifty',
    instrument: BANKNIFTY,
    instrumentMeta: { symbol: BANKNIFTY.symbol, exchange: BANKNIFTY.exchange, name: 'Bank Nifty' } as never,
    color: '#6a9bcc',
    rawBars: dailyBars,
    displayBars: dailyBars,
  };
}

function createHarness(initialTab: ChartTabState, getIntradayHistory: DesktopApi['getIntradayHistory']) {
  let state = {
    chartTabs: [initialTab],
    activeChartTabId: initialTab.id,
    snapshot: { activeDatabasePath: 'C:/db/test.sqlite' },
    adjustedMode: false,
    includeDividendAdjustments: false,
    includeRightsAdjustments: false,
  } as unknown as ChartStoreState;

  const controller = createChartIntradayController({
    getApi: () => ({ getIntradayHistory }),
    getState: () => state,
    setState: (updater) => {
      const partial = updater(state);
      state = { ...state, ...partial };
    },
  });

  return {
    controller,
    getTab: () => state.chartTabs[0],
    setTab: (updater: (tab: ChartTabState) => ChartTabState) => {
      state = { ...state, chartTabs: [updater(state.chartTabs[0])] };
    },
    setDatabasePath: (activeDatabasePath: string) => {
      state = { ...state, snapshot: { activeDatabasePath } as ChartStoreState['snapshot'] };
    },
  };
}

const BASE_MS = Date.UTC(2026, 11, 30, 3, 45, 0);
const FIVE_MIN_MS = 5 * 60 * 1_000;

describe('Option 1 — time-based intraday compare overlays', () => {
  it('classifies time-based intraday timeframes and excludes tick, range, and HTF', () => {
    for (const tf of ['1s', '30s', '5m', '15m', '1h', '4h']) {
      expect(isTimeBasedIntradayTimeframe(tf), tf).toBe(true);
    }
    for (const tf of ['100t', '10r', 'D', '3D', 'W', 'M', 'Q', 'Y']) {
      expect(isTimeBasedIntradayTimeframe(tf), tf).toBe(false);
    }
    expect(intradayCompareNote('5m', 'candles')).toContain('stored/saved intraday history');
    expect(intradayCompareNote('5m', 'candles')).toContain('live tick streaming');
    expect(intradayCompareNote('100t', 'candles')).toContain('excluded');
    expect(intradayCompareNote('10r', 'candles')).toContain('excluded');
    expect(intradayCompareNote('5m', 'renko')).toContain('excluded');
    expect(intradayCompareNote('D', 'candles')).toBeNull();
  });

  it('computes inclusive fromUs and exclusive toUs (+1ms) bounds and rejects excluded modes', () => {
    const bars = [
      makeIntradayBar(BASE_MS + 0.9, 100, 101, 99, 100),
      makeIntradayBar(BASE_MS + FIVE_MIN_MS + 0.9, 101, 102, 100, 101),
    ];
    expect(compareIntradayWindowFromBars('5m', 'candles', bars)).toEqual({
      fromUs: Math.floor(BASE_MS) * 1_000,
      toUs: (Math.floor(BASE_MS + FIVE_MIN_MS) + 1) * 1_000,
    });
    expect(compareIntradayWindowFromBars('100t', 'candles', bars)).toBeNull();
    expect(compareIntradayWindowFromBars('10r', 'candles', bars)).toBeNull();
    expect(compareIntradayWindowFromBars('5m', 'renko', bars)).toBeNull();
    expect(compareIntradayWindowFromBars('D', 'candles', bars)).toBeNull();
    expect(compareIntradayWindowFromBars('5m', 'candles', [])).toBeNull();
    expect(compareIntradayWindowFromBars('5m', 'candles', [{ ...bars[0], timestamp: Number.NaN }])).toBeNull();
  });

  it('loads bounded multi-page intraday compare bars oldest-first and preserves instant daily switch', async () => {
    const daily = [makeDailyBar('2026-12-29', 50_000), makeDailyBar('2026-12-30', 50_200)];
    const calls: IntradayHistoryInput[] = [];
    const getIntradayHistory = vi.fn(async (input: IntradayHistoryInput) => {
      calls.push(input);
      if (!input.before) {
        return historyResult([historyBar(BASE_MS + 2 * FIVE_MIN_MS, 50_300)], 'cursor-1');
      }
      return historyResult([
        historyBar(BASE_MS, 50_100),
        historyBar(BASE_MS + FIVE_MIN_MS, 50_200),
      ], null);
    });

    let tab: ChartTabState = {
      ...createBlankChartTab(1),
      id: 'tab-1',
      instrument: NIFTY,
      timeframe: '5m',
      rawBars: daily,
      compareOverlays: [createOverlay(daily)],
    };
    tab = applyIntradayPageToTab(
      tab,
      intradayChartKey(NIFTY, '5m'),
      {
        bars: [
          makeIntradayBar(BASE_MS, 24_000, 24_010, 23_990, 24_005),
          makeIntradayBar(BASE_MS + 2 * FIVE_MIN_MS, 24_020, 24_030, 24_010, 24_025),
        ],
        nextBefore: null,
        finestTimeFrame: '1m',
      },
      'first',
    );

    const harness = createHarness(tab, getIntradayHistory);
    expect(needsCompareIntradayLoad(harness.getTab())).toBe(true);
    await harness.controller.syncCompareIntradayBars('tab-1');

    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({
      symbol: 'BANKNIFTY',
      exchange: 'NSE_INDEX',
      timeFrame: '5m',
      fromUs: BASE_MS * 1_000,
      toUs: (BASE_MS + 2 * FIVE_MIN_MS + 1) * 1_000,
    });
    expect(calls[1].before).toBe('cursor-1');

    const loaded = harness.getTab().compareOverlays[0];
    expect(loaded.rawBars).toEqual(daily);
    expect(loaded.displayBars.map((b) => b.timestamp)).toEqual([
      BASE_MS,
      BASE_MS + FIVE_MIN_MS,
      BASE_MS + 2 * FIVE_MIN_MS,
    ]);
    expect(needsCompareIntradayLoad(harness.getTab())).toBe(false);

    // Switching back to D restores daily rawBars immediately with zero extra IPC.
    const dailyTab = applyTimeframeToTab(harness.getTab(), 'D');
    expect(dailyTab.compareOverlays[0].displayBars).toEqual(daily);
    expect(calls).toHaveLength(2);

    // Switching to 15m clears intraday displayBars immediately until 15m loads.
    const tf15Tab = applyTimeframeToTab(harness.getTab(), '15m');
    expect(tf15Tab.compareOverlays[0].displayBars).toEqual([]);
  });

  it('keeps existing same-TF bars during older-page expansion and swaps atomically on completion', async () => {
    let resolveExpanded!: (value: IntradayHistoryResult) => void;
    const expandedPromise = new Promise<IntradayHistoryResult>((resolve) => {
      resolveExpanded = resolve;
    });
    const getIntradayHistory = vi.fn(async (input: IntradayHistoryInput) => {
      if (input.fromUs === (BASE_MS + FIVE_MIN_MS) * 1_000) {
        return historyResult([
          historyBar(BASE_MS + FIVE_MIN_MS, 50_200),
          historyBar(BASE_MS + 2 * FIVE_MIN_MS, 50_300),
        ]);
      }
      return expandedPromise;
    });

    let tab: ChartTabState = {
      ...createBlankChartTab(1),
      id: 'tab-1',
      instrument: NIFTY,
      timeframe: '5m',
      compareOverlays: [createOverlay()],
    };
    tab = applyIntradayPageToTab(
      tab,
      intradayChartKey(NIFTY, '5m'),
      {
        bars: [
          makeIntradayBar(BASE_MS + FIVE_MIN_MS, 24_000, 24_010, 23_990, 24_005),
          makeIntradayBar(BASE_MS + 2 * FIVE_MIN_MS, 24_020, 24_030, 24_010, 24_025),
        ],
        nextBefore: 'older-1',
        finestTimeFrame: '1m',
      },
      'first',
    );
    const harness = createHarness(tab, getIntradayHistory);
    await harness.controller.syncCompareIntradayBars('tab-1');
    expect(harness.getTab().compareOverlays[0].displayBars).toHaveLength(2);

    // Primary tab loads an older page; window expands downward.
    harness.setTab((current) => applyIntradayPageToTab(
      current,
      intradayChartKey(NIFTY, '5m'),
      {
        bars: [makeIntradayBar(BASE_MS, 23_980, 23_990, 23_970, 23_985)],
        nextBefore: null,
        finestTimeFrame: '1m',
      },
      'older',
    ));
    expect(needsCompareIntradayLoad(harness.getTab())).toBe(true);
    const syncPromise = harness.controller.syncCompareIntradayBars('tab-1');
    // While expanded fetch is in flight, existing 5m bars stay visible (no flicker).
    expect(harness.getTab().compareOverlays[0].displayBars).toHaveLength(2);

    resolveExpanded(historyResult([
      historyBar(BASE_MS, 50_100),
      historyBar(BASE_MS + FIVE_MIN_MS, 50_200),
      historyBar(BASE_MS + 2 * FIVE_MIN_MS, 50_300),
    ]));
    await syncPromise;
    expect(harness.getTab().compareOverlays[0].displayBars).toHaveLength(3);
  });

  it('invalidates peer intraday bars on symbol-scoped reload and drops stale responses on full reload', async () => {
    let resolveStale!: (value: IntradayHistoryResult) => void;
    let callCount = 0;
    const getIntradayHistory = vi.fn(async () => {
      callCount += 1;
      if (callCount === 1) {
        return historyResult([historyBar(BASE_MS, 50_100)]);
      }
      if (callCount === 2) {
        return new Promise<IntradayHistoryResult>((resolve) => {
          resolveStale = resolve;
        });
      }
      return historyResult([historyBar(BASE_MS, 50_999)]);
    });

    let tab: ChartTabState = {
      ...createBlankChartTab(1),
      id: 'tab-1',
      instrument: NIFTY,
      timeframe: '5m',
      compareOverlays: [createOverlay()],
    };
    tab = applyIntradayPageToTab(
      tab,
      intradayChartKey(NIFTY, '5m'),
      { bars: [makeIntradayBar(BASE_MS, 24_000, 24_010, 23_990, 24_005)], nextBefore: null, finestTimeFrame: '1m' },
      'first',
    );
    const harness = createHarness(tab, getIntradayHistory);
    await harness.controller.syncCompareIntradayBars('tab-1');
    expect(harness.getTab().compareOverlays[0].displayBars).toHaveLength(1);

    // Peer-only import clears peer intraday bars without dropping primary tab bars.
    harness.controller.reloadIntradayCharts(new Set(['NSE_INDEX:BANKNIFTY']));
    expect(harness.getTab().intraday?.bars).toHaveLength(1);
    expect(harness.getTab().compareOverlays[0].displayBars).toEqual([]);
    expect(needsCompareIntradayLoad(harness.getTab())).toBe(true);

    // Start fetch #2, then trigger full reload (settings/clock/DB change) before it resolves.
    const staleSync = harness.controller.syncCompareIntradayBars('tab-1');
    harness.controller.reloadIntradayCharts();
    resolveStale(historyResult([historyBar(BASE_MS, 1)]));
    await staleSync;
    expect(harness.getTab().compareOverlays[0].displayBars).toEqual([]);

    // Re-load primary, then sync again -> gets fresh #3 response.
    harness.setTab((current) => applyIntradayPageToTab(
      current,
      intradayChartKey(NIFTY, '5m'),
      { bars: [makeIntradayBar(BASE_MS, 24_000, 24_010, 23_990, 24_005)], nextBefore: null, finestTimeFrame: '1m' },
      'first',
    ));
    await harness.controller.syncCompareIntradayBars('tab-1');
    expect(harness.getTab().compareOverlays[0].displayBars[0].close).toBe(50_999);
  });

  it('records error state per key to prevent retry loops and makes zero IPC for tick/range/renko', async () => {
    const failingApi = vi.fn(async () => {
      throw new Error('Peer read failed');
    });
    let tab: ChartTabState = {
      ...createBlankChartTab(1),
      id: 'tab-1',
      instrument: NIFTY,
      timeframe: '5m',
      compareOverlays: [createOverlay()],
    };
    tab = applyIntradayPageToTab(
      tab,
      intradayChartKey(NIFTY, '5m'),
      { bars: [makeIntradayBar(BASE_MS, 24_000, 24_010, 23_990, 24_005)], nextBefore: null, finestTimeFrame: '1m' },
      'first',
    );
    const harness = createHarness(tab, failingApi);
    await harness.controller.syncCompareIntradayBars('tab-1');
    expect(harness.getTab().compareOverlays[0].intraday?.status).toBe('error');
    expect(harness.getTab().compareOverlays[0].displayBars).toEqual([]);
    expect(needsCompareIntradayLoad(harness.getTab())).toBe(false);

    const excludedApi = vi.fn(async () => historyResult([historyBar(BASE_MS, 50_100)]));
    for (const [tf, chartType] of [
      ['100t', 'candles'],
      ['10r', 'candles'],
      ['5m', 'renko'],
    ] as const) {
      let excludedTab: ChartTabState = {
        ...createBlankChartTab(1),
        id: 'tab-x',
        instrument: NIFTY,
        timeframe: tf,
        chartType,
        compareOverlays: [createOverlay()],
      };
      excludedTab = applyIntradayPageToTab(
        excludedTab,
        intradayChartKey(NIFTY, tf),
        { bars: [makeIntradayBar(BASE_MS, 24_000, 24_010, 23_990, 24_005)], nextBefore: null, finestTimeFrame: '1t' },
        'first',
      );
      const excludedHarness = createHarness(excludedTab, excludedApi);
      expect(needsCompareIntradayLoad(excludedHarness.getTab()), `${tf}/${chartType}`).toBe(false);
      await excludedHarness.controller.syncCompareIntradayBars('tab-x');
    }
    expect(excludedApi).not.toHaveBeenCalled();
  });

  it('preserves intraday compare bars that landed before daily getEodData resolves in addCompareOverlay', async () => {
    let resolveEod!: (value: EodDataResult) => void;
    const eodPromise = new Promise<EodDataResult>((resolve) => {
      resolveEod = resolve;
    });
    const cache = createInstrumentDataCache();
    let state = {
      chartTabs: [{
        ...createBlankChartTab(1),
        id: 'tab-1',
        instrument: NIFTY,
        requestedInstrument: NIFTY,
        timeframe: '5m',
        compareOverlays: [],
      }],
      activeChartTabId: 'tab-1',
      snapshot: { activeDatabasePath: 'C:/db/test.sqlite' },
      adjustedMode: false,
      includeDividendAdjustments: false,
      includeRightsAdjustments: false,
    } as unknown as ChartStoreState;

    const controller = createChartInstrumentCompareController({
      getApi: () => ({ getEodData: () => eodPromise }) as unknown as DesktopApi,
      getState: () => state,
      setState: (update) => {
        const partial = typeof update === 'function' ? update(state) : update;
        state = { ...state, ...partial };
      },
      instrumentDataCache: cache,
      addToast: vi.fn(),
    });

    const addPromise = controller.addCompareOverlay({
      symbol: BANKNIFTY.symbol,
      exchange: BANKNIFTY.exchange,
      name: 'Bank Nifty',
    } as never);

    // Simulate intraday compare read winning the race while daily EOD is still in flight.
    const intradayBars = [makeIntradayBar(BASE_MS, 50_000, 50_100, 49_900, 50_050)];
    const window = compareIntradayWindowFromBars('5m', 'candles', intradayBars)!;
    const key = compareIntradayKey(BANKNIFTY, '5m', window);
    state = {
      ...state,
      chartTabs: state.chartTabs.map((tab) => ({
        ...tab,
        compareOverlays: tab.compareOverlays.map((overlay) => ({
          ...overlay,
          intraday: {
            key,
            timeframe: '5m',
            fromUs: window.fromUs,
            toUs: window.toUs,
            status: 'ready' as const,
            bars: intradayBars,
          },
          displayBars: intradayBars,
        })),
      })),
    };

    resolveEod({
      instrument: { symbol: BANKNIFTY.symbol, exchange: BANKNIFTY.exchange },
      bars: [{ date: '2026-12-30', open: 49_900, high: 50_200, low: 49_800, close: 50_150, volume: 1000 }],
      events: [],
      adjusted: false,
      includeDividendAdjustments: false,
      includeRightsAdjustments: false,
    } as unknown as EodDataResult);
    await addPromise;

    const merged = state.chartTabs[0].compareOverlays[0];
    expect(merged.rawBars).toHaveLength(1);
    expect(merged.intraday?.status).toBe('ready');
    expect(merged.displayBars).toEqual(intradayBars);
  });

  it('aligns ChartEngine compare renderables and ICT_SMT_DIVERGENCE strictly by bar.timestamp with zero forward-fill', () => {
    const primBars = [
      makeIntradayBar(BASE_MS + 0 * FIVE_MIN_MS, 100, 102, 99, 101, '2026-12-30T09:15:00'),
      makeIntradayBar(BASE_MS + 1 * FIVE_MIN_MS, 101, 105, 100, 104, '2026-12-30T09:20:00'),
      makeIntradayBar(BASE_MS + 2 * FIVE_MIN_MS, 104, 110, 103, 108, '2026-12-30T09:25:00'), // pivot high #1
      makeIntradayBar(BASE_MS + 3 * FIVE_MIN_MS, 108, 109, 102, 103, '2026-12-30T09:30:00'), // confirm #1
      makeIntradayBar(BASE_MS + 4 * FIVE_MIN_MS, 103, 104, 100, 101, '2026-12-30T09:35:00'),
      makeIntradayBar(BASE_MS + 5 * FIVE_MIN_MS, 101, 107, 101, 106, '2026-12-30T09:40:00'),
      makeIntradayBar(BASE_MS + 6 * FIVE_MIN_MS, 106, 115, 105, 112, '2026-12-30T09:45:00'), // HH #2
      makeIntradayBar(BASE_MS + 7 * FIVE_MIN_MS, 112, 113, 109, 110, '2026-12-30T09:50:00'), // confirm #2
    ];
    // Peer uses a different bar.date formatting/clock and drops bar index 4 (gap -> null, zero forward-fill).
    const peerBars = [
      makeIntradayBar(BASE_MS + 0 * FIVE_MIN_MS, 200, 202, 199, 201, '2026-12-30T03:45:00'),
      makeIntradayBar(BASE_MS + 1 * FIVE_MIN_MS, 201, 205, 200, 204, '2026-12-30T03:50:00'),
      makeIntradayBar(BASE_MS + 2 * FIVE_MIN_MS, 204, 212, 203, 208, '2026-12-30T03:55:00'),
      makeIntradayBar(BASE_MS + 3 * FIVE_MIN_MS, 208, 209, 202, 203, '2026-12-30T04:00:00'),
      makeIntradayBar(BASE_MS + 5 * FIVE_MIN_MS, 201, 206, 201, 205, '2026-12-30T04:10:00'),
      makeIntradayBar(BASE_MS + 6 * FIVE_MIN_MS, 205, 210, 204, 207, '2026-12-30T04:15:00'), // LH -> bearish SMT
      makeIntradayBar(BASE_MS + 7 * FIVE_MIN_MS, 207, 208, 203, 204, '2026-12-30T04:20:00'),
    ];
    const overlay: ChartCompareOverlay = {
      ...createOverlay(),
      displayBars: peerBars,
    };

    const buildCompareRenderables = (
      ChartEngine.prototype as unknown as {
        buildCompareRenderables: (this: {
          bars: OHLCBar[];
          compareOverlays: ChartCompareOverlay[];
          chartType: string;
          timeframe: string;
          viewport: { startIndex: number; endIndex: number };
        }) => Array<{ normalizedValues: Array<number | null>; percentValues: Array<number | null> }>;
      }
    ).buildCompareRenderables;

    const renderables = buildCompareRenderables.call({
      bars: primBars,
      compareOverlays: [overlay],
      chartType: 'candles',
      timeframe: '5m',
      viewport: { startIndex: 0, endIndex: primBars.length },
    });

    expect(renderables).toHaveLength(1);
    expect(renderables[0].percentValues[0]).toBeCloseTo(0, 6);
    expect(renderables[0].percentValues[4]).toBeNull();
    expect(renderables[0].normalizedValues[4]).toBeNull();
    expect(renderables[0].percentValues[7]).toBeCloseTo(((204 / 201) - 1) * 100, 6);

    const smt = {
      ...(createIndicatorFromCatalogId('ict_smt_divergence') as OverlayIndicator),
      leftLen: 2,
      rightLen: 1,
    } as OverlayIndicator;
    const bundle = buildRenderableIndicators(primBars, [smt], {
      timeframe: '5m',
      compareSeriesMap: buildCompareSeriesMap([overlay]),
    });
    expect(bundle.overlays[0]?.markers?.some((m) => m.index === 7 && m.label === 'SMT-')).toBe(true);
  });
});
