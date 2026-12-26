import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { ChartTimeframe } from '@/engine/types';
import { dispatchMenuCommand, type MenuRouterChartHandle } from '@/features/app/menuCommandRouter';
import { createChartIntradayController } from '@/features/charts/chartIntradayBarsService';
import { createBlankChartTab } from '@/features/charts/chartTabWorkspaceService';
import { createFallbackNotice, createTimeframeGate, dailyFallbackMessage, readFinestStoredTimeFrame } from '@/features/charts/timeframeGate';
import type { IntradayHistoryBar, IntradayHistoryResult } from '@/platform';
import type { ChartStoreState, ChartTabState } from '@/store/chartStoreTypes';

// UX-26: a time frame works only when the symbol has data fine enough for it.

const source = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8').replace(/\r\n/g, '\n');

const ABC = { symbol: 'ABC', exchange: 'XCH' };
const tabOn = (timeframe: ChartTimeframe, instrument: typeof ABC | null = ABC): ChartTabState => ({
  ...createBlankChartTab(1), id: 'tab-1', instrument, requestedInstrument: instrument, timeframe,
});

/** The gate over one chart. `stored` is what the database has for the symbol. */
function gateFor(stored: '1t' | '1m' | null | 'unreadable' | 'no bridge', tab: ChartTabState = tabOn('D')) {
  let state = { chartTabs: [tab], activeChartTabId: tab.id, snapshot: { activeDatabasePath: 'db-A' } } as unknown as ChartStoreState;
  const setTimeframe = vi.fn((timeframe: ChartTimeframe) => {
    state = { ...state, chartTabs: state.chartTabs.map((item) => ({ ...item, timeframe })) };
  });
  let answer: () => void = () => undefined;
  const hold = { on: false };
  const getIntradayCoverage = vi.fn(async (input: { symbol: string; exchange: string }) => {
    if (hold.on) await new Promise<void>((done) => { answer = done; });
    if (stored === 'unreadable') throw new Error('busy');
    return { version: 1 as const, ...input, finestTimeFrame: stored as '1t' | '1m' | null, hasTicks: stored === '1t', hasMinuteBars: stored !== null };
  });
  const gate = createTimeframeGate({
    getApi: () => (stored === 'no bridge' ? null : ({ getIntradayCoverage } as never)),
    getState: () => state,
    setTimeframe,
  });
  return {
    gate, setTimeframe, getIntradayCoverage, hold, answer: () => answer(),
    timeframe: () => state.chartTabs[0]!.timeframe,
    change: (patch: Partial<ChartStoreState>) => { state = { ...state, ...patch }; },
    tabs: () => state.chartTabs,
  };
}

