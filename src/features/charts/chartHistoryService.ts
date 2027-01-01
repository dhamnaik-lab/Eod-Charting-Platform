import type {
  ChartDrawing,
  CollapsedIndicatorPanes,
  IndicatorPaneHeights,
  OHLCBar,
  OverlayIndicator,
  PaneScaleOverrides,
} from '@/engine/types';
import type { ChartTabState } from '@/store/chartStoreTypes';
import {
  ensureIndicatorPaneHeights,
  getPaneIndicatorIds,
  pruneCollapsedIndicatorPanes,
  prunePaneScaleOverrides,
} from '@/features/charts/chartIndicatorPaneService';
import { withDrawingsOnPrices } from '@/features/charts/chartDrawingPrices';
import { getDrawingScopeKey, setScopedDrawings } from '@/features/charts/drawingScopeService';
import {
  drawingRemapOptionsForExchange,
  remapDrawingsAcrossTimeframe,
} from '@/features/charts/drawingTimeframeAnchorService';
import { getDrawingToolLabel } from '@/features/charts/drawingToolLabels';
import { getCompactIndicatorDisplayLabel } from '@/indicators/catalog';

/**
 * Undo and redo for the drawings and the indicators of one chart, in one list.
 *
 * The list lives on the tab, in memory only: the workspace file is written from named fields and
 * never holds it.
 *
 * - A drawing step stores only the drawings it changed, so taking it back leaves the other
 *   drawings alone. It belongs to the symbol it was made on and is skipped while another symbol
 *   is on the chart.
 * - An indicator step belongs to the chart, whatever symbol it shows. It stores the whole list
 *   before and after, because the order of the indicators counts too. That is safe as long as
 *   every change of the list is recorded.
 */

export const MAX_CHART_HISTORY_STEPS = 100;

/** Marks the steps of indicators. A symbol key always has a colon, so it is never the same. */
const INDICATORS_SCOPE = 'indicators';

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

interface DrawingsStep {
  /** The symbol the drawings belong to. */
  scope: string;
  /** What the step did, for the buttons: "move Trend Line". */
  label: string;
  /** Updates with the same key become one step: one drag, or one new text. */
  mergeKey?: string;
  changes: readonly DrawingChange[];
  /** The ids of the drawings from back to front, when the step changed which one lies in front. */
  order?: { before: readonly string[]; after: readonly string[] };
}

/** What the user set on indicator panes. It is not part of the indicator, and goes when the pane goes. */
interface PaneSettings {
  heights: IndicatorPaneHeights;
  collapsed: CollapsedIndicatorPanes;
  scales: PaneScaleOverrides;
}

interface IndicatorsStep {
  scope: typeof INDICATORS_SCOPE;
  label: string;
  mergeKey?: undefined;
  before: OverlayIndicator[];
  after: OverlayIndicator[];
  /** The settings of the panes that are not on the chart now and come back with this step. */
  panes: PaneSettings;
}

export type ChartHistoryStep = DrawingsStep | IndicatorsStep;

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
    drawingRemapOptionsForExchange(tab.instrument?.exchange, tab.timeframe),
  )[0];
}

function recordDrawing(drawing: ChartDrawing, tab: ChartTabState, bars: BarsMark | null): RecordedDrawing {
  return { drawing, timed: hasEveryTime(drawing) ? drawing : placeOnBars(drawing, tab), bars };
}

/** True when a point has a time after the bars that were there: the bars that came since can have other times than expected. */
function liesAhead(drawing: ChartDrawing, { last }: BarsMark): boolean {
  const isLater = (time: number | undefined) => time !== undefined && time > last;
  if ('anchors' in drawing) return drawing.anchors.some((anchor) => isLater(anchor.timestamp));
  if ('startIndex' in drawing) return isLater(drawing.startTimestamp) || isLater(drawing.endTimestamp);
  return 'barIndex' in drawing && isLater(drawing.anchorTimestamp);
}

/** The recorded drawing on the bars shown now. */
function restoreDrawing({ drawing, timed, bars }: RecordedDrawing, tab: ChartTabState): ChartDrawing {
  const isSame = bars !== null && barNumbersHold(bars, tab.displayBars)
    && (tab.displayBars.length === bars.count || !liesAhead(drawing, bars));
  return isSame ? drawing : placeOnBars(timed, tab);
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
  const isShown = after.drawing.visibility?.visible !== false;
  const switchedAs = ({ drawing }: { drawing: ChartDrawing }) => ({ ...drawing, visibility: { ...drawing.visibility, visible: isShown } });
  if ((before.drawing.visibility?.visible !== false) !== isShown && sameValue(switchedAs(before), switchedAs(after))) {
    return `${isShown ? 'show' : 'hide'} ${name}`;
  }
  return `${options.verb ?? 'edit'} ${name}`;
}

