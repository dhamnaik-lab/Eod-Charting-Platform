import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChartDrawing, ChartTimeframe } from '@/engine/types';
import { TIME_FRAME_TAB, buildArrangementCharts } from '@/features/charts/chartArrangement';
import { createChartInstrumentCompareController } from '@/features/charts/chartInstrumentCompareController';
import { createInstrumentDataCache } from '@/features/charts/chartInstrumentHydrationService';
import { restoreWorkspaceState } from '@/features/charts/chartSheetWorkspaceService';
import { createChartTabSessionController } from '@/features/charts/chartTabSessionController';
import { createBlankChartTab } from '@/features/charts/chartTabWorkspaceService';
import { clearClosedChartTabs } from '@/features/charts/closedChartTabs';
import {
  addChartToGroup,
  copyChartGroup,
  moveChartToNewGroup,
  openChartsAsNewGroup,
  resetChartGroup,
  setChartGroupLinks,
} from '@/features/workspace/chartGroupActions';
import {
  chartGroupLinkIsOn,
  linkedChartIds,
  normalizeChartGroupLinks,
  repairChartGroups,
  toPersistedChartGroups,
  type ChartGroupLinks,
  type ChartGroupState,
} from '@/features/workspace/chartGroups';
import {
  chartGroupsOfPersistedWorkspace,
  parsePersistedWorkspace,
  stringifyWorkspaceState,
} from '@/features/workspace/workspacePersistence';
import type { DesktopApi, EodDataResult } from '@/platform';
import { useChartStore } from '@/store/chartStore';
import type { ChartStoreState, ChartTabState } from '@/store/chartStoreTypes';

// UX-27, step 3 of "several charts in one tab": each tab has its own links for the symbol, the
// time frame and the crosshair, in place of the two app-wide switches, and the menu beside + opens
// a symbol on four time frames.

const source = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8').replace(/\r\n/g, '\n');

const chart = (id: string, symbol = 'NIFTY', timeframe: ChartTimeframe = 'D', over: Partial<ChartTabState> = {}): ChartTabState => ({
  ...createBlankChartTab(1), id, timeframe, title: `NSE:${symbol}`,
  instrument: { symbol, exchange: 'NSE' }, requestedInstrument: { symbol, exchange: 'NSE' }, ...over,
});
const group = (id: string, chartIds: string[], over: Partial<ChartGroupState> = {}): ChartGroupState => ({
  id, grid: chartIds.length > 1 ? 'auto' : 'single', activeChartId: chartIds[0]!, chartIds, ...over,
});

/** Tab one: a1, a2, a3. Tab two: b1, b2. Tab three: c1 alone. */
const threeTabs = (linksOne?: ChartGroupLinks, linksTwo?: ChartGroupLinks) => ({
  chartTabs: [chart('a1', 'AAA', '5m'), chart('a2', 'AAA', '15m'), chart('a3', 'AAA', 'D'), chart('b1', 'BBB', '5m'), chart('b2', 'BBB', 'D'), chart('c1', 'CCC', 'W')],
  chartGroups: [
    group('a1', ['a1', 'a2', 'a3'], { activeChartId: 'a2', ...(linksOne ? { links: linksOne } : {}) }),
    group('b1', ['b1', 'b2'], linksTwo ? { links: linksTwo } : {}),
    group('c1', ['c1']),
  ],
  activeChartTabId: 'a2',
});

