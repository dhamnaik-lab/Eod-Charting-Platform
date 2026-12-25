// Shows a match of the intraday scan on the chart (scanner roadmap, part 7b).
//
// - The active chart goes to the match's symbol and to its own time frame,
//   waits for the bars and moves to the match's bar.
// - While a live feed runs, each of its saves adds the newest bars to open
//   intraday charts, and a chart that shows its newest bar goes along. After an
//   import, charts read again and open on the newest bar. In both cases a chart
//   that still stands where it was put comes back to the match. Once the user
//   moves it, or picks another symbol or time frame, it is left alone.

import type { OHLCBar } from '@/engine/types';
import { intradayBarsForChart, intradayChartKey } from '@/features/charts/chartIntradayBarsService';
import type { IntradayScanMatch } from '@/platform';
import type { ChartStoreState, ChartTabState } from '@/store/chartStoreTypes';

export interface ChartStoreHandle {
  getState: () => ChartStoreState;
  subscribe: (listener: (state: ChartStoreState, previous: ChartStoreState) => void) => () => void;
}

export type ShowIntradayMatchResult =
  | { status: 'shown' }
  /** Another symbol, time frame, tab or match was chosen while the bars were read. */
  | { status: 'replaced' }
  | { status: 'failed'; message: string };

/** How long the bars may take before the user is told. */
const BARS_WAIT_MS = 30_000;

function tabOf(state: ChartStoreState, tabId: string): ChartTabState | null {
  return state.chartTabs.find((tab) => tab.id === tabId) ?? null;
}

function keyOf(tab: ChartTabState): string | null {
  return tab.instrument ? intradayChartKey(tab.instrument, tab.timeframe) : null;
}

function hasBars(tab: ChartTabState): boolean {
  return intradayBarsForChart(tab.intraday, tab.instrument, tab.timeframe).length > 0;
}

/** The bar that starts at this time. A chart type that joins bars has the last one that began before it. */
export function indexOfBarAt(bars: readonly OHLCBar[], startMs: number): number {
  const exact = bars.findIndex((bar) => bar.timestamp === startMs);
  if (exact >= 0) return exact;
  let before = -1;
  bars.forEach((bar, index) => {
    if (bar.timestamp !== undefined && bar.timestamp < startMs) before = index;
  });
  return before;
}

/** Where a chart stands, in terms that stay the same when older bars are put in front. */
function placeOf(tab: ChartTabState): string {
  const { startIndex, endIndex } = tab.viewport;
  return `${tab.displayBars[Math.round(startIndex)]?.timestamp ?? ''}|${Math.round(endIndex - startIndex)}`;
}

function newestBarOf(tab: ChartTabState): number | undefined {
  return tab.displayBars[tab.displayBars.length - 1]?.timestamp;
}

interface Hold {
  tabId: string;
  key: string;
  startMs: number;
  place: string;
  /** The bars were dropped to be read again, and the chart stood where it was put. */
  reading: boolean;
}

