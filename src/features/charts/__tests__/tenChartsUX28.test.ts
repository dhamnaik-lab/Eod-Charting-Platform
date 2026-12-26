import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChartTimeframe } from '@/engine/types';
import {
  MAX_AUTO_TILE_CHARTS,
  MIN_TILE_ROW_HEIGHT,
  MIN_TILE_WIDTH,
  getAutoTileGeometry,
  getVisibleTileTabs,
} from '@/features/charts/chartAutoTileLayout';
import {
  CHART_LAYOUT_PRESETS,
  CHART_TILE_GRIDS,
  getChartLayoutPresetInfo,
  getPresetTileGeometry,
  normalizeTilePreset,
  normalizeTilePresetBeforeTabs,
  type ChartTilePreset,
} from '@/features/charts/chartLayoutPresets';
import { createChartTabSessionController } from '@/features/charts/chartTabSessionController';
import { createBlankChartTab } from '@/features/charts/chartTabWorkspaceService';
import { chartGridUnavailableReason } from '@/features/app/chartLayoutPresetActions';
import { buildAppMenuBar } from '@/features/app/appMenuModel';
import { addChartToGroup, chartGroupCanUseGrid, setChartGroupGrid } from '@/features/workspace/chartGroupActions';
import {
  MAX_CHARTS_IN_TAB,
  TAB_FULL_MESSAGE,
  chartsOnScreen,
  repairChartGroups,
  type ChartGroupState,
} from '@/features/workspace/chartGroups';
import {
  chartGroupsOfPersistedWorkspace,
  parsePersistedWorkspace,
  stringifyWorkspaceState,
} from '@/features/workspace/workspacePersistence';
import {
  EMPTY_WATCHLIST_TAB_MESSAGE,
  WATCHLIST_TAB_LINKS,
  openWatchlistAsTab,
  planWatchlistTab,
  type WatchlistTabHandle,
} from '@/features/watchlists/watchlistTab';
import { useChartStore } from '@/store/chartStore';
import type { ChartStoreState, ChartTabState } from '@/store/chartStoreTypes';

// UX-28, step 4 of "several charts in one tab": up to 10 charts in a tab, four more grids, and a
// watchlist opened as one tab.

const source = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8').replace(/\r\n/g, '\n');

const chart = (id: string, symbol = id.toUpperCase(), timeframe: ChartTimeframe = 'D', over: Partial<ChartTabState> = {}): ChartTabState => ({
  ...createBlankChartTab(1), id, timeframe, title: `NSE:${symbol}`,
  instrument: { symbol, exchange: 'NSE' }, requestedInstrument: { symbol, exchange: 'NSE' }, ...over,
});
const charts = (count: number) => Array.from({ length: count }, (_, index) => chart(`c${index}`));
const oneTab = (chartTabs: ChartTabState[], over: Partial<ChartGroupState> = {}): ChartGroupState[] => [
  { id: chartTabs[0]!.id, grid: chartTabs.length > 1 ? 'auto' : 'single', activeChartId: chartTabs[0]!.id, chartIds: chartTabs.map((tab) => tab.id), ...over },
];
const ALL_GRIDS: ChartTilePreset[] = ['auto', ...CHART_TILE_GRIDS];
const COUNTS = [7, 8, 9, 10];

