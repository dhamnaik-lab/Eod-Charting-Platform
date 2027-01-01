// The Daily and Intraday arrangements (UX-07): which charts of the shown
// symbol stand together.
//
// Pure rules. UX-26: an arrangement opens one new tab with its charts and
// rearranges nothing. It never changes, moves or closes a chart that is open,
// and it leaves the time frame buttons alone. Its charts start without
// drawings and indicators.

import type { ChartTimeframe } from '@/engine/types';
import { applyTimeframeToTab } from '@/features/charts/chartTabStateMutationService';
import type { ChartTilePreset } from '@/features/charts/chartLayoutPresets';
import { withSharedDrawings } from '@/features/drawings/symbolDrawings';
import type { ChartTabState } from '@/store/chartStoreTypes';

export type ChartArrangementId = 'daily' | 'intraday';

export interface ChartArrangement {
  id: ChartArrangementId;
  label: string;
  description: string;
  /** The charts, the large one first. */
  timeframes: readonly ChartTimeframe[];
  /** Null for one chart. */
  tilePreset: ChartTilePreset | null;
}

export const CHART_ARRANGEMENTS: readonly ChartArrangement[] = [
  {
    id: 'daily',
    label: 'Daily',
    description: 'A new tab with one daily chart of the symbol shown',
    timeframes: ['D'],
    tilePreset: null,
  },
  {
    id: 'intraday',
    label: 'Intraday',
    description: 'A new tab with a large 5m chart of the symbol shown, and 15m and daily beside it',
    timeframes: ['5m', '15m', 'D'],
    tilePreset: '1+2',
  },
];

/**
 * UX-27: the time frame tab of the menu beside +: the selected symbol on four time frames, in a
 * new 2 x 2 tab with the symbol and the crosshair linked. Its charts start without drawings and
 * indicators. UX-26: it is not opened for a symbol without minute data; a message says why.
 */
export const TIME_FRAME_TAB = {
  label: '1m, 5m, 15m, 1h',
  description: 'A new tab with the symbol shown on 1m, 5m, 15m and 1h, with the symbol and the crosshair linked',
  timeframes: ['1m', '5m', '15m', '1h'] as readonly ChartTimeframe[],
  grid: '2x2' as const,
  links: { symbol: true, crosshair: true } as const,
};

export function isChartArrangementId(value: unknown): value is ChartArrangementId {
  return CHART_ARRANGEMENTS.some((arrangement) => arrangement.id === value);
}

/** A chart of the same symbol on another time frame, with the look of the source. Nothing is drawn on it, unless all charts of a symbol show the same drawings. */
function chartOnTimeframe(source: ChartTabState, timeframe: ChartTimeframe, id: string): ChartTabState {
  return withSharedDrawings(applyTimeframeToTab({
    ...source,
    id,
    compareOverlays: [],
    indicators: [],
    drawings: [],
    drawingScopes: {},
    selectedDrawingId: null,
    indicatorPaneHeights: {},
    collapsedIndicatorPanes: {},
    paneScaleOverrides: {},
    history: undefined,
    intraday: undefined,
    sheets: [],
    activeSheetId: null,
  }, timeframe));
}

/**
 * The charts of an arrangement for the chart shown: one new chart of its symbol for each time
 * frame, the large one first. Null when the chart shown has no symbol.
 */
export function buildArrangementCharts(
  shown: ChartTabState | null | undefined,
  timeframes: readonly ChartTimeframe[],
  newId: () => string = () => crypto.randomUUID(),
): ChartTabState[] | null {
  if (!shown?.instrument) return null;
  return timeframes.map((timeframe) => chartOnTimeframe(shown, timeframe, newId()));
}
