import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChartDrawing, ChartTimeframe, OHLCBar } from '@/engine/types';
import { createChartIntradayController, intradayChartKey, needsIntradayLoad } from '@/features/charts/chartIntradayBarsService';
import { buildSaveCurrentAsSheetState, restoreWorkspaceState } from '@/features/charts/chartSheetWorkspaceService';
import { createChartTabSessionController } from '@/features/charts/chartTabSessionController';
import { copyChartTab, createBlankChartTab } from '@/features/charts/chartTabWorkspaceService';
import {
  MAX_CLOSED_CHARTS,
  MAX_CLOSED_CHART_TABS,
  clearClosedChartTabs,
  useClosedChartTabsStore,
  type ClosedChartTabsEntry,
} from '@/features/charts/closedChartTabs';
import { MAX_CHARTS_IN_TAB, chartsOnScreen, repairChartGroups, type ChartGroupState } from '@/features/workspace/chartGroups';
import {
  chartGroupsOfPersistedWorkspace,
  parsePersistedWorkspace,
  stringifyWorkspaceState,
  type PersistedChartWorkspace,
} from '@/features/workspace/workspacePersistence';
import type { IntradayHistoryBar, IntradayHistoryInput, IntradayHistoryResult } from '@/platform';
import { useChartStore } from '@/store/chartStore';
import type { ChartStoreState, ChartTabState } from '@/store/chartStoreTypes';

// UX-26, step 2 of "several charts in one tab": tabs hold charts. The tab actions, a closed tab
// that comes back whole, old layouts, and what is read when.

const source = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8').replace(/\r\n/g, '\n');

const bar = (day: number): OHLCBar => ({
  date: `2026-12-0${day}`, timestamp: Date.UTC(2026, 11, day), open: 10, high: 11, low: 9, close: 10, volume: 1,
});
const level = (id: string, price = 10) => ({ id, kind: 'hline', price, color: '#fff', locked: false }) as unknown as ChartDrawing;
const indicator = (id: string) => ({ id, kind: 'SMA', period: 20 }) as unknown as ChartTabState['indicators'][number];

/** A loaded chart with a symbol. */
const tab = (id: string, symbol: string, timeframe: ChartTimeframe = 'D', over: Partial<ChartTabState> = {}): ChartTabState => ({
  ...createBlankChartTab(1), id, timeframe, title: `NSE:${symbol}`,
  instrument: { symbol, exchange: 'NSE' }, requestedInstrument: { symbol, exchange: 'NSE' },
  rawBars: [bar(1), bar(2), bar(3)], displayBars: [bar(1), bar(2), bar(3)],
  loadedAdjusted: false, loadedDividendAdjusted: false, loadedRightsAdjusted: false,
  ...over,
});
const group = (id: string, chartIds: string[], over: Partial<ChartGroupState> = {}): ChartGroupState => ({
  id, grid: chartIds.length > 1 ? 'auto' : 'single', activeChartId: chartIds[0]!, chartIds, ...over,
});

function harness(chartTabs: ChartTabState[], chartGroups: ChartGroupState[], activeChartTabId = chartTabs[0]!.id, tilePreset?: () => '2x2') {
  let state = {
    chartTabs, chartGroups, activeChartTabId, workspaceLayoutMode: 'single', maximizedChartTabId: null,
    adjustedMode: false, includeDividendAdjustments: false, includeRightsAdjustments: false,
  } as ChartStoreState;
  // As the store does: the state starts repaired.
  state = { ...state, ...repairChartGroups(state) } as ChartStoreState;
  const messages: ClosedChartTabsEntry[] = [];
  const hydrateChartTabData = vi.fn(async (_tabId: string) => undefined);
  const session = createChartTabSessionController({
    getState: () => state,
    setState: (update) => {
      state = { ...state, ...(typeof update === 'function' ? update(state) : update) };
    },
    resetChartInteractionUi: vi.fn(),
    hydrateChartTabData,
    onChartTabsClosed: (entry) => messages.push(entry),
    ...(tilePreset ? { getTilePreset: tilePreset } : {}),
  });
  const ids = () => state.chartTabs.map((item) => item.id);
  const tabs = () => state.chartGroups.map((item) => item.chartIds.join(','));
  const loaded = () => hydrateChartTabData.mock.calls.map(([tabId]) => tabId);
  return { session, getState: () => state, messages, hydrateChartTabData, ids, tabs, loaded };
}

/** NIFTY in four time frames in one tab named "Index", between two tabs of one chart. */
function fourInOne(active = 'n2') {
  let nifty = [tab('n1', 'NIFTY', '1m'), tab('n2', 'NIFTY', '5m', { drawings: [level('line-1'), level('line-2', 12)], indicators: [indicator('sma-1')] }),
    tab('n3', 'NIFTY', '15m'), tab('n4', 'NIFTY', '1h', { drawings: [level('line-3')] })];
  // The third chart has three sheets: the one it opened on, "1" (30 December 2026), and two made by "+".
  nifty = buildSaveCurrentAsSheetState(nifty, 'n3', 'First')!.chartTabs;
  nifty = nifty.map((item) => (item.id === 'n3' ? { ...item, drawings: [level('on-first')] } : item));
  nifty = buildSaveCurrentAsSheetState(nifty, 'n3', 'Second')!.chartTabs;
  nifty = nifty.map((item) => (item.id === 'n3' ? { ...item, drawings: [level('on-second')] } : item));
  const chartTabs = [tab('before', 'AAA'), ...nifty, tab('after', 'ZZZ')];
  const chartGroups = [
    group('before', ['before']),
    group('n1', ['n1', 'n2', 'n3', 'n4'], { title: 'Index', grid: '2x2', activeChartId: 'n2' }),
    group('after', ['after']),
  ];
  return { chartTabs, chartGroups, h: harness(chartTabs, chartGroups, active) };
}