describe('UX-28 a tab holds up to 10 charts', () => {
  it('has the limit 10, for adding a chart too', () => {
    expect(MAX_CHARTS_IN_TAB).toBe(10);
    expect(MAX_AUTO_TILE_CHARTS).toBe(MAX_CHARTS_IN_TAB);
    expect(TAB_FULL_MESSAGE).toBe('A tab holds at most 10 charts.');
    let state = { chartTabs: charts(1), chartGroups: oneTab(charts(1)), activeChartTabId: 'c0' };
    for (let count = 2; count <= 10; count += 1) state = addChartToGroup(state, 'c0')!;
    expect(state.chartGroups[0]!.chartIds).toHaveLength(10);
    expect(addChartToGroup(state, 'c0')).toBeNull();
  });

  it('has four more grids: 3 × 2, 4 × 2, 3 × 3 and 5 × 2, named columns by rows', () => {
    expect(CHART_LAYOUT_PRESETS.map((preset) => preset.id)).toEqual(['single', '2x1', '1x2', '2x2', '1+2', '3x2', '4x2', '3x3', '5x2']);
    expect((['3x2', '4x2', '3x3', '5x2'] as const).map((id) => {
      const info = getChartLayoutPresetInfo(id);
      return [info.columns, info.slots];
    })).toEqual([[3, 6], [4, 8], [3, 9], [5, 10]]);
    for (const id of CHART_TILE_GRIDS) expect(normalizeTilePreset(id)).toBe(id);
    expect(normalizeTilePreset('6x2')).toBe('auto');
    // The grid preference from before the tabs could only be one of the five grids of that time.
    expect(normalizeTilePresetBeforeTabs('2x2')).toBe('2x2');
    expect(normalizeTilePresetBeforeTabs('5x2')).toBe('auto');
  });

  it('offers the new grids in the View menu, and says why a grid with too few places is not applied', () => {
    const menus = JSON.stringify(buildAppMenuBar({ layoutMode: 'tile', tilePreset: '4x2' } as Parameters<typeof buildAppMenuBar>[0], []));
    for (const id of ['3x2', '4x2', '3x3', '5x2']) expect(menus).toContain(`"id":"layout-preset-${id}"`);
    expect(menus).toContain('"label":"Preset: 5 × 2 grid"');
    expect(menus).toMatch(/"id":"layout-preset-4x2"[^}]*"checked":true/);
    expect(chartGridUnavailableReason(9, '4x2')).toBe('This tab has 9 charts, and 4 × 2 grid has places for 8.');
    expect(chartGridUnavailableReason(9, '3x3')).toBeNull();
  });

  describe.each(COUNTS)('with %i charts', (count) => {
    it.each(ALL_GRIDS)('lays every chart out in the grid %s, or refuses a grid without a place for each', (grid) => {
      const chartTabs = charts(count);
      const state = { chartTabs, chartGroups: oneTab(chartTabs), activeChartTabId: 'c0' };
      const slots = grid === 'auto' ? Number.POSITIVE_INFINITY : getChartLayoutPresetInfo(grid).slots;
      const fits = slots >= count;
      expect(chartGroupCanUseGrid(count, grid)).toBe(fits);
      const applied = setChartGroupGrid(state, 'c0', grid);
      if (!fits) {
        // Greyed in the bar: the tab stays as it is.
        expect(applied).toBeNull();
        expect(chartGridUnavailableReason(count, grid)).toContain(`This tab has ${count} charts`);
        return;
      }
      // Auto is the grid the tab has already; a fixed grid is taken, and filled with blank charts.
      const after = applied ?? state;
      const tab = after.chartGroups[0]!;
      expect(tab.grid).toBe(grid);
      expect(tab.chartIds).toHaveLength(grid === 'auto' ? count : slots);
      expect(after.chartTabs.slice(0, count)).toEqual(chartTabs);
      expect(after.chartTabs.slice(count).every((item) => item.instrument === null)).toBe(true);
      // Every chart of the tab is on screen, and has a place in the grid at each width.
      const shown = chartsOnScreen(after);
      expect(shown).toHaveLength(tab.chartIds.length);
      for (const width of [1920, 1366, 1000, 620, 300]) {
        const geometry = getPresetTileGeometry(grid, shown.length, width);
        expect(geometry.spans).toHaveLength(shown.length);
        expect(geometry.columns).toBeGreaterThanOrEqual(1);
        // More than six charts: the rows keep a height that can be read, and the grid scrolls.
        expect(geometry.minRowHeight).toBeGreaterThanOrEqual(MIN_TILE_ROW_HEIGHT);
        if (grid !== 'auto') {
          // No chart is made narrower than the least width, down to one column.
          expect(geometry.columns).toBeLessThanOrEqual(Math.max(1, Math.floor(width / MIN_TILE_WIDTH)));
          expect(geometry.columns).toBeLessThanOrEqual(getChartLayoutPresetInfo(grid).columns);
        }
      }
      // The grid is saved with the tab and read back.
      const read = parsePersistedWorkspace(stringifyWorkspaceState(after))!;
      expect(chartGroupsOfPersistedWorkspace(read, 'auto')[0]).toMatchObject({ grid, chartIds: tab.chartIds });
    });
  });

  it('uses the columns of a grid on a wide window, and fewer on a narrow one', () => {
    expect(getPresetTileGeometry('5x2', 10, 1920)).toEqual({ columns: 5, spans: Array(10).fill(1), minRowHeight: MIN_TILE_ROW_HEIGHT });
    expect(getPresetTileGeometry('5x2', 10, 1000).columns).toBe(4);
    expect(getPresetTileGeometry('5x2', 10, 500).columns).toBe(2);
    expect(getPresetTileGeometry('4x2', 8, 1920).columns).toBe(4);
    expect(getPresetTileGeometry('3x3', 9, 1366).columns).toBe(3);
    expect(getPresetTileGeometry('3x2', 6, 1366)).toEqual({ columns: 3, spans: Array(6).fill(1), minRowHeight: 0 });
    // Fewer columns than the grid asks for: the rows keep their height and the grid scrolls.
    expect(getPresetTileGeometry('3x2', 6, 500)).toEqual({ columns: 2, spans: Array(6).fill(1), minRowHeight: MIN_TILE_ROW_HEIGHT });
    // The grids of before are laid out as before at the widths of before.
    expect(getPresetTileGeometry('2x2', 4, 1200)).toEqual({ columns: 2, spans: [1, 1, 1, 1], minRowHeight: 0 });
    expect(getPresetTileGeometry('1+2', 3, 1000)).toEqual({ columns: 3, spans: [2, 1, 1], rowSpans: [2, 1, 1], minRowHeight: 0 });
    expect(getPresetTileGeometry('1+2', 3, 600)).toEqual({ columns: 2, spans: [1, 1, 1], minRowHeight: MIN_TILE_ROW_HEIGHT });
  });

  it('lets Auto-Tile go up to 10 charts', () => {
    const wide = (count: number) => getAutoTileGeometry(count, 1600);
    expect(wide(7)).toEqual({ columns: 12, spans: [3, 3, 3, 3, 4, 4, 4], minRowHeight: MIN_TILE_ROW_HEIGHT });
    expect(wide(8)).toEqual({ columns: 4, spans: Array(8).fill(1), minRowHeight: MIN_TILE_ROW_HEIGHT });
    expect(wide(9)).toEqual({ columns: 3, spans: Array(9).fill(1), minRowHeight: MIN_TILE_ROW_HEIGHT });
    expect(wide(10)).toEqual({ columns: 5, spans: Array(10).fill(1), minRowHeight: MIN_TILE_ROW_HEIGHT });
    // More than 10 is laid out as 10; a tab holds no more.
    expect(wide(14).spans).toHaveLength(10);
    // A narrower window: two columns, an odd chart out across the last row, and the grid scrolls.
    expect(getAutoTileGeometry(9, 900)).toEqual({ columns: 2, spans: [1, 1, 1, 1, 1, 1, 1, 1, 2], minRowHeight: MIN_TILE_ROW_HEIGHT });
    expect(getAutoTileGeometry(10, 900)).toEqual({ columns: 2, spans: Array(10).fill(1), minRowHeight: MIN_TILE_ROW_HEIGHT });
    expect(getAutoTileGeometry(10, 480)).toEqual({ columns: 1, spans: Array(10).fill(1), minRowHeight: 225 });
    // Up to six charts it is as before.
    expect(wide(6)).toEqual({ columns: 3, spans: Array(6).fill(1), minRowHeight: 0 });
    expect(getAutoTileGeometry(5, 900)).toEqual({ columns: 2, spans: [1, 1, 1, 1, 2], minRowHeight: 0 });
    expect(getAutoTileGeometry(3, 900)).toEqual({ columns: 2, spans: [1, 1, 2], minRowHeight: 0 });
  });

  it('still reads a workspace from before the tabs with the six charts that Auto-Tile showed then', () => {
    const tabs = Array.from({ length: 9 }, (_, index) => ({ id: String(index + 1) }));
    expect(getVisibleTileTabs(tabs, '9').map((tab) => tab.id)).toEqual(['1', '2', '3', '4', '5', '9']);
    const old = stringifyWorkspaceState({ chartTabs: charts(9), activeChartTabId: 'c0', workspaceLayoutMode: 'tile' });
    expect(chartGroupsOfPersistedWorkspace(parsePersistedWorkspace(old), 'auto').map((group) => group.chartIds.length)).toEqual([6, 1, 1, 1]);
  });

  it('lets the grid of the screen scroll, and the bar take a second line', () => {
    const app = source('src/RootApp.tsx');
    expect(app).toContain('gridAutoRows: `minmax(${minRowHeight}px, 1fr)`,');
    expect(app).toContain("overflow: 'auto',");
    expect(source('src/components/ChartGroupBar.tsx')).toContain("flexWrap: 'wrap',");
    expect(source('src/components/ChartGroupBar.tsx')).toContain('...CHART_TILE_GRIDS.map((id) => {');
  });
});

