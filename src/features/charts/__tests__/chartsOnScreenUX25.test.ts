import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { OHLCBar } from '@/engine/types';
import { getChartsOnScreen, type ChartTilePreset } from '@/features/charts/chartLayoutPresets';
import { createChartTabSessionController } from '@/features/charts/chartTabSessionController';
import { createBlankChartTab } from '@/features/charts/chartTabWorkspaceService';
import { getVisibleHydratableChartTabIds } from '@/features/workspace/chartRuntimeController';
import type { ChartStoreState, ChartTabState } from '@/store/chartStoreTypes';

// UX-25, part 1: one rule for which charts are on screen. The screen and the loaders use it.

const source = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');

const GRIDS: ReadonlyArray<[ChartTilePreset, number]> = [['auto', 6], ['2x1', 2], ['1x2', 2], ['2x2', 4], ['1+2', 3]];
const COUNTS = [1, 3, 6, 8];

const bar: OHLCBar = { date: '2026-12-01', timestamp: Date.UTC(2026, 11, 1), open: 10, high: 11, low: 9, close: 10, volume: 1 };

/** A chart with a symbol. One that is not loaded has no bars yet. */
const chart = (index: number, loaded = false): ChartTabState => {
  const instrument = { symbol: `S${index}`, exchange: 'NSE' };
  return {
    ...createBlankChartTab(index + 1), id: `t${index}`, title: `NSE:S${index}`, instrument, requestedInstrument: instrument,
    ...(loaded
      ? { rawBars: [bar], displayBars: [bar], loadedAdjusted: false, loadedDividendAdjusted: false, loadedRightsAdjusted: false }
      : {}),
  };
};
const charts = (count: number, loadedIds: readonly number[] = []) =>
  Array.from({ length: count }, (_, index) => chart(index, loadedIds.includes(index)));

function harness(chartTabs: ChartTabState[], over: Partial<ChartStoreState> = {}, grid: ChartTilePreset = 'auto') {
  let state = {
    chartTabs, activeChartTabId: chartTabs[0]!.id, workspaceLayoutMode: 'tile', maximizedChartTabId: null,
    adjustedMode: false, includeDividendAdjustments: false, includeRightsAdjustments: false, ...over,
  } as ChartStoreState;
  const held = { grid };
  const hydrateChartTabData = vi.fn(async (_tabId: string) => undefined);
  const session = createChartTabSessionController({
    getState: () => state,
    setState: (update) => {
      state = { ...state, ...(typeof update === 'function' ? update(state) : update) };
    },
    resetChartInteractionUi: vi.fn(),
    hydrateChartTabData,
    getTilePreset: () => held.grid,
  });
  const loaded = () => hydrateChartTabData.mock.calls.map(([tabId]) => tabId);
  return { session, getState: () => state, held, hydrateChartTabData, loaded };
}

const settle = async () => {
  for (let turn = 0; turn < 40; turn += 1) await Promise.resolve();
};

const idsOf = (tabs: ReadonlyArray<{ id: string }>) => tabs.map((tab) => tab.id);