/** The order of the drawings before and after, when those that stay lie in another order now. */
function changedOrder(before: ChartTabState, after: ChartTabState): DrawingsStep['order'] {
  const later = new Set(after.drawings.map((drawing) => drawing.id));
  const earlier = new Set(before.drawings.map((drawing) => drawing.id));
  const old = before.drawings.map((drawing) => drawing.id).filter((id) => later.has(id));
  const now = after.drawings.map((drawing) => drawing.id).filter((id) => earlier.has(id));
  return old.some((id, index) => id !== now[index]) ? { before: old, after: now } : undefined;
}

/** The drawings in that order. One that is not in it keeps its place in the list. */
function inOrder(drawings: ChartDrawing[], ids: readonly string[]): ChartDrawing[] {
  const place = new Map(ids.map((id, index) => [id, index]));
  const ordered = drawings
    .filter((drawing) => place.has(drawing.id))
    .sort((left, right) => place.get(left.id)! - place.get(right.id)!);
  let next = 0;
  return drawings.map((drawing) => (place.has(drawing.id) ? ordered[next++] : drawing));
}

const symbolScope = (tab: ChartTabState) => getDrawingScopeKey(tab.instrument) ?? '';

/** Indicator steps are always at hand, drawing steps only while their symbol is on the chart. */
function isAtHand(step: ChartHistoryStep, tab: ChartTabState): boolean {
  return step.scope === INDICATORS_SCOPE || step.scope === symbolScope(tab);
}

/** The tab with its new list. A new change clears Redo, except for the drawings of other symbols. */
function withDone(tab: ChartTabState, done: readonly ChartHistoryStep[], history: ChartHistory): ChartTabState {
  return {
    ...tab,
    history: {
      done: done.slice(-MAX_CHART_HISTORY_STEPS),
      undone: history.undone.filter((step) => !isAtHand(step, tab)),
    },
  };
}

/** Adds the drawings that changed between two states of a tab to its list. A change of nothing adds no step. */
export function recordDrawingStep(
  before: ChartTabState,
  after: ChartTabState,
  options: DrawingStepOptions = {},
): ChartTabState {
  if (after.drawings === before.drawings) return after;
  const changes = listChanges(before, after);
  const order = changedOrder(before, after);
  if (changes.length === 0 && !order) return after;

  const history = before.history ?? EMPTY_HISTORY;
  const scope = symbolScope(after);
  const last = history.done[history.done.length - 1];
  const joined = options.mergeKey !== undefined && last && 'changes' in last
    && last.mergeKey === options.mergeKey && last.scope === scope ? last : null;
  const kept = joined ? joinChanges(joined.changes, changes) : changes;
  const earlier = joined ? history.done.slice(0, -1) : history.done;
  return withDone(after, kept.length === 0 && !order ? earlier : [
    ...earlier,
    {
      scope,
      label: options.label ?? (kept.length === 0 ? 'change the order of drawings' : describeChanges(kept, options)),
      ...(options.mergeKey !== undefined ? { mergeKey: options.mergeKey } : {}),
      changes: kept,
      ...(order ? { order } : {}),
    },
  ], history);
}

/** The settings of the panes that go when the list of indicators changes from one to the other. */
function settingsOfLostPanes(tab: ChartTabState, next: OverlayIndicator[]): PaneSettings {
  const staying = new Set(getPaneIndicatorIds(next));
  const lost = new Set(getPaneIndicatorIds(tab.indicators).filter((id) => !staying.has(id)));
  const pick = <T extends object>(settings: T): T =>
    Object.fromEntries(Object.entries(settings).filter(([id]) => lost.has(id))) as T;
  return {
    heights: pick(tab.indicatorPaneHeights),
    collapsed: pick(tab.collapsedIndicatorPanes),
    scales: pick(tab.paneScaleOverrides),
  };
}