const settle = async () => {
  for (let turn = 0; turn < 40; turn += 1) await Promise.resolve();
};

beforeEach(() => clearClosedChartTabs());

describe('UX-26 the tab actions work on whole tabs', () => {
  it('closes a whole tab by the x of the tab, and only one chart by the x of a chart', () => {
    const { h } = fourInOne();
    h.session.closeChart('n3');
    expect(h.tabs()).toEqual(['before', 'n1,n2,n4', 'after']);
    expect(h.messages.at(-1)!.message).toBe('Closed NIFTY 15m');
    h.session.closeChartTab('n4');
    expect(h.tabs()).toEqual(['before', 'after']);
    expect(h.messages.at(-1)!.message).toBe('Closed Index');
    // The tab before the closed one is shown.
    expect(h.getState().activeChartTabId).toBe('before');
  });

  it('closes the last chart of a tab with the tab, and keeps the last tab open', () => {
    const one = harness([tab('a', 'AAA'), tab('b', 'BBB')], [], 'b');
    one.session.closeChart('b');
    expect(one.tabs()).toEqual(['a']);
    one.session.closeChart('a');
    one.session.closeChartTab('a');
    expect(one.tabs()).toEqual(['a']);
  });

  it('closes other tabs, tabs to the right and resets, as whole tabs', () => {
    const others = fourInOne().h;
    others.session.closeOtherChartTabs('n3');
    expect(others.tabs()).toEqual(['n1,n2,n3,n4']);
    expect(others.messages.at(-1)!.message).toBe('Closed 2 tabs');

    const right = fourInOne('after').h;
    right.session.closeChartTabsToRight('before');
    expect(right.tabs()).toEqual(['before']);
    expect(right.getState().activeChartTabId).toBe('before');

    const reset = fourInOne().h;
    reset.session.resetChartTab('n1');
    expect(reset.getState().chartTabs).toHaveLength(3);
    const blank = reset.getState().chartTabs[1]!;
    expect(blank.instrument).toBeNull();
    expect(reset.getState().chartGroups[1]).toEqual({ id: 'n1', grid: 'single', activeChartId: blank.id, chartIds: [blank.id] });
    expect(reset.messages.at(-1)!.message).toBe('Reset Index to blank');
  });

  it('copies one chart for + and Same Chart, and for Market Movers, and the whole tab for Duplicate Tab', () => {
    const { h } = fourInOne();
    h.session.duplicateChartTab('n2');
    expect(h.getState().chartGroups.map((item) => item.chartIds.length)).toEqual([1, 4, 1, 1]);
    const copy = h.getState().chartTabs[5]!;
    expect(copy).toMatchObject({ timeframe: '5m', instrument: { symbol: 'NIFTY' } });
    // The lines are copied under ids of their own, so that an alert follows the original only.
    expect(copy.drawings).toHaveLength(2);
    expect(copy.drawings.some((drawing) => ['line-1', 'line-2'].includes(drawing.id))).toBe(false);
    expect(h.getState().activeChartTabId).toBe(copy.id);

    h.session.duplicateChartGroup('n1');
    expect(h.getState().chartGroups.map((item) => item.chartIds.length)).toEqual([1, 4, 4, 1, 1]);
    expect(h.getState().chartGroups[2]).toMatchObject({ title: 'Index', grid: '2x2' });
    expect(new Set(h.ids()).size).toBe(h.ids().length);

    // Market Movers opens its symbol in a new single-chart tab (matching Sidebar). It must not copy a whole tab.
    for (const path of ['src/features/marketMovers/MarketMoversPanel.tsx', 'src/features/marketMovers/MarketMoversFullView.tsx']) {
      expect(source(path)).toContain('createChartTab();');
      expect(source(path)).not.toContain('duplicateChartGroup');
      expect(source(path)).not.toContain('duplicateChartTab');
    }
  });

  it('opens a new tab with one chart for New tab, whatever the tab shown holds', () => {
    const { h } = fourInOne();
    h.session.createChartTab();
    expect(h.getState().chartGroups.map((item) => item.chartIds.length)).toEqual([1, 4, 1, 1]);
    expect(h.getState().chartGroups[3]!.grid).toBe('single');
    expect(h.getState().workspaceLayoutMode).toBe('single');
    // The scanner, the watchlist and the Live window open a symbol through this same action.
    expect(source('src/features/charts/openInNewTab.ts')).toContain('store.createChartTab();');
  });

  it('adds a chart to the tab up to the limit, and says nothing more at the limit', () => {
    const { h } = fourInOne();
    h.session.addChartToGroup('n1');
    // The 2 x 2 grid was full, so the tab went to Auto-Tile.
    expect(h.getState().chartGroups[1]!.grid).toBe('auto');
    // UX-28 raised the limit from 6 to 10: the tab is filled to whatever the limit is.
    for (let count = 6; count <= MAX_CHARTS_IN_TAB; count += 1) h.session.addChartToGroup('n1');
    expect(h.getState().chartGroups[1]!.chartIds).toHaveLength(MAX_CHARTS_IN_TAB);
    const before = h.getState();
    h.session.addChartToGroup('n1');
    expect(h.getState()).toBe(before);
  });

  it('moves a chart each way: left, right, to a new tab and to another tab', () => {
    const { h } = fourInOne();
    h.session.moveChartInGroup('n2', -1);
    h.session.moveChartInGroup('n3', 1);
    expect(h.tabs()).toEqual(['before', 'n2,n1,n4,n3', 'after']);
    h.session.moveChartToNewGroup('n4');
    expect(h.tabs()).toEqual(['before', 'n2,n1,n3', 'n4', 'after']);
    expect(h.getState().activeChartTabId).toBe('n4');
    h.session.moveChartToGroup('n3', 'after');
    expect(h.tabs()).toEqual(['before', 'n2,n1', 'n4', 'after,n3']);
    expect(h.getState().activeChartTabId).toBe('n3');
    // Nothing was drawn anew, copied or lost on the way.
    expect(h.getState().chartTabs.find((item) => item.id === 'n3')!.sheets).toHaveLength(3);
    expect(h.getState().chartTabs.find((item) => item.id === 'n2')!.drawings.map((drawing) => drawing.id)).toEqual(['line-1', 'line-2']);
    // A moved tab keeps its charts together.
    h.session.moveChartTab('n1', 3);
    expect(h.tabs()).toEqual(['before', 'n4', 'after,n3', 'n2,n1']);
  });

  it('maximizes the selected chart for Single and closes nothing, and shows the tab again for a tile mode', () => {
    const { h } = fourInOne('n3');
    h.session.setLayoutMode('single');
    expect(h.getState()).toMatchObject({ maximizedChartTabId: 'n3', workspaceLayoutMode: 'single' });
    expect(h.tabs()).toEqual(['before', 'n1,n2,n3,n4', 'after']);
    expect(chartsOnScreen(h.getState()).map((item) => item.id)).toEqual(['n3']);
    h.session.setLayoutMode('single');
    expect(h.getState().maximizedChartTabId).toBe('n3');
    h.session.setLayoutMode('tile');
    expect(h.getState()).toMatchObject({ maximizedChartTabId: null, workspaceLayoutMode: 'tile' });
    // One chart alone in its tab fills the screen already.
    h.session.activateChartTab('before');
    h.session.setLayoutMode('single');
    expect(h.getState().maximizedChartTabId).toBeNull();
  });

  it('gives each tab its own grid and name', () => {
    const { h } = fourInOne();
    h.session.setChartGroupGrid('before', '2x1');
    h.session.renameChartGroup('before', 'Pair');
    expect(h.getState().chartGroups[0]).toMatchObject({ title: 'Pair', grid: '2x1' });
    expect(h.getState().chartGroups[0]!.chartIds).toHaveLength(2);
    expect(h.getState().chartGroups[1]).toMatchObject({ title: 'Index', grid: '2x2' });
    // A grid with fewer places than the tab has charts changes nothing.
    const before = h.getState();
    h.session.setChartGroupGrid('n1', '2x1');
    expect(h.getState()).toBe(before);
    h.session.renameChartGroup('n1', '');
    expect('title' in h.getState().chartGroups[1]!).toBe(false);
  });
});