describe('UX-27 the links of a tab', () => {
  it('are symbol, time frame and crosshair, each on or left out', () => {
    expect(normalizeChartGroupLinks({ symbol: true, timeframe: false, crosshair: true })).toEqual({ symbol: true, crosshair: true });
    expect(normalizeChartGroupLinks({ symbol: 'yes', timeframe: 1, other: true })).toBeUndefined();
    for (const nothing of [undefined, null, {}, [], 'symbol', 7]) expect(normalizeChartGroupLinks(nothing)).toBeUndefined();
  });

  it('are kept by the rule that repairs the tabs, and left out of the store when none is on', () => {
    const state = threeTabs({ symbol: true, timeframe: true });
    const repaired = repairChartGroups(state);
    expect(repaired.chartGroups).toBe(state.chartGroups);
    // A tab that changes for another reason keeps its links.
    const closed = repairChartGroups({ ...state, chartTabs: state.chartTabs.filter((tab) => tab.id !== 'a3') });
    expect(closed.chartGroups[0]).toMatchObject({ chartIds: ['a1', 'a2'], links: { symbol: true, timeframe: true } });
    // Empty and damaged links are no links.
    const empty = repairChartGroups({ ...state, chartGroups: [{ ...state.chartGroups[0]!, links: {} }, { ...state.chartGroups[1]!, links: 'broken' as never }, state.chartGroups[2]!] });
    expect('links' in empty.chartGroups[0]!).toBe(false);
    expect('links' in empty.chartGroups[1]!).toBe(false);
    expect(empty.chartTabs).toBe(state.chartTabs);
  });

  it('are switched on and off one tab at a time, and change no chart', () => {
    const state = threeTabs();
    const on = setChartGroupLinks(state, 'a1', { symbol: true, crosshair: true })!;
    expect(on.chartGroups[0]!.links).toEqual({ symbol: true, crosshair: true });
    expect('links' in on.chartGroups[1]!).toBe(false);
    // Switching a link on changes nothing until the next symbol or time frame is chosen.
    expect(on.chartTabs).toBe(state.chartTabs);
    expect(on.activeChartTabId).toBe('a2');
    const more = setChartGroupLinks(on, 'a1', { timeframe: true, crosshair: false })!;
    expect(more.chartGroups[0]!.links).toEqual({ symbol: true, timeframe: true });
    const off = setChartGroupLinks(more, 'a1', { symbol: false, timeframe: false })!;
    expect('links' in off.chartGroups[0]!).toBe(false);
    // The links are as asked already: nothing changes.
    expect(setChartGroupLinks(on, 'a1', { symbol: true })).toBeNull();
    expect(setChartGroupLinks(state, 'a1', { timeframe: false })).toBeNull();
    expect(setChartGroupLinks(state, 'missing', { symbol: true })).toBeNull();
  });

  it('say which charts follow a chart: its whole tab, and never a chart of another tab', () => {
    const { chartGroups } = threeTabs({ symbol: true }, { timeframe: true });
    expect(linkedChartIds(chartGroups, 'a2', 'symbol')).toEqual(['a1', 'a2', 'a3']);
    expect(linkedChartIds(chartGroups, 'a2', 'timeframe')).toEqual(['a2']);
    expect(linkedChartIds(chartGroups, 'b2', 'timeframe')).toEqual(['b1', 'b2']);
    expect(linkedChartIds(chartGroups, 'b2', 'symbol')).toEqual(['b2']);
    expect(linkedChartIds(chartGroups, 'c1', 'symbol')).toEqual(['c1']);
    expect(linkedChartIds(null, 'a2', 'symbol')).toEqual(['a2']);
    expect(chartGroupLinkIsOn(chartGroups, 'a3', 'symbol')).toBe(true);
    expect(chartGroupLinkIsOn(chartGroups, 'a3', 'crosshair')).toBe(false);
    expect(chartGroupLinkIsOn(chartGroups, 'nowhere', 'symbol')).toBe(false);
  });

  it('go with a copied tab, and not with a new tab, a moved chart or a reset tab', () => {
    const state = threeTabs({ symbol: true, crosshair: true });
    const links = (result: { chartGroups: ChartGroupState[] } | null) => result!.chartGroups.map((item) => item.links ?? null);
    // Duplicate tab: the copy is linked as the tab is.
    expect(links(copyChartGroup(state, 'a1'))).toEqual([{ symbol: true, crosshair: true }, { symbol: true, crosshair: true }, null, null]);
    // Add chart keeps the links of the tab.
    expect(links(addChartToGroup(state, 'a1'))[0]).toEqual({ symbol: true, crosshair: true });
    // A chart moved to a new tab is alone there: no links.
    expect(links(moveChartToNewGroup(state, 'a3'))).toEqual([{ symbol: true, crosshair: true }, null, null, null]);
    // Reset leaves one blank chart, without links.
    expect(links(resetChartGroup(state, 'a1'))).toEqual([null, null, null]);
    // Charts opened as a new tab take the links they are given.
    const opened = openChartsAsNewGroup(state, [chart('n1'), chart('n2')], 'auto', undefined, { symbol: true })!;
    expect(opened.chartGroups.at(-1)!.links).toEqual({ symbol: true });
    expect('links' in openChartsAsNewGroup(state, [chart('n1'), chart('n2')], 'auto')!.chartGroups.at(-1)!).toBe(false);
  });
});

