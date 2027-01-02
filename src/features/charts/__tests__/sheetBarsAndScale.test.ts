import { describe, expect, it, vi } from 'vitest';
import type { ChartDrawing, OHLCBar } from '@/engine/types';
import { applyEodResultToTab } from '@/features/charts/chartInstrumentHydrationService';
import {
  applyIntradayPageToTab,
  intradayChartKey,
  intradayKeyOfChart,
  needsIntradayLoad,
  startIntradayLoadOnTab,
  wantsOlderIntradayBars,
} from '@/features/charts/chartIntradayBarsService';
import { createChartTabSessionController } from '@/features/charts/chartTabSessionController';
import { setTabChartType } from '@/features/charts/chartTabStateMutationService';
import { createBlankChartTab } from '@/features/charts/chartTabWorkspaceService';
import { buildChartDisplayBars, DEFAULT_RENKO_SETTINGS } from '@/features/charts/chartTypeTransformService';
import { repairChartGroups } from '@/features/workspace/chartGroups';
import type { EodDataResult } from '@/platform';
import type { ChartStoreState, ChartTabState } from '@/store/chartStoreTypes';

// Audit of 30 December 2026, H3, M1, M2 and M7: what a chart draws after a switch of sheet, after
// "+", after a click on the sheet that is shown, and its price scale on another symbol.

const NIFTY = { symbol: 'NIFTY', exchange: 'NSE' };
const DAYS = 40;
const MINUTES = 60;

/** A price that goes up and down, so that candles, Heikin Ashi bars and bricks all differ. */
const priceAt = (index: number) => 1_000 + Math.round(Math.sin(index / 4) * 60);

const daily: OHLCBar[] = Array.from({ length: DAYS }, (_, index) => {
  const at = new Date(2026, 9, 1 + index);
  const pad = (value: number) => String(value).padStart(2, '0');
  return {
    date: `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`, timestamp: at.getTime(),
    open: priceAt(index), high: priceAt(index) + 9, low: priceAt(index) - 7, close: priceAt(index) + 4, volume: 10,
  };
});

const fiveMinutes: OHLCBar[] = Array.from({ length: MINUTES }, (_, index) => {
  const at = new Date(2026, 10, 20, 9, 15 + index * 5);
  return {
    date: at.toISOString().slice(0, 19), timestamp: at.getTime(), dayKey: 20_777, sessionKey: 0,
    open: priceAt(index) + 200, high: priceAt(index) + 209, low: priceAt(index) + 193, close: priceAt(index) + 204, volume: 1,
  };
});

const dailyResult = {
  instrument: null, bars: daily, events: [], adjusted: false, includeDividendAdjustments: false, includeRightsAdjustments: false,
} as unknown as EodDataResult;

/** A loaded daily chart, which is on its first sheet. */
function dailyChart(over: Partial<ChartTabState> = {}): ChartTabState {
  return {
    ...createBlankChartTab(1), id: 'c1', title: 'NSE:NIFTY', instrument: NIFTY, requestedInstrument: NIFTY,
    rawBars: daily, displayBars: daily, viewport: { startIndex: 10, endIndex: 42 }, visibleBarCount: 32,
    loadedAdjusted: false, loadedDividendAdjusted: false, loadedRightsAdjusted: false,
    ...over,
  };
}

const minutePage = (bars = fiveMinutes, nextBefore: string | null = null) => ({ bars, nextBefore, finestTimeFrame: '1m' });

/** The same chart on 5 minutes, with its bars read. */
function minuteChart(over: Partial<ChartTabState> = {}, nextBefore: string | null = null): ChartTabState {
  const tab = { ...dailyChart(), timeframe: '5m' as const, displayBars: [], ...over };
  return applyIntradayPageToTab(tab, intradayKeyOfChart(tab)!, minutePage(fiveMinutes, nextBefore), 'first');
}