describe('UX-26 choosing a time frame', () => {
  it('does nothing for an intraday time frame when the symbol has daily data only', async () => {
    const h = gateFor(null);
    for (const timeframe of ['5s', '1m', '5m', '1h', '4h', '100t', '10r'] as ChartTimeframe[]) {
      expect(await h.gate(timeframe)).toBe(false);
    }
    expect(h.setTimeframe).not.toHaveBeenCalled();
    expect(h.timeframe()).toBe('D');
  });

  it('builds minutes and hours from 1-minute bars, and ignores seconds, ticks and ranges', async () => {
    const h = gateFor('1m');
    expect(await h.gate('5m')).toBe(true);
    expect(await h.gate('1h')).toBe(true);
    expect(h.timeframe()).toBe('1h');
    for (const timeframe of ['5s', '30s', '100t', '10r'] as ChartTimeframe[]) expect(await h.gate(timeframe)).toBe(false);
    expect(h.timeframe()).toBe('1h');
    expect(h.setTimeframe).toHaveBeenCalledTimes(2);
  });

  it('builds every time frame from ticks', async () => {
    const h = gateFor('1t');
    for (const timeframe of ['5s', '1m', '4h', '100t'] as ChartTimeframe[]) expect(await h.gate(timeframe)).toBe(true);
    expect(h.timeframe()).toBe('100t');
  });

  it('always goes to day and longer, without asking the database', async () => {
    const h = gateFor(null, tabOn('W'));
    for (const timeframe of ['D', 'M', 'Q', 'Y', '3D', 'W'] as ChartTimeframe[]) expect(await h.gate(timeframe)).toBe(true);
    expect(h.getIntradayCoverage).not.toHaveBeenCalled();
    expect(h.setTimeframe).toHaveBeenCalledTimes(6);
  });

  it('holds nothing back when the stored data cannot be found out, and on a chart without a symbol', async () => {
    expect(await gateFor('unreadable').gate('5m')).toBe(true);
    expect(await gateFor('no bridge').gate('5m')).toBe(true);
    const blank = gateFor(null, tabOn('D', null));
    expect(await blank.gate('5m')).toBe(true);
    expect(blank.getIntradayCoverage).not.toHaveBeenCalled();
    expect(await readFinestStoredTimeFrame(null, ABC)).toBeUndefined();
  });

  it('ignores an answer that comes after another symbol, chart or database is shown', async () => {
    for (const change of [
      (h: ReturnType<typeof gateFor>) => h.change({ chartTabs: [{ ...h.tabs()[0]!, instrument: { symbol: 'XYZ', exchange: 'XCH' } }] }),
      (h: ReturnType<typeof gateFor>) => h.change({ activeChartTabId: 'another' }),
      (h: ReturnType<typeof gateFor>) => h.change({ snapshot: { activeDatabasePath: 'db-B' } } as never),
    ]) {
      const h = gateFor('1t');
      h.hold.on = true;
      const asked = h.gate('5m');
      await Promise.resolve();
      change(h);
      h.answer();
      expect(await asked).toBe(false);
      expect(h.setTimeframe).not.toHaveBeenCalled();
    }
  });

  it('stands in front of every way of choosing: buttons, menu, keys, command palette, application menu', () => {
    const header = source('src/components/ChartHeader.tsx');
    expect(header).toContain('const setTimeframe = (timeframe: ChartTimeframe) => { void requestTimeframe(timeframe); };');
    expect(header).not.toContain('state.setTimeframe');
    const canvas = source('src/components/ChartCanvas.tsx');
    expect(canvas).toContain('void requestTimeframe(timeframe); }, [requestTimeframe]);');
    expect(canvas).not.toContain('state.setTimeframe');
    expect(source('src/components/CommandPalette.tsx')).toContain('void useChartStore.getState().requestTimeframe(item.timeframe)');

    const requestTimeframe = vi.fn();
    const setTimeframe = vi.fn();
    dispatchMenuCommand('menu:setTimeframe', '5m', { requestTimeframe, setTimeframe } as unknown as MenuRouterChartHandle);
    expect(requestTimeframe).toHaveBeenCalledWith('5m');
    expect(setTimeframe).not.toHaveBeenCalled();
  });

  it('shows a header button the symbol has no data for as unavailable, with the reason', () => {
    const header = source('src/components/ChartHeader.tsx');
    expect(header).toContain('const availability = chartTimeframeAvailability(timeframe, finestTimeFrame, symbol);');
    expect(header).toContain('aria-disabled={!availability.available}');
    expect(header).toContain('title={availability.reason ?? chartTimeframeTooltip(timeframe)}');
    // The stored data is read for the symbol shown, and again after an import.
    expect(header).toContain('useEffect(() => onIntradayImported(() => setImports((count) => count + 1)), []);');
  });
});

describe('UX-26 with the time frame link of a tab (UX-27)', () => {
  const chart = (id: string, symbol: string | null) => {
    const instrument = symbol ? { symbol, exchange: 'XCH' } : null;
    return { id, instrument, requestedInstrument: instrument };
  };
  function linkedGate(activeSymbol: string | null) {
    const stored: Record<string, '1t' | '1m' | null> = { TICKS: '1t', MINUTES: '1m', DAILY: null };
    const active = { ...tabOn('D', activeSymbol ? { symbol: activeSymbol, exchange: 'XCH' } : null) };
    const setTimeframe = vi.fn();
    const getIntradayCoverage = vi.fn(async (input: { symbol: string }) => ({ finestTimeFrame: stored[input.symbol] ?? null }));
    const gate = createTimeframeGate({
      getApi: () => ({ getIntradayCoverage } as never),
      getState: () => ({ chartTabs: [active], activeChartTabId: active.id } as unknown as ChartStoreState),
      getLinkedCharts: () => [chart('a', 'TICKS'), chart('b', 'MINUTES'), chart('c', 'DAILY'), chart('d', 'DAILY'), chart('e', null)],
      setTimeframe,
    });
    return { gate, setTimeframe, getIntradayCoverage };
  }

  it('changes the linked charts that have the data, and leaves the others as they are', async () => {
    const h = linkedGate('TICKS');
    expect(await h.gate('5m')).toBe(true);
    expect(h.setTimeframe).toHaveBeenLastCalledWith('5m', new Set(['c', 'd']));
    // The active chart, and each symbol of the linked charts once.
    expect(h.getIntradayCoverage).toHaveBeenCalledTimes(4);
    expect(await h.gate('30s')).toBe(true);
    expect(h.setTimeframe).toHaveBeenLastCalledWith('30s', new Set(['b', 'c', 'd']));
  });

  it('does nothing in the whole tab when the selected chart lacks the data', async () => {
    const h = linkedGate('DAILY');
    expect(await h.gate('5m')).toBe(false);
    expect(h.setTimeframe).not.toHaveBeenCalled();
  });

  it('asks for the linked charts of a selected blank chart too, and for none on day and longer', async () => {
    const h = linkedGate(null);
    expect(await h.gate('5m')).toBe(true);
    expect(h.setTimeframe).toHaveBeenLastCalledWith('5m', new Set(['c', 'd']));
    h.getIntradayCoverage.mockClear();
    expect(await h.gate('W')).toBe(true);
    expect(h.setTimeframe).toHaveBeenLastCalledWith('W');
    expect(h.getIntradayCoverage).not.toHaveBeenCalled();
  });

  it('keeps the time frame of the held back charts in the store', () => {
    const store = source('src/store/chartStore.ts');
    expect(store).toContain('if (!targets.includes(tab.id) || keep?.has(tab.id)) return tab;');
    expect(store).toContain('setTimeframe: (timeframe, keep) => get().setTimeframe(timeframe, keep),');
  });

  it('says once for a tab of several charts that they went back to Daily, and each time for a single chart', () => {
    let at = 1_000;
    const notice = createFallbackNotice(() => at);
    expect(notice('tab', 'ABC')).toBe('This tab has charts without data for their time frame. Their daily charts are shown.');
    at += 6_000;
    expect(notice('tab', 'XYZ')).toBeNull();
    expect(notice('other tab', 'XYZ')).not.toBeNull();
    at += 6_000;
    expect(notice('tab', 'LMN')).toBeNull();
    at += 10_000;
    expect(notice('tab', 'ABC')).not.toBeNull();
    expect([notice(null, 'ABC'), notice(null, 'ABC')]).toEqual(['ABC', 'ABC']);
  });
});

