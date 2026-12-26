import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { OHLCBar } from '@/engine/types';
import { getChartsOnScreen, type ChartTilePreset } from '@/features/charts/chartLayoutPresets';
import { createChartTabSessionController } from '@/features/charts/chartTabSessionController';
import { createBlankChartTab } from '@/features/charts/chartTabWorkspaceService';
import { chartsOnScreen, deriveChartGroups, toChartGroupStates, type ChartGroupState } from '@/features/workspace/chartGroups';
import { getVisibleHydratableChartTabIds } from '@/features/workspace/chartRuntimeController';
import type { ChartStoreState, ChartTabState } from '@/store/chartStoreTypes';

// UX-25, part 1: one rule for which charts are on screen. The screen and the loaders use it.
//
// UX-26 changed the rule: the charts on screen are those of the active tab, whatever its grid.
// `getChartsOnScreen` with a chosen grid is still what says, for a workspace saved before the
// tabs, which of its charts were on screen together and so become one tab.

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

/** The tabs that a workspace saved before UX-26 gets when it is opened with this grid chosen. */
const tabsOfOldWorkspace = (chartTabs: ChartTabState[], activeChartTabId: string, grid: ChartTilePreset): ChartGroupState[] => {
  const derived = deriveChartGroups({ chartTabs, activeChartTabId, layoutMode: 'tile', tilePreset: grid });
  return toChartGroupStates(derived.groups, derived.groupIdByChartId, chartTabs);
};

/** One tab that holds the given charts. */
const oneTab = (chartTabs: ChartTabState[], grid: ChartTilePreset = 'auto'): ChartGroupState[] => [
  { id: chartTabs[0]!.id, grid, activeChartId: chartTabs[0]!.id, chartIds: chartTabs.map((tab) => tab.id) },
];