/** The store's actions on sheets, with the daily read that the application does after a switch. */
function harness(chart: ChartTabState) {
  let state = {
    chartTabs: [chart], chartGroups: [], activeChartTabId: 'c1', workspaceLayoutMode: 'single', maximizedChartTabId: null,
    adjustedMode: false, includeDividendAdjustments: false, includeRightsAdjustments: false,
  } as unknown as ChartStoreState;
  state = { ...state, ...repairChartGroups(state) } as ChartStoreState;
  const shown = () => state.chartTabs[0]!;
  const change = (make: (tab: ChartTabState) => ChartTabState) => {
    state = { ...state, chartTabs: [make(shown())] };
  };
  const hydrateChartTabData = vi.fn(async (_tabId: string) => {
    change((tab) => applyEodResultToTab(tab, NIFTY, dailyResult, tab.viewport.endIndex > tab.viewport.startIndex));
  });
  const resetChartInteractionUi = vi.fn();
  const session = createChartTabSessionController({
    getState: () => state,
    setState: (update) => {
      state = { ...state, ...(typeof update === 'function' ? update(state) : update) };
    },
    resetChartInteractionUi,
    hydrateChartTabData,
  });
  const settle = async () => {
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
  };
  /** Selects the sheet at this place, and lets the daily read end. */
  const select = async (place: number) => {
    session.loadSheet('c1', shown().sheets[place]!.id);
    await settle();
  };
  return { session, getState: () => state, shown, change, select, settle, hydrateChartTabData, resetChartInteractionUi };
}

const ohlc = (bars: readonly OHLCBar[]) => bars.map(({ timestamp, open, high, low, close }) => [timestamp, open, high, low, close]);
const shape = (bars: OHLCBar[], timeframe: ChartTabState['timeframe'], chartType: ChartTabState['chartType']) =>
  ohlc(buildChartDisplayBars(bars, timeframe, chartType, DEFAULT_RENKO_SETTINGS.boxSize, DEFAULT_RENKO_SETTINGS));

