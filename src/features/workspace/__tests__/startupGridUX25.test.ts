import { afterEach, describe, expect, it, vi } from 'vitest';
import { createInstrumentDataCache } from '@/features/charts/chartInstrumentHydrationService';
import type { ChartTilePreset } from '@/features/charts/chartLayoutPresets';
import { createBlankChartTab } from '@/features/charts/chartTabWorkspaceService';
import { createChartSnapshotHydrationController } from '@/features/workspace/chartSnapshotHydrationService';
import { stringifyWorkspaceState } from '@/features/workspace/workspacePersistence';
import type { DesktopApi, EodDataResult } from '@/platform';
import type { ChartStoreState } from '@/store/chartStoreTypes';

// UX-25, part 1: at startup the chosen grid is waited for, and it decides which charts are read.

const startup = vi.hoisted(() => ({ workspace: vi.fn() }));
vi.mock('@/features/workspace/workspacePersistence', async (original) => ({
  ...await original<object>(), readPersistedWorkspace: startup.workspace,
}));
vi.mock('@/features/charts/chartSheetWorkspaceService', async (original) => ({
  ...await original<object>(), restoreWorkspaceState: (workspace: unknown) => workspace,
}));
vi.mock('@/features/workspace/databaseSettingsService', () => ({
  readDatabaseDefaultPriceMode: async () => 'raw',
}));
vi.mock('@/features/workspace/databaseSnapshotService', () => ({
  loadDeferredDbStats: async () => null, loadSnapshotHydrationDetails: async () => ({ watchlists: [] }),
}));

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

const result = (symbol: string): EodDataResult => ({
  requestedSymbol: symbol, requestedExchange: 'NSE', adjusted: false,
  includeDividendAdjustments: false, includeRightsAdjustments: false,
  instrument: { symbol, exchange: 'NSE' }, events: [],
  bars: [{ date: '2015-11-09', open: 10, high: 10, low: 10, close: 10, volume: 10 }],
} as EodDataResult);

const sevenCharts = () => Array.from({ length: 7 }, (_, index) => {
  const instrument = { symbol: `S${index}`, exchange: 'NSE' };
  return { ...createBlankChartTab(index + 1), id: `t${index}`, instrument, requestedInstrument: instrument };
});

function harness(grid: ChartTilePreset, whenTilePresetReady: () => Promise<void>) {
  let state = {
    chartTabs: [createBlankChartTab(1)], activeChartTabId: '', snapshot: null,
    adjustedMode: false, includeDividendAdjustments: false, includeRightsAdjustments: false, isLoadingBars: false,
    addToast: vi.fn(),
  } as unknown as ChartStoreState;
  const read = vi.fn(async (input: { symbol: string }) => result(input.symbol));
  const setAutosaveSignature = vi.fn();
  const hydration = createChartSnapshotHydrationController({
    getApi: () => ({ getEodData: read }) as unknown as DesktopApi,
    getState: () => state,
    setState: (update) => {
      state = { ...state, ...(typeof update === 'function' ? update(state) : update) };
    },
    instrumentDataCache: createInstrumentDataCache(),
    clearWorkspaceAutosaveTimer: vi.fn(), closeImportDialogUi: vi.fn(), resetChartInteractionUi: vi.fn(),
    resolveSelectedWatchlistId: () => null, setAutosaveSignature,
    getTilePreset: () => grid,
    whenTilePresetReady,
  });
  const symbolsRead = () => read.mock.calls.map(([input]) => input.symbol);
  return { hydration, read, setAutosaveSignature, symbolsRead, getState: () => state };
}

const snapshot = { activeDatabasePath: 'db-A', watchlists: [] } as unknown as NonNullable<ChartStoreState['snapshot']>;

/** UX-27: the text of a save has the links of each tab, written last in the tab. None is on in these tests. */
const withEmptyLinks = (text: string): string => {
  const workspace = JSON.parse(text) as { chartGroups: Array<Record<string, unknown>> };
  workspace.chartGroups.forEach((group) => { group.links = {}; });
  return JSON.stringify(workspace);
};

describe('UX-25 the grid at startup', () => {
  it('waits for the chosen grid, then reads the charts of that grid and no others', async () => {
    vi.useFakeTimers(); vi.stubGlobal('window', { setTimeout });
    let gridRead: () => void = () => undefined;
    const h = harness('2x2', () => new Promise<void>((done) => { gridRead = done; }));
    const chartTabs = sevenCharts();
    startup.workspace.mockResolvedValue({ chartTabs, activeChartTabId: 't0', layoutMode: 'tile' });

    await h.hydration.applySnapshot(snapshot);
    await vi.advanceTimersByTimeAsync(200);
    // Nothing is chosen before the grid is known.
    expect(h.read).not.toHaveBeenCalled();
    expect(h.setAutosaveSignature).not.toHaveBeenCalled();
    expect(h.hydration.isRestoringWorkspace()).toBe(true);

    gridRead();
    await vi.advanceTimersByTimeAsync(45);
    await vi.waitFor(() => expect(h.read).toHaveBeenCalledTimes(4));
    await vi.advanceTimersByTimeAsync(200);
    expect(h.symbolsRead()).toEqual(['S0', 'S1', 'S2', 'S3']);

    // Opening alone must write nothing: the save text of the same grid is taken as the stored one.
    // UX-27: a save also writes the links of each tab, empty here.
    const expected = withEmptyLinks(stringifyWorkspaceState({ chartTabs, activeChartTabId: 't0', workspaceLayoutMode: 'tile', chartGroupsGrid: '2x2' }));
    expect(h.setAutosaveSignature).toHaveBeenCalledTimes(1);
    expect(h.setAutosaveSignature).toHaveBeenCalledWith(expected);
    expect(JSON.parse(expected).chartGroups[0]).toEqual({ id: 't0', grid: '2x2', activeChartId: 't0', links: {} });
    vi.clearAllTimers();
  });

  it('uses the automatic grid when the chosen grid cannot be read', async () => {
    vi.useFakeTimers(); vi.stubGlobal('window', { setTimeout });
    const h = harness('2x2', () => Promise.reject(new Error('settings not readable')));
    const chartTabs = sevenCharts();
    startup.workspace.mockResolvedValue({ chartTabs, activeChartTabId: 't0', layoutMode: 'tile' });

    await h.hydration.applySnapshot(snapshot);
    await vi.advanceTimersByTimeAsync(45);
    await vi.waitFor(() => expect(h.read).toHaveBeenCalledTimes(6));
    await vi.advanceTimersByTimeAsync(200);
    expect(h.symbolsRead()).toEqual(['S0', 'S1', 'S2', 'S3', 'S4', 'S5']);
    expect(h.setAutosaveSignature).toHaveBeenCalledWith(
      withEmptyLinks(stringifyWorkspaceState({ chartTabs, activeChartTabId: 't0', workspaceLayoutMode: 'tile', chartGroupsGrid: 'auto' })),
    );
    vi.clearAllTimers();
  });

  it('reads only the active chart in single mode, whatever the grid', async () => {
    vi.useFakeTimers(); vi.stubGlobal('window', { setTimeout });
    const h = harness('2x2', () => Promise.resolve());
    startup.workspace.mockResolvedValue({ chartTabs: sevenCharts(), activeChartTabId: 't3', layoutMode: 'single' });

    await h.hydration.applySnapshot(snapshot);
    await vi.advanceTimersByTimeAsync(45);
    await vi.advanceTimersByTimeAsync(200);
    expect(h.symbolsRead()).toEqual(['S3']);
    vi.clearAllTimers();
  });
});
