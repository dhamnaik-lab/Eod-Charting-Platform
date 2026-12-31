import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChartDrawing, OHLCBar } from '@/engine/types';
import { copyChartTab, createBlankChartTab } from '@/features/charts/chartTabWorkspaceService';
import { startSavingOnLeave } from '@/features/workspace/saveOnLeave';
import { consumeWorkspaceRecoveryNotice, parsePersistedWorkspace } from '@/features/workspace/workspacePersistence';
import type { ChartTabState } from '@/store/chartStoreTypes';

// Drawing tools audit, batch 1: a drawing is never lost, copied by its name, or taken off by a
// second press, and the last change is saved before the app closes. The real chart store runs here.

const platform = vi.hoisted(() => ({ saves: [] as string[], finish: null as null | Promise<void> }));
vi.mock('@/platform', async (importOriginal) => {
  const snapshot = { activeDatabasePath: 'E:\\db\\test', knownDatabases: [], dbStats: null, watchlists: [], theme: 'dark' };
  const api = {
    getAppSnapshot: async () => structuredClone(snapshot),
    getDbStats: async () => null,
    getSetting: async () => null,
    listWatchlists: async () => [],
    getWatchlists: async () => [],
    getIntradaySettings: async () => { throw new Error('no settings in this test'); },
    setSetting: async ({ key, value }: { key: string; value: string }) => {
      if (platform.finish) await platform.finish;
      if (key === 'workspace.chartLayout.v1') platform.saves.push(value);
      return { success: true };
    },
  };
  return { ...(await importOriginal<object>()), getDesktopApi: () => api, requireDesktopApi: () => api };
});

import { saveWaitingWorkspaceChange, useChartStore } from '@/store/chartStore';
import { getUiStoreState } from '@/store/uiStore';

const line = (id: string, more: Partial<ChartDrawing> = {}) =>
  ({ id, kind: 'hline', price: 10, color: '#fff', locked: false, ...more }) as ChartDrawing;
const store = () => useChartStore.getState();
const tabOf = (id: string) => store().chartTabs.find((tab) => tab.id === id)!;
const ids = (id: string) => tabOf(id).drawings.map((drawing) => drawing.id);
const bars: OHLCBar[] = Array.from({ length: 30 }, (_, index) => ({
  date: `2026-01-${String(index + 1).padStart(2, '0')}`, timestamp: new Date(2026, 0, 1 + index).getTime(),
  open: 9, high: 12, low: 8, close: 10, volume: 1,
}));
const chart = (id: string): ChartTabState => {
  const instrument = { exchange: 'NSE', symbol: id.toUpperCase() };
  return { ...createBlankChartTab(1), id, instrument, requestedInstrument: instrument, rawBars: bars, displayBars: bars };
};
const properties = () => getUiStoreState().drawingPropertiesDrawingId;
const toasts = () => store().toasts.map((toast) => toast.message);