describe('UX-27 saving and reading the links', () => {
  const before: ChartGroupLinks = { symbol: true, crosshair: true };

  it('saves the links with each tab, also when none is on', () => {
    const state = threeTabs({ timeframe: true });
    expect(toPersistedChartGroups(state.chartGroups).map((item) => item.links)).toEqual([{ timeframe: true }, {}, {}]);
    const saved = JSON.parse(stringifyWorkspaceState(state)) as { version: number; chartGroups: Array<Record<string, unknown>> };
    expect(saved.version).toBe(1);
    expect(saved.chartGroups.map((item) => item.links)).toEqual([{ timeframe: true }, {}, {}]);
    // The field stands last in each tab, after the fields of the step before.
    expect(Object.keys(saved.chartGroups[0]!)).toEqual(['id', 'grid', 'activeChartId', 'links']);
  });

  it('reads the links a tab was saved with, whatever the two switches of before say', () => {
    const state = threeTabs({ timeframe: true }, { symbol: true, crosshair: true });
    const read = parsePersistedWorkspace(stringifyWorkspaceState(state))!;
    for (const linksBefore of [before, {}, undefined, null]) {
      const tabs = chartGroupsOfPersistedWorkspace(read, 'auto', linksBefore);
      expect(tabs.map((item) => item.links ?? null)).toEqual([{ timeframe: true }, { symbol: true, crosshair: true }, null]);
    }
    // Saved again right after it was read, the text is the same: opening alone writes nothing.
    const again = stringifyWorkspaceState({ ...restoreWorkspaceState(read), chartGroups: chartGroupsOfPersistedWorkspace(read, 'auto', before) });
    expect(again).toBe(stringifyWorkspaceState(state));
  });

  it('gives a tab without saved links the two switches of before, once, with the time frame link off', () => {
    // The text of step 2: tabs, and no links.
    const withLinks = JSON.parse(stringifyWorkspaceState(threeTabs())) as { chartGroups: Array<Record<string, unknown>> };
    withLinks.chartGroups.forEach((item) => { delete item.links; });
    const stepTwoText = JSON.stringify(withLinks);
    expect(stepTwoText).not.toContain('"links"');
    const read = parsePersistedWorkspace(stepTwoText)!;

    const taken = chartGroupsOfPersistedWorkspace(read, 'auto', before);
    expect(taken.map((item) => item.links)).toEqual([before, before, before]);
    expect(taken.some((item) => item.links?.timeframe)).toBe(false);
    expect(chartGroupsOfPersistedWorkspace(read, 'auto', { symbol: true }).map((item) => item.links)).toEqual([{ symbol: true }, { symbol: true }, { symbol: true }]);
    expect(chartGroupsOfPersistedWorkspace(read, 'auto', {}).every((item) => !('links' in item))).toBe(true);
    expect(chartGroupsOfPersistedWorkspace(read, 'auto').every((item) => !('links' in item))).toBe(true);

    // Once: after the first save the tabs have their own links, and the switches of before no longer count.
    const tabs = taken.map((item, index) => (index === 1 ? (({ links: _links, ...rest }) => rest)(item) : item));
    const saved = parsePersistedWorkspace(stringifyWorkspaceState({ ...restoreWorkspaceState(read), chartGroups: tabs }))!;
    expect(chartGroupsOfPersistedWorkspace(saved, 'auto', {}).map((item) => item.links ?? null)).toEqual([before, null, before]);
    expect(chartGroupsOfPersistedWorkspace(saved, 'auto', { symbol: true, crosshair: true }).map((item) => item.links ?? null)).toEqual([before, null, before]);
  });

  it('gives the tabs of a layout saved before the tabs the two switches of before too', () => {
    const { chartTabs } = threeTabs();
    const old = stringifyWorkspaceState({ chartTabs, activeChartTabId: 'a1', workspaceLayoutMode: 'tile' });
    expect(old).not.toContain('chartGroups');
    const tabs = chartGroupsOfPersistedWorkspace(parsePersistedWorkspace(old), '2x2', before);
    expect(tabs.map((item) => `${item.chartIds.join(',')}:${Object.keys(item.links ?? {}).join('+')}`)).toEqual([
      'a1,a2,a3,b1:symbol+crosshair', 'b2:symbol+crosshair', 'c1:symbol+crosshair',
    ]);
  });

  it('reads damaged links as no links, and loses no chart for them', () => {
    const saved = JSON.parse(stringifyWorkspaceState(threeTabs({ symbol: true }))) as { chartGroups: Array<Record<string, unknown>> };
    saved.chartGroups[0]!.links = 'broken';
    saved.chartGroups[1]!.links = { symbol: 'yes', crosshair: true, extra: true };
    saved.chartGroups[2]!.links = null;
    const read = parsePersistedWorkspace(JSON.stringify(saved))!;
    expect(read.chartTabs).toHaveLength(6);
    // A damaged field still says that the links were decided, so the switches of before are not taken.
    expect(chartGroupsOfPersistedWorkspace(read, 'auto', before).map((item) => item.links ?? null)).toEqual([null, { crosshair: true }, null]);
  });
});

