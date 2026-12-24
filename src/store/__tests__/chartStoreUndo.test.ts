import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChartDrawing, OHLCBar } from '@/engine/types';
import { redoStepLabel, undoStepLabel } from '@/features/charts/chartHistoryService';
import { createBlankChartTab } from '@/features/charts/chartTabWorkspaceService';
import { registerDrawingActivity } from '@/features/charts/drawingActivity';
import { dispatchMenuCommand, type MenuRouterChartHandle } from '@/features/app/menuCommandRouter';
import { stringifyWorkspaceState } from '@/features/workspace/workspacePersistence';
import { getActiveChartTab, useChartStore } from '@/store/chartStore';
import type { ChartStoreState } from '@/store/chartStoreTypes';
import { getUiStoreState } from '@/store/uiStore';

// Undo and redo through the real chart store: every action that changes drawings must record.

const bars: OHLCBar[] = Array.from({ length: 30 }, (_, index) => {
  const at = new Date(2026, 0, 1 + index);
  return { date: `2026-01-${String(index + 1).padStart(2, '0')}`, timestamp: at.getTime(), open: 9, high: 12, low: 8, close: 10, volume: 1 };
});
const line = (id: string, price = 10): ChartDrawing => ({ id, kind: 'hline', price, color: '#fff', locked: false });
const store = () => useChartStore.getState();
const tab = () => getActiveChartTab(store().chartTabs, store().activeChartTabId)!;
const ids = () => tab().drawings.map((drawing) => drawing.id);

describe('undo and redo in the chart store', () => {
  const initial = useChartStore.getState();

  beforeEach(() => {
    const instrument = { exchange: 'NSE', symbol: 'AAA' };
    const blank = { ...createBlankChartTab(1), instrument, requestedInstrument: instrument, rawBars: bars, displayBars: bars };
    useChartStore.setState({ chartTabs: [blank], activeChartTabId: blank.id });
  });

  afterEach(() => {
    getUiStoreState().closeDrawingProperties();
    useChartStore.setState({ chartTabs: initial.chartTabs, activeChartTabId: initial.activeChartTabId });
  });

  type DrawingAction = Extract<keyof ChartStoreState, `${string}Drawing` | `${string}Drawings` | `${string}DrawingLock`>;
  const changes: Record<Exclude<DrawingAction, 'selectDrawing'>, () => void> = {
    addDrawing: () => store().addDrawing(line('new')),
    addDrawings: () => store().addDrawings([line('new'), line('newer')]),
    updateDrawing: () => store().updateDrawing(line('b', 99)),
    toggleDrawingLock: () => store().toggleDrawingLock('b'),
    deleteSelectedDrawing: () => store().deleteSelectedDrawing(),
    clearDrawings: () => store().clearDrawings(),
  };

  it.each(Object.entries(changes))('%s is one step', (_name, change) => {
    store().addDrawings([line('a'), line('b'), line('c')]);
    store().selectDrawing('b');
    const before = tab().drawings;
    change();
    const after = tab().drawings;
    expect(after).not.toEqual(before);
    store().undoChartChange();
    expect(tab().drawings).toEqual(before);
    store().redoChartChange();
    expect(tab().drawings).toEqual(after);
    expect(tab().history?.done).toHaveLength(2);
  });

  it('has a test above for every action of the store that changes drawings', () => {
    const actions = Object.entries(store())
      .filter(([name, value]) => typeof value === 'function' && /Drawings?$|DrawingLock$/.test(name))
      .map(([name]) => name);
    expect(actions.sort()).toEqual([...Object.keys(changes), 'selectDrawing'].sort());
  });

  it('names a group by what made it', () => {
    store().addDrawings([line('a'), line('b')], undefined, { label: 'Auto Draw' });
    expect(undoStepLabel(tab())).toBe('Auto Draw');
    store().undoChartChange();
    expect(ids()).toEqual([]);
    expect(redoStepLabel(tab())).toBe('Auto Draw');
  });

  it('changes the active chart only', () => {
    store().addDrawing(line('first'));
    const firstId = store().activeChartTabId;
    store().duplicateChartTab(firstId);
    expect(store().activeChartTabId).not.toBe(firstId);
    // The copy has the drawing but not the steps of the original.
    expect(ids()).toEqual(['first']);
    expect(undoStepLabel(tab())).toBeNull();
    store().undoChartChange();
    expect(ids()).toEqual(['first']);
    store().activateChartTab(firstId);
    store().undoChartChange();
    expect(ids()).toEqual([]);
  });

  it('starts a new sheet without the steps of the sheet that was saved', () => {
    store().addDrawing(line('first'));
    store().saveCurrentAsSheet(store().activeChartTabId, 'Sheet 1');
    expect(ids()).toEqual([]);
    expect(undoStepLabel(tab())).toBeNull();
    expect(redoStepLabel(tab())).toBeNull();
  });

  it('never writes the steps to the workspace', () => {
    const plain = stringifyWorkspaceState(store());
    store().addDrawing(line('first'));
    store().undoChartChange();
    expect(tab().history?.undone).toHaveLength(1);
    expect(stringifyWorkspaceState(store()).replaceAll('"NSE:AAA":[]', '')).toBe(plain.replaceAll('"NSE:AAA":[]', ''));
  });

  it('closes the Drawing Properties of the drawing it changes, and no other', () => {
    store().addDrawings([line('a'), line('b')]);
    store().updateDrawing(line('a', 50));
    getUiStoreState().openDrawingProperties('b');
    store().undoChartChange();
    expect(getUiStoreState().drawingPropertiesDrawingId).toBe('b');
    getUiStoreState().openDrawingProperties('a');
    store().redoChartChange();
    expect(getUiStoreState().drawingPropertiesDrawingId).toBeNull();
  });

  it('waits while a drawing is half placed or dragged', () => {
    store().addDrawing(line('first'));
    let busy = true;
    const done = registerDrawingActivity(() => busy);
    store().undoChartChange();
    expect(ids()).toEqual(['first']);
    busy = false;
    store().undoChartChange();
    expect(ids()).toEqual([]);
    busy = true;
    done();
    store().redoChartChange();
    expect(ids()).toEqual(['first']);
  });

  it('answers the menu commands', () => {
    store().addDrawing(line('first'));
    const handle = { ...store(), getActiveSelectedDrawingId: () => null } as unknown as MenuRouterChartHandle;
    dispatchMenuCommand('menu:undoDrawing', undefined, handle);
    expect(ids()).toEqual([]);
    dispatchMenuCommand('menu:redoDrawing', undefined, handle);
    expect(ids()).toEqual(['first']);
  });
});
