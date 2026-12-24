import type { ChartDrawing, OHLCBar } from '@/engine/types';
import type { ChartTabState } from '@/store/chartStoreTypes';
import { getDrawingScopeKey, setScopedDrawings } from '@/features/charts/drawingScopeService';
import {
  drawingRemapOptionsForExchange,
  remapDrawingsAcrossTimeframe,
} from '@/features/charts/drawingTimeframeAnchorService';
import { getDrawingToolLabel } from '@/features/charts/drawingToolLabels';

/**
 * Undo and redo for the drawings of one chart.
 *
 * The list lives on the tab, in memory only: the workspace file is written from named fields and
 * never holds it. A step stores only the drawings it changed, so taking it back leaves the other
 * drawings alone. It belongs to the symbol it was made on and is skipped while another symbol is
 * on the chart.
 */

export const MAX_CHART_HISTORY_STEPS = 100;

/** Enough of a bar list to tell later whether its bar numbers still hold. */
interface BarsMark {
  count: number;
  first: number;
  middle: number;
  last: number;
}

interface RecordedDrawing {
  drawing: ChartDrawing;
  /** The drawing with a time on every point. The same object, unless it came from an old workspace without times. */
  timed: ChartDrawing;
  bars: BarsMark | null;
}

interface DrawingChange {
  id: string;
  /** The place in the drawing order: the old one of a deleted drawing, the new one of an added drawing. */
  index: number;
  /** Null when the step added the drawing. */
  before: RecordedDrawing | null;
  /** Null when the step deleted the drawing. */
  after: RecordedDrawing | null;
}

export interface ChartHistoryStep {
  /** The symbol the drawings belong to. */
  scope: string;
  /** What the step did, for the buttons: "move Trend Line". */
  label: string;
  /** Updates with the same key become one step: one drag, or one new text. */
  mergeKey?: string;
  changes: readonly DrawingChange[];
}

export interface ChartHistory {
  /** Oldest first. */
  done: readonly ChartHistoryStep[];
  /** The step that was taken back last is at the end. */
  undone: readonly ChartHistoryStep[];
}

export interface DrawingStepOptions {
  mergeKey?: string;
  /** What an update did to the drawing. "edit" when left out. */
  verb?: 'move' | 'edit';
  /** Names the whole step, for a group of drawings. */
  label?: string;
}

const EMPTY_HISTORY: ChartHistory = { done: [], undone: [] };

/** Equal by value. A field that is undefined counts as absent: Drawing Properties writes such fields. */
function sameValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (typeof left !== 'object' || typeof right !== 'object' || left === null || right === null) return false;
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  const a = left as Record<string, unknown>;
  const b = right as Record<string, unknown>;
  return Object.keys(a).every((key) => sameValue(a[key], b[key]))
    && Object.keys(b).every((key) => a[key] !== undefined || b[key] === undefined);
}

function markBars(bars: readonly OHLCBar[]): BarsMark | null {
  const count = bars.length;
  if (count === 0) return null;
  return {
    count,
    first: bars[0].timestamp,
    middle: bars[count >> 1].timestamp,
    last: bars[count - 1].timestamp,
  };
}

/** True when the marked bars are still there under the same numbers. Newer bars may have come after them. */
function barNumbersHold(mark: BarsMark | null, bars: readonly OHLCBar[]): boolean {
  return mark !== null
    && bars.length >= mark.count
    && bars[0].timestamp === mark.first
    && bars[mark.count >> 1].timestamp === mark.middle
    && bars[mark.count - 1].timestamp === mark.last;
}

function hasEveryTime(drawing: ChartDrawing): boolean {
  if ('anchors' in drawing) return drawing.anchors.every((anchor) => anchor.timestamp !== undefined);
  if ('startIndex' in drawing) return drawing.startTimestamp !== undefined && drawing.endTimestamp !== undefined;
  if ('barIndex' in drawing) return drawing.anchorTimestamp !== undefined;
  return true;
}

function placeOnBars(drawing: ChartDrawing, tab: ChartTabState): ChartDrawing {
  return remapDrawingsAcrossTimeframe(
    [drawing],
    tab.displayBars,
    tab.displayBars,
    drawingRemapOptionsForExchange(tab.instrument?.exchange),
  )[0];
}

function recordDrawing(drawing: ChartDrawing, tab: ChartTabState, bars: BarsMark | null): RecordedDrawing {
  return { drawing, timed: hasEveryTime(drawing) ? drawing : placeOnBars(drawing, tab), bars };
}

/** The recorded drawing on the bars shown now. */
function restoreDrawing({ drawing, timed, bars }: RecordedDrawing, tab: ChartTabState): ChartDrawing {
  return barNumbersHold(bars, tab.displayBars) ? drawing : placeOnBars(timed, tab);
}

function listChanges(before: ChartTabState, after: ChartTabState): DrawingChange[] {
  const earlier = new Map(before.drawings.map((drawing) => [drawing.id, drawing]));
  const later = new Set(after.drawings.map((drawing) => drawing.id));
  const bars = markBars(after.displayBars);
  const changes: DrawingChange[] = [];
  before.drawings.forEach((drawing, index) => {
    if (later.has(drawing.id)) return;
    changes.push({ id: drawing.id, index, before: recordDrawing(drawing, before, bars), after: null });
  });
  after.drawings.forEach((drawing, index) => {
    const old = earlier.get(drawing.id);
    if (old && sameValue(old, drawing)) return;
    changes.push({
      id: drawing.id,
      index,
      before: old ? recordDrawing(old, before, bars) : null,
      after: recordDrawing(drawing, after, bars),
    });
  });
  return changes;
}