describe('UX-27 the tab actions and the links', () => {
  function harness(state: ReturnType<typeof threeTabs>, linksBefore?: ChartGroupLinks) {
    let held = {
      ...state, workspaceLayoutMode: 'single', maximizedChartTabId: null,
      adjustedMode: false, includeDividendAdjustments: false, includeRightsAdjustments: false,
    } as ChartStoreState;
    held = { ...held, ...repairChartGroups(held) } as ChartStoreState;
    const hydrateChartTabData = vi.fn(async (_tabId: string) => undefined);
    const resetChartInteractionUi = vi.fn();
    const session = createChartTabSessionController({
      getState: () => held,
      setState: (update) => { held = { ...held, ...(typeof update === 'function' ? update(held) : update) }; },
      resetChartInteractionUi,
      hydrateChartTabData,
      ...(linksBefore ? { getLinksBefore: () => linksBefore } : {}),
    });
    return { session, getState: () => held, hydrateChartTabData, resetChartInteractionUi };
  }

  beforeEach(() => clearClosedChartTabs());

  it('switch a link of one tab, read nothing and leave drawing work alone', () => {
    const h = harness(threeTabs());
    const chartsBefore = h.getState().chartTabs;
    h.session.setChartGroupLinks('a1', { symbol: true });
    h.session.setChartGroupLinks('b1', { crosshair: true });
    expect(h.getState().chartGroups.map((item) => item.links ?? null)).toEqual([{ symbol: true }, { crosshair: true }, null]);
    expect(h.getState().chartTabs).toBe(chartsBefore);
    expect(h.hydrateChartTabData).not.toHaveBeenCalled();
    expect(h.resetChartInteractionUi).not.toHaveBeenCalled();
  });

  it('bring a closed tab back with its links', () => {
    const h = harness(threeTabs({ symbol: true, timeframe: true }));
    h.session.closeChartTab('a1');
    expect(h.getState().chartGroups.map((item) => item.id)).toEqual(['b1', 'c1']);
    h.session.reopenClosedChartTab();
    expect(h.getState().chartGroups[0]).toMatchObject({ id: 'a1', links: { symbol: true, timeframe: true }, chartIds: ['a1', 'a2', 'a3'] });
  });

  it('give the tabs of a layout saved without links the two switches of before', () => {
    const saved = JSON.parse(stringifyWorkspaceState(threeTabs())) as { chartGroups: Array<Record<string, unknown>> };
    saved.chartGroups.forEach((item) => { delete item.links; });
    const h = harness(threeTabs(), { symbol: true });
    h.session.loadWorkspaceFromLayout(JSON.stringify(saved));
    expect(h.getState().chartGroups.map((item) => item.links)).toEqual([{ symbol: true }, { symbol: true }, { symbol: true }]);
    // A layout saved with links keeps them.
    h.session.loadWorkspaceFromLayout(stringifyWorkspaceState(threeTabs({ crosshair: true })));
    expect(h.getState().chartGroups.map((item) => item.links ?? null)).toEqual([{ crosshair: true }, null, null]);
  });

  it('open the time frame tab: four time frames of the symbol, 2 x 2, symbol and crosshair linked, nothing copied', () => {
    const drawn = chart('src', 'RELIANCE', 'D', {
      drawings: [{ id: 'line-1', kind: 'hline', price: 10 } as unknown as ChartDrawing],
      indicators: [{ id: 'sma-1', kind: 'SMA', period: 20 } as unknown as ChartTabState['indicators'][number]],
    });
    const state = { chartTabs: [drawn], chartGroups: [group('src', ['src'])], activeChartTabId: 'src' };
    const h = harness(state as ReturnType<typeof threeTabs>);
    const charts = buildArrangementCharts(drawn, TIME_FRAME_TAB.timeframes)!;
    h.session.openChartGroup({ charts, grid: TIME_FRAME_TAB.grid, links: TIME_FRAME_TAB.links });

    expect(TIME_FRAME_TAB.label).toBe('1m, 5m, 15m, 1h');
    const tab = h.getState().chartGroups[1]!;
    expect(tab).toMatchObject({ grid: '2x2', links: { symbol: true, crosshair: true } });
    expect(tab.links?.timeframe).toBeUndefined();
    const opened = h.getState().chartTabs.slice(1);
    expect(opened.map((item) => `${item.instrument?.symbol} ${item.timeframe}`)).toEqual(['RELIANCE 1m', 'RELIANCE 5m', 'RELIANCE 15m', 'RELIANCE 1h']);
    expect(opened.every((item) => item.drawings.length === 0 && item.indicators.length === 0 && item.sheets.length === 0)).toBe(true);
    // The chart it was opened from is untouched, in its own tab.
    expect(h.getState().chartTabs[0]).toBe(drawn);
    expect(h.getState().chartGroups[0]).toEqual(group('src', ['src']));
    expect(h.getState().activeChartTabId).toBe(opened[0]!.id);
    // Without a symbol there is nothing to open.
    expect(buildArrangementCharts(createBlankChartTab(1), TIME_FRAME_TAB.timeframes)).toBeNull();
  });
});

