import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBlankChartTab } from '../chartTabWorkspaceService';
import {
  CHART_HISTORY_PREVIEW_PAGE_SIZE,
  canShowHistoryPreview,
  createInstrumentDataCache,
} from '../chartInstrumentHydrationService';
import { createChartInstrumentCompareController } from '../chartInstrumentCompareController';
import { createChartCompareOverlay } from '../compareOverlayService';
import { DEFAULT_RENKO_SETTINGS } from '../chartTypeTransformService';
import type { ChartDrawing } from '@/engine/types';
import type { DesktopApi, EodDataResult } from '@/platform';
import type { ChartStoreState, ChartTabState } from '@/store/chartStoreTypes';

vi.mock('@/store/uiStore', () => ({ useUiStore: { getState: () => ({ symbolLinkEnabled: false }) } }));
afterEach(() => { vi.clearAllMocks(); });

type ReadInput = Parameters<DesktopApi['getEodData']>[0];
const RELIANCE = { symbol: 'RELIANCE', exchange: 'NSE' };
const PAGE = CHART_HISTORY_PREVIEW_PAGE_SIZE;

function deferred<T>() {
  let resolve!: (value: T) => void; let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function history(count: number, options: { page?: number; symbol?: string } = {}): EodDataResult {
  const symbol = options.symbol ?? 'RELIANCE';
  const start = Date.UTC(2000, 0, 1);
  const all = Array.from({ length: count }, (_, index) => {
    const close = 100 + index;
    return { date: new Date(start + index * 86_400_000).toISOString().slice(0, 10),
      open: close, high: close, low: close, close, volume: 10 };
  });
  const bars = options.page === undefined ? all : all.slice(-options.page);
  return { requestedSymbol: symbol, requestedExchange: 'NSE', adjusted: false,
    includeDividendAdjustments: false, includeRightsAdjustments: false,
    instrument: { symbol, exchange: 'NSE' }, events: [], bars,
    ...(options.page === undefined ? {} : {
      historyPage: { version: 1 as const, nextBefore: bars.length < count ? bars[0].date : null },
    }) };
}

function harness(options: { pageSize?: number | null; edit?: (tab: ChartTabState) => ChartTabState } = {}) {
  const old = { symbol: 'NIFTY', exchange: 'NSE_INDEX' };
  const base = { ...createBlankChartTab(1), id: 'one', instrument: old, requestedInstrument: old };
  let state = { chartTabs: [options.edit ? options.edit(base) : base], activeChartTabId: 'one',
    snapshot: { activeDatabasePath: 'db-A' }, adjustedMode: false, includeDividendAdjustments: false,
    includeRightsAdjustments: false, isLoadingBars: false } as unknown as ChartStoreState;
  const read = vi.fn<(input: ReadInput) => Promise<EodDataResult>>();
  const cache = createInstrumentDataCache(); const toast = vi.fn();
  const setState = (update: Partial<ChartStoreState> | ((value: ChartStoreState) => Partial<ChartStoreState>)) => {
    state = { ...state, ...(typeof update === 'function' ? update(state) : update) };
  };
  const controller = createChartInstrumentCompareController({
    getApi: () => ({ getEodData: read }) as unknown as DesktopApi,
    getState: () => state, setState, instrumentDataCache: cache, addToast: toast,
    historyPreviewPageSize: options.pageSize === null ? undefined : (options.pageSize ?? PAGE),
  });
  return { read, cache, toast, controller, setState, getState: () => state, tab: () => state.chartTabs[0] };
}

describe('IPC-01 chart history preview', () => {
  it('shows the newest page first and keeps only complete history in the shared cache', async () => {
    const h = harness(); const page = deferred<EodDataResult>(); const full = deferred<EodDataResult>();
    h.read.mockImplementation((input) => (input.historyPage ? page.promise : full.promise));
    const load = h.controller.loadInstrument(RELIANCE);
    expect(h.getState().isLoadingBars).toBe(true);
    expect(h.read).toHaveBeenCalledWith(expect.objectContaining({ historyPage: { version: 1, limit: PAGE } }));

    page.resolve(history(2000, { page: PAGE })); await flush();
    expect(h.tab().rawBars).toHaveLength(PAGE);
    expect(h.tab().rawBars.at(-1)?.close).toBe(2099);
    expect(h.getState().isLoadingBars).toBe(false);
    expect(h.tab().loadedAdjusted).toBeNull();
    expect(h.cache.read('db-A', RELIANCE, false, false, false)).toBeNull();
    expect(h.read).toHaveBeenCalledTimes(2);
    expect(h.read.mock.calls[1][0].historyPage).toBeUndefined();

    full.resolve(history(2000)); await load;
    expect(h.tab().rawBars).toHaveLength(2000);
    expect(h.tab().loadedAdjusted).toBe(false);
    expect(h.cache.read('db-A', RELIANCE, false, false, false)?.bars).toHaveLength(2000);
    expect(h.toast).not.toHaveBeenCalled();
  });

  it('keeps the right edge and a scroll made while complete history loads', async () => {
    const h = harness({ edit: (tab) => ({ ...tab, viewport: { startIndex: 10, endIndex: 110 } }) });
    const full = deferred<EodDataResult>();
    h.read.mockImplementation(async (input) => (input.historyPage ? history(2000, { page: PAGE }) : full.promise));
    const load = h.controller.loadInstrument(RELIANCE); await flush();
    const preview = h.tab().viewport;
    expect(preview.endIndex - preview.startIndex).toBe(100);
    const scrolled = { startIndex: preview.startIndex - 40, endIndex: preview.endIndex - 40 };
    h.setState((state) => ({ chartTabs: state.chartTabs.map((tab) => ({ ...tab, viewport: scrolled })) }));

    full.resolve(history(2000)); await load;
    const final = h.tab();
    expect(final.viewport.endIndex - final.viewport.startIndex).toBe(100);
    expect(final.viewport.endIndex - final.displayBars.length).toBe(scrolled.endIndex - PAGE);
  });

  it.each([
    ['a weekly chart', { edit: (tab: ChartTabState) => ({ ...tab, timeframe: 'W' as const }) }, undefined],
    ['a renko chart', { edit: (tab: ChartTabState) => ({ ...tab, chartType: 'renko' as const }) }, undefined],
    ['a force reload', {}, { forceReload: true }],
    ['no configured page size', { pageSize: null }, undefined],
  ])('skips the page for %s', async (_name, setup, loadOptions) => {
    const h = harness(setup); h.read.mockResolvedValue(history(2000));
    await h.controller.loadInstrument(RELIANCE, null, loadOptions);
    expect(h.read).toHaveBeenCalledTimes(1);
    expect(h.read.mock.calls[0][0].historyPage).toBeUndefined();
    expect(h.tab().rawBars).toHaveLength(2000);
  });

  it('skips the page for a tab with compare overlays', async () => {
    const overlay = createChartCompareOverlay({ id: 'bank', instrument: { symbol: 'BANKNIFTY', exchange: 'NSE_INDEX' },
      instrumentMeta: null, color: '#fff' }, 'D', 'candles', 10, DEFAULT_RENKO_SETTINGS);
    const h = harness({ edit: (tab) => ({ ...tab, compareOverlays: [overlay] }) });
    h.read.mockResolvedValue(history(2000));
    await h.controller.loadInstrument(RELIANCE);
    expect(h.read.mock.calls.some(([input]) => input.historyPage !== undefined)).toBe(false);
  });

  it('skips the page when complete history is already cached', async () => {
    const h = harness(); h.cache.write('db-A', RELIANCE, history(2000));
    await h.controller.loadInstrument(RELIANCE);
    expect(h.read).not.toHaveBeenCalled();
    expect(h.tab().rawBars).toHaveLength(2000);
  });

  it('allows the page only where earlier history cannot change what is drawn', () => {
    const blank = createBlankChartTab(1);
    expect(canShowHistoryPreview(blank, undefined, PAGE)).toBe(true);
    expect(canShowHistoryPreview({ ...blank, drawings: [{ id: 'fib' } as unknown as ChartDrawing] }, undefined, PAGE)).toBe(false);
    expect(canShowHistoryPreview({ ...blank, chartType: 'heikinAshi' }, undefined, PAGE)).toBe(false);
    const shown = [{ time: 0, open: 1, high: 1, low: 1, close: 1, volume: 1 }] as unknown as ChartTabState['rawBars'];
    expect(canShowHistoryPreview({ ...blank, rawBars: shown }, undefined, PAGE)).toBe(false);
    expect(canShowHistoryPreview(blank, { startIndex: 0, endIndex: PAGE }, PAGE)).toBe(false);
    expect(canShowHistoryPreview(blank, { startIndex: 0, endIndex: PAGE - 1 }, PAGE)).toBe(true);
  });

  it('discards a page that arrives after a newer instrument choice', async () => {
    const h = harness(); const late = deferred<EodDataResult>();
    h.read.mockImplementation(async (input) => {
      if (input.symbol === 'RELIANCE' && input.historyPage) return late.promise;
      return input.symbol === 'TCS' ? history(300, { symbol: 'TCS' }) : history(2000);
    });
    const first = h.controller.loadInstrument(RELIANCE);
    await h.controller.loadInstrument({ symbol: 'TCS', exchange: 'NSE' });
    late.resolve(history(2000, { page: PAGE })); await first;
    expect(h.tab().instrument?.symbol).toBe('TCS');
    expect(h.tab().rawBars).toHaveLength(300);
  });

  it('does not start the complete read after a database switch during the page', async () => {
    const h = harness(); const page = deferred<EodDataResult>();
    h.read.mockImplementation((input) => (input.historyPage ? page.promise : Promise.resolve(history(2000))));
    const load = h.controller.loadInstrument(RELIANCE);
    h.cache.clear(); h.setState({ snapshot: { activeDatabasePath: 'db-B' } as ChartStoreState['snapshot'] });
    page.resolve(history(2000, { page: PAGE })); await load;
    expect(h.read).toHaveBeenCalledTimes(1);
    expect(h.tab().rawBars).toHaveLength(0);
    expect(h.cache.read('db-A', RELIANCE, false, false, false)).toBeNull();
    expect(h.toast).not.toHaveBeenCalled();
  });

  it('ignores a page failure and still loads complete history', async () => {
    const h = harness();
    h.read.mockImplementation(async (input) => {
      if (input.historyPage) throw new Error('Missing or invalid chart history page.');
      return history(2000);
    });
    await h.controller.loadInstrument(RELIANCE);
    expect(h.tab().rawBars).toHaveLength(2000);
    expect(h.toast).not.toHaveBeenCalled();
  });

  it('clears a shown page when complete history fails', async () => {
    const h = harness();
    h.read.mockImplementation(async (input) => {
      if (input.historyPage) return history(2000, { page: PAGE });
      throw new Error('disk read failed');
    });
    await h.controller.loadInstrument(RELIANCE);
    expect(h.tab().rawBars).toHaveLength(0);
    expect(h.tab().displayBars).toHaveLength(0);
    expect(h.tab().loadedAdjusted).toBeNull();
    expect(h.getState().isLoadingBars).toBe(false);
    expect(h.toast).toHaveBeenCalledWith(expect.stringContaining('disk read failed'), 'error', 'Load Failure');
  });

  it('leaves an API without paging to the complete load', async () => {
    const h = harness(); const full = deferred<EodDataResult>();
    h.read.mockImplementation((input) => (input.historyPage ? Promise.resolve(history(2000)) : full.promise));
    const load = h.controller.loadInstrument(RELIANCE); await flush();
    expect(h.tab().rawBars).toHaveLength(0);
    expect(h.getState().isLoadingBars).toBe(true);
    full.resolve(history(2000)); await load;
    expect(h.tab().rawBars).toHaveLength(2000);
  });
});