/** Two changes in a row as one, without the drawings that end up as they began. */
function joinChanges(first: readonly DrawingChange[], second: readonly DrawingChange[]): DrawingChange[] {
  const joined = new Map(first.map((change) => [change.id, change]));
  for (const change of second) {
    const earlier = joined.get(change.id);
    joined.set(change.id, earlier ? { ...earlier, after: change.after } : change);
  }
  return [...joined.values()].filter(({ before, after }) =>
    before && after ? !sameValue(before.drawing, after.drawing) : before !== after);
}

function describeChanges(changes: readonly DrawingChange[], options: DrawingStepOptions): string {
  if (options.label) return options.label;
  if (changes.length > 1) {
    const verb = changes.every((change) => change.after === null) ? 'delete'
      : changes.every((change) => change.before === null) ? 'add' : 'change';
    return `${verb} ${changes.length} drawings`;
  }
  const [{ before, after }] = changes;
  const drawing = (after ?? before)!.drawing;
  const name = getDrawingToolLabel(drawing.kind);
  if (!before) return `add ${name}`;
  if (!after) return `delete ${name}`;
  const wasLocked = before.drawing.locked === true;
  const isLocked = after.drawing.locked === true;
  if (wasLocked !== isLocked && sameValue({ ...before.drawing, locked: isLocked }, { ...after.drawing, locked: isLocked })) {
    return `${isLocked ? 'lock' : 'unlock'} ${name}`;
  }
  return `${options.verb ?? 'edit'} ${name}`;
}

/** Adds what changed between two states of a tab to its list. A change of nothing adds no step. */
export function recordDrawingStep(
  before: ChartTabState,
  after: ChartTabState,
  options: DrawingStepOptions = {},
): ChartTabState {
  if (after.drawings === before.drawings) return after;
  const changes = listChanges(before, after);
  if (changes.length === 0) return after;

  const history = before.history ?? EMPTY_HISTORY;
  const scope = getDrawingScopeKey(after.instrument) ?? '';
  const last = history.done[history.done.length - 1];
  const joins = options.mergeKey !== undefined && last?.mergeKey === options.mergeKey && last.scope === scope;
  const kept = joins ? joinChanges(last.changes, changes) : changes;
  const earlier = joins ? history.done.slice(0, -1) : history.done;
  const done = kept.length === 0 ? earlier : [
    ...earlier,
    {
      scope,
      label: describeChanges(kept, options),
      ...(options.mergeKey !== undefined ? { mergeKey: options.mergeKey } : {}),
      changes: kept,
    },
  ].slice(-MAX_CHART_HISTORY_STEPS);
  return {
    ...after,
    history: { done, undone: history.undone.filter((step) => step.scope !== scope) },
  };
}

/** The newest step of the symbol on the chart, or -1. Nothing can be stepped while the chart has no bars. */
function findStep(tab: ChartTabState, list: 'done' | 'undone'): number {
  const steps = tab.history?.[list] ?? [];
  if (steps.length === 0 || tab.displayBars.length === 0) return -1;
  const scope = getDrawingScopeKey(tab.instrument) ?? '';
  for (let index = steps.length - 1; index >= 0; index -= 1) {
    if (steps[index].scope === scope) return index;
  }
  return -1;
}

function applyStep(tab: ChartTabState, step: ChartHistoryStep, side: 'before' | 'after'): ChartTabState {
  const targets = new Map(step.changes.map((change) => {
    const target = change[side];
    return [change.id, target ? restoreDrawing(target, tab) : null] as const;
  }));
  const present = new Set(tab.drawings.map((drawing) => drawing.id));
  const drawings = tab.drawings.flatMap((drawing) => {
    const target = targets.get(drawing.id);
    if (target === undefined) return [drawing];
    return target ? [target] : [];
  });
  step.changes
    .filter((change) => !present.has(change.id) && targets.get(change.id))
    .sort((left, right) => left.index - right.index)
    .forEach((change) => drawings.splice(Math.min(change.index, drawings.length), 0, targets.get(change.id)!));

  // One drawing that comes back or changes is selected. A group is not, so that Delete cannot hit one of it.
  const only = step.changes.length === 1 ? step.changes[0] : null;
  return {
    ...tab,
    drawings,
    drawingScopes: setScopedDrawings(tab.drawingScopes, tab.instrument, drawings),
    selectedDrawingId: only?.[side] ? only.id : null,
  };
}

function moveStep(tab: ChartTabState, from: 'done' | 'undone'): ChartTabState {
  const index = findStep(tab, from);
  if (index < 0) return tab;
  const { done, undone } = tab.history!;
  const steps = from === 'done' ? done : undone;
  const step = steps[index];
  const rest = steps.filter((_, at) => at !== index);
  return {
    ...applyStep(tab, step, from === 'done' ? 'before' : 'after'),
    history: from === 'done'
      ? { done: rest, undone: [...undone, step] }
      : { done: [...done, step], undone: rest },
  };
}

/** Takes back the newest step of the symbol on the chart. The same tab when there is none. */
export function undoChartStep(tab: ChartTabState): ChartTabState {
  return moveStep(tab, 'done');
}

/** Brings back the step that was taken back last. The same tab when there is none. */
export function redoChartStep(tab: ChartTabState): ChartTabState {
  return moveStep(tab, 'undone');
}

/** What Undo would take back now, or null. */
export function undoStepLabel(tab: ChartTabState | null | undefined): string | null {
  if (!tab) return null;
  return tab.history?.done[findStep(tab, 'done')]?.label ?? null;
}

/** What Redo would bring back now, or null. */
export function redoStepLabel(tab: ChartTabState | null | undefined): string | null {
  if (!tab) return null;
  return tab.history?.undone[findStep(tab, 'undone')]?.label ?? null;
}