describe('UX-27 a linked tab changes only itself', () => {
  describe('the time frame, in the store', () => {
    const initial = useChartStore.getState();
    afterEach(() => useChartStore.setState(initial, true));
    const frames = () => useChartStore.getState().chartTabs.map((tab) => `${tab.id}:${tab.timeframe}`);

    it('sets the time frame of every chart of the active tab when the link is on, and of no other tab', () => {
      useChartStore.setState({ ...threeTabs({ timeframe: true }, { timeframe: true }), ensureIntradayBars: vi.fn(async () => undefined) });
      useChartStore.getState().setTimeframe('W');
      expect(frames()).toEqual(['a1:W', 'a2:W', 'a3:W', 'b1:5m', 'b2:D', 'c1:W']);
      // The other linked tab follows its own selected chart only.
      useChartStore.getState().activateChartTab('b2');
      useChartStore.getState().setTimeframe('M');
      expect(frames()).toEqual(['a1:W', 'a2:W', 'a3:W', 'b1:M', 'b2:M', 'c1:W']);
    });

    it('sets the time frame of the selected chart alone when the link is off', () => {
      useChartStore.setState({ ...threeTabs({ symbol: true, crosshair: true }), ensureIntradayBars: vi.fn(async () => undefined) });
      useChartStore.getState().setTimeframe('W');
      expect(frames()).toEqual(['a1:5m', 'a2:W', 'a3:D', 'b1:5m', 'b2:D', 'c1:W']);
    });

    it('changes nothing when the link is switched on, until a time frame is chosen', () => {
      useChartStore.setState({ ...threeTabs(), ensureIntradayBars: vi.fn(async () => undefined) });
      const before = useChartStore.getState().chartTabs;
      useChartStore.getState().setChartGroupLinks('a1', { timeframe: true, symbol: true });
      expect(useChartStore.getState().chartTabs).toBe(before);
      expect(useChartStore.getState().chartGroups[0]!.links).toEqual({ symbol: true, timeframe: true });
      useChartStore.getState().setTimeframe('M');
      expect(frames().slice(0, 3)).toEqual(['a1:M', 'a2:M', 'a3:M']);
    });
  });

  describe('the symbol', () => {
    const answer = (symbol: string): EodDataResult => ({
      requestedSymbol: symbol, requestedExchange: 'NSE', adjusted: false,
      includeDividendAdjustments: false, includeRightsAdjustments: false,
      instrument: { symbol, exchange: 'NSE' }, events: [],
      bars: [{ date: '2026-12-01', open: 10, high: 11, low: 9, close: 10, volume: 1 }],
    }) as EodDataResult;

    function harness(state: ReturnType<typeof threeTabs>) {
      let held = {
        ...state, snapshot: { activeDatabasePath: 'db-A' }, adjustedMode: false,
        includeDividendAdjustments: false, includeRightsAdjustments: false, isLoadingBars: false,
      } as unknown as ChartStoreState;
      const controller = createChartInstrumentCompareController({
        getApi: () => ({ getEodData: vi.fn(async (input: { symbol: string }) => answer(input.symbol)) }) as unknown as DesktopApi,
        getState: () => held,
        setState: (update) => { held = { ...held, ...(typeof update === 'function' ? update(held) : update) }; },
        instrumentDataCache: createInstrumentDataCache(),
        addToast: vi.fn(),
      });
      const symbols = () => held.chartTabs.map((tab) => `${tab.id}:${tab.instrument?.symbol}`);
      return { controller, symbols, getState: () => held };
    }

    it('shows a chosen symbol on every chart of the active tab when the link is on, and on no other tab', async () => {
      const h = harness(threeTabs({ symbol: true }, { symbol: true }));
      await h.controller.loadInstrument({ symbol: 'INFY', exchange: 'NSE' });
      expect(h.symbols()).toEqual(['a1:INFY', 'a2:INFY', 'a3:INFY', 'b1:BBB', 'b2:BBB', 'c1:CCC']);
      // Each chart keeps its own time frame.
      expect(h.getState().chartTabs.slice(0, 3).map((tab) => tab.timeframe)).toEqual(['5m', '15m', 'D']);
    });

    it('shows it on the selected chart alone when the link is off, also with the other links on', async () => {
      const h = harness(threeTabs({ timeframe: true, crosshair: true }, { symbol: true }));
      await h.controller.loadInstrument({ symbol: 'INFY', exchange: 'NSE' });
      expect(h.symbols()).toEqual(['a1:AAA', 'a2:INFY', 'a3:AAA', 'b1:BBB', 'b2:BBB', 'c1:CCC']);
    });

    it('no longer reads the app-wide switch', () => {
      const controller = source('src/features/charts/chartInstrumentCompareController.ts');
      expect(controller).not.toContain('uiPreferences');
      expect(controller).toContain("linkedChartIds(preLoadState.chartGroups, preLoadState.activeChartTabId, 'symbol')");
    });
  });

  describe('the crosshair', () => {
    it('is sent and followed only inside one tab whose crosshair link is on', () => {
      const canvas = source('src/components/ChartCanvas.tsx');
      // Sent: only by a chart whose tab links the crosshair.
      expect(canvas).toContain("const crosshairLinked = chartGroupLinkIsOn(chartState.chartGroups, tabId ?? chartState.activeChartTabId, 'crosshair');");
      expect(canvas).toContain('const time = nextHoverBar && crosshairLinked ? crosshairTimeOfBar(nextHoverBar) : null;');
      // Followed: only from a chart of the same tab.
      expect(canvas).toContain("return group?.links?.crosshair === true ? group.chartIds : null;");
      expect(canvas).toContain("if (typeof synced.tabId !== 'string' || !crosshairLinkedChartIds.includes(synced.tabId)) return;");
      // Switched off: the last followed line is taken away.
      expect(canvas).toContain('if (followsCrosshairRef.current) engineRef.current?.setSyncedCrosshairBarIndex(null);');
      expect(canvas).not.toContain("useUiPreference('crosshairSync')");
      expect(canvas).not.toContain('getUiPreferences().crosshairSync');
    });
  });
});