describe('UX-28 the header of a small chart', () => {
  it('shows only the symbol, the time frame, the change in percent and the menu button, by the width of the header', () => {
    const css = source('src/styles/global.css');
    expect(css).toContain(`@container (max-width: 320px) {
  .eod-tile-header .eod-tile-roomy {
    display: none !important;
  }`);
    // The header is still the container that is measured, as before.
    expect(css).toContain(`.eod-tile-header {
  container-type: inline-size;
}`);
    const header = source('src/components/TileHeader.tsx');
    // The price, maximize and close give way.
    expect(header).toContain('<span className="eod-tile-roomy" style={tilePriceStyle}>{priceLabel}</span>');
    expect(header).toContain('<button type="button" data-tile-control="maximize" className="eod-tile-roomy" style={tileControlStyle}');
    expect(header).toContain('<button type="button" data-tile-control="close" className="eod-tile-roomy" style={tileControlStyle}');
    // The symbol, the time frame, the change in percent and the menu button carry no such class.
    expect(header).toContain('<span style={tileSymbolStyle}');
    expect(header).toContain('<span data-tile-timeframe style={tileTimeframeStyle}');
    expect(header).toContain('<span className="eod-tile-narrow">{`${formatSigned(changePct ?? 0)}%`}</span>');
    expect(header).toContain('<button ref={menuButtonRef} type="button" data-tile-control="menu" style={tileControlStyle}');
  });

  it('holds the rest in the one menu: maximize and close, beside the ways to move the chart', () => {
    const header = source('src/components/TileHeader.tsx');
    expect(header).toContain("{ key: 'maximize', label: isMaximized ? 'Restore tiled charts' : 'Maximize chart', run: () => toggleChartMaximize(tab.id) },");
    expect(header).toContain("{ key: 'close', label: 'Close this chart', disabled: !canCloseChartTab, run: () => closeChart(tab.id) },");
    // The menu is drawn on the page, so the header and the chart cannot cut it off or misplace it.
    expect(header).toContain('{menu && typeof document !== \'undefined\' && document.body ? createPortal(');
    expect(header).toContain('        document.body,\n      ) : null}');
  });
});

