import { describe, expect, it } from 'vitest';
import { DRAWING_TOOL_META_BY_ID } from '@/components/ChartToolDock';
import { drawingOf, flatBars } from '@/engine/__tests__/engineHarness';
import type { ChartDrawing } from '@/engine/types';
import { recordDrawingStep, redoChartStep, undoChartStep, undoStepLabel } from '@/features/charts/chartHistoryService';
import { createBlankChartTab } from '@/features/charts/chartTabWorkspaceService';
import { deleteTabDrawing, orderTabDrawing, setTabDrawingsLocked, setTabDrawingsVisible } from '@/features/charts/chartTabStateMutationService';
import type { ChartTabState } from '@/store/chartStoreTypes';
import { getDrawingToolLabel } from '@/features/charts/drawingToolLabels';
import { barsOfDrawing, buildDrawingRows } from '@/features/drawings/drawingList';

const line = (id: string, extra: Partial<ChartDrawing> = {}) => ({ ...drawingOf('hline'), id, ...extra }) as ChartDrawing;
const bars = flatBars(120);
const instrument = { exchange: 'NSE', symbol: 'AAA' };
const tabWith = (drawings: ChartDrawing[], selectedDrawingId: string | null = null): ChartTabState => ({
  ...createBlankChartTab(1), instrument, requestedInstrument: instrument, rawBars: bars, displayBars: bars, drawings, selectedDrawingId,
});
const ids = (tab: { drawings: ChartDrawing[] }) => tab.drawings.map((drawing) => drawing.id).join('');

describe('the list of drawings', () => {
  it('has the one in front first, and says why one is not on the chart', () => {
    const rows = buildDrawingRows([
      line('a'),
      line('b', { visibility: { visible: false }, locked: true }),
      line('c', { visibility: { timeframes: { D: false } } }),
      { ...drawingOf('trendline'), id: 'd', offLoadedBars: true } as ChartDrawing,
      { ...drawingOf('text'), id: 'e', text: 'my\n  words ' } as ChartDrawing,
    ], 'D', 'NSE');
    expect(rows.map((row) => row.id).join('')).toBe('edcba');
    expect(rows.map((row) => row.absence)).toEqual([
      '', 'Its place is outside the bars that are loaded', 'Not chosen for this time frame', '', '',
    ]);
    expect(rows.map((row) => row.isShown)).toEqual([true, true, true, false, true]);
    expect(rows.map((row) => row.isLocked)).toEqual([false, false, false, true, false]);
    expect(rows[0]).toMatchObject({ name: 'Text', detail: 'my words' });
    expect(rows[4]).toMatchObject({ name: 'Horizontal Line', detail: '90.00' });
    expect(buildDrawingRows([line('a')], 'D', 'CDS')[0].detail).toBe('90.0000');
    // Two vertical lines differ only in their date.
    expect(buildDrawingRows([drawingOf('vline')], 'D', 'NSE', bars)[0].detail).toMatch(/^\d\d \w{3} 2025$/);
    expect(buildDrawingRows([drawingOf('dateRange')], 'D', 'NSE', bars)[0].detail).toMatch(/ to /);
  });

  it('names and describes every kind', () => {
    for (const [kind, { title }] of DRAWING_TOOL_META_BY_ID) {
      if (kind === 'cursor' || kind === 'crosshair') continue;
      expect(getDrawingToolLabel(kind), kind).toBe(title);
      const drawing = drawingOf(kind);
      const [row] = buildDrawingRows([drawing], 'D');
      expect(row.name, kind).toBe(title);
      expect(row.detail, kind).not.toContain('NaN');
      const place = barsOfDrawing(drawing);
      if (kind === 'hline') expect(place).toBeNull();
      else expect(place!.first <= place!.last, kind).toBe(true);
    }
    // One of a newer version of the app.
    expect(getDrawingToolLabel('somethingNew' as never)).toBe('Drawing');
  });
});

