import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChartDrawing, ChartTimeframe, OHLCBar } from '@/engine/types';
import {
  OWN_ARRANGEMENT_KEY,
  applyChartArrangement,
  restoreKeptArrangementButtons,
  type ChartArrangementHandle,
} from '@/features/app/chartArrangementActions';
import { buildAppMenuBar } from '@/features/app/appMenuModel';
import { getUiPreferences, resetUiPreferencesForTests, setUiPreferences } from '@/features/app/uiPreferences';
import { getPresetTileGeometry } from '@/features/charts/chartLayoutPresets';
import { createBlankChartTab, moveChartTabInList } from '@/features/charts/chartTabWorkspaceService';
import { readChartTimeframePreferences } from '@/features/charts/chartTimeFrameMenu';
import type { ChartGroupGrid } from '@/features/workspace/chartGroups';
import {
  chartGroupsOfPersistedWorkspace,
  parsePersistedWorkspace,
  resolveWorkspaceLayoutMode,
  serializeWorkspaceState,
} from '@/features/workspace/workspacePersistence';
import type { ChartTabState } from '@/store/chartStoreTypes';

const bar = (day: number): OHLCBar => ({
  date: `2026-12-0${day}`, timestamp: Date.UTC(2026, 11, day), open: 10, high: 11, low: 9, close: 10, volume: 1,
});
const tab = (id: string, timeframe: ChartTimeframe, symbol = 'ABC'): ChartTabState => ({
  ...createBlankChartTab(1), id, timeframe, title: `NSE:${symbol}`, instrument: { symbol, exchange: 'NSE' },
  rawBars: [bar(1), bar(2), bar(3)], displayBars: [bar(1), bar(2), bar(3)],
});

function memoryStorage(): Storage {
  const held = new Map<string, string>();
  return {
    getItem: (key: string) => held.get(key) ?? null,
    setItem: (key: string, value: string) => { held.set(key, value); },
    removeItem: (key: string) => { held.delete(key); },
  } as unknown as Storage;
}

beforeEach(() => {
  resetUiPreferencesForTests();
  vi.stubGlobal('window', { localStorage: memoryStorage(), dispatchEvent: () => true });
});

describe('UX-06 a layout saved by name', () => {
  const state = { chartTabs: [tab('one', 'D'), tab('two', '5m')], activeChartTabId: 'two' };

  it('keeps tiles although the active tab says single, and its grid', () => {
    const saved = JSON.stringify(serializeWorkspaceState({ ...state, workspaceLayoutMode: 'tile', tilePreset: '2x2' }));
    const read = parsePersistedWorkspace(saved)!;
    expect(resolveWorkspaceLayoutMode(read)).toBe('tile');
    expect(read.tilePreset).toBe('2x2');
    // UX-26: the grid of the layout becomes the grid of its tab. The grid preference is left alone.
    void setUiPreferences({ tilePreset: '1x2' });
    expect(chartGroupsOfPersistedWorkspace(read, getUiPreferences().tilePreset)).toEqual([
      { id: 'one', grid: '2x2', activeChartId: 'two', chartIds: ['one', 'two'] },
    ]);
    expect(getUiPreferences().tilePreset).toBe('1x2');
  });

  it('takes the grid chosen then for a layout saved before, and for the autosaved workspace', () => {
    // UX-26: such a layout names no grid. The grid chosen before says which charts were on screen together.
    void setUiPreferences({ tilePreset: '1x2' });
    const autosaved = serializeWorkspaceState({ ...state, workspaceLayoutMode: 'tile' });
    expect('tilePreset' in autosaved).toBe(false);
    const read = parsePersistedWorkspace(JSON.stringify(autosaved))!;
    expect(chartGroupsOfPersistedWorkspace(read, getUiPreferences().tilePreset)).toEqual([
      { id: 'one', grid: '1x2', activeChartId: 'two', chartIds: ['one', 'two'] },
    ]);
    expect(chartGroupsOfPersistedWorkspace(null, '1x2')).toEqual([]);
    expect(getUiPreferences().tilePreset).toBe('1x2');
  });
});

