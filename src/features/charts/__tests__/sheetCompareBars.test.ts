import { describe, expect, it, vi } from 'vitest';
import type { ChartCompareOverlay } from '@/engine/types';
import { createInstrumentDataCache } from '@/features/charts/chartInstrumentHydrationService';
import { createChartTabSessionController } from '@/features/charts/chartTabSessionController';
import { createBlankChartTab } from '@/features/charts/chartTabWorkspaceService';
import { repairChartGroups } from '@/features/workspace/chartGroups';
import { createChartSnapshotHydrationController } from '@/features/workspace/chartSnapshotHydrationService';
import type { DesktopApi, EodDataResult } from '@/platform';
import type { ChartStoreState, ChartTabState } from '@/store/chartStoreTypes';

// A sheet is saved with its compare symbols but without their bars. After a switch to a sheet of the
// same time frame and chart type nothing read them, so the compare line was gone.

const NIFTY = { symbol: 'NIFTY', exchange: 'NSE' };
const TCS = { symbol: 'TCS', exchange: 'NSE' };

const result = (symbol: string): EodDataResult => ({
  requestedSymbol: symbol, requestedExchange: 'NSE', adjusted: false, includeDividendAdjustments: false, includeRightsAdjustments: false,
  instrument: { symbol, exchange: 'NSE' }, events: [],
  bars: ['2026-12-01', '2026-12-02', '2026-12-03'].map((date, index) => ({
    date, open: 100 + index, high: 103 + index, low: 99, close: 101 + index, volume: 10,
  })),
}) as unknown as EodDataResult;

const compareWith = (instrument: typeof TCS): ChartCompareOverlay => ({
  id: `compare-${instrument.symbol}`, instrument, color: '#6a9bcc', rawBars: [], displayBars: [],
});

/** The store's actions on sheets with the real read of a chart. */
function harness() {
  const chart: ChartTabState = { ...createBlankChartTab(1), id: 'c1', instrument: NIFTY, requestedInstrument: NIFTY };
  let state = {
    chartTabs: [chart], chartGroups: [], activeChartTabId: 'c1', workspaceLayoutMode: 'single', maximizedChartTabId: null,
    snapshot: { activeDatabasePath: 'db' }, isLoadingBars: false,
    adjustedMode: false, includeDividendAdjustments: false, includeRightsAdjustments: false,
  } as unknown as ChartStoreState;
  state = { ...state, ...repairChartGroups(state) } as ChartStoreState;
  const getEodData = vi.fn(async ({ symbol }: { symbol: string }) => result(symbol));
  const instrumentDataCache = createInstrumentDataCache();
  const reportLoadError = vi.fn();
  const deps = {
    getState: () => state,
    setState: (update: Partial<ChartStoreState> | ((value: ChartStoreState) => Partial<ChartStoreState>)) => {
      state = { ...state, ...(typeof update === 'function' ? update(state) : update) };
    },
    resetChartInteractionUi: vi.fn(),
  };
  const hydration = createChartSnapshotHydrationController({
    ...deps, getApi: () => ({ getEodData }) as unknown as DesktopApi, instrumentDataCache, reportLoadError,
    clearWorkspaceAutosaveTimer: vi.fn(), closeImportDialogUi: vi.fn(), resolveSelectedWatchlistId: () => null, setAutosaveSignature: vi.fn(),
  });
  const session = createChartTabSessionController({ ...deps, hydrateChartTabData: (tabId) => hydration.hydrateChartTabData(tabId) });
  const shown = () => state.chartTabs[0]!;
  const change = (over: Partial<ChartTabState>) => {
    state = { ...state, chartTabs: [{ ...shown(), ...over }] };
  };
  return { session, hydration, instrumentDataCache, getEodData, reportLoadError, shown, change, getState: () => state };
}

const settle = async () => {
  for (let turn = 0; turn < 60; turn += 1) await Promise.resolve();
};

/** A chart with a compare symbol on the sheet "1", and the sheet "2", which is shown, without one. */
async function twoSheets() {
  const h = harness();
  h.change({ compareOverlays: [compareWith(TCS)] });
  await h.hydration.hydrateChartTabData('c1');
  expect(h.shown().compareOverlays[0]!.displayBars).toHaveLength(3);
  h.session.saveCurrentAsSheet('c1', '2');
  return h;
}

describe('a compare symbol of a sheet has its bars', () => {
  it('after a switch to its sheet with the same time frame and chart type', async () => {
    const h = await twoSheets();

    h.session.loadSheet('c1', h.shown().sheets[0]!.id);
    await settle();

    expect(h.shown().compareOverlays.map(({ id }) => id)).toEqual(['compare-TCS']);
    expect(h.shown().compareOverlays[0]!.rawBars).toHaveLength(3);
    expect(h.shown().compareOverlays[0]!.displayBars).toHaveLength(3);
    expect(h.getState().isLoadingBars).toBe(false);
    expect(h.reportLoadError).not.toHaveBeenCalled();
  });

  it('after Delete of the sheet next to it', async () => {
    const h = await twoSheets();

    h.session.deleteSheet('c1', h.shown().sheets[1]!.id);
    await settle();

    expect(h.shown().compareOverlays[0]!.displayBars).toHaveLength(3);
  });

  it('and a switch to a sheet like it without a compare symbol reads nothing', async () => {
    const h = await twoSheets();
    h.session.loadSheet('c1', h.shown().sheets[0]!.id);
    await settle();
    h.getEodData.mockClear();
    h.instrumentDataCache.clear();

    h.session.loadSheet('c1', h.shown().sheets[1]!.id);
    await settle();

    expect(h.shown().compareOverlays).toEqual([]);
    expect(h.getEodData).not.toHaveBeenCalled();
  });
});

describe('a read that ends after the chart was given other compare symbols', () => {
  it('does not put the compare symbol of one sheet on the next', async () => {
    const h = await twoSheets();
    h.instrumentDataCache.clear();
    const waiting: Array<() => void> = [];
    h.getEodData.mockImplementation(({ symbol }) => new Promise((resolve) => {
      waiting.push(() => resolve(result(symbol)));
    }));
    h.session.loadSheet('c1', h.shown().sheets[0]!.id);
    await settle();
    expect(waiting.length).toBeGreaterThan(0);

    // Back on the sheet "2" before the read has ended.
    h.session.loadSheet('c1', h.shown().sheets[1]!.id);
    for (let turn = 0; turn < 4; turn += 1) {
      waiting.splice(0).forEach((end) => end());
      await settle();
    }

    expect(h.shown().activeSheetId).toBe(h.shown().sheets[1]!.id);
    expect(h.shown().compareOverlays).toEqual([]);
    expect(h.getState().isLoadingBars).toBe(false);
  });
});