describe('UX-26 a closed tab comes back whole (UX-21)', () => {
  it('returns a tab of 4 charts with its charts, their order, its grid, its name, drawings and sheets', async () => {
    const { h, chartTabs } = fourInOne('n2');
    const text = (state: ChartStoreState) => stringifyWorkspaceState({
      chartTabs: state.chartTabs, activeChartTabId: state.activeChartTabId, chartGroups: state.chartGroups,
    });
    const before = text(h.getState());
    h.session.closeChartTab('n2');
    expect(h.tabs()).toEqual(['before', 'after']);
    const [entry] = useClosedChartTabsStore.getState().entries;
    expect(entry!.tabs).toHaveLength(4);
    expect(entry!.groups).toEqual([{ id: 'n1', title: 'Index', grid: '2x2', activeChartId: 'n2' }]);

    expect(h.session.reopenClosedChartTab()).toBe(true);
    await settle();
    expect(h.tabs()).toEqual(['before', 'n1,n2,n3,n4', 'after']);
    expect(h.getState().chartGroups[1]).toEqual({ id: 'n1', title: 'Index', grid: '2x2', activeChartId: 'n2', chartIds: ['n1', 'n2', 'n3', 'n4'] });
    // The tab is shown again, on the chart that was selected in it.
    expect(h.getState().activeChartTabId).toBe('n2');
    // Saved, the workspace is the same text as before: every drawing, indicator, sheet and time frame.
    expect(text(h.getState())).toBe(before);
    const n3 = h.getState().chartTabs.find((item) => item.id === 'n3')!;
    expect(n3.sheets.map((sheet) => sheet.name)).toEqual(['1', 'First', 'Second']);
    expect(n3.activeSheetId).toBe(chartTabs.find((item) => item.id === 'n3')!.activeSheetId);
    expect(h.getState().chartTabs.find((item) => item.id === 'n2')!.drawings.map((drawing) => drawing.id)).toEqual(['line-1', 'line-2']);
    // The bars were not kept: every chart of the tab is read again, none of another tab.
    expect([...h.loaded()].sort()).toEqual(['n1', 'n2', 'n3', 'n4']);
  });

  it('returns a single closed chart to its tab at its place, when the tab is open and has room', () => {
    const { h } = fourInOne('n1');
    h.session.closeChart('n2');
    expect(h.tabs()).toEqual(['before', 'n1,n3,n4', 'after']);
    expect(h.session.reopenClosedChartTab()).toBe(true);
    expect(h.tabs()).toEqual(['before', 'n1,n2,n3,n4', 'after']);
    expect(h.getState().activeChartTabId).toBe('n2');
    expect(h.getState().chartGroups[1]).toMatchObject({ id: 'n1', title: 'Index', grid: '2x2' });
    expect(h.getState().chartTabs[2]!.drawings.map((drawing) => drawing.id)).toEqual(['line-1', 'line-2']);
  });

  it('returns a single closed chart to a tab of its own when its tab is full or closed', () => {
    const full = fourInOne('n1').h;
    full.session.closeChart('n4');
    for (let count = 3; count < MAX_CHARTS_IN_TAB; count += 1) full.session.addChartToGroup('n1');
    expect(full.getState().chartGroups[1]!.chartIds).toHaveLength(MAX_CHARTS_IN_TAB);
    full.session.reopenClosedChartTab(useClosedChartTabsStore.getState().entries[0]!.id);
    expect(full.getState().chartGroups.map((item) => item.chartIds.length)).toEqual([1, MAX_CHARTS_IN_TAB, 1, 1]);
    expect(full.getState().chartGroups.find((item) => item.chartIds.includes('n4'))!.chartIds).toEqual(['n4']);

    const gone = fourInOne('n1').h;
    gone.session.closeChart('n4');
    const first = useClosedChartTabsStore.getState().entries[0]!.id;
    gone.session.closeChartTab('n1');
    gone.session.reopenClosedChartTab(first);
    expect(gone.tabs()).toEqual(['before', 'after', 'n4']);
  });

  it('returns several tabs of one action together, each whole, beside the chart shown', () => {
    const { h } = fourInOne('before');
    h.session.closeOtherChartTabs('before');
    expect(h.tabs()).toEqual(['before']);
    h.session.reopenClosedChartTab();
    expect(h.tabs()).toEqual(['before', 'n1,n2,n3,n4', 'after']);
    expect(h.getState().activeChartTabId).toBe('before');
    expect(h.getState().chartGroups[1]).toMatchObject({ title: 'Index', grid: '2x2', activeChartId: 'n2' });
  });

  it('returns a tab beside the blank tab after Reset, and replaces nothing', () => {
    const { h } = fourInOne('n2');
    h.session.resetChartTab('n2');
    const blankId = h.getState().chartTabs[1]!.id;
    h.session.reopenClosedChartTab();
    expect(h.getState().chartGroups.map((item) => item.chartIds.join(','))).toEqual(['before', 'n1,n2,n3,n4', blankId, 'after']);
    // The blank tab kept the id of the old tab, so the tab that comes back has a new one.
    expect(h.getState().chartGroups[1]!.id).not.toBe('n1');
    expect(h.getState().chartGroups[1]).toMatchObject({ title: 'Index', grid: '2x2' });
  });

  it('keeps the tabs that a loaded layout replaced as one entry, and returns them whole', () => {
    const { h } = fourInOne('n2');
    const layout = stringifyWorkspaceState({ chartTabs: [tab('x', 'XXX'), tab('y', 'YYY')], activeChartTabId: 'x', chartGroups: [group('x', ['x', 'y'])] });
    h.session.loadWorkspaceFromLayout(layout);
    expect(h.tabs()).toEqual(['x,y']);
    expect(h.messages.at(-1)!.message).toBe('The loaded layout replaced 3 tabs');
    h.session.reopenClosedChartTab();
    expect([...h.tabs()].sort()).toEqual(['after', 'before', 'n1,n2,n3,n4', 'x,y']);
    expect(h.getState().chartGroups.find((item) => item.title === 'Index')).toMatchObject({ grid: '2x2', chartIds: ['n1', 'n2', 'n3', 'n4'] });
  });

  it('keeps the last 20 closed tabs with at most 100 charts together', () => {
    // 30 tabs of 6 charts each, closed one after another, and one tab that stays.
    const chartTabs: ChartTabState[] = [tab('keep', 'KEEP')];
    const chartGroups: ChartGroupState[] = [group('keep', ['keep'])];
    for (let index = 0; index < 30; index += 1) {
      const chartIds = Array.from({ length: 6 }, (_, place) => `g${index}c${place}`);
      chartIds.forEach((id) => chartTabs.push(tab(id, `S${index}`)));
      chartGroups.push(group(`g${index}c0`, chartIds));
    }
    const h = harness(chartTabs, chartGroups, 'keep');
    for (let index = 0; index < 30; index += 1) h.session.closeChartTab(`g${index}c0`);
    const kept = useClosedChartTabsStore.getState().entries;
    const chartsKept = kept.reduce((sum, entry) => sum + entry.tabs.length, 0);
    expect(chartsKept).toBeLessThanOrEqual(MAX_CLOSED_CHARTS);
    expect(kept.length).toBeLessThanOrEqual(MAX_CLOSED_CHART_TABS);
    // 16 tabs of 6 charts are 96 charts; a 17th would pass 100. The newest are kept.
    expect(kept).toHaveLength(16);
    expect(kept.at(-1)!.tabs[0]!.tab.id).toBe('g29c0');
    expect(kept[0]!.tabs[0]!.tab.id).toBe('g14c0');

    // 25 tabs of one chart: the last 20 are kept, as before.
    clearClosedChartTabs();
    const single = harness(Array.from({ length: 26 }, (_, index) => tab(`t${index}`, `S${index}`)), [], 't0');
    for (let index = 25; index >= 1; index -= 1) single.session.closeChartTab(`t${index}`);
    expect(useClosedChartTabsStore.getState().entries).toHaveLength(MAX_CLOSED_CHART_TABS);
  });
});