describe('UX-27 the old switches', () => {
  it('are taken over once from the app settings, by the store', () => {
    const store = source('src/store/chartStore.ts');
    expect(store).toContain('const { symbolLink, crosshairSync } = getUiPreferences();');
    // At startup and for a layout loaded by name.
    expect(store.match(/    getLinksBefore,\n/g)).toHaveLength(2);
    // The grid and the two switches come from the same settings, which the startup waits for.
    expect(source('src/features/workspace/chartSnapshotHydrationService.ts'))
      .toContain('persistedWorkspace, tilePreset, tilePresetRead ? deps.getLinksBefore?.() : undefined,');
  });

  it('change the tab that is shown in the chart settings menu', () => {
    const menu = source('src/components/ChartSettingsMenu.tsx');
    expect(menu).toContain('const shownTab = useChartStore((state) => findChartGroup(state.chartGroups, state.activeChartTabId));');
    expect(menu).toContain('<MenuToggle label="Sync crosshairs in this tab" checked={crosshairSync} onChange={(enabled) => { if (shownTab) setChartGroupLinks(shownTab.id, { crosshair: enabled }); }} />');
    expect(menu).toContain('<MenuToggle label="Link symbol in this tab" checked={symbolLink} onChange={(enabled) => { if (shownTab) setChartGroupLinks(shownTab.id, { symbol: enabled }); }} />');
    expect(menu).not.toContain('setUiPreferences');
  });
});