function harness(chartTabs: ChartTabState[], over: Partial<ChartStoreState> = {}) {
  let state = {
    chartTabs, chartGroups: oneTab(chartTabs), activeChartTabId: chartTabs[0]!.id, workspaceLayoutMode: 'tile', maximizedChartTabId: null,
    adjustedMode: false, includeDividendAdjustments: false, includeRightsAdjustments: false, ...over,
  } as ChartStoreState;
  const hydrateChartTabData = vi.fn(async (_tabId: string) => undefined);
  const session = createChartTabSessionController({
    getState: () => state,
    setState: (update) => {
      state = { ...state, ...(typeof update === 'function' ? update(state) : update) };
    },
    resetChartInteractionUi: vi.fn(),
    hydrateChartTabData,
  });
  const loaded = () => hydrateChartTabData.mock.calls.map(([tabId]) => tabId);
  return { session, getState: () => state, hydrateChartTabData, loaded };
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

          // UX-26: opened now, these charts are one tab, and the screen shows that tab.
          const chartGroups = tabsOfOldWorkspace(chartTabs, activeChartTabId, grid);
          const state = {
            chartTabs, chartGroups, activeChartTabId, workspaceLayoutMode: 'tile', maximizedChartTabId: null,
          } as ChartStoreState;
          expect(idsOf(chartsOnScreen(state)).sort()).toEqual([...onScreen].sort());

          // The loader after a change of the data reads the same charts.
          expect(getVisibleHydratableChartTabIds(state).sort()).toEqual([...onScreen].sort());

          // The loader of the tab actions: selecting the tab from another one reads exactly its charts.
          const other = chart(99, true);
          const h = harness([...chartTabs, other], {
            chartGroups: [...chartGroups, { id: other.id, grid: 'single', activeChartId: other.id, chartIds: [other.id] }],
            activeChartTabId: other.id,
          });
          if (onScreen.length === count) {
            h.session.activateChartTab(activeChartTabId);
            await settle();
            expect([...h.loaded()].sort()).toEqual([...onScreen].sort());
            // The selected chart is read first.
            expect(h.loaded()[0]).toBe(activeChartTabId);
          }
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

    // UX-26: a chart in a tab of its own is alone on screen; in a tab of several, all are, or the maximized one.
    const fourAndFour: ChartGroupState[] = [
      ...['t0', 't1', 't2', 't3'].map((id): ChartGroupState => ({ id, grid: 'single', activeChartId: id, chartIds: [id] })),
      { id: 't4', grid: '2x2', activeChartId: 't5', chartIds: ['t4', 't5', 't6', 't7'] },
    ];
    const state = { chartTabs, chartGroups: fourAndFour, activeChartTabId: 't1', workspaceLayoutMode: 'single', maximizedChartTabId: null } as ChartStoreState;
    expect(getVisibleHydratableChartTabIds(state)).toEqual(['t1']);
    expect(getVisibleHydratableChartTabIds({ ...state, activeChartTabId: 't5' })).toEqual(['t4', 't5', 't6', 't7']);
    expect(getVisibleHydratableChartTabIds({ ...state, activeChartTabId: 't6', maximizedChartTabId: 't6' })).toEqual(['t6']);
    // A maximized chart of another tab does not count.
    expect(getVisibleHydratableChartTabIds({ ...state, activeChartTabId: 't1', maximizedChartTabId: 't6' })).toEqual(['t1']);
    expect(idsOf(chartsOnScreen({ ...state, activeChartTabId: 'gone' }))).toEqual(['t0']);
  });

  it('is the one function of the screen and the three loaders, and none of them reads the grid preference', () => {
    const screen = source('src/RootApp.tsx');
    expect(screen).toContain('chartsOnScreen({');
    expect(screen).not.toContain('getPresetVisibleTileTabs');
    expect(screen).not.toContain("useUiPreference('tilePreset')");
    for (const path of [
      'src/features/workspace/chartRuntimeController.ts',
      'src/features/workspace/chartSnapshotHydrationService.ts',
      'src/features/charts/chartTabSessionController.ts',
    ]) {
      const text = source(path);
      expect(text).toContain('chartsOnScreen(');
      expect(text).not.toContain('getVisibleTileTabs');
      expect(text).not.toContain('getChartsOnScreen(');
      // The UI preferences stay out of the services.
      expect(text).not.toContain('uiPreferences');
    }
  });

  it('reads the charts of a tab that a moved chart shows, and nothing for a move inside a tab', async () => {
    // Three charts in one tab, loaded. The second tab has two charts that were never on screen.
    const chartTabs = charts(5, [0, 1, 2]);
    const chartGroups: ChartGroupState[] = [
      { id: 't0', grid: 'auto', activeChartId: 't0', chartIds: ['t0', 't1', 't2'] },
      { id: 't3', grid: 'auto', activeChartId: 't3', chartIds: ['t3', 't4'] },
    ];
    const h = harness(chartTabs, { chartGroups });
    h.session.moveChartInGroup('t1', 1);
    h.session.moveChartTab('t0', 1);
    await settle();
    expect(idsOf(h.getState().chartTabs)).toEqual(['t3', 't4', 't0', 't2', 't1']);
    expect(h.loaded()).toEqual([]);

    h.session.moveChartToGroup('t1', 't3');
    await settle();
    expect(h.getState().activeChartTabId).toBe('t1');
    expect([...h.loaded()].sort()).toEqual(['t3', 't4']);
  });

  it('keeps every chart of a tab on screen whatever its grid, so another grid reads nothing', async () => {
    const h = harness(charts(3, [0, 1, 2]));
    h.session.setChartGroupGrid('t0', '1+2');
    h.session.setChartGroupGrid('t0', 'auto');
    // A grid with more places is filled with blank charts, which have nothing to read.
    h.session.setChartGroupGrid('t0', '2x2');
    await settle();
    expect(h.getState().chartTabs).toHaveLength(4);
    expect(h.getState().chartGroups[0]).toMatchObject({ grid: '2x2' });
    expect(idsOf(chartsOnScreen(h.getState()))).toEqual(idsOf(h.getState().chartTabs));
    expect(h.loaded()).toEqual([]);
  });

  it('never reads the same chart twice for one action', async () => {
    const other = chart(9, true);
    const chartTabs = [...charts(4), other];
    const h = harness(chartTabs, {
      chartGroups: [...oneTab(chartTabs.slice(0, 4)), { id: 't9', grid: 'single', activeChartId: 't9', chartIds: ['t9'] }],
      activeChartTabId: 't9',
    });
    // Selecting a tab of four charts reads each of them once: the selected one, then the others.
    h.session.activateChartTab('t1');
    await settle();
    expect(h.loaded()).toEqual(['t1', 't0', 't2', 't3']);
  });

  it('reads the charts of the tab after a maximized chart is restored, a closed tab and an opened tab', async () => {
    const restored = harness(charts(6, [0]));
    restored.session.toggleChartMaximize('t0');
    restored.session.toggleChartMaximize('t0');
    await settle();
    // UX-26: every chart of the tab is on screen again, so all of them are read.
    expect([...restored.loaded()].sort()).toEqual(['t1', 't2', 't3', 't4', 't5']);

    // Closing the tab shown shows the tab before it.
    const two = charts(3, [2]);
    const closed = harness(two, {
      chartGroups: [...oneTab(two.slice(0, 2)), { id: 't2', grid: 'single', activeChartId: 't2', chartIds: ['t2'] }],
      activeChartTabId: 't2',
    });
    closed.session.closeChartTab('t2');
    await settle();
    expect([...closed.loaded()].sort()).toEqual(['t0', 't1']);

    // An arrangement opens its charts as one new tab.
    const opened = harness(charts(1, [0]));
    const added = [chart(5), chart(6), chart(7)];
    opened.session.openChartGroup({ charts: added, grid: '1+2' });
    await settle();
    expect(opened.getState().chartGroups.map((group) => group.chartIds)).toEqual([['t0'], ['t5', 't6', 't7']]);
    expect(opened.getState().chartGroups[1]!.grid).toBe('1+2');
    expect([...opened.loaded()].sort()).toEqual(['t5', 't6', 't7']);
  });

  it('repairs the tabs on each change of the store, and saves when a tab changes', () => {
    const store = source('src/store/chartStore.ts').replace(/\r\n/g, '\n');
    // UX-26: the grid is in the tabs of the store, no longer a preference that the store watches.
    expect(store).toContain('  store.setState = set;');
    expect(store).toContain('withRepairedChartGroups(state, typeof partial === \'function\' ? partial(state) : partial)');
    expect(store).toContain('    state.chartTabs === previousState.chartTabs &&\n    state.chartGroups === previousState.chartGroups &&');
    expect(store).not.toContain('subscribeUiPreferences');
    // A workspace saved before the tabs still waits for the grid chosen then.
    expect(store).toContain('whenTilePresetReady: whenUiPreferencesHydrated,');
  });
});