describe('UX-25 one rule for the charts on screen', () => {
  describe.each(GRIDS)('grid %s', (grid, slots) => {
    describe.each(COUNTS)('with %i charts', (count) => {
      it.each([['inside', 0], ['outside', count - 1]] as const)(
        'gives the screen and the loaders the same charts, the active chart %s the first places',
        async (_where, activeIndex) => {
          const chartTabs = charts(count);
          const activeChartTabId = `t${activeIndex}`;

          const onScreen = idsOf(getChartsOnScreen({
            chartTabs, activeChartTabId, layoutMode: 'tile', maximizedChartTabId: null, tilePreset: grid,
          }));
          expect(onScreen).toHaveLength(Math.min(count, slots));
          expect(onScreen).toContain(activeChartTabId);
          expect(new Set(onScreen).size).toBe(onScreen.length);

          // The loader after a change of the data.
          const state = {
            chartTabs, activeChartTabId, workspaceLayoutMode: 'tile', maximizedChartTabId: null,
          } as ChartStoreState;
          expect(getVisibleHydratableChartTabIds(state, grid)).toEqual(onScreen);

          // The loader of the tab actions: going to the grid reads exactly the charts on screen.
          const h = harness(chartTabs, { activeChartTabId, workspaceLayoutMode: 'single' }, grid);
          h.session.setLayoutMode('tile');
          await settle();
          expect([...h.loaded()].sort()).toEqual([...onScreen].sort());
        },
      );
    });
  });

  it('shows one chart in single mode and the maximized chart over a grid', () => {
    const chartTabs = charts(8);
    const single = { chartTabs, activeChartTabId: 't5', layoutMode: 'single', maximizedChartTabId: null, tilePreset: '2x2' as const };
    expect(idsOf(getChartsOnScreen(single))).toEqual(['t5']);
    expect(idsOf(getChartsOnScreen({ ...single, layoutMode: 'tile', maximizedChartTabId: 't6' }))).toEqual(['t6']);
    // An active id that is not there falls back to the first chart, as before.
    expect(idsOf(getChartsOnScreen({ ...single, activeChartTabId: 'gone' }))).toEqual(['t0']);

    const state = { chartTabs, activeChartTabId: 't5', workspaceLayoutMode: 'single', maximizedChartTabId: null } as ChartStoreState;
    expect(getVisibleHydratableChartTabIds(state, '2x2')).toEqual(['t5']);
    expect(getVisibleHydratableChartTabIds({ ...state, workspaceLayoutMode: 'tile', maximizedChartTabId: 't6' }, '2x2')).toEqual(['t6']);
  });

  it('is the one function of the screen and the three loaders, and they get the grid through their deps', () => {
    const screen = source('src/RootApp.tsx');
    expect(screen).toContain('getChartsOnScreen({');
    expect(screen).not.toContain('getPresetVisibleTileTabs');
    for (const path of [
      'src/features/workspace/chartRuntimeController.ts',
      'src/features/workspace/chartSnapshotHydrationService.ts',
      'src/features/charts/chartTabSessionController.ts',
    ]) {
      const text = source(path);
      expect(text).toContain('getChartsOnScreen({');
      expect(text).not.toContain('getVisibleTileTabs');
      expect(text).toContain('getTilePreset?: () => ChartTilePreset;');
      // The UI preferences stay out of the services.
      expect(text).not.toContain('uiPreferences');
    }
  });

  it('reads a hidden chart that a move brings into the grid, and nothing for a move inside the grid', async () => {
    // 2 x 2 shows four charts. The sixth chart was never on screen, so it has no bars.
    const h = harness(charts(6, [0, 1, 2, 3, 4]), {}, '2x2');
    h.session.moveChartTab('t1', 2);
    await settle();
    expect(h.loaded()).toEqual([]);

    h.session.moveChartTab('t5', 1);
    await settle();
    expect(idsOf(h.getState().chartTabs).slice(0, 4)).toContain('t5');
    expect(h.loaded()).toEqual(['t5']);
  });

  it('reads the charts that another grid brings on screen, and only those', async () => {
    const h = harness(charts(6, [0, 1]), {}, '2x1');
    h.held.grid = '2x2';
    h.session.loadChartsBroughtOnScreenByGrid('2x1');
    await settle();
    expect(h.loaded()).toEqual(['t2', 't3']);

    // A smaller grid, or the same grid in single mode, brings nothing on screen.
    h.hydrateChartTabData.mockClear();
    h.held.grid = '2x1';
    h.session.loadChartsBroughtOnScreenByGrid('2x2');
    h.session.setLayoutMode('single');
    h.held.grid = '2x2';
    h.session.loadChartsBroughtOnScreenByGrid('2x1');
    await settle();
    expect(h.loaded()).toEqual([]);
  });

  it('never reads the same chart twice for one action', async () => {
    // A layout preset chosen in single mode changes the grid and the mode in one action.
    const h = harness(charts(6, [0]), { workspaceLayoutMode: 'single' }, '2x1');
    h.held.grid = '2x2';
    h.session.setLayoutMode('tile');
    h.session.loadChartsBroughtOnScreenByGrid('2x1');
    h.session.loadChartsBroughtOnScreenByGrid('2x1');
    await settle();
    expect([...h.loaded()].sort()).toEqual(['t1', 't2', 't3']);
  });

  it('reads the charts of the chosen grid after a maximized chart is restored, a close and an arrangement', async () => {
    const restored = harness(charts(6, [0]), {}, '2x2');
    restored.session.toggleChartMaximize('t0');
    restored.session.toggleChartMaximize('t0');
    await settle();
    // Charts 5 and 6 are outside 2 x 2 and are not read early.
    expect([...restored.loaded()].sort()).toEqual(['t1', 't2', 't3']);

    const closed = harness(charts(3, [0, 1]), {}, '2x1');
    closed.session.closeChartTab('t1');
    await settle();
    expect(closed.loaded()).toEqual(['t2']);

    const arranged = harness(charts(5), { workspaceLayoutMode: 'single' }, '1+2');
    arranged.session.arrangeCharts({ chartTabs: arranged.getState().chartTabs, activeChartTabId: 't0', layoutMode: 'tile' });
    await settle();
    expect([...arranged.loaded()].sort()).toEqual(['t0', 't1', 't2']);
  });

  it('reads the new charts and starts a save when the grid changes, also when the preference arrives late', () => {
    const store = source('src/store/chartStore.ts').replace(/\r\n/g, '\n');
    expect(store).toContain(`      queueMicrotask(() => {
        chartTabSession.loadChartsBroughtOnScreenByGrid(previous);
        scheduleWorkspaceAutosave();
      });`);
    expect(store).toContain('subscribeUiPreferences(() => {');
    expect(store).toContain('whenTilePresetReady: whenUiPreferencesHydrated,');
  });
});