function describeIndicators(before: OverlayIndicator[], after: OverlayIndicator[], movedId?: string): string {
  const earlier = new Map(before.map((indicator) => [indicator.id, indicator]));
  const later = new Set(after.map((indicator) => indicator.id));
  const removed = before.filter((indicator) => !later.has(indicator.id));
  if (removed.length > 1) return `remove ${removed.length} indicators`;
  if (removed.length === 1) return `remove ${getCompactIndicatorDisplayLabel(removed[0])}`;
  const added = after.find((indicator) => !earlier.has(indicator.id));
  if (added) return `add ${getCompactIndicatorDisplayLabel(added)}`;
  const edited = after.find((indicator) => !sameValue(earlier.get(indicator.id), indicator));
  if (!edited) {
    const moved = after.find((indicator) => indicator.id === movedId);
    return moved ? `move ${getCompactIndicatorDisplayLabel(moved)}` : 'move an indicator';
  }
  const isShown = edited.visible !== false;
  const onlyVisible = sameValue({ ...earlier.get(edited.id), visible: isShown }, { ...edited, visible: isShown });
  return `${onlyVisible ? (isShown ? 'show' : 'hide') : 'edit'} ${getCompactIndicatorDisplayLabel(edited)}`;
}

/** Adds a change of the indicators to the list of the tab. A change of nothing adds no step. */
export function recordIndicatorStep(before: ChartTabState, after: ChartTabState, movedId?: string): ChartTabState {
  if (sameValue(before.indicators, after.indicators)) return after;
  const history = before.history ?? EMPTY_HISTORY;
  return withDone(after, [
    ...history.done,
    {
      scope: INDICATORS_SCOPE,
      label: describeIndicators(before.indicators, after.indicators, movedId),
      before: before.indicators,
      after: after.indicators,
      panes: settingsOfLostPanes(before, after.indicators),
    },
  ], history);
}

/** The newest step at hand, or -1. A drawing cannot be stepped while the chart has no bars to put it on. */
function findStep(tab: ChartTabState, list: 'done' | 'undone'): number {
  const steps = tab.history?.[list] ?? [];
  for (let index = steps.length - 1; index >= 0; index -= 1) {
    if (isAtHand(steps[index], tab)) {
      return 'changes' in steps[index] && tab.displayBars.length === 0 ? -1 : index;
    }
  }
  return -1;
}

/** The tab with the other list of indicators. Panes that stay keep the settings they have now. */
function applyIndicators(tab: ChartTabState, indicators: OverlayIndicator[], panes: PaneSettings): ChartTabState {
  return {
    ...tab,
    indicators,
    indicatorPaneHeights: ensureIndicatorPaneHeights(
      indicators,
      { ...tab.indicatorPaneHeights, ...panes.heights },
      tab.indicatorPaneHeight,
    ),
    collapsedIndicatorPanes: pruneCollapsedIndicatorPanes(
      indicators,
      { ...tab.collapsedIndicatorPanes, ...panes.collapsed },
    ),
    paneScaleOverrides: prunePaneScaleOverrides(indicators, { ...tab.paneScaleOverrides, ...panes.scales }),
  };
}

function applyDrawings(tab: ChartTabState, step: DrawingsStep, side: 'before' | 'after'): ChartTabState {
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
  const placed = step.order ? inOrder(drawings, step.order[side]) : drawings;

  // One drawing that comes back or changes is selected. A group is not, so that Delete cannot hit one of it.
  const only = step.changes.length === 1 ? step.changes[0] : null;
  return {
    ...tab,
    drawings: placed,
    drawingScopes: setScopedDrawings(tab.drawingScopes, tab.instrument, placed),
    selectedDrawingId: step.order && step.changes.length === 0
      ? tab.selectedDrawingId
      : only?.[side] && only[side].drawing.visibility?.visible !== false ? only.id : null,
  };
}

function moveStep(tab: ChartTabState, from: 'done' | 'undone'): ChartTabState {
  const index = findStep(tab, from);
  if (index < 0) return tab;
  const { done, undone } = tab.history!;
  const steps = from === 'done' ? done : undone;
  const side = from === 'done' ? 'before' : 'after';
  let step = steps[index];
  let next: ChartTabState;
  if ('changes' in step) {
    // The prices of the chart can be others than when the step was made.
    next = withDrawingsOnPrices(applyDrawings(tab, step, side));
  } else {
    next = applyIndicators(tab, step[side], step.panes);
    // The way back needs the settings of the panes that go now.
    step = { ...step, panes: settingsOfLostPanes(tab, step[side]) };
  }
  const rest = steps.filter((_, at) => at !== index);
  return {
    ...next,
    history: from === 'done'
      ? { done: rest, undone: [...undone, step] }
      : { done: [...done, step], undone: rest },
  };
}

/** Takes back the newest step at hand. The same tab when there is none. */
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
