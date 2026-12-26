// UX-28, step 4 of "several charts in one tab": a watchlist opened as one tab.
//
// The first symbols of the watchlist, in the order shown, each as a chart of one new tab that is
// named after the watchlist. All charts are on the time frame of the selected chart, and the tab
// links the time frame and the crosshair. Takes a structural handle, which the chart store
// satisfies, so that it can be tested without the store.

import { buildInstrumentLoadStartTab } from '@/features/charts/chartInstrumentHydrationService';
import { createBlankChartTab } from '@/features/charts/chartTabWorkspaceService';
import { MAX_CHARTS_IN_TAB, type ChartGroupGrid, type ChartGroupLinks } from '@/features/workspace/chartGroups';
import type { InstrumentSummary } from '@/platform';
import type { ChartTabState } from '@/store/chartStoreTypes';

/** A watchlist tab moves through time on all its charts together, and each chart keeps its own symbol. */
export const WATCHLIST_TAB_LINKS = { timeframe: true, crosshair: true } as const satisfies ChartGroupLinks;

export const EMPTY_WATCHLIST_TAB_MESSAGE = 'This watchlist has no symbols to open.';

export interface WatchlistTabSymbol {
  symbol: string;
  exchange: string;
}

export interface WatchlistTabPlan {
  /** One chart for each symbol opened, in the order of the watchlist. They hold no bars yet. */
  charts: ChartTabState[];
  /** How many symbols the watchlist has. */
  total: number;
  /** Said when the watchlist has more symbols than a tab holds; else null. */
  message: string | null;
}

/**
 * The charts of a watchlist tab: the first symbols in the order given, at most as many as a tab
 * holds. Null for a watchlist without symbols.
 */
export function planWatchlistTab(
  name: string,
  items: readonly WatchlistTabSymbol[],
  timeframe: ChartTabState['timeframe'],
  limit: number = MAX_CHARTS_IN_TAB,
): WatchlistTabPlan | null {
  if (items.length === 0) return null;
  const opened = items.slice(0, Math.max(1, limit));
  const charts = opened.map((item, index) => buildInstrumentLoadStartTab(
    { ...createBlankChartTab(index + 1), timeframe },
    { symbol: item.symbol, exchange: item.exchange },
    // The row of the watchlist says what is known of the symbol, such as its name.
    'name' in item ? (item as InstrumentSummary) : null,
  ));
  return {
    charts,
    total: items.length,
    message: items.length > opened.length
      ? `${name} has ${items.length} symbols. The first ${opened.length} were opened as one tab.`
      : null,
  };
}

export interface WatchlistTabHandle {
  chartTabs: ReadonlyArray<Pick<ChartTabState, 'id' | 'timeframe'>>;
  activeChartTabId: string;
  openChartGroup(next: { charts: ChartTabState[]; grid: ChartGroupGrid; title?: string; links?: ChartGroupLinks }): void;
  addToast(message: string, type?: 'info' | 'success' | 'warning' | 'error', title?: string): void;
}

/**
 * "Open as one tab". The store reads the charts one after another, the first one first, and
 * stops when the tab is closed or another tab is selected. False for a watchlist without symbols.
 */
export function openWatchlistAsTab(handle: WatchlistTabHandle, name: string, items: readonly WatchlistTabSymbol[]): boolean {
  const selected = handle.chartTabs.find((tab) => tab.id === handle.activeChartTabId);
  const plan = planWatchlistTab(name, items, selected?.timeframe ?? 'D');
  if (!plan) {
    handle.addToast(EMPTY_WATCHLIST_TAB_MESSAGE, 'info', 'Watchlists');
    return false;
  }
  handle.openChartGroup({ charts: plan.charts, grid: 'auto', title: name, links: WATCHLIST_TAB_LINKS });
  if (plan.message) handle.addToast(plan.message, 'info', 'Watchlists');
  return true;
}