describe('a switch of sheet draws the bars of that sheet (audit H3)', () => {
  it('shows the 5 minute bars again after a sheet on D', async () => {
    const h = harness(minuteChart());
    h.session.saveCurrentAsSheet('c1', '2');
    h.change((tab) => ({ ...tab, timeframe: 'D', displayBars: daily, viewport: { startIndex: 10, endIndex: 42 } }));

    await h.select(0);

    expect(h.shown().timeframe).toBe('5m');
    expect(ohlc(h.shown().displayBars)).toEqual(ohlc(fiveMinutes));
    expect(h.shown().viewport.endIndex).toBeGreaterThan(fiveMinutes.length - 1);

    await h.select(1);
    expect(h.shown().timeframe).toBe('D');
    expect(ohlc(h.shown().displayBars)).toEqual(ohlc(daily));
  });

  it('shows the right bars at once, before the daily read has ended', () => {
    const h = harness(minuteChart());
    h.session.saveCurrentAsSheet('c1', '2');
    h.change((tab) => ({ ...tab, timeframe: 'D', displayBars: daily }));

    h.session.loadSheet('c1', h.shown().sheets[0]!.id);

    expect(ohlc(h.shown().displayBars)).toEqual(ohlc(fiveMinutes));
  });

  it('changes between candles and Heikin Ashi on two 5 minute sheets', async () => {
    const h = harness(minuteChart());
    h.session.saveCurrentAsSheet('c1', '2');
    h.change((tab) => setTabChartType(tab, 'heikinAshi'));
    const view = h.shown().viewport;

    await h.select(0);
    expect(h.shown().chartType).toBe('candles');
    expect(ohlc(h.shown().displayBars)).toEqual(ohlc(fiveMinutes));
    // The same bars in another form: the chart stays where it is.
    expect(h.shown().viewport).toEqual(view);

    await h.select(1);
    expect(h.shown().chartType).toBe('heikinAshi');
    expect(ohlc(h.shown().displayBars)).toEqual(shape(fiveMinutes, '5m', 'heikinAshi'));
    expect(ohlc(h.shown().displayBars)).not.toEqual(ohlc(fiveMinutes));
  });

  it('shows no bars of another time frame while the bars of the sheet are read', async () => {
    const h = harness(minuteChart());
    h.session.saveCurrentAsSheet('c1', '2');
    const fifteen = { ...h.shown(), timeframe: '15m' as const };
    h.change(() => applyIntradayPageToTab(fifteen, intradayChartKey(NIFTY, '15m'), minutePage(fiveMinutes.slice(0, 20)), 'first'));

    await h.select(0);

    expect(h.shown().displayBars).toEqual([]);
    expect(needsIntradayLoad(h.shown())).toBe(true);
    h.change((tab) => applyIntradayPageToTab(tab, intradayChartKey(NIFTY, '5m'), minutePage(), 'first'));
    expect(ohlc(h.shown().displayBars)).toEqual(ohlc(fiveMinutes));
  });

  it('reads the bars again when the sheet was left before they had arrived', async () => {
    const waiting = { ...dailyChart(), timeframe: '5m' as const, displayBars: [], viewport: { startIndex: 0, endIndex: 0 } };
    const key = intradayChartKey(NIFTY, '5m');
    const h = harness(startIntradayLoadOnTab(waiting, key));
    h.session.saveCurrentAsSheet('c1', '2');
    h.change((tab) => ({ ...tab, timeframe: 'D', displayBars: daily, viewport: { startIndex: 10, endIndex: 42 } }));
    // The sheet 2 was made on D with the read of the 5 minute bars still on its way.
    await h.select(0);
    h.change((tab) => startIntradayLoadOnTab(tab, key));
    await h.select(1);
    // The page comes while the chart is on D, and is dropped.
    h.change((tab) => applyIntradayPageToTab(tab, key, minutePage(), 'first'));
    expect(ohlc(h.shown().displayBars)).toEqual(ohlc(daily));

    await h.select(0);

    expect(needsIntradayLoad(h.shown())).toBe(true);
  });

  it('goes on reading older bars when the sheet was left while some were read', async () => {
    const h = harness(minuteChart({}, 'older'));
    h.session.saveCurrentAsSheet('c1', '2');
    h.change((tab) => ({ ...tab, timeframe: 'D', displayBars: daily }));
    await h.select(0);
    h.change((tab) => ({ ...tab, intraday: { ...tab.intraday!, loadingOlder: true } }));
    await h.select(1);
    // The older page comes while the chart is on D, and is dropped.
    h.change((tab) => applyIntradayPageToTab(tab, intradayChartKey(NIFTY, '5m'), minutePage(), 'older'));

    await h.select(0);

    expect(ohlc(h.shown().displayBars)).toEqual(ohlc(fiveMinutes));
    expect(wantsOlderIntradayBars(h.shown())).toBe(true);
  });

  it('does the same after Delete of the sheet shown', async () => {
    const h = harness(minuteChart());
    h.session.saveCurrentAsSheet('c1', '2');
    h.change((tab) => ({ ...tab, timeframe: 'D', displayBars: daily }));

    h.session.deleteSheet('c1', h.shown().sheets[1]!.id);
    await h.settle();

    expect(h.shown().timeframe).toBe('5m');
    expect(ohlc(h.shown().displayBars)).toEqual(ohlc(fiveMinutes));
  });

  it('puts a drawing of the sheet on its bar when older bars were loaded meanwhile', async () => {
    const onBar = 30;
    const line = {
      id: 'v1', kind: 'vline', barIndex: onBar, anchorTimestamp: fiveMinutes[onBar]!.timestamp, color: '#fff', locked: false,
    } as unknown as ChartDrawing;
    const key = intradayChartKey(NIFTY, '5m');
    const later = fiveMinutes.slice(20);
    const start = { ...dailyChart(), timeframe: '5m' as const, displayBars: [] };
    const h = harness({
      ...applyIntradayPageToTab(start, key, minutePage(later), 'first'), drawings: [{ ...line, barIndex: onBar - 20 } as ChartDrawing],
      drawingScopes: { 'NSE:NIFTY': [{ ...line, barIndex: onBar - 20 } as ChartDrawing] },
    });
    h.session.saveCurrentAsSheet('c1', '2');
    h.change((tab) => setTabChartType(applyIntradayPageToTab(tab, key, minutePage(fiveMinutes), 'first'), 'heikinAshi'));

    await h.select(0);

    expect((h.shown().drawings[0] as unknown as { barIndex: number }).barIndex).toBe(onBar);
    expect(h.shown().drawingScopes['NSE:NIFTY']).toEqual(h.shown().drawings);
  });

  it('keeps the bar of today of a running feed on a daily sheet', async () => {
    const last = new Date(2026, 9, 1 + DAYS);
    const date = `${last.getFullYear()}-${String(last.getMonth() + 1).padStart(2, '0')}-${String(last.getDate()).padStart(2, '0')}`;
    const today = { date, open: 1_001, high: 1_050, low: 990, close: 1_020, volume: 3, hasDailyFile: false };
    const h = harness(dailyChart({ liveDay: { of: 'NSE:NIFTY', bar: today as never } }));
    h.session.saveCurrentAsSheet('c1', '2');
    h.change((tab) => setTabChartType(tab, 'heikinAshi'));
    expect(h.shown().displayBars).toHaveLength(DAYS + 1);

    await h.select(0);

    expect(h.shown().displayBars).toHaveLength(DAYS + 1);
    expect(h.shown().displayBars.at(-1)).toMatchObject({ close: 1_020, unfinished: true });
  });
});