export function createIntradayMatchOpener(store: ChartStoreHandle, barsWaitMs = BARS_WAIT_MS) {
  let hold: Hold | null = null;
  let request = 0;

  /** Moves the chart so that the bar is in the middle, or as near to it as the newest bar allows. */
  const moveTo = (tabId: string, startMs: number): boolean => {
    const tab = tabOf(store.getState(), tabId);
    // A bar that is not among the loaded ones is not replaced by its neighbour.
    if (!tab || !tab.intraday?.bars.some((bar) => bar.timestamp === startMs)) return false;
    const index = indexOfBarAt(tab.displayBars, startMs);
    if (index < 0) return false;
    const span = Math.max(tab.visibleBarCount || 120, 20);
    store.getState().scrollToViewportStart(Math.max(0, index - Math.floor(span / 2)), tabId);
    return true;
  };

  const holdAt = (tabId: string, startMs: number) => {
    const tab = tabOf(store.getState(), tabId);
    const key = tab ? keyOf(tab) : null;
    hold = tab && key ? { tabId, key, startMs, place: placeOf(tab), reading: false } : null;
  };

  store.subscribe((state, previous) => {
    if (!hold || state.chartTabs === previous.chartTabs) return;
    const tab = tabOf(state, hold.tabId);
    if (!tab || keyOf(tab) !== hold.key) {
      hold = null;
      return;
    }
    const before = tabOf(previous, hold.tabId);
    if (tab === before) return;
    if (before && hasBars(before) && !hasBars(tab)) {
      if (placeOf(before) === hold.place) hold.reading = true;
      else hold = null;
      return;
    }
    if (before && hasBars(before) && hasBars(tab) && newestBarOf(before) !== newestBarOf(tab)) {
      const { tabId, startMs, place } = hold;
      hold = null;
      if (placeOf(before) === place && moveTo(tabId, startMs)) holdAt(tabId, startMs);
      return;
    }
    if (hold.reading && hasBars(tab)) {
      const { tabId, startMs } = hold;
      hold = null;
      if (moveTo(tabId, startMs)) holdAt(tabId, startMs);
    }
  });

  /** Waits until the tab holds the bars it shows, or cannot get them. */
  const waitForBars = (tabId: string, key: string, mine: number): Promise<ShowIntradayMatchResult> =>
    new Promise((resolve) => {
      const look = (state: ChartStoreState): ShowIntradayMatchResult | null => {
        const tab = tabOf(state, tabId);
        if (mine !== request || !tab || keyOf(tab) !== key || state.activeChartTabId !== tabId) return { status: 'replaced' };
        if (hasBars(tab)) return { status: 'shown' };
        if (tab.intraday?.key !== key || tab.intraday.status === 'loading') return null;
        return { status: 'failed', message: tab.intraday.message ?? 'The chart has no bars to show.' };
      };
      const now = look(store.getState());
      if (now) {
        resolve(now);
        return;
      }
      const finish = (result: ShowIntradayMatchResult) => {
        clearTimeout(timer);
        stop();
        resolve(result);
      };
      const stop = store.subscribe((state) => {
        const result = look(state);
        if (result) finish(result);
      });
      const timer = setTimeout(
        () => finish({ status: 'failed', message: 'The bars are still being read. The chart shows them when they are there.' }),
        barsWaitMs,
      );
    });

  return async function showIntradayMatch(
    match: Pick<IntradayScanMatch, 'exchange' | 'symbol' | 'timeFrame' | 'barStartUs'>,
  ): Promise<ShowIntradayMatchResult> {
    request += 1;
    const mine = request;
    hold = null;
    const { activeChartTabId: tabId, chartTabs, setTimeframe, loadInstrument } = store.getState();
    const tab = chartTabs.find((item) => item.id === tabId);
    if (!tab) return { status: 'failed', message: 'Open a chart first.' };
    if (tab.timeframe !== match.timeFrame) setTimeframe(match.timeFrame);
    await loadInstrument({ exchange: match.exchange, symbol: match.symbol }, null, { preserveViewport: false });
    const loaded = tabOf(store.getState(), tabId);
    const wanted = loaded?.requestedInstrument ?? loaded?.instrument;
    if (mine !== request || !loaded || loaded.timeframe !== match.timeFrame
      || wanted?.exchange !== match.exchange || wanted.symbol !== match.symbol) return { status: 'replaced' };
    const key = keyOf(loaded);
    if (!key) return { status: 'failed', message: `${match.exchange}:${match.symbol} could not be opened.` };
    const result = await waitForBars(tabId, key, mine);
    if (result.status !== 'shown') return result;
    const startMs = Math.floor(match.barStartUs / 1_000);
    if (!moveTo(tabId, startMs)) return { status: 'failed', message: 'The bar of this match is not on the chart.' };
    holdAt(tabId, startMs);
    return result;
  };
}
