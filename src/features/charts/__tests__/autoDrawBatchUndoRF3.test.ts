import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ChartDrawing } from '@/engine/types';
import type { ChartTabState } from '@/store/chartStoreTypes';
import { addTabDrawing, removeLastTabDrawing } from '@/features/charts/chartTabStateMutationService';
import {
  AUTO_DRAW_PREVIEW_ID_PREFIX,
  analyzeAutoDraw,
  autoDrawBatchKey,
  buildAutoDrawItems,
  type AutoDrawBar,
} from '@/features/autoDraw';
import tcsDaily from '@/features/autoDraw/fixtures/tcsDailyAD1.v1.json';

// RF3 (17 December 2026 review, smaller issue): after "Apply all", Undo removed the Auto Draw
// drawings one at a time. One Undo now removes everything applied from one preview.

const tcs = tcsDaily as AutoDrawBar[];

function manual(id: string, locked = false): ChartDrawing {
  return { id, kind: 'hline', price: 100, color: '#3b82f6', locked };
}

function tab(drawings: ChartDrawing[] = []): ChartTabState {
  return { drawings, selectedDrawingId: null, drawingScopes: {}, instrument: null } as unknown as ChartTabState;
}

function autoDrawBatch(idSeed: string): ChartDrawing[] {
  const outcome = analyzeAutoDraw(tcs, { startIndex: 0, endIndex: tcs.length - 1 });
  if (!outcome.ok) throw new Error('analysis failed');
  return buildAutoDrawItems(outcome.analysis, tcs, { idSeed }).map((item) => item.drawing);
}

/** What "Apply" does: one addDrawing per item. */
function apply(state: ChartTabState, drawings: readonly ChartDrawing[]): ChartTabState {
  return drawings.reduce((current, drawing) => addTabDrawing(current, drawing), state);
}

const ids = (state: ChartTabState) => state.drawings.map((drawing) => drawing.id);

describe('RF3: one Undo removes one Auto Draw "Apply"', () => {
  it('reads the batch from an applied Auto Draw drawing id only', () => {
    expect(autoDrawBatchKey('autodraw:run1:trend:support')).toBe('autodraw:run1:');
    expect(autoDrawBatchKey('autodraw:run1:fib')).toBe('autodraw:run1:');
    expect(autoDrawBatchKey(`${AUTO_DRAW_PREVIEW_ID_PREFIX}autodraw:run1:fib`)).toBeNull();
    expect(autoDrawBatchKey('autodraw::fib')).toBeNull();
    expect(autoDrawBatchKey('autodraw:run1')).toBeNull();
    expect(autoDrawBatchKey('drawing-17')).toBeNull();
    expect(autoDrawBatchKey(null)).toBeNull();
    expect(autoDrawBatchKey(undefined)).toBeNull();
  });

  it('gives every drawing of one run the same batch and another run a different one', () => {
    const first = autoDrawBatch('run1');
    const second = autoDrawBatch('run2');
    expect(first.length).toBeGreaterThan(3);
    expect(new Set(first.map((drawing) => autoDrawBatchKey(drawing.id)))).toEqual(new Set(['autodraw:run1:']));
    expect(new Set(second.map((drawing) => autoDrawBatchKey(drawing.id)))).toEqual(new Set(['autodraw:run2:']));
  });

  it('removes all applied drawings with one Undo and leaves earlier drawings alone', () => {
    const batch = autoDrawBatch('run1');
    const applied = apply(tab([manual('mine')]), batch);
    expect(applied.drawings).toHaveLength(batch.length + 1);
    const undone = removeLastTabDrawing(applied);
    expect(ids(undone)).toEqual(['mine']);
    expect(undone.selectedDrawingId).toBe('mine');
    // The next Undo is an ordinary one.
    expect(ids(removeLastTabDrawing(undone))).toEqual([]);
  });

  it('undoes a drawing made after the Apply first, then the whole Apply', () => {
    const batch = autoDrawBatch('run1');
    const state = addTabDrawing(apply(tab([manual('before')]), batch), manual('after'));
    const once = removeLastTabDrawing(state);
    expect(ids(once)).toEqual(['before', ...batch.map((drawing) => drawing.id)]);
    expect(ids(removeLastTabDrawing(once))).toEqual(['before']);
  });

  it('removes only the later of two Applies', () => {
    const first = autoDrawBatch('run1');
    const second = autoDrawBatch('run2');
    const undone = removeLastTabDrawing(apply(apply(tab(), first), second));
    expect(ids(undone)).toEqual(first.map((drawing) => drawing.id));
  });

  it('keeps a drawing of the batch that the user locked', () => {
    const batch = autoDrawBatch('run1');
    const lockedId = batch[1]!.id;
    const applied = apply(tab(), batch);
    const withLock = { ...applied, drawings: applied.drawings.map((drawing) => (drawing.id === lockedId ? { ...drawing, locked: true } : drawing)) };
    expect(ids(removeLastTabDrawing(withLock))).toEqual([lockedId]);
  });

  it('still removes ordinary drawings one at a time', () => {
    const undone = removeLastTabDrawing(tab([manual('a'), manual('b'), manual('c')]));
    expect(ids(undone)).toEqual(['a', 'b']);
  });

  it('tells the user after Apply that one Undo removes the drawings', () => {
    const chart = readFileSync(resolve(process.cwd(), 'src/components/ChartCanvas.tsx'), 'utf8');
    expect(chart).toContain('Auto Draw drawings added. One Undo removes them all.');
    expect(chart).not.toContain('Undo removes them one at a time');
  });
});