describe('"+" draws plain candles (audit M1)', () => {
  it.each(['renko', 'heikinAshi'] as const)('makes candles of a daily %s chart', (chartType) => {
    const h = harness(setTabChartType(dailyChart(), chartType));
    expect(ohlc(h.shown().displayBars)).not.toEqual(ohlc(daily));

    h.session.saveCurrentAsSheet('c1', '2');

    expect(h.shown().chartType).toBe('candles');
    expect(ohlc(h.shown().displayBars)).toEqual(ohlc(daily));
    expect(h.shown().viewport.endIndex).toBeGreaterThan(h.shown().viewport.startIndex);
    expect(h.shown().viewport.startIndex).toBeLessThan(daily.length);
  });

  it.each(['renko', 'heikinAshi'] as const)('makes candles of a 5 minute %s chart', (chartType) => {
    const h = harness(setTabChartType(minuteChart(), chartType));

    h.session.saveCurrentAsSheet('c1', '2');

    expect(ohlc(h.shown().displayBars)).toEqual(ohlc(fiveMinutes));
  });

  it('asks for the bars when the chart holds only bricks made from every price', () => {
    const tab = { ...dailyChart(), timeframe: '5s' as const, chartType: 'renko' as const };
    const key = intradayKeyOfChart(tab)!;
    expect(key).toContain('renko');
    const brick = { ...fiveMinutes[0]!, renkoDirection: 'up' as const };
    const h = harness({
      ...tab, displayBars: [brick],
      intraday: { key, status: 'ready', bars: [brick], nextBefore: null, finestTimeFrame: '1t', message: null, loadingOlder: false },
    });

    h.session.saveCurrentAsSheet('c1', '2');

    expect(h.shown().displayBars).toEqual([]);
    expect(needsIntradayLoad(h.shown())).toBe(true);
  });

  it('leaves the bars and the view of a candle chart as they are', () => {
    const h = harness(dailyChart());
    const { displayBars, viewport } = h.shown();

    h.session.saveCurrentAsSheet('c1', '2');

    expect(h.shown().displayBars).toBe(displayBars);
    expect(h.shown().viewport).toEqual(viewport);
  });
});

describe('a click on the sheet that is shown (audit M2)', () => {
  it('changes nothing: Undo, the selection and a compare symbol stay', async () => {
    const h = harness(dailyChart());
    h.session.saveCurrentAsSheet('c1', '2');
    const overlay = { id: 'o1', instrument: { symbol: 'TCS', exchange: 'NSE' }, color: '#fff', rawBars: daily, displayBars: daily };
    h.change((tab) => ({
      ...tab, selectedDrawingId: 'd1', history: { past: [], future: [] } as unknown as ChartTabState['history'],
      compareOverlays: [overlay as unknown as ChartTabState['compareOverlays'][number]],
    }));
    h.resetChartInteractionUi.mockClear();
    const before = h.getState();

    await h.select(1);

    expect(h.getState()).toBe(before);
    expect(h.hydrateChartTabData).not.toHaveBeenCalled();
    expect(h.resetChartInteractionUi).not.toHaveBeenCalled();
  });
});

describe('the price scale of a sheet belongs to its symbol (audit M7)', () => {
  const scales = { price: { min: 900, max: 1_100 }, rsi: { min: 20, max: 80 } };

  it('is left out for another symbol, and the scales of the indicators stay', async () => {
    const h = harness(dailyChart({ paneScaleOverrides: scales }));
    h.session.saveCurrentAsSheet('c1', '2');
    const tcs = { symbol: 'TCS', exchange: 'NSE' };
    h.change((tab) => ({ ...tab, instrument: tcs, requestedInstrument: tcs, title: 'NSE:TCS' }));

    await h.select(0);

    expect(h.shown().instrument).toEqual(tcs);
    expect(h.shown().paneScaleOverrides).toEqual({ rsi: scales.rsi });
  });

  it('comes back on the symbol it was set for', async () => {
    const h = harness(dailyChart({ paneScaleOverrides: scales }));
    h.session.saveCurrentAsSheet('c1', '2');
    expect(h.shown().paneScaleOverrides).toEqual({});

    await h.select(0);

    expect(h.shown().paneScaleOverrides).toEqual(scales);
  });
});