describe('UX-26 opening a layout', () => {
  const sixCharts = () => [1, 2, 3, 4, 5, 6].map((n) => tab(`c${n}`, `S${n}`, 'D', { drawings: [level(`line-${n}`)], indicators: [indicator(`sma-${n}`)] }));
  const charts = (workspace: PersistedChartWorkspace) => workspace.chartTabs.map(({ groupId: _groupId, ...rest }) => rest);
  const sorted = <T extends { id: string }>(list: T[]) => [...list].sort((left, right) => left.id.localeCompare(right.id));

  it('uses the tabs a layout was saved with', () => {
    const chartGroups = [group('c1', ['c1', 'c2', 'c3'], { grid: '1+2', title: 'Three', activeChartId: 'c2' }), group('c4', ['c4', 'c5'], { grid: '2x1' }), group('c6', ['c6'])];
    const saved = stringifyWorkspaceState({ chartTabs: sixCharts(), activeChartTabId: 'c5', chartGroups });
    const read = parsePersistedWorkspace(saved)!;
    // The chosen grid plays no part when the layout has tabs.
    expect(chartGroupsOfPersistedWorkspace(read, '2x2')).toEqual([
      chartGroups[0], { ...chartGroups[1]!, activeChartId: 'c5' }, chartGroups[2],
    ]);
  });

  it('works the tabs out for a layout saved before: the charts on screen become one tab, every other chart its own', () => {
    // Tiles on a 2 x 2 grid, with the active chart outside the first four: it stood in the last place.
    const old = stringifyWorkspaceState({ chartTabs: sixCharts(), activeChartTabId: 'c6', workspaceLayoutMode: 'tile' });
    expect(old).not.toContain('chartGroups');
    const tabsOf = (text: string, chosen: '2x2' | 'auto' | '2x1') =>
      chartGroupsOfPersistedWorkspace(parsePersistedWorkspace(text), chosen).map((item) => `${item.grid}:${item.chartIds.join(',')}`);
    expect(tabsOf(old, '2x2')).toEqual(['2x2:c1,c2,c3,c6', 'single:c4', 'single:c5']);
    expect(tabsOf(old, 'auto')).toEqual(['auto:c1,c2,c3,c4,c5,c6']);
    expect(tabsOf(old, '2x1')).toEqual(['2x1:c1,c6', 'single:c2', 'single:c3', 'single:c4', 'single:c5']);
    // One chart on screen: every chart is a tab of its own, whatever grid was chosen.
    const single = stringifyWorkspaceState({ chartTabs: sixCharts(), activeChartTabId: 'c3', workspaceLayoutMode: 'single' });
    expect(tabsOf(single, '2x2')).toEqual(['c1', 'c2', 'c3', 'c4', 'c5', 'c6'].map((id) => `single:${id}`));
    // A grid saved in a layout by name wins over the chosen one.
    const named = stringifyWorkspaceState({ chartTabs: sixCharts(), activeChartTabId: 'c1', workspaceLayoutMode: 'tile', tilePreset: '1+2' });
    expect(tabsOf(named, '2x2')).toEqual(['1+2:c1,c2,c3', 'single:c4', 'single:c5', 'single:c6']);
  });

  it('opens an old layout with every chart, drawing, indicator and sheet, and saves it with the same charts', () => {
    let chartTabs = sixCharts();
    chartTabs = buildSaveCurrentAsSheetState(chartTabs, 'c2', 'Kept')!.chartTabs;
    const old = stringifyWorkspaceState({ chartTabs, activeChartTabId: 'c6', workspaceLayoutMode: 'tile' });
    const h = harness([tab('open', 'OPEN')], [], 'open', () => '2x2');
    h.session.loadWorkspaceFromLayout(old);
    expect(h.tabs()).toEqual(['c1,c2,c3,c6', 'c4', 'c5']);
    expect(h.getState().chartGroups[0]!.grid).toBe('2x2');
    expect(h.getState()).toMatchObject({ activeChartTabId: 'c6', workspaceLayoutMode: 'tile', maximizedChartTabId: null });

    const state = h.getState();
    const again = parsePersistedWorkspace(stringifyWorkspaceState({ chartTabs: state.chartTabs, activeChartTabId: state.activeChartTabId, chartGroups: state.chartGroups }))!;
    const before = parsePersistedWorkspace(old)!;
    // The same charts with the same content. Only their order follows the tabs now.
    expect(sorted(charts(again))).toEqual(sorted(charts(before)));
    // The chart had something on it before its first sheet, so "+" kept that as the sheet "1"
    // (audit H1 of 30 December 2026).
    expect(again.chartTabs.find((item) => item.id === 'c2')!.sheets.map((sheet) => sheet.name)).toEqual(['1', 'Kept']);
    expect(again.activeChartTabId).toBe('c6');
  });

  it('keeps two tabs with different grids over a restart, and writes nothing for opening alone', () => {
    const chartGroups = [
      group('c1', ['c1', 'c2', 'c3', 'c4'], { grid: '2x2', title: 'NIFTY frames', activeChartId: 'c3' }),
      group('c5', ['c5', 'c6'], { grid: '1x2' }),
    ];
    const saved = stringifyWorkspaceState({ chartTabs: sixCharts(), activeChartTabId: 'c6', chartGroups });
    // A restart: read, build the charts, work the tabs out, and let the store repair them.
    const read = parsePersistedWorkspace(saved)!;
    const restored = restoreWorkspaceState(read);
    const repaired = repairChartGroups({ ...restored, chartGroups: chartGroupsOfPersistedWorkspace(read, 'auto') });
    expect(repaired.chartGroups).toEqual([chartGroups[0], { ...chartGroups[1]!, activeChartId: 'c6' }]);
    expect(repaired.workspaceLayoutMode).toBe('tile');
    // The text a save gives right after opening is the stored text, so nothing is written.
    expect(stringifyWorkspaceState({ ...restored, chartGroups: chartGroupsOfPersistedWorkspace(read, 'auto') })).toBe(saved);
    // A maximized chart is not saved, so it changes no text either.
    expect(saved).not.toContain('maximized');
  });

  it('saves the workspace as version 1 that an older version opens with every chart', () => {
    const chartGroups = [group('c1', ['c1', 'c2', 'c3'], { grid: '1+2' }), group('c4', ['c4']), group('c5', ['c5', 'c6'])];
    const saved = JSON.parse(stringifyWorkspaceState({ chartTabs: sixCharts(), activeChartTabId: 'c2', chartGroups })) as Record<string, unknown>;
    expect(saved.version).toBe(1);
    // The fields an older version reads stand first and are all there; the new ones come last.
    expect(Object.keys(saved)).toEqual(['version', 'activeChartTabId', 'chartTabs', 'layoutMode', 'chartGroups']);
    expect(Object.keys((saved.chartTabs as object[])[0]!).at(-1)).toBe('groupId');
    // An older version passes over the two new fields: it still reads six charts with their drawings.
    const stripped = { ...saved, chartGroups: undefined, chartTabs: (saved.chartTabs as Array<Record<string, unknown>>).map(({ groupId: _groupId, ...rest }) => rest) };
    const older = parsePersistedWorkspace(JSON.stringify(stripped))!;
    expect(older.chartTabs.map((item) => item.id)).toEqual(['c1', 'c2', 'c3', 'c4', 'c5', 'c6']);
    expect(older.chartTabs.map((item) => item.drawings[0]!.id)).toEqual([1, 2, 3, 4, 5, 6].map((n) => `line-${n}`));
  });

  it('opens a layout with damaged tabs without losing a chart, a drawing or a sheet', () => {
    const saved = JSON.parse(stringifyWorkspaceState({
      chartTabs: sixCharts(), activeChartTabId: 'c1', chartGroups: [group('c1', ['c1', 'c2', 'c3']), group('c4', ['c4', 'c5', 'c6'])],
    })) as { chartTabs: Array<Record<string, unknown>>; chartGroups: unknown[] };
    saved.chartGroups = [null, { id: 'c4' }, { id: 'ghost', grid: '2x2', activeChartId: 'nobody' }, 'x'];
    saved.chartTabs[0]!.groupId = 'nowhere';
    saved.chartTabs[1]!.groupId = 99;
    delete saved.chartTabs[2]!.groupId;
    const h = harness([tab('open', 'OPEN')], [], 'open');
    h.session.loadWorkspaceFromLayout(JSON.stringify(saved));
    expect(h.ids().sort()).toEqual(['c1', 'c2', 'c3', 'c4', 'c5', 'c6']);
    expect(h.tabs()).toEqual(['c1', 'c2', 'c3', 'c4,c5,c6']);
    expect(h.getState().chartTabs.map((item) => item.drawings[0]!.id).sort()).toEqual([1, 2, 3, 4, 5, 6].map((n) => `line-${n}`));
  });
});

