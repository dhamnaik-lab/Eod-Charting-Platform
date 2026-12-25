import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChartDrawing, ChartTimeframe, OHLCBar } from '@/engine/types';
import { applyChartArrangement, restoreOwnArrangement, type ChartArrangementHandle } from '@/features/app/chartArrangementActions';
import { restoreLayoutTilePreset } from '@/features/app/chartLayoutPresetActions';
import { getUiPreferences, resetUiPreferencesForTests, setUiPreferences } from '@/features/app/uiPreferences';
import { getPresetTileGeometry } from '@/features/charts/chartLayoutPresets';
import { createBlankChartTab, moveChartTabInList } from '@/features/charts/chartTabWorkspaceService';
import { readChartTimeframePreferences } from '@/features/charts/chartTimeFrameMenu';
import { parsePersistedWorkspace, resolveWorkspaceLayoutMode, serializeWorkspaceState } from '@/features/workspace/workspacePersistence';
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
    restoreLayoutTilePreset(saved);
    expect(getUiPreferences().tilePreset).toBe('2x2');
  });

  it('leaves the grid alone for a layout saved before, and for the autosaved workspace', () => {
    void setUiPreferences({ tilePreset: '1x2' });
    const autosaved = serializeWorkspaceState({ ...state, workspaceLayoutMode: 'tile' });
    expect('tilePreset' in autosaved).toBe(false);
    restoreLayoutTilePreset(JSON.stringify(autosaved));
    restoreLayoutTilePreset('not a layout');
    expect(getUiPreferences().tilePreset).toBe('1x2');
  });
});

describe('UX-07 the Daily and Intraday arrangements', () => {
  function harness(chartTabs: ChartTabState[], activeChartTabId: string) {
    const handle: ChartArrangementHandle = {
      chartTabs, activeChartTabId, workspaceLayoutMode: 'single', addToast: vi.fn(),
      arrangeCharts: (next) => {
        handle.chartTabs = next.chartTabs;
        handle.activeChartTabId = next.activeChartTabId;
        handle.workspaceLayoutMode = next.layoutMode;
      },
    };
    return handle;
  }
  const shown = (handle: ChartArrangementHandle) => handle.chartTabs.map((item) => `${item.instrument?.symbol} ${item.timeframe}`);
  const buttons = () => readChartTimeframePreferences().favorites;

  it('shows 5m, 15m and daily of the symbol, using the chart that is open, and keeps the others', () => {
    const drawn = { ...tab('mine', 'D'), drawings: [{ id: 'x', kind: 'hline', price: 10 } as unknown as ChartDrawing] };
    const handle = harness([tab('other', 'W', 'XYZ'), drawn], 'mine');
    applyChartArrangement(handle, 'intraday');
    expect(shown(handle)).toEqual(['ABC 5m', 'ABC 15m', 'ABC D', 'XYZ W']);
    expect(handle.chartTabs[2]).toBe(drawn);
    expect(handle.chartTabs[0].drawings).toEqual([]);
    expect(handle.activeChartTabId).toBe(handle.chartTabs[0].id);
    expect(handle.workspaceLayoutMode).toBe('tile');
    expect(getUiPreferences().tilePreset).toBe('1+2');
    expect(buttons()).toEqual(['1m', '5m', '15m', '1h', 'D']);
  });

  it('goes back to what was there, also after both arrangements', () => {
    void setUiPreferences({ tilePreset: '2x1' });
    const before = [tab('other', 'W', 'XYZ'), tab('mine', 'D')];
    const handle = harness(before, 'mine');
    const ownButtons = buttons();
    applyChartArrangement(handle, 'intraday');
    applyChartArrangement(handle, 'daily');
    expect(handle.workspaceLayoutMode).toBe('single');
    expect(handle.activeChartTabId).toBe('mine');
    expect(buttons()).toEqual(['5m', 'D', 'W', 'M']);
    expect(restoreOwnArrangement(handle)).toBe(true);
    expect(handle.chartTabs).toEqual(before);
    expect(handle.activeChartTabId).toBe('mine');
    expect(handle.workspaceLayoutMode).toBe('single');
    expect(getUiPreferences().tilePreset).toBe('2x1');
    expect(buttons()).toEqual(ownButtons);
    expect(restoreOwnArrangement(handle)).toBe(false);
  });

  it('never closes a chart that something was drawn on', () => {
    const handle = harness([tab('mine', 'D')], 'mine');
    applyChartArrangement(handle, 'intraday');
    const line = [{ id: 'x', kind: 'hline', price: 10 } as unknown as ChartDrawing];
    handle.chartTabs = handle.chartTabs.map((item) => (item.timeframe === '15m' ? { ...item, drawings: line } : item));
    restoreOwnArrangement(handle);
    expect(shown(handle)).toEqual(['ABC D', 'ABC 15m']);
  });

  it('changes nothing without a symbol', () => {
    const handle = harness([createBlankChartTab(1)], 'none');
    handle.activeChartTabId = handle.chartTabs[0].id;
    applyChartArrangement(handle, 'intraday');
    expect(handle.workspaceLayoutMode).toBe('single');
    expect(handle.addToast).toHaveBeenCalledTimes(1);
    expect(restoreOwnArrangement(handle)).toBe(false);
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
