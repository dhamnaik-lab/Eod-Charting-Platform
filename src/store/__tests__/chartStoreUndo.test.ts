import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChartDrawing, OHLCBar } from '@/engine/types';
import { redoStepLabel, undoStepLabel } from '@/features/charts/chartHistoryService';
import { createBlankChartTab } from '@/features/charts/chartTabWorkspaceService';
import { registerDrawingActivity } from '@/features/charts/drawingActivity';
import { onIndicatorsStepped, type IndicatorsStepped } from '@/features/charts/indicatorStepEvents';
import { dispatchMenuCommand, type MenuRouterChartHandle } from '@/features/app/menuCommandRouter';
import { parsePersistedWorkspace, stringifyWorkspaceState } from '@/features/workspace/workspacePersistence';
import { getActiveChartTab, useChartStore } from '@/store/chartStore';
import type { ChartStoreState } from '@/store/chartStoreTypes';
import { getUiStoreState } from '@/store/uiStore';

// Undo and redo through the real chart store: every action that changes drawings or indicators must record.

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

  /** These change no drawing: a selection, and the switch for the same drawings on all charts of a symbol. */
  const NO_STEP = ['selectDrawing', 'toggleSharedDrawings'] as const;
  type DrawingAction = Extract<keyof ChartStoreState, `${string}Drawing` | `${string}Drawings` | `${string}DrawingLock`>;
  const changes: Record<Exclude<DrawingAction, (typeof NO_STEP)[number]>, () => void> = {
    addDrawing: () => store().addDrawing(line('new')),
    addDrawings: () => store().addDrawings([line('new'), line('newer')]),
    updateDrawing: () => store().updateDrawing(line('b', 99)),
    toggleDrawingLock: () => store().toggleDrawingLock('b'),
    deleteSelectedDrawing: () => store().deleteSelectedDrawing(),
    clearDrawings: () => store().clearDrawings(),
    removeDrawing: () => store().removeDrawing('a'),
    showDrawings: () => store().showDrawings(false, 'a'),
    lockDrawings: () => store().lockDrawings(true),
    orderDrawing: () => store().orderDrawing('a', 'front'),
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
    expect(actions.sort()).toEqual([...Object.keys(changes), ...NO_STEP].sort());
  });

  const kinds = () => tab().indicators.map((indicator) => indicator.kind);
  const studyId = (kind: string) => tab().indicators.find((indicator) => indicator.kind === kind)!.id;
  const indicatorChanges: Record<string, () => void> = {
    addIndicator: () => store().addIndicator('ATR'),
    addIndicatorCatalog: () => store().addIndicatorCatalog('atr'),
    addCustomFormulaIndicator: () => store().addCustomFormulaIndicator({ name: 'Mine', formula: 'close', placement: 'pane', color: '#ffffff' }),
    updateIndicator: () => store().updateIndicator({ ...tab().indicators[1], visible: false }),
    removeIndicator: () => store().removeIndicator(studyId('RSI')),
    clearIndicators: () => store().clearIndicators(),
    moveIndicatorPane: () => store().moveIndicatorPane(studyId('MACD'), 'up'),
  };

  it.each(Object.entries(indicatorChanges))('%s is one step', (_name, change) => {
    store().addIndicatorCatalog('sma');
    store().addIndicatorCatalog('rsi');
    store().addIndicatorCatalog('macd');
    store().setIndicatorPaneHeight(150, studyId('RSI'));
    const before = tab();
    change();
    const after = tab();
    expect(after.indicators).not.toEqual(before.indicators);
    expect(after.history?.done).toHaveLength(4);
    store().undoChartChange();
    expect(tab().indicators).toEqual(before.indicators);
    expect(tab().indicatorPaneHeights).toEqual(before.indicatorPaneHeights);
    store().redoChartChange();
    expect(tab().indicators).toEqual(after.indicators);
    expect(tab().indicatorPaneHeights).toEqual(after.indicatorPaneHeights);
  });

  it('has a test above for every action of the store that changes indicators', () => {
    // How tall a pane is and whether it is collapsed are views, not steps.
    const views = ['resetIndicatorPaneHeights', 'setIndicatorPaneCollapsed', 'setIndicatorPaneHeight', 'setIndicatorPaneHeights'];
    const actions = Object.entries(store())
      .filter(([name, value]) => typeof value === 'function' && name.includes('Indicator'))
      .map(([name]) => name);
    expect(actions.sort()).toEqual([...Object.keys(indicatorChanges), ...views].sort());
  });

  it('keeps the free heights of a drag on its own chart, without a step, and in the saved workspace', () => {
    store().addIndicatorCatalog('rsi');
    store().addIndicatorCatalog('macd');
    const [chartId, rsi, macd] = [store().activeChartTabId!, studyId('RSI'), studyId('MACD')];
    store().createChartTab();
    store().setIndicatorPaneHeights({ [rsi]: 640, [macd]: 25.78, gone: 300 }, chartId);
    expect(tab().indicatorPaneHeights).toEqual({});
    store().activateChartTab(chartId);
    expect(tab().indicatorPaneHeights).toEqual({ [rsi]: 640, [macd]: 25.78 });
    expect(tab().history?.done).toHaveLength(2);

    const saved = parsePersistedWorkspace(stringifyWorkspaceState(store()));
    expect(saved?.chartTabs.find((item) => item.id === chartId)?.indicatorPaneHeights).toEqual({ [rsi]: 640, [macd]: 25.78 });

    // A double-click on the line resets one pane, the button of the dock resets all.
    store().setIndicatorPaneHeight(tab().indicatorPaneHeight, rsi);
    expect(tab().indicatorPaneHeights).toEqual({ [rsi]: 104, [macd]: 25.78 });
    store().resetIndicatorPaneHeights();
    expect(tab().indicatorPaneHeights).toEqual({ [rsi]: 104, [macd]: 104 });
  });

  it('records a change of a chart that is not the active one on that chart', () => {
    const firstId = store().activeChartTabId;
    store().addIndicatorCatalog('rsi');
    const study = tab().indicators[0];
    store().createChartTab();
    store().updateIndicator({ ...study, visible: false }, firstId);
    expect(undoStepLabel(tab())).toBeNull();
    store().activateChartTab(firstId);
    expect(undoStepLabel(tab())).toMatch(/^hide RSI/);
  });

  it('says which indicators a step changed, so that their settings close, and says nothing of the others', () => {
    const steps: IndicatorsStepped[] = [];
    const stop = onIndicatorsStepped((step) => steps.push(step));
    store().addIndicatorCatalog('rsi');
    store().addIndicatorCatalog('macd');
    store().updateIndicator({ ...tab().indicators[0], visible: false });
    store().moveIndicatorPane(studyId('MACD'), 'up');
    store().addDrawing(line('one'));
    expect(steps).toEqual([]);
    const [rsi, macd, tabId] = [studyId('RSI'), studyId('MACD'), store().activeChartTabId];
    store().undoChartChange();
    store().undoChartChange();
    // A drawing, and only another order: every open window still has the right values.
    expect(steps).toEqual([]);
    store().undoChartChange();
    expect(steps.pop()).toEqual({ tabId, indicatorIds: new Set([rsi]) });
    store().undoChartChange();
    expect(steps.pop()).toEqual({ tabId, indicatorIds: new Set([macd]) });
    store().redoChartChange();
    expect(steps.pop()).toEqual({ tabId, indicatorIds: new Set([macd]) });
    stop();
    const canvas = readFileSync(resolve(process.cwd(), 'src/components/ChartCanvas.tsx'), 'utf8');
    expect(canvas).toContain('current?.tabKey === steppedTabId && indicatorIds.has(current.indicatorId) ? null : current');
  });

  it('a copied tab and a new sheet start without the steps of the indicators', () => {
    store().addIndicatorCatalog('rsi');
    store().duplicateChartTab(store().activeChartTabId);
    expect(kinds()).toEqual(['RSI']);
    store().undoChartChange();
    expect(kinds()).toEqual(['RSI']);
    store().clearIndicators();
    store().saveCurrentAsSheet(store().activeChartTabId, 'Sheet 1');
    expect(undoStepLabel(tab())).toBeNull();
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
    // The copy has the drawing, under an id of its own, but not the steps of the original.
    const copied = ids();
    expect(copied).toHaveLength(1);
    expect(copied).not.toEqual(['first']);
    expect(undoStepLabel(tab())).toBeNull();
    store().undoChartChange();
    expect(ids()).toEqual(copied);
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
    store().addIndicatorCatalog('rsi');
    store().undoChartChange();
    store().undoChartChange();
    expect(tab().history?.undone).toHaveLength(2);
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