describe('UX-07 the Daily and Intraday arrangements', () => {
  // UX-26: an arrangement opens one new tab with its charts. It rearranges nothing, leaves the
  // time frame buttons alone, and has no way back.
  function harness(chartTabs: ChartTabState[], activeChartTabId: string) {
    const opened: Array<{ charts: ChartTabState[]; grid: ChartGroupGrid; title?: string }> = [];
    const handle: ChartArrangementHandle = {
      chartTabs, activeChartTabId, addToast: vi.fn(),
      openChartGroup: (next) => { opened.push(next); },
    };
    return { handle, opened };
  }
  const named = (charts: readonly ChartTabState[]) => charts.map((item) => `${item.instrument?.symbol} ${item.timeframe}`);
  const buttons = () => readChartTimeframePreferences().favorites;

  it('opens 5m, 15m and daily of the symbol as one new tab, and changes no open chart', () => {
    const drawn = { ...tab('mine', 'D'), drawings: [{ id: 'x', kind: 'hline', price: 10 } as unknown as ChartDrawing] };
    const open = [tab('other', 'W', 'XYZ'), drawn];
    const { handle, opened } = harness(open, 'mine');
    const ownButtons = buttons();
    applyChartArrangement(handle, 'intraday');
    expect(opened).toHaveLength(1);
    expect(named(opened[0]!.charts)).toEqual(['ABC 5m', 'ABC 15m', 'ABC D']);
    expect(opened[0]!.grid).toBe('1+2');
    // New charts: none of them is an open chart, and nothing is drawn on them.
    expect(opened[0]!.charts.every((item) => !open.some((other) => other.id === item.id))).toBe(true);
    expect(opened[0]!.charts.every((item) => item.drawings.length === 0 && item.indicators.length === 0)).toBe(true);
    expect(handle.chartTabs).toEqual(open);
    expect(handle.chartTabs[1]).toBe(drawn);
    expect(getUiPreferences().tilePreset).toBe('auto');
    expect(buttons()).toEqual(ownButtons);
    expect(window.localStorage.getItem(OWN_ARRANGEMENT_KEY)).toBeNull();
  });

  it('opens one daily chart as a new tab for the Daily arrangement', () => {
    const { handle, opened } = harness([tab('mine', '5m')], 'mine');
    const ownButtons = buttons();
    applyChartArrangement(handle, 'daily');
    expect(opened).toHaveLength(1);
    expect(named(opened[0]!.charts)).toEqual(['ABC D']);
    expect(opened[0]!.grid).toBe('single');
    expect(buttons()).toEqual(ownButtons);
  });

  it('has no "Back to My Arrangement" in the menus', () => {
    const menus = JSON.stringify(buildAppMenuBar({ layoutMode: 'single' } as Parameters<typeof buildAppMenuBar>[0], []));
    expect(menus).toContain('menu:applyArrangement');
    expect(menus).not.toContain('menu:restoreArrangement');
    expect(menus).not.toContain('My Arrangement');
  });

  it('puts the buttons that an older version kept back once, and deletes what was kept', () => {
    expect(restoreKeptArrangementButtons()).toBe(false);
    window.localStorage.setItem(OWN_ARRANGEMENT_KEY, JSON.stringify({
      tabIds: ['a'], activeChartTabId: 'a', addedTabIds: [], layoutMode: 'single', tilePreset: 'auto', buttons: ['15m', 'D', 'W'],
    }));
    expect(restoreKeptArrangementButtons()).toBe(true);
    expect(buttons()).toEqual(['15m', 'D', 'W']);
    expect(window.localStorage.getItem(OWN_ARRANGEMENT_KEY)).toBeNull();
    expect(restoreKeptArrangementButtons()).toBe(false);

    // What cannot be read is deleted too, and changes no button.
    window.localStorage.setItem(OWN_ARRANGEMENT_KEY, 'not json');
    expect(restoreKeptArrangementButtons()).toBe(false);
    expect(window.localStorage.getItem(OWN_ARRANGEMENT_KEY)).toBeNull();
    expect(buttons()).toEqual(['15m', 'D', 'W']);
  });

  it('changes nothing without a symbol', () => {
    const { handle, opened } = harness([createBlankChartTab(1)], 'none');
    handle.activeChartTabId = handle.chartTabs[0].id;
    applyChartArrangement(handle, 'intraday');
    expect(opened).toEqual([]);
    expect(handle.addToast).toHaveBeenCalledTimes(1);
  });

  it('gives the first chart two columns and both rows', () => {
    expect(getPresetTileGeometry('1+2', 3, 1000)).toEqual({ columns: 3, spans: [2, 1, 1], rowSpans: [2, 1, 1], minRowHeight: 0 });
    expect(getPresetTileGeometry('1+2', 2, 1000)).toEqual({ columns: 2, spans: [1, 1], minRowHeight: 0 });
  });
});

describe('UX-13 moving a tab', () => {
  it('puts it at the place and leaves the rest in order', () => {
    const list = ['a', 'b', 'c', 'd'].map((id) => ({ id }));
    const ids = (next: Array<{ id: string }> | null) => next?.map((item) => item.id).join('') ?? null;
    expect(ids(moveChartTabInList(list, 'a', 2))).toBe('bcad');
    expect(ids(moveChartTabInList(list, 'd', 0))).toBe('dabc');
    expect(ids(moveChartTabInList(list, 'b', 99))).toBe('acdb');
    expect(ids(moveChartTabInList(list, 'b', 1))).toBeNull();
    expect(ids(moveChartTabInList(list, 'x', 1))).toBeNull();
  });
});
