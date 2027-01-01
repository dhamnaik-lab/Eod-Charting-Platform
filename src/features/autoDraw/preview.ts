import type { ChartDrawing } from '@/engine/types';
import { analyzeAutoDraw, type AutoDrawBar, type AutoDrawRange } from './engine';
import { AUTO_DRAW_GROUPS, buildAutoDrawItems, describeAutoDraw, type AutoDrawGroup, type AutoDrawItem } from './toDrawings';

/**
 * AD2: the Auto Draw preview shown on one chart tab before anything is saved. Preview
 * drawings are view-only copies (id prefix, locked, dashed); applying adds the original
 * items as normal drawings.
 */
export const AUTO_DRAW_PREVIEW_ID_PREFIX = 'autodraw-preview:';

/**
 * AD3: groups left unticked when a preview opens. The Fibonacci tool fills the chart with
 * coloured bands that hide the other lines; it stays one click away, and Apply all includes it.
 */
export const AUTO_DRAW_GROUPS_OFF_BY_DEFAULT: readonly AutoDrawGroup[] = ['fib'];

export interface AutoDrawPreviewState {
  id: string;
  tabId: string;
  instrumentKey: string;
  /** The exact bar array the analysis ran on; a different array (new data, timeframe, basis) closes the preview. */
  bars: readonly AutoDrawBar[];
  items: AutoDrawItem[];
  summary: string;
  /** Groups currently ticked in the panel, in display order. */
  groups: AutoDrawGroup[];
}

export function isAutoDrawPreviewDrawingId(drawingId: string | null | undefined): boolean {
  return Boolean(drawingId?.startsWith(AUTO_DRAW_PREVIEW_ID_PREFIX));
}

export function autoDrawItemsForGroups(items: readonly AutoDrawItem[], groups: readonly AutoDrawGroup[]): AutoDrawItem[] {
  return items.filter((item) => groups.includes(item.group));
}

/** Groups that have at least one item, in display order, with their counts. */
export function autoDrawGroupCounts(items: readonly AutoDrawItem[]): Array<{ group: AutoDrawGroup; count: number }> {
  return AUTO_DRAW_GROUPS.map((group) => ({ group, count: items.filter((item) => item.group === group).length }))
    .filter((entry) => entry.count > 0);
}

/** View-only preview copies of the ticked groups' drawings. */
export function buildAutoDrawPreviewDrawings(items: readonly AutoDrawItem[], groups: readonly AutoDrawGroup[]): ChartDrawing[] {
  return autoDrawItemsForGroups(items, groups).map((item): ChartDrawing => ({
    ...item.drawing,
    id: `${AUTO_DRAW_PREVIEW_ID_PREFIX}${item.drawing.id}`,
    locked: true,
    lineStyle: 'dashed',
  }));
}

export type AutoDrawPreviewOutcome =
  | { ok: true; preview: AutoDrawPreviewState }
  | { ok: false; message: string };

/** Runs the AD1 engine on the visible bars of one tab and packages the result as a preview. */
export function createAutoDrawPreview(input: {
  tabId: string;
  instrumentKey: string;
  bars: readonly AutoDrawBar[];
  viewport: AutoDrawRange;
  logScale?: boolean;
  idSeed: string;
  formatPrice?: (price: number) => string;
}): AutoDrawPreviewOutcome {
  const outcome = analyzeAutoDraw(input.bars, input.viewport, input.logScale);
  if (!outcome.ok) {
    return {
      ok: false,
      message: outcome.reason === 'too-few-bars' ? 'Auto Draw needs at least 30 bars.' : 'Auto Draw found no price movement to draw.',
    };
  }
  const items = buildAutoDrawItems(outcome.analysis, input.bars, {
    idSeed: input.idSeed,
    ...(input.formatPrice ? { formatPrice: input.formatPrice } : {}),
  });
  if (items.length === 0) return { ok: false, message: 'Auto Draw found nothing to draw in the visible range.' };
  return {
    ok: true,
    preview: {
      id: input.idSeed,
      tabId: input.tabId,
      instrumentKey: input.instrumentKey,
      bars: input.bars,
      items,
      summary: describeAutoDraw(outcome.analysis, input.formatPrice),
      groups: autoDrawGroupCounts(items)
        .map((entry) => entry.group)
        .filter((group) => !AUTO_DRAW_GROUPS_OFF_BY_DEFAULT.includes(group)),
    },
  };
}