describe('UX-28 a watchlist as one tab', () => {
  const symbols = (count: number) => Array.from({ length: count }, (_, index) => ({ symbol: `S${index + 1}`, exchange: 'NSE', name: `Stock ${index + 1}` }));

  function handleFor(timeframe: ChartTimeframe = '15m') {
    const opened: Array<Parameters<WatchlistTabHandle['openChartGroup']>[0]> = [];
    const toasts: string[] = [];
    const handle: WatchlistTabHandle = {
      chartTabs: [{ id: 'other', timeframe: 'D' }, { id: 'selected', timeframe }],
      activeChartTabId: 'selected',
      openChartGroup: (next) => { opened.push(next); },
      addToast: (message) => { toasts.push(message); },
    };
    return { handle, opened, toasts };
  }

  it.each([[3, 3], [10, 10], [50, 10]])('opens the first symbols of a watchlist of %i as %i charts, in the order shown', (total, expected) => {
    const { handle, opened, toasts } = handleFor('15m');
    expect(openWatchlistAsTab(handle, 'Banks', symbols(total))).toBe(true);
    expect(opened).toHaveLength(1);
    const tab = opened[0]!;
    expect(tab.charts.map((item) => item.instrument?.symbol)).toEqual(symbols(expected).map((item) => item.symbol));
    // Named after the watchlist, on the time frame of the selected chart, Time frame and Crosshair linked.
    expect(tab.title).toBe('Banks');
    expect(tab.charts.every((item) => item.timeframe === '15m')).toBe(true);
    expect(tab.links).toEqual({ timeframe: true, crosshair: true });
    expect(tab.links).toBe(WATCHLIST_TAB_LINKS);
    expect(tab.grid).toBe('auto');
    // New charts: their own ids, the title of a loaded symbol, no bars, drawings or indicators yet.
    expect(new Set(tab.charts.map((item) => item.id)).size).toBe(expected);
    expect(tab.charts[0]).toMatchObject({ title: 'NSE:S1', requestedInstrument: { symbol: 'S1', exchange: 'NSE' }, rawBars: [], drawings: [], indicators: [] });
    expect(tab.charts[0]!.instrumentMeta).toMatchObject({ name: 'Stock 1' });
    // With more than 10 symbols a message says that the first 10 were opened.
    expect(toasts).toEqual(total > 10 ? [`Banks has ${total} symbols. The first 10 were opened as one tab.`] : []);
  });

  it('opens nothing for a watchlist without symbols, and says so', () => {
    const { handle, opened, toasts } = handleFor();
    expect(planWatchlistTab('Empty', [], 'D')).toBeNull();
    expect(openWatchlistAsTab(handle, 'Empty', [])).toBe(false);
    expect(opened).toEqual([]);
    expect(toasts).toEqual([EMPTY_WATCHLIST_TAB_MESSAGE]);
  });

  it('uses the daily time frame when no chart is selected', () => {
    const { handle, opened } = handleFor();
    handle.activeChartTabId = 'gone';
    openWatchlistAsTab(handle, 'Banks', symbols(2));
    expect(opened[0]!.charts.map((item) => item.timeframe)).toEqual(['D', 'D']);
  });

  it('is a button of the watchlist panel and an entry of its right-click menu, greyed for an empty watchlist', () => {
    const panel = source('src/components/Sidebar.tsx');
    expect(panel).toContain('if (selectedWatchlist) openWatchlistAsTab(useChartStore.getState(), selectedWatchlist.name, sortedWatchlistItems);');
    expect(panel).toContain(`                  data-watchlist-open-as-tab
                  disabled={sortedWatchlistItems.length === 0}
                  title={openAsOneTabTitle}`);
    expect(panel).toContain('                  Open as one tab\n');
    expect(panel).toContain('            Open Watchlist as One Tab\n');
    expect(panel.match(/openSelectedWatchlistAsTab\(\);|onClick=\{openSelectedWatchlistAsTab\}/g)).toHaveLength(2);
  });

  describe('loading', () => {
    /** A tab controller whose reads stay open until they are let through, one by one. */
    function harness() {
      const before = chart('before', 'BEFORE', 'D', { rawBars: [{ date: '2026-12-01', timestamp: 1, open: 1, high: 1, low: 1, close: 1, volume: 1 }], loadedAdjusted: false, loadedDividendAdjusted: false, loadedRightsAdjusted: false });
      let state = {
        chartTabs: [before], chartGroups: oneTab([before]), activeChartTabId: 'before', workspaceLayoutMode: 'single', maximizedChartTabId: null,
        adjustedMode: false, includeDividendAdjustments: false, includeRightsAdjustments: false,
      } as ChartStoreState;
      state = { ...state, ...repairChartGroups(state) } as ChartStoreState;
      const started: string[] = [];
      const open: Array<() => void> = [];
      const session = createChartTabSessionController({
        getState: () => state,
        setState: (update) => { state = { ...state, ...(typeof update === 'function' ? update(state) : update) }; },
        resetChartInteractionUi: () => {},
        hydrateChartTabData: (tabId) => {
          started.push(tabId);
          return new Promise<void>((done) => { open.push(done); });
        },
      });
      const wait = async () => { for (let turn = 0; turn < 40; turn += 1) await Promise.resolve(); };
      const finishOne = async () => { open.shift()?.(); await wait(); };
      const openWatchlist = async (count: number) => {
        const plan = planWatchlistTab('Banks', symbols(count), 'D')!;
        session.openChartGroup({ charts: plan.charts, grid: 'auto', title: 'Banks', links: WATCHLIST_TAB_LINKS });
        await wait();
        return plan.charts.map((item) => item.id);
      };
      return { session, getState: () => state, started, finishOne, openWatchlist, wait };
    }

    it('reads the charts one after another, the first one first', async () => {
      const h = harness();
      const ids = await h.openWatchlist(10);
      expect(h.getState().chartGroups[1]).toMatchObject({ title: 'Banks', grid: 'auto', links: { timeframe: true, crosshair: true }, chartIds: ids });
      // Only one read is open at a time.
      expect(h.started).toEqual([ids[0]]);
      await h.finishOne();
      expect(h.started).toEqual(ids.slice(0, 2));
      for (let read = 0; read < 12; read += 1) await h.finishOne();
      expect(h.started).toEqual(ids);
    });

    it('stops when the tab is closed while it loads', async () => {
      const h = harness();
      const ids = await h.openWatchlist(10);
      await h.finishOne();
      await h.finishOne();
      expect(h.started).toEqual(ids.slice(0, 3));
      h.session.closeChartTab(ids[0]!);
      expect(h.getState().chartGroups.map((group) => group.id)).toEqual(['before']);
      for (let read = 0; read < 12; read += 1) await h.finishOne();
      // The read that was open ended; no chart of the closed tab was read after it.
      expect(h.started).toEqual(ids.slice(0, 3));
    });

    it('stops when another tab is selected, and reads the rest when the tab is shown again', async () => {
      const h = harness();
      const ids = await h.openWatchlist(10);
      await h.finishOne();
      expect(h.started).toEqual(ids.slice(0, 2));
      h.session.activateChartTab('before');
      for (let read = 0; read < 12; read += 1) await h.finishOne();
      expect(h.started).toEqual(ids.slice(0, 2));

      // The charts still hold no bars, so they are read when their tab is shown: the selected one first.
      h.session.activateChartTab(ids[4]!);
      await h.wait();
      expect(h.started.slice(2)).toEqual([ids[4], ids[0]]);
    });
  });

  describe('minute charts in the store', () => {
    const initial = useChartStore.getState();
    afterEach(() => useChartStore.setState(initial, true));

    it('read their first bars one after another, the selected chart first, and stop for another tab', async () => {
      const started: string[] = [];
      const open: Array<() => void> = [];
      const read = vi.fn((tabId: string) => {
        started.push(tabId);
        return new Promise<void>((done) => { open.push(done); });
      });
      const wait = async () => { for (let turn = 0; turn < 40; turn += 1) await Promise.resolve(); };
      const minute = Array.from({ length: 10 }, (_, index) => chart(`m${index}`, `M${index}`, '5m'));
      const daily = chart('daily', 'DAILY', 'D');
      useChartStore.setState({ ensureIntradayBars: read, ensureIntradayDailyCloses: vi.fn(async () => undefined) });
      useChartStore.setState({
        chartTabs: [...minute, daily],
        chartGroups: [...oneTab(minute, { activeChartId: 'm3' }), { id: 'daily', grid: 'single', activeChartId: 'daily', chartIds: ['daily'] }],
        activeChartTabId: 'm3',
      });
      await wait();
      // One read at a time, the selected chart first.
      expect(started).toEqual(['m3']);
      open.shift()!();
      await wait();
      expect(started).toEqual(['m3', 'm0']);
      open.shift()!();
      await wait();
      expect(started).toEqual(['m3', 'm0', 'm1']);

      // Another tab is selected: the charts that wait are passed over.
      useChartStore.getState().activateChartTab('daily');
      for (let turn = 0; turn < 12; turn += 1) { open.shift()?.(); await wait(); }
      expect(started).toEqual(['m3', 'm0', 'm1']);

      // The tab is shown again: its charts read, again one at a time.
      useChartStore.getState().activateChartTab('m5');
      await wait();
      expect(started.slice(3)).toEqual(['m5']);
      for (let turn = 0; turn < 12; turn += 1) { open.shift()?.(); await wait(); }
      expect(new Set(started.slice(3))).toEqual(new Set(minute.map((tab) => tab.id)));
      expect(started.slice(3)).toHaveLength(10);
    });
  });
});
