import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ChartDrawing } from '@/engine/types';
import type { ChartTabState } from '@/store/chartStoreTypes';
import { recordDrawingStep, undoChartStep } from '@/features/charts/chartHistoryService';
import { addTabDrawing, toggleTabDrawingLock } from '@/features/charts/chartTabStateMutationService';
import {
  analyzeAutoDraw,
  buildAutoDrawItems,
  type AutoDrawBar,
} from '@/features/autoDraw';
import tcsDaily from '@/features/autoDraw/fixtures/tcsDailyAD1.v1.json';

// RF3 (17 December 2026 review, smaller issue): after "Apply all", Undo removed the Auto Draw
// drawings one at a time. One Undo removes everything applied from one preview. Since the undo and
// redo of 24 December 2026, an Apply is one step of the chart's list.

const tcs = tcsDaily as AutoDrawBar[];

function manual(id: string, locked = false): ChartDrawing {
  return { id, kind: 'hline', price: 100, color: '#3b82f6', locked };
}

function tab(drawings: ChartDrawing[] = []): ChartTabState {
  return { drawings, selectedDrawingId: null, drawingScopes: {}, instrument: null, displayBars: tcs } as unknown as ChartTabState;
}

function autoDrawBatch(idSeed: string): ChartDrawing[] {
  const outcome = analyzeAutoDraw(tcs, { startIndex: 0, endIndex: tcs.length - 1 });
  if (!outcome.ok) throw new Error('analysis failed');
  return buildAutoDrawItems(outcome.analysis, tcs, { idSeed }).map((item) => item.drawing);
}

/** What "Apply" does: one step for all items. */
function apply(state: ChartTabState, drawings: readonly ChartDrawing[]): ChartTabState {
  return recordDrawingStep(state, drawings.reduce(addTabDrawing, state), { label: 'Auto Draw' });
}

const draw = (state: ChartTabState, drawing: ChartDrawing) => recordDrawingStep(state, addTabDrawing(state, drawing));

const ids = (state: ChartTabState) => state.drawings.map((drawing) => drawing.id);

describe('RF3: one Undo removes one Auto Draw "Apply"', () => {
  it('removes all applied drawings with one Undo and leaves earlier drawings alone', () => {
    const batch = autoDrawBatch('run1');
    expect(batch.length).toBeGreaterThan(3);
    const applied = apply(draw(tab(), manual('mine')), batch);
    expect(applied.drawings).toHaveLength(batch.length + 1);
    const undone = undoChartStep(applied);
    expect(ids(undone)).toEqual(['mine']);
    // The next Undo is an ordinary one.
    expect(ids(undoChartStep(undone))).toEqual([]);
  });

  it('undoes a drawing made after the Apply first, then the whole Apply', () => {
    const batch = autoDrawBatch('run1');
    const state = draw(apply(tab([manual('before')]), batch), manual('after'));
    const once = undoChartStep(state);
    expect(ids(once)).toEqual(['before', ...batch.map((drawing) => drawing.id)]);
    expect(ids(undoChartStep(once))).toEqual(['before']);
  });

  it('removes only the later of two Applies', () => {
    const first = autoDrawBatch('run1');
    const second = autoDrawBatch('run2');
    const undone = undoChartStep(apply(apply(tab(), first), second));
    expect(ids(undone)).toEqual(first.map((drawing) => drawing.id));
  });

  it('takes back a lock on one of them first', () => {
    const batch = autoDrawBatch('run1');
    const applied = apply(tab(), batch);
    const locked = recordDrawingStep(applied, toggleTabDrawingLock(applied, batch[1]!.id));
    const once = undoChartStep(locked);
    expect(once.drawings).toEqual(applied.drawings);
    expect(ids(undoChartStep(once))).toEqual([]);
  });

  it('tells the user after Apply that one Undo removes the drawings', () => {
    const chart = readFileSync(resolve(process.cwd(), 'src/components/ChartCanvas.tsx'), 'utf8');
    expect(chart).toContain('Auto Draw drawings added. One Undo removes them all.');
    expect(chart).toContain("addDrawings(items.map((item) => item.drawing), tabId ?? undefined, { label: 'Auto Draw' })");
  });
});