describe('UX-26 a chart whose symbol lacks the data goes back to Daily', () => {
  const historyBar = (minute: number): IntradayHistoryBar => {
    const startUs = new Date(2026, 9, 5, 9, 15 + minute).getTime() * 1_000;
    return { startUs, endUs: startUs + 60_000_000, open: 10, high: 11, low: 9, close: 10, volume: 3, openInterest: 0, tradeCount: 2, flags: 0 } as IntradayHistoryBar;
  };
  const page = (bars: IntradayHistoryBar[], finest: string | null): IntradayHistoryResult => ({
    version: 1, bars, finestTimeFrame: finest, historyPage: { version: 1, nextBefore: null, stoppedBy: 'end' },
  }) as unknown as IntradayHistoryResult;

  async function firstRead(timeframe: ChartTimeframe, result: IntradayHistoryResult | Error) {
    let state = { chartTabs: [tabOn(timeframe)] } as unknown as ChartStoreState;
    const onNoDataForTimeframe = vi.fn();
    const controller = createChartIntradayController({
      getApi: () => ({ getIntradayHistory: async () => { if (result instanceof Error) throw result; return result; } }),
      getState: () => state,
      setState: (updater) => { state = { ...state, ...updater(state) }; },
      onNoDataForTimeframe,
    });
    await controller.ensureIntradayBars('tab-1');
    return onNoDataForTimeframe;
  }

  it('says so when the symbol has no intraday data, or no ticks for a chart built from trades', async () => {
    expect(await firstRead('5m', page([], null))).toHaveBeenCalledWith('tab-1');
    expect(await firstRead('30s', page([], '1m'))).toHaveBeenCalledWith('tab-1');
    expect(await firstRead('100t', page([], '1m'))).toHaveBeenCalledWith('tab-1');
  });

  it('leaves a chart that has its data, one whose data has no bars in view, and a failed read as they are', async () => {
    expect(await firstRead('5m', page([historyBar(0), historyBar(5)], '1m'))).not.toHaveBeenCalled();
    expect(await firstRead('5m', page([], '1m'))).not.toHaveBeenCalled();
    expect(await firstRead('100t', page([], '1t'))).not.toHaveBeenCalled();
    expect(await firstRead('5m', new Error('disk'))).not.toHaveBeenCalled();
  });

  it('shows the daily chart and says why, but waits while a feed is running', () => {
    const store = source('src/store/chartStore.ts');
    const fallback = store.slice(store.indexOf('onNoDataForTimeframe: (tabId) => {'), store.indexOf('const chartSearch ='));
    expect(fallback).toContain("applyTimeframeToTab(current, 'D'), tabId)");
    expect(fallback).toContain('|| useRunningFeedStore.getState().feed) return;');
    expect(fallback).toContain("get().addToast(message, 'info', 'Time frame');");
    expect(dailyFallbackMessage('ABC', '5m', null))
      .toBe('ABC has no intraday data; 5 minutes needs 1-minute bars or ticks. Its daily chart is shown.');
    expect(dailyFallbackMessage('ABC', '30s', '1m')).toBe('ABC has 1-minute bars; 30 seconds needs ticks. Its daily chart is shown.');
  });

  it('no longer asks for data on the chart: no Import data and no Show daily chart button there', () => {
    const canvas = source('src/components/ChartCanvas.tsx');
    expect(canvas).not.toContain('onShowDaily');
    expect(canvas).not.toContain('intradayChartNeedsImport');
    expect(canvas).toMatch(/<IntradayChartNotice\n\s+text=\{intradayNotice\}\n\s+\/>/);
    expect(source('src/components/FeedbackStates.tsx')).not.toContain('Show daily chart');
  });
});