describe('UX-26 what is read when', () => {
  it('reads all charts of a selected tab, the selected one first, and no chart of another tab', async () => {
    const unloaded = (id: string, symbol: string, timeframe: ChartTimeframe = 'D') =>
      tab(id, symbol, timeframe, { rawBars: [], displayBars: [], loadedAdjusted: null, loadedDividendAdjusted: null, loadedRightsAdjusted: null });
    const chartTabs = [tab('shown', 'AAA'), unloaded('b1', 'B1'), unloaded('b2', 'B2'), unloaded('b3', 'B3'), unloaded('c1', 'C1')];
    const h = harness(chartTabs, [group('shown', ['shown']), group('b1', ['b1', 'b2', 'b3'], { activeChartId: 'b2' }), group('c1', ['c1'])]);
    // The tab row selects a tab by the chart that was selected in it.
    h.session.activateChartTab('b2');
    await settle();
    expect(h.loaded()).toEqual(['b2', 'b1', 'b3']);
    // Selecting another chart of the same tab reads nothing that is not needed.
    h.hydrateChartTabData.mockClear();
    h.session.activateChartTab('b3');
    await settle();
    expect(h.loaded()).toEqual(['b3']);
  });

  it('reads only the charts of the tab shown when a layout is opened, the selected one first', async () => {
    const chartTabs = [tab('a1', 'AAA'), tab('b1', 'B1'), tab('b2', 'B2'), tab('b3', 'B3'), tab('c1', 'C1')];
    const chartGroups = [group('a1', ['a1']), group('b1', ['b1', 'b2', 'b3'], { activeChartId: 'b2' }), group('c1', ['c1'])];
    const h = harness([tab('open', 'OPEN')], [], 'open');
    h.session.loadWorkspaceFromLayout(stringifyWorkspaceState({ chartTabs, activeChartTabId: 'b2', chartGroups }));
    await settle();
    expect(h.loaded()).toEqual(['b2', 'b1', 'b3']);
    // Another tab of the layout is read when it is selected.
    h.hydrateChartTabData.mockClear();
    h.session.activateChartTab('c1');
    await settle();
    expect(h.loaded()).toEqual(['c1']);
  });

  it('lets a copy of a minute chart that is still loading read its own bars', () => {
    const key = intradayChartKey({ symbol: 'NIFTY', exchange: 'NSE' }, '5m');
    const intraday = { key, status: 'loading' as const, bars: [], nextBefore: null, finestTimeFrame: null, message: null, loadingOlder: false };
    const loading = tab('m', 'NIFTY', '5m', { intraday });
    expect(needsIntradayLoad(loading)).toBe(false);
    expect(needsIntradayLoad(copyChartTab(loading))).toBe(true);
    // Loaded bars are copied. An older page on its way comes to the original only.
    const ready = tab('m', 'NIFTY', '5m', { intraday: { ...intraday, status: 'ready', bars: [bar(1)], nextBefore: 'before', loadingOlder: true } });
    expect(copyChartTab(ready).intraday).toEqual({ ...ready.intraday, loadingOlder: false });
    expect(ready.intraday!.loadingOlder).toBe(true);
    // A daily chart has no minute bars to copy.
    expect(copyChartTab(tab('d', 'NIFTY')).intraday ?? null).toBeNull();
  });

  describe('minute charts in the store', () => {
    const initial = useChartStore.getState();
    afterEach(() => useChartStore.setState(initial, true));

    it('repairs the tabs on every change of the store, whoever makes it', () => {
      useChartStore.setState({ chartTabs: [tab('a', 'AAA'), tab('b', 'BBB')], activeChartTabId: 'a' });
      expect(useChartStore.getState().chartGroups).toEqual([group('a', ['a']), group('b', ['b'])]);
      useChartStore.setState((state) => ({ chartTabs: [...state.chartTabs, tab('c', 'CCC')] }));
      expect(useChartStore.getState().chartGroups.map((item) => item.id)).toEqual(['a', 'b', 'c']);
      useChartStore.getState().addChartToGroup('b');
      expect(useChartStore.getState().chartGroups.map((item) => item.chartIds.length)).toEqual([1, 2, 1]);
      expect(useChartStore.getState().workspaceLayoutMode).toBe('tile');
      // A scroll changes a chart and not the list: the tabs stay the same object.
      const tabsBefore = useChartStore.getState().chartGroups;
      useChartStore.getState().syncViewport({ startIndex: 1, endIndex: 3 });
      expect(useChartStore.getState().chartGroups).toBe(tabsBefore);
    });

    it('loads the minute bars of the charts on screen only, and of a hidden tab when it is shown', async () => {
      const read = vi.fn(async (_tabId: string) => undefined);
      const minute = (id: string, timeframe: ChartTimeframe) => tab(id, id.toUpperCase(), timeframe);
      useChartStore.setState({ ensureIntradayBars: read, ensureIntradayDailyCloses: vi.fn(async () => undefined) });
      useChartStore.setState({
        chartTabs: [minute('m1', '1m'), minute('m5', '5m'), tab('d1', 'DAILY'), minute('h1', '1m'), minute('h5', '5m')],
        chartGroups: [group('m1', ['m1', 'm5', 'd1']), group('h1', ['h1', 'h5'])],
        activeChartTabId: 'm1',
      });
      const asked = () => [...new Set(read.mock.calls.map(([tabId]) => tabId))].sort();
      // UX-28: the charts read one after another, so the second one is asked a moment later.
      // The two minute charts of the tab shown. The daily chart needs no minute bars.
      await settle();
      expect(asked()).toEqual(['m1', 'm5']);

      // A change of a chart on screen does not make a hidden chart read.
      useChartStore.getState().syncViewport({ startIndex: 1, endIndex: 3 });
      await settle();
      expect(asked()).toEqual(['m1', 'm5']);

      // A maximized chart: only that one is on screen.
      read.mockClear();
      useChartStore.getState().toggleChartMaximize('m5');
      await settle();
      expect(asked()).toEqual(['m5']);

      // The hidden tab is shown: its charts read now.
      read.mockClear();
      useChartStore.getState().activateChartTab('h5');
      await settle();
      expect(asked()).toEqual(['h1', 'h5']);
    });
  });

  describe('a save of the live feed', () => {
    const STOCK = { symbol: 'TEST', exchange: 'NSE' };
    const START = Date.UTC(2026, 11, 24, 3, 45);
    const minuteBar = (index: number): IntradayHistoryBar => ({
      startUs: (START + index * 60_000) * 1_000, endUs: (START + index * 60_000) * 1_000 + 60_000_000,
      open: 100, high: 101 + index, low: 99, close: 100 + index, volume: 10, openInterest: 0, tradeCount: 1, flags: 0,
    }) as IntradayHistoryBar;
    const range = (count: number) => Array.from({ length: count }, (_, index) => minuteBar(index));

    function setup() {
      const stored = { bars: range(300) };
      const shown = new Set(['on']);
      const getIntradayHistory = vi.fn(async (input: IntradayHistoryInput) => {
        const answer = [...stored.bars];
        const end = input.before === undefined ? answer.length : Number(input.before);
        const start = Math.max(0, end - 4_096);
        return {
          version: 1, bars: answer.slice(start, end), finestTimeFrame: '1t',
          historyPage: { version: 1, nextBefore: start === 0 ? null : String(start) },
        } as unknown as IntradayHistoryResult;
      });
      let state = {
        chartTabs: ['on', 'off'].map((id) => ({ ...createBlankChartTab(1), id, instrument: STOCK, timeframe: '1m' })),
        snapshot: null,
      } as unknown as ChartStoreState;
      const controller = createChartIntradayController({
        getApi: () => ({ getIntradayHistory }),
        getState: () => state,
        setState: (updater) => { state = { ...state, ...updater(state) }; },
        getShownTabIds: () => shown,
      });
      const wait = async () => { for (let turn = 0; turn < 60; turn += 1) await Promise.resolve(); };
      const bars = (id: string) => state.chartTabs.find((item) => item.id === id)!.displayBars.length;
      return { stored, shown, getIntradayHistory, controller, wait, bars, state: () => state };
    }

    it('reads the newest bars of the charts on screen, and marks a hidden chart to read them when it is shown', async () => {
      const chart = setup();
      await chart.controller.ensureIntradayBars('on');
      await chart.controller.ensureIntradayBars('off');
      expect([chart.bars('on'), chart.bars('off')]).toEqual([300, 300]);
      const viewport = { startIndex: 100.5, endIndex: 160.25 };
      chart.state().chartTabs[1]!.viewport = viewport;

      // Three saves of the feed while the second chart is in a tab that is not shown.
      chart.getIntradayHistory.mockClear();
      for (const count of [301, 302, 303]) {
        chart.stored.bars = range(count);
        chart.controller.refreshIntradayCharts();
        await chart.wait();
      }
      expect([chart.bars('on'), chart.bars('off')]).toEqual([303, 300]);
      expect(chart.getIntradayHistory).toHaveBeenCalledTimes(3);

      // A chart that was not marked reads nothing when it is asked.
      chart.controller.refreshMarkedIntradayChart('on');
      await chart.wait();
      expect(chart.getIntradayHistory).toHaveBeenCalledTimes(3);

      // Its tab is shown: it takes in what the feed saved meanwhile, once, and keeps its place.
      chart.shown.add('off');
      chart.controller.refreshMarkedIntradayChart('off');
      chart.controller.refreshMarkedIntradayChart('off');
      await chart.wait();
      expect(chart.bars('off')).toBe(303);
      expect(chart.getIntradayHistory).toHaveBeenCalledTimes(4);
      expect(chart.state().chartTabs[1]!.viewport).toEqual(viewport);
    });

    it('reads every chart when it is not told which are on screen, as before', async () => {
      let state = {
        chartTabs: ['one', 'two'].map((id) => ({ ...createBlankChartTab(1), id, instrument: STOCK, timeframe: '1m' })),
        snapshot: null,
      } as unknown as ChartStoreState;
      const stored = { bars: range(10) };
      const getIntradayHistory = vi.fn(async () => ({
        version: 1, bars: [...stored.bars], finestTimeFrame: '1t', historyPage: { version: 1, nextBefore: null },
      }) as unknown as IntradayHistoryResult);
      const controller = createChartIntradayController({
        getApi: () => ({ getIntradayHistory }),
        getState: () => state,
        setState: (updater) => { state = { ...state, ...updater(state) }; },
      });
      await controller.ensureIntradayBars('one');
      await controller.ensureIntradayBars('two');
      stored.bars = range(12);
      controller.refreshIntradayCharts();
      for (let turn = 0; turn < 60; turn += 1) await Promise.resolve();
      expect(state.chartTabs.map((item) => item.displayBars.length)).toEqual([12, 12]);
    });

    it('tells the loader which charts are on screen, from the same rule as the screen', () => {
      const store = source('src/store/chartStore.ts');
      expect(store).toContain('getShownTabIds: () => new Set(chartsOnScreen(get()).map((tab) => tab.id)),');
      expect(store).toContain('  for (const tab of chartsOnScreen(state)) {\n    if (needsIntradayLoad(tab)) {');
      expect(store).not.toContain('for (const tab of state.chartTabs) {\n    if (needsIntradayLoad(tab))');
    });
  });
});
