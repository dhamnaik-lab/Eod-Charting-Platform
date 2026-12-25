// The Daily and Intraday arrangements (UX-07): which charts of the shown
// symbol stand where, and which time frame buttons go with them.
//
// Pure rules. An arrangement never changes or closes a chart that is open. It
// uses the open charts of the symbol that already have the wanted time frame,
// and adds the missing ones. The added ones start without drawings and
// indicators.

import type { ChartTimeframe } from '@/engine/types';
import { applyTimeframeToTab } from '@/features/charts/chartTabStateMutationService';
import type { ChartTilePreset } from '@/features/charts/chartLayoutPresets';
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
  buttons: readonly ChartTimeframe[];
}

export const CHART_ARRANGEMENTS: readonly ChartArrangement[] = [
  {
    id: 'daily',
    label: 'Daily',
    description: 'One large daily chart, with the buttons 5m, D, W and M',
    timeframes: ['D'],
    tilePreset: null,
    buttons: ['5m', 'D', 'W', 'M'],
  },
  {
    id: 'intraday',
    label: 'Intraday',
    description: 'A large 5m chart with 15m and daily beside it, and the buttons 1m, 5m, 15m, 1h and D',
    timeframes: ['5m', '15m', 'D'],
    tilePreset: '1+2',
    buttons: ['1m', '5m', '15m', '1h', 'D'],
  },
];

export function isChartArrangementId(value: unknown): value is ChartArrangementId {
  return CHART_ARRANGEMENTS.some((arrangement) => arrangement.id === value);
}

export interface ArrangedCharts {
  chartTabs: ChartTabState[];
  activeChartTabId: string;
  addedTabIds: string[];
}

function sameSymbol(tab: ChartTabState, other: ChartTabState): boolean {
  return tab.instrument?.symbol === other.instrument?.symbol && tab.instrument?.exchange === other.instrument?.exchange;
}

/** A chart of the same symbol on another time frame, with the look of the source and nothing drawn on it. */
function chartOnTimeframe(source: ChartTabState, timeframe: ChartTimeframe, id: string): ChartTabState {
  return applyTimeframeToTab({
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
  }, timeframe);
}

/** The open charts with those of the arrangement first, in its order. Null when no chart with a symbol is shown. */
export function arrangeChartTabs(
  chartTabs: readonly ChartTabState[],
  activeChartTabId: string,
  timeframes: readonly ChartTimeframe[],
  newId: () => string = () => crypto.randomUUID(),
): ArrangedCharts | null {
  const shown = chartTabs.find((tab) => tab.id === activeChartTabId);
  if (!shown?.instrument) return null;
  const addedTabIds: string[] = [];
  const used = new Set<string>();
  const wanted = timeframes.map((timeframe) => {
    const fits = (tab: ChartTabState) => !used.has(tab.id) && tab.timeframe === timeframe && sameSymbol(tab, shown);
    const open = fits(shown) ? shown : chartTabs.find(fits);
    const tab = open ?? chartOnTimeframe(shown, timeframe, newId());
    if (!open) addedTabIds.push(tab.id);
    used.add(tab.id);
    return tab;
  });
  return {
    chartTabs: [...wanted, ...chartTabs.filter((tab) => !used.has(tab.id))],
    activeChartTabId: wanted[0].id,
    addedTabIds,
  };
}

/** True while nothing was drawn or added on a chart, so that closing it loses nothing. */
function isUntouched(tab: ChartTabState): boolean {
  return tab.indicators.length === 0
    && tab.compareOverlays.length === 0
    && tab.sheets.length === 0
    && tab.drawings.length === 0
    && Object.values(tab.drawingScopes).every((drawings) => drawings.length === 0);
}

/**
 * The way back: the charts in the order they had, and the one that was shown.
 * Charts that the arrangement added are closed when nothing was put on them.
 * Charts opened meanwhile stay, at the end.
 */
export function restoreChartTabs(
  chartTabs: readonly ChartTabState[],
  activeChartTabId: string,
  before: { tabIds: readonly string[]; activeChartTabId: string; addedTabIds: readonly string[] },
): { chartTabs: ChartTabState[]; activeChartTabId: string } {
  const kept = chartTabs.filter((tab) => !(before.addedTabIds.includes(tab.id) && isUntouched(tab)));
  const tabs = kept.length > 0 ? kept : [...chartTabs];
  const place = (tab: ChartTabState) => {
    const index = before.tabIds.indexOf(tab.id);
    return index < 0 ? before.tabIds.length : index;
  };
  const ordered = [...tabs].sort((left, right) => place(left) - place(right));
  const has = (id: string) => ordered.some((tab) => tab.id === id);
  return {
    chartTabs: ordered,
    activeChartTabId: has(before.activeChartTabId) ? before.activeChartTabId : has(activeChartTabId) ? activeChartTabId : ordered[0].id,
  };
}