describe('the drawings of a tab', () => {
  it('come to the front and go to the back', () => {
    const tab = tabWith([line('a'), line('b'), line('c')], 'a');
    expect(ids(orderTabDrawing(tab, 'a', 'front'))).toBe('bca');
    expect(ids(orderTabDrawing(tab, 'c', 'back'))).toBe('cab');
    expect(orderTabDrawing(tab, 'a', 'front').selectedDrawingId).toBe('a');
    expect(orderTabDrawing(tab, 'c', 'front')).toBe(tab);
    expect(orderTabDrawing(tab, 'nobody', 'front')).toBe(tab);
  });

  it('are hidden and shown, one or all, and a hidden one is not selected', () => {
    const tab = tabWith([line('a', { visibility: { timeframes: { W: false } } }), line('b')], 'a');
    const one = setTabDrawingsVisible(tab, false, 'a');
    expect(one.drawings.map((drawing) => drawing.visibility?.visible)).toEqual([false, undefined]);
    // The choice of time frames stays.
    expect(one.drawings[0].visibility?.timeframes).toEqual({ W: false });
    expect(one.selectedDrawingId).toBeNull();
    expect(setTabDrawingsVisible(tab, true)).toBe(tab);
    expect(setTabDrawingsVisible(one, true).drawings.every((drawing) => drawing.visibility?.visible !== false)).toBe(true);
    expect(setTabDrawingsVisible(tab, false).drawings.every((drawing) => drawing.visibility?.visible === false)).toBe(true);
  });

  it('are locked all at once, and a locked one is not deleted', () => {
    const tab = tabWith([line('a'), line('b', { locked: true })]);
    const locked = setTabDrawingsLocked(tab, true);
    expect(locked.drawings.every((drawing) => drawing.locked)).toBe(true);
    expect(setTabDrawingsLocked(locked, true)).toBe(locked);
    expect(deleteTabDrawing(locked, 'a')).toBe(locked);
    expect(ids(deleteTabDrawing(tab, 'a'))).toBe('b');
    expect(deleteTabDrawing(tab, 'b')).toBe(tab);
  });
});

describe('Undo of an order', () => {
  const step = (before: ChartTabState, after: ChartTabState, label?: string) =>
    recordDrawingStep(before, after, label ? { label } : undefined);

  it('puts the drawings in the order they had, and keeps the selection', () => {
    const before = tabWith([line('a'), line('b'), line('c')], 'a');
    const moved = step(before, orderTabDrawing(before, 'a', 'front'), 'bring Horizontal Line to the front');
    expect(undoStepLabel(moved)).toBe('bring Horizontal Line to the front');
    const undone = undoChartStep(moved);
    expect(ids(undone)).toBe('abc');
    expect(undone.selectedDrawingId).toBe('a');
    expect(ids(redoChartStep(undone))).toBe('bca');
  });

  it('leaves a drawing alone that came in later', () => {
    const before = tabWith([line('a'), line('b')]);
    const moved = step(before, orderTabDrawing(before, 'a', 'front'));
    // From another chart of the same symbol, without a step here.
    const more = { ...moved, drawings: [...moved.drawings, line('x')] };
    expect(ids(undoChartStep(more))).toBe('abx');
  });

  it('is no step when nothing changes', () => {
    const before = tabWith([line('a'), line('b')]);
    expect(step(before, { ...before, drawings: [...before.drawings] })).toMatchObject({ drawings: before.drawings });
    expect(undoStepLabel(step(before, { ...before, drawings: [...before.drawings] }))).toBeNull();
  });

  it('names hiding and showing', () => {
    const before = tabWith([line('a')]);
    const hidden = step(before, setTabDrawingsVisible(before, false, 'a'));
    expect(undoStepLabel(hidden)).toBe('hide Horizontal Line');
    expect(undoStepLabel(step(hidden, setTabDrawingsVisible(hidden, true, 'a')))).toBe('show Horizontal Line');
    expect(undoChartStep(hidden).drawings[0].visibility?.visible).not.toBe(false);
  });
});