const initial = useChartStore.getState();
beforeEach(() => {
  vi.useFakeTimers();
  platform.saves = [];
  platform.finish = null;
  useChartStore.setState({
    chartTabs: [chart('left'), chart('right')],
    activeChartTabId: 'left',
    toasts: [],
  });
});
afterEach(async () => {
  getUiStoreState().closeDrawingProperties();
  useChartStore.setState({ chartTabs: initial.chartTabs, activeChartTabId: initial.activeChartTabId, snapshot: initial.snapshot, toasts: [] });
  await vi.advanceTimersByTimeAsync(5_000);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('deleting and clearing', () => {
  it('takes off one drawing for each time one is selected (H-17)', () => {
    store().addDrawings([line('a'), line('b'), line('c')]);
    store().selectDrawing('b');
    store().deleteSelectedDrawing();
    expect(tabOf('left').selectedDrawingId).toBeNull();
    // Delete held down, or pressed again.
    store().deleteSelectedDrawing();
    store().deleteSelectedDrawing();
    expect(ids('left')).toEqual(['a', 'c']);
  });

  it.each([
    [[line('a')], 'Cleared 1 drawing. Press Ctrl+Z to bring it back.'],
    [[line('a'), line('b'), line('c', { locked: true })], 'Cleared 2 drawings. 1 locked one stays. Press Ctrl+Z to bring them back.'],
    [[line('a', { locked: true })], 'Every drawing on this chart is locked, so none was cleared.'],
  ])('says what Clear All did, and Undo brings it back (M-14)', (drawings, message) => {
    store().addDrawings(drawings);
    store().clearDrawings();
    expect(toasts()).toEqual([message]);
    expect(tabOf('left').drawings).toEqual(drawings.filter((drawing) => drawing.locked));
    store().undoChartChange();
    if (drawings.some((drawing) => !drawing.locked)) expect(tabOf('left').drawings).toEqual(drawings);
  });

  it('says nothing when there was nothing to clear', () => {
    store().clearDrawings();
    expect(toasts()).toEqual([]);
  });
});

describe('Drawing Properties beside other charts (C-01)', () => {
  beforeEach(() => {
    store().addDrawings([line('a'), line('b')]);
    getUiStoreState().openDrawingProperties('a', 'left');
  });

  it('stays open when something changes on another chart', () => {
    store().activateChartTab('right');
    store().addDrawing(line('c'));
    store().undoChartChange();
    store().redoChartChange();
    store().selectDrawing('c');
    store().deleteSelectedDrawing();
    store().clearDrawings();
    expect(properties()).toBe('a');
  });

  it('stays open while a tool is picked, used on another chart and put down again', () => {
    const ui = getUiStoreState;
    store().activateChartTab('right');
    ui().setDrawingTool('trendline');
    expect(properties()).toBe('a');
    store().addDrawing(line('c'));
    ui().releaseDrawingTool();
    ui().setDrawingTool('crosshair');
    ui().setDrawingTool('cursor');
    expect(properties()).toBe('a');
    expect(ui().drawingPropertiesTabId).toBe('left');
    // Leaving the chart for another tab or sheet still closes it.
    ui().setDrawingTool('fib');
    ui().resetDrawingInteraction();
    expect(properties()).toBeNull();
    expect(ui().activeDrawingTool).toBe('cursor');
  });

  it('is not closed by the tool keys of a chart, and Escape closes only the window of its own chart', () => {
    const canvas = readFileSync(resolve(process.cwd(), 'src/components/ChartCanvas.tsx'), 'utf8');
    const part = (from: string, to: string) => {
      const start = canvas.indexOf(from);
      expect(start, from).toBeGreaterThan(-1);
      return canvas.slice(start, canvas.indexOf(to, start));
    };
    expect(part('const clearDrawingSelectionAndMenus = ', 'const clearTransientDrawingUi = ')).not.toContain('closeDrawingProperties');
    expect(part('const clearTransientDrawingUi = ', 'useEffect')).toContain('if (ownsDrawingProperties) closeDrawingProperties();');
    // H, V and L go through the first of these; X and C are the two calls of the second.
    const toggle = part('const togglePrimaryDrawingTool = ', 'useEffect');
    expect(toggle).toContain('clearDrawingSelectionAndMenus();');
    expect(toggle).not.toContain('clearTransientDrawingUi');
    const keys = part("if (lowerKey === 'x')", "if (event.key === 'ArrowUp')");
    expect(keys).not.toContain('clearTransientDrawingUi');
    expect(keys.match(/clearDrawingSelectionAndMenus\(\);/g)).toHaveLength(2);
  });

  it('stays open when another drawing is deleted, and closes when its own is', () => {
    store().selectDrawing('b');
    store().deleteSelectedDrawing();
    expect(properties()).toBe('a');
    store().selectDrawing('a');
    store().deleteSelectedDrawing();
    expect(properties()).toBeNull();
    expect(getUiStoreState().drawingPropertiesTabId).toBeNull();
  });

  it('closes when Undo changes its drawing', () => {
    store().undoChartChange();
    expect(properties()).toBeNull();
  });

  it('counts every request, so that the open window comes to the front', () => {
    const before = getUiStoreState().drawingPropertiesOpenCount;
    getUiStoreState().openDrawingProperties('a', 'left');
    expect(getUiStoreState().drawingPropertiesOpenCount).toBe(before + 1);
  });
});

describe('a copy of a chart (M-19)', () => {
  it('has drawings of its own, with one new id wherever a drawing is held', () => {
    const inSheet: ChartTabState = { ...chart('left'), drawings: [line('a'), line('s')], drawingScopes: { 'NSE:LEFT': [line('a'), line('s')] } };
    const source = {
      ...chart('left'),
      drawings: [line('a'), line('b')],
      drawingScopes: { 'NSE:LEFT': [line('a'), line('b')], 'NSE:OTHER': [line('o')] },
      selectedDrawingId: 'b',
      sheets: [{ id: 'sheet', title: 'Sheet 1', workspace: { chartTabs: [inSheet], activeChartTabId: 'left' } }],
    } as unknown as ChartTabState;
    const before = structuredClone(source);
    const copy = copyChartTab(source);
    expect(source).toEqual(before);

    const [a, b] = copy.drawings.map((drawing) => drawing.id);
    const other = copy.drawingScopes['NSE:OTHER'][0].id;
    const sheetChart = copy.sheets[0].workspace.chartTabs[0];
    expect(new Set([a, b, other, 'a', 'b', 'o']).size).toBe(6);
    expect(copy.drawingScopes['NSE:LEFT'].map((drawing) => drawing.id)).toEqual([a, b]);
    expect(copy.selectedDrawingId).toBe(b);
    expect(sheetChart.drawings?.[0].id).toBe(a);
    expect(sheetChart.drawings?.[1].id).not.toBe('s');
    expect(copy.drawings.map(({ id: _id, ...rest }) => rest)).toEqual(source.drawings.map(({ id: _id, ...rest }) => rest));
  });

  it('leaves the selection of something that is no drawing of the chart as it is', () => {
    expect(copyChartTab({ ...chart('left'), drawings: [line('a')], selectedDrawingId: 'scan:1' }).selectedDrawingId).toBe('scan:1');
  });
});

describe('damaged drawings in a saved layout (M-18)', () => {
  const read = (drawings: unknown[]) => {
    const { chartTabs } = parsePersistedWorkspace(JSON.stringify({
      version: 1,
      activeChartTabId: 'left',
      chartTabs: [{ ...chart('left'), drawings, drawingScopes: { 'NSE:LEFT': drawings } }],
    }))!;
    expect(chartTabs[0].drawingScopes?.['NSE:LEFT']).toEqual(chartTabs[0].drawings);
    return chartTabs[0].drawings.map((drawing) => drawing.id);
  };
  const triangle = (id: string, anchors: unknown) => ({ id, kind: 'triangle', color: '#fff', locked: false, anchors });
  const point = { barIndex: 1, price: 10 };

  it('leaves out the ones that would stop the chart, and keeps the rest', () => {
    consumeWorkspaceRecoveryNotice();
    expect(read([
      line('good'),
      triangle('good points', [point, point, point]),
      { id: 'no words', kind: 'text', color: '#fff', barIndex: 1, price: 1 },
      triangle('no points', undefined),
      triangle('no price', [point, { barIndex: 2 }, point]),
      triangle('empty point', [point, null, point]),
      { id: 'from a newer version', kind: 'somethingNew', color: '#fff' },
    ])).toEqual(['good', 'good points', 'from a newer version']);
  });
});

describe('the last change before the app closes (L-08)', () => {
  beforeEach(async () => {
    await store().refreshSnapshot();
    await vi.advanceTimersByTimeAsync(5_000);
    platform.saves = [];
  });

  it('is saved at once, and not a second time by the autosave', async () => {
    store().addDrawing(line('last'));
    await vi.advanceTimersByTimeAsync(100);
    expect(platform.saves).toHaveLength(0);
    await saveWaitingWorkspaceChange();
    expect(platform.saves).toHaveLength(1);
    expect(platform.saves[0]).toContain('"last"');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(platform.saves).toHaveLength(1);
  });

  it('is left alone when nothing waits', async () => {
    store().addDrawing(line('saved'));
    await vi.advanceTimersByTimeAsync(5_000);
    const saved = platform.saves.length;
    await saveWaitingWorkspaceChange();
    expect(platform.saves).toHaveLength(saved);
  });

  it('is waited for when its save already runs', async () => {
    let finish = () => undefined as void;
    platform.finish = new Promise((resolve) => { finish = () => resolve(); });
    store().addDrawing(line('last'));
    await vi.advanceTimersByTimeAsync(300);
    let closed = false;
    void saveWaitingWorkspaceChange(true).then(() => { closed = true; });
    await vi.advanceTimersByTimeAsync(100);
    expect(closed).toBe(false);
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(closed).toBe(true);
    expect(platform.saves).toHaveLength(1);
  });

  it('never keeps the app from closing', async () => {
    platform.finish = new Promise(() => undefined);
    store().addDrawing(line('last'));
    let closed = false;
    void saveWaitingWorkspaceChange().then(() => { closed = true; });
    await vi.advanceTimersByTimeAsync(1_900);
    expect(closed).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    expect(closed).toBe(true);
  });

  it('is saved when the window loses the focus and when Alt is pressed, until it is stopped', () => {
    const target = new EventTarget();
    vi.stubGlobal('window', target);
    const save = vi.fn(async () => undefined);
    const key = (value: string, repeat = false) => Object.assign(new Event('keydown'), { key: value, repeat });
    const stop = startSavingOnLeave(save);
    target.dispatchEvent(new Event('blur'));
    target.dispatchEvent(key('Alt'));
    target.dispatchEvent(key('Alt', true));
    target.dispatchEvent(key('a'));
    expect(save).toHaveBeenCalledTimes(2);
    stop();
    target.dispatchEvent(new Event('blur'));
    expect(save).toHaveBeenCalledTimes(2);
  });
});
